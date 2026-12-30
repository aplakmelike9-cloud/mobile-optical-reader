#!/usr/bin/env python3
"""
Kamera Tabanlı Mobil ve Web Optik Sınav Okuma ve Değerlendirme Sistemi
Tam Çalışan RESTful Backend Sunucusu (Python 3 Stdlib — Sıfır Ek Kurulum)

Özellikler:
- 3NF İlişkisel Veritabanı (SQLite WAL + Composite B-Tree İndeksler + ON DELETE CASCADE)
- E-posta veya telefonla öğretmen hesabı; her öğretmen yalnızca kendi ders ve sınavlarını görür
- JWT Access & Refresh Token Kimlik Doğrulama + PBKDF2-SHA256 Şifreleme + RBAC (admin, egitmen, gozetmen)
- Hassas DECIMAL(5,2) Net & Puan Hesaplama (IEEE 754 kayan nokta hatasız)
- Bulk Insert + ACID Transaction (BEGIN IMMEDIATE / COMMIT / ROLLBACK)
- Rate Limiting (60 istek / dakika -> HTTP 429) & Payload Sınırı (10 MB -> HTTP 413)
- Execution Timeout Koruması (2.500 ms -> HTTP 422 Graceful Degradation)
- Asenkron Toplu Optik Okuma Kuyruğu (Worker Thread + SSE Gerçek Zamanlı Bildirim)
- Yapılandırılmış JSON Loglama (Structured Logging) & Sistem Sağlığı (Healthcheck)
- UTF-8 BOM Excel Uyumlu CSV Rapor Dışa Aktarımı
"""

import base64
import csv
import hashlib
import hmac
import io
import json
import os
import queue
import re
import secrets
import sqlite3
import threading
import time
import unicodedata
import uuid
from collections import Counter, defaultdict, deque
from contextlib import contextmanager, nullcontext
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

# ==================== YAPILANDIRMA ====================
BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"
DATA_DIR = Path(os.environ.get("OPTIK_DATA_DIR") or Path(__file__).resolve().parent / "data")
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "optik_okuma.db"
LOG_PATH = DATA_DIR / "api_logs.jsonl"
PAPER_DIR = DATA_DIR / "kagitlar"  # Okutulan optik kağıtların düzeltilmiş görüntüleri
PAPER_DIR.mkdir(exist_ok=True)
SAMPLE_FORM_SRC = BASE_DIR.parent / "Sergi_Paketi" / "assets" / "ornek_optik_form.png"

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8080"))


def load_jwt_secret() -> str:
    """Anahtar kaynak kodda durmaz: ilk açılışta rastgele üretilir ve data/ klasöründe saklanır."""
    if os.environ.get("JWT_SECRET"):
        return os.environ["JWT_SECRET"]
    path = DATA_DIR / "jwt_secret.key"
    if path.exists():
        saved = path.read_text(encoding="ascii").strip()
        if saved:
            return saved
    secret = secrets.token_hex(32)
    path.write_text(secret, encoding="ascii")
    return secret


JWT_SECRET = load_jwt_secret()
ACCESS_TOKEN_TTL = 60 * 60 * 8       # 8 saat
REFRESH_TOKEN_TTL = 60 * 60 * 24 * 7  # 7 gün
MAX_PAYLOAD_BYTES = 10 * 1024 * 1024  # 10 MB (HTTP 413 koruması)
RATE_LIMIT_MAX = 60                   # Dakikada 60 istek (HTTP 429 koruması)
RATE_LIMIT_WINDOW = 60.0              # Saniye
EXECUTION_TIMEOUT_MS = 2500           # 2.500 ms timeout (HTTP 422 koruması)
LONG_FORM_TIMEOUT_MS = 10000          # 101–200 soruluk formlar 4 kat çözünürlükte okunur
LOGIN_LIMIT_MAX = 10                  # Aynı hesap için dakikada en fazla 10 giriş denemesi
MIN_QUESTIONS = 5
MAX_QUESTIONS = 200
MIN_PASSWORD_LEN = 6

START_TIME = time.time()
VALID_OPTIONS = {"A", "B", "C", "D", "E"}
VALID_STUDENT_ANSWERS = VALID_OPTIONS | {"-", "CIFT"}
EXAM_TYPES = {
    "vize": "Ara Sınav (Vize)",
    "final": "Final Sınavı",
    "butunleme": "Bütünleme Sınavı",
    "mazeret": "Mazeret Sınavı",
    "quiz": "Kısa Sınav (Quiz)",
    "tek_ders": "Tek Ders Sınavı",
    "diger": "Diğer Sınav",
}
TERMS = {"guz", "bahar", "yaz"}
BOOKLETS = {"A", "B", "C", "D"}

# ==================== YAPILANDIRILMIŞ LOGLAMA ====================
LOG_BUFFER = deque(maxlen=250)
LOG_LOCK = threading.Lock()


def write_log(level: str, event: str, **meta):
    entry = {"timestamp": utc_now(), "level": level, "event": event, **meta}
    with LOG_LOCK:
        LOG_BUFFER.appendleft(entry)
        try:
            with open(LOG_PATH, "a", encoding="utf-8") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        except OSError:
            pass


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ==================== HATA BİLDİRİMİ ====================
class ApiError(Exception):
    """İsteği verilen HTTP koduyla bitirir; mesaj kullanıcıya gösterilir."""

    def __init__(self, status: int, message: str, headers: dict | None = None, **extra):
        super().__init__(message)
        self.status, self.headers, self.extra = status, headers or {}, extra


def require(condition, message: str, status: int = 400):
    if not condition:
        raise ApiError(status, message)


# ==================== ŞİFRELEME & JWT ====================
def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"pbkdf2_sha256$120000${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    return hmac.compare_digest(hash_password(password, stored_hash.split("$")[2]), stored_hash)


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _jwt_signature(signing_input: str) -> str:
    return _b64url(hmac.new(JWT_SECRET.encode("utf-8"), signing_input.encode("ascii"), hashlib.sha256).digest())


def create_jwt(payload: dict, ttl_seconds: int, token_type: str) -> str:
    now = int(time.time())
    body = {**payload, "type": token_type, "iat": now, "exp": now + ttl_seconds}
    signing_input = ".".join(
        _b64url(json.dumps(part, separators=(",", ":")).encode("utf-8")) for part in ({"alg": "HS256", "typ": "JWT"}, body)
    )
    return f"{signing_input}.{_jwt_signature(signing_input)}"


def decode_jwt(token: str, expected_type: str) -> dict | None:
    """İmzası, türü ve süresi geçerli token'ın içeriği; değilse None."""
    try:
        signing_input, signature = token.rsplit(".", 1)
        if not hmac.compare_digest(_jwt_signature(signing_input), signature):
            return None
        body = json.loads(base64.urlsafe_b64decode(signing_input.split(".")[1] + "=="))
        return body if body["type"] == expected_type and body["exp"] >= int(time.time()) else None
    except Exception:
        return None


# ==================== KİMLİK VE ALAN DOĞRULAMA ====================
def normalize_phone(value: str) -> str | None:
    """Türkiye cep telefonunu +905XXXXXXXXX biçimine getirir; geçersizse None."""
    digits = re.sub(r"\D", "", value)
    if digits.startswith("0090"):
        digits = digits[4:]
    elif digits.startswith("90") and len(digits) == 12:
        digits = digits[2:]
    elif digits.startswith("0"):
        digits = digits[1:]
    return f"+90{digits}" if re.fullmatch(r"5\d{9}", digits) else None


def normalize_email(value: str) -> str | None:
    value = value.strip().lower()
    return value if re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value) else None


def check_password(sifre: str):
    """Şifre kuralı: en az 6 karakter, 1 büyük harf ve 1 noktalama işareti/simge."""
    kinds = [unicodedata.category(c) for c in sifre]
    require(len(sifre) >= MIN_PASSWORD_LEN, f"Şifre en az {MIN_PASSWORD_LEN} karakter olmalıdır.")
    require("Lu" in kinds, "Şifrede en az bir büyük harf olmalıdır.")
    require(any(k[0] in "PS" for k in kinds), "Şifrede en az bir noktalama işareti olmalıdır (örn: . , ! ?).")


def tr_lower(value: str) -> str:
    return value.replace("İ", "i").replace("I", "ı").lower()


