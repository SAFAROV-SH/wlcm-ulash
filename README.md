# WLCM to'lovini ulash

WLCM (Paylov jamoasi) orqali Click, Payme, Uzum, Paylov, Alif va boshqa to'lovlarni qabul qilish: tayyor modul, buyruqlar va qo'llanma. Node.js 18+ kerak, tashqi kutubxona yo'q. Rasmiy hujjat: https://docs.wlcm.uz

> Bu mustaqil qo'llanma, WLCM'ning rasmiy mahsuloti emas.

## Avval shuni biling

1. **Sizga berilgan "prod token" API kaliti emas.** U odatda bir martalik onboarding token: unga `api_key` va `api_secret` olinadi, keyingi hamma so'rov shu ikkisi bilan imzolanadi.
2. **Token faqat ruxsat etilgan IP'dan ishlaydi.** Boshqa serverdan `403 ip_not_allowed` qaytadi. Ruxsat **IPv4** manzilga berilgan bo'lsa, IPv6'dan chiqqan so'rov ham rad etiladi. Shu sabab modul doim IPv4 ishlatadi.
3. **Secret bir marta ko'rsatiladi.** Kalit olinib, saqlanmay qolsa, token "eskirgan" bo'lib qoladi (`invalid_or_expired`) va WLCM'dan yangisini so'rash kerak. `onboard` buyrug'i avval faylga yozish mumkinligini tekshiradi, javob kelishi bilan uni diskka yozadi.
4. **Tokenning muddati bor.** Olgan zahoti ulang.

## Ulash

Hammasi WLCM ruxsat bergan IP'li serverda bajariladi.

```bash
git clone https://github.com/SAFAROV-SH/wlcm-ulash.git
cd wlcm-ulash
cp .env.example .env && chmod 600 .env
nano .env            # WLCM_TOKEN va WLCM_PARTNER_ID ni yozing
```

| # | Buyruq | Nima qiladi | Kutilgan natija |
|---|---|---|---|
| 1 | `node cli.js ip` | Serverning IPv4 manzilini ko'rsatadi | WLCM'ga berilgan IP bilan bir xil |
| 2 | `node cli.js check` | Tokenni tekshiradi, **sarflamaydi** | `✅ Token yaroqli, IP ruxsat etilgan` |
| 3 | `node cli.js onboard` | Tokenni kalitga almashtiradi, **bir marta** | `✅ Kalit olindi`, `wlcm-keys.json` paydo bo'ladi |
| 4 | `cp wlcm-keys.json /root/` | Zaxira nusxa | |
| 5 | `node cli.js me` | Kalitni tekshiradi | Hamkor nomi va `partner_id` |
| 6 | `node cli.js providers` | Yoqilgan to'lov turlari | click, payme, … |
| 7 | `node cli.js pay 1000 click` | 1000 so'mlik haqiqiy to'lov havolasi | Havolani ochib to'lang |
| 8 | `node cli.js status <order_id>` | Holatni so'raydi | `✅ To'langan` |

2-qadam ✅ bo'lmaguncha 3-qadamga o'tmang. Bajarilgach `.env` dan `WLCM_TOKEN` ni o'chiring.

## Webhook

Sayt `https` da ochilib, `/wlcm/webhook` yo'li serveringizga yetib borgach:

```bash
node cli.js webhook https://SIZNING-DOMEN/wlcm/webhook
```

Webhook secret o'zi yaratiladi va `wlcm-keys.json` ga qo'shiladi. Keyin serverni qayta ishga tushiring.

Nginx namunasi:

```nginx
location = /wlcm/webhook {
    proxy_pass http://127.0.0.1:3800;
}
```

Webhook majburiy emas: namuna server ochiq to'lovlarni har 15 soniyada o'zi ham tekshiradi.

## To'lov qanday o'tadi

```
mijoz summa va turni tanlaydi
  → bazaga "pending" buyurtma yoziladi
  → POST /integrations/checkout → order_id + checkout_url
  → mijoz checkout_url da to'laydi
  → webhook (state = 2) YOKI status so'rovi
  → balansga BIR MARTA yoziladi
```

## O'z botingiz yoki saytingizga qo'shish

`wlcm.js` ni loyihaga ko'chiring:

```js
import * as wlcm from './wlcm.js';
wlcm.loadEnv();

