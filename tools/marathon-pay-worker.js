// Посредник оплаты марафона: сайт → этот воркер → GetPlatinum → ссылка на оплату.
// Ключ API хранится только здесь, в секрете воркера GP_API_KEY, и никогда не попадает в код сайта.
//
// Как запустить (Cloudflare → Workers & Pages → Create → Worker):
//   1. Вставить этот файл целиком и нажать Deploy.
//   2. Settings → Variables and Secrets:
//        GP_API_KEY       (Secret)  — ключ API из GetPlatinum
//        OFFER_990        (Text)    — «Номер» предложения на 990 ₽ из раздела «Предложения»
//        OFFER_2990       (Text)    — «Номер» предложения на 2 990 ₽
//   3. Скопировать адрес воркера (https://….workers.dev) в marathon/index.html → const PAY_API.
//   4. В GetPlatinum включить «Уведомления для заказов, созданных по API»,
//      чтобы бот после оплаты прислал ссылку на канал.
//
// Метод собран по документации GetPlatinum и ещё не проверен живым платежом:
// перед запуском рекламы сделать одну тестовую оплату.

const GP_BASE = "https://anny-nizh.getplatinum.ru";
const ALLOWED_ORIGINS = ["https://artem-pak.github.io", "http://localhost:4321"];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    // Уведомления GetPlatinum об оплате (notificationUrl). Подпись проверяем, чтобы не принять подделку.
    if (url.pathname === "/notify" && request.method === "POST") {
      const body = await request.text();
      const ok = await checksumOk(body, request.headers.get("X-Checksum"), env.GP_API_KEY);
      if (!ok) return new Response("bad checksum", { status: 401 });
      console.log("GetPlatinum notify", body);
      return new Response("ok");
    }

    if (request.method !== "POST") return json({ error: "method" }, 405, cors);
    if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: "origin" }, 403, cors);

    let d;
    try { d = await request.json(); } catch { return json({ error: "bad json" }, 400, cors); }

    const offers = { "990": env.OFFER_990, "2990": env.OFFER_2990 };
    const offerId = offers[String(d.plan)];
    if (!offerId) return json({ error: "plan" }, 400, cors);

    const email = String(d.email || "").trim().slice(0, 120);
    const phone = String(d.phone || "").replace(/[^\d+]/g, "").slice(0, 20);
    const name = String(d.name || "").trim().slice(0, 120);
    if (!email && !phone) return json({ error: "contact" }, 400, cors);

    const res = await fetch(GP_BASE + "/api/public/v2/pay/init-payment-url-by-offer", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + env.GP_API_KEY },
      body: JSON.stringify({
        offerId: Number(offerId) || offerId,
        dealId: "mar-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
        clientParams: { clientId: email || phone, name, phone, email },
        notificationUrl: url.origin + "/notify",
      }),
    });

    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch {}
    const formUrl = data.formUrl || (data.data && data.data.formUrl) || (data.result && data.result.formUrl);
    if (!res.ok || !formUrl) {
      console.log("GetPlatinum error", res.status, text.slice(0, 500));
      return json({ error: "gp" }, 502, cors);
    }
    return json({ url: formUrl }, 200, cors);
  },
};

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

async function checksumOk(body, got, key) {
  if (!got || !key) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body));
  const hex = [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
  const b64 = btoa(String.fromCharCode(...new Uint8Array(sig)));
  const g = got.trim();
  return g.toLowerCase() === hex || g === b64;
}
