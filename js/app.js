/* ==========================================================================
   app.js — 像素畫工作室（獨立版）的外殼

   編輯器本體是小木屋的 PixEd（editor.js / paintkit.js / assets.js），
   這裡只做它需要的 host：作品集、開新畫布、存檔、doc 物件。

   存檔：IndexedDB（localStorage 只有 5MB，256×256 開幾層就爆）。
     arts  一筆一張作品 {id, nm, w, h, layers:[...], cur, ref, thumb, upd}
     圖層存 Uint8ClampedArray（不轉 PNG），讀寫最快、不會失真。
   每畫一筆 commit() → 0.6 秒後才真的寫進去（連續畫不會一直寫）；
   關掉編輯器、切到背景時立刻寫。
   ========================================================================== */

const DB_NAME = 'pixel_studio', DB_STORE = 'arts';
const MAX_SIDE = 16384;   // 只擋瀏覽器 canvas 本身的上限，其他不限制
const MAX_LAYERS = 20;
const PREF_KEY = 'pixel_studio_prefs';
/* 放在網站上的 PSD（files/ 資料夾）：作品集會多一張卡片，平板點一下就匯入。
   注意：放在這裡的檔案任何人都能下載。 */
const SITE_FILES = [
  { nm: 'Renee_sea', src: 'files/Renee_sea.psd' },
];

const PALETTE = [
  '#F5EBE8', '#E8D8D4', '#B98983', '#8C2F3F', '#40141F',
  '#000000', '#3a3550', '#6b6480', '#9a93ad', '#d8d2e0', '#ffffff',
  '#3b2a1a', '#6b4a2a', '#8b5a2b', '#b5793c', '#e8c48a', '#f3e4c0',
  '#7a2d2d', '#c0392b', '#e8734a', '#f29bb2', '#d9a441', '#f2d94e',
  '#2e4a2a', '#4a6b2a', '#7fa650', '#b6d07a', '#2e5f6b', '#6fa8bd',
  '#a8d8e8', '#3d4fa3', '#7b5ea7', '#c49be0',
];

function toast(m) {
  const t = document.getElementById('toast');
  t.textContent = m; t.style.opacity = 1;
  clearTimeout(t._t); t._t = setTimeout(() => t.style.opacity = 0, 1500);
}
function escH(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* ---------------- 偏好（只用筆畫） ---------------- */
const Prefs = {
  load() { try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch (e) { return {}; } },
  save(p) { try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch (e) {} },
};
PixEd.pencilOnly = !!Prefs.load().pencilOnly;
const pencilLabel = () => (PixEd.pencilOnly ? '✏️ 只用筆畫' : '☝️ 手指也能畫');
PixEd.savePrefs = () => {
  Prefs.save(Object.assign(Prefs.load(), { pencilOnly: PixEd.pencilOnly }));
  const b = document.querySelector('.pxtop [onclick="PixEd.extra(0)"]');   // 第一顆 extra 就是這個開關
  if (b) b.textContent = pencilLabel();
};

/* ---------------- IndexedDB ---------------- */
const DB = {
  _db: null,
  open() {
    if (this._db) return this._db;
    return (this._db = new Promise((ok, bad) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(DB_STORE, { keyPath: 'id' });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => bad(r.error);
    }));
  },
  async tx(mode, fn) {
    const db = await this.open();
    return new Promise((ok, bad) => {
      const t = db.transaction(DB_STORE, mode), st = t.objectStore(DB_STORE);
      const req = fn(st);
      t.oncomplete = () => ok(req && req.result);
      t.onerror = () => bad(t.error);
    });
  },
  all() { return this.tx('readonly', st => st.getAll()); },
  get(id) { return this.tx('readonly', st => st.get(id)); },
  put(rec) { return this.tx('readwrite', st => st.put(rec)); },
  del(id) { return this.tx('readwrite', st => st.delete(id)); },
};

