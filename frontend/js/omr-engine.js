/**
 * Optik İşaret Okuma (OMR) Görüntü İşleme Motoru
 * ----------------------------------------------
 *   1. Gri tonlama
 *   2. Gaussian bulanıklaştırma (5x5, gürültü giderme)
 *   3. Uyarlamalı eşikleme (yerel ortalamaya göre; gölgeye dayanıklı)
 *   4. 4 köşe referans karesinin bulunması + perspektif düzeltme (3x3 homografi)
 *   5. Dairesel maskeyle baloncuk doluluk ölçümü (doğru / yanlış / boş / çift işaret)
 * Tamamı tarayıcıda, ek kütüphane olmadan çalışır.
 */
const OMREngine = (() => {
  const OPTIONS = ['A', 'B', 'C', 'D', 'E'];
  // Düzeltilmiş formun ölçüsü; bütün koordinatlar bu uzaydadır
  const CANON_W = 760;
  const CANON_H = 960;

  // 4 köşe referans karesinin merkezleri (FormGenerator ile aynı)
  const [LEFT, RIGHT, TOP, BOTTOM] = [0.0592 * CANON_W, 0.9421 * CANON_W, 0.0469 * CANON_H, 0.9542 * CANON_H];
  const CANON_FIDUCIALS = {
    tl: { x: LEFT, y: TOP },
    tr: { x: RIGHT, y: TOP },
    br: { x: RIGHT, y: BOTTOM },
    bl: { x: LEFT, y: BOTTOM },
  };

  // Soru sayısına göre form düzeni. x(c, o): c. sütundaki o. şıkkın yeri, radius(s): satır aralığına göre yarıçap
  const between = (min, max, v) => Math.min(max, Math.max(min, Math.floor(v)));
  const LAYOUTS = [
    { max: 10, columns: 1, x: (c, o) => [0.2672, 0.4041, 0.5409, 0.6777, 0.8146][o] * CANON_W, radius: () => 19, startY: 0.2932 * CANON_H, step: 0.0657 * CANON_H },
    { max: 25, columns: 1, x: (c, o) => [0.28, 0.41, 0.54, 0.67, 0.80][o] * CANON_W, radius: (s) => between(9, 14, s * 0.36) },
    { max: 50, columns: 2, x: (c, o) => 132 + c * 324 + o * 44, radius: (s) => between(8, 12, s * 0.35) },
    { max: 100, columns: 4, x: (c, o) => 86 + c * 164 + o * 25, radius: (s) => between(7, 9.5, s * 0.34) },
    // Baloncuklar küçük olduğu için 2 kat çözünürlükte okunur
    { max: 200, columns: 5, x: (c, o) => 82 + c * 132 + o * 20, radius: () => 6.4, startY: 228, endY: 882, scale: 2 },
  ];

  function getLayoutGeometry(numQuestions) {
    const { columns, x, radius, startY = 236, endY = 875, step, scale = 1 } = LAYOUTS.find((l) => numQuestions <= l.max);
    const rowsPerCol = Math.ceil(numQuestions / columns);
    const stepY = step ?? (endY - startY) / Math.max(1, rowsPerCol - 1);
    const r = radius(stepY);
    const bubbles = Array.from({ length: numQuestions }, (_, q) => {
      const cy = startY + (q % rowsPerCol) * stepY;
      const c = Math.floor(q / rowsPerCol);
      return { cy, radius: r, options: OPTIONS.map((opt, o) => ({ opt, cx: x(c, o), cy, r })) };
    });
    return { columns, rowsPerCol, scale, bubbles };
  }

  // ==================== ADIM 1: GRİ TONLAMA ====================
  function toGrayscale(rgba, w, h) {
    const gray = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
    }
    return gray;
  }

  // ==================== ADIM 2: GAUSSIAN BLUR ====================
  // Tek yönde [1, 4, 6, 4, 1] / 16 süzgeci; step: komşu pikselin dizideki uzaklığı
  function blurPass(src, w, h, step) {
    const out = new Uint8Array(w * h);
    const last = step === 1 ? w - 1 : h - 1;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const pos = step === 1 ? x : y;
        const start = i - pos * step;
        const m2 = pos < 2 ? start : i - 2 * step;
        const m1 = pos < 1 ? start : i - step;
        const p1 = pos + 1 > last ? start + last * step : i + step;
        const p2 = pos + 2 > last ? start + last * step : i + 2 * step;
        out[i] = (src[m2] + (src[m1] << 2) + src[i] * 6 + (src[p1] << 2) + src[p2]) >> 4;
      }
    }
    return out;
  }
  const gaussianBlur5x5 = (gray, w, h) => blurPass(blurPass(gray, w, h, 1), w, h, w);

  // ==================== ADIM 3: UYARLAMALI EŞİKLEME ====================
  // Integral görüntü: herhangi bir dikdörtgenin toplamı sabit sürede bulunur
  function integralImage(values, w, h) {
    const stride = w + 1;
    const integral = new Int32Array(stride * (h + 1));
    for (let y = 1; y <= h; y++) {
      let rowSum = 0;
      for (let x = 1; x <= w; x++) {
        rowSum += values[(y - 1) * w + x - 1];
        integral[y * stride + x] = integral[(y - 1) * stride + x] + rowSum;
      }
    }
    return (x1, y1, x2, y2) =>
      integral[(y2 + 1) * stride + x2 + 1] - integral[y1 * stride + x2 + 1] - integral[(y2 + 1) * stride + x1] + integral[y1 * stride + x1];
  }

  // Çevresinden belirgin koyu olan piksel (mürekkep) 255, kağıt 0 olur
  function adaptiveThresholdInv(gray, w, h, blockRadius, C) {
    const sum = integralImage(gray, w, h);
    const bin = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - blockRadius);
      const y2 = Math.min(h - 1, y + blockRadius);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - blockRadius);
        const x2 = Math.min(w - 1, x + blockRadius);
        const mean = sum(x1, y1, x2, y2) / ((x2 - x1 + 1) * (y2 - y1 + 1));
        bin[y * w + x] = gray[y * w + x] < mean - C ? 255 : 0;
      }
    }
    return bin;
  }

  // ==================== ADIM 4: 4 KÖŞE TESPİTİ VE PERSPEKTİF ====================
  function detectFiducialCorners(bin, w, h) {
    const boxSize = Math.max(12, Math.round(Math.min(w, h) * 0.044));
    const half = Math.floor(boxSize / 2);
    const sum = integralImage(bin, w, h);

    // Bölgedeki en dolu kareyi bulur, sonra ağırlık merkezine oturtur
    function findCorner(xMin, xMax, yMin, yMax) {
      let best = { fill: -1 };
      for (let y = Math.max(half, yMin); y <= Math.min(h - half - 1, yMax); y += 2) {
        for (let x = Math.max(half, xMin); x <= Math.min(w - half - 1, xMax); x += 2) {
          const fill = sum(x - half, y - half, x + half - 1, y + half - 1) / 255 / (boxSize * boxSize);
          if (fill > best.fill) best = { fill, x, y };
        }
      }
      if (best.fill < 0.55) return null;

      let sx = 0, sy = 0, count = 0;
      const r = Math.round(half * 1.15);
      for (let y = Math.max(0, best.y - r); y <= Math.min(h - 1, best.y + r); y++) {
        for (let x = Math.max(0, best.x - r); x <= Math.min(w - 1, best.x + r); x++) {
          if (bin[y * w + x]) { sx += x; sy += y; count++; }
        }
      }
      return { x: sx / count, y: sy / count };
    }

    const qx = Math.round(w * 0.24);
    const qy = Math.round(h * 0.22);
    const corners = [ // sol üst, sağ üst, sağ alt, sol alt
      findCorner(0, qx, 0, qy),
      findCorner(w - qx, w - 1, 0, qy),
      findCorner(w - qx, w - 1, h - qy, h - 1),
      findCorner(0, qx, h - qy, h - 1),
    ];
    return corners.every(Boolean) ? corners : null;
  }

  // dst(x, y) -> src(u, v) dönüşümünü 4 nokta çiftinden çözer (Gauss-Jordan, kısmi pivotlama)
  function computeHomography(dstPts, srcPts) {
    const n = 8;
    const M = dstPts.flatMap(({ x, y }, i) => {
      const { x: u, y: v } = srcPts[i];
      return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
    });
    for (let col = 0; col < n; col++) {
      let maxRow = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) maxRow = r;
      [M[col], M[maxRow]] = [M[maxRow], M[col]];
      const pivot = M[col][col] || 1e-12;
      for (let c = col; c <= n; c++) M[col][c] /= pivot;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const factor = M[r][col];
        for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
      }
    }
    return [...M.map((row) => row[n]), 1];
  }

  // Kaynağı düzleştirir; ara pikseller komşu 4 pikselden hesaplanır (bilineer), dışarıda kalan yer beyazdır
  function warpPerspective({ data: src, width: srcW, height: srcH }, H, dstW, dstH) {
    const out = new Uint8ClampedArray(dstW * dstH * 4).fill(255);
    for (let y = 0; y < dstH; y++) {
      for (let x = 0; x < dstW; x++) {
        const denom = H[6] * x + H[7] * y + H[8];
        const sx = (H[0] * x + H[1] * y + H[2]) / denom;
        const sy = (H[3] * x + H[4] * y + H[5]) / denom;
        const ix = Math.floor(sx);
        const iy = Math.floor(sy);
        if (ix < 0 || ix >= srcW - 1 || iy < 0 || iy >= srcH - 1) continue;
        const fx = sx - ix;
        const fy = sy - iy;
        const d = (y * dstW + x) * 4;
        const s = (iy * srcW + ix) * 4;
        const below = s + srcW * 4;
        for (let c = 0; c < 3; c++) {
          out[d + c] = src[s + c] * ((1 - fx) * (1 - fy)) + src[s + 4 + c] * (fx * (1 - fy))
            + src[below + c] * ((1 - fx) * fy) + src[below + 4 + c] * (fx * fy);
        }
      }
    }
    return new ImageData(out, dstW, dstH);
  }

  // ==================== ADIM 5: BALONCUK DOLULUĞU ====================
  function bubbleFill(bin, w, h, cx, cy, r) {
    let dark = 0, total = 0;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
        total++;
        if (bin[y * w + x]) dark++;
      }
    }
    return total ? dark / total : 0;
  }

  // Çerçeve rengi: mor çift işaret, yeşil doğru, kırmızı yanlış, turuncu öğrencinin kaçırdığı doğru şık
  function bubbleFrame(isMarked, isDouble, isCorrect, hasKey) {
    if (isMarked && isDouble) return ['#9333ea', 3];
    if (isMarked && hasKey) return [isCorrect ? '#16a34a' : '#dc2626', 3.2];
    if (isMarked) return ['#0284c7', 3];
    return isCorrect ? ['#f59e0b', 2.6] : ['rgba(34, 197, 94, 0.35)', 1.4];
  }

  // ==================== YARDIMCILAR ====================
  function makeCanvas(w, h, source) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (source) ctx.drawImage(source, 0, 0, w, h);
    return { canvas, ctx };
  }

  function grayToCanvas(gray, w, h) {
    const { canvas, ctx } = makeCanvas(w, h);
    const img = ctx.createImageData(w, h);
    gray.forEach((v, i) => img.data.set([v, v, v, 255], i * 4));
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  function strokeSquare(ctx, { x, y }, half, color, lineWidth) {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.strokeRect(x - half, y - half, half * 2, half * 2);
  }

  // ==================== FORM OKUMA ====================
  function scanImage(source, { numQuestions = 10, answerKey = [], fillThreshold = 0.34 } = {}) {
    const t0 = performance.now();
    const layout = getLayoutGeometry(numQuestions);
    const S = layout.scale;
    const [CW, CH] = [CANON_W * S, CANON_H * S];
    const timeoutMs = S > 1 ? 10000 : 2500;

    // Büyük fotoğraf küçültülür (en çok 1000 px, yoğun formda 2000 px)
    const rawW = source.videoWidth || source.naturalWidth || source.width;
    const rawH = source.videoHeight || source.naturalHeight || source.height;
    if (!rawW || !rawH) throw new Error('Geçersiz veya boş görüntü.');
    const shrink = Math.min(1, (1000 * S) / Math.max(rawW, rawH));
    const w = Math.max(200, Math.round(rawW * shrink));
    const h = Math.max(200, Math.round(rawH * shrink));

    const original = makeCanvas(w, h, source);
    const pixels = original.ctx.getImageData(0, 0, w, h);
    const blurred = gaussianBlur5x5(toGrayscale(pixels.data, w, h), w, h);
    const corners = detectFiducialCorners(adaptiveThresholdInv(blurred, w, h, Math.max(15, Math.round(Math.min(w, h) * 0.03)), 15), w, h);
    if (performance.now() - t0 > timeoutMs) throw new Error(`Optik işleme ${timeoutMs} ms zaman aşımına uğradı.`);

    // Köşeler bulunduysa kağıt düzleştirilir, bulunamadıysa görüntü olduğu gibi okunur
    const warped = makeCanvas(CW, CH, corners ? null : original.canvas);
    if (corners) {
      const target = Object.values(CANON_FIDUCIALS).map(({ x, y }) => ({ x: x * S, y: y * S }));
      warped.ctx.putImageData(warpPerspective(pixels, computeHomography(target, corners), CW, CH), 0, 0);

      const { ctx } = original;
      ctx.strokeStyle = '#06b6d4';
      ctx.lineWidth = 3;
      ctx.beginPath();
      corners.forEach(({ x, y }) => ctx.lineTo(x, y));
      ctx.closePath();
      ctx.stroke();
      corners.forEach((pt) => strokeSquare(ctx, pt, 16, '#22c55e', 3));
    }

    const bin = adaptiveThresholdInv(gaussianBlur5x5(toGrayscale(warped.ctx.getImageData(0, 0, CW, CH).data, CW, CH), CW, CH), CW, CH, 23 * S, 18);
    const { canvas: resultCanvas, ctx } = makeCanvas(CW, CH, warped.canvas);
    ctx.scale(S, S); // Çizimler 760x960 koordinatlarıyla yapılır
    Object.values(CANON_FIDUCIALS).forEach((pt) => strokeSquare(ctx, pt, 18, '#06b6d4', 3));

    const answers = [];
    const fillRatios = [];
    layout.bubbles.forEach(({ options }, q) => {
      const ratios = options.map((b) => bubbleFill(bin, CW, CH, b.cx * S, b.cy * S, Math.max(4, b.r * 0.78) * S));
      // Boş baloncuğun üzerindeki harf de koyu görünür; satırdaki en düşük iki değer "boş" sayılır
      const [low1, low2] = [...ratios].sort((a, b) => a - b);
      const isMarked = ratios.map((r) => r >= fillThreshold && r - (low1 + low2) / 2 >= 0.16);
      const marked = options.filter((_, o) => isMarked[o]);
      const answer = marked.length > 1 ? 'CIFT' : marked[0]?.opt || '-';
      answers.push(answer);
      fillRatios.push(Number((marked.length === 1 ? ratios[isMarked.indexOf(true)] : Math.max(...ratios)).toFixed(2)));

      options.forEach((b, o) => {
        const frame = bubbleFrame(isMarked[o], answer === 'CIFT', b.opt === answerKey[q], !!answerKey[q]);
        strokeSquare(ctx, { x: b.cx, y: b.cy }, b.r + (S > 1 ? 1.5 : 3), ...frame);
      });
    });

    // Alt özet bandı
    const durationMs = Math.max(18, Math.round(performance.now() - t0));
    const bubbleCount = numQuestions * OPTIONS.length;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.fillRect(42, CANON_H - 42, CANON_W - 84, 30);
    ctx.fillStyle = '#e0f2fe';
    ctx.font = 'bold 13px Segoe UI, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${bubbleCount} Baloncuk Analiz Edildi | Perspektif: ${corners ? '4 Köşe Hizalandı' : 'Doğrudan'} | ${durationMs} ms`, CANON_W / 2, CANON_H - 22);

    return {
      answers,
      fillRatios,
      durationMs,
      bubbleCount,
      perspectiveApplied: !!corners,
      stages: {
        original: original.canvas,
        gray: grayToCanvas(blurred, w, h),
        threshold: grayToCanvas(bin, CW, CH),
        warped: warped.canvas,
        result: resultCanvas,
      },
    };
  }

  return { OPTIONS, CANON_W, CANON_H, CANON_FIDUCIALS, getLayoutGeometry, scanImage };
})();
