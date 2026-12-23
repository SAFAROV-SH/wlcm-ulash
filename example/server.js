// Ishlaydigan NAMUNA: to'lov yaratish → webhook yoki polling → balans (faqat bir marta).
// Haqiqiy loyihada data/db.json o'rniga o'z bazangiz, userId o'rniga kirgan foydalanuvchi bo'ladi.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import * as w from '../wlcm.js';

w.loadEnv();
const FILE = process.env.DB_FILE || path.join(w.DIR, 'data/db.json');
fs.mkdirSync(path.dirname(FILE), { recursive: true });
const db = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { seq: 0, orders: {}, balances: {} };
const save = () => w.writeSafe(FILE, JSON.stringify(db, null, 2));
const SITE = (process.env.SITE_URL || 'https://example.com').replace(/\/+$/, '');
const DAY = 86_400_000;

export async function createPayment(userId, sum, provider) {
  const id = ++db.seq;
  const o = db.orders[id] = { id, userId: String(userId), sum, provider, status: 'pending', wlcmId: null, at: Date.now() };
  save(); // WLCM'ga murojaatdan oldin
  try {
    const r = await w.checkout({ externalId: `order-${id}`, sum, provider, returnUrl: `${SITE}/` });
    o.wlcmId = r.orderId; save();
    return { id, url: r.url };
  } catch (e) { o.status = 'failed'; save(); throw e; }
}

// Webhook ham, polling ham shu yerga keladi. Holat va balans birga yoziladi: takror kelsa ikkinchi marta qo'shilmaydi.
export function settle(wlcmId, state) {
  const o = Object.values(db.orders).find((x) => x.wlcmId === Number(wlcmId));
  if (!o) return false;
  if (state === w.STATE.SUCCESS && o.status !== 'paid' && o.status !== 'refunded') {
    o.status = 'paid'; o.paidAt = Date.now();
    db.balances[o.userId] = (db.balances[o.userId] || 0) + o.sum; // summa O'ZIMIZNING yozuvdan
    save();
    console.log(`to'landi #${o.id}: ${o.sum} so'm → ${o.userId}`);
  } else if (state < 0 && o.status === 'paid') {
    o.status = 'refunded'; save();
    console.error(`DIQQAT #${o.id}: to'lov qaytarildi, pul balansga yozilgan edi. Qo'lda tekshiring.`);
  } else if (state < 0 && o.status === 'pending') { o.status = 'cancelled'; save(); }
  return true;
}

// Webhook kelmasa ham to'lov topiladi: 15 soniyada bir, 24 soatgacha
let busy = false;
export async function sweep() {
  if (busy) return;
  busy = true;
  try {
    for (const o of Object.values(db.orders).filter((x) => x.status === 'pending' && x.wlcmId && Date.now() - x.at < DAY)) {
      try {
        const s = await w.orderStatus(o.wlcmId);
        if (s.paid) settle(o.wlcmId, w.STATE.SUCCESS); else if (s.cancelled) settle(o.wlcmId, w.STATE.CANCELLED);
      } catch (e) { console.error('status', o.id, e.message); }
    }
  } finally { busy = false; }
}

const json = (res, code, d) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(d)); };
const read = async (req) => { let n = 0; const c = []; for await (const d of req) { n += d.length; if (n > 65_536) throw new Error('juda katta'); c.push(d); } return JSON.parse(Buffer.concat(c).toString() || '{}'); };

export const server = http.createServer(async (req, res) => {
  const route = `${req.method} ${req.url.split('?')[0]}`;
  try {
    if (route === 'POST /wlcm/webhook') {
      const b = await read(req).catch(() => null);
      if (!w.verifyWebhook(b)) return json(res, 401, { error: 'bad signature' });
      // 503: buyurtma hali yozilib ulgurmagan bo'lishi mumkin, WLCM keyinroq qayta yuboradi
      return settle(b.order_id, Number(b.state)) ? json(res, 200, { ok: true }) : json(res, 503, { error: 'unknown order' });
    }
    if (route === 'POST /pay') { // NAMUNA: haqiqiy loyihada userId sessiyadan olinadi, so'rovdan emas
      const b = await read(req);
      return json(res, 200, await createPayment(b.userId, Number(b.sum), String(b.provider)));
    }
    if (route === 'GET /providers') return json(res, 200, await w.providers());
    return json(res, 404, { error: 'topilmadi' });
  } catch (e) { console.error(route, e.message); return json(res, 500, { error: "To'lov yaratilmadi, birozdan keyin urinib ko'ring" }); }
});

const port = Number(process.env.PORT ?? 3800);
server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}`));
setInterval(sweep, 15_000).unref();
