/**
 * Optik Sınav Okuma ve Değerlendirme Sistemi — ekran işlemleri (düğmeler, listeler, formlar)
 */
(() => {
  // ==================== ORTAK YARDIMCILAR ====================
  const $ = (id) => document.getElementById(id);
  const all = (selector) => document.querySelectorAll(selector);
  const val = (id) => $(id).value.trim();
  const on = (id, event, handler) => $(id).addEventListener(event, handler);
  const click = (id, handler) => on(id, 'click', handler);
  const setValues = (values) => Object.entries(values).forEach(([id, v]) => { $(id).value = v; });
  const activate = (selector, isActive) => all(selector).forEach((el) => el.classList.toggle('active', isActive(el)));
  const randomItem = (list) => list[Math.floor(Math.random() * list.length)];
  const randomStudentNo = () => `254309${100 + Math.floor(Math.random() * 899)}`;

  // Kullanıcıların yazdığı metinler HTML'e her zaman kaçışlı basılır
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ESC[ch]);

  const options = (map) => Object.entries(map).map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');
  const sameOptions = (list) => options(Object.fromEntries(list.map((x) => [x, x])));
  const badge = (color, text) => `<span class="badge badge-${color}">${text}</span>`;
  const kpi = (color, label, value, sub = '') => `
    <div class="kpi ${color}"><div class="kpi-label">${label}</div><div class="kpi-val">${value}</div>${sub && `<div class="kpi-sub">${sub}</div>`}</div>`;
  const emptyRow = (columns, text) => `<tr><td colspan="${columns}" class="empty">${text}</td></tr>`;
  const initial = (name) => `<span class="saved-avatar" data-no-i18n>${esc([...name][0].toLocaleUpperCase('tr'))}</span>`;

  function toast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }
  const warn = (msg, focusId) => {
    toast(msg, 'warn');
    if (focusId) $(focusId).focus();
  };

  // İşlemi yapar, hata olursa bildirim gösterir
  const attempt = async (action) => {
    try { return await action(); } catch (err) { toast(err.message, 'err'); }
  };

  async function loadImage(source) {
    const img = new Image();
    if (typeof source === 'string') {
      img.crossOrigin = 'anonymous';
      img.src = source;
      await img.decode();
      return img;
    }
    const url = URL.createObjectURL(source);
    img.src = url;
    await img.decode().catch(() => { throw new Error(`Görsel açılamadı: ${source.name}`); }).finally(() => URL.revokeObjectURL(url));
    return img;
  }

  function download(href, name) {
    Object.assign(document.createElement('a'), { href, download: name }).click();
  }

  // ==================== SABİTLER ====================
  const SINAV_TURLERI = {
    vize: 'Ara Sınav (Vize)',
    final: 'Final Sınavı',
    butunleme: 'Bütünleme Sınavı',
    mazeret: 'Mazeret Sınavı',
    quiz: 'Kısa Sınav (Quiz)',
    tek_ders: 'Tek Ders Sınavı',
    diger: 'Diğer Sınav',
  };
  const DONEMLER = { guz: 'Güz', bahar: 'Bahar', yaz: 'Yaz' };
  const SINIFLAR = { 1: '1. Sınıf', 2: '2. Sınıf', 3: '3. Sınıf', 4: '4. Sınıf' };
  const ROLLER = { admin: 'Yönetici', egitmen: 'Öğretmen', gozetmen: 'Gözetmen' };
  const ORNEK_BOLUMLER = [
    'Bankacılık ve Sigortacılık', 'Bilgisayar Programcılığı', 'Büro Yönetimi ve Yönetici Asistanlığı', 'Dış Ticaret',
    'İşletme Yönetimi', 'Lojistik', 'Muhasebe ve Vergi Uygulamaları', 'Pazarlama', 'Sosyal Güvenlik',
  ];
  const MIN_SORU = 5;
  const MAX_SORU = 200;
  const SORU_UYARISI = `Soru sayısı ${MIN_SORU} ile ${MAX_SORU} arasında bir tam sayı olmalıdır.`;
  const readCount = (id) => {
    const n = Number($(id).value);
    return Number.isInteger(n) && n >= MIN_SORU && n <= MAX_SORU ? n : null;
  };

  const courseLabel = (x) => (x.ders_kodu ? `${x.ders_kodu} — ${x.ders_adi}` : x.ders_adi);
  const examGroup = (e) => `${e.akademik_yil} ${DONEMLER[e.donem] || ''} • ${e.sinif}. Sınıf`;
  const deptOf = (x) => x.bolum || 'Bölüm belirtilmemiş';
  // Bölümler alfabetik sıralanır, bölümü olmayanlar sona kalır
  const byName = (a, b) => a.ad_soyad.localeCompare(b.ad_soyad, 'tr');
  const byDept = (a, b) => (!a.bolum - !b.bolum) || deptOf(a).localeCompare(deptOf(b), 'tr');
  const deptOptions = (list) => sameOptions([...list].sort(byDept).map(deptOf));
  const deptRow = (columns, dept, info = '') => `<tr class="dept-group"><td colspan="${columns}"><b>🏫 ${esc(dept)}</b>${info}</td></tr>`;
  // Bölüme göre sıralı listede, bölüm değiştiği satırın önüne başlık koyar
  const rowsByDept = (columns, list, row) => list.map((x, i) =>
    (i && deptOf(list[i - 1]) === deptOf(x) ? '' : deptRow(columns, deptOf(x))) + row(x)).join('');

  const state = {
    courses: [],
    exams: [],
    visibleExams: [],
    keyDraft: [], // yazılan cevap anahtarı; soru sayısı değişince girilenler kaybolmaz
    selectedImage: null,
    lastScan: null,
    lastResult: null,
    cameraStream: null,
    facingMode: 'environment',
    genCanvas: null,
    genAnswers: null,
    genExamId: undefined, // form ayarlarını dolduran sınav; null: sınavsız form
    bulkFiles: [],
  };

  // ==================== TEMA & SEKMELER ====================
  function setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('optik_theme', theme);
    $('themeToggleBtn').textContent = theme === 'dark' ? '☀️ Açık Tema' : '🌙 Koyu Tema';
  }
  click('themeToggleBtn', () => setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'));
  if (localStorage.getItem('optik_theme') === 'dark') setTheme('dark');

  function switchTab(name) {
    activate('.nav-btn', (b) => b.dataset.tab === name);
    activate('.tab-panel', (p) => p.id === `tab-${name}`);
    if (name === 'analytics') { loadAnalytics(); loadHealthAndLogs(); }
    if (name === 'generator') renderGeneratedForm();
    if (name !== 'scan') stopCamera();
  }
  all('.nav-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  // ==================== ŞİFRE ALANLARI ====================
  // Sunucudaki check_password ile aynı kurallar
  const SIFRE_KURALLARI = [
    [(s) => [...s].length >= 6, 'En az 6 karakter', 'Şifre en az 6 karakter olmalıdır.'],
    [(s) => /\p{Lu}/u.test(s), 'En az 1 büyük harf', 'Şifrede en az bir büyük harf olmalıdır.'],
    [(s) => /[\p{P}\p{S}]/u.test(s), 'En az 1 noktalama işareti (örn: . , ! ?)', 'Şifrede en az bir noktalama işareti olmalıdır (örn: . , ! ?).'],
  ];
  const passwordError = (s) => SIFRE_KURALLARI.find(([ok]) => !ok(s))?.[2];

  // Göster/Gizle düğmesi ve yazarken işaretlenen kural listesi
  all('input[type="password"]').forEach((input) => {
    const wrap = document.createElement('div');
    wrap.className = 'pw-wrap';
    input.replaceWith(wrap);
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'pw-toggle' });
    wrap.append(input, btn);
    const show = (visible) => {
      input.type = visible ? 'text' : 'password';
      btn.textContent = visible ? 'Gizle' : 'Göster';
      btn.setAttribute('aria-label', visible ? 'Şifreyi gizle' : 'Şifreyi göster');
    };
    btn.addEventListener('click', () => { show(input.type === 'password'); input.focus(); });

    const rules = document.querySelector(`.pw-rules[data-for="${input.id}"]`);
    if (rules) rules.innerHTML = SIFRE_KURALLARI.map(([, label]) => `<li>${label}</li>`).join('');
    const check = () => rules?.querySelectorAll('li').forEach((li, i) => li.classList.toggle('ok', SIFRE_KURALLARI[i][0](input.value)));
    input.addEventListener('input', check);
    input.form.addEventListener('reset', () => setTimeout(() => { show(false); check(); }));
    show(false);
  });

  // ==================== OTURUM: GİRİŞ VE KAYIT ====================
  const isLocked = () => document.body.classList.contains('locked');

  function showAuthError(msg = '') {
    $('authError').textContent = msg;
    $('authError').hidden = !msg;
  }

  function showAuthMode(isLogin) {
    $('loginForm').hidden = !isLogin;
    $('registerForm').hidden = isLogin;
    $('tabLogin').classList.toggle('active', isLogin);
    $('tabRegister').classList.toggle('active', !isLogin);
    showAuthError();
    showSavedLogins(isLogin);
  }
  click('tabLogin', () => showAuthMode(true));
  click('tabRegister', () => showAuthMode(false));

  function renderAuthHeader(user) {
    $('profileCorner').innerHTML = `
      <button type="button" class="profile-btn" title="Profilim" aria-label="Profilim">
        ${initial(user.ad_soyad)}
        <span class="profile-name"><b data-no-i18n>${esc(user.ad_soyad)}</b><small>${ROLLER[user.rol] || ''}</small></span>
      </button>`;
    $('accountInfo').innerHTML = `
      <div><b>Ad soyad:</b> <span data-no-i18n>${esc(user.ad_soyad)}</span></div>
      <div><b>E-posta:</b> ${esc(user.eposta || '—')}</div>
      <div><b>Telefon:</b> ${esc(user.telefon || '—')}</div>`;
    $('btnLogout').hidden = false;
    $('systemPanel').hidden = user.rol !== 'admin';
  }
  click('profileCorner', () => {
    $('accountModal').classList.add('open');
    loadReadings();
  });
  click('btnLogout', () => {
    ApiClient.clearAuth();
    window.location.reload(); // önceki öğretmenin form ve sonuçları ekranda kalmaz
  });

  let activeUserId = null;
  async function enterApp(user) {
    // Oturum süresi dolduktan sonra başka biri girdiyse önceki kullanıcının ekranını temizle
    if (activeUserId !== null && activeUserId !== user.id) return window.location.reload();
    activeUserId = user.id;
    renderAuthHeader(user);
    await refreshCoursesAndExams();
    $('loginForm').reset();
    $('registerForm').reset();
    document.body.classList.remove('locked');
    if (!state.exams.length && user.rol !== 'gozetmen') switchTab('exams');
  }

  ApiClient.setAuthExpiredHandler(() => {
    ApiClient.clearAuth();
    if (isLocked()) return;
    document.body.classList.add('locked');
    showAuthMode(true);
    showAuthError('Oturumunuzun süresi doldu. Lütfen yeniden giriş yapın.');
  });

  async function submitAuth(form, request, kimlik, sifre, isNew) {
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    showAuthError();
    try {
      const { user } = await request;
      await enterApp(user);
      toast(`Hoş geldiniz, ${user.ad_soyad}!`, 'ok');
      askToSave(user, kimlik, sifre, isNew);
    } catch (err) {
      showAuthError(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  on('loginForm', 'submit', (e) => {
    e.preventDefault();
    const kimlik = val('loginId');
    const sifre = $('loginPassword').value;
    if (!kimlik || !sifre) return showAuthError('E-posta/telefon ve şifrenizi girin.');
    submitAuth(e.target, ApiClient.login(kimlik, sifre), kimlik, sifre, false);
  });

  on('registerForm', 'submit', (e) => {
    e.preventDefault();
    const [ad_soyad, eposta, telefon] = ['regName', 'regEmail', 'regPhone'].map(val);
    const sifre = $('regPassword').value;
    const error = (ad_soyad.length < 3 && 'Ad soyad en az 3 karakter olmalıdır.')
      || (!eposta && !telefon && 'E-posta veya telefon numarasından en az birini girin.')
      || (eposta && !ApiClient.normalizeEmail(eposta) && 'Geçerli bir e-posta adresi girin.')
      || (telefon && !ApiClient.normalizePhone(telefon) && 'Geçerli bir cep telefonu girin (örn: 0532 123 45 67).')
      || passwordError(sifre)
      || (sifre !== $('regPassword2').value && 'Şifreler birbiriyle aynı değil.');
    if (error) return showAuthError(error);
    submitAuth(e.target, ApiClient.register({ ad_soyad, eposta, telefon, sifre }), eposta || telefon, sifre, true);
  });

  // ==================== KAYITLI HESAPLAR ====================
  // Burada yalnızca ad ve kullanıcı bilgisi tutulur; şifre tarayıcının kendi şifre kasasına verilir.
  const SORMA = 'optik_kaydetme_sorma';
  const readList = (key) => {
    try { return JSON.parse(localStorage.getItem(key)) || []; } catch (_) { return []; }
  };
  const writeList = (key, list) => localStorage.setItem(key, JSON.stringify(list));
  const savedKey = () => `optik_kayitli_hesaplar_${ApiClient.isOnline() ? 'sunucu' : 'yerel'}`;
  const canStorePassword = () => window.isSecureContext && 'PasswordCredential' in window;
  const storePassword = (id, password, name) => {
    if (canStorePassword()) navigator.credentials.store(new PasswordCredential({ id, password, name })).catch(() => {});
  };

  function maskLogin(kimlik) {
    const [ad, alan] = kimlik.split('@');
    if (alan) return `${ad.slice(0, 2)}•••@${alan}`;
    const d = kimlik.replace(/\D/g, '');
    return `${d.slice(0, 4)} ••• •• ${d.slice(-2)}`;
  }

  function showSavedLogins(isLogin) {
    const list = readList(savedKey());
    const show = isLogin && list.length > 0;
    $('savedLogins').hidden = !show;
    if (!show) return;
    $('loginForm').hidden = true;
    $('savedTitle').textContent = list.length === 1 ? 'Bu siz misiniz?' : 'Hangisi sizsiniz?';
    $('savedList').innerHTML = list.map((a, i) => `
      <div class="saved-item">
        ${initial(a.ad_soyad)}
        <span class="saved-who" data-no-i18n><b>${esc(a.ad_soyad)}</b><small>${esc(maskLogin(a.kimlik))}</small></span>
        <button type="button" class="btn btn-sm btn-success" data-pick="${i}">Evet, benim</button>
        <button type="button" class="saved-forget" data-forget="${i}" title="Bu hesabı listeden kaldır" aria-label="Bu hesabı listeden kaldır">✕</button>
      </div>`).join('');
  }

  function openLoginForm(kimlik = '') {
    $('savedLogins').hidden = true;
    $('loginForm').hidden = false;
    $('loginId').value = kimlik;
    $(kimlik ? 'loginPassword' : 'loginId').focus();
  }
  click('btnOtherAccount', () => openLoginForm());

  click('savedList', async (e) => {
    const { pick, forget } = e.target.dataset;
    const list = readList(savedKey());
    if (forget) {
      writeList(savedKey(), list.filter((_, i) => i !== Number(forget)));
      return showAuthMode(true);
    }
    if (!pick) return;
    const { kimlik } = list[pick];
    openLoginForm(kimlik);
    if (!canStorePassword()) return;
    // Şifre tarayıcıda kayıtlıysa doğrudan girilir; değilse kullanıcı şifresini yazar
    const cred = await navigator.credentials.get({ password: true }).catch(() => null);
    if (cred?.password && cred.id === kimlik && $('loginId').value === kimlik && !$('loginPassword').value) {
      $('loginPassword').value = cred.password;
      $('loginForm').requestSubmit();
    }
  });

  let pendingSave = null;
  function askToSave(user, kimlik, sifre, isNew) {
    if (readList(savedKey()).some((a) => a.id === user.id) || (!isNew && readList(SORMA).includes(user.id))) return;
    pendingSave = { user, kimlik, sifre };
    $('saveLoginId').textContent = `${user.ad_soyad} — ${kimlik}`;
    $('saveLoginHint').textContent = canStorePassword()
      ? 'Kullanıcı bilginiz burada hatırlanır. Şifreniz için tarayıcınız ayrıca soracak; orada da "Kaydet"i seçin. Ortak kullanılan bilgisayarda kaydetmeyin.'
      : 'Kullanıcı bilginiz burada hatırlanır. Bu tarayıcı şifre kaydetmeyi desteklemediği için şifrenizi girişte yazarsınız. Ortak kullanılan bilgisayarda kaydetmeyin.';
    $('saveLoginModal').classList.add('open');
    $('btnSaveLogin').focus();
  }
  function closeSaveModal() {
    pendingSave = null;
    $('saveLoginModal').classList.remove('open');
  }
  click('btnSaveLogin', () => {
    const { user: { id, ad_soyad }, kimlik, sifre } = pendingSave;
    const others = readList(savedKey()).filter((a) => a.id !== id);
    writeList(savedKey(), [{ id, ad_soyad, kimlik }, ...others].slice(0, 5));
    storePassword(kimlik, sifre, ad_soyad);
    closeSaveModal();
    toast('Giriş bilgileriniz hatırlanacak.', 'ok');
  });
  click('btnSkipSave', () => {
    writeList(SORMA, [...new Set([...readList(SORMA), pendingSave.user.id])]);
    closeSaveModal();
  });

  // ==================== PROFİL PANELİ ====================
  const closeAccount = () => $('accountModal').classList.remove('open');
  click('closeAccountBtn', closeAccount);
  click('accountModal', (e) => { if (e.target === e.currentTarget) closeAccount(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') (paper ? closePaper : closeAccount)();
  });

  on('passwordForm', 'submit', (e) => {
    e.preventDefault();
    const yeni = $('newPassword').value;
    if (passwordError(yeni)) return warn(passwordError(yeni));
    attempt(async () => {
      await ApiClient.changePassword($('oldPassword').value, yeni);
      // Tarayıcıya kayıtlı şifre de yenilenir; yoksa sonraki girişte eski şifre denenir
      const saved = readList(savedKey()).find((a) => a.id === activeUserId);
      if (saved) storePassword(saved.kimlik, yeni, saved.ad_soyad);
      e.target.reset();
      closeAccount();
      toast('Şifreniz değiştirildi.', 'ok');
    });
  });

  let readings = [];
  let students = [];
  const loadReadings = () => attempt(async () => {
    [readings, students] = await Promise.all([ApiClient.getReadings(), ApiClient.getStudents()]);
    keepValue('readingDept', `<option value="">Tüm bölümler</option>${deptOptions(readings)}`);
    fillReadingExams();
    renderReadings();
    renderStudents();
  });

  // Listeyi yeniler, önceki seçim hâlâ varsa korur
  function keepValue(id, html) {
    const select = $(id);
    const previous = select.value;
    select.innerHTML = html;
    if ([...select.options].some((o) => o.value === previous)) select.value = previous;
  }

  // ---------- Öğrencilerim ----------
  // Elle eklenenler ile formu okutulanlar tek listede, bölüm bölüm gösterilir
  function renderStudents() {
    const list = new Map(students.map((s) => [s.okul_no, { ...s, sinavlar: 0 }]));
    readings.forEach(({ okul_no, ad_soyad, bolum, sinif }) => {
      if (!list.has(okul_no)) list.set(okul_no, { okul_no, ad_soyad, bolum, sinif, sinavlar: 0 });
      list.get(okul_no).sinavlar += 1;
    });
    $('studentCount').textContent = list.size;
    $('studentBody').innerHTML = rowsByDept(4, [...list.values()].sort((a, b) => byDept(a, b) || byName(a, b)), (s) => `
      <tr>
        <td class="who" data-no-i18n><b>${esc(s.ad_soyad)}</b><small>${esc(s.okul_no)}</small></td>
        <td>${s.sinif}. Sınıf</td>
        <td>${s.sinavlar}</td>
        <td>${s.id ? `<button type="button" class="btn btn-sm btn-ghost" data-remove-student="${s.id}">Çıkar</button>` : ''}</td>
      </tr>`) || emptyRow(4, 'Henüz öğrenciniz yok.');
  }

  click('btnShowStudentForm', () => {
    const form = $('studentForm');
    form.hidden = !form.hidden;
    $('btnShowStudentForm').setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) $('studentName').focus();
  });

  on('studentForm', 'submit', async (e) => {
    e.preventDefault();
    const ad_soyad = val('studentName').replace(/\s+/g, ' ');
    const okul_no = val('studentNo');
    const bolum = val('studentDept');
    if (ad_soyad.length < 3) return warn('Ad soyad en az 3 karakter olmalıdır.', 'studentName');
    if (!/^[0-9A-Za-z-]{3,20}$/.test(okul_no)) return warn('Okul numarası 3–20 karakter olmalı; yalnızca rakam, harf ve tire içerebilir.', 'studentNo');
    if (!bolum) return warn('Öğrencinin bölümünü yazın.', 'studentDept');
    const btn = e.target.querySelector('[type="submit"]');
    btn.disabled = true;
    await attempt(async () => {
      await ApiClient.addStudent({ ad_soyad, okul_no, bolum, sinif: Number($('studentClass').value) });
      // Bölüm ve sınıf kalır; aynı sınıftan öğrenciler art arda eklenebilir
      setValues({ studentName: '', studentNo: '' });
      $('studentName').focus();
      $('studentList').open = true;
      toast('Öğrenci kaydedildi.', 'ok');
      await loadReadings();
    });
    btn.disabled = false;
  });

  click('studentBody', (e) => {
    const id = e.target.dataset.removeStudent;
    if (!id || !confirm(I18n.t('Bu öğrenci listenizden çıkarılsın mı? Okutulmuş sınav sonuçları silinmez.'))) return;
    attempt(async () => {
      await ApiClient.removeStudent(id);
      toast('Öğrenci listeden çıkarıldı.', 'ok');
      await loadReadings();
    });
  });

  // ---------- Okuttuğum optikler ----------
  // Sunucu UTC saklar; ekranda bilgisayarın yerel saati gösterilir
  function readingDate(value) {
    const d = new Date(`${value.replace(' ', 'T')}Z`);
    return [
      d.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }),
    ];
  }

  function fillReadingExams() {
    const dept = $('readingDept').value;
    const exams = readings.filter((r) => !dept || deptOf(r) === dept).map((r) => [r.sinav_id, `${courseLabel(r)} • ${r.sinav_adi}`]);
    keepValue('readingExam', `<option value="">Tüm sınavlar</option>${options(Object.fromEntries(exams))}`);
  }

  function renderReadings() {
    const low = (v) => String(v).toLocaleLowerCase('tr');
    const q = low(val('readingSearch'));
    const [examId, dept, sort] = ['readingExam', 'readingDept', 'readingSort'].map((id) => $(id).value);
    const rows = readings.filter((r) => (!examId || String(r.sinav_id) === examId) && (!dept || deptOf(r) === dept)
      && (low(r.ad_soyad).includes(q) || low(r.okul_no).includes(q)));

    // Sınavlar, en son okutulan üstte olacak şekilde dizilir
    const latest = {};
    rows.forEach((r) => { if (!(latest[r.sinav_id] > r.okunma_tarihi)) latest[r.sinav_id] = r.okunma_tarihi; });
    const byDate = (a, b) => b.okunma_tarihi.localeCompare(a.okunma_tarihi);
    rows.sort({
      ad: (a, b) => byName(a, b) || byDate(a, b),
      tarih: (a, b) => byDate(a, b) || a.derece - b.derece,
      derece: (a, b) => byDept(a, b) || latest[b.sinav_id].localeCompare(latest[a.sinav_id]) || b.sinav_id - a.sinav_id
        || a.derece - b.derece || byName(a, b),
    }[sort]);

    const average = (list) => (list.reduce((t, r) => t + Number(r.puan), 0) / list.length).toFixed(2);
    $('profileKpis').innerHTML = kpi('blue', 'Okutulan Form', rows.length)
      + kpi('blue', 'Bölüm', new Set(rows.map(deptOf)).size)
      + kpi('blue', 'Sınav', Object.keys(latest).length)
      + kpi('blue', 'Ortalama Puan', rows.length ? average(rows) : '—');

    const grouped = sort === 'derece';
    $('readingBody').innerHTML = rows.map((r, i) => {
      const exam = `${esc(courseLabel(r))} • ${esc(r.sinav_adi)}`;
      const [gun, saat] = readingDate(r.okunma_tarihi);
      let head = '';
      if (grouped && (!i || deptOf(rows[i - 1]) !== deptOf(r))) {
        const list = rows.filter((x) => deptOf(x) === deptOf(r));
        head = deptRow(5, deptOf(r), `<small>${list.length} form • Ortalama ${average(list)}</small>`);
      }
      if (grouped && rows[i - 1]?.sinav_id !== r.sinav_id) {
        head += `<tr class="reading-group"><td colspan="5"><b data-no-i18n>${exam}</b><small>${esc(examGroup(r))}</small></td></tr>`;
      }
      return `${head}
        <tr class="reading-row" data-index="${readings.indexOf(r)}">
          <td><span class="rank rank-${r.derece}">${r.derece}.</span> ${badge('gray', `/ ${r.katilan}`)}</td>
          <td class="who" data-no-i18n><button type="button" class="reading-open" aria-haspopup="dialog">${esc(r.ad_soyad)}</button><small>${esc(r.okul_no)}</small>${grouped ? '' : `<small>${esc(deptOf(r))} • ${exam}</small>`}</td>
          <td>${r.dogru_sayisi} / ${r.yanlis_sayisi} / ${r.bos_sayisi}</td>
          <td><b>${esc(r.puan)}</b></td>
          <td>${gun}<small>${saat}</small></td>
        </tr>`;
    }).join('') || emptyRow(5, readings.length ? 'Aramanıza uyan kayıt yok.' : 'Henüz optik okutmadınız. Okuttuğunuz formlar burada listelenir.');
  }
  on('readingSearch', 'input', renderReadings);
  on('readingExam', 'change', renderReadings);
  on('readingSort', 'change', renderReadings);
  on('readingDept', 'change', () => { fillReadingExams(); renderReadings(); });

  // ==================== ÖĞRENCİNİN OPTİK KAĞIDI VE DEĞERLENDİRMESİ ====================
  let paper = null; // açık olan sonuç: { res, image, marked, opener }

  click('readingBody', (e) => attempt(async () => {
    const row = e.target.closest('.reading-row');
    if (!row) return;
    const res = await ApiClient.getResult(readings[row.dataset.index]);
    const image = res.goruntu ? await loadImage(res.goruntu) : null;
    paper = { res, image, marked: true, opener: row.querySelector('.reading-open') };
    $('paperTitle').textContent = `${res.ad_soyad} (${res.okul_no})`;
    $('paperExam').textContent = [res.bolum, courseLabel(res), res.sinav_adi, readingDate(res.okunma_tarihi).join(' ')].filter(Boolean).join(' • ');
    $('paperKpis').innerHTML = scoreKpis(res);
    $('paperNote').hidden = !!image;
    $('paperBody').innerHTML = res.detaylar.map((d) => `
      <tr><td><b>${d.soru_no}</b></td><td><b>${d.isaretlenen === 'CIFT' ? 'Çift' : esc(d.isaretlenen)}</b></td><td>${esc(d.dogru_cevap)}</td><td>${DURUM_ROZETI[d.durum]}</td></tr>`).join('');
    drawPaper();
    $('paperModal').classList.add('open');
    $('paperModal').querySelector('.modal-card').scrollTop = 0;
    $('closePaperBtn').focus();
  }));

  function drawPaper() {
    const { res, image, marked } = paper;
    const source = image || FormGenerator.renderOpticalForm({
      numQuestions: res.soru_sayisi,
      courseCode: `${res.ders_kodu || ''} ${res.ders_adi}`.trim(),
      examName: res.sinav_adi,
      booklet: res.kitapcik,
      studentName: res.ad_soyad,
      studentNo: res.okul_no,
      filledAnswers: res.detaylar.map((d) => d.isaretlenen),
      pixelScale: 2,
    });
    const ctx = copyToCanvas('paperCanvas', source);
    activate('#paperView .seg-btn', (b) => (b.dataset.view === 'marked') === marked);
    $('paperLegend').hidden = !marked;
    if (!marked) return;

    ctx.scale(source.width / OMREngine.CANON_W, source.height / OMREngine.CANON_H);
    ctx.lineWidth = 2.6;
    OMREngine.getLayoutGeometry(res.soru_sayisi).bubbles.forEach(({ options: bubbles, radius }, i) => {
      const { durum, isaretlenen, dogru_cevap } = res.detaylar[i];
      const pad = radius + 2.5;
      const box = (color, opt) => {
        const b = bubbles.find((x) => x.opt === opt);
        ctx.strokeStyle = color;
        if (b) ctx.strokeRect(b.cx - pad, b.cy - pad, pad * 2, pad * 2);
      };
      if (durum === 'DOGRU') return box('#16a34a', isaretlenen);
      if (durum === 'YANLIS') box('#dc2626', isaretlenen);
      if (durum === 'CIFT') { // Hangi şıkların işaretlendiği saklanmaz; bütün satır çerçevelenir
        ctx.strokeStyle = '#9333ea';
        ctx.strokeRect(bubbles[0].cx - pad - 2, bubbles[0].cy - pad, bubbles[4].cx - bubbles[0].cx + pad * 2 + 4, pad * 2);
      }
      box('#f59e0b', dogru_cevap);
    });
  }

  function closePaper() {
    $('paperModal').classList.remove('open');
    paper.opener.focus();
    paper = null;
  }
  click('closePaperBtn', closePaper);
  click('paperModal', (e) => { if (e.target === e.currentTarget) closePaper(); });
  click('btnPrintPaper', () => printCard(paper.res));
  click('paperView', (e) => {
    if (!e.target.dataset.view) return;
    paper.marked = e.target.dataset.view === 'marked';
    drawPaper();
  });

  // ==================== BAŞLANGIÇ ====================
  function fillStaticSelects() {
    const now = new Date();
    const month = now.getMonth() + 1;
    const start = now.getFullYear() - (month >= 9 ? 0 : 1); // akademik yıl eylülde başlar
    const lists = { Term: options(DONEMLER), Class: options(SINIFLAR), Type: options(SINAV_TURLERI) };
    Object.entries(lists).forEach(([name, html]) => {
      $(`newExam${name}`).innerHTML = html;
      $(`filter${name}`).innerHTML = `<option value="">Tümü</option>${html}`;
    });
    $('studentClass').innerHTML = lists.Class;
    $('newExamYear').innerHTML = sameOptions([1, 0, -1, -2].map((d) => `${start + d}-${start + d + 1}`));
    setValues({ newExamYear: `${start}-${start + 1}`, newExamTerm: month >= 2 && month <= 8 ? 'bahar' : 'guz' });
    $('genCountQuick').innerHTML = [10, 20, 25, 40, 50, 100, 200]
      .map((n) => `<button type="button" class="btn btn-sm btn-ghost" data-count="${n}">${n}</button>`).join('');
  }

  async function bootstrap() {
    fillStaticSelects();
    buildAnswerKeyGrid(readCount('newExamCount'));
    const online = await ApiClient.detectMode();
    // Dosyadan açılan sayfa, sunucu açıksa gerçek adrese geçer; hesaplar ve şifre kaydı orada çalışır
    if (online && window.location.protocol === 'file:') return window.location.replace('http://localhost:8080/');

    $('apiDot').className = `dot ${online ? '' : 'warn'}`;
    $('apiStatusPill').className = `pill ${online ? 'ok' : 'warn'}`;
    $('apiStatusText').textContent = online ? 'Sunucu Çevrimiçi' : 'Çevrimdışı Yerel Mod';
    $('authOfflineNote').hidden = online;
    if (!online) waitForServer();
    showAuthMode(true);

    const user = ApiClient.getUser();
    if (user) await enterApp(user).catch((err) => { if (err.status !== 401) showAuthError(err.message); });
  }

  // Sunucu sonradan açılırsa giriş ekranı kendiliğinden bağlanır.
  // Oturum açıkken yarım kalan iş kaybolmasın diye geçişi kullanıcı başlatır.
  function waitForServer() {
    const timer = setInterval(async () => {
      if (!(await ApiClient.isServerUp())) return;
      clearInterval(timer);
      if (isLocked()) window.location.reload();
      else $('serverUpBar').hidden = false;
    }, 3000);
  }
  click('btnGoServer', () => window.location.reload());

  async function refreshCoursesAndExams() {
    [state.courses, state.exams] = await Promise.all([ApiClient.getCourses(), ApiClient.getExams()]);
    state.exams.forEach((e) => { e.bolum_adi = deptOf(e); });
    renderCourseList();
    $('courseList').innerHTML = state.courses.map((x) => `<option value="${esc(x.ders_adi)}">${esc(x.ders_kodu)}</option>`).join('');
    $('deptList').innerHTML = [...new Set([...state.courses.map((x) => x.bolum).filter(Boolean), ...ORNEK_BOLUMLER])]
      .map((d) => `<option value="${esc(d)}"></option>`).join('');

    const years = [...new Set(state.exams.map((e) => e.akademik_yil))].sort().reverse();
    const courses = state.courses.map((x) => `<option value="${x.id}">${esc(courseLabel(x))}</option>`).join('');
    Object.entries({ filterYear: sameOptions(years), filterDept: deptOptions(state.exams), filterCourse: courses })
      .forEach(([id, html]) => keepValue(id, `<option value="">Tümü</option>${html}`));
    applyFilters();
  }

  // ==================== SINAV FİLTRESİ ====================
  const FILTERS = {
    filterDept: 'bolum_adi', filterYear: 'akademik_yil', filterTerm: 'donem', filterClass: 'sinif', filterType: 'sinav_turu', filterCourse: 'ders_id',
  };

  function applyFilters() {
    state.visibleExams = state.exams.filter((e) =>
      Object.entries(FILTERS).every(([id, field]) => !$(id).value || String(e[field]) === $(id).value));
    $('filterCount').textContent = `${state.visibleExams.length} / ${state.exams.length} sınav`;

    const groups = {};
    state.visibleExams.forEach((e) => {
      (groups[`${deptOf(e)} • ${examGroup(e)}`] ??= []).push(
        `<option value="${e.id}">${esc(`${courseLabel(e)} • ${e.sinav_adi} • Kitapçık ${e.kitapcik} (${e.soru_sayisi} Soru)`)}</option>`);
    });
    const html = Object.entries(groups).map(([g, opts]) => `<optgroup label="${esc(g)}">${opts.join('')}</optgroup>`).join('');
    const none = `<option value="">${state.exams.length ? 'Filtreye uyan sınav yok' : 'Henüz sınavınız yok'}</option>`;
    ['scanExamSelect', 'bulkExamSelect', 'analyticsExamSelect'].forEach((id) => keepValue(id, html || none));
    // Form üretici sınavsız da kullanılabilir; ilk açılışta yine ilk sınav seçilir
    const freeForm = state.genExamId === null && !$('genExamSelect').value;
    keepValue('genExamSelect', `${html}<option value="">Sınavsız (serbest) form</option>`);
    if (!freeForm && !$('genExamSelect').value) $('genExamSelect').selectedIndex = 0;

    updateScanExamInfo();
    renderExamsTable();
    if ($('tab-analytics').classList.contains('active')) loadAnalytics();
    if ($('tab-generator').classList.contains('active')) renderGeneratedForm();
  }

  function clearFilters() {
    Object.keys(FILTERS).forEach((id) => { $(id).value = ''; });
    applyFilters();
  }
  Object.keys(FILTERS).forEach((id) => on(id, 'change', applyFilters));
  click('btnClearFilters', clearFilters);

  const getSelectedExam = (selectId) => state.visibleExams.find((e) => String(e.id) === $(selectId).value) || null;
  // Seçili sınavı verir, yoksa uyarır
  const requireExam = (selectId) => getSelectedExam(selectId) || warn('Önce bir sınav seçin.') || null;

  function updateScanExamInfo() {
    const exam = getSelectedExam('scanExamSelect');
    if (!exam) {
      $('scanExamMeta').textContent = 'Sınav seçilmedi';
      $('scanKeyPreview').textContent = state.exams.length
        ? 'Filtreye uyan sınav yok. Üstteki filtreyi temizleyin.'
        : 'Henüz sınavınız yok. "Sınav & Cevap Anahtarı" sekmesinden ilk sınavınızı oluşturun.';
      return;
    }
    const { soru_sayisi: count, kitapcik, yanlis_goturme_orani: penalty, cevap_anahtari: key } = exam;
    $('scanExamMeta').textContent = `${count} Soru • Kitapçık ${kitapcik} • ${penalty ? `${penalty}Y=1D` : 'Götürmez'}`;
    const preview = key.slice(0, 25).map((a, i) => `<b>${i + 1}</b>:${a}`).join(' &nbsp;');
    $('scanKeyPreview').innerHTML = `<b>Aktif Cevap Anahtarı:</b> ${preview}${count > 25 ? ` ... (+${count - 25} soru)` : ''}`;
  }
  on('scanExamSelect', 'change', updateScanExamInfo);
  on('scanThresholdRange', 'input', (e) => { $('thresholdLabel').textContent = `${e.target.value}%`; });

  function selectScanExam(id, tab) {
    $('scanExamSelect').value = id;
    updateScanExamInfo();
    if (tab) switchTab(tab);
  }

  // Kayıtlı okul numarası yazılınca ad kendiliğinden gelir
  on('scanStudentNo', 'change', async () => {
    const list = await ApiClient.getStudents().catch(() => []);
    const found = list.find((s) => s.okul_no === val('scanStudentNo'));
    if (found) $('scanStudentName').value = found.ad_soyad;
  });

  // ==================== SEKME 1: OPTİK TARAMA & KAMERA ====================
  all('[data-scan-mode]').forEach((btn) => btn.addEventListener('click', () => {
    const camera = btn.dataset.scanMode === 'camera';
    activate('[data-scan-mode]', (b) => b === btn);
    $('scanFileMode').hidden = camera;
    $('scanCameraMode').hidden = !camera;
    if (camera) startCamera();
    else stopCamera();
  }));

  async function startCamera() {
    stopCamera();
    try {
      state.cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: state.facingMode, width: { ideal: 1280 }, height: { ideal: 960 } },
      });
      $('cameraVideo').srcObject = state.cameraStream;
      $('btnCaptureCamera').disabled = false;
      toast('Kamera açıldı. 4 köşe siyah kareyi çerçeve içine hizalayın.', 'ok');
    } catch (err) {
      warn(`Kameraya erişilemedi: ${err.message}. Belge yükleme modunu kullanabilirsiniz.`);
      document.querySelector('[data-scan-mode="file"]').click();
    }
  }

  function stopCamera() {
    state.cameraStream?.getTracks().forEach((t) => t.stop());
    state.cameraStream = null;
    $('cameraVideo').srcObject = null;
    $('btnCaptureCamera').disabled = true;
  }
  click('btnFlipCamera', () => {
    state.facingMode = state.facingMode === 'environment' ? 'user' : 'environment';
    startCamera();
  });
  click('btnStopCamera', stopCamera);
  click('btnCaptureCamera', () => runScan($('cameraVideo'), 'kamera'));

  function copyToCanvas(id, source) {
    const canvas = $(id);
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0);
    return ctx;
  }

  function showScanImage(source) {
    copyToCanvas('scanOutputCanvas', source);
    $('scanEmptyHint').style.display = 'none';
  }

  // Yeni görüntüyü seçer, gösterir ve okur
  function scanNewImage(source, okumaKaynagi) {
    state.selectedImage = source;
    $('btnScanNow').disabled = false;
    showScanImage(source);
    return runScan(source, okumaKaynagi);
  }
  click('btnScanNow', () => runScan(state.selectedImage, 'dosya'));

  const scanFile = (file) => attempt(async () => {
    if (!file?.type.startsWith('image/')) return;
    const img = await loadImage(file);
    toast(`"${file.name}" yüklendi. Otomatik tarama başlatılıyor...`);
    await scanNewImage(img, 'dosya');
  });
  on('scanFileInput', 'change', (e) => scanFile(e.target.files[0]));
  const highlightDrop = (active) => $('scanDropZone').classList.toggle('drag-over', active);
  on('scanDropZone', 'dragover', (e) => { e.preventDefault(); highlightDrop(true); });
  on('scanDropZone', 'dragleave', () => highlightDrop(false));
  on('scanDropZone', 'drop', (e) => { e.preventDefault(); highlightDrop(false); scanFile(e.dataTransfer.files[0]); });

  click('btnLoadSampleForm', async () => {
    const exam = state.visibleExams.find((e) => e.soru_sayisi === 10);
    if (!exam) return warn('Örnek form 10 soruluktur. Önce 10 soruluk bir sınav oluşturun.');
    selectScanExam(exam.id);
    const [studentNo, studentName] = ['254309023', 'Melike Aplak'];
    setValues({ scanStudentNo: studentNo, scanStudentName: studentName });
    try {
      await scanNewImage(await loadImage(ApiClient.isOnline() ? '/sample-form.png' : '../Sergi_Paketi/assets/ornek_optik_form.png'), 'dosya');
    } catch (_) { // Örnek resim açılamazsa aynı cevaplarla form çizilir
      await scanNewImage(FormGenerator.renderOpticalForm({
        courseCode: 'BMG101', examName: 'Ara Sınav (Vize)', studentName, studentNo, filledAnswers: [...'ACDDAE-BDA'],
      }), 'simulasyon');
    }
  });

  // Eğik, gölgeli ve çift işaretli bir deneme formu üretip okur
  click('btnLoadSkewedSim', () => {
    const exam = requireExam('scanExamSelect');
    if (!exam) return;
    const [studentNo, studentName] = [randomStudentNo(), 'Perspektif Test Öğrencisi'];
    setValues({ scanStudentNo: studentNo, scanStudentName: studentName });
    scanNewImage(FormGenerator.renderOpticalForm({
      numQuestions: exam.soru_sayisi,
      courseCode: exam.ders_kodu || exam.ders_adi.slice(0, 16),
      examName: exam.sinav_adi,
      booklet: exam.kitapcik,
      studentName,
      studentNo,
      filledAnswers: FormGenerator.generateSimulatedAnswers(exam.cevap_anahtari, { blankRate: 0.1 }).visualAnswers,
      addPerspective: true,
      addShadow: true,
    }), 'simulasyon');
  });

  const runScan = (source, okuma_kaynagi) => attempt(async () => {
    const exam = requireExam('scanExamSelect');
    if (!exam) return;
    const okul_no = val('scanStudentNo');
    if (!okul_no) return warn('Öğrencinin okul numarasını girip "Formu Tara" düğmesine basın.', 'scanStudentNo');

    const scan = OMREngine.scanImage(source, {
      numQuestions: exam.soru_sayisi, answerKey: exam.cevap_anahtari, fillThreshold: $('scanThresholdRange').value / 100,
    });
    state.lastScan = scan;
    showStage('result');
    $('scanSpeedBadge').textContent = `✓ ${scan.perspectiveApplied ? 4 : 0} Köşe • ${scan.bubbleCount} Baloncuk (${scan.durationMs} ms)`;
    $('pipelineMetaText').textContent = scan.perspectiveApplied
      ? '4 köşe referans karesi bulundu, eğiklik düzeltildi ve baloncuklar analiz edildi.'
      : 'Köşe referansları bulunamadı; baloncuklar görüntü düzeltilmeden analiz edildi. Sonucu kontrol edin.';

    const res = await ApiClient.evaluate({
      sinav_id: exam.id,
      okul_no,
      ad_soyad: val('scanStudentName') || 'İsimsiz Öğrenci',
      cevaplar: scan.answers,
      doluluk_oranlari: scan.fillRatios,
      islem_suresi_ms: scan.durationMs,
      okuma_kaynagi,
      goruntu_id: await ApiClient.savePaper(scan.stages.warped),
    });
    state.lastResult = res;
    $('scanResultCard').hidden = false;
    $('scanScoreKpis').innerHTML = scoreKpis(res);
    $('scanResultTableBody').innerHTML = res.detaylar.map((d, i) => `
      <tr><td><b>Soru ${d.soru_no}</b></td><td><b>${d.isaretlenen}</b></td><td>${d.dogru_cevap}</td><td>${Math.round(scan.fillRatios[i] * 100)}%</td><td>${DURUM_ROZETI[d.durum]}</td></tr>`).join('');
    toast(`Okuma tamamlandı! Net: ${res.net_sayisi} • Puan: ${res.puan}/100 (${scan.durationMs} ms)`, 'ok');
  });

  function showStage(stage) {
    activate('#stageTabs .seg-btn', (b) => b.dataset.stage === stage);
    if (state.lastScan) showScanImage(state.lastScan.stages[stage]);
  }
  click('stageTabs', (e) => { if (e.target.dataset.stage) showStage(e.target.dataset.stage); });

  const DURUM_ROZETI = {
    DOGRU: badge('green', '✅ Doğru'),
    YANLIS: badge('red', '❌ Yanlış'),
    CIFT: badge('purple', '⚠️ Çift İşaret'),
    BOS: badge('gray', '⬜ Boş'),
  };
  const scoreKpis = (r) => kpi('green', 'Doğru', r.dogru_sayisi)
    + kpi('red', 'Yanlış / Çift', `${r.yanlis_sayisi} <small style="font-size:13px;">(${r.cift_isaret_sayisi} Çift)</small>`)
    + kpi('amber', 'Boş', r.bos_sayisi)
    + kpi('blue', 'Net / Puan', r.puan, `Net: ${r.net_sayisi} / ${r.soru_sayisi}`);

  click('btnPrintCard', () => printCard(state.lastResult));

  function printCard(r) {
    const win = window.open('', '_blank', 'width=820,height=900');
    win.document.write(`
      <!DOCTYPE html><html lang="tr"><head><meta charset="UTF-8"><title>Sınav Karnesi - ${esc(r.ad_soyad)}</title>
      <style>body{font-family:'Segoe UI',sans-serif;padding:28px;color:#0f172a}h1{font-size:20px;margin-bottom:4px}
      .meta{background:#f1f5f9;padding:14px;border-radius:10px;margin:14px 0;display:grid;grid-template-columns:1fr 1fr;gap:8px}
      table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #cbd5e1;padding:6px 10px;text-align:center}
      th{background:#0f172a;color:#fff}.DOGRU{background:#dcfce7;color:#15803d;font-weight:700}.YANLIS,.CIFT{background:#fee2e2;color:#b91c1c;font-weight:700}</style></head><body>
      <h1>T.C. Tokat Gaziosmanpaşa Üniversitesi • Niksar MYO</h1>
      <div><b>Optik Sınav Değerlendirme Karnesi</b> — ${esc(r.sinav_adi)}</div>
      <div class="meta">
        <div><b>Öğrenci:</b> ${esc(r.ad_soyad)} (${esc(r.okul_no)})</div>
        <div><b>Puan / Net:</b> ${r.puan} / 100 (Net: ${r.net_sayisi})</div>
        <div><b>Doğru / Yanlış / Boş / Çift:</b> ${r.dogru_sayisi} / ${r.yanlis_sayisi} / ${r.bos_sayisi} / ${r.cift_isaret_sayisi}</div>
        <div><b>Okuma Süresi:</b> ${r.islem_suresi_ms} ms</div>
      </div>
      <table><thead><tr><th>Soru</th><th>İşaretlenen</th><th>Doğru Cevap</th><th>Durum</th></tr></thead><tbody>
      ${r.detaylar.map((d) => `<tr><td>${d.soru_no}</td><td>${d.isaretlenen}</td><td>${d.dogru_cevap}</td><td class="${d.durum}">${d.durum}</td></tr>`).join('')}
      </tbody></table><script>window.print();<\/script></body></html>`);
    win.document.close();
  }

  // ==================== SEKME 2: SINAV & CEVAP ANAHTARI ====================
  function buildAnswerKeyGrid(count) {
    $('examKeyGrid').innerHTML = Array.from({ length: count }, (_, i) => `
      <div class="key-row"><span>Soru ${i + 1}</span>${OMREngine.OPTIONS.map((opt) =>
        `<button type="button" class="opt-bubble${state.keyDraft[i] === opt ? ' selected' : ''}" data-question="${i}" aria-label="Soru ${i + 1} şık ${opt}">${opt}</button>`).join('')}</div>`).join('');
    updateKeyProgress(count);
  }

  function updateKeyProgress(count) {
    const done = state.keyDraft.slice(0, count).filter(Boolean).length;
    $('keyProgress').textContent = `${done} / ${count} işaretlendi`;
    $('keyProgress').className = `badge ${done === count ? 'badge-green' : 'badge-gray'}`;
  }

  click('examKeyGrid', (e) => {
    const { question } = e.target.dataset;
    if (!question) return;
    state.keyDraft[question] = e.target.textContent;
    e.target.parentElement.querySelectorAll('.opt-bubble').forEach((b) => b.classList.toggle('selected', b === e.target));
    updateKeyProgress($('examKeyGrid').children.length);
  });

  const requireCount = () => readCount('newExamCount') || warn(SORU_UYARISI) || null;

  on('newExamCount', 'change', () => {
    const count = requireCount();
    if (count) buildAnswerKeyGrid(count);
  });

  click('btnApplyQuickKey', () => {
    const letters = $('quickPasteKey').value.toUpperCase().replace(/[^A-E]/g, '');
    const count = requireCount();
    if (!count) return;
    if (!letters) return warn('Lütfen A-E harflerinden oluşan cevap anahtarını girin.');
    state.keyDraft = [...letters.slice(0, count)];
    buildAnswerKeyGrid(count);
    if (letters.length === count) toast(`${count} sorunun şıkkı dolduruldu.`, 'ok');
    else warn(`${letters.length} şık yapıştırıldı, soru sayısı ${count}. Eksik ya da fazla olabilir, kontrol edin.`);
  });

  click('btnRandomKey', () => {
    const count = requireCount();
    if (!count) return;
    state.keyDraft = Array.from({ length: count }, () => randomItem(OMREngine.OPTIONS));
    buildAnswerKeyGrid(count);
  });

  // Kayıtlı bir ders seçilince kodu ve bölümü kendiliğinden gelir
  on('newExamCourse', 'change', () => {
    const name = val('newExamCourse').toLocaleLowerCase('tr');
    const found = state.courses.find((x) => x.ders_adi.toLocaleLowerCase('tr') === name);
    if (found) setValues({ newExamCourseCode: found.ders_kodu, newExamDept: val('newExamDept') || found.bolum });
  });

  click('btnSaveExam', () => {
    const [bolum, ders_adi, ders_kodu, sinav_turu] = ['newExamDept', 'newExamCourse', 'newExamCourseCode', 'newExamType'].map(val);
    if (bolum.length < 2) return warn('Lütfen dersin bölümünü yazın.', 'newExamDept');
    if (ders_adi.length < 2) return warn('Lütfen dersin adını yazın.', 'newExamCourse');
    const count = requireCount();
    if (!count) return;
    const cevap_anahtari = Array.from({ length: count }, (_, i) => state.keyDraft[i]);
    const missing = cevap_anahtari.flatMap((a, i) => (a ? [] : [i + 1]));
    if (missing.length) {
      const more = missing.length > 8 ? ` ve ${missing.length - 8} soru daha` : '';
      return warn(`Şu soruların cevabı seçilmedi: ${missing.slice(0, 8).join(', ')}${more}`);
    }
    attempt(async () => {
      await ApiClient.createExam({
        ders_adi,
        bolum,
        ders_kodu,
        sinav_turu,
        sinav_adi: val('newExamName') || SINAV_TURLERI[sinav_turu],
        akademik_yil: val('newExamYear'),
        donem: val('newExamTerm'),
        sinif: Number(val('newExamClass')),
        kitapcik: val('newExamBooklet'),
        yanlis_goturme_orani: Number(val('newExamPenalty')),
        cevap_anahtari,
      });
      setValues({ newExamName: '', quickPasteKey: '' });
      state.keyDraft = [];
      buildAnswerKeyGrid(count);
      await refreshCoursesAndExams();
      clearFilters();
      toast('Sınav ve cevap anahtarı kaydedildi.', 'ok');
    });
  });

  click('btnAddCourse', () => {
    const [ders_kodu, ders_adi, bolum] = ['newCourseCode', 'newCourseName', 'newCourseDept'].map(val);
    if (ders_adi.length < 2) return warn('Ders adı zorunludur.');
    if (bolum.length < 2) return warn('Lütfen dersin bölümünü yazın.');
    attempt(async () => {
      await ApiClient.createCourse({ ders_kodu, ders_adi, bolum });
      setValues({ newCourseCode: '', newCourseName: '' });
      await refreshCoursesAndExams();
      toast(`${ders_adi} dersi eklendi.`, 'ok');
    });
  });

  function renderCourseList() {
    $('courseListBox').innerHTML = [...state.courses].sort(byDept).map((x) => `
      <div class="course-item">
        <input type="text" class="course-dept" list="deptList" maxlength="120" value="${esc(x.bolum)}" data-course="${x.id}"
          placeholder="Bölüm" aria-label="Bölüm" title="Bölümü değiştirmek için yazıp Enter'a basın">
        <span style="flex:1;"><b>${esc(courseLabel(x))}</b> <small class="muted">${x.sinav_sayisi} sınav</small></span>
        ${x.sinav_sayisi ? '' : `<button class="btn btn-sm btn-ghost" data-delete-course="${x.id}">Sil</button>`}
      </div>`).join('') || '<p class="card-sub">Henüz dersiniz yok. Sınav oluştururken yazdığınız ders buraya eklenir.</p>';
  }

  on('courseListBox', 'change', async (e) => {
    await attempt(async () => {
      await ApiClient.setCourseDept(e.target.dataset.course, e.target.value.trim());
      toast('Dersin bölümü güncellendi.', 'ok');
    });
    attempt(refreshCoursesAndExams);
  });

  // Onay alır, siler ve listeleri yeniler
  const confirmDelete = (question, remove, message) => confirm(I18n.t(question)) && attempt(async () => {
    await remove();
    await refreshCoursesAndExams();
    toast(message, 'ok');
  });
  click('courseListBox', (e) => {
    const id = e.target.dataset.deleteCourse;
    if (id) confirmDelete('Bu ders silinsin mi?', () => ApiClient.deleteCourse(id), 'Ders silindi.');
  });
  click('btnRefreshExams', () => attempt(refreshCoursesAndExams));

  function renderExamsTable() {
    const isAdmin = ApiClient.getUser()?.rol === 'admin';
    $('examsTableBody').innerHTML = rowsByDept(6, [...state.visibleExams].sort(byDept), (e) => `
      <tr>
        <td><b>${esc(courseLabel(e))}</b><br>${esc(e.sinav_adi)}<br><small class="muted">${esc(examGroup(e))} • ${esc(SINAV_TURLERI[e.sinav_turu])} • Kitapçık ${esc(e.kitapcik)}${isAdmin && e.egitmen_adi ? ` • ${esc(e.egitmen_adi)}` : ''}</small></td>
        <td>${badge('blue', e.soru_sayisi)}</td>
        <td>${e.yanlis_goturme_orani ? `${e.yanlis_goturme_orani}Y=1D` : 'Yok'}</td>
        <td>${e.okunan_kagit}</td>
        <td><b>${e.ortalama_puan}</b></td>
        <td>
          <button class="btn btn-sm btn-ghost" data-scan-exam="${e.id}">📷 Tara</button>
          <button class="btn btn-sm btn-danger" data-delete-exam="${e.id}">🗑️</button>
        </td>
      </tr>`) || emptyRow(6, state.exams.length ? 'Filtreye uyan sınav yok.' : 'Henüz sınavınız yok. Soldaki formdan ilk sınavınızı ekleyin.');
  }
  click('examsTableBody', (e) => {
    const { scanExam, deleteExam } = e.target.dataset;
    if (scanExam) selectScanExam(scanExam, 'scan');
    if (deleteExam) {
      confirmDelete('Bu sınav ve bağlı tüm cevap anahtarı/sonuçları silinsin mi? Bu işlem geri alınamaz.', () => ApiClient.deleteExam(deleteExam), 'Sınav silindi.');
    }
  });

  // ==================== SEKME 3: OPTİK FORM ÜRETİCİ ====================
  // Form ayarları seçilen sınavdan gelir, öğretmen isterse değiştirir
  function fillGenFromExam() {
    const exam = getSelectedExam('genExamSelect');
    const id = exam ? exam.id : null;
    if (id === state.genExamId) return;
    state.genExamId = id;
    if (!exam) return;
    setValues({
      genCount: exam.soru_sayisi, genOptions: 5, genBooklet: exam.kitapcik, genExamName: exam.sinav_adi,
      genCourse: `${exam.ders_kodu || ''} ${exam.ders_adi}`.trim(),
    });
  }

  function readGenSettings() {
    const count = readCount('genCount');
    return count && { exam: getSelectedExam('genExamSelect'), count, optionCount: Number(val('genOptions')), mode: val('genMode') };
  }

  // Formun seçilen sınavla neden okutulamayacağını söyler; uygunsa null döner
  function genMismatch({ exam, count, optionCount }) {
    if (!exam) return 'Bu form bir sınava bağlı değil. Okutmak için aynı soru sayısıyla bir sınav oluşturun.';
    if (exam.soru_sayisi !== count) return `Seçili sınav ${exam.soru_sayisi} soruluk, bu form ${count} soruluk. Bu form o sınavla okutulamaz.`;
    if (optionCount === 4 && exam.cevap_anahtari.includes('E')) return 'Sınavın cevap anahtarında E şıkkı var. 5 şıklı form seçin.';
    return null;
  }

  function renderGenSummary(settings) {
    if (!settings) {
      $('genSummary').innerHTML = `<div class="gen-fit warn">${SORU_UYARISI}</div>`;
      return;
    }
    const { count, optionCount } = settings;
    const { bubbles, columns, rowsPerCol } = OMREngine.getLayoutGeometry(count);
    // A4 kâğıtta 8 mm kenar boşluğuyla form 194 mm genişliğinde basılır
    const mm = ((bubbles[0].radius * 2 * 194) / OMREngine.CANON_W).toFixed(1);
    const mismatch = genMismatch(settings);
    $('genSummary').innerHTML = `
      <b>Oluşan form</b>
      <ul>
        <li>${count} soru</li>
        <li>${optionCount === 4 ? '4 şık (A, B, C, D)' : '5 şık (A, B, C, D, E)'}</li>
        <li>${columns} sütun, sütun başına en çok ${rowsPerCol} soru</li>
        <li>Yuvarlak çapı ${mm} mm</li>
        <li>A4 dikey, tek sayfa</li>
      </ul>
      ${mismatch
        ? `<div class="gen-fit warn"><div>${mismatch}</div><button type="button" class="btn btn-sm" id="btnGenCreateExam">Bu ayarlarla sınav oluştur</button></div>`
        : '<div class="gen-fit ok">✓ Bu form seçili sınavla okutulabilir.</div>'}`;
  }

  function drawForm({ count, optionCount, mode }, pixelScale) {
    const skewed = mode === 'filled_skewed';
    return FormGenerator.renderOpticalForm({
      numQuestions: count,
      optionCount,
      pixelScale,
      institution: val('genInstitution'),
      courseCode: val('genCourse') || '____________________',
      examName: val('genExamName') || '________________',
      booklet: val('genBooklet'),
      studentName: val('genStudentName'),
      studentNo: val('genStudentNo'),
      filledAnswers: state.genAnswers,
      addPerspective: skewed,
      addShadow: skewed,
    });
  }

  function renderGeneratedForm() {
    fillGenFromExam();
    const settings = readGenSettings();
    renderGenSummary(settings);
    activate('#genCountQuick [data-count]', (b) => b.dataset.count === $('genCount').value);
    state.genCanvas = state.genAnswers = null;
    if (!settings) {
      $('formPreviewCanvas').width = 0;
      $('genPreviewMeta').textContent = '—';
      return;
    }
    const { exam, count, optionCount, mode } = settings;
    if (mode !== 'blank') {
      const letters = OMREngine.OPTIONS.slice(0, optionCount);
      const key = genMismatch(settings) ? Array.from({ length: count }, () => randomItem(letters)) : exam.cevap_anahtari;
      const doubleMarkCount = mode === 'filled_skewed' ? 1 : 0;
      state.genAnswers = FormGenerator.generateSimulatedAnswers(key, { accuracy: 0.8, doubleMarkCount, optionCount }).visualAnswers;
    }
    state.genCanvas = drawForm(settings, 2);
    copyToCanvas('formPreviewCanvas', state.genCanvas);
    $('genPreviewMeta').textContent = `${count} Soru • ${optionCount} şık`;
  }
  const requireForm = () => !!state.genCanvas || !!warn(SORU_UYARISI, 'genCount');

  click('btnRenderForm', () => {
    renderGeneratedForm();
    if (!requireForm()) return;
    $('formPreviewCanvas').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    toast(`${val('genCount')} soruluk, ${val('genOptions')} şıklı form hazır.`, 'ok');
  });
  ['genExamSelect', 'genMode', 'genOptions', 'genBooklet', 'genCount', 'genInstitution', 'genCourse', 'genExamName', 'genStudentName', 'genStudentNo']
    .forEach((id) => on(id, 'input', renderGeneratedForm));
  click('genCountQuick', (e) => {
    if (!e.target.dataset.count) return;
    $('genCount').value = e.target.dataset.count;
    renderGeneratedForm();
  });

  click('genSummary', (e) => {
    if (e.target.id !== 'btnGenCreateExam') return;
    const { exam, count } = readGenSettings();
    setValues({ newExamCount: count, newExamBooklet: val('genBooklet'), newExamName: val('genExamName'), newExamCourse: exam ? exam.ders_adi : val('genCourse') });
    if (exam) setValues({ newExamDept: exam.bolum, newExamCourseCode: exam.ders_kodu });
    buildAnswerKeyGrid(count);
    switchTab('exams');
    $('newExamDept').focus();
    toast('Soru sayısı aktarıldı. Bölümü ve cevap anahtarını tamamlayıp kaydedin.');
  });

  click('btnDownloadFormPng', () => {
    if (!requireForm()) return;
    download(state.genCanvas.toDataURL('image/png'), `optik_form_${val('genCount')}_soru.png`);
    toast('Optik form PNG olarak indirildi!', 'ok');
  });

  // Yeni pencere açılmaz; açılır pencere engelleyicisi yazdırmayı durduramaz
  click('btnPrintForm', () => {
    if (!requireForm()) return;
    $('printFrame')?.remove();
    const frame = document.createElement('iframe');
    frame.id = 'printFrame';
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.write('<!DOCTYPE html><html><head><title>Optik Form</title><style>@page{size:A4 portrait;margin:8mm}html,body{margin:0}img{display:block;width:100%;max-height:280mm;object-fit:contain}</style></head><body></body></html>');
    doc.close();
    const img = doc.createElement('img');
    img.onload = () => {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    };
    img.src = drawForm(readGenSettings(), 3).toDataURL('image/png');
    doc.body.appendChild(img);
  });

  click('btnSendFormToScanner', () => {
    if (!requireForm()) return;
    const settings = readGenSettings();
    const mismatch = genMismatch(settings);
    if (mismatch) return warn(mismatch);
    if (settings.mode === 'blank') return warn('Boş formda okunacak işaret yok. Form türünden bir deneme formu seçin.');
    setValues({ scanStudentNo: val('genStudentNo') || randomStudentNo(), scanStudentName: val('genStudentName') || 'Deneme Öğrencisi' });
    selectScanExam(settings.exam.id, 'scan');
    scanNewImage(state.genCanvas, 'simulasyon');
  });

  // ==================== SEKME 4: TOPLU OKUMA KUYRUĞU ====================
  on('bulkFileInput', 'change', (e) => {
    state.bulkFiles = [...e.target.files].filter((f) => f.type.startsWith('image/'));
    $('bulkFileCount').textContent = state.bulkFiles.length;
    $('btnProcessBulkFiles').disabled = !state.bulkFiles.length;
  });

  function updateBulkUI(job) {
    const pct = Math.round((job.islenen_form / job.toplam_form) * 100);
    $('bulkProgressBox').hidden = false;
    $('bulkJobTitle').textContent = `İş No: ${job.job_id} — Durum: ${job.durum.toUpperCase()}`;
    $('bulkJobPct').textContent = `${pct}% (${job.islenen_form}/${job.toplam_form})`;
    $('bulkProgressFill').style.width = `${pct}%`;
    $('bulkJobMeta').textContent = `Başarılı: ${job.basarili_form} • Hatalı: ${job.hatali_form}`;
    if (!job.sonuclar.length) return;
    $('bulkResultsBody').innerHTML = job.sonuclar.slice(-50).reverse().map((r) => {
      const ok = r.durum === 'basarili';
      return `
        <tr>
          <td><b>${esc(r.okul_no)}</b></td><td>${esc(r.ad_soyad)}</td>
          <td>${ok ? `${r.dogru} / ${r.yanlis} / ${r.bos}` : '-'}</td><td>${r.net ?? '-'}</td><td><b>${r.puan ?? '-'}</b></td>
          <td>${ok ? badge('green', '✓ Kaydedildi') : badge('red', esc(r.hata || 'Hata'))}</td>
        </tr>`;
    }).join('');
  }

  async function sendBulk(examId, forms) {
    const job = await ApiClient.startBulkEvaluate(examId, forms);
    updateBulkUI(job.data);
    if (job.offlineDone) {
      toast(`Toplu okuma tamamlandı (${forms.length} form).`, 'ok');
      return refreshCoursesAndExams();
    }
    toast('Toplu okuma başladı. İlerleme aşağıda görünür.');
    ApiClient.subscribeJob(job.job_id, updateBulkUI, (done) => {
      toast(`Toplu okuma tamamlandı! ${done.basarili_form}/${done.toplam_form} form işlendi.`, 'ok');
      attempt(refreshCoursesAndExams);
    });
  }

  click('btnRunBulkSim', () => {
    const exam = requireExam('bulkExamSelect');
    if (!exam) return;
    const firstNames = ['Ayşe', 'Mehmet', 'Fatma', 'Ali', 'Zeynep', 'Mustafa', 'Elif', 'Burak', 'Selin', 'Emre', 'Merve', 'Kerem'];
    const lastNames = ['Yılmaz', 'Kaya', 'Demir', 'Çelik', 'Şahin', 'Yıldız', 'Öztürk', 'Aydın', 'Arslan', 'Koç'];
    const forms = Array.from({ length: Number(val('bulkSimCount')) }, (_, i) => ({
      okul_no: `25431${String(i + 1).padStart(4, '0')}`,
      ad_soyad: `${firstNames[i % firstNames.length]} ${lastNames[(i * 3) % lastNames.length]}`,
      cevaplar: FormGenerator.generateSimulatedAnswers(exam.cevap_anahtari, {
        accuracy: 0.45 + Math.random() * 0.5, doubleMarkCount: i % 9 ? 0 : 1,
      }).expectedLabels,
    }));
    attempt(() => sendBulk(exam.id, forms));
  });

  click('btnProcessBulkFiles', () => attempt(async () => {
    const exam = requireExam('bulkExamSelect');
    if (!exam) return;
    toast(`${state.bulkFiles.length} görsel taranıyor...`);
    const forms = [];
    for (const [i, file] of state.bulkFiles.entries()) {
      const scan = OMREngine.scanImage(await loadImage(file), { numQuestions: exam.soru_sayisi });
      // "254320001_Ayse_Yilmaz.png" → okul no 254320001, ad "Ayse Yilmaz"
      const name = file.name.replace(/\.[^.]+$/, '');
      const no = name.match(/\d{5,}/)?.[0];
      forms.push({
        okul_no: no || `FILE${String(i + 1).padStart(3, '0')}`,
        ad_soyad: name.replace(no || '', '').replace(/[_\-\s]+/g, ' ').trim() || name,
        cevaplar: scan.answers,
        goruntu_id: await ApiClient.savePaper(scan.stages.warped),
      });
    }
    await sendBulk(exam.id, forms);
  }));

  click('btnRefreshJobs', () => attempt(async () => {
    const jobs = await ApiClient.getJobs();
    if (!jobs.length) return toast('Kayıtlı kuyruk işi bulunamadı.');
    toast(`Son ${jobs.length} kuyruk işi yüklendi (En son: ${jobs[0].job_id} - ${jobs[0].durum}).`, 'ok');
  }));

  // ==================== SEKME 5: ANALİZ & SİSTEM ====================
  const loadAnalytics = () => attempt(async () => {
    const exam = getSelectedExam('analyticsExamSelect');
    if (!exam) {
      ['analyticsKpis', 'examResultsTableBody', 'itemAnalysisBody'].forEach((id) => { $(id).innerHTML = ''; });
      $('histogramContainer').textContent = 'Gösterilecek sınav yok.';
      return;
    }
    const [{ ozet, dagilim, madde_analizi }, results] = await Promise.all([ApiClient.getExamAnalytics(exam.id), ApiClient.getExamResults(exam.id)]);

    $('analyticsKpis').innerHTML = kpi('blue', 'Katılımcı', ozet.katilimci, `Ort. Okuma: ${ozet.ortalama_okuma_ms} ms`)
      + kpi('green', 'Ortalama Puan', ozet.ortalama_puan, `Ortalama Net: ${ozet.ortalama_net}`)
      + kpi('purple', 'En Yüksek / Düşük', `${ozet.en_yuksek_puan} / ${ozet.en_dusuk_puan}`, `Std. Sapma: ${ozet.standart_sapma}`)
      + kpi('amber', 'Başarı Oranı (≥50)', `%${ozet.basari_orani}`, '50 ve üzeri puan alanlar');

    const max = Math.max(1, ...dagilim.sayilar);
    $('histogramContainer').innerHTML = dagilim.etiketler.map((label, i) => {
      const count = dagilim.sayilar[i];
      return `<div class="bar-row"><div class="bar-label">${label} Puan</div><div class="bar-track"><div class="bar-fill" style="width:${Math.max(4, Math.round((count / max) * 100))}%">${count}</div></div></div>`;
    }).join('');

    $('examResultsTableBody').innerHTML = results.map((r) => `
      <tr>
        <td><b>${esc(r.okul_no)}</b></td>
        <td>${esc(r.ad_soyad)}</td>
        <td>${r.dogru_sayisi}/${r.yanlis_sayisi}/${r.bos_sayisi}/${r.cift_isaret_sayisi}</td>
        <td>${r.net_sayisi}</td>
        <td>${badge(Number(r.puan) >= 50 ? 'green' : 'red', r.puan)}</td>
        <td>${badge('gray', r.okuma_kaynagi)}</td>
      </tr>`).join('') || emptyRow(6, 'Bu sınav için henüz okunan kağıt yok.');

    $('itemAnalysisBody').innerHTML = madde_analizi.map((m) => `
      <tr>
        <td><b>Soru ${m.soru_no}</b></td>
        <td>${badge('blue', m.dogru_sik)}</td>
        <td>${m.dogru}</td>
        <td>${m.yanlis}</td>
        <td>${m.bos} / ${m.cift}</td>
        <td>${badge(m.basari_yuzdesi >= 70 ? 'green' : m.basari_yuzdesi >= 40 ? 'amber' : 'red', `%${m.basari_yuzdesi}`)}</td>
      </tr>`).join('');
  });
  on('analyticsExamSelect', 'change', loadAnalytics);
  click('btnRefreshAnalytics', loadAnalytics);

  click('btnExportCsv', () => attempt(async () => {
    const exam = getSelectedExam('analyticsExamSelect');
    if (!exam) return;
    download(URL.createObjectURL(await ApiClient.fetchCsv(exam.id)), `sinav_${exam.id}_sonuclar.csv`);
    toast('Excel/CSV raporu indirildi.', 'ok');
  }));

  // Sunucu durumu ve kayıtlar yalnızca yöneticiye gösterilir
  const loadHealthAndLogs = () => attempt(async () => {
    if (ApiClient.getUser()?.rol !== 'admin') return;
    const { status, uptime_seconds, security, database } = await ApiClient.checkHealth();
    $('healthPanelBody').innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
        <div><b>Durum:</b> ${badge('green', status.toUpperCase())}</div>
        <div><b>Çalışma Süresi:</b> ${uptime_seconds} sn</div>
        <div><b>İstek Sınırı:</b> ${security.rate_limit_per_min} istek/dk (HTTP 429)</div>
        <div><b>Zaman Aşımı Koruması:</b> ${security.execution_timeout_ms} ms (HTTP 422)</div>
        <div><b>Dosya Boyutu Sınırı:</b> ${security.max_payload_mb} MB (HTTP 413)</div>
        <div><b>Veritabanı:</b> ${database.schema_nf} • ${database.decimal_precision}</div>
      </div>
      <div style="margin-bottom:8px;"><b>Veritabanı İndeksleri:</b> ${database.btree_indexes.map((x) => badge('blue', x)).join(' ')}</div>
      <div><b>Tablo Kayıt Sayıları:</b> ${Object.entries(database.counts).map(([k, v]) => `${k}: <b>${v}</b>`).join(' • ')}</div>`;

    $('liveLogsBox').innerHTML = (await ApiClient.getLogs()).map((l) => {
      const cls = l.status >= 500 ? 'log-err' : l.status >= 400 ? 'log-warn' : 'log-ok';
      return `<div class="log-line"><span style="color:#64748b;">[${l.timestamp.slice(11, 19)}]</span> <span class="${cls}">${esc(l.method || l.level)} ${esc(l.path || l.event)}</span> ${l.status ? `→ <b>HTTP ${l.status}</b> (${l.duration_ms} ms)` : ''}</div>`;
    }).join('') || 'Henüz log kaydı yok.';
  });
  click('btnRefreshLogs', loadHealthAndLogs);

  click('btnTestTimeout', async () => {
    const exam = getSelectedExam('analyticsExamSelect');
    try {
      await ApiClient.evaluate({ sinav_id: exam?.id || 1, okul_no: 'TEST422', cevaplar: Array(exam?.soru_sayisi || 10).fill('A'), islem_suresi_ms: 11000 });
    } catch (err) {
      warn(`Zaman aşımı koruması çalışıyor: ${err.message}`);
      loadHealthAndLogs();
    }
  });

  bootstrap();
})();
