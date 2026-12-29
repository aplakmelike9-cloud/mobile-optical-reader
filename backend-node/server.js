require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const pool = require('./src/config/db');
const logger = require('./src/utils/logger');
const { authenticateJWT, requireRole } = require('./src/middleware/auth');
const { validate, evaluateSchema, createExamSchema, bulkEvaluateSchema } = require('./src/middleware/validate');
const { evaluateAndPersist } = require('./src/services/evaluator');
const { initQueue, enqueueBulkJob, getJobState } = require('./src/queues/bulkQueue');

const app = express();
const PORT = Number(process.env.PORT || 8080);
const EXECUTION_TIMEOUT_MS = Number(process.env.EXECUTION_TIMEOUT_MS || 2500);
const JWT_SECRET = process.env.JWT_SECRET;
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET;
if (!JWT_SECRET || !JWT_REFRESH_SECRET) throw new Error('.env dosyasında JWT_SECRET ve JWT_REFRESH_SECRET tanımlayın');

// 1. Güvenlik, CORS ve 10 MB Payload Sınırı (HTTP 413 Koruması)
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.CORS_ORIGIN || '*', methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'] }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(morgan('combined', { stream: { write: (msg) => logger.info(msg.trim()) } }));

// 2. Rate Limiter: Dakikada 60 istek (HTTP 429 Too Many Requests)
const evalRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.RATE_LIMIT_MAX || 60),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Dakikada maksimum 60 değerlendirme sınırı aşıldı (HTTP 429 Too Many Requests).',
  },
});

// 3. Healthcheck
app.get('/api/v1/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({
      success: true,
      status: 'healthy',
      version: '2.0.0-node-mysql',
      uptime_seconds: Math.round(process.uptime()),
      security: { jwt_rbac: true, rate_limit_per_min: 60, max_payload_mb: 10, execution_timeout_ms: EXECUTION_TIMEOUT_MS },
    });
  } catch (err) {
    res.status(503).json({ success: false, status: 'degraded', error: err.message });
  }
});

