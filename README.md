# 🎯 Kamera Tabanlı Mobil ve Web Optik Sınav Okuma ve Değerlendirme Sistemi (v2.0 — %100 Tamamlandı)

**Geliştirici:** Melike Aplak (`254309023`)  
**Kurum:** T.C. Tokat Gaziosmanpaşa Üniversitesi — Niksar Meslek Yüksekokulu / Bilgisayar Programcılığı  
**Ders:** Mesleki Çözümleme (Öğr. Gör. Muhammet Esat ÖZDAĞ)  
**GitHub:** https://github.com/aplakmelike9-cloud/mobile-optical-reader

---

## 🚀 Öne Çıkan Özellikler (%100 Tamamlanan Modüller)

| Modül | Durum | Teknik Detay |
|---|---|---|
| **5 Aşamalı Bilgisayarlı Görü (OMR) Boru Hattı** | ✅ %100 | Gri Tonlama → 5×5 Gaussian Blur → Integral Image Adaptive Thresholding → 4 Köşe Fiducial Tespiti + 3×3 Homography Perspektif Düzeltme → Dairesel Maskeli Baloncuk ROI Analizi |
| **Çift İşaretleme & Boş Ayrımı** | ✅ %100 | Her soruda A–E şıklarının doluluk oranı ve yerel taban seviyesi ölçülerek `Doğru`, `Yanlış`, `Boş (-)` ve `Çift İşaretleme (CIFT)` otomatik ayrıştırılır |
| **Dinamik Cevap Anahtarı & Sınav CRUD** | ✅ %100 | Ders adı, dönem (güz/bahar/yaz), sınıf (1–4) ve sınav türü öğretmen tarafından girilir; 5–200 soru, A–E şık, A/B/C/D kitapçık, 4Y=1D / 3Y=1D / Götürmez kuralları, hızlı yapıştırma |
| **Yazdırılabilir Optik Form Üretici & Simülatör** | ✅ %100 | 4 köşe siyah referans kareli A4 optik form (PNG/PDF) + eğik/gölgeli test formu üreteci |
| **Hassas `DECIMAL(5,2)` Net ve Puan Hesabı** | ✅ %100 | IEEE 754 kayan nokta sapmasını sıfırlayan deterministik ondalık aritmetik |
| **3NF Veritabanı + ACID + Bulk Insert + B-Tree** | ✅ %100 | 9 ilişkisel tablo, `ON DELETE CASCADE`, Composite B-Tree indeksler (`O(N) → O(log N)`), tek sorguda toplu cevap yazımı |
| **JWT Kimlik Doğrulama & RBAC Yetkilendirme** | ✅ %100 | Access + Refresh Token (HS256), PBKDF2/bcrypt şifre hashleme, 3 rol (`admin`, `egitmen`, `gozetmen`) |
| **Asenkron Toplu Optik Okuma Kuyruğu + SSE** | ✅ %100 | Birden çok formu arka planda işleyen Worker Queue (`HTTP 202` + `jobId`) ve canlı Server-Sent Events ilerleme akışı |
| **Güvenlik & Dayanıklılık Katmanı** | ✅ %100 | 60 istek/dk Rate Limit (`HTTP 429`), 10 MB Payload sınırı (`HTTP 413`), 2.500 ms Execution Timeout (`HTTP 422`), Structured JSON Logging |
| **İstatistik, Madde Analizi & Excel/CSV Export** | ✅ %100 | Sınıf ortalaması, std. sapma, puan histogramı, soru bazlı zorluk yüzdesi, öğrenci karnesi yazdırma ve UTF-8 BOM CSV dışa aktarım |

---

<a name="tanitim-videosu"></a>
## 🎬 Tanıtım Videosu

[▶ Tanıtım videosunu izle (2 dk 13 sn)](Tanitim_Videosu.mp4)

> Video 100 soruluk sürümle hazırlanmıştır; güncel sistem 200 soruya kadar okur.

---

## ⚡ Hızlı Başlatma (Tek Tıkla — Ek Kurulum Gerektirmez)

1. **`BASLAT.bat`** dosyasına çift tıklayın (Python 3 yüklü herhangi bir Windows bilgisayarda ek paket kurmadan doğrudan çalışır).
2. Tarayıcı otomatik olarak **`http://localhost:8080`** adresini açacaktır.
3. Öğretmenler **Hesap Oluştur** sekmesinden e-posta veya telefonla kendi hesabını açar; herkes yalnızca kendi ders ve sınavlarını görür. Yönetici ve gözetmen tüm sınavları görür.
4. Hazır demo hesaplarının (yönetici, eğitmen, gözetmen) şifresi kodda yazmaz. Kullanmak için ilk açılıştan önce `OPTIK_DEMO_SIFRE` ortam değişkenine kendi şifrenizi yazın.

### Node.js + MySQL + Redis/BullMQ ile Çalıştırma (Üretim Ortamı)
> **Not:** Öğretmen hesapları, dönem/sınıf ayrımı ve 200 soru desteği şu an yalnızca Python sunucusunda (`BASLAT.bat`) vardır. Node.js sürümü bu arayüzle henüz uyumlu değildir.
```bash
# 1. MySQL 3NF şemasını içe aktarın (XAMPP phpMyAdmin veya mysql CLI):
mysql -u root < database/schema.sql

# 2. Node.js Backend bağımlılıklarını kurun ve başlatın:
cd backend-node
copy .env.example .env
npm install
npm start
```

---

## 📁 Proje Klasör Yapısı

```text
OptikOkuma_Proje/
├── BASLAT.bat                     # Tek tıkla tam sistem başlatıcı
├── README.md                      # Proje dokümantasyonu
├── database/
│   └── schema.sql                 # MySQL 8.0 / MariaDB 3NF şeması + B-Tree indeksler
├── backend-python/
│   └── server.py                  # Sıfır kurulumlu tam REST API + SQLite 3NF + JWT + Async Queue + SSE
├── backend-node/
│   ├── package.json               # Express, MySQL2, Joi, JWT, bcrypt, BullMQ, Winston
│   ├── .env.example
│   ├── server.js
│   └── src/
│       ├── config/db.js           # Connection Pool (limit: 25)
│       ├── middleware/{auth,validate}.js
│       ├── queues/bulkQueue.js    # BullMQ / Redis + in-memory fallback
│       ├── services/evaluator.js  # DECIMAL(5,2) + ACID Transaction + Bulk Insert
│       └── utils/logger.js        # Winston JSON Structured Logger
└── frontend/
    ├── index.html                 # 5 modüllü modern web & mobil arayüz
    ├── css/style.css              # Açık/Koyu tema + duyarlı tasarım + yazdırma stili
    └── js/
        ├── i18n.js                # Türkçe / İngilizce dil seçimi
        ├── omr-engine.js          # 5 aşamalı CV + 4 köşe Homography + Adaptive Thresholding
        ├── form-generator.js      # 5–200 soruluk yazdırılabilir optik form & simülatör
        ├── api-client.js          # JWT Access/Refresh + SSE + Çevrimdışı yedek motor
        └── app.js                 # Arayüz, kamera, toplu kuyruk ve analitik kontrolcüsü
```
