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
/* 小畫布可以多開幾層：總像素量跟 1920×1080×20 層差不多，最多 100 層 */
const maxLayersFor = (w, h) => Math.max(MAX_LAYERS, Math.min(100, Math.floor(1920 * 1080 * 20 / (w * h))));
const PREF_KEY = 'pixel_studio_prefs';
/* 放在網站上的 PSD（files/ 資料夾）：作品集會多一張卡片，平板點一下就匯入。
   注意：放在這裡的檔案任何人都能下載。 */
const SITE_FILES = [
  { nm: 'Renee_sea', src: 'files/Renee_sea.psd' },
  { nm: 'Qttsix_room', src: 'files/Qttsix_room.psd' },
  { nm: 'Renee', src: 'files/Renee.psd' },
];

const PALETTE = [
  '#f1ead4', '#cabf9f', '#7A7612', '#b0883a', '#423926',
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
/* 跟 Procreate 一樣：手指永遠不畫圖，只拿來縮放、移動、復原；畫圖交給 Apple Pencil（電腦用滑鼠照常畫） */
PixEd.pencilOnly = true;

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
  /* 每次寫進去／刪掉都通知雲端備份（沒開就什麼都不做） */
  async put(rec) { const r = await this.tx('readwrite', st => st.put(rec)); if (window.Cloud) Cloud.queue(rec.id); return r; },
  async del(id) { const r = await this.tx('readwrite', st => st.delete(id)); if (window.Cloud) Cloud.remove(id); return r; },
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
      maxLayers: maxLayersFor(r.w, r.h),
      mirror: true,
      ghost: () => self.refImg,
      list: () => self.layers,
      setList: a => { self.layers = a; },
      cur: () => self.cur,
      setCur: i => { self.cur = i; },
      ready: () => Promise.resolve(),
      commit: () => self.queueSave(),
      extras: () => [
        { lb: '參考圖', act: () => self.pickRef() },
        ...(self.refImg ? [{ lb: '拿掉參考圖', act: () => self.clearRef() }] : []),
        { lb: '改畫布大小', act: () => self.askResize() },
        { lb: '改名', act: () => self.rename() },
      ],
      note: '手勢（跟 Procreate 一樣）：Apple Pencil 畫圖；手指不畫圖。兩指捏合＝縮放、兩指拖＝移動、快速捏一下＝整張；兩指點＝復原、三指點＝重做、四指點＝隱藏介面；單指按住＝取色。',
      onClose: () => self.closeArt(),
    };
  },

  queueSave() {
    clearTimeout(this._saveT);
    /* 停筆 2 秒才存（大圖存一次要複製全部圖層，畫一筆存一次會卡）；筆還在畫就再等 */
    const tick = () => { if (PixEd.drawing) { this._saveT = setTimeout(tick, 1000); return; } this.saveNow(); };
    this._saveT = setTimeout(tick, 2000);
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
    const bar = document.getElementById('bakbar');
    if (bar) {
      const cloud = Cloud.on(), due = !cloud && Backup.due(this.arts);
      bar.className = 'bakbar' + (due ? ' due' : '');
      bar.innerHTML = `<span class="small" id="cloudst">${cloud ? (Cloud.state || Cloud.summary()) : (due ? '⚠ 作品只存在這台裝置，刪掉 App 就沒了。' : '') + Backup.ago()}</span>
        <button class="btn sm${cloud ? ' ghost' : ''}" onclick="Cloud.menu()">${cloud ? '☁ 雲端備份' : '☁ 開啟雲端備份'}</button>
        <button class="btn sm ghost" onclick="Backup.make()">備份全部作品</button>
        <button class="btn sm ghost" onclick="Backup.pick()">還原備份</button>`;
      if (cloud) Cloud.syncAll();
    }
    g.innerHTML = `
      <button class="card newcard" onclick="Gallery.askNew()"><span>＋</span><b>新畫布</b></button>
      <button class="card newcard" onclick="Gallery.fromImage()"><span>🖼</span><b>從圖片開始</b></button>
      <button class="card newcard" onclick="Gallery.fromPsd()"><span>📚</span><b>匯入 PSD</b></button>
      ${SITE_FILES.map((s, i) => `<button class="card newcard" onclick="Gallery.fromSite(${i})" title="網站上的 PSD，點一下匯入"><span>📄</span><b>${escH(s.nm)}</b></button>`).join('')}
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
      let merged = 0; const maxL = maxLayersFor(r.w, r.h);
      if (layers.length > maxL) {
        merged = layers.length - maxL + 1;
        const flat = PixEd.flatten(layers.slice(0, merged), r.w, r.h);
        const B = PixEd.mkLayer(r.w, r.h, `合併的底層（${merged} 層）`);
        B.px = flat.getContext('2d').getImageData(0, 0, r.w, r.h);
        layers = [B].concat(layers.slice(merged));
      }
      const nm = String(fname).replace(/\.[^.]+$/, '').slice(0, 30);
      await this.createNew(layers, r.w, r.h, nm);
      const notes = [`${r.layers.length} 層`];
      if (merged) notes.push(`最底下 ${merged} 層合併成一層（上限 ${maxL} 層）`);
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
    a.nm = v.trim().slice(0, 30) || a.nm; a.upd = Date.now(); await DB.put(a);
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

/* ---------------- 備份／還原 ----------------
   作品只存在這台裝置的瀏覽器裡（IndexedDB）；從主畫面刪掉 App、清 Safari 資料就全沒了。
   備份＝把全部作品打包成一個 .pxbak 檔，存到「檔案」/ iCloud Drive / 傳給自己；
   還原＝選回那個檔案，作品加回作品集（同一張只在備份比較新時才蓋過去，不會刪任何東西）。

   檔案格式：gzip 包著 [PXBAK1][4 位元組 header 長度][header JSON][一段段二進位]。
   圖層像素是 Uint8ClampedArray，JSON 裡換成 {$bin: 第幾段, t: 型別}，原封不動存，不轉 PNG。 */
const BAK_MAGIC = 'PXBAK1';
const BAK_REMIND_DAYS = 3;
const Backup = {
  last() { return Prefs.load().lastBackup || 0; },
  /* 有作品比上次備份還新，而且離上次備份超過幾天 → 作品集上面跳提醒 */
  due(arts) {
    const last = this.last();
    if (!arts.length || !arts.some(a => (a.upd || 0) > last)) return false;
    return Date.now() - last > BAK_REMIND_DAYS * 864e5;
  },
  ago() {
    const last = this.last(); if (!last) return '還沒備份過';
    const d = Math.floor((Date.now() - last) / 864e5);
    return d < 1 ? '上次備份：今天' : `上次備份：${d} 天前`;
  },
  async pack(arts) {
    const bins = [];
    const walk = v => {
      if (ArrayBuffer.isView(v)) { bins.push(v); return { $bin: bins.length - 1, t: v.constructor.name }; }
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = walk(v[k]); return o; }
      return v;
    };
    const head = JSON.stringify({ v: 1, date: Date.now(), arts: arts.map(walk), lens: null });
    const lens = bins.map(b => b.byteLength);
    const hb = new TextEncoder().encode(head.replace('"lens":null', '"lens":' + JSON.stringify(lens)));
    const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, hb.length);
    const raw = new Blob([BAK_MAGIC, len, hb, ...bins.map(b => new Uint8Array(b.buffer, b.byteOffset, b.byteLength))]);
    if (typeof CompressionStream === 'undefined') return raw;
    return new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  },
  async unpack(buf) {
    let u = new Uint8Array(buf);
    if (u[0] === 0x1f && u[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') throw new Error('這個瀏覽器太舊，解不開備份檔');
      u = new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    }
    if (new TextDecoder().decode(u.subarray(0, 6)) !== BAK_MAGIC) throw new Error('這不是像素畫工作室的備份檔');
    const hl = new DataView(u.buffer, u.byteOffset + 6, 4).getUint32(0);
    const head = JSON.parse(new TextDecoder().decode(u.subarray(10, 10 + hl)));
    const T = { Uint8ClampedArray, Uint8Array, Uint16Array, Float32Array, Int16Array, Uint32Array, Int32Array };
    const offs = []; let p = 10 + hl;
    for (const n of head.lens) { offs.push(p); p += n; }
    const walk = v => {
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') {
        if ('$bin' in v) {
          const C = T[v.t] || Uint8Array, n = head.lens[v.$bin], o = offs[v.$bin];
          return new C(u.slice(o, o + n).buffer);
        }
        const o = {}; for (const k in v) o[k] = walk(v[k]); return o;
      }
      return v;
    };
    return { date: head.date, arts: head.arts.map(walk) };
  },
  async make() {
    if (Studio.rec) await Studio.saveNow();
    const arts = await DB.all();
    if (!arts.length) { toast('還沒有作品可以備份'); return; }
    Dialog.open(`<h3>備份中…</h3><p class="small">${arts.length} 張作品打包中，大圖要等一下。</p>`);
    let blob;
    try { blob = await this.pack(arts); }
    catch (e) { console.error(e); Dialog.close(); toast('備份失敗：' + (e.message || e)); return; }
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    const name = `像素畫備份_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.pxbak`;
    this._file = new File([blob], name, { type: 'application/octet-stream' });
    const mb = blob.size / 1048576;
    /* 分享選單一定要在「點一下」裡面開（iOS 等太久就不讓開），所以打包完再讓人按一次 */
    Dialog.open(`
      <h3>備份好了</h3>
      <p class="small">${arts.length} 張作品，${mb < 1 ? Math.max(1, Math.round(blob.size / 1024)) + ' KB' : mb.toFixed(1) + ' MB'}。<br>
        iPad：按「存起來」→ 選「儲存到檔案」，建議存到 iCloud Drive，App 刪掉也還在。<br>
        要拿回來：作品集上面「還原備份」選這個檔案。</p>
      <div class="dlgacts">
        <button class="btn ghost" onclick="Dialog.close()">先不要</button>
        <button class="btn" onclick="Backup.save()">存起來</button>
      </div>`);
  },
  async save() {
    const f = this._file; if (!f) return;
    const touch = matchMedia('(pointer:coarse)').matches;
    let ok = false;
    if (touch && navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f], title: f.name }); ok = true; }
      catch (e) {
        if (e && e.name === 'AbortError') { toast('沒有存，備份檔還沒存到任何地方'); return; }
        toast('分享選單打不開（' + ((e && (e.name || e.message)) || e) + '），改用下載');
      }
    }
    if (!ok) {
      const url = URL.createObjectURL(f), a = document.createElement('a');
      a.href = url; a.download = f.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    const p = Prefs.load(); p.lastBackup = Date.now(); Prefs.save(p);
    this._file = null;
    Dialog.close(); Gallery.show();
    toast('備份存好了：' + f.name);
  },
  pick() {
    const inp = document.createElement('input');
    inp.type = 'file';                       // 不設 accept：iPad 不認得 .pxbak，設了反而選不到
    inp.onchange = async () => {
      const f = inp.files && inp.files[0]; if (!f) return;
      Dialog.open(`<h3>還原中…</h3><p class="small">讀取「${escH(f.name)}」</p>`);
      let r;
      try { r = await this.unpack(await f.arrayBuffer()); }
      catch (e) { console.error(e); Dialog.close(); toast(e.message || '讀不出這個備份檔'); return; }
      let add = 0, upd = 0, same = 0;
      for (const a of r.arts) {
        if (!a || !a.id || !a.w || !a.h) continue;
        const cur = await DB.get(a.id);
        if (!cur) { await DB.put(a); add++; }
        else if ((a.upd || 0) > (cur.upd || 0)) { await DB.put(a); upd++; }
        else same++;
      }
      Dialog.close(); Gallery.show();
      const when = r.date ? new Date(r.date).toLocaleString() : '';
      toast(`還原好了（${when} 的備份）：新增 ${add} 張` + (upd ? `、更新 ${upd} 張` : '') + (same ? `、${same} 張這台已經有` : ''));
    };
    inp.click();
  },
};

/* ---------------- 雲端備份（R2，見 worker.js） ----------------
   打開之後：每張作品存檔完 15 秒，把那一張打包上傳一次（只傳有改過的）；
   打開作品集時也會把還沒傳的補傳。換 iPad、App 被刪掉：輸入同一組備份碼 → 全部拿回來。
   備份碼只存在這台裝置（localStorage），雲端只拿到它的 SHA-256，所以碼一定要自己記下來。 */
const CLOUD_API = 'api/bak/';
const CLOUD_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 沒有 0/O、1/I，抄的時候不會看錯
window.Cloud = {
  _h: null, _t: null, _busy: false, _pend: new Set(), state: '',
  code() { return Prefs.load().cloudCode || ''; },
  on() { return !!this.code(); },
  done() { return Prefs.load().cloudDone || {}; },
  markDone(id, upd) { const p = Prefs.load(); p.cloudDone = p.cloudDone || {}; if (upd == null) delete p.cloudDone[id]; else p.cloudDone[id] = upd; Prefs.save(p); },
  norm(c) { return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/[I1]/g, 'L'); },
  fmt(c) { return this.norm(c).match(/.{1,5}/g).join('-'); },
  async hash() {
    if (this._h) return this._h;
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('pixeltool:' + this.norm(this.code())));
    return (this._h = [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''));
  },
  newCode() {
    const r = crypto.getRandomValues(new Uint8Array(20));
    return [...r].map(x => CLOUD_ABC[x & 31]).join('');
  },
  setCode(c) {
    const p = Prefs.load(); p.cloudCode = c ? this.norm(c) : ''; p.cloudDone = {}; Prefs.save(p);
    this._h = null;
  },
  setState(t) { this.state = t; const el = document.getElementById('cloudst'); if (el) el.textContent = t; },

  /* 存檔後排隊，停 15 秒再傳（一直畫就一直往後延，不會每筆都傳） */
  queue(id) {
    if (!this.on() || !id) return;
    this._pend.add(id);
    clearTimeout(this._t);
    this._t = setTimeout(() => this.flush(), 15000);
  },
  async flush() {
    clearTimeout(this._t); this._t = null;
    if (!this.on() || this._busy) return;
    this._busy = true;
    try {
      while (this._pend.size) {
        const id = this._pend.values().next().value; this._pend.delete(id);
        const rec = await DB.get(id); if (!rec) continue;
        if (this.done()[id] === rec.upd) continue;
        this.setState(`☁ 上傳「${rec.nm}」中…`);
        await this.upload(rec);
      }
      this.setState(this.summary());
    } catch (e) {
      console.error(e);
      this.setState('☁ 上傳失敗（' + (e.message || e) + '），等一下會再試');
      this._t = setTimeout(() => this.syncAll(), 60000);
    } finally { this._busy = false; }
  },
  async upload(rec) {
    const blob = await Backup.pack([rec]);
    const res = await fetch(CLOUD_API + (await this.hash()) + '/' + rec.id, {
      method: 'PUT', body: blob,
      headers: { 'x-nm': encodeURIComponent(rec.nm || ''), 'x-upd': String(rec.upd || 0), 'x-w': String(rec.w), 'x-h': String(rec.h) },
    });
    if (!res.ok) throw new Error(res.status === 413 ? '這張太大，超過 95MB' : '伺服器 ' + res.status);
    this.markDone(rec.id, rec.upd);
  },
  /* 作品集打開時：把還沒傳、或傳完又改過的都補傳 */
  async syncAll() {
    if (!this.on()) return;
    const arts = await DB.all(), d = this.done();
    for (const a of arts) if (d[a.id] !== a.upd) this._pend.add(a.id);
    if (this._pend.size) this.flush(); else this.setState(this.summary());
  },
  summary() {
    const n = Object.keys(this.done()).length;
    return `☁ 雲端備份開著，${n} 張已上傳`;
  },
  async remove(id) {
    if (!this.on()) return;
    this._pend.delete(id); this.markDone(id, null);
    try { await fetch(CLOUD_API + (await this.hash()) + '/' + id, { method: 'DELETE' }); } catch (e) {}
  },
  async list() {
    const res = await fetch(CLOUD_API + (await this.hash()), { cache: 'no-store' });
    if (!res.ok) throw new Error('伺服器 ' + res.status);
    return res.json();
  },
  /* 從雲端拿回來：這台沒有的、或雲端比較新的才下載 */
  async restore() {
    if (!this.on()) return;
    Dialog.open(`<h3>從雲端拿回作品…</h3><p class="small" id="cloudrs">讀取清單中</p>`);
    let add = 0, upd = 0, same = 0, fail = 0;
    try {
      const list = await this.list();
      const el = () => document.getElementById('cloudrs');
      let i = 0;
      for (const it of list) {
        i++;
        const cur = await DB.get(it.id);
        if (cur && (cur.upd || 0) >= it.upd) { same++; continue; }
        if (el()) el().textContent = `下載第 ${i} / ${list.length} 張：${decodeURIComponent(it.nm || '')}`;
        try {
          const res = await fetch(CLOUD_API + (await this.hash()) + '/' + it.id, { cache: 'no-store' });
          if (!res.ok) throw new Error(res.status);
          const r = await Backup.unpack(await res.arrayBuffer());
          for (const a of r.arts) { this.markDone(a.id, a.upd); await DB.put(a); }
          cur ? upd++ : add++;
        } catch (e) { console.error(e); fail++; }
      }
      Dialog.close(); Gallery.show();
      toast(list.length ? `拿回來了：新增 ${add} 張` + (upd ? `、更新 ${upd} 張` : '') + (same ? `、${same} 張這台已經有` : '') + (fail ? `、${fail} 張失敗` : '')
                        : '這組備份碼在雲端還沒有作品');
    } catch (e) { Dialog.close(); toast('連不到雲端：' + (e.message || e)); }
  },

  /* ---- 介面 ---- */
  menu() {
    if (!this.on()) {
      Dialog.open(`
        <h3>雲端備份</h3>
        <p class="small">打開後，每張作品存檔完會自動上傳一份到雲端。換 iPad、App 被刪掉、重置，輸入備份碼就能全部拿回來。</p>
        <div class="menulist">
          <button class="btn" onclick="Cloud.start()">第一次用：產生備份碼</button>
          <button class="btn ghost" onclick="Cloud.askCode()">我已經有備份碼（拿回作品）</button>
          <button class="btn ghost" onclick="Dialog.close()">取消</button>
        </div>`);
      return;
    }
    Dialog.open(`
      <h3>雲端備份</h3>
      <p class="small">你的備份碼（截圖或抄下來，弄丟就拿不回來）：</p>
      <div class="cloudcode">${this.fmt(this.code())}</div>
      <p class="small" id="cloudst">${this.state || this.summary()}</p>
      <div class="menulist">
        <button class="btn" onclick="Cloud.syncAll();toast('開始上傳還沒傳的作品')">現在全部上傳</button>
        <button class="btn ghost" onclick="Cloud.restore()">從雲端拿回作品</button>
        <button class="btn ghost" onclick="Cloud.askOff()">在這台關掉雲端備份</button>
        <button class="btn ghost" onclick="Dialog.close()">關閉</button>
      </div>`);
  },
  start() {
    const c = this.newCode();
    this.setCode(c);
    Dialog.open(`
      <h3>你的備份碼</h3>
      <p class="small"><b>現在就截圖或抄下來。</b>拿回作品只能靠它，我們也查不到。</p>
      <div class="cloudcode">${this.fmt(c)}</div>
      <div class="dlgacts"><button class="btn" onclick="Dialog.close();Gallery.show();Cloud.syncAll()">記好了，開始備份</button></div>`);
  },
  askCode() {
    Dialog.open(`
      <h3>輸入備份碼</h3>
      <p class="small">之前在別台（或刪掉之前）用的那組，大小寫、橫線都沒關係。</p>
      <input id="cloudin" class="cloudin" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX-XXXXX-XXXXX">
      <div class="dlgacts">
        <button class="btn ghost" onclick="Dialog.close()">取消</button>
        <button class="btn" onclick="Cloud.useCode()">拿回作品</button>
      </div>`);
    setTimeout(() => { const i = document.getElementById('cloudin'); if (i) i.focus(); }, 50);
  },
  async useCode() {
    const v = this.norm(document.getElementById('cloudin').value);
    if (v.length !== 20) { toast('備份碼是 20 個字（4 組 × 5 個）'); return; }
    this.setCode(v);
    await this.restore();
    this.syncAll();
  },
  askOff() {
    Dialog.open(`
      <h3>關掉雲端備份？</h3>
      <p class="small">雲端上已經傳的作品還在，之後輸入同一組備份碼可以再打開。<br>備份碼：<b>${this.fmt(this.code())}</b></p>
      <div class="dlgacts">
        <button class="btn ghost" onclick="Cloud.menu()">取消</button>
        <button class="btn danger" onclick="Cloud.setCode('');Dialog.close();Gallery.show()">關掉</button>
      </div>`);
  },
};

/* ---------------- 啟動 ---------------- */
document.addEventListener('visibilitychange', async () => { if (document.hidden) { if (Studio.rec) await Studio.saveNow(); Cloud.flush(); } });
window.addEventListener('pagehide', () => { if (Studio.rec) Studio.saveNow(); });
/* iOS Safari：擋掉整頁縮放（畫布自己的兩指縮放不受影響） */
document.addEventListener('gesturestart', e => e.preventDefault());
document.getElementById('dlg').addEventListener('click', e => { if (e.target.id === 'dlg') Dialog.close(); });
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
Gallery.show();
