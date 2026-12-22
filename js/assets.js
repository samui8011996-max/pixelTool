/* ==========================================================================
   25_pxassets — 畫圖工具的「素材」：匯入（內建模板／自己的圖）、匯出作品
   按畫圖工具上面那排的「素材」打開。

   匯入：素材放成一個新圖層、擺在畫布正中間，然後自動框起來、切到選取工具——
         從框框裡面拖就能搬到想要的位置（用的是編輯器本來就有的「搬動選取內容」）。
         一律 1:1 貼上，不縮放；比畫布大的圖不收（像素圖縮放會糊、會變形）。
   內建：PX_TEMPLATES，每筆標 kinds，只列跟這張畫布（host 給的 doc.assets）對得上、
         而且放得進畫布的。之後畫好新的模板，在這裡加一行就好。
   自己的：選圖片檔匯入；匯入過的記在這台裝置（PX_MINE_KEY，最多 PX_MINE_MAX 張），下次直接挑。
   匯出：所有圖層壓平成 PNG。電腦直接下載；手機跳系統分享選單（選「儲存影像」就進相簿），
         不支援分享的瀏覽器退回下載。可選原尺寸（能再匯入回來）或放大（像素不糊，給人看的）。
   ========================================================================== */

const PX_TEMPLATES = [];   // 獨立版沒有遊戲的內建素材
/* key 故意不用 cabin_ 開頭：那是存檔前綴，會被開場畫面當成一個角色，清檔時也會被清掉 */
const PX_MINE_KEY = 'pxassets_mine';
const PX_MINE_MAX = 12;
const PX_EXPORT_MAX = 512;       // 放大匯出時，長邊不超過這個（取整數倍）

