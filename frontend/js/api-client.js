/**
 * REST API İstemcisi + JWT Access/Refresh Token Yönetimi + Çevrimdışı (Standalone) Yedek Motor
 * Sunucu çalışıyorsa (http://localhost:8080) gerçek Backend API + 3NF Veritabanı ile konuşur.
 * Dosya doğrudan tarayıcıdan (file://) açıldıysa LocalStorage yedek veritabanı kullanılır;
 * bu moddaki hesaplar ve sınavlar yalnızca o tarayıcıda saklanır.
 */
const ApiClient = (() => {
  const isHttp = window.location.protocol.startsWith('http');
  const BASE_URL = isHttp ? '' : 'http://localhost:8080';
  let backendOnline = false;

  let onAuthExpired = () => {};

  // Çevrimiçi ve çevrimdışı oturumlar ayrı tutulur; biri diğerinin yerine geçemez
  const OFFLINE_ACCOUNTS = 'optik_offline_hesaplar';
  const OFFLINE_SESSION = 'optik_offline_oturum';
  const LEGACY_STORE = 'optik_okuma_offline_v2';

  function getTokens() {
    if (!backendOnline) {
      const id = Number(localStorage.getItem(OFFLINE_SESSION));
      const acc = getOfflineAccounts().find((a) => a.id === id);
      return { access: '', refresh: '', user: acc ? publicUser(acc) : null };
    }
    return {
      access: localStorage.getItem('optik_access_token') || '',
      refresh: localStorage.getItem('optik_refresh_token') || '',
      user: JSON.parse(localStorage.getItem('optik_user') || 'null'),
    };
  }

  function saveAuth(data) {
    if (data.access_token) localStorage.setItem('optik_access_token', data.access_token);
    if (data.refresh_token) localStorage.setItem('optik_refresh_token', data.refresh_token);
    if (data.user) localStorage.setItem('optik_user', JSON.stringify(data.user));
  }

  function clearAuth() {
    if (!backendOnline) {
      localStorage.removeItem(OFFLINE_SESSION);
      return;
    }
    localStorage.removeItem('optik_access_token');
    localStorage.removeItem('optik_refresh_token');
    localStorage.removeItem('optik_user');
  }

  // ==================== KİMLİK DOĞRULAMA YARDIMCILARI ====================
  // Sunucudaki normalize_phone / normalize_email ile aynı kurallar
  function normalizePhone(value) {
    let d = String(value || '').replace(/\D/g, '');
    if (d.startsWith('0090')) d = d.slice(4);
    else if (d.startsWith('90') && d.length === 12) d = d.slice(2);
    else if (d.startsWith('0')) d = d.slice(1);
    return /^5\d{9}$/.test(d) ? `+90${d}` : null;
  }

  function normalizeEmail(value) {
    const v = String(value || '').trim().toLowerCase();
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
  }

  function fail(message, status) {
    const err = new Error(message);
    err.status = status;
    return err;
  }

  // ==================== ÇEVRİMDIŞI HESAPLAR VE DEPO ====================
  function getOfflineAccounts() {
    try { return JSON.parse(localStorage.getItem(OFFLINE_ACCOUNTS)) || []; } catch (_) { return []; }
  }

  function publicUser(acc) {
    return { id: acc.id, ad_soyad: acc.ad_soyad, eposta: acc.eposta, telefon: acc.telefon, rol: 'egitmen' };
  }

  async function hashOffline(sifre, salt) {
    if (!window.crypto || !crypto.subtle) {
      throw fail('Bu tarayıcı çevrimdışı şifrelemeyi desteklemiyor. BASLAT.bat ile sunucuyu açın.', 400);
    }
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(sifre), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 120000 }, key, 256
    );
    return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function newSalt() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function storeKey() {
    return `optik_offline_depo_${localStorage.getItem(OFFLINE_SESSION)}`;
  }

  function getOfflineStore() {
    try {
      const store = JSON.parse(localStorage.getItem(storeKey()));
      if (store) return store;
    } catch (_) {}
    return { courses: [], exams: [], results: [] };
  }

  function saveOfflineStore(store) {
    localStorage.setItem(storeKey(), JSON.stringify(store));
  }

  // Hesap sisteminden önce bu tarayıcıda girilen sınavlar, ilk açılan hesaba aktarılır
  function claimLegacyStore() {
    let old = null;
    try { old = JSON.parse(localStorage.getItem(LEGACY_STORE)); } catch (_) {}
    if (!old || localStorage.getItem(`${LEGACY_STORE}_aktarildi`)) return;
    const used = new Set(old.results.map((r) => String(r.sinav_id)));
    const exams = old.exams
      .filter((e) => e.id > 2 || used.has(String(e.id)))
      .map((e) => ({ sinav_turu: 'diger', donem: 'guz', sinif: 1, akademik_yil: '2026-2027', ...e }));
    const courses = old.courses.filter((c) => c.id > 2 || exams.some((e) => e.ders_id == c.id));
    saveOfflineStore({ courses, exams, results: old.results });
    localStorage.setItem(`${LEGACY_STORE}_aktarildi`, '1');
  }

  // Bölüm bilgisinden önce kaydedilmiş hazır örnek derslerin bölümü bellidir
  const offlineDept = (x) => x?.bolum ?? (/^(BMG|BPR)/.test(x?.ders_kodu || '') ? 'Bilgisayar Programcılığı' : '');
  const offlineExamDept = (store, exam) => offlineDept(store.courses.find((x) => x.id == exam.ders_id) || exam);

  function findOrCreateOfflineCourse(store, payload) {
    const adi = String(payload.ders_adi || '').trim();
    const kod = String(payload.ders_kodu || '').trim().toUpperCase();
    const low = (v) => v.toLocaleLowerCase('tr');
    const bolum = String(payload.bolum || '').trim();
    const same = store.courses.filter((x) => low(x.ders_adi) === low(adi) && (!kod || kod === x.ders_kodu));
    let course = same.find((x) => !bolum || low(offlineDept(x)) === low(bolum));
    const existed = !!course;
    if (!course) {
      // Bölümü boş bırakılmış ders, yazılan bölüme bağlanır
      course = same.find((x) => !offlineDept(x));
      if (course) course.bolum = bolum;
    }
    if (!course) {
      course = { id: Date.now(), ders_kodu: kod, ders_adi: adi, bolum };
      store.courses.push(course);
    }
    return { course, existed };
  }

  function calcScoreLocal(answerKey, answers, penalty = 4) {
    let dogru = 0, yanlis = 0, bos = 0, cift = 0;
    const detaylar = answerKey.map((correct, i) => {
      const g = answers[i] || '-';
      let durum = 'YANLIS', dogru_mu = 0;
      if (g === '-') { bos++; durum = 'BOS'; }
      else if (g === 'CIFT') { cift++; yanlis++; durum = 'CIFT'; }
      else if (g === correct) { dogru++; durum = 'DOGRU'; dogru_mu = 1; }
      else { yanlis++; durum = 'YANLIS'; }
      return { soru_no: i + 1, dogru_cevap: correct, isaretlenen: g, durum, dogru_mu };
    });
    // Tam sayı tabanlı hassas ondalık aritmetik (IEEE 754 hatasını önler)
    const netTimes100 = penalty > 0
      ? Math.max(0, Math.round(dogru * 100 - (yanlis * 100) / penalty))
      : dogru * 100;
    const net = (netTimes100 / 100).toFixed(2);
    const puan = Math.min(100, Math.max(0, (netTimes100 / answerKey.length))).toFixed(2);
    return {
      soru_sayisi: answerKey.length,
      dogru_sayisi: dogru,
      yanlis_sayisi: yanlis,
      bos_sayisi: bos,
      cift_isaret_sayisi: cift,
      net_sayisi: net,
      puan,
      yanlis_goturme_orani: penalty,
      detaylar,
    };
  }

  // ==================== HTTP REQUEST WRAPPER ====================
  const SERVER_DOWN = 'Sunucuya ulaşılamıyor. BASLAT.bat dosyasını çalıştırıp sayfayı yenileyin.';
  const netFetch = (url, opts) => fetch(url, opts).catch(() => { throw fail(SERVER_DOWN, 0); });

  async function request(method, path, body = null, retryAuth = true) {
    const tokens = getTokens();
    const headers = { 'Content-Type': 'application/json' };
    if (tokens.access) headers['Authorization'] = `Bearer ${tokens.access}`;

    const res = await netFetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    if (res.status === 401 && retryAuth && tokens.refresh && !path.includes('/auth/')) {
      const refRes = await netFetch(`${BASE_URL}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: tokens.refresh }),
      });
      if (refRes.ok) {
        const refData = await refRes.json();
        saveAuth(refData);
        return request(method, path, body, false);
      }
    }
    if (res.status === 401 && !path.includes('/auth/')) onAuthExpired();

    const data = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
    if (!res.ok) throw fail(data.error || `HTTP ${res.status}`, res.status);
    return data;
  }

  // Çalışma modu yalnızca açılışta belirlenir; sunucu sonradan kapanırsa sessizce yerel depoya geçilmez
  async function detectMode() {
    try {
      const data = await request('GET', '/api/v1/health');
      backendOnline = !!data.success;
      return backendOnline ? data : null;
    } catch (_) {
      backendOnline = false;
      return null;
    }
  }

  const isServerUp = () => fetch(`${BASE_URL}/api/v1/health`).then((r) => r.ok, () => false);

  async function checkHealth() {
    if (!backendOnline) return null;
    return request('GET', '/api/v1/health').catch(() => null);
  }

  async function login(kimlik, sifre) {
    if (!backendOnline) {
      const id = kimlik.includes('@') ? normalizeEmail(kimlik) : normalizePhone(kimlik);
      const acc = id && getOfflineAccounts().find((a) => a.eposta === id || a.telefon === id);
      if (!acc) {
        throw fail('Bu hesap bu tarayıcıda yok. Sunucudaki hesabınız için BASLAT.bat dosyasını çalıştırın.', 401);
      }
      if ((await hashOffline(sifre, acc.salt)) !== acc.hash) {
        throw fail('E-posta/telefon veya şifre hatalı.', 401);
      }
      localStorage.setItem(OFFLINE_SESSION, acc.id);
      return { success: true, user: publicUser(acc) };
    }
    const data = await request('POST', '/api/v1/auth/login', { kimlik, sifre });
    saveAuth(data);
    return data;
  }

  async function register({ ad_soyad, eposta, telefon, sifre }) {
    if (!backendOnline) {
      const accounts = getOfflineAccounts();
      const mail = eposta ? normalizeEmail(eposta) : null;
      const tel = telefon ? normalizePhone(telefon) : null;
      if (accounts.some((a) => (mail && a.eposta === mail) || (tel && a.telefon === tel))) {
        throw fail('Bu e-posta veya telefon numarası zaten kayıtlı.', 409);
      }
      const salt = newSalt();
      const acc = { id: Date.now(), ad_soyad, eposta: mail, telefon: tel, salt, hash: await hashOffline(sifre, salt) };
      localStorage.setItem(OFFLINE_ACCOUNTS, JSON.stringify([...accounts, acc]));
      localStorage.setItem(OFFLINE_SESSION, acc.id);
      claimLegacyStore();
      return { success: true, user: publicUser(acc) };
    }
    const data = await request('POST', '/api/v1/auth/register', { ad_soyad, eposta, telefon, sifre });
    saveAuth(data);
    return data;
  }

  async function changePassword(eski_sifre, yeni_sifre) {
    if (!backendOnline) {
      const accounts = getOfflineAccounts();
      const acc = accounts.find((a) => a.id === Number(localStorage.getItem(OFFLINE_SESSION)));
      if (!acc || (await hashOffline(eski_sifre, acc.salt)) !== acc.hash) throw fail('Mevcut şifre hatalı.', 400);
      acc.salt = newSalt();
      acc.hash = await hashOffline(yeni_sifre, acc.salt);
      localStorage.setItem(OFFLINE_ACCOUNTS, JSON.stringify(accounts));
      return { success: true };
    }
    return request('POST', '/api/v1/auth/change-password', { eski_sifre, yeni_sifre });
  }

  async function getCourses() {
    if (!backendOnline) {
      const store = getOfflineStore();
      return store.courses.map((x) => ({ ...x, bolum: offlineDept(x), sinav_sayisi: store.exams.filter((e) => e.ders_id == x.id).length }));
    }
    const r = await request('GET', '/api/v1/courses');
    return r.data;
  }

  async function createCourse(payload) {
    if (!backendOnline) {
      const store = getOfflineStore();
      const { course, existed } = findOrCreateOfflineCourse(store, payload);
      if (existed) throw fail('Bu ders zaten listenizde var.', 409);
      saveOfflineStore(store);
      return course;
    }
    const r = await request('POST', '/api/v1/courses', payload);
    return r.data;
  }

  async function setCourseDept(id, bolum) {
    if (!backendOnline) {
      const store = getOfflineStore();
      store.courses.find((x) => x.id == id).bolum = bolum;
      saveOfflineStore(store);
      return;
    }
    await request('PUT', `/api/v1/courses/${id}`, { bolum });
  }

  async function deleteCourse(id) {
    if (!backendOnline) {
      const store = getOfflineStore();
      if (store.exams.some((e) => e.ders_id == id)) {
        throw fail('Bu derse bağlı sınavlar var. Önce sınavları silin.', 409);
      }
      store.courses = store.courses.filter((x) => x.id != id);
      saveOfflineStore(store);
      return true;
    }
    await request('DELETE', `/api/v1/courses/${id}`);
    return true;
  }

  async function getExams() {
    if (!backendOnline) {
      const store = getOfflineStore();
      return store.exams.map((e) => {
        const puan = store.results.filter((r) => r.sinav_id == e.id).map((r) => Number(r.puan));
        const ort = puan.length ? (puan.reduce((a, b) => a + b, 0) / puan.length).toFixed(2) : 0;
        return { ...e, bolum: offlineExamDept(store, e), okunan_kagit: puan.length, ortalama_puan: Number(ort) };
      });
    }
    const r = await request('GET', '/api/v1/exams');
    return r.data;
  }

  async function createExam(payload) {
    if (!backendOnline) {
      const store = getOfflineStore();
      const { course } = findOrCreateOfflineCourse(store, payload);
      const exam = {
        ...payload,
        id: Date.now(),
        ders_id: course.id,
        ders_kodu: course.ders_kodu,
        ders_adi: course.ders_adi,
        soru_sayisi: payload.cevap_anahtari.length,
        sinav_tarihi: new Date().toISOString().slice(0, 10),
      };
      store.exams.unshift(exam);
      saveOfflineStore(store);
      return exam;
    }
    const r = await request('POST', '/api/v1/exams', payload);
    return r.data;
  }

  async function deleteExam(id) {
    if (!backendOnline) {
      const store = getOfflineStore();
      store.exams = store.exams.filter((e) => e.id != id);
      store.results = store.results.filter((r) => r.sinav_id != id);
      saveOfflineStore(store);
      return true;
    }
    await request('DELETE', `/api/v1/exams/${id}`);
    return true;
  }

  async function evaluate(payload) {
    if (!backendOnline) {
      const store = getOfflineStore();
      const exam = store.exams.find((e) => e.id == payload.sinav_id);
      if (!exam) throw new Error('Sınav bulunamadı.');
      const score = calcScoreLocal(exam.cevap_anahtari, payload.cevaplar, exam.yanlis_goturme_orani);
      const record = {
        sinav_id: exam.id,
        sinav_adi: exam.sinav_adi,
        okul_no: payload.okul_no,
        ad_soyad: listedName(store, payload.okul_no) || payload.ad_soyad || `Öğrenci ${payload.okul_no}`,
        islem_suresi_ms: payload.islem_suresi_ms || 120,
        okuma_kaynagi: payload.okuma_kaynagi || 'dosya',
        okunma_tarihi: new Date().toISOString().slice(0, 19).replace('T', ' '),
        ...score,
      };
      store.results = store.results.filter((r) => !(r.sinav_id == exam.id && r.okul_no === payload.okul_no));
      store.results.unshift(record);
      saveOfflineStore(store);
      return record;
    }
    const r = await request('POST', '/api/v1/exams/evaluate', payload);
    return r.data;
  }

  async function startBulkEvaluate(sinav_id, formlar) {
    if (!backendOnline) {
      const jobId = 'offline-job-' + Date.now();
      const results = [];
      for (const f of formlar) {
        const res = await evaluate({ sinav_id, okul_no: f.okul_no, ad_soyad: f.ad_soyad, cevaplar: f.cevaplar, okuma_kaynagi: 'toplu_kuyruk' });
        results.push({ okul_no: res.okul_no, ad_soyad: res.ad_soyad, dogru: res.dogru_sayisi, yanlis: res.yanlis_sayisi, bos: res.bos_sayisi, cift: res.cift_isaret_sayisi, net: res.net_sayisi, puan: res.puan, durum: 'basarili' });
      }
      return {
        job_id: jobId,
        offlineDone: true,
        data: { job_id: jobId, durum: 'tamamlandi', toplam_form: formlar.length, islenen_form: formlar.length, basarili_form: results.length, hatali_form: 0, sonuclar: results },
      };
    }
    return request('POST', '/api/v1/exams/bulk-evaluate', { sinav_id, formlar });
  }

  // EventSource, Authorization başlığı gönderemediği için SSE akışı fetch ile okunur
  async function subscribeJob(jobId, onUpdate, onDone) {
    if (!backendOnline) return;
    const isDone = (d) => d.durum === 'tamamlandi' || d.durum === 'hatali';
    try {
      const res = await fetch(`${BASE_URL}/api/v1/jobs/${jobId}/stream`, {
        headers: { Authorization: `Bearer ${getTokens().access}` },
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop();
        for (const part of parts) {
          const data = JSON.parse(part.replace(/^data: /, ''));
          onUpdate(data);
          if (isDone(data)) {
            if (onDone) onDone(data);
            return;
          }
        }
      }
    } catch (_) {}
    // Akış yarıda kesildiyse iş bitene kadar durumu sorgula
    for (let i = 0; i < 120; i++) {
      const r = await request('GET', `/api/v1/jobs/${jobId}`).catch(() => null);
      if (!r) return;
      onUpdate(r.data);
      if (isDone(r.data)) {
        if (onDone) onDone(r.data);
        return;
      }
      await new Promise((ok) => setTimeout(ok, 1000));
    }
  }

  // Profildeki okuma geçmişi; derece, öğrencinin o sınavdaki puan sırasıdır
  // Öğretmenin elle eklediği öğrenci listesi
  const listedName = (store, okulNo) => (store.students || []).find((x) => x.okul_no === okulNo)?.ad_soyad;

  async function getStudents() {
    if (!backendOnline) return getOfflineStore().students || [];
    return (await request('GET', '/api/v1/profile/students')).data;
  }

  async function addStudent(payload) {
    if (!backendOnline) {
      const store = getOfflineStore();
      store.students = store.students || [];
      if (listedName(store, payload.okul_no)) throw fail('Bu okul numarası listenizde zaten var.', 409);
      store.students.push({ id: Date.now(), ...payload });
      saveOfflineStore(store);
      return;
    }
    await request('POST', '/api/v1/profile/students', payload);
  }

  async function removeStudent(id) {
    if (!backendOnline) {
      const store = getOfflineStore();
      store.students = (store.students || []).filter((x) => x.id != id);
      saveOfflineStore(store);
      return;
    }
    await request('DELETE', `/api/v1/profile/students/${id}`);
  }

  async function getReadings() {
    if (!backendOnline) {
      const store = getOfflineStore();
      const { exams, results } = store;
      return results.flatMap((r) => {
        const exam = exams.find((e) => e.id == r.sinav_id);
        if (!exam) return [];
        const same = results.filter((x) => x.sinav_id == r.sinav_id);
        const derece = 1 + same.filter((x) => Number(x.puan) > Number(r.puan)).length;
        const { sinav_adi, donem, sinif, akademik_yil, ders_kodu, ders_adi } = exam;
        return [{ ...r, ad_soyad: listedName(store, r.okul_no) || r.ad_soyad, sinav_adi, donem, sinif, akademik_yil, ders_kodu, ders_adi, bolum: offlineExamDept(store, exam), derece, katilan: same.length }];
      });
    }
    return (await request('GET', '/api/v1/profile/readings')).data;
  }

  // Bir öğrencinin kağıdı ve soru soru değerlendirmesi
  async function getResult(r) {
    if (!backendOnline) {
      const { exams, results } = getOfflineStore();
      const found = results.find((x) => x.sinav_id == r.sinav_id && x.okul_no === r.okul_no);
      const exam = exams.find((e) => e.id == r.sinav_id);
      return { ...r, ...found, ad_soyad: r.ad_soyad, kitapcik: exam?.kitapcik, goruntu: null };
    }
    return (await request('GET', `/api/v1/results/${r.id}`)).data;
  }

  // Okutulan kağıdı saklar. Saklanamazsa okuma yine kaydedilir, yalnızca görüntüsü olmaz.
  async function savePaper(canvas) {
    if (!backendOnline) return null;
    try {
      return (await request('POST', '/api/v1/papers', { goruntu: canvas.toDataURL('image/jpeg', 0.8) })).goruntu_id;
    } catch (err) {
      console.warn('Kağıt görüntüsü saklanamadı:', err.message);
      return null;
    }
  }

  async function getExamResults(examId) {
    if (!backendOnline) {
      return getOfflineStore().results.filter((r) => r.sinav_id == examId);
    }
    const r = await request('GET', `/api/v1/exams/${examId}/results`);
    return r.data;
  }

  async function getExamAnalytics(examId) {
    if (!backendOnline) {
      const store = getOfflineStore();
      const exam = store.exams.find((e) => e.id == examId);
      const res = store.results.filter((r) => r.sinav_id == examId);
      const puanlar = res.map((r) => Number(r.puan));
      const n = puanlar.length;
      const avg = n ? Number((puanlar.reduce((a, b) => a + b, 0) / n).toFixed(2)) : 0;
      const bins = [0, 0, 0, 0, 0];
      puanlar.forEach((p) => { bins[Math.min(4, Math.floor(p / 20))]++; });
      const madde = (exam?.cevap_anahtari || []).map((sik, idx) => {
        let d = 0, y = 0, b = 0, c = 0;
        res.forEach((r) => {
          const item = r.detaylar?.[idx];
          if (!item) return;
          if (item.durum === 'DOGRU') d++;
          else if (item.durum === 'BOS') b++;
          else if (item.durum === 'CIFT') c++;
          else y++;
        });
        return { soru_no: idx + 1, dogru_sik: sik, dogru: d, yanlis: y, bos: b, cift: c, basari_yuzdesi: n ? Number(((d / n) * 100).toFixed(1)) : 0 };
      });
      return {
        sinav: exam,
        ozet: {
          katilimci: n, ortalama_puan: avg, ortalama_net: n ? Number((res.reduce((a, r) => a + Number(r.net_sayisi), 0) / n).toFixed(2)) : 0,
          en_yuksek_puan: n ? Math.max(...puanlar) : 0, en_dusuk_puan: n ? Math.min(...puanlar) : 0,
          standart_sapma: 0, basari_orani: n ? Number(((puanlar.filter((p) => p >= 50).length / n) * 100).toFixed(1)) : 0,
          ortalama_okuma_ms: 140,
        },
        dagilim: { etiketler: ['0-19', '20-39', '40-59', '60-79', '80-100'], sayilar: bins },
        madde_analizi: madde,
      };
    }
    const r = await request('GET', `/api/v1/exams/${examId}/analytics`);
    return r.data;
  }

  async function getLogs() {
    if (!backendOnline) return [];
    const r = await request('GET', '/api/v1/logs?limit=50');
    return r.data;
  }

  async function getJobs() {
    if (!backendOnline) return [];
    const r = await request('GET', '/api/v1/jobs');
    return r.data;
  }

  async function fetchCsv(examId) {
    const url = `${BASE_URL}/api/v1/exams/${examId}/export/csv`;
    const get = () => netFetch(url, { headers: { Authorization: `Bearer ${getTokens().access}` } });
    let res = await get();
    if (res.status === 401) {
      await request('GET', '/api/v1/courses'); // gerekirse oturumu yeniler
      res = await get();
    }
    if (!res.ok) throw fail(`Rapor indirilemedi (HTTP ${res.status}).`, res.status);
    return res.blob();
  }

  return {
    isOnline: () => backendOnline,
    getTokens,
    clearAuth,
    isServerUp,
    getReadings,
    getResult,
    savePaper,
    getStudents,
    addStudent,
    removeStudent,
    detectMode,
    checkHealth,
    login,
    register,
    changePassword,
    normalizePhone,
    normalizeEmail,
    setAuthExpiredHandler: (fn) => { onAuthExpired = fn; },
    getCourses,
    createCourse,
    deleteCourse,
    setCourseDept,
    getExams,
    createExam,
    deleteExam,
    evaluate,
    startBulkEvaluate,
    subscribeJob,
    getExamResults,
    getExamAnalytics,
    getLogs,
    getJobs,
    fetchCsv,
    calcScoreLocal,
  };
})();

window.ApiClient = ApiClient;
