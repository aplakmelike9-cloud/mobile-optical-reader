-- ============================================================================
-- Kamera Tabanlı Mobil ve Web Optik Sınav Okuma ve Değerlendirme Sistemi
-- Veritabanı Şeması (MySQL 8.0+ / MariaDB - 3. Normal Form [3NF])
-- Hazırlayan: Melike Aplak (254309023) | TGÜ Niksar MYO
-- ============================================================================

CREATE DATABASE IF NOT EXISTS optik_okuma_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_turkish_ci;

USE optik_okuma_db;

-- 1. Kullanıcılar (JWT + RBAC: admin, egitmen, gozetmen)
CREATE TABLE IF NOT EXISTS kullanicilar (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ad_soyad VARCHAR(120) NOT NULL,
  eposta VARCHAR(160) NOT NULL,
  sifre_hash VARCHAR(255) NOT NULL,
  rol ENUM('admin', 'egitmen', 'gozetmen') NOT NULL DEFAULT 'egitmen',
  unvan VARCHAR(100) DEFAULT 'Öğretim Elemanı',
  aktif TINYINT(1) NOT NULL DEFAULT 1,
  olusturma_tarihi TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  guncelleme_tarihi TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY idx_kullanici_eposta (eposta)
) ENGINE=InnoDB;

