const Decimal = require('decimal.js');
const pool = require('../config/db');

/**
 * Hassas DECIMAL(5,2) hesaplama — IEEE 754 kayan nokta sapmasını tamamen önler.
 */
function calculateExactScore(answerKey, studentAnswers, penaltyRatio = 4) {
  const total = answerKey.length;
  let dogru = 0;
  let yanlis = 0;
  let bos = 0;
  let cift = 0;

  const detaylar = answerKey.map((correctOpt, idx) => {
    const given = studentAnswers[idx] || '-';
    let durum = 'YANLIS';
    let dogruMu = 0;

    if (given === '-') {
      bos++;
      durum = 'BOS';
    } else if (given === 'CIFT') {
      cift++;
      yanlis++;
      durum = 'CIFT';
    } else if (given === correctOpt) {
      dogru++;
      durum = 'DOGRU';
      dogruMu = 1;
    } else {
      yanlis++;
      durum = 'YANLIS';
    }

    return {
      soru_no: idx + 1,
      dogru_cevap: correctOpt,
      isaretlenen: given,
      durum,
      dogru_mu: dogruMu,
    };
  });

  const dDogru = new Decimal(dogru);
  const dYanlis = new Decimal(yanlis);
  const dTotal = new Decimal(total);

  let dNet = penaltyRatio > 0 ? dDogru.minus(dYanlis.div(penaltyRatio)) : dDogru;
  if (dNet.lt(0)) dNet = new Decimal(0);

  const dPuan = total > 0
    ? Decimal.min(100, Decimal.max(0, dNet.times(100).div(dTotal)))
    : new Decimal(0);

  return {
    soru_sayisi: total,
    dogru_sayisi: dogru,
    yanlis_sayisi: yanlis,
    bos_sayisi: bos,
    cift_isaret_sayisi: cift,
    net_sayisi: dNet.toFixed(2),
    puan: dPuan.toFixed(2),
    yanlis_goturme_orani: penaltyRatio,
    detaylar,
  };
}

/**
 * ACID Transaction (START TRANSACTION / COMMIT / ROLLBACK) + Bulk Insert
 */
async function evaluateAndPersist({
  sinav_id,
  okul_no,
  ad_soyad,
  cevaplar,
  doluluk_oranlari = [],
  islem_suresi_ms = 120,
  okuma_kaynagi = 'dosya',
}) {
  const conn = await pool.getConnection();
  try {
    const [exams] = await conn.query(
      'SELECT id, sinav_adi, soru_sayisi, yanlis_goturme_orani FROM sinavlar WHERE id = ?',
      [sinav_id]
    );
    if (!exams.length) {
      throw Object.assign(new Error('Sınav bulunamadı.'), { status: 404 });
    }
    const exam = exams[0];

    const [keyRows] = await conn.query(
      'SELECT soru_no, dogru_sik FROM cevap_anahtari WHERE sinav_id = ? ORDER BY soru_no ASC',
      [sinav_id]
    );
    const answerKey = keyRows.map((r) => r.dogru_sik);
    if (cevaplar.length !== answerKey.length) {
      throw Object.assign(
        new Error(`Cevap sayısı (${cevaplar.length}) sınav soru sayısıyla (${answerKey.length}) uyuşmuyor.`),
        { status: 400 }
      );
    }

    const score = calculateExactScore(answerKey, cevaplar, exam.yanlis_goturme_orani);

    await conn.beginTransaction();

    // 1. Öğrenciyi bul veya oluştur
    const [existingStu] = await conn.query('SELECT id FROM ogrenciler WHERE okul_no = ?', [okul_no]);
    let ogrenciId;
    if (existingStu.length) {
      ogrenciId = existingStu[0].id;
      if (ad_soyad) {
        await conn.query('UPDATE ogrenciler SET ad_soyad = ? WHERE id = ?', [ad_soyad, ogrenciId]);
      }
    } else {
      const [ins] = await conn.query(
        'INSERT INTO ogrenciler (okul_no, ad_soyad) VALUES (?, ?)',
        [okul_no, ad_soyad || `Öğrenci ${okul_no}`]
      );
      ogrenciId = ins.insertId;
    }

    // 2. Bulk Insert ile tüm soru cevaplarını tek SQL sorgusunda kaydet
    await conn.query(
      'DELETE FROM ogrenci_cevaplari WHERE sinav_id = ? AND ogrenci_id = ?',
      [sinav_id, ogrenciId]
    );
    const bulkValues = score.detaylar.map((d, i) => [
      sinav_id,
      ogrenciId,
      d.soru_no,
      d.isaretlenen,
      d.dogru_mu,
      Number(doluluk_oranlari[i] ?? (d.isaretlenen === '-' ? 0.05 : 0.78)).toFixed(2),
    ]);
    await conn.query(
      'INSERT INTO ogrenci_cevaplari (sinav_id, ogrenci_id, soru_no, isaretlenen_sik, dogru_mu, doluluk_orani) VALUES ?',
      [bulkValues]
    );

    // 3. Sınav sonucunu DECIMAL(5,2) kesinlikle upsert et
    await conn.query(
      `INSERT INTO sinav_sonuclari
       (sinav_id, ogrenci_id, dogru_sayisi, yanlis_sayisi, bos_sayisi, cift_isaret_sayisi,
        net_sayisi, puan, islem_suresi_ms, okuma_kaynagi)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         dogru_sayisi = VALUES(dogru_sayisi),
         yanlis_sayisi = VALUES(yanlis_sayisi),
         bos_sayisi = VALUES(bos_sayisi),
         cift_isaret_sayisi = VALUES(cift_isaret_sayisi),
         net_sayisi = VALUES(net_sayisi),
         puan = VALUES(puan),
         islem_suresi_ms = VALUES(islem_suresi_ms),
         okuma_kaynagi = VALUES(okuma_kaynagi),
         okunma_tarihi = CURRENT_TIMESTAMP`,
      [
        sinav_id,
        ogrenciId,
        score.dogru_sayisi,
        score.yanlis_sayisi,
        score.bos_sayisi,
        score.cift_isaret_sayisi,
        score.net_sayisi,
        score.puan,
        islem_suresi_ms,
        okuma_kaynagi,
      ]
    );

    await conn.commit();
    return {
      sinav_id,
      sinav_adi: exam.sinav_adi,
      ogrenci_id: ogrenciId,
      okul_no,
      ad_soyad,
      islem_suresi_ms,
      okuma_kaynagi,
      ...score,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { calculateExactScore, evaluateAndPersist };
