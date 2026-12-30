/**
 * Yazdırılabilir optik form üretici ve deneme formu (eğik/gölgeli) simülatörü.
 * Koordinatlar OMREngine'den gelir; çizilen form ile okunan yer her zaman aynıdır.
 */
const FormGenerator = (() => {
  const { CANON_W: W, CANON_H: H, OPTIONS } = OMREngine;
  const FONT = 'Segoe UI, Arial, sans-serif';

  // Sütun sayısına göre ölçüler. head/label: başlık ve soru numarasının ilk şıkka uzaklığı, pad: satır zemininin payı
  const STYLES = {
    1: { label: 44, pad: [110, 35], font: 'bold 13px' },
    2: { head: 48, label: 26, pad: [38, 16], font: 'bold 13px' },
    4: { head: 30, label: 16, pad: [38, 16], font: 'bold 10.5px' },
    5: { head: 20, label: 11, pad: [33, 10], font: 'bold 9px' },
  };

  /**
   * 5–200 soruluk optik cevap formu çizer.
   * optionCount: 4 (A–D) ya da 5 (A–E); şıkların yeri değişmez, okuma aynı kalır
   * pixelScale: baskı ve indirme için çözünürlük katı
   * filledAnswers: doldurulacak şıklar, örn. ['A', 'C', ['B', 'D'], '-']
   * addPerspective / addShadow: telefonla çekilmiş gibi eğiklik ve gölge ekler
   */
  function renderOpticalForm({
    numQuestions = 10, optionCount = 5, pixelScale = 1, institution, courseCode, examName, booklet = 'A',
    studentName, studentNo, filledAnswers, addPerspective, addShadow,
  }) {
    const layout = OMREngine.getLayoutGeometry(numQuestions);
    const style = STYLES[layout.columns];
    const small = layout.columns === 5;
    const S = Math.max(layout.scale, pixelScale);
    const canvas = document.createElement('canvas');
    canvas.width = W * S;
    canvas.height = H * S;
    const ctx = canvas.getContext('2d');
    ctx.scale(S, S);

    const rect = (color, ...box) => { ctx.fillStyle = color; ctx.fillRect(...box); };
    const frame = (color, lineWidth, ...box) => { ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.strokeRect(...box); };
    const text = (value, x, y, font, color, align, maxWidth) => {
      ctx.font = `${font} ${FONT}`;
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.fillText(value, x, y, maxWidth);
    };

    // Kağıt ve 4 köşe referans karesi
    rect('#ffffff', 0, 0, W, H);
    frame('#cbd5e1', 2, 12, 12, W - 24, H - 24);
    Object.values(OMREngine.CANON_FIDUCIALS).forEach(({ x, y }) => rect('#0f172a', Math.round(x - 18), Math.round(y - 18), 36, 36));

    // Kurum, öğrenci ve sınav bilgileri
    const student = studentName ? `${studentName} (${studentNo})` : 'Ad Soyad / Okul No: ______________________';
    frame('#0f172a', 2, 82, 26, W - 164, 72);
    text(institution || 'TOKAT GAZİOSMANPAŞA ÜNİVERSİTESİ - NİKSAR MYO', W / 2, 56, 'bold 18px', '#0f172a', 'center', W - 184);
    text(`OPTİK CEVAP FORMU (${numQuestions} SORU)  |  ${student}`, W / 2, 82, '600 13px', '#334155', 'center', W - 184);
    frame('#64748b', 1.4, 82, 110, W - 164, 52);
    text(`Ders: ${courseCode}`, 98, 134, 'bold 14px', '#0f172a', 'left', 225);
    text(`Sınav: ${examName}`, 338, 134, 'bold 14px', '#0f172a', 'left', 205);
    text(`Kitapçık: [${booklet}]`, 555, 134, 'bold 14px', '#0f172a', 'left');
    text('Baloncukları koyu kalemle taşmadan doldurunuz. Çift işaretleme geçersiz sayılır.', 98, 154, '12px', '#475569', 'left');

    // Sütun başlıkları
    rect('#0f172a', small ? 46 : 66, 178, small ? 666 : W - 132, 30);
    for (let first = 0; first < numQuestions; first += layout.rowsPerCol) {
      const { options } = layout.bubbles[first];
      const [title, x] = layout.columns === 1 ? ['SORU', 120] : ['#', options[0].cx - style.head];
      text(title, x, 198, 'bold 13px', '#ffffff', 'center');
      options.slice(0, optionCount).forEach((o) => text(o.opt, o.cx, 198, 'bold 13px', '#ffffff', 'center'));
    }

    // Soru satırları
    layout.bubbles.forEach(({ cy, radius, options }, i) => {
      const [firstX, lastX] = [options[0].cx, options[4].cx];
      const [padL, padR] = style.pad;
      if (i % 2) rect('#f8fafc', firstX - padL, cy - radius * 1.1, lastX - firstX + padL + padR, radius * 2.2);
      const label = layout.columns === 1 ? `Soru ${String(i + 1).padStart(2, '0')}` : `${i + 1}.`;
      text(label, firstX - style.label, cy + (small ? 3 : 4), style.font, '#0f172a', 'right');

      options.slice(0, optionCount).forEach(({ opt, cx, r }) => {
        const filled = [filledAnswers?.[i]].flat().includes(opt);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = filled ? '#0f172a' : '#ffffff';
        ctx.fill();
        ctx.strokeStyle = filled ? '#0f172a' : '#475569';
        ctx.lineWidth = filled ? 1.8 : small ? 0.9 : 1.6;
        ctx.stroke();
        // Küçük baloncukta harf açık renktir ve dolu alanı bölmesin diye yalnızca boşken yazılır
        const color = filled ? '#ffffff' : r < 10 ? '#94a3b8' : '#334155';
        if (!small) text(opt, cx, cy + Math.round(r * 0.28), `bold ${Math.max(9, Math.round(r * 0.72))}px`, color, 'center');
        else if (!filled) text(opt, cx, cy + 2.5, '600 7px', color, 'center');
      });
    });

    return addPerspective || addShadow ? simulatePhoto(canvas, S, addPerspective, addShadow) : canvas;
  }

  // Formu koyu masa üzerinde, isteğe bağlı eğik ve gölgeli gösterir
  function simulatePhoto(form, S, skewed, shaded) {
    const out = document.createElement('canvas');
    out.width = form.width + 100 * S;
    out.height = form.height + 100 * S;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#334155';
    ctx.fillRect(0, 0, out.width, out.height);

    ctx.save();
    ctx.translate(out.width / 2, out.height / 2);
    if (skewed) {
      ctx.rotate(-0.048);
      ctx.transform(0.95, 0.025, -0.032, 0.94, 0, 0);
    }
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 24 * S;
    ctx.drawImage(form, -form.width / 2, -form.height / 2);
    ctx.restore();

    if (shaded) {
      const shade = ctx.createLinearGradient(0, 0, out.width, out.height);
      [[0, 0.28], [0.55, 0.03], [1, 0.22]].forEach(([pos, alpha]) => shade.addColorStop(pos, `rgba(15, 23, 42, ${alpha})`));
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, out.width, out.height);
    }
    return out;
  }

  /** Cevap anahtarından rastgele öğrenci cevapları üretir (doğru, yanlış, boş ve istenirse çift işaret). */
  function generateSimulatedAnswers(answerKey, { accuracy = 0.78, blankRate = 0.08, doubleMarkCount = 1, optionCount = 5 } = {}) {
    const randomIndex = (n) => Math.floor(Math.random() * n);
    const doubles = new Set();
    while (doubles.size < Math.min(doubleMarkCount, Math.floor(answerKey.length / 4))) doubles.add(randomIndex(answerKey.length));

    const visualAnswers = answerKey.map((correct, i) => {
      const wrongs = OPTIONS.slice(0, optionCount).filter((o) => o !== correct);
      if (doubles.has(i)) return [correct, wrongs[0]];
      const r = Math.random();
      if (r < accuracy) return correct;
      return r < accuracy + blankRate ? '-' : wrongs[randomIndex(wrongs.length)];
    });
    return { visualAnswers, expectedLabels: visualAnswers.map((a) => (Array.isArray(a) ? 'CIFT' : a)) };
  }

  return { renderOpticalForm, generateSimulatedAnswers };
})();
