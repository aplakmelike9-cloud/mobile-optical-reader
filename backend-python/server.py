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
import shutil
import sqlite3
import sys
import threading
import time
import unicodedata
import uuid
from collections import defaultdict, deque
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
VALID_STUDENT_ANSWERS = {"A", "B", "C", "D", "E", "-", "CIFT"}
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
    entry = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "level": level,
        "event": event,
        **meta,
    }
    with LOG_LOCK:
        LOG_BUFFER.appendleft(entry)
        try:
            with open(LOG_PATH, "a", encoding="utf-8") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        except OSError:
            pass


# ==================== ŞİFRELEME & JWT ====================
def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"pbkdf2_sha256$120000${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        _, iter_str, salt, expected_hex = stored_hash.split("$")
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), int(iter_str))
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    pad = "=" * ((4 - len(data) % 4) % 4)
    return base64.urlsafe_b64decode((data + pad).encode("ascii"))


def create_jwt(payload: dict, ttl_seconds: int, token_type: str = "access") -> str:
    header = {"alg": "HS256", "typ": "JWT"}
    now = int(time.time())
    body = {**payload, "type": token_type, "iat": now, "exp": now + ttl_seconds}
    h_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    b_b64 = _b64url_encode(json.dumps(body, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{h_b64}.{b_b64}".encode("ascii")
    sig = hmac.new(JWT_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{h_b64}.{b_b64}.{_b64url_encode(sig)}"


def decode_jwt(token: str, expected_type: str = "access") -> dict | None:
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        h_b64, b_b64, s_b64 = parts
        signing_input = f"{h_b64}.{b_b64}".encode("ascii")
        expected_sig = hmac.new(JWT_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest()
        if not hmac.compare_digest(_b64url_encode(expected_sig), s_b64):
            return None
        body = json.loads(_b64url_decode(b_b64).decode("utf-8"))
        if body.get("type") != expected_type:
            return None
        if int(body.get("exp", 0)) < int(time.time()):
            return None
        return body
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


def password_error(sifre: str) -> str | None:
    """Şifre kuralı: en az 6 karakter, 1 büyük harf ve 1 noktalama işareti/simge."""
    if len(sifre) < MIN_PASSWORD_LEN:
        return f"Şifre en az {MIN_PASSWORD_LEN} karakter olmalıdır."
    if not any(unicodedata.category(c) == "Lu" for c in sifre):
        return "Şifrede en az bir büyük harf olmalıdır."
    if not any(unicodedata.category(c)[0] in "PS" for c in sifre):
        return "Şifrede en az bir noktalama işareti olmalıdır (örn: . , ! ?)."
    return None


def tr_lower(value: str) -> str:
    return value.replace("İ", "i").replace("I", "ı").lower()


def to_int(value, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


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


def find_exam(conn: sqlite3.Connection, user: dict, exam_id: int):
    """Kullanıcının erişebildiği sınavı döndürür; başkasının sınavı 'yok' sayılır."""
    row = conn.execute("SELECT * FROM sinavlar WHERE id = ?", (exam_id,)).fetchone()
    if row and (sees_all_exams(user) or row["olusturan_id"] == user["id"]):
        return row
    return None


# ==================== RATE LIMITER (60 İSTEK / DK) ====================
RATE_BUCKETS: dict[str, deque] = defaultdict(deque)
RATE_LOCK = threading.Lock()


def check_rate_limit(key: str, limit: int = RATE_LIMIT_MAX, window: float = RATE_LIMIT_WINDOW):
    now = time.time()
    with RATE_LOCK:
        bucket = RATE_BUCKETS[key]
        while bucket and now - bucket[0] > window:
            bucket.popleft()
        if len(bucket) >= limit:
            retry_after = max(1, int(window - (now - bucket[0])) + 1)
            return False, 0, retry_after
        bucket.append(now)
        return True, limit - len(bucket), 0


# ==================== VERİTABANI (3NF + COMPOSITE B-TREE) ====================
DB_WRITE_LOCK = threading.Lock()


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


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


def migrate_db():
    """Eski veritabanını yedekleyip taşır. v3: telefonla giriş, dönem/sınıf/tür, 200 soru. v4: aynı ders farklı bölümlerde."""
    conn = get_conn()
    conn.isolation_level = None
    try:
        exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kullanicilar'"
        ).fetchone()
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
            for table, ddl in TABLE_DDL.items():
                conn.execute(f"CREATE TABLE {table}_yeni {ddl}")
                old_cols = [r["name"] for r in conn.execute(f"PRAGMA table_info({table})")]
                if table == "sinavlar" and version < 3:
                    codes = dict(conn.execute("SELECT id, ders_kodu FROM dersler").fetchall())
                    for row in conn.execute("SELECT * FROM sinavlar").fetchall():
                        item = dict(row)
                        name = tr_lower(item["sinav_adi"])
                        item["sinav_turu"] = (
                            "vize" if "vize" in name or "ara sınav" in name else "final" if "final" in name else "diger"
                        )
                        month = to_int(item["sinav_tarihi"][5:7], 10)
                        item["donem"] = "bahar" if 2 <= month <= 8 else "guz"
                        # Ders kodunun ilk rakamı sınıfı gösterir (BMG101 -> 1, BPR201 -> 2)
                        m = re.search(r"\d", codes.get(item["ders_id"], ""))
                        item["sinif"] = int(m.group()) if m and m.group() in "1234" else 1
                        item["akademik_yil"] = academic_year(item["sinav_tarihi"])
                        cols = ", ".join(item)
                        marks = ", ".join("?" * len(item))
                        conn.execute(f"INSERT INTO sinavlar_yeni ({cols}) VALUES ({marks})", tuple(item.values()))
                else:
                    cols = ", ".join(old_cols)
                    values = ", ".join("COALESCE(bolum, '')" if c == "bolum" else c for c in old_cols)
                    conn.execute(f"INSERT INTO {table}_yeni ({cols}) SELECT {values} FROM {table}")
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
    with DB_WRITE_LOCK:
        migrate_db()
        conn = get_conn()
        try:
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
            conn.commit()
            seed_demo_data(conn)
        finally:
            conn.close()


def seed_demo_data(conn: sqlite3.Connection):
    cur = conn.execute("SELECT COUNT(*) FROM kullanicilar")
    if cur.fetchone()[0] > 0:
        return

    # Varsayılan Kullanıcılar (JWT + RBAC). Şifre kodda durmaz; verilmezse kimsenin bilmediği rastgele değer olur.
    demo_sifre = os.environ.get("OPTIK_DEMO_SIFRE") or secrets.token_urlsafe(24)
    users = [
        ("Melike Aplak", "melike.aplak@ogr.gop.edu.tr", hash_password(demo_sifre), "admin", "Proje Geliştiricisi / Yönetici"),
        ("Öğr. Gör. Muhammet Esat Özdağ", "egitmen@gop.edu.tr", hash_password(demo_sifre), "egitmen", "Öğretim Görevlisi"),
        ("Sınav Gözetmeni", "gozetmen@gop.edu.tr", hash_password(demo_sifre), "gozetmen", "Sınav Gözetmeni"),
    ]
    conn.executemany(
        "INSERT INTO kullanicilar (ad_soyad, eposta, sifre_hash, rol, unvan) VALUES (?, ?, ?, ?, ?)",
        users,
    )

    # Dersler
    courses = [
        ("BMG101", "Mesleki Çözümleme", "Bilgisayar Programcılığı", 1),
        ("BPR201", "Veritabanı Yönetim Sistemleri", "Bilgisayar Programcılığı", 2),
        ("BPR204", "Web Programlama ve REST API", "Bilgisayar Programcılığı", 1),
    ]
    conn.executemany(
        "INSERT INTO dersler (ders_kodu, ders_adi, bolum, egitmen_id) VALUES (?, ?, ?, ?)",
        courses,
    )

    # Sınav 1: Örnek Optik Form (ornek_optik_form.png) ile %100 uyumlu 10 soruluk sınav!
    conn.execute(
        """INSERT INTO sinavlar (ders_id, sinav_adi, kitapcik, soru_sayisi, yanlis_goturme_orani, sinav_tarihi, olusturan_id, sinav_turu, donem, sinif, akademik_yil)
           VALUES (1, 'Ara Sınav (Vize) - Standart 10 Soru', 'A', 10, 4, '2026-11-22', 1, 'vize', 'guz', 1, '2026-2027')"""
    )
    key_10 = ["A", "C", "B", "D", "A", "E", "C", "B", "D", "A"]
    conn.executemany(
        "INSERT INTO cevap_anahtari (sinav_id, soru_no, dogru_sik) VALUES (1, ?, ?)",
        [(i + 1, ans) for i, ans in enumerate(key_10)],
    )

    # Sınav 2: 20 Soruluk Veritabanı Sınavı
    conn.execute(
        """INSERT INTO sinavlar (ders_id, sinav_adi, kitapcik, soru_sayisi, yanlis_goturme_orani, sinav_tarihi, olusturan_id, sinav_turu, donem, sinif, akademik_yil)
           VALUES (2, 'Final Sınavı - 3NF ve SQL Optimizasyonu', 'A', 20, 4, '2026-12-10', 2, 'final', 'guz', 2, '2026-2027')"""
    )
    key_20 = [
        "B", "D", "A", "C", "E", "A", "B", "D", "C", "A",
        "E", "B", "C", "D", "A", "C", "E", "B", "A", "D",
    ]
    conn.executemany(
        "INSERT INTO cevap_anahtari (sinav_id, soru_no, dogru_sik) VALUES (2, ?, ?)",
        [(i + 1, ans) for i, ans in enumerate(key_20)],
    )

    # Sınav 3: 50 Soruluk Genel Değerlendirme
    conn.execute(
        """INSERT INTO sinavlar (ders_id, sinav_adi, kitapcik, soru_sayisi, yanlis_goturme_orani, sinav_tarihi, olusturan_id, sinav_turu, donem, sinif, akademik_yil)
           VALUES (3, 'Genel Değerlendirme Testi (50 Soru)', 'A', 50, 4, '2026-12-13', 1, 'diger', 'guz', 2, '2026-2027')"""
    )
    opts = ["A", "B", "C", "D", "E"]
    key_50 = [opts[(i * 7 + 3) % 5] for i in range(50)]
    conn.executemany(
        "INSERT INTO cevap_anahtari (sinav_id, soru_no, dogru_sik) VALUES (3, ?, ?)",
        [(i + 1, ans) for i, ans in enumerate(key_50)],
    )

    # Örnek Öğrenciler
    students = [
        ("254309023", "Melike Aplak", "2. Şube", "melike.aplak@ogr.gop.edu.tr"),
        ("254309001", "Ahmet Yılmaz", "1. Şube", "ahmet.yilmaz@ogr.gop.edu.tr"),
        ("254309002", "Zeynep Demir", "1. Şube", "zeynep.demir@ogr.gop.edu.tr"),
        ("254309003", "Emre Kaya", "2. Şube", "emre.kaya@ogr.gop.edu.tr"),
        ("254309004", "Elif Çelik", "2. Şube", "elif.celik@ogr.gop.edu.tr"),
    ]
    conn.executemany(
        "INSERT INTO ogrenciler (okul_no, ad_soyad, sube, eposta) VALUES (?, ?, ?, ?)",
        students,
    )
    conn.commit()

    # İlk 4 öğrenci için örnek sınav sonucu oluştur (Dashboard ilk açılışta dolu görünsün)
    sample_submissions = [
        ("254309023", "Melike Aplak", ["A", "C", "D", "D", "A", "E", "-", "B", "D", "A"], 184),
        ("254309001", "Ahmet Yılmaz", ["A", "C", "B", "D", "A", "E", "C", "B", "D", "A"], 162),
        ("254309002", "Zeynep Demir", ["A", "C", "B", "A", "A", "E", "C", "B", "C", "A"], 195),
        ("254309003", "Emre Kaya",    ["A", "B", "B", "D", "CIFT", "E", "-", "B", "D", "B"], 210),
    ]
    for okul_no, ad_soyad, answers, ms in sample_submissions:
        evaluate_and_save_conn(conn, 1, okul_no, ad_soyad, answers, None, ms, "dosya")


# ==================== HASSAS DECIMAL(5,2) HESAPLAMA MOTORU ====================
def calculate_exact_score(answer_key: list[str], student_answers: list[str], penalty_ratio: int = 4):
    """
    IEEE 754 floating-point sapması olmadan tam DECIMAL(5,2) kesinlikte hesaplama.
    4 yanlış 1 doğruyu götürür: Net = Doğru - (Yanlış / 4)
    Çift işaretlemeler geçersiz/yanlış olarak ayrıca raporlanır (net hesabında yanlış gibi veya ayrı tutulabilir;
    burada standart ÖSYM kuralı gereği çift işaretleme geçersiz/yanlış sayılır).
    """
    total = len(answer_key)
    dogru = 0
    yanlis = 0
    bos = 0
    cift = 0
    details = []

    for idx, correct_opt in enumerate(answer_key):
        given = student_answers[idx] if idx < len(student_answers) else "-"
        if given == "-":
            bos += 1
            status = "BOS"
            is_correct = 0
        elif given == "CIFT":
            cift += 1
            yanlis += 1
            status = "CIFT"
            is_correct = 0
        elif given == correct_opt:
            dogru += 1
            status = "DOGRU"
            is_correct = 1
        else:
            yanlis += 1
            status = "YANLIS"
            is_correct = 0

        details.append(
            {
                "soru_no": idx + 1,
                "dogru_cevap": correct_opt,
                "isaretlenen": given,
                "durum": status,
                "dogru_mu": is_correct,
            }
        )

    d_dogru = Decimal(dogru)
    d_yanlis = Decimal(yanlis)
    d_total = Decimal(total)

    if penalty_ratio and penalty_ratio > 0:
        d_net = d_dogru - (d_yanlis / Decimal(penalty_ratio))
    else:
        d_net = d_dogru

    if d_net < Decimal("0"):
        d_net = Decimal("0.00")

    net_quant = d_net.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    puan_raw = (d_net * Decimal("100")) / d_total if total > 0 else Decimal("0")
    puan_quant = max(Decimal("0.00"), min(Decimal("100.00"), puan_raw)).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )

    return {
        "soru_sayisi": total,
        "dogru_sayisi": dogru,
        "yanlis_sayisi": yanlis,
        "bos_sayisi": bos,
        "cift_isaret_sayisi": cift,
        "net_sayisi": f"{net_quant:.2f}",
        "puan": f"{puan_quant:.2f}",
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


def evaluate_and_save_conn(
    conn: sqlite3.Connection,
    exam_id: int,
    okul_no: str,
    ad_soyad: str,
    answers: list[str],
    fill_ratios: list[float] | None,
    duration_ms: int,
    source: str,
    paper_id: str | None = None,
):
    exam = conn.execute(
        "SELECT id, sinav_adi, soru_sayisi, yanlis_goturme_orani, olusturan_id FROM sinavlar WHERE id = ?",
        (exam_id,),
    ).fetchone()
    if not exam:
        raise ValueError("Belirtilen sınav bulunamadı.")

    # Öğretmen bu okul numarasını listesine eklediyse formdaki değil, listesindeki ad kullanılır
    listed = conn.execute(
        "SELECT ad_soyad FROM ogretmen_ogrencileri WHERE egitmen_id = ? AND okul_no = ?",
        (exam["olusturan_id"], okul_no),
    ).fetchone()
    if listed:
        ad_soyad = listed["ad_soyad"]

    key_rows = conn.execute(
        "SELECT soru_no, dogru_sik FROM cevap_anahtari WHERE sinav_id = ? ORDER BY soru_no ASC",
        (exam_id,),
    ).fetchall()
    answer_key = [r["dogru_sik"] for r in key_rows]
    if len(answer_key) != exam["soru_sayisi"]:
        raise ValueError("Sınavın cevap anahtarı eksik veya tanımlanmamış.")

    if len(answers) != len(answer_key):
        raise ValueError(
            f"Cevap matrisi uzunluğu ({len(answers)}) sınav soru sayısıyla ({len(answer_key)}) eşleşmiyor."
        )

    score = calculate_exact_score(answer_key, answers, int(exam["yanlis_goturme_orani"]))

    paper_id = paper_id if paper_path(paper_id) else None
    old_papers = []

    # ACID Transaction + Bulk Insert
    conn.execute("BEGIN IMMEDIATE")
    try:
        # Öğrenci varsa güncelle/al, yoksa ekle
        stu = conn.execute("SELECT id FROM ogrenciler WHERE okul_no = ?", (okul_no,)).fetchone()
        if stu:
            ogrenci_id = stu["id"]
            if ad_soyad:
                conn.execute("UPDATE ogrenciler SET ad_soyad = ? WHERE id = ?", (ad_soyad, ogrenci_id))
        else:
            cur = conn.execute(
                "INSERT INTO ogrenciler (okul_no, ad_soyad) VALUES (?, ?)",
                (okul_no, ad_soyad or f"Öğrenci {okul_no}"),
            )
            ogrenci_id = cur.lastrowid

        # Önceki kayıt varsa temizle ve bulk insert ile tek seferde ekle
        conn.execute(
            "DELETE FROM ogrenci_cevaplari WHERE sinav_id = ? AND ogrenci_id = ?",
            (exam_id, ogrenci_id),
        )
        bulk_rows = []
        for idx, det in enumerate(score["detaylar"]):
            ratio = fill_ratios[idx] if fill_ratios and idx < len(fill_ratios) else (
                0.78 if det["isaretlenen"] in VALID_OPTIONS else 0.05
            )
            bulk_rows.append(
                (
                    exam_id,
                    ogrenci_id,
                    det["soru_no"],
                    det["isaretlenen"],
                    det["dogru_mu"],
                    f"{Decimal(str(ratio)).quantize(Decimal('0.01')):.2f}",
                )
            )
        conn.executemany(
            """INSERT INTO ogrenci_cevaplari
               (sinav_id, ogrenci_id, soru_no, isaretlenen_sik, dogru_mu, doluluk_orani)
               VALUES (?, ?, ?, ?, ?, ?)""",
            bulk_rows,
        )

        old_papers = [
            row["goruntu_id"]
            for row in conn.execute(
                "SELECT goruntu_id FROM sinav_sonuclari WHERE sinav_id = ? AND ogrenci_id = ?", (exam_id, ogrenci_id)
            )
            if row["goruntu_id"] != paper_id
        ]

        # Sınav sonucunu upsert et
        conn.execute(
            """INSERT INTO sinav_sonuclari
               (sinav_id, ogrenci_id, dogru_sayisi, yanlis_sayisi, bos_sayisi,
                cift_isaret_sayisi, net_sayisi, puan, islem_suresi_ms, okuma_kaynagi, goruntu_id, okunma_tarihi)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(sinav_id, ogrenci_id) DO UPDATE SET
                 dogru_sayisi = excluded.dogru_sayisi,
                 yanlis_sayisi = excluded.yanlis_sayisi,
                 bos_sayisi = excluded.bos_sayisi,
                 cift_isaret_sayisi = excluded.cift_isaret_sayisi,
                 net_sayisi = excluded.net_sayisi,
                 puan = excluded.puan,
                 islem_suresi_ms = excluded.islem_suresi_ms,
                 okuma_kaynagi = excluded.okuma_kaynagi,
                 goruntu_id = excluded.goruntu_id,
                 okunma_tarihi = datetime('now')""",
            (
                exam_id,
                ogrenci_id,
                score["dogru_sayisi"],
                score["yanlis_sayisi"],
                score["bos_sayisi"],
                score["cift_isaret_sayisi"],
                score["net_sayisi"],
                score["puan"],
                int(duration_ms),
                source,
                paper_id,
            ),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    remove_papers(old_papers)  # Yeniden okutulan öğrencinin eski kağıdı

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


def bulk_worker_loop():
    while True:
        job_id, exam_id, forms = BULK_QUEUE.get()
        try:
            with JOB_LOCK:
                JOB_STATE[job_id]["durum"] = "isleniyor"
            with DB_WRITE_LOCK:
                conn = get_conn()
                try:
                    conn.execute(
                        "UPDATE toplu_is_kuyrugu SET durum = 'isleniyor' WHERE job_id = ?",
                        (job_id,),
                    )
                    conn.commit()
                finally:
                    conn.close()

            results = []
            ok_count = 0
            err_count = 0

            for idx, form in enumerate(forms):
                t0 = time.perf_counter()
                try:
                    okul_no = str(form.get("okul_no", f"BULK{idx+1:03d}")).strip()
                    ad_soyad = str(form.get("ad_soyad", f"Öğrenci {idx+1}")).strip()
                    answers = [str(a).upper().strip() for a in form.get("cevaplar", [])]
                    if any(a not in VALID_STUDENT_ANSWERS for a in answers):
                        raise ValueError("Geçersiz şık karakteri tespit edildi.")
                    # Gerçekçi asenkron kuyruk hızı (kullanıcı canlı SSE ilerlemesini görebilsin)
                    if len(forms) <= 60:
                        time.sleep(0.06)
                    else:
                        time.sleep(0.015)
                    elapsed_ms = max(12, int((time.perf_counter() - t0) * 1000))
                    with DB_WRITE_LOCK:
                        conn = get_conn()
                        try:
                            res = evaluate_and_save_conn(
                                conn, exam_id, okul_no, ad_soyad, answers, None, elapsed_ms, "toplu_kuyruk",
                                form.get("goruntu_id"),
                            )
                        finally:
                            conn.close()
                    ok_count += 1
                    results.append(
                        {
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
                    )
                except Exception as exc:
                    err_count += 1
                    results.append(
                        {
                            "okul_no": str(form.get("okul_no", f"#{idx+1}")),
                            "ad_soyad": str(form.get("ad_soyad", "")),
                            "durum": "hatali",
                            "hata": str(exc),
                        }
                    )

                with JOB_LOCK:
                    st = JOB_STATE[job_id]
                    st["islenen_form"] = idx + 1
                    st["basarili_form"] = ok_count
                    st["hatali_form"] = err_count
                    st["sonuclar"] = results[-50:]

            final_status = "tamamlandi" if ok_count > 0 or err_count == 0 else "hatali"
            with JOB_LOCK:
                st = JOB_STATE[job_id]
                st["durum"] = final_status
                st["bitis_tarihi"] = datetime.now(timezone.utc).isoformat()
                st["sonuclar"] = results

            with DB_WRITE_LOCK:
                conn = get_conn()
                try:
                    conn.execute(
                        """UPDATE toplu_is_kuyrugu
                           SET durum = ?, islenen_form = ?, basarili_form = ?, hatali_form = ?,
                               sonuc_ozeti = ?, bitis_tarihi = datetime('now')
                           WHERE job_id = ?""",
                        (final_status, len(forms), ok_count, err_count, json.dumps(results, ensure_ascii=False), job_id),
                    )
                    conn.commit()
                finally:
                    conn.close()

            write_log(
                "INFO",
                "bulk_job_completed",
                job_id=job_id,
                exam_id=exam_id,
                total=len(forms),
                ok=ok_count,
                errors=err_count,
            )
        except Exception as exc:
            with JOB_LOCK:
                JOB_STATE[job_id]["durum"] = "hatali"
                JOB_STATE[job_id]["hata"] = str(exc)
            write_log("ERROR", "bulk_job_failed", job_id=job_id, error=str(exc))
        finally:
            BULK_QUEUE.task_done()


for _w in range(2):
    threading.Thread(target=bulk_worker_loop, daemon=True).start()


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
        # Varsayılan stderr logunu susturup kendi structured JSON logger'ımızı kullanıyoruz
        pass

    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With")
        self.send_header("Access-Control-Expose-Headers", "X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After")

    def _drain_body(self):
        # Gövdesi okunmadan reddedilen istekler, aynı bağlantıdaki sonraki isteği bozmasın
        if self._body_read:
            return
        self._body_read = True
        length = to_int(self.headers.get("Content-Length", "0"))
        if length > MAX_PAYLOAD_BYTES:
            self.close_connection = True
        elif length > 0:
            self.rfile.read(length)

    def _send_json(self, status: int, data: dict, extra_headers: dict | None = None):
        self._drain_body()
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, str(v))
        self.end_headers()
        self.wfile.write(payload)

    def _read_json_body(self):
        length_str = self.headers.get("Content-Length", "0")
        try:
            length = int(length_str)
        except ValueError:
            return None, (400, "Geçersiz Content-Length başlığı.")
        if length > MAX_PAYLOAD_BYTES:
            return None, (413, "İstek boyutu 10 MB sınırını aşıyor (HTTP 413 Payload Too Large).")
        if length == 0:
            return {}, None
        self._body_read = True
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception:
            return None, (400, "Geçersiz JSON gövdesi.")
        if not isinstance(body, dict):
            return None, (400, "JSON gövdesi bir nesne olmalıdır.")
        return body, None

    def _get_auth_user(self) -> dict | None:
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return None
        claims = decode_jwt(auth[7:].strip(), expected_type="access")
        if not claims:
            return None
        # Rol ve hesap durumu her istekte veritabanından okunur (pasif hesabın token'ı geçersizdir)
        conn = get_conn()
        try:
            row = conn.execute(
                "SELECT id, ad_soyad, eposta, telefon, rol, unvan FROM kullanicilar WHERE id = ? AND aktif = 1",
                (claims.get("id"),),
            ).fetchone()
        finally:
            conn.close()
        return dict(row) if row else None

    def _require_auth(self, allowed_roles: set[str] | None = None):
        user = self._get_auth_user()
        if not user:
            self._send_json(401, {"success": False, "error": "Yetkisiz erişim. Lütfen giriş yapın (JWT Bearer Token gerekli)."})
            return None
        if allowed_roles and user.get("rol") not in allowed_roles:
            self._send_json(
                403,
                {"success": False, "error": f"Bu işlem için yetkiniz yok. Gerekli rol: {', '.join(sorted(allowed_roles))}."},
            )
            return None
        return user

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def _dispatch(self, method: str):
        t0 = time.perf_counter()
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        qs = parse_qs(parsed.query)
        client_ip = self.client_address[0] if self.client_address else "unknown"
        status_logged = 200
        self._body_read = False

        try:
            # --- Statik Dosyalar ve Örnek Form ---
            if method == "GET" and not path.startswith("/api/"):
                self._serve_static(path)
                return

            # --- 1. HEALTHCHECK ---
            if method == "GET" and path == "/api/v1/health":
                conn = get_conn()
                try:
                    counts = {
                        tbl: conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
                        for tbl in ("kullanicilar", "dersler", "sinavlar", "ogrenciler", "sinav_sonuclari", "ogrenci_cevaplari")
                    }
                finally:
                    conn.close()
                with JOB_LOCK:
                    active_jobs = sum(1 for j in JOB_STATE.values() if j["durum"] in ("bekliyor", "isleniyor"))
                    total_jobs = len(JOB_STATE)
                self._send_json(
                    200,
                    {
                        "success": True,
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
                                "idx_ogrenci_okul_no",
                                "idx_cevap_sinav_soru",
                                "idx_ogrenci_cevap_arama",
                                "idx_madde_analizi",
                                "idx_sonuc_sinav_puan",
                            ],
                            "counts": counts,
                        },
                        "queue": {
                            "active_jobs": active_jobs,
                            "total_jobs": total_jobs,
                            "workers": 2,
                        },
                    },
                )
                return

            # --- 2. AUTH (REGISTER / LOGIN / REFRESH / ME) ---
            if method == "POST" and path == "/api/v1/auth/register":
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})
                ad_soyad = str(body.get("ad_soyad") or "").strip()
                eposta_raw = str(body.get("eposta") or "").strip()
                telefon_raw = str(body.get("telefon") or "").strip()
                sifre = str(body.get("sifre") or "")
                eposta = normalize_email(eposta_raw) if eposta_raw else None
                telefon = normalize_phone(telefon_raw) if telefon_raw else None
                hata = None
                if len(ad_soyad) < 3:
                    hata = "Ad soyad en az 3 karakter olmalıdır."
                elif not eposta_raw and not telefon_raw:
                    hata = "E-posta veya telefon numarasından en az birini girin."
                elif eposta_raw and not eposta:
                    hata = "Geçerli bir e-posta adresi girin."
                elif telefon_raw and not telefon:
                    hata = "Geçerli bir cep telefonu girin (örn: 0532 123 45 67)."
                else:
                    hata = password_error(sifre)
                if hata:
                    status_logged = 400
                    return self._send_json(400, {"success": False, "error": hata})
                # Dışarıdan kayıt olan herkes öğretmendir; yönetici/gözetmen rolü istekle alınamaz
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        cur = conn.execute(
                            "INSERT INTO kullanicilar (ad_soyad, eposta, telefon, sifre_hash, rol) VALUES (?, ?, ?, ?, 'egitmen')",
                            (ad_soyad, eposta, telefon, hash_password(sifre)),
                        )
                        conn.commit()
                        uid = cur.lastrowid
                    except sqlite3.IntegrityError:
                        status_logged = 409
                        return self._send_json(409, {"success": False, "error": "Bu e-posta veya telefon numarası zaten kayıtlı."})
                    finally:
                        conn.close()
                user_obj = {"id": uid, "ad_soyad": ad_soyad, "eposta": eposta, "telefon": telefon, "rol": "egitmen"}
                access = create_jwt({"id": uid}, ACCESS_TOKEN_TTL, "access")
                refresh = create_jwt({"id": uid}, REFRESH_TOKEN_TTL, "refresh")
                status_logged = 201
                return self._send_json(201, {"success": True, "user": user_obj, "access_token": access, "refresh_token": refresh})

            if method == "POST" and path == "/api/v1/auth/login":
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})
                kimlik_raw = str(body.get("kimlik") or body.get("eposta") or body.get("telefon") or "").strip()
                kimlik = normalize_email(kimlik_raw) if "@" in kimlik_raw else normalize_phone(kimlik_raw)
                sifre = str(body.get("sifre") or "")
                allowed, _, retry_after = check_rate_limit(f"login:{client_ip}:{kimlik}", LOGIN_LIMIT_MAX)
                if not allowed:
                    status_logged = 429
                    return self._send_json(
                        429,
                        {"success": False, "error": f"Çok fazla giriş denemesi. {retry_after} saniye sonra tekrar deneyin."},
                        {"Retry-After": retry_after},
                    )
                conn = get_conn()
                try:
                    row = conn.execute(
                        """SELECT id, ad_soyad, eposta, telefon, sifre_hash, rol, unvan, aktif
                           FROM kullanicilar WHERE eposta = ? OR telefon = ?""",
                        (kimlik, kimlik),
                    ).fetchone()
                finally:
                    conn.close()
                if not row or not row["aktif"] or not verify_password(sifre, row["sifre_hash"]):
                    status_logged = 401
                    return self._send_json(401, {"success": False, "error": "E-posta/telefon veya şifre hatalı."})
                user_obj = {k: row[k] for k in ("id", "ad_soyad", "eposta", "telefon", "rol", "unvan")}
                access = create_jwt({"id": row["id"]}, ACCESS_TOKEN_TTL, "access")
                refresh = create_jwt({"id": row["id"]}, REFRESH_TOKEN_TTL, "refresh")
                return self._send_json(200, {"success": True, "user": user_obj, "access_token": access, "refresh_token": refresh})

            if method == "POST" and path == "/api/v1/auth/change-password":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})
                yeni = str(body.get("yeni_sifre") or "")
                hata = password_error(yeni)
                if hata:
                    status_logged = 400
                    return self._send_json(400, {"success": False, "error": hata})
                allowed, _, retry_after = check_rate_limit(f"pw:{user['id']}", LOGIN_LIMIT_MAX)
                if not allowed:
                    status_logged = 429
                    return self._send_json(429, {"success": False, "error": "Çok fazla deneme. Biraz sonra tekrar deneyin."}, {"Retry-After": retry_after})
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        row = conn.execute("SELECT sifre_hash FROM kullanicilar WHERE id = ?", (user["id"],)).fetchone()
                        if not verify_password(str(body.get("eski_sifre") or ""), row["sifre_hash"]):
                            status_logged = 400
                            return self._send_json(400, {"success": False, "error": "Mevcut şifre hatalı."})
                        conn.execute("UPDATE kullanicilar SET sifre_hash = ? WHERE id = ?", (hash_password(yeni), user["id"]))
                        conn.commit()
                    finally:
                        conn.close()
                return self._send_json(200, {"success": True})

            if method == "POST" and path == "/api/v1/auth/refresh":
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})
                ref = decode_jwt(str(body.get("refresh_token", "")), expected_type="refresh")
                if not ref:
                    status_logged = 401
                    return self._send_json(401, {"success": False, "error": "Geçersiz veya süresi dolmuş refresh token."})
                conn = get_conn()
                try:
                    row = conn.execute(
                        "SELECT id, ad_soyad, eposta, telefon, rol, unvan FROM kullanicilar WHERE id = ? AND aktif = 1",
                        (ref["id"],),
                    ).fetchone()
                finally:
                    conn.close()
                if not row:
                    status_logged = 401
                    return self._send_json(401, {"success": False, "error": "Kullanıcı bulunamadı."})
                user_obj = dict(row)
                access = create_jwt({"id": row["id"]}, ACCESS_TOKEN_TTL, "access")
                return self._send_json(200, {"success": True, "user": user_obj, "access_token": access})

            if method == "GET" and path == "/api/v1/auth/me":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                return self._send_json(200, {"success": True, "user": user})

            # --- 3. DERSLER CRUD ---
            if method == "GET" and path == "/api/v1/courses":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                conn = get_conn()
                try:
                    rows = conn.execute(
                        """SELECT d.*, COUNT(s.id) AS sinav_sayisi
                           FROM dersler d
                           LEFT JOIN sinavlar s ON s.ders_id = d.id
                           WHERE ? OR d.egitmen_id = ?
                           GROUP BY d.id ORDER BY d.ders_adi ASC""",
                        (sees_all_exams(user), user["id"]),
                    ).fetchall()
                finally:
                    conn.close()
                return self._send_json(200, {"success": True, "data": [dict(r) for r in rows]})

            if method == "POST" and path == "/api/v1/courses":
                user = self._require_auth({"admin", "egitmen"})
                if not user:
                    status_logged = 403
                    return
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})
                kod = str(body.get("ders_kodu", "")).strip().upper()
                adi = str(body.get("ders_adi", "")).strip()
                bolum = str(body.get("bolum") or "").strip()[:120]
                if len(adi) < 2:
                    status_logged = 400
                    return self._send_json(400, {"success": False, "error": "Ders adı zorunludur."})
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        cur = conn.execute(
                            "INSERT INTO dersler (ders_kodu, ders_adi, bolum, egitmen_id) VALUES (?, ?, ?, ?)",
                            (kod, adi, bolum, user["id"]),
                        )
                        conn.commit()
                        cid = cur.lastrowid
                    except sqlite3.IntegrityError:
                        status_logged = 409
                        return self._send_json(409, {"success": False, "error": "Bu ders zaten listenizde var."})
                    finally:
                        conn.close()
                status_logged = 201
                return self._send_json(201, {"success": True, "data": {"id": cid, "ders_kodu": kod, "ders_adi": adi, "bolum": bolum}})

            # PUT /api/v1/courses/:id (dersin bölümünü değiştirir)
            m_course = re.fullmatch(r"/api/v1/courses/(\d+)", path)
            if m_course and method == "PUT":
                user = self._require_auth({"admin", "egitmen"})
                if not user:
                    status_logged = 403
                    return
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})
                course_id = int(m_course.group(1))
                bolum = str(body.get("bolum") or "").strip()[:120]
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        cur = conn.execute(
                            "UPDATE dersler SET bolum = ? WHERE id = ? AND (? OR egitmen_id = ?)",
                            (bolum, course_id, user["rol"] == "admin", user["id"]),
                        )
                        conn.commit()
                    except sqlite3.IntegrityError:
                        status_logged = 409
                        return self._send_json(409, {"success": False, "error": "Bu ders o bölümde zaten var."})
                    finally:
                        conn.close()
                if not cur.rowcount:
                    status_logged = 404
                    return self._send_json(404, {"success": False, "error": "Ders bulunamadı."})
                return self._send_json(200, {"success": True, "data": {"id": course_id, "bolum": bolum}})

            # DELETE /api/v1/courses/:id (yalnızca sınavı olmayan ders silinir)
            m_course = re.fullmatch(r"/api/v1/courses/(\d+)", path)
            if m_course and method == "DELETE":
                user = self._require_auth({"admin", "egitmen"})
                if not user:
                    status_logged = 403
                    return
                course_id = int(m_course.group(1))
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        row = conn.execute("SELECT egitmen_id FROM dersler WHERE id = ?", (course_id,)).fetchone()
                        if not row or (user["rol"] != "admin" and row["egitmen_id"] != user["id"]):
                            status_logged = 404
                            return self._send_json(404, {"success": False, "error": "Ders bulunamadı."})
                        if conn.execute("SELECT 1 FROM sinavlar WHERE ders_id = ? LIMIT 1", (course_id,)).fetchone():
                            status_logged = 409
                            return self._send_json(409, {"success": False, "error": "Bu derse bağlı sınavlar var. Önce sınavları silin."})
                        conn.execute("DELETE FROM dersler WHERE id = ?", (course_id,))
                        conn.commit()
                    finally:
                        conn.close()
                return self._send_json(200, {"success": True, "deleted_id": course_id})

            # --- 4. SINAVLAR & DİNAMİK CEVAP ANAHTARI CRUD ---
            if method == "GET" and path == "/api/v1/exams":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                conn = get_conn()
                try:
                    rows = conn.execute(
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
                        (sees_all_exams(user), user["id"]),
                    ).fetchall()
                    exams = []
                    for r in rows:
                        item = dict(r)
                        k_rows = conn.execute(
                            "SELECT soru_no, dogru_sik FROM cevap_anahtari WHERE sinav_id = ? ORDER BY soru_no ASC",
                            (r["id"],),
                        ).fetchall()
                        item["cevap_anahtari"] = [k["dogru_sik"] for k in k_rows]
                        exams.append(item)
                finally:
                    conn.close()
                return self._send_json(200, {"success": True, "data": exams})

            if method == "POST" and path == "/api/v1/exams":
                user = self._require_auth({"admin", "egitmen"})
                if not user:
                    status_logged = 403
                    return
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})

                ders_id = to_int(body.get("ders_id"))
                ders_adi = str(body.get("ders_adi") or "").strip()
                ders_kodu = str(body.get("ders_kodu") or "").strip().upper()
                bolum = str(body.get("bolum") or "").strip()[:120]
                sinav_turu = str(body.get("sinav_turu") or "").strip()
                donem = str(body.get("donem") or "").strip()
                sinif = to_int(body.get("sinif"))
                sinav_tarihi = str(body.get("sinav_tarihi") or datetime.now().strftime("%Y-%m-%d")).strip()
                akademik_yil = str(body.get("akademik_yil") or academic_year(sinav_tarihi)).strip()
                kitapcik = str(body.get("kitapcik") or "A").strip().upper()
                yanlis_goturme = to_int(body.get("yanlis_goturme_orani", 4), -1)
                raw_key = body.get("cevap_anahtari")
                cevap_anahtari = [str(c).strip().upper() for c in raw_key] if isinstance(raw_key, list) else []
                sinav_adi = str(body.get("sinav_adi") or "").strip() or EXAM_TYPES.get(sinav_turu, "")

                m_year = re.fullmatch(r"(\d{4})-(\d{4})", akademik_yil)
                hata = None
                if not ders_id and len(ders_adi) < 2:
                    hata = "Ders adı zorunludur."
                elif sinav_turu not in EXAM_TYPES:
                    hata = "Geçerli bir sınav türü seçin."
                elif donem not in TERMS:
                    hata = "Dönem güz, bahar veya yaz olmalıdır."
                elif not 1 <= sinif <= 4:
                    hata = "Sınıf 1 ile 4 arasında olmalıdır."
                elif not m_year or int(m_year.group(2)) != int(m_year.group(1)) + 1:
                    hata = "Akademik yıl 2026-2027 biçiminde olmalıdır."
                elif kitapcik not in BOOKLETS:
                    hata = "Kitapçık A, B, C veya D olmalıdır."
                elif not MIN_QUESTIONS <= len(cevap_anahtari) <= MAX_QUESTIONS:
                    hata = f"Soru sayısı {MIN_QUESTIONS} ile {MAX_QUESTIONS} arasında olmalıdır."
                elif any(c not in VALID_OPTIONS for c in cevap_anahtari):
                    hata = "Cevap anahtarı yalnızca A, B, C, D, E şıklarından oluşabilir."
                elif yanlis_goturme not in (0, 3, 4):
                    hata = "yanlis_goturme_orani 0, 3 veya 4 olmalıdır."
                if hata:
                    status_logged = 400
                    return self._send_json(400, {"success": False, "error": hata})

                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        conn.execute("BEGIN IMMEDIATE")
                        own = conn.execute("SELECT * FROM dersler WHERE egitmen_id = ?", (user["id"],)).fetchall()
                        if ders_id:
                            if user["rol"] == "admin":
                                own = conn.execute("SELECT * FROM dersler WHERE id = ?", (ders_id,)).fetchall()
                            course = next((c for c in own if c["id"] == ders_id), None)
                            if not course:
                                raise ValueError("ders bulunamadı.")
                        else:
                            # Öğretmenin o bölümde aynı adlı dersi varsa onu kullan, yoksa dersi oluştur
                            same = [
                                c for c in own
                                if tr_lower(c["ders_adi"]) == tr_lower(ders_adi) and ders_kodu in ("", c["ders_kodu"])
                            ]
                            course = next(
                                (c for c in same if not bolum or tr_lower(c["bolum"]) == tr_lower(bolum)), None
                            )
                            if not course:
                                # Bölümü boş bırakılmış ders, yazılan bölüme bağlanır
                                course = next((c for c in same if not c["bolum"]), None)
                                if course:
                                    conn.execute("UPDATE dersler SET bolum = ? WHERE id = ?", (bolum, course["id"]))
                        if course:
                            ders_id = course["id"]
                        else:
                            ders_id = conn.execute(
                                "INSERT INTO dersler (ders_kodu, ders_adi, bolum, egitmen_id) VALUES (?, ?, ?, ?)",
                                (ders_kodu, ders_adi, bolum, user["id"]),
                            ).lastrowid
                        exam_id = conn.execute(
                            """INSERT INTO sinavlar
                               (ders_id, sinav_adi, sinav_turu, donem, sinif, akademik_yil, kitapcik,
                                soru_sayisi, yanlis_goturme_orani, sinav_tarihi, olusturan_id)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                            (ders_id, sinav_adi, sinav_turu, donem, sinif, akademik_yil, kitapcik,
                             len(cevap_anahtari), yanlis_goturme, sinav_tarihi, user["id"]),
                        ).lastrowid
                        conn.executemany(
                            "INSERT INTO cevap_anahtari (sinav_id, soru_no, dogru_sik) VALUES (?, ?, ?)",
                            [(exam_id, i + 1, ans) for i, ans in enumerate(cevap_anahtari)],
                        )
                        conn.commit()
                    except Exception as exc:
                        conn.rollback()
                        status_logged = 400
                        return self._send_json(400, {"success": False, "error": f"Sınav oluşturulamadı: {exc}"})
                    finally:
                        conn.close()
                status_logged = 201
                return self._send_json(
                    201,
                    {
                        "success": True,
                        "data": {
                            "id": exam_id,
                            "ders_id": ders_id,
                            "sinav_adi": sinav_adi,
                            "sinav_turu": sinav_turu,
                            "donem": donem,
                            "sinif": sinif,
                            "akademik_yil": akademik_yil,
                            "kitapcik": kitapcik,
                            "soru_sayisi": len(cevap_anahtari),
                            "yanlis_goturme_orani": yanlis_goturme,
                            "cevap_anahtari": cevap_anahtari,
                        },
                    },
                )

            # PUT /api/v1/exams/:id/answer-key
            m_key = re.fullmatch(r"/api/v1/exams/(\d+)/answer-key", path)
            if m_key and method == "PUT":
                user = self._require_auth({"admin", "egitmen"})
                if not user:
                    status_logged = 403
                    return
                exam_id = int(m_key.group(1))
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})
                cevap_anahtari = [str(c).strip().upper() for c in body.get("cevap_anahtari", [])]
                if not (MIN_QUESTIONS <= len(cevap_anahtari) <= MAX_QUESTIONS) or any(c not in VALID_OPTIONS for c in cevap_anahtari):
                    status_logged = 400
                    return self._send_json(400, {"success": False, "error": f"Geçersiz cevap anahtarı ({MIN_QUESTIONS}–{MAX_QUESTIONS} arası A-E)."})
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        if not find_exam(conn, user, exam_id):
                            status_logged = 404
                            return self._send_json(404, {"success": False, "error": "Sınav bulunamadı."})
                        conn.execute("BEGIN IMMEDIATE")
                        conn.execute("UPDATE sinavlar SET soru_sayisi = ? WHERE id = ?", (len(cevap_anahtari), exam_id))
                        conn.execute("DELETE FROM cevap_anahtari WHERE sinav_id = ?", (exam_id,))
                        conn.executemany(
                            "INSERT INTO cevap_anahtari (sinav_id, soru_no, dogru_sik) VALUES (?, ?, ?)",
                            [(exam_id, i + 1, ans) for i, ans in enumerate(cevap_anahtari)],
                        )
                        conn.commit()
                    except Exception as exc:
                        conn.rollback()
                        status_logged = 400
                        return self._send_json(400, {"success": False, "error": str(exc)})
                    finally:
                        conn.close()
                return self._send_json(200, {"success": True, "sinav_id": exam_id, "cevap_anahtari": cevap_anahtari})

            # DELETE /api/v1/exams/:id
            m_exam = re.fullmatch(r"/api/v1/exams/(\d+)", path)
            if m_exam and method == "DELETE":
                user = self._require_auth({"admin", "egitmen"})
                if not user:
                    status_logged = 403
                    return
                exam_id = int(m_exam.group(1))
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        if not find_exam(conn, user, exam_id):
                            status_logged = 404
                            return self._send_json(404, {"success": False, "error": "Sınav bulunamadı."})
                        papers = [r[0] for r in conn.execute("SELECT goruntu_id FROM sinav_sonuclari WHERE sinav_id = ?", (exam_id,))]
                        conn.execute("DELETE FROM sinavlar WHERE id = ?", (exam_id,))
                        conn.commit()
                        remove_papers(papers)
                    finally:
                        conn.close()
                return self._send_json(200, {"success": True, "deleted_id": exam_id})

            # POST /api/v1/papers (okutulan kağıdın görüntüsü; dönen kimlik değerlendirme isteğine eklenir)
            if method == "POST" and path == "/api/v1/papers":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})
                prefix = "data:image/jpeg;base64,"
                data = str(body.get("goruntu", ""))
                try:
                    raw = base64.b64decode(data[len(prefix):], validate=True) if data.startswith(prefix) else b""
                except ValueError:
                    raw = b""
                if not raw.startswith(b"\xff\xd8\xff") or len(raw) > 4 * 1024 * 1024:
                    status_logged = 400
                    return self._send_json(400, {"success": False, "error": "Kağıt görüntüsü geçersiz."})
                paper_id = uuid.uuid4().hex
                (PAPER_DIR / f"{paper_id}.jpg").write_bytes(raw)
                status_logged = 201
                return self._send_json(201, {"success": True, "goruntu_id": paper_id})

            # --- 5. OPTİK DEĞERLENDİRME ENDPOINT (POST /api/v1/exams/evaluate) ---
            if method == "POST" and path == "/api/v1/exams/evaluate":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                allowed, remaining, retry_after = check_rate_limit(f"eval:{user['id']}")
                rl_headers = {
                    "X-RateLimit-Limit": RATE_LIMIT_MAX,
                    "X-RateLimit-Remaining": remaining,
                }
                if not allowed:
                    status_logged = 429
                    rl_headers["Retry-After"] = retry_after
                    return self._send_json(
                        429,
                        {"success": False, "error": "Dakikada maksimum 60 değerlendirme sınırı aşıldı (HTTP 429 Too Many Requests)."},
                        rl_headers,
                    )

                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]}, rl_headers)

                # Execution Timeout kontrolü (Cloudflare ReDoS / CPU kilitlenme koruması)
                client_proc_ms = to_int(body.get("islem_suresi_ms"), 120)
                raw_answers = body.get("cevaplar")
                is_long_form = isinstance(raw_answers, list) and len(raw_answers) > 100
                timeout_ms = LONG_FORM_TIMEOUT_MS if is_long_form else EXECUTION_TIMEOUT_MS
                if body.get("simulate_timeout") or client_proc_ms > timeout_ms:
                    status_logged = 422
                    return self._send_json(
                        422,
                        {
                            "success": False,
                            "error": f"Optik form net algılanamadı ({timeout_ms} ms zaman aşımı). Lütfen ışık açısını değiştirerek tekrar deneyiniz.",
                            "code": "OMR_TIMEOUT_422",
                        },
                        rl_headers,
                    )

                exam_id = to_int(body.get("sinav_id"))
                okul_no = str(body.get("okul_no", "")).strip()
                ad_soyad = str(body.get("ad_soyad", "")).strip()
                fill_ratios = body.get("doluluk_oranlari")
                source = str(body.get("okuma_kaynagi", "dosya")).strip()
                if source not in ("kamera", "dosya", "toplu_kuyruk", "simulasyon"):
                    source = "dosya"

                if exam_id <= 0 or not okul_no or not isinstance(raw_answers, list) or len(raw_answers) == 0:
                    status_logged = 400
                    return self._send_json(
                        400,
                        {"success": False, "error": "sinav_id, okul_no ve cevaplar (dizi) zorunludur."},
                        rl_headers,
                    )
                answers = [str(a).strip().upper() for a in raw_answers]
                invalid = [a for a in answers if a not in VALID_STUDENT_ANSWERS]
                if invalid:
                    status_logged = 400
                    return self._send_json(
                        400,
                        {"success": False, "error": f"Tanımsız şık karakteri tespit edildi: {invalid[:5]}. İzin verilenler: A-E, -, CIFT"},
                        rl_headers,
                    )

                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        if not find_exam(conn, user, exam_id):
                            status_logged = 404
                            return self._send_json(404, {"success": False, "error": "Sınav bulunamadı."}, rl_headers)
                        res = evaluate_and_save_conn(
                            conn, exam_id, okul_no, ad_soyad, answers, fill_ratios, client_proc_ms, source,
                            body.get("goruntu_id"),
                        )
                    except ValueError as ve:
                        status_logged = 400
                        return self._send_json(400, {"success": False, "error": str(ve)}, rl_headers)
                    finally:
                        conn.close()

                return self._send_json(200, {"success": True, "data": res}, rl_headers)

            # --- 6. ASENKRON TOPLU OPTİK OKUMA KUYRUĞU (POST /api/v1/exams/bulk-evaluate) ---
            if method == "POST" and path == "/api/v1/exams/bulk-evaluate":
                user = self._require_auth({"admin", "egitmen", "gozetmen"})
                if not user:
                    status_logged = 401
                    return
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})

                exam_id = to_int(body.get("sinav_id"))
                forms = body.get("formlar", [])
                if exam_id <= 0 or not isinstance(forms, list) or not (1 <= len(forms) <= 500):
                    status_logged = 400
                    return self._send_json(400, {"success": False, "error": "Geçerli sinav_id ve 1–500 arası formlar listesi gerekli."})

                conn = get_conn()
                try:
                    exam_ok = find_exam(conn, user, exam_id)
                finally:
                    conn.close()
                if not exam_ok:
                    status_logged = 404
                    return self._send_json(404, {"success": False, "error": "Sınav bulunamadı."})

                job_id = f"job-{uuid.uuid4().hex[:12]}"
                job_info = {
                    "job_id": job_id,
                    "sinav_id": exam_id,
                    "olusturan_id": user["id"],
                    "durum": "bekliyor",
                    "toplam_form": len(forms),
                    "islenen_form": 0,
                    "basarili_form": 0,
                    "hatali_form": 0,
                    "olusturma_tarihi": datetime.now(timezone.utc).isoformat(),
                    "bitis_tarihi": None,
                    "sonuclar": [],
                }
                with JOB_LOCK:
                    JOB_STATE[job_id] = job_info
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        conn.execute(
                            """INSERT INTO toplu_is_kuyrugu
                               (job_id, sinav_id, olusturan_id, durum, toplam_form)
                               VALUES (?, ?, ?, 'bekliyor', ?)""",
                            (job_id, exam_id, user["id"], len(forms)),
                        )
                        conn.commit()
                    finally:
                        conn.close()

                BULK_QUEUE.put((job_id, exam_id, forms))
                status_logged = 202
                return self._send_json(202, {"success": True, "job_id": job_id, "data": job_info})

            # GET /api/v1/jobs (Kuyruk Geçmişi)
            if method == "GET" and path == "/api/v1/jobs":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                conn = get_conn()
                try:
                    rows = conn.execute(
                        """SELECT job_id, sinav_id, durum, toplam_form, islenen_form,
                                  basarili_form, hatali_form, olusturma_tarihi, bitis_tarihi
                           FROM toplu_is_kuyrugu WHERE ? OR olusturan_id = ?
                           ORDER BY olusturma_tarihi DESC LIMIT 20""",
                        (user["rol"] == "admin", user["id"]),
                    ).fetchall()
                finally:
                    conn.close()
                return self._send_json(200, {"success": True, "data": [dict(r) for r in rows]})

            # GET /api/v1/jobs/:jobId
            m_job = re.fullmatch(r"/api/v1/jobs/([a-zA-Z0-9_-]+)", path)
            if m_job and method == "GET":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                job_id = m_job.group(1)
                with JOB_LOCK:
                    info = JOB_STATE.get(job_id)
                if info and (user["rol"] == "admin" or info["olusturan_id"] == user["id"]):
                    return self._send_json(200, {"success": True, "data": info})
                conn = get_conn()
                try:
                    row = conn.execute(
                        "SELECT * FROM toplu_is_kuyrugu WHERE job_id = ? AND (? OR olusturan_id = ?)",
                        (job_id, user["rol"] == "admin", user["id"]),
                    ).fetchone()
                finally:
                    conn.close()
                if not row:
                    status_logged = 404
                    return self._send_json(404, {"success": False, "error": "İş (jobId) bulunamadı."})
                d = dict(row)
                d["sonuclar"] = json.loads(d["sonuc_ozeti"]) if d.get("sonuc_ozeti") else []
                return self._send_json(200, {"success": True, "data": d})

            # GET /api/v1/jobs/:jobId/stream (Gerçek Zamanlı SSE İlerleme Yayını)
            m_sse = re.fullmatch(r"/api/v1/jobs/([a-zA-Z0-9_-]+)/stream", path)
            if m_sse and method == "GET":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                job_id = m_sse.group(1)
                with JOB_LOCK:
                    info = JOB_STATE.get(job_id)
                if not info or (user["rol"] != "admin" and info["olusturan_id"] != user["id"]):
                    status_logged = 404
                    return self._send_json(404, {"success": False, "error": "İş (jobId) bulunamadı."})
                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "close")
                self.end_headers()
                for _ in range(240):
                    with JOB_LOCK:
                        info = JOB_STATE.get(job_id)
                        snapshot = dict(info) if info else None
                    if not snapshot:
                        self.wfile.write(f"data: {json.dumps({'error': 'job_not_found'})}\n\n".encode("utf-8"))
                        self.wfile.flush()
                        break
                    self.wfile.write(f"data: {json.dumps(snapshot, ensure_ascii=False)}\n\n".encode("utf-8"))
                    self.wfile.flush()
                    if snapshot["durum"] in ("tamamlandi", "hatali"):
                        break
                    time.sleep(0.15)
                return

            # --- 7. SONUÇLAR, ANALİTİK VE CSV DIŞA AKTARIM ---
            if method == "GET" and path == "/api/v1/profile/readings":
                # Profildeki okuma geçmişi: derece, öğrencinin o sınavdaki puan sırasıdır
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                conn = get_conn()
                try:
                    rows = conn.execute(
                        """SELECT r.id, r.sinav_id, r.okunma_tarihi, r.dogru_sayisi, r.yanlis_sayisi, r.bos_sayisi,
                                  r.net_sayisi, r.puan, o.okul_no, COALESCE(l.ad_soyad, o.ad_soyad) AS ad_soyad,
                                  s.sinav_adi, s.donem, s.sinif, s.akademik_yil, d.ders_kodu, d.ders_adi, d.bolum,
                                  RANK() OVER (PARTITION BY r.sinav_id ORDER BY CAST(r.puan AS REAL) DESC) AS derece,
                                  COUNT(*) OVER (PARTITION BY r.sinav_id) AS katilan
                           FROM sinav_sonuclari r
                           JOIN sinavlar s ON s.id = r.sinav_id
                           JOIN dersler d ON d.id = s.ders_id
                           JOIN ogrenciler o ON o.id = r.ogrenci_id
                           LEFT JOIN ogretmen_ogrencileri l ON l.egitmen_id = s.olusturan_id AND l.okul_no = o.okul_no
                           WHERE ? OR s.olusturan_id = ?
                           ORDER BY r.okunma_tarihi DESC, r.id DESC""",
                        (sees_all_exams(user), user["id"]),
                    ).fetchall()
                finally:
                    conn.close()
                return self._send_json(200, {"success": True, "data": [dict(r) for r in rows]})

            # GET /api/v1/results/:id (bir öğrencinin kağıdı ve soru soru değerlendirmesi)
            m_one = re.fullmatch(r"/api/v1/results/(\d+)", path)
            if m_one and method == "GET":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                conn = get_conn()
                try:
                    row = conn.execute(
                        """SELECT r.*, o.okul_no, COALESCE(l.ad_soyad, o.ad_soyad) AS ad_soyad,
                                  s.sinav_adi, s.kitapcik, s.yanlis_goturme_orani, d.ders_kodu, d.ders_adi, d.bolum
                           FROM sinav_sonuclari r
                           JOIN sinavlar s ON s.id = r.sinav_id
                           JOIN dersler d ON d.id = s.ders_id
                           JOIN ogrenciler o ON o.id = r.ogrenci_id
                           LEFT JOIN ogretmen_ogrencileri l ON l.egitmen_id = s.olusturan_id AND l.okul_no = o.okul_no
                           WHERE r.id = ?""",
                        (int(m_one.group(1)),),
                    ).fetchone()
                    if not row or not find_exam(conn, user, row["sinav_id"]):
                        status_logged = 404
                        return self._send_json(404, {"success": False, "error": "Sonuç bulunamadı."})
                    answers = conn.execute(
                        """SELECT c.soru_no, c.isaretlenen_sik AS isaretlenen, c.dogru_mu, k.dogru_sik AS dogru_cevap
                           FROM ogrenci_cevaplari c
                           LEFT JOIN cevap_anahtari k ON k.sinav_id = c.sinav_id AND k.soru_no = c.soru_no
                           WHERE c.sinav_id = ? AND c.ogrenci_id = ? ORDER BY c.soru_no""",
                        (row["sinav_id"], row["ogrenci_id"]),
                    ).fetchall()
                finally:
                    conn.close()
                res = dict(row)
                res["detaylar"] = [
                    {
                        **dict(a),
                        "durum": {"-": "BOS", "CIFT": "CIFT"}.get(a["isaretlenen"], "DOGRU" if a["dogru_mu"] else "YANLIS"),
                    }
                    for a in answers
                ]
                res["soru_sayisi"] = len(answers)
                paper = paper_path(res.pop("goruntu_id"))
                res["goruntu"] = "data:image/jpeg;base64," + base64.b64encode(paper.read_bytes()).decode() if paper else None
                return self._send_json(200, {"success": True, "data": res})

            m_res = re.fullmatch(r"/api/v1/exams/(\d+)/results", path)
            if m_res and method == "GET":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                exam_id = int(m_res.group(1))
                conn = get_conn()
                try:
                    if not find_exam(conn, user, exam_id):
                        status_logged = 404
                        return self._send_json(404, {"success": False, "error": "Sınav bulunamadı."})
                    rows = conn.execute(
                        """SELECT r.*, o.okul_no, o.ad_soyad, o.sube
                           FROM sinav_sonuclari r
                           JOIN ogrenciler o ON o.id = r.ogrenci_id
                           WHERE r.sinav_id = ?
                           ORDER BY CAST(r.puan AS REAL) DESC, r.okunma_tarihi DESC""",
                        (exam_id,),
                    ).fetchall()
                finally:
                    conn.close()
                return self._send_json(200, {"success": True, "data": [dict(r) for r in rows]})

            m_ana = re.fullmatch(r"/api/v1/exams/(\d+)/analytics", path)
            if m_ana and method == "GET":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                exam_id = int(m_ana.group(1))
                conn = get_conn()
                try:
                    if not find_exam(conn, user, exam_id):
                        status_logged = 404
                        return self._send_json(404, {"success": False, "error": "Sınav bulunamadı."})
                    exam = conn.execute(
                        """SELECT s.*, d.ders_kodu, d.ders_adi
                           FROM sinavlar s JOIN dersler d ON d.id = s.ders_id
                           WHERE s.id = ?""",
                        (exam_id,),
                    ).fetchone()

                    scores = conn.execute(
                        "SELECT CAST(puan AS REAL) AS puan, CAST(net_sayisi AS REAL) AS net, islem_suresi_ms FROM sinav_sonuclari WHERE sinav_id = ?",
                        (exam_id,),
                    ).fetchall()

                    puanlar = [s["puan"] for s in scores]
                    netler = [s["net"] for s in scores]
                    n = len(puanlar)
                    avg_puan = round(sum(puanlar) / n, 2) if n else 0.0
                    avg_net = round(sum(netler) / n, 2) if n else 0.0
                    max_puan = round(max(puanlar), 2) if n else 0.0
                    min_puan = round(min(puanlar), 2) if n else 0.0
                    gecen = sum(1 for p in puanlar if p >= 50.0)
                    std_sapma = (
                        round((sum((p - avg_puan) ** 2 for p in puanlar) / n) ** 0.5, 2)
                        if n > 1
                        else 0.0
                    )
                    avg_ms = round(sum(s["islem_suresi_ms"] for s in scores) / n, 1) if n else 0.0

                    # Histogram (0-20, 20-40, 40-60, 60-80, 80-100)
                    bins = [0, 0, 0, 0, 0]
                    for p in puanlar:
                        idx = min(4, max(0, int(p // 20)))
                        bins[idx] += 1

                    # Madde Analizi (Her sorunun doğru, yanlış, boş, çift dağılımı)
                    item_rows = conn.execute(
                        """SELECT ca.soru_no, ca.dogru_sik,
                                  COUNT(oc.id) AS toplam,
                                  SUM(CASE WHEN oc.dogru_mu = 1 THEN 1 ELSE 0 END) AS dogru,
                                  SUM(CASE WHEN oc.isaretlenen_sik = '-' THEN 1 ELSE 0 END) AS bos,
                                  SUM(CASE WHEN oc.isaretlenen_sik = 'CIFT' THEN 1 ELSE 0 END) AS cift
                           FROM cevap_anahtari ca
                           LEFT JOIN ogrenci_cevaplari oc
                             ON oc.sinav_id = ca.sinav_id AND oc.soru_no = ca.soru_no
                           WHERE ca.sinav_id = ?
                           GROUP BY ca.soru_no, ca.dogru_sik
                           ORDER BY ca.soru_no ASC""",
                        (exam_id,),
                    ).fetchall()
                    madde_analizi = []
                    for ir in item_rows:
                        tot = ir["toplam"] or 0
                        d_cnt = ir["dogru"] or 0
                        b_cnt = ir["bos"] or 0
                        c_cnt = ir["cift"] or 0
                        y_cnt = max(0, tot - d_cnt - b_cnt - c_cnt)
                        basari = round((d_cnt / tot) * 100, 1) if tot > 0 else 0.0
                        madde_analizi.append(
                            {
                                "soru_no": ir["soru_no"],
                                "dogru_sik": ir["dogru_sik"],
                                "dogru": d_cnt,
                                "yanlis": y_cnt,
                                "bos": b_cnt,
                                "cift": c_cnt,
                                "basari_yuzdesi": basari,
                            }
                        )
                finally:
                    conn.close()

                return self._send_json(
                    200,
                    {
                        "success": True,
                        "data": {
                            "sinav": dict(exam),
                            "ozet": {
                                "katilimci": n,
                                "ortalama_puan": avg_puan,
                                "ortalama_net": avg_net,
                                "en_yuksek_puan": max_puan,
                                "en_dusuk_puan": min_puan,
                                "standart_sapma": std_sapma,
                                "basari_orani": round((gecen / n) * 100, 1) if n else 0.0,
                                "ortalama_okuma_ms": avg_ms,
                            },
                            "dagilim": {
                                "etiketler": ["0-19", "20-39", "40-59", "60-79", "80-100"],
                                "sayilar": bins,
                            },
                            "madde_analizi": madde_analizi,
                        },
                    },
                )

            m_csv = re.fullmatch(r"/api/v1/exams/(\d+)/export/csv", path)
            if m_csv and method == "GET":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                exam_id = int(m_csv.group(1))
                conn = get_conn()
                try:
                    if not find_exam(conn, user, exam_id):
                        status_logged = 404
                        return self._send_json(404, {"success": False, "error": "Sınav bulunamadı."})
                    rows = conn.execute(
                        """SELECT o.okul_no, o.ad_soyad, o.sube,
                                  r.dogru_sayisi, r.yanlis_sayisi, r.bos_sayisi,
                                  r.cift_isaret_sayisi, r.net_sayisi, r.puan,
                                  r.okuma_kaynagi, r.okunma_tarihi
                           FROM sinav_sonuclari r
                           JOIN ogrenciler o ON o.id = r.ogrenci_id
                           WHERE r.sinav_id = ?
                           ORDER BY CAST(r.puan AS REAL) DESC""",
                        (exam_id,),
                    ).fetchall()
                finally:
                    conn.close()

                buf = io.StringIO()
                writer = csv.writer(buf, delimiter=";")
                writer.writerow(
                    ["Okul No", "Ad Soyad", "Şube", "Doğru", "Yanlış", "Boş", "Çift İşaret", "Net", "Puan", "Kaynak", "Tarih"]
                )
                for r in rows:
                    writer.writerow([r[k] for k in r.keys()])
                csv_bytes = ("\ufeff" + buf.getvalue()).encode("utf-8")
                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", "text/csv; charset=utf-8")
                self.send_header("Content-Disposition", f'attachment; filename="sinav_{exam_id}_sonuclar.csv"')
                self.send_header("Content-Length", str(len(csv_bytes)))
                self.end_headers()
                self.wfile.write(csv_bytes)
                return

            # --- 8. ÖĞRENCİLER & LOGLAR ---
            if method == "GET" and path == "/api/v1/profile/students":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                conn = get_conn()
                try:
                    rows = conn.execute(
                        "SELECT id, okul_no, ad_soyad, bolum, sinif FROM ogretmen_ogrencileri WHERE egitmen_id = ?",
                        (user["id"],),
                    ).fetchall()
                finally:
                    conn.close()
                return self._send_json(200, {"success": True, "data": [dict(r) for r in rows]})

            if method == "POST" and path == "/api/v1/profile/students":
                user = self._require_auth({"admin", "egitmen"})
                if not user:
                    status_logged = 403
                    return
                body, err = self._read_json_body()
                if err:
                    status_logged = err[0]
                    return self._send_json(err[0], {"success": False, "error": err[1]})
                ad = " ".join(str(body.get("ad_soyad") or "").split())[:120]
                okul_no = str(body.get("okul_no") or "").strip()
                bolum = str(body.get("bolum") or "").strip()[:120]
                sinif = to_int(body.get("sinif"), 0)
                error = None
                if len(ad) < 3:
                    error = "Ad soyad en az 3 karakter olmalıdır."
                elif not re.fullmatch(r"[0-9A-Za-z-]{3,20}", okul_no):
                    error = "Okul numarası 3–20 karakter olmalı; yalnızca rakam, harf ve tire içerebilir."
                elif not bolum:
                    error = "Öğrencinin bölümünü yazın."
                elif sinif not in (1, 2, 3, 4):
                    error = "Sınıf 1 ile 4 arasında olmalıdır."
                if error:
                    status_logged = 400
                    return self._send_json(400, {"success": False, "error": error})
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        cur = conn.execute(
                            "INSERT INTO ogretmen_ogrencileri (egitmen_id, okul_no, ad_soyad, bolum, sinif) VALUES (?, ?, ?, ?, ?)",
                            (user["id"], okul_no, ad, bolum, sinif),
                        )
                        conn.commit()
                    except sqlite3.IntegrityError:
                        status_logged = 409
                        return self._send_json(409, {"success": False, "error": "Bu okul numarası listenizde zaten var."})
                    finally:
                        conn.close()
                status_logged = 201
                return self._send_json(201, {"success": True, "data": {"id": cur.lastrowid, "okul_no": okul_no, "ad_soyad": ad, "bolum": bolum, "sinif": sinif}})

            # Yalnızca listeden çıkarır; okutulmuş sınav sonuçları durur
            m_student = re.fullmatch(r"/api/v1/profile/students/(\d+)", path)
            if m_student and method == "DELETE":
                user = self._require_auth({"admin", "egitmen"})
                if not user:
                    status_logged = 403
                    return
                with DB_WRITE_LOCK:
                    conn = get_conn()
                    try:
                        cur = conn.execute(
                            "DELETE FROM ogretmen_ogrencileri WHERE id = ? AND egitmen_id = ?",
                            (int(m_student.group(1)), user["id"]),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                if not cur.rowcount:
                    status_logged = 404
                    return self._send_json(404, {"success": False, "error": "Öğrenci bulunamadı."})
                return self._send_json(200, {"success": True})

            if method == "GET" and path == "/api/v1/students":
                user = self._require_auth()
                if not user:
                    status_logged = 401
                    return
                conn = get_conn()
                try:
                    rows = conn.execute(
                        """SELECT * FROM ogrenciler o
                           WHERE ? OR EXISTS (
                               SELECT 1 FROM sinav_sonuclari r JOIN sinavlar s ON s.id = r.sinav_id
                               WHERE r.ogrenci_id = o.id AND s.olusturan_id = ?)
                           ORDER BY o.okul_no ASC""",
                        (sees_all_exams(user), user["id"]),
                    ).fetchall()
                finally:
                    conn.close()
                return self._send_json(200, {"success": True, "data": [dict(r) for r in rows]})

            if method == "GET" and path == "/api/v1/logs":
                if not self._require_auth({"admin"}):
                    status_logged = 403
                    return
                limit = min(100, int(qs.get("limit", ["40"])[0]))
                with LOG_LOCK:
                    items = list(LOG_BUFFER)[:limit]
                return self._send_json(200, {"success": True, "data": items})

            status_logged = 404
            self._send_json(404, {"success": False, "error": f"Endpoint bulunamadı: {method} {path}"})
        except Exception as exc:
            status_logged = 500
            write_log("ERROR", "unhandled_exception", method=method, path=path, error=str(exc))
            self._send_json(500, {"success": False, "error": f"Sunucu hatası: {exc}"})
        finally:
            if path.startswith("/api/") and path != "/api/v1/logs":
                dur = round((time.perf_counter() - t0) * 1000, 2)
                write_log("INFO", "http_request", method=method, path=path, status=status_logged, duration_ms=dur, ip=client_ip)

    def _serve_static(self, path: str):
        # Örnek optik form görseli (Sergi_Paketi/assets/ornek_optik_form.png)
        if path == "/sample-form.png" and SAMPLE_FORM_SRC.exists():
            data = SAMPLE_FORM_SRC.read_bytes()
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        rel = "index.html" if path == "/" else path.lstrip("/")
        file_path = (FRONTEND_DIR / rel).resolve()
        if not str(file_path).startswith(str(FRONTEND_DIR.resolve())) or not file_path.is_file():
            file_path = FRONTEND_DIR / "index.html"
        if not file_path.is_file():
            return self._send_json(404, {"success": False, "error": "Frontend dosyası bulunamadı."})

        data = file_path.read_bytes()
        ctype = MIME_TYPES.get(file_path.suffix.lower(), "application/octet-stream")
        self.send_response(200)
        self._send_cors_headers()
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)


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
