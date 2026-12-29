const crypto = require('crypto');
const logger = require('../utils/logger');
const { evaluateAndPersist } = require('../services/evaluator');

const jobStore = new Map();
let bullQueue = null;

/**
 * Redis etkinse BullMQ dağıtık mesaj kuyruğunu başlatır;
 * Redis yoksa kesintisiz çalışan bellek-içi asenkron worker kuyruğuna düşer.
 */
function initQueue() {
  if (process.env.ENABLE_REDIS === 'true') {
    const { Queue, Worker } = require('bullmq');
    const IORedis = require('ioredis');
    const connection = new IORedis({
      host: process.env.REDIS_HOST || '127.0.0.1',
      port: Number(process.env.REDIS_PORT || 6379),
      maxRetriesPerRequest: null,
    });
    bullQueue = new Queue('optik-bulk-evaluation', { connection });
    new Worker(
      'optik-bulk-evaluation',
      async (job) => processBulkJob(job.data.jobId, job.data.sinavId, job.data.formlar),
      { connection, concurrency: 4 }
    );
    logger.info('BullMQ / Redis asenkron toplu optik okuma kuyruğu aktif.');
  } else {
    logger.info('Bellek-içi asenkron toplu optik okuma kuyruğu aktif (ENABLE_REDIS=false).');
  }
}

async function processBulkJob(jobId, sinavId, formlar) {
  const job = jobStore.get(jobId);
  if (!job) return;
  job.durum = 'isleniyor';

  for (const form of formlar) {
    try {
      const res = await evaluateAndPersist({
        sinav_id: sinavId,
        okul_no: form.okul_no,
        ad_soyad: form.ad_soyad,
        cevaplar: form.cevaplar,
        okuma_kaynagi: 'toplu_kuyruk',
      });
      job.basarili_form++;
      job.sonuclar.push({
        okul_no: res.okul_no,
        ad_soyad: res.ad_soyad,
        net: res.net_sayisi,
        puan: res.puan,
        durum: 'basarili',
      });
    } catch (err) {
      job.hatali_form++;
      job.sonuclar.push({
        okul_no: form.okul_no,
        ad_soyad: form.ad_soyad,
        durum: 'hatali',
        hata: err.message,
      });
    }
    job.islenen_form++;
  }

  job.durum = 'tamamlandi';
  job.bitis_tarihi = new Date().toISOString();
  logger.info('Toplu optik değerlendirme tamamlandı', { jobId, total: formlar.length });
}

async function enqueueBulkJob(sinavId, formlar) {
  const jobId = `job-${crypto.randomBytes(6).toString('hex')}`;
  const state = {
    job_id: jobId,
    sinav_id: sinavId,
    durum: 'bekliyor',
    toplam_form: formlar.length,
    islenen_form: 0,
    basarili_form: 0,
    hatali_form: 0,
    olusturma_tarihi: new Date().toISOString(),
    bitis_tarihi: null,
    sonuclar: [],
  };
  jobStore.set(jobId, state);

  if (bullQueue) {
    await bullQueue.add('bulk-eval', { jobId, sinavId, formlar });
  } else {
    setImmediate(() => processBulkJob(jobId, sinavId, formlar));
  }
  return state;
}

function getJobState(jobId) {
  return jobStore.get(jobId) || null;
}

module.exports = { initQueue, enqueueBulkJob, getJobState };
