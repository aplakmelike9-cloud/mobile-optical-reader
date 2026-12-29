/**
 * Türkçe / İngilizce dil seçimi.
 * Arayüzün kaynak dili Türkçedir; İngilizce seçilince ekrandaki metinler bu sözlükten çevrilir.
 * Sonradan eklenen metinler (tablo, bildirim, hata) MutationObserver ile yakalanır.
 * Sözlükte olmayan metin (ders adı, öğrenci adı vb.) olduğu gibi kalır.
 */
const I18n = (() => {
  const KEY = 'optik_dil';
  const ATTRS = ['placeholder', 'title', 'aria-label', 'label'];

  const EN = {
    // Giriş ve hesap
    'TGÜ Niksar MYO — Optik Sınav Okuma ve Değerlendirme Sistemi v2.0 (%100)': 'TGÜ Niksar MYO — Optical Exam Reading and Grading System v2.0',
    'Optik Sınav Okuma Sistemi': 'Optical Exam Reading System',
    'Öğretmen girişi': 'Teacher sign-in',
    'Optik kâğıdını ve değerlendirmesini görmek için öğrenciye tıklayın.': 'Click a student to see their answer sheet and evaluation.',
    'Değerlendirilmiş kâğıt': 'Graded sheet',
    'İşaretsiz kâğıt': 'Plain sheet',
    'Doğru cevap': 'Correct answer',
    'Öğrencinin optik kâğıdı': 'Student answer sheet',
    'Bu okumanın kâğıt görüntüsü saklanmamış. Form, kayıtlı cevaplardan yeniden çizildi.': 'No sheet image was stored for this reading. The form was redrawn from the saved answers.',
    'Sonuç bulunamadı.': 'Result not found.',
    'Giriş Yap': 'Sign In',
    'Hesap Oluştur': 'Create Account',
    'Sunucu kapalı. Burada açılan hesap ve sınavlar yalnızca bu tarayıcıda saklanır. Ortak kullanım için': 'The server is off. Accounts and exams created here are stored only in this browser. For shared use, run',
    'dosyasını çalıştırıp sayfayı yenileyin.': 'and refresh the page.',
    'E-posta veya telefon': 'Email or phone',
    'ornek@okul.edu.tr ya da 0532 123 45 67': 'name@school.edu.tr or 0532 123 45 67',
    'ornek@okul.edu.tr': 'name@school.edu.tr',
    'Şifre': 'Password',
    'Ad soyad': 'Full name',
    'Ad soyad:': 'Full name:',
    'E-posta': 'Email',
    'E-posta:': 'Email:',
    'Telefon': 'Phone',
    'Telefon:': 'Phone:',
    'E-posta ve telefondan en az birini girin. İkisini de girerseniz ikisiyle de giriş yapabilirsiniz.': 'Enter at least an email or a phone number. If you enter both, you can sign in with either.',
    'Sunucu açılınca bu sayfa kendiliğinden bağlanır.': 'This page connects by itself when the server starts.',
    'Bu siz misiniz?': 'Is this you?',
    'Hangisi sizsiniz?': 'Which one is you?',
    'Hayır, başka hesapla gir': 'No, use another account',
    'Evet, benim': 'Yes, it\'s me',
    'Bu hesabı listeden kaldır': 'Remove this account from the list',
    'Giriş bilgileriniz kaydedilsin mi?': 'Save your sign-in details?',
    'Evet, kaydet': 'Yes, save',
    'Hayır': 'No',
    'Kullanıcı bilginiz burada hatırlanır. Şifreniz için tarayıcınız ayrıca soracak; orada da "Kaydet"i seçin. Ortak kullanılan bilgisayarda kaydetmeyin.': 'Your user name is remembered here. Your browser will ask about the password separately; choose "Save" there too. Do not save on a shared computer.',
    'Kullanıcı bilginiz burada hatırlanır. Bu tarayıcı şifre kaydetmeyi desteklemediği için şifrenizi girişte yazarsınız. Ortak kullanılan bilgisayarda kaydetmeyin.': 'Your user name is remembered here. This browser cannot save the password, so you type it when signing in. Do not save on a shared computer.',
    'Giriş bilgileriniz hatırlanacak.': 'Your sign-in details will be remembered.',
    'Bu hesap bu tarayıcıda yok. Sunucudaki hesabınız için BASLAT.bat dosyasını çalıştırın.': 'This account is not in this browser. Run BASLAT.bat to use your account on the server.',
    'Profilim': 'My Profile',
    '👤 Profilim': '👤 My Profile',
    'Öğretmen': 'Teacher',
    'Yönetici': 'Admin',
    'Gözetmen': 'Proctor',
    '📋 Okuttuğum Optikler': '📋 Forms I Have Read',
    'Öğrenci adı veya okul no ara': 'Search student name or number',
    'Sıralama': 'Sort',
    'Sınav': 'Exam',
    'Sınava göre, derece sırasıyla': 'By exam, in rank order',
    'Tarihe göre, en yeni üstte': 'By date, newest first',
    'Öğrenci adına göre (A-Z)': 'By student name (A-Z)',
    'Derece': 'Rank',
    'Öğrenci': 'Student',
    'Okuma Tarihi': 'Date Read',
    '🔒 Şifremi Değiştir': '🔒 Change My Password',
    'Tüm sınavlar': 'All exams',
    'Okutulan Form': 'Forms Read',
    'Aramanıza uyan kayıt yok.': 'No records match your search.',
    'Henüz optik okutmadınız. Okuttuğunuz formlar burada listelenir.': 'You have not read any forms yet. Forms you read are listed here.',
    'Bölüm': 'Department',
    'Bölüm belirtilmemiş': 'No department',
    'Tüm bölümler': 'All departments',
    '🏫 Bölüm belirtilmemiş': '🏫 No department',
    'Bölümü yazın veya seçin, örn: Dış Ticaret': 'Type or choose the department, e.g. Dış Ticaret',
    'Örn: Dış Ticaret': 'E.g. Dış Ticaret',
    'Bölüm ve sınava göre, derece sırasıyla': 'By department and exam, in rank order',
    'Lütfen dersin bölümünü yazın.': 'Please enter the department of the course.',
    'Dersin bölümü güncellendi.': 'The department was updated.',
    'Bu ders o bölümde zaten var.': 'This course already exists in that department.',
    'Bölümü değiştirmek için yazıp Enter\'a basın': 'Type a new department and press Enter',
    'Sunucu açıldı. Şu an yalnızca bu tarayıcıda saklanan ayrı hesaptasınız.': 'The server is on. You are in a separate account stored only in this browser.',
    'Sunucudaki hesabıma geç': 'Go to my server account',
    'Hangi sınav için?': 'For which exam?',
    'Kaç soruluk? (5–200)': 'How many questions? (5–200)',
    'Şık Sayısı': 'Options per question',
    '5 şık (A, B, C, D, E)': '5 options (A, B, C, D, E)',
    '4 şık (A, B, C, D)': '4 options (A, B, C, D)',
    'Formda Yazacak Ders': 'Course shown on the form',
    'Formda Yazacak Sınav': 'Exam shown on the form',
    'Örn: İstatistik': 'E.g. İstatistik',
    'Örn: Final Sınavı': 'E.g. Final Exam',
    'Öğrenci Adı (isteğe bağlı)': 'Student Name (optional)',
    'Okul No (isteğe bağlı)': 'Student No (optional)',
    'Boş form (öğrenciye dağıtmak için)': 'Blank form (to hand out)',
    'Deneme: rastgele işaretlenmiş, düz': 'Trial: randomly marked, straight',
    'Deneme: rastgele işaretlenmiş, eğik ve gölgeli': 'Trial: randomly marked, skewed and shaded',
    '🚀 Bu Formu Okutarak Dene': '🚀 Try Reading This Form',
    'Sınavsız (serbest) form': 'Free form (no exam)',
    'Oluşan form': 'Resulting form',
    'A4 dikey, tek sayfa': 'A4 portrait, one page',
    'Bu ayarlarla sınav oluştur': 'Create an exam with these settings',
    '✓ Bu form seçili sınavla okutulabilir.': '✓ This form can be read with the selected exam.',
    'Bu form bir sınava bağlı değil. Okutmak için aynı soru sayısıyla bir sınav oluşturun.': 'This form is not linked to an exam. To read it, create an exam with the same number of questions.',
    'Sınavın cevap anahtarında E şıkkı var. 5 şıklı form seçin.': 'The answer key contains option E. Choose the 5-option form.',
    'Boş formda okunacak işaret yok. Form türünden bir deneme formu seçin.': 'A blank form has no marks to read. Choose a trial form type.',
    'Soru sayısı aktarıldı. Bölümü ve cevap anahtarını tamamlayıp kaydedin.': 'The number of questions was copied. Complete the department and answer key, then save.',
    '👥 Öğrencilerim': '👥 My Students',
    '➕ Öğrenci Ekle': '➕ Add Student',
    '💾 Öğrenciyi Kaydet': '💾 Save Student',
    'Örn: Ayşe Yılmaz': 'E.g. Ayşe Yılmaz',
    'Öğrenci listesini göster': 'Show student list',
    'Okutulan Sınav': 'Exams Read',
    'Çıkar': 'Remove',
    'Henüz öğrenciniz yok.': 'You have no students yet.',
    'Öğrenci kaydedildi.': 'Student saved.',
    'Öğrenci listeden çıkarıldı.': 'Student removed from the list.',
    'Öğrencinin bölümünü yazın.': 'Enter the student\'s department.',
    'Bu okul numarası listenizde zaten var.': 'This student number is already in your list.',
    'Okul numarası 3–20 karakter olmalı; yalnızca rakam, harf ve tire içerebilir.': 'The student number must be 3–20 characters: digits, letters and hyphens only.',
    'Bu öğrenci listenizden çıkarılsın mı? Okutulmuş sınav sonuçları silinmez.': 'Remove this student from your list? Exam results already read are kept.',
    'Şifre tekrar': 'Repeat password',
    'Göster': 'Show',
    'Gizle': 'Hide',
    'Şifreyi göster': 'Show password',
    'Şifreyi gizle': 'Hide password',
    'En az 6 karakter': 'At least 6 characters',
    'En az 1 büyük harf': 'At least 1 uppercase letter',
    'En az 1 noktalama işareti (örn: . , ! ?)': 'At least 1 punctuation mark (e.g. . , ! ?)',
    '👤 Hesabım': '👤 My Account',
    'Kapat': 'Close',
    'Mevcut şifre': 'Current password',
    'Yeni şifre': 'New password',
    'Şifreyi Değiştir': 'Change Password',
    'Çıkış': 'Sign Out',
    'E-posta/telefon ve şifrenizi girin.': 'Enter your email/phone and password.',
    'Şifreler birbiriyle aynı değil.': 'The passwords do not match.',
    'Şifreniz değiştirildi.': 'Your password has been changed.',
    'Mevcut şifre hatalı.': 'The current password is incorrect.',
    'E-posta/telefon veya şifre hatalı.': 'Incorrect email/phone or password.',
    'Şifre en az 6 karakter olmalıdır.': 'The password must be at least 6 characters.',
    'Şifrede en az bir büyük harf olmalıdır.': 'The password must contain at least one uppercase letter.',
    'Şifrede en az bir noktalama işareti olmalıdır (örn: . , ! ?).': 'The password must contain at least one punctuation mark (e.g. . , ! ?).',
    'Ad soyad en az 3 karakter olmalıdır.': 'The full name must be at least 3 characters.',
    'E-posta veya telefon numarasından en az birini girin.': 'Enter at least an email or a phone number.',
    'Geçerli bir e-posta adresi girin.': 'Enter a valid email address.',
    'Geçerli bir cep telefonu girin (örn: 0532 123 45 67).': 'Enter a valid mobile number (e.g. 0532 123 45 67).',
    'Bu e-posta veya telefon numarası zaten kayıtlı.': 'This email or phone number is already registered.',
    'Oturumunuzun süresi doldu. Lütfen yeniden giriş yapın.': 'Your session has expired. Please sign in again.',
    'Sunucuya ulaşılamıyor. BASLAT.bat dosyasını çalıştırıp sayfayı yenileyin.': 'The server cannot be reached. Run BASLAT.bat and refresh the page.',
    'Çok fazla deneme. Biraz sonra tekrar deneyin.': 'Too many attempts. Try again shortly.',
    'Bu tarayıcı çevrimdışı şifrelemeyi desteklemiyor. BASLAT.bat ile sunucuyu açın.': 'This browser does not support offline encryption. Start the server with BASLAT.bat.',

    // Üst çubuk ve sekmeler
    'Optik Sınav Okuma ve Değerlendirme Sistemi': 'Optical Exam Reading and Grading System',
    'T.C. Tokat Gaziosmanpaşa Üniversitesi • Niksar MYO • Melike Aplak (254309023)': 'Tokat Gaziosmanpaşa University • Niksar MYO • Melike Aplak (254309023)',
    'Bağlanıyor...': 'Connecting...',
    'Sunucu Çevrimiçi': 'Server Online',
    'Çevrimdışı Yerel Mod': 'Offline Local Mode',
    '⚡ Görüntü İşleme Hazır': '⚡ Image Processing Ready',
    '⚡ Görüntü İşleme Hazır (OpenCV)': '⚡ Image Processing Ready (OpenCV)',
    'Koyu / Açık Tema': 'Dark / Light Theme',
    '🌙 Tema': '🌙 Theme',
    '🌙 Koyu Tema': '🌙 Dark Theme',
    '☀️ Açık Tema': '☀️ Light Theme',
    '📷 Optik Tarama': '📷 Scan',
    '📝 Sınav & Cevap Anahtarı': '📝 Exams & Answer Key',
    '🖨️ Optik Form Üretici': '🖨️ Form Generator',
    '⚡ Toplu Okuma Kuyruğu': '⚡ Bulk Reading',
    '📊 Analiz, Rapor & Sistem': '📊 Analytics & Reports',

    // Filtre ve ortak alanlar
    'Akademik Yıl': 'Academic Year',
    'Dönem': 'Term',
    'Sınıf': 'Year of Study',
    'Sınav Türü': 'Exam Type',
    'Ders': 'Course',
    'Tümü': 'All',
    'Filtreyi Temizle': 'Clear Filters',
    'Güz': 'Fall',
    'Bahar': 'Spring',
    'Yaz': 'Summer',
    'Ara Sınav (Vize)': 'Midterm Exam',
    'Final Sınavı': 'Final Exam',
    'Bütünleme Sınavı': 'Resit Exam',
    'Mazeret Sınavı': 'Make-up Exam',
    'Kısa Sınav (Quiz)': 'Quiz',
    'Tek Ders Sınavı': 'Single-Course Exam',
    'Diğer Sınav': 'Other Exam',
    'Filtreye uyan sınav yok': 'No exams match the filters',
    'Filtreye uyan sınav yok.': 'No exams match the filters.',
    'Henüz sınavınız yok': 'You have no exams yet',
    'Filtreye uyan sınav yok. Üstteki filtreyi temizleyin.': 'No exams match the filters. Clear the filters above.',
    'Henüz sınavınız yok. "Sınav & Cevap Anahtarı" sekmesinden ilk sınavınızı oluşturun.': 'You have no exams yet. Create your first one in the "Exams & Answer Key" tab.',
    'Henüz sınavınız yok. Soldaki formdan ilk sınavınızı ekleyin.': 'You have no exams yet. Add your first one with the form on the left.',

    // Tarama
    '1️⃣ Sınav ve Öğrenci Bilgileri': '1️⃣ Exam and Student Details',
    'Aktif sınavı seçin; okutulan formun sonucu otomatik kaydedilir.': 'Select the active exam; the result of each scanned form is saved automatically.',
    'Aktif Sınav': 'Active Exam',
    'Doluluk Eşiği:': 'Fill Threshold:',
    'Öğrenci Okul No': 'Student Number',
    'Örn: 254309023': 'E.g. 254309023',
    'Öğrenci Ad Soyad': 'Student Full Name',
    'Örn: Melike Aplak': 'E.g. Melike Aplak',
    'Cevap Anahtarı yükleniyor...': 'Loading answer key...',
    'Aktif Cevap Anahtarı:': 'Active Answer Key:',
    'Sınav seçilmedi': 'No exam selected',
    'Götürmez': 'No penalty',
    '2️⃣ Optik Form Görüntüsü Al': '2️⃣ Capture the Form Image',
    '📄 Belge Yükle': '📄 Upload File',
    '📷 Canlı Kamera': '📷 Live Camera',
    'Optik form görselini buraya sürükleyin veya tıklayıp seçin': 'Drag the form image here or click to choose it',
    'PNG, JPG, WEBP desteklenir • 4 köşe perspektif düzeltme ve gölge giderme otomatik uygulanır': 'PNG, JPG and WEBP are supported • Perspective and shadow correction are automatic',
    '🔍 Formu Tara ve Değerlendir': '🔍 Scan and Grade',
    '⭐ Örnek Formu Yükle (TGÜ)': '⭐ Load Sample Form (TGÜ)',
    '🧪 Eğik + Gölgeli Test Formu': '🧪 Skewed + Shadowed Test Form',
    '"⭐ Örnek Formu Yükle (TGÜ)"': '"⭐ Load Sample Form (TGÜ)"',
    '"🧪 Eğik + Gölgeli Test Formu"': '"🧪 Skewed + Shadowed Test Form"',
    '📸 Kare Yakala ve Oku': '📸 Capture and Read',
    '🔄 Ön/Arka Kamera': '🔄 Front/Back Camera',
    '⏹ Kamerayı Kapat': '⏹ Stop Camera',
    '3️⃣ Görüntü İşleme Adımları ve Baloncuk Analizi': '3️⃣ Image Processing Steps and Bubble Analysis',
    'Her aşamayı incelemek için aşağıdaki adımlara tıklayın.': 'Click the steps below to inspect each stage.',
    '4 köşe referans karesi bulundu, eğiklik düzeltildi ve baloncuklar analiz edildi.': 'The 4 corner markers were found, the skew was corrected and the bubbles were analysed.',
    'Köşe referansları bulunamadı; baloncuklar görüntü düzeltilmeden analiz edildi. Sonucu kontrol edin.': 'Corner markers were not found; bubbles were analysed without correction. Check the result.',
    'Hazır': 'Ready',
    '5. Baloncuk Analizi': '5. Bubble Analysis',
    '1. Ham & 4 Köşe': '1. Raw & 4 Corners',
    '2. Gri ve Bulanık': '2. Grey & Blur',
    '3. Uyarlamalı Eşik': '3. Adaptive Threshold',
    '4. Perspektif Düz': '4. Perspective Fixed',
    'Tarama Bekleniyor': 'Waiting for a Scan',
    'Hemen denemek için sol taraftan': 'To try it now, press',
    'veya': 'or',
    'butonuna basın.': 'on the left.',
    '■ Yeşil: Doğru İşaret': '■ Green: Correct mark',
    '■ Kırmızı: Yanlış İşaret': '■ Red: Wrong mark',
    '■ Turuncu: Doğru Şık': '■ Orange: Correct option',
    '■ Mor: Çift İşaretleme (Geçersiz)': '■ Purple: Double mark (invalid)',
    '📋 Değerlendirme Sonucu': '📋 Grading Result',
    '🖨️ Karne Yazdır': '🖨️ Print Report',
    'Soru': 'Question',
    'Tespit Edilen': 'Detected',
    'Doğru Cevap': 'Correct Answer',
    'Doluluk': 'Fill',
    'Durum': 'Status',
    'Doğru': 'Correct',
    'Yanlış': 'Wrong',
    'Yanlış / Çift': 'Wrong / Double',
    'Boş': 'Blank',
    'Net / Puan': 'Net / Score',
    'CIFT': 'DOUBLE',
    '⬜ Boş': '⬜ Blank',
    '✅ Doğru': '✅ Correct',
    '❌ Yanlış': '❌ Wrong',
    '⚠️ Çift İşaret': '⚠️ Double mark',
    'Kamera açıldı. 4 köşe siyah kareyi çerçeve içine hizalayın.': 'Camera is on. Align the 4 black corner squares inside the frame.',
    'Önce bir sınav seçin.': 'Select an exam first.',
    'Öğrencinin okul numarasını girip "Formu Tara" düğmesine basın.': 'Enter the student number and press "Scan and Grade".',
    'Örnek form 10 soruluktur. Önce 10 soruluk bir sınav oluşturun.': 'The sample form has 10 questions. Create a 10-question exam first.',
    'Geçersiz veya boş görüntü.': 'Invalid or empty image.',

    // Sınavlar
    '➕ Yeni Sınav ve Cevap Anahtarı': '➕ New Exam and Answer Key',
    'Dersi, dönemi, soru sayısını (5–200) ve cevap anahtarını kendiniz belirleyin.': 'Set the course, term, number of questions (5–200) and answer key yourself.',
    'Ders Adı': 'Course Name',
    'Dersin adını yazın, örn: İstatistik': 'Type the course name, e.g. Statistics',
    'Ders Kodu (isteğe bağlı)': 'Course Code (optional)',
    'Örn: IST101': 'E.g. STA101',
    'Sınav Adı (isteğe bağlı)': 'Exam Name (optional)',
    'Boşsa sınav türü yazılır': 'If empty, the exam type is used',
    'Soru Sayısı (5–200)': 'Number of Questions (5–200)',
    'Kitapçık': 'Booklet',
    'A Kitapçığı': 'Booklet A',
    'B Kitapçığı': 'Booklet B',
    'C Kitapçığı': 'Booklet C',
    'D Kitapçığı': 'Booklet D',
    'Yanlış Götürme Kuralı': 'Wrong Answer Penalty',
    '4 Yanlış 1 Doğruyu Götürür': '4 wrong cancel 1 correct',
    '3 Yanlış 1 Doğruyu Götürür': '3 wrong cancel 1 correct',
    'Yanlış Doğruyu Götürmez': 'No penalty',
    'Hızlı Yapıştır (Örn: ACBDAECBDA)': 'Quick Paste (e.g. ACBDAECBDA)',
    "A-E harflerini yazıp Uygula'ya basın...": 'Type the letters A-E and press Apply...',
    '⚡ Uygula': '⚡ Apply',
    '🎲 Rastgele Doldur': '🎲 Fill Randomly',
    'Cevap Anahtarı': 'Answer Key',
    '💾 Sınavı ve Cevap Anahtarını Kaydet': '💾 Save Exam and Answer Key',
    '📚 Kayıtlı Sınavlarım': '📚 My Saved Exams',
    '🔄 Yenile': '🔄 Refresh',
    'Ders / Sınav': 'Course / Exam',
    'Kural': 'Rule',
    'Kağıt': 'Papers',
    'Ort.': 'Avg.',
    'İşlem': 'Action',
    'Yok': 'None',
    '📷 Tara': '📷 Scan',
    'Sil': 'Delete',
    '🏫 Derslerim': '🏫 My Courses',
    'Örn: BPR208': 'E.g. CS208',
    'Örn: Görüntü İşleme': 'E.g. Image Processing',
    '➕ Dersi Kaydet': '➕ Save Course',
    'Henüz dersiniz yok. Sınav oluştururken yazdığınız ders buraya eklenir.': 'You have no courses yet. Courses you type when creating an exam are added here.',
    'Lütfen dersin adını yazın.': 'Please type the course name.',
    'Lütfen A-E harflerinden oluşan cevap anahtarını girin.': 'Please enter an answer key made of the letters A-E.',
    'Sınav ve cevap anahtarı kaydedildi.': 'The exam and answer key were saved.',
    'Ders adı zorunludur.': 'The course name is required.',
    'Bu ders zaten listenizde var.': 'This course is already in your list.',
    'Bu derse bağlı sınavlar var. Önce sınavları silin.': 'This course has exams. Delete the exams first.',
    'Ders silindi.': 'The course was deleted.',
    'Sınav silindi.': 'The exam was deleted.',
    'Bu ders silinsin mi?': 'Delete this course?',
    'Bu sınav ve bağlı tüm cevap anahtarı/sonuçları silinsin mi? Bu işlem geri alınamaz.': 'Delete this exam with its answer key and all results? This cannot be undone.',
    'Sınav bulunamadı.': 'Exam not found.',
    'Ders bulunamadı.': 'Course not found.',

    // Form üretici
    '🖨️ Yazdırılabilir Optik Form Üretici': '🖨️ Printable Form Generator',
    '4 köşe referans kareli, sistemle %100 uyumlu A4 optik form oluşturun.': 'Create an A4 answer sheet with 4 corner markers that this system can read.',
    'Sınav Şablonu': 'Exam Template',
    'Kurum Başlığı': 'Institution Title',
    'Öğrenci Adı (Opsiyonel)': 'Student Name (optional)',
    'Boş bırakılırsa elle doldurulur': 'Leave empty to fill in by hand',
    'Okul No (Opsiyonel)': 'Student Number (optional)',
    'Form Türü': 'Form Type',
    'Boş Yazdırılabilir Optik Form': 'Blank Printable Form',
    'Simüle Doldurulmuş (Temiz)': 'Simulated Answers (clean)',
    'Simüle Doldurulmuş (Eğik Perspektif + Gölge + Çift İşaret)': 'Simulated Answers (skew + shadow + double mark)',
    '🎨 Formu Oluştur': '🎨 Create Form',
    '⬇️ PNG İndir': '⬇️ Download PNG',
    '🖨️ Yazdır / PDF': '🖨️ Print / PDF',
    '🚀 Doğrudan Tarayıcıda Okut': '🚀 Send to Scanner',
    '👁️ Optik Form Önizleme': '👁️ Form Preview',
    'Optik form PNG olarak indirildi!': 'The form was downloaded as PNG.',
    'Önce bir sınav oluşturun.': 'Create an exam first.',

    // Toplu okuma
    '⚡ Toplu Optik Okuma Kuyruğu': '⚡ Bulk Reading Queue',
    'Onlarca / yüzlerce optik formu tek seferde arka planda okuyun.': 'Read tens or hundreds of forms at once in the background.',
    'Canlı Takip': 'Live Progress',
    'Hedef Sınav': 'Target Exam',
    'Toplu Simülasyon Kağıt Sayısı': 'Number of Simulated Papers',
    '15 Öğrenci (Hızlı Demo)': '15 Students (quick demo)',
    '40 Öğrenci (1 Sınıf)': '40 Students (1 class)',
    '100 Öğrenci (Bölüm Sınavı)': '100 Students (department exam)',
    '200 Öğrenci (Ortak Sınav Stres Testi)': '200 Students (stress test)',
    'Birden fazla optik form görselini aynı anda seçin veya sürükleyin': 'Choose or drag several form images at once',
    'Görseller tarayıcınızda okunur, sonuçlar tek seferde kaydedilir': 'Images are read in your browser and the results are saved together',
    '🚀 Toplu Sınıf Taraması Başlat (Kuyruk Testi)': '🚀 Start Simulated Class Scan (queue test)',
    '📤 Seçilen Görselleri Kuyruğa Gönder (': '📤 Send Selected Images to Queue (',
    'İş başlatılıyor...': 'Starting job...',
    '📋 Toplu Okuma Sonuçları': '📋 Bulk Reading Results',
    'Okul No': 'Student No.',
    'Ad Soyad': 'Full Name',
    'D / Y / B': 'C / W / B',
    'D/Y/B/Ç': 'C/W/B/D',
    'Puan': 'Score',
    'Henüz toplu kuyruk çalıştırılmadı.': 'No bulk reading has been run yet.',
    '✓ Kaydedildi': '✓ Saved',
    'Hata': 'Error',
    'Kayıtlı kuyruk işi bulunamadı.': 'No saved jobs found.',

    // Analiz
    '📊 Sınav İstatistikleri ve Soru Bazlı Madde Analizi': '📊 Exam Statistics and Item Analysis',
    'Sınıf başarısı, puan dağılımı ve Excel/CSV dışa aktarım.': 'Class performance, score distribution and Excel/CSV export.',
    '🔄 Güncelle': '🔄 Update',
    '📥 Excel / CSV İndir': '📥 Download Excel / CSV',
    '📈 Puan Dağılımı Histogramı': '📈 Score Distribution',
    '🏆 Öğrenci Sınav Sonuç Listesi': '🏆 Student Results',
    'Kaynak': 'Source',
    '🧪 Soru Bazlı Madde Analizi (Zorluk İndeksi)': '🧪 Item Analysis (difficulty index)',
    'Doğru Şık': 'Correct Option',
    'Boş/Çift': 'Blank/Double',
    'Başarı %': 'Success %',
    'Katılımcı': 'Participants',
    'Ortalama Puan': 'Average Score',
    'En Yüksek / Düşük': 'Highest / Lowest',
    'Başarı Oranı (≥50)': 'Pass Rate (≥50)',
    '50 ve üzeri puan alanlar': 'Scores of 50 or above',
    'dosya': 'file',
    'kamera': 'camera',
    'toplu_kuyruk': 'bulk',
    'simulasyon': 'simulation',
    'Bu sınav için henüz okunan kağıt yok.': 'No papers have been read for this exam yet.',
    'Gösterilecek sınav yok.': 'No exam to show.',
    'Excel/CSV raporu indirildi.': 'The Excel/CSV report was downloaded.',

    // Yönetici paneli
    '🛡️ Sunucu Sağlığı, Güvenlik & Veritabanı': '🛡️ Server Health, Security & Database',
    '⏱️ Zaman Aşımı Testi': '⏱️ Timeout Test',
    'Yükleniyor...': 'Loading...',
    '📜 Canlı Sunucu Kayıtları': '📜 Live Server Logs',
    'Loglar yükleniyor...': 'Loading logs...',
    'Durum:': 'Status:',
    'Çalışma Süresi:': 'Uptime:',
    'İstek Sınırı:': 'Rate Limit:',
    'Zaman Aşımı Koruması:': 'Timeout Protection:',
    'Dosya Boyutu Sınırı:': 'Payload Limit:',
    'Veritabanı:': 'Database:',
    'Veritabanı İndeksleri:': 'Database Indexes:',
    'Tablo Kayıt Sayıları:': 'Table Row Counts:',
    'Henüz log kaydı yok.': 'No log entries yet.',
    'Sunucu çevrimdışı modda; canlı HTTP logları sunucu başlatıldığında burada görünür.': 'The server is offline; live logs appear here once it is started.',
  };

  // İçinde sayı ya da isim geçen metinler
  const RULES = [
    [/^(\d+) soru$/, '$1 questions'],
    [/^(\d) şık$/, '$1 options'],
    [/^(\d) sütun, sütun başına en çok (\d+) soru$/, '$1 column(s), up to $2 questions each'],
    [/^Yuvarlak çapı ([\d.]+) mm$/, 'Bubble diameter $1 mm'],
    [/^(\d+) soruluk, (\d) şıklı form hazır\.$/, 'The form with $1 questions and $2 options is ready.'],
    [/^Seçili sınav (\d+) soruluk, bu form (\d+) soruluk\. Bu form o sınavla okutulamaz\.$/, 'The selected exam has $1 questions but this form has $2. They cannot be used together.'],
    [/^(\d+) form$/, '$1 forms'],
    [/^Ortalama ([\d.]+)$/, 'Average $1'],
    [/^Hoş geldiniz, (.+)!$/, 'Welcome, $1!'],
    [/^👨‍🏫 Öğretmen: (.+)$/, '👨‍🏫 Teacher: $1'],
    [/^👑 Yönetici: (.+)$/, '👑 Admin: $1'],
    [/^👀 Gözetmen: (.+)$/, '👀 Proctor: $1'],
    [/^Çok fazla giriş denemesi\. (\d+) saniye sonra tekrar deneyin\.$/, 'Too many sign-in attempts. Try again in $1 seconds.'],
    [/^(\d+) \/ (\d+) sınav$/, '$1 / $2 exams'],
    [/^(\d+) sınav$/, '$1 exams'],
    [/^(\d{4}-\d{4}) Güz$/, '$1 Fall'],
    [/^(\d{4}-\d{4}) Bahar$/, '$1 Spring'],
    [/^(\d{4}-\d{4}) Yaz$/, '$1 Summer'],
    [/^(\d)\. Sınıf$/, 'Year $1'],
    [/^(\d+) Soru$/, '$1 Questions'],
    [/^Soru (\d+)$/, 'Question $1'],
    [/^Soru (\d+) şık ([A-E])$/, 'Question $1 option $2'],
    [/^Kitapçık ([A-D])$/, 'Booklet $1'],
    [/^Kitapçık ([A-D]) \((\d+) Soru\)$/, 'Booklet $1 ($2 Questions)'],
    [/^(\d)Y=1D$/, '$1W=1C'],
    [/^(\d+) \/ (\d+) işaretlendi$/, '$1 / $2 marked'],
    [/^(.*)\.\.\. \(\+(\d+) soru\)$/, '$1... (+$2 questions)'],
    [/^Soru sayısı (\d+) ile (\d+) arasında (?:bir tam sayı )?olmalıdır\.$/, 'The number of questions must be a whole number from $1 to $2.'],
    [/^(\d+) sorunun şıkkı dolduruldu\.$/, '$1 answers were filled in.'],
    [/^(\d+) şık yapıştırıldı, soru sayısı (\d+)\..*$/, '$1 answers were pasted but the exam has $2 questions. Please check.'],
    [/^Şu soruların cevabı seçilmedi: (.+) ve (\d+) soru daha$/, 'No answer selected for questions: $1 and $2 more'],
    [/^Şu soruların cevabı seçilmedi: (.+)$/, 'No answer selected for questions: $1'],
    [/^(.+) dersi eklendi\.$/, 'The course $1 was added.'],
    [/^Sınav oluşturulamadı: (.+)$/, 'The exam could not be created: $1'],
    [/^"(.+)" yüklendi\. Otomatik tarama başlatılıyor\.\.\.$/, '"$1" was loaded. Scanning...'],
    [/^Kameraya erişilemedi: (.+)\. Belge yükleme modunu kullanabilirsiniz\.$/, 'Could not access the camera: $1. You can upload a file instead.'],
    [/^✓ (\d+) Köşe$/, '✓ $1 Corners'],
    [/^(\d+) Baloncuk \((\d+) ms\)$/, '$1 Bubbles ($2 ms)'],
    [/^Okuma tamamlandı! Net: (.+)$/, 'Reading complete! Net: $1'],
    [/^Puan: (.+)$/, 'Score: $1'],
    [/^\((\d+) Çift\)$/, '($1 double)'],
    [/^Optik form net algılanamadı \((\d+) ms zaman aşımı\)\..*$/, 'The form could not be read clearly ($1 ms timeout). Change the lighting angle and try again.'],
    [/^Optik işleme (\d+) ms zaman aşımına uğradı\.$/, 'Image processing timed out after $1 ms.'],
    [/^İş No: (.+) — Durum: (.+)$/, (m, id, d) => `Job: ${id} — Status: ${{ BEKLIYOR: 'WAITING', ISLENIYOR: 'PROCESSING', TAMAMLANDI: 'DONE', HATALI: 'FAILED' }[d] || d}`],
    [/^Başarılı: (\d+)$/, 'Successful: $1'],
    [/^Hatalı: (\d+)$/, 'Failed: $1'],
    [/^Toplu okuma başladı\. İlerleme aşağıda görünür\.$/, 'Bulk reading started. Progress is shown below.'],
    [/^Toplu okuma tamamlandı \((\d+) form\)\.$/, 'Bulk reading complete ($1 forms).'],
    [/^Toplu okuma tamamlandı! (\d+)\/(\d+) form işlendi\.$/, 'Bulk reading complete! $1/$2 forms processed.'],
    [/^(\d+) görsel taranıyor\.\.\.$/, 'Scanning $1 images...'],
    [/^Son (\d+) kuyruk işi yüklendi \(En son: (.+)\)\.$/, 'Loaded the last $1 jobs (latest: $2).'],
    [/^Ort\. Okuma: (.+)$/, 'Avg. read time: $1'],
    [/^Ortalama Net: (.+)$/, 'Average net: $1'],
    [/^Std\. Sapma: (.+)$/, 'Std. deviation: $1'],
    [/^(\d+-\d+) Puan$/, 'Score $1'],
    [/^(\d+) istek\/dk \(HTTP 429\)$/, '$1 requests/min (HTTP 429)'],
    [/^([\d.]+) sn$/, '$1 s'],
    [/^Rapor indirilemedi \((.+)\)\.$/, 'The report could not be downloaded ($1).'],
    [/^Sunucu hatası: (.+)$/, 'Server error: $1'],
    [/^Zaman aşımı koruması çalışıyor: (.+)$/, (m, rest) => `Timeout protection works: ${one(rest)}`],
  ];

  function one(text) {
    if (Object.prototype.hasOwnProperty.call(EN, text)) return EN[text];
    for (const [re, to] of RULES) if (re.test(text)) return text.replace(re, to);
    return text;
  }

  function toEnglish(raw) {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) return raw;
    let out = one(text);
    // "Matematik • Final Sınavı • Kitapçık A" gibi birleşik metinler parça parça çevrilir
    if (out === text && text.includes('•')) out = text.split('•').map((p) => one(p.trim())).join(' • ');
    if (out === text) return raw;
    return raw.match(/^\s*/)[0] + out + raw.match(/\s*$/)[0];
  }

  let lang = localStorage.getItem(KEY) === 'en' ? 'en' : 'tr';
  const done = new WeakMap(); // düğüm -> { alan: { src, out } }

  function apply(node, field, get, set) {
    const now = get();
    if (!now) return;
    const rec = done.get(node) || {};
    const prev = rec[field];
    const src = prev && prev.out === now ? prev.src : now;
    const out = lang === 'en' ? toEnglish(src) : src;
    rec[field] = { src, out };
    done.set(node, rec);
    if (out !== now) set(out);
  }

  function walk(root) {
    if (root.nodeType === Node.TEXT_NODE) {
      const p = root.parentElement;
      if (p && !p.closest('script, style, [data-no-i18n]')) apply(root, 'text', () => root.data, (v) => { root.data = v; });
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE || root.closest('script, style, [data-no-i18n]')) return;
    ATTRS.forEach((a) => {
      if (root.hasAttribute(a)) apply(root, a, () => root.getAttribute(a), (v) => root.setAttribute(a, v));
    });
    root.childNodes.forEach(walk);
  }

  const observer = new MutationObserver((list) => {
    list.forEach((m) => {
      if (m.type === 'childList') m.addedNodes.forEach(walk);
      else walk(m.target);
    });
  });

  function render() {
    observer.disconnect();
    document.documentElement.lang = lang;
    walk(document.documentElement);
    document.querySelectorAll('[data-lang-toggle]').forEach((b) => {
      b.textContent = lang === 'tr' ? '🌐 English' : '🌐 Türkçe';
    });
    if (lang === 'en') {
      observer.observe(document.documentElement, {
        childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS,
      });
    }
  }

  document.querySelectorAll('[data-lang-toggle]').forEach((b) => {
    b.addEventListener('click', () => {
      lang = lang === 'tr' ? 'en' : 'tr';
      localStorage.setItem(KEY, lang);
      render();
    });
  });
  render();

  return { t: (text) => (lang === 'en' ? toEnglish(text) : text) };
})();

window.I18n = I18n;