-- 2. Dersler (1:N -> sinavlar)
CREATE TABLE IF NOT EXISTS dersler (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ders_kodu VARCHAR(24) NOT NULL,
  ders_adi VARCHAR(150) NOT NULL,
  bolum VARCHAR(150) DEFAULT 'Bilgisayar Programcılığı',
  egitmen_id INT UNSIGNED NULL,
  olusturma_tarihi TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY idx_ders_kodu (ders_kodu),
  CONSTRAINT fk_ders_egitmen FOREIGN KEY (egitmen_id)
    REFERENCES kullanicilar(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 3. Sınavlar (1:1 -> cevap_anahtari seti, 1:N -> sinav_sonuclari)
CREATE TABLE IF NOT EXISTS sinavlar (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ders_id INT UNSIGNED NOT NULL,
  sinav_adi VARCHAR(160) NOT NULL,
  kitapcik CHAR(1) NOT NULL DEFAULT 'A',
  soru_sayisi TINYINT UNSIGNED NOT NULL,
  yanlis_goturme_orani TINYINT UNSIGNED NOT NULL DEFAULT 4 COMMENT '0=Goturmez, 3=3Y1D, 4=4Y1D',
  sinav_tarihi DATE NOT NULL,
  olusturan_id INT UNSIGNED NULL,
  olusturma_tarihi TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sinav_ders (ders_id),
  CONSTRAINT fk_sinav_ders FOREIGN KEY (ders_id)
    REFERENCES dersler(id) ON DELETE CASCADE,
  CONSTRAINT fk_sinav_olusturan FOREIGN KEY (olusturan_id)
    REFERENCES kullanicilar(id) ON DELETE SET NULL,
  CONSTRAINT chk_soru_sayisi CHECK (soru_sayisi BETWEEN 5 AND 100)
) ENGINE=InnoDB;

-- 4. Dinamik Cevap Anahtarı (Composite B-Tree Index)
CREATE TABLE IF NOT EXISTS cevap_anahtari (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sinav_id INT UNSIGNED NOT NULL,
  soru_no TINYINT UNSIGNED NOT NULL,
  dogru_sik ENUM('A', 'B', 'C', 'D', 'E') NOT NULL,
  puan_agirligi DECIMAL(5,2) NOT NULL DEFAULT 1.00,
  UNIQUE KEY idx_cevap_sinav_soru (sinav_id, soru_no),
  CONSTRAINT fk_cevap_sinav FOREIGN KEY (sinav_id)
    REFERENCES sinavlar(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 5. Öğrenciler (Unique B-Tree Index on okul_no)
CREATE TABLE IF NOT EXISTS ogrenciler (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  okul_no VARCHAR(32) NOT NULL,
  ad_soyad VARCHAR(120) NOT NULL,
  sube VARCHAR(40) DEFAULT '1. Şube',
  eposta VARCHAR(160) NULL,
  olusturma_tarihi TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY idx_ogrenci_okul_no (okul_no)
) ENGINE=InnoDB;

-- 6. Sınav Sonuçları (Hassas DECIMAL(5,2) Net ve Puan — IEEE 754 Hatasız)
CREATE TABLE IF NOT EXISTS sinav_sonuclari (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sinav_id INT UNSIGNED NOT NULL,
  ogrenci_id INT UNSIGNED NOT NULL,
  dogru_sayisi TINYINT UNSIGNED NOT NULL DEFAULT 0,
  yanlis_sayisi TINYINT UNSIGNED NOT NULL DEFAULT 0,
  bos_sayisi TINYINT UNSIGNED NOT NULL DEFAULT 0,
  cift_isaret_sayisi TINYINT UNSIGNED NOT NULL DEFAULT 0,
  net_sayisi DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  puan DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  islem_suresi_ms INT UNSIGNED NOT NULL DEFAULT 0,
  okuma_kaynagi ENUM('kamera', 'dosya', 'toplu_kuyruk', 'simulasyon') NOT NULL DEFAULT 'dosya',
  okunma_tarihi TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY idx_sonuc_sinav_ogrenci (sinav_id, ogrenci_id),
  KEY idx_sonuc_puan (sinav_id, puan),
  CONSTRAINT fk_sonuc_sinav FOREIGN KEY (sinav_id)
    REFERENCES sinavlar(id) ON DELETE CASCADE,
  CONSTRAINT fk_sonuc_ogrenci FOREIGN KEY (ogrenci_id)
    REFERENCES ogrenciler(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 7. Öğrenci Soru Bazlı Cevapları (Bulk Insert + ACID Transaction)
CREATE TABLE IF NOT EXISTS ogrenci_cevaplari (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sinav_id INT UNSIGNED NOT NULL,
  ogrenci_id INT UNSIGNED NOT NULL,
  soru_no TINYINT UNSIGNED NOT NULL,
  isaretlenen_sik ENUM('A', 'B', 'C', 'D', 'E', '-', 'CIFT') NOT NULL DEFAULT '-',
  dogru_mu TINYINT(1) NOT NULL DEFAULT 0,
  doluluk_orani DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  UNIQUE KEY idx_ogrenci_cevap_unique (sinav_id, ogrenci_id, soru_no),
  KEY idx_ogrenci_cevap_arama (sinav_id, ogrenci_id),
  KEY idx_madde_analizi (sinav_id, soru_no, dogru_mu),
  CONSTRAINT fk_ogr_cevap_sinav FOREIGN KEY (sinav_id)
    REFERENCES sinavlar(id) ON DELETE CASCADE,
  CONSTRAINT fk_ogr_cevap_ogrenci FOREIGN KEY (ogrenci_id)
    REFERENCES ogrenciler(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 8. Asenkron Toplu Optik Okuma Kuyruğu (Bulk Processing Engine Takibi)
CREATE TABLE IF NOT EXISTS toplu_is_kuyrugu (
  job_id VARCHAR(64) PRIMARY KEY,
  sinav_id INT UNSIGNED NOT NULL,
  olusturan_id INT UNSIGNED NULL,
  durum ENUM('bekliyor', 'isleniyor', 'tamamlandi', 'hatali') NOT NULL DEFAULT 'bekliyor',
  toplam_form INT UNSIGNED NOT NULL DEFAULT 0,
  islenen_form INT UNSIGNED NOT NULL DEFAULT 0,
  basarili_form INT UNSIGNED NOT NULL DEFAULT 0,
  hatali_form INT UNSIGNED NOT NULL DEFAULT 0,
  sonuc_ozeti JSON NULL,
  olusturma_tarihi TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  bitis_tarihi TIMESTAMP NULL,
  KEY idx_kuyruk_sinav (sinav_id),
  CONSTRAINT fk_kuyruk_sinav FOREIGN KEY (sinav_id)
    REFERENCES sinavlar(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 9. Görünüm: Sınav Başarı Özeti
CREATE OR REPLACE VIEW vw_sinav_ozet AS
SELECT
  s.id AS sinav_id,
  d.ders_kodu,
  d.ders_adi,
  s.sinav_adi,
  s.kitapcik,
  s.soru_sayisi,
  COUNT(r.id) AS okunan_kagit_sayisi,
  COALESCE(ROUND(AVG(r.puan), 2), 0.00) AS ortalama_puan,
  COALESCE(MAX(r.puan), 0.00) AS en_yuksek_puan,
  COALESCE(MIN(r.puan), 0.00) AS en_dusuk_puan,
  COALESCE(ROUND(AVG(r.net_sayisi), 2), 0.00) AS ortalama_net
FROM sinavlar s
JOIN dersler d ON d.id = s.ders_id
LEFT JOIN sinav_sonuclari r ON r.sinav_id = s.id
GROUP BY s.id, d.ders_kodu, d.ders_adi, s.sinav_adi, s.kitapcik, s.soru_sayisi;