/* ---------------- 圖層 <-> 存檔格式 ---------------- */
function layerOut(L) {
  return {
    nm: L.nm, v: L.v, o: L.o, clip: !!L.clip, lock: !!L.lock, blend: L.blend || 'normal',
    w: L.px.width, h: L.px.height, data: new Uint8ClampedArray(L.px.data),
    mask: L.mask ? L.mask.slice() : null,
  };
}
function layerIn(o) {
  return {
    nm: o.nm, v: o.v !== false, o: o.o == null ? 1 : o.o, clip: !!o.clip, lock: !!o.lock,
    blend: o.blend || 'normal',
    px: new ImageData(new Uint8ClampedArray(o.data), o.w, o.h),
    mask: o.mask ? o.mask.slice() : null,
  };
}
function thumbOf(layers, w, h) {
  const flat = PixEd.flatten(layers, w, h);
  const k = Math.max(1, Math.floor(192 / Math.max(w, h)));
  const cv = document.createElement('canvas'); cv.width = w * k; cv.height = h * k;
  const g = cv.getContext('2d'); g.imageSmoothingEnabled = false;
  g.drawImage(flat, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/png');
}
function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

/* ---------------- 一張作品 = 一個 doc ---------------- */
const Studio = {
  rec: null,          // 現在開著的那張（存檔格式的外殼）
  layers: null,       // 編輯中的圖層（PixEd 格式）
  cur: 0,
  refImg: null,
  _saveT: null,

  async openArt(id) {
    const rec = await DB.get(id);
    if (!rec) { toast('找不到這張'); return; }
    this.rec = rec;
    this.layers = (rec.layers || []).map(layerIn);
    if (!this.layers.length) this.layers.push(PixEd.mkLayer(rec.w, rec.h, '圖層 1'));
    this.cur = Math.min(rec.cur || 0, this.layers.length - 1);
    this.refImg = null;
    if (rec.ref) await new Promise(ok => { const im = new Image(); im.onload = () => { this.refImg = im; ok(); }; im.onerror = ok; im.src = rec.ref; });
    PixEd.open(this.doc());
  },

  doc() {
    const r = this.rec, self = this;
    return {
      key: r.id,
      nm: escH(r.nm),
      w: r.w, h: r.h,
      palette: PALETTE,
      maxLayers: MAX_LAYERS,
      mirror: true,
      ghost: () => self.refImg,
      list: () => self.layers,
      setList: a => { self.layers = a; },
      cur: () => self.cur,
      setCur: i => { self.cur = i; },
      ready: () => Promise.resolve(),
      commit: () => self.queueSave(),
      extras: () => [
        { lb: pencilLabel(), top: true, act: () => self.togglePencil() },
        { lb: '參考圖', act: () => self.pickRef() },
        ...(self.refImg ? [{ lb: '拿掉參考圖', act: () => self.clearRef() }] : []),
        { lb: '改畫布大小', act: () => self.askResize() },
        { lb: '改名', act: () => self.rename() },
      ],
      note: 'Apple Pencil 畫圖、兩指縮放移動。兩指點一下＝復原，三指點一下＝重做。',
      onClose: () => self.closeArt(),
    };
  },

  queueSave() {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => this.saveNow(), 600);
  },
  async saveNow() {
    clearTimeout(this._saveT); this._saveT = null;
    const r = this.rec; if (!r || !this.layers) return;
    r.layers = this.layers.map(layerOut);
    r.cur = this.cur;
    r.thumb = thumbOf(this.layers, r.w, r.h);
    r.upd = Date.now();
    try { await DB.put(r); }
    catch (e) { toast('存檔失敗：裝置空間可能不夠'); }
  },
  async closeArt() {
    await this.saveNow();
    this.rec = null; this.layers = null; this.refImg = null;
    Gallery.show();
  },
  reopen() { PixEd.open(this.doc()); },

  togglePencil() {
    PixEd.pencilOnly = !PixEd.pencilOnly;
    PixEd.savePrefs();
    toast(PixEd.pencilOnly ? '只用筆畫：手指單指拖＝移動畫面' : '手指也可以畫圖了');
  },
  rename() {
    const v = prompt('作品名稱', this.rec.nm);
    if (v == null) return;
    this.rec.nm = v.trim().slice(0, 30) || this.rec.nm;
    this.saveNow(); this.reopen();
  },

  /* 參考圖：淡淡墊在底下、拉滿整張畫布（要描圖用的），不會被匯出 */
  pickRef() {
    pickImage(im => {
      const cv = document.createElement('canvas');
      const k = Math.min(1, 1024 / Math.max(im.naturalWidth, im.naturalHeight));
      cv.width = Math.round(im.naturalWidth * k); cv.height = Math.round(im.naturalHeight * k);
      cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
      const url = cv.toDataURL('image/jpeg', .85);
      const im2 = new Image();
      im2.onload = () => { this.refImg = im2; this.rec.ref = url; PixEd.ghost = true; this.saveNow(); this.reopen(); toast('參考圖墊好了，工具列「墊圖」可以開關'); };
      im2.src = url;
    });
  },
  clearRef() { this.refImg = null; this.rec.ref = null; this.saveNow(); this.reopen(); },

  askResize() {
    const r = this.rec;
    Dialog.open(`
      <h3>改畫布大小</h3>
      <p class="small">現在 ${r.w}×${r.h}。變小會裁掉邊邊，變大多出來的是透明。</p>
      <div class="sizerow">
        <label>寬 <input id="rsW" type="number" min="1" max="${MAX_SIDE}" value="${r.w}" inputmode="numeric"></label>
        <span>×</span>
        <label>高 <input id="rsH" type="number" min="1" max="${MAX_SIDE}" value="${r.h}" inputmode="numeric"></label>
      </div>
      <p class="small" style="margin-bottom:6px">原本的圖要對齊哪裡：</p>
      <div class="anchors" id="rsAnchor">
        ${['tl','t','tr','l','c','r','bl','b','br'].map(a => `<button class="${a === 'c' ? 'on' : ''}" data-a="${a}" onclick="Dialog.anchor(this)"></button>`).join('')}
      </div>
      <div class="dlgacts">
        <button class="btn ghost" onclick="Dialog.close()">取消</button>
        <button class="btn" onclick="Studio.doResize()">確定</button>
      </div>`);
  },
  doResize() {
    const W = clampSide(document.getElementById('rsW').value), H = clampSide(document.getElementById('rsH').value);
    if (!W || !H) { toast(`寬高要在 1～${MAX_SIDE} 之間`); return; }
    const a = (document.querySelector('#rsAnchor .on') || {}).dataset?.a || 'c';
    const r = this.rec;
    const ox = a.includes('l') ? 0 : a.includes('r') ? W - r.w : Math.floor((W - r.w) / 2);
    const oy = a[0] === 't' ? 0 : a[0] === 'b' ? H - r.h : Math.floor((H - r.h) / 2);
    this.layers = this.layers.map(L => {
      const N = PixEd.mkLayer(W, H, L.nm);
      Object.assign(N, { v: L.v, o: L.o, clip: L.clip, lock: L.lock, blend: L.blend });
      const s = L.px.data, d = N.px.data;
      if (L.mask) N.mask = new Uint8Array(W * H).fill(255);
      for (let y = 0; y < r.h; y++) {
        const ty = y + oy; if (ty < 0 || ty >= H) continue;
        for (let x = 0; x < r.w; x++) {
          const tx = x + ox; if (tx < 0 || tx >= W) continue;
          const si = (y * r.w + x) * 4, di = (ty * W + tx) * 4;
          d[di] = s[si]; d[di + 1] = s[si + 1]; d[di + 2] = s[si + 2]; d[di + 3] = s[si + 3];
          if (L.mask) N.mask[ty * W + tx] = L.mask[y * r.w + x];
        }
      }
      return N;
    });
    r.w = W; r.h = H;
    PixEd.forget(r.id);
    PixEd.zoom = 0;
    Dialog.close();
    this.saveNow();
    PixEd.doc = null;                // 讓 open() 當成新的一張（重新算倍率）
    PixEd.open(this.doc());
  },
};

