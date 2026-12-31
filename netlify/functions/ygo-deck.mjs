// Own Netlify Function: fetch and parse a public YGOPRODeck deck page.
// Only allowlisted YGOPRODeck /deck/ pages are fetched. Never accepts cookies,
// arbitrary URLs, login-only pages, or images in this endpoint.
const ALLOWED_HOSTS = new Set(["ygoprodeck.com", "www.ygoprodeck.com"]);
const MAX_HTML_BYTES = 2_000_000;

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type",
};

function reply(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)));
}

/** Parse only the current public HTML shape; return aggregated card rows. */
export function parseDeckHtml(html) {
  const sections = {};
  const sectionIds = ["main_deck", "extra_deck", "side_deck"];
  for (let i = 0; i < sectionIds.length; i += 1) {
    const id = sectionIds[i];
    const marker = `id="${id}"`;
    const start = html.indexOf(marker);
    if (start < 0) {
      sections[id] = [];
      continue;
    }
    let end = html.length;
    for (const nextId of sectionIds.slice(i + 1)) {
      const next = html.indexOf(`id="${nextId}"`, start + marker.length);
      if (next >= 0) { end = next; break; }
    }
    const chunk = html.slice(start, end);
    const rows = new Map();
    const pattern = /data-card="(\d{1,10})"[\s\S]{0,320}?data-cardname="([^"]*)"/g;
    for (const match of chunk.matchAll(pattern)) {
      const code = String(Number(match[1]));
      if (!/^\d{1,10}$/.test(code) || Number(code) <= 0) continue;
      const name = decodeEntities(match[2]).trim();
      const existing = rows.get(code);
      if (existing) existing.count += 1;
      else rows.set(code, { code, count: 1, name });
    }
    sections[id] = [...rows.values()];
  }
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return {
    title: titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, " ").replace(/\s*[|\-–—]\s*YGOPRODeck\s*$/i, "").trim().slice(0, 160) : "",
    main: sections.main_deck,
    extra: sections.extra_deck,
    side: sections.side_deck,
  };
}

export default async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "GET") return reply(405, { ok: false, error: "只支持读取公开卡组页面。" });
  let target;
  try {
    target = new URL(new URL(request.url).searchParams.get("url") || "");
  } catch {
    return reply(400, { ok: false, error: "请粘贴有效的 YGOPRODeck 卡组链接。" });
  }
  if (
    target.protocol !== "https:" || !ALLOWED_HOSTS.has(target.hostname) || target.port
    || target.username || target.password || !/^\/deck\/[A-Za-z0-9][A-Za-z0-9_-]{0,150}$/.test(target.pathname)
  ) {
    return reply(400, { ok: false, error: "目前只支持公开的 ygoprodeck.com/deck/… 卡组链接。" });
  }
  if (target.search || target.hash) target.search = "";
  let upstream;
  try {
    upstream = await fetch(target, {
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
      headers: {
        "user-agent": "card-print-assistant/1.0 (personal deck import)",
        accept: "text/html,application/xhtml+xml",
      },
    });
  } catch {
    return reply(502, { ok: false, error: "卡组页面暂时无法读取，请稍后再试。" });
  }
  if (upstream.status !== 200) return reply(502, { ok: false, error: "卡组页面不存在或暂时无法读取。" });
  const contentLength = Number(upstream.headers.get("content-length") || 0);
  if (contentLength > MAX_HTML_BYTES) return reply(413, { ok: false, error: "卡组页面内容过大，已停止读取。" });
  let html;
  try {
    html = await upstream.text();
  } catch {
    return reply(502, { ok: false, error: "读取卡组页面时超时，请稍后再试。" });
  }
  if (html.length > MAX_HTML_BYTES) return reply(413, { ok: false, error: "卡组页面内容过大，已停止读取。" });
  const parsed = parseDeckHtml(html);
  if (parsed.main.length + parsed.extra.length + parsed.side.length === 0) {
    return reply(422, { ok: false, error: "没有在这个公开页面里找到卡组，请确认链接是公开的卡组详情页。" });
  }
  return reply(200, { ok: true, source: "YGOPRODeck", url: `https://ygoprodeck.com${target.pathname}`, ...parsed });
};
