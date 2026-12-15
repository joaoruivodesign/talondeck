/**
 * The share pages: /c/<token> for one card, /l/?… for a list.
 *
 * A link carries only catalog ids (see the token grammar in the proxy's cards.ts).
 * This looks them up, then fills the page's own HTML with the result: Open Graph tags,
 * so a link pasted into Messages or WhatsApp previews as the card itself, and a JSON
 * block the page's script draws from. The pages' design stays in c/index.html and
 * p/index.html; nothing here draws anything.
 */

const MAX_CARDS = 12;
const ORIGIN = "https://talondeck.app";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    const card = url.pathname.match(/^\/c\/([^/]{1,200})\/?$/);
    if (card) return renderCard(request, env, card[1]);

    if (url.pathname === "/l/") return renderPick(request, env, url);

    return env.ASSETS.fetch(request);
  },
};

// MARK: - Pages

async function renderCard(request, env, token) {
  const [resolved] = await lookup(env, [token]);
  const data = { token, card: resolved ?? null };

  const meta = { url: `${ORIGIN}/c/${token}` };
  if (resolved) {
    // A season reads as part of the name, the way the app's share message says it:
    // "Severance - Season 2". A year or an author stays in brackets: "Dune (2021)".
    const sub = resolved.subtitle;
    meta.title = !sub ? resolved.title
      : sub.startsWith("Season ") ? `${resolved.title} - ${sub}`
      : `${resolved.title} (${sub})`;
    meta.description = "Add it to your deck on TalonDeck.";
    meta.image = resolved.poster;
    meta.card = "summary";
  }
  return fill(request, env, "/c/", data, meta, resolved ? `${resolved.title} — TalonDeck` : null);
}

async function renderPick(request, env, url) {
  const params = url.searchParams;
  const title = clamp(params.get("t"), 40);
  const subtitle = clamp(params.get("d"), 90);
  const author = clamp(params.get("by"), 24);
  // The day the list last changed, yyyy-MM-dd; links made before it was added have none.
  const updated = /^\d{4}-\d{2}-\d{2}$/.test(params.get("u") ?? "") ? params.get("u") : "";
  // Read raw, not through URLSearchParams: a title-only token carries its own
  // escaping, and decoding it twice would break a title containing "%".
  const tokens = url.search
    .slice(1)
    .split("&")
    .filter((pair) => pair.startsWith("c="))
    .map((pair) => pair.slice(2))
    .slice(0, MAX_CARDS);

  const cards = tokens.length ? (await lookup(env, tokens)).filter(Boolean) : [];
  const valid = title && cards.length > 0;
  const data = valid ? { title, subtitle, author, updated, cards, query: url.search.slice(1) } : null;

  const meta = { url: `${ORIGIN}/l/${url.search}` };
  if (valid) {
    meta.title = title;
    const count = `${cards.length} ${cards.length === 1 ? "card" : "cards"}`;
    meta.description = [subtitle, author ? `${count} picked by ${author}` : `${count} on TalonDeck`]
      .filter(Boolean)
      .join(" · ");
    meta.image = cards.find((c) => c.poster)?.poster;
    meta.card = "summary";
  }
  return fill(request, env, "/l/", data, meta, valid ? `${title} — a list on TalonDeck` : null);
}

// MARK: - Helpers

/** Never throws: a page with no card still offers the app. */
async function lookup(env, tokens) {
  try {
    if (!env.CARDS) return [];
    return (await env.CARDS.resolve(tokens)) ?? [];
  } catch (err) {
    console.error("lookup_failed", err);
    return [];
  }
}

function clamp(value, length) {
  return (value ?? "").trim().slice(0, length);
}

function escapeHTML(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[ch]);
}

/** JSON that is safe inside <script>: no `</script>` or `<!--` can be formed. */
function scriptJSON(value) {
  return JSON.stringify(value).replace(/[<\u2028\u2029]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
}

async function fill(request, env, templatePath, data, meta, title) {
  const template = await env.ASSETS.fetch(new Request(new URL(templatePath, request.url)));

  const tags = [
    `<meta property="og:site_name" content="TalonDeck">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${escapeHTML(meta.url)}">`,
    `<meta property="og:title" content="${escapeHTML(meta.title ?? "TalonDeck")}">`,
    `<meta property="og:description" content="${escapeHTML(meta.description ?? "All your media under one app.")}">`,
    `<meta property="og:image" content="${escapeHTML(meta.image ?? `${ORIGIN}/assets/og-image.jpg`)}">`,
    `<meta name="twitter:card" content="${meta.card ?? "summary_large_image"}">`,
    `<script id="share-data" type="application/json">${scriptJSON(data)}</script>`,
  ].join("\n");

  const rewriter = new HTMLRewriter().on("head", {
    element(el) {
      el.append(tags, { html: true });
    },
  });
  if (title) {
    rewriter.on("title", {
      element(el) {
        el.setInnerContent(title);
      },
    });
  }

  const response = rewriter.transform(template);
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  // Short: a link's page is the same for everyone, but a fixed catalog error should
  // not stick for long.
  headers.set("Cache-Control", "public, max-age=300");
  headers.delete("ETag");
  return new Response(response.body, { status: 200, headers });
}