function clampSide(v) { v = Math.round(+v); return v >= 1 && v <= MAX_SIDE ? v : 0; }

function pickImage(cb) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'image/*';
  inp.onchange = () => {
    const f = inp.files && inp.files[0]; if (!f) return;
    const url = URL.createObjectURL(f);
    const im = new Image();
    im.onload = () => { cb(im, f); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    im.onerror = () => toast('這個檔案讀不出圖片');
    im.src = url;
  };
  inp.click();
}

/* ---------------- 對話框 ---------------- */
const Dialog = {
  open(html) {
    const m = document.getElementById('dlg');
    m.querySelector('.dlgbox').innerHTML = html;
    m.classList.add('on');
  },
  close() { document.getElementById('dlg').classList.remove('on'); },
  anchor(b) { b.parentNode.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); },
};

/* ---------------- 作品集 ---------------- */
const SIZES = [16, 24, 32, 48, 64, 96, 128, 256];

const Gallery = {
  arts: [],
  async show() {
    document.getElementById('gallery').style.display = '';
    try { this.arts = (await DB.all()).sort((a, b) => b.upd - a.upd); }
    catch (e) { this.arts = []; toast('這個瀏覽器不能存檔（無痕模式？）'); }
    const g = document.getElementById('grid');
    const cards = this.arts.map(a => `
      <div class="card">
        <button class="thumb" onclick="Gallery.open('${a.id}')">
          ${a.thumb ? `<img src="${a.thumb}" alt="">` : ''}
        </button>
        <div class="meta">
          <div class="nm" onclick="Gallery.open('${a.id}')">${escH(a.nm)}</div>
          <div class="sz">${a.w}×${a.h}</div>
          <button class="more" onclick="Gallery.menu('${a.id}')" aria-label="更多">⋯</button>
        </div>
      </div>`).join('');
    g.innerHTML = `
      <button class="card newcard" onclick="Gallery.askNew()"><span>＋</span><b>新畫布</b></button>
      <button class="card newcard" onclick="Gallery.fromImage()"><span>🖼</span><b>從圖片開始</b></button>
      <button class="card newcard" onclick="Gallery.fromPsd()"><span>📚</span><b>匯入 PSD</b></button>
      ${SITE_FILES.map((s, i) => `<button class="card newcard" onclick="Gallery.fromSite(${i})"><span>☁️</span><b>${escH(s.nm)}</b><span class="small">網站上的 PSD，點一下匯入</span></button>`).join('')}
      ${cards}`;
  },

  /* 匯入 PSD：保留圖層。圖層比上限多的話，最底下多出來的那幾層先合併成一層
     （照它們原本疊起來的樣子壓平，看起來不會變），上面的層照樣一層一層分開。 */
  fromPsd() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.psd,.psb,image/vnd.adobe.photoshop';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0]; if (!f) return;
      this.importPsd(await f.arrayBuffer(), f.name || 'PSD');
    };
    inp.click();
  },
  /* 網站上放好的 PSD（SITE_FILES）：平板點一下就下載下來匯入 */
  async fromSite(i) {
    const s = SITE_FILES[i]; if (!s) return;
    toast('下載中…');
    let buf;
    try {
      const res = await fetch(s.src, { cache: 'no-cache' });
      if (!res.ok) throw new Error(res.status);
      buf = await res.arrayBuffer();
    } catch (e) { toast('下載失敗，檢查一下網路'); return; }
    this.importPsd(buf, s.nm);
  },
  async importPsd(buf, fname) {
      toast('讀取 PSD 中…');
      let r;
      try { r = await PSD.read(buf); }
      catch (e) { console.error(e); Dialog.open(`<h3>讀不了這個 PSD</h3><p class="small">${escH(e.message || e)}</p>
        <div class="dlgacts"><button class="btn" onclick="Dialog.close()">好</button></div>`); return; }
      if (r.w > MAX_SIDE || r.h > MAX_SIDE) { toast(`PSD 太大了（${r.w}×${r.h}），最大 ${MAX_SIDE}`); return; }
      let layers = r.layers.map(L => PSD.toPixEd(L, r.w, r.h));
      let merged = 0;
      if (layers.length > MAX_LAYERS) {
        merged = layers.length - MAX_LAYERS + 1;
        const flat = PixEd.flatten(layers.slice(0, merged), r.w, r.h);
        const B = PixEd.mkLayer(r.w, r.h, `合併的底層（${merged} 層）`);
        B.px = flat.getContext('2d').getImageData(0, 0, r.w, r.h);
        layers = [B].concat(layers.slice(merged));
      }
      const nm = String(fname).replace(/\.[^.]+$/, '').slice(0, 30);
      await this.createNew(layers, r.w, r.h, nm);
      const notes = [`${r.layers.length} 層`];
      if (merged) notes.push(`最底下 ${merged} 層合併成一層（上限 ${MAX_LAYERS} 層）`);
      if (r.skipped) notes.push(`${r.skipped} 層的混合模式這裡沒有，改成正常`);
      toast('匯入完成：' + notes.join('，'));
  },
  hide() { document.getElementById('gallery').style.display = 'none'; },

  async open(id) { this.hide(); await Studio.openArt(id); },

  askNew() {
    Dialog.open(`
      <h3>新畫布</h3>
      <div class="sizes">${SIZES.map(n => `<button onclick="Gallery.setSize(${n},${n})">${n}×${n}</button>`).join('')}</div>
      <div class="sizerow">
        <label>寬 <input id="nwW" type="number" min="1" max="${MAX_SIDE}" value="32" inputmode="numeric"></label>
        <span>×</span>
        <label>高 <input id="nwH" type="number" min="1" max="${MAX_SIDE}" value="32" inputmode="numeric"></label>
      </div>
      <label class="nmrow">名稱 <input id="nwNm" value="未命名" maxlength="30"></label>
      <p class="small">尺寸不限（太大的圖會比較吃記憶體）。</p>
      <div class="dlgacts">
        <button class="btn ghost" onclick="Dialog.close()">取消</button>
        <button class="btn" onclick="Gallery.createNew()">開始畫</button>
      </div>`);
  },
  setSize(w, h) { document.getElementById('nwW').value = w; document.getElementById('nwH').value = h; },
  async createNew(layers, w, h, nm) {
    if (!layers) {
      w = clampSide(document.getElementById('nwW').value);
      h = clampSide(document.getElementById('nwH').value);
      nm = (document.getElementById('nwNm').value || '').trim() || '未命名';
      if (!w || !h) { toast(`寬高要在 1～${MAX_SIDE} 之間`); return; }
      layers = [PixEd.mkLayer(w, h, '圖層 1')];
    }
    const rec = { id: newId(), nm, w, h, layers: layers.map(layerOut), cur: 0, ref: null, upd: Date.now() };
    rec.thumb = thumbOf(layers, w, h);
    await DB.put(rec);
    Dialog.close();
    this.open(rec.id);
  },

  /* 從圖片開始：照片也行——縮成指定的格數就變像素畫（最近鄰會很碎，所以用平滑縮小） */
  fromImage() {
    pickImage((im, f) => {
      this._im = im;
      this._nm = (f.name || '圖片').replace(/\.[^.]+$/, '').slice(0, 30);
      const iw = im.naturalWidth, ih = im.naturalHeight;
      const native = Math.max(iw, ih) <= MAX_SIDE;
      Dialog.open(`
        <h3>從圖片開始</h3>
        <p class="small">原圖 ${iw}×${ih}。像素圖選「原尺寸」；照片選一個長邊格數，會縮成像素畫。</p>
        <div class="sizes">
          ${native ? `<button onclick="Gallery.fromImageGo(0)">原尺寸</button>` : ''}
          ${[16, 32, 48, 64, 96, 128].map(n => `<button onclick="Gallery.fromImageGo(${n})">長邊 ${n}</button>`).join('')}
        </div>
        <div class="dlgacts"><button class="btn ghost" onclick="Dialog.close()">取消</button></div>`);
    });
  },
  fromImageGo(n) {
    const im = this._im; if (!im) return;
    const iw = im.naturalWidth, ih = im.naturalHeight;
    let w = iw, h = ih;
    if (n) { const k = n / Math.max(iw, ih); w = Math.max(1, Math.round(iw * k)); h = Math.max(1, Math.round(ih * k)); }
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = !!n; g.imageSmoothingQuality = 'high';
    g.drawImage(im, 0, 0, w, h);
    const L = PixEd.mkLayer(w, h, '圖片');
    L.px = g.getImageData(0, 0, w, h);
    this.createNew([L], w, h, this._nm);
    this._im = null;
  },

  menu(id) {
    const a = this.arts.find(x => x.id === id); if (!a) return;
    Dialog.open(`
      <h3>${escH(a.nm)}</h3>
      <p class="small">${a.w}×${a.h}・${new Date(a.upd).toLocaleString()}</p>
      <div class="menulist">
        <button class="btn ghost" onclick="Gallery.rename('${id}')">改名</button>
        <button class="btn ghost" onclick="Gallery.dup('${id}')">複製一份</button>
        <button class="btn ghost" onclick="Gallery.exportPng('${id}',1)">匯出 PNG（原尺寸）</button>
        <button class="btn ghost" onclick="Gallery.exportPng('${id}',0)">匯出 PNG（放大）</button>
        <button class="btn danger" onclick="Gallery.askDel('${id}')">刪除</button>
      </div>
      <div class="dlgacts"><button class="btn ghost" onclick="Dialog.close()">關閉</button></div>`);
  },
  async rename(id) {
    const a = await DB.get(id); if (!a) return;
    const v = prompt('作品名稱', a.nm); if (v == null) return;
    a.nm = v.trim().slice(0, 30) || a.nm; await DB.put(a);
    Dialog.close(); this.show();
  },
  async dup(id) {
    const a = await DB.get(id); if (!a) return;
    a.id = newId(); a.nm = a.nm + ' 副本'; a.upd = Date.now();
    await DB.put(a); Dialog.close(); this.show(); toast('複製好了');
  },
  async exportPng(id, orig) {
    const a = await DB.get(id); if (!a) return;
    const flat = PixEd.flatten(a.layers.map(layerIn), a.w, a.h);
    const k = orig ? 1 : Math.max(1, Math.floor(1024 / Math.max(a.w, a.h)));
    const out = document.createElement('canvas'); out.width = a.w * k; out.height = a.h * k;
    const g = out.getContext('2d'); g.imageSmoothingEnabled = false;
    g.drawImage(flat, 0, 0, out.width, out.height);
    const name = `${String(a.nm).replace(/[\\/:*?"<>|\s]/g, '') || 'pixel'}${k > 1 ? '_' + k + 'x' : ''}.png`;
    out.toBlob(b => b && PxAssets.saveBlob(b, name), 'image/png');
  },
  askDel(id) {
    const a = this.arts.find(x => x.id === id); if (!a) return;
    Dialog.open(`
      <h3>刪除「${escH(a.nm)}」？</h3>
      <p class="small">刪掉就找不回來了。</p>
      <div class="dlgacts">
        <button class="btn ghost" onclick="Dialog.close()">取消</button>
        <button class="btn danger" onclick="Gallery.del('${id}')">刪除</button>
      </div>`);
  },
  async del(id) { await DB.del(id); Dialog.close(); this.show(); toast('刪掉了'); },
};

/* ---------------- 啟動 ---------------- */
document.addEventListener('visibilitychange', () => { if (document.hidden && Studio.rec) Studio.saveNow(); });
window.addEventListener('pagehide', () => { if (Studio.rec) Studio.saveNow(); });
/* iOS Safari：擋掉整頁縮放（畫布自己的兩指縮放不受影響） */
document.addEventListener('gesturestart', e => e.preventDefault());
document.getElementById('dlg').addEventListener('click', e => { if (e.target.id === 'dlg') Dialog.close(); });
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
Gallery.show();