def to_int(value, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def text(body: dict, key: str, limit: int | None = None) -> str:
    return str(body.get(key) or "").strip()[:limit]


def option_list(values) -> list[str]:
    """Şık listesini temizler; liste değilse boş liste döner."""
    return [str(v).strip().upper() for v in values] if isinstance(values, list) else []


def academic_year(date_str: str) -> str:
    """2026-11-22 -> 2026-2027 (akademik yıl eylülde başlar)."""
    try:
        d = datetime.strptime(date_str[:10], "%Y-%m-%d")
    except ValueError:
        d = datetime.now()
    start = d.year if d.month >= 9 else d.year - 1
    return f"{start}-{start + 1}"


def sees_all_exams(user: dict) -> bool:
    """Yönetici ve gözetmen tüm sınavları görür; öğretmen yalnızca kendi sınavlarını."""
    return user["rol"] in ("admin", "gozetmen")


def find_exam(conn: sqlite3.Connection, user: dict, exam_id):
    """Kullanıcının erişebildiği sınavı döndürür; başkasının sınavı 'yok' sayılır."""
    row = conn.execute("SELECT * FROM sinavlar WHERE id = ?", (int(exam_id),)).fetchone()
    require(row and (sees_all_exams(user) or row["olusturan_id"] == user["id"]), "Sınav bulunamadı.", 404)
    return row


# ==================== İSTEK SINIRI (429) ====================
RATE_BUCKETS: dict[str, deque] = defaultdict(deque)
RATE_LOCK = threading.Lock()


def check_rate_limit(key: str, limit: int, message: str, headers: dict | None = None) -> int:
    """Son bir dakikadaki istekleri sayar, kalan hakkı döndürür; sınır aşıldıysa HTTP 429 verir."""
    now = time.time()
    with RATE_LOCK:
        bucket = RATE_BUCKETS[key]
        while bucket and now - bucket[0] > RATE_LIMIT_WINDOW:
            bucket.popleft()
        if len(bucket) >= limit:
            wait = max(1, int(RATE_LIMIT_WINDOW - (now - bucket[0])) + 1)
            raise ApiError(429, message.format(wait=wait), {**(headers or {}), "Retry-After": wait})
        bucket.append(now)
        return limit - len(bucket)


# ==================== VERİTABANI (3NF + COMPOSITE B-TREE) ====================
DB_WRITE_LOCK = threading.Lock()


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


@contextmanager
def db(write: bool = False, conflict: str = ""):
    """Bağlantıyı açar ve kapatır. Yazma işlemi sıraya girer, hata olursa geri alınır.
    conflict: aynı kayıt zaten varsa HTTP 409 ile gösterilecek mesaj."""
    with DB_WRITE_LOCK if write else nullcontext():
        conn = get_conn()
        try:
            yield conn
            conn.commit()
        except sqlite3.IntegrityError:
            if conflict:
                raise ApiError(409, conflict) from None
            raise
        finally:
            conn.close()


def query(sql: str, *params) -> list[dict]:
    with db() as conn:
        return [dict(r) for r in conn.execute(sql, params)]


def insert(conn: sqlite3.Connection, table: str, **values) -> int:
    marks = ", ".join("?" * len(values))
    return conn.execute(f"INSERT INTO {table} ({', '.join(values)}) VALUES ({marks})", tuple(values.values())).lastrowid


def get_answer_key(conn: sqlite3.Connection, exam_id: int) -> list[str]:
    return [r[0] for r in conn.execute("SELECT dogru_sik FROM cevap_anahtari WHERE sinav_id = ? ORDER BY soru_no", (exam_id,))]


def save_answer_key(conn: sqlite3.Connection, exam_id: int, key):
    conn.execute("DELETE FROM cevap_anahtari WHERE sinav_id = ?", (exam_id,))
    conn.executemany(
        "INSERT INTO cevap_anahtari (sinav_id, soru_no, dogru_sik) VALUES (?, ?, ?)",
        [(exam_id, no, opt) for no, opt in enumerate(key, 1)],
    )


# Hem ilk kurulumda hem de sürüm yükseltmede aynı tablo tanımları kullanılır.
SCHEMA_VERSION = 4
TABLE_DDL = {
    "kullanicilar": """(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ad_soyad TEXT NOT NULL,
        eposta TEXT NULL UNIQUE,
        telefon TEXT NULL UNIQUE,
        sifre_hash TEXT NOT NULL,
        rol TEXT NOT NULL DEFAULT 'egitmen' CHECK(rol IN ('admin','egitmen','gozetmen')),
        unvan TEXT DEFAULT 'Öğretim Elemanı',
        aktif INTEGER NOT NULL DEFAULT 1,
        olusturma_tarihi TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK(eposta IS NOT NULL OR telefon IS NOT NULL)
    )""",
    "dersler": """(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ders_kodu TEXT NOT NULL DEFAULT '',
        ders_adi TEXT NOT NULL,
        bolum TEXT NOT NULL DEFAULT '',
        egitmen_id INTEGER NULL REFERENCES kullanicilar(id) ON DELETE SET NULL,
        olusturma_tarihi TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(egitmen_id, bolum, ders_kodu, ders_adi)
    )""",
    "sinavlar": """(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ders_id INTEGER NOT NULL REFERENCES dersler(id) ON DELETE CASCADE,
        sinav_adi TEXT NOT NULL,
        sinav_turu TEXT NOT NULL DEFAULT 'diger'
            CHECK(sinav_turu IN ('vize','final','butunleme','mazeret','quiz','tek_ders','diger')),
        donem TEXT NOT NULL DEFAULT 'guz' CHECK(donem IN ('guz','bahar','yaz')),
        sinif INTEGER NOT NULL DEFAULT 1 CHECK(sinif BETWEEN 1 AND 4),
        akademik_yil TEXT NOT NULL,
        kitapcik TEXT NOT NULL DEFAULT 'A',
        soru_sayisi INTEGER NOT NULL CHECK(soru_sayisi BETWEEN 5 AND 200),
        yanlis_goturme_orani INTEGER NOT NULL DEFAULT 4,
        sinav_tarihi TEXT NOT NULL,
        olusturan_id INTEGER NULL REFERENCES kullanicilar(id) ON DELETE SET NULL,
        olusturma_tarihi TEXT NOT NULL DEFAULT (datetime('now'))
    )""",
}


def add_v3_fields(exam: dict, course_code: str) -> dict:
    """v2 sınavının tür, dönem, sınıf ve yılını adından, tarihinden ve ders kodundan tahmin eder."""
    name = tr_lower(exam["sinav_adi"])
    month = to_int(exam["sinav_tarihi"][5:7], 10)
    digit = re.search(r"\d", course_code)  # Ders kodunun ilk rakamı sınıfı gösterir (BMG101 -> 1, BPR201 -> 2)
    return {
        **exam,
        "sinav_turu": "vize" if "vize" in name or "ara sınav" in name else "final" if "final" in name else "diger",
        "donem": "bahar" if 2 <= month <= 8 else "guz",
        "sinif": int(digit.group()) if digit and digit.group() in "1234" else 1,
        "akademik_yil": academic_year(exam["sinav_tarihi"]),
    }


def migrate_db():
    """Eski veritabanını yedekleyip taşır. v3: telefonla giriş, dönem/sınıf/tür, 200 soru. v4: aynı ders farklı bölümlerde."""
    conn = get_conn()
    conn.isolation_level = None
    try:
        exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kullanicilar'").fetchone()
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        if not exists or version >= SCHEMA_VERSION:
            return

        backup_path = DATA_DIR / f"optik_okuma_yedek_v{max(version, 2)}_{datetime.now():%Y%m%d_%H%M%S}.db"
        backup = sqlite3.connect(str(backup_path))
        try:
            conn.backup(backup)
        finally:
            backup.close()

        conn.execute("PRAGMA foreign_keys = OFF")
        conn.execute("BEGIN IMMEDIATE")
        try:
            codes = dict(conn.execute("SELECT id, ders_kodu FROM dersler").fetchall())
            for table, ddl in TABLE_DDL.items():
                conn.execute(f"CREATE TABLE {table}_yeni {ddl}")
                for row in conn.execute(f"SELECT * FROM {table}").fetchall():
                    item = dict(row)
                    if table == "dersler":
                        item["bolum"] = item["bolum"] or ""
                    if table == "sinavlar" and version < 3:
                        item = add_v3_fields(item, codes.get(item["ders_id"], ""))
                    insert(conn, f"{table}_yeni", **item)
            for table in TABLE_DDL:
                conn.execute(f"DROP TABLE {table}")
                conn.execute(f"ALTER TABLE {table}_yeni RENAME TO {table}")
            broken = conn.execute("PRAGMA foreign_key_check").fetchall()
            if broken:
                raise RuntimeError(f"Yükseltme sonrası {len(broken)} bozuk ilişki bulundu.")
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
        write_log("INFO", "database_migrated", version=SCHEMA_VERSION, backup=backup_path.name)
    finally:
        conn.close()


def init_db():
    migrate_db()
    with db(write=True) as conn:
        for table, ddl in TABLE_DDL.items():
            conn.execute(f"CREATE TABLE IF NOT EXISTS {table} {ddl}")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS cevap_anahtari (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sinav_id INTEGER NOT NULL REFERENCES sinavlar(id) ON DELETE CASCADE,
                soru_no INTEGER NOT NULL,
                dogru_sik TEXT NOT NULL CHECK(dogru_sik IN ('A','B','C','D','E')),
                puan_agirligi TEXT NOT NULL DEFAULT '1.00',
                UNIQUE(sinav_id, soru_no)
            );

            CREATE TABLE IF NOT EXISTS ogrenciler (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                okul_no TEXT NOT NULL UNIQUE,
                ad_soyad TEXT NOT NULL,
                sube TEXT DEFAULT '1. Şube',
                eposta TEXT NULL,
                olusturma_tarihi TEXT NOT NULL DEFAULT (datetime('now'))
            );

            -- Öğretmenin elle eklediği öğrenci listesi; her öğretmenin listesi ayrıdır
            CREATE TABLE IF NOT EXISTS ogretmen_ogrencileri (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                egitmen_id INTEGER NOT NULL REFERENCES kullanicilar(id) ON DELETE CASCADE,
                okul_no TEXT NOT NULL,
                ad_soyad TEXT NOT NULL,
                bolum TEXT NOT NULL DEFAULT '',
                sinif INTEGER NOT NULL DEFAULT 1 CHECK(sinif BETWEEN 1 AND 4),
                eklenme_tarihi TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(egitmen_id, okul_no)
            );

            CREATE TABLE IF NOT EXISTS sinav_sonuclari (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sinav_id INTEGER NOT NULL REFERENCES sinavlar(id) ON DELETE CASCADE,
                ogrenci_id INTEGER NOT NULL REFERENCES ogrenciler(id) ON DELETE CASCADE,
                dogru_sayisi INTEGER NOT NULL DEFAULT 0,
                yanlis_sayisi INTEGER NOT NULL DEFAULT 0,
                bos_sayisi INTEGER NOT NULL DEFAULT 0,
                cift_isaret_sayisi INTEGER NOT NULL DEFAULT 0,
                net_sayisi TEXT NOT NULL DEFAULT '0.00',
                puan TEXT NOT NULL DEFAULT '0.00',
                islem_suresi_ms INTEGER NOT NULL DEFAULT 0,
                okuma_kaynagi TEXT NOT NULL DEFAULT 'dosya',
                goruntu_id TEXT NULL,
                okunma_tarihi TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(sinav_id, ogrenci_id)
            );

            CREATE TABLE IF NOT EXISTS ogrenci_cevaplari (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sinav_id INTEGER NOT NULL REFERENCES sinavlar(id) ON DELETE CASCADE,
                ogrenci_id INTEGER NOT NULL REFERENCES ogrenciler(id) ON DELETE CASCADE,
                soru_no INTEGER NOT NULL,
                isaretlenen_sik TEXT NOT NULL DEFAULT '-' CHECK(isaretlenen_sik IN ('A','B','C','D','E','-','CIFT')),
                dogru_mu INTEGER NOT NULL DEFAULT 0,
                doluluk_orani TEXT NOT NULL DEFAULT '0.00',
                UNIQUE(sinav_id, ogrenci_id, soru_no)
            );

            CREATE TABLE IF NOT EXISTS toplu_is_kuyrugu (
                job_id TEXT PRIMARY KEY,
                sinav_id INTEGER NOT NULL REFERENCES sinavlar(id) ON DELETE CASCADE,
                olusturan_id INTEGER NULL REFERENCES kullanicilar(id) ON DELETE SET NULL,
                durum TEXT NOT NULL DEFAULT 'bekliyor',
                toplam_form INTEGER NOT NULL DEFAULT 0,
                islenen_form INTEGER NOT NULL DEFAULT 0,
                basarili_form INTEGER NOT NULL DEFAULT 0,
                hatali_form INTEGER NOT NULL DEFAULT 0,
                sonuc_ozeti TEXT NULL,
                olusturma_tarihi TEXT NOT NULL DEFAULT (datetime('now')),
                bitis_tarihi TEXT NULL
            );

            -- Composite B-Tree İndeksler (O(N) -> O(log N))
            CREATE UNIQUE INDEX IF NOT EXISTS idx_ogrenci_okul_no ON ogrenciler(okul_no);
            CREATE INDEX IF NOT EXISTS idx_cevap_sinav_soru ON cevap_anahtari(sinav_id, soru_no);
            CREATE INDEX IF NOT EXISTS idx_ogrenci_cevap_arama ON ogrenci_cevaplari(sinav_id, ogrenci_id);
            CREATE INDEX IF NOT EXISTS idx_madde_analizi ON ogrenci_cevaplari(sinav_id, soru_no, dogru_mu);
            CREATE INDEX IF NOT EXISTS idx_sonuc_sinav_puan ON sinav_sonuclari(sinav_id, puan);
            CREATE INDEX IF NOT EXISTS idx_sinav_sahip ON sinavlar(olusturan_id, akademik_yil, donem, sinif);
            """
        )
        if "goruntu_id" not in [c["name"] for c in conn.execute("PRAGMA table_info(sinav_sonuclari)")]:
            conn.execute("ALTER TABLE sinav_sonuclari ADD COLUMN goruntu_id TEXT NULL")
        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        if not conn.execute("SELECT 1 FROM kullanicilar").fetchone():
            seed_demo_data(conn)


def seed_demo_data(conn: sqlite3.Connection):
    # Varsayılan Kullanıcılar (JWT + RBAC). Şifre kodda durmaz; verilmezse kimsenin bilmediği rastgele değer olur.
    demo_sifre = os.environ.get("OPTIK_DEMO_SIFRE") or secrets.token_urlsafe(24)
    users = [
        ("Melike Aplak", "melike.aplak@ogr.gop.edu.tr", hash_password(demo_sifre), "admin", "Proje Geliştiricisi / Yönetici"),
        ("Öğr. Gör. Muhammet Esat Özdağ", "egitmen@gop.edu.tr", hash_password(demo_sifre), "egitmen", "Öğretim Görevlisi"),
        ("Sınav Gözetmeni", "gozetmen@gop.edu.tr", hash_password(demo_sifre), "gozetmen", "Sınav Gözetmeni"),
    ]
    for ad, eposta, sifre_hash, rol, unvan in users:
        insert(conn, "kullanicilar", ad_soyad=ad, eposta=eposta, sifre_hash=sifre_hash, rol=rol, unvan=unvan)

    for kod, adi, egitmen_id in [
        ("BMG101", "Mesleki Çözümleme", 1),
        ("BPR201", "Veritabanı Yönetim Sistemleri", 2),
        ("BPR204", "Web Programlama ve REST API", 1),
    ]:
        insert(conn, "dersler", ders_kodu=kod, ders_adi=adi, bolum="Bilgisayar Programcılığı", egitmen_id=egitmen_id)

    # İlk sınavın cevap anahtarı örnek optik formla (ornek_optik_form.png) aynıdır
    for ders_id, adi, tur, sinif, tarih, sahip, key in [
        (1, "Ara Sınav (Vize) - Standart 10 Soru", "vize", 1, "2026-11-22", 1, "ACBDAECBDA"),
        (2, "Final Sınavı - 3NF ve SQL Optimizasyonu", "final", 2, "2026-12-10", 2, "BDACEABDCAEBCDACEBAD"),
        (3, "Genel Değerlendirme Testi (50 Soru)", "diger", 2, "2026-12-13", 1, "DACEB" * 10),
    ]:
        exam_id = insert(
            conn, "sinavlar", ders_id=ders_id, sinav_adi=adi, sinav_turu=tur, donem="guz", sinif=sinif,
            akademik_yil="2026-2027", soru_sayisi=len(key), sinav_tarihi=tarih, olusturan_id=sahip,
        )
        save_answer_key(conn, exam_id, key)

    # Dört öğrencinin sonucu da eklenir; analiz ekranı ilk açılışta dolu görünür
    for okul_no, ad, sube, eposta, answers, ms in [
        ("254309023", "Melike Aplak", "2. Şube", "melike.aplak", list("ACDDAE-BDA"), 184),
        ("254309001", "Ahmet Yılmaz", "1. Şube", "ahmet.yilmaz", list("ACBDAECBDA"), 162),
        ("254309002", "Zeynep Demir", "1. Şube", "zeynep.demir", list("ACBAAECBCA"), 195),
        ("254309003", "Emre Kaya", "2. Şube", "emre.kaya", ["A", "B", "B", "D", "CIFT", "E", "-", "B", "D", "B"], 210),
        ("254309004", "Elif Çelik", "2. Şube", "elif.celik", None, 0),
    ]:
        insert(conn, "ogrenciler", okul_no=okul_no, ad_soyad=ad, sube=sube, eposta=f"{eposta}@ogr.gop.edu.tr")
        if answers:
            evaluate_and_save(conn, 1, okul_no, ad, answers, None, ms, "dosya")


# ==================== HASSAS DECIMAL(5,2) HESAPLAMA MOTORU ====================
def answer_status(given: str, is_correct) -> str:
    return {"-": "BOS", "CIFT": "CIFT"}.get(given, "DOGRU" if is_correct else "YANLIS")


def calculate_exact_score(answer_key: list[str], student_answers: list[str], penalty_ratio: int = 4) -> dict:
    """
    Decimal ile hesaplar; kayan nokta (IEEE 754) sapması olmaz.
    4 yanlış 1 doğruyu götürür: Net = Doğru - (Yanlış / 4). Çift işaretleme yanlış sayılır, ayrıca da raporlanır.
    """
    details = [
        {
            "soru_no": no,
            "dogru_cevap": correct,
            "isaretlenen": given,
            "durum": answer_status(given, given == correct),
            "dogru_mu": int(given == correct),
        }
        for no, (correct, given) in enumerate(zip(answer_key, student_answers), 1)
    ]
    count = Counter(d["durum"] for d in details)
    yanlis = count["YANLIS"] + count["CIFT"]
    net = Decimal(count["DOGRU"])
    if penalty_ratio > 0:
        net = max(Decimal(0), net - Decimal(yanlis) / penalty_ratio)
    two_digits = lambda value: str(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
    return {
        "soru_sayisi": len(answer_key),
        "dogru_sayisi": count["DOGRU"],
        "yanlis_sayisi": yanlis,
        "bos_sayisi": count["BOS"],
        "cift_isaret_sayisi": count["CIFT"],
        "net_sayisi": two_digits(net),
        "puan": two_digits(net * 100 / len(answer_key)),
        "yanlis_goturme_orani": penalty_ratio,
        "detaylar": details,
    }


def paper_path(paper_id) -> Path | None:
    """Saklanan kağıt görüntüsünün yolu; kimlik biçimi bozuksa ya da dosya yoksa None."""
    if not isinstance(paper_id, str) or not re.fullmatch(r"[0-9a-f]{32}", paper_id):
        return None
    path = PAPER_DIR / f"{paper_id}.jpg"
    return path if path.is_file() else None


def remove_papers(paper_ids):
    for paper_id in paper_ids:
        path = paper_path(paper_id)
        if path:
            try:
                path.unlink()
            except OSError as exc:
                write_log("WARN", "paper_delete_failed", error=str(exc))


def evaluate_and_save(conn, exam_id, okul_no, ad_soyad, answers, fill_ratios, duration_ms, source, paper_id=None) -> dict:
    """Formu puanlar; öğrenciyi, cevaplarını ve sonucunu tek işlemde (ACID) kaydeder."""
    exam = conn.execute("SELECT * FROM sinavlar WHERE id = ?", (exam_id,)).fetchone()
    require(exam, "Belirtilen sınav bulunamadı.")

    # Öğretmen bu okul numarasını listesine eklediyse formdaki değil, listesindeki ad kullanılır
    listed = conn.execute(
        "SELECT ad_soyad FROM ogretmen_ogrencileri WHERE egitmen_id = ? AND okul_no = ?", (exam["olusturan_id"], okul_no)
    ).fetchone()
    if listed:
        ad_soyad = listed["ad_soyad"]

    answer_key = get_answer_key(conn, exam_id)
    require(len(answer_key) == exam["soru_sayisi"], "Sınavın cevap anahtarı eksik veya tanımlanmamış.")
    require(
        len(answers) == len(answer_key),
        f"Cevap matrisi uzunluğu ({len(answers)}) sınav soru sayısıyla ({len(answer_key)}) eşleşmiyor.",
    )
    score = calculate_exact_score(answer_key, answers, exam["yanlis_goturme_orani"])
    paper_id = paper_id if paper_path(paper_id) else None

    with conn:  # Hata olursa hiçbir satır kaydedilmez
        if not conn.in_transaction:
            conn.execute("BEGIN IMMEDIATE")
        student = conn.execute("SELECT id FROM ogrenciler WHERE okul_no = ?", (okul_no,)).fetchone()
        if student:
            ogrenci_id = student["id"]
            if ad_soyad:
                conn.execute("UPDATE ogrenciler SET ad_soyad = ? WHERE id = ?", (ad_soyad, ogrenci_id))
        else:
            ogrenci_id = insert(conn, "ogrenciler", okul_no=okul_no, ad_soyad=ad_soyad or f"Öğrenci {okul_no}")
        ids = (exam_id, ogrenci_id)

        def fill_ratio(i: int, given: str) -> str:
            known = fill_ratios and i < len(fill_ratios)
            ratio = fill_ratios[i] if known else 0.78 if given in VALID_OPTIONS else 0.05
            return str(Decimal(str(ratio)).quantize(Decimal("0.01")))

        # Önceki cevaplar silinir, yenileri tek seferde eklenir (bulk insert)
        conn.execute("DELETE FROM ogrenci_cevaplari WHERE sinav_id = ? AND ogrenci_id = ?", ids)
        conn.executemany(
            """INSERT INTO ogrenci_cevaplari (sinav_id, ogrenci_id, soru_no, isaretlenen_sik, dogru_mu, doluluk_orani)
               VALUES (?, ?, ?, ?, ?, ?)""",
            [
                (*ids, d["soru_no"], d["isaretlenen"], d["dogru_mu"], fill_ratio(i, d["isaretlenen"]))
                for i, d in enumerate(score["detaylar"])
            ],
        )

        old = conn.execute("SELECT goruntu_id FROM sinav_sonuclari WHERE sinav_id = ? AND ogrenci_id = ?", ids).fetchone()
        result = {
            **{k: score[k] for k in ("dogru_sayisi", "yanlis_sayisi", "bos_sayisi", "cift_isaret_sayisi", "net_sayisi", "puan")},
            "islem_suresi_ms": int(duration_ms),
            "okuma_kaynagi": source,
            "goruntu_id": paper_id,
        }
        conn.execute(
            f"""INSERT INTO sinav_sonuclari (sinav_id, ogrenci_id, {', '.join(result)})
                VALUES (?, ?, {', '.join('?' * len(result))})
                ON CONFLICT(sinav_id, ogrenci_id) DO UPDATE SET
                {', '.join(f'{c} = excluded.{c}' for c in result)}, okunma_tarihi = datetime('now')""",
            (*ids, *result.values()),
        )
    if old and old["goruntu_id"] != paper_id:
        remove_papers([old["goruntu_id"]])  # Yeniden okutulan öğrencinin eski kağıdı

    return {
        "sinav_id": exam_id,
        "sinav_adi": exam["sinav_adi"],
        "ogrenci_id": ogrenci_id,
        "okul_no": okul_no,
        "ad_soyad": ad_soyad,
        "islem_suresi_ms": int(duration_ms),
        "okuma_kaynagi": source,
        **score,
    }


# ==================== ASENKRON TOPLU OPTİK OKUMA KUYRUĞU ====================
BULK_QUEUE: queue.Queue = queue.Queue()
JOB_STATE: dict[str, dict] = {}
JOB_LOCK = threading.Lock()
JOB_FINISHED = ("tamamlandi", "hatali")


def update_job(job_id: str, **fields):
    with JOB_LOCK:
        JOB_STATE[job_id].update(fields)


def evaluate_bulk_form(exam_id: int, no: int, form: dict, delay: float) -> dict:
    t0 = time.perf_counter()
    try:
        answers = option_list(form.get("cevaplar", []))
        require(VALID_STUDENT_ANSWERS.issuperset(answers), "Geçersiz şık karakteri tespit edildi.")
        time.sleep(delay)
        elapsed_ms = max(12, int((time.perf_counter() - t0) * 1000))
        okul_no = str(form.get("okul_no", f"BULK{no:03d}")).strip()
        ad_soyad = str(form.get("ad_soyad", f"Öğrenci {no}")).strip()
        with db(write=True) as conn:
            res = evaluate_and_save(
                conn, exam_id, okul_no, ad_soyad, answers, None, elapsed_ms, "toplu_kuyruk", form.get("goruntu_id")
            )
        return {
            "okul_no": res["okul_no"],
            "ad_soyad": res["ad_soyad"],
            "dogru": res["dogru_sayisi"],
            "yanlis": res["yanlis_sayisi"],
            "bos": res["bos_sayisi"],
            "cift": res["cift_isaret_sayisi"],
            "net": res["net_sayisi"],
            "puan": res["puan"],
            "durum": "basarili",
        }
    except Exception as exc:
        return {
            "okul_no": str(form.get("okul_no", f"#{no}")),
            "ad_soyad": str(form.get("ad_soyad", "")),
            "durum": "hatali",
            "hata": str(exc),
        }


def run_bulk_job(job_id: str, exam_id: int, forms: list[dict]):
    update_job(job_id, durum="isleniyor")
    with db(write=True) as conn:
        conn.execute("UPDATE toplu_is_kuyrugu SET durum = 'isleniyor' WHERE job_id = ?", (job_id,))

    delay = 0.06 if len(forms) <= 60 else 0.015  # Kullanıcı ilerlemeyi canlı görebilsin
    results, ok = [], 0
    for no, form in enumerate(forms, 1):
        results.append(evaluate_bulk_form(exam_id, no, form, delay))
        ok += results[-1]["durum"] == "basarili"
        update_job(job_id, islenen_form=no, basarili_form=ok, hatali_form=no - ok, sonuclar=results[-50:])

    status, errors = "tamamlandi" if ok else "hatali", len(forms) - ok
    update_job(job_id, durum=status, bitis_tarihi=utc_now(), sonuclar=results)
    with db(write=True) as conn:
        conn.execute(
            """UPDATE toplu_is_kuyrugu
               SET durum = ?, islenen_form = ?, basarili_form = ?, hatali_form = ?, sonuc_ozeti = ?, bitis_tarihi = datetime('now')
               WHERE job_id = ?""",
            (status, len(forms), ok, errors, json.dumps(results, ensure_ascii=False), job_id),
        )
    write_log("INFO", "bulk_job_completed", job_id=job_id, exam_id=exam_id, total=len(forms), ok=ok, errors=errors)


def bulk_worker_loop():
    while True:
        job_id, *job = BULK_QUEUE.get()
        try:
            run_bulk_job(job_id, *job)
        except Exception as exc:
            update_job(job_id, durum="hatali", hata=str(exc))
            write_log("ERROR", "bulk_job_failed", job_id=job_id, error=str(exc))


for _ in range(2):
    threading.Thread(target=bulk_worker_loop, daemon=True).start()


# ==================== API ADRESLERİ ====================
# Her fonksiyon (istek, kullanıcı, adresteki değişkenler...) alır ve JSON alanlarını döndürür.
# 200 dışında bir kod gerekiyorsa (kod, alanlar) döner; hata için ApiError fırlatılır.
ROUTES = []
PUBLIC = "herkes"  # Giriş gerektirmeyen adresler
TEACHERS = {"admin", "egitmen"}


def route(method: str, pattern: str, roles=None):
    def register(func):
        ROUTES.append((method, re.compile("/api/v1" + pattern), roles, func))
        return func

    return register


@route("GET", "/health", PUBLIC)
def health(req, user):
    tables = ("kullanicilar", "dersler", "sinavlar", "ogrenciler", "sinav_sonuclari", "ogrenci_cevaplari")
    with JOB_LOCK:
        active_jobs = sum(j["durum"] not in JOB_FINISHED for j in JOB_STATE.values())
    return {
        "status": "healthy",
        "version": "2.0.0-final-100pct",
        "uptime_seconds": round(time.time() - START_TIME, 1),
        "engine": "Python 3 REST API + SQLite 3NF (WAL) + Async Worker Queue",
        "security": {
            "jwt_rbac": True,
            "rate_limit_per_min": RATE_LIMIT_MAX,
            "max_payload_mb": MAX_PAYLOAD_BYTES // (1024 * 1024),
            "execution_timeout_ms": EXECUTION_TIMEOUT_MS,
        },
        "database": {
            "schema_nf": "3NF",
            "decimal_precision": "DECIMAL(5,2)",
            "btree_indexes": [
                "idx_ogrenci_okul_no", "idx_cevap_sinav_soru", "idx_ogrenci_cevap_arama", "idx_madde_analizi", "idx_sonuc_sinav_puan",
            ],
            "counts": {t: query(f"SELECT COUNT(*) AS n FROM {t}")[0]["n"] for t in tables},
        },
        "queue": {"active_jobs": active_jobs, "total_jobs": len(JOB_STATE), "workers": 2},
    }


# --- Hesaplar ---
def session(user: dict) -> dict:
    return {
        "user": user,
        "access_token": create_jwt({"id": user["id"]}, ACCESS_TOKEN_TTL, "access"),
        "refresh_token": create_jwt({"id": user["id"]}, REFRESH_TOKEN_TTL, "refresh"),
    }


def active_user(user_id) -> dict | None:
    rows = query("SELECT id, ad_soyad, eposta, telefon, rol, unvan FROM kullanicilar WHERE id = ? AND aktif = 1", user_id)
    return rows[0] if rows else None


@route("POST", "/auth/register", PUBLIC)
def register(req, _):
    body = req.body()
    ad_soyad, eposta_raw, telefon_raw = (text(body, k) for k in ("ad_soyad", "eposta", "telefon"))
    sifre = str(body.get("sifre") or "")
    eposta, telefon = normalize_email(eposta_raw), normalize_phone(telefon_raw)
    require(len(ad_soyad) >= 3, "Ad soyad en az 3 karakter olmalıdır.")
    require(eposta_raw or telefon_raw, "E-posta veya telefon numarasından en az birini girin.")
    require(eposta or not eposta_raw, "Geçerli bir e-posta adresi girin.")
    require(telefon or not telefon_raw, "Geçerli bir cep telefonu girin (örn: 0532 123 45 67).")
    check_password(sifre)
    # Dışarıdan kayıt olan herkes öğretmendir; yönetici/gözetmen rolü istekle alınamaz
    user = {"ad_soyad": ad_soyad, "eposta": eposta, "telefon": telefon, "rol": "egitmen"}
    with db(True, "Bu e-posta veya telefon numarası zaten kayıtlı.") as conn:
        user_id = insert(conn, "kullanicilar", **user, sifre_hash=hash_password(sifre))
    return 201, session({"id": user_id, **user})


@route("POST", "/auth/login", PUBLIC)
def login(req, _):
    body = req.body()
    raw = text(body, "kimlik") or text(body, "eposta") or text(body, "telefon")
    kimlik = normalize_email(raw) if "@" in raw else normalize_phone(raw)
    check_rate_limit(
        f"login:{req.client_address[0]}:{kimlik}", LOGIN_LIMIT_MAX, "Çok fazla giriş denemesi. {wait} saniye sonra tekrar deneyin."
    )
    rows = query("SELECT id, sifre_hash FROM kullanicilar WHERE aktif = 1 AND (eposta = ? OR telefon = ?)", kimlik, kimlik)
    valid = rows and verify_password(str(body.get("sifre") or ""), rows[0]["sifre_hash"])
    require(valid, "E-posta/telefon veya şifre hatalı.", 401)
    return session(active_user(rows[0]["id"]))


@route("POST", "/auth/change-password")
def change_password(req, user):
    body = req.body()
    yeni = str(body.get("yeni_sifre") or "")
    check_password(yeni)
    check_rate_limit(f"pw:{user['id']}", LOGIN_LIMIT_MAX, "Çok fazla deneme. Biraz sonra tekrar deneyin.")
    with db(write=True) as conn:
        row = conn.execute("SELECT sifre_hash FROM kullanicilar WHERE id = ?", (user["id"],)).fetchone()
        require(verify_password(str(body.get("eski_sifre") or ""), row["sifre_hash"]), "Mevcut şifre hatalı.")
        conn.execute("UPDATE kullanicilar SET sifre_hash = ? WHERE id = ?", (hash_password(yeni), user["id"]))
    return {}


@route("POST", "/auth/refresh", PUBLIC)
def refresh(req, _):
    claims = decode_jwt(text(req.body(), "refresh_token"), "refresh")
    require(claims, "Geçersiz veya süresi dolmuş refresh token.", 401)
    user = active_user(claims["id"])
    require(user, "Kullanıcı bulunamadı.", 401)
    return {"user": user, "access_token": session(user)["access_token"]}


@route("GET", "/auth/me")
def me(req, user):
    return {"user": user}


# --- Dersler ---
@route("GET", "/courses")
def list_courses(req, user):
    return {"data": query(
        """SELECT d.*, COUNT(s.id) AS sinav_sayisi
           FROM dersler d
           LEFT JOIN sinavlar s ON s.ders_id = d.id
           WHERE ? OR d.egitmen_id = ?
           GROUP BY d.id ORDER BY d.ders_adi ASC""",
        sees_all_exams(user), user["id"],
    )}


@route("POST", "/courses", TEACHERS)
def create_course(req, user):
    body = req.body()
    course = {"ders_kodu": text(body, "ders_kodu").upper(), "ders_adi": text(body, "ders_adi"), "bolum": text(body, "bolum", 120)}
    require(len(course["ders_adi"]) >= 2, "Ders adı zorunludur.")
    with db(True, "Bu ders zaten listenizde var.") as conn:
        course_id = insert(conn, "dersler", **course, egitmen_id=user["id"])
    return 201, {"data": {"id": course_id, **course}}


@route("PUT", r"/courses/(\d+)", TEACHERS)
def set_course_department(req, user, course_id):
    bolum = text(req.body(), "bolum", 120)
    with db(True, "Bu ders o bölümde zaten var.") as conn:
        changed = conn.execute(
            "UPDATE dersler SET bolum = ? WHERE id = ? AND (? OR egitmen_id = ?)",
            (bolum, int(course_id), user["rol"] == "admin", user["id"]),
        ).rowcount
    require(changed, "Ders bulunamadı.", 404)
    return {"data": {"id": int(course_id), "bolum": bolum}}


@route("DELETE", r"/courses/(\d+)", TEACHERS)
def delete_course(req, user, course_id):
    course_id = int(course_id)
    with db(write=True) as conn:
        row = conn.execute("SELECT egitmen_id FROM dersler WHERE id = ?", (course_id,)).fetchone()
        require(row and (user["rol"] == "admin" or row["egitmen_id"] == user["id"]), "Ders bulunamadı.", 404)
        used = conn.execute("SELECT 1 FROM sinavlar WHERE ders_id = ?", (course_id,)).fetchone()
        require(not used, "Bu derse bağlı sınavlar var. Önce sınavları silin.", 409)
        conn.execute("DELETE FROM dersler WHERE id = ?", (course_id,))
    return {"deleted_id": course_id}


# --- Sınavlar ve cevap anahtarı ---
@route("GET", "/exams")
def list_exams(req, user):
    exams = query(
        """SELECT s.*, d.ders_kodu, d.ders_adi, d.bolum, k.ad_soyad AS egitmen_adi,
                  COUNT(r.id) AS okunan_kagit,
                  COALESCE(ROUND(AVG(CAST(r.puan AS REAL)), 2), 0) AS ortalama_puan
           FROM sinavlar s
           JOIN dersler d ON d.id = s.ders_id
           LEFT JOIN kullanicilar k ON k.id = s.olusturan_id
           LEFT JOIN sinav_sonuclari r ON r.sinav_id = s.id
           WHERE ? OR s.olusturan_id = ?
           GROUP BY s.id
           ORDER BY s.id DESC""",
        sees_all_exams(user), user["id"],
    )
    with db() as conn:
        return {"data": [{**e, "cevap_anahtari": get_answer_key(conn, e["id"])} for e in exams]}


def find_or_create_course(conn, user: dict, ders_id: int, ders_adi: str, ders_kodu: str, bolum: str) -> int:
    if ders_id:
        found = conn.execute(
            "SELECT 1 FROM dersler WHERE id = ? AND (? OR egitmen_id = ?)", (ders_id, user["rol"] == "admin", user["id"])
        ).fetchone()
        require(found, "Sınav oluşturulamadı: ders bulunamadı.")
        return ders_id
    # Öğretmenin o bölümde aynı adlı dersi varsa onu kullan, yoksa dersi oluştur
    same = [
        c for c in conn.execute("SELECT * FROM dersler WHERE egitmen_id = ?", (user["id"],))
        if tr_lower(c["ders_adi"]) == tr_lower(ders_adi) and ders_kodu in ("", c["ders_kodu"])
    ]
    for course in same:
        if not bolum or tr_lower(course["bolum"]) == tr_lower(bolum):
            return course["id"]
    for course in same:
        if not course["bolum"]:  # Bölümü boş bırakılmış ders, yazılan bölüme bağlanır
            conn.execute("UPDATE dersler SET bolum = ? WHERE id = ?", (bolum, course["id"]))
            return course["id"]
    return insert(conn, "dersler", ders_kodu=ders_kodu, ders_adi=ders_adi, bolum=bolum, egitmen_id=user["id"])


@route("POST", "/exams", TEACHERS)
def create_exam(req, user):
    body = req.body()
    ders_id, ders_adi = to_int(body.get("ders_id")), text(body, "ders_adi")
    sinav_tarihi = text(body, "sinav_tarihi") or datetime.now().strftime("%Y-%m-%d")
    key = option_list(body.get("cevap_anahtari"))
    sinav_turu = text(body, "sinav_turu")
    exam = {
        "sinav_adi": text(body, "sinav_adi") or EXAM_TYPES.get(sinav_turu, ""),
        "sinav_turu": sinav_turu,
        "donem": text(body, "donem"),
        "sinif": to_int(body.get("sinif")),
        "akademik_yil": text(body, "akademik_yil") or academic_year(sinav_tarihi),
        "kitapcik": text(body, "kitapcik").upper() or "A",
        "soru_sayisi": len(key),
        "yanlis_goturme_orani": to_int(body.get("yanlis_goturme_orani", 4), -1),
    }
    years = re.fullmatch(r"(\d{4})-(\d{4})", exam["akademik_yil"])
    require(ders_id or len(ders_adi) >= 2, "Ders adı zorunludur.")
    require(sinav_turu in EXAM_TYPES, "Geçerli bir sınav türü seçin.")
    require(exam["donem"] in TERMS, "Dönem güz, bahar veya yaz olmalıdır.")
    require(1 <= exam["sinif"] <= 4, "Sınıf 1 ile 4 arasında olmalıdır.")
    require(years and int(years[2]) == int(years[1]) + 1, "Akademik yıl 2026-2027 biçiminde olmalıdır.")
    require(exam["kitapcik"] in BOOKLETS, "Kitapçık A, B, C veya D olmalıdır.")
    require(MIN_QUESTIONS <= len(key) <= MAX_QUESTIONS, f"Soru sayısı {MIN_QUESTIONS} ile {MAX_QUESTIONS} arasında olmalıdır.")
    require(VALID_OPTIONS.issuperset(key), "Cevap anahtarı yalnızca A, B, C, D, E şıklarından oluşabilir.")
    require(exam["yanlis_goturme_orani"] in (0, 3, 4), "yanlis_goturme_orani 0, 3 veya 4 olmalıdır.")

    with db(write=True) as conn:
        ders_id = find_or_create_course(conn, user, ders_id, ders_adi, text(body, "ders_kodu").upper(), text(body, "bolum", 120))
        exam_id = insert(conn, "sinavlar", ders_id=ders_id, **exam, sinav_tarihi=sinav_tarihi, olusturan_id=user["id"])
        save_answer_key(conn, exam_id, key)
    return 201, {"data": {"id": exam_id, "ders_id": ders_id, **exam, "cevap_anahtari": key}}


@route("PUT", r"/exams/(\d+)/answer-key", TEACHERS)
def replace_answer_key(req, user, exam_id):
    key = option_list(req.body().get("cevap_anahtari"))
    require(
        MIN_QUESTIONS <= len(key) <= MAX_QUESTIONS and VALID_OPTIONS.issuperset(key),
        f"Geçersiz cevap anahtarı ({MIN_QUESTIONS}–{MAX_QUESTIONS} arası A-E).",
    )
    with db(write=True) as conn:
        exam_id = find_exam(conn, user, exam_id)["id"]
        conn.execute("UPDATE sinavlar SET soru_sayisi = ? WHERE id = ?", (len(key), exam_id))
        save_answer_key(conn, exam_id, key)
    return {"sinav_id": exam_id, "cevap_anahtari": key}


@route("DELETE", r"/exams/(\d+)", TEACHERS)
def delete_exam(req, user, exam_id):
    with db(write=True) as conn:
        exam_id = find_exam(conn, user, exam_id)["id"]
        papers = [r[0] for r in conn.execute("SELECT goruntu_id FROM sinav_sonuclari WHERE sinav_id = ?", (exam_id,))]
        conn.execute("DELETE FROM sinavlar WHERE id = ?", (exam_id,))
    remove_papers(papers)
    return {"deleted_id": exam_id}


# --- Form okuma ve değerlendirme ---
@route("POST", "/papers")
def save_paper(req, user):
    """Okutulan kağıdın görüntüsünü saklar; dönen kimlik değerlendirme isteğine eklenir."""
    prefix, _, data = str(req.body().get("goruntu", "")).partition(",")
    try:
        raw = base64.b64decode(data, validate=True) if prefix == "data:image/jpeg;base64" else b""
    except ValueError:
        raw = b""
    require(raw.startswith(b"\xff\xd8\xff") and len(raw) <= 4 * 1024 * 1024, "Kağıt görüntüsü geçersiz.")
    paper_id = uuid.uuid4().hex
    (PAPER_DIR / f"{paper_id}.jpg").write_bytes(raw)
    return 201, {"goruntu_id": paper_id}


@route("POST", "/exams/evaluate")
def evaluate(req, user):
    req.extra_headers = {"X-RateLimit-Limit": RATE_LIMIT_MAX, "X-RateLimit-Remaining": 0}
    req.extra_headers["X-RateLimit-Remaining"] = check_rate_limit(
        f"eval:{user['id']}", RATE_LIMIT_MAX, "Dakikada maksimum 60 değerlendirme sınırı aşıldı (HTTP 429 Too Many Requests)."
    )
    body = req.body()
    answers = option_list(body.get("cevaplar"))

    # Uzun süren okuma reddedilir; 100 sorudan uzun formların süresi daha fazladır
    duration_ms = to_int(body.get("islem_suresi_ms"), 120)
    timeout_ms = LONG_FORM_TIMEOUT_MS if len(answers) > 100 else EXECUTION_TIMEOUT_MS
    if body.get("simulate_timeout") or duration_ms > timeout_ms:
        raise ApiError(
            422,
            f"Optik form net algılanamadı ({timeout_ms} ms zaman aşımı). Lütfen ışık açısını değiştirerek tekrar deneyiniz.",
            code="OMR_TIMEOUT_422",
        )

    exam_id, okul_no = to_int(body.get("sinav_id")), text(body, "okul_no")
    source = text(body, "okuma_kaynagi")
    if source not in ("kamera", "dosya", "toplu_kuyruk", "simulasyon"):
        source = "dosya"
    require(exam_id > 0 and okul_no and answers, "sinav_id, okul_no ve cevaplar (dizi) zorunludur.")
    invalid = [a for a in answers if a not in VALID_STUDENT_ANSWERS]
    require(not invalid, f"Tanımsız şık karakteri tespit edildi: {invalid[:5]}. İzin verilenler: A-E, -, CIFT")

    with db(write=True) as conn:
        find_exam(conn, user, exam_id)
        return {"data": evaluate_and_save(
            conn, exam_id, okul_no, text(body, "ad_soyad"), answers, body.get("doluluk_oranlari"), duration_ms, source,
            body.get("goruntu_id"),
        )}


@route("POST", "/exams/bulk-evaluate")
def bulk_evaluate(req, user):
    body = req.body()
    exam_id, forms = to_int(body.get("sinav_id")), body.get("formlar", [])
    require(
        exam_id > 0 and isinstance(forms, list) and 1 <= len(forms) <= 500,
        "Geçerli sinav_id ve 1–500 arası formlar listesi gerekli.",
    )
    job_id = f"job-{uuid.uuid4().hex[:12]}"
    job = {
        "job_id": job_id, "sinav_id": exam_id, "olusturan_id": user["id"], "durum": "bekliyor", "toplam_form": len(forms),
        "islenen_form": 0, "basarili_form": 0, "hatali_form": 0,
    }
    with db(write=True) as conn:
        find_exam(conn, user, exam_id)
        insert(conn, "toplu_is_kuyrugu", **job)
    job.update(olusturma_tarihi=utc_now(), bitis_tarihi=None, sonuclar=[])
    with JOB_LOCK:
        JOB_STATE[job_id] = job
    response = {"job_id": job_id, "data": dict(job)}
    BULK_QUEUE.put((job_id, exam_id, forms))
    return 202, response


# --- Toplu okuma işleri ---
def live_job(user: dict, job_id: str) -> dict | None:
    """Sunucu açıldığından beri başlatılan işin anlık durumu; yoksa ya da başkasınınsa None."""
    with JOB_LOCK:
        job = JOB_STATE.get(job_id)
        return dict(job) if job and (user["rol"] == "admin" or job["olusturan_id"] == user["id"]) else None


@route("GET", "/jobs")
def list_jobs(req, user):
    return {"data": query(
        """SELECT job_id, sinav_id, durum, toplam_form, islenen_form, basarili_form, hatali_form, olusturma_tarihi, bitis_tarihi
           FROM toplu_is_kuyrugu WHERE ? OR olusturan_id = ?
           ORDER BY olusturma_tarihi DESC LIMIT 20""",
        user["rol"] == "admin", user["id"],
    )}


@route("GET", "/jobs/([a-zA-Z0-9_-]+)")
def get_job(req, user, job_id):
    job = live_job(user, job_id)
    if not job:
        rows = query(
            "SELECT * FROM toplu_is_kuyrugu WHERE job_id = ? AND (? OR olusturan_id = ?)", job_id, user["rol"] == "admin", user["id"]
        )
        require(rows, "İş (jobId) bulunamadı.", 404)
        job = {**rows[0], "sonuclar": json.loads(rows[0]["sonuc_ozeti"] or "[]")}
    return {"data": job}


@route("GET", "/jobs/([a-zA-Z0-9_-]+)/stream")
def stream_job(req, user, job_id):
    """İş bitene kadar ilerlemeyi canlı yayınlar (SSE)."""
    require(live_job(user, job_id), "İş (jobId) bulunamadı.", 404)
    req.send_head(200, "text/event-stream; charset=utf-8", {"Cache-Control": "no-cache", "Connection": "close"})
    for _ in range(240):
        job = live_job(user, job_id)
        req.wfile.write(f"data: {json.dumps(job, ensure_ascii=False)}\n\n".encode("utf-8"))
        req.wfile.flush()
        if job["durum"] in JOB_FINISHED:
            break
        time.sleep(0.15)


# --- Sonuçlar, analiz ve rapor ---
# Öğretmenin listesindeki ad, formda yazan addan önce gelir
RESULT_JOINS = """
    FROM sinav_sonuclari r
    JOIN sinavlar s ON s.id = r.sinav_id
    JOIN dersler d ON d.id = s.ders_id
    JOIN ogrenciler o ON o.id = r.ogrenci_id
    LEFT JOIN ogretmen_ogrencileri l ON l.egitmen_id = s.olusturan_id AND l.okul_no = o.okul_no"""


@route("GET", "/profile/readings")
def list_readings(req, user):
    """Profildeki okuma geçmişi; derece, öğrencinin o sınavdaki puan sırasıdır."""
    return {"data": query(
        f"""SELECT r.id, r.sinav_id, r.okunma_tarihi, r.dogru_sayisi, r.yanlis_sayisi, r.bos_sayisi,
                   r.net_sayisi, r.puan, o.okul_no, COALESCE(l.ad_soyad, o.ad_soyad) AS ad_soyad,
                   s.sinav_adi, s.donem, s.sinif, s.akademik_yil, d.ders_kodu, d.ders_adi, d.bolum,
                   RANK() OVER (PARTITION BY r.sinav_id ORDER BY CAST(r.puan AS REAL) DESC) AS derece,
                   COUNT(*) OVER (PARTITION BY r.sinav_id) AS katilan
            {RESULT_JOINS}
            WHERE ? OR s.olusturan_id = ?
            ORDER BY r.okunma_tarihi DESC, r.id DESC""",
        sees_all_exams(user), user["id"],
    )}


@route("GET", r"/results/(\d+)")
def get_result(req, user, result_id):
    """Bir öğrencinin kağıdı ve soru soru değerlendirmesi."""
    rows = query(
        f"""SELECT r.*, o.okul_no, COALESCE(l.ad_soyad, o.ad_soyad) AS ad_soyad,
                   s.sinav_adi, s.kitapcik, s.yanlis_goturme_orani, s.olusturan_id, d.ders_kodu, d.ders_adi, d.bolum
            {RESULT_JOINS} WHERE r.id = ?""",
        int(result_id),
    )
    owner_id = rows[0].pop("olusturan_id") if rows else None
    require(rows and (sees_all_exams(user) or owner_id == user["id"]), "Sonuç bulunamadı.", 404)
    res = rows[0]
    answers = query(
        """SELECT c.soru_no, c.isaretlenen_sik AS isaretlenen, c.dogru_mu, k.dogru_sik AS dogru_cevap
           FROM ogrenci_cevaplari c
           LEFT JOIN cevap_anahtari k ON k.sinav_id = c.sinav_id AND k.soru_no = c.soru_no
           WHERE c.sinav_id = ? AND c.ogrenci_id = ? ORDER BY c.soru_no""",
        res["sinav_id"], res["ogrenci_id"],
    )
    paper = paper_path(res.pop("goruntu_id"))
    return {"data": {
        **res,
        "detaylar": [{**a, "durum": answer_status(a["isaretlenen"], a["dogru_mu"])} for a in answers],
        "soru_sayisi": len(answers),
        "goruntu": "data:image/jpeg;base64," + base64.b64encode(paper.read_bytes()).decode() if paper else None,
    }}


def exam_results(user: dict, exam_id, columns: str) -> list[dict]:
    with db() as conn:
        find_exam(conn, user, exam_id)
    return query(
        f"""SELECT {columns} FROM sinav_sonuclari r JOIN ogrenciler o ON o.id = r.ogrenci_id
            WHERE r.sinav_id = ? ORDER BY CAST(r.puan AS REAL) DESC, r.okunma_tarihi DESC""",
        int(exam_id),
    )


@route("GET", r"/exams/(\d+)/results")
def list_results(req, user, exam_id):
    return {"data": exam_results(user, exam_id, "r.*, o.okul_no, o.ad_soyad, o.sube")}


@route("GET", r"/exams/(\d+)/analytics")
def exam_analytics(req, user, exam_id):
    results = exam_results(user, exam_id, "r.puan, r.net_sayisi, r.islem_suresi_ms")
    puanlar = [float(r["puan"]) for r in results]
    n = len(results)
    mean = lambda values, digits=2: round(sum(values) / n, digits) if n else 0.0
    ortalama = mean(puanlar)
    dagilim = Counter(min(4, int(p // 20)) for p in puanlar)

    # Madde analizi: her sorunun doğru, yanlış, boş ve çift sayısı
    items = query(
        """SELECT ca.soru_no, ca.dogru_sik, COUNT(oc.id) AS toplam,
                  COALESCE(SUM(oc.dogru_mu = 1), 0) AS dogru,
                  COALESCE(SUM(oc.isaretlenen_sik = '-'), 0) AS bos,
                  COALESCE(SUM(oc.isaretlenen_sik = 'CIFT'), 0) AS cift
           FROM cevap_anahtari ca
           LEFT JOIN ogrenci_cevaplari oc ON oc.sinav_id = ca.sinav_id AND oc.soru_no = ca.soru_no
           WHERE ca.sinav_id = ?
           GROUP BY ca.soru_no, ca.dogru_sik ORDER BY ca.soru_no""",
        int(exam_id),
    )
    for item in items:
        toplam = item.pop("toplam")
        item["yanlis"] = toplam - item["dogru"] - item["bos"] - item["cift"]
        item["basari_yuzdesi"] = round(item["dogru"] / toplam * 100, 1) if toplam else 0.0

    exam = query("SELECT s.*, d.ders_kodu, d.ders_adi FROM sinavlar s JOIN dersler d ON d.id = s.ders_id WHERE s.id = ?", int(exam_id))
    return {"data": {
        "sinav": exam[0],
        "ozet": {
            "katilimci": n,
            "ortalama_puan": ortalama,
            "ortalama_net": mean([float(r["net_sayisi"]) for r in results]),
            "en_yuksek_puan": max(puanlar, default=0.0),
            "en_dusuk_puan": min(puanlar, default=0.0),
            "standart_sapma": round((sum((p - ortalama) ** 2 for p in puanlar) / n) ** 0.5, 2) if n > 1 else 0.0,
            "basari_orani": round(sum(p >= 50 for p in puanlar) / n * 100, 1) if n else 0.0,
            "ortalama_okuma_ms": mean([r["islem_suresi_ms"] for r in results], 1),
        },
        "dagilim": {
            "etiketler": ["0-19", "20-39", "40-59", "60-79", "80-100"],
            "sayilar": [dagilim[i] for i in range(5)],
        },
        "madde_analizi": items,
    }}


@route("GET", r"/exams/(\d+)/export/csv")
def export_csv(req, user, exam_id):
    rows = exam_results(
        user, exam_id,
        """o.okul_no, o.ad_soyad, o.sube, r.dogru_sayisi, r.yanlis_sayisi, r.bos_sayisi,
           r.cift_isaret_sayisi, r.net_sayisi, r.puan, r.okuma_kaynagi, r.okunma_tarihi""",
    )
    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";")
    writer.writerow(["Okul No", "Ad Soyad", "Şube", "Doğru", "Yanlış", "Boş", "Çift İşaret", "Net", "Puan", "Kaynak", "Tarih"])
    writer.writerows(r.values() for r in rows)
    # Baştaki BOM sayesinde Excel Türkçe harfleri doğru açar
    req.send_bytes(
        200, ("\ufeff" + buf.getvalue()).encode("utf-8"), "text/csv; charset=utf-8",
        {"Content-Disposition": f'attachment; filename="sinav_{int(exam_id)}_sonuclar.csv"'},
    )


# --- Öğrenciler ve kayıtlar ---
@route("GET", "/profile/students")
def list_my_students(req, user):
    return {"data": query("SELECT id, okul_no, ad_soyad, bolum, sinif FROM ogretmen_ogrencileri WHERE egitmen_id = ?", user["id"])}


@route("POST", "/profile/students", TEACHERS)
def add_my_student(req, user):
    body = req.body()
    student = {
        "okul_no": text(body, "okul_no"),
        "ad_soyad": " ".join(text(body, "ad_soyad").split())[:120],
        "bolum": text(body, "bolum", 120),
        "sinif": to_int(body.get("sinif")),
    }
    require(len(student["ad_soyad"]) >= 3, "Ad soyad en az 3 karakter olmalıdır.")
    require(
        re.fullmatch(r"[0-9A-Za-z-]{3,20}", student["okul_no"]),
        "Okul numarası 3–20 karakter olmalı; yalnızca rakam, harf ve tire içerebilir.",
    )
    require(student["bolum"], "Öğrencinin bölümünü yazın.")
    require(1 <= student["sinif"] <= 4, "Sınıf 1 ile 4 arasında olmalıdır.")
    with db(True, "Bu okul numarası listenizde zaten var.") as conn:
        student_id = insert(conn, "ogretmen_ogrencileri", egitmen_id=user["id"], **student)
    return 201, {"data": {"id": student_id, **student}}


@route("DELETE", r"/profile/students/(\d+)", TEACHERS)
def remove_my_student(req, user, student_id):
    """Yalnızca listeden çıkarır; okutulmuş sınav sonuçları durur."""
    with db(write=True) as conn:
        removed = conn.execute(
            "DELETE FROM ogretmen_ogrencileri WHERE id = ? AND egitmen_id = ?", (int(student_id), user["id"])
        ).rowcount
    require(removed, "Öğrenci bulunamadı.", 404)
    return {}


@route("GET", "/students")
def list_students(req, user):
    return {"data": query(
        """SELECT * FROM ogrenciler o
           WHERE ? OR EXISTS (
               SELECT 1 FROM sinav_sonuclari r JOIN sinavlar s ON s.id = r.sinav_id
               WHERE r.ogrenci_id = o.id AND s.olusturan_id = ?)
           ORDER BY o.okul_no ASC""",
        sees_all_exams(user), user["id"],
    )}


@route("GET", "/logs", {"admin"})
def list_logs(req, user):
    limit = min(100, to_int(parse_qs(urlparse(req.path).query).get("limit", ["40"])[0], 40))
    with LOG_LOCK:
        return {"data": list(LOG_BUFFER)[:limit]}


# ==================== HTTP İSTEK İŞLEYİCİ ====================
MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}


class OptikAPIHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        pass  # Ekrana yazmak yerine write_log kullanılır

    # --- Yanıt gönderme ---
    def send_head(self, status: int, content_type: str, headers: dict):
        self.send_response(status)
        for name, value in {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
            "Access-Control-Expose-Headers": "X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After",
            **({"Content-Type": content_type} if content_type else {}),
            **headers,
        }.items():
            self.send_header(name, str(value))
        self.end_headers()

    def send_bytes(self, status: int, data: bytes, content_type: str, headers: dict):
        self.send_head(status, content_type, {"Content-Length": len(data), **headers})
        self.wfile.write(data)

    def send_json(self, status: int, data: dict, headers: dict | None = None):
        self._drain_body()
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_bytes(
            status, payload, "application/json; charset=utf-8", {"Cache-Control": "no-store", **self.extra_headers, **(headers or {})}
        )

    # --- İstek gövdesi ---
    def _drain_body(self):
        # Gövdesi okunmadan reddedilen istekler, aynı bağlantıdaki sonraki isteği bozmasın
        length = to_int(self.headers.get("Content-Length"))
        if self.body_read or length <= 0:
            return
        if length > MAX_PAYLOAD_BYTES:
            self.close_connection = True
        else:
            self.rfile.read(length)

    def body(self) -> dict:
        length = to_int(self.headers.get("Content-Length", 0), -1)
        require(length >= 0, "Geçersiz Content-Length başlığı.")
        require(length <= MAX_PAYLOAD_BYTES, "İstek boyutu 10 MB sınırını aşıyor (HTTP 413 Payload Too Large).", 413)
        if not length:
            return {}
        self.body_read = True
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except ValueError:
            raise ApiError(400, "Geçersiz JSON gövdesi.") from None
        require(isinstance(body, dict), "JSON gövdesi bir nesne olmalıdır.")
        return body

    # --- Yönlendirme ---
    def _authorize(self, roles) -> dict | None:
        if roles is PUBLIC:
            return None
        scheme, _, token = self.headers.get("Authorization", "").partition(" ")
        claims = decode_jwt(token.strip(), "access") if scheme == "Bearer" else None
        # Rol ve hesap durumu her istekte veritabanından okunur (pasif hesabın token'ı geçersizdir)
        user = active_user(claims.get("id")) if claims else None
        require(user, "Yetkisiz erişim. Lütfen giriş yapın (JWT Bearer Token gerekli).", 401)
        if roles and user["rol"] not in roles:
            raise ApiError(403, f"Bu işlem için yetkiniz yok. Gerekli rol: {', '.join(sorted(roles))}.")
        return user

    def _handle_api(self, path: str) -> int:
        """İsteği ilgili fonksiyona iletir ve gönderilen HTTP kodunu döndürür."""
        try:
            for method, pattern, roles, func in ROUTES:
                match = pattern.fullmatch(path)
                if match and method == self.command:
                    result = func(self, self._authorize(roles), *match.groups())
                    status, data = result if isinstance(result, tuple) else (200, result)
                    if data is not None:  # None: fonksiyon yanıtı kendisi gönderdi (CSV, canlı yayın)
                        self.send_json(status, {"success": True, **data})
                    return status
            raise ApiError(404, f"Endpoint bulunamadı: {self.command} {path}")
        except ApiError as err:
            self.send_json(err.status, {"success": False, "error": str(err), **err.extra}, err.headers)
            return err.status

    def _dispatch(self):
        t0 = time.perf_counter()
        path = urlparse(self.path).path.rstrip("/") or "/"
        self.body_read, self.extra_headers, status = False, {}, 500
        try:
            if self.command == "GET" and not path.startswith("/api/"):
                self._serve_static(path)
            else:
                status = self._handle_api(path)
        except Exception as exc:
            write_log("ERROR", "unhandled_exception", method=self.command, path=path, error=str(exc))
            self.send_json(500, {"success": False, "error": f"Sunucu hatası: {exc}"})
        finally:
            if path.startswith("/api/") and path != "/api/v1/logs":
                duration = round((time.perf_counter() - t0) * 1000, 2)
                write_log(
                    "INFO", "http_request", method=self.command, path=path, status=status, duration_ms=duration, ip=self.client_address[0]
                )

    do_GET = do_POST = do_PUT = do_DELETE = _dispatch

    def do_OPTIONS(self):
        self.send_head(204, "", {"Content-Length": 0})

    def _serve_static(self, path: str):
        root = FRONTEND_DIR.resolve()
        file_path = (root / path.lstrip("/")).resolve()
        if path == "/sample-form.png" and SAMPLE_FORM_SRC.exists():
            file_path = SAMPLE_FORM_SRC
        elif not file_path.is_relative_to(root) or not file_path.is_file():
            file_path = root / "index.html"
        content_type = MIME_TYPES.get(file_path.suffix.lower(), "application/octet-stream")
        self.send_bytes(200, file_path.read_bytes(), content_type, {"Cache-Control": "no-cache"})


def main():
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), OptikAPIHandler)
    write_log("INFO", "server_started", host=HOST, port=PORT, db=str(DB_PATH))
    print("=" * 68)
    print("  TGÜ NİKSAR MYO — OPTİK SINAV OKUMA VE DEĞERLENDİRME SİSTEMİ v2.0")
    print("=" * 68)
    print(f"  Web Arayüzü : http://localhost:{PORT}")
    print(f"  REST API    : http://localhost:{PORT}/api/v1/health")
    print(f"  Veritabanı  : {DB_PATH}")
    print("  Durdurmak   : CTRL + C")
    print("=" * 68)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nSunucu kapatılıyor...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
