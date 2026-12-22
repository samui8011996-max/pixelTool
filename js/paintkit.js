/* ==========================================================================
   17_paintkit — 像素畫編輯器的零件櫃

   真正的編輯器在 18_editor（PixEd），一套面板畫所有東西。
   這裡放的是它用得到、但各自獨立的小零件，拆開來才好一個一個看。

   裡面的東西：
     nav()        縮放 / 平移（兩指拖 = 移動、兩指開合 = 縮放、Ctrl+滾輪 = 縮放）
     wheel 那組   色環（外圈色相 + 內部飽和度/明度）
     stepper()    ➖ 數字 ➕ 這種小控制項
     hist()       雙向歷史（復原 + 重做）
     sel()        選取：拉框，或自由套索（掃描線填成遮罩）
     layers()     圖層管理

   歷史和選取都只認「一條扁平的陣列」和 index，不認裡面裝什麼，
   所以之後畫布換成別的存法也不用改這裡。

   載入順序無所謂：裡面每個函式都是面板打開時才被呼叫，沒有載入時就要跑的東西。
   ========================================================================== */

/* Bresenham：一條直線要走過哪些格子。
   直線模式用它畫，手拉的時候也用它把兩次事件之間跳掉的格子補起來。 */
function linePixels(x0, y0, x1, y1) {
  const out = [], dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    out.push([x0, y0]);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
  return out;
}

