const Joi = require('joi');

const evaluateSchema = Joi.object({
  sinav_id: Joi.number().integer().positive().required(),
  okul_no: Joi.string().trim().min(3).max(32).required(),
  ad_soyad: Joi.string().trim().max(120).allow('').default(''),
  cevaplar: Joi.array()
    .items(Joi.string().valid('A', 'B', 'C', 'D', 'E', '-', 'CIFT'))
    .min(5)
    .max(100)
    .required(),
  doluluk_oranlari: Joi.array().items(Joi.number().min(0).max(1)).optional(),
  islem_suresi_ms: Joi.number().integer().min(0).default(120),
  okuma_kaynagi: Joi.string().valid('kamera', 'dosya', 'toplu_kuyruk', 'simulasyon').default('dosya'),
});

const createExamSchema = Joi.object({
  ders_id: Joi.number().integer().positive().required(),
  sinav_adi: Joi.string().trim().min(2).max(160).required(),
  kitapcik: Joi.string().valid('A', 'B', 'C', 'D').default('A'),
  yanlis_goturme_orani: Joi.number().valid(0, 3, 4).default(4),
  sinav_tarihi: Joi.string().isoDate().optional(),
  cevap_anahtari: Joi.array()
    .items(Joi.string().valid('A', 'B', 'C', 'D', 'E'))
    .min(5)
    .max(100)
    .required(),
});

const bulkEvaluateSchema = Joi.object({
  sinav_id: Joi.number().integer().positive().required(),
  formlar: Joi.array()
    .items(
      Joi.object({
        okul_no: Joi.string().trim().required(),
        ad_soyad: Joi.string().trim().allow('').default(''),
        cevaplar: Joi.array().items(Joi.string().valid('A', 'B', 'C', 'D', 'E', '-', 'CIFT')).required(),
      })
    )
    .min(1)
    .max(500)
    .required(),
});

function validate(schema) {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return res.status(400).json({
        success: false,
        error: 'Optik matris şema doğrulaması başarısız.',
        details: error.details.map((d) => d.message),
      });
    }
    req.body = value;
    return next();
  };
}

module.exports = { validate, evaluateSchema, createExamSchema, bulkEvaluateSchema };
