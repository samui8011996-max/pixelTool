# 像素畫工作室

小木屋（game_cabine）裡的 PixEd 像素編輯器，抽出來的獨立版，主要給 iPad 用。

- `js/paintkit.js` `js/editor.js` `js/assets.js`：從 game_cabine 的 17_paintkit / 18_editor / 25_pxassets 複製，iPad 改動處都標了「iPad」
- `js/app.js`：作品集、新畫布、IndexedDB 存檔、doc 物件
- `js/psd.js`：讀 PSD／PSB（保留圖層、名稱、隱藏、不透明度、混合模式、剪裁、蒙版），不靠外部套件
- `editor.css`：從小木屋 index.html 搬來的編輯器樣式；`app.css`：作品集 + iPad 觸控尺寸

## 功能
- 畫布尺寸不限（只受瀏覽器 canvas 上限）
- 筆尖 10 種：方頭、圓頭、柔邊網點、各種密度的網點／格紋（網點對齊畫布，疊塗不亂）；不吃筆壓
- 移動工具（SAI 那種）：拖曳整層一起搬；有選取就只搬選取的那塊（框跟著走）；方向鍵推 1 格、Shift＋方向鍵 8 格
- 筆刷不透明度：筆和橡皮擦都吃；同一筆裡每一格只疊一次，要更深就再畫一筆
- 塗抹工具：手指塗抹（推著顏色走）／模糊，可調強度
- 漸層工具：線性／放射、平滑／網點（只用兩色），漸到透明或終點色；有選取就只填選取範圍
- 匯入 PSD：作品集的「匯入 PSD」（小畫布最多 100 層，1920×1080 約 20 層；讀填滿不透明度、剪裁跟 Photoshop 一樣）；匯出 PSD：素材 → 存成 PSD（保留圖層）
- 家具庫：素材 → 家具庫，`furniture/`（從房間 PSD 拆出來的牆、地板、視窗框、家具…，`data.js` 是清單）
- CabinFun 素材：`furniture/CabinFun/`（魚獲、料理、食材、作物花卉、動物、角色、場景、物件圖示），清單在 `furniture/cabinfun.js`，跟家具庫同一個面板
- 翻轉：選取那排「↔ 左右翻轉」「↕ 上下翻轉」，有圈只翻圈住的（套索形狀也跟著翻），沒圈就整層；編輯蒙版時翻蒙版
- 配色：復古玫瑰（Petal Ivory / Dusty Blush / Muted Rose / Merlot / Black Cherry）

## iPad 手勢（跟 Procreate 一樣）
- 手指不畫圖，畫圖只用 Apple Pencil（電腦用滑鼠照常畫）
- 兩指捏合＝縮放（連續、不卡級距）、兩指扭＝旋轉（扭超過 10° 才開始轉，放開時離正角度 6° 內會吸正）、兩指拖／單指拖＝移動畫面、快速捏一下＝整張塞進畫面並轉正
- 縮放鈕、旋轉鈕（每次 15°，角度鈕按一下轉正）都是滑過去的動畫；觸控板開合／Ctrl+滾輪連續縮放
- 兩指點＝復原、三指點＝重做、四指點＝隱藏／顯示介面
- 單指按住不動＝取色
- 圖層往左滑＝露出 鎖定／複製／刪除（手機橫排版沒有）
- Safari 分享 →「加入主畫面」就是全螢幕 App，離線也能開

## 部署（Cloudflare Workers）
推到 GitHub 的 main 就會自動部署（Workers 專案 pixeltool 連這個 repo，部署指令 `npx wrangler deploy`）。
設定在 `wrangler.jsonc`：整個資料夾當靜態網站；`.assetsignore` 列出不上傳的檔案。
改了檔案記得把 `sw.js` 的 `V` 加一。
