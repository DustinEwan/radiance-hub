/**
 * radiance-hub submission relay — Cloudflare Worker.
 *
 * Why: the hub is a static GitHub Pages site whose "database" is data/*.json
 * in a GitHub repo. Submitting directly needs repo write access (a collaborator
 * invite + a PAT per person). This relay flips that: the WORKER holds one
 * narrow, repo-scoped token; submitters need no GitHub account, no PAT, no
 * repo access — they just POST the record.
 *
 * Deploy (from this directory):
 *   npx wrangler deploy
 *   npx wrangler secret put GITHUB_TOKEN     # fine-grained PAT, see README.md
 *
 * Endpoints:
 *   GET  /          -> health/info JSON
 *   POST /submit    -> body = a hub record (schema v2); validates, commits
 *                      data/<ts>-<user>.json via the GitHub contents API,
 *                      returns { ok, url, file }
 *
 * Env bindings (wrangler.toml [vars] unless noted):
 *   GITHUB_TOKEN    secret — fine-grained PAT scoped to REPO only (Contents: R/W)
 *   REPO            default "DustinEwan/radiance-hub"
 *   BRANCH          default "main"
 *   DATA_DIR        default "data"
 *   MAX_BYTES       default 2000000 (record size cap)
 *   RATE_PER_HOUR   default 10 (per IP, best-effort per-isolate)
 */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

// UTF-8 -> base64 (Workers btoa is latin1-only; chunk like the site does)
function b64utf8(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH)
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}

// Light validation — same trust model as the site/CLI: records are trusted
// user input; the worker only enforces shape + size, not metric correctness.
function validate(rec, maxBytes) {
  if (!rec || typeof rec !== "object") return "body must be a JSON object";
  if (rec.v !== 2) return "record v must be 2";
  if (typeof rec.user !== "string" || !rec.user.trim()) return "record.user required";
  if (typeof rec.model !== "string" || !rec.model.trim()) return "record.model required";
  if (!rec.combined || typeof rec.combined !== "object") return "record.combined required";
  if (!rec.cats || typeof rec.cats !== "object") return "record.cats required";
  const user = rec.user.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!user) return "record.user has no usable characters";
  return null;
}

// Best-effort per-IP rate limit (in-memory, per isolate). Deters spam; not a
// hard guarantee. For stricter limits, add a Cloudflare rate-limiting rule.
const hits = new Map(); // ip -> { n, resetAt }
function rateLimited(ip, perHour) {
  const now = Date.now();
  let e = hits.get(ip);
  if (!e || now > e.resetAt) { e = { n: 0, resetAt: now + 3600e3 }; hits.set(ip, e); }
  e.n++;
  if (hits.size > 10000) { // crude memory bound
    for (const [k, v] of hits) if (now > v.resetAt) hits.delete(k);
  }
  return e.n > perHour;
}

async function github(env, path, opts = {}) {
  const headers = {
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Authorization": "Bearer " + env.GITHUB_TOKEN,
    ...(opts.headers || {}),
  };
  const res = await fetch("https://api.github.com" + path, { ...opts, headers });
  let body = null;
  try { body = await res.json(); } catch (_) {}
  return { status: res.status, ok: res.ok, body };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const repo = env.REPO || "DustinEwan/radiance-hub";
    const branch = env.BRANCH || "main";
    const dataDir = env.DATA_DIR || "data";
    const maxBytes = parseInt(env.MAX_BYTES, 10) || 2000000;
    const perHour = parseInt(env.RATE_PER_HOUR, 10) || 10;

    if (request.method === "GET") {
      return json({ ok: true, relay: "radiance-hub", repo, branch, schema: 2,
        hint: "POST a hub record (v2) to /submit" });
    }

    if (request.method !== "POST" || (url.pathname !== "/submit" && url.pathname !== "/")) {
      return json({ ok: false, error: "not found — POST a record to /submit" }, 404);
    }
    if (!env.GITHUB_TOKEN) return json({ ok: false, error: "relay misconfigured: GITHUB_TOKEN secret missing" }, 500);

    const ip = request.headers.get("CF-Connecting-IP") || (request.cf && request.cf.connectingIp) || "unknown";
    if (rateLimited(ip, perHour)) {
      return json({ ok: false, error: "rate limit exceeded — try again later" }, 429);
    }

    // --- read + size cap ---
    const len = parseInt(request.headers.get("content-length"), 10);
    if (isFinite(len) && len > maxBytes) return json({ ok: false, error: "record too large (max " + maxBytes + " bytes)" }, 413);
    let text;
    try { text = await request.text(); } catch (_) { return json({ ok: false, error: "could not read body" }, 400); }
    if (text.length > maxBytes) return json({ ok: false, error: "record too large (max " + maxBytes + " bytes)" }, 413);

    let rec;
    try { rec = JSON.parse(text); } catch (_) { return json({ ok: false, error: "body is not valid JSON" }, 400); }
    const bad = validate(rec, maxBytes);
    if (bad) return json({ ok: false, error: "invalid record: " + bad }, 400);

    const user = rec.user.replace(/[^a-zA-Z0-9_-]/g, "");
    const fname = dataDir + "/" + Date.now() + "-" + user + ".json";
    const message = "bb: " + rec.user + " " + (rec.model || "model") + " (" + (rec.quant || "?") + ")";
    const content = b64utf8(JSON.stringify(rec, null, 1));

    // --- commit (409 = filename exists: fetch sha, retry once) ---
    let g = await github(env, "/repos/" + repo + "/contents/" + fname, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, content, branch }),
    });
    if (g.status === 409) {
      const cur = await github(env, "/repos/" + repo + "/contents/" + fname + "?ref=" + branch);
      if (cur.ok && cur.body && cur.body.sha) {
        g = await github(env, "/repos/" + repo + "/contents/" + fname, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message, content, branch, sha: cur.body.sha }),
        });
      }
    }
    if (!g.ok) {
      const msg = (g.body && g.body.message) || ("GitHub HTTP " + g.status);
      return json({ ok: false, error: "commit failed: " + msg }, 502);
    }
    const commitUrl = (g.body && g.body.content && g.body.content.html_url) ||
      ("https://github.com/" + repo + "/blob/" + branch + "/" + fname);
    return json({ ok: true, url: commitUrl, file: fname });
  },
};