// 1. Havola yaratish (sum so'mda, tiyinga modul o'zi o'giradi)
const { orderId, url } = await wlcm.checkout({
  externalId: `order-${id}`, sum: 50000, provider: 'click', returnUrl: 'https://t.me/BotNomi',
});
// orderId ni bazaga yozing, url ni mijozga tugma qilib bering

// 2. Webhook
if (!wlcm.verifyWebhook(body)) return reply(401);
await settle(body.order_id, body.state);

// 3. Webhook kelmasa: har 15 soniyada pending buyurtmalar uchun
const s = await wlcm.orderStatus(orderId);
if (s.paid) await settle(orderId, 2);
```

MySQL'da `settle`, bitta tranzaksiyada:

```js
await conn.beginTransaction();
const [r] = await conn.query(
  "UPDATE topups SET status = 'ok' WHERE wlcm_order = ? AND status = 'pending'", [orderId]);
if (r.affectedRows) { // faqat birinchi marta
  const [[t]] = await conn.query('SELECT user_id, amount FROM topups WHERE wlcm_order = ?', [orderId]);
  await conn.query('UPDATE users SET balance = balance + ? WHERE id = ?', [t.amount, t.user_id]);
}
await conn.commit();
```

`wlcm_order` ustuniga `UNIQUE` indeks qo'ying.

To'liq ishlaydigan namuna: [`example/server.js`](example/server.js), ishga tushirish: `npm start`. U o'rganish uchun: `/pay` da foydalanuvchi tekshirilmaydi, ma'lumot JSON faylda turadi. Internetga shu holicha ochmang.

## Pul bilan ishlash qoidalari

- `checkout` da summa **tiyinda** (1 so'm = 100 tiyin), webhook va status javobida **so'mda**.
- Webhook'dagi `amount`, `external_id`, `provider` **imzolanmaydi**. Buyurtmani `order_id` bo'yicha toping, summani o'z bazangizdan oling.
- Bitta to'lov uchun webhook bir necha marta kelishi mumkin. Balansga yozish faqat `pending → ok` o'tishida bo'lsin.
- Mijozning `return_url` ga qaytishi to'langanini **bildirmaydi**.
- Timeout ham to'lov o'tmaganini bildirmaydi: holatni qayta so'rang.
- `state`: `2` to'landi, `0`/`1` kutilmoqda, `-1`/`-2` bekor qilindi. Webhook'da bekor qilish doim `-2`. To'langandan keyin kelsa, pul qaytarilgan: qo'lda tekshiring.
- Karta raqamini bazaga va logga yozmang.

## Imzo

```
xabar = METHOD \n /api/v1/yo'l?saralangan=query \n timestamp_ms \n sha256(body)
X-Signature = hex(HMAC-SHA256(api_secret, xabar))
```

Webhook: `HMAC-SHA256(webhook_secret, "order_id:payment_id:state:timestamp")`. Bu yerda `api_secret` emas, webhook secret ishlatiladi.

## Xatolar

| Xato | Sabab | Yechim |
|---|---|---|
| `403 ip_not_allowed` | Server IP'si ruxsat ro'yxatida yo'q | `node cli.js ip`, shu IP'ni WLCM'ga yuboring |
| `400 invalid_or_expired` | Token ishlatilgan yoki muddati tugagan | Avval `wlcm-keys.json` bor-yo'qligini qarang, yo'q bo'lsa yangi token so'rang |
| `403 partner_inactive` | Hamkor hali faol emas | WLCM'ga yozing |
| `401` | Kalit noto'g'ri yoki server soati 300 soniyadan ko'p farq qiladi | `timedatectl`, so'ng kalitni tekshiring |
| `422` | So'rov maydoni noto'g'ri | Xabardagi maydon nomiga qarang |
| `providers` bo'sh | To'lov turlari yoqilmagan | WLCM'dan yoqishni so'rang |

WLCM'ga yuborish uchun tayyor xabar:

> Здравствуйте! partner_id: ____. Просим добавить IP нашего сервера ____ в whitelist (для onboarding токена и для API) и подтвердить, что токен ещё действителен. Если срок истёк, просим выпустить новый.

## Xavfsizlik

`.env` va `wlcm-keys.json` gitga tushmaydi (`.gitignore`). Token, `api_secret` va webhook secret'ni repoga, skrinshotga yoki guruhga yubormang.

## Sinov

`npm test` soxta WLCM serveri bilan ishlaydi: tarmoqqa chiqmaydi, tokenni sarflamaydi.
