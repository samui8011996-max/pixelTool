/* ==========================================================================
   18_editor — PixEd：全站共用的像素畫編輯器

   一套面板畫所有東西。現在接了牆、屋頂、料理圖示，之後的家具／人物／
   作物／動物／怪物也都走這裡，差別只在「畫布模板」：尺寸、參考圖、
   常用色、最多幾層。不要再另外寫第二套。

   版面：
     電腦   左邊工具 ／ 中間畫布 ／ 右邊圖層，畫布吃掉剩下的全部空間
     手機   畫布在最上面且最大一塊，圖層橫著排在畫布下方，工具再下面一排
   （CSS 在 index.html 的 .pxed 那一段。）

   它是一個獨立的全螢幕浮層，不是 openSheet() 的那張小面板——
   畫素材是這個遊戲的重點，值得一整頁。

   host 那邊給一個 doc 物件（見 open()），PixEd 只透過它存取資料。
   像素一律是 ImageData，host 自己要存成 PNG 還是別的格式都行。
   ========================================================================== */

/* 圖層混合模式。值直接餵給 canvas 的 globalCompositeOperation，
   所以不用自己算混色。發光用 lighter（加法），暗的地方不會變更暗。 */
const PX_BLENDS = [
  ['normal',      '正常'],
  ['multiply',    '色彩增值'],
  ['color-burn',  '加深顏色'],
  ['darken',      '變暗'],
  ['screen',      '濾色'],
  ['color-dodge', '加亮顏色（發光）'],
  ['lighter',     '相加（線性加亮）'],
  ['lighten',     '變亮'],
  ['overlay',     '覆蓋'],
  ['soft-light',  '柔光'],
  ['hard-light',  '實光'],
  ['difference',  '差異化'],
  ['hue',         '色相'],
  ['saturation',  '飽和度'],
  ['color',       '顏色'],
  ['luminosity',  '明度'],
];

const PX_ZOOM_MAX = 64;
/* 畫布「內部」最多幾倍（顯示再用 CSS 放大，像素一樣是方的）。
   iPad 的 Safari 所有 canvas 加起來有記憶體上限，超過了畫面會整塊突然消失（滑一滑就不見）；
   畫布、疊圖快取各一張這麼大，所以每張壓在 400 萬像素以內。 */
const PX_CANVAS_AREA = 4000000, PX_CANVAS_SIDE = 4096;
function pxZoomMax(w, h) {
  return Math.max(1, Math.min(PX_ZOOM_MAX,
    Math.floor(Math.sqrt(PX_CANVAS_AREA / (w * h))), Math.floor(PX_CANVAS_SIDE / Math.max(w, h))));
}
/* 縮放級距：小於 1 是縮小看全貌（大畫布用），大於 1 越後面跳得越大。
   畫布內部一律照「整數倍」畫（pxZoomBack），顯示大小再用 CSS 縮到這個倍率，
   所以 0.25、1.5 這種倍率也能用，點到哪一格照樣準。 */
const PX_ZOOMS = [0.125, 0.167, 0.25, 0.333, 0.5, 0.667, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64];
function pxZoomSnap(z, max) {
  let best = PX_ZOOMS[0];
  for (const v of PX_ZOOMS) if (v <= max + 1e-9 && Math.abs(Math.log(v / z)) < Math.abs(Math.log(best / z))) best = v;
  return best;
}
function pxZoomStep(z, d, max) {
  const ok = PX_ZOOMS.filter(v => v <= max + 1e-9);
  let i = ok.findIndex(v => Math.abs(v - z) < 1e-6);
  if (i < 0) i = ok.findIndex(v => v > z) - (d > 0 ? 1 : 0);
  return ok[Math.max(0, Math.min(ok.length - 1, i + d))];
}
/* 兩指縮放是連續的（不卡級距），所以倍率會有 3.27 這種數：顯示到小數一位就好 */
const pxZoomLabel = z => (z >= 1 ? String(z >= 10 ? Math.round(z) : Math.round(z * 10) / 10) : '1/' + Math.round(1 / z));
const PX_BRUSH_MIN = 1, PX_BRUSH_MAX = 64;
/* 筆刷滑桿的刻度：小的一格一格（像素畫最常用），大的跳著走，滑桿才不會擠在左邊一小段 */
const PX_BRUSH_STEPS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 56, 64];
const pxBrushIdx = n => { let k = 0; PX_BRUSH_STEPS.forEach((v, i) => { if (v <= n) k = i; }); return k; };

/* ---------- 筆尖（像素筆刷集） ----------
   每種筆尖 = 形狀（方／圓）＋ 網點圖案 ＋ 要不要吃壓力 ＋ 要不要柔邊。
   網點一律用「畫布上的絕對座標」判斷，不是用筆尖自己的座標——
   所以一筆跟下一筆的網點會剛好接在一起，來回塗也不會越塗越亂。
   圖案外的格子完全不動（不是塗透明），疊在別的顏色上才看得到網點。
   橡皮擦一樣套用：選網點筆尖去擦，就是擦出網點。 */
const PX_BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];   // 4×4 Bayer 矩陣
const pxBayer = (x, y) => (PX_BAYER[(y & 3) * 4 + (x & 3)] + .5) / 16;      // 0～1 的門檻
const pxDens = k => (x, y) => PX_BAYER[(y & 3) * 4 + (x & 3)] < k;           // k/16 的密度
const PX_TIPS = [
  { id: 'sq',    nm: '方頭',     round: false },
  { id: 'rd',    nm: '圓頭',     round: true },
  { id: 'soft',  nm: '柔邊網點', round: true, soft: true },
  { id: 'd2',    nm: '稀點',     round: true, pat: pxDens(2) },
  { id: 'd4',    nm: '格點',     round: true, pat: (x, y) => !(x & 1) && !(y & 1) },
  { id: 'dx',    nm: '斜格',     round: true, pat: (x, y) => ((x + y) & 3) === 0 || ((x - y) & 3) === 0 },
  { id: 'd8',    nm: '棋盤',     round: true, pat: (x, y) => ((x + y) & 1) === 0 },
  { id: 'd10',   nm: '密點',     round: true, pat: pxDens(10) },
  { id: 'grid',  nm: '格線',     round: true, pat: (x, y) => !(x & 1) || !(y & 1) },
  { id: 'd12',   nm: '很密',     round: true, pat: pxDens(12) },
];
const PX_TIP_BY = Object.fromEntries(PX_TIPS.map(t => [t.id, t]));
/* 筆尖蓋下去會碰到哪些格子：[dx, dy, r]，r 是離中心多遠（0＝中心、1＝邊緣），柔邊用。
   圓頭半徑扣 0.25：3 格會是十字、4 格切掉四個角，比較像手點的像素圓。 */
const _pxFoot = {};
function pxFootprint(round, n) {
  const k = (round ? 'r' : 's') + n;
  if (_pxFoot[k]) return _pxFoot[k];
  const half = (n - 1) >> 1, c = (n - 1) / 2, R = n / 2, out = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const dist = Math.hypot(i - c, j - c);
    if (round && dist > R - .25) continue;
    out.push([i - half, j - half, n > 1 ? dist / R : 0]);
  }
  return (_pxFoot[k] = out);
}

/* RGB <-> HSV。調色要在 HSV 上做：色相轉一圈、亮一點暗一點，
   都是 HSV 的一個加法，在 RGB 上做同一件事會整個變色。
   h 是 0..360，s/v 是 0..1。 */
