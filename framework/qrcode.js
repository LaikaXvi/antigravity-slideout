/**
 * Minimal, zero-dependency ISO/IEC 18004 QR Code generator (Byte mode, EC Level L/M, Versions 1..20).
 * Used by Antigravity Slide-Out to share the active connected node with Android clients & other sidebars.
 */
(function (global) {
  "use strict";

  // GF(256) tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  }

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(deg) {
    let poly = [1];
    for (let i = 0; i < deg; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const buf = new Uint8Array(data.length + ecLen);
    buf.set(data, 0);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef !== 0) {
        for (let j = 1; j < gen.length; j++) {
          buf[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return buf.slice(data.length);
  }

  // EC Level L block specs for Versions 1..20: [totalDataCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
  // Using EC Level L maximizes data capacity and keeps QR density low & easy for phone cameras to scan.
  const VERSION_SPECS_L = [
    null,
    [19, 7, 1, 19, 0, 0],       // V1  (21x21)
    [34, 10, 1, 34, 0, 0],      // V2  (25x25)
    [55, 15, 1, 55, 0, 0],      // V3  (29x29)
    [80, 20, 1, 80, 0, 0],      // V4  (33x33)
    [108, 26, 1, 108, 0, 0],    // V5  (37x37)
    [136, 18, 2, 68, 0, 0],     // V6  (41x41)
    [156, 20, 2, 78, 0, 0],     // V7  (45x45)
    [194, 24, 2, 97, 0, 0],     // V8  (49x49)
    [232, 30, 2, 116, 0, 0],    // V9  (53x53)
    [274, 18, 2, 68, 2, 69],    // V10 (57x57)
    [324, 20, 4, 81, 0, 0],     // V11 (61x61)
    [370, 24, 2, 92, 2, 93],    // V12 (65x65)
    [428, 26, 4, 107, 0, 0],    // V13 (69x69)
    [461, 30, 3, 115, 1, 116],  // V14 (73x73)
    [523, 22, 5, 87, 1, 88],    // V15 (77x77)
    [589, 24, 5, 98, 1, 99],    // V16 (81x81)
    [647, 28, 1, 107, 5, 108],  // V17 (85x85)
    [721, 30, 5, 120, 1, 121],  // V18 (89x89)
    [795, 28, 3, 113, 4, 114],  // V19 (93x93)
    [861, 28, 3, 107, 5, 108],  // V20 (97x97)
  ];

  // Alignment pattern center coordinates for Versions 2..20
  const ALIGN_POS = [
    [],
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70],
    [6, 26, 50, 74],
    [6, 30, 54, 78],
    [6, 30, 56, 82],
    [6, 30, 58, 86],
    [6, 34, 62, 90],
  ];

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str);
    }
    const s = unescape(encodeURIComponent(str));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v < VERSION_SPECS_L.length; v++) {
      const totalData = VERSION_SPECS_L[v][0];
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= totalData * 8) return v;
    }
    throw new Error("QR payload too long (max ~858 bytes)");
  }

  function buildCodewords(bytes, version) {
    const [totalData, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = VERSION_SPECS_L[version];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    // Byte mode indicator = 0100
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    // Terminator (up to 4 zero bits)
    const maxBits = totalData * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    // Align to byte boundary
    while (bits.length % 8 !== 0) bits.push(0);

    const data = new Uint8Array(totalData);
    let idx = 0;
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      data[idx++] = b;
    }
    const padBytes = [0xec, 0x11];
    let p = 0;
    while (idx < totalData) {
      data[idx++] = padBytes[p++ & 1];
    }

    // Split into RS blocks and interleave
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let i = 0; i < g1Blocks; i++) {
      const blk = data.slice(offset, offset + g1Data);
      offset += g1Data;
      dataBlocks.push(blk);
      ecBlocks.push(rsEncode(blk, ecPerBlock));
    }
    for (let i = 0; i < g2Blocks; i++) {
      const blk = data.slice(offset, offset + g2Data);
      offset += g2Data;
      dataBlocks.push(blk);
      ecBlocks.push(rsEncode(blk, ecPerBlock));
    }

    const out = [];
    const maxDataLen = Math.max(g1Data, g2Data);
    for (let col = 0; col < maxDataLen; col++) {
      for (let b = 0; b < dataBlocks.length; b++) {
        if (col < dataBlocks[b].length) out.push(dataBlocks[b][col]);
      }
    }
    for (let col = 0; col < ecPerBlock; col++) {
      for (let b = 0; b < ecBlocks.length; b++) {
        out.push(ecBlocks[b][col]);
      }
    }
    return new Uint8Array(out);
  }

  function bchFormatBits(ecBits, mask) {
    const data = (ecBits << 3) | mask;
    let rem = data << 10;
    for (let i = 4; i >= 0; i--) {
      if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function bchVersionBits(version) {
    let rem = version << 12;
    for (let i = 5; i >= 0; i--) {
      if (rem & (1 << (i + 12))) rem ^= 0x1f25 << i;
    }
    return (version << 12) | rem;
  }

  function maskFn(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return ((r >> 1) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function createBaseMatrix(version) {
    const size = version * 4 + 17;
    const mod = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, v) => {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        mod[r][c] = v ? 1 : 0;
        isFunc[r][c] = 1;
      }
    };

    // Finder patterns + separators
    const drawFinder = (tr, tc) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = tr + dr;
          const c = tc + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark =
            inBox &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, dark);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Alignment patterns
    const pos = ALIGN_POS[version] || [];
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        const cr = pos[i];
        const cc = pos[j];
        if (isFunc[cr][cc]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(cr + dr, cc + dc, dark);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
      if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
    }

    // Reserve format info areas + dark module
    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        isFunc[8][i] = 1;
        isFunc[i][8] = 1;
      }
    }
    for (let i = 0; i < 8; i++) {
      isFunc[8][size - 1 - i] = 1;
      isFunc[size - 1 - i][8] = 1;
    }
    setFunc(size - 8, 8, true);

    // Version info for Version >= 7
    if (version >= 7) {
      const vBits = bchVersionBits(version);
      for (let i = 0; i < 18; i++) {
        const bit = (vBits >>> i) & 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    return { size, mod, isFunc };
  }

  function applyFormat(mod, size, mask) {
    // EC Level L format indicator = 01
    const bits = bchFormatBits(0b01, mask);
    for (let i = 0; i <= 5; i++) mod[8][i] = (bits >>> (14 - i)) & 1;
    mod[8][7] = (bits >>> 8) & 1;
    mod[8][8] = (bits >>> 7) & 1;
    mod[7][8] = (bits >>> 6) & 1;
    for (let i = 0; i <= 5; i++) mod[5 - i][8] = (bits >>> (5 - i)) & 1;

    for (let i = 0; i < 8; i++) mod[8][size - 1 - i] = (bits >>> i) & 1;
    for (let i = 0; i < 7; i++) mod[size - 1 - i][8] = (bits >>> (14 - i)) & 1;
  }

  function placeData(mod, isFunc, size, codewords) {
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (isFunc[r][c]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          mod[r][c] = bit;
        }
      }
      upward = !upward;
    }
  }

  function computePenalty(mod, size) {
    let penalty = 0;
    // Rule 1: adjacent same-color modules in rows & cols
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (mod[r][c] === mod[r][c - 1]) {
          run++;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else {
          run = 1;
        }
      }
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (mod[r][c] === mod[r - 1][c]) {
          run++;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else {
          run = 1;
        }
      }
    }
    // Rule 2: 2x2 blocks
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mod[r][c];
        if (v === mod[r][c + 1] && v === mod[r + 1][c] && v === mod[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }
    // Rule 4: dark/light balance
    let dark = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) dark += mod[r][c];
    }
    const pct = (dark * 100) / (size * size);
    penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return penalty;
  }

  function encode(text) {
    const bytes = toUtf8Bytes(String(text || ""));
    const version = pickVersion(bytes.length);
    const codewords = buildCodewords(bytes, version);
    const base = createBaseMatrix(version);
    placeData(base.mod, base.isFunc, base.size, codewords);

    let bestMod = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const candidate = base.mod.map((row) => row.slice());
      for (let r = 0; r < base.size; r++) {
        for (let c = 0; c < base.size; c++) {
          if (!base.isFunc[r][c] && maskFn(mask, r, c)) {
            candidate[r][c] ^= 1;
          }
        }
      }
      applyFormat(candidate, base.size, mask);
      const score = computePenalty(candidate, base.size);
      if (score < bestScore) {
        bestScore = score;
        bestMod = candidate;
      }
    }
    return { size: base.size, version, modules: bestMod };
  }

  function renderToCanvas(canvas, text, sizePx = 220, quietZone = 3) {
    const qr = encode(text);
    const totalMods = qr.size + quietZone * 2;
    const scale = Math.max(2, Math.floor(sizePx / totalMods));
    const dim = totalMods * scale;
    canvas.width = dim;
    canvas.height = dim;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = "#000000";
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          ctx.fillRect((c + quietZone) * scale, (r + quietZone) * scale, scale, scale);
        }
      }
    }
    return qr;
  }

  global.AntigravityQR = { encode, renderToCanvas };
})(typeof window !== "undefined" ? window : globalThis);