const PaintKit = {

  /* ==========================================================================
     圖示

     不用 emoji：emoji 在每個系統長得不一樣（有的還是彩色的），
     跟遊戲的點陣字 Cubic 11 擺在一起很突兀，而且大小控制不了。
     這裡一律 16x16 的線稿，顏色吃 currentColor，按鈕亮起來時會跟著變。

     手機上工具鈕只留圖示不留字，所以圖示是必要的，不是裝飾。
     ========================================================================== */
  icons: {
    pen:      '<path d="M3 13v-2.5l7.5-7.5 2.5 2.5L5.5 13z"/><path d="M9.5 4l2.5 2.5"/>',
    erase:    '<path d="M3.5 13.5h9"/><path d="M2.5 10l6-6 4 4-5.5 5.5H4z"/><path d="M6 6.5l4 4"/>',
    select:   '<rect x="2.5" y="2.5" width="11" height="11" stroke-dasharray="2.5 2"/>',
    /* 滴管：右上是橡皮球，中間一圈箍，往左下是細玻璃管 */
    pick:     '<path d="M9.4 5.4l2-2a1.56 1.56 0 012.2 2.2l-2 2"/><path d="M8.4 4.4l3.2 3.2"/><path d="M9.8 6.2L4.3 11.7 3 13l1.3-1.3M10 6.2l-5.5 5.5L3 13"/><path d="M9.6 5.8l.6.6-5.7 5.7-1.5.9.9-1.5z"/>',
    /* 手指：指尖朝左下，後面拖兩道抹痕 */
    smudge:   '<path d="M6.2 10.8l5.6-5.6a1.65 1.65 0 012.3 2.3L8.5 13.1a1.63 1.63 0 01-2.3-2.3z"/><path d="M8.9 9.6l1.3 1.3"/><path d="M1.5 12.5c1.4 0 2.6-.5 3.4-1.5M2.5 15c1.4-.2 2.5-.8 3.2-1.7"/>',
    blur:     '<circle cx="8" cy="8" r="5.5" stroke-dasharray="1.6 1.6"/><circle cx="8" cy="8" r="2.4"/>',
    grad:     '<rect x="2.5" y="2.5" width="11" height="11"/><path d="M2.5 2.5h3v11h-3z" fill="currentColor" stroke="none"/><path d="M5.5 2.5h3v11h-3z" fill="currentColor" stroke="none" opacity=".55"/><path d="M8.5 2.5h2.5v11H8.5z" fill="currentColor" stroke="none" opacity=".22"/>',
    glinear:  '<path d="M2.5 3.5v9"/><path d="M2.5 8h10"/><path d="M10 5.2L12.8 8 10 10.8"/>',
    radial:   '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="3.8" fill="currentColor" stroke="none" opacity=".3"/><circle cx="8" cy="8" r="2" fill="currentColor" stroke="none"/>',
    smooth:   '<rect x="2.5" y="4.5" width="11" height="7"/><path d="M2.5 4.5h2v7h-2z" fill="currentColor" stroke="none"/><path d="M4.5 4.5h2v7h-2z" fill="currentColor" stroke="none" opacity=".75"/><path d="M6.5 4.5h2v7h-2z" fill="currentColor" stroke="none" opacity=".5"/><path d="M8.5 4.5h2v7h-2z" fill="currentColor" stroke="none" opacity=".3"/><path d="M10.5 4.5h1.5v7h-1.5z" fill="currentColor" stroke="none" opacity=".12"/>',
    dither:   '<rect x="2.5" y="4.5" width="11" height="7"/><path d="M2.5 4.5h4v7h-4zM6.5 4.5h1.5v1.5H6.5zM6.5 7.5h1.5V9H6.5zM8 6h1.5v1.5H8zM8 9h1.5v1.5H8zM6.5 10h1.5v1.5H6.5zM10.5 6h1.5v1.5h-1.5zM10.5 9h1.5v1.5h-1.5z" fill="currentColor" stroke="none"/>',
    alpha:    '<rect x="2.5" y="2.5" width="11" height="11"/><path d="M2.5 2.5h3.7v3.7H2.5zM9.8 2.5h3.7v3.7H9.8zM6.2 6.2h3.6v3.6H6.2zM2.5 9.8h3.7v3.7H2.5zM9.8 9.8h3.7v3.7H9.8z" fill="currentColor" stroke="none" opacity=".4"/>',
    bucket:   '<path d="M2.5 5.5h9l-1 8h-7z"/><path d="M4.5 5.5a2.5 2.5 0 015 0"/><path d="M13.6 8.6c.8 1.2 1.2 2 1.2 2.5a1.2 1.2 0 01-2.4 0c0-.5.4-1.3 1.2-2.5z"/>',
    hand:     '<path d="M5.5 9.5V4.4a1.2 1.2 0 012.4 0v2.8"/><path d="M7.9 7.2V3.3a1.2 1.2 0 012.4 0v3.9"/><path d="M10.3 7.4V5.1a1.2 1.2 0 012.4 0V10a4.3 4.3 0 01-4.3 4.3H8a3.8 3.8 0 01-3.3-1.9L3.2 9.9a1.2 1.2 0 012-1.3l1.3 1.6"/>',
    line:     '<path d="M4 12L12 4"/><rect x="1.5" y="11.5" width="3" height="3"/><rect x="11.5" y="1.5" width="3" height="3"/>',
    rect:     '<rect x="2.5" y="3.5" width="11" height="9"/>',
    circle:   '<circle cx="8" cy="8" r="5.5"/>',
    fillsolid:'<rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>',
    fillhollow:'<rect x="3" y="3" width="10" height="10" rx="1.5"/>',
    lasso:    '<path d="M8 2.5c3.2 0 5.5 1.8 5.5 4s-2.3 4-5.5 4c-3.2 0-5.5-1.8-5.5-4 0-1.3.8-2.5 2-3.2"/><path d="M6 10.2c0 1.8-.5 2.8-1.3 3.3"/><rect x="3" y="13" width="2.5" height="2.5"/>',
    mirror:   '<path d="M8 1.5v13" stroke-dasharray="2 2"/><path d="M6 4.5L2.5 8 6 11.5z"/><path d="M10 4.5L13.5 8 10 11.5z"/>',
    ghost:    '<rect x="2.5" y="2.5" width="8" height="8" stroke-dasharray="2 2"/><rect x="5.5" y="5.5" width="8" height="8"/>',
    undo:     '<path d="M3 8.5h7a3 3 0 010 6H6"/><path d="M6 5L2.5 8.5 6 12"/>',
    redo:     '<path d="M13 8.5H6a3 3 0 000 6h4"/><path d="M10 5l3.5 3.5L10 12"/>',
    zoom:     '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>',
    eye:      '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/>',
    eyeoff:   '<path d="M3 5.5C1.9 6.7 1.5 8 1.5 8S4 12.5 8 12.5c1.1 0 2.1-.3 3-.8M12.4 10c1.4-1.2 2.1-2 2.1-2S12 3.5 8 3.5c-.7 0-1.4.1-2 .4"/><path d="M2.5 2.5l11 11"/>',
    add:      '<path d="M8 3v10M3 8h10"/>',
    minus:    '<path d="M3 8h10"/>',
    dup:      '<rect x="2.5" y="2.5" width="8" height="8"/><path d="M5.5 13.5h8v-8"/>',
    mergedn:  '<rect x="3.5" y="10.5" width="9" height="3"/><path d="M8 2v6M5.5 5.5L8 8l2.5-2.5"/>',
    mask:     '<rect x="2.5" y="3.5" width="11" height="9"/><path d="M8 3.5v9"/><path d="M8 3.5h5.5v9H8z" fill="currentColor" stroke="none" opacity=".55"/>',
    clip:     '<path d="M8 2.5v5.5"/><path d="M5.5 5.5L8 8l2.5-2.5"/><rect x="3" y="10" width="10" height="3.5"/>',
    lock:     '<rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.6 7V5.1a2.4 2.4 0 014.8 0V7"/>',
    move:     '<path d="M8 1.5v13M1.5 8h13"/><path d="M6 3.5l2-2 2 2M6 12.5l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2"/>',
    rotl:     '<path d="M4.5 6.5A5 5 0 1 1 3 10"/><path d="M2 3.5v3.5h3.5"/>',
    rotr:     '<path d="M11.5 6.5A5 5 0 1 0 13 10"/><path d="M14 3.5v3.5h-3.5"/>',
    trash:    '<path d="M2.5 4.5h11"/><path d="M6 4.5V2.5h4v2"/><path d="M4 4.5l.8 9h6.4l.8-9"/>',
  },
  icon(name) {
    const d = this.icons[name];
    return d ? `<svg class="pxi" viewBox="0 0 16 16" aria-hidden="true">${d}</svg>` : '';
  },

  /* ---------- 縮放 / 平移 ----------
     畫布放大以後會超出外框，電腦可以拉卷軸，手機沒有，所以自己做。

     host 要給：
       cvs, wrap   畫布本人、外面那個 overflow:auto 的框
       getZoom()   現在幾倍
       resize(z)   把 zoom 換成 z：改 canvas 的寬高並重畫（捲軸位置這裡會處理）
       onGesture() 兩指落下時通知 host 把畫到一半的那一筆收回去（可不給）
     回傳的 nav：
       busy        true = 正在比手勢，host 的 pointer 事件要讓開不要畫
       zoomTo(z, ax, ay)   換倍率，ax/ay 是螢幕上的定錨點（不給就以框的中心為準）
       grab(e)     單指平移（「✋ 移動」工具用）

     注意：要先 nav() 再掛 host 自己的 pointerdown，事件才會照這個順序跑，
     host 才讀得到正確的 busy。 */
  nav(o) {
    const cvs = o.cvs, wrap = o.wrap;
    if (!cvs || !wrap) return { busy: false, zoomTo() {}, grab() {} };
    const min = o.min || 1;
    /* iPad 版：上限可以是函式（大畫布放太大會超過 iOS 的 canvas 面積上限，整張變白） */
    const maxOf = () => (typeof o.max === 'function' ? o.max() : (o.max || 16));

    const pts = new Map();          // 現在按著的手指
    let base = null;                // 平移基準：手指中點 + 當時的捲軸位置
    let pinch = null;               // 縮放基準：一開始的兩指距離 + 當時的倍率
    const nav = { busy: false };

    const mid = () => {
      let x = 0, y = 0;
      for (const q of pts.values()) { x += q.x; y += q.y; }
      const n = pts.size || 1;
      return { x: x / n, y: y / n };
    };
    const spread = () => {
      const v = [...pts.values()];
      return v.length < 2 ? 0 : Math.hypot(v[0].x - v[1].x, v[0].y - v[1].y);
    };
    const angle = () => {
      const v = [...pts.values()];
      return v.length < 2 ? 0 : Math.atan2(v[1].y - v[0].y, v[1].x - v[0].x) * 180 / Math.PI;
    };
    const rebase = () => { const m = mid(); base = { x: m.x, y: m.y, sl: wrap.scrollLeft, st: wrap.scrollTop }; };

    const rotOf = () => (o.getRot ? o.getRot() : 0);
    /* 換倍率＋角度（host 有給 toDoc/fromDoc/setView 才能轉）：
       圖上的 P 這一點（沒給就是定錨點底下那一格）換完之後要落在螢幕的 (ax, ay)。
       兩指縮放／旋轉／平移都是這一招：一開始手指中間是圖上哪一點，
       之後不管怎麼開合、扭、拖，那一點都黏在手指中間。 */
    nav.view = (z, r, P, ax, ay) => {
      z = Math.max(min, Math.min(maxOf(), z || min));
      const wr = wrap.getBoundingClientRect();
      if (ax == null) { ax = wr.left + wr.width / 2; ay = wr.top + wr.height / 2; }
      if (!P) P = o.toDoc(ax, ay);
      o.setView(z, r);
      const q = o.fromDoc(P[0], P[1]);
      /* 超出範圍的值瀏覽器會自己夾回去 */
      wrap.scrollLeft += q[0] - ax;
      wrap.scrollTop += q[1] - ay;
      return z;
    };
    /* 換倍率：定錨點對到圖上的哪一個 px，縮完還要停在同一個地方 */
    nav.zoomTo = (z, ax, ay) => {
      z = o.snap ? o.snap(Math.max(min, Math.min(maxOf(), z || min)), maxOf())
                 : Math.max(min, Math.min(maxOf(), Math.round(z) || min));
      const z0 = o.getZoom();
      if (z === z0) return z0;
      if (o.setView) return nav.view(z, rotOf(), null, ax, ay);
      const wr = wrap.getBoundingClientRect(), cr = cvs.getBoundingClientRect();
      if (ax == null) { ax = wr.left + wr.width / 2; ay = wr.top + wr.height / 2; }
      /* 畫布左上角在捲動內容裡的位置（= padding，縮放前後不變） */
      const cl = cr.left - wr.left + wrap.scrollLeft, ct = cr.top - wr.top + wrap.scrollTop;
      const ix = (ax - cr.left) / z0, iy = (ay - cr.top) / z0;
      o.resize(z);
      /* 超出範圍的值瀏覽器會自己夾回去，不用自己算上下限 */
      wrap.scrollLeft = cl + ix * z - (ax - wr.left);
      wrap.scrollTop = ct + iy * z - (ay - wr.top);
      return z;
    };

    nav.grab = e => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      nav.busy = true; pinch = null; rebase();
      cvs.setPointerCapture(e.pointerId);
    };
    /* iPad 版：Apple Pencil 落筆時把手指的平移整個放掉（手掌壓在螢幕上不會拖著畫面跑） */
    nav.drop = () => { pts.clear(); nav.busy = false; base = null; pinch = null; tap = null; };

    /* iPad 版：兩指點一下 = 復原、三指點一下 = 重做（跟 Procreate 一樣）。
       手指沒怎麼動、很快就放開才算「點」，不然就是在縮放/平移。 */
    let tap = null;

    cvs.addEventListener('pointerdown', e => {
      if (e.pointerType === 'pen') return;          // 筆永遠只畫圖，不參與手勢
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size >= 2) {
        const m = mid();
        if (!tap) tap = { t: Date.now(), n: pts.size, x: m.x, y: m.y, moved: false };
        else { tap.n = Math.max(tap.n, pts.size); tap.x = m.x; tap.y = m.y; }
      }
      if (pts.size !== 2) return;
      /* 第二根手指落下：第一根剛剛點下去的那一筆不算數，改成比手勢 */
      if (o.onGesture) o.onGesture();
      if (o.onViewStart) o.onViewStart();
      nav.busy = true;
      rebase();
      const m0 = mid();
      pinch = { d: spread(), z: o.getZoom(), t: Date.now(), last: spread(),
        r: rotOf(), a: angle(), rotOn: false, P: o.toDoc ? o.toDoc(m0.x, m0.y) : null };
    });

    cvs.addEventListener('pointermove', e => {
      if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (tap && pts.size >= 2) { const m = mid(); if (Math.hypot(m.x - tap.x, m.y - tap.y) > 14) tap.moved = true; }
      if (!nav.busy || !base) return;
      /* 連續縮放＋旋轉＋平移：一開始手指中間的那一點一路黏在手指中間。
         扭不到 10 度不算旋轉（單純縮放時手指難免歪一點，不要讓畫面跟著晃） */
      if (pinch && pinch.P && pts.size >= 2) {
        const d = spread(), m = mid();
        pinch.last = d;
        if (pinch.d > 8 && d > 8) {
          let da = ((angle() - pinch.a) % 360 + 540) % 360 - 180;
          if (!pinch.rotOn && Math.abs(da) > 10) { pinch.rotOn = true; pinch.a = angle(); da = 0; }
          nav.view(pinch.z * d / pinch.d, pinch.rotOn ? pinch.r + da : pinch.r, pinch.P, m.x, m.y);
        }
        return;
      }
      /* 先縮放（定錨在手指中點），倍率變了捲軸也跟著變，平移的基準要重抓 */
      if (pinch && pinch.d > 8 && pts.size >= 2) {
        const d = spread();
        pinch.last = d;
        if (d > 8) {
          const m = mid();
          const want = pinch.z * d / pinch.d;
          if ((o.snap ? o.snap(want, maxOf()) : Math.round(want)) !== o.getZoom()) { nav.zoomTo(pinch.z * d / pinch.d, m.x, m.y); rebase(); }
        }
      }
      const m = mid();
      wrap.scrollLeft = base.sl + (base.x - m.x);
      wrap.scrollTop = base.st + (base.y - m.y);
    });

    const up = e => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (!pts.size && tap) {
        const t = tap; tap = null;
        if (!t.moved && Date.now() - t.t < 350 && o.onTap) o.onTap(t.n);
      }
      /* 快速捏一下（Procreate）：很快地兩指往內捏、馬上放開 → 整張塞進畫面 */
      if (pinch && pts.size < 2 && o.onQuickPinch && Date.now() - pinch.t < 400 && pinch.last < pinch.d * .6) {
        pinch = null; o.onQuickPinch();
      } else if (pinch && pts.size < 2 && o.onPinchEnd) o.onPinchEnd();
      if (!nav.busy) return;
      /* 放掉一根手指就重抓基準，畫面才不會跳；手指都離開了才結束 */
      if (pts.size) { rebase(); pinch = null; }
      else { nav.busy = false; base = null; pinch = null; }
    };
    cvs.addEventListener('pointerup', up);
    cvs.addEventListener('pointercancel', up);

    /* 滾輪本來就是捲畫布，所以只接 Ctrl+滾輪（跟其他繪圖軟體一樣） */
    /* 觸控板兩指開合在瀏覽器裡也是 Ctrl+滾輪，一次只送一點點：照量連續縮放才順。
       滑鼠滾輪一格是 100 左右，夾住，一格大約放大 1.3 倍 */
    cvs.addEventListener('wheel', e => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      if (o.setView) {
        if (o.onViewStart) o.onViewStart();
        const dy = Math.max(-100, Math.min(100, e.deltaY * (e.deltaMode === 1 ? 33 : 1)));
        nav.view(o.getZoom() * Math.exp(-dy * .0026), rotOf(), null, e.clientX, e.clientY);
        return;
      }
      const d = e.deltaY < 0 ? 1 : -1;
      nav.zoomTo(o.step ? o.step(o.getZoom(), d, maxOf()) : o.getZoom() + d, e.clientX, e.clientY);
    }, { passive: false });

    return nav;
  },

  /* ---------- ➖ 數字 ➕ ----------
     fn 是一個會被寫進 onclick 的字串，收到 -1 / +1。 */
  stepper(label, fn, val, unit, id) {
    return `<span class="pkstep">
      <span class="small">${label}</span>
      <button class="btn ghost sm pxicon" onclick="${fn}(-1)">${PaintKit.icon('minus')}</button>
      <span class="small pkstepv"><b id="${id}">${val}</b>${unit || ''}</span>
      <button class="btn ghost sm pxicon" onclick="${fn}(1)">${PaintKit.icon('add')}</button>
    </span>`;
  },

  /* ---------- 色環 ----------
     外圈是色相，中間那塊正方形是飽和度（左右）和明度（上下）。
     兩個編輯器共用同一個 hsv，換一邊畫顏色會跟著過去。 */
  W: 132, OUT: 64, IN: 50,
  hsv: { h: 25, s: .72, v: .23 },

  get SQ() { return Math.floor(this.IN * Math.SQRT1_2 * 2) - 2; },

  wheelHTML(id) {
    return `<canvas id="${id}" width="${this.W}" height="${this.W}"
      style="flex:none;touch-action:none;cursor:crosshair"></canvas>`;
  },

  hsv2hex(h, s, v) {
    const f = n => {
      const k = (n + h / 60) % 6;
      return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
    };
    return '#' + [f(5), f(3), f(1)].map(x => x.toString(16).padStart(2, '0')).join('');
  },

  hex2hsv(hex) {
    const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d) {
      if (mx === r) h = ((g - b) / d) % 6;
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
    }
    return { h, s: mx ? d / mx : 0, v: mx };
  },

  /* 外面選了色票 / 取色筆的時候，把環上的指標移到對的位置 */
  setColor(hex) {
    if (hex && /^#[0-9a-f]{6}$/i.test(hex)) this.hsv = this.hex2hsv(hex);
  },

  drawWheel(id) {
    const cv = document.getElementById(id); if (!cv) return;
    const c = cv.getContext('2d'), W = this.W, m = W / 2, SQ = this.SQ;
    c.clearRect(0, 0, W, W);
    for (let a = 0; a < 360; a++) {
      const r0 = (a - .7) * Math.PI / 180, r1 = (a + .7) * Math.PI / 180;
      c.beginPath(); c.arc(m, m, this.OUT, r0, r1); c.arc(m, m, this.IN, r1, r0, true); c.closePath();
      c.fillStyle = `hsl(${a},100%,50%)`; c.fill();
    }
    const sx = m - SQ / 2, sy = m - SQ / 2;
    c.fillStyle = this.hsv2hex(this.hsv.h, 1, 1);
    c.fillRect(sx, sy, SQ, SQ);
    let g = c.createLinearGradient(sx, 0, sx + SQ, 0);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(sx, sy, SQ, SQ);
    g = c.createLinearGradient(0, sy, 0, sy + SQ);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,1)');
    c.fillStyle = g; c.fillRect(sx, sy, SQ, SQ);
    const ring = (x, y, r) => {
      c.beginPath(); c.arc(x, y, r, 0, 7);
      c.strokeStyle = '#000'; c.lineWidth = 3; c.stroke();
      c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke();
    };
    const ha = this.hsv.h * Math.PI / 180, hr = (this.OUT + this.IN) / 2;
    ring(m + Math.cos(ha) * hr, m + Math.sin(ha) * hr, 5);
    ring(sx + this.hsv.s * SQ, sy + (1 - this.hsv.v) * SQ, 5);
  },

  /* onPick(hex) 會在拖曳過程中一直被呼叫，host 自己更新目前顏色的顯示 */
  bindWheel(id, onPick) {
    const cv = document.getElementById(id); if (!cv) return;
    const W = this.W, m = W / 2, SQ = this.SQ, sx = m - SQ / 2, sy = m - SQ / 2;
    let mode = null;
    const at = ev => {
      const r = cv.getBoundingClientRect();
      return [(ev.clientX - r.left) / r.width * W, (ev.clientY - r.top) / r.height * W];
    };
    const upd = (x, y) => {
      if (mode === 'hue') this.hsv.h = (Math.atan2(y - m, x - m) * 180 / Math.PI + 360) % 360;
      else {
        this.hsv.s = Math.max(0, Math.min(1, (x - sx) / SQ));
        this.hsv.v = Math.max(0, Math.min(1, 1 - (y - sy) / SQ));
      }
      this.drawWheel(id);
      onPick(this.hsv2hex(this.hsv.h, this.hsv.s, this.hsv.v));
    };
    cv.addEventListener('pointerdown', e => {
      const [x, y] = at(e), d = Math.hypot(x - m, y - m);
      if (d <= this.OUT && d >= this.IN) mode = 'hue';
      else if (x >= sx && x <= sx + SQ && y >= sy && y <= sy + SQ) mode = 'sv';
      else return;
      cv.setPointerCapture(e.pointerId);
      upd(x, y);
    });
    cv.addEventListener('pointermove', e => { if (mode) { const [x, y] = at(e); upd(x, y); } });
    cv.addEventListener('pointerup', () => { mode = null; });
    cv.addEventListener('pointercancel', () => { mode = null; });
    this.drawWheel(id);
  },

  /* ==========================================================================
     歷史：雙向（復原 + 重做）

     本來兩邊都是「下筆前把整條陣列拷一份丟進堆疊」，屋頂一步就是 147KB，
     所以上限只能開 16 步，而且沒有重做——重做要再留一疊，記憶體會翻倍。

     改成只記差異：一筆畫完比對前後，把「第幾格、之前是什麼、之後是什麼」收起來。
     一般一筆碰到的格子是幾百個，一步幾 KB，所以可以開到 60 步還能雙向。
     b = before、a = after，undo 套 b、redo 套 a，完全對稱。

     get() 要回傳「現在正在畫的那條陣列」。陣列本身會被記在每一筆裡面
     （不是每次都重問 get），所以中途換圖層也不會把差異套到別層上。
     ========================================================================== */
  hist(get, o) {
    o = o || {};
    const max = o.max || 60;
    const h = { past: [], fut: [], _snap: null, _arr: null, _meta: null };
    const copy = a => (a.slice ? a.slice() : Array.prototype.slice.call(a));
    /* 型別陣列要用同一個建構子存值，普通陣列（色碼字串）就用普通陣列 */
    const boxOf = a => (a.constructor === Array ? null : a.constructor);

    /* meta 會原封不動跟著這一筆，undo/redo 時丟回 o.onApply，
       host 可以拿它把畫面切回「當初改的是哪一層」 */
    h.begin = meta => {
      const a = get();
      if (!a) return false;
      h._arr = a; h._snap = copy(a); h._meta = meta || null;
      return true;
    };
    h.drop = () => { h._snap = null; h._arr = null; };
    /* 畫到一半反悔（第二根手指落下）：原地倒回去，不留紀錄 */
    h.cancel = () => {
      if (h._arr && h._snap) for (let i = 0; i < h._arr.length; i++) h._arr[i] = h._snap[i];
      h.drop();
    };
    h.end = () => {
      const a = h._arr, s = h._snap, meta = h._meta;
      h.drop();
      if (!a || !s) return false;
      const idx = [], bv = [], av = [];
      for (let i = 0; i < a.length; i++) if (a[i] !== s[i]) { idx.push(i); bv.push(s[i]); av.push(a[i]); }
      if (!idx.length) return false;
      const T = boxOf(a);
      h.push({ arr: a, meta, i: Int32Array.from(idx), b: T ? T.from(bv) : bv, a: T ? T.from(av) : av });
      return true;
    };

    /* 圖層加/刪/搬這種整包換掉的變動，記不成像素差異，
       改成存兩個函式：b 是倒回去怎麼做、a 是再做一次怎麼做 */
    h.pushOp = (undoFn, redoFn, meta) => h.push({ op: true, meta, b: undoFn, a: redoFn });

    h.push = e => {
      h.past.push(e);
      if (h.past.length > max) h.past.shift();
      h.fut.length = 0;
      if (o.changed) o.changed();
    };

    const apply = (e, side) => {
      if (e.op) { e[side](); }
      else { const a = e.arr, v = e[side]; for (let k = 0; k < e.i.length; k++) a[e.i[k]] = v[k]; }
      if (o.onApply) o.onApply(e.meta);
    };

    h.undo = () => {
      const e = h.past.pop();
      if (!e) { toast('沒有可以復原的了'); return false; }
      apply(e, 'b'); h.fut.push(e);
      if (o.changed) o.changed();
      return true;
    };
    h.redo = () => {
      const e = h.fut.pop();
      if (!e) { toast('沒有可以重做的了'); return false; }
      apply(e, 'a'); h.past.push(e);
      if (o.changed) o.changed();
      return true;
    };
    h.canUndo = () => h.past.length > 0;
    h.canRedo = () => h.fut.length > 0;
    h.clear = () => { h.past.length = 0; h.fut.length = 0; h.drop(); };
    return h;
  },

  /* 復原／重做那兩顆鈕。沒東西可按時變灰（.dis 本來就有） */
  histHTML(h, fn) {
    const off = on => (on ? '' : ' dis');
    return `<button class="btn ghost sm${off(h && h.canUndo())}" onclick="${fn}(-1)">${this.icon('undo')}<u>復原</u></button>
            <button class="btn ghost sm${off(h && h.canRedo())}" onclick="${fn}(1)">${this.icon('redo')}<u>重做</u></button>`;
  },

  /* ==========================================================================
     拉框選取

     只有矩形，因為這兩個編輯器要的是「框一塊起來整片塗掉」，
     不是去背。框起來之後所有的筆都只寫得進框裡（allows() 擋在寫入點）。

     座標單位是「格」：牆/屋頂一格就是 1px，料理圖示一格是一個色塊。
     cols()/rows() 用函式問，因為牆跟屋頂的尺寸不一樣，切換時不用重建。
     ========================================================================== */
  sel(o) {
    /* r    外框（套索模式下是遮罩的外接矩形）
       mask 每格一個 0/1，只有套索會用到；rect 模式是 null
       poly 套索走過的那一圈點，只拿來畫虛線 */
    const s = { r: null, mask: null, poly: null };
    const C = () => o.cols(), R = () => o.rows();

    s.has = () => !!(s.r || s.mask);
    s.allows = (x, y) => {
      if (x < 0 || y < 0 || x >= C() || y >= R()) return false;
      if (s.mask) return !!s.mask[y * C() + x];
      if (!s.r) return true;
      return x >= s.r.x && y >= s.r.y && x < s.r.x + s.r.w && y < s.r.y + s.r.h;
    };
    s.box = () => s.r || { x: 0, y: 0, w: C(), h: R() };

    const wipe = () => { s.mask = null; s.poly = null; };
    s.set = r => { s.r = r; wipe(); if (o.changed) o.changed(); };
    s.all = () => s.set({ x: 0, y: 0, w: C(), h: R() });
    s.none = () => s.set(null);

    /* 拉框中：a 是按下去那一格，b 是現在這一格 */
    s.drag = (a, b) => {
      const x0 = Math.max(0, Math.min(a[0], b[0])), x1 = Math.min(C() - 1, Math.max(a[0], b[0]));
      const y0 = Math.max(0, Math.min(a[1], b[1])), y1 = Math.min(R() - 1, Math.max(a[1], b[1]));
      if (x1 < x0 || y1 < y0) return;
      wipe();
      s.r = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    };

    /* 自由套索：把走過的那一圈點填成遮罩。

       兩步：先把走過的那一圈本身畫出來（Bresenham），再把圈內填滿。
       只做掃描線填色是不夠的——多邊形穿過的是格子中心，最下面和最右邊
       那一排會剛好落在邊上被判成「外面」，圈一個 4x4 只會選到 12 格。
       圈到的那一圈算在選取內，也比較符合手畫的直覺。

       填色用奇偶規則：一列一列跟每一段邊求交點，排序後成對之間就是圈內。 */
    s.lasso = pts => {
      const n = pts.length;
      if (n < 3) { s.none(); return; }
      const W = C(), H = R();
      const mask = new Uint8Array(W * H);
      let x0 = W, y0 = H, x1 = -1, y1 = -1;
      const xs = [];
      for (let y = 0; y < H; y++) {
        const cy = y + .5;
        xs.length = 0;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const ay = pts[j][1] + .5, by = pts[i][1] + .5;
          if ((ay > cy) === (by > cy)) continue;      // 這一段沒有橫跨這一列
          const ax = pts[j][0] + .5, bx = pts[i][0] + .5;
          xs.push(ax + (cy - ay) / (by - ay) * (bx - ax));
        }
        if (xs.length < 2) continue;
        xs.sort((p, q) => p - q);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const a = Math.max(0, Math.ceil(xs[k] - .5));
          const b = Math.min(W - 1, Math.floor(xs[k + 1] - .5));
          for (let x = a; x <= b; x++) mask[y * W + x] = 1;
          if (b >= a) {
            if (a < x0) x0 = a;
            if (b > x1) x1 = b;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
      }
      /* 再補上那一圈本身 */
      for (let i = 0, j = n - 1; i < n; j = i++) {
        for (const [px, py] of linePixels(pts[j][0], pts[j][1], pts[i][0], pts[i][1])) {
          if (px < 0 || py < 0 || px >= W || py >= H) continue;
          mask[py * W + px] = 1;
          if (px < x0) x0 = px;
          if (px > x1) x1 = px;
          if (py < y0) y0 = py;
          if (py > y1) y1 = py;
        }
      }
      if (x1 < x0) { s.none(); return; }              // 整圈都在畫布外
      s.mask = mask;
      s.poly = pts.slice();
      s.r = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
      if (o.changed) o.changed();
    };

    /* 整片塗 / 整片擦都走這裡。掃的是外接矩形，遮罩由 allows() 在寫入時擋，
       所以套索和方框在這裡不用分開處理。 */
    s.each = fn => {
      const r = s.box();
      for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) fn(x, y);
    };

    /* 把整個選取範圍平移（拖動選取內容時框要跟著跑）。
       遮罩要重建一份：直接改 index 會覆蓋到還沒讀的格子。 */
    s.shift = (dx, dy) => {
      if (!s.r) return;
      if (s.mask) {
        const W = C(), H = R(), m = new Uint8Array(W * H);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const sx = x - dx, sy = y - dy;
          if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
          if (s.mask[sy * W + sx]) m[y * W + x] = 1;
        }
        s.mask = m;
        if (s.poly) s.poly = s.poly.map(pt => [pt[0] + dx, pt[1] + dy]);
      }
      s.r = { x: s.r.x + dx, y: s.r.y + dy, w: s.r.w, h: s.r.h };
      if (o.changed) o.changed();
    };

    /* 在自己的外接框裡翻轉（框本身不動，套索的形狀跟著翻）。h=true 左右、false 上下 */
    s.flip = h => {
      if (!s.r) return;
      const r = s.r;
      if (s.mask) {
        const W = C(), m = new Uint8Array(s.mask.length);
        for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) {
          if (!s.mask[y * W + x]) continue;
          const tx = h ? 2 * r.x + r.w - 1 - x : x, ty = h ? y : 2 * r.y + r.h - 1 - y;
          m[ty * W + tx] = 1;
        }
        s.mask = m;
        if (s.poly) s.poly = s.poly.map(pt => h ? [2 * r.x + r.w - 1 - pt[0], pt[1]] : [pt[0], 2 * r.y + r.h - 1 - pt[1]]);
      }
      if (o.changed) o.changed();
    };

    s.count = () => {
      if (!s.mask) return s.r ? s.r.w * s.r.h : C() * R();
      let n = 0;
      for (let i = 0; i < s.mask.length; i++) if (s.mask[i]) n++;
      return n;
    };

    /* 黑白雙線的虛線框：在深色和淺色的圖上都看得見 */
    const stroke2 = (g, path) => {
      g.save();
      g.lineWidth = 1;
      g.setLineDash([]); g.strokeStyle = '#fff'; path(); g.stroke();
      g.setLineDash([4, 4]); g.strokeStyle = '#000'; path(); g.stroke();
      g.restore();
    };
    const polyPath = (g, pts, z, close) => () => {
      g.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = (pts[i][0] + .5) * z, y = (pts[i][1] + .5) * z;
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      }
      if (close) g.closePath();
    };

    s.draw = (g, z) => {
      if (!s.has()) return;
      if (s.poly) { stroke2(g, polyPath(g, s.poly, z, true)); return; }
      stroke2(g, () => { g.beginPath(); g.rect(s.r.x * z - .5, s.r.y * z - .5, s.r.w * z + 1, s.r.h * z + 1); });
    };
    /* 套索拖曳中的預覽，還沒變成遮罩 */
    s.drawTrail = (g, z, pts) => {
      if (!pts || pts.length < 2) return;
      stroke2(g, polyPath(g, pts, z, false));
    };

    s.text = () => {
      if (s.mask) return `套索圈了 ${s.count()} 格，圈外畫不進去`;
      if (s.r) return `選了 ${s.r.w}×${s.r.h}（從 ${s.r.x}, ${s.r.y} 開始），框外畫不進去`;
      return '沒框的話整張都能畫';
    };
    return s;
  },

  /* 選取那一排按鈕。fn 是 host 的前綴，例如 'PixEd.selDo' → PixEd.selDo('fill') */
  selHTML(s, fn) {
    const on = s && s.has();
    return `<button class="btn sm${on ? '' : ' dis'}" onclick="${fn}('fill')">填滿</button>
            <button class="btn ghost sm${on ? '' : ' dis'}" onclick="${fn}('clear')">清除</button>
            <button class="btn ghost sm" onclick="${fn}('all')">全選</button>
            <button class="btn ghost sm${on ? '' : ' dis'}" onclick="${fn}('none')">取消選取</button>
            <button class="btn ghost sm" onclick="${fn}('fliph')" title="${on ? '圈起來的部分' : '整層'}左右翻轉">↔ 左右翻轉</button>
            <button class="btn ghost sm" onclick="${fn}('flipv')" title="${on ? '圈起來的部分' : '整層'}上下翻轉">↕ 上下翻轉</button>`;
  },

  /* ==========================================================================
     圖層

     這裡只管「一疊東西」的加刪搬合併和那排 UI，不碰像素本身，
     真的要生一層空的、拷貝一層、把一層疊到另一層，都問 host 要。

     o 要給：
       list() setList(a)   那個陣列（[0] 是最底下）
       cur() setCur(i)
       make()        生一層空的 → { nm, v:true, o:1, px:<host 的緩衝> }
       clone(L)      拷貝一層
       merge(dst,src,opacity)   把 src 疊進 dst
       thumb(L, canvas)         把一層畫進縮圖 canvas
       hist()        歷史物件（結構變動會 pushOp 進去）
       changed()     重畫 + 存檔
       fn            onclick 前綴，例如 'PixEd.ly()'
       acts()        那排操作鈕後面再接的 HTML（可不給）
       blends        [[代號, 名字]] 混合模式的選項（可不給，不給就不長那一列）
       badge(L, i)   每張圖層卡片裡再加的 HTML（可不給）
       max           最多幾層（預設 6）
     ========================================================================== */
  layers(o) {
    const L = {};
    const list = () => o.list();
    /* 每張畫布上限不一樣（牆 6、料理圖示 4），而且 PixEd 只建一次這個物件，
       所以 max 要用問的，不能在這裡就定下來。 */
    const max = () => (typeof o.max === 'function' ? o.max() : (o.max || 6));

    /* 結構變動：把前後兩份「陣列快照」記起來，undo/redo 就是換回去。
       存的是同一批 layer 物件的參考，所以像素不會被複製兩份。 */
    const op = (label, fn) => {
      const before = list().slice(), beforeCur = o.cur();
      fn();
      const after = list().slice(), afterCur = o.cur();
      o.hist().pushOp(
        () => { o.setList(before.slice()); o.setCur(beforeCur); },
        () => { o.setList(after.slice()); o.setCur(afterCur); },
      );
      o.changed();
    };

    L.add = () => {
      if (list().length >= max()) { toast(`最多 ${max()} 層`); return; }
      op('add', () => {
        const a = list();
        a.splice(o.cur() + 1, 0, o.make());
        o.setCur(o.cur() + 1);
      });
    };
    /* 已經有內容的一層直接插進來（貼上用）。回傳有沒有成功。 */
    L.addMade = made => {
      if (list().length >= max()) { toast(`最多 ${max()} 層`); return false; }
      op('add', () => {
        list().splice(o.cur() + 1, 0, made);
        o.setCur(o.cur() + 1);
      });
      return true;
    };
    L.dup = () => {
      if (list().length >= max()) { toast(`最多 ${max()} 層`); return; }
      op('dup', () => {
        const a = list(), src = a[o.cur()];
        if (!src) return;
        const n = o.clone(src);
        n.nm = src.nm + ' 複本';
        a.splice(o.cur() + 1, 0, n);
        o.setCur(o.cur() + 1);
      });
    };
    L.del = () => {
      if (list().length <= 1) { toast('至少要留一層'); return; }
      op('del', () => {
        list().splice(o.cur(), 1);
        o.setCur(Math.max(0, o.cur() - 1));
      });
    };
    /* d = +1 往上疊、-1 往下 */
    L.move = (i, d) => {
      const a = list(), j = i + d;
      if (j < 0 || j >= a.length) return;
      op('move', () => {
        const [x] = a.splice(i, 1);
        a.splice(j, 0, x);
        if (o.cur() === i) o.setCur(j);
        else if (o.cur() === j) o.setCur(i);
      });
    };
    L.mergeDown = () => {
      const i = o.cur();
      if (i === 0) { toast('底下沒有圖層了'); return; }
      const a = list(), top = a[i], bot = a[i - 1];
      /* 不要直接改 bot 的像素——那樣倒不回來。
         另外生一層「合併後的」把原來兩層換掉，undo 換回陣列就還原了。 */
      const merged = o.clone(bot);
      o.merge(merged, top, top.o);
      merged.nm = bot.nm;
      op('merge', () => {
        a.splice(i - 1, 2, merged);
        o.setCur(i - 1);
      });
    };
    L.toggle = i => {
      const x = list()[i]; if (!x) return;
      const was = x.v;
      o.hist().pushOp(() => { x.v = was; o.changed(); }, () => { x.v = !was; o.changed(); });
      x.v = !was;
      o.changed();
    };
    L.rename = i => {
      const x = list()[i]; if (!x) return;
      const v = prompt('圖層名字', x.nm);
      if (v == null) return;
      const was = x.nm, now = v.trim().slice(0, 10) || '圖層';
      o.hist().pushOp(() => { x.nm = was; o.changed(); }, () => { x.nm = now; o.changed(); });
      x.nm = now;
      o.changed();
    };
    L.opacity = v => {
      const x = list()[o.cur()]; if (!x) return;
      x.o = Math.max(0, Math.min(1, v / 100));
      const lab = document.getElementById('pkOpaLab');
      if (lab) lab.textContent = Math.round(x.o * 100) + '%';
      o.changed(true);                 // true = 拖曳中，先不要寫進歷史
    };
    L.opacityDone = v => {
      L.opacityEnd();
      const x = list()[o.cur()]; if (!x) return;
      const now = Math.max(0, Math.min(1, v / 100));
      const was = L._opaWas == null ? now : L._opaWas;
      L._opaWas = null;
      if (was === now) return;
      o.hist().pushOp(() => { x.o = was; o.changed(); }, () => { x.o = now; o.changed(); });
      o.changed();
    };
    /* 拉不透明度的時候 host 可以先把上下層壓成快取（o.slideStart），拉的過程就不用整疊重畫；
       放開（或點一下沒拉）一定要收掉（o.slideEnd），不然之後畫面會拿舊的快取來畫 */
    L.opacityStart = () => {
      const x = list()[o.cur()]; if (x && L._opaWas == null) L._opaWas = x.o;
      if (o.slideStart && !L._sliding) { L._sliding = true; o.slideStart(); }
    };
    L.opacityEnd = () => { if (L._sliding) { L._sliding = false; if (o.slideEnd) o.slideEnd(); } };
    /* Ctrl/Cmd+點：不是切換圖層，是把「所有可見圖層疊起來的實際內容」框成
       選取範圍（見 o.selectAllLayers，host 沒給就當沒這個功能，照舊切圖層）。 */
    L.pick = (i, ev) => {
      if (ev && (ev.ctrlKey || ev.metaKey) && o.selectAllLayers) { o.selectAllLayers(); return; }
      o.setCur(i); o.changed();
    };
    /* 混合模式：只是換一個字串，跟改名字同一類，用 pushOp 記 */
    L.setBlend = v => {
      const x = list()[o.cur()]; if (!x) return;
      const was = x.blend || 'normal';
      if (was === v) return;
      o.hist().pushOp(() => { x.blend = was; o.changed(); }, () => { x.blend = v; o.changed(); });
      x.blend = v;
      o.changed();
    };

    /* 上面的排在前面，所以列表要倒過來畫。

       改名字是名字旁邊那顆小鉛筆，不是掛在名字那一塊——
       名字在卡片上佔的面積很大，掛在它身上的話點一下圖層就會跳出改名字，
       想單純切換圖層反而做不到。 */
    L.html = () => {
      const a = list(), cur = o.cur(), f = o.fn;
      const rows = a.map((x, i) => `
        <div class="pklay${i === cur ? ' on' : ''}" onclick="${f}.pick(${i}, event)" title="按住 Ctrl／Cmd 點：選取所有圖層疊起來的內容">
          <button class="pkeye" onclick="event.stopPropagation();${f}.toggle(${i})">${PaintKit.icon(x.v ? 'eye' : 'eyeoff')}</button>
          <canvas class="pkthumb" data-i="${i}"></canvas>
          <span class="pknm">
            <span class="pknmtx">${String(x.nm).replace(/[<>&"']/g, '')}</span>
            <button class="pkedit" onclick="event.stopPropagation();${f}.rename(${i})"
              title="改名字">${PaintKit.icon('pen')}</button>
            <i>${Math.round(x.o * 100)}%</i>
          </span>
          ${o.badge ? o.badge(x, i) : ''}
          <span class="pkmv">
            <button onclick="event.stopPropagation();${f}.move(${i},1)">▲</button>
            <button onclick="event.stopPropagation();${f}.move(${i},-1)">▼</button>
          </span>
          <span class="pkswipe">
            ${o.lock ? `<button class="pkswlock" onclick="event.stopPropagation();${f}.swipeAct(${i},'lock')">${x.lock ? '解鎖' : '鎖定'}</button>` : ''}
            <button class="pkswdup" onclick="event.stopPropagation();${f}.swipeAct(${i},'dup')">複製</button>
            <button class="pkswdel" onclick="event.stopPropagation();${f}.swipeAct(${i},'del')">刪除</button>
          </span>
        </div>`).reverse().join('');
      const opa = Math.round(((a[cur] && a[cur].o) != null ? a[cur].o : 1) * 100);
      return `<div class="pkhead"><b>圖層</b>
          <span class="pkacts">
            <button onclick="${f}.add()" title="新增">${PaintKit.icon('add')}</button>
            <button onclick="${f}.dup()" title="複製">${PaintKit.icon('dup')}</button>
            <button onclick="${f}.mergeDown()" title="併到下層">${PaintKit.icon('mergedn')}</button>
            <button onclick="${f}.del()" title="刪除">${PaintKit.icon('trash')}</button>
            ${o.acts ? o.acts() : ''}
          </span></div>
        <div id="pkLayers">${rows}</div>
        <label class="pkopa">不透明
          <input type="range" min="0" max="100" value="${opa}"
            onpointerdown="${f}.opacityStart()"
            onpointerup="${f}.opacityEnd()" onpointercancel="${f}.opacityEnd()" onblur="${f}.opacityEnd()"
            oninput="${f}.opacity(this.value)"
            onchange="${f}.opacityDone(this.value)">
          <b id="pkOpaLab">${opa}%</b>
        </label>
        ${(o.blends || []).length ? `<label class="pkblend">模式
          <select onchange="${f}.setBlend(this.value)">
            ${o.blends.map(b => `<option value="${b[0]}"${
              (a[cur] && (a[cur].blend || 'normal')) === b[0] ? ' selected' : ''}>${b[1]}</option>`).join('')}
          </select></label>` : ''}`;
    };

    /* 左滑圖層露出來的那排鈕（跟 Procreate 一樣：鎖定／複製／刪除） */
    L.swipeAct = (i, act) => {
      const x = list()[i]; if (!x) return;
      o.setCur(i);
      if (act === 'del') {
        if (list().length <= 1) { toast('至少要留一層'); o.changed(); return; }
        L.del(); toast(`刪掉了「${String(x.nm).replace(/[<>&"']/g, '')}」，按復原可以拿回來`);
      } else if (act === 'dup') L.dup();
      else if (act === 'lock' && o.lock) o.lock();
      else o.changed();
    };
    /* 左滑：手指（或筆、滑鼠）在圖層卡片上往左拖，右邊滑出一排鈕。
       往上下拖照常是捲列表（卡片設了 touch-action: pan-y）。
       手機版圖層是橫排的（左右捲），那裡不做左滑，免得跟捲動打架。 */
    L.bindSwipe = box => {
      const cs = getComputedStyle(box);
      if (cs.display.includes('flex') && cs.flexDirection.startsWith('row')) return;
      const closeAll = except => box.querySelectorAll('.pklay.pkopen').forEach(r => { if (r !== except) r.classList.remove('pkopen'); });
      let g = null, quiet = 0;
      /* 滑完放開、或點一下把滑開的收回去，瀏覽器可能會補一個 click：
         0.4 秒內的 click 擋掉，不然會被當成點圖層。
         （不能用 once 的監聽——有時候根本沒有 click，它就會留著吃掉下一次真的點擊） */
      box.addEventListener('click', ev => {
        if (Date.now() < quiet) { ev.stopPropagation(); ev.preventDefault(); }
      }, true);
      box.addEventListener('pointerdown', e => {
        const row = e.target.closest('.pklay');
        if (!row || e.target.closest('.pkswipe')) return;
        const pn = row.querySelector('.pkswipe'); if (!pn) return;
        g = { row, pn, id: e.pointerId, x: e.clientX, y: e.clientY, w: pn.offsetWidth, base: row.classList.contains('pkopen') ? -pn.offsetWidth : 0, on: false, off: 0 };
      });
      box.addEventListener('pointermove', e => {
        if (!g || e.pointerId !== g.id) return;
        const dx = e.clientX - g.x, dy = e.clientY - g.y;
        if (!g.on) {
          if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { g = null; return; }   // 是在捲列表
          if (Math.abs(dx) < 10) return;
          g.on = true; closeAll(g.row);
          g.row.classList.add('pkdrag');
          try { g.row.setPointerCapture(e.pointerId); } catch (err) {}
        }
        g.off = Math.max(-g.w, Math.min(0, g.base + dx));
        g.row.style.setProperty('--sw', (g.w + g.off) + 'px');
        e.preventDefault();
      });
      const end = e => {
        if (!g || e.pointerId !== g.id) return;
        const t = g; g = null;
        if (!t.on) {
          /* 點一下已經滑開的那張：先收回去，不要當成切換圖層 */
          if (t.row.classList.contains('pkopen')) {
            t.row.classList.remove('pkopen');
            quiet = Date.now() + 400;
          }
          return;
        }
        t.row.classList.remove('pkdrag');
        t.row.style.removeProperty('--sw');
        t.row.classList.toggle('pkopen', t.off < -t.w / 2);
        quiet = Date.now() + 400;
      };
      box.addEventListener('pointerup', end);
      box.addEventListener('pointercancel', end);
    };

    /* 面板重畫完要補縮圖（canvas 的內容不會跟著 innerHTML 一起來） */
    L.thumbs = () => {
      const box = document.getElementById('pkLayers');
      if (!box) return;
      if (!box._sw) {
        box._sw = 1; L.bindSwipe(box);
        /* 列表每次都整塊重畫，捲到哪裡要自己記著補回去，
           不然點一下圖層、刪一層，列表就跳回最上面 */
        if (L._scrollY) box.scrollTop = L._scrollY;
        box.addEventListener('scroll', () => { L._scrollY = box.scrollTop; }, { passive: true });
      }
      box.querySelectorAll('canvas.pkthumb').forEach(c => {
        const x = list()[+c.dataset.i];
        if (x) o.thumb(x, c);
      });
    };
    return L;
  },
};