function pxRGBtoHSV(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (mx === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return [h, mx ? d / mx : 0, mx];
}
function pxHSVtoRGB(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  const i = Math.floor(h / 60) % 6;
  if (i === 0) { r = c; g = x; }
  else if (i === 1) { r = x; g = c; }
  else if (i === 2) { g = c; b = x; }
  else if (i === 3) { g = x; b = c; }
  else if (i === 4) { r = x; b = c; }
  else { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/* 工具列不管「直線」——直線是一個套在筆和橡皮擦上的開關，
   所以多一種畫法不會多一顆工具鈕。選取的方框／套索同理。 */
const PX_TOOLS = [
  ['pen',    'pen',    '筆'],
  ['erase',  'erase',  '擦掉'],
  ['bucket', 'bucket', '油漆桶'],
  ['shape',  'rect',   '色塊'],
  ['smudge', 'smudge', '塗抹'],
  ['grad',   'grad',   '漸層'],
  ['sel',    'select', '選取'],
  ['move',   'move',   '移動'],
];

const PixEd = {
  doc: null,
  tool: 'pen',
  line: false,            // 直線模式：筆 → 畫直線、橡皮擦 → 擦直線
  selMode: 'rect',        // rect | lasso
  shapeKind: 'rect',      // rect | circle（色塊拉出來的形狀）
  shapeFill: 'solid',     // solid | hollow
  smudgeKind: 'smudge',   // smudge（手指推著顏色走）| blur（模糊）
  smudgeStr: .5,          // 塗抹／模糊的強度 0.1～1
  gradKind: 'linear',     // linear | radial
  gradDither: false,      // true＝網點漸層（只用兩個顏色，像素畫常用）
  gradEnd: null,          // 漸層終點色；null＝漸到透明
  _shapePreview: null,    // 色塊拖曳中還沒放開時的預覽格子
  color: '#8b5a2b',
  brush: 1,
  brushOpa: 1,            // 筆刷不透明度 0.05～1（筆和橡皮擦用）
  tip: 'sq',              // 筆尖（見上面 PX_TIPS）
  zoom: 0,               // 0 = 還沒選過，開面板時照畫布區大小挑一個
  rot: 0,                 // 畫面旋轉幾度（只轉「看」的角度，圖本身沒有轉）
  mirror: false,
  ghost: true,
  pencilOnly: false,      // iPad：只用 Apple Pencil 畫，手指單指拖＝移動畫面
  pan: false,             // 手掌：單指拖是平移畫布，不是畫圖
  picking: false,         // 取色中：下一下點畫布是取色，取完自動關掉
  maskMode: false,        // 編輯蒙版中：畫筆寫進蒙版，不寫進顏色
  prevMode: null,         // 預覽小視窗現在看的是哪一種
  _clip: null,            // 複製/剪下起來的那塊 {x,y,w,h,data}
  _adjBase: null,         // 調色開始前那一層的樣子
  _adj: null,             // 三根拉桿現在拉到多少 {h,s,v}
  _keys: null,
  _hist: {},              // doc.key -> PaintKit.hist（切到別張時各記各的）
  _sel: null,
  _ly: null,
  _nav: null,
  _scratch: null,

  /* ---------- 像素工具（host 也會借去用） ---------- */

  blankPx(w, h) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    return cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h);
  },
  mkLayer(w, h, nm) {
    return {
      nm: nm || '圖層', v: true, o: 1, px: this.blankPx(w, h),
      mask: null, clip: false, lock: false, blend: 'normal',
    };
  },
  cloneLayer(L) {
    return {
      nm: L.nm, v: L.v, o: L.o, clip: !!L.clip, lock: !!L.lock, blend: L.blend || 'normal',
      px: new ImageData(new Uint8ClampedArray(L.px.data), L.px.width, L.px.height),
      mask: L.mask ? L.mask.slice() : null,
    };
  },

  /* ---------- 蒙版 ----------
     一層可以掛一張蒙版：每格 0~255，255 是全看得見、0 是完全遮掉。
     它不動到顏色，所以遮掉的部分隨時可以擦回來——
     這是它跟「直接用橡皮擦擦掉」最大的差別。

     編輯蒙版時畫筆寫的是「顏色的亮度」：塗黑＝遮住、塗白＝露出來，
     橡皮擦一律當成塗白（把遮住的還原）。 */

  blankMask(w, h) {
    const m = new Uint8ClampedArray(w * h);
    m.fill(255);
    return m;
  },
  /* ---------- 剪裁 ----------
     一層可以「剪裁到下面那層」：只顯示在下面那層畫過的地方。
     上色、打亮、加陰影的時候很好用——在上面那層隨便塗，
     超出下層輪廓的都自己被切掉，不用小心翼翼描邊。
     跟蒙版一樣只在合成時生效，顏色本身沒被改掉，關掉就全回來。 */

  /* 把一層放進離屏 canvas，蒙版和剪裁都在這裡乘進 alpha。
     兩個都沒開就直接貼，省一輪逐格運算。 */
  /* 剪裁到哪一層：跟 Photoshop 一樣，連續好幾層都開剪裁的話，
     全部剪裁到它們底下第一個「沒開剪裁」的那層，不是一層剪一層。 */
  clipBase(arr, i) {
    let j = i - 1;
    while (j > 0 && arr[j] && arr[j].clip) j--;
    return j >= 0 ? arr[j] : null;
  },
  putLayer(g, L, w, h, below) {
    const clip = L.clip && below ? below.px.data : null;
    if (!L.mask && !clip) { g.putImageData(L.px, 0, 0); return; }
    let b = this._compBuf;
    if (!b || b.width !== w || b.height !== h) b = this._compBuf = new ImageData(w, h);
    const s = L.px.data, d = b.data, m = L.mask;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      d[i] = s[i]; d[i + 1] = s[i + 1]; d[i + 2] = s[i + 2];
      let a = s[i + 3];
      if (m) a = a * m[p] / 255;
      if (clip) a = a * clip[i + 3] / 255;
      d[i + 3] = a;
    }
    g.putImageData(b, 0, 0);
  },

  /* ---------- 上鎖 ----------
     鎖起來的層不給改。所有會動到像素的動作都經過 begin()，
     擋在那裡就夠了，不用每個動作各擋一次。 */
  locked(L) { return !!(L && L.lock); },

  /* 混合模式 -> canvas 的合成模式。認不得的一律當正常，
     免得存檔裡有奇怪的值就整張畫不出來。 */
  blendOf(L) {
    const b = L && L.blend;
    return (b && b !== 'normal' && PX_BLENDS.some(x => x[0] === b)) ? b : 'source-over';
  },
  /* src 疊到 dst 上（source-over），src 的 alpha 再乘一個整層的不透明度 */
  mergeLayer(dst, src, opacity) {
    /* 有混合模式（濾色、色彩增值…）的層：交給 canvas 照那個模式疊，合併完看起來才不會變 */
    if (src.blend && src.blend !== 'normal' && PX_BLENDS.some(x => x[0] === src.blend)) {
      const w = dst.px.width, h = dst.px.height;
      const a = document.createElement('canvas'); a.width = w; a.height = h;
      const b = document.createElement('canvas'); b.width = w; b.height = h;
      const ga = a.getContext('2d', { willReadFrequently: true });
      ga.putImageData(dst.px, 0, 0);
      b.getContext('2d').putImageData(src.px, 0, 0);
      ga.globalAlpha = opacity == null ? 1 : opacity;
      ga.globalCompositeOperation = src.blend;
      ga.drawImage(b, 0, 0);
      dst.px = ga.getImageData(0, 0, w, h);
      return;
    }
    const d = dst.px.data, s = src.px.data, k = opacity == null ? 1 : opacity;
    for (let i = 0; i < d.length; i += 4) {
      const sa = (s[i + 3] / 255) * k;
      if (sa <= 0) continue;
      if (sa >= 1) { d[i] = s[i]; d[i + 1] = s[i + 1]; d[i + 2] = s[i + 2]; d[i + 3] = 255; continue; }
      const da = d[i + 3] / 255, oa = sa + da * (1 - sa);
      if (oa <= 0) { d[i + 3] = 0; continue; }
      for (let c = 0; c < 3; c++) d[i + c] = Math.round((s[i + c] * sa + d[i + c] * da * (1 - sa)) / oa);
      d[i + 3] = Math.round(oa * 255);
    }
  },
  emptyLayer(L) {
    const d = L.px.data;
    for (let i = 3; i < d.length; i += 4) if (d[i]) return false;
    return true;
  },
  /* 一塊原尺寸的離屏 canvas，放大貼圖前的中繼站。
     不要逐格 fillRect：屋頂有 36,864 格，每楨畫一次會卡。 */
  scratch(w, h) {
    let s = this._scratch;
    if (!s) s = this._scratch = document.createElement('canvas');
    if (s.width !== w || s.height !== h) { s.width = w; s.height = h; }
    return s;
  },
  /* 把看得見的層壓成一張 canvas */
  flatten(layers, w, h) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    g.imageSmoothingEnabled = false;
    const s = this.scratch(w, h), sg = s.getContext('2d');
    const arr = layers || [];
    for (let i = 0; i < arr.length; i++) {
      const L = arr[i];
      if (!L.v || L.o <= 0) continue;
      sg.clearRect(0, 0, w, h);
      this.putLayer(sg, L, w, h, this.clipBase(arr, i));
      g.globalAlpha = L.o;
      g.globalCompositeOperation = this.blendOf(L);
      g.drawImage(s, 0, 0);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    return cv;
  },
  hexToRGBA(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  },

  /* ---------- 開關 ---------- */

  /* doc 要給：
       key        這張的代號，歷史照這個分開記
       nm         標題
       w, h       畫布尺寸
       palette    常用色 [hex]
       maxLayers  最多幾層
       mirror     允不允許左右對稱（牆、人物這種才有意義）
       ghost()    墊在底下的參考圖，回傳 Image 或 null（可不給）
       list() setList(a) cur() setCur(i)    圖層陣列（[0] 是最底下）
       ready()    Promise，resolve 之後 list() 要有東西
       commit()   一筆畫完 / 圖層有變動 → 存檔
       tabs()     [{k, nm}] 同一個編輯器裡可以切的幾張（可不給）
       pickTab(k) 切過去（host 自己重新呼叫 PixEd.open）
       extras()   [{lb, act}] 底下那排額外按鈕（可不給）
       preview    {list(), draw(k, canvas)} 預覽小視窗要畫什麼（可不給，
                  不給就是把現在這張的圖層壓平）
       apply      {need(), act()} 有「套用」這個步驟的話給這個（可不給）
       note       面板最底下的說明（可不給）
       onClose()  關掉時通知 host（可不給） */
  open(doc) {
    const fresh = !this.doc || this.doc.key !== doc.key;
    this.maskMode = false;          // 換一張就退出蒙版模式，免得以為筆壞了
    this.doc = doc;
    if (fresh) { this.zoom = 0; this.rot = 0; this.sel().none(); }
    if (!doc.mirror) this.mirror = false;
    this.render();
    doc.ready().then(() => {
      if (this.doc !== doc) return;               // 等的時候被切走了
      const go = () => {
        if (this.doc !== doc) return;
        if (!this.zoom) this.zoom = this.fitZoom();
        this.resize(this.zoom);
        this.refreshLayers();
        this.draw();
      };
      /* ready() 可能是同步 resolve 的（料理圖示就是），那時候版面還沒算完，
         量到的畫布區會是 0，倍率就會挑成 1。量不到就等下一楨再來。 */
      const wrap = document.getElementById('pxWrap');
      if (wrap && wrap.clientWidth > 80) go();
      else requestAnimationFrame(go);
    });
  },

  close() {
    this.maskMode = false;
    this.adjClose();
    this.unbindKeys();
    const d = this.doc;
    this.doc = null;
    const el = document.getElementById('pixed');
    if (el) el.classList.remove('on');
    if (d && d.onClose) d.onClose();
  },

  /* ---------- 歷史 / 選取 / 圖層 ---------- */

  hist() {
    const k = this.doc.key;
    if (!this._hist[k]) {
      this._hist[k] = PaintKit.hist(() => {
        const L = this.curLayer();
        if (!L) return null;
        /* 編輯蒙版時，一筆一筆記的是蒙版那條陣列，不是顏色 */
        return (this.maskMode && L.mask) ? L.mask : L.px.data;
      }, {
        changed: () => this.refreshBar(),
        onApply: meta => {
          if (meta && meta.ly != null && this.doc.list()[meta.ly]) this.doc.setCur(meta.ly);
        },
      });
    }
    return this._hist[k];
  },
  /* 換角色、還原預設這種「整份重來」的情況，舊的歷史不能留 */
  forget(key) {
    if (key == null) this._hist = {};
    else delete this._hist[key];
  },
  /* 所有會動到像素的動作都從這裡起頭，鎖住的層擋在這裡就好 */
  begin() {
    this._baseOk = false;
    this._seen = null;             // 新的一筆：「這一筆已經塗過哪些格子」重新算          // 要改像素了：存起來的「疊好的圖」不能再拿來用
    const L = this.curLayer();
    if (this.locked(L)) { toast('這層鎖住了，先按鎖打開'); return false; }
    return this.hist().begin({ ly: this.doc.cur() });
  },
  finish() {
    this._sc = null;
    this.hist().end();
    this.doc.commit();
    this.draw();
    this.drawPreview();
    this.refreshApply();
    this.refreshBar();
  },
  histDo(d) {
    (d > 0 ? this.hist().redo() : this.hist().undo());
    this.doc.commit();
    this.draw();
    this.refreshLayers();
  },
  /* 把畫到一半、還沒收筆的那一筆丟掉（第二根手指落下改成平移時用） */
  /* ---------- 塗抹／模糊 ----------
     顏色一律用「預乘 alpha」來混：透明的格子沒有顏色可言，
     不這樣混的話，往透明的地方推會推出一圈黑邊。 */
  smudgeBegin(x, y) {
    const cells = pxFootprint(true, Math.max(1, this.brush));
    const L = this.curLayer(), w = L.px.width, h = L.px.height, D = L.px.data;
    const grab = m => {
      const c = new Float32Array(cells.length * 4);
      cells.forEach(([dx, dy], k) => {
        const px = m ? w - 1 - (x + dx) : x + dx, py = y + dy;
        if (px < 0 || py < 0 || px >= w || py >= h) return;
        const i = (py * w + px) * 4, a = D[i + 3] / 255;
        c[k * 4] = D[i] * a; c[k * 4 + 1] = D[i + 1] * a; c[k * 4 + 2] = D[i + 2] * a; c[k * 4 + 3] = a;
      });
      return c;
    };
    this._smg = { cells, carry: grab(false), carryM: this.mirror ? grab(true) : null };
  },
  smudgeStep(x, y) {
    const g = this._smg, L = this.curLayer(); if (!g || !L) return;
    const w = L.px.width, h = L.px.height, n = Math.max(1, this.brush) + 2;
    this._dirtyAdd(x - n, y - n, x + n, y + n);
    if (this.mirror) this._dirtyAdd(w - 1 - x - n, y - n, w - 1 - x + n, y + n);
    this._smudgeOne(L, x, y, g.carry, false);
    if (this.mirror && g.carryM) this._smudgeOne(L, x, y, g.carryM, true);
  },
  _smudgeOne(L, x, y, carry, m) {
    const w = L.px.width, h = L.px.height, D = L.px.data, s = this.smudgeStr, cells = this._smg.cells, sel = this.sel();
    const out = new Float32Array(cells.length * 4), ok = new Uint8Array(cells.length);
    cells.forEach(([dx, dy], k) => {
      const px = m ? w - 1 - (x + dx) : x + dx, py = y + dy;
      if (px < 0 || py < 0 || px >= w || py >= h || !sel.allows(px, py)) return;
      const i = (py * w + px) * 4, a = D[i + 3] / 255;
      const r = D[i] * a, gg = D[i + 1] * a, b = D[i + 2] * a;
      let tr, tg, tb, ta;
      if (this.smudgeKind === 'blur') {
        /* 跟周圍 3×3 平均 */
        tr = tg = tb = ta = 0; let c = 0;
        for (let yy = py - 1; yy <= py + 1; yy++) for (let xx = px - 1; xx <= px + 1; xx++) {
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = (yy * w + xx) * 4, aa = D[j + 3] / 255;
          tr += D[j] * aa; tg += D[j + 1] * aa; tb += D[j + 2] * aa; ta += aa; c++;
        }
        tr /= c; tg /= c; tb /= c; ta /= c;
      } else {
        tr = carry[k * 4]; tg = carry[k * 4 + 1]; tb = carry[k * 4 + 2]; ta = carry[k * 4 + 3];
      }
      const o = k * 4;
      out[o] = r + (tr - r) * s; out[o + 1] = gg + (tg - gg) * s; out[o + 2] = b + (tb - b) * s; out[o + 3] = a + (ta - a) * s;
      ok[k] = 1;
    });
    /* 算完再一起寫，模糊才不會偏向某一邊 */
    cells.forEach(([dx, dy], k) => {
      if (!ok[k]) return;
      const px = m ? w - 1 - (x + dx) : x + dx, py = y + dy, o = k * 4, i = (py * w + px) * 4, a = out[o + 3];
      if (a < 1 / 255) { D[i] = D[i + 1] = D[i + 2] = D[i + 3] = 0; }
      else { D[i] = out[o] / a; D[i + 1] = out[o + 1] / a; D[i + 2] = out[o + 2] / a; D[i + 3] = a * 255; }
      carry[o] = out[o]; carry[o + 1] = out[o + 1]; carry[o + 2] = out[o + 2]; carry[o + 3] = a;
    });
  },

  /* ---------- 漸層 ----------
     g = { a:[x,y], b:[x,y], orig: 拉之前這層的像素 }。
     每次都從 orig 重新算一次，所以拖的過程中看到的就是放開後的結果。
     漸層是「疊上去」的（跟用筆塗一樣），漸到透明的那一端不會把原本的圖擦掉。 */
  gradRender(g) {
    const L = this.curLayer(); if (!L) return;
    const w = L.px.width, h = L.px.height, D = L.px.data;
    D.set(g.orig);
    const c0 = this.hexToRGBA(this.color);
    const c1 = this.gradEnd ? this.hexToRGBA(this.gradEnd) : [c0[0], c0[1], c0[2], 0];
    const [ax, ay] = g.a, vx = g.b[0] - ax, vy = g.b[1] - ay, len2 = vx * vx + vy * vy, len = Math.sqrt(len2);
    if (!len2) return;
    const sel = this.sel(), bx = sel.has() ? sel.box() : { x: 0, y: 0, w, h };
    const radial = this.gradKind === 'radial', dith = this.gradDither;
    this._dirtyAdd(bx.x, bx.y, bx.x + bx.w, bx.y + bx.h);
    for (let y = bx.y; y < bx.y + bx.h; y++) for (let x = bx.x; x < bx.x + bx.w; x++) {
      if (!sel.allows(x, y)) continue;
      let t = radial ? Math.hypot(x - ax, y - ay) / len : ((x - ax) * vx + (y - ay) * vy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      let r, gg, b, a;
      if (dith) { const c = t > pxBayer(x, y) ? c1 : c0; r = c[0]; gg = c[1]; b = c[2]; a = c[3] / 255; }
      else {
        const a0 = c0[3] / 255, a1 = c1[3] / 255;
        a = a0 + (a1 - a0) * t;
        if (a <= 0) continue;
        r = (c0[0] * a0 + (c1[0] * a1 - c0[0] * a0) * t) / a;
        gg = (c0[1] * a0 + (c1[1] * a1 - c0[1] * a0) * t) / a;
        b = (c0[2] * a0 + (c1[2] * a1 - c0[2] * a0) * t) / a;
      }
      if (a <= 0) continue;
      const i = (y * w + x) * 4;
      if (a >= 1) { D[i] = r; D[i + 1] = gg; D[i + 2] = b; D[i + 3] = 255; continue; }
      const da = D[i + 3] / 255, oa = a + da * (1 - a);     // 疊在原本的顏色上面
      D[i] = (r * a + D[i] * da * (1 - a)) / oa;
      D[i + 1] = (gg * a + D[i + 1] * da * (1 - a)) / oa;
      D[i + 2] = (b * a + D[i + 2] * da * (1 - a)) / oa;
      D[i + 3] = oa * 255;
    }
  },

  revertStroke() { this._sc = null; this.drawing = false; this.hist().cancel(); this.draw(); },

  /* ---------- 畫的時候不卡、不閃 ----------
     一筆開始時：目前這層「下面所有層」和「上面所有層」各壓成一張快取，
     這層自己放在一張離屏 canvas。畫的過程中每楨只要：
       下面那張 + 這層（只更新筆畫動到的那一小塊）+ 上面那張
     而不是 20 層全部重新疊。收筆時丟掉快取、正常整張畫一次。
     這層有蒙版／剪裁、或上面那層剪裁到這層，就不走快取（照舊整張疊，結果才對）。 */
  _dirtyAdd(x0, y0, x1, y1) {
    const r = this._dirty;
    if (!r) { this._dirty = [x0, y0, x1, y1]; return; }
    r[0] = Math.min(r[0], x0); r[1] = Math.min(r[1], y0); r[2] = Math.max(r[2], x1); r[3] = Math.max(r[3], y1);
  },
  cacheStroke() {
    this._sc = null; this._dirty = null;
    const d = this.doc, a = d.list(), ci = d.cur(), L = a[ci];
    if (!L || L.mask || L.clip || (a[ci + 1] && a[ci + 1].clip)) return;
    const above = a.slice(ci + 1);
    const mk = () => { const c = document.createElement('canvas'); c.width = d.w; c.height = d.h; return c; };
    const cur = mk();
    cur.getContext('2d').putImageData(L.px, 0, 0);
    this._sc = {
      below: ci > 0 ? this.flatten(a.slice(0, ci), d.w, d.h) : null,
      /* 上面的層都是「正常」模式才能先壓成一張；有特殊混合模式就每楨照舊一層層疊 */
      above: above.every(x => !x.v || ((x.blend || 'normal') === 'normal' && !x.mask && !x.clip)) && above.length
        ? this.flatten(above, d.w, d.h) : null,
      aboveList: above, cur, L,
    };
  },
  /* 一楨最多畫一次（Apple Pencil 一秒會送 120～240 次移動） */
  drawSoon() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); });
  },

  sel() {
    if (!this._sel) {
      this._sel = PaintKit.sel({
        cols: () => (this.doc ? this.doc.w : 1),
        rows: () => (this.doc ? this.doc.h : 1),
        changed: () => { this.draw(); this.refreshBar(); },
      });
    }
    return this._sel;
  },
  /* Ctrl/Cmd+點圖層卡片用（見 17_paintkit.js 的 L.pick）：東西常常散在好幾層
     （像是身體一層、衣服一層），一層層手動拉框太煩，直接把「所有看得見的
     圖層疊起來，不透明的格子」框成一個矩形選取——只算外接矩形，不是
     真的做出不規則的遮罩，跟套索選取的用法一致，拿去搬/複製都通。 */
  selectAllLayers() {
    const d = this.doc; if (!d) return;
    let x0 = d.w, y0 = d.h, x1 = -1, y1 = -1;
    for (const L of d.list()) {
      if (!L.v) continue;
      const w = L.px.width, h = L.px.height, data = L.px.data;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!data[(y * w + x) * 4 + 3]) continue;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    if (x1 < x0) { toast('可見的圖層都是空的，沒東西可以選'); return; }
    this.sel().set({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
    if (this.tool !== 'sel') { this.tool = 'sel'; this.refreshTools(); }
    toast('選到全部圖層疊起來的範圍了');
  },
  selDo(what) {
    const s = this.sel();
    if (what === 'all') { s.all(); return; }
    if (what === 'none') { s.none(); return; }
    if (what === 'fliph' || what === 'flipv') { this.flip(what === 'fliph'); return; }
    if (!s.has()) { toast('先用「選取」圈一塊'); return; }
    const L = this.curLayer();
    if (!L) return;
    if (!L.v) { toast('這層是隱藏的'); return; }
    const rgba = what === 'clear' ? [0, 0, 0, 0] : this.hexToRGBA(this.color);
    if (!this.begin()) return;
    s.each((x, y) => this.rawPx(L, x, y, rgba));
    this.finish();
    toast(what === 'clear' ? '清掉圈起來的了' : '填滿了');
  },

  curLayer() { return this.doc ? this.doc.list()[this.doc.cur()] || null : null; },

  ly() {
    if (!this._ly) {
      this._ly = PaintKit.layers({
        list: () => (this.doc ? this.doc.list() : []),
        setList: a => this.doc.setList(a),
        cur: () => this.doc.cur(),
        setCur: i => this.doc.setCur(i),
        make: () => this.mkLayer(this.doc.w, this.doc.h, '圖層 ' + (this.doc.list().length + 1)),
        clone: L => this.cloneLayer(L),
        merge: (dst, src, o) => this.mergeLayer(dst, src, o),
        thumb: (L, cv) => {
          cv.width = this.doc.w; cv.height = this.doc.h;
          const g = cv.getContext('2d');
          g.clearRect(0, 0, cv.width, cv.height);
          this.putLayer(g, L, cv.width, cv.height, null);   // 縮圖就看這層自己
        },
        hist: () => this.hist(),
        /* transient＝拖著不透明度拉桿：一楨最多畫一次就好 */
        changed: transient => {
          if (transient) { this.drawSoon(); return; }
          this._sc = null;
          this.draw();
          this.doc.commit(); this.refreshLayers();
        },
        slideStart: () => this.cacheStroke(),
        slideEnd: () => { this._sc = null; this.draw(); },
        blends: PX_BLENDS,
        max: () => this.doc.maxLayers,
        selectAllLayers: () => this.selectAllLayers(),
        lock: () => this.toggleLock(),
        acts: () => {
          const L = this.curLayer();
          const mOn = this.maskMode && L && L.mask;
          return `<button class="pkflag${mOn ? ' on' : ''}" onclick="PixEd.maskBtn()"
              title="${L && L.mask ? '編輯蒙版' : '加蒙版'}">${PaintKit.icon('mask')}</button>
            <button class="pkflag${L && L.clip ? ' on' : ''}" onclick="PixEd.toggleClip()"
              title="剪裁：只顯示在下面那層畫過的地方">${PaintKit.icon('clip')}</button>
            <button class="pkflag${L && L.lock ? ' on' : ''}" onclick="PixEd.toggleLock()"
              title="上鎖：鎖起來就改不動">${PaintKit.icon('lock')}</button>`;
        },
        badge: (L, i) => (
          (L.mask ? `<span class="pkdot pkmaskdot${this.maskMode && i === this.doc.cur() ? ' on' : ''}" title="有蒙版"></span>` : '') +
          (L.clip ? `<span class="pkdot pkclipdot" title="剪裁到下層"></span>` : '') +
          (L.lock ? `<span class="pkdot pklockdot" title="鎖住了"></span>` : '')),
        fn: 'PixEd.ly()',
      });
    }
    return this._ly;
  },

  /* ---------- 編輯動作 ---------- */

  /* 最底層的寫入口：所有的筆都經過這裡，選取範圍就是在這裡擋下來的 */
  rawPx(L, x, y, rgba) {
    const w = L.px.width, h = L.px.height;
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    if (!this.sel().allows(x, y)) return;
    /* 編輯蒙版時寫的是亮度：塗黑＝遮住、塗白＝露出來。
       橡皮擦（alpha 0）當成塗白，不然「擦掉」在蒙版上沒有意義。 */
    if (this.maskMode && L.mask) {
      L.mask[y * w + x] = rgba[3] ? (rgba[0] + rgba[1] + rgba[2]) / 3 : 255;
      return;
    }
    const i = (y * w + x) * 4, d = L.px.data;
    d[i] = rgba[0]; d[i + 1] = rgba[1]; d[i + 2] = rgba[2]; d[i + 3] = rgba[3];
  },
  /* size：壓感筆尖這一點的粗細（沒給就用筆刷大小） */
  setPx(x, y, rgba, size) {
    const L = this.curLayer(); if (!L) return;
    const w = L.px.width;
    const n = Math.max(1, size || this.brush);
    this._dirtyAdd(x - n, y - n, x + n, y + n);
    if (this.mirror) this._dirtyAdd(w - 1 - x - n, y - n, w - 1 - x + n, y + n);
    const put = this.brushOpa < 1 ? (a, b) => this.inkPx(L, a, b, rgba) : (a, b) => this.rawPx(L, a, b, rgba);
    for (const [px, py] of this.tipCells(x, y, size)) {
      put(px, py);
      if (this.mirror) put(w - 1 - px, py);
    }
  },
  /* 半透明的筆：疊在原本的顏色上。同一筆裡每一格只疊一次（_seen 記著），
     來回塗同一個地方不會越塗越深——要更深就放開再畫一筆（跟 SAI、Procreate 一樣）。
     橡皮擦（alpha 0）＝把那一格淡掉一些；編輯蒙版時＝往黑／白靠近一些。 */
  inkPx(L, x, y, rgba) {
    const w = L.px.width, h = L.px.height;
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    if (!this.sel().allows(x, y)) return;
    const p = y * w + x;
    if (!this._seen || this._seen.length !== w * h) this._seen = new Uint8Array(w * h);
    if (this._seen[p]) return;
    this._seen[p] = 1;
    const k = this.brushOpa;
    if (this.maskMode && L.mask) {
      const t = rgba[3] ? (rgba[0] + rgba[1] + rgba[2]) / 3 : 255;
      L.mask[p] = L.mask[p] + (t - L.mask[p]) * k;
      return;
    }
    const d = L.px.data, i = p * 4;
    if (!rgba[3]) { d[i + 3] = d[i + 3] * (1 - k); return; }
    const da = d[i + 3] / 255, oa = k + da * (1 - k);
    d[i] = (rgba[0] * k + d[i] * da * (1 - k)) / oa;
    d[i + 1] = (rgba[1] * k + d[i + 1] * da * (1 - k)) / oa;
    d[i + 2] = (rgba[2] * k + d[i + 2] * da * (1 - k)) / oa;
    d[i + 3] = oa * 255;
  },
  setBrushOpa(v) {
    this.brushOpa = Math.max(.05, Math.min(1, v / 100));
    const el = document.getElementById('pxOpaLab');
    if (el) el.textContent = Math.round(this.brushOpa * 100);
    const r = document.getElementById('pxOpaRng');
    if (r && +r.value !== Math.round(this.brushOpa * 100)) r.value = Math.round(this.brushOpa * 100);
  },
  curTip() { return PX_TIP_BY[this.tip] || PX_TIPS[0]; },
  /* 筆尖蓋在 (x,y) 時真的會塗到的格子（已經扣掉網點、柔邊沒中的） */
  tipCells(x, y, size) {
    const t = this.curTip(), out = [];
    const n = Math.max(1, size || this.brush);
    for (const [dx, dy, r] of pxFootprint(t.round, n)) {
      const px = x + dx, py = y + dy;
      if (t.pat && !t.pat(px, py)) continue;
      /* 柔邊：中心一半實心，外圈照 Bayer 門檻越往外越稀 */
      if (t.soft && r > .5 && (r - .5) * 2 >= pxBayer(px, py)) continue;
      out.push([px, py]);
    }
    return out;
  },
  /* 壓感：Apple Pencil／繪圖板照壓力；滑鼠和手指沒有壓力，就用滿的筆刷大小 */
  /* 不吃筆壓：粗細一律照「大小」（像素畫要每一筆都一樣粗） */
  pressSize() { return this.brush; },
  setTip(id) {
    this.tip = id;
    const b = document.getElementById('pxTipBtn');
    if (b) b.innerHTML = this.tipBtnHTML();
    document.querySelectorAll('#pxTips .pxtip').forEach(el => el.classList.toggle('on', el.dataset.t === id));
    this.drawTipPreviews();
  },
  toggleTips() {
    if (this._popup('pxTips', 'pxPal', 'pxExtra', 'pxPrev', 'pxAdj')) this.drawTipPreviews();
  },
  tipBtnHTML() { return `<canvas class="pxtipcv" data-t="${this.curTip().id}" width="20" height="20"></canvas><u>${this.curTip().nm}</u>`; },
  /* 每顆筆尖畫一條示範筆畫：上細下粗（壓感那兩種才看得出差別），網點照實際的樣子 */
  drawTipPreviews() {
    const keep = this.tip;
    document.querySelectorAll('canvas.pxtipcv').forEach(cv => {
      const W = cv.width, H = cv.height, g = cv.getContext('2d');
      const im = g.createImageData(W, H);
      this.tip = cv.dataset.t;
      const t = this.curTip(), big = H > 24;
      const n = big ? 9 : Math.min(H - 4, 12);
      for (let y = 0; y < H; y++) {
        const k = big ? y / (H - 1) : 1;
        const sz = t.press ? Math.max(1, Math.round(n * (0.15 + 0.85 * Math.sin(Math.PI * k)))) : n;
        const cx = big ? Math.round(W / 2 + Math.sin(k * Math.PI * 2) * 3) : W >> 1;
        if (big && (y < 4 || y > H - 5) && !t.press) continue;
        for (const [px, py] of this.tipCells(cx, big ? y : H >> 1, sz)) {
          if (px < 0 || py < 0 || px >= W || py >= H) continue;
          im.data[(py * W + px) * 4 + 3] = 255;
        }
        if (!big) break;
      }
      g.putImageData(im, 0, 0);
    });
    this.tip = keep;
  },
  /* 色塊工具：算出一個框框裡該塗的格子。
     square 是壓著 Shift 拖：以按下去那點為角，長邊補短邊成正方形。
     圓形用橢圓公式判斷格子中心在不在框裡；空心用「內縮一圈厚度」
     再測一次，扣掉裡面那圈，方框空心同理用到邊界的距離判斷。 */
  shapePixels(x0, y0, x1, y1, kind, fill, square) {
    let xa = Math.min(x0, x1), xb = Math.max(x0, x1);
    let ya = Math.min(y0, y1), yb = Math.max(y0, y1);
    if (square) {
      const side = Math.max(xb - xa, yb - ya);
      if (x1 >= x0) xb = xa + side; else xa = xb - side;
      if (y1 >= y0) yb = ya + side; else ya = yb - side;
    }
    if (this.doc) {
      xa = Math.max(0, xa); xb = Math.min(this.doc.w - 1, xb);
      ya = Math.max(0, ya); yb = Math.min(this.doc.h - 1, yb);
    }
    const w = xb - xa + 1, h = yb - ya + 1;
    const thick = Math.max(1, this.brush);
    const out = [];
    if (kind === 'circle') {
      const cx = xa + w / 2, cy = ya + h / 2, rx = w / 2, ry = h / 2;
      const rx2 = rx - thick, ry2 = ry - thick;
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        const nx = (x + .5 - cx) / rx, ny = (y + .5 - cy) / ry;
        if (nx * nx + ny * ny > 1) continue;
        if (fill === 'hollow' && rx2 > 0 && ry2 > 0) {
          const ix = (x + .5 - cx) / rx2, iy = (y + .5 - cy) / ry2;
          if (ix * ix + iy * iy <= 1) continue;
        }
        out.push([x, y]);
      }
    } else {
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        if (fill === 'hollow' && x - xa >= thick && xb - x >= thick && y - ya >= thick && yb - y >= thick) continue;
        out.push([x, y]);
      }
    }
    return out;
  },
  /* 取色看的是「疊起來之後」的樣子，不是單一層——所見即所得 */
  pickAt(x, y) {
    const cv = this.flatten(this.doc.list(), this.doc.w, this.doc.h);
    const d = cv.getContext('2d').getImageData(x, y, 1, 1).data;
    if (!d[3]) return;                    // 透明的地方沒有顏色可以取
    this.pickColor('#' + [d[0], d[1], d[2]].map(n => n.toString(16).padStart(2, '0')).join(''));
  },
  /* ---------- 油漆桶 ----------
     從點到的那一格往外擴，把「跟它同色而且連在一起」的都換成現在的顏色。
     四方向連通（斜角不算連在一起，點陣圖這樣比較合直覺），
     圈選範圍外一律不越界。

     比對的是「原本那一格的 RGBA」，不是畫完的顏色——
     邊填邊比的話會一路追著自己剛填的顏色跑，整張都會被吃掉。 */
  bucketAt(x, y) {
    const L = this.curLayer();
    if (!L) return;
    if (!L.v) { toast('這層是隱藏的'); return; }
    if (!this.sel().allows(x, y)) return;
    const d = this.doc, w = d.w, h = d.h, data = L.px.data;
    const si = (y * w + x) * 4;
    const t = [data[si], data[si + 1], data[si + 2], data[si + 3]];
    const rgba = this.hexToRGBA(this.color);
    /* 本來就是這個顏色就不用填了（而且會變成無窮迴圈） */
    if (t[0] === rgba[0] && t[1] === rgba[1] && t[2] === rgba[2] && t[3] === rgba[3]) return;
    if (!this.begin()) return;

    const seen = new Uint8Array(w * h);
    const stack = [y * w + x];
    seen[y * w + x] = 1;
    let n = 0;
    while (stack.length) {
      const p = stack.pop();
      const px = p % w, py = (p / w) | 0, i = p * 4;
      if (data[i] !== t[0] || data[i + 1] !== t[1] || data[i + 2] !== t[2] || data[i + 3] !== t[3]) continue;
      if (!this.sel().allows(px, py)) continue;
      this.rawPx(L, px, py, rgba);
      if (this.mirror) this.rawPx(L, w - 1 - px, py, rgba);
      n++;
      if (px > 0     && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
      if (px < w - 1 && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
      if (py > 0     && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w); }
      if (py < h - 1 && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w); }
    }
    this.finish();
    return n;
  },

  /* 左右翻轉（一次性），跟「對稱模式」不一樣：這個是把現有的圖鏡過去。

     有圈起來就只翻圈住的那塊，而且是「在那塊裡面」左右對調——
     不能整層鏡射再用選取擋寫入，那樣會把畫布另一邊的東西搬進框裡。
     沒圈起來時 box() 就是整張，行為跟以前一樣。 */
  flip(h) {
    const L = this.curLayer(); if (!L) return;
    if (!L.v) { toast('這層是隱藏的'); return; }
    const t = this.layerArr(); if (!t) return;
    const sel = this.sel(), r = sel.box(), W = this.doc.w, bpp = t.bpp, arr = t.arr;
    if (!this.begin()) return;
    const copy = arr.slice();
    /* 先把圈住的格子清掉，再把原本的內容鏡到對面——套索圈的不規則形狀也對 */
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) {
      if (!sel.allows(x, y)) continue;
      arr.fill(t.fill, (y * W + x) * bpp, (y * W + x + 1) * bpp);
    }
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) {
      if (!sel.allows(x, y)) continue;
      const tx = h ? 2 * r.x + r.w - 1 - x : x, ty = h ? y : 2 * r.y + r.h - 1 - y;
      const si = (y * W + x) * bpp;
      if (bpp === 4 && !copy[si + 3]) continue;      // 空格不蓋掉落點原本的東西（跟搬動選取一樣）
      arr.set(copy.subarray(si, si + bpp), (ty * W + tx) * bpp);
    }
    const had = sel.has();
    if (had) sel.flip(h);
    this.finish();
    toast((had ? '圈起來的部分' : '這一層') + (h ? '左右' : '上下') + '翻轉了');
  },
  /* 翻轉繪製：跟上面的「翻轉」不一樣——翻轉是整塊掉頭，
     這個是拿畫得比較多的那一半，鏡到另一半去蓋掉它，
     只要畫半邊、一鍵補出對稱的另一半。哪邊當來源不用選，
     自動挑「不透明格子比較多」的那一半。
     有圈起來就只在圈住的範圍裡鏡，沒圈就整層算。 */
  mirrorHalf() {
    const L = this.curLayer(); if (!L) return;
    if (!L.v) { toast('這層是隱藏的'); return; }
    const r = this.sel().box();
    if (r.w < 2) { toast('範圍太窄，鏡不出東西'); return; }
    const w = L.px.width, data = L.px.data, half = r.w / 2;
    let leftN = 0, rightN = 0;
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) {
      if (!data[(y * w + x) * 4 + 3]) continue;
      if (x - r.x < half) leftN++; else rightN++;
    }
    if (!leftN && !rightN) { toast('這塊是空的，沒東西可以鏡'); return; }
    const fromLeft = leftN >= rightN;
    if (!this.begin()) return;
    const copy = data.slice();
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) {
      const onLeft = x - r.x < half;
      if (fromLeft ? onLeft : !onLeft) continue;          // 這半邊是來源，不動它
      const si = (y * w + (r.x + r.w - 1 - (x - r.x))) * 4;
      this.rawPx(L, x, y, [copy[si], copy[si + 1], copy[si + 2], copy[si + 3]]);
    }
    this.finish();
    toast(fromLeft ? '左邊鏡到右邊了' : '右邊鏡到左邊了');
  },
  /* 清空：有圈就只清圈裡，沒圈就整層清掉 */
  clearLayer() {
    const L = this.curLayer(); if (!L) return;
    if (!this.begin()) return;
    this.sel().each((x, y) => this.rawPx(L, x, y, [0, 0, 0, 0]));
    this.finish();
  },
  /* 把一張圖原封不動搬進現在這一層當起稿（一個 px 對一個 px，不做取樣） */
  traceImage(im) {
    const L = this.curLayer(); if (!L || !im) return false;
    const w = this.doc.w, h = this.doc.h;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false;
    g.drawImage(im, 0, 0, w, h);
    const src = g.getImageData(0, 0, w, h).data;
    if (!this.begin()) return false;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      this.rawPx(L, x, y, [src[i], src[i + 1], src[i + 2], src[i + 3]]);
    }
    this.finish();
    return true;
  },

  /* ---------- 調色（色相 / 飽和 / 明度） ----------
     打開時把現在這一層拷一份當底，每次拉都從那份重算，
     所以三根拉桿可以互相疊加，也不會愈拉愈歪。
     收起來的時候才收尾寫進歷史——中途每動一下就記一筆的話，
     復原要按幾十次才回得去。 */

  adjOpen() {
    const L = this.curLayer();
    if (!L) return;
    if (!L.v) { toast('這層是隱藏的'); return; }
    if (!this.begin()) return;
    this._adjBase = L.px.data.slice();
    this._adj = { h: 0, s: 0, v: 0 };
    this.adjSync();
  },
  adjClose() {
    if (!this._adjBase) return;
    if (this._adjRaf) { cancelAnimationFrame(this._adjRaf); this._adjRaf = 0; this.adjApply(); }
    this._sc = null;
    const a = this._adj;
    if (a && (a.h || a.s || a.v)) this.finish();
    else { this.hist().drop(); this.draw(); }            // 什麼都沒動，不要留一筆空的
    this._adjBase = null;
    this._adj = null;
  },
  adjReset() {
    if (!this._adjBase) return;
    this._adj = { h: 0, s: 0, v: 0 };
    this.adjApply();
    this.adjSync();
  },
  adjust(kind, v) {
    if (!this._adjBase) return;
    this._adj[kind] = +v || 0;
    const lab = document.getElementById('pxAdj' + kind.toUpperCase() + 'L');
    if (lab) lab.textContent = this._adj[kind];
    /* 拉桿一秒會送很多次：一楨最多算一次 */
    if (this._adjRaf) return;
    this._adjRaf = requestAnimationFrame(() => { this._adjRaf = 0; this.adjApply(true); });
  },
  /* 按住調色拉桿：先壓好上下層的快取，拉的時候只重疊三張；放開再整張畫一次、更新預覽 */
  adjStart() { if (this._adjBase && !this._sc) this.cacheStroke(); },
  adjEnd() {
    if (this._adjRaf) { cancelAnimationFrame(this._adjRaf); this._adjRaf = 0; if (this._adjBase) this.adjApply(true); }
    this._sc = null;
    this.draw();
    this.drawPreview();
  },
  /* 拉桿和數字對回目前的值（打開、歸零時用） */
  adjSync() {
    for (const k of ['h', 's', 'v']) {
      const K = k.toUpperCase();
      const el = document.getElementById('pxAdj' + K), lab = document.getElementById('pxAdj' + K + 'L');
      if (el) el.value = this._adj[k];
      if (lab) lab.textContent = this._adj[k];
    }
  },
  adjApply(dragging) {
    const L = this.curLayer(); if (!L || !this._adjBase) return;
    const d = this.doc, base = this._adjBase, out = L.px.data;
    const dh = this._adj.h, ds = this._adj.s / 100, dv = this._adj.v / 100;
    const W = d.w, sel = this.sel(), hasSel = sel.has();
    /* 像素畫顏色很少：每種顏色只算一次 HSV，記起來給同色的格子用（大圖快幾十倍） */
    const memo = new Map();
    out.set(base);
    for (let i = 0; i < out.length; i += 4) {
      if (!base[i + 3]) continue;                       // 透明的格子沒有顏色好調
      if (hasSel) { const q = i >> 2; if (!sel.allows(q % W, (q / W) | 0)) continue; }
      const key = (base[i] << 16) | (base[i + 1] << 8) | base[i + 2];
      let rgb = memo.get(key);
      if (!rgb) {
        const hsv = pxRGBtoHSV(base[i], base[i + 1], base[i + 2]);
        rgb = pxHSVtoRGB(
          (hsv[0] + dh + 360) % 360,
          Math.max(0, Math.min(1, hsv[1] + ds)),
          Math.max(0, Math.min(1, hsv[2] + dv)));
        memo.set(key, rgb);
      }
      out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2];
    }
    this._dirtyAdd(0, 0, d.w, d.h);
    this.draw();
    if (!dragging || !this._sc) this.drawPreview();     // 拉著的時候預覽小視窗放開再更新
  },

  /* ---------- 搬動選取的內容 ----------
     從選取範圍裡面按下去拖，就把圈住的像素整塊搬走（原地會空出來）。
     做法是先把那塊「拿起來」：複製一份到 buf，原地清掉，
     再記下清完之後的整層樣子 base。
     拖的時候每一楨都「base 倒回去 + 把 buf 蓋在新位置」，
     這樣不管拖到哪裡都是從同一個起點算，不會愈拖愈糊。 */

  liftSel() {
    const L = this.curLayer();
    if (!L || !L.v) return null;
    const d = this.doc, s = this.sel(), r = s.box(), src = L.px.data;
    const buf = new Uint8ClampedArray(r.w * r.h * 4);
    let any = false;
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const sx = r.x + x, sy = r.y + y;
      if (!s.allows(sx, sy)) continue;
      const si = (sy * d.w + sx) * 4, bi = (y * r.w + x) * 4;
      buf[bi] = src[si]; buf[bi + 1] = src[si + 1]; buf[bi + 2] = src[si + 2]; buf[bi + 3] = src[si + 3];
      if (src[si + 3]) any = true;
    }
    if (!any) return null;                       // 圈到空的，沒東西好搬
    if (!this.begin()) return null;
    s.each((x, y) => this.rawPx(L, x, y, [0, 0, 0, 0]));   // 原地清空
    return { x: r.x, y: r.y, w: r.w, h: r.h, buf, base: L.px.data.slice() };
  },
  /* 整層一起搬（移動工具、沒有選取的時候）：從搬之前的樣子 orig 整塊平移 (dx, dy)。
     搬出畫布的部分就沒了（跟 SAI 一樣）；拖回來之前都還留在 orig 裡，所以拖出去再拖回來不會掉。
     編輯蒙版時搬的是蒙版。 */
  shiftArr(arr, orig, bpp, dx, dy, fill) {
    const w = this.doc.w, h = this.doc.h;
    arr.fill(fill || 0);
    const x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx);
    if (x1 <= x0) return;
    for (let y = 0; y < h; y++) {
      const ty = y + dy; if (ty < 0 || ty >= h) continue;
      arr.set(orig.subarray((y * w + x0) * bpp, (y * w + x1) * bpp), (ty * w + x0 + dx) * bpp);
    }
  },
  layerArr() {
    const L = this.curLayer(); if (!L) return null;
    return (this.maskMode && L.mask) ? { arr: L.mask, bpp: 1, fill: 255 } : { arr: L.px.data, bpp: 4, fill: 0 };
  },
  /* 方向鍵推一下：有選取推選取裡的東西（框也跟著走），沒有就整層推 */
  nudge(dx, dy) {
    const L = this.curLayer();
    if (!L || !L.v) { toast('這層是隱藏的'); return; }
    if (this.sel().has()) {
      const m = this.liftSel(); if (!m) return;
      this.stampSel(m, dx, dy);
      this.sel().shift(dx, dy);
      this.finish();
      return;
    }
    const t = this.layerArr(); if (!t) return;
    if (!this.begin()) return;
    this.shiftArr(t.arr, t.arr.slice(), t.bpp, dx, dy, t.fill);
    this.finish();
  },
  /* 把拿起來的那塊蓋到位移後的位置（先把整層倒回拿起來之後的樣子） */
  stampSel(m, dx, dy) {
    const L = this.curLayer(); if (!L) return;
    const d = this.doc, out = L.px.data;
    /* 畫面只要更新「上一次蓋的地方」和「這次要蓋的地方」 */
    const pdx = m.pdx || 0, pdy = m.pdy || 0;
    this._dirtyAdd(m.x + Math.min(pdx, dx), m.y + Math.min(pdy, dy), m.x + m.w + Math.max(pdx, dx), m.y + m.h + Math.max(pdy, dy));
    this._dirtyAdd(m.x, m.y, m.x + m.w, m.y + m.h);
    m.pdx = dx; m.pdy = dy;
    out.set(m.base);
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
      const bi = (y * m.w + x) * 4;
      if (!m.buf[bi + 3]) continue;
      const tx = m.x + x + dx, ty = m.y + y + dy;
      if (tx < 0 || ty < 0 || tx >= d.w || ty >= d.h) continue;   // 拖出畫布的部分就不要了
      const ti = (ty * d.w + tx) * 4;
      out[ti] = m.buf[bi]; out[ti + 1] = m.buf[bi + 1];
      out[ti + 2] = m.buf[bi + 2]; out[ti + 3] = m.buf[bi + 3];
    }
  },

  /* ---------- 複製 / 剪下 / 貼上 ----------
     複製的是「現在這一層、圈起來的那塊」（沒圈就整張）。
     貼上一律開一個新圖層放在上面，不會蓋掉原本的東西，
     位置也跟複製時一樣，對齊不用自己喬。 */

  copy(quiet) {
    const L = this.curLayer();
    if (!L) return false;
    const d = this.doc, s = this.sel(), r = s.box(), src = L.px.data;
    const out = new Uint8ClampedArray(r.w * r.h * 4);
    let any = false;
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const sx = r.x + x, sy = r.y + y;
      if (!s.allows(sx, sy)) continue;
      const si = (sy * d.w + sx) * 4, oi = (y * r.w + x) * 4;
      out[oi] = src[si]; out[oi + 1] = src[si + 1]; out[oi + 2] = src[si + 2]; out[oi + 3] = src[si + 3];
      if (src[si + 3]) any = true;
    }
    if (!any) { toast('這塊是空的，沒東西可以複製'); return false; }
    PixEd._clip = { x: r.x, y: r.y, w: r.w, h: r.h, data: out };
    if (!quiet) toast(`複製了 ${r.w}×${r.h}`);
    return true;
  },
  /* 剪下＝複製完把原地清掉。清掉是一筆可以復原的編輯。 */
  cut() {
    const L = this.curLayer();
    if (!L) return;
    if (!L.v) { toast('這層是隱藏的'); return; }
    if (!this.copy(true)) return;
    if (!this.begin()) return;
    this.sel().each((x, y) => this.rawPx(L, x, y, [0, 0, 0, 0]));
    this.finish();
    toast(`剪下了 ${PixEd._clip.w}×${PixEd._clip.h}`);
  },
  paste() {
    const c = PixEd._clip;
    if (!c) { toast('還沒複製東西'); return; }
    const d = this.doc;
    const L = this.mkLayer(d.w, d.h, '貼上');
    const dst = L.px.data;
    let any = false;
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
      const tx = c.x + x, ty = c.y + y;
      if (tx < 0 || ty < 0 || tx >= d.w || ty >= d.h) continue;   // 換一張畫布貼可能超出去
      const si = (y * c.w + x) * 4;
      if (!c.data[si + 3]) continue;
      const di = (ty * d.w + tx) * 4;
      dst[di] = c.data[si]; dst[di + 1] = c.data[si + 1];
      dst[di + 2] = c.data[si + 2]; dst[di + 3] = c.data[si + 3];
      any = true;
    }
    if (!any) { toast('貼過來的位置在畫布外'); return; }
    if (this.ly().addMade(L)) toast('貼成新的一層了');
  },

  /* ---------- 鍵盤 ----------
     只在編輯器開著的時候掛，關掉就拔掉，免得在遊戲裡按 Ctrl+Z 也有反應。 */
  bindKeys() {
    if (this._keys) return;
    this._keys = e => {
      if (!this.doc) return;
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;    // 拉桿、輸入框裡不要搶
      /* 移動工具：方向鍵一次推 1 格，壓著 Shift 推 8 格 */
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (this.tool === 'move' && arrows[e.key] && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const n = e.shiftKey ? 8 : 1;
        this.nudge(arrows[e.key][0] * n, arrows[e.key][1] * n);
        return;
      }
      if (!e.ctrlKey && !e.metaKey) return;
      const k = (e.key || '').toLowerCase();
      if (k === 'c') { e.preventDefault(); this.copy(); }
      else if (k === 'x') { e.preventDefault(); this.cut(); }
      else if (k === 'v') { e.preventDefault(); this.paste(); }
      else if (k === 'z') { e.preventDefault(); this.histDo(e.shiftKey ? 1 : -1); }
      else if (k === 'y') { e.preventDefault(); this.histDo(1); }
    };
    document.addEventListener('keydown', this._keys);
  },
  unbindKeys() {
    if (!this._keys) return;
    document.removeEventListener('keydown', this._keys);
    this._keys = null;
  },

  /* 蒙版的加／刪／套用都是「整包換掉」，用 pushOp 記，跟加刪圖層一樣 */
  maskBtn() {
    const L = this.curLayer(); if (!L) return;
    if (!L.mask) this.maskAdd();
    else this.maskEdit(!this.maskMode);
  },
  maskAdd() {
    const L = this.curLayer(); if (!L || L.mask) return;
    const d = this.doc, m = this.blankMask(d.w, d.h);
    this.hist().pushOp(
      () => { L.mask = null; this.maskEdit(false); },
      () => { L.mask = m; this.refreshLayers(); this.draw(); },
    );
    L.mask = m;
    this.maskEdit(true);
    toast('加了蒙版：塗黑遮住、塗白露出來');
  },
  maskDel() {
    const L = this.curLayer(); if (!L || !L.mask) { toast('這層沒有蒙版'); return; }
    const m = L.mask;
    this.hist().pushOp(
      () => { L.mask = m; this.refreshLayers(); this.draw(); },
      () => { L.mask = null; this.refreshLayers(); this.draw(); },
    );
    L.mask = null;
    this.maskEdit(false);
    toast('蒙版丟掉了，被遮住的部分回來了');
  },
  /* 套用：把遮住的效果真的吃進顏色裡，然後把蒙版收掉 */
  maskApply() {
    const L = this.curLayer(); if (!L || !L.mask) { toast('這層沒有蒙版'); return; }
    const before = L.px.data.slice(), m = L.mask;
    const d = L.px.data;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) d[i + 3] = d[i + 3] * m[p] / 255;
    const after = d.slice();
    this.hist().pushOp(
      () => { L.px.data.set(before); L.mask = m; this.refreshLayers(); this.draw(); },
      () => { L.px.data.set(after); L.mask = null; this.refreshLayers(); this.draw(); },
    );
    L.mask = null;
    this.maskEdit(false);
    this.doc.commit();
    toast('蒙版套用進去了');
  },
  /* 剪裁和上鎖都只是一個開關，用 pushOp 記，跟改名字那類一樣 */
  toggleClip() {
    const L = this.curLayer(); if (!L) return;
    if (!L.clip && this.doc.cur() === 0) { toast('最底下這層沒有「下面那層」可以剪裁'); return; }
    const was = !!L.clip;
    this.hist().pushOp(
      () => { L.clip = was; this.refreshLayers(); this.draw(); },
      () => { L.clip = !was; this.refreshLayers(); this.draw(); },
    );
    L.clip = !was;
    this.refreshLayers();
    this.draw();
    this.doc.commit();
    toast(L.clip ? '剪裁開了：只會顯示在下面那層畫過的地方' : '剪裁關了');
  },
  toggleLock() {
    const L = this.curLayer(); if (!L) return;
    const was = !!L.lock;
    this.hist().pushOp(
      () => { L.lock = was; this.refreshLayers(); },
      () => { L.lock = !was; this.refreshLayers(); },
    );
    L.lock = !was;
    this.refreshLayers();
    this.doc.commit();
    toast(L.lock ? '這層鎖起來了，改不動' : '這層解鎖了');
  },

  maskEdit(on) {
    this.maskMode = !!on;
    this.refreshLayers();
    this.refreshTools();
    this.draw();
    this.doc.commit();
  },

  /* ---------- 面板狀態 ---------- */

  /* 再點一次已經選中的「選取」＝ 在方框和套索之間換 */
  setTool(t) {
    if (this.tool === t && t === 'sel') { this.setSelMode(this.selMode === 'rect' ? 'lasso' : 'rect'); return; }
    this.tool = t;
    this._shapePreview = null;
    this.refreshTools();
    const sw = document.getElementById('pxSwAlpha');
    if (sw) sw.classList.toggle('on', t === 'erase');
  },
  setShapeKind(k) { this.shapeKind = k; this.refreshTools(); },
  setShapeFill(f) { this.shapeFill = f; this.refreshTools(); },
  setSmudgeKind(k) { this.smudgeKind = k; this.refreshTools(); },
  setGradKind(k) { this.gradKind = k; this.refreshTools(); },
  setGradDither(v) { this.gradDither = v; this.refreshTools(); },
  /* 終點色：null＝透明；'cur'＝把現在的顏色記成終點色 */
  setGradEnd(v) {
    this.gradEnd = v === 'cur' ? this.color : v;
    if (v === 'cur') toast('終點色設成 ' + this.color + '，換回起點的顏色再拉');
    this.refreshTools();
  },
  toggleLine() { this.line = !this.line; this.refreshTools(); },
  /* 手掌：開著的時候單指拖是平移畫面。兩指拖本來就能平移，
     這顆是給滑鼠和「一隻手拿著手機」的時候用的。 */
  togglePan() {
    this.pan = !this.pan;
    this.refreshTools();
    this.refreshPanBtn();
  },
  refreshPanBtn() {
    const b = document.getElementById('pxPan');
    if (b) b.classList.toggle('on', this.pan);
  },
  setSelMode(m) { this.selMode = m; this.tool = 'sel'; this.refreshTools(); },
  toggleMirror() { this.mirror = !this.mirror; this.refreshTools(); this.draw(); },
  toggleGhost() { this.ghost = !this.ghost; this.refreshTools(); this.draw(); },
  /* 浮出來的那幾個（色環、更多、預覽、調色）一次只開一個，不然會疊在一起 */
  togglePal() { this._popup('pxPal', 'pxExtra', 'pxPrev', 'pxAdj', 'pxTips'); },
  toggleMore() { this._popup('pxExtra', 'pxPal', 'pxPrev', 'pxAdj', 'pxTips'); },
  togglePrev() {
    this._popup('pxPrev', 'pxPal', 'pxExtra', 'pxAdj', 'pxTips');
    this.refreshPrevTabs();
    this.drawPreview();
  },
  toggleAdj() {
    if (this._popup('pxAdj', 'pxPal', 'pxExtra', 'pxPrev', 'pxTips')) this.adjOpen();
  },
  /* 回傳「開起來了沒」。被關掉的那個要通知它收尾（調色要把那一筆寫進歷史）。 */
  _popup(open, ...shut) {
    for (const id of shut) {
      const b = document.getElementById(id);
      if (b && b.classList.contains('on')) { b.classList.remove('on'); this._popupShut(id); }
    }
    const a = document.getElementById(open);
    if (!a) return false;
    const opening = !a.classList.contains('on');
    a.classList.toggle('on', opening);
    if (!opening) this._popupShut(open);
    return opening;
  },
  _popupShut(id) { if (id === 'pxAdj') this.adjClose(); },
  /* 四指點一下（或右上角那顆）：面板全部收起來，只留畫布 */
  toggleFull() {
    const el = document.getElementById('pixed'); if (!el) return;
    el.classList.toggle('pxfull');
    toast(el.classList.contains('pxfull') ? '介面隱藏了：四指點一下叫回來' : '介面回來了');
  },
  /* 整張：縮到塞得下、而且轉回正的（跟 Procreate 快速捏一下一樣） */
  fitView() { if (this._nav && this.doc) this.animView(this.fitZoom(), 0); },
  /* 按鈕縮放：跳到下一級，但用 0.18 秒滑過去，不是一下子跳 */
  zoomBy(d) {
    if (!this._nav || !this.doc) return;
    const from = this._anim ? this._anim.z1 : (this.zoom || 1);
    this.animView(pxZoomStep(from, d, PX_ZOOM_MAX), this._anim ? this._anim.r1 : this.rot);
  },
  rotBy(d) {
    if (!this._nav || !this.doc) return;
    const from = this._anim ? this._anim.r1 : this.rot;
    this.animView(this._anim ? this._anim.z1 : this.zoom, Math.round((from + d) / 15) * 15);
  },
  rotReset() { if (this._nav && this.doc) this.animView(this._anim ? this._anim.z1 : this.zoom, 0); },
  /* 角度收在 -180～180 */
  normRot(r) { r = ((r % 360) + 540) % 360 - 180; return Math.abs(r + 180) < 1e-6 ? 180 : r; },
  /* 平滑地換倍率／角度：畫面中間那一點一路固定不動 */
  animView(z1, r1, ms = 180) {
    const nav = this._nav, wrap = document.getElementById('pxWrap');
    if (!nav || !wrap || !this.doc) return;
    if (this._anim) cancelAnimationFrame(this._anim.raf);
    const z0 = this.zoom || z1, r0 = this.rot;
    r1 = this.normRot(r1);
    let dr = this.normRot(r1 - r0);                // 走近的那一邊轉
    const wr = wrap.getBoundingClientRect(), ax = wr.left + wr.width / 2, ay = wr.top + wr.height / 2;
    const P = this.toDoc(ax, ay), t0 = performance.now();
    const a = this._anim = { z1, r1, raf: 0 };
    const step = now => {
      if (this._anim !== a) return;
      const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);      // 先快後慢
      const z = z0 * Math.pow(z1 / z0, e);                                   // 倍率照比例走，放大縮小一樣順
      nav.view(z, k >= 1 ? r1 : r0 + dr * e, P, ax, ay);
      if (k < 1) a.raf = requestAnimationFrame(step); else this._anim = null;
    };
    a.raf = requestAnimationFrame(step);
  },
  /* 螢幕座標 <-> 圖上的格子（小數）。畫面有轉的時候不能只看外框，要先轉回來 */
  toDoc(X, Y) {
    const cvs = document.getElementById('pxCv'), d = this.doc;
    const r = cvs.getBoundingClientRect(), a = -this.rot * Math.PI / 180;
    const dx = X - (r.left + r.width / 2), dy = Y - (r.top + r.height / 2);
    const ux = dx * Math.cos(a) - dy * Math.sin(a), uy = dx * Math.sin(a) + dy * Math.cos(a);
    return [(ux / cvs.offsetWidth + .5) * d.w, (uy / cvs.offsetHeight + .5) * d.h];
  },
  fromDoc(x, y) {
    const cvs = document.getElementById('pxCv'), d = this.doc;
    const r = cvs.getBoundingClientRect(), a = this.rot * Math.PI / 180;
    const ux = (x / d.w - .5) * cvs.offsetWidth, uy = (y / d.h - .5) * cvs.offsetHeight;
    return [r.left + r.width / 2 + ux * Math.cos(a) - uy * Math.sin(a), r.top + r.height / 2 + ux * Math.sin(a) + uy * Math.cos(a)];
  },
  setView(z, r) {
    this.rot = this.normRot(r || 0);
    this.resize(z);
  },
  brushBy(d) { this.setBrush(this.brush + d); },
  /* fromSlider：是滑桿自己拉的——滑桿可以停在兩格中間（拉起來才順），不要把它拉回格子上 */
  setBrush(n, fromSlider) {
    this.brush = Math.max(PX_BRUSH_MIN, Math.min(PX_BRUSH_MAX, Math.round(n) || 1));
    const el = document.getElementById('pxBrushLab');
    if (el) el.textContent = this.brush;
    const r = document.getElementById('pxBrushRng');
    if (r && !fromSlider) r.value = pxBrushIdx(this.brush) * 10;
  },
  brushHTML() {
    return `<label class="pxsize" title="筆刷大小"><span class="small">大小</span>
      <input type="range" id="pxBrushRng" min="0" max="${(PX_BRUSH_STEPS.length - 1) * 10}" step="1" value="${pxBrushIdx(this.brush) * 10}"
        oninput="PixEd.setBrush(PX_BRUSH_STEPS[Math.round(this.value / 10)], true)">
      <span class="small pkstepv"><b id="pxBrushLab">${this.brush}</b>px</span></label>
      <label class="pxsize" title="筆刷不透明度：同一筆裡每一格只疊一次，要更深就再畫一筆"><span class="small">不透明</span>
      <input type="range" id="pxOpaRng" min="5" max="100" step="1" value="${Math.round(this.brushOpa * 100)}"
        oninput="PixEd.setBrushOpa(this.value)">
      <span class="small pkstepv"><b id="pxOpaLab">${Math.round(this.brushOpa * 100)}</b>%</span></label>`;
  },
  /* 色環拖曳中會一直呼叫這個：只換「目前顏色」那幾格，不重畫面板也不重畫色環 */
  showColor(c) {
    this.color = c;
    const chip = document.getElementById('pxCur'), hex = document.getElementById('pxHex');
    const dot = document.getElementById('pxColDot');
    if (chip) chip.style.background = c;
    if (dot) dot.style.background = c;
    /* 正在那格打字的時候不要插手，不然游標會被推到最後面 */
    if (hex && document.activeElement !== hex) hex.value = c;
  },

  /* 手打色碼。#8b5a2b 或 8b5a2b 都收，打錯就退回原本的顏色。 */
  setHex(v) {
    const t = String(v || '').trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(t)) {
      const hex = document.getElementById('pxHex');
      if (hex) hex.value = this.color;
      toast('色碼要像 #8b5a2b 這樣六碼');
      return;
    }
    this.pickColor('#' + t.toLowerCase());
  },

  /* 取色：按一下進入取色，點畫布取完就自動退出，原本選的工具留著 */
  startPick() {
    this.picking = !this.picking;
    this.refreshPickBtn();
    this.refreshTools();
  },
  refreshPickBtn() {
    const b = document.getElementById('pxPick');
    if (b) b.classList.toggle('on', this.picking);
    this.refreshTools();
  },
  /* 點色票或取色筆選的顏色：色環的指標要跟著跳過去 */
  pickColor(c) {
    PaintKit.setColor(c);
    PaintKit.drawWheel('pxWheel');
    this.showColor(c);
    if (this.tool === 'erase') { this.tool = 'pen'; this.refreshTools(); }
    const sw = document.getElementById('pxSwAlpha');
    if (sw) sw.classList.remove('on');
  },
  /* 選色格裡那顆「透明」：本質就是切去橡皮擦工具——畫透明本來就是
     靠 erase 工具的 ink()（見下面 hexToRGBA 那段），不是靠 this.color，
     所以不用另外發明一種「顏色」，點了就等於按左邊工具列的「擦掉」。 */
  pickTransparent() {
    this.tool = 'erase';
    this.refreshTools();
    const sw = document.getElementById('pxSwAlpha');
    if (sw) sw.classList.add('on');
  },
  extra(i) {
    const box = document.getElementById('pxExtra');
    if (box) box.classList.remove('on');          // 手機上按完就把浮層收起來
    const x = (this.doc.extras ? this.doc.extras() : [])[i];
    if (x) x.act();
  },

  /* 預設倍率：讓整張塞進畫布區，寬和高都要塞得下 */
  fitZoom() {
    const wrap = document.getElementById('pxWrap');
    /* clientWidth 已經扣掉邊框、但含 padding，所以只要再扣掉 padding（左右各 6）。
       多扣的話會差那麼一兩 px，剛好讓 2 倍塞不下、退回 1 倍。 */
    const pad = 12;
    const aw = wrap && wrap.clientWidth > 80 ? wrap.clientWidth - pad : Math.max(240, window.innerWidth - 140);
    const ah = wrap && wrap.clientHeight > 80 ? wrap.clientHeight - pad : Math.max(200, window.innerHeight - 300);
    /* 塞得下的最大一級（大畫布會自動縮小到看得到全貌） */
    const fit = Math.min(aw / this.doc.w, ah / this.doc.h), max = PX_ZOOM_MAX;
    const ok = PX_ZOOMS.filter(v => v <= fit + 1e-9 && v <= max);
    return ok.length ? ok[ok.length - 1] : PX_ZOOMS[0];
  },
  resize(z) {
    const cvs = document.getElementById('pxCv'); if (!cvs) return;
    this.zoom = z;
    /* 內部：整數倍，而且不超過 iPad 的 canvas 面積上限（縮小時就是 1 倍原尺寸）；
       顯示：CSS 縮放到 z 倍——大圖放很大時，超過上限的部分交給 CSS 放大，像素照樣是方的 */
    /* 不會閃的關鍵：縮放當下只改 CSS 顯示大小（很快、不重畫），
       內部倍率要換的話，等手停下來 150ms 才重配一次畫布再重畫。
       內部最多 8 倍——再大交給 CSS 放大，像素一樣是方的，重畫卻輕很多。 */
    const want = Math.max(1, Math.min(8, pxZoomMax(this.doc.w, this.doc.h), Math.ceil(z - 1e-9)));
    const w = Math.round(this.doc.w * z), h = Math.round(this.doc.h * z);
    cvs.style.width = w + 'px'; cvs.style.height = h + 'px';
    /* 轉了角度：外面那個框（pxStage）撐成轉完之後的外接方框，捲動範圍才對；
       畫布本身擺在框的正中間，用 CSS 轉 */
    const st = document.getElementById('pxStage');
    if (st) {
      const a = this.rot * Math.PI / 180, c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a));
      const bw = w * c + h * sn, bh = w * sn + h * c;
      st.style.width = Math.ceil(bw) + 'px'; st.style.height = Math.ceil(bh) + 'px';
      cvs.style.left = (Math.ceil(bw) - w) / 2 + 'px'; cvs.style.top = (Math.ceil(bh) - h) / 2 + 'px';
      cvs.style.transform = this.rot ? `rotate(${this.rot}deg)` : '';
    }
    const lab = document.getElementById('pxZoomLab');
    if (lab) lab.textContent = pxZoomLabel(z);
    const rb = document.getElementById('pxRotLab');
    if (rb) { const d = Math.round(this.rot); rb.textContent = d + '°'; rb.closest('button').classList.toggle('on', d !== 0); }
    const fresh = cvs.width !== this.doc.w * (this._zb || 0) || cvs.height !== this.doc.h * (this._zb || 0);
    clearTimeout(this._zbT);
    if (fresh) { this._setBack(cvs, want); return; }          // 剛打開／換張：馬上配好
    if (want !== this._zb) this._zbT = setTimeout(() => this._setBack(cvs, want), 150);
  },
  _setBack(cvs, zb) {
    if (!this.doc) return;
    this._zb = zb;
    cvs.width = this.doc.w * zb; cvs.height = this.doc.h * zb;
    this.draw();
  },

  hint() {
    if (this.maskMode) return '正在編輯蒙版：塗黑的地方會被遮住，塗白就露出來（顏色本身沒被改掉）。';
    if (this.picking) return '點畫布上任何一格，取那一格疊起來之後看到的顏色。';
    if (this.pan) return '手掌開著：拖曳是移動畫面，不會畫到東西。再按一次手掌就繼續畫。';
    const ln = this.line;
    switch (this.tool) {
      case 'pen':   return ln ? '從起點按住拖到終點放開，畫出一條直線。'
        : '按住拖曳可以連續畫；壓著 Shift 拖就是直線。';
      case 'erase': return ln ? '從起點按住拖到終點放開，擦掉一條直線。'
        : '拖過的地方變回透明；壓著 Shift 拖就是擦直線。';
      case 'sel':   return this.selMode === 'lasso'
        ? '按住沿著形狀繞一圈圈起來；從圈裡面拖，就把圈住的東西整塊搬走。'
        : '拉一個方框把東西框起來；從框裡面拖，就把框住的東西整塊搬走。';
      case 'bucket': return '點一下，把連在一起的同色區域一次填成現在的顏色。';
      case 'move': return this.sel().has()
        ? '拖曳：把選取的那塊整塊搬走（不管從哪裡按下去）。方向鍵一次推 1 格，Shift＋方向鍵 8 格。'
        : '拖曳：整層一起搬（這一層所有東西）。有選取的話只搬選取的那塊。方向鍵一次推 1 格，Shift＋方向鍵 8 格。';
      case 'smudge': return this.smudgeKind === 'blur'
        ? '在要柔化的地方來回塗，顏色會互相暈開。大小看「大小」，強度看下面的拉桿。'
        : '像手指推顏料：從一個顏色往另一個顏色拖，把顏色帶過去。';
      case 'grad': return '從起點按住拖到終點放開：現在的顏色 → ' + (this.gradEnd ? '終點色' : '透明')
        + '。有選取的話只填選取範圍。' + (this.gradEnd ? '' : '要兩色漸層：先選終點的顏色按「終點色」，再換回起點的顏色拉。');
      case 'shape': {
        const k = this.shapeKind === 'circle' ? '圓' : '方';
        const f = this.shapeFill === 'hollow' ? '框' : '塊';
        return `按住拖出一個${k}${f}；壓著 Shift 拖會是正${this.shapeKind === 'circle' ? '圓' : '方形'}。`;
      }
    }
    return '';
  },

  /* ---------- 版面 ---------- */

  /* 整個面板只在開啟 / 換張的時候建一次。
     之後換工具、換顏色都只更新該更新的那一塊，
     不像以前整塊 innerHTML 重來——那樣畫布會閃、捲軸會跳掉。 */
  render() {
    let el = document.getElementById('pixed');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pixed';
      el.className = 'pxed';
      document.body.appendChild(el);
    }
    const d = this.doc;

    const tabs = (d.tabs ? d.tabs() : null) || [];
    const tabHTML = tabs.length
      ? `<span class="pxtabs">${tabs.map(t =>
          `<button class="btn sm ${t.k === d.key ? '' : 'ghost'}" onclick="PixEd.doc.pickTab('${t.k}')">${t.nm}</button>`).join('')}</span>`
      : '';

    /* extras 標了 top 的擺到上面那條（像「還原預設」這種一按就整張重來的，
       擺在底下一排小鈕裡面太容易誤觸） */
    const extras = (d.extras ? d.extras() : []) || [];
    const btn = (x, i) => `<button class="btn ghost sm" onclick="PixEd.extra(${i})">${x.lb}</button>`;
    const extraHTML = extras.map((x, i) => (x.top ? '' : btn(x, i))).join('');
    const topExtraHTML = extras.map((x, i) => (x.top ? btn(x, i) : '')).join('');

    /* 透明（橡皮擦）跟色票放一起，不用特地跑去點左邊工具列——
       畫格紋當底才看得出「這格是透明」，不是隨便一格灰色。 */
    const swAlpha = `<button id="pxSwAlpha" class="pxsw pxswalpha${this.tool === 'erase' ? ' on' : ''}"
      onclick="PixEd.pickTransparent()" title="透明（橡皮擦）"></button>`;
    const sw = swAlpha + (d.palette || []).map(c =>
      `<button class="pxsw" onclick="PixEd.pickColor('${c}')" style="background:${c}"></button>`).join('');

    el.innerHTML = `
      <div class="pxtop${tabs.length ? ' hastabs' : ''}">
        <b class="pxttl">${d.nm}</b>
        ${tabHTML}
        <!-- 常用的幾顆都放上面：手機底下那條靠近系統的返回手勢，
             按到一半很容易就滑出去了 -->
        <span class="pxgrp pxtopacts">
          ${topExtraHTML ? `<span class="pxg">${topExtraHTML}</span><i class="pxsep"></i>` : ''}
          <span id="pxBar" class="pxgrp"></span>
          <button class="btn ghost sm" onclick="PxAssets.open()">素材</button>
          <button class="btn ghost sm" onclick="PixEd.togglePrev()">預覽</button>
          ${d.apply ? '<button class="btn sm pxapply" id="pxApply" onclick="PixEd.applyNow()">套用</button>' : ''}
        </span>
        <button class="pxx" onclick="PixEd.close()" title="關閉">✕</button>
      </div>

      <div class="pxbody">
        <div class="pxside">
          <div class="pxtools" id="pxTools"></div>
          <!-- 手機上這塊就落在工具列右邊那片空白：顏色、筆刷、⋯（調色/蒙版那些少用的）。
               縮放/移動畫面/複製剪下貼上搬到畫布正下方那條（.pxcanvasbar）。 -->
          <div class="pxctl">
            <button class="pxcol" onclick="PixEd.togglePal()" title="顏色">
              <i id="pxColDot" style="background:${this.color}"></i>
            </button>
            <b class="pxhead">筆刷</b>
            ${this.brushHTML()}
            <button class="btn ghost sm pxtipbtn" id="pxTipBtn" onclick="PixEd.toggleTips()" title="筆尖">${this.tipBtnHTML()}</button>
            <button class="pxmore" onclick="PixEd.toggleMore()" title="更多">⋯</button>
          </div>
          <div class="pxpal" id="pxPal">
            <!-- 手機上這兩塊是浮出來的，要有叉叉關掉；電腦上它們是版面的一部分，
                 叉叉會被 CSS 藏起來 -->
            <span class="pxpopx"><button class="pxx" onclick="PixEd.togglePal()" title="收起來">✕</button></span>
            <b class="pxhead">顏色</b>
            ${PaintKit.wheelHTML('pxWheel')}
            <div class="pxsws">${sw}</div>
            <div class="pxcur">
              <span id="pxCur" style="background:${this.color}"></span>
              <input id="pxHex" class="pxhex" maxlength="7" spellcheck="false" value="${this.color}"
                onchange="PixEd.setHex(this.value)"
                onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
              <button class="btn ghost sm pxicon pxpick${this.picking ? ' on' : ''}" id="pxPick"
                onclick="PixEd.startPick()" title="取色">${PaintKit.icon('pick')}</button>
            </div>
          </div>
        </div>

        <div class="pxcanvas">
          <button class="pxunfull" onclick="PixEd.toggleFull()" title="顯示介面">顯示介面</button>
          <div id="pxWrap" class="pxwrap">
            <div id="pxStage" class="pxstage"><canvas id="pxCv" width="16" height="16"></canvas></div>
          </div>
          <!-- 畫布正下方：看畫布時最常要動的——縮放、移動畫面、複製剪下貼上。
               電腦跟手機都放這裡，同一份，不會兩邊各一顆。 -->
          <div class="pxcanvasbar">
            <span class="pxg">
              <i class="pxglab">檢視</i>
              ${PaintKit.stepper(PaintKit.icon('zoom'), 'PixEd.zoomBy', pxZoomLabel(this.zoom || 1), '×', 'pxZoomLab')}
              <button class="btn ghost sm" onclick="PixEd.fitView()" title="整張塞進畫面（也會轉回正的）">整張</button>
              <button class="btn ghost sm pxicon pxrotbtn" onclick="PixEd.rotBy(-15)" title="往左轉 15°（兩指扭也可以轉）">${PaintKit.icon('rotl')}</button>
              <button class="btn ghost sm pxrot${Math.round(this.rot) ? ' on' : ''}" onclick="PixEd.rotReset()" title="轉回正的"><span id="pxRotLab">${Math.round(this.rot)}°</span></button>
              <button class="btn ghost sm pxicon pxrotbtn" onclick="PixEd.rotBy(15)" title="往右轉 15°">${PaintKit.icon('rotr')}</button>
              <button class="btn ghost sm pxicon pxpan${this.pan ? ' on' : ''}" id="pxPan"
                onclick="PixEd.togglePan()" title="移動畫面">${PaintKit.icon('hand')}</button>
            </span>
            <i class="pxsep"></i>
            <span class="pxg">
              <i class="pxglab">剪貼簿</i>
              <button class="btn ghost sm" onclick="PixEd.copy()">複製</button>
              <button class="btn ghost sm" onclick="PixEd.cut()">剪下</button>
              <button class="btn ghost sm" onclick="PixEd.paste()">貼上</button>
            </span>
          </div>
          <div class="pxhint small" id="pxHint">${this.hint()}</div>
        </div>

        <div class="pxlayers" id="pxLy"></div>
        <!-- 拖曳把手（只有寬版面看得到）：右欄寬度、色環高度 -->
        <div class="pxgrip pxgripw" id="pxGripW" title="左右拖：右邊這欄變寬變窄"></div>
        <div class="pxgrip pxgriph" id="pxGripH" title="上下拖：色環和圖層各佔多高"></div>
      </div>

      <!-- 成品預覽：畫布放大好幾倍在畫，很容易畫出一張「放大才好看」的圖。
           一律原尺寸貼，不縮，所以做成按鈕叫出來的小視窗而不是固定欄位。
           它不擋操作，可以一直開著邊畫邊看。 -->
      <!-- 調色：色相／飽和／明度。只動現在這一層，有圈選就只動圈裡。
           拖曳中一直從「打開時的那份」重算，不會愈調愈歪。 -->
      <div class="pxpop pxadjbox" id="pxAdj">
        <div class="pxpophead">
          <b>調色</b>
          <button class="btn ghost sm" onclick="PixEd.adjReset()">歸零</button>
          <button class="pxx" onclick="PixEd.toggleAdj()" title="收起來">✕</button>
        </div>
        <label class="pxadjrow">色相
          <input type="range" min="-180" max="180" value="0" id="pxAdjH"
            onpointerdown="PixEd.adjStart()" onpointerup="PixEd.adjEnd()" onpointercancel="PixEd.adjEnd()"
            oninput="PixEd.adjust('h', this.value)"><b id="pxAdjHL">0</b></label>
        <label class="pxadjrow">飽和
          <input type="range" min="-100" max="100" value="0" id="pxAdjS"
            onpointerdown="PixEd.adjStart()" onpointerup="PixEd.adjEnd()" onpointercancel="PixEd.adjEnd()"
            oninput="PixEd.adjust('s', this.value)"><b id="pxAdjSL">0</b></label>
        <label class="pxadjrow">明度
          <input type="range" min="-100" max="100" value="0" id="pxAdjV"
            onpointerdown="PixEd.adjStart()" onpointerup="PixEd.adjEnd()" onpointercancel="PixEd.adjEnd()"
            oninput="PixEd.adjust('v', this.value)"><b id="pxAdjVL">0</b></label>
        <span class="small">只動現在這一層；有圈起來就只動圈裡面</span>
      </div>

      <!-- 筆尖：像素筆刷集。每顆畫一條示範筆畫，網點長什麼樣子一看就知道 -->
      <div class="pxpop pxtipsbox" id="pxTips">
        <div class="pxpophead">
          <b>筆尖</b>
          <span class="small">網點對齊畫布，疊塗不會亂</span>
          <button class="pxx" onclick="PixEd.toggleTips()" title="收起來">✕</button>
        </div>
        <div class="pxtipgrid">${PX_TIPS.map(t => `
          <button class="pxtip${t.id === this.curTip().id ? ' on' : ''}" data-t="${t.id}" onclick="PixEd.setTip('${t.id}')" title="${t.nm}">
            <canvas class="pxtipcv" data-t="${t.id}" width="20" height="48"></canvas><u>${t.nm}</u></button>`).join('')}
        </div>
      </div>

      <div class="pxpop pxprevbox" id="pxPrev">
        <div class="pxpophead">
          <b>預覽</b>
          <span class="pxprevtabs" id="pxPrevTabs"></span>
          <button class="pxx" onclick="PixEd.togglePrev()" title="收起來">✕</button>
        </div>
        <div class="pxprevwrap"><canvas id="pxPrevCv" width="${d.w}" height="${d.h}"></canvas></div>
        <span class="small" id="pxPrevLab"></span>
      </div>

      <div class="pxbot">
        <span class="pxg pxselg"><i class="pxglab">選取範圍</i><span id="pxSelBar" class="pxgrp"></span></span>
        <i class="pxsep"></i>
        <!-- 電腦上這層是 display:contents，裡面的東西直接攤平排在這條上；
             手機上它整個變成「⋯」拉出來的浮層。同一份 DOM，不用複製兩套。 -->
        <!-- 電腦上這層是 display:contents，裡面的東西直接攤平排在這條上；
             手機上它整個變成「⋯」拉出來的浮層。同一份 DOM，不用複製兩套。
             裡面照用途分組，組跟組之間插一條短豎線，不然十幾顆鈕連成一片找不到東西。 -->
        <span class="pxgrp pxextra" id="pxExtra">
          <span class="pxpopx"><button class="pxx" onclick="PixEd.toggleMore()" title="收起來">✕</button></span>
          <span class="pxg">
            <i class="pxglab">這一層</i>
            <button class="btn ghost sm" onclick="PixEd.toggleAdj()" title="色相、飽和度、明度">調色</button>
            <button class="btn ghost sm" onclick="PixEd.maskApply()">套用蒙版</button>
            <button class="btn ghost sm" onclick="PixEd.maskDel()">刪蒙版</button>
          </span>
          ${extraHTML ? `<i class="pxsep"></i><span class="pxg"><i class="pxglab">畫布</i>${extraHTML}</span>` : ''}
        </span>
        ${d.note ? `<span class="small pxnote">${d.note}</span>` : ''}
      </div>`;

    el.classList.add('on');
    this.refreshTools();
    this.bind();
    this.bindKeys();
    PaintKit.setColor(this.color);
    PaintKit.bindWheel('pxWheel', hex => PixEd.showColor(hex));
    this.refreshPrevTabs();
    this.refreshApply();
    this.refreshBar();
    this.drawTipPreviews();
    this.bindGrips();
  },

  /* 右欄可以拖：寬度（--pxSideW）、色環那塊的高度（--pxPalH）。記在這台裝置上。 */
  bindGrips() {
    const el = document.getElementById('pixed'); if (!el) return;
    const KEY = 'pixel_studio_panel';
    let st = {}; try { st = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
    const apply = () => {
      if (st.w) el.style.setProperty('--pxSideW', st.w + 'px');
      if (st.h) el.style.setProperty('--pxPalH', st.h + 'px');
    };
    apply();
    const drag = (id, fn) => {
      const g = document.getElementById(id); if (!g) return;
      g.addEventListener('pointerdown', e => {
        e.preventDefault(); try { g.setPointerCapture(e.pointerId); } catch (err) {} g.classList.add('on');
        const x0 = e.clientX, y0 = e.clientY, w0 = document.getElementById('pxLy').offsetWidth,
          h0 = document.getElementById('pxPal').offsetHeight;
        const mv = ev => { fn(ev.clientX - x0, ev.clientY - y0, w0, h0); apply(); };
        const up = () => {
          g.classList.remove('on'); g.removeEventListener('pointermove', mv); g.removeEventListener('pointerup', up);
          try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {}
        };
        g.addEventListener('pointermove', mv); g.addEventListener('pointerup', up);
      });
    };
    drag('pxGripW', (dx, dy, w0) => { st.w = Math.max(150, Math.min(Math.round(window.innerWidth * .5), w0 - dx)); });
    drag('pxGripH', (dx, dy, w0, h0) => { st.h = Math.max(60, Math.min(Math.round(window.innerHeight - 220), h0 - dy)); });
  },

  /* 工具列、模式鈕、提示：換工具時只重畫這一塊 */
  refreshTools() {
    const box = document.getElementById('pxTools');
    if (box) {
      const d = this.doc;
      const tools = '<i class="pxsec">工具</i>' + PX_TOOLS.map(([t, ic, lb]) =>
        `<button class="pxtool${this.tool === t && !this.picking ? ' on' : ''}" onclick="PixEd.setTool('${t}')" title="${lb}">
           ${PaintKit.icon(ic)}<u>${lb}</u></button>`).join('') +
        `<button class="pxtool${this.picking ? ' on' : ''}" onclick="PixEd.startPick()" title="取色：點畫布上的一格，拿那個顏色">
           ${PaintKit.icon('pick')}<u>取色</u></button>`;
      /* 模式：直線套在筆／橡皮擦上，方框↔套索套在選取上。
         手機上只留 <i> 的圖示，<u> 的字會被 CSS 收起來，一排才塞得下。 */
      const mode = (on, fn, ic, lb, tip) =>
        `<button class="pxmode${on ? ' on' : ''}" onclick="${fn}" title="${tip}">${PaintKit.icon(ic)}<u>${lb}</u></button>`;
      /* 「畫法」只列現在這個工具用得到的；「輔助」不管哪個工具都能開 */
      const t = this.tool;
      let how = '';
      if (t === 'pen' || t === 'erase') how = mode(this.line, 'PixEd.toggleLine()', 'line', '直線', '直線模式：筆和橡皮擦都會畫成直線');
      else if (t === 'sel') how =
        mode(this.selMode === 'rect', "PixEd.setSelMode('rect')", 'rect', '方框', '拉方框選取') +
        mode(this.selMode === 'lasso', "PixEd.setSelMode('lasso')", 'lasso', '套索', '自由套索選取');
      else if (t === 'shape') how =
        mode(this.shapeKind === 'rect', "PixEd.setShapeKind('rect')", 'rect', '方形', '拉方形色塊') +
        mode(this.shapeKind === 'circle', "PixEd.setShapeKind('circle')", 'circle', '圓形', '拉圓形色塊') +
        mode(this.shapeFill === 'solid', "PixEd.setShapeFill('solid')", 'fillsolid', '實心', '整個填滿') +
        mode(this.shapeFill === 'hollow', "PixEd.setShapeFill('hollow')", 'fillhollow', '空心', '只畫外框');
      else if (t === 'smudge') how =
        mode(this.smudgeKind === 'smudge', "PixEd.setSmudgeKind('smudge')", 'smudge', '塗抹', '手指塗抹：推著顏色走') +
        mode(this.smudgeKind === 'blur', "PixEd.setSmudgeKind('blur')", 'blur', '模糊', '模糊：塗過的地方變柔') +
        `<label class="pxstr" title="強度"><span>強度</span><b>${Math.round(this.smudgeStr * 100)}%</b><input type="range" min="10" max="100" step="1" value="${Math.round(this.smudgeStr * 100)}"
           oninput="PixEd.smudgeStr = this.value / 100; this.previousElementSibling.textContent = this.value + '%'"></label>`;
      else if (t === 'grad') how =
        mode(this.gradKind === 'linear', "PixEd.setGradKind('linear')", 'glinear', '線性', '沿著拉的方向漸變') +
        mode(this.gradKind === 'radial', "PixEd.setGradKind('radial')", 'radial', '放射', '從起點往外一圈一圈漸變') +
        mode(!this.gradDither, 'PixEd.setGradDither(false)', 'smooth', '平滑', '平滑漸變（會多出很多中間色）') +
        mode(this.gradDither, 'PixEd.setGradDither(true)', 'dither', '網點', '網點漸變：只用兩個顏色，像素畫常用') +
        mode(!this.gradEnd, 'PixEd.setGradEnd(null)', 'alpha', '到透明', '現在的顏色漸變到透明') +
        `<button class="pxmode${this.gradEnd ? ' on' : ''}" onclick="PixEd.setGradEnd('cur')"
           title="按一下：把現在的顏色設成終點色"><span class="pxgsw"${this.gradEnd ? ` style="background:${this.gradEnd}"` : ''}></span><u>終點色</u></button>`;
      const aid = (d.mirror ? mode(this.mirror, 'PixEd.toggleMirror()', 'mirror', '對稱', '左右對稱') : '') +
        (d.ghost ? mode(this.ghost, 'PixEd.toggleGhost()', 'ghost', '墊圖', '把原本的圖淡淡墊在底下當參考') : '');
      const modes = `
        <div class="pxmodes">
          ${how ? `<i class="pxsec">畫法</i>${how}` : ''}
          ${aid ? `<i class="pxsec">輔助</i>${aid}` : ''}
        </div>`;
      box.innerHTML = tools + modes;
    }
    const h = document.getElementById('pxHint');
    if (h) h.textContent = this.hint();
    const cvs = document.getElementById('pxCv');
    if (cvs) cvs.style.cursor = this.pan ? 'grab' : 'crosshair';
  },

  /* 只換復原/重做能不能按、選取範圍多大，不動畫布也不重綁事件 */
  refreshBar() {
    const bar = document.getElementById('pxBar');
    if (bar) bar.innerHTML = PaintKit.histHTML(this.hist(), 'PixEd.histDo');
    const sb = document.getElementById('pxSelBar');
    /* 手機上沒選東西就把這排收起來，把高度讓給畫布（CSS 看 .has） */
    if (sb) {
      sb.innerHTML = PaintKit.selHTML(this.sel(), 'PixEd.selDo');
      sb.classList.toggle('has', this.sel().has());
    }
    const h = document.getElementById('pxHint');
    if (h) h.textContent = this.sel().has() ? this.sel().text() : this.hint();
  },

  /* 圖層列要整塊換掉（縮圖是 canvas，innerHTML 換完要重畫） */
  refreshLayers() {
    const box = document.getElementById('pxLy');
    if (box) { box.innerHTML = this.ly().html(); this.ly().thumbs(); }
    this.drawPreview();
    this.refreshApply();
    this.refreshBar();
  },

  /* ---------- 成品預覽 ----------
     畫布放大好幾倍在畫，很容易畫出一張「放大才好看」的圖，
     所以要有個地方看原尺寸。一律 1:1 不縮，放不下就讓小視窗自己捲。

     host 可以給 doc.preview 接手：牆和屋頂就是這樣多出一個「牆＋屋頂」，
     照遊戲裡的相對位置疊起來，看到的才是小屋真正的樣子。 */

  previewList() {
    const d = this.doc;
    if (!d) return [];
    if (d.preview && d.preview.list) return d.preview.list();
    return [{ k: d.key, nm: d.nm }];
  },
  previewMode() {
    const list = this.previewList();
    if (!list.some(x => x.k === this.prevMode)) this.prevMode = (list[0] || {}).k;
    return this.prevMode;
  },
  setPrevMode(k) {
    this.prevMode = k;
    this.refreshPrevTabs();
    this.drawPreview();
  },
  prevOpen() {
    const box = document.getElementById('pxPrev');
    return !!(box && box.classList.contains('on'));
  },
  refreshPrevTabs() {
    const box = document.getElementById('pxPrevTabs');
    if (!box) return;
    const list = this.previewList(), cur = this.previewMode();
    box.innerHTML = list.length < 2 ? '' : list.map(x =>
      `<button class="btn sm ${x.k === cur ? '' : 'ghost'}" onclick="PixEd.setPrevMode('${x.k}')">${x.nm}</button>`).join('');
  },

  /* 不放進 draw()：draw() 一筆畫到底每一楨都會跑，而這裡每次都要把所有圖層
     重疊一次，屋頂 192×192 疊六層會拖慢筆。收筆、復原、圖層有變動時更新就夠，
     而且沒開小視窗就整個不用算。 */
  drawPreview() {
    if (!this.doc || !this.prevOpen()) return;
    const cv = document.getElementById('pxPrevCv');
    if (!cv) return;
    const d = this.doc, k = this.previewMode();

    if (d.preview && d.preview.draw) d.preview.draw(k, cv);
    else {
      if (cv.width !== d.w || cv.height !== d.h) { cv.width = d.w; cv.height = d.h; }
      const g = cv.getContext('2d');
      g.clearRect(0, 0, cv.width, cv.height);
      g.imageSmoothingEnabled = false;
      const s = this.scratch(d.w, d.h), sg = s.getContext('2d');
      const arr = d.list() || [];
      for (let i = 0; i < arr.length; i++) {
        const L = arr[i];
        if (!L.v || L.o <= 0) continue;
        sg.clearRect(0, 0, d.w, d.h);
        this.putLayer(sg, L, d.w, d.h, this.clipBase(arr, i));
        g.globalAlpha = L.o;
        g.globalCompositeOperation = this.blendOf(L);
        g.drawImage(s, 0, 0);
      }
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
    }
    const lab = document.getElementById('pxPrevLab');
    if (lab) lab.textContent = `原尺寸 ${cv.width}×${cv.height}`;
  },

  /* ---------- 套用 ----------
     每畫一筆只存草稿（重整不會掉），但遊戲裡看到的、同步給別人的那一張
     要按「套用」才換。doc.apply 沒給就不會有這顆鈕（料理圖示是按「建立食譜」
     的時候才定案，不需要）。 */
  applyNow() {
    const d = this.doc;
    if (!d || !d.apply) return;
    d.apply.act();
    this.refreshApply();
    this.drawPreview();
  },
  refreshApply() {
    const b = document.getElementById('pxApply');
    if (!b || !this.doc || !this.doc.apply) return;
    const need = this.doc.apply.need();
    b.classList.toggle('ghost', !need);
    b.textContent = need ? '套用' : '已套用';
  },

  /* ---------- 畫 ---------- */

  draw(preview, trail) {
    const cvs = document.getElementById('pxCv'); if (!cvs || !this.doc) return;
    const d = this.doc, a = d.list();
    if (!a || !a.length) return;
    const z = this._zb || 1;                 // 內部畫的倍率（整數）
    const g = cvs.getContext('2d');
    g.clearRect(0, 0, cvs.width, cvs.height);
    g.imageSmoothingEnabled = false;

    /* 參考線：原本的美術淡淡鋪在最底下 */
    if (this.ghost && d.ghost) {
      const base = d.ghost();
      if (base) {
        g.globalAlpha = .22;
        g.drawImage(base, 0, 0, base.naturalWidth || d.w, base.naturalHeight || d.h, 0, 0, cvs.width, cvs.height);
        g.globalAlpha = 1;
      }
    }

    /* 一層一層疊上去。每層都 putImageData 到同一塊離屏再放大貼，
       省得每層都留一張跟畫布一樣大的 canvas。 */
    const s = this.scratch(d.w, d.h), sg = s.getContext('2d');
    const sc = this._sc;
    if (sc && sc.L === a[d.cur()]) {
      /* 畫到一半：下面一張＋這層＋上面一張 */
      if (this._dirty) {
        const r = this._dirty, x0 = Math.max(0, r[0]), y0 = Math.max(0, r[1]);
        const x1 = Math.min(d.w - 1, r[2]), y1 = Math.min(d.h - 1, r[3]);
        if (x1 >= x0 && y1 >= y0) sc.cur.getContext('2d').putImageData(sc.L.px, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
        this._dirty = null;
      }
      if (sc.below) g.drawImage(sc.below, 0, 0, d.w, d.h, 0, 0, cvs.width, cvs.height);
      if (sc.L.v && sc.L.o > 0) {
        g.globalAlpha = sc.L.o; g.globalCompositeOperation = this.blendOf(sc.L);
        g.drawImage(sc.cur, 0, 0, d.w, d.h, 0, 0, cvs.width, cvs.height);
        g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
      }
      if (sc.above) g.drawImage(sc.above, 0, 0, d.w, d.h, 0, 0, cvs.width, cvs.height);
      else for (let i = 0, ab = [sc.L].concat(sc.aboveList); i < sc.aboveList.length; i++) {
        const L = sc.aboveList[i];
        if (!L.v || L.o <= 0) continue;
        sg.clearRect(0, 0, d.w, d.h);
        this.putLayer(sg, L, d.w, d.h, this.clipBase(ab, i + 1));
        g.globalAlpha = L.o; g.globalCompositeOperation = this.blendOf(L);
        g.drawImage(s, 0, 0, d.w, d.h, 0, 0, cvs.width, cvs.height);
      }
    } else {
      for (let i = 0; i < a.length; i++) {
        const L = a[i];
        if (!L.v || L.o <= 0) continue;
        sg.clearRect(0, 0, d.w, d.h);
        this.putLayer(sg, L, d.w, d.h, this.clipBase(a, i));
        g.globalAlpha = L.o;
        g.globalCompositeOperation = this.blendOf(L);
        g.drawImage(s, 0, 0, d.w, d.h, 0, 0, cvs.width, cvs.height);
      }
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    /* 疊好的圖存一份：拉選取框、套索、色塊預覽這些「只是上面多畫幾條線」的時候，
       直接拿這張貼上去就好，不用 20 層重疊一次（以前選取會卡就是這個）。
       畫到一半（走快取那條路）不存，那時候用不到。 */
    if (!sc || sc.L !== a[d.cur()]) {
      let b = this._base;
      if (!b) b = this._base = document.createElement('canvas');
      if (b.width !== cvs.width || b.height !== cvs.height) { b.width = cvs.width; b.height = cvs.height; }
      const bg = b.getContext('2d');
      bg.clearRect(0, 0, b.width, b.height);
      bg.drawImage(cvs, 0, 0);
      this._baseOk = true;
    }
    this._overlay(g, z, preview, trail);
  },
  /* 只重畫上面那層線（選取框、套索、色塊預覽…），底下用存好的圖。
     存好的圖不能用（剛改過像素、換過大小）就老實整張重畫。 */
  drawOverlay(preview, trail) {
    const cvs = document.getElementById('pxCv'); if (!cvs || !this.doc) return;
    const b = this._base;
    if (!this._baseOk || !b || b.width !== cvs.width || b.height !== cvs.height) { this.draw(preview, trail); return; }
    const g = cvs.getContext('2d');
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, cvs.width, cvs.height);
    g.drawImage(b, 0, 0);
    this._overlay(g, this._zb || 1, preview, trail);
  },
  /* 一楨最多一次 */
  overlaySoon(preview, trail) {
    this._ovArgs = [preview, trail];
    if (this._ovRaf) return;
    this._ovRaf = requestAnimationFrame(() => { this._ovRaf = 0; const v = this._ovArgs; this.drawOverlay(v[0], v[1]); });
  },
  _overlay(g, z, preview, trail) {
    const d = this.doc, cvs = g.canvas;
    /* 直線拖曳中的預覽 */
    if (preview) {
      g.globalAlpha = .55;
      g.fillStyle = this.tool === 'erase' ? '#d6cbae' : this.color;
      /* 照筆尖真正會塗到的格子畫，網點筆尖預覽出來也是網點 */
      const seen = new Set();
      for (const [x0, y0] of preview) for (const [x, y] of this.tipCells(x0, y0)) {
        const k = y * 65536 + x; if (seen.has(k)) continue; seen.add(k);
        g.fillRect(x * z, y * z, z, z);
        if (this.mirror) g.fillRect((d.w - 1 - x) * z, y * z, z, z);
      }
      g.globalAlpha = 1;
    }

    /* 色塊拖曳中的預覽：直接照算好的格子畫，不套「筆刷加粗」那一套
       （筆刷加粗是給線用的，色塊本身已經是算好的整片範圍）。 */
    if (this._shapePreview) {
      g.globalAlpha = .6;
      g.fillStyle = this.color;
      for (const [x, y] of this._shapePreview) {
        g.fillRect(x * z, y * z, z, z);
        if (this.mirror) g.fillRect((d.w - 1 - x) * z, y * z, z, z);
      }
      g.globalAlpha = 1;
    }

    /* 格線只在放大到看得清楚時才畫，而且 8 格一條，
       不然 1px 一格會糊成一片 */
    if (z >= 4) {
      g.lineWidth = 1;
      g.strokeStyle = 'rgba(0,0,0,.18)';
      for (let x = 8; x < d.w; x += 8) {
        g.beginPath(); g.moveTo(x * z + .5, 0); g.lineTo(x * z + .5, cvs.height); g.stroke();
      }
      for (let y = 8; y < d.h; y += 8) {
        g.beginPath(); g.moveTo(0, y * z + .5); g.lineTo(cvs.width, y * z + .5); g.stroke();
      }
    }
    /* 對稱模式時把折線畫出來，才知道左右是繞哪一條軸鏡射 */
    if (this.mirror) {
      g.strokeStyle = 'rgba(200,0,120,.85)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(cvs.width / 2, 0); g.lineTo(cvs.width / 2, cvs.height); g.stroke();
      g.lineWidth = 1;
    }
    if (this._selOff) { g.save(); g.translate(this._selOff[0] * z, this._selOff[1] * z); this.sel().draw(g, z); g.restore(); }
    else this.sel().draw(g, z);
    if (trail) this.sel().drawTrail(g, z, trail);
  },

  /* ---------- 輸入 ---------- */

  bind() {
    const cvs = document.getElementById('pxCv'); if (!cvs) return;
    const wrap = document.getElementById('pxWrap');
    /* lineNow：這一筆要不要畫成直線。按下去的當下決定——
       「直線」模式開著、或按下去時壓著 Shift，都算。
       決定完就固定住，畫到一半放開 Shift 不會變回手拉。 */
    let down = false, start = null, selAnchor = null, lasso = null, lineNow = false;
    let moving = null;          // 正在搬動選取的內容
    let shapeStart = null;      // 色塊拖曳的起點
    let grad = null;            // 漸層拖曳中 {a, b, orig}
    let shifting = null;        // 移動工具整層搬動中 {arr, orig, bpp, fill, ox, oy, dx, dy}

    /* 縮放/平移全交給 PaintKit（兩指拖=移動、兩指開合=縮放、Ctrl+滾輪=縮放）。
       要先掛它、再掛下面畫圖用的事件，順序對了 nav.busy 才讀得到。 */
    const nav = this._nav = PaintKit.nav({
      cvs, wrap,
      min: PX_ZOOMS[0], max: () => PX_ZOOM_MAX,   // 顯示倍率不受 iPad 面積上限限制（內部畫的倍率才受，見 resize）
      snap: (z, max) => pxZoomSnap(z, max),
      step: (z, d, max) => pxZoomStep(z, d, max),
      onTap: n => {                 // iPad：兩指點一下復原、三指點一下重做
        if (!this.doc) return;
        const h = this.hist();
        if (n === 2 && h.canUndo()) { this.histDo(-1); this.refreshBar(); toast('復原'); }
        else if (n === 3 && h.canRedo && h.canRedo()) { this.histDo(1); this.refreshBar(); toast('重做'); }
        else if (n >= 4) this.toggleFull();
      },
      getZoom: () => this.zoom,
      getRot: () => this.rot,
      setView: (z, r) => this.setView(z, r),
      toDoc: (x, y) => this.toDoc(x, y),
      fromDoc: (x, y) => this.fromDoc(x, y),
      onViewStart: () => { if (this._anim) { cancelAnimationFrame(this._anim.raf); this._anim = null; } },
      /* 兩指放開時角度離 0／90／180／270 不到 6 度，就吸過去轉正 */
      onPinchEnd: () => {
        const snap = Math.round(this.rot / 90) * 90;
        if (this.rot !== snap && Math.abs(this.rot - snap) < 6) this.animView(this.zoom, snap, 120);
      },
      onQuickPinch: () => { this.fitView(); toast('整張'); },
      resize: z => this.resize(z),
      onGesture: () => {
        if (down) { this.revertStroke(); down = false; start = null; lineNow = false; }
        if (moving) { this._selOff = null; this.revertStroke(); moving = null; }
        if (grad) { this.revertStroke(); grad = null; }
        if (shifting) { this.revertStroke(); shifting = null; }
        selAnchor = null; lasso = null;
        shapeStart = null; this._shapePreview = null;
      },
    });

    const at = ev => {
      const d = this.doc; if (!d) return null;
      const q = this.toDoc(ev.clientX, ev.clientY);
      const x = Math.floor(q[0]), y = Math.floor(q[1]);
      return (x < 0 || y < 0 || x >= d.w || y >= d.h) ? null : [x, y];
    };
    /* 跟 at() 不一樣：滑出畫布外也不放棄，夾回最邊上那一格。
       拉選取框、拉色塊的時候拖到外面，虛線／範圍要貼在邊上，
       不能整個停住或消失——這是 SAI 那種畫圖軟體的標準手感。 */
    const clampPt = ev => {
      const d = this.doc; if (!d) return null;
      const q = this.toDoc(ev.clientX, ev.clientY);
      const x = Math.max(0, Math.min(d.w - 1, Math.floor(q[0])));
      const y = Math.max(0, Math.min(d.h - 1, Math.floor(q[1])));
      return [x, y];
    };
    const ink = () => (this.tool === 'erase' ? [0, 0, 0, 0] : this.hexToRGBA(this.color));
    const drawing = () => this.tool === 'pen' || this.tool === 'erase';

    /* iPad：Apple Pencil 一碰到畫布就自動進「只用筆畫」——
       之後手指單指拖是移動畫面、不會畫到東西，手掌壓著也不會亂畫。
       用過筆的那一刻才切，沒有筆的人照舊用手指畫。 */
    let penDown = false, penAt = 0;   // penAt：最後一次用筆的時間
    let hold = null;            // 單指按住取色的計時
    const dropHold = () => { if (hold) { clearTimeout(hold.t); hold = null; } };
    /* 手指一動、第二根手指落下、放開，都取消「按住取色」 */
    cvs.addEventListener('pointermove', e => {
      if (hold && e.pointerId === hold.id && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10) dropHold();
    });
    cvs.addEventListener('pointerdown', e => { if (hold && e.pointerId !== hold.id) dropHold(); }, true);
    cvs.addEventListener('pointerup', dropHold);
    cvs.addEventListener('pointercancel', dropHold);
    cvs.addEventListener('pointerdown', e => {
      if (!this.doc) return;
      if (e.pointerType === 'pen') {
        penDown = true; penAt = Date.now();
        if (hold) { clearTimeout(hold.t); hold = null; }
        if (nav.busy) nav.drop();
      } else if (e.pointerType === 'touch' && this.pencilOnly) {
        if (penDown || nav.busy) return;       // 筆在畫的時候手掌碰到：不理它
        /* 手掌（接觸面大）、剛放下筆 1.5 秒內的觸碰，都不當成「按住取色」 */
        const palm = (e.width || 0) > 30 || (e.height || 0) > 30 || Date.now() - penAt < 1500;
        /* 單指按住不動＝取色（Procreate 的「觸控並按住」） */
        clearTimeout(hold && hold.t);
        const p0 = at(e);
        hold = p0 && !palm && { id: e.pointerId, x: e.clientX, y: e.clientY, t: setTimeout(() => {
          if (!hold || penDown || Date.now() - penAt < 1500) { hold = null; return; }
          hold = null;
          this.pickAt(p0[0], p0[1]);
          toast('取色：' + this.color);
        }, 600) };
        nav.grab(e);                            // 單指＝移動畫面；第二指落下照樣縮放
        return;
      }
      if (nav.busy) return;
      if (this.pan) { nav.grab(e); return; }
      if (!this.doc.list().length) return;
      const p = at(e); if (!p) return;
      cvs.setPointerCapture(e.pointerId);

      if (this.picking) { this.pickAt(p[0], p[1]); this.picking = false; this.refreshPickBtn(); this.refreshTools(); return; }
      if (this.tool === 'bucket') { this.bucketAt(p[0], p[1]); return; }
      if (this.tool === 'sel') {
        /* 已經有選取、而且是從裡面按下去 → 搬動圈住的東西；
           從外面按下去才是重新框一塊。 */
        if (this.sel().has() && this.sel().allows(p[0], p[1])) {
          const m = this.liftSel();
          if (m) { moving = { m, ox: p[0], oy: p[1], dx: 0, dy: 0 }; this.drawing = true; this.cacheStroke(); this.stampSel(m, 0, 0); this.draw(); return; }
        }
        if (this.selMode === 'lasso') { lasso = [p]; this.drawOverlay(null, lasso); }
        else { selAnchor = p; this.sel().set({ x: p[0], y: p[1], w: 1, h: 1 }); }
        return;
      }
      if (this.tool === 'shape') {
        const L = this.curLayer();
        if (!L || !L.v) { toast('這層是隱藏的'); return; }
        shapeStart = p;
        this._shapePreview = this.shapePixels(p[0], p[1], p[0], p[1], this.shapeKind, this.shapeFill, false);
        this.drawOverlay();
        return;
      }
      /* 移動工具（SAI 那種）：有選取 → 從哪裡按下去都是搬選取的那塊；沒有 → 整層一起搬 */
      if (this.tool === 'move') {
        const L = this.curLayer();
        if (!L || !L.v) { toast('這層是隱藏的'); return; }
        if (this.sel().has()) {
          const m = this.liftSel();
          if (!m) { toast('選取的地方是空的，沒東西好搬'); return; }
          moving = { m, ox: p[0], oy: p[1], dx: 0, dy: 0 };
          this.drawing = true; this.cacheStroke(); this.stampSel(m, 0, 0); this.draw();
          return;
        }
        const t = this.layerArr(); if (!t) return;
        if (!this.begin()) return;
        shifting = { ...t, orig: t.arr.slice(), ox: p[0], oy: p[1], dx: 0, dy: 0 };
        this.drawing = true; this.cacheStroke();
        return;
      }
      if (this.tool === 'grad') {
        const L = this.curLayer();
        if (!L || !L.v) { toast('這層是隱藏的'); return; }
        if (this.maskMode && L.mask) { toast('蒙版上不能拉漸層，先關掉編輯蒙版'); return; }
        if (!this.begin()) return;
        grad = { a: p, b: p, orig: new Uint8ClampedArray(L.px.data) };
        this.drawing = true;
        this.cacheStroke();
        return;
      }
      const smudge = this.tool === 'smudge';
      if (!drawing() && !smudge) return;

      const L = this.curLayer();
      if (!L || !L.v) { toast('這層是隱藏的'); return; }
      if (smudge && this.maskMode && L.mask) { toast('蒙版上不能塗抹，先關掉編輯蒙版'); return; }
      if (!this.begin()) return;
      down = true; start = p;
      this.drawing = true;
      this.cacheStroke();
      if (smudge) { lineNow = false; this.smudgeBegin(p[0], p[1]); return; }
      lineNow = this.line || e.shiftKey;
      if (lineNow) { this.draw([p]); return; }
      this.setPx(p[0], p[1], ink(), this.pressSize(e)); this.drawSoon();
    });

    cvs.addEventListener('pointermove', e => {
      if (nav.busy && e.pointerType !== 'pen') return;
      if (e.pointerType === 'touch' && this.pencilOnly) return;
      if (moving) {
        const p = clampPt(e); if (!p) return;
        const dx = p[0] - moving.ox, dy = p[1] - moving.oy;
        if (dx === moving.dx && dy === moving.dy) return;      // 同一格不用重蓋
        moving.dx = dx; moving.dy = dy;
        this._selOff = [dx, dy];                     // 虛線框跟著東西一起走
        this.stampSel(moving.m, dx, dy);
        this.drawSoon();
        return;
      }
      if (shifting) {
        const q = this.toDoc(e.clientX, e.clientY);
        const dx = Math.floor(q[0]) - shifting.ox, dy = Math.floor(q[1]) - shifting.oy;
        if (dx === shifting.dx && dy === shifting.dy) return;
        shifting.dx = dx; shifting.dy = dy;
        this.shiftArr(shifting.arr, shifting.orig, shifting.bpp, dx, dy, shifting.fill);
        this._dirtyAdd(0, 0, this.doc.w, this.doc.h);
        this.drawSoon();
        return;
      }
      /* 沒在拖的時候：游標滑到選取範圍裡面就換成「可以搬」的樣子。
         不然「從框裡面拖可以搬」這件事完全看不出來。 */
      if (!down && !moving && !selAnchor && !lasso) {
        const hov = at(e);
        const canMove = this.tool === 'sel' && !this.pan && hov
          && this.sel().has() && this.sel().allows(hov[0], hov[1]);
        const want = this.pan ? 'grab' : (canMove ? 'move' : 'crosshair');
        if (cvs.style.cursor !== want) cvs.style.cursor = want;
      }
      if (lasso) {
        const p = clampPt(e); if (!p) return;
        const last = lasso[lasso.length - 1];
        if (last[0] === p[0] && last[1] === p[1]) return;     // 同一格就不用記第二次
        lasso.push(p);
        this.overlaySoon(null, lasso);
        return;
      }
      if (selAnchor) {
        const p = clampPt(e); if (!p) return;
        this.sel().drag(selAnchor, p);
        this.overlaySoon();
        /* 拖的時候只換提示那行字；整排按鈕放開再重畫 */
        const h = document.getElementById('pxHint'); if (h) h.textContent = this.sel().text();
        return;
      }
      if (grad) {
        const p = clampPt(e); if (!p) return;
        grad.b = p;
        if (!this._raf) this._raf = requestAnimationFrame(() => {
          this._raf = 0;
          if (grad) { this.gradRender(grad); this.draw(); }
        });
        return;
      }
      if (shapeStart) {
        const p = clampPt(e); if (!p) return;
        this._shapePreview = this.shapePixels(shapeStart[0], shapeStart[1], p[0], p[1], this.shapeKind, this.shapeFill, e.shiftKey);
        this.overlaySoon();
        return;
      }
      if (!down) return;
      const p = at(e); if (!p) return;
      if (lineNow) { const a0 = start, a1 = p; this._linePrev = linePixels(a0[0], a0[1], a1[0], a1[1]); if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(this._linePrev); }); return; }
      if (this.tool === 'smudge') {
        const pts = linePixels(start[0], start[1], p[0], p[1]);
        for (let k = 1; k < pts.length; k++) this.smudgeStep(pts[k][0], pts[k][1]);
        start = p;
        this.drawSoon();
        return;
      }
      /* 滑得快的時候兩次事件之間會跳好幾格，補一條線才不會畫成虛線 */
      const sz = this.pressSize(e);
      for (const [x, y] of linePixels(start[0], start[1], p[0], p[1])) this.setPx(x, y, ink(), sz);
      start = p;
      this.drawSoon();
    });

    const up = e => {
      if (e.pointerType === 'pen') { penDown = false; penAt = Date.now(); }
      else if (e.pointerType === 'touch' && this.pencilOnly) return;
      if (moving) {
        this.stampSel(moving.m, moving.dx, moving.dy);
        this._selOff = null;
        if (moving.dx || moving.dy) this.sel().shift(moving.dx, moving.dy);   // 框跟著走
        moving = null;
        this.drawing = false;
        if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; }
        this.finish();
        return;
      }
      if (shifting) {
        shifting = null;
        this.drawing = false;
        if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; }
        this.finish();
        return;
      }
      if (lasso) {
        if (lasso.length >= 3) this.sel().lasso(lasso);
        else this.sel().none();                 // 只點一下＝取消選取
        lasso = null;
        this.draw(); this.refreshBar();
        return;
      }
      if (selAnchor) {
        const r = this.sel().r;
        if (r && r.w === 1 && r.h === 1) this.sel().none();   // 沒拖動就當成取消選取
        selAnchor = null;
        this.draw(); this.refreshBar();
        return;
      }
      if (grad) {
        const g = grad; grad = null;
        if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; }
        this.drawing = false;
        g.b = clampPt(e) || g.b;
        if (g.a[0] === g.b[0] && g.a[1] === g.b[1]) { this.revertStroke(); return; }   // 沒拉開＝不算
        this.gradRender(g);
        this.finish();
        return;
      }
      if (shapeStart) {
        const p = clampPt(e) || shapeStart;
        const pts = this.shapePixels(shapeStart[0], shapeStart[1], p[0], p[1], this.shapeKind, this.shapeFill, e.shiftKey);
        shapeStart = null;
        this._shapePreview = null;
        const L = this.curLayer();
        if (L && L.v && pts.length && this.begin()) {
          const rgba = this.hexToRGBA(this.color);
          for (const [x, y] of pts) {
            this.rawPx(L, x, y, rgba);
            if (this.mirror) this.rawPx(L, L.px.width - 1 - x, y, rgba);
          }
          this.finish();
        } else {
          this.draw();
        }
        return;
      }
      if (!down) return;
      if (lineNow) {
        const p = at(e) || start;
        for (const [x, y] of linePixels(start[0], start[1], p[0], p[1])) this.setPx(x, y, ink());
      }
      down = false; start = null; lineNow = false; this._smg = null;
      this.drawing = false;
      if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; }
      this.finish();              // 一筆一存：門面那邊下一楨就會換成新的圖
    };
    cvs.addEventListener('pointerup', up);
    cvs.addEventListener('pointercancel', up);
  },
};
