/**
 * Sayfa ile veri arasındaki bağlantı.
 * Sunucu çalışıyorsa REST API (JWT) ile konuşur. Sayfa sunucusuz açıldıysa aynı işlemler tarayıcı deposunda
 * (LocalStorage) yapılır; bu moddaki hesaplar ve sınavlar yalnızca o tarayıcıda kalır.
 */
const ApiClient = (() => {
  const BASE_URL = `${window.location.protocol.startsWith('http') ? '' : 'http://localhost:8080'}/api/v1`;
  let online = false;
  let onAuthExpired = () => {};

  const read = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; }
  };
  const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const fail = (message, status) => Object.assign(new Error(message), { status });
  const low = (v) => v.toLocaleLowerCase('tr');

  // Sunucudaki normalize_phone / normalize_email ile aynı kurallar
  function normalizePhone(value) {
    let d = value.replace(/\D/g, '');
    if (d.startsWith('0090')) d = d.slice(4);
    else if (d.startsWith('90') && d.length === 12) d = d.slice(2);
    else if (d.startsWith('0')) d = d.slice(1);
    return /^5\d{9}$/.test(d) ? `+90${d}` : null;
  }
  function normalizeEmail(value) {
    const v = value.trim().toLowerCase();
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
  }

  // ==================== SUNUCU BAĞLANTISI ====================
  const TOKENS = { access_token: 'optik_access_token', refresh_token: 'optik_refresh_token' };
  const token = (name) => (online && localStorage.getItem(TOKENS[name])) || '';

  function saveSession(data) {
    Object.entries(TOKENS).forEach(([name, key]) => { if (data[name]) localStorage.setItem(key, data[name]); });
    write('optik_user', data.user);
    return data;
  }

  async function send(method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (token('access_token')) headers.Authorization = `Bearer ${token('access_token')}`;
    return fetch(BASE_URL + path, { method, headers, body: body && JSON.stringify(body) }).catch(() => {
      throw fail('Sunucuya ulaşılamıyor. BASLAT.bat dosyasını çalıştırıp sayfayı yenileyin.', 0);
    });
  }

  // Oturum süresi dolduysa bir kez yenilenir ve istek tekrarlanır
  async function sendAuthorized(method, path, body) {
    let res = await send(method, path, body);
    if (res.status !== 401 || path.startsWith('/auth/')) return res;
    if (token('refresh_token')) {
      const renewed = await send('POST', '/auth/refresh', { refresh_token: token('refresh_token') });
      if (renewed.ok) {
        saveSession(await renewed.json());
        res = await send(method, path, body);
      }
    }
    if (res.status === 401) onAuthExpired();
    return res;
  }

  async function request(method, path, body) {
    const res = await sendAuthorized(method, path, body);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw fail(data.error || `HTTP ${res.status}`, res.status);
    return data;
  }
  const getData = async (path) => (await request('GET', path)).data;

  const server = {
    getUser: () => read('optik_user', null),
    clearAuth: () => [...Object.values(TOKENS), 'optik_user'].forEach((key) => localStorage.removeItem(key)),
    login: async (kimlik, sifre) => saveSession(await request('POST', '/auth/login', { kimlik, sifre })),
    register: async (account) => saveSession(await request('POST', '/auth/register', account)),
    changePassword: (eski_sifre, yeni_sifre) => request('POST', '/auth/change-password', { eski_sifre, yeni_sifre }),
    getCourses: () => getData('/courses'),
    createCourse: (course) => request('POST', '/courses', course),
    setCourseDept: (id, bolum) => request('PUT', `/courses/${id}`, { bolum }),
    deleteCourse: (id) => request('DELETE', `/courses/${id}`),
    getExams: () => getData('/exams'),
    createExam: (exam) => request('POST', '/exams', exam),
    deleteExam: (id) => request('DELETE', `/exams/${id}`),
    evaluate: async (form) => (await request('POST', '/exams/evaluate', form)).data,
    startBulkEvaluate: (sinav_id, formlar) => request('POST', '/exams/bulk-evaluate', { sinav_id, formlar }),
    getJobs: () => getData('/jobs'),
    getStudents: () => getData('/profile/students'),
    addStudent: (student) => request('POST', '/profile/students', student),
    removeStudent: (id) => request('DELETE', `/profile/students/${id}`),
    getReadings: () => getData('/profile/readings'),
    getResult: (r) => getData(`/results/${r.id}`),
    getExamResults: (id) => getData(`/exams/${id}/results`),
    getExamAnalytics: (id) => getData(`/exams/${id}/analytics`),
    getLogs: () => getData('/logs?limit=50'),

    // Kağıt saklanamazsa okuma yine kaydedilir, yalnızca görüntüsü olmaz
    savePaper: (canvas) => request('POST', '/papers', { goruntu: canvas.toDataURL('image/jpeg', 0.8) })
      .then((r) => r.goruntu_id, (err) => { console.warn('Kağıt görüntüsü saklanamadı:', err.message); return null; }),

    async fetchCsv(id) {
      const res = await sendAuthorized('GET', `/exams/${id}/export/csv`);
      if (!res.ok) throw fail(`Rapor indirilemedi (HTTP ${res.status}).`, res.status);
      return res.blob();
    },

    // İşin ilerlemesini canlı yayından (SSE) okur; yayın kesilirse iş bitene kadar durumu sorar
    async subscribeJob(jobId, onUpdate, onDone) {
      const finished = (job) => {
        onUpdate(job);
        const done = ['tamamlandi', 'hatali'].includes(job.durum);
        if (done) onDone(job);
        return done;
      };
      try {
        const reader = (await send('GET', `/jobs/${jobId}/stream`)).body.pipeThrough(new TextDecoderStream()).getReader();
        for (let buf = ''; ;) {
          const { value, done } = await reader.read();
          if (done) break;
          const parts = (buf + value).split('\n\n');
          buf = parts.pop();
          for (const part of parts) if (finished(JSON.parse(part.replace(/^data: /, '')))) return;
        }
      } catch (_) {}
      for (let i = 0; i < 120; i++) {
        const job = await getData(`/jobs/${jobId}`).catch(() => null);
        if (!job || finished(job)) return;
        await new Promise((ok) => setTimeout(ok, 1000));
      }
    },
  };

  // ==================== ÇEVRİMDIŞI MOD ====================
  const ACCOUNTS = 'optik_offline_hesaplar';
  const SESSION = 'optik_offline_oturum';
  const LEGACY = 'optik_okuma_offline_v2';

  const accounts = () => read(ACCOUNTS, []);
  const storeKey = () => `optik_offline_depo_${localStorage.getItem(SESSION)}`;
  const getStore = () => ({ courses: [], exams: [], results: [], students: [], ...read(storeKey(), {}) });
  // Depoyu okur, değiştirir ve kaydeder
  const change = (edit) => {
    const store = getStore();
    const result = edit(store);
    write(storeKey(), store);
    return result;
  };
  const publicUser = ({ id, ad_soyad, eposta, telefon }) => ({ id, ad_soyad, eposta, telefon, rol: 'egitmen' });
  const openSession = (account) => {
    localStorage.setItem(SESSION, account.id);
    return { user: publicUser(account) };
  };

  const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  async function hashPassword(sifre, salt = hex(crypto.getRandomValues(new Uint8Array(16)))) {
    if (!crypto.subtle) throw fail('Bu tarayıcı çevrimdışı şifrelemeyi desteklemiyor. BASLAT.bat ile sunucuyu açın.', 400);
    const bytes = (v) => new TextEncoder().encode(v);
    const key = await crypto.subtle.importKey('raw', bytes(sifre), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(salt), iterations: 120000 }, key, 256);
    return { salt, hash: hex(new Uint8Array(bits)) };
  }
  const checkPassword = async (account, sifre) => (await hashPassword(sifre, account.salt)).hash === account.hash;

  // Hesap sisteminden önce bu tarayıcıda girilen sınavlar, ilk açılan hesaba aktarılır
  function claimLegacyStore() {
    const old = read(LEGACY, null);
    if (!old || localStorage.getItem(`${LEGACY}_aktarildi`)) return;
    const used = new Set(old.results.map((r) => String(r.sinav_id)));
    const exams = old.exams
      .filter((e) => e.id > 2 || used.has(String(e.id)))
      .map((e) => ({ sinav_turu: 'diger', donem: 'guz', sinif: 1, akademik_yil: '2026-2027', ...e }));
    const courses = old.courses.filter((c) => c.id > 2 || exams.some((e) => e.ders_id == c.id));
    write(storeKey(), { courses, exams, results: old.results });
    localStorage.setItem(`${LEGACY}_aktarildi`, '1');
  }

  // Bölüm bilgisinden önce kaydedilmiş hazır örnek derslerin bölümü bellidir
  const deptOf = (x) => x.bolum ?? (/^(BMG|BPR)/.test(x.ders_kodu || '') ? 'Bilgisayar Programcılığı' : '');
  const examDept = (store, exam) => deptOf(store.courses.find((x) => x.id == exam.ders_id) || exam);
  const listedName = (store, okulNo) => store.students.find((x) => x.okul_no === okulNo)?.ad_soyad;
  const average = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);

  function findOrCreateCourse(store, { ders_adi, ders_kodu = '', bolum = '' }) {
    const kod = ders_kodu.trim().toUpperCase();
    const same = store.courses.filter((x) => low(x.ders_adi) === low(ders_adi) && (!kod || kod === x.ders_kodu));
    const existing = same.find((x) => !bolum || low(deptOf(x)) === low(bolum));
    if (existing) return { course: existing, existed: true };
    let course = same.find((x) => !deptOf(x)); // Bölümü boş bırakılmış ders, yazılan bölüme bağlanır
    if (!course) store.courses.push(course = { id: Date.now(), ders_kodu: kod, ders_adi });
    course.bolum = bolum;
    return { course };
  }

  // Sunucudaki calculate_exact_score ile aynı kural; tam sayıyla hesaplanır, kayan nokta sapması olmaz
  function calcScore(answerKey, answers, penalty) {
    const count = { DOGRU: 0, YANLIS: 0, BOS: 0, CIFT: 0 };
    const detaylar = answerKey.map((dogru_cevap, i) => {
      const isaretlenen = answers[i] || '-';
      const durum = { '-': 'BOS', CIFT: 'CIFT' }[isaretlenen] || (isaretlenen === dogru_cevap ? 'DOGRU' : 'YANLIS');
      count[durum]++;
      return { soru_no: i + 1, dogru_cevap, isaretlenen, durum, dogru_mu: Number(durum === 'DOGRU') };
    });
    const yanlis = count.YANLIS + count.CIFT;
    const net100 = Math.max(0, Math.round(count.DOGRU * 100 - (penalty ? (yanlis * 100) / penalty : 0)));
    return {
      soru_sayisi: answerKey.length,
      dogru_sayisi: count.DOGRU,
      yanlis_sayisi: yanlis,
      bos_sayisi: count.BOS,
      cift_isaret_sayisi: count.CIFT,
      net_sayisi: (net100 / 100).toFixed(2),
      puan: (net100 / answerKey.length).toFixed(2),
      yanlis_goturme_orani: penalty,
      detaylar,
    };
  }

  const offline = {
    getUser() {
      const account = accounts().find((a) => a.id === read(SESSION));
      return account ? publicUser(account) : null;
    },
    clearAuth: () => localStorage.removeItem(SESSION),
    async login(kimlik, sifre) {
      const id = kimlik.includes('@') ? normalizeEmail(kimlik) : normalizePhone(kimlik);
      const account = id && accounts().find((a) => a.eposta === id || a.telefon === id);
      if (!account) throw fail('Bu hesap bu tarayıcıda yok. Sunucudaki hesabınız için BASLAT.bat dosyasını çalıştırın.', 401);
      if (!(await checkPassword(account, sifre))) throw fail('E-posta/telefon veya şifre hatalı.', 401);
      return openSession(account);
    },
    async register({ ad_soyad, eposta, telefon, sifre }) {
      const account = { id: Date.now(), ad_soyad, eposta: normalizeEmail(eposta), telefon: normalizePhone(telefon) };
      if (accounts().some((a) => ['eposta', 'telefon'].some((k) => a[k] && a[k] === account[k]))) {
        throw fail('Bu e-posta veya telefon numarası zaten kayıtlı.', 409);
      }
      Object.assign(account, await hashPassword(sifre));
      write(ACCOUNTS, [...accounts(), account]);
      const session = openSession(account);
      claimLegacyStore();
      return session;
    },
    async changePassword(eski, yeni) {
      const list = accounts();
      const account = list.find((a) => a.id === read(SESSION));
      if (!account || !(await checkPassword(account, eski))) throw fail('Mevcut şifre hatalı.', 400);
      Object.assign(account, await hashPassword(yeni));
      write(ACCOUNTS, list);
    },

    getCourses() {
      const { courses, exams } = getStore();
      return courses.map((x) => ({ ...x, bolum: deptOf(x), sinav_sayisi: exams.filter((e) => e.ders_id == x.id).length }));
    },
    createCourse: (payload) => change((store) => {
      if (findOrCreateCourse(store, payload).existed) throw fail('Bu ders zaten listenizde var.', 409);
    }),
    setCourseDept: (id, bolum) => change((store) => { store.courses.find((x) => x.id == id).bolum = bolum; }),
    deleteCourse: (id) => change((store) => {
      if (store.exams.some((e) => e.ders_id == id)) throw fail('Bu derse bağlı sınavlar var. Önce sınavları silin.', 409);
      store.courses = store.courses.filter((x) => x.id != id);
    }),

    getExams() {
      const store = getStore();
      return store.exams.map((e) => {
        const puanlar = store.results.filter((r) => r.sinav_id == e.id).map((r) => Number(r.puan));
        return { ...e, bolum: examDept(store, e), okunan_kagit: puanlar.length, ortalama_puan: Number(average(puanlar).toFixed(2)) };
      });
    },
    createExam: (payload) => change((store) => {
      const { id: ders_id, ders_kodu, ders_adi } = findOrCreateCourse(store, payload).course;
      store.exams.unshift({
        ...payload, id: Date.now(), ders_id, ders_kodu, ders_adi,
        soru_sayisi: payload.cevap_anahtari.length, sinav_tarihi: new Date().toISOString().slice(0, 10),
      });
    }),
    deleteExam: (id) => change((store) => {
      store.exams = store.exams.filter((e) => e.id != id);
      store.results = store.results.filter((r) => r.sinav_id != id);
    }),

    evaluate: ({ sinav_id, okul_no, ad_soyad, cevaplar, islem_suresi_ms = 120, okuma_kaynagi }) => change((store) => {
      const exam = store.exams.find((e) => e.id == sinav_id);
      if (!exam) throw fail('Sınav bulunamadı.', 404);
      const record = {
        sinav_id: exam.id,
        sinav_adi: exam.sinav_adi,
        okul_no,
        ad_soyad: listedName(store, okul_no) || ad_soyad || `Öğrenci ${okul_no}`,
        islem_suresi_ms,
        okuma_kaynagi,
        okunma_tarihi: new Date().toISOString().slice(0, 19).replace('T', ' '),
        ...calcScore(exam.cevap_anahtari, cevaplar, exam.yanlis_goturme_orani),
      };
      store.results = [record, ...store.results.filter((r) => !(r.sinav_id == exam.id && r.okul_no === okul_no))];
      return record;
    }),
    startBulkEvaluate(sinav_id, formlar) {
      const sonuclar = formlar.map((form) => {
        const r = offline.evaluate({ ...form, sinav_id, okuma_kaynagi: 'toplu_kuyruk' });
        return {
          okul_no: r.okul_no, ad_soyad: r.ad_soyad, dogru: r.dogru_sayisi, yanlis: r.yanlis_sayisi, bos: r.bos_sayisi,
          net: r.net_sayisi, puan: r.puan, durum: 'basarili',
        };
      });
      const n = formlar.length;
      return { offlineDone: true, data: { job_id: `offline-job-${Date.now()}`, durum: 'tamamlandi', toplam_form: n, islenen_form: n, basarili_form: n, hatali_form: 0, sonuclar } };
    },
    getJobs: () => [],
    savePaper: () => null,

    getStudents: () => getStore().students,
    addStudent: (student) => change((store) => {
      if (listedName(store, student.okul_no)) throw fail('Bu okul numarası listenizde zaten var.', 409);
      store.students.push({ id: Date.now(), ...student });
    }),
    removeStudent: (id) => change((store) => { store.students = store.students.filter((x) => x.id != id); }),

    getReadings() {
      const store = getStore();
      return store.results.flatMap((r) => {
        const exam = store.exams.find((e) => e.id == r.sinav_id);
        if (!exam) return [];
        const same = store.results.filter((x) => x.sinav_id == r.sinav_id);
        const { sinav_adi, donem, sinif, akademik_yil, ders_kodu, ders_adi, kitapcik } = exam;
        return [{
          ...r, sinav_adi, donem, sinif, akademik_yil, ders_kodu, ders_adi, kitapcik, bolum: examDept(store, exam),
          ad_soyad: listedName(store, r.okul_no) || r.ad_soyad,
          derece: 1 + same.filter((x) => Number(x.puan) > Number(r.puan)).length,
          katilan: same.length,
        }];
      });
    },
    getResult: (reading) => reading, // Çevrimdışı kayıtta cevaplar listenin içindedir
    getExamResults: (id) => getStore().results.filter((r) => r.sinav_id == id),

    getExamAnalytics(id) {
      const exam = getStore().exams.find((e) => e.id == id);
      const results = offline.getExamResults(id);
      const puanlar = results.map((r) => Number(r.puan));
      const ortalama = average(puanlar);
      const percent = (n) => (results.length ? Number(((n / results.length) * 100).toFixed(1)) : 0);
      const sayilar = [0, 0, 0, 0, 0];
      puanlar.forEach((p) => { sayilar[Math.min(4, Math.floor(p / 20))]++; });
      return {
        ozet: {
          katilimci: results.length,
          ortalama_puan: Number(ortalama.toFixed(2)),
          ortalama_net: Number(average(results.map((r) => Number(r.net_sayisi))).toFixed(2)),
          en_yuksek_puan: Math.max(0, ...puanlar),
          en_dusuk_puan: puanlar.length ? Math.min(...puanlar) : 0,
          standart_sapma: Number(Math.sqrt(average(puanlar.map((p) => (p - ortalama) ** 2))).toFixed(2)),
          basari_orani: percent(puanlar.filter((p) => p >= 50).length),
          ortalama_okuma_ms: Number(average(results.map((r) => r.islem_suresi_ms)).toFixed(1)),
        },
        dagilim: { etiketler: ['0-19', '20-39', '40-59', '60-79', '80-100'], sayilar },
        madde_analizi: exam.cevap_anahtari.map((dogru_sik, i) => {
          const count = (durum) => results.filter((r) => r.detaylar[i]?.durum === durum).length;
          const dogru = count('DOGRU');
          return { soru_no: i + 1, dogru_sik, dogru, yanlis: count('YANLIS'), bos: count('BOS'), cift: count('CIFT'), basari_yuzdesi: percent(dogru) };
        }),
      };
    },
    fetchCsv(id) {
      const rows = offline.getExamResults(id).map((r) => [r.okul_no, r.ad_soyad, r.dogru_sayisi, r.yanlis_sayisi, r.bos_sayisi, r.net_sayisi, r.puan].join(';'));
      return new Blob([['\ufeffOkul No;Ad Soyad;Doğru;Yanlış;Boş;Net;Puan', ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    },
  };

  // Her işlem, o anki moda göre sunucuda ya da tarayıcı deposunda yapılır
  const api = Object.fromEntries(Object.keys(server).map((name) =>
    [name, async (...args) => (online ? server : offline)[name](...args)]));
  const checkHealth = () => request('GET', '/health');

  return {
    ...api,
    getUser: () => (online ? server : offline).getUser(),
    clearAuth: () => (online ? server : offline).clearAuth(),
    isOnline: () => online,
    // Çalışma modu yalnızca açılışta belirlenir; sunucu sonradan kapanırsa sessizce yerel depoya geçilmez
    detectMode: async () => (online = await checkHealth().then(() => true, () => false)),
    isServerUp: () => fetch(`${BASE_URL}/health`).then((r) => r.ok, () => false),
    checkHealth,
    normalizePhone,
    normalizeEmail,
    setAuthExpiredHandler: (fn) => { onAuthExpired = fn; },
  };
})();
