-- Çalışan sistemin (backend-python/server.py) güncel SQLite şeması
-- Sunucu bu tabloları ilk açılışta kendisi oluşturur.

CREATE TABLE cevap_anahtari (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sinav_id INTEGER NOT NULL REFERENCES sinavlar(id) ON DELETE CASCADE,
    soru_no INTEGER NOT NULL,
    dogru_sik TEXT NOT NULL CHECK(dogru_sik IN ('A','B','C','D','E')),
    puan_agirligi TEXT NOT NULL DEFAULT '1.00',
    UNIQUE(sinav_id, soru_no)
);

CREATE TABLE ogrenciler (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    okul_no TEXT NOT NULL UNIQUE,
    ad_soyad TEXT NOT NULL,
    sube TEXT DEFAULT '1. Şube',
    eposta TEXT NULL,
    olusturma_tarihi TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sinav_sonuclari (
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

CREATE TABLE ogrenci_cevaplari (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sinav_id INTEGER NOT NULL REFERENCES sinavlar(id) ON DELETE CASCADE,
    ogrenci_id INTEGER NOT NULL REFERENCES ogrenciler(id) ON DELETE CASCADE,
    soru_no INTEGER NOT NULL,
    isaretlenen_sik TEXT NOT NULL DEFAULT '-' CHECK(isaretlenen_sik IN ('A','B','C','D','E','-','CIFT')),
    dogru_mu INTEGER NOT NULL DEFAULT 0,
    doluluk_orani TEXT NOT NULL DEFAULT '0.00',
    UNIQUE(sinav_id, ogrenci_id, soru_no)
);

CREATE TABLE toplu_is_kuyrugu (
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

CREATE TABLE "kullanicilar" (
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
    );

CREATE TABLE "dersler" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ders_kodu TEXT NOT NULL DEFAULT '',
        ders_adi TEXT NOT NULL,
        bolum TEXT NOT NULL DEFAULT '',
        egitmen_id INTEGER NULL REFERENCES kullanicilar(id) ON DELETE SET NULL,
        olusturma_tarihi TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(egitmen_id, bolum, ders_kodu, ders_adi)
    );

CREATE TABLE "sinavlar" (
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
    );

CREATE TABLE ogretmen_ogrencileri (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    egitmen_id INTEGER NOT NULL REFERENCES kullanicilar(id) ON DELETE CASCADE,
    okul_no TEXT NOT NULL,
    ad_soyad TEXT NOT NULL,
    bolum TEXT NOT NULL DEFAULT '',
    sinif INTEGER NOT NULL DEFAULT 1 CHECK(sinif BETWEEN 1 AND 4),
    eklenme_tarihi TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(egitmen_id, okul_no)
);

CREATE UNIQUE INDEX idx_ogrenci_okul_no ON ogrenciler(okul_no);

CREATE INDEX idx_cevap_sinav_soru ON cevap_anahtari(sinav_id, soru_no);

CREATE INDEX idx_ogrenci_cevap_arama ON ogrenci_cevaplari(sinav_id, ogrenci_id);

CREATE INDEX idx_madde_analizi ON ogrenci_cevaplari(sinav_id, soru_no, dogru_mu);

CREATE INDEX idx_sonuc_sinav_puan ON sinav_sonuclari(sinav_id, puan);

CREATE INDEX idx_sinav_sahip ON sinavlar(olusturan_id, akademik_yil, donem, sinif);
