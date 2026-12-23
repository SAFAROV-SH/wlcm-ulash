#!/usr/bin/env node
// WLCM ni ulash buyruqlari: node cli.js help
import https from 'node:https';
import * as w from './wlcm.js';

w.loadEnv();
const [cmd, ...a] = process.argv.slice(2);
const myIp = () => new Promise((ok, bad) => {
  https.get('https://api.ipify.org', { family: 4, timeout: 10_000 }, (r) => { let s = ''; r.on('data', (d) => { s += d; }); r.on('end', () => ok(s.trim())); }).on('error', bad);
});
const HELP = `Buyruqlar (tartib bilan):
  ip                     serverning tashqi IPv4 manzili (WLCM shu IP'ga ruxsat berishi kerak)
  check                  token yaroqlimi va IP ruxsat etilganmi (tokenni sarflamaydi)
  onboard [nom]          tokenni kalitga almashtiradi (BIR MARTA) va wlcm-keys.json ga saqlaydi
  me                     kalit ishlayaptimi
  providers              yoqilgan to'lov turlari
  webhook <https://...>  webhook manzilini ulaydi
  pay <so'm> <tur>       sinov to'lovi havolasi, masalan: pay 1000 click
  status <order_id>      to'lov holati`;

const CMDS = {
  ip: async () => console.log(await myIp()),
  check: async () => { if (!process.env.WLCM_TOKEN) throw new Error("WLCM_TOKEN bo'sh (.env)"); console.log((await w.checkToken(process.env.WLCM_TOKEN))?.valid === true ? '✅ Token yaroqli, IP ruxsat etilgan. Endi: node cli.js onboard' : '❌ Token yaroqsiz'); },
  onboard: async () => { const r = await w.onboard(process.env.WLCM_TOKEN, a[0]); console.log(`✅ Kalit olindi (${r.key.slice(0, 10)}…) va saqlandi: ${r.file}\nHozir zaxira nusxa oling. Token endi kerak emas, .env dan o'chiring.`); },
  me: async () => { const m = await w.me(); console.log(`✅ ${m.name} · partner_id ${m.id} · ${m.is_active ? 'faol' : 'FAOL EMAS'}`); if (process.env.WLCM_PARTNER_ID && String(m.id) !== process.env.WLCM_PARTNER_ID) console.log(`⚠️ .env da WLCM_PARTNER_ID=${process.env.WLCM_PARTNER_ID}, kalit esa ${m.id} niki`); },
  providers: async () => { const l = await w.providers(); console.log(l.length ? l.map((x) => `${x.name}\t${x.label}\t${x.percent}%`).join('\n') : "Ro'yxat bo'sh: WLCM'dan to'lov turlarini yoqishni so'rang"); },
  webhook: async () => { const r = await w.registerWebhook(a[0] || ''); console.log(`✅ Webhook ulandi (id ${r.id}). Serverni qayta ishga tushiring: yangi secret o'qilsin.`); },
  pay: async () => { const r = await w.checkout({ externalId: `test-${Date.now()}`, sum: Number(a[0]), provider: a[1] || 'click', returnUrl: process.env.SITE_URL || 'https://example.com' }); console.log(`order_id: ${r.orderId}\n${r.url}\nTo'lagach: node cli.js status ${r.orderId}`); },
  status: async () => { const s = await w.orderStatus(a[0]); console.log(s.paid ? "✅ To'langan" : s.cancelled ? '❌ Bekor qilingan' : '⏳ Kutilmoqda'); },
};
if (!CMDS[cmd]) { console.log(HELP); process.exit(cmd && cmd !== 'help' ? 1 : 0); }
try { await CMDS[cmd](); } catch (e) {
  console.error(`❌ ${e.message}`);
  if (e.code === 'ip_not_allowed' || e.status === 403) console.error(`Shu serverning IP manzili: ${await myIp().catch(() => "aniqlab bo'lmadi")}. WLCM'dan shu IP'ga ruxsat so'rang yoki ruxsat berilgan serverda ishga tushiring.`);
  if (e.code === 'invalid_or_expired') console.error("Token ishlatilgan yoki muddati tugagan. WLCM'dan yangi token so'rang.");
  if (cmd === 'onboard' && !e.status) console.error('Qayta urinishdan oldin "node cli.js check" bilan token sarflanmaganini tekshiring.');
  process.exit(1);
}
