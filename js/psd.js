/* ==========================================================================
   psd.js — 讀 Photoshop 的 .psd / .psb（自己寫的，不靠外部套件，離線也能用）

   讀得到：每個圖層的像素、名稱（含中文）、顯示／隱藏、不透明度、
           混合模式、剪裁遮色片、圖層蒙版。
   資料夾（群組）會攤平成一般圖層；資料夾隱藏的話，裡面的層也跟著隱藏。
   沒有圖層的 PSD（只存合併影像）就讀那張合併影像當成一層。

   讀不到：16／32 位元、CMYK／Lab 色彩、文字和智慧型物件的「可編輯性」
           （它們存在 PSD 裡的點陣圖照樣讀得到，只是變成一般像素）、
           圖層樣式（陰影、外框…）。

   用法：const r = await PSD.read(arrayBuffer)
         r = { w, h, layers: [{ nm, v, o, blend, clip, x, y, lw, lh, rgba, mask }]（底層在前）,
               skipped: 認不得的混合模式數 }
   ========================================================================== */

const PSD = {
  /* Photoshop 的混合模式代碼 → 這個編輯器的混合模式（canvas 支援的那些）。其他的一律退回「正常」。 */
  BLEND: { 'norm': 'normal', 'pass': 'normal', 'mul ': 'multiply', 'idiv': 'color-burn', 'dark': 'darken',
    'scrn': 'screen', 'div ': 'color-dodge', 'lddg': 'lighter', 'lite': 'lighten', 'over': 'overlay',
    'sLit': 'soft-light', 'hLit': 'hard-light', 'diff': 'difference',
    'hue ': 'hue', 'sat ': 'saturation', 'colr': 'color', 'lum ': 'luminosity' },
  /* PSB 裡這幾種附加資訊的長度是 8 bytes，其他照樣 4 bytes */
  LONG_KEYS: ['LMsk', 'Lr16', 'Lr32', 'Layr', 'Mt16', 'Mt32', 'Mtrn', 'Alph', 'FMsk', 'lnk2', 'FEid', 'FXid', 'PxSD'],

  async read(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    let p = 0;
    const U8 = () => u8[p++];
    const U16 = () => { const v = dv.getUint16(p); p += 2; return v; };
    const I16 = () => { const v = dv.getInt16(p); p += 2; return v; };
    const U32 = () => { const v = dv.getUint32(p); p += 4; return v; };
    const I32 = () => { const v = dv.getInt32(p); p += 4; return v; };
    const U64 = () => { const hi = U32(), lo = U32(); return hi * 4294967296 + lo; };
    const STR = n => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(u8[p++]); return s; };

    if (STR(4) !== '8BPS') throw new Error('這不是 PSD 檔');
    const ver = U16();
    if (ver !== 1 && ver !== 2) throw new Error('PSD 版本認不得');
    const big = ver === 2;
    const LEN = () => (big ? U64() : U32());
    p += 6;
    const nCh = U16(), h = U32(), w = U32(), depth = U16(), mode = U16();
    if (depth !== 8) throw new Error(`只支援 8 位元的 PSD（這個是 ${depth} 位元）。請在 Photoshop 用「影像 → 模式 → 8 位元/色版」轉過再存`);
    if (mode !== 3 && mode !== 1) throw new Error('只支援 RGB 或灰階的 PSD。請在 Photoshop 用「影像 → 模式 → RGB 色彩」轉過再存');
    const gray = mode === 1;

    { const n = U32(); p += n; }          // 色彩模式資料
    { const n = U32(); p += n; }          // 影像資源

    const lmLen = LEN(), lmEnd = p + lmLen;
    const layers = [];
    let skipped = 0;
    if (lmLen > 0) {
      const liLen = LEN(), liEnd = p + liLen;
      if (liLen > 0) {
        const count = Math.abs(I16());
        const recs = [];
        for (let i = 0; i < count; i++) {
          const r = { top: I32(), left: I32(), bottom: I32(), right: I32(), ch: [] };
          const nc = U16();
          for (let c = 0; c < nc; c++) r.ch.push({ id: I16(), len: LEN() });
          if (STR(4) !== '8BIM') throw new Error('PSD 圖層資料壞掉了');
          r.blendKey = STR(4);
          r.o = U8() / 255;
          r.clip = U8() === 1;
          const flags = U8();
          r.v = !(flags & 2);
          p++;                                   // filler
          const exLen = U32(), exEnd = p + exLen;
          /* 圖層蒙版 */
          const mLen = U32(), mEnd = p + mLen;
          if (mLen >= 18) {
            r.m = { top: I32(), left: I32(), bottom: I32(), right: I32(), def: U8(), flags: U8() };
          }
          p = mEnd;
          { const n = U32(); p += n; }                            // 混合範圍
          const nl = U8(); r.nm = STR(nl);       // 舊式名稱（Pascal 字串，補到 4 的倍數）
          p += (4 - ((nl + 1) % 4)) % 4;
          r.nm = PSD.latin(r.nm);
          /* 附加資訊：只讀 Unicode 名稱和「這是不是資料夾」 */
          while (p + 12 <= exEnd) {
            const sig = STR(4);
            if (sig !== '8BIM' && sig !== '8B64') break;
            const key = STR(4);
            const len = big && PSD.LONG_KEYS.includes(key) ? U64() : U32();
            const st = p;
            if (key === 'luni') {
              const n = U32(); let s = '';
              for (let k = 0; k < n; k++) s += String.fromCharCode(U16());
              r.nm = s.replace(/\0+$/, '');
            } else if (key === 'lsct' || key === 'lsdk') {
              r.sect = U32();
            } else if (key === 'iOpa') {
              /* 「填滿不透明度」：這裡沒有分開的填滿，直接乘進圖層不透明度。
                 沒有圖層樣式的時候兩個效果一樣（例如發光層填滿 18%）。 */
              r.o *= U8() / 255;
            }
            p = st + len;
          }
          p = exEnd;
          recs.push(r);
        }

        /* 每層的色版資料，照圖層順序一層一層接著放 */
        for (const r of recs) {
          const lw = r.right - r.left, lh = r.bottom - r.top;
          r.lw = lw; r.lh = lh;
          r.planes = {};
          for (const c of r.ch) {
            const st = p;
            let cw = lw, chh = lh;
            if (c.id === -2 && r.m) { cw = r.m.right - r.m.left; chh = r.m.bottom - r.m.top; }
            if (c.id < -2 || cw <= 0 || chh <= 0 || (c.id === -2 && !r.m)) { p = st + c.len; continue; }
            const comp = U16();
            r.planes[c.id] = await PSD.plane(u8, p, st + c.len, comp, cw, chh, big);
            p = st + c.len;
          }
        }

        /* 組成圖層。資料夾在 PSD 裡是「結尾標記（3）… 子層 … 資料夾本身（1/2）」，
           底層在前，所以先遇到結尾標記。資料夾本身不變成圖層。 */
        const stack = [];
        for (const r of recs) {
          if (r.sect === 3) { stack.push(layers.length); continue; }
          if (r.sect === 1 || r.sect === 2) {
            const from = stack.length ? stack.pop() : 0;
            if (!r.v) for (let k = from; k < layers.length; k++) layers[k].v = false;
            continue;
          }
          if (r.lw <= 0 || r.lh <= 0) {          // 空圖層（例如剛新增還沒畫）
            layers.push({ nm: r.nm || '圖層', v: r.v, o: r.o, blend: PSD.blendOf(r), clip: r.clip, x: 0, y: 0, lw: 0, lh: 0, rgba: null, mask: null });
            continue;
          }
          const n = r.lw * r.lh, rgba = new Uint8ClampedArray(n * 4);
          const R = r.planes[0], G = gray ? R : r.planes[1], B = gray ? R : r.planes[2], A = r.planes[-1];
          for (let i = 0, j = 0; i < n; i++, j += 4) {
            rgba[j] = R ? R[i] : 0; rgba[j + 1] = G ? G[i] : 0; rgba[j + 2] = B ? B[i] : 0;
            rgba[j + 3] = A ? A[i] : 255;
          }
          const bm = PSD.blendOf(r);
          if (bm === null) skipped++;
          let mask = null;
          if (r.m && r.planes[-2] && !(r.m.flags & 2)) {
            mask = { x: r.m.left, y: r.m.top, w: r.m.right - r.m.left, h: r.m.bottom - r.m.top, def: r.m.def, data: r.planes[-2] };
          }
          layers.push({ nm: r.nm || '圖層', v: r.v, o: r.o, blend: bm || 'normal', clip: r.clip,
            x: r.left, y: r.top, lw: r.lw, lh: r.lh, rgba, mask });
        }
      }
    }

    /* 沒有圖層：讀最後那張合併影像 */
    if (!layers.length) {
      p = lmEnd;
      const comp = U16();
      const n = w * h, planes = [];
      if (comp === 1) {
        /* RLE：先是「所有色版所有列」的長度表，後面才接資料 */
        const cnt = [];
        for (let i = 0; i < nCh * h; i++) cnt.push(big ? U32() : U16());
        for (let c = 0; c < nCh; c++) {
          const out = new Uint8Array(n);
          for (let y = 0; y < h; y++) {
            const len = cnt[c * h + y];
            PSD.unpack(u8, p, p + len, out, y * w, w);
            p += len;
          }
          planes.push(out);
        }
      } else if (comp === 0) {
        for (let c = 0; c < nCh; c++) { planes.push(u8.subarray(p, p + n)); p += n; }
      } else throw new Error('這個 PSD 的合併影像是壓縮格式，讀不了');
      const rgba = new Uint8ClampedArray(n * 4);
      const R = planes[0], G = gray ? R : planes[1], B = gray ? R : planes[2];
      const A = planes[gray ? 1 : 3];
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        rgba[j] = R[i]; rgba[j + 1] = G[i]; rgba[j + 2] = B[i]; rgba[j + 3] = A ? A[i] : 255;
      }
      layers.push({ nm: '背景', v: true, o: 1, blend: 'normal', clip: false, x: 0, y: 0, lw: w, lh: h, rgba, mask: null });
    }
    return { w, h, layers, skipped };
  },

  blendOf(r) { return PSD.BLEND[r.blendKey] || null; },

  /* 舊式名稱是系統編碼；看起來是純 ASCII 才用，不然留給 luni 蓋掉 */
  latin(s) { return /^[\x20-\x7e]*$/.test(s) ? s : ''; },

  /* 解一個色版：0＝沒壓縮、1＝RLE（PackBits）、2＝zip、3＝zip＋逐列差值 */
  async plane(u8, p, end, comp, w, h, big) {
    const n = w * h;
    if (comp === 0) return u8.slice(p, p + n);
    if (comp === 1) {
      const out = new Uint8Array(n);
      const cs = big ? 4 : 2;
      let q = p + h * cs;
      for (let y = 0; y < h; y++) {
        const o = p + y * cs;
        const len = big ? ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0 : (u8[o] << 8) | u8[o + 1];
        PSD.unpack(u8, q, q + len, out, y * w, w);
        q += len;
      }
      return out;
    }
    if (comp === 2 || comp === 3) {
      if (typeof DecompressionStream === 'undefined') throw new Error('這個瀏覽器解不開 zip 壓縮的 PSD，請換新一點的瀏覽器');
      const ds = new Blob([u8.subarray(p, end)]).stream().pipeThrough(new DecompressionStream('deflate'));
      const out = new Uint8Array(await new Response(ds).arrayBuffer()).slice(0, n);
      if (comp === 3) for (let y = 0; y < h; y++) for (let x = 1; x < w; x++) out[y * w + x] = (out[y * w + x] + out[y * w + x - 1]) & 255;
      return out;
    }
    throw new Error('PSD 的壓縮方式認不得');
  },

  /* PackBits：n < 128 → 接下來 n+1 個照抄；n > 128 → 下一個重複 257-n 次；128 跳過 */
  unpack(u8, p, end, out, o, max) {
    const stop = o + max;
    while (p < end && o < stop) {
      let n = u8[p++];
      if (n < 128) { n++; while (n-- && o < stop) out[o++] = u8[p++]; }
      else if (n > 128) { n = 257 - n; const v = u8[p++]; while (n-- && o < stop) out[o++] = v; }
    }
  },

  /* PSD 圖層（位置任意、可能超出畫布）→ 這個編輯器的圖層（跟畫布一樣大） */
  toPixEd(L, W, H) {
    const P = PixEd.mkLayer(W, H, L.nm.slice(0, 40) || '圖層');
    P.v = L.v; P.o = L.o; P.blend = L.blend; P.clip = L.clip;
    const d = P.px.data;
    for (let y = 0; y < L.lh; y++) {
      const dy = y + L.y; if (dy < 0 || dy >= H) continue;
      for (let x = 0; x < L.lw; x++) {
        const dx = x + L.x; if (dx < 0 || dx >= W) continue;
        const s = (y * L.lw + x) * 4, t = (dy * W + dx) * 4;
        d[t] = L.rgba[s]; d[t + 1] = L.rgba[s + 1]; d[t + 2] = L.rgba[s + 2]; d[t + 3] = L.rgba[s + 3];
      }
    }
    if (L.mask) {
      const m = L.mask, M = new Uint8ClampedArray(W * H).fill(m.def);
      for (let y = 0; y < m.h; y++) {
        const dy = y + m.y; if (dy < 0 || dy >= H) continue;
        for (let x = 0; x < m.w; x++) {
          const dx = x + m.x; if (dx < 0 || dx >= W) continue;
          M[dy * W + dx] = m.data[y * m.w + x];
        }
      }
      P.mask = M;
    }
    return P;
  },

  /* ==========================================================================
     寫 PSD：這個編輯器的圖層 → Photoshop 打得開的 .psd（8 位元 RGB）
     保留：圖層名稱（中文用 luni）、顯示／隱藏、不透明度、混合模式、剪裁、蒙版。
     每層只存「有畫到的範圍」，色版用 RLE 壓縮；最後附一張合併影像給不讀圖層的軟體看。
     layers：底層在前（跟編輯器的順序一樣）；flat：合併好的 canvas。
     ========================================================================== */
  get BLEND_OUT() { const o = {}; for (const k in PSD.BLEND) if (k !== 'pass') o[PSD.BLEND[k]] = k; return o; },

  write(layers, W, H, flat) {
    const parts = [];                     // 一段一段的 Uint8Array，最後接起來
    let size = 0;
    const put = a => { parts.push(a); size += a.length; };
    const u8 = n => put(Uint8Array.of(n & 255));
    const u16 = n => put(Uint8Array.of((n >> 8) & 255, n & 255));
    const u32 = n => put(Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255));
    const str = s => put(Uint8Array.from(s, c => c.charCodeAt(0)));
    /* 一個 Uint8Array 的大端序小工具（長度要先算好才能寫的那幾段用） */
    const be = (n, k) => { const a = new Uint8Array(k); for (let i = k - 1; i >= 0; i--) { a[i] = n & 255; n = Math.floor(n / 256); } return a; };
    const cat = arr => { let n = 0; for (const a of arr) n += a.length; const o = new Uint8Array(n); let p = 0; for (const a of arr) { o.set(a, p); p += a.length; } return o; };

    /* PackBits 壓一列 */
    const pack = (src, o, n) => {
      const out = []; let i = 0;
      while (i < n) {
        let j = i + 1;
        while (j < n && j - i < 128 && src[o + j] === src[o + i]) j++;
        if (j - i >= 3) { out.push(257 - (j - i), src[o + i]); i = j; continue; }
        j = i;
        while (j < n && j - i < 128 && !(j + 2 < n && src[o + j] === src[o + j + 1] && src[o + j] === src[o + j + 2])) j++;
        out.push(j - i - 1); for (let k = i; k < j; k++) out.push(src[o + k]);
        i = j;
      }
      return out;
    };
    /* 一個色版（w×h 的平面）→ [壓縮方式 2B][每列長度表][資料] */
    const rleChannel = (plane, w, h) => {
      if (!w || !h) return Uint8Array.of(0, 0);
      const rows = []; let total = 0;
      for (let y = 0; y < h; y++) { const r = pack(plane, y * w, w); rows.push(r); total += r.length; }
      const out = new Uint8Array(2 + h * 2 + total); out[1] = 1;
      let p = 2;
      for (const r of rows) { out[p++] = (r.length >> 8) & 255; out[p++] = r.length & 255; }
      for (const r of rows) { out.set(r, p); p += r.length; }
      return out;
    };

    /* ---- 每層：找出有畫到的範圍、拆成色版 ---- */
    const recs = layers.map(L => {
      const d = L.px.data;
      let x0 = W, y0 = H, x1 = -1, y1 = -1;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (d[(y * W + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      const empty = x1 < 0;
      if (empty) { x0 = y0 = 0; x1 = y1 = -1; }
      const w = x1 - x0 + 1, h = y1 - y0 + 1, n = Math.max(0, w * h);
      const R = new Uint8Array(n), G = new Uint8Array(n), B = new Uint8Array(n), A = new Uint8Array(n);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const s = ((y + y0) * W + x + x0) * 4, t = y * w + x;
        R[t] = d[s]; G[t] = d[s + 1]; B[t] = d[s + 2]; A[t] = d[s + 3];
      }
      const ch = [[-1, rleChannel(A, w, h)], [0, rleChannel(R, w, h)], [1, rleChannel(G, w, h)], [2, rleChannel(B, w, h)]];
      if (L.mask) ch.push([-2, rleChannel(L.mask, W, H)]);      // 蒙版存整張畫布大小
      return { L, top: y0, left: x0, bottom: y0 + Math.max(0, h), right: x0 + Math.max(0, w), ch };
    });

    /* ---- 圖層記錄 ---- */
    const recBytes = recs.map(r => {
      const L = r.L, a = [];
      a.push(be(r.top, 4), be(r.left, 4), be(r.bottom, 4), be(r.right, 4), be(r.ch.length, 2));
      for (const [id, data] of r.ch) a.push(be(id & 0xffff, 2), be(data.length, 4));
      a.push(Uint8Array.from('8BIM' + (PSD.BLEND_OUT[L.blend] || 'norm'), c => c.charCodeAt(0)));
      a.push(Uint8Array.of(Math.round((L.o == null ? 1 : L.o) * 255), L.clip ? 1 : 0, L.v === false ? 2 : 0, 0));
      /* 額外資料：蒙版、混合範圍、名稱、Unicode 名稱 */
      const ex = [];
      ex.push(L.mask ? cat([be(20, 4), be(0, 4), be(0, 4), be(H, 4), be(W, 4), Uint8Array.of(255, 0, 0, 0)]) : be(0, 4));
      ex.push(be(0, 4));
      const nm = String(L.nm || '圖層');
      const ascii = Array.from(nm).map(c => (c.charCodeAt(0) < 128 ? c : '_')).join('').slice(0, 255);
      const pn = new Uint8Array(Math.ceil((ascii.length + 1) / 4) * 4); pn[0] = ascii.length;
      for (let i = 0; i < ascii.length; i++) pn[i + 1] = ascii.charCodeAt(i);
      ex.push(pn);
      const uni = new Uint8Array(4 + nm.length * 2); uni.set(be(nm.length, 4), 0);
      for (let i = 0; i < nm.length; i++) { uni[4 + i * 2] = nm.charCodeAt(i) >> 8; uni[5 + i * 2] = nm.charCodeAt(i) & 255; }
      const uniPad = uni.length % 2 ? cat([uni, Uint8Array.of(0)]) : uni;
      ex.push(Uint8Array.from('8BIMluni', c => c.charCodeAt(0)), be(uniPad.length, 4), uniPad);
      const exb = cat(ex);
      a.push(be(exb.length, 4), exb);
      return cat(a);
    });
    const chanBytes = cat(recs.flatMap(r => r.ch.map(c => c[1])));
    let layerInfo = cat([be((-recs.length) & 0xffff, 2), ...recBytes, chanBytes]);
    if (layerInfo.length % 4) layerInfo = cat([layerInfo, new Uint8Array(4 - (layerInfo.length % 4))]);
    const lmInfo = cat([be(layerInfo.length, 4), layerInfo, be(0, 4)]);   // 最後的 0 = 沒有全域蒙版

    /* ---- 檔頭 ---- */
    str('8BPS'); u16(1); put(new Uint8Array(6)); u16(4); u32(H); u32(W); u16(8); u16(3);
    u32(0);                 // 色彩模式資料
    u32(0);                 // 影像資源
    u32(lmInfo.length); put(lmInfo);

    /* ---- 合併影像（RLE：先放全部色版的列長度表，再放資料） ---- */
    const fd = flat.getContext('2d').getImageData(0, 0, W, H).data;
    const planes = [0, 1, 2, 3].map(c => { const p = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) p[i] = fd[i * 4 + c]; return p; });
    const rows = planes.map(pl => { const rs = []; for (let y = 0; y < H; y++) rs.push(pack(pl, y * W, W)); return rs; });
    u16(1);
    for (const rs of rows) for (const r of rs) u16(r.length);
    for (const rs of rows) for (const r of rs) put(Uint8Array.from(r));

    return cat(parts);
  },
};
