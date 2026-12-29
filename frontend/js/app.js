/**
 * Optik Sınav Okuma ve Değerlendirme Sistemi v2.0 — Ana Uygulama Kontrolcüsü
 */
(() => {
  const state = {
    courses: [],
    exams: [],
    visibleExams: [],
    keyDraft: [],
    selectedImage: null,
    lastScan: null,
    activeStage: 'result',
    lastEvalResult: null,
    cameraStream: null,
    facingMode: 'environment',
    generatedCanvas: null,
    genExamId: undefined, // formun ayarlarını dolduran sınav; null: sınavsız form
    genAnswers: null,
    bulkFiles: [],
    health: null,
  };

  const $ = (id) => document.getElementById(id);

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
  const MIN_SORU = 5;
  const MAX_SORU = 200;

  // Sunucudaki password_error ile aynı kurallar
  const SIFRE_KURALLARI = {
    len: [(s) => [...s].length >= 6, 'Şifre en az 6 karakter olmalıdır.'],
    upper: [(s) => /\p{Lu}/u.test(s), 'Şifrede en az bir büyük harf olmalıdır.'],
    punct: [(s) => /[\p{P}\p{S}]/u.test(s), 'Şifrede en az bir noktalama işareti olmalıdır (örn: . , ! ?).'],
  };
  const passwordError = (s) => Object.values(SIFRE_KURALLARI).find(([ok]) => !ok(s))?.[1] || null;

  // Kullanıcıların yazdığı metinler HTML'e her zaman kaçışlı basılır
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ESC[ch]);

  const optionList = (map) => Object.entries(map).map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');
  const courseLabel = (x) => (x.ders_kodu ? `${x.ders_kodu} — ${x.ders_adi}` : x.ders_adi);
  const NO_DEPT = 'Bölüm belirtilmemiş';
  const deptOf = (x) => x.bolum || NO_DEPT;
  // Bölümler alfabetik sıralanır, bölümü olmayanlar sona kalır
  const byDept = (a, b) => (!a.bolum - !b.bolum) || deptOf(a).localeCompare(deptOf(b), 'tr');
  const deptOptions = (list) => optionList(Object.fromEntries([...list].sort(byDept).map((x) => [deptOf(x), deptOf(x)])));
  const ORNEK_BOLUMLER = [
    'Bankacılık ve Sigortacılık', 'Bilgisayar Programcılığı', 'Büro Yönetimi ve Yönetici Asistanlığı', 'Dış Ticaret',
    'İşletme Yönetimi', 'Lojistik', 'Muhasebe ve Vergi Uygulamaları', 'Pazarlama', 'Sosyal Güvenlik',
  ];
  const examGroup = (e) => `${e.akademik_yil} ${DONEMLER[e.donem] || ''} • ${e.sinif}. Sınıf`;

  // ==================== TOAST BİLDİRİMİ ====================
  function toast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  window.onOpenCvLoaded = () => {
    $('cvStatusPill').textContent = '⚡ Görüntü İşleme Hazır (OpenCV)';
  };

  // ==================== TEMA & SEKMELER ====================
  $('themeToggleBtn').addEventListener('click', () => {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
    localStorage.setItem('optik_theme', next);
    $('themeToggleBtn').textContent = next === 'dark' ? '☀️ Açık Tema' : '🌙 Koyu Tema';
  });
  if (localStorage.getItem('optik_theme') === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
    $('themeToggleBtn').textContent = '☀️ Açık Tema';
  }

  function switchTab(tabName) {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
    if (tabName === 'analytics') {
      loadAnalytics();
      loadHealthAndLogs();
    }
    if (tabName === 'generator') {
      renderGeneratedForm();
    }
    if (tabName !== 'scan') {
      stopCamera();
    }
  }
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // ==================== OTURUM: GİRİŞ, KAYIT, HESABIM ====================
  function renderAuthHeader() {
    const { user } = ApiClient.getTokens();
    const box = $('authHeaderArea');
    if (!user) {
      box.innerHTML = '';
      $('profileCorner').innerHTML = '';
      return;
    }
    const roleMap = { admin: 'Yönetici', egitmen: 'Öğretmen', gozetmen: 'Gözetmen' };
    $('profileCorner').innerHTML = `
      <button type="button" class="profile-btn" id="btnAccount" title="Profilim" aria-label="Profilim">
        <span class="saved-avatar" data-no-i18n>${esc([...user.ad_soyad][0].toLocaleUpperCase('tr'))}</span>
        <span class="profile-name"><b data-no-i18n>${esc(user.ad_soyad)}</b><small>${roleMap[user.rol] || ''}</small></span>
      </button>`;
    box.innerHTML = '<button class="btn btn-sm btn-danger" id="btnLogout">Çıkış</button>';
    $('btnAccount').addEventListener('click', () => {
      $('accountInfo').innerHTML = `
        <div><b>Ad soyad:</b> <span data-no-i18n>${esc(user.ad_soyad)}</span></div>
        <div><b>E-posta:</b> ${esc(user.eposta || '—')}</div>
        <div><b>Telefon:</b> ${esc(user.telefon || '—')}</div>`;
      $('accountModal').classList.add('open');
      loadReadings();
    });
    $('btnLogout').addEventListener('click', () => {
      // Sayfa yenilenir; önceki öğretmenin form ve sonuçları ekranda kalmaz
      ApiClient.clearAuth();
      window.location.reload();
    });
    $('systemPanel').hidden = user.rol !== 'admin';
  }

  // Şifre alanlarına Göster/Gizle düğmesi ve yazarken işaretlenen kural listesi
  document.querySelectorAll('input[type="password"]').forEach((input) => {
    const wrap = document.createElement('div');
    wrap.className = 'pw-wrap';
    input.replaceWith(wrap);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-toggle';
    const show = (visible) => {
      input.type = visible ? 'text' : 'password';
      btn.textContent = visible ? 'Gizle' : 'Göster';
      btn.setAttribute('aria-label', visible ? 'Şifreyi gizle' : 'Şifreyi göster');
    };
    btn.addEventListener('click', () => {
      show(input.type === 'password');
      input.focus();
    });
    wrap.append(input, btn);
    show(false);

    const rules = document.querySelector(`.pw-rules[data-for="${input.id}"]`);
    const check = () => rules?.querySelectorAll('li').forEach((li) => {
      li.classList.toggle('ok', SIFRE_KURALLARI[li.dataset.rule][0](input.value));
    });
    input.addEventListener('input', check);
    input.form.addEventListener('reset', () => setTimeout(() => { show(false); check(); }));
  });

  function showAuthError(msg) {
    $('authError').textContent = msg || '';
    $('authError').hidden = !msg;
  }

  function showAuthMode(mode) {
    const isLogin = mode === 'login';
    $('loginForm').hidden = !isLogin;
    $('registerForm').hidden = isLogin;
    $('tabLogin').classList.toggle('active', isLogin);
    $('tabRegister').classList.toggle('active', !isLogin);
    showAuthError('');
    showSavedLogins(isLogin);
  }

  // ==================== KAYITLI HESAPLAR ====================
  // Burada yalnızca ad ve kullanıcı bilgisi tutulur; şifre tarayıcının kendi şifre kasasına verilir.
  const savedKey = () => `optik_kayitli_hesaplar_${ApiClient.isOnline() ? 'sunucu' : 'yerel'}`;
  const readList = (key) => {
    try { return JSON.parse(localStorage.getItem(key)) || []; } catch (_) { return []; }
  };
  const canStorePassword = () => window.isSecureContext && 'PasswordCredential' in window;

  function maskLogin(kimlik) {
    if (kimlik.includes('@')) {
      const [ad, alan] = kimlik.split('@');
      return `${ad.slice(0, 2)}•••@${alan}`;
    }
    const d = kimlik.replace(/\D/g, '');
    return `${d.slice(0, 4)} ••• •• ${d.slice(-2)}`;
  }

  function showSavedLogins(visible) {
    const list = readList(savedKey());
    const show = visible && list.length > 0;
    $('savedLogins').hidden = !show;
    if (!show) return;
    $('loginForm').hidden = true;
    $('savedTitle').textContent = list.length === 1 ? 'Bu siz misiniz?' : 'Hangisi sizsiniz?';
    $('savedList').innerHTML = list.map((a, i) => `
      <div class="saved-item">
        <span class="saved-avatar" data-no-i18n>${esc([...a.ad_soyad][0].toLocaleUpperCase('tr'))}</span>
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
  $('btnOtherAccount').addEventListener('click', () => openLoginForm());

  $('savedList').addEventListener('click', async (e) => {
    const list = readList(savedKey());
    const forget = e.target.closest('[data-forget]');
    if (forget) {
      list.splice(Number(forget.dataset.forget), 1);
      localStorage.setItem(savedKey(), JSON.stringify(list));
      showAuthMode('login');
      return;
    }
    const pick = e.target.closest('[data-pick]');
    if (!pick) return;
    const { kimlik } = list[Number(pick.dataset.pick)];
    openLoginForm(kimlik);
    if (!canStorePassword()) return;
    // Şifre tarayıcıda kayıtlıysa doğrudan girilir; değilse kullanıcı şifresini yazar
    const cred = await navigator.credentials.get({ password: true }).catch(() => null);
    if (cred && cred.id === kimlik && cred.password && $('loginId').value === kimlik && !$('loginPassword').value) {
      $('loginPassword').value = cred.password;
      $('loginForm').requestSubmit();
    }
  });

  const SORMA = 'optik_kaydetme_sorma';
  let pendingSave = null;

  function askToSave(user, kimlik, sifre, isNew) {
    const known = readList(savedKey()).some((a) => a.id === user.id);
    if (known || (!isNew && readList(SORMA).includes(user.id))) return;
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

  $('btnSaveLogin').addEventListener('click', () => {
    const { user, kimlik, sifre } = pendingSave;
    const others = readList(savedKey()).filter((a) => a.id !== user.id);
    localStorage.setItem(savedKey(), JSON.stringify([{ id: user.id, ad_soyad: user.ad_soyad, kimlik }, ...others].slice(0, 5)));
    if (canStorePassword()) {
      navigator.credentials.store(new PasswordCredential({ id: kimlik, password: sifre, name: user.ad_soyad })).catch(() => {});
    }
    closeSaveModal();
    toast('Giriş bilgileriniz hatırlanacak.', 'ok');
  });
  $('btnSkipSave').addEventListener('click', () => {
    localStorage.setItem(SORMA, JSON.stringify([...new Set([...readList(SORMA), pendingSave.user.id])]));
    closeSaveModal();
  });

  $('tabLogin').addEventListener('click', () => showAuthMode('login'));
  $('tabRegister').addEventListener('click', () => showAuthMode('register'));

  let activeUserId = null;

  async function enterApp(user) {
    // Oturum süresi dolduktan sonra başka biri girdiyse önceki kullanıcının ekranını temizle
    if (activeUserId !== null && activeUserId !== user.id) {
      window.location.reload();
      return;
    }
    activeUserId = user.id;
    renderAuthHeader();
    await refreshCoursesAndExams();
    ['loginForm', 'registerForm'].forEach((id) => $(id).reset());
    document.body.classList.remove('locked');
    if (!state.exams.length && user.rol !== 'gozetmen') switchTab('exams');
  }

  ApiClient.setAuthExpiredHandler(() => {
    ApiClient.clearAuth();
    if (document.body.classList.contains('locked')) return;
    document.body.classList.add('locked');
    showAuthMode('login');
    showAuthError('Oturumunuzun süresi doldu. Lütfen yeniden giriş yapın.');
  });

  async function submitAuth(form, action, { kimlik, sifre, isNew = false }) {
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    showAuthError('');
    try {
      const res = await action();
      await enterApp(res.user);
      toast(`Hoş geldiniz, ${res.user.ad_soyad}!`, 'ok');
      askToSave(res.user, kimlik, sifre, isNew);
    } catch (err) {
      showAuthError(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  $('loginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const kimlik = $('loginId').value.trim();
    const sifre = $('loginPassword').value;
    if (!kimlik || !sifre) return showAuthError('E-posta/telefon ve şifrenizi girin.');
    submitAuth(e.target, () => ApiClient.login(kimlik, sifre), { kimlik, sifre });
  });

  $('registerForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const ad_soyad = $('regName').value.trim();
    const eposta = $('regEmail').value.trim();
    const telefon = $('regPhone').value.trim();
    const sifre = $('regPassword').value;
    if (ad_soyad.length < 3) return showAuthError('Ad soyad en az 3 karakter olmalıdır.');
    if (!eposta && !telefon) return showAuthError('E-posta veya telefon numarasından en az birini girin.');
    if (eposta && !ApiClient.normalizeEmail(eposta)) return showAuthError('Geçerli bir e-posta adresi girin.');
    if (telefon && !ApiClient.normalizePhone(telefon)) return showAuthError('Geçerli bir cep telefonu girin (örn: 0532 123 45 67).');
    if (passwordError(sifre)) return showAuthError(passwordError(sifre));
    if (sifre !== $('regPassword2').value) return showAuthError('Şifreler birbiriyle aynı değil.');
    submitAuth(e.target, () => ApiClient.register({ ad_soyad, eposta, telefon, sifre }), { kimlik: eposta || telefon, sifre, isNew: true });
  });

  // ==================== PROFİL: OKUTULAN OPTİKLER ====================
  let readings = [];
  let students = [];

  // Sunucu UTC saklar; ekranda bilgisayarın yerel saati gösterilir
  function readingDate(value) {
    const d = new Date(`${value.replace(' ', 'T')}Z`);
    return [
      d.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }),
    ];
  }

  async function loadReadings() {
    try {
      [readings, students] = await Promise.all([ApiClient.getReadings(), ApiClient.getStudents()]);
    } catch (err) {
      return toast(err.message, 'err');
    }
    const oldDept = $('readingDept').value;
    $('readingDept').innerHTML = `<option value="">Tüm bölümler</option>${deptOptions(readings)}`;
    $('readingDept').value = readings.some((r) => deptOf(r) === oldDept) ? oldDept : '';
    fillReadingExams();
    renderReadings();
    renderStudents();
  }

  // Elle eklenenler ile formu okutulanlar tek listede, bölüm bölüm gösterilir
  function renderStudents() {
    const all = new Map(students.map((s) => [s.okul_no, { ...s, sinavlar: 0 }]));
    readings.forEach((r) => {
      if (!all.has(r.okul_no)) all.set(r.okul_no, { okul_no: r.okul_no, ad_soyad: r.ad_soyad, bolum: r.bolum, sinif: r.sinif, sinavlar: 0 });
      all.get(r.okul_no).sinavlar += 1;
    });
    const list = [...all.values()].sort((a, b) => byDept(a, b) || a.ad_soyad.localeCompare(b.ad_soyad, 'tr'));
    $('studentCount').textContent = list.length;
    let dept = null;
    $('studentBody').innerHTML = list.map((s) => `
      ${dept === (dept = deptOf(s)) ? '' : `<tr class="dept-group"><td colspan="4"><b>🏫 ${esc(dept)}</b></td></tr>`}
      <tr>
        <td class="who" data-no-i18n><b>${esc(s.ad_soyad)}</b><small>${esc(s.okul_no)}</small></td>
        <td>${s.sinif}. Sınıf</td>
        <td>${s.sinavlar}</td>
        <td>${s.id ? `<button type="button" class="btn btn-sm btn-ghost" data-remove-student="${s.id}">Çıkar</button>` : ''}</td>
      </tr>`).join('') || '<tr><td colspan="4">Henüz öğrenciniz yok.</td></tr>';
  }

  $('btnShowStudentForm').addEventListener('click', () => {
    const form = $('studentForm');
    form.hidden = !form.hidden;
    $('btnShowStudentForm').setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) $('studentName').focus();
  });

  $('studentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const warn = (msg, id) => { toast(msg, 'warn'); $(id).focus(); };
    const ad_soyad = $('studentName').value.trim().replace(/\s+/g, ' ');
    const okul_no = $('studentNo').value.trim();
    const bolum = $('studentDept').value.trim();
    if (ad_soyad.length < 3) return warn('Ad soyad en az 3 karakter olmalıdır.', 'studentName');
    if (!/^[0-9A-Za-z-]{3,20}$/.test(okul_no)) return warn('Okul numarası 3–20 karakter olmalı; yalnızca rakam, harf ve tire içerebilir.', 'studentNo');
    if (!bolum) return warn('Öğrencinin bölümünü yazın.', 'studentDept');
    const btn = e.submitter || e.target.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      await ApiClient.addStudent({ ad_soyad, okul_no, bolum, sinif: Number($('studentClass').value) });
      // Bölüm ve sınıf kalır; aynı sınıftan öğrenciler art arda eklenebilir
      $('studentName').value = '';
      $('studentNo').value = '';
      $('studentName').focus();
      $('studentList').open = true;
      toast('Öğrenci kaydedildi.', 'ok');
      await loadReadings();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  $('studentBody').addEventListener('click', async (e) => {
    const id = e.target.dataset.removeStudent;
    if (!id || !confirm(I18n.t('Bu öğrenci listenizden çıkarılsın mı? Okutulmuş sınav sonuçları silinmez.'))) return;
    try {
      await ApiClient.removeStudent(id);
      toast('Öğrenci listeden çıkarıldı.', 'ok');
      await loadReadings();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Tarama ekranında kayıtlı okul numarası yazılınca ad kendiliğinden gelir
  $('scanStudentNo').addEventListener('change', async () => {
    const no = $('scanStudentNo').value.trim();
    if (!no) return;
    const list = await ApiClient.getStudents().catch(() => []);
    const found = list.find((s) => s.okul_no === no);
    if (found && $('scanStudentNo').value.trim() === no) $('scanStudentName').value = found.ad_soyad;
  });

  function fillReadingExams() {
    const dept = $('readingDept').value;
    const exams = new Map(readings.filter((r) => !dept || deptOf(r) === dept).map((r) => [String(r.sinav_id), `${courseLabel(r)} • ${r.sinav_adi}`]));
    const prev = $('readingExam').value;
    $('readingExam').innerHTML = `<option value="">Tüm sınavlar</option>${optionList(Object.fromEntries(exams))}`;
    $('readingExam').value = exams.has(prev) ? prev : '';
  }

  function renderReadings() {
    const low = (v) => String(v).toLocaleLowerCase('tr');
    const q = low($('readingSearch').value.trim());
    const examId = $('readingExam').value;
    const dept = $('readingDept').value;
    const sort = $('readingSort').value;
    const rows = readings.filter((r) => (!examId || String(r.sinav_id) === examId) && (!dept || deptOf(r) === dept)
      && (!q || low(r.ad_soyad).includes(q) || low(r.okul_no).includes(q)));

    const byName = (a, b) => a.ad_soyad.localeCompare(b.ad_soyad, 'tr');
    const byDate = (a, b) => b.okunma_tarihi.localeCompare(a.okunma_tarihi);
    // Sınavlar, en son okutulan üstte olacak şekilde dizilir
    const latest = {};
    rows.forEach((r) => { if (!(latest[r.sinav_id] > r.okunma_tarihi)) latest[r.sinav_id] = r.okunma_tarihi; });
    rows.sort({
      ad: (a, b) => byName(a, b) || byDate(a, b),
      tarih: (a, b) => byDate(a, b) || a.derece - b.derece,
      derece: (a, b) => byDept(a, b) || latest[b.sinav_id].localeCompare(latest[a.sinav_id]) || b.sinav_id - a.sinav_id
        || a.derece - b.derece || byName(a, b),
    }[sort]);

    const avg = (list) => (list.reduce((t, r) => t + Number(r.puan), 0) / list.length).toFixed(2);
    $('profileKpis').innerHTML = `
      <div class="kpi blue"><div class="kpi-label">Okutulan Form</div><div class="kpi-val">${rows.length}</div></div>
      <div class="kpi blue"><div class="kpi-label">Bölüm</div><div class="kpi-val">${new Set(rows.map(deptOf)).size}</div></div>
      <div class="kpi blue"><div class="kpi-label">Sınav</div><div class="kpi-val">${Object.keys(latest).length}</div></div>
      <div class="kpi blue"><div class="kpi-label">Ortalama Puan</div><div class="kpi-val">${rows.length ? avg(rows) : '—'}</div></div>`;

    if (!rows.length) {
      $('readingBody').innerHTML = `<tr><td colspan="5">${readings.length ? 'Aramanıza uyan kayıt yok.' : 'Henüz optik okutmadınız. Okuttuğunuz formlar burada listelenir.'}</td></tr>`;
      return;
    }
    let group = null;
    let deptGroup = null;
    $('readingBody').innerHTML = rows.map((r) => {
      const exam = `${esc(courseLabel(r))} • ${esc(r.sinav_adi)}`;
      let head = '';
      if (sort === 'derece' && deptGroup !== deptOf(r)) {
        deptGroup = deptOf(r);
        const list = rows.filter((x) => deptOf(x) === deptGroup);
        head = `<tr class="dept-group"><td colspan="5"><b>🏫 ${esc(deptGroup)}</b><small>${list.length} form • Ortalama ${avg(list)}</small></td></tr>`;
      }
      if (sort === 'derece' && group !== r.sinav_id) {
        group = r.sinav_id;
        head += `<tr class="reading-group"><td colspan="5"><b data-no-i18n>${exam}</b><small>${esc(examGroup(r))}</small></td></tr>`;
      }
      const [gun, saat] = readingDate(r.okunma_tarihi);
      return `${head}
        <tr class="reading-row" data-sinav="${r.sinav_id}" data-no="${esc(r.okul_no)}">
          <td><span class="rank rank-${r.derece}">${r.derece}.</span> <span class="badge badge-gray">/ ${r.katilan}</span></td>
          <td class="who" data-no-i18n><button type="button" class="reading-open" aria-haspopup="dialog">${esc(r.ad_soyad)}</button><small>${esc(r.okul_no)}</small>${sort === 'derece' ? '' : `<small>${esc(deptOf(r))} • ${exam}</small>`}</td>
          <td>${r.dogru_sayisi} / ${r.yanlis_sayisi} / ${r.bos_sayisi}</td>
          <td><b>${esc(r.puan)}</b></td>
          <td>${gun}<small>${saat}</small></td>
        </tr>`;
    }).join('');
  }
  $('readingSearch').addEventListener('input', renderReadings);
  $('readingExam').addEventListener('change', renderReadings);
  $('readingDept').addEventListener('change', () => {
    fillReadingExams();
    renderReadings();
  });
  $('readingSort').addEventListener('change', renderReadings);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('paperModal').classList.contains('open')) closePaper();
    else $('accountModal').classList.remove('open');
  });

  // ==================== ÖĞRENCİNİN OPTİK KAĞIDI VE DEĞERLENDİRMESİ ====================
  let paper = null; // açık olan sonuç: { res, image, marked, opener }

  $('readingBody').addEventListener('click', async (e) => {
    const row = e.target.closest('.reading-row');
    if (!row) return;
    const r = readings.find((x) => String(x.sinav_id) === row.dataset.sinav && x.okul_no === row.dataset.no);
    try {
      const res = await ApiClient.getResult(r);
      let image = null;
      if (res.goruntu) {
        image = new Image();
        image.src = res.goruntu;
        await image.decode();
      }
      paper = { res, image, marked: true, opener: row.querySelector('.reading-open') };
    } catch (err) {
      return toast(err.message, 'err');
    }
    const { res, image } = paper;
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
  });

  function drawPaper() {
    const { res, image, marked } = paper;
    const source = image || FormGenerator.renderOpticalForm({
      numQuestions: res.soru_sayisi,
      courseCode: `${res.ders_kodu || ''} ${res.ders_adi}`.trim(),
      examName: res.sinav_adi,
      booklet: res.kitapcik,
      studentName: res.ad_soyad,
      studentNo: res.okul_no,
      filledAnswers: res.detaylar.map((d) => (d.isaretlenen === 'CIFT' ? '-' : d.isaretlenen)),
      pixelScale: 2,
    });
    const canvas = $('paperCanvas');
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0);
    document.querySelectorAll('#paperView .seg-btn').forEach((b) => b.classList.toggle('active', (b.dataset.view === 'marked') === marked));
    $('paperLegend').hidden = !marked;
    if (!marked) return;

    ctx.scale(canvas.width / OMREngine.CANON_W, canvas.height / OMREngine.CANON_H);
    ctx.lineWidth = 2.6;
    OMREngine.getLayoutGeometry(res.soru_sayisi).bubbles.forEach(({ options }, i) => {
      const d = res.detaylar[i];
      const pad = options[0].r + 2.5;
      const box = (o, color) => {
        ctx.strokeStyle = color;
        ctx.strokeRect(o.cx - pad, o.cy - pad, pad * 2, pad * 2);
      };
      const find = (opt) => options.find((o) => o.opt === opt);
      if (d.durum === 'DOGRU') return box(find(d.isaretlenen), '#16a34a');
      if (d.durum === 'YANLIS') box(find(d.isaretlenen), '#dc2626');
      if (d.durum === 'CIFT') {
        const [first, last] = [options[0], options[options.length - 1]];
        ctx.strokeStyle = '#9333ea';
        ctx.strokeRect(first.cx - pad - 2, first.cy - pad, last.cx - first.cx + pad * 2 + 4, pad * 2);
      }
      if (find(d.dogru_cevap)) box(find(d.dogru_cevap), '#f59e0b');
    });
  }

  function closePaper() {
    $('paperModal').classList.remove('open');
    paper?.opener.focus();
    paper = null;
  }
  $('closePaperBtn').addEventListener('click', closePaper);
  $('paperModal').addEventListener('click', (e) => { if (e.target === $('paperModal')) closePaper(); });
  $('btnPrintPaper').addEventListener('click', () => printCard(paper.res));
  document.querySelectorAll('#paperView .seg-btn').forEach((b) => b.addEventListener('click', () => {
    paper.marked = b.dataset.view === 'marked';
    drawPaper();
  }));

  $('closeAccountBtn').addEventListener('click', () => $('accountModal').classList.remove('open'));
  $('accountModal').addEventListener('click', (e) => {
    if (e.target === $('accountModal')) $('accountModal').classList.remove('open');
  });
  $('passwordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const yeni = $('newPassword').value;
    if (passwordError(yeni)) return toast(passwordError(yeni), 'warn');
    try {
      await ApiClient.changePassword($('oldPassword').value, yeni);
      // Tarayıcıya kayıtlı şifre de yenilenir; yoksa sonraki girişte eski şifre denenir
      const saved = readList(savedKey()).find((a) => a.id === ApiClient.getTokens().user?.id);
      if (saved && canStorePassword()) {
        navigator.credentials.store(new PasswordCredential({ id: saved.kimlik, password: yeni, name: saved.ad_soyad })).catch(() => {});
      }
      e.target.reset();
      $('accountModal').classList.remove('open');
      toast('Şifreniz değiştirildi.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // ==================== BAŞLANGIÇ VERİ YÜKLEME ====================
  function academicYears() {
    const now = new Date();
    const start = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
    return [start + 1, start, start - 1, start - 2].map((y) => `${y}-${y + 1}`);
  }

  function fillStaticSelects() {
    const years = academicYears();
    $('newExamYear').innerHTML = optionList(Object.fromEntries(years.map((y) => [y, y])));
    $('newExamYear').value = years[1];
    $('newExamTerm').innerHTML = optionList(DONEMLER);
    const month = new Date().getMonth() + 1;
    $('newExamTerm').value = month >= 2 && month <= 8 ? 'bahar' : 'guz';
    $('newExamClass').innerHTML = optionList(SINIFLAR);
    $('newExamType').innerHTML = optionList(SINAV_TURLERI);
    const all = '<option value="">Tümü</option>';
    $('filterTerm').innerHTML = all + optionList(DONEMLER);
    $('filterClass').innerHTML = all + optionList(SINIFLAR);
    $('filterType').innerHTML = all + optionList(SINAV_TURLERI);
  }

  async function bootstrap() {
    fillStaticSelects();
    buildAnswerKeyGrid(Number($('newExamCount').value));
    const health = await ApiClient.detectMode();
    state.health = health;

    // Dosyadan açılan sayfa, sunucu açıksa gerçek adrese geçer; hesaplar ve şifre kaydı orada çalışır
    if (health && window.location.protocol === 'file:') {
      window.location.replace('http://localhost:8080/');
      return;
    }

    if (health) {
      $('apiDot').className = 'dot';
      $('apiStatusPill').className = 'pill ok';
      $('apiStatusText').textContent = 'Sunucu Çevrimiçi';
    } else {
      $('apiDot').className = 'dot warn';
      $('apiStatusPill').className = 'pill warn';
      $('apiStatusText').textContent = 'Çevrimdışı Yerel Mod';
      $('authOfflineNote').hidden = false;
      waitForServer();
    }
    showAuthMode('login');

    const { user } = ApiClient.getTokens();
    if (user) {
      try {
        await enterApp(user);
      } catch (err) {
        if (err.status !== 401) showAuthError(err.message);
      }
    }
  }

  // Giriş ekranı açıkken sunucu çalışmaya başlarsa sayfa kendiliğinden bağlanır
  function waitForServer() {
    const timer = setInterval(async () => {
      if (!(await ApiClient.isServerUp())) return;
      clearInterval(timer);
      // Oturum açıkken yarım kalan iş kaybolmasın diye geçişi kullanıcı başlatır
      if (document.body.classList.contains('locked')) window.location.reload();
      else $('serverUpBar').hidden = false;
    }, 3000);
  }
  $('btnGoServer').addEventListener('click', () => window.location.reload());

  async function refreshCoursesAndExams() {
    [state.courses, state.exams] = await Promise.all([ApiClient.getCourses(), ApiClient.getExams()]);

    $('courseList').innerHTML = state.courses
      .map((x) => `<option value="${esc(x.ders_adi)}">${esc(x.ders_kodu)}</option>`)
      .join('');
    renderCourseList();
    state.exams.forEach((e) => { e.bolum_adi = deptOf(e); });
    const depts = new Set([...state.courses.map((x) => x.bolum).filter(Boolean), ...ORNEK_BOLUMLER]);
    $('deptList').innerHTML = [...depts].map((d) => `<option value="${esc(d)}"></option>`).join('');

    // Yıl ve ders filtreleri kayıtlı sınavlardan üretilir
    const keep = (id, html) => {
      const prev = $(id).value;
      $(id).innerHTML = `<option value="">Tümü</option>${html}`;
      $(id).value = prev;
      if ($(id).selectedIndex < 0) $(id).value = '';
    };
    const years = [...new Set(state.exams.map((e) => e.akademik_yil))].sort().reverse();
    keep('filterYear', years.map((y) => `<option>${esc(y)}</option>`).join(''));
    keep('filterDept', deptOptions(state.exams));
    keep('filterCourse', state.courses.map((x) => `<option value="${x.id}">${esc(courseLabel(x))}</option>`).join(''));
    applyFilters();
  }

  // ==================== SINAV FİLTRESİ ====================
  const FILTERS = {
    filterDept: 'bolum_adi',
    filterYear: 'akademik_yil',
    filterTerm: 'donem',
    filterClass: 'sinif',
    filterType: 'sinav_turu',
    filterCourse: 'ders_id',
  };

  function applyFilters() {
    state.visibleExams = state.exams.filter((e) =>
      Object.entries(FILTERS).every(([id, field]) => !$(id).value || String(e[field]) === $(id).value)
    );
    $('filterCount').textContent = `${state.visibleExams.length} / ${state.exams.length} sınav`;

    const groups = new Map();
    state.visibleExams.forEach((e) => {
      const g = `${deptOf(e)} • ${examGroup(e)}`;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(e);
    });
    const emptyText = state.exams.length ? 'Filtreye uyan sınav yok' : 'Henüz sınavınız yok';
    const examOpts = groups.size
      ? [...groups]
          .map(([g, list]) => `<optgroup label="${esc(g)}">${list
            .map((e) => `<option value="${e.id}">${esc(`${courseLabel(e)} • ${e.sinav_adi} • Kitapçık ${e.kitapcik} (${e.soru_sayisi} Soru)`)}</option>`)
            .join('')}</optgroup>`)
          .join('')
      : `<option value="">${emptyText}</option>`;
    ['scanExamSelect', 'genExamSelect', 'bulkExamSelect', 'analyticsExamSelect'].forEach((id) => {
      const prev = $(id).value;
      // Form üretici sınavsız da kullanılabilir
      $(id).innerHTML = id !== 'genExamSelect' ? examOpts
        : `${groups.size ? examOpts : ''}<option value="">Sınavsız (serbest) form</option>`;
      if (id === 'genExamSelect' && state.genExamId === null && prev === '') $(id).value = '';
      if (state.visibleExams.some((e) => String(e.id) === prev)) $(id).value = prev;
    });

    updateScanExamInfo();
    renderExamsTable();
    if ($('tab-analytics').classList.contains('active')) loadAnalytics();
    if ($('tab-generator').classList.contains('active')) renderGeneratedForm();
  }

  function clearFilters() {
    Object.keys(FILTERS).forEach((id) => { $(id).value = ''; });
    applyFilters();
  }
  Object.keys(FILTERS).forEach((id) => $(id).addEventListener('change', applyFilters));
  $('btnClearFilters').addEventListener('click', clearFilters);

  function getSelectedExam(selectId = 'scanExamSelect') {
    const id = $(selectId).value;
    return state.visibleExams.find((e) => String(e.id) === String(id)) || null;
  }

  function updateScanExamInfo() {
    const exam = getSelectedExam('scanExamSelect');
    if (!exam) {
      $('scanExamMeta').textContent = 'Sınav seçilmedi';
      $('scanKeyPreview').textContent = state.exams.length
        ? 'Filtreye uyan sınav yok. Üstteki filtreyi temizleyin.'
        : 'Henüz sınavınız yok. "Sınav & Cevap Anahtarı" sekmesinden ilk sınavınızı oluşturun.';
      return;
    }
    const rule = exam.yanlis_goturme_orani ? `${exam.yanlis_goturme_orani}Y=1D` : 'Götürmez';
    $('scanExamMeta').textContent = `${exam.soru_sayisi} Soru • Kitapçık ${exam.kitapcik} • ${rule}`;
    const preview = exam.cevap_anahtari
      .slice(0, 25)
      .map((a, i) => `<b>${i + 1}</b>:${a}`)
      .join(' &nbsp;');
    $('scanKeyPreview').innerHTML = `<b>Aktif Cevap Anahtarı:</b> ${preview}${exam.soru_sayisi > 25 ? ` ... (+${exam.soru_sayisi - 25} soru)` : ''}`;
  }

  $('scanExamSelect').addEventListener('change', updateScanExamInfo);
  $('scanThresholdRange').addEventListener('input', (e) => {
    $('thresholdLabel').textContent = `${e.target.value}%`;
  });

  // ==================== SEKME 1: OPTİK TARAMA & KAMERA ====================
  document.querySelectorAll('[data-scan-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.scanMode;
      document.querySelectorAll('[data-scan-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      $('scanFileMode').style.display = mode === 'file' ? 'block' : 'none';
      $('scanCameraMode').style.display = mode === 'camera' ? 'block' : 'none';
      if (mode === 'camera') startCamera();
      else stopCamera();
    });
  });

  async function startCamera() {
    stopCamera();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: state.facingMode, width: { ideal: 1280 }, height: { ideal: 960 } },
      });
      state.cameraStream = stream;
      $('cameraVideo').srcObject = stream;
      $('btnCaptureCamera').disabled = false;
      toast('Kamera açıldı. 4 köşe siyah kareyi çerçeve içine hizalayın.', 'ok');
    } catch (err) {
      toast('Kameraya erişilemedi: ' + err.message + '. Belge yükleme modunu kullanabilirsiniz.', 'warn');
      document.querySelector('[data-scan-mode="file"]').click();
    }
  }

  function stopCamera() {
    if (state.cameraStream) {
      state.cameraStream.getTracks().forEach((t) => t.stop());
      state.cameraStream = null;
      $('cameraVideo').srcObject = null;
      $('btnCaptureCamera').disabled = true;
    }
  }

  $('btnFlipCamera').addEventListener('click', () => {
    state.facingMode = state.facingMode === 'environment' ? 'user' : 'environment';
    startCamera();
  });
  $('btnStopCamera').addEventListener('click', stopCamera);
  $('btnCaptureCamera').addEventListener('click', () => {
    runScanOnSource($('cameraVideo'), 'kamera');
  });

  // Dosya seçme & sürükle-bırak
  function loadFileIntoScanner(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        state.selectedImage = img;
        $('btnScanNow').disabled = false;
        drawToOutputCanvas(img);
        toast(`"${file.name}" yüklendi. Otomatik tarama başlatılıyor...`, 'info');
        runScanOnSource(img, 'dosya');
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  $('scanFileInput').addEventListener('change', (e) => loadFileIntoScanner(e.target.files[0]));
  const dz = $('scanDropZone');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag-over'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('drag-over');
    if (e.dataTransfer.files[0]) loadFileIntoScanner(e.dataTransfer.files[0]);
  });

  $('btnScanNow').addEventListener('click', () => {
    if (state.selectedImage) runScanOnSource(state.selectedImage, 'dosya');
  });

  // Tek tıkla örnek TGÜ formu yükle & tara
  $('btnLoadSampleForm').addEventListener('click', () => {
    // 10 soruluk sınavı otomatik seç
    const exam10 = state.visibleExams.find((e) => e.soru_sayisi === 10);
    if (!exam10) return toast('Örnek form 10 soruluktur. Önce 10 soruluk bir sınav oluşturun.', 'warn');
    $('scanExamSelect').value = exam10.id;
    updateScanExamInfo();
    $('scanStudentNo').value = '254309023';
    $('scanStudentName').value = 'Melike Aplak';

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      state.selectedImage = img;
      $('btnScanNow').disabled = false;
      runScanOnSource(img, 'dosya');
    };
    img.onerror = () => {
      // Sunucu örnek resmi veremezse birebir aynı cevaplarla temiz form üret
      const c = FormGenerator.renderOpticalForm({
        numQuestions: 10,
        courseCode: 'BMG101',
        examName: 'Ara Sınav (Vize)',
        studentName: 'Melike Aplak',
        studentNo: '254309023',
        filledAnswers: ['A', 'C', 'D', 'D', 'A', 'E', '-', 'B', 'D', 'A'],
      });
      state.selectedImage = c;
      $('btnScanNow').disabled = false;
      runScanOnSource(c, 'simulasyon');
    };
    img.src = ApiClient.isOnline() ? '/sample-form.png' : '../Sergi_Paketi/assets/ornek_optik_form.png';
  });

  // Tek tıkla eğik + gölgeli + çift işaretli test formu üret & tara
  $('btnLoadSkewedSim').addEventListener('click', () => {
    const exam = getSelectedExam('scanExamSelect');
    if (!exam) return toast('Önce bir sınav seçin.', 'warn');
    const sim = FormGenerator.generateSimulatedAnswers(exam.cevap_anahtari, {
      accuracy: 0.78,
      blankRate: 0.1,
      doubleMarkCount: 1,
    });
    const rndNo = '254309' + String(Math.floor(100 + Math.random() * 899));
    $('scanStudentNo').value = rndNo;
    $('scanStudentName').value = 'Perspektif Test Öğrencisi';

    const formCanvas = FormGenerator.renderOpticalForm({
      numQuestions: exam.soru_sayisi,
      courseCode: exam.ders_kodu || exam.ders_adi.slice(0, 16),
      examName: exam.sinav_adi,
      booklet: exam.kitapcik || 'A',
      studentName: 'Perspektif Test Öğrencisi',
      studentNo: rndNo,
      filledAnswers: sim.visualAnswers,
      addPerspective: true,
      addShadow: true,
    });
    state.selectedImage = formCanvas;
    $('btnScanNow').disabled = false;
    runScanOnSource(formCanvas, 'simulasyon');
  });

  function drawToOutputCanvas(src) {
    const out = $('scanOutputCanvas');
    out.width = src.width || src.naturalWidth || 760;
    out.height = src.height || src.naturalHeight || 960;
    out.getContext('2d').drawImage(src, 0, 0, out.width, out.height);
    $('scanEmptyHint').style.display = 'none';
  }

  async function runScanOnSource(source, okumaKaynagi) {
    const exam = getSelectedExam('scanExamSelect');
    if (!exam) return toast('Önce bir sınav seçin.', 'warn');
    const okul_no = $('scanStudentNo').value.trim();
    if (!okul_no) {
      $('scanStudentNo').focus();
      return toast('Öğrencinin okul numarasını girip "Formu Tara" düğmesine basın.', 'warn');
    }

    const threshold = Number($('scanThresholdRange').value) / 100;
    try {
      const scan = OMREngine.scanImage(source, {
        numQuestions: exam.soru_sayisi,
        answerKey: exam.cevap_anahtari,
        fillThreshold: threshold,
      });
      state.lastScan = scan;
      state.activeStage = 'result';
      updateStageButtons();
      drawToOutputCanvas(scan.stages.result);

      $('scanSpeedBadge').textContent = `✓ ${scan.cornersDetected} Köşe • ${scan.bubbleCount} Baloncuk (${scan.durationMs} ms)`;
      $('pipelineMetaText').textContent = scan.perspectiveApplied
        ? '4 köşe referans karesi bulundu, eğiklik düzeltildi ve baloncuklar analiz edildi.'
        : 'Köşe referansları bulunamadı; baloncuklar görüntü düzeltilmeden analiz edildi. Sonucu kontrol edin.';

      // Backend API'ye gönder (ACID Transaction + Bulk Insert + DECIMAL(5,2))
      const ad_soyad = $('scanStudentName').value.trim() || 'İsimsiz Öğrenci';
      const evalRes = await ApiClient.evaluate({
        sinav_id: exam.id,
        okul_no,
        ad_soyad,
        cevaplar: scan.answers,
        doluluk_oranlari: scan.fillRatios,
        islem_suresi_ms: scan.durationMs,
        okuma_kaynagi: okumaKaynagi,
        goruntu_id: await ApiClient.savePaper(scan.stages.warped),
      });
      state.lastEvalResult = evalRes;
      renderScanResults(evalRes, scan);
      toast(`Okuma tamamlandı! Net: ${evalRes.net_sayisi} • Puan: ${evalRes.puan}/100 (${scan.durationMs} ms)`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function updateStageButtons() {
    document.querySelectorAll('#stageTabs .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.stage === state.activeStage);
    });
  }
  document.querySelectorAll('#stageTabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeStage = btn.dataset.stage;
      updateStageButtons();
      if (state.lastScan && state.lastScan.stages[state.activeStage]) {
        drawToOutputCanvas(state.lastScan.stages[state.activeStage]);
      }
    });
  });

  const DURUM_ROZETI = {
    DOGRU: '<span class="badge badge-green">✅ Doğru</span>',
    YANLIS: '<span class="badge badge-red">❌ Yanlış</span>',
    CIFT: '<span class="badge badge-purple">⚠️ Çift İşaret</span>',
    BOS: '<span class="badge badge-gray">⬜ Boş</span>',
  };
  const scoreKpis = (res) => `
      <div class="kpi green"><div class="kpi-label">Doğru</div><div class="kpi-val">${res.dogru_sayisi}</div></div>
      <div class="kpi red"><div class="kpi-label">Yanlış / Çift</div><div class="kpi-val">${res.yanlis_sayisi} <small style="font-size:13px;">(${res.cift_isaret_sayisi} Çift)</small></div></div>
      <div class="kpi amber"><div class="kpi-label">Boş</div><div class="kpi-val">${res.bos_sayisi}</div></div>
      <div class="kpi blue"><div class="kpi-label">Net / Puan</div><div class="kpi-val">${res.puan}</div><div class="kpi-sub">Net: ${res.net_sayisi} / ${res.soru_sayisi}</div></div>
    `;

  function renderScanResults(res, scan) {
    $('scanResultCard').style.display = 'block';
    $('scanScoreKpis').innerHTML = scoreKpis(res);

    $('scanResultTableBody').innerHTML = res.detaylar
      .map((d, i) => {
        const fillPct = scan ? Math.round((scan.fillRatios[i] || 0) * 100) : 0;
        return `
          <tr>
            <td><b>Soru ${d.soru_no}</b></td>
            <td><b>${d.isaretlenen}</b></td>
            <td>${d.dogru_cevap}</td>
            <td>${fillPct}%</td>
            <td>${DURUM_ROZETI[d.durum]}</td>
          </tr>
        `;
      })
      .join('');
  }

  $('btnPrintCard').addEventListener('click', () => state.lastEvalResult && printCard(state.lastEvalResult));

  function printCard(r) {
    const win = window.open('', '_blank', 'width=820,height=900');
    win.document.write(`
      <!DOCTYPE html><html lang="tr"><head><meta charset="UTF-8"><title>Sınav Karnesi - ${esc(r.ad_soyad)}</title>
      <style>body{font-family:'Segoe UI',sans-serif;padding:28px;color:#0f172a}h1{font-size:20px;margin-bottom:4px}
      .meta{background:#f1f5f9;padding:14px;border-radius:10px;margin:14px 0;display:grid;grid-template-columns:1fr 1fr;gap:8px}
      table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #cbd5e1;padding:6px 10px;text-align:center}
      th{background:#0f172a;color:#fff}.ok{background:#dcfce7;color:#15803d;font-weight:700}.err{background:#fee2e2;color:#b91c1c;font-weight:700}</style></head><body>
      <h1>T.C. Tokat Gaziosmanpaşa Üniversitesi • Niksar MYO</h1>
      <div><b>Optik Sınav Değerlendirme Karnesi</b> — ${esc(r.sinav_adi)}</div>
      <div class="meta">
        <div><b>Öğrenci:</b> ${esc(r.ad_soyad)} (${esc(r.okul_no)})</div>
        <div><b>Puan / Net:</b> ${r.puan} / 100 (Net: ${r.net_sayisi})</div>
        <div><b>Doğru / Yanlış / Boş / Çift:</b> ${r.dogru_sayisi} / ${r.yanlis_sayisi} / ${r.bos_sayisi} / ${r.cift_isaret_sayisi}</div>
        <div><b>Okuma Süresi:</b> ${r.islem_suresi_ms} ms</div>
      </div>
      <table><thead><tr><th>Soru</th><th>İşaretlenen</th><th>Doğru Cevap</th><th>Durum</th></tr></thead><tbody>
      ${r.detaylar.map((d) => `<tr><td>${d.soru_no}</td><td>${d.isaretlenen}</td><td>${d.dogru_cevap}</td><td class="${d.durum === 'DOGRU' ? 'ok' : d.durum === 'BOS' ? '' : 'err'}">${d.durum}</td></tr>`).join('')}
      </tbody></table><script>window.print();<\/script></body></html>
    `);
    win.document.close();
  }

  // ==================== SEKME 2: SINAV & CEVAP ANAHTARI CRUD ====================
  // state.keyDraft yazılan şıkları tutar; soru sayısı değişince girilenler kaybolmaz
  function updateKeyProgress() {
    const count = document.querySelectorAll('#examKeyGrid .key-row').length;
    const done = state.keyDraft.slice(0, count).filter(Boolean).length;
    $('keyProgress').textContent = `${done} / ${count} işaretlendi`;
    $('keyProgress').className = `badge ${done === count ? 'badge-green' : 'badge-gray'}`;
  }

  function buildAnswerKeyGrid(count) {
    const grid = $('examKeyGrid');
    grid.innerHTML = '';
    for (let i = 1; i <= count; i++) {
      const row = document.createElement('div');
      row.className = 'key-row';
      row.innerHTML = `<span>Soru ${i}</span>`;
      OMREngine.OPTIONS.forEach((opt) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'opt-bubble' + (state.keyDraft[i - 1] === opt ? ' selected' : '');
        b.textContent = opt;
        b.setAttribute('aria-label', `Soru ${i} şık ${opt}`);
        b.addEventListener('click', () => {
          row.querySelectorAll('.opt-bubble').forEach((x) => x.classList.remove('selected'));
          b.classList.add('selected');
          state.keyDraft[i - 1] = opt;
          updateKeyProgress();
        });
        row.appendChild(b);
      });
      grid.appendChild(row);
    }
    updateKeyProgress();
  }

  function readQuestionCount() {
    const n = Number($('newExamCount').value);
    if (Number.isInteger(n) && n >= MIN_SORU && n <= MAX_SORU) return n;
    toast(`Soru sayısı ${MIN_SORU} ile ${MAX_SORU} arasında bir tam sayı olmalıdır.`, 'warn');
    return null;
  }

  $('newExamCount').addEventListener('change', () => {
    const count = readQuestionCount();
    if (count) buildAnswerKeyGrid(count);
  });

  $('btnApplyQuickKey').addEventListener('click', () => {
    const raw = $('quickPasteKey').value.toUpperCase().replace(/[^A-E]/g, '');
    const count = readQuestionCount();
    if (!count) return;
    if (!raw) return toast('Lütfen A-E harflerinden oluşan cevap anahtarını girin.', 'warn');
    state.keyDraft = raw.slice(0, count).split('');
    buildAnswerKeyGrid(count);
    if (raw.length === count) toast(`${count} sorunun şıkkı dolduruldu.`, 'ok');
    else toast(`${raw.length} şık yapıştırıldı, soru sayısı ${count}. Eksik ya da fazla olabilir, kontrol edin.`, 'warn');
  });

  $('btnRandomKey').addEventListener('click', () => {
    const count = readQuestionCount();
    if (!count) return;
    state.keyDraft = Array.from({ length: count }, () => OMREngine.OPTIONS[Math.floor(Math.random() * 5)]);
    buildAnswerKeyGrid(count);
  });

  // Kayıtlı bir ders seçilince kodu kendiliğinden gelir
  $('newExamCourse').addEventListener('change', () => {
    const name = $('newExamCourse').value.trim().toLocaleLowerCase('tr');
    const found = state.courses.find((x) => x.ders_adi.toLocaleLowerCase('tr') === name);
    if (!found) return;
    $('newExamCourseCode').value = found.ders_kodu;
    if (!$('newExamDept').value.trim()) $('newExamDept').value = found.bolum || '';
  });

  $('btnSaveExam').addEventListener('click', async () => {
    const bolum = $('newExamDept').value.trim();
    if (bolum.length < 2) {
      $('newExamDept').focus();
      return toast('Lütfen dersin bölümünü yazın.', 'warn');
    }
    const ders_adi = $('newExamCourse').value.trim();
    if (ders_adi.length < 2) {
      $('newExamCourse').focus();
      return toast('Lütfen dersin adını yazın.', 'warn');
    }
    const count = readQuestionCount();
    if (!count) return;
    const missing = [];
    for (let i = 0; i < count; i++) if (!state.keyDraft[i]) missing.push(i + 1);
    if (missing.length) {
      const more = missing.length > 8 ? ` ve ${missing.length - 8} soru daha` : '';
      return toast(`Şu soruların cevabı seçilmedi: ${missing.slice(0, 8).join(', ')}${more}`, 'warn');
    }
    const sinav_turu = $('newExamType').value;

    try {
      await ApiClient.createExam({
        ders_adi,
        bolum,
        ders_kodu: $('newExamCourseCode').value.trim(),
        sinav_turu,
        sinav_adi: $('newExamName').value.trim() || SINAV_TURLERI[sinav_turu],
        akademik_yil: $('newExamYear').value,
        donem: $('newExamTerm').value,
        sinif: Number($('newExamClass').value),
        kitapcik: $('newExamBooklet').value,
        yanlis_goturme_orani: Number($('newExamPenalty').value),
        cevap_anahtari: state.keyDraft.slice(0, count),
      });
      $('newExamName').value = '';
      $('quickPasteKey').value = '';
      state.keyDraft = [];
      buildAnswerKeyGrid(count);
      await refreshCoursesAndExams();
      clearFilters();
      toast('Sınav ve cevap anahtarı kaydedildi.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('btnAddCourse').addEventListener('click', async () => {
    const ders_kodu = $('newCourseCode').value.trim();
    const ders_adi = $('newCourseName').value.trim();
    const bolum = $('newCourseDept').value.trim();
    if (ders_adi.length < 2) return toast('Ders adı zorunludur.', 'warn');
    if (bolum.length < 2) return toast('Lütfen dersin bölümünü yazın.', 'warn');
    try {
      await ApiClient.createCourse({ ders_kodu, ders_adi, bolum });
      $('newCourseCode').value = '';
      $('newCourseName').value = '';
      await refreshCoursesAndExams();
      toast(`${ders_adi} dersi eklendi.`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  function renderCourseList() {
    $('courseListBox').innerHTML = state.courses.length
      ? [...state.courses]
          .sort(byDept)
          .map((x) => `
        <div class="course-item">
          <input type="text" class="course-dept" list="deptList" maxlength="120" value="${esc(x.bolum)}" data-course="${x.id}"
            placeholder="Bölüm" aria-label="Bölüm" title="Bölümü değiştirmek için yazıp Enter'a basın">
          <span style="flex:1;"><b>${esc(courseLabel(x))}</b> <small style="color:var(--muted);">${x.sinav_sayisi} sınav</small></span>
          ${x.sinav_sayisi ? '' : `<button class="btn btn-sm btn-ghost" onclick="window._deleteCourse(${x.id})">Sil</button>`}
        </div>`)
          .join('')
      : '<p class="card-sub">Henüz dersiniz yok. Sınav oluştururken yazdığınız ders buraya eklenir.</p>';
  }

  $('courseListBox').addEventListener('change', async (e) => {
    const { course } = e.target.dataset;
    if (!course) return;
    try {
      await ApiClient.setCourseDept(course, e.target.value.trim());
      toast('Dersin bölümü güncellendi.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
    await refreshCoursesAndExams().catch((err) => toast(err.message, 'err'));
  });

  window._deleteCourse = async (courseId) => {
    if (!confirm(I18n.t('Bu ders silinsin mi?'))) return;
    try {
      await ApiClient.deleteCourse(courseId);
      await refreshCoursesAndExams();
      toast('Ders silindi.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('btnRefreshExams').addEventListener('click', () => refreshCoursesAndExams().catch((err) => toast(err.message, 'err')));

  function renderExamsTable() {
    const isAdmin = ApiClient.getTokens().user?.rol === 'admin';
    if (!state.visibleExams.length) {
      $('examsTableBody').innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--muted);">${
        state.exams.length ? 'Filtreye uyan sınav yok.' : 'Henüz sınavınız yok. Soldaki formdan ilk sınavınızı ekleyin.'
      }</td></tr>`;
      return;
    }
    let dept = null;
    $('examsTableBody').innerHTML = [...state.visibleExams]
      .sort(byDept)
      .map(
        (e) => `
      ${dept === (dept = deptOf(e)) ? '' : `<tr class="dept-group"><td colspan="6"><b>🏫 ${esc(dept)}</b></td></tr>`}
      <tr>
        <td><b>${esc(courseLabel(e))}</b><br>${esc(e.sinav_adi)}<br><small style="color:var(--muted);">${esc(examGroup(e))} • ${esc(SINAV_TURLERI[e.sinav_turu])} • Kitapçık ${esc(e.kitapcik)}${isAdmin && e.egitmen_adi ? ` • ${esc(e.egitmen_adi)}` : ''}</small></td>
        <td><span class="badge badge-blue">${e.soru_sayisi}</span></td>
        <td>${e.yanlis_goturme_orani ? e.yanlis_goturme_orani + 'Y=1D' : 'Yok'}</td>
        <td>${e.okunan_kagit ?? 0}</td>
        <td><b>${e.ortalama_puan ?? 0}</b></td>
        <td>
          <button class="btn btn-sm btn-ghost" onclick="window._selectForScan(${e.id})">📷 Tara</button>
          <button class="btn btn-sm btn-danger" onclick="window._deleteExam(${e.id})">🗑️</button>
        </td>
      </tr>
    `
      )
      .join('');
  }

  window._selectForScan = (examId) => {
    $('scanExamSelect').value = examId;
    updateScanExamInfo();
    switchTab('scan');
  };

  window._deleteExam = async (examId) => {
    if (!confirm(I18n.t('Bu sınav ve bağlı tüm cevap anahtarı/sonuçları silinsin mi? Bu işlem geri alınamaz.'))) return;
    try {
      await ApiClient.deleteExam(examId);
      await refreshCoursesAndExams();
      toast('Sınav silindi.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  // ==================== SEKME 3: OPTİK FORM ÜRETİCİ ====================
  // Form ayarları seçilen sınavdan gelir, öğretmen isterse değiştirir
  function fillGenFromExam() {
    const exam = getSelectedExam('genExamSelect');
    const id = exam ? exam.id : null;
    if (id === state.genExamId) return;
    state.genExamId = id;
    if (!exam) return;
    $('genCount').value = exam.soru_sayisi;
    $('genOptions').value = '5';
    $('genBooklet').value = exam.kitapcik || 'A';
    $('genCourse').value = exam.ders_kodu ? `${exam.ders_kodu} ${exam.ders_adi}` : exam.ders_adi;
    $('genExamName').value = exam.sinav_adi;
  }

  function readGenSettings() {
    const count = Number($('genCount').value);
    if (!Number.isInteger(count) || count < MIN_SORU || count > MAX_SORU) return null;
    return { exam: getSelectedExam('genExamSelect'), count, optionCount: Number($('genOptions').value), mode: $('genMode').value };
  }

  // Formun seçilen sınavla okutulup okutulamayacağını söyler; uygunsa null döner
  function genMismatch({ exam, count, optionCount }) {
    if (!exam) return 'Bu form bir sınava bağlı değil. Okutmak için aynı soru sayısıyla bir sınav oluşturun.';
    if (exam.soru_sayisi !== count) return `Seçili sınav ${exam.soru_sayisi} soruluk, bu form ${count} soruluk. Bu form o sınavla okutulamaz.`;
    if (optionCount === 4 && exam.cevap_anahtari.includes('E')) return 'Sınavın cevap anahtarında E şıkkı var. 5 şıklı form seçin.';
    return null;
  }

  function renderGenSummary(settings) {
    const box = $('genSummary');
    if (!settings) {
      box.innerHTML = `<div class="gen-fit warn">Soru sayısı ${MIN_SORU} ile ${MAX_SORU} arasında olmalıdır.</div>`;
      return;
    }
    const { count, optionCount } = settings;
    const layout = OMREngine.getLayoutGeometry(count);
    // A4 kâğıtta 8 mm kenar boşluğuyla form 194 mm genişliğinde basılır
    const mm = ((layout.bubbles[0].radius * 2 * 194) / OMREngine.CANON_W).toFixed(1);
    const mismatch = genMismatch(settings);
    box.innerHTML = `
      <b>Oluşan form</b>
      <ul>
        <li>${count} soru</li>
        <li>${optionCount === 4 ? '4 şık (A, B, C, D)' : '5 şık (A, B, C, D, E)'}</li>
        <li>${layout.columns} sütun, sütun başına en çok ${layout.rowsPerCol} soru</li>
        <li>Yuvarlak çapı ${mm} mm</li>
        <li>A4 dikey, tek sayfa</li>
      </ul>
      ${mismatch
        ? `<div class="gen-fit warn"><div>${mismatch}</div><button type="button" class="btn btn-sm" id="btnGenCreateExam">Bu ayarlarla sınav oluştur</button></div>`
        : '<div class="gen-fit ok">✓ Bu form seçili sınavla okutulabilir.</div>'}`;
  }

  function drawForm(settings, pixelScale) {
    const skewed = settings.mode === 'filled_skewed';
    return FormGenerator.renderOpticalForm({
      numQuestions: settings.count,
      optionCount: settings.optionCount,
      pixelScale,
      institution: $('genInstitution').value.trim(),
      courseCode: $('genCourse').value.trim() || '____________________',
      examName: $('genExamName').value.trim() || '________________',
      booklet: $('genBooklet').value,
      studentName: $('genStudentName').value.trim(),
      studentNo: $('genStudentNo').value.trim(),
      filledAnswers: state.genAnswers,
      addPerspective: skewed,
      addShadow: skewed,
    });
  }

  function renderGeneratedForm() {
    fillGenFromExam();
    const settings = readGenSettings();
    renderGenSummary(settings);
    document.querySelectorAll('#genCountQuick [data-count]').forEach((b) => {
      b.classList.toggle('active', b.dataset.count === $('genCount').value);
    });
    if (!settings) {
      state.generatedCanvas = null;
      $('formPreviewCanvas').width = 0;
      $('genPreviewMeta').textContent = '—';
      return false;
    }
    const { exam, count, optionCount, mode } = settings;
    state.genAnswers = null;
    if (mode !== 'blank') {
      const letters = OMREngine.OPTIONS.slice(0, optionCount);
      const key = genMismatch(settings)
        ? Array.from({ length: count }, () => letters[Math.floor(Math.random() * letters.length)])
        : exam.cevap_anahtari;
      state.genAnswers = FormGenerator.generateSimulatedAnswers(key, {
        accuracy: 0.8,
        blankRate: 0.08,
        doubleMarkCount: mode === 'filled_skewed' ? 1 : 0,
        optionCount,
      }).visualAnswers;
    }
    const c = drawForm(settings, 2);
    state.generatedCanvas = c;
    const preview = $('formPreviewCanvas');
    preview.width = c.width;
    preview.height = c.height;
    preview.getContext('2d').drawImage(c, 0, 0);
    $('genPreviewMeta').textContent = `${count} Soru • ${optionCount} şık`;
    return true;
  }

  function requireForm() {
    if (renderReady()) return true;
    toast(`Soru sayısı ${MIN_SORU} ile ${MAX_SORU} arasında bir tam sayı olmalıdır.`, 'warn');
    $('genCount').focus();
    return false;
  }
  const renderReady = () => !!state.generatedCanvas || renderGeneratedForm();

  $('btnRenderForm').addEventListener('click', () => {
    state.generatedCanvas = null;
    if (!requireForm()) return;
    $('formPreviewCanvas').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    toast(`${$('genCount').value} soruluk, ${$('genOptions').value} şıklı form hazır.`, 'ok');
  });
  ['genExamSelect', 'genMode', 'genOptions', 'genBooklet'].forEach((id) => $(id).addEventListener('change', renderGeneratedForm));
  ['genCount', 'genInstitution', 'genCourse', 'genExamName', 'genStudentName', 'genStudentNo'].forEach((id) =>
    $(id).addEventListener('input', renderGeneratedForm));
  $('genCountQuick').addEventListener('click', (e) => {
    if (!e.target.dataset.count) return;
    $('genCount').value = e.target.dataset.count;
    renderGeneratedForm();
  });

  $('genSummary').addEventListener('click', (e) => {
    if (e.target.id !== 'btnGenCreateExam') return;
    const { exam, count } = readGenSettings();
    $('newExamCount').value = count;
    buildAnswerKeyGrid(count);
    $('newExamBooklet').value = $('genBooklet').value;
    if (exam) {
      $('newExamDept').value = exam.bolum || '';
      $('newExamCourse').value = exam.ders_adi;
      $('newExamCourseCode').value = exam.ders_kodu;
    } else {
      $('newExamCourse').value = $('genCourse').value.trim();
    }
    $('newExamName').value = $('genExamName').value.trim();
    switchTab('exams');
    $('newExamDept').focus();
    toast('Soru sayısı aktarıldı. Bölümü ve cevap anahtarını tamamlayıp kaydedin.', 'info');
  });

  $('btnDownloadFormPng').addEventListener('click', () => {
    if (!requireForm()) return;
    const a = document.createElement('a');
    a.download = `optik_form_${$('genCount').value}_soru.png`;
    a.href = state.generatedCanvas.toDataURL('image/png');
    a.click();
    toast('Optik form PNG olarak indirildi!', 'ok');
  });

  // Yeni pencere açılmaz; açılır pencere engelleyicisi yazdırmayı durduramaz
  $('btnPrintForm').addEventListener('click', () => {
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

  $('btnSendFormToScanner').addEventListener('click', () => {
    if (!requireForm()) return;
    const settings = readGenSettings();
    const mismatch = genMismatch(settings);
    if (mismatch) return toast(mismatch, 'warn');
    if (settings.mode === 'blank') return toast('Boş formda okunacak işaret yok. Form türünden bir deneme formu seçin.', 'warn');
    $('scanExamSelect').value = settings.exam.id;
    updateScanExamInfo();
    $('scanStudentNo').value = $('genStudentNo').value.trim() || '254309' + String(Math.floor(100 + Math.random() * 899));
    $('scanStudentName').value = $('genStudentName').value.trim() || 'Deneme Öğrencisi';
    state.selectedImage = state.generatedCanvas;
    $('btnScanNow').disabled = false;
    switchTab('scan');
    runScanOnSource(state.generatedCanvas, 'simulasyon');
  });

  // ==================== SEKME 4: ASENKRON TOPLU OKUMA KUYRUĞU ====================
  $('bulkFileInput').addEventListener('change', (e) => {
    state.bulkFiles = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    $('bulkFileCount').textContent = state.bulkFiles.length;
    $('btnProcessBulkFiles').disabled = state.bulkFiles.length === 0;
  });

  function updateBulkUI(job) {
    $('bulkProgressBox').style.display = 'block';
    const pct = job.toplam_form ? Math.round((job.islenen_form / job.toplam_form) * 100) : 0;
    $('bulkJobTitle').textContent = `İş No: ${job.job_id} — Durum: ${job.durum.toUpperCase()}`;
    $('bulkJobPct').textContent = `${pct}% (${job.islenen_form}/${job.toplam_form})`;
    $('bulkProgressFill').style.width = `${pct}%`;
    $('bulkJobMeta').textContent = `Başarılı: ${job.basarili_form} • Hatalı: ${job.hatali_form}`;

    if (job.sonuclar && job.sonuclar.length) {
      $('bulkResultsBody').innerHTML = job.sonuclar
        .slice(-50)
        .reverse()
        .map(
          (r) => `
        <tr>
          <td><b>${esc(r.okul_no)}</b></td>
          <td>${esc(r.ad_soyad)}</td>
          <td>${r.durum === 'basarili' ? `${r.dogru} / ${r.yanlis} / ${r.bos}` : '-'}</td>
          <td>${r.net ?? '-'}</td>
          <td><b>${r.puan ?? '-'}</b></td>
          <td>${r.durum === 'basarili' ? '<span class="badge badge-green">✓ Kaydedildi</span>' : `<span class="badge badge-red">${esc(r.hata || 'Hata')}</span>`}</td>
        </tr>
      `
        )
        .join('');
    }
  }

  async function dispatchBulkBatch(examId, forms) {
    try {
      const resp = await ApiClient.startBulkEvaluate(examId, forms);
      updateBulkUI(resp.data);
      if (resp.offlineDone) {
        toast(`Toplu okuma tamamlandı (${forms.length} form).`, 'ok');
        await refreshCoursesAndExams();
        return;
      }
      toast('Toplu okuma başladı. İlerleme aşağıda görünür.', 'info');
      ApiClient.subscribeJob(
        resp.job_id,
        (snap) => updateBulkUI(snap),
        async (done) => {
          toast(`Toplu okuma tamamlandı! ${done.basarili_form}/${done.toplam_form} form işlendi.`, 'ok');
          await refreshCoursesAndExams();
        }
      );
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  $('btnRunBulkSim').addEventListener('click', async () => {
    const exam = getSelectedExam('bulkExamSelect');
    if (!exam) return toast('Önce bir sınav seçin.', 'warn');
    const count = Number($('bulkSimCount').value);
    const firstNames = ['Ayşe', 'Mehmet', 'Fatma', 'Ali', 'Zeynep', 'Mustafa', 'Elif', 'Burak', 'Selin', 'Emre', 'Merve', 'Kerem'];
    const lastNames = ['Yılmaz', 'Kaya', 'Demir', 'Çelik', 'Şahin', 'Yıldız', 'Öztürk', 'Aydın', 'Arslan', 'Koç'];

    const forms = [];
    for (let i = 0; i < count; i++) {
      const acc = 0.45 + Math.random() * 0.5;
      const sim = FormGenerator.generateSimulatedAnswers(exam.cevap_anahtari, {
        accuracy: acc,
        blankRate: 0.08,
        doubleMarkCount: i % 9 === 0 ? 1 : 0,
      });
      forms.push({
        okul_no: `25431${String(i + 1).padStart(4, '0')}`,
        ad_soyad: `${firstNames[i % firstNames.length]} ${lastNames[(i * 3) % lastNames.length]}`,
        cevaplar: sim.expectedLabels,
      });
    }
    await dispatchBulkBatch(exam.id, forms);
  });

  $('btnProcessBulkFiles').addEventListener('click', async () => {
    const exam = getSelectedExam('bulkExamSelect');
    if (!exam) return toast('Önce bir sınav seçin.', 'warn');
    if (!state.bulkFiles.length) return;
    toast(`${state.bulkFiles.length} görsel taranıyor...`, 'info');
    const forms = [];
    for (let i = 0; i < state.bulkFiles.length; i++) {
      const file = state.bulkFiles[i];
      const img = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = e.target.result;
        };
        reader.readAsDataURL(file);
      });
      const scan = OMREngine.scanImage(img, {
        numQuestions: exam.soru_sayisi,
        answerKey: exam.cevap_anahtari,
      });
      // "254320001_Ayse_Yilmaz.png" → okul no 254320001, ad "Ayse Yilmaz"
      const cleanName = file.name.replace(/\.[^.]+$/, '');
      const no = cleanName.match(/\d{5,}/)?.[0];
      forms.push({
        okul_no: no || `FILE${String(i + 1).padStart(3, '0')}`,
        ad_soyad: cleanName.replace(no || '', '').replace(/[_\-\s]+/g, ' ').trim() || cleanName,
        cevaplar: scan.answers,
        goruntu_id: await ApiClient.savePaper(scan.stages.warped),
      });
    }
    await dispatchBulkBatch(exam.id, forms);
  });

  $('btnRefreshJobs').addEventListener('click', async () => {
    const jobs = await ApiClient.getJobs();
    if (!jobs.length) return toast('Kayıtlı kuyruk işi bulunamadı.', 'info');
    toast(`Son ${jobs.length} kuyruk işi yüklendi (En son: ${jobs[0].job_id} - ${jobs[0].durum}).`, 'ok');
  });

  // ==================== SEKME 5: ANALİZ, MADDE ANALİZİ & SİSTEM ====================
  async function loadAnalytics() {
    const exam = getSelectedExam('analyticsExamSelect');
    if (!exam) {
      ['analyticsKpis', 'histogramContainer', 'examResultsTableBody', 'itemAnalysisBody'].forEach((id) => { $(id).innerHTML = ''; });
      $('histogramContainer').textContent = 'Gösterilecek sınav yok.';
      return;
    }
    let ana, results;
    try {
      [ana, results] = await Promise.all([
        ApiClient.getExamAnalytics(exam.id),
        ApiClient.getExamResults(exam.id),
      ]);
    } catch (err) {
      return toast(err.message, 'err');
    }

    const o = ana.ozet;
    $('analyticsKpis').innerHTML = `
      <div class="kpi blue"><div class="kpi-label">Katılımcı</div><div class="kpi-val">${o.katilimci}</div><div class="kpi-sub">Ort. Okuma: ${o.ortalama_okuma_ms} ms</div></div>
      <div class="kpi green"><div class="kpi-label">Ortalama Puan</div><div class="kpi-val">${o.ortalama_puan}</div><div class="kpi-sub">Ortalama Net: ${o.ortalama_net}</div></div>
      <div class="kpi purple"><div class="kpi-label">En Yüksek / Düşük</div><div class="kpi-val">${o.en_yuksek_puan} / ${o.en_dusuk_puan}</div><div class="kpi-sub">Std. Sapma: ${o.standart_sapma}</div></div>
      <div class="kpi amber"><div class="kpi-label">Başarı Oranı (≥50)</div><div class="kpi-val">%${o.basari_orani}</div><div class="kpi-sub">50 ve üzeri puan alanlar</div></div>
    `;

    // Histogram
    const maxBin = Math.max(1, ...ana.dagilim.sayilar);
    $('histogramContainer').innerHTML = ana.dagilim.etiketler
      .map((lbl, i) => {
        const cnt = ana.dagilim.sayilar[i];
        const w = Math.max(4, Math.round((cnt / maxBin) * 100));
        return `<div class="bar-row"><div class="bar-label">${lbl} Puan</div><div class="bar-track"><div class="bar-fill" style="width:${w}%">${cnt}</div></div></div>`;
      })
      .join('');

    // Sonuçlar tablosu
    $('examResultsTableBody').innerHTML = results.length
      ? results
          .map(
            (r) => `
        <tr>
          <td><b>${esc(r.okul_no)}</b></td>
          <td>${esc(r.ad_soyad)}</td>
          <td>${r.dogru_sayisi}/${r.yanlis_sayisi}/${r.bos_sayisi}/${r.cift_isaret_sayisi ?? 0}</td>
          <td>${r.net_sayisi}</td>
          <td><span class="badge ${Number(r.puan) >= 50 ? 'badge-green' : 'badge-red'}">${r.puan}</span></td>
          <td><span class="badge badge-gray">${r.okuma_kaynagi}</span></td>
        </tr>`
          )
          .join('')
      : '<tr><td colspan="6" style="text-align:center;color:var(--muted);">Bu sınav için henüz okunan kağıt yok.</td></tr>';

    // Madde analizi
    $('itemAnalysisBody').innerHTML = ana.madde_analizi
      .map((m) => {
        const cls = m.basari_yuzdesi >= 70 ? 'badge-green' : m.basari_yuzdesi >= 40 ? 'badge-amber' : 'badge-red';
        return `
          <tr>
            <td><b>Soru ${m.soru_no}</b></td>
            <td><span class="badge badge-blue">${m.dogru_sik}</span></td>
            <td>${m.dogru}</td>
            <td>${m.yanlis}</td>
            <td>${m.bos} / ${m.cift}</td>
            <td><span class="badge ${cls}">%${m.basari_yuzdesi}</span></td>
          </tr>
        `;
      })
      .join('');
  }

  $('analyticsExamSelect').addEventListener('change', loadAnalytics);
  $('btnRefreshAnalytics').addEventListener('click', loadAnalytics);
  $('btnExportCsv').addEventListener('click', async () => {
    const exam = getSelectedExam('analyticsExamSelect');
    if (!exam) return;
    if (ApiClient.isOnline()) {
      try {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await ApiClient.fetchCsv(exam.id));
        a.download = `sinav_${exam.id}_sonuclar.csv`;
        a.click();
        toast('Excel/CSV raporu indirildi.', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    } else {
      const rows = await ApiClient.getExamResults(exam.id);
      const csv = '\ufeffOkul No;Ad Soyad;Doğru;Yanlış;Boş;Net;Puan\n' +
        rows.map((r) => `${r.okul_no};${r.ad_soyad};${r.dogru_sayisi};${r.yanlis_sayisi};${r.bos_sayisi};${r.net_sayisi};${r.puan}`).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      a.download = `sinav_${exam.id}_sonuclar.csv`;
      a.click();
    }
  });

  async function loadHealthAndLogs() {
    if (ApiClient.getTokens().user?.rol !== 'admin') return;
    const h = await ApiClient.checkHealth();
    if (!h) {
      $('healthPanelBody').innerHTML = '<span class="badge badge-amber">Çevrimdışı Yerel Mod Aktif</span> — Canlı sunucu metrikleri için <code>BASLAT.bat</code> dosyasını çalıştırın.';
      $('liveLogsBox').textContent = 'Sunucu çevrimdışı modda; canlı HTTP logları sunucu başlatıldığında burada görünür.';
      return;
    }

    $('healthPanelBody').innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
        <div><b>Durum:</b> <span class="badge badge-green">${h.status.toUpperCase()}</span></div>
        <div><b>Çalışma Süresi:</b> ${h.uptime_seconds} sn</div>
        <div><b>İstek Sınırı:</b> ${h.security.rate_limit_per_min} istek/dk (HTTP 429)</div>
        <div><b>Zaman Aşımı Koruması:</b> ${h.security.execution_timeout_ms} ms (HTTP 422)</div>
        <div><b>Dosya Boyutu Sınırı:</b> ${h.security.max_payload_mb} MB (HTTP 413)</div>
        <div><b>Veritabanı:</b> ${h.database.schema_nf} • ${h.database.decimal_precision}</div>
      </div>
      <div style="margin-bottom:8px;"><b>Veritabanı İndeksleri:</b> ${h.database.btree_indexes.map((x) => `<span class="badge badge-blue" style="margin:2px;">${x}</span>`).join('')}</div>
      <div><b>Tablo Kayıt Sayıları:</b> ${Object.entries(h.database.counts).map(([k, v]) => `${k}: <b>${v}</b>`).join(' • ')}</div>
    `;

    const logs = await ApiClient.getLogs();
    $('liveLogsBox').innerHTML = logs.length
      ? logs
          .map((l) => {
            const cls = l.status >= 500 ? 'log-err' : l.status >= 400 ? 'log-warn' : 'log-ok';
            return `<div class="log-line"><span style="color:#64748b;">[${(l.timestamp || '').slice(11, 19)}]</span> <span class="${cls}">${esc(l.method || l.level)} ${esc(l.path || l.event)}</span> ${l.status ? `→ <b>HTTP ${l.status}</b> (${l.duration_ms} ms)` : ''}</div>`;
          })
          .join('')
      : 'Henüz log kaydı yok.';
  }

  $('btnRefreshLogs').addEventListener('click', loadHealthAndLogs);
  $('btnTestTimeout').addEventListener('click', async () => {
    const exam = getSelectedExam('analyticsExamSelect');
    try {
      await ApiClient.evaluate({
        sinav_id: exam ? exam.id : 1,
        okul_no: 'TEST422',
        ad_soyad: 'Timeout Test',
        cevaplar: Array(exam ? exam.soru_sayisi : 10).fill('A'),
        islem_suresi_ms: 11000,
      });
    } catch (err) {
      toast(`Zaman aşımı koruması çalışıyor: ${err.message}`, 'warn');
      loadHealthAndLogs();
    }
  });

  bootstrap();
})();
