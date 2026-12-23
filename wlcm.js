// WLCM to'lov API'si uchun modul. Tashqi kutubxona kerak emas (Node 18+).
// Hujjat: https://docs.wlcm.uz
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DIR = path.dirname(fileURLToPath(import.meta.url));
export const STATE = { CREATED: 0, INITIATING: 1, SUCCESS: 2, CANCELLED_BEFORE_PAYMENT: -1, CANCELLED: -2 };

// ── Sozlama ───────────────────────────────────────────────
export function loadEnv(file = path.join(DIR, '.env')) {
  if (!fs.existsSync(file)) return;
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
export const keysFile = () => process.env.WLCM_KEYS_FILE || path.join(DIR, 'wlcm-keys.json');
export function readKeys() {
  try { return JSON.parse(fs.readFileSync(keysFile(), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
}
// Avval vaqtinchalik faylga yozib, diskka tushganiga ishonch hosil qilib, keyin almashtiradi (yarim yozilgan fayl qolmaydi)
export function writeSafe(file, text) {
  const tmp = `${file}.probe`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
export function config() {
  const k = readKeys();
  return {
    base: (process.env.WLCM_BASE || 'https://api.wlcm.uz/api/v1').replace(/\/+$/, ''),
    partner: process.env.WLCM_PARTNER_ID || '',
    key: process.env.WLCM_API_KEY || k.api_key || '',
    secret: process.env.WLCM_API_SECRET || k.api_secret || '',
    webhookSecret: process.env.WLCM_WEBHOOK_SECRET || k.webhook_secret || '',
  };
}

// ── Imzo ──────────────────────────────────────────────────
// Yo'l /api/v1 bilan birga olinadi; query bo'lsa saralanib qo'shiladi
export function canonicalPath(u) {
  const p = [...u.searchParams.entries()].sort((a, b) => {
    const x = a[0] === b[0] ? 1 : 0;
    return a[x] < b[x] ? -1 : a[x] > b[x] ? 1 : 0;
  });
  const qs = new URLSearchParams(p).toString();
  return qs ? `${u.pathname}?${qs}` : u.pathname;
}
export function sign(secret, method, canonical, ts, body = '') {
  const hash = crypto.createHash('sha256').update(body).digest('hex');
  return crypto.createHmac('sha256', secret).update(`${method.toUpperCase()}\n${canonical}\n${ts}\n${hash}`).digest('hex');
}

// ── So'rov ────────────────────────────────────────────────
// family: 4 — WLCM ruxsatni IP bo'yicha beradi. Serverda IPv6 ham bo'lsa, so'rov undan chiqib ketib ip_not_allowed bo'lmasin.
function rawRequest(url, { method, headers, body, timeout }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'http:' ? http : https;
    const req = lib.request(url, { method, headers, family: 4 }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(timeout, () => req.destroy(new Error(`WLCM ${timeout / 1000} soniyada javob bermadi`)));
    req.on('error', reject);
    req.end(body || undefined);
  });
}
export async function call(method, p, data, { auth = true, timeout = 20_000, onRaw } = {}) {
  const c = config();
  const url = new URL(c.base + p);
  const body = data === undefined ? '' : JSON.stringify(data);
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (body) headers['content-length'] = Buffer.byteLength(body);
  if (auth) {
    if (!c.key || !c.secret) throw new Error("API kalit yo'q: avval \"node cli.js onboard\"");
    const ts = String(Date.now());
    headers['X-API-Key'] = c.key;
    headers['X-Timestamp'] = ts;
    headers['X-Signature'] = sign(c.secret, method, canonicalPath(url), ts, body);
  }
  const r = await rawRequest(url, { method, headers, body, timeout });
  onRaw?.(r);
  let j = null;
  try { j = r.text ? JSON.parse(r.text) : null; } catch { /* JSON emas */ }
  if (r.status < 200 || r.status >= 300) {
    // 422 javobi yuborilgan qiymatlarni (karta raqamini ham) qaytarishi mumkin: xatoga faqat maydon nomi va sabab olinadi
    const d = j?.detail;
    const why = Array.isArray(d) ? d.map((x) => `${(x.loc || []).slice(1).join('.')}: ${x.msg || x.type}`).join('; ')
      : j?.code || (typeof d === 'string' ? d : d?.message) || j?.message || 'xato';
    throw Object.assign(new Error(`WLCM ${r.status}: ${why}`), { status: r.status, code: j?.code || null });
  }
  return j;
}

// ── Onboarding: bir martalik token → doimiy api_key + api_secret ──
export const checkToken = (token) => call('GET', `/partners/onboarding/?token=${encodeURIComponent(token)}`, undefined, { auth: false });

export async function onboard(token, name = 'production-key') {
  if (!token) throw new Error("WLCM_TOKEN bo'sh");
  const file = keysFile();
  if (fs.existsSync(file)) throw new Error(`${file} allaqachon bor. Token qayta ishlatilmadi. Yangi kalit kerak bo'lsa, eski faylni boshqa nomga o'tkazing.`);
  // Token sarflanishidan OLDIN: papkaga yozish mumkinmi?
  const probe = `${file}.probe`;
  fs.writeFileSync(probe, 'x', { mode: 0o600 });
  fs.unlinkSync(probe);
  const chk = await checkToken(token);
  if (chk?.valid !== true) throw new Error('Token yaroqsiz');
  // Shu so'rov tokenni sarflaydi, secret boshqa ko'rsatilmaydi. Javob birinchi navbatda, tahlil qilinmasdan diskka yoziladi.
  const j = await call('POST', `/partners/onboarding/?token=${encodeURIComponent(token)}`, { name }, {
    auth: false, timeout: 60_000,
    onRaw: (r) => {
      if (r.status < 200 || r.status >= 300) return;
      try { writeSafe(file, r.text); } catch (e) {
        console.error(`DIQQAT: faylga yozilmadi (${e.message}). Quyidagini hozir o'zingiz saqlab oling, qayta berilmaydi:\n${r.text}`);
        throw e;
      }
    },
  });
  if (!j?.api_key || !j?.api_secret) throw new Error(`Javobda kalit topilmadi, to'liq javob: ${file}`);
  return { file, key: j.api_key };
}

// ── Hamkor API ────────────────────────────────────────────
export const me = () => call('GET', '/partners/me');
// Ochiq so'rov: kalitsiz ham, istalgan IP'dan ham ishlaydi
export async function providers() {
  const { partner } = config();
  if (!partner) throw new Error("WLCM_PARTNER_ID bo'sh");
  const j = await call('GET', `/integrations/partners/${encodeURIComponent(partner)}/payment-providers`, undefined, { auth: false });
  return (j?.providers || []).map((x) => ({ name: String(x.name).toLowerCase(), label: x.label, percent: Number(x.percent) || 0, icon: x.icon || null }));
}

// sum — SO'MDA (WLCM tiyin kutadi, 100 ga shu yerda ko'paytiriladi)
export async function checkout({ externalId, sum, provider, returnUrl }) {
  if (!Number.isSafeInteger(sum) || sum <= 0) throw new Error("Summa musbat butun son bo'lsin (so'mda)");
  const j = await call('POST', '/integrations/checkout', { external_id: String(externalId), amount: sum * 100, payment_provider: provider, return_url: returnUrl });
  if (!j?.order_id || !j.checkout_url) throw new Error("WLCM to'lov havolasini bermadi");
  return { orderId: Number(j.order_id), url: j.checkout_url };
}
export async function orderStatus(orderId) {
  const s = await call('GET', `/integrations/orders/${Number(orderId)}/status`);
  return { paid: s?.is_paid === true || s?.state === STATE.SUCCESS, cancelled: s?.is_cancelled === true || Number(s?.state) < 0, raw: s };
}

// ── Webhook ───────────────────────────────────────────────
// Secret'ni o'zimiz yaratamiz. Shu manzildagi eski webhook almashtiriladi (WLCM'da jami 3 tagacha mumkin).
export async function registerWebhook(url) {
  if (!/^https:\/\//.test(url)) throw new Error("Webhook manzili https:// bilan boshlansin");
  const file = keysFile(), k = readKeys();
  if (process.env.WLCM_WEBHOOK_SECRET) throw new Error(".env dagi WLCM_WEBHOOK_SECRET ni olib tashlang: secret yangidan yaratiladi");
  const list = await call('GET', '/partners/me/webhooks');
  const old = (Array.isArray(list) ? list : list?.results || []).filter((w) => w.url === url);
  const secret = crypto.randomBytes(24).toString('hex');
  for (const w of old) await call('DELETE', `/partners/me/webhooks/${w.id}`);
  const j = await call('POST', '/partners/me/webhooks', { url, secret_key: secret });
  writeSafe(file, JSON.stringify({ ...k, webhook_secret: secret, webhook_url: url }, null, 2));
  return { id: j?.id };
}
// Oddiy to'lov webhook'i. amount, external_id va provider IMZOLANMAYDI: ularga ishonmang, buyurtmani order_id bo'yicha toping.
export function verifyWebhook(b, secret = config().webhookSecret) {
  const keys = ['order_id', 'payment_id', 'state', 'timestamp'];
  if (!secret || !b || typeof b.signature !== 'string' || keys.some((k) => b[k] === undefined || b[k] === null)) return false;
  const want = Buffer.from(crypto.createHmac('sha256', secret).update(keys.map((k) => String(b[k])).join(':')).digest('hex'));
  const got = Buffer.from(b.signature);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
