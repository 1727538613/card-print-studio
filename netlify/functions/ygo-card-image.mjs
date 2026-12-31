// Own Netlify Function: return a public simplified-Chinese card image by numeric
// passcode. Only a validated number reaches one allowlisted image CDN. Responses
// are cached in warm memory and at Netlify's CDN edge; no arbitrary URL proxy.
const UPSTREAM = "https://cdn02.moecube.com:444/images/ygopro-images-zh-CN";
const MAX_IMAGE_BYTES = 5_000_000;
const cache = new Map();
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type",
};

function error(status, code) {
  return new Response(JSON.stringify({ ok: false, error: code }), {
    status,
    headers: { ...cors, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export default async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "GET") return error(405, "METHOD_NOT_ALLOWED");
  const raw = new URL(request.url).searchParams.get("code") || "";
  if (!/^\d{1,20}$/.test(raw)) return error(400, "INVALID_CARD_CODE");
  const digits = raw.replace(/^0+/, "");
  if (!digits || digits.length > 10) return error(400, "INVALID_CARD_CODE");
  const numeric = Number(digits);
  if (!Number.isSafeInteger(numeric) || numeric <= 0 || numeric > 4_294_967_295) return error(400, "INVALID_CARD_CODE");
  const code = String(numeric);
  if (cache.has(code)) {
    const hit = cache.get(code);
    return new Response(hit.bytes, { status: 200, headers: {
      ...cors, "content-type": hit.type, "cache-control": "public, max-age=2592000, s-maxage=2592000, immutable",
      "x-card-code": code, "x-card-language": "zh-CN", "x-card-source": "moecube-ygopro-zh-CN",
    }});
  }
  let upstream;
  try {
    upstream = await fetch(`${UPSTREAM}/${code}.jpg`, {
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
      headers: { "user-agent": "card-print-assistant/1.0 (personal card printing)" },
    });
  } catch {
    return error(502, "IMAGE_UPSTREAM_UNAVAILABLE");
  }
  const type = upstream.headers.get("content-type") || "";
  if (!upstream.ok || !type.startsWith("image/jpeg")) return error(404, "ZH_IMAGE_NOT_FOUND");
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) return error(404, "ZH_IMAGE_NOT_FOUND");
  if (cache.size >= 180) cache.delete(cache.keys().next().value);
  cache.set(code, { bytes, type: "image/jpeg" });
  return new Response(bytes, { status: 200, headers: {
    ...cors, "content-type": "image/jpeg", "cache-control": "public, max-age=2592000, s-maxage=2592000, immutable",
    "x-card-code": code, "x-card-language": "zh-CN", "x-card-source": "moecube-ygopro-zh-CN",
  }});
};