const PxAssets = {
  _imgs: {},

  load(src) {
    if (this._imgs[src]) return this._imgs[src];
    return (this._imgs[src] = new Promise((ok, bad) => {
      const im = new Image();
      im.onload = () => ok(im);
      im.onerror = () => bad(new Error('讀不到圖'));
      im.src = src;
    }));
  },
  mine() {
    try { return JSON.parse(localStorage.getItem(PX_MINE_KEY) || '[]'); } catch (e) { return []; }
  },
  saveMine(list) {
    try { localStorage.setItem(PX_MINE_KEY, JSON.stringify(list.slice(0, PX_MINE_MAX))); }
    catch (e) { toast('這台裝置存不下更多素材了'); }
  },
  fits(x) { const d = PixEd.doc; return !!d && x.w <= d.w && x.h <= d.h; },

  /* ---------- 面板（畫在編輯器裡面，蓋在畫布上） ---------- */
  open() {
    const d = PixEd.doc; if (!d) return;
    Promise.all(PX_TEMPLATES.filter(t => (t.kinds || []).includes(d.assets))
      .map(t => this.load(t.src).then(im => ({ t, w: im.naturalWidth, h: im.naturalHeight })).catch(() => null)))
      .then(list => {
        if (PixEd.doc !== d) return;
        const builtin = list.filter(Boolean).filter(x => this.fits(x));
        const mine = this.mine().filter(x => this.fits(x));
        const thumb = (src, w, h) => {
          const k = Math.max(1, Math.floor(40 / Math.max(w, h)));   // 縮圖一律整數倍，像素不糊
          return `<img src="${src}" alt="" style="width:${w * k}px;height:${h * k}px;image-rendering:pixelated">`;
        };
        const row = (src, nm, w, h, act, del) => `<div class="row">
            <div class="e" style="width:48px;display:flex;justify-content:center">${thumb(src, w, h)}</div>
            <div class="info"><div class="n">${nm}</div><div class="d">${w}×${h}</div></div>
            ${del || ''}<button class="btn sm" onclick="${act}">放上去</button></div>`;
        const bRows = builtin.map(x => row(x.t.src, x.t.nm, x.w, x.h, `PxAssets.useBuiltin('${x.t.k}')`)).join('');
        const mRows = mine.map((m, i) => row(m.src, m.nm, m.w, m.h, `PxAssets.useMine(${i})`,
          `<button class="btn ghost sm" onclick="PxAssets.delMine(${i})">拿掉</button>`)).join('');
        const touch = matchMedia('(pointer:coarse)').matches;
        this.show(`
          <div class="sheethead"><h3>素材</h3><button class="close" onclick="PxAssets.hide()">✕</button></div>
          <p class="small">放上去會變成新的一層、擺在正中間，而且已經框起來了：從框框裡面拖就能搬位置。</p>
          ${bRows ? `<b class="small">內建素材</b>${bRows}<div class="hr"></div>` : ''}
          ${this.libHTML()}
          <div class="hr"></div>
          <div class="row"><b class="small" style="flex:1">自己的圖</b>
            <button class="btn sm gold" onclick="document.getElementById('pxAssetFile').click()">匯入圖片</button></div>
          <p class="small" style="margin:0 0 4px">像素圖原尺寸貼上，不會縮放；最大 ${d.w}×${d.h}（這張畫布的大小）。</p>
          ${mRows}
          <input type="file" id="pxAssetFile" accept="image/png,image/gif,image/webp" style="display:none" onchange="PxAssets.pickFile(this)">
          <div class="hr"></div>
          <b class="small">匯出作品</b>
          <p class="small" style="margin:0 0 6px">${touch ? '會跳出分享選單，選「儲存影像」就存進相簿。' : '存成 PNG 圖檔。'}</p>
          <div style="display:flex;gap:6px">
            <button class="btn sm" style="flex:1" onclick="PxAssets.exportArt(1)">原尺寸 ${d.w}×${d.h}</button>
            <button class="btn sm" style="flex:1" onclick="PxAssets.exportArt(0)">放大存（${this.bigScale()} 倍）</button>
          </div>
          <button class="btn sm" style="width:100%;margin-top:6px" onclick="PxAssets.exportPsd()">存成 PSD（保留圖層，可用 Photoshop 開）</button>`);
      });
  },
  show(html) {
    const host = document.getElementById('pixed'); if (!host) return;
    let el = document.getElementById('pxAssets');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pxAssets'; el.className = 'pxassets';
      el.addEventListener('click', e => { if (e.target === el) this.hide(); });
    }
    if (el.parentNode !== host) host.appendChild(el);     // 編輯器每次重畫會清掉內容，要重新掛上去
    el.innerHTML = `<div class="sheet">${html}</div>`;
    el.classList.add('on');
  },
  hide() { const el = document.getElementById('pxAssets'); if (el) el.classList.remove('on'); },

  /* ---------- 家具庫（furniture/，從房間 PSD 拆出來的牆、地板、視窗框、家具…） ----------
     分類一排按鈕、下面一格一格的縮圖（整數倍放大），點一下就放到畫布正中間。
     比畫布大的灰掉、點了會說放不下。 */
  libCat: '家具',
  libQ: '',
  lib() { return window.FURNITURE || []; },
  libHTML() {
    const L = this.lib(); if (!L.length) return '';
    const cats = [...new Set(L.map(x => x.cat))];
    return `<div class="row" style="border:none;padding-bottom:2px"><b class="small" style="flex:1">素材庫（${L.length} 件，含 CabinFun）</b>
        <input type="search" class="pxlibq" placeholder="搜尋" value="${this.libQ}" oninput="PxAssets.libQ=this.value;PxAssets.libGrid()"></div>
      <div class="pxlibtabs">${cats.map(c => `<button class="btn sm ${c === this.libCat ? '' : 'ghost'}" onclick="PxAssets.libPick('${c}')">${c}</button>`).join('')}</div>
      <div class="pxlibgrid" id="pxLibGrid">${this.libItems()}</div>`;
  },
  libItems() {
    const d = PixEd.doc, q = this.libQ.trim().toLowerCase();
    const list = this.lib().map((x, i) => [x, i]).filter(([x]) =>
      q ? (x.nm + x.cat + x.rooms.join(' ')).toLowerCase().includes(q) : x.cat === this.libCat);
    if (!list.length) return '<div class="empty-note">找不到</div>';
    return list.map(([x, i]) => {
      const k = Math.max(1, Math.min(4, Math.floor(64 / Math.max(x.w, x.h))));
      const big = x.w * k > 64 || x.h * k > 64;
      const fit = d && x.w <= d.w && x.h <= d.h;
      return `<button class="pxlibit${fit ? '' : ' nofit'}" onclick="PxAssets.useLib(${i})" title="${x.nm}（${x.w}×${x.h}）">
        <span><img src="${encodeURI('furniture/' + x.src)}" loading="lazy" alt=""
          style="${big ? 'max-width:64px;max-height:64px' : `width:${x.w * k}px;height:${x.h * k}px`}"></span>
        <u>${x.nm}</u></button>`;
    }).join('');
  },
  libPick(c) { this.libCat = c; this.libQ = ''; this.open(); },
  libGrid() { const g = document.getElementById('pxLibGrid'); if (g) g.innerHTML = this.libItems(); },
  useLib(i) {
    const x = this.lib()[i]; if (!x) return;
    this.load(encodeURI('furniture/' + x.src)).then(im => this.place(im, x.nm)).catch(() => toast('素材讀不到，檢查一下網路'));
  },

  /* ---------- 匯入 ---------- */
  useBuiltin(k) {
    const t = PX_TEMPLATES.find(x => x.k === k); if (!t) return;
    this.load(t.src).then(im => this.place(im, t.nm)).catch(() => toast('素材讀不到'));
  },
  useMine(i) {
    const m = this.mine().filter(x => this.fits(x))[i]; if (!m) return;
    this.load(m.src).then(im => this.place(im, m.nm)).catch(() => toast('素材讀不到'));
  },
  delMine(i) {
    const m = this.mine().filter(x => this.fits(x))[i]; if (!m) return;
    this.saveMine(this.mine().filter(x => x.src !== m.src));
    this.open();
  },
  pickFile(input) {
    const f = input.files && input.files[0];
    input.value = '';
    const d = PixEd.doc;
    if (!f || !d) return;
    const rd = new FileReader();
    rd.onload = () => {
      const im = new Image();
      im.onload = () => {
        const w = im.naturalWidth, h = im.naturalHeight;
        if (w > d.w || h > d.h) { toast(`圖太大了（${w}×${h}），這張畫布最大 ${d.w}×${d.h}`); return; }
        /* 用 canvas 重畫一次存成 PNG：格式統一，GIF 動畫也只留第一楨 */
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        cv.getContext('2d').drawImage(im, 0, 0);
        const png = cv.toDataURL('image/png');
        const nm = (f.name || '我的圖').replace(/\.[^.]+$/, '').slice(0, 16);
        const list = this.mine().filter(x => x.src !== png);
        list.unshift({ nm, src: png, w, h });
        this.saveMine(list);
        this.place(im, nm);
      };
      im.onerror = () => toast('這個檔案讀不出圖片');
      im.src = rd.result;
    };
    rd.readAsDataURL(f);
  },

  /* 放成新的一層、擺中間、框起來、切到選取工具 */
  place(im, nm) {
    const d = PixEd.doc; if (!d) return;
    const w = im.naturalWidth, h = im.naturalHeight;
    if (w > d.w || h > d.h) { toast(`圖太大了，這張畫布最大 ${d.w}×${d.h}`); return; }
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false;
    g.drawImage(im, 0, 0);
    const src = g.getImageData(0, 0, w, h).data;
    const x0 = Math.floor((d.w - w) / 2), y0 = Math.floor((d.h - h) / 2);
    const L = PixEd.mkLayer(d.w, d.h, nm);
    const dst = L.px.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4;
      if (!src[si + 3]) continue;
      const di = ((y0 + y) * d.w + (x0 + x)) * 4;
      dst[di] = src[si]; dst[di + 1] = src[si + 1]; dst[di + 2] = src[si + 2]; dst[di + 3] = src[si + 3];
    }
    if (!PixEd.ly().addMade(L)) return;               // 超過最多幾層，addMade 自己會跳訊息
    this.hide();
    PixEd.sel().set({ x: x0, y: y0, w, h });
    if (PixEd.tool !== 'sel') { PixEd.tool = 'sel'; PixEd.refreshTools(); }
    PixEd.draw();
    toast(`「${nm}」放在正中間了，拖框框裡面就能搬`);
  },

  /* ---------- 匯出 ---------- */
  bigScale() {
    const d = PixEd.doc; if (!d) return 1;
    return Math.max(1, Math.floor(PX_EXPORT_MAX / Math.max(d.w, d.h)));
  },
  exportArt(orig) {
    const d = PixEd.doc; if (!d) return;
    const flat = PixEd.flatten(d.list(), d.w, d.h);
    const k = orig ? 1 : this.bigScale();
    const out = document.createElement('canvas'); out.width = d.w * k; out.height = d.h * k;
    const g = out.getContext('2d');
    g.imageSmoothingEnabled = false;                   // 放大用最近鄰，像素不糊
    g.drawImage(flat, 0, 0, out.width, out.height);
    const base = String(d.nm || '作品').replace(/[\\/:*?"<>|\s]/g, '');
    const name = `${base}_${k > 1 ? k + 'x_' : ''}${Date.now().toString(36)}.png`;
    out.toBlob(b => { if (b) this.saveBlob(b, name); else toast('匯出失敗'); }, 'image/png');
  },
  /* 存成 PSD：每一層照原樣（名稱、隱藏、不透明度、混合模式、剪裁、蒙版） */
  exportPsd() {
    const d = PixEd.doc; if (!d) return;
    toast('PSD 產生中…');
    setTimeout(() => {                                  // 先讓提示畫出來，大圖要算一下
      try {
        const flat = PixEd.flatten(d.list(), d.w, d.h);
        const bytes = PSD.write(d.list(), d.w, d.h, flat);
        const base = String(d.nm || '作品').replace(/[\\/:*?"<>|\s]/g, '');
        this.saveBlob(new Blob([bytes], { type: 'image/vnd.adobe.photoshop' }), `${base}_${Date.now().toString(36)}.psd`);
      } catch (e) { console.error(e); toast('PSD 產生失敗'); }
    }, 30);
  },
  async saveBlob(blob, name) {
    const file = new File([blob], name, { type: blob.type || 'image/png' });
    const touch = matchMedia('(pointer:coarse)').matches;
    if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }   // 使用者自己關掉分享選單
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('存好了：' + name);
  },
};
