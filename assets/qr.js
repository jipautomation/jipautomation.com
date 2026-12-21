/* TinyQR: a self-contained QR code encoder. Byte mode, error correction level M,
   versions 1 to 40, automatic mask choice per the QR specification's penalty rules.
   No dependencies, no build step. Exposes window.TinyQR = { encode, toSvg }.

     TinyQR.encode("text")        -> { size, modules }  (modules[y][x] === true is dark)
     TinyQR.toSvg("text", quiet)  -> an <svg> markup string with a white quiet zone

   The structure follows the QR specification (ISO/IEC 18004). Only the parts needed
   here are implemented; the result is verified in tests by decoding it back. */
(function (global) {
  "use strict";
  const ECL_M = { ordinal: 1, formatBits: 0 };
  const PENALTY_N1 = 3, PENALTY_N2 = 3, PENALTY_N3 = 40, PENALTY_N4 = 10;
  // Index: version (0 unused). Level M only.
  const ECC_CODEWORDS_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
  const NUM_ERROR_CORRECTION_BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

  function getBit(x, i) { return ((x >>> i) & 1) !== 0; }
  function numRawDataModules(ver) {
    let r = (16 * ver + 128) * ver + 64;
    if (ver >= 2) { const n = Math.floor(ver / 7) + 2; r -= (25 * n - 10) * n - 55; if (ver >= 7) r -= 36; }
    return r;
  }
  function numDataCodewords(ver) { return Math.floor(numRawDataModules(ver) / 8) - ECC_CODEWORDS_PER_BLOCK[ver] * NUM_ERROR_CORRECTION_BLOCKS[ver]; }

  // GF(256) with the QR polynomial 0x11D
  function gfMul(x, y) { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; }
  function rsDivisor(degree) {
    const result = []; for (let i = 0; i < degree - 1; i++) result.push(0); result.push(1);
    let root = 1;
    for (let i = 0; i < degree; i++) { for (let j = 0; j < result.length; j++) { result[j] = gfMul(result[j], root); if (j + 1 < result.length) result[j] ^= result[j + 1]; } root = gfMul(root, 2); }
    return result;
  }
  function rsRemainder(data, divisor) {
    const result = divisor.map(() => 0);
    for (const b of data) { const factor = b ^ result.shift(); result.push(0); divisor.forEach((coef, i) => { result[i] ^= gfMul(coef, factor); }); }
    return result;
  }

  function utf8Bytes(str) { return Array.from(new TextEncoder().encode(str)); }

  function encode(text) {
    const bytes = utf8Bytes(text);
    // smallest version that fits: mode (4) + count (8 or 16) + 8*len bits
    let version = -1;
    for (let v = 1; v <= 40; v++) { const cc = v <= 9 ? 8 : 16; if (numDataCodewords(v) * 8 >= 4 + cc + 8 * bytes.length) { version = v; break; } }
    if (version < 0) throw new Error("TinyQR: text too long");
    const ccbits = version <= 9 ? 8 : 16, capacity = numDataCodewords(version) * 8;
    const bits = [];
    const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    push(4, 4); push(bytes.length, ccbits); bytes.forEach(b => push(b, 8));
    push(0, Math.min(4, capacity - bits.length));
    push(0, (8 - bits.length % 8) % 8);
    for (let pad = 0xEC; bits.length < capacity; pad ^= 0xEC ^ 0x11) push(pad, 8);
    const data = []; bits.forEach((b, i) => { data[i >>> 3] = (data[i >>> 3] | 0) | (b << (7 - (i & 7))); });

    const size = version * 4 + 17;
    const modules = [], isFunction = [];
    for (let y = 0; y < size; y++) { modules.push(new Array(size).fill(false)); isFunction.push(new Array(size).fill(false)); }
    const set = (x, y, dark) => { modules[y][x] = dark; isFunction[y][x] = true; };

    // function patterns
    function alignmentPositions() {
      if (version === 1) return [];
      const n = Math.floor(version / 7) + 2;
      const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (n * 2 - 2)) * 2;
      const res = [6]; for (let pos = size - 7; res.length < n; pos -= step) res.splice(1, 0, pos); return res;
    }
    function drawFinder(x, y) { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)), xx = x + dx, yy = y + dy; if (xx >= 0 && xx < size && yy >= 0 && yy < size) set(xx, yy, d !== 2 && d !== 4); } }
    function drawAlignment(x, y) { for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }
    function drawFormatBits(mask) {
      const d = ECL_M.formatBits << 3 | mask; let rem = d;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const b = (d << 10 | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) set(8, i, getBit(b, i));
      set(8, 7, getBit(b, 6)); set(8, 8, getBit(b, 7)); set(7, 8, getBit(b, 8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, getBit(b, i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, getBit(b, i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, getBit(b, i));
      set(8, size - 8, true);
    }
    function drawVersion() {
      if (version < 7) return;
      let rem = version; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      const b = version << 12 | rem;
      for (let i = 0; i < 18; i++) { const bit = getBit(b, i), a = size - 11 + i % 3, c = Math.floor(i / 3); set(a, c, bit); set(c, a, bit); }
    }
    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    drawFinder(3, 3); drawFinder(size - 4, 3); drawFinder(3, size - 4);
    const ap = alignmentPositions(), na = ap.length;
    for (let i = 0; i < na; i++) for (let j = 0; j < na; j++) { if (!((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0))) drawAlignment(ap[i], ap[j]); }
    drawFormatBits(0); drawVersion();

    // error correction: split into blocks, interleave
    const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[version], blockEcc = ECC_CODEWORDS_PER_BLOCK[version];
    const rawCodewords = Math.floor(numRawDataModules(version) / 8);
    const numShort = numBlocks - rawCodewords % numBlocks, shortLen = Math.floor(rawCodewords / numBlocks);
    const blocks = [], divisor = rsDivisor(blockEcc);
    for (let i = 0, k = 0; i < numBlocks; i++) {
      const dat = data.slice(k, k + shortLen - blockEcc + (i < numShort ? 0 : 1)); k += dat.length;
      const ecc = rsRemainder(dat, divisor);
      if (i < numShort) dat.push(0);
      blocks.push(dat.concat(ecc));
    }
    const all = [];
    for (let i = 0; i < blocks[0].length; i++) blocks.forEach((blk, j) => { if (i !== shortLen - blockEcc || j >= numShort) all.push(blk[i]); });

    // place codewords in the zigzag
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
        const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vert : vert;
        if (!isFunction[y][x] && i < all.length * 8) { modules[y][x] = getBit(all[i >>> 3], 7 - (i & 7)); i++; }
      }
    }

    // mask selection by penalty score
    function applyMask(mask) {
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        let inv;
        switch (mask) {
          case 0: inv = (x + y) % 2 === 0; break; case 1: inv = y % 2 === 0; break; case 2: inv = x % 3 === 0; break; case 3: inv = (x + y) % 3 === 0; break;
          case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break; case 5: inv = x * y % 2 + x * y % 3 === 0; break;
          case 6: inv = (x * y % 2 + x * y % 3) % 2 === 0; break; default: inv = ((x + y) % 2 + x * y % 3) % 2 === 0;
        }
        if (!isFunction[y][x] && inv) modules[y][x] = !modules[y][x];
      }
    }
    function finderPenaltyCount(h) { const n = h[1]; const core = n > 0 && h[2] === n && h[3] === n * 3 && h[4] === n && h[5] === n; return (core && h[0] >= n * 4 && h[6] >= n ? 1 : 0) + (core && h[6] >= n * 4 && h[0] >= n ? 1 : 0); }
    function finderAdd(len, h) { if (h[0] === 0) len += size; h.pop(); h.unshift(len); }
    function finderTerminate(color, len, h) { if (color) { finderAdd(len, h); len = 0; } len += size; finderAdd(len, h); return finderPenaltyCount(h); }
    function penalty() {
      let result = 0;
      for (let y = 0; y < size; y++) { let color = false, run = 0; const h = [0, 0, 0, 0, 0, 0, 0];
        for (let x = 0; x < size; x++) { if (modules[y][x] === color) { run++; if (run === 5) result += PENALTY_N1; else if (run > 5) result++; } else { finderAdd(run, h); if (!color) result += finderPenaltyCount(h) * PENALTY_N3; color = modules[y][x]; run = 1; } }
        result += finderTerminate(color, run, h) * PENALTY_N3; }
      for (let x = 0; x < size; x++) { let color = false, run = 0; const h = [0, 0, 0, 0, 0, 0, 0];
        for (let y = 0; y < size; y++) { if (modules[y][x] === color) { run++; if (run === 5) result += PENALTY_N1; else if (run > 5) result++; } else { finderAdd(run, h); if (!color) result += finderPenaltyCount(h) * PENALTY_N3; color = modules[y][x]; run = 1; } }
        result += finderTerminate(color, run, h) * PENALTY_N3; }
      for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) { const c = modules[y][x]; if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) result += PENALTY_N2; }
      let dark = 0; modules.forEach(row => row.forEach(c => { if (c) dark++; }));
      const total = size * size, k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
      return result + k * PENALTY_N4;
    }
    let best = 0, bestScore = Infinity;
    for (let m = 0; m < 8; m++) { applyMask(m); drawFormatBits(m); const s = penalty(); if (s < bestScore) { bestScore = s; best = m; } applyMask(m); }
    applyMask(best); drawFormatBits(best);
    return { version, size, modules, mask: best };
  }

  function toSvg(text, quiet) {
    const q = quiet == null ? 4 : quiet, qr = encode(text), n = qr.size + q * 2;
    let d = "";
    for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.modules[y][x]) d += "M" + (x + q) + " " + (y + q) + "h1v1h-1z";
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n + " " + n + '" shape-rendering="crispEdges" role="img" aria-label="QR code">'
      + '<rect width="' + n + '" height="' + n + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }

  global.TinyQR = { encode, toSvg };
})(typeof window !== "undefined" ? window : globalThis);
