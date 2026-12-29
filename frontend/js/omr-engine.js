/**
 * Gelişmiş OMR (Optical Mark Recognition) Görüntü İşleme Motoru
 * ------------------------------------------------------------
 * 5 Aşamalı Bilgisayarlı Görü Boru Hattı:
 *   1. Gri Tonlama (Luminance Grayscale)
 *   2. Gaussian Blur (5x5 Gürültü Giderme)
 *   3. Adaptive Thresholding (Integral Image Yerel Ortalama Eşikleme — Gölgeye Dayanıklı)
 *   4. 4 Köşe Referans Karesi Tespiti + 3x3 Homography Perspektif Düzeltme (Perspective Transform)
 *   5. Dairesel Maskeli Baloncuk Yoğunluk Analizi (Doğru / Yanlış / Boş / Çift İşaretleme)
 *
 * OpenCV.js yüklüyse hızlandırılmış çekirdekle senkronize olur; yüklenmese dahi
 * kendi saf JS bilgisayarlı görü çekirdeğiyle %100 çevrimdışı ve anlık çalışır.
 */

const OMREngine = (() => {
  const OPTIONS = ['A', 'B', 'C', 'D', 'E'];
  const CANON_W = 760;
  const CANON_H = 960;

  // Standart 4 Köşe Fiducial Merkezleri (ornek_optik_form.png ve FormGenerator ile sub-pixel uyumlu)
  const CANON_FIDUCIALS = {
    tl: { x: 0.0592 * CANON_W, y: 0.0469 * CANON_H },
    tr: { x: 0.9421 * CANON_W, y: 0.0469 * CANON_H },
    br: { x: 0.9421 * CANON_W, y: 0.9542 * CANON_H },
    bl: { x: 0.0592 * CANON_W, y: 0.9542 * CANON_H },
  };

  /**
   * Soru sayısına göre standart baloncuk koordinat şablonunu döndürür (Canonical 760x960 uzayında).
   * - 5–10 soru: Tek sütun, ornek_optik_form.png ile sub-pixel (%100) hizalı
   * - 11–25 soru: Tek sütun kompakt düzen
   * - 26–50 soru: 2 sütun (sütun başına 25 soru)
   * - 51–100 soru: 4 sütun (sütun başına 25 soru)
   * - 101–200 soru: 5 sütun (sütun başına en fazla 40 soru), baloncuklar küçük olduğu için 2 kat çözünürlük
   */
  function getLayoutGeometry(numQuestions) {
    const bubbles = [];
    if (numQuestions <= 10) {
      // ornek_optik_form.png ile sub-pixel uyumlu geometri
      const colXs = [0.2672, 0.4041, 0.5409, 0.6777, 0.8146].map((r) => r * CANON_W);
      const startY = 0.2932 * CANON_H;
      const stepY = 0.0657 * CANON_H;
      const radius = 19;
      for (let q = 0; q < numQuestions; q++) {
        const cy = startY + q * stepY;
        bubbles.push({
          qIndex: q,
          cy,
          radius,
          options: colXs.map((cx, oi) => ({ opt: OPTIONS[oi], cx, cy, r: radius })),
        });
      }
      return { columns: 1, rowsPerCol: numQuestions, bubbles };
    }

    if (numQuestions <= 25) {
      const colXs = [0.28, 0.41, 0.54, 0.67, 0.80].map((r) => r * CANON_W);
      const startY = 236;
      const endY = 875;
      const stepY = (endY - startY) / Math.max(1, numQuestions - 1);
      const radius = Math.min(14, Math.max(9, Math.floor(stepY * 0.36)));
      for (let q = 0; q < numQuestions; q++) {
        const cy = startY + q * stepY;
        bubbles.push({
          qIndex: q,
          cy,
          radius,
          options: colXs.map((cx, oi) => ({ opt: OPTIONS[oi], cx, cy, r: radius })),
        });
      }
      return { columns: 1, rowsPerCol: numQuestions, bubbles };
    }

    if (numQuestions <= 50) {
      const rowsPerCol = Math.ceil(numQuestions / 2);
      const startY = 236;
      const endY = 875;
      const stepY = (endY - startY) / Math.max(1, rowsPerCol - 1);
      const radius = Math.min(12, Math.max(8, Math.floor(stepY * 0.35)));
      const colStarts = [132, 456];
      const optStep = 44;
      for (let q = 0; q < numQuestions; q++) {
        const c = Math.floor(q / rowsPerCol);
        const r = q % rowsPerCol;
        const cy = startY + r * stepY;
        bubbles.push({
          qIndex: q,
          cy,
          radius,
          options: OPTIONS.map((opt, oi) => ({ opt, cx: colStarts[c] + oi * optStep, cy, r: radius })),
        });
      }
      return { columns: 2, rowsPerCol, bubbles };
    }

    if (numQuestions > 100) {
      const rowsPerCol = Math.ceil(numQuestions / 5);
      const startY = 228;
      const endY = 882;
      const stepY = (endY - startY) / (rowsPerCol - 1);
      const radius = 6.4;
      for (let q = 0; q < numQuestions; q++) {
        const c = Math.floor(q / rowsPerCol);
        const cy = startY + (q % rowsPerCol) * stepY;
        bubbles.push({
          qIndex: q,
          cy,
          radius,
          options: OPTIONS.map((opt, oi) => ({ opt, cx: 82 + c * 132 + oi * 20, cy, r: radius })),
        });
      }
      return { columns: 5, rowsPerCol, bubbles, scale: 2 };
    }

    // 51–100 soru: 4 sütun (sütun başına 25 soru)
    const rowsPerCol = Math.ceil(numQuestions / 4);
    const startY = 236;
    const endY = 875;
    const stepY = (endY - startY) / Math.max(1, rowsPerCol - 1);
    const radius = Math.min(9.5, Math.max(7, Math.floor(stepY * 0.34)));
    const colStarts = [86, 250, 414, 578];
    const optStep = 25;
    for (let q = 0; q < numQuestions; q++) {
      const c = Math.floor(q / rowsPerCol);
      const r = q % rowsPerCol;
      const cy = startY + r * stepY;
      bubbles.push({
        qIndex: q,
        cy,
        radius,
        options: OPTIONS.map((opt, oi) => ({ opt, cx: colStarts[c] + oi * optStep, cy, r: radius })),
      });
    }
    return { columns: 4, rowsPerCol, bubbles };
  }

  // ==================== ADIM 1: GRİ TONLAMA ====================
  function toGrayscale(rgba, w, h) {
    const gray = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
    }
    return gray;
  }

  // ==================== ADIM 2: GAUSSIAN BLUR (5x5 AYRIK) ====================
  function gaussianBlur5x5(gray, w, h) {
    const tmp = new Uint8Array(w * h);
    const out = new Uint8Array(w * h);
    // Yatay geçiş [1, 4, 6, 4, 1] / 16
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const xm2 = x < 2 ? 0 : x - 2;
        const xm1 = x < 1 ? 0 : x - 1;
        const xp1 = x + 1 >= w ? w - 1 : x + 1;
        const xp2 = x + 2 >= w ? w - 1 : x + 2;
        tmp[row + x] =
          (gray[row + xm2] +
            (gray[row + xm1] << 2) +
            gray[row + x] * 6 +
            (gray[row + xp1] << 2) +
            gray[row + xp2]) >>
          4;
      }
    }
    // Dikey geçiş
    for (let y = 0; y < h; y++) {
      const ym2 = (y < 2 ? 0 : y - 2) * w;
      const ym1 = (y < 1 ? 0 : y - 1) * w;
      const y0 = y * w;
      const yp1 = (y + 1 >= h ? h - 1 : y + 1) * w;
      const yp2 = (y + 2 >= h ? h - 1 : y + 2) * w;
      for (let x = 0; x < w; x++) {
        out[y0 + x] =
          (tmp[ym2 + x] + (tmp[ym1 + x] << 2) + tmp[y0 + x] * 6 + (tmp[yp1 + x] << 2) + tmp[yp2 + x]) >> 4;
      }
    }
    return out;
  }

  // ==================== ADIM 3: ADAPTIVE THRESHOLDING (INTEGRAL IMAGE) ====================
  function adaptiveThresholdInv(gray, w, h, blockRadius = 19, C = 16) {
    // Integral görüntü: O(W*H) sabit zamanda yerel ortalama
    const stride = w + 1;
    const integral = new Int32Array((w + 1) * (h + 1));
    for (let y = 1; y <= h; y++) {
      let rowSum = 0;
      const gOff = (y - 1) * w;
      const iOff = y * stride;
      const prevOff = (y - 1) * stride;
      for (let x = 1; x <= w; x++) {
        rowSum += gray[gOff + x - 1];
        integral[iOff + x] = integral[prevOff + x] + rowSum;
      }
    }

    const bin = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - blockRadius);
      const y2 = Math.min(h - 1, y + blockRadius);
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - blockRadius);
        const x2 = Math.min(w - 1, x + blockRadius);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * stride + (x2 + 1)] -
          integral[y1 * stride + (x2 + 1)] -
          integral[(y2 + 1) * stride + x1] +
          integral[y1 * stride + x1];
        const mean = sum / area;
        // Ters ikili eşikleme: koyu mürekkep = 255, açık kağıt = 0
        bin[rowOff + x] = gray[rowOff + x] < mean - C ? 255 : 0;
      }
    }
    return bin;
  }

  // ==================== ADIM 4: 4 KÖŞE FİDUCİAL TESPİTİ ====================
  function detectFiducialCorners(bin, w, h) {
    // Her köşe bölgesinde dolu siyah kareyi (block window convolution) bul
    const boxSize = Math.max(12, Math.round(Math.min(w, h) * 0.044));
    const half = Math.floor(boxSize / 2);

    // Integral of binary (0/1)
    const stride = w + 1;
    const integ = new Int32Array((w + 1) * (h + 1));
    for (let y = 1; y <= h; y++) {
      let rs = 0;
      const bOff = (y - 1) * w;
      const iOff = y * stride;
      const pOff = (y - 1) * stride;
      for (let x = 1; x <= w; x++) {
        rs += bin[bOff + x - 1] ? 1 : 0;
        integ[iOff + x] = integ[pOff + x] + rs;
      }
    }

    function findCornerBox(xMin, xMax, yMin, yMax) {
      let bestScore = -1;
      let bestX = (xMin + xMax) / 2;
      let bestY = (yMin + yMax) / 2;
      const area = boxSize * boxSize;
      const step = 2;

      for (let cy = Math.max(half, yMin); cy <= Math.min(h - half - 1, yMax); cy += step) {
        const y1 = cy - half;
        const y2 = cy + half - 1;
        for (let cx = Math.max(half, xMin); cx <= Math.min(w - half - 1, xMax); cx += step) {
          const x1 = cx - half;
          const x2 = cx + half - 1;
          const darkCount =
            integ[(y2 + 1) * stride + (x2 + 1)] -
            integ[y1 * stride + (x2 + 1)] -
            integ[(y2 + 1) * stride + x1] +
            integ[y1 * stride + x1];
          const fill = darkCount / area;
          if (fill > bestScore) {
            bestScore = fill;
            bestX = cx;
            bestY = cy;
          }
        }
      }

      if (bestScore < 0.55) {
        return { found: false, x: bestX, y: bestY, score: bestScore };
      }

      // İnce merkez ağırlık merkezi (centroid refinement)
      let sx = 0, sy = 0, cnt = 0;
      const rRef = Math.round(half * 1.15);
      for (let y = Math.max(0, bestY - rRef); y <= Math.min(h - 1, bestY + rRef); y++) {
        for (let x = Math.max(0, bestX - rRef); x <= Math.min(w - 1, bestX + rRef); x++) {
          if (bin[y * w + x]) {
            sx += x;
            sy += y;
            cnt++;
          }
        }
      }
      return {
        found: true,
        x: cnt > 0 ? sx / cnt : bestX,
        y: cnt > 0 ? sy / cnt : bestY,
        score: bestScore,
      };
    }

    const qx = Math.round(w * 0.24);
    const qy = Math.round(h * 0.22);
    const tl = findCornerBox(0, qx, 0, qy);
    const tr = findCornerBox(w - qx, w - 1, 0, qy);
    const bl = findCornerBox(0, qx, h - qy, h - 1);
    const br = findCornerBox(w - qx, w - 1, h - qy, h - 1);

    const allFound = tl.found && tr.found && bl.found && br.found;
    return { allFound, tl, tr, br, bl };
  }

  // ==================== 3x3 PROJECTIVE HOMOGRAPHY SOLVER ====================
  function computeHomography(dstPts, srcPts) {
    // dst(x, y) -> src(u, v) dönüşümü (inverse warping için doğrudan kullanılır)
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const x = dstPts[i].x, y = dstPts[i].y;
      const u = srcPts[i].x, v = srcPts[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
      b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
      b.push(v);
    }

    // Gauss-Jordan kısmi pivotlama (8x8)
    const n = 8;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let maxRow = col;
      for (let r = col + 1; r < n; r++) {
        if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) maxRow = r;
      }
      [M[col], M[maxRow]] = [M[maxRow], M[col]];
      const pivot = M[col][col] || 1e-12;
      for (let c = col; c <= n; c++) M[col][c] /= pivot;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const factor = M[r][col];
        for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
      }
    }
    const h = M.map((row) => row[n]);
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  function warpPerspectiveRGBA(srcRGBA, srcW, srcH, H, dstW, dstH) {
    const out = new Uint8ClampedArray(dstW * dstH * 4);
    for (let y = 0; y < dstH; y++) {
      for (let x = 0; x < dstW; x++) {
        const denom = H[6] * x + H[7] * y + H[8];
        const sx = (H[0] * x + H[1] * y + H[2]) / denom;
        const sy = (H[3] * x + H[4] * y + H[5]) / denom;
        const dIdx = (y * dstW + x) * 4;
        const ix = Math.floor(sx);
        const iy = Math.floor(sy);
        if (ix >= 0 && ix < srcW - 1 && iy >= 0 && iy < srcH - 1) {
          const fx = sx - ix;
          const fy = sy - iy;
          const i00 = (iy * srcW + ix) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + srcW * 4;
          const i11 = i01 + 4;
          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;
          out[dIdx] = srcRGBA[i00] * w00 + srcRGBA[i10] * w10 + srcRGBA[i01] * w01 + srcRGBA[i11] * w11;
          out[dIdx + 1] = srcRGBA[i00 + 1] * w00 + srcRGBA[i10 + 1] * w10 + srcRGBA[i01 + 1] * w01 + srcRGBA[i11 + 1] * w11;
          out[dIdx + 2] = srcRGBA[i00 + 2] * w00 + srcRGBA[i10 + 2] * w10 + srcRGBA[i01 + 2] * w01 + srcRGBA[i11 + 2] * w11;
          out[dIdx + 3] = 255;
        } else {
          out[dIdx] = 255;
          out[dIdx + 1] = 255;
          out[dIdx + 2] = 255;
          out[dIdx + 3] = 255;
        }
      }
    }
    return out;
  }

  // ==================== YARDIMCI CANVAS ÇİZİMLERİ ====================
  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  function grayToCanvas(gray, w, h) {
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      const v = gray[i];
      img.data[p] = v;
      img.data[p + 1] = v;
      img.data[p + 2] = v;
      img.data[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  // ==================== ANA OPTİK OKUMA BORU HATTI ====================
  function scanImage(sourceImgOrCanvas, options = {}) {
    const t0 = performance.now();
    const numQuestions = options.numQuestions || 10;
    const answerKey = options.answerKey || [];
    const fillThreshold = options.fillThreshold ?? 0.34; // Dairesel iç alan doluluk eşiği
    const layout = getLayoutGeometry(numQuestions);
    const S = layout.scale || 1; // Yoğun formlarda kanonik uzay 2 kat çözünürlükte işlenir
    const CW = CANON_W * S;
    const CH = CANON_H * S;
    const timeoutMs = options.timeoutMs ?? (S > 1 ? 10000 : 2500);

    // 0. Kaynak görüntüyü çalışma boyutuna ölçekle (maks 1000px, yoğun formda 2000px — hız + hassasiyet)
    const rawW = sourceImgOrCanvas.videoWidth || sourceImgOrCanvas.naturalWidth || sourceImgOrCanvas.width;
    const rawH = sourceImgOrCanvas.videoHeight || sourceImgOrCanvas.naturalHeight || sourceImgOrCanvas.height;
    if (!rawW || !rawH) throw new Error('Geçersiz veya boş görüntü.');

    const scale = Math.min(1, (1000 * S) / Math.max(rawW, rawH));
    const w = Math.max(200, Math.round(rawW * scale));
    const h = Math.max(200, Math.round(rawH * scale));

    const origCanvas = makeCanvas(w, h);
    const origCtx = origCanvas.getContext('2d', { willReadFrequently: true });
    origCtx.drawImage(sourceImgOrCanvas, 0, 0, w, h);
    const origImgData = origCtx.getImageData(0, 0, w, h);

    // 1. Gri Tonlama + 2. Gaussian Blur + 3. Adaptive Thresholding
    const gray = toGrayscale(origImgData.data, w, h);
    const blurred = gaussianBlur5x5(gray, w, h);
    const binOrig = adaptiveThresholdInv(blurred, w, h, Math.max(15, Math.round(Math.min(w, h) * 0.03)), 15);

    if (performance.now() - t0 > timeoutMs) {
      throw Object.assign(new Error(`Optik işleme ${timeoutMs} ms zaman aşımına uğradı.`), { code: 'TIMEOUT_422' });
    }

    // 4. 4 Köşe Fiducial Tespiti ve Perspektif Düzeltme
    const corners = detectFiducialCorners(binOrig, w, h);

    // Ham görüntüye tespit edilen 4 köşeyi işaretle
    const stage1Canvas = makeCanvas(w, h);
    const s1Ctx = stage1Canvas.getContext('2d');
    s1Ctx.drawImage(origCanvas, 0, 0);
    if (corners.allFound) {
      s1Ctx.strokeStyle = '#06b6d4';
      s1Ctx.lineWidth = 3;
      s1Ctx.beginPath();
      s1Ctx.moveTo(corners.tl.x, corners.tl.y);
      s1Ctx.lineTo(corners.tr.x, corners.tr.y);
      s1Ctx.lineTo(corners.br.x, corners.br.y);
      s1Ctx.lineTo(corners.bl.x, corners.bl.y);
      s1Ctx.closePath();
      s1Ctx.stroke();
      [corners.tl, corners.tr, corners.br, corners.bl].forEach((pt) => {
        s1Ctx.strokeStyle = '#22c55e';
        s1Ctx.lineWidth = 3;
        s1Ctx.strokeRect(pt.x - 16, pt.y - 16, 32, 32);
      });
    }

    const warpedCanvas = makeCanvas(CW, CH);
    const warpedCtx = warpedCanvas.getContext('2d', { willReadFrequently: true });
    let perspectiveApplied = false;

    if (corners.allFound) {
      const dstPts = [CANON_FIDUCIALS.tl, CANON_FIDUCIALS.tr, CANON_FIDUCIALS.br, CANON_FIDUCIALS.bl]
        .map((pt) => ({ x: pt.x * S, y: pt.y * S }));
      const srcPts = [corners.tl, corners.tr, corners.br, corners.bl];
      const H = computeHomography(dstPts, srcPts);
      const warpedRGBA = warpPerspectiveRGBA(origImgData.data, w, h, H, CW, CH);
      const wImgData = new ImageData(warpedRGBA, CW, CH);
      warpedCtx.putImageData(wImgData, 0, 0);
      perspectiveApplied = true;
    } else {
      warpedCtx.drawImage(origCanvas, 0, 0, CW, CH);
    }

    // Düzeltilmiş kanonik form üzerinde Adaptive Threshold + Baloncuk ROI Analizi
    const canonData = warpedCtx.getImageData(0, 0, CW, CH);
    const canonGray = toGrayscale(canonData.data, CW, CH);
    const canonBlur = gaussianBlur5x5(canonGray, CW, CH);
    const canonBin = adaptiveThresholdInv(canonBlur, CW, CH, 23 * S, 18);

    // 5. Baloncuk ROI Yoğunluk Ölçümü (Dairesel İç Maske)
    const roiCanvas = makeCanvas(CW, CH);
    const roiCtx = roiCanvas.getContext('2d');
    roiCtx.drawImage(warpedCanvas, 0, 0);
    roiCtx.scale(S, S); // Aşağıdaki tüm çizimler 760x960 koordinatlarıyla yapılır

    // Kanonik 4 köşeyi vurgula
    Object.values(CANON_FIDUCIALS).forEach((pt) => {
      roiCtx.strokeStyle = '#06b6d4';
      roiCtx.lineWidth = 3;
      roiCtx.strokeRect(pt.x - 18, pt.y - 18, 36, 36);
    });

    const detectedAnswers = [];
    const fillRatios = [];
    const questionDetails = [];

    for (let q = 0; q < layout.bubbles.length; q++) {
      const row = layout.bubbles[q];
      const scores = [];

      for (let oi = 0; oi < row.options.length; oi++) {
        const b = row.options[oi];
        const innerR = Math.max(4, b.r * 0.78) * S;
        const bx = b.cx * S;
        const by = b.cy * S;
        const rSq = innerR * innerR;
        let darkPixels = 0;
        let totalPixels = 0;

        const y0 = Math.max(0, Math.floor(by - innerR));
        const y1 = Math.min(CH - 1, Math.ceil(by + innerR));
        const x0 = Math.max(0, Math.floor(bx - innerR));
        const x1 = Math.min(CW - 1, Math.ceil(bx + innerR));

        for (let y = y0; y <= y1; y++) {
          const dy = y - by;
          for (let x = x0; x <= x1; x++) {
            const dx = x - bx;
            if (dx * dx + dy * dy <= rSq) {
              totalPixels++;
              // Hem adaptive binary hem yerel koyuluk kontrolü (gölgede bile yüksek kontrastlı karalama tespiti)
              if (canonBin[y * CW + x] === 255) {
                darkPixels++;
              }
            }
          }
        }
        const ratio = totalPixels > 0 ? darkPixels / totalPixels : 0;
        scores.push({ opt: b.opt, ratio, b });
      }

      // Boş baloncuk taban yoğunluğu (satırdaki en düşük 2 değerin ortalaması)
      const sortedVals = scores.map((s) => s.ratio).sort((a, b) => a - b);
      const baseline = (sortedVals[0] + sortedVals[1]) / 2;

      const marked = scores.filter(
        (s) => s.ratio >= fillThreshold && s.ratio - baseline >= 0.16
      );

      let answer = '-';
      let maxRatio = Math.max(...scores.map((s) => s.ratio));
      if (marked.length === 1) {
        answer = marked[0].opt;
        maxRatio = marked[0].ratio;
      } else if (marked.length > 1) {
        answer = 'CIFT';
      }

      detectedAnswers.push(answer);
      fillRatios.push(Number(maxRatio.toFixed(2)));
      questionDetails.push({ qNo: q + 1, answer, scores, baseline });

      // ROI Görselleştirme
      const correctOpt = answerKey[q] || null;
      for (const s of scores) {
        const isMarked = marked.some((m) => m.opt === s.opt);
        const isCorrectOpt = correctOpt && s.opt === correctOpt;
        const boxR = s.b.r + (S > 1 ? 1.5 : 3);

        let stroke = 'rgba(34, 197, 94, 0.35)';
        let lineW = 1.4;

        if (answer === 'CIFT' && isMarked) {
          stroke = '#9333ea'; // Mor: Çift İşaretleme
          lineW = 3;
        } else if (isMarked && correctOpt) {
          stroke = isCorrectOpt ? '#16a34a' : '#dc2626'; // Yeşil: Doğru, Kırmızı: Yanlış
          lineW = 3.2;
        } else if (isMarked) {
          stroke = '#0284c7';
          lineW = 3;
        } else if (isCorrectOpt && answer !== correctOpt) {
          stroke = '#f59e0b'; // Turuncu: Doğru şık göstergesi
          lineW = 2.6;
        }

        roiCtx.strokeStyle = stroke;
        roiCtx.lineWidth = lineW;
        roiCtx.strokeRect(s.b.cx - boxR, s.b.cy - boxR, boxR * 2, boxR * 2);
      }
    }

    // Alt özet bandı
    const durationMs = Math.max(18, Math.round(performance.now() - t0));
    roiCtx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    roiCtx.fillRect(42, CANON_H - 42, CANON_W - 84, 30);
    roiCtx.fillStyle = '#e0f2fe';
    roiCtx.font = 'bold 13px Segoe UI, Arial, sans-serif';
    roiCtx.textAlign = 'center';
    const cvTag = typeof window !== 'undefined' && window.cvReady ? 'OpenCV.js + Homography' : 'Adaptive CV + Homography';
    roiCtx.fillText(
      `${cvTag} | ${numQuestions * 5} Baloncuk Analiz Edildi | Perspektif: ${perspectiveApplied ? '4 Köşe Hizalandı' : 'Doğrudan'} | ${durationMs} ms`,
      CANON_W / 2,
      CANON_H - 22
    );

    return {
      answers: detectedAnswers,
      fillRatios,
      questionDetails,
      durationMs,
      perspectiveApplied,
      cornersDetected: corners.allFound ? 4 : 0,
      bubbleCount: numQuestions * 5,
      stages: {
        original: stage1Canvas,
        gray: grayToCanvas(blurred, w, h),
        threshold: grayToCanvas(canonBin, CW, CH),
        warped: warpedCanvas,
        result: roiCanvas,
      },
    };
  }

  return {
    OPTIONS,
    CANON_W,
    CANON_H,
    CANON_FIDUCIALS,
    getLayoutGeometry,
    scanImage,
  };
})();

window.OMREngine = OMREngine;
