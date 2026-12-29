/**
 * Yazdırılabilir Standart Optik Form Üretici ve Gerçekçi Kamera/Gölge Simülatörü
 * OMREngine.CANON_FIDUCIALS ve OMREngine.getLayoutGeometry() ile %100 koordinat uyumludur.
 */
const FormGenerator = (() => {
  const W = OMREngine.CANON_W; // 760
  const H = OMREngine.CANON_H; // 960

  /**
   * 5–200 soruluk standart optik cevap formu çizer.
   * @param {Object} opts
   * @param {number} opts.numQuestions
   * @param {number} opts.optionCount - 4 (A–D) ya da 5 (A–E); şıkların yeri değişmez, okuma aynı kalır
   * @param {number} opts.pixelScale - Baskı ve indirme için çözünürlük katı
   * @param {string} opts.institution
   * @param {string} opts.courseCode
   * @param {string} opts.examName
   * @param {string} opts.booklet
   * @param {string} opts.studentName
   * @param {string} opts.studentNo
   * @param {Array<string|Array<string>>|null} opts.filledAnswers - Doldurulacak şıklar (örn. ['A','C',['B','D'],'-'])
   * @param {boolean} opts.addPerspective - Gerçek kamera eğikliği ve döndürme ekle
   * @param {boolean} opts.addShadow - Eşit olmayan ortam gölgesi/ışık gradyanı ekle
   */
  function renderOpticalForm(opts = {}) {
    const numQuestions = opts.numQuestions || 10;
    const institution = opts.institution || 'TOKAT GAZİOSMANPAŞA ÜNİVERSİTESİ - NİKSAR MYO';
    const courseCode = opts.courseCode || 'BMG101';
    const examName = opts.examName || 'Ara Sınav (Vize)';
    const booklet = opts.booklet || 'A';
    const studentName = opts.studentName || '';
    const studentNo = opts.studentNo || '';
    const filledAnswers = opts.filledAnswers || null;

    const layout = OMREngine.getLayoutGeometry(numQuestions);
    const S = Math.max(layout.scale || 1, opts.pixelScale || 1);
    const optionCount = opts.optionCount === 4 ? 4 : 5;
    const canvas = document.createElement('canvas');
    canvas.width = W * S;
    canvas.height = H * S;
    const ctx = canvas.getContext('2d');
    ctx.scale(S, S);

    // 1. Beyaz kağıt zemini ve ince dış çerçeve
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.strokeRect(12, 12, W - 24, H - 24);

    // 2. 4 Köşe Siyah Referans Karesi (Fiducial Markers)
    const fidSize = 36;
    ctx.fillStyle = '#0f172a';
    Object.values(OMREngine.CANON_FIDUCIALS).forEach((pt) => {
      ctx.fillRect(Math.round(pt.x - fidSize / 2), Math.round(pt.y - fidSize / 2), fidSize, fidSize);
    });

    // 3. Kurum ve Sınav Başlığı
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2;
    ctx.strokeRect(82, 26, W - 164, 72);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 18px Segoe UI, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(institution, W / 2, 56, W - 184);
    ctx.fillStyle = '#334155';
    ctx.font = '600 13px Segoe UI, Arial, sans-serif';
    ctx.fillText(
      `OPTİK CEVAP FORMU (${numQuestions} SORU)  |  ${studentName ? studentName + ' (' + studentNo + ')' : 'Ad Soyad / Okul No: ______________________'}`,
      W / 2,
      82,
      W - 184
    );

    // 4. Ders / Sınav / Kitapçık Bilgi Kutusu
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(82, 110, W - 164, 52);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 14px Segoe UI, Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`Ders: ${courseCode}`, 98, 134, 225);
    ctx.fillText(`Sınav: ${examName}`, 338, 134, 205);
    ctx.fillText(`Kitapçık: [${booklet}]`, 555, 134);
    ctx.fillStyle = '#475569';
    ctx.font = '12px Segoe UI, Arial, sans-serif';
    ctx.fillText('Baloncukları koyu kalemle taşmadan doldurunuz. Çift işaretleme geçersiz sayılır.', 98, 154);

    // 5. Baloncuk Tablosu
    // Sütun Başlık Bandı
    ctx.fillStyle = '#0f172a';
    if (layout.columns === 5) ctx.fillRect(46, 178, 666, 30);
    else ctx.fillRect(66, 178, W - 132, 30);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 13px Segoe UI, Arial, sans-serif';
    ctx.textAlign = 'center';

    if (layout.columns === 1) {
      const firstRow = layout.bubbles[0];
      ctx.fillText('SORU', 120, 198);
      firstRow.options.slice(0, optionCount).forEach((o) => ctx.fillText(o.opt, o.cx, 198));
    } else {
      for (let c = 0; c < layout.columns; c++) {
        const sampleRow = layout.bubbles[c * layout.rowsPerCol];
        if (!sampleRow) continue;
        const leftX = sampleRow.options[0].cx - (layout.columns === 5 ? 20 : layout.columns === 4 ? 30 : 48);
        ctx.fillText('#', leftX, 198);
        sampleRow.options.slice(0, optionCount).forEach((o) => ctx.fillText(o.opt, o.cx, 198));
      }
    }

    // Her Soru Satırını Çiz
    layout.bubbles.forEach((row, idx) => {
      const firstOptX = row.options[0].cx;
      const lastOptX = row.options[4].cx;
      const bandH = row.radius * 2.2;

      // Zebra arka plan
      if (idx % 2 === 1) {
        ctx.fillStyle = '#f8fafc';
        const padL = layout.columns === 1 ? 110 : layout.columns === 5 ? 33 : 38;
        const padR = layout.columns === 1 ? 35 : layout.columns === 5 ? 10 : 16;
        ctx.fillRect(firstOptX - padL, row.cy - bandH / 2, lastOptX - firstOptX + padL + padR, bandH);
      }

      // Soru numarası
      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'right';
      ctx.font = layout.columns === 5 ? 'bold 9px Segoe UI, Arial' : layout.columns === 4 ? 'bold 10.5px Segoe UI, Arial' : 'bold 13px Segoe UI, Arial';
      const labelText = layout.columns === 1 ? `Soru ${String(idx + 1).padStart(2, '0')}` : `${idx + 1}.`;
      const labelX = firstOptX - (layout.columns === 1 ? 44 : layout.columns === 2 ? 26 : layout.columns === 5 ? 11 : 16);
      ctx.fillText(labelText, labelX, row.cy + (layout.columns === 5 ? 3 : 4));

      const ansSpec = filledAnswers ? filledAnswers[idx] : null;
      const filledSet = new Set(
        Array.isArray(ansSpec) ? ansSpec : ansSpec && ansSpec !== '-' ? [ansSpec] : []
      );

      // Şık baloncukları
      row.options.slice(0, optionCount).forEach((b) => {
        const isFilled = filledSet.has(b.opt);
        ctx.beginPath();
        ctx.arc(b.cx, b.cy, b.r, 0, Math.PI * 2);
        if (isFilled) {
          ctx.fillStyle = '#0f172a';
          ctx.fill();
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1.8;
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
        } else {
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = '#475569';
          ctx.lineWidth = layout.columns === 5 ? 0.9 : 1.6;
          ctx.stroke();
          // Küçük baloncukta koyu harf, dolu işaret sanılmasın diye açık renk basılır
          ctx.fillStyle = b.r < 10 ? '#94a3b8' : '#334155';
        }
        ctx.textAlign = 'center';
        const small = layout.columns === 5;
        ctx.font = small ? '600 7px Segoe UI, Arial' : `bold ${Math.max(9, Math.round(b.r * 0.72))}px Segoe UI, Arial`;
        // Küçük baloncukta harf, dolu alanı bölmesin diye yalnızca boşken yazılır
        if (!small || !isFilled) ctx.fillText(b.opt, b.cx, b.cy + (small ? 2.5 : Math.round(b.r * 0.28)));
      });
    });

    if (!opts.addPerspective && !opts.addShadow) {
      return canvas;
    }

    // Opsiyonel Gerçekçi Kamera Eğikliği + Masa Arka Planı + Ortam Gölgesi
    const out = document.createElement('canvas');
    out.width = (W + 100) * S;
    out.height = (H + 100) * S;
    const octx = out.getContext('2d');

    // Ahşap/koyu masa arka planı
    octx.fillStyle = '#334155';
    octx.fillRect(0, 0, out.width, out.height);

    octx.save();
    octx.translate(out.width / 2, out.height / 2);
    if (opts.addPerspective) {
      // Hafif döndürme + perspektif eğme (shear) — 4 köşe Homography ile düzeltilecek!
      octx.rotate(-0.048);
      octx.transform(0.95, 0.025, -0.032, 0.94, 0, 0);
    }
    octx.shadowColor = 'rgba(0,0,0,0.45)';
    octx.shadowBlur = 24 * S;
    octx.drawImage(canvas, (-W / 2) * S, (-H / 2) * S);
    octx.restore();

    if (opts.addShadow) {
      // Gölge ve ışık dengesizliği (Adaptive Thresholding testi!)
      const grad = octx.createLinearGradient(0, 0, out.width, out.height);
      grad.addColorStop(0, 'rgba(15, 23, 42, 0.28)');
      grad.addColorStop(0.55, 'rgba(15, 23, 42, 0.03)');
      grad.addColorStop(1, 'rgba(15, 23, 42, 0.22)');
      octx.fillStyle = grad;
      octx.fillRect(0, 0, out.width, out.height);
    }

    return out;
  }

  /**
   * Bir cevap anahtarından rastgele gerçekçi öğrenci cevap seti üretir
   * (doğru, yanlış, boş ve isteğe bağlı çift işaretleme içerir).
   */
  function generateSimulatedAnswers(answerKey, { accuracy = 0.78, blankRate = 0.08, doubleMarkCount = 1, optionCount = 5 } = {}) {
    const opts = OMREngine.OPTIONS.slice(0, optionCount);
    const visualAnswers = [];
    const expectedLabels = [];
    const doubleIndices = new Set();

    while (doubleIndices.size < Math.min(doubleMarkCount, Math.floor(answerKey.length / 4))) {
      doubleIndices.add(Math.floor(Math.random() * answerKey.length));
    }

    for (let i = 0; i < answerKey.length; i++) {
      const correct = answerKey[i];
      if (doubleIndices.has(i)) {
        const other = opts.find((o) => o !== correct);
        visualAnswers.push([correct, other]);
        expectedLabels.push('CIFT');
      } else {
        const r = Math.random();
        if (r < accuracy) {
          visualAnswers.push(correct);
          expectedLabels.push(correct);
        } else if (r < accuracy + blankRate) {
          visualAnswers.push('-');
          expectedLabels.push('-');
        } else {
          const wrongs = opts.filter((o) => o !== correct);
          const pick = wrongs[Math.floor(Math.random() * wrongs.length)];
          visualAnswers.push(pick);
          expectedLabels.push(pick);
        }
      }
    }
    return { visualAnswers, expectedLabels };
  }

  return { renderOpticalForm, generateSimulatedAnswers };
})();

window.FormGenerator = FormGenerator;
