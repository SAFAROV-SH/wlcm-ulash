// Soxta WLCM serveri bilan: tarmoqqa chiqmaydi, haqiqiy token ishlatilmaydi
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wlcm-'));
Object.assign(process.env, { WLCM_KEYS_FILE: path.join(tmp, 'keys.json'), DB_FILE: path.join(tmp, 'db.json'), PORT: '0', WLCM_PARTNER_ID: '7', SITE_URL: 'https://example.com' });
for (const k of ['WLCM_API_KEY', 'WLCM_API_SECRET', 'WLCM_WEBHOOK_SECRET']) delete process.env[k];

const F = { uses: 1, ipOk: true, posts: 0, paid: new Set(), hooks: [], seq: 100, last: null };
const fake = http.createServer(async (req, res) => {
  let body = ''; for await (const d of req) body += d;
  const u = new URL(req.url, 'http://x');
  const out = (c, j) => { res.writeHead(c); res.end(j === undefined ? '' : JSON.stringify(j)); };
  const p = u.pathname.replace('/api/v1', '');
  if (p === '/partners/onboarding/') {
    if (!F.ipOk) return out(403, { detail: 'ip_not_allowed', code: 'ip_not_allowed' });
    if (F.uses < 1) return out(400, { code: 'invalid_or_expired' });
    if (req.method === 'GET') return out(200, { valid: true });
    F.uses--; F.posts++;
    return out(200, { id: 1, name: JSON.parse(body).name, api_key: 'pk_test_1', api_secret: 'sk_test_1' });
  }
  if (p.endsWith('/payment-providers')) return out(200, { providers: [{ name: 'click', label: 'Click', percent: 2 }] });
  // Imzo hujjatdagi formula bo'yicha mustaqil hisoblanadi
  const h = crypto.createHash('sha256').update(body).digest('hex');
  const want = crypto.createHmac('sha256', 'sk_test_1').update([req.method, req.url, req.headers['x-timestamp'], h].join('\n')).digest('hex');
  if (req.headers['x-signature'] !== want || req.headers['x-api-key'] !== 'pk_test_1') return out(401, { detail: 'signature' });
  if (p === '/partners/me') return out(200, { id: 7, name: 'Test', is_active: true });
  if (p === '/partners/me/webhooks' && req.method === 'GET') return out(200, F.hooks);
  if (p === '/partners/me/webhooks') { const w = { id: F.hooks.length + 1, ...JSON.parse(body) }; F.hooks.push(w); return out(201, w); }
  if (req.method === 'DELETE') { F.hooks = F.hooks.filter((w) => w.id !== Number(p.split('/').pop())); return out(204); }
  if (p === '/integrations/checkout') { F.last = JSON.parse(body); return out(201, { order_id: ++F.seq, checkout_url: 'https://checkout.example/x' }); }
  const m = p.match(/orders\/(\d+)\/status/);
  if (m) return out(200, { state: F.paid.has(Number(m[1])) ? 2 : 0, is_paid: F.paid.has(Number(m[1])) });
  return out(404, {});
});
let w, app, site;
before(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.WLCM_BASE = `http://127.0.0.1:${fake.address().port}/api/v1`;
  w = await import('../wlcm.js');
  app = await import('../example/server.js');
  if (!app.server.listening) await new Promise((r) => app.server.once('listening', r));
  site = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => { fake.close(); app.server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const db = () => JSON.parse(fs.readFileSync(process.env.DB_FILE, 'utf8'));
const hook = (b, secret = w.config().webhookSecret) => {
  const signature = crypto.createHmac('sha256', secret).update(`${b.order_id}:${b.payment_id}:${b.state}:${b.timestamp}`).digest('hex');
  return fetch(`${site}/wlcm/webhook`, { method: 'POST', body: JSON.stringify({ ...b, signature }) });
};
const ev = (order_id, state) => ({ order_id, payment_id: 5, state, timestamp: Date.now(), amount: '99999999.00' });

test('IP ruxsatsiz: token sarflanmaydi, fayl yaratilmaydi', async () => {
  F.ipOk = false;
  await assert.rejects(w.onboard('t'), (e) => e.code === 'ip_not_allowed');
  assert.equal(F.posts, 0); assert.equal(fs.existsSync(w.keysFile()), false);
  F.ipOk = true;
});
test("yozib bo'lmaydigan joy: token sarflanmaydi", async () => {
  const ok = process.env.WLCM_KEYS_FILE; process.env.WLCM_KEYS_FILE = path.join(tmp, 'yoq/keys.json');
  await assert.rejects(w.onboard('t')); process.env.WLCM_KEYS_FILE = ok;
  assert.equal(F.posts, 0);
});
test('onboard kalitni saqlaydi (600), ikkinchi marta token yubormaydi', async () => {
  await w.onboard('t');
  assert.equal(w.readKeys().api_secret, 'sk_test_1');
  assert.equal(fs.statSync(w.keysFile()).mode & 0o777, 0o600);
  await assert.rejects(w.onboard('t'), /allaqachon bor/);
  assert.equal(F.posts, 1);
});
test("imzo qabul qilinadi, webhook ulanadi, kalit o'chib ketmaydi", async () => {
  assert.equal((await w.me()).id, 7);
  await w.registerWebhook('https://example.com/wlcm/webhook');
  await w.registerWebhook('https://example.com/wlcm/webhook');
  assert.equal(F.hooks.length, 1);
  assert.equal(F.hooks[0].secret_key, w.config().webhookSecret);
  assert.equal(w.readKeys().api_key, 'pk_test_1');
});
test("query saralanib imzolanadi", () => assert.equal(w.canonicalPath(new URL('http://x/a?b=2&a=1')), '/a?a=1&b=2'));
test("webhook: bir marta yoziladi, summa o'zimizdan, soxta imzo rad", async () => {
  const p = await (await fetch(`${site}/pay`, { method: 'POST', body: JSON.stringify({ userId: 'u1', sum: 5000, provider: 'click' }) })).json();
  assert.ok(p.url); assert.equal(F.last.amount, 500_000);
  const id = db().orders[p.id].wlcmId;
  assert.equal((await hook(ev(id, 2), 'notogri')).status, 401);
  assert.equal(db().balances.u1, undefined);
  assert.equal((await hook(ev(id, 2))).status, 200);
  assert.equal((await hook(ev(id, 2))).status, 200);
  assert.equal(db().balances.u1, 5000);
  await hook(ev(id, -2)); await hook(ev(id, 2));
  assert.equal(db().orders[p.id].status, 'refunded'); assert.equal(db().balances.u1, 5000);
  assert.equal((await hook(ev(999999, 2))).status, 503);
});
test("webhook kelmasa polling topadi", async () => {
  const p = await app.createPayment('u2', 1000, 'click');
  await app.sweep(); assert.equal(db().orders[p.id].status, 'pending');
  F.paid.add(db().orders[p.id].wlcmId);
  await app.sweep(); await app.sweep();
  assert.equal(db().balances.u2, 1000);
});
