/* ==========================================================================
   worker.js — 雲端備份（R2：pixeltool-backups）

   網站本身是靜態檔（assets），只有 /api/ 開頭、找不到檔案的路徑才會跑到這裡。

   每台裝置自己產生一組「備份碼」，只存在裝置上；送來的是備份碼的 SHA-256（h），
   不是備份碼本身。h 是 64 個 16 進位字，猜不到——知道 h 才讀得到那一組的作品。
   一張作品一個檔：bak/<h>/<作品id>（gzip 過的 .pxbak，格式見 app.js 的 Backup）。
   刪掉的作品不真的刪，搬到 del/<h>/<作品id>，萬一手滑還救得回來。

     GET    /api/bak/<h>          這組有哪些作品 [{id,nm,upd,w,h,size}]
     GET    /api/bak/<h>/<id>     下載一張
     PUT    /api/bak/<h>/<id>     上傳一張（header：x-nm 名字(encodeURIComponent)、x-upd、x-w、x-h）
     DELETE /api/bak/<h>/<id>     搬到 del/
   ========================================================================== */

const MAX_BYTES = 95 * 1024 * 1024;     // Workers 收的上限是 100MB
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/api\/bak\/([0-9a-f]{64})(?:\/([0-9a-z]{1,40}))?$/);
    if (!m) return env.ASSETS.fetch(req);
    const [, h, id] = m;
    const B = env.BAK;

    if (!id) {
      if (req.method !== 'GET') return json({ err: 'method' }, 405);
      const out = [];
      let cursor;
      do {
        const r = await B.list({ prefix: `bak/${h}/`, cursor, include: ['customMetadata'] });
        for (const o of r.objects) {
          const md = o.customMetadata || {};
          out.push({ id: o.key.slice(h.length + 5), nm: md.nm || '', upd: +md.upd || 0, w: +md.w || 0, h: +md.h || 0, size: o.size });
        }
        cursor = r.truncated ? r.cursor : null;
      } while (cursor);
      return json(out);
    }

    const key = `bak/${h}/${id}`;
    if (req.method === 'GET') {
      const o = await B.get(key);
      if (!o) return json({ err: 'notfound' }, 404);
      return new Response(o.body, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
    }
    if (req.method === 'PUT') {
      const len = +req.headers.get('content-length') || 0;
      if (len > MAX_BYTES) return json({ err: 'too big' }, 413);
      const buf = await req.arrayBuffer();
      if (buf.byteLength > MAX_BYTES) return json({ err: 'too big' }, 413);
      if (buf.byteLength < 10) return json({ err: 'empty' }, 400);
      const hd = k => (req.headers.get(k) || '').slice(0, 200);
      await B.put(key, buf, { customMetadata: { nm: hd('x-nm'), upd: hd('x-upd'), w: hd('x-w'), h: hd('x-h') } });
      return json({ ok: true, size: buf.byteLength });
    }
    if (req.method === 'DELETE') {
      const o = await B.get(key);
      if (o) {
        await B.put(`del/${h}/${id}`, await o.arrayBuffer(), { customMetadata: o.customMetadata });
        await B.delete(key);
      }
      return json({ ok: true });
    }
    return json({ err: 'method' }, 405);
  },
};
