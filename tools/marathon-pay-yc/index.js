// Посредник оплаты марафона в Яндекс Облаке (Cloud Functions, среда Node.js 18 или новее).
// Схема: сайт → эта функция → GetPlatinum → ссылка на оплату с уже заполненными данными покупателя.
//
// Ключ API GetPlatinum хранится только в переменной окружения функции GP_API_KEY
// (лучше через секрет Lockbox) и никогда не попадает в код сайта или в этот файл.
// Функция ничего не сохраняет: данные покупателя только передаются в GetPlatinum.
//
// Переменные окружения функции:
//   GP_API_KEY   — ключ API из GetPlatinum (секрет)
//   OFFER_990    — «Номер» предложения на 990 ₽ из раздела «Предложения»
//   OFFER_2990   — «Номер» предложения на 2 990 ₽
//
// Инструкция по запуску: tools/marathon-pay-yc/README.md

const crypto = require("crypto");

const GP_BASE = "https://anny-nizh.getplatinum.ru";
const ALLOWED_ORIGINS = ["https://artem-pak.github.io", "http://localhost:4321"];
const FUNCTIONS_HOST = "https://functions.yandexcloud.net/";

module.exports.handler = async function (event, context) {
  const headers = lower(event.headers || {});
  const origin = headers["origin"] || "";
  const cors = {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
  const method = (event.httpMethod || "").toUpperCase();
  const query = event.queryStringParameters || {};
  const body = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : (event.body || "");

  if (method === "OPTIONS") return { statusCode: 204, headers: cors, body: "" };

  // Уведомления GetPlatinum об оплате. Подпись X-Checksum проверяем, чтобы не принять подделку.
  if (query.notify === "1" && method === "POST") {
    if (!checksumOk(body, headers["x-checksum"], process.env.GP_API_KEY)) {
      return { statusCode: 401, body: "bad checksum" };
    }
    console.log("GetPlatinum notify", body.slice(0, 2000));
    return { statusCode: 200, body: "ok" };
  }

  if (method !== "POST") return json({ error: "method" }, 405, cors);
  if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: "origin" }, 403, cors);

  let d;
  try { d = JSON.parse(body); } catch (e) { return json({ error: "bad json" }, 400, cors); }

  const offers = { "990": process.env.OFFER_990, "2990": process.env.OFFER_2990 };
  const offerId = offers[String(d.plan)];
  if (!offerId) return json({ error: "plan" }, 400, cors);

  const name = String(d.name || "").trim().slice(0, 120);
  const email = String(d.email || "").trim().toLowerCase().slice(0, 120);
  const phone = String(d.phone || "").replace(/[^\d+]/g, "").slice(0, 20);
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.replace(/\D/g, "").length < 10) {
    return json({ error: "contact" }, 400, cors);
  }

  // Номер согласия с офертой с сайта становится номером сделки: так согласие связано с заказом.
  const consentId = String(d.consent_id || "").replace(/[^\w-]/g, "").slice(0, 60);
  const dealId = consentId || ("mar-" + Date.now() + "-" + crypto.randomBytes(4).toString("hex"));
  const selfUrl = FUNCTIONS_HOST + (context && context.functionName ? context.functionName : "");

  let res, text;
  try {
    res = await fetch(GP_BASE + "/api/public/v2/pay/init-payment-url-by-offer", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + process.env.GP_API_KEY },
      body: JSON.stringify({
        offerId: Number(offerId) || offerId,
        dealId,
        clientParams: { clientId: email, name, phone, email },
        notificationUrl: selfUrl + "?notify=1",
      }),
    });
    text = await res.text();
  } catch (e) {
    console.log("GetPlatinum unreachable", String(e));
    return json({ error: "gp" }, 502, cors);
  }

  let data = {};
  try { data = JSON.parse(text); } catch (e) {}
  const formUrl = data.formUrl || (data.data && data.data.formUrl) || (data.result && data.result.formUrl);
  if (!res.ok || !formUrl) {
    console.log("GetPlatinum error", res.status, String(text).slice(0, 500));
    return json({ error: "gp" }, 502, cors);
  }
  return json({ url: formUrl }, 200, cors);
};

function json(obj, statusCode, headers) {
  return { statusCode, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(obj) };
}

function lower(h) {
  const out = {};
  for (const k of Object.keys(h)) out[k.toLowerCase()] = Array.isArray(h[k]) ? h[k][0] : h[k];
  return out;
}

function checksumOk(body, got, key) {
  if (!got || !key) return false;
  const sig = crypto.createHmac("sha256", key).update(body, "utf8").digest();
  const g = String(got).trim();
  return g.toLowerCase() === sig.toString("hex") || g === sig.toString("base64");
}