// 4. JWT Kimlik Doğrulama (Register / Login / Refresh / Me)
app.post('/api/v1/auth/register', async (req, res) => {
  try {
    const { ad_soyad, eposta, sifre, rol = 'egitmen' } = req.body;
    const hash = await bcrypt.hash(sifre, 10);
    const safeRole = ['egitmen', 'gozetmen'].includes(rol) ? rol : 'egitmen';
    const [result] = await pool.query(
      'INSERT INTO kullanicilar (ad_soyad, eposta, sifre_hash, rol) VALUES (?, ?, ?, ?)',
      [ad_soyad, eposta.toLowerCase(), hash, safeRole]
    );
    const user = { id: result.insertId, ad_soyad, eposta: eposta.toLowerCase(), rol: safeRole };
    const access_token = jwt.sign(user, JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '8h' });
    const refresh_token = jwt.sign({ id: user.id }, JWT_REFRESH_SECRET, { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d' });
    res.status(201).json({ success: true, user, access_token, refresh_token });
  } catch (err) {
    res.status(err.code === 'ER_DUP_ENTRY' ? 409 : 400).json({ success: false, error: err.message });
  }
});

app.post('/api/v1/auth/login', async (req, res) => {
  const { eposta, sifre } = req.body;
  const [rows] = await pool.query('SELECT * FROM kullanicilar WHERE eposta = ? AND aktif = 1', [String(eposta || '').toLowerCase()]);
  if (!rows.length || !(await bcrypt.compare(String(sifre || ''), rows[0].sifre_hash))) {
    return res.status(401).json({ success: false, error: 'E-posta veya şifre hatalı.' });
  }
  const u = rows[0];
  const user = { id: u.id, ad_soyad: u.ad_soyad, eposta: u.eposta, rol: u.rol, unvan: u.unvan };
  const access_token = jwt.sign(user, JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '8h' });
  const refresh_token = jwt.sign({ id: u.id }, JWT_REFRESH_SECRET, { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d' });
  return res.json({ success: true, user, access_token, refresh_token });
});

app.get('/api/v1/auth/me', authenticateJWT, (req, res) => res.json({ success: true, user: req.user }));

// 5. Dersler ve Sınavlar CRUD
app.get('/api/v1/courses', async (_req, res) => {
  const [rows] = await pool.query('SELECT * FROM dersler ORDER BY id ASC');
  res.json({ success: true, data: rows });
});

app.get('/api/v1/exams', async (_req, res) => {
  const [exams] = await pool.query(
    `SELECT s.*, d.ders_kodu, d.ders_adi FROM sinavlar s
     JOIN dersler d ON d.id = s.ders_id ORDER BY s.id DESC`
  );
  for (const ex of exams) {
    const [keys] = await pool.query(
      'SELECT dogru_sik FROM cevap_anahtari WHERE sinav_id = ? ORDER BY soru_no ASC',
      [ex.id]
    );
    ex.cevap_anahtari = keys.map((k) => k.dogru_sik);
  }
  res.json({ success: true, data: exams });
});

app.post('/api/v1/exams', authenticateJWT, requireRole('admin', 'egitmen'), validate(createExamSchema), async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const { ders_id, sinav_adi, kitapcik, yanlis_goturme_orani, sinav_tarihi, cevap_anahtari } = req.body;
    await conn.beginTransaction();
    const [ins] = await conn.query(
      `INSERT INTO sinavlar (ders_id, sinav_adi, kitapcik, soru_sayisi, yanlis_goturme_orani, sinav_tarihi, olusturan_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [ders_id, sinav_adi, kitapcik, cevap_anahtari.length, yanlis_goturme_orani, sinav_tarihi || new Date().toISOString().slice(0, 10), req.user.id]
    );
    const examId = ins.insertId;
    await conn.query(
      'INSERT INTO cevap_anahtari (sinav_id, soru_no, dogru_sik) VALUES ?',
      [cevap_anahtari.map((sik, i) => [examId, i + 1, sik])]
    );
    await conn.commit();
    res.status(201).json({ success: true, data: { id: examId, sinav_adi, soru_sayisi: cevap_anahtari.length, cevap_anahtari } });
  } catch (err) {
    await conn.rollback();
    res.status(400).json({ success: false, error: err.message });
  } finally {
    conn.release();
  }
});

// 6. Ana Optik Değerlendirme Endpoint (2.500 ms Execution Timeout + Joi + ACID Bulk Insert)
app.post('/api/v1/exams/evaluate', evalRateLimiter, validate(evaluateSchema), async (req, res) => {
  if (req.body.islem_suresi_ms > EXECUTION_TIMEOUT_MS) {
    return res.status(422).json({
      success: false,
      error: 'Optik form net algılanamadı, lütfen ışık açısını değiştirerek tekrar deneyiniz.',
    });
  }
  try {
    const result = await Promise.race([
      evaluateAndPersist(req.body),
      new Promise((_, reject) =>
        setTimeout(() => reject(Object.assign(new Error('İşlem 2.500 ms zaman aşımına uğradı.'), { status: 422 })), EXECUTION_TIMEOUT_MS)
      ),
    ]);
    return res.json({ success: true, data: result });
  } catch (err) {
    return res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// 7. Asenkron Toplu Optik Okuma Kuyruğu (BullMQ / Redis + SSE Canlı Bildirim)
app.post('/api/v1/exams/bulk-evaluate', authenticateJWT, evalRateLimiter, validate(bulkEvaluateSchema), async (req, res) => {
  const job = await enqueueBulkJob(req.body.sinav_id, req.body.formlar);
  res.status(202).json({ success: true, job_id: job.job_id, data: job });
});

app.get('/api/v1/jobs/:jobId', (req, res) => {
  const state = getJobState(req.params.jobId);
  if (!state) return res.status(404).json({ success: false, error: 'İş (jobId) bulunamadı.' });
  return res.json({ success: true, data: state });
});

app.get('/api/v1/jobs/:jobId/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  const timer = setInterval(() => {
    const state = getJobState(req.params.jobId);
    if (!state) {
      res.write(`data: ${JSON.stringify({ error: 'job_not_found' })}\n\n`);
      clearInterval(timer);
      return res.end();
    }
    res.write(`data: ${JSON.stringify(state)}\n\n`);
    if (['tamamlandi', 'hatali'].includes(state.durum)) {
      clearInterval(timer);
      res.end();
    }
  }, 150);
  req.on('close', () => clearInterval(timer));
});

// 8. Frontend Statik Dosya Sunumu
app.use(express.static(path.join(__dirname, '../frontend')));

initQueue();
app.listen(PORT, () => {
  logger.info(`Optik Okuma Node.js/Express API sunucusu http://localhost:${PORT} adresinde çalışıyor.`);
});
