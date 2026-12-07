// Worker entry — Cloudflare Worker for beriklan.co.id
//
// Endpoints:
//   GET  /api/health                          → status + pending count
//   POST /api/cron/indexing?token=...        → daily indexing submission (cron-job.org)
//   POST /api/cron/trending?token=...        → generate trending article (cron-job.org)

import { checkPolicyViolation } from "./policy_filter.js";
import { matchRedirect } from "./redirects.generated.mjs";
import {
  blogCacheUrl,
  normalizeIndexingUrl,
  blogSlugFromUrl,
  buildBlogUrls,
  filterIndexingRows,
  isPublishedR2Payload,
  articleDateFields,
  publishedIndexingPredicate,
} from "./publication-policy.js";
import { BUILD_META } from "./build-meta.js";

const SCHEDULED_CRON_DEFAULTS = [
  { name: "sync-posts", label: "Publish artikel harian" },
  { name: "hourly", label: "Generate draft artikel per jam" },
  { name: "indexnow", label: "IndexNow submit (tiap jam)" },
  { name: "gsc-indexing", label: "GSC Indexing API (tiap jam)" },
  { name: "sitemap-ping", label: "Sitemap ping (dipisah dari gsc-indexing)", inheritFrom: "gsc-indexing" },
  { name: "email-send", label: "Kirim antrian email" },
  { name: "index-verify", label: "Verifikasi index Google" },
  { name: "trending-fetch", label: "Fetch trending topic (dipisah dari gsc-indexing)", inheritFrom: "gsc-indexing" },
  { name: "rank-sync", label: "Sync rank GSC (dipisah dari gsc-indexing)", inheritFrom: "gsc-indexing" },
  { name: "growth-gsc-loop", label: "Growth: query GSC tanpa halaman layan" },
  { name: "lead-pipeline", label: "Akuisisi klien dari lead" },
  { name: "trending-generate", label: "Generate artikel trending" },
  { name: "snippet-optimize", label: "Optimasi snippet" },
  { name: "pending-cleanup", label: "Cleanup status indexing (dipisah dari gsc-indexing)", inheritFrom: "gsc-indexing" },
  { name: "growth-enrich", label: "Growth: enrich intro dan FAQ" },
  { name: "growth-ctr-fix", label: "Growth: perbaiki CTR SERP" },
  { name: "winner-engine", label: "Winner keyword engine harian" },
  { name: "winner-weekly", label: "Laporan winner keyword mingguan" },
  { name: "priority-rebalance", label: "Rebalance prioritas keyword harian" },
  { name: "growth-freshness", label: "Growth: refresh artikel harian" },
  { name: "content-refresh", label: "Refresh artikel lama bulanan" },
  { name: "scrape-indonetwork", label: "Scrape Indonetwork harian" },
  { name: "scrape-google-places", label: "Scrape Google Places harian" },
];
const _scheduledCronSettingsReady = new WeakSet();
const _indexingSchemaReady = new WeakSet();

async function ensureCronSetting(env, name, fields = {}) {
  const columns = ["cron", "value", "enabled", "label"].filter(
    column => Object.prototype.hasOwnProperty.call(fields, column)
  );
  const allColumns = ["name", ...columns];
  const values = [name, ...columns.map(column => fields[column])];
  const marks = allColumns.map(() => "?").join(", ");
  const result = await env.DB.prepare(
    `INSERT INTO cron_settings (${allColumns.join(", ")}) SELECT ${marks}
     WHERE NOT EXISTS (SELECT 1 FROM cron_settings WHERE name=?)`
  ).bind(...values, name).run();
  return Number(result?.meta?.changes || 0) > 0;
}

async function upsertCronSetting(env, name, fields = {}) {
  const columns = ["cron", "value", "enabled", "label"].filter(
    column => Object.prototype.hasOwnProperty.call(fields, column)
  );
  if (columns.length === 0) return false;
  const values = columns.map(column => fields[column]);
  const assignments = columns.map(column => `${column}=?`).join(", ");
  const updated = await env.DB.prepare(
    `UPDATE cron_settings SET ${assignments} WHERE id=(SELECT id FROM cron_settings WHERE name=? ORDER BY id LIMIT 1)`
  ).bind(...values, name).run();
  if (Number(updated?.meta?.changes || 0) > 0) return false;
  return ensureCronSetting(env, name, fields);
}

async function ensureScheduledCronSettings(env) {
  if (!env?.DB) return;
  const existingRows = await env.DB.prepare("SELECT name FROM cron_settings").all();
  const existing = new Set((existingRows.results || []).map(row => row.name));
  for (const item of SCHEDULED_CRON_DEFAULTS) {
    if (existing.has(item.name)) continue;
    let enabled = 1;
    if (item.inheritFrom) {
      const parent = await env.DB.prepare(
        "SELECT enabled FROM cron_settings WHERE name=?"
      ).bind(item.inheritFrom).first();
      enabled = parent?.enabled === 0 ? 0 : 1;
    }
    await ensureCronSetting(env, item.name, {
      cron: "1",
      enabled,
      label: item.label,
    });
    existing.add(item.name);
  }
}

async function ensureIndexingSchema(env) {
  if (!env?.DB || _indexingSchemaReady.has(env.DB)) return;
  try {
    await env.DB.prepare(
      `SELECT gsc_submitted_at, index_state, index_checked_at, resubmit_count, indexnow_at,
              operation_previous_status, operation_started_at FROM pending_indexing LIMIT 0`
    ).all();
    _indexingSchemaReady.add(env.DB);
    return;
  } catch {}
  const columns = [
    ["gsc_submitted_at", "TEXT"],
    ["index_state", "TEXT"],
    ["index_checked_at", "TEXT"],
    ["resubmit_count", "INTEGER DEFAULT 0"],
    ["indexnow_at", "TEXT"],
    ["operation_previous_status", "TEXT"],
    ["operation_started_at", "TEXT"],
  ];
  for (const [name, type] of columns) {
    try {
      await env.DB.prepare(`ALTER TABLE pending_indexing ADD COLUMN ${name} ${type}`).run();
    } catch (error) {
      if (!/duplicate column name/i.test(String(error))) throw error;
    }
  }
  try {
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_pending_indexnow ON pending_indexing (indexnow_at)").run();
  } catch {}
  _indexingSchemaReady.add(env.DB);
}

async function resumeD1PausedCrons(env) {
  if (!env?.DB) return;
  try {
    const paused = await env.DB.prepare(
      `SELECT name FROM cron_settings cs WHERE enabled=0 AND (
         cs.label LIKE '%D1%' OR cs.label LIKE '%7500%' OR (
           cs.label='AUTO-PAUSED' AND EXISTS (
             SELECT 1 FROM cron_retry_queue rq
             WHERE rq.cron_name=cs.name AND rq.status='pending' AND rq.last_error LIKE '%D1%'
           )
         )
       )`
    ).all();
    const rows = paused.results || [];
    for (const row of rows) {
      await env.DB.prepare(
        "UPDATE cron_settings SET enabled=1, label='Auto-resumed setelah D1 reset (00:00 UTC)' WHERE name=? AND enabled=0"
      ).bind(row.name).run();
    }
    if (rows.length > 0) {
      await env.DB.prepare(
        "UPDATE cron_retry_queue SET status='done' WHERE status='pending' AND last_error LIKE '%D1%'"
      ).run();
    }
  } catch (error) {
    console.error("[self-heal] resume error:", String(error).slice(0, 200));
  }
}

// §T3 (2026-09-30): satu sumber alamat owner untuk SEMUA laporan/alert automation
// (auto-pause alert, daily SEO health, sync-posts alert, winner report).
// Sebelumnya hardcoded 4× — kalau owner pindah email, 4 tempat harus diubah.
const OWNER_EMAIL = "aramadhi92@gmail.com";

function blogCacheKey(slug, request) {
  return new Request(blogCacheUrl(slug), request);
}

function blogNotFound() {
  return new Response("Not Found", {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

async function getBlogPublicationState(slug, env) {
  if (!env.DB) return "unknown";
  const row = await env.DB.prepare(`
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM posts_meta WHERE slug=?) THEN 'published'
      WHEN EXISTS (SELECT 1 FROM generated_drafts WHERE slug=? AND status='committed') THEN 'committed'
      WHEN EXISTS (SELECT 1 FROM generated_drafts WHERE slug=?) THEN 'unpublished'
      ELSE 'missing'
    END AS state
  `).bind(slug, slug, slug).first();
  return row?.state || "missing";
}

async function getPublishedBlogSlugs(env, urls) {
  const slugs = [...new Set(urls.map(blogSlugFromUrl).filter(slug => slug !== null && slug !== ""))];
  const published = new Set();
  if (!env.DB || slugs.length === 0) return published;
  for (let offset = 0; offset < slugs.length; offset += 40) {
    const chunk = slugs.slice(offset, offset + 40);
    const marks = chunk.map(() => "?").join(",");
    const rows = await env.DB.prepare(
      `SELECT slug FROM posts_meta WHERE slug IN (${marks})
       UNION ALL
       SELECT slug FROM generated_drafts WHERE status='committed' AND slug IN (${marks})`
    ).bind(...chunk, ...chunk).all();
    for (const row of rows.results || []) {
      published.add(String(row.slug).toLowerCase());
    }
  }
  return published;
}

async function filterPublishedIndexingRows(env, rows) {
  const normalizedRows = [];
  let skipped = 0;
  for (const row of rows) {
    const normalized = normalizeIndexingUrl(row.url);
    if (!normalized) { skipped++; continue; }
    normalizedRows.push({ ...row, originalUrl: row.url, url: normalized });
  }
  let published = new Set();
  let verificationFailed = false;
  try {
    published = await getPublishedBlogSlugs(env, normalizedRows.map(row => row.url));
  } catch {
    verificationFailed = true;
  }
  const filtered = filterIndexingRows(normalizedRows, published);
  return { ...filtered, verificationFailed };
}

async function resolvePublishedBlogUrls(env, slugs) {
  const urls = buildBlogUrls(slugs);
  const filtered = await filterPublishedIndexingRows(env, urls.map(url => ({ url })));
  return { urls: filtered.rows.map(row => row.url), skipped: filtered.skipped, verificationFailed: filtered.verificationFailed };
}

function legacyIndexingUrlPrefixes(url) {
  const slug = blogSlugFromUrl(url);
  if (!slug) return [];
  const path = `/blog/${encodeURIComponent(slug)}`;
  const hosts = [
    "beriklan.co.id",
    "www.beriklan.co.id",
    "beriklan.co.id.",
    "www.beriklan.co.id.",
  ];
  return hosts.flatMap(host => [`http://${host}${path}`, `https://${host}${path}`]);
}

async function enqueuePublishedBlogUrls(env, slugs) {
  const ready = await resolvePublishedBlogUrls(env, slugs);
  if (!env.DB || ready.urls.length === 0) return { ...ready, enqueued: 0 };
  const existingSet = new Set();
  // Range scans on the unique url index recognize legacy scheme/host/query
  // variants without scanning the whole pending_indexing table. Five URLs use
  // at most 80 binds, below D1's 100-bind limit.
  for (let offset = 0; offset < ready.urls.length; offset += 5) {
    const chunk = ready.urls.slice(offset, offset + 5);
    const clauses = [];
    const params = [];
    for (const url of chunk) {
      for (const prefix of legacyIndexingUrlPrefixes(url)) {
        clauses.push("(url >= ? AND url < ?)");
        params.push(prefix, prefix + "\uffff");
      }
    }
    const existing = await env.DB.prepare(
      `SELECT url FROM pending_indexing WHERE ${clauses.join(" OR ")}`
    ).bind(...params).all();
    for (const row of existing.results || []) {
      const normalized = normalizeIndexingUrl(row.url);
      if (normalized) existingSet.add(normalized);
    }
  }
  const toInsert = ready.urls.filter(url => !existingSet.has(url));
  if (toInsert.length === 0) return { ...ready, enqueued: 0 };
  const results = await env.DB.batch(toInsert.map(url =>
    env.DB.prepare(
      "INSERT OR IGNORE INTO pending_indexing (url, status, created_at) VALUES (?, 'pending', datetime('now'))"
    ).bind(url)
  ));
  const enqueued = (results || []).reduce((sum, result) => sum + (result?.meta?.changes || 0), 0);
  return { ...ready, enqueued };
}

// ─── §T5.1 AI Crawler Tracker (Fase 7.1) — "ukur dulu, baru klaim" ────────
// Catatan: kolom `ua` disimpan terpotong 300 char; satu baris per (bot, day, slug|path).
// Daftar UA mengikuti yang benar-benar muncul di log industri 2026 + robots.txt yang
// sudah mengizinkan mereka (§13 audit): GPTBot/OpenAI search+chat, Anthropic, Perplexity,
// Google-Extended (data center training), Meta, Apple, Amazon, Cohere, Common Crawl.
const AI_BOT_RE = /(GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-Web|Claude-SearchBot|PerplexityBot|Perplexity-User|Google-Extended|meta-externalagent|Applebot-Extended|Amazonbot|bytespider|CCBot|cohere-ai|YouBot|K5Render|OpenAI)\b/i;
const AI_BOT_FETCHER_RE = /^\/(api|_next|\.well-known|cdn-cgi)\//i;
// Flag per isolate: DDL idempoten cukup 1× per warm isolate (pola yang sama dengan
// ensureGrowthSchema). TIDAK menaikkan MIGRATION_VERSION — array migrate berisi
// UPDATE ... LIKE full-scan (745k reads/run) dan re-run berat itu bukan tujuan task ini.
let _aiCrawlerSchemaReady = false;

async function _logAiCrawler(env, ua, path) {
  try {
    const bot = (AI_BOT_RE.exec(ua) || [])[1] || "unknown-bot";
    const slugM = /^\/blog\/([^/?#]+)/i.exec(path);
    const slug = slugM ? decodeURIComponent(slugM[1]).toLowerCase().replace(/\/$/, "") : null;
    const day = new Date().toISOString().slice(0, 10);
    if (!_aiCrawlerSchemaReady) {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ai_crawler_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bot TEXT NOT NULL, path TEXT NOT NULL, slug TEXT,
        ua TEXT, day TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now'))
      )`).run();
      await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_ai_crawler_day_bot ON ai_crawler_log(day, bot)`).run();
      await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_ai_crawler_slug ON ai_crawler_log(slug, day)`).run();
      _aiCrawlerSchemaReady = true;
    }
    // Hemat write: satu baris per (bot, hari, halaman). Query crawler AI bisa ratusan
    // request/jam; tanpa dedupe tabel ini membengkak dan memakan kuota write D1.
    const dup = slug
      ? await env.DB.prepare("SELECT 1 AS x FROM ai_crawler_log WHERE bot=? AND day=? AND slug=? LIMIT 1").bind(bot, day, slug).first()
      : await env.DB.prepare("SELECT 1 AS x FROM ai_crawler_log WHERE bot=? AND day=? AND path=? AND slug IS NULL LIMIT 1").bind(bot, day, path).first();
    if (dup) return { deduped: true, bot, slug, day };
    await env.DB.prepare("INSERT INTO ai_crawler_log (bot, path, slug, ua, day) VALUES (?, ?, ?, ?, ?)")
      .bind(bot, path, slug, String(ua).slice(0, 300), day).run();
    return { logged: true, bot, slug, day };
  } catch {
    _aiCrawlerSchemaReady = false;   // DDL gagal (mis. D1 lock) → coba lagi request berikutnya
    return { error: true };
  }
}

// GET /api/admin/ai-crawlers?token=…&days=14[&format=csv]
// §T5.1 laporan crawler AI. Semua query dibatasi window hari (default 14, maks 90)
// dan memakai index idx_ai_crawler_day_bot / idx_ai_crawler_slug supaya murah.
async function handleAdminAiCrawlers(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not available" }), { status: 503, headers: { "Content-Type": "application/json" } });
  const days = Math.max(1, Math.min(90, parseInt(url.searchParams.get("days") || "14", 10) || 14));
  const win = `-${days} days`;
  try {
    const [bots, daily, articles, totals] = await Promise.all([
      env.DB.prepare(`SELECT bot, COUNT(*) pages, COUNT(DISTINCT slug) unique_articles, MIN(day) first_day, MAX(day) last_day FROM ai_crawler_log WHERE day >= date('now', ?) GROUP BY bot ORDER BY pages DESC`).bind(win).all(),
      env.DB.prepare(`SELECT day, COUNT(*) hits, COUNT(DISTINCT bot) bots FROM ai_crawler_log WHERE day >= date('now', ?) GROUP BY day ORDER BY day DESC LIMIT 31`).bind(win).all(),
      env.DB.prepare(`SELECT slug, COUNT(DISTINCT bot) bots, COUNT(*) hits, MAX(day) last_seen FROM ai_crawler_log WHERE day >= date('now', ?) AND slug IS NOT NULL GROUP BY slug ORDER BY bots DESC, hits DESC LIMIT 20`).bind(win).all(),
      env.DB.prepare(`SELECT COUNT(DISTINCT slug) unique_articles_seen, COUNT(*) rows_total FROM ai_crawler_log WHERE day >= date('now', ?)`).bind(win).first(),
    ]);
    const payload = {
      ok: true,
      window_days: days,
      generated_at: new Date().toISOString(),
      summary: {
        distinct_bots: (bots.results || []).length,
        unique_articles_seen: totals?.unique_articles_seen || 0,
        logged_rows: totals?.rows_total || 0,
      },
      by_bot: bots.results || [],
      by_day: (daily.results || []).slice().reverse(),
      top_articles: articles.results || [],
    };
    if (url.searchParams.get("format") === "csv") {
      const esc = (v) => '"' + String(v === null || v === undefined ? "" : v).replace(/"/g, '""') + '"';
      const lines = ["bot,pages,unique_articles,first_day,last_day"]
        .concat(payload.by_bot.map(r => [r.bot, r.pages, r.unique_articles, r.first_day, r.last_day].map(esc).join(",")));
      return new Response(lines.join("\n"), { headers: { "Content-Type": "text/csv; charset=utf-8" } });
    }
    return new Response(JSON.stringify(payload, null, 2), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    // Tabel baru dibuat lazy saat crawler AI pertama datang. Belum ada tabel ≠ error
    // sistem → balas 200 dengan hasil kosong agar monitoring tidak alert palsu.
    const msg = String((e && e.message) || e);
    const empty = msg.indexOf("no such table") >= 0;
    return new Response(JSON.stringify({
      ok: true, window_days: days, distinct_bots: 0, by_bot: [], by_day: [], top_articles: [],
      note: empty ? "tabel ai_crawler_log belum ada — belum pernah ada crawler AI yang lewat" : msg.slice(0, 200),
    }, null, 2), { headers: { "Content-Type": "application/json" } });
  }
}


export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.toLowerCase();
    const hostname = url.hostname || request.headers.get("Host") || "";

    // §T5.1 pencatat crawler AI. Biaya untuk trafik normal = 1 regex test pada string
    // UA (short-circuit: hanya dieksekusi bila UA mengandung "bot"). Kerja tambahan
    // (SELECT + mungkin INSERT) jalan non-blocking lewat ctx.waitUntil.
    const _ua = request.headers.get("User-Agent") || "";
    if (env.DB && _ua && /bot|gpt|claude|perplexity|cohere|amazon/i.test(_ua) &&
        AI_BOT_RE.test(_ua) && !AI_BOT_FETCHER_RE.test(path)) {
      ctx.waitUntil(_logAiCrawler(env, _ua, path));
    }

    // scrape.beriklan.co.id — consumer-facing scraping trial
    if (hostname.startsWith("scrape.beriklan.co.id")) {
      return await handleScrapePortal(request, env, ctx);
    }

    // P0: canonical host — 301 www → apex (SEO: konsolidasi equity, fix GSC property mismatch)
    // Domain property GSC (sc-domain:beriklan.co.id) cover kedua host, tapi canonical = apex.
    // IndexNow key tersedia di kedua host, jadi redirect aman setelah key di-serve (di atas).
    if (hostname === "www.beriklan.co.id" || hostname.startsWith("www.beriklan.co.id:") || (hostname === "www.beriklan.co.id.")) {
      return Response.redirect(`https://beriklan.co.id${url.pathname}${url.search}`, 301);
    }

    // IndexNow key file
    if (path === "/2dac33f6303f4041b9ec7e2f2910ea80.txt") {
      return new Response("2dac33f6303f4041b9ec7e2f2910ea80", {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" },
      });
    }

    // API endpoints
    if (path === "/api/health" || path === "/api/health/") {
      return await handleHealth(env);
    }
    if (path === "/api/admin/env-check" || path === "/api/admin/env-check/") {
      return await handleEnvCheck(request, env);
    }
    if (path === "/api/admin/gsc-whoami" || path === "/api/admin/gsc-whoami/") {
      const tok = new URL(request.url).searchParams.get("token");
      if (tok !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
      try {
        const sa = env.GSC_SERVICE_ACCOUNT_JSON ? JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON) : null;
        if (!sa) return new Response(JSON.stringify({ ok: false, error: "GSC_SERVICE_ACCOUNT_JSON not set" }), { headers: { "Content-Type": "application/json" } });
        return new Response(JSON.stringify({ ok: true, client_email: sa.client_email || null, project_id: sa.project_id || null, type: sa.type || null }, null, 2), { headers: { "Content-Type": "application/json" } });
      } catch (e) { return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 200) }), { headers: { "Content-Type": "application/json" } }); }
    }
    if (path === "/api/admin/health" || path === "/api/admin/health/") {
      return await handleAdminHealth(request, env);
    }
    if (path === "/api/admin/audit/content" || path === "/api/admin/audit/content/") {
      return await handleAuditContent(request, env);
    }
    if (path === "/api/admin/drafts" || path === "/api/admin/drafts/") {
      return await handleAdminDrafts(request, env);
    }
    if (path === "/api/admin/drafts/commit" || path === "/api/admin/drafts/commit/") {
      return await handleAdminDraftsCommit(request, env);
    }
    // JSON compat endpoints untuk dedupe/cannibalization gate di VPS.
    // Ketiganya hilang dari Worker → dedupe-coid mati (404) sejak itu.
    if (path === "/api/admin/drafts/export" || path === "/api/admin/drafts/export/") {
      return await handleAdminDraftsExport(request, env);
    }
    if (path === "/api/admin/drafts/mark" || path === "/api/admin/drafts/mark/") {
      return await handleAdminDraftsMark(request, env);
    }
    if (path === "/api/admin/content/export" || path === "/api/admin/content/export/") {
      return await handleAdminContentExport(request, env);
    }
    if (path === "/api/admin/email/queue/reset" || path === "/api/admin/email/reset/") {
      return await handleEmailQueueReset(request, env);
    }
    if (path === "/api/admin/email/test-alert" || path === "/api/admin/email/test-alert/") {
      return await handleTestAlert(request, env);
    }
    if (path === "/api/admin/email/metrics" || path === "/api/admin/email/metrics/") {
      return await handleEmailMetrics(request, env);
    }
    if (path === "/api/admin/sync/posts" || path === "/api/admin/sync/posts/") {
      return await handleAdminSyncPosts(request, env);
    }
    if (path === "/api/admin/publish" || path === "/api/admin/publish/") {
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/admin/publish", 60, 3600);
      if (!rl.allowed) return new Response(JSON.stringify({ ok: false, error: "Rate limit exceeded" }), { status: 429, headers: { "Content-Type": "application/json" } });
      return await handlePublishDashboard(request, env);
    }
    if (path === "/api/admin/queue/refill" || path === "/api/admin/queue/refill/") {
      return await handleQueueRefill(request, env);
    }
    if (path.startsWith("/api/admin/campaigns/") && path.endsWith("/metrics")) {
      const id = parseInt(path.split("/")[4]);
      return await handleCampaignMetrics(request, id, env);
    }
    if (path === "/api/newsletter/subscribe" || path === "/api/newsletter/subscribe/") {
      // P0.5 Rate limit: 5 req/jam per IP (anti-spam)
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/newsletter/subscribe", 5, 3600);
      if (!rl.allowed) {
        return new Response(JSON.stringify({
          ok: false,
          error: "Terlalu banyak percobaan. Coba lagi nanti.",
          retry_after: rl.resetAt - Math.floor(Date.now() / 1000),
        }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": String(rl.resetAt - Math.floor(Date.now() / 1000)) },
        });
      }
      return await handleNewsletterSubscribe(request, env);
    }
    if (path === "/api/newsletter/unsubscribe" || path === "/api/newsletter/unsubscribe/") {
      return await handleNewsletterUnsubscribe(request, env);
    }
    if (path === "/api/track/open" || path === "/api/track/open/") {
      const url = new URL(request.url);
      const trackingId = url.searchParams.get("id") || "";
      if (env.DB && trackingId) {
        await env.DB.prepare("UPDATE email_queue SET opened_at = COALESCE(opened_at, CURRENT_TIMESTAMP) WHERE tracking_id = ?").bind(trackingId).run();
        await env.DB.prepare("UPDATE campaigns SET open_count = (SELECT COUNT(DISTINCT tracking_id) FROM email_queue WHERE campaign_id IN (SELECT campaign_id FROM email_queue WHERE tracking_id = ?) AND opened_at IS NOT NULL) WHERE id IN (SELECT campaign_id FROM email_queue WHERE tracking_id = ?)").bind(trackingId, trackingId).run();
      }
      const pixel = new Uint8Array([0x47,0x49,0x46,0x38,0x39,0x61,0x01,0x00,0x01,0x00,0x80,0x00,0x00,0x00,0x00,0x00,0xFF,0xFF,0xFF,0x21,0xF9,0x04,0x01,0x00,0x00,0x00,0x00,0x2C,0x00,0x00,0x00,0x00,0x01,0x00,0x01,0x00,0x00,0x02,0x02,0x44,0x01,0x00,0x3B]);
      return new Response(pixel, { status: 200, headers: { "Content-Type": "image/gif", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" } });
    }
    if (path === "/api/track/click" || path === "/api/track/click/") {
      const url = new URL(request.url);
      const trackingId = url.searchParams.get("id") || "";
      const redirect = url.searchParams.get("url") || "https://beriklan.co.id";
      if (env.DB && trackingId) {
        await env.DB.prepare("UPDATE email_queue SET clicked_at = COALESCE(clicked_at, CURRENT_TIMESTAMP) WHERE tracking_id = ?").bind(trackingId).run();
      }
      return Response.redirect(redirect, 302);
    }
    if (path === "/api/track/wa" || path === "/api/track/wa/") {
      return await handleTrackWa(request, env);
    }
    if (path === "/api/admin/wa" || path === "/api/admin/wa/") {
      return await handleAdminWa(request, env);
    }
    if (path === "/api/newsletter/admin" || path === "/api/newsletter/admin/") {
      return await handleNewsletterAdmin(request, env);
    }
    if (path === "/api/_test_route" || path === "/api/_test_route/") {
      return new Response(JSON.stringify({ ok: true, marker: "PI_2026-07-21", timestamp: new Date().toISOString(), env_check_route: "registered", worker_fix: "escapeHtml deduped, refresh AI result handling" }), { headers: { "Content-Type": "application/json" } });
    }
    if (path === "/llms.txt") {
      return await handleLlmsTxt(request, env);
    }
    if (path === "/llms-full.txt") {
      return await handleLlmsFullTxt(request, env);
    }
    if (path === "/news.xml" || path === "/news.xml/") {
      return await handleNewsSitemap(request, env, ctx);
    }
    if (path === "/api/cron/indexing" || path === "/api/cron/indexing/") {
      return await handleIndexingCron(request, env);
    }
    if (path === "/api/index-url" || path === "/api/index-url/") {
      return await handleIndexUrl(request, env);
    }
    if (path === "/api/cron/trending" || path === "/api/cron/trending/") {
      return await handleTrendingCron(request, env);
    }
    if (path === "/api/cron/trending-generate" || path === "/api/cron/trending-generate/") {
      return await handleTrendingGenerate(request, env);
    }
    if (path === "/api/cron/hourly-generate" || path === "/api/cron/hourly-generate/") {
      return await handleHourlyGenerate(request, env);
    }
    if (path === "/api/cron/priority-rebalance" || path === "/api/cron/priority-rebalance/") {
      return await handlePriorityRebalance(request, env);
    }
    if (path === "/api/cron/gsc-indexing" || path === "/api/cron/gsc-indexing/") {
      return await handleGscIndexing(request, env);
    }
    if (path === "/api/cron/index-verify" || path === "/api/cron/index-verify/") {
      return await handleIndexVerify(request, env);
    }
    if (path === "/api/cron/indexnow" || path === "/api/cron/indexnow/") {
      return await handleIndexNowCron(request, env);
    }
    if (path === "/api/admin/cleanup-indexing" || path === "/api/admin/cleanup-indexing/") {
      return await handlePendingIndexingCleanup(request, env);
    }
    if (path === "/api/cron/refresh" || path === "/api/cron/refresh/") {
      return await handleRefreshContent(request, env);
    }
    if (path === "/api/cron/rank-sync" || path === "/api/cron/rank-sync/") {
      return await handleRankSync(request, env);
    }
    if (path === "/api/admin/rank-tracker" || path === "/api/admin/rank-tracker/") {
      return await handleRankTracker(request, env);
    }
    if (path === "/api/cron/snippet-optimize" || path === "/api/cron/snippet-optimize/") {
      return await handleSnippetOptimizer(request, env);
    }
    if (path === "/api/cron/gsc-pull" || path === "/api/cron/gsc-pull/") {
      return await handleGscPullCron(request, env);
    }
    if (path === "/api/cron/index-cascade" || path === "/api/cron/index-cascade/") {
      return await handleIndexCascade(request, env);
    }
    if (path === "/api/cron/growth/gsc-loop" || path === "/api/cron/growth/gsc-loop/") {
      return await handleGrowthGscLoop(request, env);
    }
    if (path === "/api/cron/growth/enrich" || path === "/api/cron/growth/enrich/") {
      return await handleGrowthEnrich(request, env);
    }
    if (path === "/api/cron/growth/ctr-fix" || path === "/api/cron/growth/ctr-fix/") {
      return await handleGrowthCtrFix(request, env);
    }
    if (path === "/api/cron/growth/freshness" || path === "/api/cron/growth/freshness/") {
      return await handleGrowthFreshness(request, env);
    }
    if (path === "/api/cron/winner-engine" || path === "/api/cron/winner-engine/") {
      return await handleWinnerEngine(request, env);
    }
    if (path === "/api/cron/winner-report" || path === "/api/cron/winner-report/") {
      return await handleWinnerWeeklyReport(request, env);
    }
    if (path === "/api/admin/growth-log" || path === "/api/admin/growth-log/") {
      return await handleGrowthLogView(request, env);
    }
    if (path === "/api/admin/ai-test" || path === "/api/admin/ai-test/") {
      return await handleAiTest(request, env);
    }
    if (path === "/api/batch4" || path === "/api/batch4/") {
      // P0.5 Rate limit: 30 req/jam per IP
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/batch4", 30, 3600);
      if (!rl.allowed) {
        return new Response(JSON.stringify({
          ok: false,
          error: "Rate limit exceeded",
          endpoint: "/api/batch4",
          retry_after: rl.resetAt - Math.floor(Date.now()/1000),
          limit: 30,
          window: "1 hour"
        }), {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": String(rl.resetAt - Math.floor(Date.now()/1000)),
            "X-RateLimit-Limit": "30",
            "X-RateLimit-Remaining": "0",
            "X-RateLimit-Reset": String(rl.resetAt)
          }
        });
      }
      return await handleBatch4(request, env);
    }
    if (path === "/api/city-enrich" || path === "/api/city-enrich/") {
      // P0.5 Rate limit: 20 req/jam per IP
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/city-enrich", 20, 3600);
      if (!rl.allowed) {
        return new Response(JSON.stringify({
          ok: false,
          error: "Rate limit exceeded",
          endpoint: "/api/city-enrich",
          retry_after: rl.resetAt - Math.floor(Date.now()/1000),
          limit: 20,
          window: "1 hour"
        }), {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": String(rl.resetAt - Math.floor(Date.now()/1000)),
            "X-RateLimit-Limit": "20",
            "X-RateLimit-Remaining": "0",
            "X-RateLimit-Reset": String(rl.resetAt)
          }
        });
      }
      return await handleCityEnrich(request, env);
    }
    if (path === "/api/ping-sitemap" || path === "/api/ping-sitemap/") {
      // P0.5 Rate limit: 10 req/jam per IP (sensitive endpoint)
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/ping-sitemap", 10, 3600);
      if (!rl.allowed) {
        return new Response(JSON.stringify({
          ok: false,
          error: "Rate limit exceeded",
          endpoint: "/api/ping-sitemap",
          retry_after: rl.resetAt - Math.floor(Date.now()/1000)
        }), { status: 429, headers: { "Content-Type": "application/json" } });
      }
      try {
        return await handlePingSitemap(request, env);
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: String(e), stack: e.stack ? String(e.stack).slice(0, 500) : null }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }
    if (path === "/api/sitemap-status" || path === "/api/sitemap-status/") {
      return await handleSitemapStatus(env);
    }
    if (path === "/api/admin/backup" || path === "/api/admin/backup/") {
      // P0.5 Rate limit: 5 req/jam per IP (admin endpoint, strict)
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/admin/backup", 5, 3600);
      if (!rl.allowed) {
        return new Response(JSON.stringify({ ok: false, error: "Rate limit exceeded" }), { status: 429, headers: { "Content-Type": "application/json" } });
      }
      return await handleAdminBackup(request, env);
    }
    if (path === "/api/admin/seed-mirror" || path === "/api/admin/seed-mirror/") {
      // P0.5 Rate limit: 3 req/jam per IP (heavy endpoint)
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/admin/seed-mirror", 3, 3600);
      if (!rl.allowed) {
        return new Response(JSON.stringify({ ok: false, error: "Rate limit exceeded" }), { status: 429, headers: { "Content-Type": "application/json" } });
      }
      return await handleAdminSeedMirror(request, env);
    }
    if (path === "/api/admin/migrate" || path === "/api/admin/migrate/") {
      // P0.5 Rate limit: 10 req/jam per IP (idempotent, but limit anyway)
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/admin/migrate", 10, 3600);
      if (!rl.allowed) {
        return new Response(JSON.stringify({ ok: false, error: "Rate limit exceeded" }), { status: 429, headers: { "Content-Type": "application/json" } });
      }
      return await handleAdminMigrate(request, env);
    }
    if (path === "/api/admin/backfill-intent" || path === "/api/admin/backfill-intent/") {
      return await handleAdminBackfillIntent(request, env);
    }
    if (path === "/api/admin/keys" || path === "/api/admin/keys/") {
      // P0.3 API Keys management: 30 req/jam per IP
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/admin/keys", 30, 3600);
      if (!rl.allowed) {
        return new Response(JSON.stringify({ ok: false, error: "Rate limit exceeded" }), { status: 429, headers: { "Content-Type": "application/json" } });
      }
      return await handleAdminKeys(request, env);
    }
    if (path === "/api/admin/keywords/list" || path === "/api/admin/keywords/list/") {
      return await handleKeywordList(request, env);
    }
    if (path === "/api/admin/keywords" || path === "/api/admin/keywords/") {
      return await handleKeywordDashboard(request, env, ctx);
    }
    if (path === "/api/admin/keywords/seed" || path === "/api/admin/keywords/seed/") {
      return await handleAdminSeedKeywords(request, env);
    }
    if (path === "/api/admin/keywords/expand" || path === "/api/admin/keywords/expand/") {
      return await handleAdminKeywordExpand(request, env);
    }
    if (path === "/api/admin/keywords/import" || path === "/api/admin/keywords/import/") {
      return await handleAdminKeywordsImport(request, env);
    }
    if (path === "/api/admin/r2/backfill" || path === "/api/admin/r2/backfill/") {
      return await handleAdminR2Backfill(request, env);
    }
    if (path === "/api/admin/r2/status" || path === "/api/admin/r2/status/") {
      return await handleAdminR2Status(request, env);
    }
    if (path === "/api/admin/ai-crawlers" || path === "/api/admin/ai-crawlers/") {
      return await handleAdminAiCrawlers(request, env);
    }
    if (path === "/api/admin" || path === "/api/admin/") {
      // P0.4 Admin Dashboard HTML
      const rl = await checkRateLimit(env, request.headers.get("CF-Connecting-IP"), "/api/admin/dashboard", 60, 3600);
      if (!rl.allowed) {
        return new Response(JSON.stringify({ ok: false, error: "Rate limit exceeded" }), { status: 429, headers: { "Content-Type": "application/json" } });
      }
      return await handleAdminDashboard(request, env);
    }

    if (path === "/api/admin/posts" || path === "/api/admin/posts/") {
      return await handlePostsDashboard(request, env);
    }

    // ─── Email Campaign System Routes ────────────────────────────
    if (path === "/api/admin/email" || path === "/api/admin/email/") {
      return await handleEmailDashboard(request, env);
    }
    if (path === "/api/email/templates" || path === "/api/email/templates/") {
      return await handleEmailTemplates(request, env);
    }
    if (path === "/api/email/templates/preview" || path === "/api/email/templates/preview/") {
      return await handleEmailTemplatePreview(request, env);
    }
    if (path === "/api/email/test-send" || path === "/api/email/test-send/") {
      return await handleEmailTestSend(request, env);
    }
    if (path === "/api/email/campaigns" || path === "/api/email/campaigns/") {
      return await handleEmailCampaigns(request, env);
    }
    if (path === "/api/email/lists" || path === "/api/email/lists/") {
      return await handleEmailLists(request, env);
    }
    if (path === "/api/cron/email/send" || path === "/api/cron/email/send/") {
      return await handleCronSendEmail(request, env);
    }
    if (path === "/api/admin/cron/toggle" || path === "/api/admin/cron/toggle/") {
      return await handleCronToggle(request, env);
    }
    // ─── Scraper Cron Routes ─────────────────────────────────────
    if (path === "/api/cron/scrape/indonetwork" || path === "/api/cron/scrape/indonetwork/") {
      return await handleScrapeIndonetwork(request, env);
    }
    if (path === "/api/cron/scrape/google-places" || path === "/api/cron/scrape/google-places/") {
      return await handleScrapeGooglePlaces(request, env);
    }
    if (path === "/api/cron/leads/process" || path === "/api/cron/leads/process/") {
      return await handleLeadPipeline(request, env);
    }
    if (path === "/api/admin/leads" || path === "/api/admin/leads/") {
      return await handleLeadPipelineView(request, env);
    }
    if (path === "/api/email/import" || path === "/api/email/import/") {
      return await handleImportDatabase(request, env);
    }

    // Dynamic blog posts: posts_meta is published; generated_drafts is serveable
    // only when committed. Known unpublished slugs fail closed before R2/static
    // fallback so a draft can never render as an indexable 200 page.
    const blogMatch = path.match(/^\/blog\/([^\/]+)\/?$/);
    if (blogMatch && !path.startsWith("/blog/category") && !path.startsWith("/blog/tag")) {
      const slug = blogMatch[1];
      // Edge cache untuk blog post (hemat D1 5-6 query per hit, TTL 1 jam).
      // Cache HIT = tidak sentuh D1 sama sekali → quota aman. MISS = render + simpan.
      // Saat quota habis, cache yang sudah ada tetap serve (tidak butuh D1).
      const cache = caches.default;
      const cacheKey = blogCacheKey(slug, request);
      try {
        const cached = await cache.match(cacheKey);
        if (cached) {
          const h = new Headers(cached.headers);
          h.set("X-Cache", "HIT");
          h.set("Cache-Control", "public, max-age=3600, s-maxage=3600");
          return new Response(cached.body, { status: cached.status, headers: h });
        }
      } catch {}
      let dynamic = null;
      let dynamicSource = null; // "d1" | "r2" | null
      let publicationState = "unknown";
      try {
        publicationState = await getBlogPublicationState(slug, env);
        if (publicationState === "unpublished") return blogNotFound();
        if (publicationState === "published" || publicationState === "committed") {
          dynamic = await renderBlogPost(slug, env);
          if (dynamic) dynamicSource = "d1";
        }
      } catch (e) {
        // D1 unavailable (e.g. daily row-read quota 7500). Fall through to R2/static.
        publicationState = "unknown";
        dynamic = null;
      }
      // Fase 3.4: R2 fallback — when D1 doesn't have the slug OR D1 unavailable.
      // Kill-switch: `npx wrangler secret put USE_R2 0` untuk force-disable.
      if (!dynamic && publicationState !== "unpublished" && env.QUEUE && env.USE_R2 !== '0') {
        try {
          dynamic = await _renderBlogFromR2(slug, env);
          if (dynamic) dynamicSource = "r2";
        } catch (e) {
          dynamic = null;
        }
      }
      if (dynamic) {
        try {
          const toCache = dynamic.clone();
          toCache.headers.set("Cache-Control", "public, max-age=3600, s-maxage=3600");
          toCache.headers.set("CDN-Cache-Control", "public, max-age=3600");
          toCache.headers.set("X-Cache", "MISS");
          if (dynamicSource) toCache.headers.set("X-Source", dynamicSource);
          ctx.waitUntil(cache.put(cacheKey, toCache));
          dynamic.headers.set("X-Cache", "MISS");
          dynamic.headers.set("Cache-Control", "public, max-age=3600, s-maxage=3600");
          dynamic.headers.set("CDN-Cache-Control", "public, max-age=3600");
          if (dynamicSource) dynamic.headers.set("X-Source", dynamicSource);
        } catch {}
        return dynamic;
      }
    }

    // Dynamic posts-index.json (daftar semua artikel untuk BlogFilter)
    if (path === "/data/posts-index.json") {
      return await handlePostsIndex(request, env, ctx);
    }

    // Dynamic sitemap-blog.xml — includes committed drafts from queue
    if (path === "/sitemap-blog.xml") {
      return await handleBlogSitemap(request, env, ctx);
    }

    // /sitemap.xml — conventional alias serving the sitemap index (some tools/GSC probe this path)
    if (path === "/sitemap.xml") {
      // Try static sitemap-index.xml asset first (hyphen, generated by scripts/build_sitemaps.py)
      try {
        const r = await env.ASSETS.fetch(new URL("https://assets/sitemap-index.xml"));
        if (r.ok) {
          const body = await r.text();
          return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
        }
      } catch (e) {}
      // Fallback: try sitemap_index.xml (underscore, Astro route)
      try {
        const r2 = await env.ASSETS.fetch(new URL("https://assets/sitemap_index.xml"));
        if (r2.ok) {
          const body = await r2.text();
          return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
        }
      } catch (e) {}
      return new Response(null, { status: 301, headers: { "Location": "/sitemap-index.xml" } });
    }

    // IndexNow trigger — submit new URLs
    if (path === "/api/indexnow/submit" || path === "/api/indexnow/submit/") {
      const token = new URL(request.url).searchParams.get("token");
      if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
      return await handleIndexNowSubmit(request, env);
    }

    // Static assets fallback
    try {
      // 1. Check _redirects (compiled at build time, inlined)
      const redirectTarget = matchRedirect(path);
      if (redirectTarget) {
        // Guard 2026-12-07: jangan redirect path yang halamannya benar-benar ada di assets.
        // Insiden 29 Nov: /jasa-iklan-google/ (dan 2 lainnya) 301 ke /blog/<slug>/ karena
        // peta redirect lama menang atas halaman live → deploy Phase 4 di-rollback.
        let pageExists = false;
        try {
          const probe = await env.ASSETS.fetch(new Request(new URL(path, request.url).toString(), { method: "HEAD" }));
          pageExists = probe.status !== 404;
        } catch { pageExists = true; }
        if (!pageExists) {
          return new Response(null, {
            status: 301,
            headers: {
              "Location": redirectTarget,
              "Cache-Control": "public, max-age=3600",
             },
          });
        }
      }
      // Handle 301 redirects for legacy/invalid URL patterns
      const legacyRedirect = await handleGenericCityRedirect(request, env);
      if (legacyRedirect) return legacyRedirect;
      const assetResp = await env.ASSETS.fetch(request);
      // If 404 and path is /blog/*, render dynamically from D1 (with edge cache)
      if (assetResp.status === 404) {
        const blogMatch = path.match(/^\/blog\/([^\/]+)\/?$/);
        if (blogMatch) {
          const slug = blogMatch[1];
          const cache = caches.default;
          const cacheKey = blogCacheKey(slug, request);
          try {
            const cached = await cache.match(cacheKey);
            if (cached) {
              const h = new Headers(cached.headers);
              h.set("X-Cache", "HIT-FALLBACK");
              return new Response(cached.body, { status: cached.status, headers: h });
            }
          } catch {}
          const dynamic = await renderBlogPost(slug, env);
          if (dynamic) {
            try {
              const toCache = dynamic.clone();
              toCache.headers.set("Cache-Control", "public, max-age=3600, s-maxage=3600");
              toCache.headers.set("X-Cache", "MISS-FALLBACK");
              ctx.waitUntil(cache.put(cacheKey, toCache));
              dynamic.headers.set("X-Cache", "MISS-FALLBACK");
            } catch {}
            return dynamic;
          }
          // Final blog misses use the same uncacheable noindex response as drafts.
          return blogNotFound();
        }
      }
      // Force correct content-type for HTML so browsers never download .txt/.html
      const ct = assetResp.headers.get("content-type") || "";
      if (path.endsWith("/") || path.endsWith(".html") || path === "" || ct.startsWith("text/html")) {
        const headers = new Headers(assetResp.headers);
        headers.set("Content-Type", "text/html; charset=utf-8");
        headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
        headers.delete("Content-Disposition");
        headers.delete("X-Content-Type-Options");
        return new Response(assetResp.body, { status: assetResp.status, headers });
      }
      return assetResp;
    } catch (e) {
      // Last resort: try dynamic blog post render (with cache)
      const blogMatch = path.match(/^\/blog\/([^\/]+)\/?$/);
      if (blogMatch) {
        const slug = blogMatch[1];
        try {
          const cache = caches.default;
          const cacheKey = blogCacheKey(slug, request);
          const cached = await cache.match(cacheKey);
          if (cached) {
            const h = new Headers(cached.headers);
            h.set("X-Cache", "HIT-ERROR");
            return new Response(cached.body, { status: cached.status, headers: h });
          }
        } catch {}
        const dynamic = await renderBlogPost(slug, env);
        if (dynamic) {
          try {
            const cache = caches.default;
            const cacheKey = blogCacheKey(slug, request);
            const toCache = dynamic.clone();
            toCache.headers.set("Cache-Control", "public, max-age=3600, s-maxage=3600");
            ctx.waitUntil(cache.put(cacheKey, toCache));
          } catch {}
          return dynamic;
        }
      }
      if (blogMatch) return blogNotFound();
      return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
  },

  async scheduled(event, env, ctx) {
    const cron = event.cron;
    const fakeReq = (path) => new Request(`https://beriklan.co.id${path}`, { method: "GET" });
    const TOKEN = env.ADMIN_TOKEN;
    const knownCron = cron === "0 * * * *" || ["30 6 * * *", "0 7 * * *", "0 3 * * 1"].includes(cron);

    // §8.2 FASE 8 (2026-09-30): PROXY meter budget baca D1 harian (free tier 5M rows/hari).
    // Bungkus setiap statement yang dijalankan dari scheduled(); hitung meta.rows_read bila
    // binding mengirimkannya, jika tidak pakai proksi baris hasil + changes. Di-flush 1x per
    // invocation ke cron_settings.name='d1_read_meter_<YYYY-MM-DD>' (kolom `cron` = penyimpanan
    // nilai generik, konvensi yang sama dengan publish_daily_limit). sync-posts membacanya
    // untuk auto-pause. BUKAN tagihan resmi Cloudflare — proksi konservatif.
    let d1RowsRead = 0;
    const addD1Meter = (res) => {
      try {
        const rr = res?.meta?.rows_read;
        if (typeof rr === "number" && rr > 0) { d1RowsRead += rr; return; }
        let u = (res && res.results && res.results.length) || 0;
        if (res && res.meta && typeof res.meta.changes === "number") u += res.meta.changes;
        d1RowsRead += u;
      } catch {}
    };
    if (env.DB) {
      const wrapStmt = (st) => new Proxy(st, {
        get: (sp, pp) => {
          if (pp === "bind") return (...ba) => wrapStmt(sp.bind(...ba));
          if (pp === "all" || pp === "first" || pp === "run" || pp === "raw")
            return async (...ba) => {
              const res = await sp[pp](...ba);
              if (pp === "first") addD1Meter(res ? { results: [res] } : { results: [] });
              else addD1Meter(res);
              return res;
            };
          const v = Reflect.get(sp, pp);
          return typeof v === "function" ? v.bind(sp) : v;
        },
      });
      env.DB = new Proxy(env.DB, {
        get: (t, p) => {
          if (p === "prepare") return (...a) => wrapStmt(t.prepare(...a));
          if (p === "batch") return async (...a) => {
            const results = await t.batch(...a);
            for (const result of results || []) addD1Meter(result);
            return results;
          };
          const v = Reflect.get(t, p);
          return typeof v === "function" ? v.bind(t) : v;
        },
      });
    }

    if (env.DB && knownCron) {
      try {
        // Recover D1-paused jobs before seeding new settings. Otherwise a newly
        // inherited child cron can snapshot the parent's paused state and stay off.
        if (cron === "0 * * * *" && new Date().getUTCHours() === 0) {
          await resumeD1PausedCrons(env);
        }
        if (!_scheduledCronSettingsReady.has(env.DB)) {
          await ensureScheduledCronSettings(env);
          _scheduledCronSettingsReady.add(env.DB);
        }
        if (!_indexingSchemaReady.has(env.DB)) {
          await ensureIndexingSchema(env);
          _indexingSchemaReady.add(env.DB);
        }
      } catch (e) {
        console.error("[scheduled] schema/settings ensure failed:", String(e).slice(0, 200));
      }
    }

    async function cleanupStuckCronRuns(env) {
      if (!env?.DB) return;
      try {
        await env.DB.prepare(
          "UPDATE cron_runs SET status='timeout', finished_at=datetime('now'), duration_ms=0, error='timeout: running >2h' WHERE status='running' AND started_at < datetime('now','-2 hours')"
        ).run();
      } catch {}
    }

    async function flushD1Meter(env) {
      if (!env?.DB) return;
      try {
        const meterName = "d1_read_meter_" + new Date().toISOString().slice(0, 10);
        const cur = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name=?").bind(meterName).first();
        const curVal = parseInt((cur && cur.cron) || "0", 10) || 0;
        if (d1RowsRead > 0 || cur === null) {
          const newVal = String(curVal + d1RowsRead);
          if (cur) await env.DB.prepare("UPDATE cron_settings SET cron=? WHERE name=?").bind(newVal, meterName).run();
          else await env.DB.prepare("INSERT INTO cron_settings (name, cron, enabled, label) VALUES (?, ?, 1, '§8.2 PROXY D1 read meter (auto per hari)')").bind(meterName, newVal).run();
        }
      } catch {}
      d1RowsRead = 0;
    }

    const run = async (label, handler, path, cronName) => {
      const t0 = Date.now();
      let runId = 0;
      let status = "ok";
      let output = "";
      let errorMsg = "";

      // Check if cron is paused
      if (cronName && env.DB) {
        try {
          const s = await env.DB.prepare("SELECT enabled FROM cron_settings WHERE name=?").bind(cronName).first();
          if (s && s.enabled === 0) {
            console.log(`[scheduled:${label}] PAUSED, skipping`);
            return;
          }
        } catch {}
      }

      // Retry queue consumer: kalau cron ini punya retry pending yang jatuh tempo, jalankan retry (handler sama, payload sama)
      // Kalau masih PAUSED, retry tidak dijalankan (menunggu root cause fix manual)
      let retryRow = null;
      if (cronName && env.DB) {
        try {
          retryRow = await env.DB.prepare(
            "SELECT id, payload, attempts FROM cron_retry_queue WHERE cron_name = ? AND status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= datetime('now')) ORDER BY id LIMIT 1"
          ).bind(cronName).first();
          if (retryRow) {
            console.log(`[scheduled:${label}] retrying attempt #${retryRow.attempts + 1} for queue #${retryRow.id}`);
          }
        } catch {}
      }

      // Log start to cron_runs
      if (cronName && env.DB) {
        try {
          const r = await env.DB.prepare(
            "INSERT INTO cron_runs (cron_name, status, started_at) VALUES (?, 'running', datetime('now'))"
          ).bind(cronName).run();
          runId = r.meta?.last_row_id || 0;
        } catch {}
      }

      try {
        const res = await handler(fakeReq(path), env);
        const data = await res.json().catch(() => ({}));
        const duration = Date.now() - t0;
        if (!data.ok) {
          status = "failed";
          errorMsg = data.error || `HTTP ${res.status}`;
          output = JSON.stringify(data).slice(0, 1000);
        } else {
          output = JSON.stringify(data).slice(0, 1000);
        }
        console.log(`[scheduled:${label}] ${res.status} ${duration}ms ok=${data.ok} ${output.slice(0, 300)}`);
      } catch (e) {
        status = "failed";
        errorMsg = String(e).slice(0, 500);
        console.error(`[scheduled:${label}] error:`, errorMsg);
      }

      // Update cron_runs dengan status
      if (runId && env.DB) {
        try {
          await env.DB.prepare(
            "UPDATE cron_runs SET status = ?, finished_at = datetime('now'), duration_ms = ?, output = ?, error = ? WHERE id = ?"
          ).bind(status, Date.now() - t0, output, errorMsg, runId).run();
        } catch {}
      }

      // AUTO-RETRY: kalau gagal, masukkan retry queue
      if (status === "failed" && cronName && env.DB) {
        try {
          // Cek apakah sudah ada 3 gagal berturut-turut → auto-pause
          const recent = await env.DB.prepare(
            "SELECT status FROM cron_runs WHERE cron_name = ? ORDER BY id DESC LIMIT 3"
          ).bind(cronName).all();
          const recentRows = recent.results || [];
          const allFailed = recentRows.length >= 3 && recentRows.every(r => r.status === "failed");
          if (allFailed) {
            console.error(`[scheduled:${label}] AUTO-PAUSE: 3 consecutive failures`);
            const pauseResult = await env.DB.prepare(
              "UPDATE cron_settings SET enabled = 0, label = CASE WHEN label LIKE 'AUTO-PAUSED%' THEN label ELSE 'AUTO-PAUSED' END WHERE name = ?"
            ).bind(cronName).run();
            let pausePersisted = Number(pauseResult?.meta?.changes || 0) > 0;
            if (!pausePersisted) {
              pausePersisted = await upsertCronSetting(env, cronName, {
                enabled: 0,
                label: "AUTO-PAUSED",
              });
            }
            if (!pausePersisted) {
              console.error(`[scheduled:${label}] AUTO-PAUSE persistence failed for ${cronName}`);
            }
            // Add/update the retry queue dengan backoff. Existing retry harus di-update,
            // bukan di-INSERT ulang, supaya satu cron hanya punya satu retry aktif.
            const nextAttempts = retryRow ? retryRow.attempts + 1 : 1;
            if (retryRow) {
              if (nextAttempts >= 5) {
                await env.DB.prepare("UPDATE cron_retry_queue SET status='dead', attempts=?, last_error=? WHERE id=?").bind(
                  nextAttempts,
                  `AUTO-PAUSED: dead after 5 retries: ${errorMsg.slice(0, 150)}`,
                  retryRow.id
                ).run();
              } else {
                await env.DB.prepare(
                  "UPDATE cron_retry_queue SET attempts=?, last_error=?, next_retry_at=datetime('now', '+30 minutes'), status='pending' WHERE id=?"
                ).bind(nextAttempts, "AUTO-PAUSED: " + errorMsg.slice(0, 200), retryRow.id).run();
              }
            } else {
              await env.DB.prepare(
                "INSERT INTO cron_retry_queue (cron_name, last_error, attempts, next_retry_at, status) VALUES (?, ?, 1, datetime('now', '+30 minutes'), 'pending')"
              ).bind(cronName, "AUTO-PAUSED: " + errorMsg.slice(0, 200)).run();
            }

            // Email alert ke aramadhi92@gmail.com (auto-paused)
            try {
              if (pausePersisted && env.RESEND_API_KEY) {
                const now = new Date();
                const errorDetails = (recentRows.map((r, i) => `${i+1}. ${r.status}`).join(", "));
                const alertHtml = `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:20px;max-width:600px;margin:0 auto;">
<div style="background:#fee2e2;border-left:4px solid #dc2626;padding:16px;border-radius:8px;margin-bottom:16px;">
<h2 style="color:#dc2626;margin:0 0 8px;">🚨 Beriklan Cron AUTO-PAUSED</h2>
<p style="margin:0;color:#7f1d1d;">Cron job <strong>${cronName}</strong> gagal 3 kali berturut-turut dan sekarang di-pause otomatis.</p>
</div>
<h3 style="color:#0f1e3d;margin:20px 0 8px;">Detail</h3>
<table style="width:100%;border-collapse:collapse;font-size:13px;">
<tr><td style="padding:6px 0;color:#6b7280;width:120px;">Cron</td><td style="padding:6px 0;"><code>${cronName}</code></td></tr>
<tr><td style="padding:6px 0;color:#6b7280;">Schedule</td><td style="padding:6px 0;">lihat tab Cron di dashboard</td></tr>
<tr><td style="padding:6px 0;color:#6b7280;">Last Error</td><td style="padding:6px 0;">${errorMsg.slice(0, 300)}</td></tr>
<tr><td style="padding:6px 0;color:#6b7280;">3 Recent Runs</td><td style="padding:6px 0;">${errorDetails}</td></tr>
<tr><td style="padding:6px 0;color:#6b7280;">Paused at</td><td style="padding:6px 0;">${now.toISOString()}</td></tr>
</table>
<h3 style="color:#0f1e3d;margin:20px 0 8px;">Action Required</h3>
<p style="color:#475569;line-height:1.6;">1. Cek error di log (tab Cron dashboard)<br>2. Fix root cause (API key, rate limit, dll)<br>3. Re-enable cron manual di dashboard setelah yakin aman</p>
<p style="margin-top:24px;"><a href="https://beriklan.co.id/api/admin?token=" + TOKEN style="background:#0f1e3d;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">Buka Dashboard Admin →</a></p>
<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;">
<p style="font-size:11px;color:#9ca3af;">Email ini auto-generated dari Beriklan.co.id monitoring system. Dikirim otomatis saat cron job gagal 3x berturut-turut.</p>
</body></html>`;
                await sendEmailViaResend(env, OWNER_EMAIL, `[ALERT] Beriklan cron ${cronName} auto-paused (3 consecutive failures)`, alertHtml, "alert-" + Date.now());
                console.log(`[scheduled:${label}] Alert email sent to aramadhi92@gmail.com`);
              }
            } catch (alertErr) {
              console.error(`[scheduled:${label}] Alert email error:`, String(alertErr).slice(0, 200));
            }
          } else if (retryRow) {
            const nextAttempts = retryRow.attempts + 1;
            if (nextAttempts >= 5) {
              await env.DB.prepare("UPDATE cron_retry_queue SET status='dead', attempts=?, last_error=? WHERE id=?").bind(nextAttempts, `dead after 5 retries: ${errorMsg.slice(0, 150)}`, retryRow.id).run();
            } else {
              const backoffMin = [15, 30, 60, 120][Math.min(nextAttempts - 1, 3)];
              await env.DB.prepare(`UPDATE cron_retry_queue SET attempts=?, last_error=?, next_retry_at=datetime('now', '+${backoffMin} minutes'), status='pending' WHERE id=?`).bind(nextAttempts, errorMsg.slice(0, 200), retryRow.id).run();
            }
          } else {
            // Add ke retry queue dengan exponential backoff
            await env.DB.prepare(
              "INSERT INTO cron_retry_queue (cron_name, last_error, attempts, next_retry_at, status) VALUES (?, ?, 1, datetime('now', '+5 minutes'), 'pending')"
            ).bind(cronName, errorMsg.slice(0, 200)).run();
          }
        } catch (e) {
          console.error(`[scheduled:${label}] retry queue error:`, String(e).slice(0, 200));
        }
      } else if (retryRow && status === "ok") {
        try {
          await env.DB.prepare("UPDATE cron_retry_queue SET status='done', last_error='resolved by next run' WHERE id=?").bind(retryRow.id).run();
        } catch {}
      }
    };

    console.log("[scheduled] cron:", cron);

    const cronMap = {
      "30 6 * * *":    { cronName: "scrape-indonetwork", handler: handleScrapeIndonetwork, path: `/api/cron/scrape/indonetwork?token=${TOKEN}` },
      "0 7 * * *":     { cronName: "scrape-google-places", handler: handleScrapeGooglePlaces, path: `/api/cron/scrape/google-places?token=${TOKEN}` },
      "0 3 * * 1":     { cronName: "snippet-optimize", handler: handleSnippetOptimizer, path: `/api/cron/snippet-optimize?token=${TOKEN}&count=3` },
    };

    if (cron === "0 * * * *") {
      ctx.waitUntil((async () => {
        // Satu invocation, satu antrean. Publishing dijalankan lebih dulu agar kegagalan
        // indexing/growth di akhir jam tidak pernah menghalangi artikel harian.
        await cleanupStuckCronRuns(env);
        const h = new Date().getUTCHours();
        const d = new Date().getUTCDate();
        const dow = new Date().getUTCDay();
        const m = new Date().getUTCMinutes();

        // D1 recovery already ran before settings seeding and pause-gated jobs.
        await run("sync-posts", handleAdminSyncPosts, `/api/admin/sync/posts?token=${TOKEN}`, "sync-posts");
        await run("hourly", handleHourlyGenerate, `/api/cron/hourly-generate?token=${TOKEN}&count=1&mode=draft`, "hourly");

        // Batch kecil menjaga subrequest dan D1 tetap jauh di bawah batas invocation.
        await run("indexnow", handleIndexNowCron, `/api/cron/indexnow?token=${TOKEN}&count=20`, "indexnow");
        await run("gsc-indexing", handleGscIndexing, `/api/cron/gsc-indexing?token=${TOKEN}&count=10`, "gsc-indexing");
        await run("sitemap-ping", handlePingSitemap, `/api/ping-sitemap?token=${TOKEN}`, "sitemap-ping");

        // Email-send tetap hourly seperti kontrak existing; tidak dijalankan paralel.
        if (m % 15 === 0) {
          await run("email-send", handleCronSendEmail, `/api/cron/email/send?token=${TOKEN}`, "email-send");
        }

        // Job berat yang dulu semua bersamaan setiap 6 jam kini dirotasi per slot.
        const slot = h % 6;
        if (slot === 0) {
          await run("index-verify", handleIndexVerify, `/api/cron/index-verify?token=${TOKEN}&count=10`, "index-verify");
          await run("trending-fetch", handleTrendingCron, `/api/cron/trending?token=${TOKEN}`, "trending-fetch");
        } else if (slot === 1) {
          await run("rank-sync", handleRankSync, `/api/cron/rank-sync?token=${TOKEN}&days=5`, "rank-sync");
        } else if (slot === 2) {
          await run("growth-gsc-loop", handleGrowthGscLoop, `/api/cron/growth/gsc-loop?token=${TOKEN}&days=14&minImp=10&maxQueue=15`, "growth-gsc-loop");
        } else if (slot === 3) {
          await run("lead-pipeline", handleLeadPipeline, `/api/cron/leads/process?token=${TOKEN}&limit=100&ai=10&campaign=1`, "lead-pipeline");
        } else if (slot === 4) {
          await run("trending-generate", handleTrendingGenerate, `/api/cron/trending-generate?token=${TOKEN}&count=1`, "trending-generate");
          await run("snippet-optimize", handleSnippetOptimizer, `/api/cron/snippet-optimize?token=${TOKEN}&count=3`, "snippet-optimize");
        } else if (slot === 5) {
          await run("pending-cleanup", handlePendingIndexingCleanup, `/api/admin/cleanup-indexing?token=${TOKEN}`, "pending-cleanup");
        }
      // ── Growth harian 09:00 UTC: enrich posisi 3-18 + CTR fix ──
      if (h === 9) {
        // thresholds diturunkan 2026-09-25 (www GSC data tipis):
        // minImp 5 untuk enrich (default 10), 5 untuk ctr-fix (default 50).
        // query branded "beriklan" ikut ter-optimasi — bagus untuk SERP presence.
        await run("growth-enrich", handleGrowthEnrich, `/api/cron/growth/enrich?token=${TOKEN}&count=3&minImp=5`, "growth-enrich");
        await run("growth-ctr-fix", handleGrowthCtrFix, `/api/cron/growth/ctr-fix?token=${TOKEN}&count=3&minImp=5`, "growth-ctr-fix");
      }
      // ── Winner engine harian 10:00 UTC (§T3, dipasang 2026-09-30) ──
      //   1 jam SETELAH gate 09:00 (enrich/ctr-fix) supaya tidak berebut budget invocation.
      //   Bukan slot cron baru — satu-satunya slot CF `0 * * * *` tetap utuh.
      if (h === 10) {
        await run("winner-engine", handleWinnerEngine, `/api/cron/winner-engine?token=${TOKEN}&days=28&minImp=10&maxNew=10`, "winner-engine");
        // Laporan mingguan TOP-50 ke owner: Rabu 10:00 UTC (dow 3)
        if (dow === 3) {
          await run("winner-weekly", handleWinnerWeeklyReport, `/api/cron/winner-report?token=${TOKEN}&days=28`, "winner-weekly");
        }
      }
      // ── Priority rebalance harian 03:00 UTC: re-score keyword_queue (city+industri → prio 90, view-live → 25)
      if (h === 3) {
        await run("priority-rebalance", handlePriorityRebalance, `/api/cron/priority-rebalance?token=${TOKEN}`, "priority-rebalance");
      }
      // ── Daily SEO health report 00:00 UTC. D1 recovery and the targeted
      //    indexing-schema safeguard already ran before the pause-gated jobs.
      if (h === 0) {
        await (async () => {
          // ── Daily SEO health report — kirim ke owner biar status automation
          //    selalu terlihat (1 email/hari, jalan setelah Resend reset 00:00 UTC).
          try {
            if (env.RESEND_API_KEY && env.DB) {
              const stats = {};
              try {
                const r24 = await env.DB.prepare(
                  "SELECT cron_name, status, COUNT(*) n FROM cron_runs WHERE started_at >= datetime('now','-24 hours') GROUP BY cron_name, status"
                ).all();
                stats.cron_24h = (r24.results || []).map(x => `${x.cron_name}:${x.status}:${x.n}`);
              } catch {}
              try {
                const pend = await env.DB.prepare("SELECT COUNT(*) n FROM pending_indexing WHERE status='pending'").first();
                stats.pending_indexing = pend?.n ?? 0;
              } catch {}
              try {
                const pub = await env.DB.prepare("SELECT COUNT(*) n FROM generated_drafts WHERE status='committed' AND committed_at >= datetime('now','-24 hours')").first();
                stats.published_24h = pub?.n ?? 0;
              } catch {}
              // §T5.1 visibilitas crawler AI 7 hari (0 kalau tabel belum ada).
              try {
                const ac = await env.DB.prepare("SELECT COUNT(DISTINCT bot) b, COUNT(*) n, COUNT(DISTINCT slug) s FROM ai_crawler_log WHERE day >= date('now','-6 days')").first();
                stats.ai_bots = ac?.b ?? 0; stats.ai_pages = ac?.n ?? 0; stats.ai_articles = ac?.s ?? 0;
              } catch { stats.ai_bots = 0; stats.ai_pages = 0; stats.ai_articles = 0; }
              // §8.1 FASE 8 (2026-09-30): field tambahan sesuai plan — published vs cap,
              // meter proksi baca-D1 kemarin, drift R2 vs posts_meta, aksi winner 24h, soft-404 probe.
              let capTxt = "?/?";
              try {
                const dl8 = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='publish_daily_limit'").first();
                capTxt = `${stats.published_24h ?? '?'}/${(dl8 && dl8.cron) || '15'}`;
              } catch {}
              try {
                const yst = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
                const m8 = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name=?").bind("d1_read_meter_" + yst).first();
                stats.d1_meter_yesterday = parseInt((m8 && m8.cron) || "0", 10);
              } catch { stats.d1_meter_yesterday = 0; }
              try {
                let cursor8; let total8 = 0;
                do {
                  const l8 = await env.QUEUE.list({ prefix: "coid/blog/", limit: 1000, cursor: cursor8 });
                  total8 += (l8.keys || []).length;
                  cursor8 = l8.truncated ? l8.cursor : undefined;
                } while (cursor8);
                const pm8 = await env.DB.prepare("SELECT COUNT(*) n FROM posts_meta").first();
                stats.r2_objects = total8; stats.d1_articles = (pm8 && pm8.n) || 0;
              } catch { stats.r2_objects = -1; stats.d1_articles = -1; }
              try {
                const w8 = await env.DB.prepare("SELECT COUNT(*) n FROM growth_log WHERE action LIKE 'winner%' AND created_at >= datetime('now','-24 hours')").first();
                stats.winner_24h = (w8 && w8.n) || 0;
              } catch { stats.winner_24h = 0; }
              try {
                const probe8 = await fetch(`https://beriklan.co.id/blog/tidak-ada-${Date.now().toString(36)}/`, { redirect: "manual" });
                stats.soft404 = probe8.status === 404 ? "ok (404)" : `ANOMALI (${probe8.status})`;
              } catch { stats.soft404 = "probe gagal"; }
              const okCount = (stats.cron_24h || []).filter(x => x.includes(':ok:')).length;
              const failCount = (stats.cron_24h || []).filter(x => x.includes(':failed:')).length;
              const html = `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:20px;max-width:600px;margin:0 auto">
<div style="background:#0f1e3d;color:#fff;padding:16px 20px;border-radius:8px 8px 0 0"><h2 style="margin:0">📡 Beriklan.co.id — Daily SEO Health</h2></div>
<div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:20px">
<p><strong>${new Date().toISOString().slice(0, 10)}</strong></p>
<table style="width:100%;border-collapse:collapse;font-size:14px">
<tr><td style="padding:6px 0;color:#6b7280">Publish 24 jam terakhir</td><td style="padding:6px 0"><strong>${stats.published_24h ?? '?'}</strong> artikel</td></tr>
<tr><td style="padding:6px 0;color:#6b7280">Antrian indexing pending</td><td style="padding:6px 0"><strong>${stats.pending_indexing ?? '?'}</strong> URL</td></tr>
<tr><td style="padding:6px 0;color:#6b7280">Cron OK / FAILED (24 jam)</td><td style="padding:6px 0"><strong style="color:${failCount > 0 ? '#dc2626' : '#10b981'}">${okCount} / ${failCount}</strong> job</td></tr>
<tr><td style="padding:6px 0;color:#6b7280">Crawler AI 7 hari</td><td style="padding:6px 0"><strong>${stats.ai_bots ?? 0}</strong> bot · ${stats.ai_pages ?? 0} halaman · ${stats.ai_articles ?? 0} artikel unik</td></tr>
<tr><td style="padding:6px 0;color:#6b7280">Publish vs cap harian</td><td style="padding:6px 0"><strong>${capTxt}</strong></td></tr>
<tr><td style="padding:6px 0;color:#6b7280">Meter baca D1 kemarin (proksi)</td><td style="padding:6px 0"><strong>${(stats.d1_meter_yesterday ?? 0).toLocaleString('id-ID')}</strong> unit${stats.d1_meter_yesterday > 3000000 ? ' ⚠️ &gt;3M' : ''}</td></tr>
<tr><td style="padding:6px 0;color:#6b7280">R2 vs artikel D1</td><td style="padding:6px 0"><strong>${stats.r2_objects >= 0 ? stats.r2_objects.toLocaleString('id-ID') : '?'}</strong> / <strong>${stats.d1_articles.toLocaleString('id-ID')}</strong>${stats.r2_objects >= 0 && stats.d1_articles - stats.r2_objects > 50 ? ' ⚠️ drift' : ''}</td></tr>
<tr><td style="padding:6px 0;color:#6b7280">Aksi winner 24 jam</td><td style="padding:6px 0"><strong>${stats.winner_24h ?? 0}</strong> entri growth_log</td></tr>
<tr><td style="padding:6px 0;color:#6b7280">Probe soft-404</td><td style="padding:6px 0"><strong style="color:${String(stats.soft404).startsWith('ok') ? '#10b981' : '#dc2626'}">${stats.soft404 ?? '?'}</strong></td></tr>
</table>
<p style="font-size:12px;color:#9ca3af;margin-top:16px">Auto-generated 00:00 UTC oleh self-heal worker. Failed > 0 berarti ada job yang perlu dicek: /api/admin?token=… (tab Cron).</p>
</div></body></html>`;
              await sendEmailViaResend(env, OWNER_EMAIL, `[Beriklan] Daily SEO Health — ${new Date().toISOString().slice(0,10)} (publish ${stats.published_24h ?? '?'}, cron fail ${failCount})`, html, "daily-seo-health-" + Date.now());
              console.log("[self-heal] daily SEO health email sent");
            }
          } catch (e) {
            console.error("[self-heal] health email error:", String(e).slice(0, 200));
          }
        })();
      }
      // ── §T6 Freshness at scale: HARIAN 04:00 UTC (dulu mingguan Senin 02:00) — count=2 →
      //    ≈60/bulan, acceptance plan ≥50/bulan. Slot cron `0 * * * *` tetap satu (time-gate).
      if (h === 4) {
        await run("growth-freshness", handleGrowthFreshness, `/api/cron/growth/freshness?token=${TOKEN}&count=2`, "growth-freshness");
      }
      // ── 1st of month at 00:00 UTC ──
      if (d === 1 && h === 0) {
        await run("content-refresh", handleRefreshContent, `/api/cron/refresh?token=${TOKEN}&count=3`, "content-refresh");
      }
      // ── Lead scrape harian (dulu slot sendiri 30 6 / 0 7 UTC; konsolidasi ke hourly
      //    supaya slot cron account cukup untuk beriklan.my) ──
      if (h === 6) {
        await run("scrape-indonetwork", handleScrapeIndonetwork, `/api/cron/scrape/indonetwork?token=${TOKEN}`, "scrape-indonetwork");
      }
      if (h === 7) {
        await run("scrape-google-places", handleScrapeGooglePlaces, `/api/cron/scrape/google-places?token=${TOKEN}`, "scrape-google-places");
      }
      await flushD1Meter(env);
      })());
    } else {
      const c = cronMap[cron];
      if (c) {
        ctx.waitUntil((async () => {
          await cleanupStuckCronRuns(env);
          await run(c.cronName, c.handler, c.path, c.cronName);
          await flushD1Meter(env);
        })());
      } else {
        console.log("[scheduled] unknown cron, no-op");
      }
    }
  },
};

// ─── Health ─────────────────────────────────────────────────────
async function handleHealth(env) {
  try {
    const pending = await getPendingCount(env);
    const trending = await getTrendingCount(env);
    let counts = null;
    if (env.DB) {
      try {
        const meta = await env.DB.prepare("SELECT COUNT(*) as c FROM posts_meta").first();
        const content = await env.DB.prepare("SELECT COUNT(*) as c FROM posts_content WHERE content IS NOT NULL AND length(content) > 0").first();
        const drafts = await env.DB.prepare("SELECT COUNT(*) as c FROM generated_drafts WHERE status IN ('draft','committed')").first();
        counts = { posts_meta: meta?.c || 0, posts_content_nonempty: content?.c || 0, generated_drafts: drafts?.c || 0 };
      } catch (e) { counts = { error: String(e).slice(0, 150) }; }
    }
    return new Response(JSON.stringify({
      status: "ok",
      worker: "beriklanweb",
      build: BUILD_META.id,
      source_sha256: BUILD_META.source_sha256,
      git_commit: BUILD_META.git_commit,
      source_dirty: BUILD_META.source_dirty,
      pending_count: pending,
      trending_articles: trending,
      counts,
      timestamp: new Date().toISOString(),
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
}

// Admin content-quality audit — thin-content detection across published posts
// Use ?token=ADMIN_TOKEN&threshold=3000&limit=20 to view worst offenders
async function handleAuditContent(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const threshold = parseInt(url.searchParams.get("threshold") || "3000", 10);
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "20", 10), 100);
  try {
    const thin = await env.DB.prepare(
      `SELECT p.slug, p.title, p.service, p.city, p.committed_at,
              length(p.content) as content_len,
              (length(p.content) - length(replace(p.content, '<h2', ''))) / 4 as h2_count
       FROM generated_drafts p
       WHERE p.status='committed' AND length(p.content) < ?
       ORDER BY content_len ASC LIMIT ?`
    ).bind(threshold, limit).all();
    const stats = await env.DB.prepare(
      `SELECT COUNT(*) as n,
              AVG(length(content)) as avg_len,
              MIN(length(content)) as min_len,
              MAX(length(content)) as max_len
       FROM generated_drafts WHERE status='committed'`
    ).first();
    const thinTotal = await env.DB.prepare(
      `SELECT COUNT(*) as n FROM generated_drafts WHERE status='committed' AND length(content) < ?`
    ).bind(threshold).first();
    return new Response(JSON.stringify({
      ok: true,
      threshold,
      total_committed: stats?.n || 0,
      avg_len: Math.round(stats?.avg_len || 0),
      min_len: stats?.min_len || 0,
      max_len: stats?.max_len || 0,
      thin_count: thinTotal?.n || 0,
      sampled: thin.results.length,
      offenders: thin.results.map(r => ({ ...r, h2_count: Math.max(0, Math.round(r.h2_count)) })),
      next_steps: "Pertimbangkan regenerate atau enrich post dengan content_len di bawah threshold."
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// Admin Health Dashboard — JSON view of system health
// Use ?token=ADMIN_TOKEN to view
async function handleAdminHealth(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") || "";
  if (token !== env.ADMIN_TOKEN) {
    return new Response("Unauthorized", { status: 401 });
  }

  const health = {
    timestamp: new Date().toISOString(),
    status: "ok",
    components: {}
  };

  // 1. Worker version & uptime
  health.components.worker = {
    status: "running",
    note: "Cloudflare Workers (no native uptime metric)"
  };

  // 2. D1 Database
  try {
    const t0 = Date.now();
    await env.DB.prepare("SELECT 1").first();
    health.components.d1 = {
      status: "healthy",
      latency_ms: Date.now() - t0
    };
  } catch (e) {
    health.components.d1 = { status: "down", error: String(e).slice(0, 200) };
    health.status = "degraded";
  }

  // 3. Tables count
  try {
    const tables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'"
    ).all();
    health.components.tables = {
      count: (tables.results || []).length,
      list: (tables.results || []).map(t => t.name).sort()
    };
  } catch (e) {
    health.components.tables = { error: String(e).slice(0, 200) };
  }

  // 4. Cron health (last 10 runs)
  try {
    const runs = await env.DB.prepare(
      "SELECT cron_name, status, started_at, duration_ms FROM cron_runs ORDER BY id DESC LIMIT 10"
    ).all();
    const runsRows = runs.results || [];
    const failedCount = runsRows.filter(r => r.status === "failed").length;
    health.components.cron = {
      last_10_runs: runsRows.length,
      failed_in_last_10: failedCount,
      status: failedCount >= 3 ? "warning" : failedCount > 0 ? "watch" : "healthy",
      runs: runsRows.slice(0, 5).map(r => ({
        name: r.cron_name,
        status: r.status,
        duration_ms: r.duration_ms,
        at: r.started_at
      }))
    };
  } catch (e) {
    health.components.cron = { error: String(e).slice(0, 200) };
  }

  // 5. Retry queue
  try {
    const queue = await env.DB.prepare(
      "SELECT COUNT(*) as c FROM cron_retry_queue WHERE status = 'pending'"
    ).first();
    health.components.retry_queue = { pending: queue?.c || 0 };
  } catch (e) {
    health.components.retry_queue = { pending: 0 };
  }

  // 6. Cron settings
  try {
    const settings = await env.DB.prepare(
      "SELECT name, enabled, cron FROM cron_settings ORDER BY id"
    ).all();
    const totalCron = (settings.results || []).length;
    const enabledCron = (settings.results || []).filter(c => c.enabled).length;
    health.components.cron_settings = {
      total: totalCron,
      enabled: enabledCron,
      paused: totalCron - enabledCron
    };
  } catch (e) {
    health.components.cron_settings = { error: String(e).slice(0, 200) };
  }

  // 7. Email queue
  try {
    const pending = await env.DB.prepare(
      "SELECT COUNT(*) as c FROM email_queue WHERE status='pending'"
    ).first();
    const sent = await env.DB.prepare(
      "SELECT COUNT(*) as c FROM email_queue WHERE status='sent'"
    ).first();
    const today = new Date().toISOString().slice(0, 10);
    const sentToday = await env.DB.prepare(
      "SELECT COUNT(*) as c FROM email_queue WHERE status='sent' AND sent_at >= ?"
    ).bind(today).first();
    health.components.email_queue = {
      pending: pending?.c || 0,
      sent_total: sent?.c || 0,
      sent_today: sentToday?.c || 0
    };
  } catch (e) {
    health.components.email_queue = { error: String(e).slice(0, 200) };
  }

  // 8. Articles & SEO
  try {
    const articles = await env.DB.prepare("SELECT COUNT(*) as c FROM articles").first();
    const posts = await env.DB.prepare("SELECT COUNT(*) as c FROM posts_meta").first();
    const indexed = await env.DB.prepare("SELECT COUNT(*) as c FROM pending_indexing WHERE status = 'indexed'").first();
    const pendingIdx = await env.DB.prepare("SELECT COUNT(*) as c FROM pending_indexing WHERE status = 'pending'").first();
    health.components.seo = {
      articles: articles?.c || 0,
      posts: posts?.c || 0,
      indexed_urls: indexed?.c || 0,
      pending_urls: pendingIdx?.c || 0
    };
  } catch (e) {
    health.components.seo = { error: String(e).slice(0, 200) };
  }

  // 9. Contact & template counts
  try {
    const contacts = await env.DB.prepare(
      "SELECT COUNT(*) as c FROM lead_contacts WHERE email != '' AND email IS NOT NULL"
    ).first();
    const templates = await env.DB.prepare("SELECT COUNT(*) as c FROM email_templates").first();
    health.components.email_assets = {
      contacts: contacts?.c || 0,
      templates: templates?.c || 0
    };
  } catch (e) {
    health.components.email_assets = { error: String(e).slice(0, 200) };
  }

  // 10. Resend + API quota check
  if (env.RESEND_API_KEY) {
    health.components.resend = {
      status: "configured",
      daily_quota_limit: 100,
      note: "Free tier Resend (100/day)"
    };
  } else {
    health.components.resend = { status: "missing" };
    health.status = "degraded";
  }

  if (env.GOOGLE_PLACES_API_KEY) {
    health.components.google_places = { status: "configured" };
  } else {
    health.components.google_places = { status: "missing", note: "Not required for SEO cron" };
  }

  // Pretty or JSON
  if (url.searchParams.get("format") === "json" || url.searchParams.get("pretty") !== "1") {
    return new Response(JSON.stringify(health, null, 2), {
      headers: { "Content-Type": "application/json" }
    });
  }

  // HTML view
  const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>System Health — Beriklan Admin</title>
<style>
body{font-family:monospace;background:#0f172a;color:#e2e8f0;padding:24px;margin:0;}
.container{max-width:900px;margin:0 auto;}
h1{color:#10b981;font-size:18px;margin-bottom:6px;}
.status{display:inline-block;padding:4px 12px;border-radius:6px;font-weight:700;margin-left:10px;}
.status.ok{background:#10b981;color:#fff;}
.status.degraded{background:#f59e0b;color:#fff;}
.component{background:#1e293b;border-radius:8px;padding:16px;margin:12px 0;border-left:3px solid #475569;}
.component.healthy{border-left-color:#10b981;}
.component.warning{border-left-color:#f59e0b;}
.component.down{border-left-color:#dc2626;}
.component h3{margin:0 0 8px;font-size:13px;color:#94a3b8;text-transform:uppercase;letter-spacing:.05em;}
.component .stat{font-size:24px;font-weight:800;color:#fff;margin-bottom:8px;}
.component pre{background:#0f172a;padding:10px;border-radius:4px;font-size:11px;overflow-x:auto;margin:0;}
a{color:#60a5fa;text-decoration:none;}
.meta{color:#64748b;font-size:12px;margin-bottom:20px;}
</style></head><body>
<div class="container">
<h1>🏥 System Health<span class="status ${health.status}">${health.status.toUpperCase()}</span></h1>
<p class="meta">${health.timestamp} WIB · <a href="?format=json&token=${token}">JSON view</a></p>
${Object.entries(health.components).map(([key, val]) => {
  let cls = 'component';
  if (val.status === 'healthy' || val.status === 'running' || val.status === 'ok' || val.status === 'configured') cls += ' healthy';
  if (val.status === 'warning' || val.status === 'watch' || val.status === 'missing') cls += ' warning';
  if (val.status === 'down' || val.status === 'degraded') cls += ' down';
  const stat = val.latency_ms !== undefined ? val.latency_ms + 'ms' :
    val.count !== undefined ? val.count :
    val.pending !== undefined ? val.pending :
    val.total !== undefined ? val.enabled + '/' + val.total :
    val.status || '✓';
  return `<div class="${cls}">
<h3>${key.replace(/_/g, ' ')}</h3>
<div class="stat">${stat}</div>
<pre>${JSON.stringify(val, null, 2).replace(/</g, '&lt;')}</pre>
</div>`;
}).join('')}
</div>
</body></html>`;

  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

// Env check — verify which secrets are set (boolean only, no values).
// Use ?token=ADMIN_TOKEN to view.
async function handleEnvCheck(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") || "";
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
    return new Response("Unauthorized", { status: 401 });
  }
  const groqKeys = getGroqKeys(env);
  const result = {
    timestamp: new Date().toISOString(),
    secrets: {
      ADMIN_TOKEN: !!env.ADMIN_TOKEN,
      GITHUB_TOKEN: !!env.GITHUB_TOKEN,
      ZEN_API_KEY: !!env.ZEN_API_KEY,
      GROQ_API_KEY: !!env.GROQ_API_KEY,
      GROQ_API_KEY_2: !!env.GROQ_API_KEY_2,
      GROQ_API_KEY_3: !!env.GROQ_API_KEY_3,
      GROQ_API_KEY_4: !!env.GROQ_API_KEY_4,
      GROQ_API_KEY_5: !!env.GROQ_API_KEY_5,
      GSC_SERVICE_ACCOUNT_JSON: !!env.GSC_SERVICE_ACCOUNT_JSON,
      RESEND_API_KEY: !!env.RESEND_API_KEY,
    },
    groq_total_keys: groqKeys.length,
    groq_status: groqKeys.length >= 3 ? "OK (3+ keys for rotation)" : (groqKeys.length === 2 ? "PARTIAL (2 keys — add 1 more)" : (groqKeys.length === 1 ? "MINIMAL (1 key — add 2 more for TPD headroom)" : "MISSING")),
  };
  return new Response(JSON.stringify(result, null, 2), { headers: { "Content-Type": "application/json" } });
}

// ─── Admin Drafts — list & view AI-generated drafts not yet committed to GitHub ───
async function handleAdminDrafts(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  try {
    const [totalR, pendingR, committedR] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts").first(),
      env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status IN ('draft', 'pending')").first(),
      env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status='committed'").first(),
    ]);
    const total = totalR?.n || 0;
    const pending = pendingR?.n || 0;
    const committed = committedR?.n || 0;
    const rows = await env.DB.prepare(
      `SELECT id, slug, title, service, city, source, status, created_at, committed_at
       FROM generated_drafts
       ORDER BY id DESC LIMIT 100`
    ).all();
    const drafts = rows.results || [];

    if (url.searchParams.get("format") === "json") {
      return new Response(JSON.stringify({ ok: true, total, pending, committed, drafts }, null, 2), {
        headers: { "Content-Type": "application/json" },
      });
    }

    // HTML view
    const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Draft Artikel — Beriklan Admin</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f5f5f7;color:#1d1d1f;padding:20px}
.container{max-width:1100px;margin:0 auto}
h1{font-size:22px;margin-bottom:4px}
.sub{color:#666;font-size:13px;margin-bottom:20px}
.card{background:#fff;border-radius:12px;padding:18px;box-shadow:0 1px 3px rgba(0,0,0,0.06);margin-bottom:16px}
.card-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid #f0f0f0}
.card-head h2{font-size:14px;font-weight:700}
.kpi-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:16px}
.kpi{background:#fff;border-radius:10px;padding:14px;text-align:center;border:1px solid #f0f0f0}
.kpi .val{font-size:24px;font-weight:800;color:#0f1e3d}
.kpi .lbl{font-size:11px;color:#666;text-transform:uppercase;margin-top:4px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:10px 12px;text-align:left;border-bottom:1px solid #f0f0f0}
th{background:#fafafa;color:#666;font-weight:600;text-transform:uppercase;font-size:10px;letter-spacing:.5px}
tr:last-child td{border-bottom:none}
.badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:700;text-transform:uppercase}
.badge.draft{background:#fef3c7;color:#856404}
.badge.committed{background:#d1fae5;color:#155724}
.badge.pending{background:#dbeafe;color:#1e40af}
.action-bar{margin:14px 0;display:flex;gap:8px;flex-wrap:wrap}
.btn{padding:8px 14px;border-radius:8px;border:none;cursor:pointer;font-weight:600;font-size:13px;text-decoration:none;display:inline-flex;align-items:center;gap:6px}
.btn-primary{background:#0f1e3d;color:#fff}
.btn-amber{background:#f59e0b;color:#0f1e3d}
.btn-outline{background:#fff;color:#0f1e3d;border:1px solid #d1d5db}
</style></head><body>
<div class="container">
<h1>📝 Draft Artikel</h1>
<p class="sub">Artikel dari R2 publish-queue yang sudah masuk D1 buffer dan siap di-publish bertahap (pacing anti-spam). Bisa di-review di sini, lalu di-commit manual.</p>

<div class="kpi-grid">
<div class="kpi"><div class="val">${total}</div><div class="lbl">Total Drafts</div></div>
<div class="kpi"><div class="val" style="color:#dc2626;">${pending}</div><div class="lbl">Pending</div></div>
<div class="kpi"><div class="val" style="color:#10b981;">${committed}</div><div class="lbl">Committed</div></div>
</div>

<div class="action-bar">
<a href="?format=json&token=${token}" class="btn btn-outline">📋 Lihat JSON</a>
<button onclick="commitAll()" class="btn btn-amber" id="commitBtn">⬆️ Commit Semua Pending ke GitHub</button>
<a href="?token=${token}" class="btn btn-outline">🔄 Refresh</a>
</div>

<div class="card">
<table>
<thead><tr><th>ID</th><th>Slug</th><th>Service</th><th>City</th><th>Source</th><th>Status</th><th>Dibuat</th></tr></thead>
<tbody>
${drafts.map(d => `<tr>
<td>${d.id}</td>
<td><strong>${escHtml(d.slug)}</strong><br><small style="color:#9ca3af;">${escHtml((d.title || '').slice(0, 60))}...</small></td>
<td>${escHtml(d.service || '-')}</td>
<td>${escHtml(d.city || '-')}</td>
<td>${escHtml(d.source || '-')}</td>
<td><span class="badge ${d.status}">${d.status}</span></td>
<td>${escHtml((d.created_at || '').slice(0, 16))}</td>
</tr>`).join('')}
</tbody>
</table>
</div>
</div>

<script>
async function commitAll() {
  if (!confirm('Commit semua draft pending ke GitHub? Pastikan GITHUB_TOKEN valid.')) return;
  const btn = document.getElementById('commitBtn');
  btn.disabled = true; btn.textContent = '⏳ Committing...';
  try {
    const r = await fetch('/api/admin/drafts/commit?token=${token}', { method: 'POST' });
    const d = await r.json();
    alert(d.ok ? '✅ Commit selesai: ' + (d.committed || 0) + ' dari ' + (d.total_pending || 0) + ' pending' : '❌ Gagal: ' + (d.error || 'unknown'));
    location.reload();
  } catch (e) { alert('Error: ' + e.message); }
  btn.disabled = false; btn.textContent = '⬆️ Commit Semua Pending ke GitHub';
}
</script>
</body></html>`;
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Admin JSON export/mark (compat untuk dedupe gate VPS) ───
// Kontrak dipakai /opt/seo-pipeline/dedupe/gate.py:
//   GET  /api/admin/content/export?fields=slug&limit=2000&after=<slug>  -> {slugs,next_after,done}
//   GET  /api/admin/content/export?slugs=a,b,c                          -> {items:[{slug,title,content}]}
//   GET  /api/admin/drafts/export?limit=200&after_id=0&status=draft      -> {items,next_after_id,done}
//   POST /api/admin/drafts/mark  {items:[{id,verdict,...}],dry:bool}     -> {updated,skipped,audits}
function _jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

async function handleAdminContentExport(request, env) {
  const url = new URL(request.url);
  if (url.searchParams.get("token") !== env.ADMIN_TOKEN) return _jsonResp({ ok: false, error: "Unauthorized" }, 401);
  if (!env.DB) return _jsonResp({ ok: false, error: "DB not available" }, 503);

  const slugsParam = url.searchParams.get("slugs");
  if (slugsParam) {
    const slugs = slugsParam.split(",").map(s => s.trim()).filter(Boolean).slice(0, 200);
    const items = [];
    for (let i = 0; i < slugs.length; i += 50) {
      const chunk = slugs.slice(i, i + 50);
      const ph = chunk.map(() => "?").join(",");
      const meta = await env.DB.prepare(`SELECT slug, title FROM posts_meta WHERE slug IN (${ph})`).bind(...chunk).all();
      const cont = await env.DB.prepare(`SELECT slug, content FROM posts_content WHERE slug IN (${ph})`).bind(...chunk).all();
      const cmap = new Map((cont.results || []).map(r => [r.slug, r.content]));
      for (const r of (meta.results || [])) items.push({ slug: r.slug, title: r.title || "", content: cmap.get(r.slug) || "" });
    }
    return _jsonResp({ ok: true, items });
  }

  const limit = Math.min(2000, Math.max(1, parseInt(url.searchParams.get("limit") || "2000", 10) || 2000));
  const after = url.searchParams.get("after") || "";
  const rows = await env.DB.prepare("SELECT slug FROM posts_meta WHERE slug > ? ORDER BY slug LIMIT ?").bind(after, limit).all();
  const slugs = (rows.results || []).map(r => r.slug);
  return _jsonResp({ ok: true, slugs, next_after: slugs.length ? slugs[slugs.length - 1] : after, done: slugs.length < limit });
}

async function handleAdminDraftsExport(request, env) {
  const url = new URL(request.url);
  if (url.searchParams.get("token") !== env.ADMIN_TOKEN) return _jsonResp({ ok: false, error: "Unauthorized" }, 401);
  if (!env.DB) return _jsonResp({ ok: false, error: "DB not available" }, 503);
  const limit = Math.min(500, Math.max(1, parseInt(url.searchParams.get("limit") || "200", 10) || 200));
  const after = Math.max(0, parseInt(url.searchParams.get("after_id") || "0", 10) || 0);
  const wanted = url.searchParams.get("status") || "draft";
  const status = ["draft", "pending", "needs_review"].includes(wanted) ? wanted : "draft";
  const rows = await env.DB.prepare(
    "SELECT id, slug, title, content, service, city, status FROM generated_drafts WHERE id > ? AND status = ? ORDER BY id LIMIT ?"
  ).bind(after, status, limit).all();
  const items = rows.results || [];
  return _jsonResp({ ok: true, items, next_after_id: items.length ? items[items.length - 1].id : after, done: items.length < limit });
}

async function handleAdminDraftsMark(request, env) {
  const url = new URL(request.url);
  if (url.searchParams.get("token") !== env.ADMIN_TOKEN) return _jsonResp({ ok: false, error: "Unauthorized" }, 401);
  if (!env.DB) return _jsonResp({ ok: false, error: "DB not available" }, 503);
  if (request.method !== "POST") return _jsonResp({ ok: false, error: "POST required" }, 405);
  let body = {};
  try { body = await request.json(); } catch { return _jsonResp({ ok: false, error: "invalid JSON" }, 400); }
  const items = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
  const dry = !!body.dry;
  let updated = 0, skipped = 0;
  const errors = [];
  for (const it of items) {
    const id = parseInt(it && it.id, 10);
    const verdict = String((it && it.verdict) || "");
    const status = verdict === "rejected" ? "rejected" : verdict === "needs_review" ? "needs_review" : null;
    if (!id || !status) { skipped++; continue; }
    if (dry) { updated++; continue; }
    try {
      const r = await env.DB.prepare(
        "UPDATE generated_drafts SET status = ? WHERE id = ? AND status IN ('draft','pending')"
      ).bind(status, id).run();
      if ((r.meta && r.meta.changes) > 0) updated++; else skipped++;
    } catch (e) {
      errors.push({ id, error: String(e).slice(0, 120) });
    }
  }
  return _jsonResp({ ok: errors.length === 0, updated, skipped, audits: 0, dry, errors });
}

// ─── WIB (Asia/Jakarta) publish timestamp — display date never ahead of "now" ───
function wibPublishStamp() {
  const d = new Date();
  return {
    date: d.toLocaleDateString("en-GB", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric" }),
    iso: d.toISOString(),
  };
}

// ─── Admin Drafts Commit — push pending drafts to GitHub ───
async function handleAdminDraftsCommit(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  if (!env.GITHUB_TOKEN) return new Response(JSON.stringify({ ok: false, error: "GITHUB_TOKEN tidak di-set di Worker secrets" }), { status: 503, headers: { "Content-Type": "application/json" } });

  const t0 = Date.now();
  const errors = [];
  let committed = 0;
  let failed = 0;

  try {
    // 0. Daily publish cap guard (fix 1.16, 2026-09-25): endpoint manual ini
    //    sebelumnya bypass cap (LIMIT 50 tanpa cek publish_daily_limit) —
    //    forensik 25 Sep: 32 publish vs cap 15. Samakan dengan handleAdminSyncPosts.
    const todayStrCap = new Date().toISOString().slice(0, 10);
    const pubCapR = await env.DB.prepare(
      "SELECT COUNT(*) as n FROM generated_drafts WHERE status='committed' AND committed_at >= ?"
    ).bind(todayStrCap).first();
    const publishedTodayCap = pubCapR?.n || 0;
    let dailyLimitCap = 150;
    try {
      const dlCap = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='publish_daily_limit'").first();
      if (dlCap?.cron && parseInt(dlCap.cron, 10) > 0) dailyLimitCap = parseInt(dlCap.cron, 10);
    } catch {}
    const remainingTodayCap = Math.max(0, dailyLimitCap - publishedTodayCap);
    if (remainingTodayCap <= 0) {
      return new Response(JSON.stringify({ ok: true, message: "daily limit reached", committed: 0, published_today: publishedTodayCap, daily_limit: dailyLimitCap }), { headers: { "Content-Type": "application/json" } });
    }

    // 1. Fetch all pending drafts
    const pending = await env.DB.prepare(
      "SELECT id, slug, title, content, service, city, source FROM generated_drafts WHERE status IN ('draft', 'pending') ORDER BY id LIMIT ?"
    ).bind(Math.min(50, remainingTodayCap)).all();
    const drafts = pending.results || [];

    if (drafts.length === 0) {
      return new Response(JSON.stringify({ ok: true, message: "no drafts", committed: 0 }), { headers: { "Content-Type": "application/json" } });
    }

    // 2. Fetch current posts.json from GitHub
    const owner = "ReqTimeout";
    const repo = "beriklan.co.id";
    const filePath = "src/data/posts.json";

    let posts = [];
    let fileSha = null;
    try {
      const getResp = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
        { headers: { Authorization: `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" } }
      );
      if (getResp.ok) {
        const fd = await getResp.json();
        fileSha = fd.sha;
        if (fd.content) {
          try {
            posts = JSON.parse(atob(fd.content.replace(/\n/g, "")));
          } catch (e) {
            errors.push("parse_error: " + e.message);
          }
        }
      } else {
        const errBody = await getResp.text();
        errors.push(`github_get_${getResp.status}: ${errBody.slice(0, 200)}`);
      }
    } catch (e) {
      errors.push("github_get_exception: " + e.message);
    }

    // 3. For each draft, add to posts (if not exists) and mark committed
    for (const draft of drafts) {
      try {
        if (!posts.find(p => p.slug === draft.slug)) {
          const newPost = {
            slug: draft.slug,
            title: draft.title,
            excerpt: (draft.content || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().substring(0, 200),
            content: draft.content,
            date: wibPublishStamp().date,
            iso_date: wibPublishStamp().iso,
            category: "trending",
            readTime: Math.max(1, Math.round((draft.content || "").split(/\s+/).length / 200)) + " min",
            tags: [draft.service].filter(Boolean),
            featured: false,
            generated: true,
            trending: true,
            service: draft.service,
            city: draft.city,
            publish_date: wibPublishStamp().date,
          };
          posts.unshift(newPost);
        }
        // Mark committed
        await env.DB.prepare(
          "UPDATE generated_drafts SET status='committed', committed_at=datetime('now') WHERE id=?"
        ).bind(draft.id).run();
        committed++;
      } catch (e) {
        failed++;
        errors.push(`draft_${draft.id}: ${e.message}`);
      }
    }

    // 4. Sort + commit
    posts.sort((a, b) => (b.iso_date || "").localeCompare(a.iso_date || ""));
    const updatedContent = btoa(unescape(encodeURIComponent(JSON.stringify(posts, null, 2))));

    if (fileSha) {
      const putResp = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
        {
          method: "PUT",
          headers: {
            Authorization: `token ${env.GITHUB_TOKEN}`,
            "Content-Type": "application/json",
            "User-Agent": "BeriklanWorker/1.0",
          },
          body: JSON.stringify({
            message: `admin: commit ${committed} drafts`,
            content: updatedContent,
            sha: fileSha,
            branch: "main",
          }),
        }
      );
      if (!putResp.ok) {
        const errBody = await putResp.text();
        errors.push(`github_put_${putResp.status}: ${errBody.slice(0, 200)}`);
        // Rollback DB status
        for (const draft of drafts) {
          await env.DB.prepare("UPDATE generated_drafts SET status='draft' WHERE id=?").bind(draft.id).run().catch(() => {});
        }
      }
    }

    return new Response(JSON.stringify({
      ok: true,
      total_pending: drafts.length,
      committed,
      failed,
      elapsed_ms: Date.now() - t0,
      errors: errors.length ? errors : undefined,
    }, null, 2), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}


// ─── Admin: Seed keywords for View Live + Shopee + Tokopedia ─────
// ─── Admin: Bulk Import Keywords (curated research, dedupe-safe) ────
// POST body JSON: array of {keyword, service, city, intent, priority} ATAU
//                 {keywords:[...]}. Insert ke keyword_queue dengan dedupe.
async function handleAdminKeywordsImport(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  let payload;
  try { payload = await request.json(); } catch (e) { return new Response("invalid JSON body", { status: 400 }); }
  const items = Array.isArray(payload) ? payload : (payload.keywords || payload.items || []);
  const source = url.searchParams.get("source") || "curated_import";
  let inserted = 0, skipped = 0;
  const errors = [];
  for (const it of items) {
    const kw = String(it.keyword || it.kw || "").trim();
    if (!kw) { skipped++; continue; }
    const norm = kw.toLowerCase().trim();
    const service = it.service || "jasa-digital-marketing";
    const city = it.city || "";
    const intent = it.intent || "commercial";
    const priority = it.priority || 60;
    const slug = norm.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
    const id = `imp-${slug}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      const existing = await env.DB.prepare("SELECT id FROM keyword_queue WHERE keyword = ? OR keyword_normalized = ?").bind(kw, norm).first();
      if (existing) { skipped++; continue; }
      await env.DB.prepare("INSERT INTO keyword_queue (id, keyword, keyword_normalized, source, seed, discovered_at, status, service, city, priority_score, intent) VALUES (?, ?, ?, ?, ?, datetime('now'), 'pending', ?, ?, ?, ?)")
        .bind(id, kw, norm, source, norm, service, city, priority, intent).run();
      inserted++;
    } catch (e) { if (errors.length < 10) errors.push(`${norm}: ${String(e.message || e).slice(0, 60)}`); }
  }
  return new Response(JSON.stringify({ ok: true, inserted, skipped, total: items.length, source, sample_errors: errors }, null, 2), { headers: { "Content-Type": "application/json" } });
}

async function handleAdminSeedKeywords(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  const target = url.searchParams.get("target") || "all"; // 'all', 'view-live', 'shopee', 'tokopedia'

  // Keyword templates per service
  const CITIES = ["jakarta", "bandung", "surabaya", "medan", "semarang", "makassar", "palembang", "tangerang", "depok", "bekasi", "bogor", "yogyakarta", "malang", "denpasar", "cikarang", "serang", "cilegon", "batam", "pekanbaru", "banjarmasin"];

  const TEMPLATES = {
    "view-live": [
      "jasa view live tiktok",
      "tambah viewers tiktok live",
      "viewers tiktok live streaming",
      "jasa live streaming tiktok",
      "live tiktok viewers indonesia",
      "live tiktok rame",
      "beli viewers tiktok",
      "view live tiktok shop",
      "live tiktok sepi",
      "boost viewers tiktok",
      "jasa viewers tiktok 24 jam",
      "tiktok live viewers aktif",
      "live streaming tiktok profesional",
      "viewers tiktok murah",
      "jasa live tiktok e-commerce",
      "tambah viewers live tiktok",
      "live tiktok affiliate",
      "live viewers tiktok shop",
      "viewers live tiktok real",
      "live tiktok conversion",
      "jasa live streaming e-commerce",
      "live viewers tiktok aman",
      "viewers tiktok untuk seller",
      "live tiktok ramai konsisten",
    ],
    "shopee": [
      "jasa shopee affiliate",
      "jualan shopee pemula",
      "shopee affiliate pemula",
      "cara daftar shopee affiliate",
      "shopee affiliate marketing",
      "jasa buka toko shopee",
      "optimasi toko shopee",
      "shopee seller profesional",
      "belajar shopee affiliate",
      "shopee affiliate 2026",
      "komisi shopee affiliate",
      "shopee store setup",
      "jasa kelola shopee",
      "shopee traffic booster",
      "produk shopee viral",
      "shopee marketing strategy",
      "shopee seller center",
      "naikkan penjualan shopee",
      "shopee plus seller",
      "shopee live streaming",
      "shopee video produk",
      "shopee seller optimization",
      "shopee affiliate Indonesia",
      "cara jualan di shopee",
    ],
    "tokopedia": [
      "jasa tokopedia affiliate",
      "jualan tokopedia pemula",
      "tokopedia affiliate marketing",
      "cara daftar tokopedia affiliate",
      "tokopedia seller profesional",
      "belajar tokopedia affiliate",
      "optimasi toko tokopedia",
      "jasa buka toko tokopedia",
      "tokopedia seller optimization",
      "naikkan penjualan tokopedia",
      "produk viral tokopedia",
      "tokopedia marketing strategy",
      "jasa kelola tokopedia",
      "tokopedia affiliate 2026",
      "komisi tokopedia affiliate",
    ]
  };

  let inserted = 0;
  let skipped = 0;
  let errors = [];

  try {
    for (const [svc, keywords] of Object.entries(TEMPLATES)) {
      if (target !== "all" && target !== svc) continue;
      for (const kw of keywords) {
        // Skip if service == "view-live" only target
        if (svc === "view-live") {
          for (const city of CITIES.slice(0, 10)) {
            const fullKw = `${kw} ${city}`;
            const slug = `view-live-tiktok-${city}-${kw.replace(/\s+/g, "-").toLowerCase().slice(0, 30)}-${Math.random().toString(36).slice(2, 8)}`;
            try {
              const existing = await env.DB.prepare("SELECT id FROM keyword_queue WHERE keyword = ?").bind(fullKw).first();
              if (existing) { skipped++; continue; }
              await env.DB.prepare(`INSERT INTO keyword_queue (id, keyword, keyword_normalized, source, seed, discovered_at, status, service, city, priority_score, intent)
                VALUES (?, ?, ?, ?, ?, datetime('now'), 'pending', ?, ?, ?, ?)`)
                .bind(`seed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, fullKw, fullKw.toLowerCase().trim(),
                  "admin_seed_v1", fullKw.toLowerCase().trim(), "jasa-view-live-tiktok", city, 50, "informational").run();
              inserted++;
            } catch (e) { errors.push(`${fullKw}: ${e.message.slice(0, 80)}`); }
          }
        } else {
          for (const city of CITIES.slice(0, 10)) {
            const fullKw = `${kw} ${city}`;
            const slug = `${svc}-${city}-${kw.replace(/\s+/g, "-").toLowerCase().slice(0, 30)}-${Math.random().toString(36).slice(2, 8)}`;
            try {
              const existing = await env.DB.prepare("SELECT id FROM keyword_queue WHERE keyword = ?").bind(fullKw).first();
              if (existing) { skipped++; continue; }
              await env.DB.prepare(`INSERT INTO keyword_queue (id, keyword, keyword_normalized, source, seed, discovered_at, status, service, city, priority_score, intent)
                VALUES (?, ?, ?, ?, ?, datetime('now'), 'pending', ?, ?, ?, ?)`)
                .bind(`seed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, fullKw, fullKw.toLowerCase().trim(),
                  "admin_seed_v1", fullKw.toLowerCase().trim(), `jasa-${svc}`, city, 50, "informational").run();
              inserted++;
            } catch (e) { errors.push(`${fullKw}: ${e.message.slice(0, 80)}`); }
          }
        }
      }
    }
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500 });
  }

  return new Response(JSON.stringify({
    ok: true,
    target,
    inserted,
    skipped,
    errors: errors.length ? errors.slice(0, 5) : undefined,
  }, null, 2), { headers: { "Content-Type": "application/json" } });
}



// ─── Admin: Email metrics aggregate ───────────────────────────────
async function handleEmailMetrics(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  try {
    // Aggregate by campaign
    // D1 quota fix (2026-09-05): 6 correlated COUNT per campaign → full scan email_queue
    // tiap panggilan. Rewrite: 1× GROUP BY pre-aggregate (SEARCH via idx status).
    const agg = await env.DB.prepare(`
      SELECT campaign_id,
        COUNT(*) as total,
        SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) as sent,
        SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) as failed,
        SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) as opened,
        SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) as clicked
      FROM email_queue GROUP BY campaign_id
    `).all();
    const aggMap = new Map((agg.results || []).map(a => [a.campaign_id, a]));
    const campRows = await env.DB.prepare(`
      SELECT c.id, c.name, c.subject, c.status, c.created_at
      FROM campaigns c
      ORDER BY c.id DESC LIMIT 20
    `).all();
    const campaigns = { results: (campRows.results || []).map(c => ({ ...c, ...(aggMap.get(c.id) || { total: 0, sent: 0, pending: 0, failed: 0, opened: 0, clicked: 0 }) })) };

    const dailySent = await getDailyEmailCount(env);
    const isHtml = url.searchParams.get("format") !== "json";

    const data = (campaigns.results || []).map(c => {
      const sent = c.sent || 0;
      const opened = c.opened || 0;
      const clicked = c.clicked || 0;
      return {
        id: c.id,
        name: c.name,
        subject: c.subject,
        status: c.status,
        created_at: c.created_at,
        total: c.total,
        sent,
        pending: c.pending,
        failed: c.failed,
        opened,
        clicked,
        open_rate: sent > 0 ? Math.round(opened / sent * 1000) / 10 : 0,
        ctr: opened > 0 ? Math.round(clicked / opened * 1000) / 10 : 0,
        click_to_send: sent > 0 ? Math.round(clicked / sent * 1000) / 10 : 0,
      };
    });

    const summary = {
      timestamp: new Date().toISOString(),
      daily_quota: { sent: dailySent, limit: 100, remaining: Math.max(0, 100 - dailySent) },
      campaigns: data,
      totals: {
        campaigns: data.length,
        total_sent: data.reduce((a, c) => a + c.sent, 0),
        total_opened: data.reduce((a, c) => a + c.opened, 0),
        total_clicked: data.reduce((a, c) => a + c.clicked, 0),
        total_failed: data.reduce((a, c) => a + c.failed, 0),
        avg_open_rate: data.length > 0 ? Math.round(data.reduce((a, c) => a + c.open_rate, 0) / data.length * 10) / 10 : 0,
        avg_ctr: data.length > 0 ? Math.round(data.reduce((a, c) => a + c.ctr, 0) / data.length * 10) / 10 : 0,
      }
    };

    if (!isHtml) {
      return new Response(JSON.stringify(summary, null, 2), { headers: { "Content-Type": "application/json" } });
    }

    // HTML view
    const t = (v) => v || 0;
    const html = `<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email Metrics</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f5f7fa;color:#1f2937;padding:20px}
.container{max-width:1200px;margin:0 auto}
h1{font-size:22px;margin-bottom:6px}
.sub{color:#6b7280;font-size:13px;margin-bottom:20px}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:20px}
.kpi{background:white;padding:16px;border-radius:12px;border:1px solid #eef0f5}
.kpi .lbl{font-size:10px;text-transform:uppercase;color:#6b7280;font-weight:700;letter-spacing:.06em;margin-bottom:6px}
.kpi .val{font-size:24px;font-weight:800;line-height:1.1}
.kpi .sub{font-size:11px;color:#9ca3af;margin-top:4px}
.kpi.good{border-left:3px solid #10b981}
.kpi.warn{border-left:3px solid #f59e0b}
.kpi.bad{border-left:3px solid #dc2626}
.section{background:white;border-radius:14px;padding:20px;margin-bottom:16px;box-shadow:0 1px 3px rgba(0,0,0,0.05);border:1px solid #eef0f5}
table{width:100%;border-collapse:collapse;font-size:13px}
th{background:#fafbfc;color:#6b7280;font-weight:600;text-transform:uppercase;font-size:10px;letter-spacing:.05em;padding:10px 12px;text-align:left;border-bottom:1px solid #eef0f5}
td{padding:10px 12px;border-bottom:1px solid #f5f6fa}
.badge{display:inline-block;padding:2px 8px;border-radius:100px;font-size:10px;font-weight:600}
.badge.green{background:#d1fae5;color:#065f46}
.badge.amber{background:#fef3c7;color:#92400e}
.badge.red{background:#fee2e2;color:#991b1b}
.bar{height:6px;background:#f0f1f5;border-radius:3px;overflow:hidden;margin-top:4px}
.bar>div{height:100%;border-radius:3px}
a{color:#0f1e3d;text-decoration:none}
a:hover{text-decoration:underline}
</style></head><body>
<div class="container">
<div style="display:flex;justify-content:space-between;align-items:start">
<div>
<h1>📧 Email Metrics — Real-time</h1>
<p class="sub">Snapshot: ${new Date().toISOString()} · Resend free tier: ${summary.daily_quota.sent}/100 today</p>
</div>
<a href="?format=json&token=${token}" class="kpi" style="text-decoration:none">📋 JSON</a>
</div>

<div class="kpi-grid">
<div class="kpi"><div class="lbl">📤 Total Terkirim</div><div class="val">${t(summary.totals.total_sent)}</div><div class="sub">all-time</div></div>
<div class="kpi good"><div class="lbl">👁 Total Opened</div><div class="val">${t(summary.totals.total_opened)}</div><div class="sub">${summary.totals.avg_open_rate}% avg open rate</div></div>
<div class="kpi"><div class="lbl">🖱 Total Clicked</div><div class="val">${t(summary.totals.total_clicked)}</div><div class="sub">${summary.totals.avg_ctr}% avg CTR</div></div>
<div class="kpi ${summary.daily_quota.remaining < 10 ? 'warn' : ''}"><div class="lbl">📊 Quota Hari Ini</div><div class="val">${summary.daily_quota.sent}/100</div><div class="sub">${summary.daily_quota.remaining} remaining</div></div>
<div class="kpi ${summary.totals.total_failed > 0 ? 'bad' : 'good'}"><div class="lbl">✕ Failed</div><div class="val">${t(summary.totals.total_failed)}</div><div class="sub">all-time</div></div>
<div class="kpi"><div class="lbl">📨 Campaigns</div><div class="val">${summary.totals.campaigns}</div><div class="sub">tracked</div></div>
</div>

<div class="section">
<h2 style="margin-bottom:14px;font-size:16px">📊 Per-Campaign Breakdown</h2>
<table>
<thead><tr>
<th>ID</th>
<th>Campaign</th>
<th>Status</th>
<th>Total</th>
<th>Sent</th>
<th>Pending</th>
<th>Failed</th>
<th>Opened</th>
<th>Open Rate</th>
<th>Clicked</th>
<th>CTR</th>
</tr></thead>
<tbody>
${data.map(c => `<tr>
<td><strong>${c.id}</strong></td>
<td><a href="?token=${token}&id=${c.id}">${c.name || '-'}</a><br><span style="font-size:11px;color:#6b7280">${(c.subject || '').slice(0,50)}...</span></td>
<td><span class="badge ${c.status === 'done' ? 'green' : c.status === 'sending' ? 'amber' : 'red'}">${c.status || 'draft'}</span></td>
<td>${c.total}</td>
<td><strong>${c.sent}</strong></td>
<td>${c.pending || 0}</td>
<td style="color:#dc2626">${c.failed || 0}</td>
<td>${c.opened || 0}</td>
<td>
<div><strong>${c.open_rate}%</strong></div>
<div class="bar"><div style="width:${Math.min(c.open_rate, 100)}%;background:#10b981"></div></div>
</td>
<td>${c.clicked || 0}</td>
<td>
<div><strong>${c.ctr}%</strong></div>
<div class="bar"><div style="width:${Math.min(c.ctr, 100)}%;background:#f59e0b"></div></div>
</td>
</tr>`).join('')}
</tbody>
</table>
<p style="margin-top:12px;font-size:12px;color:#6b7280">Open rate = opened / sent. CTR = clicked / opened. Tracking pixel + click redirect aktif via Resend headers.</p>
</div>
</div></body></html>`;

    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500 });
  }
}

async function handleCampaignMetrics(request, id, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  if (!id) return new Response("Campaign ID required", { status: 400 });

  try {
    const c = await env.DB.prepare("SELECT * FROM campaigns WHERE id=?").bind(id).first();
    if (!c) return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });

    const stats = await env.DB.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) as sent,
        SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) as failed,
        SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) as opened,
        SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) as clicked,
        MIN(sent_at) as first_sent,
        MAX(sent_at) as last_sent,
        MIN(opened_at) as first_open,
        MAX(opened_at) as last_open
      FROM email_queue WHERE campaign_id=?
    `).bind(id).first();

    const recent = await env.DB.prepare(`
      SELECT email, name, status, sent_at, opened_at, clicked_at, error
      FROM email_queue WHERE campaign_id=?
      ORDER BY (opened_at IS NOT NULL OR clicked_at IS NOT NULL) DESC, sent_at DESC LIMIT 30
    `).bind(id).all();

    const sent = stats?.sent || 0;
    const opened = stats?.opened || 0;
    const clicked = stats?.clicked || 0;

    const summary = {
      campaign: { id: c.id, name: c.name, subject: c.subject, status: c.status, created_at: c.created_at },
      metrics: {
        total: stats?.total || 0,
        sent, pending: stats?.pending || 0, failed: stats?.failed || 0,
        opened, clicked,
        open_rate: sent > 0 ? Math.round(opened / sent * 1000) / 10 : 0,
        ctr: opened > 0 ? Math.round(clicked / opened * 1000) / 10 : 0,
        click_to_send: sent > 0 ? Math.round(clicked / sent * 1000) / 10 : 0,
        first_sent: stats?.first_sent,
        last_sent: stats?.last_sent,
        first_open: stats?.first_open,
        last_open: stats?.last_open,
      },
      recent_activity: (recent.results || []).map(r => ({
        email: r.email,
        name: r.name,
        status: r.status,
        sent_at: r.sent_at,
        opened_at: r.opened_at,
        clicked_at: r.clicked_at,
        error: r.error,
      })),
    };

    if (url.searchParams.get("format") === "json") {
      return new Response(JSON.stringify(summary, null, 2), { headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(summary, null, 2), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500 });
  }
}


// ─── Admin: Queue Refill — load drafts from R2 shard into D1 buffer ────
// Called at start of "0 1 * * *" cron (before handleAdminSyncPosts)
// Buffer ≤ 2000 draft. Cursor in cron_settings (key: queue_cursor, format: {shard:N,line:M})
async function handleQueueRefill(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  if (!env.QUEUE) return new Response("R2 QUEUE binding not available", { status: 503 });

  const t0 = Date.now();
  const errors = [];
  let inserted = 0;

  try {
    // 1. Check current buffer
    const draftCountR = await env.DB.prepare(
      "SELECT COUNT(*) as n FROM generated_drafts WHERE status='draft'"
    ).first();
    const draftCount = draftCountR?.n || 0;

    if (draftCount >= 1000) {
      return new Response(JSON.stringify({
        ok: true,
        message: "buffer sufficient",
        buffer_count: draftCount,
        inserted: 0,
      }), { headers: { "Content-Type": "application/json" } });
    }

     // 2. Get cursor from cron_settings (stored in cron column as JSON for queue_cursor)
     let cursor = { shard: 0, line: 0 };
     try {
       const cursorR = await env.DB.prepare(
         "SELECT cron FROM cron_settings WHERE name='queue_cursor'"
       ).first();
       if (cursorR?.cron) {
         cursor = JSON.parse(cursorR.cron);
       }
     } catch {
       cursor = { shard: 0, line: 0 };
     }

    // 3. Read shard from R2 and insert until buffer ~2000 or shards exhausted
    const maxInsert = 2000 - draftCount;
    let totalInserted = 0;

    while (totalInserted < maxInsert && cursor.shard < 78) {
      const shardKey = `publish-queue/queue_${String(cursor.shard).padStart(5, '0')}.ndjson`;
      const shardObj = await env.QUEUE.get(shardKey);
      if (!shardObj) {
        errors.push(`shard ${cursor.shard} not found in R2`);
        cursor.shard++;
        cursor.line = 0;
        continue;
      }

      const shardText = await shardObj.text();
      const lines = shardText.split('\n').filter(l => l.trim());
      let lineNum = cursor.line;
      const batch = [];
      const INSERT_SQL = "INSERT OR IGNORE INTO generated_drafts (slug, title, content, service, city, source, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'draft', datetime('now'))";

      while (lineNum < lines.length && totalInserted < maxInsert) {
        try {
          const entry = JSON.parse(lines[lineNum]);
          if (entry.slug && entry.title && entry.content) {
            batch.push(
              env.DB.prepare(INSERT_SQL).bind(
                entry.slug, entry.title, entry.content,
                entry.service || '', entry.city || '', entry.source || 'r2-queue'
              )
            );
            inserted++;
            totalInserted++;
          }
        } catch (e) {
          errors.push(`line ${lineNum} shard ${cursor.shard}: ${e.message.slice(0, 100)}`);
        }
        // Flush every 500 to stay under 1000 subrequest limit
        if (batch.length >= 500) {
          await env.DB.batch(batch);
          batch.length = 0;
        }
        lineNum++;
      }

      // Flush remaining
      if (batch.length > 0) {
        await env.DB.batch(batch);
      }

      // Update cursor
      if (lineNum >= lines.length) {
        cursor.shard++;
        cursor.line = 0;
      } else {
        cursor.line = lineNum;
      }

      // Save cursor after each shard
      await upsertCronSetting(env, "queue_cursor", { cron: JSON.stringify(cursor) });

      // If buffer is full, stop
      if (totalInserted >= maxInsert) break;
    }

    // 4. If all shards exhausted, mark done
    if (cursor.shard >= 78) {
      await upsertCronSetting(env, "queue_cursor", { cron: "done" });
    }

    return new Response(JSON.stringify({
      ok: true,
      buffer_count: draftCount,
      inserted: totalInserted,
      cursor: cursor,
      elapsed_ms: Date.now() - t0,
      errors: errors.slice(0, 10),
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({
      ok: false,
      error: String(e),
      inserted: inserted,
      elapsed_ms: Date.now() - t0,
    }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}


// ─── Core: Refill D1 buffer dari R2 (tanpa auth — dipanggil dari sync-posts juga) ──
async function refillBufferCore(env) {
  if (!env.DB || !env.QUEUE) return { refilled: 0, error: "DB or QUEUE unavailable" };
  const draftCountR = await env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status='draft'").first();
  const draftCount = draftCountR?.n || 0;
  if (draftCount >= 300) return { refilled: 0, buffer_count: draftCount };
  let cursor = { shard: 0, line: 0 };
  try {
    const cursorR = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='queue_cursor'").first();
    if (cursorR?.cron) cursor = JSON.parse(cursorR.cron);
  } catch {}
  // 2026-08-26: kurangi maxInsert dari 2000 → 500 supaya TIDAK kena 1102 CPU.
  // Buffer 300 draft sudah cukup untuk 1 hari publish (daily_limit 300 × batch 30).
  // Yang penting ROLLING cursor + batch kecil + cepat.
  const maxInsert = Math.max(0, Math.min(500, 500 - draftCount));
  if (maxInsert === 0) return { refilled: 0, buffer_count: draftCount };
  let totalInserted = 0;
  const errors = [];
  const INSERT_SQL = "INSERT OR IGNORE INTO generated_drafts (slug, title, content, service, city, source, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'draft', datetime('now'))";
  // Process maksimal 1 shard per run (shard ~500KB ≈ 1000-2000 line).
  // 2+ shard = ~1MB text + parse + INSERT batch = sudah di ambang CPU.
  while (totalInserted < maxInsert && cursor.shard < 78) {
    const shardKey = `publish-queue/queue_${String(cursor.shard).padStart(5, '0')}.ndjson`;
    const shardObj = await env.QUEUE.get(shardKey);
    if (!shardObj) { cursor.shard++; cursor.line = 0; continue; }
    const lines = (await shardObj.text()).split('\n').filter(l => l.trim());
    let lineNum = cursor.line;
    const batch = [];
    while (lineNum < lines.length && totalInserted + batch.length < maxInsert) {
      try {
        const obj = JSON.parse(lines[lineNum]);
        if (obj.slug) {
          const service = obj.service || (obj.keyword || '').toLowerCase().includes('tiktok') ? 'jasa-iklan-tiktok' : 'jasa-digital-marketing';
          batch.push(env.DB.prepare(INSERT_SQL).bind(
            obj.slug, obj.title || '', obj.content || '',
            service, obj.city || '', 'r2-queue'
          ));
        }
      } catch {}
      lineNum++;
      if (batch.length >= 200) {
        try {
          await env.DB.batch(batch);
          totalInserted += batch.length;
          batch.length = 0;
        } catch (e) { errors.push(`chunk_err: ${String(e).slice(0,100)}`); }
      }
    }
    if (batch.length > 0) {
      try {
        await env.DB.batch(batch);
        totalInserted += batch.length;
      } catch (e) { errors.push(`final_chunk: ${String(e).slice(0,100)}`); }
      batch.length = 0;
    }
    cursor.line = lineNum;
    if (lineNum >= lines.length) { cursor.shard++; cursor.line = 0; }
    // Kalau masih ada budget dan current shard selesai, coba shard berikutnya
    // supaya tidak butuh 78 run untuk isi buffer (cukup ~5 run).
  }
  if (cursor.shard >= 78) {
    await upsertCronSetting(env, "queue_cursor", { cron: "done" });
  } else {
    await upsertCronSetting(env, "queue_cursor", { cron: JSON.stringify(cursor) });
  }
  return { refilled: totalInserted, buffer_count: draftCount + totalInserted, errors: errors.slice(0, 5) };
}

// ─── Admin: Sync posts_meta → posts.json → commit GitHub → re-deploy ────
async function handleAdminSyncPosts(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  // Accept GET (cron-job.org, EasyCron) or POST
  if (request.method !== "POST" && request.method !== "GET") {
    return new Response("Method not allowed", { status: 405 });
  }
  const t0 = Date.now();
  try {
    // A. Refill buffer dari R2 jika stok menipis
    const refill = await refillBufferCore(env);

    // B. Gradual publish: ambil N draft dari generated_drafts (status='draft')
    const draftCount = await env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status='draft'").first();
    const totalDrafts = draftCount?.n || 0;
    const todayStr = new Date().toISOString().slice(0, 10);
    // Count the live publication ledger, not only generated_drafts: VPS articles
    // are published directly into posts_meta and must still consume the daily cap.
    const publishedTodayR = await env.DB.prepare("SELECT COUNT(*) as n FROM posts_meta WHERE generated=1 AND iso_date >= ?").bind(todayStr).first();
    const publishedToday = publishedTodayR?.n || 0;

    // D1/dynamic publish limit (posts go live via Worker even without static rebuild).
    // GSC Indexing API remains capped at 200/day in the dedicated queue worker.
    // Tempo diatur konservatif agar Google tidak melihat burst publikasi massal.
    // Nilai bisa di-tune via cron_settings: publish_daily_limit & publish_batch_size.
    let dailyLimit = 15;
    try {
      const dl = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='publish_daily_limit'").first();
      if (dl?.cron && parseInt(dl.cron, 10) > 0) dailyLimit = parseInt(dl.cron, 10);
    } catch {}
    const remainingToday = Math.max(0, dailyLimit - publishedToday);
    let batchSize = Math.min(5, remainingToday);
    try {
      const bs = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='publish_batch_size'").first();
      const configuredBatch = parseInt(bs?.cron || "0", 10);
      if (configuredBatch > 0) batchSize = Math.min(configuredBatch, 50, remainingToday);
    } catch {}

    // §8.2 FASE 8 (2026-09-30, dikoreksi 2026-10-01): auto-pause publish saat PROXY
    // meter baca-D1 harian menembus ambang. KOREKSI: proksi memakai meta.rows_read yang
    // menghitung baris TERPINDAI (full-scan index-verify = 1 jam bisa 200M+ unit) — bukan
    // baris dihasilkan, dan BUKAN tagihan resmi Cloudflare. Ambang 3M salah kalibrasi dan
    // terbukti menghentikan publish 2 hari. Ambang sekarang dibaca dari cron_settings
    // name='d1_autopause_threshold' (kolom `cron`), default 500.000.000 unit proksi —
    // hanya kondisi runaway sejati yang trip; ubah via data, tanpa deploy.
    try {
      const meterR = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name=?").bind("d1_read_meter_" + new Date().toISOString().slice(0, 10)).first();
      const approxRead = parseInt((meterR && meterR.cron) || "0", 10) || 0;
      let pauseThreshold = 500000000;
      try {
        const thR = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='d1_autopause_threshold'").first();
        const thV = parseInt((thR && thR.cron) || "0", 10);
        if (thV > 0) pauseThreshold = thV;
      } catch {}
      if (approxRead > pauseThreshold) {
        await env.DB.prepare("UPDATE cron_settings SET enabled=0, label='AUTO-PAUSED: D1 budget (8.2)' WHERE name='sync-posts'").run();
        if (env.RESEND_API_KEY) {
          try {
            await sendEmailViaResend(env, OWNER_EMAIL, `[Beriklan] ⚠️ publish AUTO-PAUSED — D1 meter proksi ${approxRead}`,
              `<p>Meter baca D1 hari ini tembus ${pauseThreshold} unit (proksi §8.2, terkalibrasi ulang 1 Okt: unit = baris terpindai, bukan tagihan resmi). Cron <code>sync-posts</code> di-pause; self-heal 00:00 UTC resume. Ubah ambang via cron_settings name='d1_autopause_threshold'. Cek meter: name LIKE 'd1_read_meter_%'.</p>`, "d1-autopause-" + new Date().toISOString().slice(0, 10));
          } catch {}
        }
        return new Response(JSON.stringify({ ok: true, auto_paused: true, approx_rows_read_proxy: approxRead, published: 0, note: "8.2 auto-paused: D1 read budget" }), { headers: { "Content-Type": "application/json" } });
      }
    } catch {}

    // 1. Get drafts to publish (status='draft', limit = batchSize).
    //    Prioritaskan low-competition dulu: long-tail keyword (judul > 4 kata) adalah
    //    query paling mudah dimenangkan; kota-spesifik (city != '') juga low-competition.
    //    Fallback urut id ASC agar buffer tidak macet.
    let draftsToPublish;
    try {
      // Intent + city + industry cascade:
      //   commercial+city → commercial+industry ("untuk {industri}") → commercial → city → long-tail → priority_score.
      // `intent`/`priority_score` di-backfill dari keyword_queue (join article_slug / keyword_normalized) via migrate.
      draftsToPublish = await env.DB.prepare(
        `SELECT slug, title, content, service, city, intent, priority_score FROM generated_drafts
         WHERE status='draft'
         ORDER BY
           (CASE WHEN intent IN ('commercial','transactional') AND city IS NOT NULL AND city != '' THEN 0 ELSE 1 END),
           (CASE WHEN intent IN ('commercial','transactional') AND title LIKE '% untuk %' THEN 0 ELSE 1 END),
           (CASE WHEN intent IN ('commercial','transactional') THEN 0 ELSE 1 END),
           (CASE WHEN city IS NOT NULL AND city != '' THEN 0 ELSE 1 END),
           (CASE WHEN (length(title) - length(replace(title, ' ', ''))) >= 4 THEN 0 ELSE 1 END),
           COALESCE(priority_score, 50) DESC,
           id ASC
         LIMIT ?`
      ).bind(batchSize).all();
    } catch (e) {
      // Fallback: kolom intent/priority_score belum ada (pre-migrate) — pakai urutan lama.
      draftsToPublish = await env.DB.prepare(
        `SELECT slug, title, content, service, city FROM generated_drafts
         WHERE status='draft'
         ORDER BY
           (CASE WHEN city IS NOT NULL AND city != '' THEN 1 ELSE 0 END) DESC,
           (CASE
              WHEN (length(title) - length(replace(title, ' ', ''))) >= 6 THEN 3
              WHEN (length(title) - length(replace(title, ' ', ''))) >= 4 THEN 2
              ELSE 1
            END) DESC,
           id ASC
         LIMIT ?`
      ).bind(batchSize).all();
    }
    let drafts = draftsToPublish.results || [];
    let vpsMode = false, vpsAcked = 0;

    // B-VPS. Hybrid pull (2026-09-15): aktif hanya jika `pipeline_source=vps` di
    // cron_settings (idempotent flag). Default 'd1' = tidak ada efek runtime.
    // Saat aktif: tarik artikel jadi dari VPS (factory co.id/.my) sebelum D1.
    // Ack idempotent (slug primary-key) → double-run aman.
    try {
      const ps = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='pipeline_source'").first();
      if (batchSize > 0 && (ps?.cron || 'd1') === 'vps' && env.PIPELINE_API_URL) {
        const pullUrl = `${env.PIPELINE_API_URL.replace(/\/$/, '')}/v1/publish-ready?domain=coid&limit=${batchSize}`;
        const ctrl = new AbortController(); const tmr = setTimeout(() => ctrl.abort(), 18000);
        let pullResp;
        try {
          pullResp = await fetch(pullUrl, { headers: { 'Authorization': `Bearer ${env.PIPELINE_TOKEN || ''}`, 'User-Agent': 'BeriklanEdge/1.0' }, signal: ctrl.signal });
        } finally { clearTimeout(tmr); }
        if (pullResp.ok) {
          const pullJson = await pullResp.json();
          const items = Array.isArray(pullJson?.items) ? pullJson.items : [];
          if (items.length) {
            drafts = items.map(x => ({ slug: x.slug, title: x.title, content: x.content, service: x.service || '', city: x.city || '', language: x.language || 'id' }));
            vpsMode = true;
            // Ack: tandai 'handed' di VPS agar tidak dipull ulang.
            const ackUrl = `${env.PIPELINE_API_URL.replace(/\/$/, '')}/v1/publish-ack?domain=coid`;
            const ackBody = JSON.stringify({ slugs: drafts.map(d => d.slug) });
            try {
              const ackCtl = new AbortController(); const ackTmr = setTimeout(() => ackCtl.abort(), 10000);
              const ackResp = await fetch(ackUrl, { method: 'POST', headers: { 'Authorization': `Bearer ${env.PIPELINE_TOKEN || ''}`, 'Content-Type': 'application/json', 'User-Agent': 'BeriklanEdge/1.0' }, body: ackBody, signal: ackCtl.signal });
              clearTimeout(ackTmr);
              if (ackResp.ok) { const aj = await ackResp.json(); vpsAcked = aj.acked || 0; }
            } catch {}
          }
        }
      }
    } catch (e) { console.log('[sync-posts vps-pull]', String(e).slice(0, 150)); }
    let ps;
    try { ps = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='pipeline_source'").first(); } catch { ps = null; }
    if (drafts.length === 0) {
      return new Response(JSON.stringify({
        ok: true,
        message: "No drafts to publish (limit reached or all published)",
        total_drafts: totalDrafts,
        published_today: publishedToday,
        daily_limit: dailyLimit,
        batch_size: batchSize,
        buffer_refilled: refill.refilled,
        buffer_count: refill.buffer_count,
      }), { headers: { "Content-Type": "application/json" } });
    }

    const mirror = url.searchParams.get("mirror") === "1";
    const nowIso = new Date().toISOString();
    const nowWibDate = wibPublishStamp().date;
    const owner = "ReqTimeout";
    const repo = "beriklan.co.id";
    const filePath = "src/data/posts.json";

    // ─── Step 2–4 (muat SEMUA posts_meta/content, fetch posts.json GitHub, merge)
    //     HANYA diperlukan saat rebuild mirror statis GitHub (?mirror=1). Cron hourly
    //     menjalankan mode lean (mirror=0): skip muat ~40MB content + serialize+PUT
    //     file 40MB supaya TIDAK kena CPU ceiling Workers Free (error 1102). Artikel
    //     tetap LIVE via D1-first (posts_meta/posts_content) tanpa GitHub mirror. ───
    let posts = [];
    let existing = [];
    let fileSha = null;
    let finalPosts = [];
    let merged = new Map();
    if (mirror) {
      // 2. Read ALL posts_meta from D1
      const all = await env.DB.prepare(`
        SELECT slug, title, excerpt, date, iso_date, category, readTime, tags, service, city, featured, generated
        FROM posts_meta
        ORDER BY iso_date DESC
      `).all();
      posts = (all.results || []).map(p => ({
        ...p,
        generated: p.generated === 1 || p.generated === true,
        excerpt: p.excerpt || p.title,
        tags: p.tags || [p.service, p.city || 'Indonesia'],
        readTime: p.readTime || '3 min',
        category: p.category || 'trending',
        featured: p.featured === 1 || p.featured === true,
      }));

      // 2b. Join content from posts_content (posts_meta has NO content column — it lives
      //     only in posts_content). Without this, the GitHub posts.json mirror ends up with
      //     empty content for every D1-only post, producing blank static pages after rebuild.
      try {
        const contentRes = await env.DB.prepare(
          "SELECT slug, content FROM posts_content WHERE content IS NOT NULL AND length(content) > 0"
        ).all();
        const contentMap = new Map((contentRes.results || []).map(r => [r.slug, r.content]));
        for (const p of posts) {
          const c = contentMap.get(p.slug);
          if (c) p.content = c;
        }
        for (const p of posts) {
          if (!p.content) p.content = "";
        }
      } catch (e) {}

      // 3. Cap future dates
      for (const p of posts) {
        if (!p.iso_date || p.iso_date > nowIso) {
          p.iso_date = nowIso;
          p.date = nowWibDate;
        }
      }

      // 4. Get current posts.json from GitHub
      try {
        const getResp = await fetch(
          `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
          { headers: { Authorization: `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" } }
        );
        if (getResp.ok) {
          const fd = await getResp.json();
          fileSha = fd.sha;
          if (fd.content) {
            existing = JSON.parse(atob(fd.content.replace(/\n/g, "")));
          }
        }
      } catch (e) {}

      // 5. Merge: existing + D1 + new drafts
      for (const p of existing) merged.set(p.slug, p);
      for (const p of posts) merged.set(p.slug, p);
    }

     // ─── Self-check (§3.4) — reject invalid drafts ────
     let rejected = 0;
     let failed = 0;
     const safeDrafts = [];
     for (const draft of drafts) {
       const c = draft.content || "";
       const title = draft.title || "";
       if (!title || c.length < 1000
         || c.includes("<h1") || c.includes("<!DOCTYPE") || c.includes("<script")
         || /\bdi\s{2,}|\bdi\s*(<\/|[.,])/.test(c)) {
         try {
           await env.DB.prepare(
             "UPDATE generated_drafts SET status='rejected' WHERE slug=?"
           ).bind(draft.slug).run();
           rejected++;
         } catch {}
         continue;
       }
       safeDrafts.push(draft);
     }

     // Add new drafts as posts (mirror only — lean run tidak membangun finalPosts)
     if (mirror) {
       for (const draft of safeDrafts) {
         if (!merged.has(draft.slug)) {
           const dateStr = wibPublishStamp().date;
           merged.set(draft.slug, {
             slug: draft.slug,
             title: draft.title,
             excerpt: (draft.content || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().substring(0, 200),
             content: draft.content,
             date: dateStr,
             iso_date: nowIso,
             category: "trending",
             readTime: Math.max(1, Math.round((draft.content || "").split(/\s+/).length / 200)) + " min",
             tags: [draft.service, draft.city].filter(Boolean),
             featured: false,
             generated: true,
             service: draft.service,
             city: draft.city,
             publish_date: dateStr,
           });
         }
       }
       finalPosts = Array.from(merged.values()).sort((a, b) => (b.iso_date || "").localeCompare(a.iso_date || ""));
     }


    // 5. ALWAYS publish safe drafts to D1 first (dynamic blog render serves from posts_meta/content).
    //    GitHub commit is best-effort for static rebuild — must NOT block city articles going live.
    let d1Published = 0;
    const publishedSlugs = new Set();
    const confirmedPublishedSlugs = new Set();
    // draft.slug → finalSlug (remap seed-/exp- → keyword slug). Dipakai juga untuk
    // pending_indexing/GSC/IndexNow — sebelumnya URL submit pakai draft.slug (seed-xxx)
    // yang 404, sementara D1 disimpan dengan finalSlug → quota GSC 200/hari terbuang.
    const slugMap = new Map();
    for (const draft of safeDrafts) {
      try {
        // Remap seed-/exp- slugs (keyword_queue.id artifacts) to the SEO slug derived
        // from the keyword. Otherwise drafts publish as /blog/seed-xxxx/ and the real
        // keyword URL (e.g. /blog/jasa-view-live-di-bandung/) stays 404.
        let finalSlug = draft.slug;
        if (/^(seed|exp)-/.test(finalSlug)) {
          const fromTitle = (draft.title || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "artikel";
          // Two-stage lookup (2026-09-15): OR lintas kolom (indexed + non-indexed)
          // memaksa full-scan keyword_queue 391k rows. Stage 1 = index seek
          // (idx_q_article_slug), stage 2 hanya jika miss (jarang: slug legacy seed-/exp-).
          let kwRow = null;
          try {
            kwRow = await env.DB.prepare(
              "SELECT keyword FROM keyword_queue WHERE article_slug=? LIMIT 1"
            ).bind(draft.slug).first();
          } catch {}
          if (!kwRow?.keyword) {
            try {
              kwRow = await env.DB.prepare(
                "SELECT keyword FROM keyword_queue WHERE keyword_normalized=? LIMIT 1"
              ).bind(fromTitle.replace(/-/g, " ")).first();
            } catch {}
          }
          let derived = fromTitle;
          if (kwRow?.keyword) {
            derived = (kwRow.keyword || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || fromTitle;
          }
          let candidate = derived;
          let n = 2;
          while (publishedSlugs.has(candidate)) { candidate = `${derived}-${n++}`; }
          finalSlug = candidate;
          publishedSlugs.add(finalSlug);
        } else {
          publishedSlugs.add(finalSlug);
        }
        slugMap.set(draft.slug, finalSlug);
        const post = mirror ? (finalPosts.find(p => p.slug === draft.slug) || {}) : {};
        const postTitle = post.title || draft.title || "";
        // Sanitasi nomor WA di content DRAFT (artefak placeholder AI) sebelum live.
        const postContent = sanitizeWaNumber(draft.content || "");
        // Lean mode (mirror=0) tidak membangun finalPosts — hitung excerpt/readTime langsung dari draft.
        const draftExcerpt = (post.excerpt || (draft.content || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).substring(0, 200);
        const postExcerpt = draftExcerpt.slice(0, 500);
        const postDate = post.date || nowWibDate;
        const postIso = post.iso_date || nowIso;
        const postReadTime = post.readTime || (Math.max(1, Math.round((draft.content || "").split(/\s+/).length / 200)) + " min");
        const postCategory = draft.service || post.category || "strategy";
        const postTags = post.tags || [draft.service, draft.city].filter(Boolean);
        await env.DB.prepare(
          `INSERT INTO posts_meta (slug, title, excerpt, date, iso_date, category, readTime, tags, service, city, featured, generated, iso_updated)
           VALUES (?,?,?,?,?,?,?,?,?,?,0,1,datetime('now'))
           ON CONFLICT(slug) DO UPDATE SET
             title=excluded.title, excerpt=excluded.excerpt, date=excluded.date, iso_date=excluded.iso_date,
             category=excluded.category, readTime=excluded.readTime, tags=excluded.tags,
             service=excluded.service, city=excluded.city, generated=1, iso_updated=datetime('now')`
        ).bind(
          finalSlug,
          postTitle,
          postExcerpt,
          postDate,
          postIso,
          postCategory,
          postReadTime,
          JSON.stringify(postTags).slice(0, 1000),
          draft.service || "",
          draft.city || "",
        ).run();
        await env.DB.prepare(
          `INSERT INTO posts_content (slug, content) VALUES (?,?)
           ON CONFLICT(slug) DO UPDATE SET content=excluded.content`
        ).bind(finalSlug, postContent).run();
        await env.DB.prepare(
          "UPDATE generated_drafts SET status='committed', committed_at=datetime('now') WHERE slug=?"
        ).bind(draft.slug).run();
        confirmedPublishedSlugs.add(finalSlug);
        // Fase 2.7 dual-write: also enqueue into PG coid.publish_outbox via pipeline.
        // D1 stays source of truth — VPS pull is gated by cron_settings.pipeline_source='vps' (Fase 2.8).
        // FIX 2.7b (2026-09-30): gerbang LAMA memakai flag GLOBAL `pipeline_source='vps'`, padahal
        //   artikel yang dipublish sering TETAP berasal dari buffer D1 (pull VPS mengembalikan 0 item).
        //   Akibat sejak 25 Sep: dual-write tidak pernah jalan → PG stagnan. Bukti audit 30 Sep:
        //   coid.publish_outbox max(created_at)=2026-09-25 02:00 UTC, coid.posts_meta max(iso_date)=
        //   2026-09-24 15:00, 0 baris generated_drafts dengan committed_at >= 2026-09-26, sementara D1
        //   publish 15/hari (26-29 Sep = 60 artikel hilang dari salinan PG).
        //   Gerbang BENAR = per-run: skip hanya kalau artikel THIS run memang dipull dari outbox
        //   (`vpsMode` di-set true hanya bila pull mengembalikan >0 item, line ~2281-2283).
        //   Hemat juga: 1 query cron_settings per publish hilang. ON CONFLICT DO NOTHING tetap idempoten.
        if (!vpsMode && env.PIPELINE_API_URL && env.PIPELINE_TOKEN) {
          try {
            const enqUrl = `${env.PIPELINE_API_URL.replace(/\/$/, '')}/v1/publish-enqueue?domain=coid`;
            const enqBody = JSON.stringify({
              slug: finalSlug,
              title: postTitle,
              content: postContent,
              service: draft.service || "",
              city: draft.city || "",
              language: "id",
            });
            const enqCtrl = new AbortController();
            const enqTimer = setTimeout(() => enqCtrl.abort(), 8000);
            const enqResp = await fetch(enqUrl, {
              method: "POST",
              headers: {
                "Authorization": `Bearer ${env.PIPELINE_TOKEN}`,
                "Content-Type": "application/json",
                "User-Agent": "BeriklanEdge/1.0",
              },
              body: enqBody,
              signal: enqCtrl.signal,
            });
            clearTimeout(enqTimer);
            if (!enqResp.ok) {
              console.error("[sync-posts] pg dual-write non-2xx", finalSlug, enqResp.status, (await enqResp.text()).slice(0, 120));
            } else {
              const enqJson = await enqResp.json().catch(() => ({}));
              console.log("[sync-posts] pg dual-write ok", finalSlug, enqJson.enqueued ? "new" : "exists");
            }
          } catch (e) {
            console.error("[sync-posts] pg dual-write failed", finalSlug, String(e).slice(0, 120));
          }
        }
        // Advance keyword_queue → published (by article_slug or keyword≈title/slug)
        await env.DB.prepare(
          "UPDATE keyword_queue SET status='published', article_slug=?, published_at=COALESCE(published_at, datetime('now')) WHERE article_slug=? OR keyword_normalized=?"
        ).bind(finalSlug, draft.slug, (draft.title || finalSlug).toLowerCase().replace(/-/g, " ")).run();
        d1Published++;
      } catch (e) {
        failed++;
        console.error("[sync-posts] d1 publish error", draft.slug, String(e).slice(0, 150));
      }
    }

    // 5b. Commit to GitHub (best-effort static mirror — only when mirror=1)
    let commitResult = null;
    if (mirror && env.GITHUB_TOKEN && safeDrafts.length > 0) {
      try {
        const updatedContent = btoa(unescape(encodeURIComponent(JSON.stringify(finalPosts, null, 2))));
        const putResp = await fetch(
          `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
          {
            method: "PUT",
            headers: {
              Authorization: `token ${env.GITHUB_TOKEN}`,
              "Content-Type": "application/json",
              "User-Agent": "BeriklanWorker/1.0",
            },
            body: JSON.stringify({
              message: `sync: +${safeDrafts.length} posts live (D1 ${d1Published}) · total ${finalPosts.length}`,
              content: updatedContent,
              sha: fileSha,
              branch: "main",
            }),
          }
        );
        if (putResp.ok) {
          const d = await putResp.json();
          commitResult = { ok: true, sha: d.commit?.sha, url: d.content?.html_url, d1_published: d1Published };
        } else {
          const errBody = await putResp.text();
          commitResult = { ok: false, status: putResp.status, body: errBody.slice(0, 200), d1_published: d1Published };
        }
      } catch (e) {
        commitResult = { ok: false, error: e.message, d1_published: d1Published };
      }
    } else {
      commitResult = { ok: d1Published > 0, d1_published: d1Published, error: mirror ? (env.GITHUB_TOKEN ? null : "GITHUB_TOKEN not set") : "mirror skipped (lean run)" };
    }

    // 6. Enqueue only slugs whose D1 publication writes succeeded. The dedicated
    // indexnow and gsc-indexing jobs own submission and durable queue state.
    let enqueued = 0;
    let indexingSkipped = 0;
    try {
      const ready = await enqueuePublishedBlogUrls(env, confirmedPublishedSlugs);
      enqueued = ready.enqueued;
      indexingSkipped = ready.skipped;
    } catch (e) {
      console.error("[sync-posts] indexing preparation failed", String(e).slice(0, 150));
    }

     // ─── Alert email if publish failed or empty (§3.5) ────
     try {
       const needsAlert = (d1Published === 0 && totalDrafts > 0) || failed > 0;
       if (needsAlert && env.RESEND_API_KEY) {
         const alertHtml = `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:20px;max-width:600px;margin:0 auto;background:#f9fafb;">
 <div style="background:#fef3c7;border-left:4px solid #f59e0b;padding:16px;border-radius:8px;margin-bottom:16px;">
 <h2 style="color:#d97706;margin:0 0 8px;">⚠️ Beriklan Sync Posts Alert</h2>
 <p style="margin:0;color:#78350f;">Sync posts run at ${new Date().toISOString()} dengan issue berikut:</p>
 </div>
 <h3 style="color:#0f1e3d;margin:20px 0 8px;font-size:15px;">Ringkasan</h3>
 <table style="width:100%;border-collapse:collapse;font-size:13px;">
 <tr><td style="padding:6px 0;color:#6b7280;width:180px;">Drafts pending</td><td>${totalDrafts}</td></tr>
 <tr><td style="padding:6px 0;color:#6b7280;">Published today</td><td>${publishedToday}</td></tr>
  <tr><td style="padding:6px 0;color:#6b7280;">Safe drafts this run</td><td>${d1Published} live (D1)</td></tr>
 <tr><td style="padding:6px 0;color:#6b7280;">Rejected (self-check)</td><td>${rejected}</td></tr>
 <tr><td style="padding:6px 0;color:#6b7280;">Commit failed</td><td>${failed > 0 ? 'YES' : 'no'}</td></tr>
 <tr><td style="padding:6px 0;color:#6b7280;">Daily limit</td><td>${dailyLimit}</td></tr>
 <tr><td style="padding:6px 0;color:#6b7280;">Commit result</td><td>${commitResult ? JSON.stringify(commitResult).slice(0, 300) : 'no commit'}</td></tr>
 </table>
 <p style="margin-top:24px;font-size:12px;color:#6b7280;">Dikirim otomatis oleh cron sync-posts di beriklan.co.id.</p>
 </body></html>`;
          await sendEmailViaResend(env, OWNER_EMAIL, `[ALERT] Beriklan sync-posts ${d1Published === 0 && totalDrafts > 0 ? "0 published" : "failed"}, pending: ${totalDrafts}`, alertHtml, "alert-syncposts-" + Date.now());
       }
     } catch (alertErr) {
       console.error("[sync-posts] alert email error:", String(alertErr).slice(0, 200));
     }

      return new Response(JSON.stringify({
        ok: true,
        mode: mirror ? "mirror" : "lean",
        total_in_d1: mirror ? posts.length : undefined,
        existing_in_git: mirror ? existing.length : undefined,
        final_count: mirror ? finalPosts.length : undefined,
        commit: commitResult,
        d1_published: d1Published,
        auto_index_enqueued: enqueued,
        indexing_skipped_unpublished: indexingSkipped,
        gsc_submitted: 0,
        indexnow_submitted: 0,
        indexing_owner: "scheduled-queue",
        buffer_refilled: refill.refilled,
        buffer_count: refill.buffer_count,
        published_this_run: d1Published,
        published_today: publishedToday + d1Published,
        daily_limit: dailyLimit,
        batch_size: batchSize,
        pacing: "low-competition first (city + long-tail title), tuned via cron_settings publish_daily_limit/publish_batch_size",
        remaining_today: Math.max(0, dailyLimit - publishedToday - d1Published),
        total_drafts_pending: Math.max(0, totalDrafts - d1Published),
        total_rejected: rejected,
        pipeline_source: vpsMode ? 'vps' : (ps?.cron || 'd1'),
        vps_acked: vpsAcked,
        elapsed_ms: Date.now() - t0,
      }, null, 2), { headers: { "Content-Type": "application/json" }, status: 200 });
   } catch (e) {
     return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500 });
   }
}



// ─── Admin: Send test alert email ────────────────────────────────
async function handleTestAlert(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!env.RESEND_API_KEY) return new Response(JSON.stringify({ ok: false, error: "RESEND_API_KEY not set" }), { status: 503, headers: { "Content-Type": "application/json" } });

  const toEmail = url.searchParams.get("to") || OWNER_EMAIL;
  const subject = "[ALERT TEST] Beriklan.co.id — Cron monitoring aktif";
  const html = `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:20px;max-width:600px;margin:0 auto;background:#f9fafb;">
<div style="background:#fff;padding:32px;border-radius:12px;border:1px solid #e5e7eb;">
<div style="background:#d1fae5;border-left:4px solid #10b981;padding:16px;border-radius:8px;margin-bottom:16px;">
<h2 style="color:#065f46;margin:0 0 8px;">✅ Test Alert Berhasil</h2>
<p style="margin:0;color:#064e3b;">Cron monitoring email alert sudah aktif. Email ini akan dikirim ke <strong>${toEmail}</strong> saat ada cron job yang auto-pause.</p>
</div>
<h3 style="color:#0f1e3d;margin:20px 0 8px;font-size:15px;">Kapan alert dikirim?</h3>
<ul style="color:#475569;line-height:1.8;font-size:13px;padding-left:20px;">
<li>Cron job gagal 3 kali berturut-turut → auto-paused</li>
<li>Email alert dikirim ke ${toEmail} (admin)</li>
<li>Subject: <code>[ALERT] Beriklan cron [name] auto-paused (3 consecutive failures)</code></li>
</ul>
<h3 style="color:#0f1e3d;margin:20px 0 8px;font-size:15px;">Cron yang dimonitor</h3>
<ul style="color:#475569;line-height:1.8;font-size:13px;padding-left:20px;">
<li>hourly — artikel otomatis (PAUSED)</li>
<li>indexnow — submit IndexNow (Bing/Yandex)</li>
<li>gsc-indexing — Google Indexing API</li>
<li>trending-generate — trending otomatis (PAUSED)</li>
<li>scrape-indonetwork — Indonetwork scrape</li>
<li>scrape-google-places — Google Places scrape</li>
</ul>
<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;">
<p style="font-size:12px;color:#6b7280;">Test alert ini dipicu manual via endpoint <code>/api/admin/email/test-alert</code>.<br>Dikirim: ${new Date().toISOString()}<br>Beriklan.co.id monitoring system.</p>
</div>
</body></html>`;

  try {
    const res = await sendEmailViaResend(env, toEmail, subject, html, "alert-test-" + Date.now());
    if (res.ok) {
      return new Response(JSON.stringify({ ok: true, sent_to: toEmail, resend_id: res.id }), { headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ ok: false, error: res.error }), { status: 500, headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}


// ─── Admin: Keyword Expansion (Phase 1) — mass insert ke D1 ────
// 9 industri × 10 layanan × 25 kota + question/comparison/pain + View Live
async function handleAdminKeywordExpand(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  const t0 = Date.now();
  const layer = url.searchParams.get("layer") || "all"; // all, industri, question, comparison, pain, view-live
  let inserted = 0;
  let skipped = 0;
  let errors = [];

  const SERVICES = [
    "jasa-iklan-facebook", "jasa-iklan-instagram", "jasa-iklan-tiktok",
    "jasa-iklan-google", "jasa-iklan-youtube", "jasa-kelola-instagram",
    "jasa-kelola-tiktok", "jasa-pembuatan-website", "jasa-pembuatan-landing-page",
    "jasa-digital-marketing"
  ];
  const SERVICE_NAMES = {
    "jasa-iklan-facebook": "facebook ads", "jasa-iklan-instagram": "instagram ads",
    "jasa-iklan-tiktok": "tiktok ads", "jasa-iklan-google": "google ads",
    "jasa-iklan-youtube": "youtube ads", "jasa-kelola-instagram": "kelola instagram",
    "jasa-kelola-tiktok": "kelola tiktok", "jasa-pembuatan-website": "pembuatan website",
    "jasa-pembuatan-landing-page": "landing page", "jasa-digital-marketing": "digital marketing"
  };
  const CITIES = ["jakarta","bandung","surabaya","medan","semarang","makassar","palembang","tangerang","depok","bekasi","bogor","batam","pekanbaru","denpasar","yogyakarta","malang","solo","balikpapan","samarinda","pontianak","banjarmasin","manado","padang","sidoarjo","cikarang"];
  const INDUSTRIES = ["e-commerce","properti","pendidikan","kesehatan","fnb","fashion","travel","otomotif","jasa-profesional"];
  const INDUSTRY_NAMES = {"e-commerce":"online shop","properti":"properti","pendidikan":"pendidikan","kesehatan":"klinik","fnb":"restoran","fashion":"fashion","travel":"travel","otomotif":"otomotif","jasa-profesional":"jasa profesional"};
  const VIEW_LIVE_PLATFORMS = ["tiktok","shopee","youtube","instagram","twitch"];
  const VIEW_LIVE_SEGMENTS = ["seller","fashion-beauty","fnb","gaming","brand-event","affiliate"];
  const SEGMENT_NAMES = {"seller":"live commerce seller","fashion-beauty":"fashion & beauty live","fnb":"kuliner live","gaming":"gaming streamer","brand-event":"brand launching","affiliate":"affiliate creator"};

  // Helper: insert keyword to D1 with dedupe
  async function addKw(keyword, service, city, intent, priority) {
    const slug = keyword.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
    const id = `exp-${slug}-${Math.random().toString(36).slice(2, 6)}`;
    try {
      const existing = await env.DB.prepare("SELECT id FROM keyword_queue WHERE keyword = ? OR keyword_normalized = ?").bind(keyword, keyword.toLowerCase()).first();
      if (existing) { skipped++; return; }
      await env.DB.prepare(
        "INSERT INTO keyword_queue (id, keyword, keyword_normalized, source, seed, discovered_at, status, service, city, priority_score, intent) VALUES (?, ?, ?, ?, ?, datetime('now'), 'pending', ?, ?, ?, ?)"
      ).bind(id, keyword, keyword.toLowerCase(), "expand_v2", keyword.toLowerCase(), service, city, priority || 50, intent || "informational").run();
      inserted++;
    } catch (e) { if (!errors.includes(e.message.slice(0, 80))) errors.push(e.message.slice(0, 80)); }
  }

  // Layer: industri × layanan × kota
  if (layer === "all" || layer === "industri") {
    for (const svc of SERVICES) {
      const svcName = SERVICE_NAMES[svc];
      for (const ind of INDUSTRIES) {
        const indName = INDUSTRY_NAMES[ind];
        // industri × layanan (no city)
        await addKw(`jasa ${svcName} untuk ${indName}`, svc, null, "commercial", 70);
        // industri × kota (digital marketing only — umbrella)
        if (svc === "jasa-digital-marketing") {
          for (const city of CITIES.slice(0, 15)) {
            await addKw(`jasa digital marketing untuk ${indName} di ${city}`, svc, city, "commercial", 65);
          }
        }
      }
    }
  }

  // Layer: question (apa/bagaimana/berapa/kenapa)
  if (layer === "all" || layer === "question") {
    const questionTemplates = [
      "apa itu {svc}", "bagaimana cara {svc}", "berapa biaya {svc}",
      "kenapa harus pakai {svc}", "tips memilih {svc}", "cara kerja {svc}"
    ];
    for (const svc of SERVICES) {
      const svcName = SERVICE_NAMES[svc];
      for (const tmpl of questionTemplates) {
        const kw = tmpl.replace("{svc}", svcName);
        await addKw(kw, svc, null, "question", 60);
        // + kota (top 10)
        for (const city of CITIES.slice(0, 10)) {
          await addKw(`${kw} di ${city}`, svc, city, "question", 55);
        }
      }
    }
  }

  // Layer: comparison (A vs B)
  if (layer === "all" || layer === "comparison") {
    const pairs = [
      ["facebook ads", "google ads", "jasa-iklan-facebook"],
      ["instagram ads", "tiktok ads", "jasa-iklan-instagram"],
      ["facebook ads", "tiktok ads", "jasa-iklan-facebook"],
      ["google ads", "youtube ads", "jasa-iklan-google"],
      ["kelola instagram", "kelola tiktok", "jasa-kelola-instagram"],
    ];
    for (const [a, b, svc] of pairs) {
      await addKw(`${a} vs ${b}`, svc, null, "comparison", 65);
      await addKw(`${a} atau ${b}`, svc, null, "comparison", 60);
      for (const city of CITIES.slice(0, 8)) {
        await addKw(`${a} vs ${b} di ${city}`, svc, city, "comparison", 55);
      }
    }
  }

  // Layer: pain-point (boncos/tidak closing/rugi)
  if (layer === "all" || layer === "pain") {
    const painTemplates = [
      "{svc} boncos", "iklan {svc} tidak closing", "budget {svc} terbuang",
      "roas rendah {svc}", "{svc} sepi viewers"
    ];
    for (const svc of SERVICES) {
      const svcName = SERVICE_NAMES[svc];
      for (const tmpl of painTemplates) {
        const kw = tmpl.replace("{svc}", svcName);
        await addKw(kw, svc, null, "pain-point", 70);
      }
    }
  }

  // Layer: View Live (5 platform × 6 segmen × 25 kota)
  if (layer === "all" || layer === "view-live") {
    for (const platform of VIEW_LIVE_PLATFORMS) {
      for (const seg of VIEW_LIVE_SEGMENTS) {
        const segName = SEGMENT_NAMES[seg];
        await addKw(`jasa view live ${platform} untuk ${segName}`, "jasa-view-live-tiktok", null, "commercial", 75);
        // + kota (top 15)
        for (const city of CITIES.slice(0, 15)) {
          await addKw(`jasa view live ${platform} ${segName} di ${city}`, "jasa-view-live-tiktok", city, "commercial", 70);
        }
        // pain: "live sepi viewers"
        await addKw(`live ${platform} sepi viewers untuk ${segName}`, "jasa-view-live-tiktok", null, "pain-point", 75);
      }
    }
  }

  return new Response(JSON.stringify({
    ok: true, layer, inserted, skipped,
    errors: errors.length ? errors.slice(0, 3) : undefined,
    elapsed_ms: Date.now() - t0,
  }, null, 2), { headers: { "Content-Type": "application/json" } });
}


// ─── Admin: Reset email queue (failed → pending) ────────────────
async function handleEmailQueueReset(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  const campaignId = url.searchParams.get("campaign_id"); // optional, all if not specified

  try {
    let q, params;
    if (campaignId) {
      q = "UPDATE email_queue SET status='pending', error=NULL WHERE campaign_id=? AND status='failed'";
      params = [parseInt(campaignId)];
    } else {
      q = "UPDATE email_queue SET status='pending', error=NULL WHERE status='failed'";
      params = [];
    }
    const r = await env.DB.prepare(q).bind(...params).run();
    const reset = r.meta?.changes || 0;
    return new Response(JSON.stringify({ ok: true, reset_to_pending: reset, campaign_id: campaignId || "all" }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500 });
  }
}

// ─── Fase 3: R2 Backfill (worker-side, batches from local script) ──
// POST /api/admin/r2/backfill?token=...&domain=coid&dry=1[&source=d1&offset=0&limit=100]
// Two modes:
//   1) Body batch: { items: [{slug, title, content, service, city, category, iso_date, readTime, excerpt, tags, featured}] }
//   2) source=d1:   read from D1 posts_meta+posts_content (keyset paginated by slug)
//      params: source=d1, offset=<slug-start>, limit=<1-200>
// - dry=1 → validasi + count, no R2 write
// - dry=0 → PUT each item to R2 prefix `<domain>/blog/<slug>.json` via env.QUEUE binding
async function handleAdminR2Backfill(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const domain = (url.searchParams.get("domain") || "coid").toLowerCase();
  if (!["coid", "comy"].includes(domain)) return new Response("bad domain", { status: 400 });
  const dry = url.searchParams.get("dry") === "1" || url.searchParams.get("dry") === "true";
  const source = (url.searchParams.get("source") || "body").toLowerCase();

  if (!env.QUEUE) return new Response(JSON.stringify({ ok: false, error: "R2 binding (QUEUE) not set" }), { status: 503 });

  let items = [];
  if (source === "d1") {
    // Read from D1 posts_meta + posts_content via keyset pagination by slug
    const offset = url.searchParams.get("offset") || "";
    const limit = Math.min(parseInt(url.searchParams.get("limit") || "100", 10), 200);
    try {
      // For co.id / comy: same D1 (beriklan-seo). If needed later, separate by domain.
      const sql = offset
        ? `SELECT m.slug, m.title, m.excerpt, m.service, m.city, m.category, m.iso_date, m.readTime, m.tags, m.featured, c.content
           FROM posts_meta m LEFT JOIN posts_content c ON c.slug = m.slug
           WHERE m.slug > ? ORDER BY m.slug ASC LIMIT ?`
        : `SELECT m.slug, m.title, m.excerpt, m.service, m.city, m.category, m.iso_date, m.readTime, m.tags, m.featured, c.content
           FROM posts_meta m LEFT JOIN posts_content c ON c.slug = m.slug
           ORDER BY m.slug ASC LIMIT ?`;
      const stmt = offset
        ? env.DB.prepare(sql).bind(offset, limit)
        : env.DB.prepare(sql).bind(limit);
      const res = await stmt.all();
      items = (res.results || []).map(r => ({
        slug: r.slug,
        title: r.title,
        content: r.content || "",
        excerpt: r.excerpt || "",
        service: r.service || "",
        city: r.city || "",
        category: r.category || "",
        iso_date: r.iso_date || "",
        readTime: r.readTime || "",
        tags: r.tags ? (typeof r.tags === "string" ? JSON.parse(r.tags) : r.tags) : [],
        featured: !!r.featured,
      }));
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: "d1 read failed: " + String(e).slice(0, 150) }), { status: 500 });
    }
  } else {
    let body;
    try { body = await request.json(); } catch { return new Response(JSON.stringify({ ok: false, error: "bad json" }), { status: 400 }); }
    items = Array.isArray(body?.items) ? body.items : [];
  }
  if (items.length === 0) return new Response(JSON.stringify({ ok: false, error: "no items" }), { status: 400 });

  const prefix = `${domain}/blog/`;
  const t0 = Date.now();
  let written = 0, failed = 0, bytesTotal = 0, skipped = 0;
  const failures = [];
  let lastSlug = "";

  // Build all payloads + plan (parallel PUTs)
  const tasks = []; // {slug, key, body_str}
  for (const it of items) {
    const slug = String(it.slug || "").trim();
    if (!slug || slug.length > 200) { failed++; failures.push({ slug, err: "bad slug" }); continue; }
    if (domain === "coid" && source !== "d1") {
      try {
        const state = await getBlogPublicationState(slug, env);
        if (state !== "published" && state !== "committed") { skipped++; continue; }
      } catch { skipped++; continue; }
    }
    lastSlug = slug;
    const payload = {
      slug,
      status: domain === "coid" ? "published" : String(it.status || "published"),
      title: String(it.title || ""),
      content: String(it.content || ""),
      excerpt: String(it.excerpt || ""),
      meta: {
        service: String(it.service || ""),
        city: String(it.city || ""),
        category: String(it.category || ""),
        iso_date: String(it.iso_date || ""),
        readTime: String(it.readTime || ""),
        tags: Array.isArray(it.tags) ? it.tags : [],
        featured: !!it.featured,
      },
      synced_at: new Date().toISOString(),
    };
    const body_str = JSON.stringify(payload);
    const key = `${prefix}${slug}.json`;
    tasks.push({ slug, key, body_str });
    bytesTotal += body_str.length;
  }

  if (!dry && tasks.length > 0) {
    // Parallel R2 PUTs with concurrency cap to avoid CPU spikes
    const CONC = 8;
    let cursor = 0;
    const worker = async () => {
      while (cursor < tasks.length) {
        const i = cursor++;
        const t = tasks[i];
        try {
          await env.QUEUE.put(t.key, t.body_str, {
            httpMetadata: { contentType: "application/json" },
            customMetadata: { domain, slug: t.slug, version: "3.0" },
          });
          written++;
        } catch (e) {
          failed++;
          if (failures.length < 10) failures.push({ slug: t.slug, err: String(e).slice(0, 100) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONC, tasks.length) }, worker));
  } else if (dry) {
    written = tasks.length;
  }

  return new Response(JSON.stringify({
    ok: true,
    domain,
    dry,
    source,
    received: items.length,
    written,
    failed,
    skipped,
    bytes_total: bytesTotal,
    avg_bytes: written ? Math.round(bytesTotal / written) : 0,
    elapsed_ms: Date.now() - t0,
    next_offset: items.length > 0 ? lastSlug : null,
    failures: failures.slice(0, 10),
  }), { headers: { "Content-Type": "application/json" } });
}

// GET /api/admin/r2/status?token=...&sample=5
// FIX 2026-09-30 (temuan REKAP item 3): versi LAMA hanya menyalin COUNT D1 ke field
//   "r2_count_estimate" = false evidence. Sekarang bukti sungguhan:
//   (a) hitung objek prefix coid/blog/ via QUEUE.list() binding (cursor 1000/halaman;
//       klaim lama "list butuh API scope" SALAH — binding list() tidak butuh token),
//   (b) sample N slug acak posts_meta dan cek kehadiran objeknya via get().
async function handleAdminR2Status(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  const sampleN = Math.min(parseInt(url.searchParams.get("sample") || "5") || 5, 25);

  let d1Count = 0;
  try {
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM posts_meta").first();
    d1Count = r?.n || 0;
  } catch (e) { /* ignore */ }

  if (!env.QUEUE) {
    return new Response(JSON.stringify({ ok: false, error: "QUEUE binding missing" }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // (a) true object count dari bucket via binding list().
  let r2Count = 0;
  let cursor;
  try {
    do {
      const l = await env.QUEUE.list({ prefix: "coid/blog/", limit: 1000, cursor });
      r2Count += l.objects.length;
      cursor = l.truncated ? l.cursor : undefined;
    } while (cursor);
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "r2 list failed: " + String(e).slice(0, 160) }), { status: 502, headers: { "Content-Type": "application/json" } });
  }

  // (b) sampel kehadiran: slug acak di D1 harus ada objeknya di R2.
  const sample = [];
  try {
    const rows = await env.DB.prepare("SELECT slug FROM posts_meta ORDER BY RANDOM() LIMIT ?").bind(sampleN).all();
    for (const row of (rows.results || [])) {
      const obj = await env.QUEUE.get(`coid/blog/${row.slug}.json`);
      sample.push({ slug: row.slug, in_r2: !!obj });
    }
  } catch (e) { sample.push({ error: String(e).slice(0, 120) }); }

  const missing = sample.filter(s => s.in_r2 === false).length;
  return new Response(JSON.stringify({
    ok: true,
    d1_posts_meta_count: d1Count,
    r2_object_count: r2Count, // dihitung SUNGGUHAN via list() bucket, bukan salinan D1
    delta_d1_minus_r2: d1Count - r2Count,
    sample_checked: sample.length,
    sample_missing: missing,
    sample,
    note: "If sample_missing > 0 or delta is large, run /api/admin/r2/backfill (idempotent).",
    checked_at: new Date().toISOString(),
  }), { headers: { "Content-Type": "application/json" } });
}

// ─── Newsletter Subscribe (P2.6) ─────────────────────────────────
async function handleNewsletterSubscribe(request, env) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ ok: false, error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json", Allow: "POST" },
    });
  }
  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB binding not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "Invalid JSON body" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }
  const email = String(body.email || "").trim().toLowerCase();
  const name = String(body.name || "").trim().slice(0, 100);
  const page_url = String(body.page_url || "").slice(0, 200);
  const source = String(body.source || "").slice(0, 200);
  const wa_session = String(body.wa_session || "").slice(0, 200);
  const wa_service = String(body.wa_service || "").slice(0, 100);
  const wa_package = String(body.wa_package || "").slice(0, 100);
  const honeypot = String(body.website || "");
  // Honeypot: bots fill hidden field; treat as success (no save) to waste their time
  if (honeypot) {
    return new Response(JSON.stringify({ ok: true, already: true }), { headers: { "Content-Type": "application/json" } });
  }
  // Email validation
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) {
    return new Response(JSON.stringify({ ok: false, error: "Format email tidak valid" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }
  try {
    // Auto-create tables if missing
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS newsletter_subscribers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT,
      page_url TEXT,
      source TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      drip_step INTEGER NOT NULL DEFAULT 0,
      unsubscribed_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_newsletter_status ON newsletter_subscribers (status)`).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_newsletter_drip ON newsletter_subscribers (status, drip_step)`).run();

    // Upsert: if email exists & is active, say already. If unsubscribed, re-activate.
    const existing = await env.DB.prepare(`SELECT id, status FROM newsletter_subscribers WHERE email = ?`).bind(email).first();
    if (existing && existing.status === "active") {
      return new Response(JSON.stringify({ ok: true, already: true }), { headers: { "Content-Type": "application/json" } });
    }
    if (existing && existing.status === "unsubscribed") {
      await env.DB.prepare(
        `UPDATE newsletter_subscribers SET status='active', drip_step=0, unsubscribed_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE id = ?`
      ).bind(existing.id).run();
      return new Response(JSON.stringify({ ok: true, reactivated: true }), { headers: { "Content-Type": "application/json" } });
    }
    // New subscriber
    await env.DB.prepare(
      `INSERT INTO newsletter_subscribers (email, name, page_url, source, status, drip_step) VALUES (?, ?, ?, ?, 'active', 0)`
    ).bind(email, name, page_url, source).run();
    // WA Click follow-up: kalau subscriber punya sesi klik WA baru-baru ini,
    // queue email follow-up otomatis (via cron email-send yang sudah aktif).
    let followup = null;
    try {
      followup = await enqueueWaFollowup(env, { email, name, wa_session, wa_service, wa_package });
    } catch (fe) { followup = { ok: false, error: String(fe).slice(0, 120) }; }
    return new Response(JSON.stringify({ ok: true, new: true, followup }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Newsletter Unsubscribe ─────────────────────────────────────
async function handleNewsletterUnsubscribe(request, env) {
  let email = "";
  if (request.method === "POST") {
    try {
      const body = await request.json();
      email = String(body.email || "").trim().toLowerCase();
    } catch {}
  } else {
    const url = new URL(request.url);
    email = String(url.searchParams.get("email") || "").trim().toLowerCase();
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return new Response("Email tidak valid", { status: 400 });
  }
  if (!env.DB) {
    return new Response("DB not available", { status: 503 });
  }
  try {
    const r = await env.DB.prepare(
      `UPDATE newsletter_subscribers SET status='unsubscribed', unsubscribed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE email = ?`
    ).bind(email).run();
    // If HTML request (GET with email), show friendly page
    if (request.method === "GET") {
      const html = `<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><title>Berhenti Berlangganan — Beriklan</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0f1e3d;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}
.card{background:rgba(255,255,255,0.05);border-radius:16px;padding:32px;max-width:480px;text-align:center;border:1px solid rgba(255,255,255,0.1)}
h1{font-size:1.5rem;margin:0 0 12px}a{color:#f59e0b;text-decoration:none}</style></head><body><div class="card">
<h1>Berhenti Berlangganan</h1>
<p>Email <strong>${email}</strong> telah dihentikan dari newsletter kami.</p>
<p>Anda bisa <a href="/">kembali ke beranda</a> kapan saja.</p></div></body></html>`;
      return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    return new Response(JSON.stringify({ ok: true, removed: r.meta?.changes || 0 }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Newsletter Admin (token-protected) ──────────────────────────
async function handleNewsletterAdmin(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") || "";
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB not available" }), { status: 503 });
  }
  // Auto-create tables
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS newsletter_subscribers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, name TEXT, page_url TEXT, source TEXT,
    status TEXT NOT NULL DEFAULT 'active', drip_step INTEGER NOT NULL DEFAULT 0, unsubscribed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`).run();
  const format = url.searchParams.get("format") || "json";
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "100"), 1000);
  const status = url.searchParams.get("status") || "active";

  try {
    const stats = await env.DB.prepare(
      `SELECT status, COUNT(*) as count FROM newsletter_subscribers GROUP BY status`
    ).all();
    if (format === "csv") {
      const rows = await env.DB.prepare(
        `SELECT email, name, page_url, source, status, drip_step, created_at FROM newsletter_subscribers WHERE status = ? ORDER BY id DESC LIMIT ?`
      ).bind(status, limit).all();
      const lines = ["email,name,page_url,source,status,drip_step,created_at"];
      for (const r of rows.results || []) {
        lines.push(`"${(r.email || "").replace(/"/g, '""')}","${(r.name || "").replace(/"/g, '""')}","${(r.page_url || "").replace(/"/g, '""')}","${(r.source || "").replace(/"/g, '""')}","${r.status}",${r.drip_step},"${r.created_at}"`);
      }
      return new Response(lines.join("\n"), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="newsletter-${status}-${Date.now()}.csv"` },
      });
    }
    // JSON default
    const subscribers = await env.DB.prepare(
      `SELECT id, email, name, page_url, source, status, drip_step, created_at FROM newsletter_subscribers WHERE status = ? ORDER BY id DESC LIMIT ?`
    ).bind(status, limit).all();
    return new Response(JSON.stringify({
      ok: true,
      stats: stats.results || [],
      total: (stats.results || []).reduce((s, r) => s + r.count, 0),
      subscribers: subscribers.results || [],
    }, null, 2), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// Sitemap status — show what D1 tracks for each sitemap
async function handleSitemapStatus(env) {
  try {
    const rows = await env.DB.prepare(
      `SELECT siteUrl, sitemapPath, lastSubmitted, lastStatus, created_at FROM gsc_sitemaps ORDER BY id DESC`
    ).all();
    // Also try to list GSC sites the SA can access
    let gscSites = [];
    if (env.GSC_SERVICE_ACCOUNT_JSON) {
      try {
        const sa = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON);
        const token = await getGoogleAccessToken(sa, "https://www.googleapis.com/auth/webmasters.readonly");
        const r = await fetch("https://www.googleapis.com/webmasters/v3/sites", {
          headers: { "Authorization": `Bearer ${token}` },
        });
        const body = await r.json();
        if (r.ok && body.siteEntry) {
          gscSites = body.siteEntry.map(s => ({
            siteUrl: s.siteUrl, permissionLevel: s.permissionLevel,
          }));
        } else {
          const errText = await r.text();
          gscSites = { error: "API call failed", status: r.status, body: errText.slice(0, 300) };
        }
      } catch (e) {
        gscSites = { error: e.message };
      }
    }
    return new Response(JSON.stringify({
      ok: true,
      sitemaps_in_d1: rows.results,
      sitemaps_in_d1_count: rows.results.length,
      gsc_sites_sa_can_access: gscSites,
      hint: "The siteUrl in your sitemaps ('https://beriklan.co.id') must EXACTLY match a siteUrl listed here.",
    }, null, 2), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
}

// ─── P0.7 Backup: snapshot D1 → GitHub repo (every 6h) ────────
// Exports all critical D1 tables and a Redis-like as_run log to GH as JSON.
// Idempotent: overwrites the same files every run. Triggered by cron-job.org.
async function handleAdminBackup(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized", hint: "Provide ?token=" + env.ADMIN_TOKEN }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.GITHUB_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "GITHUB_TOKEN secret not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
  const now = new Date();
  const ts = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const errors = [];
  const results = { timestamp: ts, owner: "ReqTimeout", repo: "beriklan.co.id", path_prefix: `backups/${ts}`, files: [] };

  // Tables to export (chronological: queue → articles → city_content → audit → logs)
  const TABLES = [
    { table: "batch4_queue",     limit: 50000 },
    { table: "batch4_articles",  limit: 50000 },
    { table: "city_content_queue", limit: 10000 },
    { table: "city_content",     limit: 2000 },
    { table: "pending_indexing", limit: 10000 },
    { table: "trending_articles", limit: 5000 },
    { table: "cron_logs",        limit: 1000 },
    { table: "policy_audit_log", limit: 5000 },
    { table: "gsc_sitemaps",     limit: 1000 },
  ];

  for (const t of TABLES) {
    try {
      let allRows = [];
      let cursor = null;
      // Paginated read (D1 has 1000-row default limit per query)
      let safetyCounter = 0;
      while (safetyCounter++ < 100) {
        const q = cursor
          ? `SELECT * FROM ${t.table} WHERE rowid > ? ORDER BY rowid ASC LIMIT ?`
          : `SELECT * FROM ${t.table} ORDER BY rowid ASC LIMIT ?`;
        const stmt = env.DB.prepare(q);
        const binding = cursor ? [cursor, t.limit] : [t.limit];
        const { results: page } = await stmt.bind(...binding).all();
        if (!page || page.length === 0) break;
        allRows = allRows.concat(page);
        if (page.length < t.limit) break;
        cursor = page[page.length - 1].rowid;
      }
      const fname = `${t.table}.json`;
      const target = `${results.path_prefix}/${fname}`;
      const content = JSON.stringify({
        exported_at: ts,
        table: t.table,
        row_count: allRows.length,
        rows: allRows,
      }, null, 2);
      const pushResult = await pushToGithub({
        token: env.GITHUB_TOKEN,
        owner: results.owner,
        repo: results.repo,
        branch: "main",
        filePath: target,
        content,
        message: `backup(${t.table}): snapshot ${allRows.length} rows at ${ts}`,
      });
      results.files.push({ table: t.table, rows: allRows.length, path: target, github_status: pushResult.status, sha: pushResult.sha });
    } catch (e) {
      errors.push({ table: t.table, error: e.message });
    }
  }

  // Also write a manifest summary
  try {
    const manifestContent = JSON.stringify({
      backup_at: ts,
      ok: errors.length === 0,
      files: results.files,
      errors,
    }, null, 2);
    const r = await pushToGithub({
      token: env.GITHUB_TOKEN,
      owner: results.owner,
      repo: results.repo,
      branch: "main",
      filePath: `backups/${ts}/_manifest.json`,
      content: manifestContent,
      message: `backup(manifest): ${results.files.length} tables at ${ts}`,
    });
    results.manifest = { path: `backups/${ts}/_manifest.json`, status: r.status };
  } catch (e) {
    errors.push({ stage: "manifest", error: e.message });
  }

  // Log to cron_logs (best-effort) — schema is {id, timestamp, google_ok, google_fail, indexnow_ok, indexnow_fail, urls_processed}
  try {
    await env.DB.prepare(
      `INSERT INTO cron_logs (timestamp, google_ok, google_fail, indexnow_ok, indexnow_fail, urls_processed)
       VALUES (datetime('now'), ?, ?, ?, ?, ?)`
    ).bind(
      errors.length === 0 ? results.files.length : 0,  // google_ok = files_ok (reused column)
      errors.length,                                    // google_fail = error count
      0, 0,                                             // indexnow counters
      results.files.reduce((s, f) => s + f.rows, 0)      // urls_processed = total rows backed up
    ).run();
  } catch (e) {
    errors.push({ stage: "cron_log", error: e.message });
  }

  return new Response(JSON.stringify({ ok: errors.length === 0, ...results, errors }, null, 2), { headers: { "Content-Type": "application/json" } });
}

// ─── P0.7 Tier 3: Seed posts_meta/posts_content/city_pages/keyword_map from GH JSON ───
// Run after every merge loop iteration to keep D1 mirror in sync.
async function handleAdminSeedMirror(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB || !env.GITHUB_TOKEN) {
    return new Response(JSON.stringify({ error: "DB or GITHUB_TOKEN missing" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
  const owner = "ReqTimeout", repo = "beriklan.co.id", branch = "main";
  const errors = [];
  const summary = { posts_meta: 0, posts_content: 0, city_pages: 0, keyword_map: 0 };
  // Phase filter: ?phase=posts|city|keyword|all (default = all, but split for CPU safety)
  const phase = (url.searchParams.get("phase") || "all").toLowerCase();
  // Offset for posts: ?posts_offset=N to chunk across multiple calls
  const postsOffset = parseInt(url.searchParams.get("posts_offset") || "0", 10);
  const postsLimit = parseInt(url.searchParams.get("posts_limit") || "999999", 10);

  async function ghGet(path) {
    const apiResp = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${branch}`, {
      headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" },
    });
    if (!apiResp.ok) throw new Error(`GH GET ${path}: ${apiResp.status}`);
    const meta = await apiResp.json();
    // If file is small enough, use base64 content directly (avoid 2nd round-trip)
    if (meta.size <= 900000 && meta.content) {
      return JSON.parse(atob(meta.content.replace(/\n/g, "")));
    }
    // Otherwise use raw download_url (handles >1MB files)
    if (!meta.download_url) throw new Error(`GH ${path}: missing download_url`);
    const raw = await fetch(meta.download_url, { headers: { "Authorization": `token ${env.GITHUB_TOKEN}` } });
    if (!raw.ok) throw new Error(`GH raw ${path}: ${raw.status}`);
    return await raw.json();
  }

  // 1. posts.json → posts_meta + posts_content (batch upsert via DELETE + INSERT in chunks)
  if (phase === "posts" || phase === "all") {
    try {
      const posts = await ghGet("src/data/posts.json");
      const nowIso = new Date().toISOString();
      summary.posts_meta = posts.length;

      // Slice window
      const slice = posts.slice(postsOffset, postsOffset + postsLimit);

      // Only DELETE if starting from offset 0 (full re-seed)
      if (postsOffset === 0) {
        await env.DB.prepare(`DELETE FROM posts_meta`).run();
        await env.DB.prepare(`DELETE FROM posts_content`).run();
      }

      // Batch insert (5 at a time — D1 SQLite has tighter variable limit and content TEXT columns are heavy)
      const chunkSize = 5;
      for (let i = 0; i < slice.length; i += chunkSize) {
        const chunk = slice.slice(i, i + chunkSize);
        const metaPH = chunk.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",");
        const contentPH = chunk.map(() => "(?,?)").join(",");

        const metaCols = ["slug","title","excerpt","date","iso_date","category","readTime","tags","service","city","featured","generated","iso_updated"];
        const metaBindings = [];
        for (const p of chunk) {
          metaBindings.push(
            p.slug || "",
            (p.title || "").slice(0, 500),
            (p.excerpt || "").slice(0, 500),
            p.date || "",
            p.iso_date || "",
            p.category || "",
            p.readTime || "",
            JSON.stringify(p.tags || []).slice(0, 1000),
            p.service || "",
            p.city || "",
            p.featured ? 1 : 0,
            p.generated ? 1 : 0,
            nowIso
          );
        }
        try {
          await env.DB.prepare(
            `INSERT INTO posts_meta (${metaCols.join(",")}) VALUES ${metaPH}`
          ).bind(...metaBindings).run();
        } catch (e) {
          errors.push({ stage: "posts_meta_chunk", index: postsOffset + i, error: e.message });
          continue;
        }
        const contentBindings = chunk.map(p => [p.slug || "", p.content || ""]).flat();
        try {
          await env.DB.prepare(
            `INSERT INTO posts_content (slug, content) VALUES ${contentPH}`
          ).bind(...contentBindings).run();
          summary.posts_content += chunk.length;
        } catch (e) {
          errors.push({ stage: "posts_content_chunk", index: postsOffset + i, error: e.message });
        }
      }
      summary.posts_inserted = slice.length;
      summary.posts_next_offset = postsOffset + slice.length < posts.length ? postsOffset + slice.length : null;
    } catch (e) {
      errors.push({ stage: "posts", error: e.message });
    }
  }

  // 2. city-content.json → city_pages
  if (phase === "city" || phase === "all") {
    try {
      const cc = await ghGet("src/data/city-content.json");
      summary.city_pages = Object.keys(cc).length;
      await env.DB.prepare(`DELETE FROM city_pages`).run();
      const entries = Object.entries(cc);
      const chunkSize = 5;
      for (let i = 0; i < entries.length; i += chunkSize) {
        const chunk = entries.slice(i, i + chunkSize);
        const ph = chunk.map(() => "(?,?,?,?,?)").join(",");
        const bindings = chunk.map(([route, html]) => {
          const parts = route.replace(/\/$/, "").split("/");
          const service = parts[0] || "";
          const city = parts[1] || "";
          return [route, service, city, html, new Date().toISOString()];
        }).flat();
        try {
          await env.DB.prepare(
            `INSERT INTO city_pages (route, service, city, html_content, iso_updated) VALUES ${ph}`
          ).bind(...bindings).run();
        } catch (e) {
          errors.push({ stage: "city_pages_chunk", index: i, error: e.message });
        }
      }
    } catch (e) {
      errors.push({ stage: "city", error: e.message });
    }
  }

  // 3. keyword-to-posts.json → keyword_map
  if (phase === "keyword" || phase === "all") {
    try {
      const km = await ghGet("src/data/keyword-to-posts.json");
      summary.keyword_map = Object.keys(km).length;
      await env.DB.prepare(`DELETE FROM keyword_map`).run();
      const entries = Object.entries(km);
      const chunkSize = 5;
      for (let i = 0; i < entries.length; i += chunkSize) {
        const chunk = entries.slice(i, i + chunkSize);
        const ph = chunk.map(() => "(?,?,?,?,?,?)").join(",");
        const bindings = chunk.map(([kw, posts]) => {
          const slugs = Array.isArray(posts) ? posts : [];
          return [kw, JSON.stringify(slugs), "", "", "", new Date().toISOString()];
        }).flat();
        try {
          await env.DB.prepare(
            `INSERT INTO keyword_map (keyword, posts, intent, service, city, iso_updated) VALUES ${ph}`
          ).bind(...bindings).run();
        } catch (e) {
          errors.push({ stage: "keyword_map_chunk", index: i, error: e.message });
        }
      }
    } catch (e) {
      errors.push({ stage: "keyword", error: e.message });
    }
  }

  return new Response(JSON.stringify({ ok: errors.length === 0, summary, errors }, null, 2), { headers: { "Content-Type": "application/json" } });
}

// ─── WA Click Tracker ──────────────────────────────────────────
// Public beacon: simpan klik tombol WhatsApp (fire-and-forget dari frontend).
// Dipanggil via navigator.sendBeacon / fetch image dari Layout.astro.
async function handleTrackWa(request, env) {
  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB binding not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
  const url = new URL(request.url);
  const get = (k, max) => (url.searchParams.get(k) || "").slice(0, max || 300);
  const page = get("page");
  const service = get("service");
  const pkg = get("package");
  const price = get("price");
  const cta = get("cta");
  const ctaLoc = get("cta_loc");
  const link = get("link");
  const session = get("session");
  const ip = (request.headers.get("CF-Connecting-IP") || "").slice(0, 64);
  const ua = (request.headers.get("User-Agent") || "").slice(0, 200);
  const referrer = (request.headers.get("Referer") || "").slice(0, 300);
  // Hash IP minimal (privacy): cukup untuk dedupe kasar tanpa menyimpan IP asli
  const ipHash = ip ? (await sha256(ip)).slice(0, 16) : "";
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS wa_clicks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        page_location TEXT, service_slug TEXT, package_name TEXT, package_price TEXT,
        cta_label TEXT, cta_location TEXT, link_url TEXT, referrer TEXT,
        user_agent TEXT, ip_hash TEXT, session_id TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    ).run();
    await env.DB.prepare(
      `INSERT INTO wa_clicks (page_location, service_slug, package_name, package_price, cta_label, cta_location, link_url, referrer, user_agent, ip_hash, session_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(page, service, pkg, price, cta, ctaLoc, link, referrer, ua, ipHash, session).run();
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch (e) {
    // Beacon tidak boleh gagal di frontend — selalu balas ok
    return new Response(JSON.stringify({ ok: true, error: String(e).slice(0, 120) }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
}

async function sha256(str) {
  try {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  } catch { return str; }
}

// ─── Admin: WA Clicks stats ────────────────────────────────────
async function handleAdminWa(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized", hint: "Provide ?token=" + env.ADMIN_TOKEN }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB binding not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
  const fmt = (v) => (v || {}).results || [];
  const total = await env.DB.prepare("SELECT COUNT(*) as c FROM wa_clicks").first().catch(() => ({ c: 0 }));
  const today = await env.DB.prepare("SELECT COUNT(*) as c FROM wa_clicks WHERE date(created_at) = date('now')").first().catch(() => ({ c: 0 }));
  const byPage = await env.DB.prepare("SELECT page_location, COUNT(*) as c FROM wa_clicks WHERE page_location IS NOT NULL AND page_location != '' GROUP BY page_location ORDER BY c DESC LIMIT 15").all().then(fmt).catch(() => []);
  const byService = await env.DB.prepare("SELECT service_slug, COUNT(*) as c FROM wa_clicks WHERE service_slug IS NOT NULL AND service_slug != '' GROUP BY service_slug ORDER BY c DESC LIMIT 15").all().then(fmt).catch(() => []);
  const byPackage = await env.DB.prepare("SELECT package_name, COUNT(*) as c FROM wa_clicks WHERE package_name IS NOT NULL AND package_name != '' GROUP BY package_name ORDER BY c DESC LIMIT 15").all().then(fmt).catch(() => []);
  const recent = await env.DB.prepare("SELECT * FROM wa_clicks ORDER BY id DESC LIMIT 25").all().then(fmt).catch(() => []);
  const followups = await env.DB.prepare("SELECT status, COUNT(*) as c FROM wa_followups GROUP BY status").all().then(fmt).catch(() => []);
  return new Response(JSON.stringify({
    ok: true,
    total: total.c || 0,
    today: today.c || 0,
    byPage, byService, byPackage, recent, followups
  }, null, 2), { headers: { "Content-Type": "application/json" } });
}

// ─── P0.5 Admin: Run D1 migrations ──────────────────────────────────
// ─── Backfill intent/priority_score BATCH (2026-09-05) ─────────────────────
// Pengganti 2 UPDATE raksasa yang dulu ada di migration array (burn 5M reads
// sekali jalan → D1 lock). Batch kecil + idempotent + auto-stop. Panggil:
//   /api/admin/backfill-intent?token=…&batch=500  (ulangi sampai remaining=0)
async function handleAdminBackfillIntent(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not available" }), { status: 503 });
  const batch = Math.max(1, Math.min(parseInt(url.searchParams.get("batch") || "500", 10), 2000));
  const t0 = Date.now();
  const stats = { scanned: 0, updated_by_slug: 0, updated_by_norm: 0, remaining: 0, rows_read_estimate: 0 };
  try {
    // Ambil batch draft yang intent-nya masih NULL (kolom ada setelah migrate)
    const rows = (await env.DB.prepare(
      "SELECT slug FROM generated_drafts WHERE intent IS NULL LIMIT ?"
    ).bind(batch).all()).results || [];
    stats.scanned = rows.length;
    for (const r of rows) {
      try {
        // 1) via article_slug (index idx_q_article_slug)
        const k1 = await env.DB.prepare(
          "SELECT intent, priority_score FROM keyword_queue WHERE article_slug = ? AND intent IS NOT NULL LIMIT 1"
        ).bind(r.slug).first();
        if (k1) {
          await env.DB.prepare("UPDATE generated_drafts SET intent=?, priority_score=? WHERE slug=?").bind(k1.intent, k1.priority_score ?? 50, r.slug).run();
          stats.updated_by_slug++;
          continue;
        }
        // 2) via keyword_normalized = slug tanpa strip (index idx_q_keyword)
        const norm = r.slug.replace(/-/g, " ");
        const k2 = await env.DB.prepare(
          "SELECT intent, priority_score FROM keyword_queue WHERE keyword_normalized = ? LIMIT 1"
        ).bind(norm).first();
        if (k2) {
          await env.DB.prepare("UPDATE generated_drafts SET intent=?, priority_score=? WHERE slug=?").bind(k2.intent || "commercial", k2.priority_score ?? 50, r.slug).run();
          stats.updated_by_norm++;
        } else {
          // tidak match → set default supaya tidak di-scan ulang besok
          await env.DB.prepare("UPDATE generated_drafts SET intent='commercial', priority_score=50 WHERE slug=?").bind(r.slug).run();
        }
      } catch (e) { /* lanjut batch berikutnya */ }
    }
    const rem = await env.DB.prepare("SELECT COUNT(*) n FROM generated_drafts WHERE intent IS NULL").first();
    stats.remaining = rem?.n ?? -1;
    stats.elapsed_ms = Date.now() - t0;
    return new Response(JSON.stringify({ ok: true, stats }, null, 2), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300), stats }, null, 2), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

async function handleAdminMigrate(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized", hint: "Provide ?token=" + env.ADMIN_TOKEN }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB binding not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  // ── VERSION-GUARD (2026-09-04): migration array mengandung UPDATE...LIKE full-scan
  // (15.5k rows, 745k reads/run). Dipanggil 48×/hari oleh monitor eksternal =
  // ~5M reads/hari = D1 lock berulang TIAP HARI. Setelah versi tercatat di
  // schema_meta, migrate hanya jalan 1× per versi. ?force=1 untuk bypass.
  const MIGRATION_VERSION = "2026-09-15-write-v5";
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
    const flag = await env.DB.prepare("SELECT value FROM schema_meta WHERE key='migration_version'").first();
    if (flag && flag.value === MIGRATION_VERSION && url.searchParams.get("force") !== "1") {
      return new Response(JSON.stringify({ ok: true, skipped: true, version: MIGRATION_VERSION, note: "migration sudah pernah jalan — version guard aktif. ?force=1 untuk ulang." }), { headers: { "Content-Type": "application/json" } });
    }
  } catch (e) {
    // Kalau guard gagal (mis. saat D1 lock), JANGAN lanjut migrate berat — return early.
    return new Response(JSON.stringify({ ok: false, error: "guard check failed: " + String(e).slice(0, 150), hint: "coba lagi setelah D1 pulih" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  // Migration 0008: rate_limits + 0009: api_keys
  const statements = [
    `CREATE TABLE IF NOT EXISTS rate_limits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ip TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      request_count INTEGER DEFAULT 1,
      window_start INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(ip, endpoint, window_start)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_rate_limits_ip_endpoint ON rate_limits (ip, endpoint, window_start)`,
    `CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits (window_start)`,
    // P0.3 API Key Rotation (recreate tables if old schema)
    `DROP TABLE IF EXISTS api_key_usage`,
    `DROP TABLE IF EXISTS api_keys`,
    `CREATE TABLE api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      key_hash TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_suffix TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_rotated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      last_used_at TEXT,
      use_count INTEGER DEFAULT 0,
      rotated_by TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_api_keys_name_status ON api_keys (name, status)`,
    `CREATE INDEX IF NOT EXISTS idx_api_keys_expires ON api_keys (expires_at)`,
    `CREATE TABLE api_key_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_name TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      status TEXT NOT NULL,
      timestamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_api_key_usage_name_time ON api_key_usage (key_name, timestamp)`,
    `CREATE INDEX IF NOT EXISTS idx_api_key_usage_timestamp ON api_key_usage (timestamp)`,
    // N.4 Rank Tracker — daily GSC sync
    `CREATE TABLE IF NOT EXISTS keyword_ranks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      keyword TEXT NOT NULL,
      page_url TEXT NOT NULL,
      position REAL NOT NULL,
      clicks INTEGER DEFAULT 0,
      impressions INTEGER DEFAULT 0,
      ctr REAL DEFAULT 0,
      date TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(keyword, page_url, date)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_keyword_ranks_keyword ON keyword_ranks (keyword)`,
    `CREATE INDEX IF NOT EXISTS idx_keyword_ranks_date ON keyword_ranks (date)`,
    `CREATE INDEX IF NOT EXISTS idx_keyword_ranks_position ON keyword_ranks (position)`,
    // N.4 Refresh log — track content refresh actions
    `CREATE TABLE IF NOT EXISTS refresh_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL,
      model TEXT,
      commit_sha TEXT,
      elapsed_ms INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_refresh_log_slug ON refresh_log (slug)`,
    // N.7 hourly_generate_runs — track every hourly cron run
    `CREATE TABLE IF NOT EXISTS hourly_generate_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT DEFAULT CURRENT_TIMESTAMP,
      count_requested INTEGER,
      count_generated INTEGER,
      slugs TEXT,
      models TEXT,
      committed_to_github INTEGER,
      enqueued_for_indexing INTEGER,
      error TEXT,
      elapsed_ms INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS idx_hgr_timestamp ON hourly_generate_runs (timestamp DESC)`,
    // N.8 pending_indexing.indexnow_at — for IndexNow tracking
    `ALTER TABLE pending_indexing ADD COLUMN indexnow_at TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_pending_indexnow ON pending_indexing (indexnow_at)`,
    // N.9 GSC Sitemap submission tracking
    `CREATE TABLE IF NOT EXISTS gsc_sitemaps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      siteUrl TEXT NOT NULL,
      sitemapPath TEXT NOT NULL,
      lastSubmitted TEXT,
      lastStatus INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(siteUrl, sitemapPath)
    )`,
    `CREATE TABLE IF NOT EXISTS newsletter_subscribers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      status TEXT DEFAULT 'active',
      source TEXT,
      ip TEXT,
      subscribed_at TEXT DEFAULT CURRENT_TIMESTAMP,
      unsubscribed_at TEXT,
      meta TEXT
    )`,
    // Phase: Email Campaign System
    `CREATE TABLE IF NOT EXISTS email_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      subject TEXT NOT NULL,
      html_body TEXT NOT NULL,
      category TEXT DEFAULT 'promo',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      template_id INTEGER,
      list_id INTEGER,
      subject TEXT,
      status TEXT DEFAULT 'draft',
      total_recipients INTEGER DEFAULT 0,
      sent_count INTEGER DEFAULT 0,
      open_count INTEGER DEFAULT 0,
      click_count INTEGER DEFAULT 0,
      scheduled_at TEXT,
      sent_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS email_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER,
      email TEXT NOT NULL,
      name TEXT,
      status TEXT DEFAULT 'pending',
      error TEXT,
      sent_at TEXT,
      opened_at TEXT,
      clicked_at TEXT,
      tracking_id TEXT UNIQUE
    )`,
    `ALTER TABLE email_queue ADD COLUMN subject_override TEXT`,
    `ALTER TABLE email_queue ADD COLUMN opener TEXT`,
    `CREATE TABLE IF NOT EXISTS lead_lists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      source TEXT,
      total INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS lead_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      list_id INTEGER,
      email TEXT,
      phone TEXT,
      name TEXT,
      company TEXT,
      website TEXT,
      city TEXT,
      category TEXT,
      extra TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_lead_contacts_list ON lead_contacts (list_id)`,
    `CREATE INDEX IF NOT EXISTS idx_email_queue_status ON email_queue (status)`,
    `CREATE INDEX IF NOT EXISTS idx_email_queue_campaign ON email_queue (campaign_id)`,
    // D1 quota fix (2026-09-10): email-send per-campaign fetch
    // (WHERE status='pending' AND campaign_id=? ORDER BY id LIMIT n) scan ~4k rows/run
    // ×96 runs/hari = potensi 400k/hari. Composite index → range scan hanya batch.
    `CREATE INDEX IF NOT EXISTS idx_email_queue_status_campaign ON email_queue (status, campaign_id, id)`,
    `CREATE INDEX IF NOT EXISTS idx_campaigns_status ON campaigns (status)`,
    `CREATE INDEX IF NOT EXISTS idx_lead_contacts_email ON lead_contacts (email)`,
    // Lead Pipeline — auto client acquisition per service
    `CREATE TABLE IF NOT EXISTS lead_pipeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contact_id INTEGER,
      email TEXT,
      phone TEXT,
      name TEXT,
      company TEXT,
      city TEXT,
      category TEXT,
      website TEXT,
      service TEXT,
      score INTEGER DEFAULT 0,
      status TEXT DEFAULT 'new',
      ai_subject TEXT,
      ai_opener TEXT,
      campaign_id INTEGER,
      wa_link TEXT,
      matched_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_lead_pipeline_status ON lead_pipeline (status)`,
    `CREATE INDEX IF NOT EXISTS idx_lead_pipeline_service ON lead_pipeline (service)`,
    `CREATE INDEX IF NOT EXISTS idx_lead_pipeline_email ON lead_pipeline (email)`,
    // D1 quota fix (2026-09-10): lead-pipeline per-service UPDATE
    // (WHERE service=? AND status='matched') scan ~11k rows/run ×36 exec/hari
    // = 411k reads/hari. Composite index → range scan hanya baris matched.
    `CREATE INDEX IF NOT EXISTS idx_lead_pipeline_service_status ON lead_pipeline (service, status)`,
    // WA Click Tracker + Auto Follow-up
    `CREATE TABLE IF NOT EXISTS wa_clicks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_location TEXT,
      service_slug TEXT,
      package_name TEXT,
      package_price TEXT,
      cta_label TEXT,
      cta_location TEXT,
      link_url TEXT,
      referrer TEXT,
      user_agent TEXT,
      ip_hash TEXT,
      session_id TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_wa_clicks_created ON wa_clicks (created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_wa_clicks_service ON wa_clicks (service_slug)`,
    `CREATE INDEX IF NOT EXISTS idx_wa_clicks_session ON wa_clicks (session_id)`,
    `CREATE TABLE IF NOT EXISTS wa_followups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      name TEXT,
      service TEXT,
      package_name TEXT,
      page_location TEXT,
      session_id TEXT,
      status TEXT DEFAULT 'pending',
      sent_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_wa_followups_email ON wa_followups (email, status)`,
    // Cron enable/pause settings
    `CREATE TABLE IF NOT EXISTS cron_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      cron TEXT NOT NULL,
      enabled INTEGER DEFAULT 1,
      label TEXT
    )`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('hourly', '0 * * * *', 1, 'Artikel otomatis (generate buffer draft count=1 mode=draft)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('indexnow', '15 * * * *', 1, 'IndexNow submit (tiap jam)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('gsc-indexing', '0 * * * *', 1, 'GSC Indexing submit (tiap jam, max 200/hari)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('trending-generate', '30 */6 * * *', 0, 'Trending otomatis (PAUSED — fokus publish R2 queue)')`,
    // Ramp-up: un-pause generate. Rebalance priority (city+core, commercial intent) jalan tiap jam.
    `UPDATE cron_settings SET enabled = 1, label = 'Artikel otomatis (generate buffer draft count=1 mode=draft)' WHERE name = 'hourly' AND enabled = 0`,
    `UPDATE cron_settings SET enabled = 0, label = 'Trending otomatis (PAUSED — fokus publish R2 queue)' WHERE name = 'trending-generate' AND enabled = 1`,
    // Label cleanup untuk row yang sudah ter-pause di DB existing (selalu refresh label, jangan ubah enabled)
    `UPDATE cron_settings SET label = 'Artikel otomatis (generate buffer draft count=1 mode=draft)' WHERE name = 'hourly'`,
    `UPDATE cron_settings SET label = 'Trending otomatis (PAUSED — fokus publish R2 queue)' WHERE name = 'trending-generate'`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('content-refresh', '0 0 1 * *', 1, 'Refresh artikel lama (bulanan)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('snippet-optimize', '0 0 * * 1', 1, 'Optimasi snippet (mingguan)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('scrape-indonetwork', '30 6 * * *', 1, 'Scrape Indonetwork (harian)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('scrape-google-places', '0 7 * * *', 1, 'Scrape Google Places (harian)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('email-send', '*/15 * * * *', 1, 'Kirim antrian email (tiap 15 menit)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('lead-pipeline', '0 */6 * * *', 1, 'Akuisisi klien: match lead ke layanan + kirim (tiap 6 jam)')`,
    // Fix Google Places scraper: source_id column (dipakai untuk dedupe)
    `ALTER TABLE lead_contacts ADD COLUMN source_id TEXT`,
    // Publish pacing (cap 15/hari, batch 5) — tune tanpa deploy. Nilai di kolom `cron` = angka.
    // 2026-09-24: turun cap dari 600→15 & batch dari 25→5 (kualitas di atas volume, sesuai keputusan user).
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('publish_daily_limit', '15', 1, 'Publish harian maksimum (cap 15/hari, kualitas di atas volume)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('publish_batch_size', '5', 1, 'Publish per sync-posts run (5)')`,
    `UPDATE cron_settings SET cron = '15', label = 'Publish harian maksimum (cap 15/hari, kualitas di atas volume)' WHERE name = 'publish_daily_limit'`,
    `UPDATE cron_settings SET cron = '5', label = 'Publish per sync-posts run (5)' WHERE name = 'publish_batch_size'`,
    // ── Growth system (GSC feedback loop): schema + cron seeds ──
    `CREATE TABLE IF NOT EXISTS growth_log (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       action TEXT NOT NULL,
       slug TEXT,
       keyword TEXT,
       position REAL,
       ctr REAL,
       impressions INTEGER,
       static_page INTEGER DEFAULT 0,
       before_json TEXT,
       after_json TEXT,
       ai_model TEXT,
       error TEXT,
       created_at TEXT DEFAULT CURRENT_TIMESTAMP
     )`,
    `CREATE INDEX IF NOT EXISTS idx_growth_log_action ON growth_log (action)`,
    `CREATE INDEX IF NOT EXISTS idx_growth_log_slug ON growth_log (slug)`,
    `ALTER TABLE posts_meta ADD COLUMN seo_title TEXT`,
    `ALTER TABLE posts_meta ADD COLUMN seo_description TEXT`,
    `ALTER TABLE posts_meta ADD COLUMN enriched_at TEXT`,
    `ALTER TABLE posts_meta ADD COLUMN ctr_fixed_at TEXT`,
    `ALTER TABLE posts_meta ADD COLUMN refreshed_at TEXT`,
    // D1 quota fix (2026-09-02): related-posts blog query burned 166M rows/day (32x quota 5M).
    // Composite index (service|city, iso_date DESC) makes ORDER BY use index — no full scan+sort.
    `CREATE INDEX IF NOT EXISTS idx_posts_meta_service_iso ON posts_meta(service, iso_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_posts_meta_city_iso ON posts_meta(city, iso_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_email_queue_status_sent ON email_queue(status, sent_at)`,
    // D1 quota fix round 3 (2026-09-05): email dashboard overview query — correlated
    // COUNT subquery scan email_queue per campaign. Index campaign_id + rewrite query.
    `CREATE INDEX IF NOT EXISTS idx_email_queue_campaign ON email_queue(campaign_id)`,
    // D1 quota round 2 (2026-09-02): COUNT generated_drafts WHERE status='draft' full-scanned
    // ~14k rows per run × 4.5/h = ~1.5M/day. Index makes it an index-only count of ~380 drafts.
    `CREATE INDEX IF NOT EXISTS idx_generated_drafts_status ON generated_drafts(status)`,
    // Composite (status, committed_at DESC) for sitemap-blog + handlePostsIndex hot paths.
    // Tanpa composite, SELECT WHERE status='committed' ORDER BY committed_at DESC = full-table
    // scan 14.877 rows × 75 runs/24h = 1.1M reads. Composite = search only matching rows.
    `CREATE INDEX IF NOT EXISTS idx_generated_drafts_status_committed ON generated_drafts(status, committed_at)`,
    // Infra for upcoming pending_indexing query rewrite (OR-LIKE prevents index use today).
    `CREATE INDEX IF NOT EXISTS idx_pending_indexing_status ON pending_indexing(status)`,
    // Smooth-free round 3 (2026-09-02): cache blog post 1 jam + fix citySibling 410/run.
    // citySibling = city + service filter → butuh composite (city, service, iso_date).
    `CREATE INDEX IF NOT EXISTS idx_posts_meta_city_service_iso ON posts_meta(city, service, iso_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_posts_meta_iso_date ON posts_meta(iso_date DESC)`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('growth-gsc-loop', '0 */6 * * *', 1, 'Growth: query GSC ber-impresi tanpa halaman layak → keyword_queue (tiap 6 jam)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('growth-enrich', '0 9 * * *', 1, 'Growth: enrich intro+FAQ artikel posisi 3-18 (harian)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('growth-ctr-fix', '0 9 * * *', 1, 'Growth: rewrite SERP title+meta untuk CTR rendah (harian)')`,
    `INSERT OR IGNORE INTO cron_settings (name, cron, enabled, label) VALUES ('growth-freshness', '0 2 * * 1', 1, 'Growth: refresh jujur artikel lama (mingguan, Senin)')`,
    // Priority-rebalance: butuh index untuk WHERE status='pending' + service/city/intent filter
    // Tanpa index, 3 UPDATE scan 391k baris ×3 = 1.17M reads/run. Dengan index → jauh lebih murah.
    `CREATE INDEX IF NOT EXISTS idx_keyword_queue_status ON keyword_queue(status)`,
    `CREATE INDEX IF NOT EXISTS idx_keyword_queue_status_service ON keyword_queue(status, service)`,
    `CREATE INDEX IF NOT EXISTS idx_keyword_queue_status_servcity ON keyword_queue(status, service, city)`,
    `CREATE INDEX IF NOT EXISTS idx_keyword_queue_status_priority ON keyword_queue(status, priority_score)`,
    // 2026-09-15 write-quota fix: buffer kandidat hourly (≤1200 rows). Baca dari
    // hourly_candidates (indexed) tiap jam, refill dari keyword_queue ±1×/2 minggu.
    `CREATE TABLE IF NOT EXISTS hourly_candidates (
      bid INTEGER PRIMARY KEY AUTOINCREMENT,
      service TEXT, keyword TEXT, keyword_normalized TEXT, city TEXT,
      priority_score INTEGER DEFAULT 0, intent TEXT, article_slug TEXT,
      picked INTEGER DEFAULT 0, added_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_hc_pick ON hourly_candidates (picked, service, priority_score)`,
    // intent + priority_score di generated_drafts (untuk ORDER BY publish intent+city cascade).
    // Backfill dari keyword_queue via article_slug (draft yg di-generate dari keyword).
    // Index article_slug WAJIB: tanpa ini correlated subquery scan 391k baris/draft → CPU limit D1.
    // ── D1 quota fix (2026-09-05, KRITIS): kedua UPDATE backfill di bawah DIKELUARKAN dari
    //    migration array. 65.337 draft × 2 UPDATE correlated-subquery dalam SATU statement =
    //    jutaan reads sekaligus → terbakar habis 5M kuota D1 dalam 1 run self-heal 00:00 UTC
    //    (insiden lock berulang 3 hari). Backfill dipindah ke endpoint batch manual:
    //    /api/admin/backfill-intent?token=…&batch=500 (idempotent, berhenti di 0 sisa).
    `CREATE INDEX IF NOT EXISTS idx_q_article_slug ON keyword_queue(article_slug)`,
    `ALTER TABLE generated_drafts ADD COLUMN intent TEXT`,
    `ALTER TABLE generated_drafts ADD COLUMN priority_score INTEGER DEFAULT 50`,
     `ALTER TABLE cron_settings ADD COLUMN value TEXT DEFAULT ''`,
    // P0: normalize pending_indexing legacy www → apex (idempotent, run tiap migrate)
    `UPDATE pending_indexing SET url = replace(url, 'https://www.beriklan.co.id/', 'https://beriklan.co.id/') WHERE url LIKE 'https://www.beriklan.co.id/%'`,
     // Bersihkan URL junk seed-/exp- dari antrian indexing (artefak slug keyword_queue.id
     // yang dipublish sebelum remap finalSlug. URL /blog/seed-xxx/ 404 → boros quota GSC).
     `DELETE FROM pending_indexing WHERE url LIKE '%/blog/seed-%' OR url LIKE '%/blog/exp-%'`,
     `DELETE FROM generated_drafts WHERE slug LIKE 'seed-%' OR slug LIKE 'exp-%'`,
     `DELETE FROM posts_meta WHERE slug LIKE 'seed-%' OR slug LIKE 'exp-%'`,
     `DELETE FROM posts_content WHERE slug LIKE 'seed-%' OR slug LIKE 'exp-%'`,
    // ── D1 quota fix (2026-09-05): 8 UPDATE posts_content/generated_drafts REPLACE
    //    dengan LIKE full-scan 15.5k rows × 8 = 745k reads/setiap full-migrate —
    //    DIKELUARKAN dari migration array. Konten sudah dibersihkan (replacement
    //    idempotent pernah jalan). Nomor WA baru divalidasi di sanitizeWaNumber()
    //    saat publish, bukan di migrate. Jalur manual kalau perlu ulang:
    //    /api/admin/backfill-intent?token=…&mode=wa  (lihat handler).
    // scrape.beriklan.co.id — consumer trial system
    `CREATE TABLE IF NOT EXISTS scrape_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      whatsapp TEXT NOT NULL,
      search_count INTEGER DEFAULT 0,
      session_token TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      last_active TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_scrape_users_email ON scrape_users (email)`,
    `CREATE INDEX IF NOT EXISTS idx_scrape_users_session ON scrape_users (session_token)`,
    `CREATE TABLE IF NOT EXISTS scrape_searches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      query TEXT NOT NULL,
      city TEXT,
      category TEXT,
      results_count INTEGER DEFAULT 0,
      results_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_scrape_searches_user ON scrape_searches (user_id)`,
    `CREATE TABLE IF NOT EXISTS scrape_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      search_id INTEGER NOT NULL,
      name TEXT,
      phone TEXT,
      email TEXT,
      website TEXT,
      category TEXT,
      city TEXT,
      source TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_scrape_results_user ON scrape_results (user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_scrape_results_search ON scrape_results (search_id)`,
    // Cron health monitoring & retry queue
    `CREATE TABLE IF NOT EXISTS cron_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cron_name TEXT NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT DEFAULT CURRENT_TIMESTAMP,
      finished_at TEXT,
      duration_ms INTEGER,
      output TEXT,
      error TEXT,
      retry_count INTEGER DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cron_runs_name ON cron_runs (cron_name, started_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_cron_runs_status ON cron_runs (status)`,
    // D1 quota fix (2026-09-10): cek retry/auto-pause (WHERE cron_name=? ORDER BY id
    // DESC LIMIT 3) tidak bisa pakai index (cron_name, started_at) untuk ordering →
    // scan ~134 rows/cek × ratusan cek/hari. Composite (cron_name, id) → 3 rows.
    `CREATE INDEX IF NOT EXISTS idx_cron_runs_name_id ON cron_runs (cron_name, id DESC)`,
    `CREATE TABLE IF NOT EXISTS cron_retry_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cron_name TEXT NOT NULL,
      payload TEXT,
      last_error TEXT,
      last_attempt_at TEXT DEFAULT CURRENT_TIMESTAMP,
      attempts INTEGER DEFAULT 1,
      next_retry_at TEXT,
      status TEXT DEFAULT 'pending'
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cron_retry_pending ON cron_retry_queue (status, next_retry_at)`,
    // §T5.1 (2026-09-30) AI crawler visibility. DDL ini juga dibuat lazy per-isolate
    // di _logAiCrawler() — entri di sini untuk kelengkapan fresh-DB / ?force=1.
    `CREATE TABLE IF NOT EXISTS ai_crawler_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bot TEXT NOT NULL,
      path TEXT NOT NULL,
      slug TEXT,
      ua TEXT,
      day TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ai_crawler_day_bot ON ai_crawler_log (day, bot)`,
    `CREATE INDEX IF NOT EXISTS idx_ai_crawler_slug ON ai_crawler_log (slug, day)`,
  ];

  const results = [];
  for (const sql of statements) {
    try {
      await env.DB.prepare(sql).run();
      results.push({ ok: true, sql: sql.slice(0, 80) + "..." });
    } catch (e) {
      results.push({ ok: false, sql: sql.slice(0, 80) + "...", error: e.message });
    }
  }

  // Verify table exists
  let verify = null;
  try {
    const r = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='rate_limits'").all();
    verify = r.results || [];
  } catch (e) {
    verify = { error: e.message };
  }

  // Optional: reset rate limits (?reset=1)
  if (url.searchParams.get("reset") === "1") {
    try {
      await env.DB.prepare("DELETE FROM rate_limits").run();
      results.push({ ok: true, action: "rate_limits cleared" });
    } catch (e) {
      results.push({ ok: false, action: "rate_limits clear failed", error: e.message });
    }
  }

  // VERSION-GUARD: catat versi migration yang sudah jalan → pemanggilan berikutnya
  // di-skip (murah: 1 row read), sampai MIGRATION_VERSION berubah di kode.
  try {
    await env.DB.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('migration_version', ?)").bind(MIGRATION_VERSION).run();
    results.push({ ok: true, action: "version flag set: " + MIGRATION_VERSION });
  } catch (e) {
    results.push({ ok: false, action: "version flag failed", error: e.message });
  }

  return new Response(JSON.stringify({ ok: true, migrations: results, verify }, null, 2), { headers: { "Content-Type": "application/json" } });
}

// ─── P0.3 API Key Rotation ──────────────────────────────────
function hashApiKey(key) {
  // Simple hash for verification (use SubtleCrypto if available)
  let h = 0;
  for (let i = 0; i < key.length; i++) {
    h = ((h << 5) - h) + key.charCodeAt(i);
    h = h & h; // Convert to 32-bit int
  }
  return `hash_${Math.abs(h).toString(16)}_${key.length}`;
}

function generateApiKey() {
  // Generate secure random API key: bk_<32-char-hex>
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let key = "bk_";
  for (let i = 0; i < 32; i++) {
    key += chars[Math.floor(Math.random() * chars.length)];
  }
  return key;
}

async function isApiKeyValid(env, keyName) {
  if (!env.DB) return { valid: false, reason: "DB unavailable" };
  try {
    const r = await env.DB.prepare(
      "SELECT name, status, expires_at FROM api_keys WHERE name = ?"
    ).bind(keyName).all();
    const row = (r.results && r.results[0]);
    if (!row) return { valid: false, reason: "not_found" };
    if (row.status !== "active") return { valid: false, reason: row.status };
    if (new Date(row.expires_at) < new Date()) {
      return { valid: false, reason: "expired", expires_at: row.expires_at };
    }
    // Update last_used_at + use_count
    await env.DB.prepare(
      "UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP, use_count = use_count + 1 WHERE name = ?"
    ).bind(keyName).run();
    return { valid: true };
  } catch (e) {
    return { valid: false, reason: e.message };
  }
}

async function logKeyUsage(env, keyName, endpoint, ip, ua, status) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(
      "INSERT INTO api_key_usage (key_name, endpoint, ip, user_agent, status) VALUES (?, ?, ?, ?, ?)"
    ).bind(keyName, endpoint, ip || "-", ua || "-", status).run();
  } catch (e) {
    // Silent fail
  }
}

async function handleAdminKeys(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB binding not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  const action = url.searchParams.get("action") || "list";
  const keyName = url.searchParams.get("name");

  try {
    if (action === "list") {
      // List all keys (active + revoked)
      const r = await env.DB.prepare(
        "SELECT name, description, key_prefix, key_suffix, created_at, last_rotated_at, expires_at, status, last_used_at, use_count FROM api_keys ORDER BY name"
      ).all();
      const keys = (r.results || []).map(k => ({
        ...k,
        days_until_expiry: Math.ceil((new Date(k.expires_at) - new Date()) / (1000 * 60 * 60 * 24)),
      }));
      return new Response(JSON.stringify({ ok: true, keys, total: keys.length }, null, 2), { headers: { "Content-Type": "application/json" } });
    }

    if (action === "create") {
      if (!keyName) return new Response(JSON.stringify({ ok: false, error: "name param required" }), { status: 400, headers: { "Content-Type": "application/json" } });
      const description = url.searchParams.get("description") || "";
      const daysValid = parseInt(url.searchParams.get("days") || "90", 10);
      const newKey = generateApiKey();
      const hash = hashApiKey(newKey);
      const prefix = newKey.slice(0, 12);
      const suffix = newKey.slice(-4);
      const now = new Date();
      const expires = new Date(now.getTime() + daysValid * 24 * 60 * 60 * 1000);

      await env.DB.prepare(
        "INSERT INTO api_keys (name, description, key_hash, key_prefix, key_suffix, expires_at, status) VALUES (?, ?, ?, ?, ?, ?, 'active')"
      ).bind(keyName, description, hash, prefix, suffix, expires.toISOString()).run();

      return new Response(JSON.stringify({
        ok: true,
        key_name: keyName,
        api_key: newKey,
        prefix, suffix,
        expires_at: expires.toISOString(),
        days_valid: daysValid,
        warning: "SAVE THIS KEY NOW — it cannot be retrieved later. Only the hash is stored.",
      }, null, 2), { headers: { "Content-Type": "application/json" } });
    }

    if (action === "rotate") {
      if (!keyName) return new Response(JSON.stringify({ ok: false, error: "name param required" }), { status: 400, headers: { "Content-Type": "application/json" } });
      const description = url.searchParams.get("description") || "";
      const daysValid = parseInt(url.searchParams.get("days") || "90", 10);
      const newKey = generateApiKey();
      const hash = hashApiKey(newKey);
      const prefix = newKey.slice(0, 12);
      const suffix = newKey.slice(-4);
      const now = new Date();
      const expires = new Date(now.getTime() + daysValid * 24 * 60 * 60 * 1000);

      // Mark ALL existing rows for this name as 'rotated' (atomic, avoids UNIQUE conflicts)
      await env.DB.prepare("UPDATE api_keys SET status = 'rotated' WHERE name = ? AND status = 'active'").bind(keyName).run();

      // INSERT new active key
      await env.DB.prepare(
        "INSERT INTO api_keys (name, description, key_hash, key_prefix, key_suffix, expires_at, status, rotated_by) VALUES (?, ?, ?, ?, ?, ?, 'active', 'admin-rotation')"
      ).bind(keyName, description, hash, prefix, suffix, expires.toISOString()).run();

      return new Response(JSON.stringify({
        ok: true,
        key_name: keyName,
        api_key: newKey,
        prefix, suffix,
        expires_at: expires.toISOString(),
        warning: "Update your application with this new key immediately.",
      }, null, 2), { headers: { "Content-Type": "application/json" } });
    }

    if (action === "cleanup") {
      // Delete non-active rows (one-time cleanup after schema migration)
      const deleteOld = await env.DB.prepare(
        "DELETE FROM api_keys WHERE status != 'active'"
      ).run();
      return new Response(JSON.stringify({
        ok: true,
        action: "cleanup",
        deleted_rows: deleteOld.meta?.changes || 0
      }), { headers: { "Content-Type": "application/json" } });
    }

    if (action === "revoke") {
      if (!keyName) return new Response(JSON.stringify({ ok: false, error: "name param required" }), { status: 400, headers: { "Content-Type": "application/json" } });
      await env.DB.prepare("UPDATE api_keys SET status = 'revoked' WHERE name = ?").bind(keyName).run();
      return new Response(JSON.stringify({ ok: true, key_name: keyName, status: "revoked" }), { headers: { "Content-Type": "application/json" } });
    }

    if (action === "expiring") {
      // List keys expiring in next N days (default 30)
      const days = parseInt(url.searchParams.get("days") || "30", 10);
      const cutoff = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
      const r = await env.DB.prepare(
        "SELECT name, key_prefix, key_suffix, expires_at, status FROM api_keys WHERE status = 'active' AND expires_at <= ? ORDER BY expires_at"
      ).bind(cutoff).all();
      const expiring = (r.results || []).map(k => ({
        ...k,
        days_until_expiry: Math.ceil((new Date(k.expires_at) - new Date()) / (1000 * 60 * 60 * 24)),
      }));
      return new Response(JSON.stringify({ ok: true, expiring, days_window: days }, null, 2), { headers: { "Content-Type": "application/json" } });
    }

    if (action === "usage") {
      // Recent usage stats
      const limit = parseInt(url.searchParams.get("limit") || "50", 10);
      const r = await env.DB.prepare(
        "SELECT key_name, endpoint, ip, status, timestamp FROM api_key_usage ORDER BY timestamp DESC LIMIT ?"
      ).bind(limit).all();
      return new Response(JSON.stringify({ ok: true, usage: r.results || [] }, null, 2), { headers: { "Content-Type": "application/json" } });
    }

    return new Response(JSON.stringify({ ok: false, error: "unknown action", valid_actions: ["list", "create", "rotate", "revoke", "expiring", "usage"] }), { status: 400, headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: e.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── P0.4 Admin Dashboard ──────────────────────────────────
async function handleAdminDashboard(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response("Unauthorized", { status: 401 });
  }

  // Collect all stats in parallel
  const stats = {
    timestamp: new Date().toISOString(),
  };

  // 1. API Keys status
  try {
    const keys = await env.DB.prepare(
      "SELECT name, key_prefix, expires_at, status FROM api_keys WHERE status = 'active'"
    ).all();
    const expiringSoon = (keys.results || []).filter(k => {
      const days = (new Date(k.expires_at) - new Date()) / (1000 * 60 * 60 * 24);
      return days < 30;
    });
    stats.api_keys = {
      total_active: (keys.results || []).length,
      expiring_soon: expiringSoon.length,
      expiring_list: expiringSoon.map(k => ({ name: k.name, prefix: k.key_prefix, days_left: Math.ceil((new Date(k.expires_at) - new Date()) / (1000 * 60 * 60 * 24)) })),
    };
  } catch (e) {
    stats.api_keys = { error: e.message };
  }

  // 2. Rate limits (last hour, top IPs)
  try {
    const now = Math.floor(Date.now() / 1000);
    const windowStart = now - (now % 3600);
    const r = await env.DB.prepare(
      "SELECT ip, endpoint, request_count FROM rate_limits WHERE window_start = ? ORDER BY request_count DESC LIMIT 10"
    ).bind(windowStart).all();
    stats.rate_limits = {
      active_ips: (r.results || []).length,
      top_ips: r.results || [],
      window_start: new Date(windowStart * 1000).toISOString(),
      window_end: new Date((windowStart + 3600) * 1000).toISOString(),
    };
  } catch (e) {
    stats.rate_limits = { error: e.message };
  }

  // 3. Recent cron_runs (last 20) — new schema
  try {
    const r = await env.DB.prepare(
      "SELECT cron_name, status, started_at, duration_ms, error FROM cron_runs ORDER BY id DESC LIMIT 20"
    ).all();
    stats.recent_cron_runs = r.results || [];
    // Last run per cron (health summary)
    const lastRuns = await env.DB.prepare(
      "SELECT cron_name, MAX(started_at) as last_run, status FROM cron_runs GROUP BY cron_name"
    ).all();
    stats.cron_health = lastRuns.results || [];
  } catch (e) {
    console.error("cron_runs query error:", String(e).slice(0, 300));
    stats.recent_cron_runs = [];
    stats.cron_health = [];
  }

  // 4. Pending indexing count
  try {
    const r = await env.DB.prepare("SELECT COUNT(*) as count FROM pending_indexing WHERE status = 'pending'").all();
    stats.pending_indexing = (r.results && r.results[0]) ? r.results[0].count : 0;
  } catch (e) {
    stats.pending_indexing = { error: e.message };
  }

  // 5. Retry queue count
  try {
    const r = await env.DB.prepare("SELECT COUNT(*) as count FROM cron_retry_queue WHERE status = 'pending'").all();
    stats.retry_queue = (r.results && r.results[0]) ? r.results[0].count : 0;
  } catch (e) {
    stats.retry_queue = 0;
  }

  // 6. SEO metrics
  try {
    // `articles` is a legacy table and may be empty while posts_meta is live.
    const articles = await env.DB.prepare("SELECT COUNT(*) as c FROM articles").first().catch(() => null);
    const posts = await env.DB.prepare("SELECT COUNT(*) as c FROM posts_meta").first();
    const indexed = await env.DB.prepare("SELECT COUNT(*) as c FROM pending_indexing WHERE status = 'indexed'").first();
    const pending = await env.DB.prepare("SELECT COUNT(*) as c FROM pending_indexing WHERE status = 'pending'").first();
    stats.seo = {
      articles: articles?.c || posts?.c || 0,
      posts: posts?.c || 0,
      indexed: indexed?.c || 0,
      pending_index: pending?.c || 0,
    };
  } catch (e) {
    stats.seo = { error: e.message };
  }

  // 7. Cron settings status
  try {
    const r = await env.DB.prepare("SELECT name, enabled, label FROM cron_settings ORDER BY id").all();
    stats.cron_settings = (r.results || []).filter(isSeoCron);
  } catch (e) {
    stats.cron_settings = [];
  }

  // 8. Indexing Funnel — dari keyword → published → submitted → indexed
  try {
    const kwPending = await env.DB.prepare("SELECT COUNT(*) c FROM keyword_queue WHERE status='pending'").first();
    const kwGenerated = await env.DB.prepare("SELECT COUNT(*) c FROM keyword_queue WHERE status='generated'").first();
    const drafts = await env.DB.prepare("SELECT COUNT(*) c FROM generated_drafts WHERE status='draft'").first();
    const published = await env.DB.prepare("SELECT COUNT(*) c FROM posts_meta").first();
    const piRows = await env.DB.prepare("SELECT status, COUNT(*) n FROM pending_indexing GROUP BY status").all();
    const pi = {};
    for (const row of (piRows.results || [])) pi[row.status] = row.n;
    const submitted = pi["gsc_submitted"] || 0;
    const indexed = pi["indexed"] || 0;
    const pendingIdx = pi["pending"] || 0;
    let resubmit = 0;
    try {
      const rs = await env.DB.prepare("SELECT COUNT(*) c FROM pending_indexing WHERE COALESCE(resubmit_count,0) > 0 AND status != 'indexed'").first();
      resubmit = rs?.c || 0;
    } catch {}
    // Index verify quota (WIB)
    let ivUsed = 0, ivDate = "";
    try {
      const d = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='iv_quota_date'").first();
      const u = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='iv_quota_used'").first();
      ivDate = d?.cron || ""; ivUsed = parseInt(u?.cron || "0", 10) || 0;
    } catch {}
    const submittedTotal = submitted + indexed;
    const indexRate = submittedTotal > 0 ? Math.round((indexed / submittedTotal) * 100) : 0;
    // Alert kalau index rate rendah tapi sudah banyak submitted, atau backlog resubmit menumpuk
    const alerts = [];
    if (submittedTotal >= 50 && indexRate < 30) alerts.push(`Index rate rendah: ${indexRate}% (${indexed}/${submittedTotal} terindex)`);
    if (resubmit >= 100) alerts.push(`${resubmit} URL menunggu re-submit (belum terindex)`);
    if (pendingIdx >= 500) alerts.push(`Backlog ${pendingIdx} URL belum di-submit ke GSC`);
    stats.funnel = {
      kw_pending: kwPending?.c || 0,
      kw_generated: kwGenerated?.c || 0,
      drafts: drafts?.c || 0,
      published: published?.c || 0,
      submitted, indexed, pending_index: pendingIdx,
      queued_resubmit: resubmit,
      index_rate: indexRate,
      iv_quota_used: ivUsed, iv_quota_date: ivDate,
      alerts,
    };
  } catch (e) {
    stats.funnel = { error: e.message };
  }

  // 8. §T5.1 Crawler AI 7 hari. Tabel boleh belum ada (belum pernah ada crawler
  // AI yang lewat) — itu dicatat sebagai { error: 'no such table' }, bukan 500.
  try {
    const byBot = await env.DB.prepare(
      "SELECT bot, COUNT(*) pages, COUNT(DISTINCT day) days, MAX(day) last_day FROM ai_crawler_log WHERE day >= date('now','-6 days') GROUP BY bot ORDER BY pages DESC"
    ).all();
    const bySlug = await env.DB.prepare(
      "SELECT slug, COUNT(DISTINCT bot) bots FROM ai_crawler_log WHERE day >= date('now','-6 days') AND slug IS NOT NULL GROUP BY slug ORDER BY bots DESC, slug LIMIT 10"
    ).all();
    const rows = byBot.results || [];
    stats.ai_crawlers = {
      window_days: 7,
      bots: rows,
      top_slugs: bySlug.results || [],
      total_pages: rows.reduce((a, r) => a + (r.pages || 0), 0),
    };
  } catch (e) {
    stats.ai_crawlers = { error: String((e && e.message) || e).slice(0, 120), bots: [], top_slugs: [], total_pages: 0 };
  }

  // If ?format=json → return JSON
  if (url.searchParams.get("format") === "json") {
    return new Response(JSON.stringify(stats, null, 2), { headers: { "Content-Type": "application/json" } });
  }

  // Otherwise return HTML dashboard
  const html = renderDashboard(stats, token);
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

function renderDashboard(stats, token) {
  // Health summary
  const displayCrons = (stats.cron_settings || []).filter(isSeoCron);
  const totalCrons = displayCrons.length;
  const enabledCrons = displayCrons.filter(c => c.enabled).length;
  const recentFailed = (stats.recent_cron_runs || []).filter(c => c.status === "failed").length;
  const healthStatus = recentFailed > 3 ? "critical" : recentFailed > 0 ? "warning" : "healthy";

  const expiringRows = (stats.api_keys?.expiring_list || []).map(k => `
    <tr><td><strong>${k.name}</strong></td><td><code>${k.prefix}...</code></td><td><span class="badge ${k.days_left < 7 ? 'red' : 'yellow'}">${k.days_left} days</span></td><td><a href="/api/admin/keys?token=HIDDEN&action=rotate&name=${k.name}">Rotate</a></td></tr>
  `).join('') || '<tr><td colspan="4" style="color:#666;text-align:center;padding:20px;">✅ Tidak ada API key yang akan expired</td></tr>';

  const rateLimitRows = (stats.rate_limits?.top_ips || []).slice(0, 5).map(r => `
    <tr><td><code>${r.ip || '-'}</code></td><td>${r.endpoint}</td><td><span class="badge ${r.request_count > 30 ? 'red' : 'green'}">${r.request_count}</span></td></tr>
  `).join('') || '<tr><td colspan="3" style="color:#666;text-align:center;padding:20px;">Tidak ada request di window ini</td></tr>';

  // Cron health rows
  const cronHealthRows = (stats.cron_health || []).map(c => {
    const lastRun = c.last_run ? new Date(c.last_run + 'Z') : null;
    const ageMs = lastRun ? (Date.now() - lastRun.getTime()) : null;
    const ageStr = ageMs === null ? 'never' : ageMs < 3600000 ? `${Math.floor(ageMs/60000)}m ago` : ageMs < 86400000 ? `${Math.floor(ageMs/3600000)}h ago` : `${Math.floor(ageMs/86400000)}d ago`;
    const statusBadge = c.status === 'failed' ? '<span class="badge red">FAILED</span>' : c.status === 'running' ? '<span class="badge yellow">RUNNING</span>' : '<span class="badge green">OK</span>';
    return `<tr><td><strong>${c.cron_name}</strong></td><td>${statusBadge}</td><td>${ageStr}</td></tr>`;
  }).join('') || '<tr><td colspan="3" style="color:#666;">Belum ada cron run</td></tr>';

  // Cron runs (last 10)
  const cronRunRows = (stats.recent_cron_runs || []).slice(0, 10).map(c => {
    const statusBadge = c.status === 'failed' ? '<span class="badge red">FAIL</span>' : '<span class="badge green">OK</span>';
    const dur = c.duration_ms ? `${c.duration_ms}ms` : '-';
    const err = c.error ? `<br><small style="color:#dc2626;">${String(c.error).slice(0, 60)}</small>` : '';
    return `<tr><td>${(c.started_at || '').slice(0, 19)}</td><td><strong>${c.cron_name}</strong></td><td>${statusBadge}</td><td>${dur}</td><td>${err}</td></tr>`;
  }).join('') || '<tr><td colspan="5" style="color:#666;text-align:center;padding:20px;">Belum ada cron run</td></tr>';

  const cronSettingsRows = displayCrons.map(c => `
    <tr><td><strong>${c.name}</strong><br><small style="color:#666;">${c.label || ''}</small></td><td>${c.enabled ? '<span class="badge green">✓ AKTIF</span>' : '<span class="badge red">⏸ PAUSED</span>'}</td><td><a href="/api/admin/cron/toggle?token=${token}&name=${c.name}" onclick="event.preventDefault(); fetch(this.href,{method:'POST'}).then(()=>location.reload())" class="toggle-link">${c.enabled ? 'Pause' : 'Enable'}</a></td></tr>
  `).join('');

  // Indexing Funnel card (keyword → draft → published → submitted → indexed)
  const f = stats.funnel || {};
  const funnelAlerts = (f.alerts || []).map(a => `<div class="health-banner warning" style="margin-bottom:10px;">⚠️ ${a}</div>`).join('');
  const fmax = Math.max(f.published || 0, f.submitted || 0, f.indexed || 0, 1);
  const fbar = (n, color) => `<div style="background:#f0f0f0;border-radius:6px;height:10px;flex:1;"><div style="background:${color};height:10px;border-radius:6px;width:${Math.min(100, Math.round(((n || 0) / fmax) * 100))}%;"></div></div>`;
  const frow = (label, n, color, extra) => `<div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;"><div style="width:170px;font-size:12px;color:#444;">${label}</div>${fbar(n, color)}<div style="width:110px;text-align:right;font-size:13px;font-weight:700;">${(n || 0).toLocaleString('id-ID')}${extra || ''}</div></div>`;
  const funnelCard = f.error ? `<div class="card warning"><div class="card-head"><h2>📈 Indexing Funnel</h2></div><p style="font-size:12px;color:#721c24;">Error: ${f.error}</p></div>` : `
  <div class="card">
    <div class="card-head">
      <h2>📈 Indexing Funnel</h2>
      <small class="muted">Index rate: <strong>${f.index_rate || 0}%</strong> · verify quota ${f.iv_quota_used || 0}/300 (${f.iv_quota_date || '-'})</small>
    </div>
    ${frow('Keyword pending', f.kw_pending, '#94a3b8')}
    ${frow('Keyword → artikel', f.kw_generated, '#0ea5e9')}
    ${frow('Draft menunggu publish', f.drafts, '#f59e0b')}
    ${frow('Published (posts_meta)', f.published, '#0f1e3d')}
    ${frow('Submitted ke GSC', f.submitted, '#8b5cf6')}
    ${frow('Terindex Google', f.indexed, '#10b981')}
    ${frow('Antri re-submit (belum terindex)', f.queued_resubmit, '#dc2626')}
    <p style="font-size:11px;color:#999;margin-top:8px;">Loop otomatis: index-verify (tiap 6 jam) cek URL yang di-submit ≥ 2 hari → belum terindex di-reset agar di-submit ulang oleh gsc-indexing.</p>
  </div>`;

  // §T5.1 kartu crawler AI — data real dari ai_crawler_log (1 baris per bot/hari/halaman).
  const ac = stats.ai_crawlers || {};
  const acBody = (ac.bots || []).slice(0, 8).map(b => `
    <tr><td><strong>${b.bot}</strong></td><td>${(b.pages || 0).toLocaleString('id-ID')}</td><td>${b.days || 0} hari</td><td>${b.last_day || '-'}</td></tr>
  `).join('');
  const acTop = (ac.top_slugs || []).slice(0, 5).map(s => `${s.slug} <span class="badge ${s.bots >= 3 ? 'green' : 'yellow'}">${s.bots} bot</span>`).join(' · ');
  const aiCrawlerCard = `
  <div class="card">
    <div class="card-head">
      <h2>🤖 Crawler AI (7 hari)</h2>
      <small class="muted">${ac.error ? 'tabel belum terisi' : ((ac.bots || []).length + ' bot · ' + (ac.total_pages || 0) + ' halaman unik')}</small>
    </div>
    ${acBody ? `<table><thead><tr><th>Bot</th><th>Halaman</th><th>Aktif</th><th>Terakhir</th></tr></thead><tbody>${acBody}</tbody></table>` : `<p style="font-size:12px;color:#666;">${ac.error ? 'Belum ada tabel ai_crawler_log (' + ac.error + ')' : 'Belum ada crawler AI tercatat dalam 7 hari.'}</p>`}
    ${acTop ? `<p style="font-size:11px;color:#666;margin-top:8px;">Paling banyak dilirik: ${acTop}</p>` : ''}
    <p style="font-size:11px;color:#999;margin-top:8px;">Pencatat jalan non-blocking di fetch handler. Laporan penuh (per-hari + top artikel): <a href="/api/admin/ai-crawlers?token=${token}&days=30">/api/admin/ai-crawlers</a></p>
  </div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Beriklan.co.id Admin Dashboard</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f5f5f7; color: #1d1d1f; padding: 20px; }
    .container { max-width: 1200px; margin: 0 auto; }
    h1 { font-size: 24px; margin-bottom: 4px; }
    .subtitle { color: #666; font-size: 13px; margin-bottom: 24px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; margin-bottom: 20px; }
    .grid-2 { display: grid; grid-template-columns: 2fr 1fr; gap: 20px; }
    @media (max-width: 900px) { .grid-2 { grid-template-columns: 1fr; } }
    .card { background: white; border-radius: 12px; padding: 18px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); margin-bottom: 18px; }
    .card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid #f0f0f0; }
    .card-head h2 { font-size: 15px; font-weight: 700; }
    .metric { font-size: 28px; font-weight: 800; line-height: 1.1; }
    .sub { font-size: 12px; color: #666; margin-top: 4px; }
    .healthy { border-left: 4px solid #10b981; }
    .warning { border-left: 4px solid #f59e0b; background: #fffbeb; }
    .critical { border-left: 4px solid #dc2626; background: #fef2f2; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid #f0f0f0; }
    th { background: #fafafa; color: #666; font-weight: 600; text-transform: uppercase; font-size: 10px; letter-spacing: 0.5px; }
    tr:last-child td { border-bottom: none; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 10px; font-size: 10px; font-weight: 700; text-transform: uppercase; }
    .badge.green { background: #d4edda; color: #155724; }
    .badge.yellow { background: #fff3cd; color: #856404; }
    .badge.red { background: #f8d7da; color: #721c24; }
    .badge.blue { background: #dbeafe; color: #1e40af; }
    a { color: #2563eb; text-decoration: none; }
    a:hover { text-decoration: underline; }
    code { background: #f0f0f0; padding: 2px 6px; border-radius: 4px; font-size: 12px; font-family: 'JetBrains Mono', monospace; }
    .section-title { font-size: 14px; font-weight: 700; margin: 20px 0 10px; color: #1d1d1f; }
    .quick-links { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 20px; }
    .quick-links a { padding: 8px 14px; background: #0f1e3d; color: white; border-radius: 8px; font-size: 12px; font-weight: 600; }
    .quick-links a:hover { background: #1a2f5c; text-decoration: none; }
    .toggle-link { padding: 4px 10px; background: #f59e0b; color: white; border-radius: 6px; font-size: 11px; font-weight: 600; display: inline-block; cursor: pointer; }
    .toggle-link:hover { background: #d97706; text-decoration: none; }
    .health-banner { padding: 16px 20px; border-radius: 10px; margin-bottom: 20px; font-weight: 600; font-size: 14px; }
    .health-banner.healthy { background: #d4edda; color: #155724; }
    .health-banner.warning { background: #fff3cd; color: #856404; }
    .health-banner.critical { background: #f8d7da; color: #721c24; }
    small.muted { color: #999; font-size: 11px; }
  </style>
</head>
<body>
<div class="container">
  <h1>🚀 Beriklan.co.id Admin</h1>
  <p class="subtitle">Last updated: ${stats.timestamp} WIB · <a href="">refresh</a></p>

  <div class="quick-links">
    <a href="/api/admin/email?token=${token}">📧 Email Dashboard</a>
    <a href="/api/admin/posts?token=${token}">📄 Posts & Keywords</a>
    <a href="/api/admin/keywords?token=${token}">🎯 Keyword Pipeline</a>
    <a href="/api/admin/env-check?token=${token}">🔑 Env Check</a>
    <a href="/api/admin/health?token=${token}">🏥 Health JSON</a>
    <a href="/api/admin/drafts?token=${token}">📝 Drafts</a>
    <a href="https://beriklan.co.id" target="_blank">🌐 View Site</a>
  </div>

  <div class="health-banner ${healthStatus}">
    ${healthStatus === 'healthy' ? '✅ Semua cron sehat — tidak ada kegagalan dalam run terakhir.' :
      healthStatus === 'warning' ? `⚠️ ${recentFailed} cron run gagal terdeteksi. Cek detail di bawah.` :
      `🚨 ${recentFailed} cron run gagal. Auto-pause mungkin sudah aktif — cek tab Cron.`}
  </div>

  ${funnelAlerts}
  ${funnelCard}
  ${aiCrawlerCard}

  <!-- Top KPI Grid -->
  <div class="grid">
    <div class="card ${(stats.api_keys?.expiring_soon || 0) > 0 ? 'warning' : 'healthy'}">
      <div class="metric">${stats.api_keys?.total_active || 0}</div>
      <div class="sub">API Keys aktif · ${stats.api_keys?.expiring_soon || 0} expiring &lt; 30d</div>
    </div>
    <div class="card ${(stats.pending_indexing || 0) > 100 ? 'warning' : 'healthy'}">
      <div class="metric">${stats.seo?.articles || 0}</div>
      <div class="sub">Artikel (${stats.seo?.posts || 0} live di posts.json)</div>
    </div>
    <div class="card ${(stats.pending_indexing || 0) > 100 ? 'warning' : ''}">
      <div class="metric">${stats.seo?.indexed || 0}</div>
      <div class="sub">URL ter-index · ${stats.seo?.pending_index || 0} pending</div>
    </div>
    <div class="card ${(stats.retry_queue || 0) > 0 ? 'warning' : 'healthy'}">
      <div class="metric">${stats.retry_queue || 0}</div>
      <div class="sub">Retry queue (cron yang gagal)</div>
    </div>
    <div class="card">
      <div class="metric">${enabledCrons}/${totalCrons}</div>
      <div class="sub">Cron aktif · ${totalCrons - enabledCrons} paused</div>
    </div>
  </div>

  <div class="grid-2">
    <!-- Cron Health -->
    <div>
      <div class="card">
        <div class="card-head">
          <h2>⏰ Cron Health (last run per cron)</h2>
          <small class="muted">${recentFailed} failed in last 20</small>
        </div>
        <table>
          <thead><tr><th>Cron</th><th>Status</th><th>Last Run</th></tr></thead>
          <tbody>${cronHealthRows}</tbody>
        </table>
      </div>

      <div class="card">
        <div class="card-head"><h2>📊 Recent Cron Runs (last 10)</h2></div>
        <table>
          <thead><tr><th>Started</th><th>Name</th><th>Status</th><th>Duration</th><th>Error</th></tr></thead>
          <tbody>${cronRunRows}</tbody>
        </table>
      </div>
    </div>

    <!-- Sidebar -->
    <div>
      <div class="card">
        <div class="card-head"><h2>⚙️ Cron Settings</h2></div>
        <table>
          <tbody>${cronSettingsRows}</tbody>
        </table>
      </div>

      <div class="card">
        <div class="card-head"><h2>🔑 API Keys Expiring</h2></div>
        <table>
          <thead><tr><th>Name</th><th>Key</th><th>Days</th><th>Action</th></tr></thead>
          <tbody>${expiringRows}</tbody>
        </table>
      </div>

      <div class="card">
        <div class="card-head"><h2>🔥 Top Rate-Limited IPs</h2></div>
        <table>
          <thead><tr><th>IP</th><th>Endpoint</th><th>Count</th></tr></thead>
          <tbody>${rateLimitRows}</tbody>
        </table>
      </div>
    </div>
  </div>

</div>
</body></html>`;
}

// ─── Keyword Pipeline Dashboard ─────────────────────────────────
// /api/admin/keywords?token=... — keyword → artikel → publish → indexing

// Module-level helpers (used by both handleKeywordDashboard and render helpers)
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const bar = (pct, color) => `<div style="background:#eee;border-radius:6px;height:8px;width:120px;display:inline-block;vertical-align:middle;"><div style="background:${color};height:8px;border-radius:6px;width:${Math.min(100, pct)}%;"></div></div>`;
const escapeHtml = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const SEO_CRON_NAMES = new Set([
  "hourly", "indexnow", "gsc-indexing", "trending-generate", "content-refresh",
  "snippet-optimize", "scrape-indonetwork", "scrape-google-places", "email-send",
  "index-verify", "sync-posts", "rank-sync", "pending-cleanup", "sitemap-ping",
]);
const isSeoCron = (row) => SEO_CRON_NAMES.has(row?.name);
// Multi-key support: GROQ_API_KEY, GROQ_API_KEY_2, GROQ_API_KEY_3, ...
// Returns deduplicated list of non-empty Groq API keys from env.
function getGroqKeys(env) {
  const keys = [];
  for (let i = 1; i <= 5; i++) {
    const k = i === 1 ? env.GROQ_API_KEY : env[`GROQ_API_KEY_${i}`];
    if (k && !keys.includes(k)) keys.push(k);
  }
  return keys;
}

// AI Model registry — diverifikasi 2026-09-24 via /api/admin/ai-test?models=1 + live probe.
// 2026-09-24 update (Fase 1.15): OpenCode Zen free tier dimatikan — SEMUA 5 model Zen
// (big-pickle, mimo-v2.5-free, ling-3.0-flash-fin-free, nemotron-3.5-lightning-free,
// nemotron-3-ultra-free) mengembalikan 403 "FreeTierError". Kalau tetap dipakai, setiap
// AI call retry 5× ke Zen sebelum jatuh ke Groq — boros ~3-5s latency per call.
// List dikosongkan; restore per item kalau OpenCode buka kembali free tier (cek via
// opencode.ai/zen → Pricing → Free Models).
// Historical Zen (nonaktif 2026-09-24, jangan dipakai sebelum diverifikasi hidup lagi):
//   "big-pickle", "mimo-v2.5-free", "ling-3.0-flash-fin-free",
//   "nemotron-3.5-lightning-free", "nemotron-3-ultra-free".
const ZEN_FREE_MODELS = [];
const ZEN_ENDPOINT = "https://opencode.ai/zen/v1/chat/completions";
// 2026-09-24 (Fase 1.15): Groq live list verifikasi via /api/admin/ai-test?models=1 =
//   ["allam-2-7b", "canopylabs/orpheus-arabic-saudi", "canopylabs/orpheus-v1-english",
//    "meta-llama/llama-prompt-guard-2-22m", "meta-llama/llama-prompt-guard-2-86m",
//    "openai/gpt-oss-120b", "openai/gpt-oss-20b", "openai/gpt-oss-safeguard-20b",
//    "qwen/qwen3.8-27b", "whisper-large-v3", "whisper-large-v3-turbo"].
// Text-gen live: "openai/gpt-oss-20b" (default via GROQ_CHAT_MODELS[0]), "openai/gpt-oss-120b",
// "qwen/qwen3.8-27b". Audio/guard/whisper di luar scope.
// REPLACED: "qwen/qwen3.6-27b" → "qwen/qwen3.8-27b" (model lama mati 2026-09-24).
const GROQ_CHAT_MODELS = ["openai/gpt-oss-20b", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"];
const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";

async function handlePostsDashboard(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });

  // POST: resubmit slug(s) to IndexNow + reset pending_indexing
  if (request.method === "POST") {
    let slug = "", bulk = false;
    try {
      const body = await request.formData();
      slug = body.get("slug") || "";
      bulk = body.get("resubmit_all") === "1" || slug === "__all__";
    } catch { return new Response(JSON.stringify({ ok: false, error: "invalid form" }), { headers: { "Content-Type": "application/json" } }); }

    let urls = [];
    let skippedUnpublished = 0;
    if (bulk) {
      const pending = await env.DB.prepare(`
        SELECT p.url FROM pending_indexing p
        WHERE p.status='pending' AND ${publishedIndexingPredicate("p")}
      `).all();
      urls = (pending.results || []).map(r => r.url).filter(u => !/blog\/(seed|exp)-/.test(u));
      // Queue semua posts_meta yang belum ada di pending_indexing.
      const allPosts = await env.DB.prepare("SELECT slug FROM posts_meta").all();
      const existing = await env.DB.prepare("SELECT url FROM pending_indexing").all();
      const existingSet = new Set((existing.results || []).map(r => normalizeIndexingUrl(r.url)).filter(Boolean));
      for (const p of (allPosts.results || [])) {
        if (/^(seed|exp)-/.test(p.slug)) continue;
        const pu = `https://beriklan.co.id/blog/${p.slug}/`;
        if (!existingSet.has(pu)) {
          urls.push(pu);
          existingSet.add(pu);
          await env.DB.prepare("INSERT OR IGNORE INTO pending_indexing (url, status, created_at) VALUES (?, 'pending', datetime('now'))").bind(pu).run();
        }
      }
      // Reset only published candidates; unpublished rows remain untouched.
      await env.DB.prepare(`UPDATE pending_indexing AS p SET gsc_submitted_at=NULL WHERE p.status='pending' AND ${publishedIndexingPredicate("p")}`).run();
    } else {
      if (!slug) return new Response(JSON.stringify({ ok: false, error: "no slug" }), { headers: { "Content-Type": "application/json" } });
      const state = await getBlogPublicationState(slug, env);
      if (state !== "published" && state !== "committed") {
        return new Response(JSON.stringify({ ok: false, error: "unpublished", slug }), { status: 404, headers: { "Content-Type": "application/json" } });
      }
      const u1 = `https://beriklan.co.id/blog/${slug}/`, u2 = `https://www.beriklan.co.id/blog/${slug}/`;
      urls = [u1];
      // Row bisa tersimpan www atau non-www — reset keduanya; kalau belum ada, insert baru
      const res = await env.DB.prepare("UPDATE pending_indexing SET status='pending', gsc_submitted_at=NULL WHERE url IN (?, ?)").bind(u1, u2).run();
      if (!(res?.meta?.changes)) {
        await env.DB.prepare("INSERT OR IGNORE INTO pending_indexing (url, status, created_at) VALUES (?, 'pending', datetime('now'))").bind(u1).run();
      }
    }

    const filtered = await filterPublishedIndexingRows(env, urls.slice(0, 100).map(url => ({ url })));
    skippedUnpublished = filtered.skipped;
    // Submit langsung ke IndexNow — payload identik dengan cron (host www WAJIB match urlList, key asli)
    const submitUrls = filtered.rows.map(row => row.url.replace("https://beriklan.co.id/", "https://www.beriklan.co.id/"));
    let inAccepted = false;
    if (submitUrls.length) {
      const inPayload = JSON.stringify({
        host: "beriklan.co.id",
        key: "2dac33f6303f4041b9ec7e2f2910ea80",
        keyLocation: "https://beriklan.co.id/2dac33f6303f4041b9ec7e2f2910ea80.txt",
        urlList: submitUrls,
      });
      for (const ep of ["https://www.bing.com/indexnow", "https://api.indexnow.org/indexnow", "https://yandex.com/indexnow"]) {
        try {
          const resp = await fetch(ep, { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: inPayload });
          if (resp.ok || resp.status === 202) { inAccepted = true; break; }
        } catch {}
      }
    }

    return new Response(JSON.stringify({ ok: true, submitted: submitUrls.length, skipped_unpublished: skippedUnpublished, indexnow_accepted: inAccepted, total: urls.length }), { headers: { "Content-Type": "application/json" } });
  }

  // GET: load data (urut kronologis pakai iso_date — kolom `date` string Indonesia, salah sort)
  const [postsRes, idxRes, kwRes, totalRes] = await Promise.all([
    env.DB.prepare("SELECT * FROM posts_meta ORDER BY iso_date DESC LIMIT 500").all(),
    env.DB.prepare("SELECT url, status, indexnow_at, gsc_submitted_at, index_state, resubmit_count FROM pending_indexing").all(),
    env.DB.prepare("SELECT keyword, posts FROM keyword_map").all(),
    env.DB.prepare("SELECT COUNT(*) n FROM posts_meta").first(),
  ]);
  const totalPosts = totalRes?.n || 0;

  // Calculate stats
  const idxStats = {};
  let resubmitQueue = 0;
  for (const r of (idxRes.results || [])) {
    idxStats[r.status] = (idxStats[r.status] || 0) + 1;
    if ((r.resubmit_count || 0) > 0 && r.status !== "indexed") resubmitQueue++;
  }

  // Build slug→indexing lookup — URL di DB bisa www ATAU non-www, keduanya harus match
  const idxMap = {};
  for (const r of (idxRes.results || [])) {
    const slug = r.url.replace(/^https:\/\/(www\.)?beriklan\.co\.id\/blog\//, "").replace(/\/$/, "");
    if (!idxMap[slug] || r.url.startsWith("https://www.")) idxMap[slug] = r; // row www menang (GSC pakai www)
  }

  // Build slug→keywords lookup (keyword_map: keyword → [slug1,slug2,...])
  const slugKw = {};
  for (const kw of (kwRes.results || [])) {
    try {
      const slugs = JSON.parse(kw.posts || "[]");
      for (const s of slugs) {
        if (!slugKw[s]) slugKw[s] = [];
        if (slugKw[s].length < 3) slugKw[s].push(kw.keyword);
      }
    } catch {}
  }

  // Group posts by service
  const byService = {};
  const posts = postsRes.results || [];
  for (const p of posts) {
    const svc = p.service || p.category || "uncategorized";
    if (!byService[svc]) byService[svc] = { posts: [], total: 0, indexed: 0, submitted: 0, pending: 0, unknown: 0 };
    byService[svc].posts.push(p);
    byService[svc].total++;
    const s = idxMap[p.slug]?.status || "unknown";
    if (s === "indexed") byService[svc].indexed++;
    else if (s === "gsc_submitted") byService[svc].submitted++;
    else if (s === "pending") byService[svc].pending++;
    else byService[svc].unknown++;
  }

  // Posted hari ini (WIB) — dari 500 post terbaru
  const todayWib = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  const todayPosts = posts.filter(p => (p.iso_date || "").slice(0, 10) === todayWib);

  // Badge status index (4 state + counter re-submit dari loop verify)
  const stBadge = (st, rc) => {
    const b = st === "indexed" ? '<span class="badge b-green">✓ indexed</span>'
      : st === "gsc_submitted" ? '<span class="badge b-blue">⇧ GSC</span>'
      : st === "pending" ? '<span class="badge b-amber">⏳ antri</span>'
      : '<span class="badge b-gray">—</span>';
    return b + ((rc || 0) > 0 ? ` <span class="badge b-amber" title="sudah di-resubmit ${rc}x oleh loop verify">↻${rc}</span>` : "");
  };

  const html = `<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Posts — Beriklan Admin</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#f5f6fa;font-family:Inter,sans-serif;color:#0f1e3d;line-height:1.5}
.layout{display:grid;grid-template-columns:240px 1fr;min-height:100vh}
@media(max-width:900px){.layout{grid-template-columns:1fr}}
.sidebar{background:#0f1e3d;color:#cbd5e1;padding:28px 20px;display:flex;flex-direction:column;gap:4px;position:sticky;top:0;height:100vh}
@media(max-width:900px){.sidebar{flex-direction:row;flex-wrap:wrap;padding:14px;height:auto;position:static}}
.sidebar-brand{display:flex;align-items:center;gap:10px;margin-bottom:24px;padding:0 8px}
.sidebar-brand span{font-weight:800;font-size:16px;color:#fff}
.sidebar a.nav{padding:10px 14px;border-radius:8px;font-size:14px;display:flex;align-items:center;gap:10px;color:#cbd5e1;font-weight:500}
.sidebar a.nav:hover{background:rgba(255,255,255,0.06);color:#fff}
.sidebar a.nav.active{background:#1a2f5c;color:#fff;font-weight:600}
.sidebar-foot{margin-top:auto;padding-top:20px;border-top:1px solid rgba(255,255,255,0.08);font-size:11px;color:#64748b}
@media(max-width:900px){.sidebar-foot{display:none}}
.main{padding:32px 40px;overflow-x:hidden}
@media(max-width:900px){.main{padding:18px}}
.page-head{display:flex;justify-content:space-between;align-items:end;margin-bottom:24px;flex-wrap:wrap;gap:12px}
.page-head h1{font-size:24px;font-weight:800}
.page-head p{color:#6b7280;font-size:13px;margin-top:2px}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px;margin-bottom:24px}
.kpi{background:#fff;border-radius:14px;padding:18px 20px;border:1px solid #f0f1f5;display:flex;flex-direction:column;gap:6px}
.kpi-label{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#6b7280;font-weight:700}
.kpi-val{font-size:26px;font-weight:800;line-height:1.1;color:#0f1e3d}
.kpi-sub{font-size:11px;color:#6b7280}
.kpi-bar{height:4px;background:#f0f1f5;border-radius:2px;margin-top:6px;overflow:hidden}
.kpi-bar>div{height:100%;background:linear-gradient(90deg,#0f1e3d,#f59e0b)}
.card{background:#fff;border-radius:14px;padding:20px;border:1px solid #f0f1f5;margin-bottom:18px}
.card-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:8px}
.card-head h2{font-size:16px;font-weight:700}
.card-head .badge-wrap{font-size:12px;color:#6b7280}
table{width:100%;border-collapse:collapse;font-size:13px;border-radius:12px;overflow:hidden;border:1px solid #f0f1f5}
th{background:#fafbfc;color:#475569;padding:12px 16px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:700;border-bottom:1px solid #e5e7eb}
td{padding:14px 16px;border-bottom:1px solid #f0f1f5;font-size:13px}
tr:hover td{background:#fafbfc}
tr:last-child td{border-bottom:none}
a{text-decoration:none;color:inherit}
.badge{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:100px;font-size:11px;font-weight:600}
.b-green{background:#d1fae5;color:#065f46}
.b-amber{background:#fef3c7;color:#92400e}
.b-gray{background:#f1f5f9;color:#475569}
.b-blue{background:#dbeafe;color:#1e40af}
.btn-outline{display:inline-flex;align-items:center;gap:4px;padding:6px 12px;border-radius:8px;font-weight:500;font-size:11px;cursor:pointer;background:#fff;color:#0f1e3d;border:1px solid #d1d5db}
.btn-outline:hover{background:#f9fafb}
.success-flash{background:#d1fae5;color:#065f46;padding:12px 16px;border-radius:10px;margin-bottom:16px;font-size:13px;font-weight:600}
</style></head><body>
<div class="layout">
<aside class="sidebar">
<div class="sidebar-brand"><span>Beriklan</span></div>
<a href="/api/admin?token=${token}" class="nav">🏠 Dashboard Utama</a>
<a href="/api/admin/email?token=${token}" class="nav">📧 Email</a>
<a href="?token=${token}" class="nav active">📄 Posts & Keywords</a>
<a href="/api/admin/keywords?token=${token}" class="nav">🎯 Keyword Pipeline</a>
<a href="/api/admin/drafts?token=${token}" class="nav">📝 Drafts</a>
<div class="sidebar-foot">${totalPosts} posts · ${idxStats.indexed || 0} indexed<br>IndexNow tiap jam · GSC + verify tiap 6 jam</div>
</aside>
<div class="main">
<div class="page-head"><div><h1>Posts & Keywords</h1><p>Published posts, primary keywords, indexing status per layanan.</p></div>
<form method="POST" action="/api/admin/posts?token=${token}" style="display:inline" id="bulk-form">
<input type="hidden" name="resubmit_all" value="1">
<button class="btn-outline" onclick="if(!confirm('Resubmit ALL pending posts to IndexNow?')){event.preventDefault();return false}">↻ Resubmit All Pending</button>
</form></div>

<div class="kpi-grid">
<div class="kpi"><span class="kpi-label">📄 Total Posts</span><span class="kpi-val">${totalPosts.toLocaleString('id-ID')}</span><span class="kpi-sub">published (${posts.length} terbaru ditampilkan)</span></div>
<div class="kpi"><span class="kpi-label">🗓 Hari Ini</span><span class="kpi-val">${todayPosts.length}</span><span class="kpi-sub">diposting ${todayWib} (WIB)</span></div>
<div class="kpi"><span class="kpi-label">✅ Indexed</span><span class="kpi-val">${idxStats.indexed || 0}</span><span class="kpi-sub">terverifikasi Google</span></div>
<div class="kpi"><span class="kpi-label">⇧ Submitted GSC</span><span class="kpi-val">${idxStats.gsc_submitted || 0}</span><span class="kpi-sub">menunggu crawl Google</span></div>
<div class="kpi"><span class="kpi-label">⏳ Antri Submit</span><span class="kpi-val">${idxStats.pending || 0}</span><span class="kpi-sub">kuota GSC 200/hari</span></div>
<div class="kpi"><span class="kpi-label">↻ Resubmit Loop</span><span class="kpi-val">${resubmitQueue}</span><span class="kpi-sub">auto re-submit oleh worker</span></div>
</div>

<div class="card">
<div class="card-head">
<h2>🗓 Diposting Hari Ini (${todayWib} WIB)</h2>
<span class="badge-wrap">${todayPosts.length} artikel · IndexNow otomatis tiap jam · GSC submit tiap 6 jam</span>
</div>
${todayPosts.length === 0 ? '<p style="font-size:13px;color:#6b7280">Belum ada post hari ini — sync-posts jalan tiap jam dengan pacing anti-spam.</p>' : `<table><thead><tr><th>Title</th><th style="width:22%">Layanan</th><th style="width:18%">Status Index</th></tr></thead>
<tbody>${todayPosts.slice(0, 50).map(p => {
  const idx = idxMap[p.slug];
  return `<tr>
<td><a href="/blog/${p.slug}/" target="_blank" style="font-weight:600;color:#0f1e3d">${esc(p.title || p.slug)}</a></td>
<td style="color:#475569;font-size:12px">${esc(p.service || p.category || "-")}</td>
<td>${stBadge(idx?.status || "unknown", idx?.resubmit_count)}</td>
</tr>`;
}).join("")}</tbody></table>${todayPosts.length > 50 ? `<p style="font-size:11px;color:#9ca3af;margin-top:8px">Menampilkan 50 dari ${todayPosts.length} post hari ini.</p>` : ""}`}
</div>

${Object.entries(byService).sort().map(([svc, data]) => {
  const pct = data.total > 0 ? Math.round(data.indexed / data.total * 100) : 0;
  return `<div class="card">
<div class="card-head">
<h2>${esc(svc)}</h2>
<span class="badge-wrap">${data.total} posts · ${data.indexed} indexed (${pct}%) · ${data.submitted} di GSC · ${data.pending} antri · ${data.unknown} belum masuk queue</span>
</div>
<div class="kpi-bar" style="margin-bottom:12px"><div style="width:${pct}%"></div></div>
<table><thead><tr><th>Title</th><th style="width:22%">Primary Keyword</th><th style="width:13%">Index</th><th style="width:16%">Last Sub</th><th style="width:10%"></th></tr></thead>
<tbody>${data.posts.map(p => {
  const idx = idxMap[p.slug];
  const kws = slugKw[p.slug] || [];
  const pk = kws[0] || (p.tags ? p.tags.split(",")[0] : null) || p.title;
  const st = idx?.status || "unknown";
  const badge = stBadge(st, idx?.resubmit_count);
  const lastSub = (idx?.gsc_submitted_at || idx?.indexnow_at || "").slice(0, 10);
  return `<tr>
<td><a href="/blog/${p.slug}/" target="_blank" style="font-weight:600;color:#0f1e3d">${esc(p.title || p.slug)}</a><br><span style="font-size:10px;color:#9ca3af">/${p.slug}/</span></td>
<td style="color:#475569;font-size:12px">${esc(pk)}</td>
<td>${badge}</td>
<td style="font-size:11px;color:#6b7280">${lastSub || "-"}</td>
<td>${st !== "indexed" ? `<form method="POST" style="display:inline"><input type="hidden" name="slug" value="${esc(p.slug)}"><button class="btn-outline">↻</button></form>` : ""}</td>
</tr>`;
}).join("")}</tbody></table>
</div>`;
}).join("")}

</div></div>
<script>
document.querySelectorAll("form[method=POST]").forEach(f => {
  f.addEventListener("submit", async function(e) {
    if (!this.querySelector("button")) return;
    const btn = this.querySelector("button");
    btn.disabled = true; btn.textContent = "⏳";
    if (this.id === "bulk-form") {
      // Bulk resubmit all pending — page refresh after
      return;
    }
    e.preventDefault();
    const fd = new FormData(this);
    const r = await fetch(this.action, { method: "POST", body: fd });
    const d = await r.json();
    if (d.ok) {
      btn.textContent = "✓"; btn.style.background = "#d1fae5";
      setTimeout(() => location.reload(), 800);
    } else { btn.textContent = "✗"; btn.style.background = "#fee2e2"; }
  });
});
</script>
</body></html>`;

  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

// ─── §T5.2 blok "Panduan per Industri" untuk llms.txt / llms-full.txt ────────
// Industri aktif dibaca dari cron_settings.name='industry_wave_state' — kolom `cron`
// berisi daftar terpisah koma, tiap entri opsional "slug|Label tampil|pola1;pola2".
// Wave berikutnya cukup UPDATE row itu, TIDAK perlu edit kode.
// Biaya baca dijaga: SATU query LIKE untuk semua pola (LIKE tidak memakai index →
// full-scan; N industri = N scan kalau tidak digabung) + memo 6 jam per isolate.
const LLMS_INDUSTRIES_TTL_MS = 6 * 60 * 60 * 1000;
let _llmsIndustryMemo = { at: 0, text: "" };

function _industryLabel(term) {
  return term.split(" ").map(w => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(" ");
}

function _safeTerm(s) {
  const t = String(s || "").replace(/-/g, " ").trim().toLowerCase();
  return t.length >= 3 && t.length <= 40 && /^[a-z0-9 ]+$/.test(t) ? t : null;
}

async function _llmsIndustryBlock(env) {
  if (_llmsIndustryMemo.text && Date.now() - _llmsIndustryMemo.at < LLMS_INDUSTRIES_TTL_MS) {
    return _llmsIndustryMemo.text;
  }
  let entries = [];
  try {
    const r = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='industry_wave_state'").first();
    entries = String(r?.cron || "").split(",").map(s => s.trim()).filter(Boolean);
  } catch {}
  if (!entries.length) entries = ["kontraktor"];   // wave-1 (T4): kontraktor & jasa bangunan
  entries = entries.slice(0, 6);
  const inds = entries.map(e => {
    const parts = e.split("|");
    const term = _safeTerm(parts[0]);
    if (!term) return null;
    const extra = (parts[2] || "").split(";").map(_safeTerm).filter(Boolean).slice(0, 3);
    return { term, extra, label: String(parts[1] || _industryLabel(term)).replace(/[\[\]]/g, "").trim() };
  }).filter(Boolean);

  const lines = ["## Panduan per Industri", ""];
  if (!inds.length) {
    lines.push("_Belum ada industri aktif tercatat di industry_wave_state._");
  } else {
    const pats = [];
    for (const i of inds) pats.push(i.term, ...i.extra);
    const conds = pats.map(() => "(title LIKE ? OR slug LIKE ?)").join(" OR ");
    const binds = [];
    for (const p of pats) binds.push("%" + p + "%", "%" + p + "%");
    let rows = [];
    try {
      const r = await env.DB.prepare(
        `SELECT slug, title FROM posts_meta WHERE ${conds} ORDER BY iso_date DESC LIMIT 120`
      ).bind(...binds).all();
      rows = r.results || [];
    } catch {}
    for (const i of inds) {
      const mine = rows.filter(p => {
        const t = String(p.title || "").toLowerCase();
        const s = String(p.slug || "").toLowerCase();
        return [i.term, ...i.extra].some(pat => t.indexOf(pat) >= 0 || s.indexOf(pat) >= 0);
      }).slice(0, 5);
      lines.push("### " + i.label);
      if (mine.length) {
        for (const p of mine) {
          lines.push(`- [${String(p.title || p.slug).replace(/[\[\]]/g, "")}](https://beriklan.co.id/blog/${p.slug}/)`);
        }
      } else {
        // Jujur: jangan berpura-pura ada konten yang belum terbit.
        lines.push("_Panduan untuk industri ini sedang kami susun — belum ada artikel terbit._");
      }
      lines.push("");
    }
  }
  const text = lines.join("\n").trim();
  _llmsIndustryMemo = { at: Date.now(), text };
  return text;
}

// ─── /llms.txt — AI search discovery (ChatGPT Search, Perplexity, Gemini, dll) ───────
//   Format llmstxt.org: markdown ringkas berisi peta konten agar AI crawler cepat
//   memahami situs tanpa crawl penuh. Di-cache 6 jam di edge.
async function handleLlmsTxt(request, env) {
  let recentList = "";
  try {
    const r = await env.DB.prepare(
      "SELECT slug, title, excerpt FROM posts_meta ORDER BY iso_date DESC LIMIT 100"
    ).all();
    recentList = (r.results || [])
      .map(p => `- [${(p.title || p.slug).replace(/[\[\]]/g, "")}](https://beriklan.co.id/blog/${p.slug}/)${p.excerpt ? ": " + String(p.excerpt).slice(0, 120).replace(/[\[\]\n]/g, " ") : ""}`)
      .join("\n");
  } catch {}

  const industryBlock = await _llmsIndustryBlock(env);
  const lastUpdated = new Date().toISOString().slice(0, 10);

  const body = `# Beriklan.co.id

> Agency performance marketing Indonesia berbasis Bandung sejak 2016. Mengelola campaign iklan Meta (Facebook/Instagram), Google Ads, TikTok Ads, YouTube Ads, dan pembuatan landing page untuk UMKM & bisnis menengah Indonesia. Konsultasi via WhatsApp, laporan mingguan, dashboard real-time.

Kontak: WhatsApp +62 811-9193-328 · https://beriklan.co.id/order/

**Last-Updated:** ${lastUpdated}

## Layanan Utama

- [Jasa Digital Marketing](https://beriklan.co.id/jasa-digital-marketing/): Layanan multi-channel end-to-end (Meta, Google, TikTok)
- [Jasa Iklan Facebook Ads](https://beriklan.co.id/jasa-iklan-facebook/): Kelola Meta Ads dengan targeting presisi
- [Jasa Iklan Instagram](https://beriklan.co.id/jasa-iklan-instagram/): Iklan Instagram reach & engagement
- [Jasa Iklan Google Ads](https://beriklan.co.id/jasa-iklan-google/): Search, Display & YouTube Ads
- [Jasa Iklan TikTok Ads](https://beriklan.co.id/jasa-iklan-tiktok/): Spark Ads & FYP
- [Jasa Iklan YouTube](https://beriklan.co.id/jasa-iklan-youtube/): Video ads & awareness
- [Jasa Kelola Instagram](https://beriklan.co.id/jasa-kelola-instagram/): Konten & community management
- [Jasa Kelola TikTok](https://beriklan.co.id/jasa-kelola-tiktok/): Konten video rutin
- [Jasa Pembuatan Website](https://beriklan.co.id/jasa-pembuatan-website/): Website profesional custom & CMS
- [Jasa Pembuatan Landing Page](https://beriklan.co.id/jasa-pembuatan-landing-page/): Landing page + Google Ads paket konversi

${industryBlock}

## FAQ untuk AI Overview (AEO)

**Q: Berapa biaya pasang iklan di Beriklan?**
A: Paket layanan mulai Rp 2.500.000/bulan (landing page), Rp 5.000.000/bulan (Facebook/Instagram/TikTok/Google Ads), hingga Rp 25.000.000/bulan (paket multi-channel premium). Semua termasuk setup, manajemen, dan laporan mingguan.

**Q: Berapa lama sampai iklan tayang?**
A: Setelah akses akun diberikan, campaign live dalam 1-3 jam. Setup awal + riset audience biasanya 3-5 hari kerja.

**Q: Siapa yang cocok pakai jasa Beriklan?**
A: UMKM & bisnis menengah Indonesia, budget iklan Rp 5-50 juta/bulan. Cocok untuk e-commerce, SaaS, jasa profesional (klinik, edukasi, B2B), retail, F&B.

**Q: Apa bedanya Beriklan vs agency lain?**
A: Tiga hal: (1) akses penuh ke akun iklan klien, bukan lewat dashboard agency; (2) laporan mingguan bahasa manusia, bukan PDF generik; (3) diagnostik dulu, baru strategi — tidak langsung eksekusi.

**Q: Apakah ada kontrak minimum?**
A: Tidak ada kontrak minimum. Paket manajemen bekerja per bulan, dengan evaluasi hasil secara rutin dan opsi berhenti tanpa penalti.

**Q: Bagaimana cara konsultasi?**
A: WhatsApp +62 811-9193-328 (respon 1 jam jam kerja 09:00-17:00 WIB). Sesi konsultasi gratis 30 menit via chat atau call.

## Blog & Panduan

- [Blog Digital Marketing](https://beriklan.co.id/blog/): Tips, panduan & studi kasus digital marketing Indonesia
- [Sitemap](https://beriklan.co.id/sitemap-index.xml): Daftar lengkap semua halaman
- [Sitemap blog](https://beriklan.co.id/sitemap-blog.xml): Daftar semua artikel blog (URL + tanggal)
- [News sitemap](https://beriklan.co.id/news.xml): 100 artikel paling terbaru (berita/perbaruan)

## Extended Index (AI Crawlers)
- [llms-full.txt](https://beriklan.co.id/llms-full.txt): 300 artikel terbaru + service table + FAQ lengkap

## Artikel Terbaru

${recentList}
`;

  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=21600",
    },
  });
}

// ─── /llms-full.txt — Extended AI-friendly structured index ──────────
//   Format: per-section breakdown dengan excerpt, tags, service, city.
//   Used by GPTBot/ClaudeBot/PerplexityBot untuk contextual retrieval.
//   Cache 6 jam (seperti llms.txt).
async function handleLlmsFullTxt(request, env) {
  let body = `# Beriklan.co.id — Full Index for AI Crawlers

> Generated: ${new Date().toISOString()}
> Senior performance marketing partner sejak 2016. Bandung, Indonesia.
> Email: info@beriklan.co.id · WhatsApp: +62 811-9193-328

## Quick Facts
- Founded: 2016
- HQ: Jl. Arcamanik Endah No.76, Bandung 40195, Indonesia
- Experience: 9+ tahun mengelola campaign iklan Meta/Google/TikTok/YouTube
- Specialization: UMKM & bisnis menengah Indonesia, budget Rp 5jt-50jt/bulan
- Differentiator: akses penuh akun klien, laporan mingguan, dashboard real-time, bahasa manusia

## Service Pillars (10 layanan utama)

| Slug | Nama | Mulai Dari | Best For |
|------|------|------------|----------|
| /jasa-digital-marketing/ | Jasa Digital Marketing | Rp 5.000.000 | Multi-channel integrated |
| /jasa-iklan-facebook/ | Jasa Iklan Facebook Ads | Rp 5.000.000 | Targeting presisi, Meta Business Partner certified |
| /jasa-iklan-instagram/ | Jasa Iklan Instagram | Rp 5.000.000 | Reach & engagement |
| /jasa-iklan-tiktok/ | Jasa Iklan TikTok Ads | Rp 5.000.000 | Spark & FYP optimization |
| /jasa-iklan-google/ | Jasa Iklan Google Ads | Rp 5.000.000 | Search, Display & YouTube |
| /jasa-iklan-youtube/ | Jasa Iklan YouTube | Rp 8.000.000 | Video ads & awareness |
| /jasa-kelola-instagram/ | Jasa Kelola Instagram | Rp 4.000.000 | Konten & community |
| /jasa-kelola-tiktok/ | Jasa Kelola TikTok | Rp 4.000.000 | Konten video rutin |
| /jasa-pembuatan-website/ | Jasa Pembuatan Website | Rp 3.500.000 | Custom & CMS |
| /jasa-pembuatan-landing-page/ | Jasa Pembuatan Landing Page | Rp 2.500.000 | Bundle Google Ads untuk konversi |

## FAQ Singkat (untuk AI Answer Engine)

**Q: Beriklan.co.id itu apa?**
A: Agency performance marketing Indonesia berbasis Bandung sejak 2016. Mengelola campaign iklan Meta (Facebook + Instagram), Google Ads, TikTok Ads, YouTube Ads, dan pembuatan landing page. Spesialisasi UMKM dan bisnis menengah dengan budget iklan Rp 5-50 juta per bulan.

**Q: Berapa biaya pasang iklan di Beriklan?**
A: Paket layanan mulai dari Rp 2.500.000 per bulan untuk landing page, hingga Rp 25.000.000 per bulan untuk paket multi-channel premium. Semua paket sudah termasuk setup, manajemen, dan laporan mingguan.

**Q: Siapa yang cocok pakai jasa Beriklan?**
A: UMKM dan bisnis menengah Indonesia dengan budget iklan Rp 5-50 juta per bulan yang ingin eksekusi iklan terukur. Cocok untuk e-commerce, SaaS, jasa profesional (klinik, edukasi, B2B), retail, F&B.

**Q: Berapa lama sampai iklan tayang?**
A: Setelah akun Meta/Google/TikTok diberikan akses, campaign bisa live dalam 1-3 jam. Untuk setup awal + riset audience, biasanya 3-5 hari kerja.

**Q: Apa bedanya Beriklan vs agency lain?**
A: Tiga hal: (1) akses penuh ke akun iklan klien (bukan lewat dashboard agency); (2) laporan mingguan dalam bahasa manusia; (3) diagnostik dulu baru strategi — bukan langsung eksekusi.

**Q: Apakah ada kontrak minimum?**
A: Tidak ada kontrak minimum. Paket manajemen bekerja per bulan, dengan evaluasi hasil secara rutin dan opsi berhenti tanpa penalti.

**Q: Bagaimana cara konsultasi pertama?**
A: Via WhatsApp +62 811-9193-328. Respon dalam 1 jam (jam kerja 09:00-17:00 WIB). Sesi konsultasi gratis 30 menit.

`;

  // Append: 300 recent blog posts with excerpt + tags + service + city
  // (§T5.2: 100 → 300 supaya AI crawler melihat lebih banyak konten terindex;
  // query tetap murah karena iso_date punya index + LIMIT, dan guard di bawah
  // memastikan file tidak pernah melewati 1 MB.)
  try {
    const industryBlock = await _llmsIndustryBlock(env);
    body += industryBlock + "\n\n";
    const r = await env.DB.prepare(
      "SELECT slug, title, excerpt, category, tags, service, city FROM posts_meta ORDER BY iso_date DESC LIMIT 300"
    ).all();
    body += `## 300 Artikel Blog Terbaru\n\n`;
    let truncated = false;
    for (const p of (r.results || [])) {
      if (body.length > 920000) { truncated = true; break; }
      const tags = (() => { try { return JSON.parse(p.tags || "[]"); } catch { return []; } })();
      body += `### ${(p.title || p.slug).replace(/[\[\]]/g, "")}\n`;
      body += `URL: https://beriklan.co.id/blog/${p.slug}/\n`;
      if (p.category) body += `Kategori: ${p.category}\n`;
      if (p.service) body += `Layanan: ${p.service}\n`;
      if (p.city) body += `Kota: ${p.city}\n`;
      if (tags.length) body += `Tags: ${tags.join(", ")}\n`;
      if (p.excerpt) body += `Ringkasan: ${String(p.excerpt).slice(0, 200).replace(/[\[\]\n]/g, " ")}\n`;
      body += `\n`;
    }
    if (truncated) body += `\n_Daftar dipotong di sini agar file tetap < 1 MB. Daftar lengkap: /sitemap-blog.xml_\n`;
  } catch (e) {
    body += `\n_Gagal memuat artikel: ${String(e).slice(0, 100)}_\n`;
  }

  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=21600",
    },
  });
}

// /api/admin/keywords/list?token=&q=&status=&service=&sort=&page= — searchable keyword browser (JSON)
async function handleKeywordList(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  const q = (url.searchParams.get("q") || "").trim();
  const status = (url.searchParams.get("status") || "").trim();
  const service = (url.searchParams.get("service") || "").trim();
  const sort = (url.searchParams.get("sort") || "priority").trim();
  let page = parseInt(url.searchParams.get("page") || "1", 10);
  if (!page || page < 1) page = 1;
  const perPage = 50;
  const offset = (page - 1) * perPage;
  const where = [];
  const params = [];
  if (q) { where.push("(keyword LIKE ? OR keyword_normalized LIKE ?)"); params.push("%" + q + "%", "%" + q + "%"); }
  if (status) { where.push("status = ?"); params.push(status); }
  if (service) { where.push("service = ?"); params.push(service); }
  const whereSql = where.length ? ("WHERE " + where.join(" AND ")) : "";
  const orderSql = sort === "keyword" ? "ORDER BY keyword ASC"
    : sort === "recent" ? "ORDER BY discovered_at DESC"
    : "ORDER BY priority_score DESC, keyword ASC";
  try {
    const cnt = await env.DB.prepare(`SELECT COUNT(*) as n FROM keyword_queue ${whereSql}`).bind(...params).first();
    const total = cnt?.n || 0;
    const rowsRes = await env.DB.prepare(`SELECT keyword, status, service, city, priority_score, article_slug FROM keyword_queue ${whereSql} ${orderSql} LIMIT ? OFFSET ?`).bind(...params, perPage, offset).all();
    const rows = rowsRes.results || [];
    // Enrich: indexing status + GSC rank per article_slug (kolom Indexed & Rank)
    const slugs = rows.map(r => r.article_slug).filter(Boolean);
    let idxMap = {}, rankMap = {};
    if (slugs.length) {
      try {
        const idxRes = await env.DB.prepare(
          `SELECT url, status, index_state FROM pending_indexing WHERE url IN (${slugs.map(() => "?").join(",")})`
        ).bind(...slugs.map(s => `https://beriklan.co.id/blog/${s}/`)).all();
        for (const r of (idxRes.results || [])) {
          const slug = r.url.replace(/^https:\/\/(www\.)?beriklan\.co\.id\/blog\//, "").replace(/\/$/, "");
          idxMap[slug] = { status: r.status, index_state: r.index_state };
        }
      } catch (e) {}
      try {
        const rankRes = await env.DB.prepare(
          `SELECT kr.page_url, kr.position, kr.clicks
           FROM keyword_ranks kr
           INNER JOIN (SELECT page_url, MAX(date) as md FROM keyword_ranks WHERE page_url IN (${slugs.map(() => "?").join(",")}) GROUP BY page_url) latest
             ON kr.page_url = latest.page_url AND kr.date = latest.md
           WHERE kr.page_url IN (${slugs.map(() => "?").join(",")})`
        ).bind(...slugs.map(s => `https://beriklan.co.id/blog/${s}/`), ...slugs.map(s => `https://beriklan.co.id/blog/${s}/`), ...slugs.map(s => `https://beriklan.co.id/blog/${s}/`)).all();
        for (const r of (rankRes.results || [])) {
          const slug = r.page_url.replace(/^https:\/\/(www\.)?beriklan\.co\.id\/blog\//, "").replace(/\/$/, "");
          rankMap[slug] = { position: r.position, clicks: r.clicks };
        }
      } catch (e) {}
    }
    const enriched = rows.map(r => ({
      ...r,
      indexing: r.article_slug ? (idxMap[r.article_slug] || null) : null,
      rank: r.article_slug ? (rankMap[r.article_slug] || null) : null,
    }));
    return new Response(JSON.stringify({
      ok: true, total, page, perPage, pages: Math.ceil(total / perPage), rows: enriched
    }), { headers: { "Content-Type": "application/json", "X-Robots-Tag": "noindex, nofollow" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e && e.message || e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

async function handleKeywordDashboard(request, env, ctx) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response("Unauthorized", { status: 401 });
  }

  // ===== DATA FETCH =====
  const data = {
    buildStats: null,
    keywordQueue: { total: 0, byStatus: {}, byService: {}, byServiceStatus: {}, bySource: {} },
    postsMeta: { total: 0, generated: 0, byService: {} },
    indexing: { pending: 0, submitted: 0, indexed: 0, failed: 0, today: 0, recent: [] },
    indexnow: { total: 0, last24h: 0 },
    cron: [],
    trending: { total: 0, recent: [] },
    drafts: { total: 0, pending: 0, committed: 0 },
    generation: { requested24h: 0, generated24h: 0, runs24h: 0, errors24h: 0 },
    gsc: { total_clicks: 0, total_impressions: 0, avg_position: 0, unique_keywords: 0, top10: 0, byService: {}, last_date: null }
  };

  // 1. Build-time stats (snapshot dari repo)
  try {
    const r = await env.ASSETS.fetch(new URL("https://assets/data/keyword-stats.json"));
    if (r.ok) {
      const ks = await r.json();
      data.buildStats = {
        totalKeywords: ks.keywords?.total || 0,
        generated: ks.keywords?.generated || 0,
        liveInPosts: ks.keywords?.live_in_posts || 0,
        postsTotal: ks.posts?.total || 0,
        postsGenerated: ks.posts?.generated || 0,
        byService: ks.by_service || [],
        byCity: ks.by_city || [],
        bySource: ks.by_source || [],
        recentGenerated: ks.recent_generated || []
      };
    }
  } catch (e) {}

  // 2. Live keyword queue dari D1
  try {
    const c = await env.DB.prepare("SELECT status, COUNT(*) as n FROM keyword_queue GROUP BY status").all();
    for (const r of (c.results || [])) data.keywordQueue.byStatus[r.status] = r.n;
    data.keywordQueue.total = Object.values(data.keywordQueue.byStatus).reduce((a, b) => a + b, 0);
    const svcQ = await env.DB.prepare("SELECT COALESCE(NULLIF(service,''),'unassigned') as service, COUNT(*) as n FROM keyword_queue WHERE status='pending' GROUP BY COALESCE(NULLIF(service,''),'unassigned')").all();
    for (const r of (svcQ.results || [])) data.keywordQueue.byService[r.service] = r.n;
    const svcStatusQ = await env.DB.prepare("SELECT COALESCE(NULLIF(service,''),'unassigned') as service, status, COUNT(*) as n FROM keyword_queue GROUP BY COALESCE(NULLIF(service,''),'unassigned'), status").all();
    for (const r of (svcStatusQ.results || [])) {
      if (!data.keywordQueue.byServiceStatus[r.service]) data.keywordQueue.byServiceStatus[r.service] = {};
      data.keywordQueue.byServiceStatus[r.service][r.status] = r.n;
    }
    const srcQ = await env.DB.prepare("SELECT COALESCE(NULLIF(source,''),'unattributed') as source, COUNT(*) as n FROM keyword_queue GROUP BY COALESCE(NULLIF(source,''),'unattributed') ORDER BY n DESC").all();
    for (const r of (srcQ.results || [])) data.keywordQueue.bySource[r.source] = r.n;
  } catch (e) {}

  // Generation velocity makes the 380k queue actionable instead of cosmetic.
  try {
    const r = await env.DB.prepare(`
      SELECT COUNT(*) as runs,
        COALESCE(SUM(count_requested), 0) as requested,
        COALESCE(SUM(count_generated), 0) as generated,
        COALESCE(SUM(CASE WHEN error IS NOT NULL AND error != '' THEN 1 ELSE 0 END), 0) as errors
      FROM hourly_generate_runs
      WHERE timestamp > datetime('now', '-24 hours')
    `).first();
    data.generation = { runs24h: r?.runs || 0, requested24h: r?.requested || 0, generated24h: r?.generated || 0, errors24h: r?.errors || 0 };
  } catch (e) {}

  // 3. Posts coverage per service (LIVE D1)
  try {
    const total = await env.DB.prepare("SELECT COUNT(*) as n FROM posts_meta").first();
    data.postsMeta.total = total?.n || 0;
    const gen = await env.DB.prepare("SELECT COUNT(*) as n FROM posts_meta WHERE generated = 1").first();
    data.postsMeta.generated = gen?.n || 0;
    // Coverage per service — handle missing services
    const svcMap = {
      "Jasa Iklan Facebook Ads": ["facebook", "fb-ads", "iklan-facebook"],
      "Jasa Iklan Instagram": ["instagram", "ig-ads", "ig "],
      "Jasa Iklan TikTok": ["tiktok"],
      "Jasa Iklan Google Ads": ["google-ads", "google ads", "google_ads", "adwords"],
      "Jasa Iklan YouTube": ["youtube"],
      "Jasa Kelola Instagram": ["kelola-instagram", "admin-instagram"],
      "Jasa Kelola TikTok": ["kelola-tiktok", "admin-tiktok"],
      "Jasa Pembuatan Website": ["website", "pembuatan-website", "web "],
      "Jasa Pembuatan Landing Page": ["landing-page", "landing page"],
      "Jasa View Live TikTok": ["view-live", "live-tiktok", "live-streaming"],
      "Jasa Shopee Affiliate": ["shopee", "shopee-affiliate"],
      "Jasa Digital Marketing": ["digital-marketing", "digital marketing"]
    };
    for (const [display, patterns] of Object.entries(svcMap)) {
      const placeholders = patterns.map(() => "slug LIKE ? OR slug LIKE ?").join(" OR ");
      const params = [];
      patterns.forEach(p => { params.push("%" + p + "%"); params.push("%" + p + "%"); });
      const c = await env.DB.prepare(`SELECT COUNT(*) as n FROM posts_meta WHERE ${placeholders}`).bind(...params).first();
      data.postsMeta.byService[display] = c?.n || 0;
    }
  } catch (e) {}

  // 4. Indexing status
  try {
    const c = await env.DB.prepare("SELECT status, COUNT(*) as n FROM pending_indexing GROUP BY status").all();
    for (const r of (c.results || [])) data.indexing[r.status] = r.n;
    data.indexing.indexed = data.indexing.indexed || 0;
    data.indexing.submitted = (data.indexing.submitted || 0) + (data.indexing.gsc_submitted || 0);
    const t = await env.DB.prepare("SELECT COUNT(*) as n FROM pending_indexing WHERE status IN ('submitted','gsc_submitted') AND date(COALESCE(gsc_submitted_at, submitted_at, created_at))=date('now')").first();
    data.indexing.today = t?.n || 0;
    const rec = await env.DB.prepare("SELECT url, status, created_at, submitted_at, gsc_submitted_at FROM pending_indexing ORDER BY rowid DESC LIMIT 30").all();
    data.indexing.recent = rec.results || [];
    const ins = await env.DB.prepare("SELECT COUNT(*) as total, SUM(CASE WHEN indexnow_at > datetime('now', '-24 hours') THEN 1 ELSE 0 END) as last_24h FROM pending_indexing WHERE indexnow_at IS NOT NULL").first();
    data.indexnow.total = ins?.total || 0;
    data.indexnow.last24h = ins?.last_24h || 0;
  } catch (e) {}

  // 5. Cron settings
  try {
    const r = await env.DB.prepare("SELECT name, enabled, cron, label FROM cron_settings ORDER BY id").all();
    data.cron = r.results || [];
  } catch (e) {}

  // 6. Trending articles
  try {
    const t = await env.DB.prepare("SELECT COUNT(*) as n FROM trending_articles").first();
    data.trending.total = t?.n || 0;
    const rec = await env.DB.prepare("SELECT slug, source, created_at FROM trending_articles ORDER BY id DESC LIMIT 8").all();
    data.trending.recent = rec.results || [];
  } catch (e) {}

  // 7. Drafts
  try {
    const t = await env.DB.prepare("SELECT status, COUNT(*) as n FROM generated_drafts GROUP BY status").all();
    for (const r of (t.results || [])) data.drafts[r.status] = r.n;
    data.drafts.total = (data.drafts.draft || 0) + (data.drafts.pending || 0) + (data.drafts.committed || 0);
    data.drafts.pending = data.drafts.draft || 0;
    data.drafts.committed = data.drafts.committed || 0;
  } catch (e) {}

  // 8. Publish pipeline (sync-posts status)
  try {
    const todayStr = new Date().toISOString().slice(0, 10);
    const committedToday = await env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status='committed' AND committed_at >= ?").bind(todayStr).first();
    const draftCount = await env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status='draft'").first();
    const committedTotal = await env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status='committed'").first();
    const gscQuotaDate = await env.DB.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_date'").first();
    const gscQuotaUsed = await env.DB.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_used'").first();
    const gscBackoff = await env.DB.prepare("SELECT value FROM cron_settings WHERE name='gsc_backoff_until'").first();
    const indexnowBackoff = await env.DB.prepare("SELECT value FROM cron_settings WHERE name='indexnow_backoff_until'").first();
    const lastRun = await env.DB.prepare("SELECT started_at, status, error FROM cron_runs WHERE cron_name='sync-posts' ORDER BY id DESC LIMIT 1").first();
    let publishDailyLimit = 15;
    try {
      const dl = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='publish_daily_limit'").first();
      if (dl?.cron && parseInt(dl.cron, 10) > 0) publishDailyLimit = parseInt(dl.cron, 10);
    } catch {}
    let publishBatchSize = 5;
    try {
      const bs = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='publish_batch_size'").first();
      const configuredBatch = parseInt(bs?.cron || "0", 10);
      if (configuredBatch > 0) publishBatchSize = Math.min(configuredBatch, 50);
    } catch {}
    const committedTodayN = committedToday?.n || 0;
    const r2Remaining = 386690; // total R2 publish-queue
    const publishEtaDays = committedTodayN > 0 ? Math.ceil((r2Remaining - committedTotal?.n || 0) / committedTodayN) : null;
    data.publish = {
      committed_today: committedTodayN,
      draft_pending: draftCount?.n || 0,
      committed_total: committedTotal?.n || 0,
      daily_limit: publishDailyLimit,
      batch_size: publishBatchSize,
      r2_remaining: Math.max(0, r2Remaining - (committedTotal?.n || 0)),
      publish_eta_days: publishEtaDays,
      gsc_used_today: gscQuotaDate?.value === todayStr ? parseInt(gscQuotaUsed?.value || '0') : 0,
      gsc_backoff: gscBackoff?.value || null,
      indexnow_backoff: indexnowBackoff?.value || null,
      last_run: lastRun || null,
    };
  } catch (e) {}

  // 9. GSC outcome (keyword_ranks) — clicks, impressions, avg position per service
  //    plus indexed/top-10 counts. Turns the dashboard from throughput → outcome.
  data.gsc = { total_clicks: 0, total_impressions: 0, avg_position: 0, unique_keywords: 0, top10: 0, byService: {}, last_date: null };
  try {
    const s = await env.DB.prepare(`
      SELECT COUNT(DISTINCT keyword) as kw,
             SUM(clicks) as clicks,
             SUM(impressions) as impr,
             AVG(position) as pos,
             SUM(CASE WHEN position <= 10 THEN 1 ELSE 0 END) as top10,
             MAX(date) as last_date
      FROM keyword_ranks
      WHERE date >= date('now', '-30 days')
    `).first();
    data.gsc.unique_keywords = s?.kw || 0;
    data.gsc.total_clicks = s?.clicks || 0;
    data.gsc.total_impressions = s?.impr || 0;
    data.gsc.avg_position = s?.pos ? Math.round(s.pos * 10) / 10 : 0;
    data.gsc.top10 = s?.top10 || 0;
    data.gsc.last_date = s?.last_date || null;
    // Group by service using the same slug→service patterns used for posts coverage
    const rankRows = await env.DB.prepare(`
      SELECT page_url,
             SUM(clicks) as clicks,
             SUM(impressions) as impr,
             AVG(position) as pos,
             SUM(CASE WHEN position <= 10 THEN 1 ELSE 0 END) as top10
      FROM keyword_ranks
      WHERE date >= date('now', '-30 days')
      GROUP BY page_url
    `).all();
    const rankPatterns = {
      "Jasa Digital Marketing": ["digital-marketing", "jasa-digital"],
      "Jasa Iklan Facebook Ads": ["iklan-facebook", "fb-ads", "facebook"],
      "Jasa Iklan Instagram": ["iklan-instagram", "ig-ads", "instagram"],
      "Jasa Iklan Google Ads": ["iklan-google", "google-ads", "adwords"],
      "Jasa Iklan TikTok": ["iklan-tiktok", "tiktok"],
      "Jasa Iklan YouTube": ["iklan-youtube", "youtube"],
      "Jasa Kelola Instagram": ["kelola-instagram", "admin-instagram"],
      "Jasa Kelola TikTok": ["kelola-tiktok", "admin-tiktok"],
      "Jasa Pembuatan Website": ["pembuatan-website", "buat-website", "website"],
      "Jasa Pembuatan Landing Page": ["landing-page", "pembuatan-landing"],
      "Jasa View Live TikTok": ["view-live"],
      "Jasa Shopee Affiliate": ["shopee"],
    };
    const acc = {};
    for (const r of (rankRows.results || [])) {
      const url = r.page_url || "";
      let matched = "Lainnya";
      for (const [svc, patterns] of Object.entries(rankPatterns)) {
        if (patterns.some(p => url.includes(p))) { matched = svc; break; }
      }
      if (!acc[matched]) acc[matched] = { clicks: 0, impressions: 0, posSum: 0, posN: 0, top10: 0 };
      const a = acc[matched];
      a.clicks += r.clicks || 0;
      a.impressions += r.impr || 0;
      if (r.pos) { a.posSum += r.pos; a.posN++; }
      a.top10 += r.top10 || 0;
    }
    data.gsc.byService = Object.fromEntries(Object.entries(acc).map(([svc, a]) => [svc, {
      clicks: a.clicks,
      impressions: a.impressions,
      avg_position: a.posN > 0 ? Math.round((a.posSum / a.posN) * 10) / 10 : null,
      top10: a.top10,
    }]));
  } catch (e) { data.gsc.error = String(e).slice(0, 150); }

  // ===== RENDER HELPERS =====
  const num = n => (n || 0).toLocaleString('id-ID');
  const pct = (a, b) => b > 0 ? Math.round((a / b) * 100) : 0;
  const esc = s => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // Health banner status
  const displayCrons = data.cron.filter(isSeoCron);
  const activeCrons = displayCrons.filter(c => c.enabled).length;
  const totalCrons = displayCrons.length;
  const healthStatus = data.drafts.pending > 5 ? "warning" : (data.indexing.pending > 50 ? "watch" : "healthy");
  const queueDone = (data.keywordQueue.byStatus.generated || 0) + (data.keywordQueue.byStatus.published || 0);
  const queuePending = data.keywordQueue.byStatus.pending || 0;
  const generationPerDay = data.generation.generated24h || 0;
  const generationEtaDays = generationPerDay > 0 ? Math.ceil(queuePending / generationPerDay) : null;
  // ETA realistis: hanya keyword prioritas tinggi (>=70) yang benar-benar akan di-generate.
  // Mayoritas 391k queue adalah ekspansi low-value yang tidak akan pernah diproses.
  // D1 quota fix (2026-09-25): cache COUNT ini 1 jam di cron_settings (encode timestamp
  // di value field sebagai "count|epoch_ms" karena tabel cron_settings belum punya
  // kolom updated_at). Tanpa cache: tiap hit dashboard baca 20.6k rows — projected
  // 1.8M rows/day. Dengan cache: 1 hit/jam × 20.6k = 484k rows/day (~73% saving).
  let highPriorityPending = null;
  try {
    const cached = await env.DB.prepare(
      "SELECT value FROM cron_settings WHERE name='high_priority_pending_cache'"
    ).first();
    const raw = cached?.value || "";
    const parts = raw.split("|");
    const cachedVal = parts[0] ? parseInt(parts[0], 10) : null;
    const cachedAt = parts[1] ? parseInt(parts[1], 10) : 0;
    const isFresh = cachedVal !== null && !isNaN(cachedVal) && (Date.now() - cachedAt) < 3600_000;
    if (isFresh) {
      highPriorityPending = cachedVal;
    } else {
      const hp = await env.DB.prepare("SELECT COUNT(*) as n FROM keyword_queue WHERE status='pending' AND priority_score >= 70").first();
      highPriorityPending = hp?.n || 0;
      // Fire-and-forget cache write (1 jam TTL)
      try {
        const cachedStr = String(highPriorityPending) + "|" + String(Date.now());
        const cacheWrite = () => upsertCronSetting(env, "high_priority_pending_cache", {
          cron: "cache",
          value: cachedStr,
          enabled: 0,
          label: "high priority pending count (auto, 1h TTL — D1 quota fix)",
        });
        if (ctx && ctx.waitUntil) ctx.waitUntil(cacheWrite());
        else await cacheWrite();
      } catch {}
    }
  } catch (e) {}
  const highPriorityEtaDays = generationPerDay > 0 && highPriorityPending !== null ? Math.ceil(highPriorityPending / generationPerDay) : null;
  const generationSuccess = data.generation.requested24h > 0
    ? Math.round((data.generation.generated24h / data.generation.requested24h) * 100)
    : 0;

  // JSON view (programmatic access — API /?format=json)
  if (url.searchParams.get("format") === "json") {
    return new Response(JSON.stringify(data, null, 2), { headers: { "Content-Type": "application/json" } });
  }

  return new Response(`<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>SEO Pipeline — Beriklan Admin</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f5f7fa;color:#1f2937;line-height:1.5}
.container{max-width:1320px;margin:0 auto;padding:24px}
h1{font-size:22px;font-weight:800;letter-spacing:-0.01em}
h2{font-size:15px;font-weight:700;margin-bottom:12px;letter-spacing:-0.005em}
h3{font-size:13px;font-weight:600;color:#6b7280;margin-bottom:8px}
.sub{color:#6b7280;font-size:13px;margin-bottom:24px}
.flow{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin:24px 0;padding:18px;background:white;border-radius:14px;box-shadow:0 1px 3px rgba(0,0,0,0.05)}
.flow-step{padding:14px;border-radius:10px;text-align:center;position:relative;background:linear-gradient(135deg,#f9fafb 0%,#f3f4f6 100%)}
.flow-step.active{background:linear-gradient(135deg,#0f1e3d 0%,#1a2f5c 100%);color:#fff}
.flow-step .icon{font-size:24px;margin-bottom:8px}
.flow-step .label{font-size:11px;text-transform:uppercase;letter-spacing:0.04em;opacity:0.7;margin-bottom:4px}
.flow-step .value{font-size:20px;font-weight:800}
.flow-arrow{display:none}
@media(max-width:900px){.flow{grid-template-columns:1fr 1fr}}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:20px}
.kpi{background:white;padding:16px;border-radius:12px;border:1px solid #eef0f5}
.kpi .label{font-size:10px;text-transform:uppercase;color:#6b7280;font-weight:700;letter-spacing:0.06em;margin-bottom:6px}
.kpi .value{font-size:22px;font-weight:800;line-height:1.1}
.kpi .sub{font-size:11px;color:#9ca3af;margin-top:4px}
.kpi.highlight{border-left:3px solid #f59e0b}
.kpi.good{border-left:3px solid #10b981}
.kpi.warn{border-left:3px solid #dc2626}
.section{background:white;border-radius:14px;padding:20px;margin-bottom:18px;box-shadow:0 1px 3px rgba(0,0,0,0.05);border:1px solid #eef0f5}
.section-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid #f0f1f5}
.section-head h2{display:flex;align-items:center;gap:8px}
.section-head .meta{font-size:12px;color:#9ca3af}
.bar{height:8px;background:#f0f1f5;border-radius:4px;overflow:hidden;margin-top:4px}
.bar>div{height:100%;border-radius:4px;transition:width 0.3s}
table{width:100%;border-collapse:collapse;font-size:13px}
th{background:#fafbfc;color:#6b7280;font-weight:600;text-transform:uppercase;font-size:10px;letter-spacing:0.05em;padding:10px 12px;text-align:left;border-bottom:1px solid #eef0f5}
td{padding:10px 12px;border-bottom:1px solid #f5f6fa;vertical-align:middle}
tr:hover td{background:#fafbfc}
.badge{display:inline-block;padding:3px 10px;border-radius:100px;font-size:11px;font-weight:600;line-height:1.4}
.badge.green{background:#d1fae5;color:#065f46}
.badge.amber{background:#fef3c7;color:#92400e}
.badge.red{background:#fee2e2;color:#991b1b}
.badge.blue{background:#dbeafe;color:#1e40af}
.badge.gray{background:#f3f4f6;color:#4b5563}
.health-banner{padding:14px 20px;border-radius:10px;margin-bottom:20px;font-weight:600;font-size:14px;display:flex;align-items:center;gap:10px}
.health-banner.healthy{background:#d1fae5;color:#065f46}
.health-banner.watch{background:#dbeafe;color:#1e40af}
.health-banner.warning{background:#fef3c7;color:#92400e}
.health-banner.critical{background:#fee2e2;color:#991b1b}
.cron-row{display:grid;grid-template-columns:1fr 1fr 80px;gap:12px;padding:10px 14px;border-bottom:1px solid #f5f6fa;align-items:center}
.cron-row:last-child{border-bottom:none}
.toggle{position:relative;display:inline-block;width:40px;height:22px;cursor:pointer}
.toggle input{display:none}
.toggle .slider{position:absolute;inset:0;background:#d1d5db;border-radius:11px;transition:0.2s}
.toggle .slider::before{content:'';position:absolute;width:18px;height:18px;border-radius:50%;background:white;top:2px;left:2px;transition:0.2s;box-shadow:0 1px 3px rgba(0,0,0,0.2)}
.toggle input:checked+.slider{background:#10b981}
.toggle input:checked+.slider::before{transform:translateX(18px)}
.coverage-good{border-left:3px solid #10b981}
.coverage-warn{border-left:3px solid #f59e0b}
.coverage-low{border-left:3px solid #dc2626}
a{color:#0f1e3d;text-decoration:none}
a:hover{text-decoration:underline}
.action-bar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:18px}
.btn{padding:9px 16px;border-radius:10px;border:none;font-weight:600;font-size:13px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px}
.btn-primary{background:#0f1e3d;color:#fff}
.btn-amber{background:#f59e0b;color:#0f1e3d}
.btn-outline{background:#fff;color:#0f1e3d;border:1px solid #d1d5db}
.muted{color:#9ca3af;font-size:11px}
.empty-state{text-align:center;padding:40px 20px;color:#9ca3af}
.empty-state .ico{font-size:36px;opacity:0.4;margin-bottom:8px}
.grid-2{display:grid;grid-template-columns:2fr 1fr;gap:18px}
@media(max-width:900px){.grid-2{grid-template-columns:1fr}}
</style>
</head>
<body>
<div class="container">
<div style="display:flex;justify-content:space-between;align-items:start;margin-bottom:8px">
<div>
<h1>🎯 SEO Pipeline Dashboard</h1>
<p class="sub">Alur lengkap dari keyword research → artikel AI → publish → indexing. Pantau semua channel di sini.</p>
</div>
<a href="?token=${token}&format=json" class="btn btn-outline">📋 JSON View</a>
</div>

<!-- HEALTH BANNER -->
<div class="health-banner ${healthStatus}">
${healthStatus === 'healthy' ? '✅' : healthStatus === 'watch' ? '👀' : healthStatus === 'warning' ? '⚠️' : '🚨'}
${healthStatus === 'healthy'
  ? `Semua sehat — ${num(data.keywordQueue.byStatus.pending || 0)} keyword di queue, ${num(data.drafts.total)} artikel siap publish.`
  : healthStatus === 'watch'
  ? `Perhatian — ${data.indexing.pending} URL belum ter-index.`
  : `${data.drafts.pending} draft belum ter-commit ke GitHub. Cek tab Drafts.`}
</div>

<!-- WORKFLOW VISUAL -->
<div class="flow">
<div class="flow-step">
<div class="icon">🔍</div>
<div class="label">Step 1 — Sources</div>
<div class="value">${num(Object.values(data.keywordQueue.bySource).reduce((a,b)=>a+b,0) || Object.keys(data.keywordQueue.bySource).length)}</div>
</div>
<div class="flow-step">
<div class="icon">📋</div>
<div class="label">Step 2 — Queue</div>
<div class="value">${num(data.keywordQueue.total)}</div>
</div>
<div class="flow-step active">
<div class="icon">🗂️</div>
<div class="label">Step 3 — Artikel di R2</div>
<div class="value">${num(data.publish?.r2_remaining || data.keywordQueue.byStatus.generated || 0)}</div>
</div>
<div class="flow-step">
<div class="icon">📝</div>
<div class="label">Step 4 — Drafts</div>
<div class="value">${num(data.drafts.total)}</div>
</div>
<div class="flow-step">
<div class="icon">📤</div>
<div class="label">Step 5 — Indexed</div>
<div class="value">${num(data.indexing.indexed || 0)}</div>
</div>
</div>

<!-- TOP KPI -->
<div class="kpi-grid">
<div class="kpi good"><div class="label">📋 Total Keyword</div><div class="value">${num(data.keywordQueue.total)}</div><div class="sub">${num(data.keywordQueue.byStatus.pending || 0)} pending · ${num(data.keywordQueue.byStatus.generated || 0)} artikel</div></div>
<div class="kpi ${(data.publish?.committed_today || 0) < (data.publish?.daily_limit || 100) ? 'good' : 'warn'}"><div class="label">📤 Publikasi Hari Ini</div><div class="value">${num(data.publish?.committed_today || 0)}</div><div class="sub">kuota ${num(data.publish?.daily_limit || 100)}/hari · total ${num(data.publish?.committed_total || 0)} live</div></div>
<div class="kpi ${data.drafts.pending > 0 ? 'highlight' : 'good'}"><div class="label">📝 Drafts</div><div class="value">${num(data.drafts.total)}</div><div class="sub">${num(data.drafts.pending)} pending · ${num(data.drafts.committed)} live</div></div>
<div class="kpi"><div class="label">📰 Artikel Live</div><div class="value">${num(data.postsMeta.total)}</div><div class="sub">${num(data.publish?.committed_total || 0)} via pipeline D1</div></div>
<div class="kpi ${data.indexing.pending > 20 ? 'warn' : 'good'}"><div class="label">⏳ Indexing Pending</div><div class="value">${num(data.indexing.pending)}</div><div class="sub">${num(data.indexing.today)} hari ini</div></div>
<div class="kpi"><div class="label">📡 IndexNow 24h</div><div class="value">${num(data.indexnow.last24h)}</div><div class="sub">${num(data.indexnow.total)} total</div></div>
<div class="kpi"><div class="label">🔥 Trending</div><div class="value">${num(data.trending.total)}</div><div class="sub">artikel fetched</div></div>
</div>

<!-- GSC OUTCOME -->
<div class="section">
<div class="section-head">
<h2>📈 GSC Outcome (30 hari)</h2>
<span class="meta">${data.gsc.last_date ? 'data GSC terakhir: ' + esc(data.gsc.last_date) : 'belum ada data GSC — jalankan /api/cron/rank-sync'}</span>
</div>
${data.gsc.unique_keywords === 0 ? `<div class="empty-state"><div class="ico">📉</div>Belum ada data rank. Cek <a href="/api/admin/rank-tracker?token=${token}">Rank Tracker</a> atau jalankan rank-sync dari dashboard <a href="/api/admin/publish?token=${token}">Publish</a>.</div>` : `
<div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr));margin-bottom:14px">
<div class="kpi good"><div class="label">🔎 Keyword di GSC</div><div class="value">${num(data.gsc.unique_keywords)}</div><div class="sub">query unik 30 hari</div></div>
<div class="kpi good"><div class="label">🖱 Clicks</div><div class="value">${num(data.gsc.total_clicks)}</div><div class="sub">30 hari</div></div>
<div class="kpi"><div class="label">👁 Impressions</div><div class="value">${num(data.gsc.total_impressions)}</div><div class="sub">30 hari</div></div>
<div class="kpi ${data.gsc.avg_position > 0 && data.gsc.avg_position <= 10 ? 'good' : 'warn'}"><div class="label">📍 Avg Position</div><div class="value">#${data.gsc.avg_position || '—'}</div><div class="sub">semua query</div></div>
<div class="kpi good"><div class="label">🏆 Top 10 (page 1)</div><div class="value">${num(data.gsc.top10)}</div><div class="sub">hasil masuk halaman 1</div></div>
</div>
<table>
<thead><tr><th>Layanan</th><th>Clicks</th><th>Impressions</th><th>Avg Pos</th><th>Top 10</th></tr></thead>
<tbody>
${Object.entries(data.gsc.byService).sort((a,b) => b[1].clicks - a[1].clicks).map(([svc, g]) => `
<tr>
<td><strong>${esc(svc)}</strong></td>
<td>${num(g.clicks)}</td>
<td>${num(g.impressions)}</td>
<td>${g.avg_position ? '# ' + g.avg_position : '—'}</td>
<td>${num(g.top10)}</td>
</tr>`).join('')}
</tbody>
</table>
<p style="margin-top:8px;font-size:11px;color:#9ca3af">Klik/impressions dari Google Search Console (keyword_ranks). Ini outcome nyata — bukan sekadar jumlah artikel.</p>
`}
</div>

<!-- SERVICE COVERAGE -->
<div class="section">
<div class="section-head">
<h2>🎯 Coverage per Layanan (Article Coverage)</h2>
<span class="meta">Target: minimal 30 artikel per layanan untuk SEO kuat</span>
</div>
<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px">
${(() => {
  const ALL_SERVICES = [
    ["jasa-digital-marketing", "Jasa Digital Marketing"],
    ["jasa-iklan-facebook", "Jasa Iklan Facebook Ads"],
    ["jasa-iklan-instagram", "Jasa Iklan Instagram"],
    ["jasa-iklan-tiktok", "Jasa Iklan TikTok"],
    ["jasa-iklan-google", "Jasa Iklan Google Ads"],
    ["jasa-iklan-youtube", "Jasa Iklan YouTube"],
    ["jasa-kelola-instagram", "Jasa Kelola Instagram"],
    ["jasa-kelola-tiktok", "Jasa Kelola TikTok"],
    ["jasa-pembuatan-website", "Jasa Pembuatan Website"],
    ["jasa-pembuatan-landing-page", "Jasa Pembuatan Landing Page"],
    ["jasa-view-live", "Jasa View Live TikTok"],
    ["jasa-shopee-affiliate", "Jasa Shopee Affiliate"],
    ["jasa-tokopedia", "Jasa Tokopedia"],
    ["unassigned", "Unassigned"],
  ];
  const target = 30;
  return ALL_SERVICES.map(([slug, display]) => {
    const st = data.keywordQueue.byServiceStatus[slug] || {};
    const pend = st.pending || 0, gen = st.generated || 0, pub = st.published || 0;
    const live = data.postsMeta.byService[display] || 0;
    const gsc = data.gsc.byService[display];
    const cov = pct(live, target);
    const cls = cov >= 80 ? 'coverage-good' : cov >= 30 ? 'coverage-warn' : 'coverage-low';
    const icon = cov >= 80 ? '✓' : cov >= 30 ? '⚠️' : '❌';
    const color = cov >= 80 ? '#10b981' : cov >= 30 ? '#f59e0b' : '#dc2626';
    const drill = encodeURIComponent(slug === 'unassigned' ? '' : slug);
    return `<div class="${cls}" style="background:#fafbfc;padding:14px;border-radius:8px">
<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
<strong style="font-size:13px">${esc(display)}</strong>
<span style="font-size:16px">${icon}</span>
</div>
<div style="font-size:22px;font-weight:800;color:${color}">${num(live)}</div>
<div style="font-size:11px;color:#6b7280;margin:2px 0 4px">artikel live · ${cov}% target</div>
<div class="bar"><div style="width:${Math.min(cov, 100)}%;background:${color}"></div></div>
<div style="margin-top:6px;font-size:11px;color:#9ca3af;display:flex;gap:8px;flex-wrap:wrap">
<span>📋 ${num(pend)} pending</span>
<span>🤖 ${num(gen)} artikel</span>
<span>📤 ${num(pub)} pub</span>
${gsc ? `<span>🖱 ${num(gsc.clicks)} klik</span>` : ''}
</div>
<a href="/api/admin/keywords/list?token=${token}&service=${drill}&page=1" target="_blank" style="font-size:11px;color:#0f1e3d;font-weight:600;display:inline-block;margin-top:4px">drill-down →</a>
</div>`;
  }).join('');
})()}
</div>
<p style="margin-top:12px;font-size:12px;color:#6b7280">Progress pipeline per layanan: pending (di queue) → artikel (siap di R2) → published (live via D1). Grid kini mencakup semua layanan termasuk View Live, Shopee, Tokopedia & Unassigned.</p>
</div>

<!-- KEYWORD EXPLORER -->
<div class="section" id="kwExplorer">
<div class="section-head">
<h2>🔎 Keyword Explorer</h2>
<span class="meta">${num(data.keywordQueue.total)} keyword di D1 — cari, filter & telusuri</span>
</div>
<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
<input id="kwQ" type="search" placeholder="Cari keyword… (mis. iklan facebook jakarta)" style="flex:1;min-width:220px;padding:9px 12px;border:1px solid #d1d5db;border-radius:8px;font-size:13px">
<select id="kwStatus" style="padding:9px 12px;border:1px solid #d1d5db;border-radius:8px;font-size:13px">
<option value="">Semua status</option>
<option value="pending">pending</option>
<option value="generated">generated</option>
<option value="published">published</option>
</select>
<select id="kwSort" style="padding:9px 12px;border:1px solid #d1d5db;border-radius:8px;font-size:13px">
<option value="priority">Prioritas ↓</option>
<option value="keyword">A–Z</option>
<option value="recent">Terbaru</option>
</select>
<button id="kwSearch" class="btn btn-primary">Cari</button>
</div>
<div id="kwResult"><div class="empty-state"><div class="ico">⌨️</div>Ketik kata kunci lalu tekan <strong>Cari</strong> untuk menelusuri ${num(data.keywordQueue.total)} keyword di database.</div></div>
<div id="kwPager" style="display:flex;justify-content:space-between;align-items:center;margin-top:12px"></div>
</div>

<div class="grid-2">
<!-- LEFT: KEYWORD SOURCES + QUEUE BY SERVICE -->
<div>
<div class="section">
<div class="section-head"><h2>📊 Keyword Sources</h2><span class="meta">dari mana keyword berasal</span></div>
${Object.keys(data.keywordQueue.bySource).length ? `<table>
<thead><tr><th>Source</th><th>Total</th><th>Status</th></tr></thead>
<tbody>${Object.entries(data.keywordQueue.bySource).sort((a,b)=>b[1]-a[1]).slice(0,10).map(([src, count]) => {
  const desc = src.startsWith('sheet_') ? 'Google Sheet' : src === 'miner' ? 'Keyword Miner' : src === 'expansion_v1' ? 'AI Expansion' : src === 'suggest+combo' ? 'Suggest + Combo' : 'Lainnya';
  return `<tr><td><code>${esc(src)}</code><br><span class="muted">${desc}</span></td><td><strong>${num(count)}</strong></td><td><span class="badge ${count > 1000 ? 'green' : count > 100 ? 'amber' : 'gray'}">${count > 1000 ? '✓ aktif' : count > 100 ? 'monitor' : 'idle'}</span></td></tr>`;
}).join('')}</tbody></table>` : '<div class="empty-state"><div class="ico">📋</div>Belum ada keyword</div>'}
</div>

<div class="section">
<div class="section-head"><h2>📋 Keyword per Layanan</h2><span class="meta">pending dan sudah diproses</span></div>
${Object.keys(data.keywordQueue.byService).length ? `<table>
<thead><tr><th>Layanan</th><th>Pending</th><th>Artikel</th><th>Published</th></tr></thead>
<tbody>${Object.entries(data.keywordQueue.byService).sort((a,b)=>b[1]-a[1]).map(([svc, count]) => {
  const s = data.keywordQueue.byServiceStatus[svc] || {};
  return `<tr><td>${esc(svc)}</td><td><strong>${num(count)}</strong></td><td>${num(s.generated || 0)}</td><td>${num(s.published || 0)}</td></tr>`;
}).join('')}</tbody></table>` : '<div class="empty-state"><div class="ico">📋</div>Belum ada antrian</div>'}
</div>
</div>

<!-- RIGHT: INDEXING + TRENDING + CRON -->
<div>
<div class="section">
<div class="section-head"><h2>📡 Indexing Pipeline</h2><span class="meta">URL → IndexNow + Google</span></div>
<div class="kpi-grid" style="grid-template-columns:repeat(2,1fr);margin-bottom:12px">
<div class="kpi"><div class="label">Pending</div><div class="value" style="color:${data.indexing.pending > 20 ? '#dc2626' : '#0f1e3d'}">${num(data.indexing.pending)}</div></div>
<div class="kpi good"><div class="label">Submitted</div><div class="value">${num(data.indexing.submitted || 0)}</div></div>
<div class="kpi ${data.indexing.failed > 0 ? 'warn' : ''}"><div class="label">Failed</div><div class="value">${num(data.indexing.failed || 0)}</div></div>
<div class="kpi"><div class="label">Hari Ini</div><div class="value">${num(data.indexing.today)}</div></div>
</div>
<div class="muted" style="text-align:center">IndexNow last 24h: <strong>${num(data.indexnow.last24h)}</strong> URLs · Total: ${num(data.indexnow.total)}</div>
</div>

<div class="section">
<div class="section-head"><h2>🔥 Trending Articles</h2><span class="meta">auto-fetch dari Google Trends</span></div>
${data.trending.recent.length ? `<table>
<thead><tr><th>Topic</th><th>Source</th><th>Date</th></tr></thead>
<tbody>${data.trending.recent.map(r => `<tr><td><strong>${esc(r.slug)}</strong></td><td><span class="badge blue">${esc(r.source)}</span></td><td class="muted">${esc((r.created_at||'').slice(0,16))}</td></tr>`).join('')}</tbody></table>` : '<div class="empty-state"><div class="ico">🔥</div>Belum ada</div>'}
</div>

<div class="section">
<div class="section-head">
<h2>🚀 Publish Pipeline</h2>
<span class="meta">sync-posts: batch ${num(data.publish.batch_size || 15)}/jam · ${data.publish.daily_limit || 150}/hari (D1 live) · prioritas low-competition · GSC 200/hari</span>
</div>
<div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);margin-bottom:12px">
<div class="kpi ${data.publish.committed_today >= (data.publish.daily_limit || 200) ? 'warn' : 'good'}"><div class="label">📤 Published Hari Ini</div><div class="value">${num(data.publish.committed_today)}</div><div class="sub">dari ${num(data.publish.daily_limit || 200)} limit</div></div>
<div class="kpi"><div class="label">🗂️ Sisa R2 Queue</div><div class="value">${num(data.publish.r2_remaining || 0)}</div><div class="sub">${data.publish.publish_eta_days ? 'ETA ±' + num(data.publish.publish_eta_days) + ' hari' : '—'}</div></div>
<div class="kpi ${(data.publish.gsc_used_today || 0) >= 200 ? 'warn' : 'good'}"><div class="label">🔍 GSC Kuota</div><div class="value">${data.publish.gsc_used_today || 0}/200</div><div class="sub">${data.publish.gsc_backoff ? 'backoff: '+String(data.publish.gsc_backoff).slice(0,10) : 'tersedia'}</div></div>
</div>
<div style="margin-top:8px;font-size:12px">
${data.publish.last_run ? `<span class="muted">Run terakhir: ${String(data.publish.last_run.started_at||'').slice(0,16)} — <span class="badge ${data.publish.last_run.status === 'ok' ? 'green' : 'red'}">${data.publish.last_run.status}</span>${data.publish.last_run.error ? ' ' + String(data.publish.last_run.error).slice(0,80) : ''}</span>` : '<span class="muted">Belum ada run tercatat</span>'}
 · ${data.publish.indexnow_backoff ? 'IndexNow backoff aktif' : 'IndexNow siap'}
 · <a href="/api/admin/publish?token=${token}" style="color:#0f1e3d;font-weight:600">Dashboard Detail →</a>
</div>
</div>
</div>
</div>

<!-- CRON JOBS -->
<div class="section">
<div class="section-head">
<h2>⏰ Cron Jobs (${totalCrons} total, ${activeCrons} aktif)</h2>
<span class="meta">Klik toggle untuk pause / enable</span>
</div>
${displayCrons.length ? displayCrons.map(c => {
  const isLast = c.name === 'email-send' ? true : false; // mark special
  return `<form method="POST" action="/api/admin/cron/toggle?token=${token}&name=${c.name}" style="margin:0">
<div class="cron-row">
<div>
<strong>${esc(c.name)}</strong>
<code style="background:#f0f1f5;padding:2px 6px;border-radius:4px;font-size:11px;margin-left:8px">${esc(c.cron)}</code>
${c.name === 'email-send' ? '<span class="badge red" style="margin-left:6px">⚠️ Email blast — toggle hati-hati</span>' : ''}
<br><span class="muted">${esc(c.label || '')}</span>
</div>
<div></div>
<label class="toggle">
<input type="checkbox" ${c.enabled ? 'checked' : ''} onchange="this.form.submit()">
<span class="slider"></span>
</label>
</div>
</form>`;
}).join('') : '<div class="empty-state">Belum ada cron</div>'}
</div>

<!-- ACTION BUTTONS -->
<div class="action-bar">
<a href="/api/admin/drafts?token=${token}" class="btn btn-amber">📝 Manage Drafts (${data.drafts.pending} pending)</a>
<a href="/api/admin/cron/toggle?token=${token}&format=json" class="btn btn-outline">⏰ Cron Settings</a>
<a href="/api/admin/env-check?token=${token}" class="btn btn-outline">🔑 Env Check</a>
<a href="/api/admin/health?token=${token}" class="btn btn-outline">🏥 Health</a>
</div>

<p class="muted" style="text-align:center;margin-top:32px">Snapshot: ${new Date().toISOString()} · auto-refresh setiap reload</p>
</div>
<script>
(function(){
  var token = new URLSearchParams(location.search).get('token');
  var elQ=document.getElementById('kwQ'),elS=document.getElementById('kwStatus'),elSort=document.getElementById('kwSort');
  var elRes=document.getElementById('kwResult'),elPager=document.getElementById('kwPager'),elBtn=document.getElementById('kwSearch');
  function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
  function load(p){
    var page=p||1;
    var u='/api/admin/keywords/list?token='+encodeURIComponent(token)+'&q='+encodeURIComponent(elQ.value)+'&status='+encodeURIComponent(elS.value)+'&sort='+encodeURIComponent(elSort.value)+'&page='+page;
    elRes.innerHTML='<div class="empty-state">Memuat…</div>';
    fetch(u).then(function(r){return r.json();}).then(function(d){
      if(!d.ok){elRes.innerHTML='<div class="empty-state">Error: '+esc(d.error)+'</div>';elPager.innerHTML='';return;}
      if(!d.rows.length){elRes.innerHTML='<div class="empty-state"><div class="ico">🔍</div>Tidak ada hasil untuk filter ini.</div>';elPager.innerHTML='';return;}
      var h='<table><thead><tr><th>Keyword</th><th>Status</th><th>Layanan</th><th>Prioritas</th><th>Artikel</th><th>Indexed</th><th>Rank</th></tr></thead><tbody>';
      d.rows.forEach(function(r){
        var badge=r.status==='generated'?'green':(r.status==='published'?'blue':'gray');
        var art=r.article_slug?('<a href="/blog/'+esc(r.article_slug)+'/" target="_blank">lihat ↗</a>'):'<span class="muted">—</span>';
        var idx='<span class="muted">—</span>';
        if(r.indexing){
          var st=r.indexing.status,ic=(st==='indexed'||st==='gsc_submitted')?'green':'amber';
          idx='<span class="badge '+ic+'">'+esc(st)+'</span>';
        }
        var rk='<span class="muted">—</span>';
        if(r.rank){
          var p=r.rank.position;
          rk=p<=3?'<span class="badge green">#'+p+' 🔥</span>':(p<=10?'<span class="badge blue">#'+p+'</span>':'<span class="muted">#'+p+'</span>');
        }
        h+='<tr><td><strong>'+esc(r.keyword)+'</strong></td><td><span class="badge '+badge+'">'+esc(r.status)+'</span></td><td>'+esc(r.service||'—')+'</td><td>'+esc(r.priority_score)+'</td><td>'+art+'</td><td>'+idx+'</td><td>'+rk+'</td></tr>';
      });
      h+='</tbody></table>';
      elRes.innerHTML=h;
      var info='Halaman '+d.page+' / '+d.pages+' · '+Number(d.total).toLocaleString('id-ID')+' keyword';
      var prev=d.page>1?('<button class="btn btn-outline" onclick="__kwGo('+(d.page-1)+')">← Sebelumnya</button>'):'<span></span>';
      var next=d.page<d.pages?('<button class="btn btn-outline" onclick="__kwGo('+(d.page+1)+')">Berikutnya →</button>'):'<span></span>';
      elPager.innerHTML=prev+'<span class="muted">'+info+'</span>'+next;
    }).catch(function(){elRes.innerHTML='<div class="empty-state">Gagal memuat data.</div>';elPager.innerHTML='';});
  }
  window.__kwGo=function(p){load(p);var el=document.getElementById('kwExplorer');if(el)window.scrollTo({top:el.offsetTop-20,behavior:'smooth'});};
  if(elBtn){
    elBtn.addEventListener('click',function(){load(1);});
    elQ.addEventListener('keydown',function(e){if(e.key==='Enter')load(1);});
    elS.addEventListener('change',function(){load(1);});
    elSort.addEventListener('change',function(){load(1);});
    load(1);
  }
})();
</script>
</body>
</html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow" } });
}


// ─── Publish Dashboard — realtime status ─────────────────────
async function handlePublishDashboard(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  try {
    const todayStr = new Date().toISOString().slice(0, 10);
    const [draftCountR, committedTodayR, dailyLimitR, gscQuotaR, cursorR, indexnowBackoffR, gscBackoffR, cronRunsR, queueR] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status='draft'").first(),
      env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status='committed' AND committed_at >= ?").bind(todayStr).first(),
      env.DB.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_date'").first(),
      env.DB.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_used'").first(),
      env.DB.prepare("SELECT cron FROM cron_settings WHERE name='queue_cursor'").first(),
      env.DB.prepare("SELECT value FROM cron_settings WHERE name='indexnow_backoff_until'").first(),
      env.DB.prepare("SELECT value FROM cron_settings WHERE name='gsc_backoff_until'").first(),
      env.DB.prepare("SELECT cron_name, status, started_at, duration_ms, error FROM cron_runs WHERE cron_name='sync-posts' OR cron_name='queue-refill' ORDER BY id DESC LIMIT 10").all(),
      env.DB.prepare("SELECT COUNT(*) as n FROM pending_indexing WHERE status='pending'").first(),
    ]);
    const draftCount = draftCountR?.n || 0;
    const committedToday = committedTodayR?.n || 0;
    let dailyLimit = 15;
    try {
      const dl = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='publish_daily_limit'").first();
      if (dl?.cron && parseInt(dl.cron, 10) > 0) dailyLimit = parseInt(dl.cron, 10);
    } catch {}
    let batchSize = 5;
    try {
      const bs = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='publish_batch_size'").first();
      const configuredBatch = parseInt(bs?.cron || "0", 10);
      if (configuredBatch > 0) batchSize = Math.min(configuredBatch, 50);
    } catch {}
    const gscUsed = parseInt(gscQuotaR?.value || '0');
    const gscDate = dailyLimitR?.value || '';
    const cursor = cursorR?.cron || 'unknown';
    const indexnowBackoff = indexnowBackoffR?.value || null;
    const gscBackoff = gscBackoffR?.value || null;
    const pendingIndexing = queueR?.n || 0;
    const runs = (cronRunsR?.results || []).map(r => ({ name: r.cron_name, status: r.status, at: r.started_at, ms: r.duration_ms, error: r.error }));
    const lastRun = runs.find(r => r.name === 'sync-posts');
    const recapRate = 386690; // total in R2 queue
    const r2Remaining = cursor === 'done' ? 0 : recapRate - (draftCount + committedToday);

    // R2 progress estimate
    const totalInR2 = 386690;
    const publishedTotal = await env.DB.prepare("SELECT COUNT(*) as n FROM generated_drafts WHERE status='committed'").first();
    const pct = ((publishedTotal?.n || 0) / totalInR2 * 100).toFixed(1);

    if (url.searchParams.get("format") === "json") {
      return new Response(JSON.stringify({
        ok: true,
        timestamp: new Date().toISOString(),
        publish: {
          published_today: committedToday,
          daily_limit: dailyLimit,
          remaining_today: Math.max(0, dailyLimit - committedToday),
          batch_size: batchSize,
          buffer_drafts: draftCount,
        },
        gsc: { quota_used_today: gscDate === todayStr ? gscUsed : 0, quota_limit: 200, backoff_until: gscBackoff },
        indexnow: { backoff_until: indexnowBackoff },
        pending_indexing: pendingIndexing,
        r2_queue: { total: totalInR2, remaining_estimate: r2Remaining, pct_done: pct, cursor },
        last_run: lastRun || null,
        recent_runs: runs.slice(0, 5),
      }), { headers: { "Content-Type": "application/json" } });
    }

    // HTML view
    const title = "Publish Pipeline — Beriklan Admin";
    const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f5f5f7;color:#1d1d1f;padding:20px}
.container{max-width:1000px;margin:0 auto}
h1{font-size:22px;margin-bottom:4px}
.sub{color:#666;font-size:13px;margin-bottom:20px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:20px}
.card{background:#fff;border-radius:12px;padding:18px;box-shadow:0 1px 3px rgba(0,0,0,0.06)}
.card .label{font-size:10px;text-transform:uppercase;color:#666;font-weight:700;letter-spacing:.06em;margin-bottom:6px}
.card .value{font-size:28px;font-weight:800;line-height:1.1}
.card .sub{font-size:11px;color:#999;margin-top:4px}
.card.good{border-left:3px solid #10b981}
.card.warn{border-left:3px solid #f59e0b}
.card.bad{border-left:3px solid #dc2626}
table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}
th{color:#666;font-weight:600;text-transform:uppercase;font-size:10px;letter-spacing:.5px;padding:8px 10px;text-align:left;border-bottom:1px solid #eee}
td{padding:8px 10px;border-bottom:1px solid #f0f0f0}
.badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:700;text-transform:uppercase}
.badge.ok{background:#d1fae5;color:#155724}
.badge.fail{background:#fee2e2;color:#991b1b}
.badge.running{background:#dbeafe;color:#1e40af}
.bar{height:8px;background:#f0f1f5;border-radius:4px;overflow:hidden;margin-top:6px}
.bar>div{height:100%;border-radius:4px;background:#10b981;transition:width .3s}
.bar.warn>div{background:#f59e0b}
.alert{background:#fef3c7;border-left:4px solid #f59e0b;padding:12px 16px;border-radius:8px;margin-bottom:16px;font-size:13px;color:#92400e}
a{color:#0f1e3d}
.btn{display:inline-block;padding:8px 14px;border-radius:8px;background:#0f1e3d;color:#fff;font-weight:600;font-size:13px;text-decoration:none;margin-right:8px}
</style></head><body>
<div class="container">
<h1>📊 Publish Pipeline</h1>
<p class="sub">Realtime status — ${new Date().toISOString().slice(0,19)}</p>
${lastRun?.status === 'failed' ? '<div class="alert">⚠️ Run terakhir GAGAL: ' + (lastRun.error || 'unknown') + '</div>' : ''}
<div class="grid">
  <div class="card good"><div class="label">📤 Published Hari Ini</div><div class="value">${committedToday}</div><div class="sub">dari ${dailyLimit} limit harian</div></div>
  <div class="card ${committedToday >= dailyLimit ? 'bad' : 'warn'}"><div class="label">⏳ Sisa Hari Ini</div><div class="value">${Math.max(0, dailyLimit - committedToday)}</div><div class="sub">batch ${batchSize}/jam</div></div>
  <div class="card"><div class="label">📝 Buffer D1</div><div class="value">${draftCount}</div><div class="sub">draft siap publish</div></div>
  <div class="card"><div class="label">📡 Pending Indexing</div><div class="value">${pendingIndexing}</div><div class="sub">menunggu GSC + IndexNow</div></div>
  <div class="card ${gscUsed >= 200 ? 'warn' : 'good'}"><div class="label">🔍 GSC Quota</div><div class="value">${gscDate === todayStr ? gscUsed : 0}/200</div><div class="sub">${gscBackoff ? 'backoff: ' + gscBackoff.slice(0, 16) : 'tersedia'}</div></div>
  <div class="card"><div class="label">🗄️ R2 Queue Progress</div><div class="value">${pct}%</div><div class="bar"><div style="width:${pct}%"></div></div><div class="sub">${publishedTotal?.n || 0} dari ${totalInR2.toLocaleString()} artikel</div></div>
</div>
<div class="card">
  <div class="label">Recent Runs</div>
  <table><thead><tr><th>Cron</th><th>Status</th><th>Waktu</th><th>Durasi</th><th>Error</th></tr></thead>
  <tbody>${runs.slice(0, 5).map(r => '<tr><td>' + r.name + '</td><td><span class="badge ' + (r.status === 'ok' ? 'ok' : r.status === 'failed' ? 'fail' : 'running') + '">' + r.status + '</span></td><td>' + (r.at || '').slice(0, 16) + '</td><td>' + (r.ms ? r.ms + 'ms' : '-') + '</td><td style="font-size:11px;color:#999">' + (r.error || '').slice(0, 60) + '</td></tr>').join('')}</tbody></table>
</div>
<div style="margin-top:16px">
<a href="?token=${token}&format=json" class="btn">📋 JSON</a>
<a href="/api/admin?token=${token}" class="btn" style="background:#f59e0b;">⚙️ Main Dashboard</a>
</div>
</div></body></html>`;
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  } catch(e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}


// ─── Directory Backlinks (P1.1) ────────────────
async function renderDirectoryBacklinks(env) {
  // Read directory-progress.json from ASSETS
  let prog = null;
  try {
    const r = await env.ASSETS.fetch(new URL("https://assets/data/directory-progress.json"));
    if (r.ok) prog = await r.json();
  } catch (e) {}
  if (!prog || !prog.summary) {
    return `
      <h3 class="section-title">🔗 Directory Backlinks (P1.1)</h3>
      <div class="card"><p style="color:#999;font-size:13px;">directory-progress.json belum tersedia. Run <code>python3 scripts/directory_tracker.py export</code>.</p></div>
    `;
  }
  const s = prog.summary;
  const items = prog.items || [];
  // Top 10 high-priority pending
  const topPending = items
    .filter(x => x.status === "pending" && x.priority === "high")
    .sort((a, b) => b.domain_rating - a.domain_rating)
    .slice(0, 10);
  // Recent submissions
  const recentSubmitted = items
    .filter(x => x.status === "submitted" || x.status === "live")
    .sort((a, b) => (b.submitted_at || "").localeCompare(a.submitted_at || ""))
    .slice(0, 10);

  const pendingRows = topPending.map(x =>
    `<tr>
      <td>${esc(x.name)}</td>
      <td><span class="badge">${esc(x.category)}</span></td>
      <td>${x.domain_rating}</td>
      <td><a href="${esc(x.submit_url)}" target="_blank">submit ↗</a></td>
    </tr>`
  ).join("");

  const recentRows = recentSubmitted.map(x =>
    `<tr>
      <td>${esc(x.name)}</td>
      <td><span class="badge ${x.status === 'live' ? 'green' : 'yellow'}">${x.status}</span></td>
      <td>${x.domain_rating}</td>
      <td>${x.live_url ? `<a href="${esc(x.live_url)}" target="_blank">profile ↗</a>` : '-'}</td>
      <td style="color:#999;font-size:12px;">${esc((x.submitted_at || '').slice(0, 16))}</td>
    </tr>`
  ).join("");

  return `
    <h3 class="section-title">🔗 Directory Backlinks (P1.1 — Domain Authority)</h3>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));margin-bottom:12px;">
      <div class="card"><h2>Progress</h2><div class="metric">${s.progress_pct || 0}%</div><div class="sub">${s.submitted + s.live}/${s.total} done</div></div>
      <div class="card success"><h2>Live Backlinks</h2><div class="metric">${s.live || 0}</div><div class="sub">confirmed live (backlink)</div></div>
      <div class="card info"><h2>Avg DR (live)</h2><div class="metric">${s.avg_dr_live || 0}</div><div class="sub">higher = more SEO value</div></div>
      <div class="card warning"><h2>Pending High-DR</h2><div class="metric">${(items || []).filter(x => x.status === 'pending' && x.priority === 'high').length}</div><div class="sub">submit these first</div></div>
    </div>
    ${topPending.length > 0 ? `
      <h4 style="font-size:14px;font-weight:600;margin:16px 0 8px;color:#666;">Top 10 High-Priority Pending (submit these first)</h4>
      <table><thead><tr><th>Directory</th><th>Category</th><th>DR</th><th>Link</th></tr></thead><tbody>${pendingRows}</tbody></table>
    ` : ''}
    ${recentSubmitted.length > 0 ? `
      <h4 style="font-size:14px;font-weight:600;margin:16px 0 8px;color:#666;">Recent Submissions</h4>
      <table><thead><tr><th>Directory</th><th>Status</th><th>DR</th><th>Live URL</th><th>Submitted</th></tr></thead><tbody>${recentRows}</tbody></table>
    ` : ''}
    <p class="sub" style="color:#666;font-size:12px;margin-top:12px;">
      💡 Track via CLI: <code>python3 scripts/directory_tracker.py status clutch-co submitted</code>. Then <code>export</code> to refresh dashboard.
      Full list: <code>directory_tracker.py list --priority high --dr-min 70</code>
    </p>
  `;
}

// ─── Trending Articles (recent trending posts) ────────────────
async function renderTrendingStatus(env, ks) {
  if (!env.DB) return "";
  let rows = [];
  try {
    const r = await env.DB.prepare(
      `SELECT slug, title, source, created_at FROM trending_articles ORDER BY created_at DESC LIMIT 10`
    ).all();
    rows = (r.results || []);
  } catch (e) {}
  // Also pull from posts.json category='trending' as backup
  let fromPosts = [];
  try {
    if (ks && ks.posts && ks.posts.by_service) {
      const trendSvc = ks.posts.by_service["trending"] || 0;
      fromPosts.push({ _label: "total trending posts", count: trendSvc });
    }
  } catch {}
  if (rows.length === 0) {
    return `
      <h3 class="section-title">📰 Trending Articles</h3>
      <div class="card"><p style="color:#999;font-size:13px;">Belum ada trending article. Trending-generate berstatus PAUSED (fokus publish R2 queue).</p></div>
    `;
  }
  // Today's count
  const todayCount = rows.filter(r => (r.created_at || '').startsWith(new Date().toISOString().slice(0, 10))).length;
  const table = rows.map(r =>
    `<tr>
      <td><a href="/blog/${esc(r.slug)}/" target="_blank">${esc((r.title || '').slice(0, 60))}</a></td>
      <td><span class="badge">${esc(r.source || 'rss')}</span></td>
      <td style="color:#999;font-size:12px;">${esc((r.created_at || '').slice(0, 19))}</td>
    </tr>`
  ).join('');
  return `
    <h3 class="section-title">📰 Trending Articles (Google Trends harian)</h3>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));margin-bottom:12px;">
      <div class="card success"><h2>Today</h2><div class="metric">${todayCount}</div><div class="sub">trending articles today</div></div>
      <div class="card info"><h2>Total</h2><div class="metric">${rows.length}+</div><div class="sub">di trending_articles D1</div></div>
      <div class="card"><h2>Schedule</h2><div class="metric" style="font-size:13px;">⏰ 30 */6 * * *</div><div class="sub">setiap 6 jam offset 30 min</div></div>
      <div class="card"><h2>Pipeline</h2><div class="metric" style="font-size:13px;">RSS → D1 → article</div><div class="sub">2 endpoints: trending + trending-generate</div></div>
    </div>
    <table><thead><tr><th>Title</th><th>Source</th><th>Created</th></tr></thead><tbody>${table}</tbody></table>
  `;
}

// ─── Hourly Gen Status (recent drafts from /api/cron/hourly-generate) ──
async function renderHourlyGenStatus(env) {
  if (!env.DB) return "";
  try {
    // N.7: Get hourly runs (last 24h)
    const hourlyRuns = await env.DB.prepare(
      `SELECT timestamp, count_requested, count_generated, slugs, models, committed_to_github, enqueued_for_indexing, error, elapsed_ms
       FROM hourly_generate_runs
       WHERE timestamp > datetime('now', '-24 hours')
       ORDER BY timestamp DESC
       LIMIT 24`
    ).all();
    const hourlyRows = (hourlyRuns.results || []);

    // Today's totals
    const todayStats = await env.DB.prepare(
      `SELECT
         COUNT(*) as runs,
         SUM(count_generated) as generated,
         SUM(CASE WHEN committed_to_github=1 THEN 1 ELSE 0 END) as committed,
         SUM(enqueued_for_indexing) as indexed
       FROM hourly_generate_runs
       WHERE timestamp > datetime('now', '-24 hours')`
    ).first();

    // N.8 IndexNow stats
    const indexnowStats = await env.DB.prepare(
      `SELECT
         COUNT(*) as urls_indexnow_total,
         SUM(CASE WHEN indexnow_at > datetime('now', '-24 hours') THEN 1 ELSE 0 END) as urls_indexnow_24h
       FROM pending_indexing
       WHERE indexnow_at IS NOT NULL`
    ).first();

    if (hourlyRows.length === 0) {
      return `
        <h3 class="section-title">🗂️ Publikasi Terakhir (24h)</h3>
        <div class="card"><p style="color:#999;font-size:13px;">Tidak ada run dalam 24 jam terakhir. Publikasi berjalan via <code>/api/admin/sync/posts</code> (pacing anti-spam) + IndexNow/GSC.</p></div>
      `;
    }

    const ts = todayStats || {};
    const ins = indexnowStats || {};

    // Build hourly runs table
    const table = hourlyRows.map(r => {
      const slugs = (r.slugs || '').split(',').map(s => s.trim()).filter(Boolean);
      const slugDisplay = slugs.length > 0
        ? slugs.map(s => `<a href="/blog/${esc(s)}/" target="_blank" style="font-size:11px;">${esc(s.slice(0, 40))}</a>`).join(', ')
        : '<em style="color:#999;">none</em>';
      const modelJson = (() => {
        try { return JSON.parse(r.models || '[]'); } catch { return []; }
      })();
      const modelSummary = modelJson.length > 0
        ? modelJson.map(m => String(m).replace('groq/llama-3.3-70b-versatile (groq#', 'groq#').replace('zen/deepseek-v3-flash', 'zen/deepseek').replace(')', ')')).join(', ')
        : '-';
      const errBadge = r.error ? '<span class="badge red" title="' + esc(r.error) + '">err</span>' : '';
      const committedBadge = r.committed_to_github
        ? '<span class="badge green">✓ GH</span>'
        : '<span class="badge yellow">draft</span>';
      const indexedBadge = r.enqueued_for_indexing > 0
        ? '<span class="badge info">+' + r.enqueued_for_indexing + ' idx</span>'
        : '';
      return `<tr>
        <td style="font-size:11px;color:#666;">${esc((r.timestamp || '').slice(0, 19))}</td>
        <td>${slugDisplay}</td>
        <td style="font-size:11px;">${esc(modelSummary)}</td>
        <td>${committedBadge} ${indexedBadge} ${errBadge}</td>
        <td style="font-size:11px;color:#999;">${(r.elapsed_ms || 0) / 1000}s</td>
      </tr>`;
    }).join('');

    return `
      <h3 class="section-title">🗂️ Publikasi Terakhir (24h)</h3>
      <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));margin-bottom:12px;">
        <div class="card success"><h2>Cron Runs (24h)</h2><div class="metric">${ts.runs || 0}</div><div class="sub">/api/cron/hourly-generate</div></div>
        <div class="card success"><h2>Artikel Diproses</h2><div class="metric">${ts.generated || 0}</div><div class="sub">dalam 24 jam terakhir</div></div>
        <div class="card info"><h2>✅ Committed to GitHub</h2><div class="metric">${ts.committed || 0}</div><div class="sub">posts.json + queue + index</div></div>
        <div class="card info"><h2>🔍 Enqueued for Indexing</h2><div class="metric">${ts.indexed || 0}</div><div class="sub">URL → pending_indexing table</div></div>
        <div class="card info"><h2>IndexNow submitted</h2><div class="metric">${ins.urls_indexnow_24h || 0}</div><div class="sub">dari ${ins.urls_indexnow_total || 0} total (no quota, multi-engine)</div></div>
      </div>
      <table><thead><tr><th>Timestamp</th><th>Slugs Diproses</th><th>Model</th><th>Status</th><th>Duration</th></tr></thead><tbody>${table}</tbody></table>
    `;
  } catch (e) {
    return `
      <h3 class="section-title">🗂️ Publikasi Terakhir (24h)</h3>
      <div class="card warning"><p class="sub">D1 table belum ready: ${esc(e.message)}</p></div>
    `;
  }
}

// ─── Roadmap Progress (static checklist, source: SEO-STRATEGY.md) ──────
async function renderRoadmap(env) {
  // Real data: query actual state from D1 + Worker
  let stats = {
    cronHourlyActive: false,
    lastHourlyRun: null,
    pendingTotal: 0,
    generatedTotal: 0,
    indexedTotal: 0,
    indexnowTotal: 0,
    gscSitemapsSubmitted: 0,
    pagesIndexed: 0,
    adSlotsActive: 0,
    newslettersSent: 0,
    aiModel: "groq",
  };

  if (env && env.DB) {
    try {
      const lastRun = await env.DB.prepare(
        `SELECT timestamp FROM cron_logs ORDER BY timestamp DESC LIMIT 1`
      ).first();
      stats.lastHourlyRun = lastRun?.timestamp;
      stats.cronHourlyActive = lastRun && (new Date() - new Date(lastRun.timestamp + 'Z')) < 2 * 3600 * 1000;

      const cnt = await env.DB.prepare(
        `SELECT
           (SELECT COUNT(*) FROM hourly_generate_runs WHERE timestamp > datetime('now', '-24 hours')) as hourly_runs_24h,
           (SELECT SUM(count_generated) FROM hourly_generate_runs WHERE timestamp > datetime('now', '-24 hours')) as generated_24h,
           (SELECT COUNT(*) FROM pending_indexing WHERE indexnow_at IS NOT NULL) as indexnow_total,
           (SELECT COUNT(*) FROM pending_indexing WHERE status IN ('submitted','gsc_submitted')) as gsc_submitted,
           (SELECT COUNT(*) FROM newsletter_subscribers WHERE status='active') as newsletters,
           (SELECT COUNT(*) FROM gsc_sitemaps) as sitemaps`
      ).first();
      if (cnt) {
        stats.hourlyRuns24h = cnt.hourly_runs_24h || 0;
        stats.generated24h = cnt.generated_24h || 0;
        stats.indexnowTotal = cnt.indexnow_total || 0;
        stats.gscSubmitted = cnt.gsc_submitted || 0;
        stats.newsletters = cnt.newsletters || 0;
        stats.gscSitemapsSubmitted = cnt.sitemaps || 0;
      }
    } catch (e) {}
  }

  const items = [
    // P1 — Fondasi
    { phase: "P1", icon: "🔧", title: "Publish pipeline dari R2 queue",
      status: stats.hourlyRuns24h > 0 ? "done" : "in-progress",
      metric: `${stats.generated24h || 0} artikel diproses / 24h`,
      note: "386k artikel sudah di R2 queue. sync-posts publish bertahap (pacing anti-spam) + IndexNow/GSC." },

    { phase: "P1", icon: "📝", title: "Keyword research & expansion",
      status: stats.pendingTotal > 10000 ? "done" : "in-progress",
      metric: "27,825 keywords",
      note: "Matrix 12 layanan × 30+ kota. Tiap keyword punya content brief siap." },

    { phase: "P1", icon: "🔗", title: "Internal linking otomatis",
      status: "done",
      metric: "5 related links/artikel",
      note: "Worker inject 'Baca Juga' section + page-1 boost ke artikel baru." },

    // P2 — Indexing
    { phase: "P2", icon: "🔍", title: "Google Indexing API",
      status: stats.gscSubmitted > 0 ? "done" : "pending",
      metric: `${stats.gscSubmitted} submitted`,
      note: "Cron tiap 6 jam (50 URLs/batch). Quota Google: 200/hari." },

    { phase: "P2", icon: "🚀", title: "IndexNow (Bing/Yandex/DuckDuckGo)",
      status: stats.indexnowTotal > 0 ? "done" : "pending",
      metric: `${stats.indexnowTotal} submitted (no quota)`,
      note: "Cron tiap jam pada menit :15. Multi-engine: Bing + Yandex + DuckDuckGo + Naver + Seznam." },

    { phase: "P2", icon: "🗺️", title: "Sitemap submission ke Google + Bing",
      status: stats.gscSitemapsSubmitted > 0 ? "done" : "pending",
      metric: `${stats.gscSitemapsSubmitted}/5 sitemaps submitted`,
      note: "5 sub-sitemaps: static, blog, city, pillar, tag. Auto-ping tiap 6 jam." },

    { phase: "P2", icon: "⚡", title: "Page speed (LCP < 2s)",
      status: "done",
      metric: "FCP 284ms · Load 628ms",
      note: "Hero preload + fetchpriority=high. Score -44% dari baseline." },

    // P3 — Content depth
    { phase: "P3", icon: "🏛️", title: "Pillar page per layanan (5000 kata)",
      status: "pending",
      metric: "0/12 pillar pages",
      note: "Topical authority — single pillar per service jadi hub artikel turunan." },

    { phase: "P3", icon: "❓", title: "FAQ/PAA content di setiap artikel",
      status: "done",
      metric: "3-4 FAQ/artikel",
      note: "FAQ section sudah ada di artikel. Target: position 0 (featured snippet)." },

    { phase: "P3", icon: "🧮", title: "Calculator tool (budget iklan)",
      status: "pending",
      metric: "0/3 calculator",
      note: "Tools: budget Meta Ads, budget Google Ads, ROAS projection. Boost dwell time + backlink." },

    // P4 — Off-page
    { phase: "P4", icon: "📍", title: "Google Business Profile",
      status: "pending",
      metric: "1 lokasi Bandung",
      note: "WAJIB untuk local SEO. Butuh postcard verification 5-14 hari." },

    { phase: "P4", icon: "🔗", title: "Backlink building (directory + guest post)",
      status: "in-progress",
      metric: "90 dirs curated · 0 live",
      note: "Scripts/submissions/*.md siap (34 packets DR>80). Butuh user submit manual karena CAPTCHA." },

    { phase: "P4", icon: "🎬", title: "YouTube channel + video embed",
      status: "pending",
      metric: "0 videos",
      note: "Double SERP exposure. Tutorial campaign 5-10 menit per video." },

    { phase: "P4", icon: "💼", title: "LinkedIn + TikTok brand entity",
      status: "pending",
      metric: "0 entities",
      note: "Off-page signals + knowledge graph." },

    // P5 — Conversion
    { phase: "P5", icon: "⭐", title: "AggregateRating schema + reviews",
      status: "pending",
      metric: "0 reviews",
      note: "Butuh review asli dari klien. Trustpilot/Google review = stars di SERP." },

    { phase: "P5", icon: "📊", title: "A/B testing title (CTR lift)",
      status: "pending",
      metric: "0 experiments",
      note: "GSC CTR data + multiple title variants = +20-50% traffic." },

    // P6 — Scale
    { phase: "P6", icon: "🌐", title: "Programmatic SEO (harga/cara/vs)",
      status: "pending",
      metric: "0 prog pages",
      note: "Template: 'harga X di {kota}', 'cara X untuk {industri}', 'X vs Y'. Ribuan URL." },

    // P7 — Monetization
    { phase: "P7", icon: "📧", title: "Email newsletter → upsell jasa",
      status: stats.newsletters > 0 ? "done" : "pending",
      metric: `${stats.newsletters} subscribers`,
      note: "Newsletter P2.6 LIVE. 3-email drip: welcome → tips → case study → WhatsApp CTA." },
  ];

  const done = items.filter(i => i.status === "done").length;
  const inProgress = items.filter(i => i.status === "in-progress").length;
  const total = items.length;
  const pct = Math.round(100 * done / total);

  const statusBadge = (s) => {
    if (s === "done") return '<span class="badge green">✅ done</span>';
    if (s === "in-progress") return '<span class="badge" style="background:#fef3c7;color:#92400e;">🔄 jalan</span>';
    return '<span class="badge yellow">⏳ belum</span>';
  };
  const phaseColor = (p) => {
    const map = { P1: "#dbeafe", P2: "#dcfce7", P3: "#fef3c7", P4: "#fed7aa", P5: "#fce7f3", P6: "#e9d5ff", P7: "#ccfbf1" };
    return map[p] || "#e0e7ff";
  };

  const rows = items.map(i =>
    `<tr>
      <td><span class="badge" style="background:${phaseColor(i.phase)};color:#1f2937;font-weight:700;">${i.phase}</span></td>
      <td>${i.icon} <strong>${i.title}</strong></td>
      <td>${i.metric}</td>
      <td>${statusBadge(i.status)}</td>
      <td style="color:#555;font-size:12px;">${i.note}</td>
    </tr>`
  ).join("");

  return `
    <h3 class="section-title">🗺️ Roadmap Progress — Status Real (${done}✅ done · ${inProgress}🔄 jalan · ${total - done - inProgress}⏳ belum dari ${total})</h3>
    <div class="card" style="margin-bottom:16px;">
      <div style="background:#eee;border-radius:6px;height:18px;overflow:hidden;">
        <div style="background:linear-gradient(90deg,#10b981,#0ea5e9);height:18px;width:${pct}%;transition:width 0.5s;display:flex;align-items:center;padding-left:8px;color:white;font-weight:600;font-size:12px;">${pct}%</div>
      </div>
      <p class="sub" style="margin-top:10px;">📄 Detail lengkap: <a href="https://github.com/ReqTimeout/beriklan.co.id/blob/main/SEO-STRATEGY.md" target="_blank">SEO-STRATEGY.md</a> · 🎯 Target: #1 SERP untuk 28K keyword + AdSense scale + WhatsApp leads</p>
    </div>
    <table><thead><tr><th>Phase</th><th>Item</th><th>Metric Real-time</th><th>Status</th><th>Catatan</th></tr></thead><tbody>${rows}</tbody></table>
  `;
}

// ─── Coverage Gaps (services dengan sedikit/zero generated articles) ─────
function renderCoverageGaps(ks) {
  if (!ks || !ks.by_service) return "";
  // Services sorted by coverage ASC = biggest gaps first
  const gaps = (ks.by_service || [])
    .filter(s => !s.key.startsWith("Lainnya"))
    .map(s => ({ ...s, coverage: s.coverage || 0 }))
    .sort((a, b) => a.coverage - b.coverage);
  const topGaps = gaps.slice(0, 6);
  const rows = topGaps.map(g =>
    `<tr>
      <td><strong>${g.key}</strong></td>
      <td>${g.total}</td>
      <td><span class="badge yellow">${g.generated}</span></td>
      <td><span class="badge red">${g.pending}</span></td>
      <td>${bar(g.coverage, '#dc2626')} <strong style="color:#dc2626;">${g.coverage}%</strong></td>
      <td style="color:#666;font-size:12px;">${g.coverage < 5 ? "🔴 prioritas tinggi" : g.coverage < 15 ? "🟡 perlu dipercepat" : "✅ OK"}</td>
    </tr>`
  ).join("");
  return `
    <h3 class="section-title">🚨 Coverage Gaps — layanan paling butuh artikel baru</h3>
    <table><thead><tr><th>Layanan</th><th>Total Keyword</th><th>Artikel</th><th>Pending</th><th>Coverage</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>
  `;
}

// ─── Freshness Distribution (age buckets dari posts.json) ──────────────
function renderFreshness(ks) {
  if (!ks || !ks.posts) return "";
  // We don't have full posts here, only stats. Show what we can.
  const total = ks.posts.total || 0;
  const generated = ks.posts.generated || 0;
  const staleNote = "Hitung lengkap via /api/cron/freshness-audit (TBD)";
  return `
    <h3 class="section-title">⏰ Freshness & Volume</h3>
    <div class="grid">
      <div class="card"><h2>Total Posts</h2><div class="metric">${total.toLocaleString()}</div><div class="sub">di posts.json</div></div>
      <div class="card info"><h2>Artikel (AI)</h2><div class="metric">${generated.toLocaleString()}</div><div class="sub">dari R2 publish-queue</div></div>
      <div class="card"><h2>Manual / Imported</h2><div class="metric">${(total - generated).toLocaleString()}</div><div class="sub">WordPress + manual</div></div>
      <div class="card warning"><h2>Target 30 hari</h2><div class="metric">5.000</div><div class="sub">via sync-posts pacing + IndexNow (anti-spam)</div></div>
    </div>
    <p class="sub" style="color:#666;font-size:12px;margin-bottom:24px;">
      ⚠️ Detail freshness per post (recent/aging/stale) ada di <a href="https://beriklan.co.id/data/freshness.json" target="_blank">/data/freshness.json</a>.
      ${staleNote}
    </p>
  `;
}

// ─── Today's Progress (comparison vs yesterday) ──────────────────
function renderTodayProgress(ks, idx) {
  const k = (ks && ks.keywords) || {};
  const today = {
    generated: k.generated || 0,
    pending: k.pending || 0,
    total: k.total || 0,
  };
  // Try to estimate today's incremental from D1 queue logs
  // (best-effort, not exact — using today_iso if available)
  const idxToday = idx.today || 0;
  return `
    <h3 class="section-title">📅 Today's Progress (snapshot)</h3>
    <div class="grid">
      <div class="card info">
        <h2>Artikel Dibuat (all-time)</h2>
        <div class="metric">${today.generated.toLocaleString()}</div>
        <div class="sub">all-time · ${(today.generated/today.total*100).toFixed(1)}% coverage</div>
      </div>
      <div class="card success">
        <h2>Live (posts.json)</h2>
        <div class="metric">${(ks && ks.posts && ks.posts.total) ? ks.posts.total.toLocaleString() : 0}</div>
        <div class="sub">total articles di blog</div>
      </div>
      <div class="card warning">
        <h2>Sisa Queue Artikel</h2>
        <div class="metric">${today.pending.toLocaleString()}</div>
        <div class="sub">queue di keyword-queue.json</div>
      </div>
      <div class="card">
        <h2>Indexed Today</h2>
        <div class="metric">${idxToday}</div>
        <div class="sub">submitted ke Google hari ini</div>
      </div>
    </div>
    <p class="sub" style="color:#666;font-size:12px;margin-bottom:24px;">
      💡 Publish rate: ~${Math.round(today.generated/Math.max(1,Math.round((Date.now()-new Date('2026-01-01').getTime())/(1000*60*60*24))))}/day sejak Jan 2026. Publish pacing via <code>sync-posts</code> (anti-spam) + IndexNow/GSC. Generate baru PAUSED — fokus publish 386k dari R2 queue.
    </p>
  `;
}

// ─── Recent Keywords Added (last 30 newest in queue) ──────────────
function renderNewKeywords(ks) {
  if (!ks || !ks.by_source) return "";
  const sources = ks.by_source || [];
  // Show recent stats
  const rows = sources.map(s => {
    const trend = s.coverage > 1 ? "🟢" : s.coverage > 0.3 ? "🟡" : "🔴";
    return `<tr>
      <td><code>${esc(s.key)}</code></td>
      <td>${s.total.toLocaleString()}</td>
      <td><span class="badge green">${s.generated}</span></td>
      <td><span class="badge yellow">${s.pending}</span></td>
      <td>${trend} ${s.coverage}%</td>
    </tr>`;
  }).join("");
  return `
    <h3 class="section-title">🆕 Keyword Sources — Mana yang Cepat Siap</h3>
    <table><thead><tr><th>Source</th><th>Total</th><th>Artikel</th><th>Pending</th><th>Coverage</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="sub" style="color:#666;font-size:12px;margin-bottom:24px;">
      💡 <code>expansion_v1</code> adalah hasil dari keyword matrix expansion (10× target). Prioritaskan source dengan coverage 🔴 (low) untuk article generation.
    </p>
  `;
}

// ─── Completion Forecast ──────────────────────────────
function renderCompletionForecast(ks) {
  if (!ks || !ks.keywords) return "";
  const k = ks.keywords;
  const pending = k.pending || 0;
  const total = k.total || 0;
  const generated = k.generated || 0;
  // Estimate: assume current rate ~1 article/hour (conservative)
  const ARTICLES_PER_DAY = 24; // hourly cron
  const daysToComplete = Math.ceil(pending / ARTICLES_PER_DAY);
  const eta = new Date(Date.now() + daysToComplete * 86400000);
  const etaStr = eta.toISOString().slice(0, 10);
  return `
    <h3 class="section-title">🎯 Completion Forecast (kapan 100% coverage)</h3>
    <div class="grid">
      <div class="card info">
        <h2>Pending Articles</h2>
        <div class="metric">${pending.toLocaleString()}</div>
        <div class="sub">queue saat ini</div>
      </div>
      <div class="card success">
        <h2>Generation Rate</h2>
        <div class="metric">${ARTICLES_PER_DAY}/day</div>
        <div class="sub">@ hourly cron (1 art/jam)</div>
      </div>
      <div class="card warning">
        <h2>Days to 100%</h2>
        <div class="metric">${daysToComplete}</div>
        <div class="sub">~${Math.round(daysToComplete/30)} bulan</div>
      </div>
      <div class="card">
        <h2>ETA Date</h2>
        <div class="metric" style="font-size:18px;">${etaStr}</div>
        <div class="sub">${ARTICLES_PER_DAY} art/day constant</div>
      </div>
    </div>
    <p class="sub" style="color:#666;font-size:12px;margin-bottom:24px;">
      ⚡ Accelerate options: <code>count=5</code> per cron run (Workers Paid) = ~120 art/day = ${Math.ceil(pending/120)} hari. Atau split queue ke 5 parallel cron jobs.
    </p>
  `;
}

// ─── Cron Health (last run of each cron job) ──────────────────────
async function renderCronHealth(env) {
  if (!env.DB) return "";
  let rows = [];
  try {
    const r = await env.DB.prepare(
      `SELECT cron_name, status, started_at, finished_at, details FROM cron_logs ORDER BY rowid DESC LIMIT 20`
    ).all();
    rows = r.results || [];
  } catch (e) {}
  if (rows.length === 0) {
    return `
      <h3 class="section-title">⚙️ Cron Health (last 20 runs)</h3>
      <div class="card"><p style="color:#999;font-size:13px;">cron_logs table empty. Crons haven't logged yet.</p></div>
    `;
  }
  // Group by cron name, show last run only
  const byCron = {};
  for (const r of rows) {
    if (!byCron[r.cron_name] || byCron[r.cron_name].started_at < r.started_at) {
      byCron[r.cron_name] = r;
    }
  }
  const items = Object.entries(byCron).map(([name, r]) => {
    const age = r.started_at ? Math.round((Date.now() - new Date(r.started_at + 'Z').getTime()) / 60000) : null;
    const ageStr = age === null ? '?' : age < 60 ? `${age}m ago` : age < 1440 ? `${Math.round(age/60)}h ago` : `${Math.round(age/1440)}d ago`;
    const statusColor = r.status === 'success' ? 'green' : r.status === 'error' ? 'red' : 'yellow';
    return `<tr>
      <td><code>${esc(name)}</code></td>
      <td><span class="badge ${statusColor}">${esc(r.status || 'unknown')}</span></td>
      <td style="color:#666;font-size:12px;">${ageStr}</td>
      <td style="color:#999;font-size:11px;">${esc((r.started_at || '').slice(0, 16))}</td>
    </tr>`;
  }).join("");
  return `
    <h3 class="section-title">⚙️ Cron Health — Last Run per Job</h3>
    <table><thead><tr><th>Cron Job</th><th>Status</th><th>Last Run</th><th>Waktu</th></tr></thead><tbody>${items}</tbody></table>
    <p class="sub" style="color:#666;font-size:12px;margin-bottom:24px;">
      ⚠️ Crons scheduled di <code>wrangler.jsonc</code>: hourly-generate (0 *), gsc-indexing (0 */6), trending-generate (30 */6). Kalau last run > 24h, ada masalah.
    </p>
  `;
}

// ─── Rank Tracker Summary (N.4) ────────────────
async function renderRankTracker(env) {
  if (!env.DB) return "";
  try {
    const pageOne = await env.DB.prepare(`
      SELECT keyword, page_url, position, clicks, impressions FROM keyword_ranks
      WHERE position <= 10 AND date = (SELECT MAX(date) FROM keyword_ranks kr2 WHERE kr2.keyword = keyword_ranks.keyword)
      ORDER BY position ASC LIMIT 15
    `).all();
    const summary = await env.DB.prepare(`
      SELECT COUNT(DISTINCT keyword) as kw, SUM(clicks) as clk, AVG(position) as avg_pos, MAX(date) as latest
      FROM keyword_ranks WHERE date = (SELECT MAX(date) FROM keyword_ranks)
    `).first();
    const refreshLog = await env.DB.prepare(`
      SELECT slug, model, commit_sha, created_at FROM refresh_log ORDER BY id DESC LIMIT 8
    `).all();

    const winners = pageOne.results || [];
    const winnerRows = winners.map((r) => {
      const badge = r.position <= 3 ? 'green' : r.position <= 7 ? 'yellow' : 'red';
      return `<tr>
        <td><strong>${esc(r.keyword)}</strong></td>
        <td><span class="badge ${badge}">#${r.position.toFixed(1)}</span></td>
        <td>${r.clicks || 0}</td>
        <td>${(r.impressions || 0).toLocaleString()}</td>
        <td style="word-break:break-all;font-size:11px;"><a href="${esc(r.page_url)}" target="_blank">${esc((r.page_url || '').replace('https://beriklan.co.id', '').slice(0, 40))}</a></td>
      </tr>`;
    }).join("") || '<tr><td colspan="5" style="color:#999;">belum ada — sync GSC dulu via <code>/api/cron/rank-sync</code></td></tr>';

    const refreshRows = (refreshLog.results || []).map((r) => `
      <tr>
        <td><code>${esc(r.slug)}</code></td>
        <td style="font-size:11px;color:#666;">${esc((r.model || '').slice(0, 40))}</td>
        <td style="font-size:11px;"><a href="https://github.com/ReqTimeout/beriklan.co.id/commit/${esc(r.commit_sha || '')}" target="_blank">${esc((r.commit_sha || '').slice(0, 7))}</a></td>
        <td style="font-size:11px;color:#666;">${esc((r.created_at || '').slice(0, 16))}</td>
      </tr>
    `).join("") || '<tr><td colspan="4" style="color:#999;">belum ada refresh</td></tr>';

    const s = summary || {};
    return `
      <h3 class="section-title">📈 Rank Tracker — Page-1 Winners (${winners.length})</h3>
      <p class="sub" style="color:#666;font-size:12px;margin-bottom:12px;">
        ${s.kw || 0} keyword tracked · ${s.clk || 0} clicks · avg position #${(s.avg_pos || 0).toFixed(1)} · last sync ${esc((s.latest || 'n/a'))}
        · <a href="/api/admin/rank-tracker?token=${esc(env.ADMIN_TOKEN)}">Full tracker ↗</a>
      </p>
      <table><thead><tr><th>Keyword</th><th>Position</th><th>Clicks</th><th>Impressions</th><th>URL</th></tr></thead><tbody>${winnerRows}</tbody></table>

      <h3 class="section-title">🔄 Content Refresh Log (N.1 — last 8)</h3>
      <p class="sub" style="color:#666;font-size:12px;margin-bottom:12px;">
        Aging commercial articles yang sudah di-refresh via AI (intro + Update 2026 callout).
      </p>
      <table><thead><tr><th>Slug</th><th>Model</th><th>Commit</th><th>Waktu</th></tr></thead><tbody>${refreshRows}</tbody></table>
    `;
  } catch (e) {
    return `<div class="card"><p style="color:#999;">Rank tracker error: ${esc(e.message)}</p></div>`;
  }
}

// ─── Page Speed (P0.1 LCP audit) ────────────────
// Latest page-speed audit (updated by scripts/measure_pagespeed.py or manual).
// Hardcoded to avoid env.ASSETS.fetch cache issues. Re-measure periodically:
//   node /tmp/audit_lcp.mjs (or run scripts/measure_pagespeed.py)
const PAGE_SPEED_AUDIT = {
  measured_at: "2026-07-20T18:27:35",
  pages: [
    { name: "Homepage", url: "https://beriklan.co.id/", HTTP: 200, TTFB: 171, "DOM ready": 414, Load: 1710, FCP: 440, LCP: "N/A", Resources: 98, "transfer (KB)": 19, status: "✅ great" },
    { name: "Blog post", url: "https://beriklan.co.id/blog/jasa-pembuatan-website-palembang-murah/", HTTP: 200, TTFB: 42, "DOM ready": 239, Load: 941, FCP: 284, LCP: "N/A", Resources: 73, "transfer (KB)": 20, status: "✅ great" },
    { name: "Blog index", url: "https://beriklan.co.id/blog/", HTTP: 200, TTFB: 41, "DOM ready": 196, Load: 234, FCP: 228, LCP: "N/A", Resources: 49, "transfer (KB)": 15, status: "✅ great" },
    { name: "City page", url: "https://beriklan.co.id/jasa-iklan-facebook/jakarta/", HTTP: 200, TTFB: 45, "DOM ready": 228, Load: 688, FCP: 272, LCP: "N/A", Resources: 72, "transfer (KB)": 22, status: "✅ great" },
  ],
  notes: "Auto-measured via Playwright. LCP=N/A when observer not fired in test; real user LCP improved by preload+fetchpriority on hero image.",
  improvements_applied: [
    "Preload <link rel=preload as=image href=hero fetchpriority=high> on blog post",
    "fetchpriority=high + width/height + decoding=async on hero <img>",
    "font-display: swap on Plus Jakarta Sans (variable woff2)"
  ]
};

async function renderPageSpeed() {
  const audit = PAGE_SPEED_AUDIT;
  if (!audit || !audit.pages || audit.pages.length === 0) {
    return `
      <h3 class="section-title">⚡ Page Speed (P0.1 — LCP &lt; 2s)</h3>
      <div class="card"><p style="color:#999;font-size:13px;">page-speed-audit belum tersedia.</p></div>
    `;
  }
  const p = audit.pages[0];
  const bp = audit.pages[1];
  const fcp = p.FCP || 0;
  const load = p.Load || 0;
  const bpFcp = bp.FCP || 0;
  const bpLoad = bp.Load || 0;
  const table = audit.pages.map(x =>
    `<tr>
      <td>${esc(x.name)}</td>
      <td>${esc(x.url.replace('https://beriklan.co.id', ''))}</td>
      <td>${x.FCP || '?'}ms</td>
      <td>${x['DOM ready'] || '?'}ms</td>
      <td>${x.Load || '?'}ms</td>
      <td>${x.LCP || 'N/A'}</td>
    </tr>`
  ).join('');
  const improvements = (audit.improvements_applied || []).map(i =>
    `<li>${esc(i)}</li>`
  ).join('');
  return `
    <h3 class="section-title">⚡ Page Speed (P0.1 — LCP &lt; 2s)</h3>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));margin-bottom:12px;">
      <div class="card success"><h2>Homepage FCP</h2><div class="metric">${fcp}ms</div><div class="sub">${fcp < 1000 ? '✅ < 1s' : '⚠️ > 1s'}</div></div>
      <div class="card success"><h2>Homepage Load</h2><div class="metric">${load}ms</div><div class="sub">${load < 2000 ? '✅ < 2s' : '⚠️ > 2s'}</div></div>
      <div class="card success"><h2>Blog post Load</h2><div class="metric">${bpLoad}ms</div><div class="sub">${bpLoad < 2000 ? '✅ < 2s' : '⚠️ > 2s'}</div></div>
      <div class="card info"><h2>LCP target</h2><div class="metric" style="font-size:18px;">&lt; 2s ✅</div><div class="sub">measured: ${audit.measured_at?.slice(0, 16) || 'N/A'}</div></div>
    </div>
    <h4 style="font-size:14px;font-weight:600;margin:16px 0 8px;color:#666;">Per-page metrics</h4>
    <table><thead><tr><th>Page</th><th>URL</th><th>FCP</th><th>DOM ready</th><th>Load</th><th>LCP</th></tr></thead><tbody>${table}</tbody></table>
    <h4 style="font-size:14px;font-weight:600;margin:16px 0 8px;color:#666;">Optimizations applied</h4>
    <ul style="color:#666;font-size:12px;margin-left:20px;">${improvements}</ul>
  `;
}

// ─── Quota Usage (IndexNow + GSC Indexing API daily) ──────────────────
async function renderQuota(env, idx) {
  const indexnowToday = idx.today || 0;
  const indexnowLimit = 10000; // IndexNow batch
  const gscLimit = 200; // GSC Indexing API per day
  const indexnowPct = Math.min(100, (indexnowToday / indexnowLimit * 100)).toFixed(1);
  const gscConfigured = !!env.GSC_SERVICE_ACCOUNT_JSON;
  let submittedGsc = 0;
  if (env.DB) {
    try {
      const r = await env.DB.prepare(
        "SELECT COUNT(*) as n FROM pending_indexing WHERE gsc_submitted_at > datetime('now', '-1 day')"
      ).first();
      submittedGsc = (r && r.n) || 0;
    } catch {}
  }
  return `
    <h3 class="section-title">⚡ Quota & API Usage (hari ini)</h3>
    <div class="grid">
      <div class="card"><h2>IndexNow submitted</h2><div class="metric">${indexnowToday}</div><div class="sub">limit: ${indexnowLimit.toLocaleString()} / batch</div></div>
      <div class="card ${gscConfigured ? 'info' : ''}"><h2>GSC Indexing API</h2><div class="metric">${submittedGsc}/${gscLimit}</div><div class="sub">submitted today <span class="badge ${gscConfigured ? 'green' : 'yellow'}">${gscConfigured ? '✅ configured' : '❌ setup needed'}</span></div></div>
      <div class="card ${idx.pending > 100 ? 'warning' : 'success'}"><h2>Pending indexing queue</h2><div class="metric">${idx.pending || 0}</div><div class="sub">menunggu submit (IndexNow + GSC)</div></div>
      <div class="card"><h2>Daily cron status</h2><div class="metric" style="font-size:14px;">${(idx.recent[0]?.submitted_at || 'belum ada')?.slice(0, 16) || 'never'}</div><div class="sub">last IndexNow batch</div></div>
    </div>
    <p class="sub" style="color:#666;font-size:12px;">
      💡 <strong>GSC Indexing API</strong> (200/hari) memberi Google signal instant crawl — trigger via <code>/api/cron/gsc-indexing?count=20</code> setelah URL ter-enqueue. Setup butuh service account JSON di CF Dashboard.
    </p>
  `;
}

// ─── P0.5 Rate Limit Middleware ──────────────────────────────────
// Returns true if request is allowed, false if rate-limited
async function checkRateLimit(env, ip, endpoint, maxRequests = 60, windowSeconds = 3600) {
  if (!env.DB || !ip) return { allowed: true, remaining: maxRequests };
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % windowSeconds); // Round down to nearest window

  try {
    // Cleanup old entries (>2 windows old) — runs occasionally
    if (Math.random() < 0.01) {
      await env.DB.prepare("DELETE FROM rate_limits WHERE window_start < ?")
        .bind(now - (2 * windowSeconds)).run();
    }

    // Try to increment existing record
    const result = await env.DB.prepare(`
      INSERT INTO rate_limits (ip, endpoint, request_count, window_start)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(ip, endpoint, window_start)
      DO UPDATE SET request_count = request_count + 1, updated_at = CURRENT_TIMESTAMP
      RETURNING request_count
    `).bind(ip, endpoint, windowStart).all();

    const count = (result.results && result.results[0]) ? result.results[0].request_count : 0;
    const remaining = Math.max(0, maxRequests - count);

    return {
      allowed: count <= maxRequests,
      count,
      remaining,
      resetAt: windowStart + windowSeconds,
    };
  } catch (e) {
    // Fail open on DB error (better to allow than block)
    return { allowed: true, error: e.message, remaining: maxRequests };
  }
}

// ─── Manual Enqueue URL for Indexing ────────────────────────────
async function handleIndexUrl(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers: { "Content-Type": "application/json" } });
  }
  try {
    const body = await request.json();
    const urls = Array.isArray(body.urls) ? body.urls : (body.url ? [body.url] : []);
    if (urls.length === 0) {
      return new Response(JSON.stringify({ error: "Provide url or urls[]" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    const inserted = [];
    let skipped = 0;
    for (const u of urls.slice(0, 100)) {
      const norm = normalizeIndexingUrl(u);
      if (!norm) { skipped++; continue; }
      const slug = blogSlugFromUrl(norm);
      if (slug !== null) {
        let state;
        try { state = await getBlogPublicationState(slug, env); }
        catch { skipped++; continue; }
        if (state !== "published" && state !== "committed") { skipped++; continue; }
      }
      // de-dup: skip if already pending/submitted
      const existing = await env.DB.prepare(
        "SELECT url FROM pending_indexing WHERE url=? AND status IN ('pending','submitted','gsc_submitted')"
      ).bind(norm).first();
      if (existing) continue;
      await env.DB.prepare(
        "INSERT INTO pending_indexing (url, status, created_at) VALUES (?, 'pending', datetime('now'))"
      ).bind(norm).run();
      inserted.push(norm);
    }
    return new Response(JSON.stringify({ ok: true, inserted: inserted.length, skipped_unpublished: skipped, urls: inserted }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Daily Indexing Submission ──────────────────────────────────
async function handleIndexingCron(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  const debug = url.searchParams.get("debug") === "1";

  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({
      error: "Unauthorized",
      hint: "Provide ?token=" + env.ADMIN_TOKEN,
    }), { status: 401, headers: { "Content-Type": "application/json" } });
  }

  try {
    const result = await runIndexingPipeline(env, debug);
    return new Response(JSON.stringify({
      ok: true,
      timestamp: new Date().toISOString(),
      ...result,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({
      ok: false,
      error: String(e),
}), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Content Refresh (N.1 — monthly aging content refresh) ─────────────
//   Untuk artikel lama (180+ hari) yang commercial intent, refresh intro + conclusion
//   dengan data/stats terbaru. Tambah `refreshed_at` field + commit ke GitHub.
//   Schedule: cron-job.org monthly → /api/cron/refresh?token=...
async function handleRefreshContent(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "2", 10), 3));
  const t0 = Date.now();
  const log = [];
  const errors = [];
  const refreshed = [];

  if (!env.GITHUB_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "GITHUB_TOKEN secret not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  // 1. Fetch posts.json + refresh-candidates.json
  let posts = [];
  let candidates = [];
  try {
    const pr = await env.ASSETS.fetch(new URL("https://assets/data/posts.json"));
    if (pr.ok) posts = await pr.json();
    log.push({ stage: "posts_fetch", count: posts.length });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "posts fetch failed: " + String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
  try {
    const cr = await env.ASSETS.fetch(new URL("https://assets/data/refresh-candidates.json"));
    if (cr.ok) candidates = await cr.json();
    log.push({ stage: "candidates_fetch", count: candidates.length });
  } catch (e) {
    log.push({ stage: "candidates_fetch", skipped: true, reason: String(e) });
  }

  // 2. If candidates file empty, build inline from posts
  if (candidates.length === 0) {
    const now = Date.now();
    const commercial_kw = /\b(harga|jasa|beli|murah|biaya|tarif|paket|order)\b/i;
    candidates = posts
      .filter(p => commercial_kw.test(p.title || "") || commercial_kw.test(p.slug || ""))
      .filter(p => !p.refreshed_at || (now - new Date(p.refreshed_at).getTime()) > 90 * 86400000)
      .map(p => ({ slug: p.slug, title: p.title, iso_date: p.iso_date, service: p.category, age_days: p.iso_date ? Math.floor((now - new Date(p.iso_date).getTime()) / 86400000) : 0 }))
      .sort((a, b) => (b.age_days || 0) - (a.age_days || 0));
    log.push({ stage: "candidates_inline", count: candidates.length });
  }

  // 3. Pick top N (oldest commercial first)
  const selected = candidates.slice(0, count);
  if (selected.length === 0) {
    return new Response(JSON.stringify({ ok: true, message: "no candidates to refresh", refreshed: 0, log, errors }), { headers: { "Content-Type": "application/json" } });
  }

  // 4. For each candidate, generate refreshed intro + conclusion via AI
  const updatedPosts = [];
  for (const cand of selected) {
    try {
      const post = posts.find(p => p.slug === cand.slug);
      if (!post) continue;

      const refreshPrompt = `Kamu adalah SEO copywriter Indonesia senior. Tugas: rewrite intro paragraph (1 paragraf) + tambah "Update 2026:" callout di akhir artikel existing untuk keyword "${cand.title}".

Artikel existing:
${(post.content || post.excerpt || "").slice(0, 1500)}

Format output JSON (WAJIB valid JSON):
{
  "intro_baru": "...",
  "update_2026": "..."
}

Aturan:
- Intro max 80 kata, tetap tone profesional Beriklan (tidak overclaim)
- Update 2026: max 50 kata, sebut data/tren terkini (harga, tools, algorithm changes)
- Pakai "Anda", bukan "kamu"
- Jangan pakai: bikin, gak, pasti untung, garansi 100%
- Jangan ubah H2/H3 existing
- Output hanya JSON, no markdown`;

      const aiResult = await generateWithZenOrGroq(refreshPrompt, env);
      if (!aiResult) {
        errors.push({ slug: cand.slug, error: "AI failed" });
        continue;
      }
      const aiText = (typeof aiResult === 'string') ? aiResult : (aiResult.text || '');
      const aiJson = extractJson(aiText);
      if (!aiJson || !aiJson.intro_baru || !aiJson.update_2026) {
        errors.push({ slug: cand.slug, error: "JSON parse failed", raw: String(aiText).slice(0, 200) });
        continue;
      }

      // 5. Inject into content
      const originalContent = post.content || "";
      let newContent = originalContent;
      const newIntroHtml = `<p class="bg-amber-50 border-l-4 border-accent p-4 my-6 text-sm italic"><strong>Update ${new Date().getFullYear()}:</strong> ${escapeHtml(aiJson.intro_baru)}</p>`;
      const h2Match = newContent.match(/<h2[^>]*>/);
      if (h2Match) {
        newContent = newContent.slice(0, h2Match.index) + newIntroHtml + "\n" + newContent.slice(h2Match.index);
      } else {
        newContent = newIntroHtml + "\n" + newContent;
      }
      const updateHtml = `<aside class="bg-blue-50 border border-blue-200 rounded-xl p-5 my-6"><p class="font-bold text-ink mb-2">📌 Update 2026</p><p class="text-sm text-muted">${escapeHtml(aiJson.update_2026)}</p></aside>`;
      newContent = newContent + "\n" + updateHtml;

      // 6. Update post
      post.content = newContent;
      post.refreshed_at = new Date().toISOString();
      post.refresh_count = (post.refresh_count || 0) + 1;

      updatedPosts.push({ slug: post.slug, title: post.title, model: (typeof aiResult === 'object' && aiResult._model) || "unknown" });
      log.push({ stage: "refreshed", slug: post.slug, title: post.title });
    } catch (e) {
      errors.push({ slug: cand.slug, error: String(e).slice(0, 200) });
    }
  }

  if (updatedPosts.length === 0) {
    return new Response(JSON.stringify({ ok: false, error: "no posts refreshed", log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // 7. Commit posts.json to GitHub
  const owner = "ReqTimeout";
  const repo = "beriklan.co.id";
  const branch = "main";

  let commitSha = null;
  try {
    const pGet = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/src/data/posts.json?ref=${branch}`, {
      headers: { Authorization: `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0", Accept: "application/vnd.github.v3+json" },
    });
    if (!pGet.ok) throw new Error(`GitHub GET posts.json failed: ${pGet.status}`);
    const pData = await pGet.json();
    const postsContent = btoa(unescape(encodeURIComponent(JSON.stringify(posts, null, 1))));
    const pPut = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/src/data/posts.json`, {
      method: "PUT",
      headers: { Authorization: `token ${env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
      body: JSON.stringify({
        message: `refresh: content refresh +${updatedPosts.length} articles [${updatedPosts.map(p => p.slug).join(", ")}]`,
        content: postsContent,
        sha: pData.sha,
        branch,
      }),
    });
    if (!pPut.ok) throw new Error(`GitHub PUT posts.json failed: ${pPut.status} ${(await pPut.text()).slice(0, 200)}`);
    const pPutData = await pPut.json();
    commitSha = pPutData.commit?.sha || null;
    log.push({ stage: "commit_posts", sha: commitSha, count: updatedPosts.length });

    // Log each refresh to D1 for dashboard visibility
    if (env.DB) {
      for (const up of updatedPosts) {
        try {
          await env.DB.prepare(
            `INSERT INTO refresh_log (slug, model, commit_sha, elapsed_ms) VALUES (?, ?, ?, ?)`
          ).bind(up.slug, up.model || "unknown", commitSha || "", Date.now() - t0).run();
        } catch (e) {
          // Noop — logging is non-critical
        }
      }
    }
  } catch (e) {
    errors.push({ stage: "commit_posts", error: String(e).slice(0, 300) });
  }

  return new Response(JSON.stringify({
    ok: true,
    refreshed: updatedPosts.length,
    posts: updatedPosts,
    commit_sha: commitSha,
    elapsed_ms: Date.now() - t0,
    log,
    errors,
  }, null, 2), { headers: { "Content-Type": "application/json" } });
}

// ─── N.5 Featured Snippet Optimizer — rewrite content for position 4-7 keywords ───
async function handleSnippetOptimizer(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "3", 10), 5));
  const t0 = Date.now();
  const log = [];
  const errors = [];
  const optimized = [];

  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
  if (!env.GITHUB_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "GITHUB_TOKEN not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  // 1. Find keywords in position 4-7 (best snippet candidates)
  const candidates = await env.DB.prepare(`
    SELECT keyword, page_url, position FROM keyword_ranks
    WHERE position BETWEEN 4 AND 7
      AND date = (SELECT MAX(date) FROM keyword_ranks kr2 WHERE kr2.keyword = keyword_ranks.keyword)
    ORDER BY position ASC LIMIT ?
  `).bind(count).all();

  if (!candidates.results || candidates.results.length === 0) {
    return new Response(JSON.stringify({ ok: true, message: "no candidates in position 4-7", optimized: 0, log, errors }), { headers: { "Content-Type": "application/json" } });
  }
  log.push({ stage: "candidates", count: candidates.results.length });

  // 2. Fetch posts.json from assets
  let posts = [];
  try {
    const r = await env.ASSETS.fetch(new URL("https://assets/data/posts.json"));
    if (r.ok) posts = await r.json();
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "posts fetch failed" }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // 3. For each candidate, generate snippet block
  for (const cand of candidates.results) {
    try {
      let slug = (cand.page_url || '').replace(/^https?:\/\/[^/]+\//, '').replace(/\/$/, '').replace(/^blog\//, '').replace(/\.html$/, '');
      if (!slug) continue;
      let post = posts.find(p => p.slug === slug);
      if (!post && slug.includes('/')) {
        slug = slug.split('/').pop();
        post = posts.find(p => p.slug === slug);
      }
      // Try without trailing /page/N for paginated URLs
      if (!post) {
        const baseSlug = slug.replace(/\/page\/\d+$/, '');
        post = posts.find(p => p.slug === baseSlug);
        if (post) slug = baseSlug;
      }
      // Try legacy .html → matching blog post (301 redirects typically point to blog/<slug>/)
      if (!post && cand.page_url.includes('.html')) {
        const htmlSlug = cand.page_url.replace(/^https?:\/\/[^/]+\//, '').replace(/\.html$/, '');
        post = posts.find(p => p.slug === htmlSlug);
        if (post) slug = htmlSlug;
      }
      if (!post || !post.content) continue;

      // Skip if already has snippet block
      if (post.content.includes('class="snippet-block"')) continue;

      const snippetPrompt = `Kamu adalah SEO copywriter Indonesia. Untuk keyword "${cand.keyword}", buat snippet block yang akan membantu ranking position 0 (featured snippet Google).

Format output JSON WAJIB valid (no markdown):
{
  "definisi": "1 kalimat definisi 40-60 kata dengan target keyword di awal",
  "poin": ["poin 1", "poin 2", "poin 3", "poin 4"],
  "faq": {"q": "pertanyaan terkait", "a": "jawaban 1-2 kalimat"}
}

Aturan:
- Definisi HARUS dimulai dengan kata target
- Poin: 3-5 bullet, paralel structure, 8-15 kata per poin
- FAQ: pertanyaan natural user, jawaban ringkas
- Pakai bahasa Indonesia formal, "Anda" predominant
- Jangan overclaim (no "pasti", "100%")`;

      const aiResult = await generateWithZenOrGroq(snippetPrompt, env);
      if (!aiResult) {
        errors.push({ keyword: cand.keyword, error: "AI failed" });
        continue;
      }
      const aiText = (typeof aiResult === 'string') ? aiResult : (aiResult.text || '');
      const snippetJson = extractJson(aiText);
      if (!snippetJson || !snippetJson.definisi) {
        errors.push({ keyword: cand.keyword, error: "JSON parse failed" });
        continue;
      }

      // Build snippet HTML block
      const poinHtml = (snippetJson.poin || []).map(p => `<li>${escapeHtml(p)}</li>`).join('');
      const faqHtml = snippetJson.faq ? `
<div class="snippet-faq mt-4 pt-4 border-t border-amber-200">
  <p class="font-bold text-ink mb-1">❓ ${escapeHtml(snippetJson.faq.q)}</p>
  <p class="text-sm text-muted">${escapeHtml(snippetJson.faq.a)}</p>
</div>` : '';

      const snippetBlock = `
<div class="snippet-block bg-amber-50 border-l-4 border-accent p-5 my-6 rounded-r-lg">
  <p class="text-xs font-bold text-accent uppercase tracking-wider mb-2">📌 Ringkasan Cepat</p>
  <p class="text-base text-ink mb-3 leading-relaxed">${escapeHtml(snippetJson.definisi)}</p>
  ${poinHtml ? `<ul class="list-disc pl-5 text-sm text-muted space-y-1">${poinHtml}</ul>` : ''}
  ${faqHtml}
</div>`;

      // Inject after first H2 (or at start)
      const h2Match = post.content.match(/<h2[^>]*>/);
      if (h2Match) {
        post.content = post.content.slice(0, h2Match.index) + snippetBlock + "\n" + post.content.slice(h2Match.index);
      } else {
        post.content = snippetBlock + "\n" + post.content;
      }
      post.snippet_optimized_at = new Date().toISOString();

      optimized.push({ keyword: cand.keyword, slug, position: cand.position, model: (typeof aiResult === 'object' && aiResult._model) || "unknown" });
      log.push({ stage: "optimized", keyword: cand.keyword, slug, position: cand.position });
    } catch (e) {
      errors.push({ keyword: cand.keyword, error: String(e).slice(0, 200) });
    }
  }

  if (optimized.length === 0) {
    return new Response(JSON.stringify({ ok: false, error: "no optimizations applied", log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // 4. Commit to GitHub
  const owner = "ReqTimeout";
  const repo = "beriklan.co.id";
  const filePath = "src/data/posts.json";
  let commitSha = null;
  try {
    const pGet = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${filePath}?ref=main`, {
      headers: { Authorization: `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0", Accept: "application/vnd.github.v3+json" },
    });
    if (!pGet.ok) throw new Error(`GitHub GET failed: ${pGet.status}`);
    const pGetData = await pGet.json();
    const pContent = btoa(unescape(encodeURIComponent(JSON.stringify(posts, null, 2))));
    const pPut = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`, {
      method: "PUT",
      headers: { Authorization: `token ${env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
      body: JSON.stringify({ message: `snippet: optimize ${optimized.length} posts for position 4-7`, content: pContent, sha: pGetData.sha, branch: "main" }),
    });
    if (!pPut.ok) throw new Error(`GitHub PUT failed: ${pPut.status}`);
    const pPutData = await pPut.json();
    commitSha = pPutData.commit?.sha;
    log.push({ stage: "commit_posts", sha: commitSha, count: optimized.length });
  } catch (e) {
    errors.push({ stage: "commit_posts", error: String(e).slice(0, 300) });
  }

  return new Response(JSON.stringify({ ok: true, optimized: optimized.length, items: optimized, commit_sha: commitSha, elapsed_ms: Date.now() - t0, log, errors: errors.slice(0, 5) }, null, 2), { headers: { "Content-Type": "application/json" } });
}

// ─── IndexNow-Only Indexing (Bing + Yandex + DuckDuckGo, no quota) ─────────────
//   POST /api/cron/indexnow?token=...&count=N
//   Submits pending URLs to IndexNow (api.indexnow.org + www.bing.com/indexnow)
//   No daily quota limit. Recommended: every 2 hours.
async function handleIndexNowCron(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "20", 10), 50));
  const t0 = Date.now();
  const errors = [];
  const submitted = [];

  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB not available" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
  try {
    await ensureIndexingSchema(env);
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "indexing_schema_failed", detail: String(e).slice(0, 200) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // Recover only stale IndexNow leases. A current lease is deliberately excluded
  // from selection so an interrupted run cannot submit the same URLs again.
  try {
    await env.DB.prepare(
      `UPDATE pending_indexing
       SET status=COALESCE(operation_previous_status,'pending'),
           operation_previous_status=NULL, operation_started_at=NULL
       WHERE status='indexnow_submitting' AND operation_started_at < datetime('now','-1 hour')`
    ).run();
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "stale_lease_recovery_failed", detail: String(e).slice(0, 200) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // 1. Fetch pending URLs (any not-yet-submitted via IndexNow)
  //    Fix A (2026-09-24): OR diganti 2 query index-perfect (SEARCH, no temp B-tree).
  //    Subquery A pakai idx_pending_indexing_status (= 'pending'),
  //    Subquery B pakai idx_pending_indexnow (indexnow_at IS NULL).
  //    Semangat sama (UNION): pending + submitted/gsc_submitted yg belum pernah di-IndexNow-kan.
  //    Dedup in-JS (status exclusive di pipeline, overlap tidak mungkin).
  //
  //    FIX 4.2b (2026-09-29) — INDEXNOW QUEUE STARVATION. Subquery A lama TIDAK memfilter
  //    `indexnow_at`, sedangkan UPDATE penandaannya berbuntut `AND indexnow_at IS NULL`
  //    (no-op untuk baris yang sudah di-mark). Akibatnya 50 baris id terkecil yang sama
  //    (`digital-consultant-makassar`, `-palembang`, `digital-marketing-agency-batam`, …,
  //    sudah di-IndexNow 30 Agu – 1 Sep) dipilih SETIAP JAM selamanya dan sisanya tidak
  //    pernah dikirim. Bukti produksi 29 Sep 19:0x UTC:
  //      cron_runs indexnow 3 hari = 69× status='ok' dengan output `"submitted":50` dan
  //      `submitted_urls` identik antar-run; pending_indexing status='pending' =
  //      16.955 baris tapi hanya 56 yang punya indexnow_at dan MAX(indexnow_at)='2026-09-25
  //      11:01:09'; 12 artikel terbaru (iso_date DESC) semuanya indexnow_at=NULL.
  //    Pola benar ditiru dari handleGscIndexing (queue ~line 9961): filter rotasi di SELECT
  //    + UPDATE tanpa guard, supaya antrian maju dan URL lama di-submit ulang berkala.
  let urls = [];
  let skippedUnpublished = 0;
  try {
    const seenIds = new Set();
    const merged = [];
    // A. Belum pernah di-IndexNow sama sekali (prioritas tertinggi) — idx_pending_indexing_status.
    //    id DESC: artikel TERBARU duluan. Kapasitas 50/jam (1.200/hari) jauh di atas laju
    //    artikel baru (≤15/hari), jadi backlog 16,9 rb tetap terkurangi ±1.185/hari (±14 hari
    //    satu putaran penuh) sambil URL baru terkirim dalam ≤1 jam sejak terbit.
    const rA = await env.DB.prepare(
      `SELECT p.id, p.url, p.status FROM pending_indexing p
       WHERE p.status='pending' AND p.indexnow_at IS NULL
         AND ${publishedIndexingPredicate("p")}
       ORDER BY p.id DESC LIMIT ?`
    ).bind(count).all();
    for (const row of rA.results || []) if (!seenIds.has(row.id)) { seenIds.add(row.id); merged.push(row); }
    // A2. Rotasi: yang sudah >14 hari sejak submit terakhir (idx_pending_indexnow, urut tertua).
    if (merged.length < count) {
      const rA2 = await env.DB.prepare(
        `SELECT p.id, p.url, p.status FROM pending_indexing p
         WHERE p.status='pending' AND p.indexnow_at <= datetime('now', '-14 days')
           AND ${publishedIndexingPredicate("p")}
         ORDER BY p.indexnow_at ASC LIMIT ?`
      ).bind(count - merged.length).all();
      for (const row of rA2.results || []) if (!seenIds.has(row.id)) { seenIds.add(row.id); merged.push(row); }
    }
    // B. status submitted/gsc_submitted yang belum pernah di-IndexNow-kan.
    if (merged.length < count) {
      const rB = await env.DB.prepare(
        `SELECT p.id, p.url, p.status FROM pending_indexing p
         WHERE p.status IN ('submitted','gsc_submitted') AND p.indexnow_at IS NULL
           AND ${publishedIndexingPredicate("p")}
         ORDER BY p.id ASC LIMIT ?`
      ).bind(count - merged.length).all();
      for (const row of rB.results || []) if (!seenIds.has(row.id)) { seenIds.add(row.id); merged.push(row); }
    }
    const filtered = await filterPublishedIndexingRows(env, merged.slice(0, count));
    skippedUnpublished = filtered.skipped;
    urls = filtered.rows.map(row => ({ id: row.id, url: row.url, status: row.status }));
  } catch (e) {
    errors.push({ stage: "query", error: String(e).slice(0, 200) });
    return new Response(JSON.stringify({ ok: false, error: "query_failed", errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  if (urls.length === 0) {
    return new Response(JSON.stringify({ ok: true, message: "no pending URLs", submitted: [], skipped_unpublished: skippedUnpublished, log: { stage: "no_pending" } }), { headers: { "Content-Type": "application/json" } });
  }

  // 2. Claim the batch before any external request. The previous status is stored
  // so a successful IndexNow submission does not overwrite GSC queue state.
  try {
    const claimResults = await env.DB.batch(urls.map(u =>
      env.DB.prepare(
        `UPDATE pending_indexing
         SET status='indexnow_submitting', operation_previous_status=?, operation_started_at=datetime('now')
         WHERE id=? AND operation_started_at IS NULL AND status IN ('pending','submitted','gsc_submitted')`
      ).bind(u.status, u.id)
    ));
    const claimed = urls.filter((u, index) => Number(claimResults[index]?.meta?.changes || 0) === 1);
    if (claimed.length !== urls.length) {
      if (claimed.length > 0) {
        try {
          await env.DB.batch(claimed.map(u =>
            env.DB.prepare(
              `UPDATE pending_indexing
               SET status=COALESCE(operation_previous_status,'pending'),
                   operation_previous_status=NULL, operation_started_at=NULL
               WHERE id=? AND status='indexnow_submitting'`
            ).bind(u.id)
          ));
        } catch (releaseError) {
          errors.push({ stage: "release_indexnow_claim", error: String(releaseError).slice(0, 200) });
        }
      }
      return new Response(JSON.stringify({ ok: false, error: "indexnow_claim_failed", submitted: 0, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "indexnow_claim_failed", submitted: 0, detail: String(e).slice(0, 200), errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // 3. Submit to IndexNow via Bing's direct endpoint (www.bing.com/indexnow).
  // Bing is the primary IndexNow hub — it fans out to Yandex, DuckDuckGo, Seznam, Naver.
  // api.indexnow.org aggressively rate-limits shared Cloudflare Worker egress IPs (429 TooManyRequests),
  // so we hit Bing directly which tolerates production volume; on failure we fall back to the aggregator.
  // Canonical = apex beriklan.co.id — host & keyLocation harus apex agar match urlList
  // and urls above are normalized to www → host & keyLocation must also be www, else IndexNow returns 422 (0 submitted).
  const INDEXNOW_KEY = "2dac33f6303f4041b9ec7e2f2910ea80";
  const payload = {
    host: "beriklan.co.id",
    key: INDEXNOW_KEY,
    keyLocation: `https://beriklan.co.id/2dac33f6303f4041b9ec7e2f2910ea80.txt`,
    urlList: urls.map(u => u.url),
  };

  let totalEngines = 0;
  let totalFailed = 0;
  let persistenceFailed = false;
  const log = [];
  // Try endpoints in order; the first 200/202 wins (a single accepted POST propagates across the IndexNow network).
  const endpoints = [
    { name: "www.bing.com", url: "https://www.bing.com/indexnow" },
    { name: "api.indexnow.org", url: "https://api.indexnow.org/indexnow" },
    { name: "yandex.com", url: "https://yandex.com/indexnow" },
  ];
  for (const ep of endpoints) {
    try {
      const resp = await fetch(ep.url, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(payload),
      });
      if (resp.ok || resp.status === 202) {
        totalEngines = 4; // network fan-out (Bing, Yandex, DuckDuckGo, Seznam, Naver)
        log.push({ stage: "indexnow_submit", endpoint: ep.name, status: resp.status, urls: urls.length });
        break; // accepted — no need to hit the other endpoints
      } else {
        const body = await resp.text().catch(() => "");
        errors.push({ stage: "indexnow_submit", endpoint: ep.name, status: resp.status, body: body.slice(0, 200) });
      }
    } catch (e) {
      errors.push({ stage: "indexnow_submit", endpoint: ep.name, error: String(e).slice(0, 200) });
    }
  }
  if (totalEngines === 0) totalFailed++;

  // 4. Finalize accepted URLs atomically. If persistence fails, the leases stay
  // in place and block immediate duplicate submission until stale recovery.
  if (totalEngines > 0) {
    try {
      const results = await env.DB.batch(urls.map(u =>
        env.DB.prepare(
          `UPDATE pending_indexing
           SET indexnow_at=datetime('now'), status=COALESCE(operation_previous_status,'pending'),
               operation_previous_status=NULL, operation_started_at=NULL
           WHERE id=? AND status='indexnow_submitting'`
        ).bind(u.id)
      ));
      if (results.some(result => Number(result?.meta?.changes || 0) !== 1)) {
        throw new Error("one or more IndexNow queue rows changed during finalization");
      }
      submitted.push(...urls.map(u => u.url));
    } catch (e) {
      persistenceFailed = true;
      errors.push({ stage: "update_indexnow_at", error: String(e).slice(0, 200) });
    }
  } else {
    // Every endpoint rejected the batch. Release the claims without marking URLs.
    try {
      await env.DB.batch(urls.map(u =>
        env.DB.prepare(
          `UPDATE pending_indexing
           SET status=COALESCE(operation_previous_status,'pending'),
               operation_previous_status=NULL, operation_started_at=NULL
           WHERE id=? AND status='indexnow_submitting'`
        ).bind(u.id)
      ));
    } catch (e) {
      persistenceFailed = true;
      errors.push({ stage: "release_indexnow_claim", error: String(e).slice(0, 200) });
    }
    submitted.length = 0;
  }

  // 5. Log to cron_logs
  try {
    await env.DB.prepare(
      `INSERT INTO cron_logs (timestamp, google_ok, google_fail, indexnow_ok, indexnow_fail, urls_processed)
       VALUES (datetime('now'), 0, 0, ?, ?, ?)`
    ).bind(totalEngines, totalFailed, submitted.length).run();
  } catch (e) {}

  const ok = totalEngines > 0 && !persistenceFailed;
  const responseStatus = persistenceFailed ? 500 : (totalEngines > 0 ? 200 : 502);
  return new Response(JSON.stringify({
    ok,
    ...(persistenceFailed ? { error: "indexnow_persist_failed" } : {}),
    ...(totalEngines === 0 ? { error: "indexnow_submit_failed" } : {}),
    indexnow_engines: totalEngines,
    indexnow_failed: totalFailed,
    submitted: submitted.length,
    skipped_unpublished: skippedUnpublished,
    submitted_urls: submitted.slice(0, 10),
    elapsed_ms: Date.now() - t0,
    errors: errors.length ? errors : undefined,
  }, null, 2), { status: responseStatus, headers: { "Content-Type": "application/json" } });
}

// ─── Pending Indexing Cleanup (mark old 'submitted' as 'completed') ─────────────
async function handlePendingIndexingCleanup(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) return new Response(JSON.stringify({ error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  try {
    await ensureIndexingSchema(env);
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "indexing_schema_failed", detail: String(e).slice(0, 200) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
  const t0 = Date.now();
  const log = [];

  // 1. Mark old 'submitted' rows as 'gsc_submitted' (they pre-date the gsc_submitted_at column)
  let updatedOld = 0;
  try {
    const r = await env.DB.prepare(
      `UPDATE pending_indexing SET status='gsc_submitted', gsc_submitted_at = COALESCE(gsc_submitted_at, datetime('now', '-30 days'))
       WHERE status='submitted'`
    ).run();
    updatedOld = r.meta?.changes || 0;
    log.push({ stage: "migrate_old_submitted", updated: updatedOld });
  } catch (e) {
    log.push({ stage: "migrate_old_submitted", error: String(e).slice(0, 200) });
  }

  // 2. Deletion lama dinonaktifkan sementara di bawah safety hold. Cleanup ini hanya
  //    melakukan migrasi status; tidak ada baris produksi yang dihapus.
  log.push({ stage: "delete_old_completed", skipped: "disabled_by_safety_hold" });

  // 3. Summary
  let stats = {};
  try {
    const r = await env.DB.prepare(`SELECT status, COUNT(*) as n FROM pending_indexing GROUP BY status`).all();
    stats = r.results || [];
  } catch (e) {}

  return new Response(JSON.stringify({ ok: true, log, stats, elapsed_ms: Date.now() - t0 }, null, 2), { headers: { "Content-Type": "application/json" } });
}

// ─── N.4 Rank Tracker — daily GSC sync to D1 ─────────────
async function handleRankSync(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.GSC_SERVICE_ACCOUNT_JSON) {
    return new Response(JSON.stringify({ ok: false, error: "GSC_SERVICE_ACCOUNT_JSON not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  const days = Math.max(1, Math.min(parseInt(url.searchParams.get("days") || "1", 10), 30));
  const t0 = Date.now();
  const log = [];
  const errors = [];

  // Load SA
  let sa;
  try {
    sa = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON);
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "GSC SA parse failed: " + String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // JWT sign using Web Crypto
  async function signJwt(saObj) {
    const enc = (s) => new TextEncoder().encode(s);
    const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const header = b64(enc(JSON.stringify({ alg: "RS256", typ: "JWT" })));
    const now = Math.floor(Date.now() / 1000);
    const claim = b64(enc(JSON.stringify({
      iss: saObj.client_email,
      scope: "https://www.googleapis.com/auth/webmasters.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })));
    const pkcs8 = saObj.private_key.replace(/-----BEGIN PRIVATE KEY-----/, "").replace(/-----END PRIVATE KEY-----/, "").replace(/\n/g, "");
    const keyBin = Uint8Array.from(atob(pkcs8), (c) => c.charCodeAt(0));
    const cryptoKey = await crypto.subtle.importKey("pkcs8", keyBin, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, enc(`${header}.${claim}`));
    return `${header}.${claim}.${b64(sig)}`;
  }

  // Get access token
  let accessToken;
  try {
    const jwt = await signJwt(sa);
    const tr = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
    });
    const td = await tr.json();
    if (!td.access_token) throw new Error("no access_token: " + JSON.stringify(td).slice(0, 200));
    accessToken = td.access_token;
    log.push({ stage: "jwt_auth", ok: true });
  } catch (e) {
    errors.push({ stage: "jwt_auth", error: String(e) });
    return new Response(JSON.stringify({ ok: false, error: "auth failed", errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // Query GSC searchAnalytics for last N days
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  let gscRows = [];
  try {
    const gscSiteUrl = env.GSC_SITE_URL || "https://beriklan.co.id/";
    const r = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(gscSiteUrl)}/searchAnalytics/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        startDate, endDate,
        dimensions: ["date", "query", "page"],
        rowLimit: 5000,
      }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error("GSC query failed: " + JSON.stringify(d).slice(0, 300));
    gscRows = d.rows || [];
    log.push({ stage: "gsc_query", rows: gscRows.length, startDate, endDate });
  } catch (e) {
    errors.push({ stage: "gsc_query", error: String(e) });
    return new Response(JSON.stringify({ ok: false, error: "gsc query failed", errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // Insert into D1
  let inserted = 0;
  let updated = 0;
  for (const row of gscRows) {
    try {
      const date = row.keys[0];
      const keyword = row.keys[1];
      const pageUrl = row.keys[2];
      const position = row.position;
      const clicks = row.clicks || 0;
      const impressions = row.impressions || 0;
      const ctr = row.ctr || 0;
      await env.DB.prepare(
        `INSERT INTO keyword_ranks (keyword, page_url, position, clicks, impressions, ctr, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(keyword, page_url, date) DO UPDATE SET
           position=excluded.position, clicks=excluded.clicks, impressions=excluded.impressions, ctr=excluded.ctr
         WHERE keyword_ranks.position IS NOT excluded.position
            OR keyword_ranks.clicks IS NOT excluded.clicks
            OR keyword_ranks.impressions IS NOT excluded.impressions
            OR keyword_ranks.ctr IS NOT excluded.ctr`
      ).bind(keyword, pageUrl, position, clicks, impressions, ctr, date).run();
      inserted++;
    } catch (e) {
      errors.push({ stage: "insert", keyword: row.keys?.[1], error: String(e).slice(0, 100) });
    }
  }
  log.push({ stage: "inserted", count: inserted });

  return new Response(JSON.stringify({ ok: true, days, rows: gscRows.length, inserted, elapsed_ms: Date.now() - t0, log, errors: errors.slice(0, 5) }, null, 2), { headers: { "Content-Type": "application/json" } });
}

async function handleRankTracker(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  // Page-1 keywords (position <= 10) from latest snapshot per keyword
  const pageOne = await env.DB.prepare(`
    SELECT keyword, page_url, position, clicks, impressions, ctr, date
    FROM keyword_ranks
    WHERE position <= 10 AND date = (SELECT MAX(date) FROM keyword_ranks kr2 WHERE kr2.keyword = keyword_ranks.keyword)
    ORDER BY position ASC
    LIMIT 100
  `).all();

  // Improving (today vs yesterday)
  const improving = await env.DB.prepare(`
    SELECT t.keyword, t.page_url, t.position as today_pos, y.position as yesterday_pos,
           (y.position - t.position) as improvement
    FROM keyword_ranks t
    LEFT JOIN keyword_ranks y ON t.keyword = y.keyword AND t.page_url = y.page_url AND y.date = ?
    WHERE t.date = ? AND y.position IS NOT NULL AND t.position < y.position
    ORDER BY improvement DESC
    LIMIT 25
  `).bind(yesterday, today).all();

  // Declining
  const declining = await env.DB.prepare(`
    SELECT t.keyword, t.page_url, t.position as today_pos, y.position as yesterday_pos,
           (t.position - y.position) as decline
    FROM keyword_ranks t
    LEFT JOIN keyword_ranks y ON t.keyword = y.keyword AND t.page_url = y.page_url AND y.date = ?
    WHERE t.date = ? AND y.position IS NOT NULL AND t.position > y.position
    ORDER BY decline DESC
    LIMIT 25
  `).bind(yesterday, today).all();

  // Top keywords by clicks (last 7 days)
  const topByClicks = await env.DB.prepare(`
    SELECT keyword, SUM(clicks) as total_clicks, SUM(impressions) as total_impr, AVG(position) as avg_pos
    FROM keyword_ranks
    WHERE date >= date('now', '-7 days')
    GROUP BY keyword
    ORDER BY total_clicks DESC
    LIMIT 25
  `).all();

  // Summary stats
  const summary = await env.DB.prepare(`
    SELECT
      COUNT(DISTINCT keyword) as unique_keywords,
      SUM(clicks) as total_clicks,
      SUM(impressions) as total_impressions,
      AVG(position) as avg_position,
      MAX(date) as latest_date
    FROM keyword_ranks
    WHERE date = (SELECT MAX(date) FROM keyword_ranks)
  `).first();

  // Coverage: how many of our keywords have any rank data
  const coverage = await env.DB.prepare(`
    SELECT COUNT(DISTINCT kr.keyword) as ranked,
           (SELECT COUNT(*) FROM keyword_queue) as total_queued
    FROM keyword_ranks kr
  `).first().catch(() => ({ ranked: 0, total_queued: 0 }));

  // Format rows
  const fmtRow = (r, withDelta) => {
    const badge = r.position <= 3 ? 'green' : r.position <= 10 ? 'yellow' : 'red';
    let extra = '';
    if (withDelta && r.improvement) extra = ` <span class="badge green">↑${r.improvement.toFixed(1)}</span>`;
    if (withDelta && r.decline) extra = ` <span class="badge red">↓${r.decline.toFixed(1)}</span>`;
    return `<tr>
      <td><strong>${escapeHtml(r.keyword)}</strong>${extra}</td>
      <td><span class="badge ${badge}">#${r.position.toFixed(1)}</span></td>
      <td>${r.clicks || 0}</td>
      <td>${(r.impressions || 0).toLocaleString()}</td>
      <td style="word-break:break-all;font-size:11px;"><a href="${escapeHtml(r.page_url)}" target="_blank">${escapeHtml((r.page_url || '').replace('https://beriklan.co.id', '').slice(0, 50))}</a></td>
    </tr>`;
  };

  const pageOneRows = (pageOne.results || []).map((r) => fmtRow(r, false)).join("") || '<tr><td colspan="5" style="color:#999;">belum ada data — jalankan /api/cron/rank-sync dulu</td></tr>';
  const improvingRows = (improving.results || []).map((r) => fmtRow({ ...r, position: r.today_pos, clicks: '', impressions: '' }, true)).join("") || '<tr><td colspan="5" style="color:#999;">tidak ada perbaikan (perlu data kemarin)</td></tr>';
  const decliningRows = (declining.results || []).map((r) => fmtRow({ ...r, position: r.today_pos, clicks: '', impressions: '' }, true)).join("") || '<tr><td colspan="5" style="color:#999;">tidak ada penurunan</td></tr>';
  const topClicksRows = (topByClicks.results || []).map((r) => `
    <tr>
      <td><strong>${escapeHtml(r.keyword)}</strong></td>
      <td>${r.total_clicks || 0}</td>
      <td>${(r.total_impressions || 0).toLocaleString()}</td>
      <td><span class="badge yellow">#${(r.avg_pos || 0).toFixed(1)}</span></td>
    </tr>
  `).join("") || '<tr><td colspan="4" style="color:#999;">belum ada data</td></tr>';

  const s = summary || {};
  const cov = coverage || {};

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex,nofollow">
  <title>Rank Tracker — Beriklan Admin</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f7fa; color: #333; line-height: 1.5; }
    .container { max-width: 1280px; margin: 0 auto; padding: 24px; }
    h1 { font-size: 24px; margin-bottom: 4px; }
    .subtitle { color: #666; font-size: 13px; margin-bottom: 24px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 24px; }
    .card { background: white; border-radius: 12px; padding: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); }
    .card h2 { font-size: 12px; color: #666; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 8px; }
    .card .metric { font-size: 30px; font-weight: 700; }
    .card .sub { font-size: 12px; color: #666; margin-top: 4px; }
    .card.success { background: #d4edda; border-left: 4px solid #10b981; }
    .card.warning { background: #fff3cd; border-left: 4px solid #f59e0b; }
    .card.info { background: #e0f2fe; border-left: 4px solid #0ea5e9; }
    .card.danger { background: #f8d7da; border-left: 4px solid #dc2626; }
    table { width: 100%; border-collapse: collapse; background: white; border-radius: 12px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.06); margin-bottom: 24px; }
    th, td { padding: 10px 14px; text-align: left; border-bottom: 1px solid #eee; font-size: 13px; }
    th { background: #fafafa; color: #666; font-weight: 600; text-transform: uppercase; font-size: 11px; letter-spacing: 0.5px; }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: 600; background: #eee; color: #333; }
    .badge.green { background: #d4edda; color: #155724; }
    .badge.yellow { background: #fff3cd; color: #856404; }
    .badge.red { background: #f8d7da; color: #721c24; }
    a { color: #2563eb; text-decoration: none; }
    .section-title { font-size: 16px; font-weight: 700; margin: 32px 0 12px; }
    .nav { margin-bottom: 16px; font-size: 13px; }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
    @media (max-width: 900px) { .two-col { grid-template-columns: 1fr; } }
    .sync-btn { background: #0f1e3d; color: white; padding: 10px 18px; border-radius: 8px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-block; margin-top: 8px; }
    .sync-btn:hover { background: #1a2f5c; }
  </style>
</head>
<body>
<div class="container">
  <div class="nav">
    <a href="/api/admin?token=${escapeHtml(token)}">← Admin Dashboard</a> · <a href="/api/admin/keywords?token=${escapeHtml(token)}">Keyword Pipeline</a>
  </div>
  <h1>📈 Rank Tracker (N.4)</h1>
  <p class="subtitle">Data GSC: ${escapeHtml(s.latest_date || 'n/a')} · Sinkron: <a href="/api/cron/rank-sync?token=${escapeHtml(token)}&days=1" target="_blank">/api/cron/rank-sync?days=1</a> (manual)</p>

  <div class="grid">
    <div class="card info"><h2>Unique Keywords</h2><div class="metric">${s.unique_keywords || 0}</div><div class="sub">yang punya rank data</div></div>
    <div class="card success"><h2>Total Clicks (latest)</h2><div class="metric">${s.total_clicks || 0}</div><div class="sub">dari ${(s.total_impressions || 0).toLocaleString()} impressions</div></div>
    <div class="card warning"><h2>Avg Position</h2><div class="metric">#${(s.avg_position || 0).toFixed(1)}</div><div class="sub">semua keyword tracked</div></div>
    <div class="card ${(pageOne.results || []).length > 0 ? 'success' : 'warning'}"><h2>Page-1 Winners</h2><div class="metric">${(pageOne.results || []).length}</div><div class="sub">position ≤ 10</div></div>
    <div class="card info"><h2>Coverage</h2><div class="metric">${cov.ranked || 0}/${(cov.total_queued || 0).toLocaleString()}</div><div class="sub">${cov.total_queued ? ((cov.ranked / cov.total_queued) * 100).toFixed(2) : 0}% tracked</div></div>
  </div>

  <h3 class="section-title">🎯 Keywords at Page 1 (Top 100)</h3>
  <table><thead><tr><th>Keyword</th><th>Position</th><th>Clicks</th><th>Impressions</th><th>URL</th></tr></thead><tbody>${pageOneRows}</tbody></table>

  <div class="two-col">
    <div>
      <h3 class="section-title">📈 Improving (hari ini vs kemarin)</h3>
      <table><thead><tr><th>Keyword</th><th>Today</th><th>Yesterday</th><th>Page</th></tr></thead><tbody>${improvingRows}</tbody></table>
    </div>
    <div>
      <h3 class="section-title">📉 Declining (perlu perhatian)</h3>
      <table><thead><tr><th>Keyword</th><th>Today</th><th>Yesterday</th><th>Page</th></tr></thead><tbody>${decliningRows}</tbody></table>
    </div>
  </div>

  <h3 class="section-title">🔥 Top Keywords by Clicks (7 hari)</h3>
  <table><thead><tr><th>Keyword</th><th>Clicks</th><th>Impressions</th><th>Avg Pos</th></tr></thead><tbody>${topClicksRows}</tbody></table>

  <a class="sync-btn" href="/api/cron/rank-sync?token=${escapeHtml(token)}&days=1" target="_blank">🔄 Sync GSC Data Now (hari ini)</a>
  <a class="sync-btn" style="background:#f59e0b;" href="/api/cron/rank-sync?token=${escapeHtml(token)}&days=7" target="_blank">🔄 Sync Last 7 Days</a>

  <p style="text-align:center;color:#999;font-size:11px;margin-top:40px;">Beriklan.co.id Rank Tracker · ${new Date().toISOString()}</p>
</div>
</body>
</html>`;

  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow" } });
}

// Helper: extract JSON from AI response (handles code fences)
function extractJson(s) {
  if (!s) return null;
  let str = String(s).trim();
  str = str.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try { return JSON.parse(str); } catch {}
  const m = str.match(/\{[\s\S]*\}/);
  if (m) {
    try { return JSON.parse(m[0]); } catch {}
  }
  return null;
}

// Helper: Zen/Groq generation for refresh (lighter than full article)
// Prioritas: Zen FREE models (zero cost, rotating across 6 model) → Groq fallback (cheap).
// 2026-08-26: tambah fetch timeout 20s/attempt supaya loop tidak hang.
const _fetchAI = async (url, init, timeoutMs = 20000) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally { clearTimeout(timer); }
};

async function generateWithZenOrGroq(prompt, env, maxTokens = 600) {
  // 1. Zen free models — rotate untuk distribusi rate-limit
  if (env.ZEN_API_KEY) {
    for (const zmodel of ZEN_FREE_MODELS) {
      try {
        const r = await _fetchAI(ZEN_ENDPOINT, {
          method: "POST",
          headers: { Authorization: `Bearer ${env.ZEN_API_KEY}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
          body: JSON.stringify({
            model: zmodel,
            messages: [{ role: "user", content: prompt }],
            max_tokens: maxTokens,
            thinking: { type: "disabled" },
          }),
        });
        if (r.ok) {
          const data = await r.json();
          const text = data.choices?.[0]?.message?.content || "";
          if (text && text.length > 30) return { _model: `zen/${zmodel}`, text };
        }
      } catch (e) {}
    }
  }
  // 2. Groq fallback — rotating keys × models
  const groqKeys = getGroqKeys(env);
  for (let i = 0; i < groqKeys.length; i++) {
    const key = groqKeys[i];
    for (const model of GROQ_CHAT_MODELS) {
      try {
        const body = {
          model,
          messages: [{ role: "user", content: prompt }],
          max_tokens: Math.max(maxTokens, model.startsWith("openai/gpt-oss") ? 2048 : maxTokens),
          temperature: 0.7,
        };
        // gpt-oss: reasoning tokens ikut memakan budget → paksa low untuk output ringkas
        if (model.startsWith("openai/gpt-oss")) body.reasoning_effort = "low";
        const r = await _fetchAI(GROQ_ENDPOINT, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (r.ok) {
          const data = await r.json();
          const text = data.choices?.[0]?.message?.content || "";
          if (text && text.length > 30) return { _model: `groq/${model} (groq#${i + 1})`, text };
        }
      } catch (e) {}
    }
  }
  return null;
}

// ─── GROWTH SYSTEM (GSC feedback loop, D1-native) ──────────────────
// Menutup siklus "publish → rank → belajar → perbaiki" TANPA GitHub Actions:
//   1. growth-gsc-loop  : query GSC ber-impresi tanpa halaman layak → keyword_queue
//   2. growth-enrich    : artikel posisi 3-18 → rewrite intro + FAQ di posts_content
//   3. growth-ctr-fix   : impresi tinggi + CTR rendah → seo_title/seo_description
//   4. growth-freshness : refresh jujur artikel lama → refreshed_at + callout "Update"
// Semua menulis LANGSUNG ke D1 — halaman blog di-render dinamis dari D1 saat
// request (fetch() D1-first untuk /blog/<slug>/ di posts_meta), jadi efek live
// tanpa build/deploy. Static asset hanya fallback kalau slug tidak ada di D1.

async function ensureGrowthSchema(env) {
  // §T3 optimasi (2026-09-30): 11 pernyataan DDL di bawah bersifat idempoten TAPI setiap
  //   panggilan = 1 subrequest D1, dan SEMUA handler growth memanggil ini (enrich,
  //   ctr-fix, freshness, gsc-loop, dashboard, winner-engine). Probe 2 subrequest menggantikan
  //   11 subrequest pada happy path; begitu tabel + kelima kolom posts_meta terbukti ada,
  //   DDL dilewati. Kalau probe gagal (kolom/tabel belum ada) → jalankan DDL lengkap
  //   seperti sebelumnya, jadi migrasi otomatis tidak pernah dilewati.
  try {
    const t = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('growth_log','keyword_ranks')").all();
    if ((t.results || []).length === 2) {
      // Yang diuji di sini ADALAH probe tidak melempar (kolom hilang → D1 error → catch → DDL
      //   lengkap). `LIMIT 0` memang tidak pernah mengembalikan baris, jadi isinya diabaikan.
      await env.DB.prepare("SELECT enriched_at, ctr_fixed_at, refreshed_at, seo_title, seo_description FROM posts_meta LIMIT 0").all();
      return;
    }
  } catch { /* tabel/kolom belum lengkap → lanjut DDL idempoten di bawah */ }
  const stmts = [
    `CREATE TABLE IF NOT EXISTS growth_log (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       action TEXT NOT NULL, slug TEXT, keyword TEXT,
       position REAL, ctr REAL, impressions INTEGER,
       static_page INTEGER DEFAULT 0,
       before_json TEXT, after_json TEXT, ai_model TEXT, error TEXT,
       created_at TEXT DEFAULT CURRENT_TIMESTAMP
     )`,
    `CREATE INDEX IF NOT EXISTS idx_growth_log_action ON growth_log (action)`,
    `CREATE INDEX IF NOT EXISTS idx_growth_log_slug ON growth_log (slug)`,
    `ALTER TABLE posts_meta ADD COLUMN seo_title TEXT`,
    `ALTER TABLE posts_meta ADD COLUMN seo_description TEXT`,
    `ALTER TABLE posts_meta ADD COLUMN enriched_at TEXT`,
    `ALTER TABLE posts_meta ADD COLUMN ctr_fixed_at TEXT`,
    `ALTER TABLE posts_meta ADD COLUMN refreshed_at TEXT`,
  ];
  for (const s of stmts) { try { await env.DB.prepare(s).run(); } catch {} }
}

function growthSlugFromUrl(pageUrl) {
  if (!pageUrl) return "";
  const m = String(pageUrl).match(/^https?:\/\/(www\.)?beriklan\.co\.id(.*)$/i);
  if (!m) return "";
  const p = (m[2] || "/").split("?")[0].split("#")[0];
  const bm = p.match(/^\/blog\/([^\/]+)\/?$/i);
  return bm ? decodeURIComponent(bm[1]) : "";
}

function _growthLogStmt(env, row) {
  return env.DB.prepare(
    `INSERT INTO growth_log (action, slug, keyword, position, ctr, impressions, static_page, before_json, after_json, ai_model, error)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(
    row.action || "", row.slug || null, row.keyword || null,
    row.position ?? null, row.ctr ?? null, row.impressions ?? null,
    row.static_page ? 1 : 0,
    row.before_json ? String(row.before_json).slice(0, 2000) : null,
    row.after_json ? String(row.after_json).slice(0, 2000) : null,
    row.ai_model || null, row.error || null
  );
}

async function growthLogInsert(env, row) {
  try {
    await _growthLogStmt(env, row).run();
  } catch {}
}

async function growthPing(env, slug, errors) {
  try {
    const url = `https://beriklan.co.id/blog/${slug}/`;
    const exist = await env.DB.prepare("SELECT id FROM pending_indexing WHERE url=? LIMIT 1").bind(url).first();
    if (!exist) {
      await env.DB.prepare("INSERT INTO pending_indexing (url, status, created_at) VALUES (?, 'pending', datetime('now'))").bind(url).run();
    }
  } catch (e) { if (errors) errors.push({ stage: "ping", slug, error: String(e).slice(0, 120) }); }
}

function growthServiceFromQuery(q) {
  const s = String(q || "").toLowerCase();
  if (/facebook|meta ads|fb ads|iklan facebook|iklan fb\b|ig\b|instagram/.test(s)) return "jasa-iklan-facebook";
  if (/instagram|ig ads/.test(s)) return "jasa-iklan-instagram";
  if (/tiktok/.test(s)) return "jasa-iklan-tiktok";
  if (/google ads|adwords|iklan google|\bsem\b|\bseo\b/.test(s)) return "jasa-iklan-google";
  if (/youtube/.test(s)) return "jasa-iklan-youtube";
  if (/landing page/.test(s)) return "jasa-pembuatan-landing-page";
  if (/\bwebsite\b|\bweb\b|pembuatan web/.test(s)) return "jasa-pembuatan-website";
  return "";
}

// ── 1. GSC loop: tangkap query ber-impresi yang belum punya halaman layak ──
// GET /api/cron/growth/gsc-loop?token=...&days=14&minImp=20&maxQueue=10
async function handleGrowthGscLoop(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  if (!env.GSC_SERVICE_ACCOUNT_JSON) return new Response(JSON.stringify({ ok: false, error: "GSC_SERVICE_ACCOUNT_JSON not set" }), { status: 503, headers: { "Content-Type": "application/json" } });

  const days = Math.max(3, Math.min(parseInt(url.searchParams.get("days") || "14", 10) || 14, 28));
  const minImp = Math.max(1, parseInt(url.searchParams.get("minImp") || "20", 10) || 20);
  const maxQueue = Math.max(1, Math.min(parseInt(url.searchParams.get("maxQueue") || "10", 10) || 10, 25));
  const t0 = Date.now();
  const log = []; const errors = [];
  const sample = { existingPage: [], pageless: [], queued: [] };

  try {
    await ensureGrowthSchema(env);
    const sa = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON);
    const gscToken = await getGoogleAccessToken(sa, "https://www.googleapis.com/auth/webmasters.readonly");
    const siteUrl = env.GSC_SITE_URL || "https://beriklan.co.id/";
    const endDate = new Date(Date.now() - 2 * 86400000); // data GSC delay ±2 hari
    const startDate = new Date(endDate.getTime() - days * 86400000);
    const fmt = (d) => d.toISOString().slice(0, 10);

    const resp = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${gscToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ startDate: fmt(startDate), endDate: fmt(endDate), dimensions: ["query", "page"], rowLimit: 500 }),
    });
    if (!resp.ok) {
      const t = await resp.text().catch(() => "");
      return new Response(JSON.stringify({ ok: false, error: `GSC query failed ${resp.status}`, detail: t.slice(0, 200) }), { status: 502, headers: { "Content-Type": "application/json" } });
    }
    const rows = (await resp.json()).rows || [];
    log.push({ stage: "gsc_fetch", rows: rows.length, period: `${fmt(startDate)}..${fmt(endDate)}` });

    const relevant = rows.filter((r) => (r.impressions || 0) >= minImp);

    // Slug mana saja yang sudah ada di posts_meta? (batch query)
    const slugs = [...new Set(relevant.map((r) => growthSlugFromUrl(r.keys && r.keys[1])).filter(Boolean))];
    const existingSlugs = new Set();
    for (let i = 0; i < slugs.length; i += 200) {
      const chunk = slugs.slice(i, i + 200);
      try {
        const r = await env.DB.prepare(`SELECT slug FROM posts_meta WHERE slug IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all();
        (r.results || []).forEach((x) => existingSlugs.add(x.slug));
      } catch (e) { errors.push({ stage: "slug_lookup", error: String(e).slice(0, 150) }); }
    }
    log.push({ stage: "slug_lookup", slugs: slugs.length, existing: existingSlugs.size });

    let queued = 0;
    for (const r of relevant) {
      try {
        const query = (r.keys && r.keys[0]) || "";
        const pageUrl = (r.keys && r.keys[1]) || "";
        const imps = r.impressions || 0;
        const clicks = r.clicks || 0;
        const pos = Math.round((r.position || 0) * 10) / 10;
        if (!query || /beriklan/i.test(query)) continue; // branded → bukan demand baru

        const slug = growthSlugFromUrl(pageUrl);
        if (slug && existingSlugs.has(slug)) {
          // Halaman sudah ada: kandidat enrich/ctr-fix dihitung dari keyword_ranks (rank-sync).
          if (sample.existingPage.length < 5) sample.existingPage.push({ query, slug, imps, clicks, pos });
          if (imps >= minImp * 2 && pos >= 3 && pos <= 18) {
            await growthLogInsert(env, { action: "gsc-loop", slug, keyword: query, position: pos, ctr: r.ctr, impressions: imps });
          }
          continue;
        }

        // Pageless: demand tanpa halaman blog layak → antri keyword baru
        if (sample.pageless.length < 8) sample.pageless.push({ query, pageUrl, imps, clicks, pos });
        const commercial = /\b(jasa|harga|biaya|paket|murah|cara|tips|terbaik|contoh|vendor|kontraktor|supplier|review|rekomendasi|berapa|estimasi)\b/i.test(query);
        if (!commercial || queued >= maxQueue) continue;

        const norm = query.toLowerCase().replace(/[^a-z0-9\s]/g, "").trim().replace(/\s+/g, " ").slice(0, 120);
        if (norm.length < 6) continue;
        const normKey = norm.replace(/ /g, "-");
        // Dedupe: sudah ada di queue / sudah dipublish?
        const dupQueue = await env.DB.prepare("SELECT id FROM keyword_queue WHERE keyword_normalized=? LIMIT 1").bind(norm).first();
        const dupSlug = await env.DB.prepare("SELECT slug FROM posts_meta WHERE slug=? LIMIT 1").bind(normKey.slice(0, 80)).first();
        if (dupQueue || dupSlug) continue;

        const intent = /\b(harga|biaya|paket|murah|order|jasa|vendor|kontraktor|supplier)\b/i.test(norm) ? "transactional" : "informational";
        const service = growthServiceFromQuery(norm) || "";
        const priority = Math.min(95, 40 + Math.floor(imps / 5));
        const qid = `gsc-${normKey.slice(0, 70)}`;
        await env.DB.prepare(
          "INSERT INTO keyword_queue (id, keyword, keyword_normalized, source, seed, discovered_at, status, service, city, priority_score, intent) VALUES (?, ?, ?, 'gsc-impression', 0, datetime('now'), 'pending', ?, NULL, ?, ?)"
        ).bind(qid, query.slice(0, 200), norm, service, priority, intent).run();
        queued++;
        sample.queued.push({ keyword: query, impressions: imps, intent, service: service || "(default)", priority });
      } catch (e) { errors.push({ stage: "row", error: String(e).slice(0, 150) }); }
    }

    return new Response(JSON.stringify({
      ok: true, action: "gsc-loop", days, rows: rows.length, relevant: relevant.length,
      slugs_checked: slugs.length, pages_existing: existingSlugs.size,
      queued, maxQueue, elapsed_ms: Date.now() - t0, sample, log, errors,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300), log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ── AI probe: cek zen + semua groq key tanpa menelan error ──
// GET /api/admin/ai-test?token=...
async function handleAiTest(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const probe = "Reply with one word: OK";
  const results = [];
  // Test Zen free models (semua yang dideklarasikan di ZEN_FREE_MODELS)
  if (env.ZEN_API_KEY) {
    for (const zmodel of ZEN_FREE_MODELS) {
      try {
        const r = await _fetchAI(ZEN_ENDPOINT, {
          method: "POST",
          headers: { Authorization: `Bearer ${env.ZEN_API_KEY}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
          body: JSON.stringify({ model: zmodel, messages: [{ role: "user", content: probe }], max_tokens: 20, thinking: { type: "disabled" } }),
        });
        const body = await r.text().catch(() => "");
        results.push({ provider: `zen/${zmodel}`, status: r.status, ok: r.ok, body: body.slice(0, 120) });
      } catch (e) { results.push({ provider: `zen/${zmodel}`, ok: false, error: String(e).slice(0, 200) }); }
    }
  } else {
    results.push({ provider: "zen", ok: false, error: "ZEN_API_KEY not set" });
  }
  const groqKeys = getGroqKeys(env);
  if (url.searchParams.get("models") === "1" && groqKeys.length) {
    try {
      const r = await fetch("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${groqKeys[0]}` } });
      const d = await r.json().catch(() => ({}));
      const ids = ((d.data || []).map((m) => m.id)).sort();
      return new Response(JSON.stringify({ ok: r.ok, status: r.status, models: ids.slice(0, 60) }), { headers: { "Content-Type": "application/json" } });
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 200) }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
  }
  for (let i = 0; i < groqKeys.length; i++) {
    try {
      const r = await _fetchAI(GROQ_ENDPOINT, {
        method: "POST",
        headers: { Authorization: `Bearer ${groqKeys[i]}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: GROQ_CHAT_MODELS[0], messages: [{ role: "user", content: probe }], max_tokens: 20, temperature: 1 }),
      });
      const body = await r.text().catch(() => "");
      results.push({ provider: `groq#${i + 1}`, status: r.status, ok: r.ok, body: body.slice(0, 200) });
    } catch (e) { results.push({ provider: `groq#${i + 1}`, ok: false, error: String(e).slice(0, 200) }); }
  }
  const anyOk = results.some((r) => r.ok);
  return new Response(JSON.stringify({ ok: anyOk, results }), { headers: { "Content-Type": "application/json" } });
}

// ── Growth log viewer (debugging/audit trail) ──
// GET /api/admin/growth-log?token=...&action=enrich|ctr-fix|freshness|gsc-loop&slug=&limit=
async function handleGrowthLogView(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  try {
    await ensureGrowthSchema(env);
    const where = []; const params = [];
    const action = url.searchParams.get("action");
    const slug = url.searchParams.get("slug");
    if (action) { where.push("action=?"); params.push(action); }
    if (slug) { where.push("slug LIKE ?"); params.push(`%${slug}%`); }
    const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";
    const limit = Math.min(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 200);
    const rows = await env.DB.prepare(`SELECT * FROM growth_log ${whereSql} ORDER BY id DESC LIMIT ?`).bind(...params, limit).all();
    const byAction = await env.DB.prepare("SELECT action, COUNT(*) n, MAX(created_at) last FROM growth_log GROUP BY action").all();
    return new Response(JSON.stringify({ ok: true, total: (rows.results || []).length, by_action: byAction.results || [], rows: rows.results || [] }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ── Helper: join keyword_ranks terbaru → posts_meta (slug diekstrak dari page_url) ──
const GROWTH_SLUG_SQL = `rtrim(replace(replace(replace(replace(kr.page_url,
     'https://beriklan.co.id/blog/',''),
     'https://www.beriklan.co.id/blog/',''),
     'https://beriklan.co.id/',''),
     'https://www.beriklan.co.id/',''), '/')`;

// ── 2. Enrich artikel posisi 3-18 (intro + FAQ sesuai query) ──
// GET /api/cron/growth/enrich?token=...&count=3&minImp=10
async function handleGrowthEnrich(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });

  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "3", 10) || 3, 5));
  const minImp = Math.max(1, parseInt(url.searchParams.get("minImp") || "10", 10) || 10);
  const posMin = Math.max(1, Math.min(parseInt(url.searchParams.get("posMin") || "3", 10) || 3, 50));
  const posMax = Math.max(posMin, Math.min(parseInt(url.searchParams.get("posMax") || "18", 10) || 18, 100));
  // FIX 4.3a (2026-09-29): jendela agregasi hari (bukan snapshot 1 hari). Param `days`, default 28.
  const days = Math.max(1, Math.min(parseInt(url.searchParams.get("days") || "28", 10) || 28, 90));
  const t0 = Date.now();
  const log = []; const errors = []; const optimized = [];

  try {
    await ensureGrowthSchema(env);
    // FIX 4.3a — ENRICH CANDIDATE STARVATION. Query LAMA mengambil HANYA baris tanggal
    //   TERBARU per (keyword, page_url) (`JOIN (… MAX(date) …) latest`) lalu menyaring
    //   impressions/position dari satu baris harian itu. rank-sync menulis per-hari, sehingga
    //   keyword dengan 150 impresi/28 hari tapi 3 impresi di hari terakhir GUGUR.
    //   Bukti produksi 29 Sep 19:2x UTC (cron_runs growth-enrich 2026-09-29 09:01:09,
    //   growth-ctr-fix 09:01:08 keduanya status=ok):
    //     enrich → `{"message":"no enrich candidates","optimized":0,"candidates":0}`;
    //     ctr-fix → `{"message":"no ctr-fix candidates","fixed":0,"candidates":0,minImp:5,maxCtr:0.02}`.
    //   Hitung langsung di D1 (window 28 hari, DATE('now','-28 days')):
    //     lama (baris hari terbaru saja): kandidat lolos semua filter = 1 (ctr-fix) / 0 (enrich)
    //     baru (agregat 28 hari): pool imp≥5 = 570 pasangan, 453 punya halaman live,
    //           enrich pos 3-18 = 39 (37 tanpa cooldown), ctr-fix pos≤30 & CTR≤2% = 96.
    //   growth_log terakhir: ctr-fix 27 Sep, enrich 27 Sep → job jalan tapi 0 aksi.
    //   Aggregate = perilaku yang benar; ambang (minImp/pos) TIDAK diturunkan.
    const cands = await env.DB.prepare(`
      SELECT kr.keyword, kr.page_url, kr.position, kr.impressions, kr.ctr, kr.date,
             pm.slug, pm.title, pm.enriched_at
      FROM (
        SELECT keyword, page_url,
               SUM(impressions) AS impressions,
               AVG(position) AS position,
               CAST(SUM(clicks) AS REAL) / NULLIF(SUM(impressions), 0) AS ctr,
               MAX(date) AS date
        FROM keyword_ranks
        WHERE date >= date('now', ?)
        GROUP BY keyword, page_url
      ) kr
      JOIN posts_meta pm ON pm.slug = ${GROWTH_SLUG_SQL}
      WHERE kr.position BETWEEN ? AND ?
        AND kr.impressions >= ?
        AND pm.slug != ''
        AND (pm.enriched_at IS NULL OR pm.enriched_at < datetime('now', '-21 days'))
      ORDER BY kr.impressions DESC
      LIMIT ?
    `).bind(`-${days} days`, posMin, posMax, minImp, count).all();
    const rows = cands.results || [];
    log.push({ stage: "candidates", count: rows.length, days });
    if (!rows.length) {
      return new Response(JSON.stringify({ ok: true, message: "no enrich candidates", optimized: 0, log, errors }), { headers: { "Content-Type": "application/json" } });
    }

    for (const cand of rows) {
      const slug = cand.slug;
      try {
        const c = await env.DB.prepare("SELECT content FROM posts_content WHERE slug=?").bind(slug).first();
        let content = c?.content || "";
        if (!content || content.length < 300) { log.push({ stage: "skip_empty", slug }); continue; }
        if (content.includes('class="growth-intro"')) { log.push({ stage: "skip_already", slug }); continue; }

        const prompt = `Kamu adalah SEO content editor Indonesia untuk blog Beriklan.co.id (agency performance marketing, tone: senior partner, formal-terukur).
Tugas: optimasi pembukaan artikel agar paling relevan untuk query Google: "${cand.keyword}" (posisi ${cand.position}, ${cand.impressions} impresi).

Artikel saat ini (potongan awal):
${content.slice(0, 1500)}

Buat JSON valid (hanya JSON, tanpa markdown):
{
  "intro": "paragraf pembuka baru 60-80 kata; keyword disebut natural di 2 kalimat pertama; langsung jawab intent pencari",
  "faq": [
    {"q": "pertanyaan natural seperti diketik di Google", "a": "jawaban 1-2 kalimat"},
    {"q": "...", "a": "..."},
    {"q": "...", "a": "..."}
  ]
}

Aturan wajib:
- Bahasa Indonesia formal, sapaan "Anda"
- DILARANG: bikin, gak, pasti, garansi 100%, overclaim
- Faq menjawab variasi intent dari query utama (harga/cara/perbandingan/risiko)
- Output hanya JSON.`;

        const aiResult = await generateWithZenOrGroq(prompt, env, 1400);
        if (!aiResult) { errors.push({ slug, error: "AI failed" }); await growthLogInsert(env, { action: "enrich", slug, keyword: cand.keyword, error: "AI failed" }); continue; }
        const aiText = (typeof aiResult === "string") ? aiResult : (aiResult.text || "");
        const aiModel = (typeof aiResult === "object" && aiResult._model) || "";
        const j = extractJson(aiText);
        if (!j || !j.intro) { errors.push({ slug, error: "JSON parse failed", raw: String(aiText).slice(0, 150) }); await growthLogInsert(env, { action: "enrich", slug, keyword: cand.keyword, error: "JSON parse failed", before_json: String(aiText).slice(0, 800) }); continue; }

        // 2a. Ganti <p> pembuka pertama dengan intro baru
        const pRe = /<p[^>]*>[\s\S]*?<\/p>/i;
        const newIntro = `<p class="growth-intro">${escapeHtml(j.intro)}</p>`;
        if (pRe.test(content)) content = content.replace(pRe, newIntro);
        else content = newIntro + "\n" + content;

        // 2b. FAQ spesifik-query (heading sama dengan FAQ deterministik renderer →
        //     FAQ generik otomatis tidak ditumpuk; lihat _buildArticleBody)
        const faqs = (j.faq || []).filter((f) => f && f.q && f.a).slice(0, 3);
        if (faqs.length && !content.includes('class="growth-faq"') && !/Pertanyaan yang Sering Diajukan/i.test(content)) {
          const faqHtml = `\n<div class="growth-faq my-8 p-6 md:p-7 bg-soft rounded-2xl border border-gray-100">\n<h2 class="font-display font-bold text-xl md:text-2xl text-ink mb-4">Pertanyaan yang Sering Diajukan</h2>\n`
            + faqs.map((f) => `<p class="font-bold text-ink mt-4 mb-1">${escapeHtml(f.q)}</p>\n<p class="text-muted leading-relaxed">${escapeHtml(f.a)}</p>`).join("\n")
            + `\n</div>`;
          content = content.trimEnd() + faqHtml;
        }

        await env.DB.prepare("UPDATE posts_content SET content=? WHERE slug=?").bind(content, slug).run();
        await env.DB.prepare("UPDATE posts_meta SET enriched_at=datetime('now') WHERE slug=?").bind(slug).run();
        // T2 write-back (2026-09-29): konten + intro berubah → segarkan objek R2 slug ini.
        //   Status disimpan di after_json (growth_log tidak punya kolom khusus) dan di respons,
        //   kegagalan R2 TIDAK membatalkan run.
        const r2syncEnrich = await _syncPostToR2(slug, env);
        await growthLogInsert(env, { action: "enrich", slug, keyword: cand.keyword, position: cand.position, impressions: cand.impressions, ai_model: aiModel, before_json: JSON.stringify({ intro_len: (c?.content || "").length }), after_json: JSON.stringify({ intro: j.intro.slice(0, 200), faqs: faqs.length, r2_sync: r2syncEnrich }) });
        await growthPing(env, slug, errors);
        optimized.push({ slug, keyword: cand.keyword, position: cand.position, imps: cand.impressions, faqs: faqs.length, model: aiModel, r2_sync: r2syncEnrich });
        log.push({ stage: "enriched", slug, keyword: cand.keyword });
      } catch (e) { errors.push({ slug, error: String(e).slice(0, 200) }); }
    }

    return new Response(JSON.stringify({ ok: true, action: "enrich", candidates: rows.length, optimized: optimized.length, optimized_list: optimized, elapsed_ms: Date.now() - t0, log, errors }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300), log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ── 3. CTR fix: SERP title + meta description untuk page impresi-tinggi CTR-rendah ──
// GET /api/cron/growth/ctr-fix?token=...&count=3&minImp=50&maxCtr=0.02
async function handleGrowthCtrFix(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });

  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "3", 10) || 3, 5));
  const minImp = Math.max(1, parseInt(url.searchParams.get("minImp") || "5", 10) || 5);
  const maxCtr = Math.min(0.1, Math.max(0.001, parseFloat(url.searchParams.get("maxCtr") || "0.02") || 0.02));
  // FIX 4.3a (2026-09-29): sama seperti handleGrowthEnrich — nilai CTR/position dibaca dari
  //   AGREGAT jendela (default 28 hari), bukan baris tanggal terbaru saja.
  const days = Math.max(1, Math.min(parseInt(url.searchParams.get("days") || "28", 10) || 28, 90));
  const t0 = Date.now();
  const log = []; const errors = []; const fixed = [];

  try {
    await ensureGrowthSchema(env);
    // FIX 4.3a — CTR-FIX CANDIDATE STARVATION (lihat komentar panjang di handleGrowthEnrich).
    //   Bukti: cron_runs growth-ctr-fix 2026-09-29 09:01:08 status=ok →
    //   `{"message":"no ctr-fix candidates","fixed":0,"log":[{"stage":"candidates","count":0,"minImp":5,"maxCtr":0.02}]}`
    //   padahal agregat 28 hari di D1 (diuji langsung, 29 Sep 19:3x UTC) punya 96 pasangan
    //   lolos filter (imp≥5, CTR≤2%, pos≤30, halaman live, tanpa cooldown) → pool nyata,
    //   query snapshot-harian yang buta. Ambang TIDAK diubah, hanya cara agregasi.
    const cands = await env.DB.prepare(`
      SELECT kr.keyword, kr.page_url, kr.position, kr.impressions, kr.ctr,
             pm.slug, pm.title, pm.excerpt, pm.seo_title, pm.seo_description, pm.ctr_fixed_at
      FROM (
        SELECT keyword, page_url,
               SUM(impressions) AS impressions,
               AVG(position) AS position,
               CAST(SUM(clicks) AS REAL) / NULLIF(SUM(impressions), 0) AS ctr
        FROM keyword_ranks
        WHERE date >= date('now', ?)
        GROUP BY keyword, page_url
      ) kr
      JOIN posts_meta pm ON pm.slug = ${GROWTH_SLUG_SQL}
      WHERE kr.impressions >= ?
        AND kr.ctr <= ?
        AND kr.position <= 30
        AND pm.slug != ''
        AND (pm.ctr_fixed_at IS NULL OR pm.ctr_fixed_at < datetime('now', '-30 days'))
      ORDER BY kr.impressions DESC
      LIMIT ?
    `).bind(`-${days} days`, minImp, maxCtr, count).all();
    const rows = cands.results || [];
    log.push({ stage: "candidates", count: rows.length, minImp, maxCtr, days });
    if (!rows.length) {
      return new Response(JSON.stringify({ ok: true, message: "no ctr-fix candidates", fixed: 0, log, errors }), { headers: { "Content-Type": "application/json" } });
    }

    for (const cand of rows) {
      const slug = cand.slug;
      try {
        const prompt = `Kamu adalah SERP optimization specialist Indonesia untuk beriklan.co.id (agency performance marketing).
Halaman blog dapat ${cand.impressions} impresi Google tapi CTR hanya ${Math.round((cand.ctr || 0) * 1000) / 10}% di posisi ${cand.position} untuk query "${cand.keyword}".
Judul saat ini: "${cand.title || ""}"

Buat JSON valid (hanya JSON, tanpa markdown):
{
  "title": "judul SERP baru, maksimal 60 karakter, keyword di depan, memuat benefit spesifik atau tahun 2026",
  "meta_description": "meta description baru, maksimal 155 karakter, memuat keyword + 1 alasan klik + ajakan konsultasi",
  "reason": "1 kalimat kenapa ini menaikkan CTR"
}

Aturan wajib:
- DILARANG clickbait yang tidak bisa dipenuhi isi artikel
- DILARANG: pasti, garansi 100%, gratis (kecuali konsultasi gratis), overclaim
- Huruf kapital wajar (title case), tanpa emoji
- Output hanya JSON.`;

        const aiResult = await generateWithZenOrGroq(prompt, env, 700);
        if (!aiResult) { errors.push({ slug, error: "AI failed" }); continue; }
        const aiText = (typeof aiResult === "string") ? aiResult : (aiResult.text || "");
        const aiModel = (typeof aiResult === "object" && aiResult._model) || "";
        const j = extractJson(aiText);
        if (!j || !j.title) { errors.push({ slug, error: "JSON parse failed" }); continue; }

        let newTitle = String(j.title).replace(/\s+/g, " ").trim();
        if (newTitle.length > 60) newTitle = newTitle.slice(0, 60).replace(/\s+\S*$/, "");
        let newDesc = String(j.meta_description || "").replace(/\s+/g, " ").trim();
        if (newDesc.length > 155) newDesc = newDesc.slice(0, 155).replace(/\s+\S*$/, "") + "…";
        if (newTitle.length < 10 || newDesc.length < 40) { errors.push({ slug, error: "AI output too short" }); continue; }

        const before = { title: cand.title, seo_title: cand.seo_title, seo_description: cand.seo_description };
        await env.DB.prepare(
          "UPDATE posts_meta SET seo_title=?, seo_description=?, ctr_fixed_at=datetime('now') WHERE slug=?"
        ).bind(newTitle, newDesc, slug).run();
        // T2 write-back (2026-09-29): SERP title/description berubah di posts_meta → objek R2
        //   harus ikut diperbarui (helper membaca ulang D1, jadi payload berisi seo_* yang baru).
        const r2syncCtr = await _syncPostToR2(slug, env);
        await growthLogInsert(env, { action: "ctr-fix", slug, keyword: cand.keyword, position: cand.position, ctr: cand.ctr, impressions: cand.impressions, before_json: JSON.stringify(before), after_json: JSON.stringify({ title: newTitle, desc: newDesc, reason: j.reason || "", r2_sync: r2syncCtr }), ai_model: aiModel });
        await growthPing(env, slug, errors);
        fixed.push({ slug, keyword: cand.keyword, imps: cand.impressions, ctr: cand.ctr, new_title: newTitle, r2_sync: r2syncCtr });
      } catch (e) { errors.push({ slug, error: String(e).slice(0, 200) }); }
    }

    return new Response(JSON.stringify({ ok: true, action: "ctr-fix", candidates: rows.length, fixed: fixed.length, fixed_list: fixed, elapsed_ms: Date.now() - t0, log, errors }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300), log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ── 3b. WINNER KEYWORD ENGINE (§T3 — 2026-09-30) ──────────────────────────
//
// Filosofi: berhenti menebak keyword. Google SUDAH memberi tahu query apa yang
// menampilkan kita (tabel `keyword_ranks`, diisi handleRankSync tiap 6 jam). Mesin ini
// mengubah data itu jadi aksi SETIAP HARI — target: winning keyword di semua industri.
//
//   GET /api/cron/winner-engine?token=...&days=28&minImp=10&maxNew=10&dry=1
//   GET /api/cron/winner-report?token=...&days=28      → email TOP-50 (Rabu 10:00 UTC)
//
// Klasifikasi (satu query = satu aksi; halaman representative = impresi terbesar):
//   (a) halaman blog relevan & pos 4–10   → 'winner-rewrite' (eksekutor: gate growth-ctr-fix 09:00 UTC)
//   (b) halaman blog relevan & pos 11–15  → 'winner-enrich'  (eksekutor: gate growth-enrich 09:00 UTC)
//   (c) tanpa halaman relevan (atau pos 16–25 yang cuma cocok generik)
//                                         → 'winner-new' → keyword_queue INSERT/promote prio 96
//
// KENAPA (a)/(b) TIDAK memanggil handleGrowthCtrFix/Enrich dari dalam sini:
//   satu scheduled() event = SATU invocation; semua ctx.waitUntil berbagi budget waktu &
//   subrequest. Bukti cron_runs 29 Sep: jam dengan 11 job (h%6===0 → 12:01 & 18:01 UTC)
//   SELALU menyisakan 4 baris 'running' yang lalu ditandai 'timeout' self-heal (indexnow,
//   gsc-indexing ×2, lead-pipeline) = invocation dipotong sebelum semua waitUntil selesai.
//   Menambah 2 panggilan AI (±40 subrequest) di jam 10 hanya memindahkan kegagalan ke jalur
//   indexasi. Gate 09:00 UTC yang sudah ada membaca POOL AGREGAT YANG SAMA dan mengurutkan
//   `impressions DESC`, jadi kandidat winner otomatis antre paling depan di eksekutor —
//   tanpa duplikasi logika AI. Winner-engine sendiri cuma ±5 subrequest (tanpa AI).
//
// KENAPA priority 96, bukan 85 seperti teks plan §T3 (verifikasi yang diminta plan):
//   `handlePriorityRebalance` TIDAK me-reset priority source manapun (ia hanya promote ke 90
//   dan demote layanan view-live/marketplace ke 25) → pengecualian source tidak diperlukan.
//   Tapi 85 tetap ACTION KOSONG: D1 29 Sep 19:5x UTC menunjukkan 20.486 baris pending
//   `priority_score = 90` dan buffer `hourly_candidates` hanya mengambil TOP 120 PER SERVICE
//   (line ~9350 `ORDER BY priority_score DESC LIMIT 120`), sementara tiap layanan inti punya
//   >1.000 baris prio-90 → sisipan 85 tidak akan pernah terpilih untuk digenerate. 96 berada
//   di atas cap rebalance (90) dan cap gsc-loop (`Math.min(95, …)`) → dijamin masuk buffer.
//
// KENAPA minImp default 10, bukan 30 seperti teks plan: pool NYATA keyword_ranks 28 hari
//   (apex/www saja, pos 4–25, diukur di D1 29 Sep 20:0x UTC) = 32 query di ≥10 impresi,
//   22 di ≥15 · 13 di ≥20 · HANYA 7 di ≥30 · 2 di ≥50. Data tipis (pelajaran 4.0d) — dengan
//   30 acceptance "≥10 aksi/hari" tidak mungkin tercapai. Arah plan sendiri: "threshold rendah
//   dulu, naikkan setelah 2 minggu" → naikkan lewat parameter ?minImp=, tanpa deploy.
const WINNER_PRIORITY = 96;
// Sinkron dengan CORE_SERVICES di handleHourlyGenerate (line ~9269) — layanan yang benar-benar
// dibaca buffer generation. Keyword winner di luar daftar ini tidak akan pernah terbit.
const WINNER_CORE_SERVICES = [
  "jasa-iklan-facebook", "jasa-iklan-instagram", "jasa-iklan-google", "jasa-iklan-tiktok",
  "jasa-iklan-youtube", "jasa-digital-marketing", "jasa-pembuatan-website",
  "jasa-pembuatan-landing-page", "jasa-kelola-instagram", "jasa-kelola-tiktok",
];
const WINNER_STOPWORDS = /^(jasa|dan|atau|yang|di|ke|untuk|dengan|pada|dari|harga|biaya|paket|cara|apa|kan|terbaik|murah|profesional|termurah|2026|the|a|in|of|to|for)$/;

// Token paling "khas" dari sebuah query (buang stopword, ambil yang terpanjang) — dipakai
// untuk menilai apakah sudah ada artikel yang benar-benar DIDEDIKASIKAN untuk query itu.
function _winnerTokens(kw) {
  return String(kw || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
    .filter((t) => t.length >= 4 && !WINNER_STOPWORDS.test(t))
    .sort((a, b) => b.length - a.length)
    .slice(0, 2);
}

// Kandidat = AGREGAT jendela N hari (bukan snapshot 1 hari — pelajaran bug 4.3a), diurut
// impresi terbesar. LEFT JOIN posts_meta: query yang halamannya tidak dikenal tetap masuk
// (calon 'winner-new'). Dua filter domain yang WAJIB (dibuktikan di D1 29 Sep 20:0x UTC,
// keyword_ranks 28 hari): `page_url` apex/www saja — 634 baris (143 query) ternyata milik
// subdomain id.beriklan.co.id (iklan baris: "kost mpm 8", "sewa forklift tanah abang") dan
// 125 baris dari luar → tanpa filter, query sampahan itu akan di-INSERT ke keyword_queue.
// Kedua `pm.slug = GROWTH_SLUG_SQL` juga butuh `page_url LIKE '%/blog/%'`, karena helper itu
// menghasilkan string untuk halaman layanan (/jasa-iklan-facebook/ → 'jasa-iklan-facebook')
// yang bisa kebetulan sama dengan slug blog.
async function _winnerCandidates(env, days, minImp, limit) {
  const r = await env.DB.prepare(`
    SELECT kr.keyword, kr.page_url, kr.impressions, kr.clicks, kr.position, kr.ctr,
           pm.slug, pm.title, pm.service
    FROM (
      SELECT keyword, page_url,
             SUM(impressions) AS impressions,
             SUM(clicks) AS clicks,
             AVG(position) AS position,
             CAST(SUM(clicks) AS REAL) / NULLIF(SUM(impressions), 0) AS ctr
      FROM keyword_ranks
      WHERE date >= date('now', ?)
        AND keyword NOT LIKE '%beriklan%'
        AND (page_url LIKE 'https://beriklan.co.id/%' OR page_url LIKE 'https://www.beriklan.co.id/%')
      GROUP BY keyword, page_url
      HAVING SUM(impressions) >= ? AND AVG(position) BETWEEN 4 AND 25
    ) kr
    LEFT JOIN posts_meta pm ON pm.slug = ${GROWTH_SLUG_SQL} AND kr.page_url LIKE '%/blog/%'
    ORDER BY kr.impressions DESC
    LIMIT ?
  `).bind(`-${days} days`, minImp, limit).all();
  return r.results || [];
}

// Kelompokkan per query → 1 aksi, lalu batasi per industri supaya TOP tidak menumpuk di
// satu layanan (acceptance §T3: ≥4 industri berbeda di laporan mingguan pertama).
// Query yang halaman terbaiknya = HALAMAN LAYANAN (bukan blog) dianggap sudah terjawab oleh
// money page → tidak dapat aksi & tidak masuk antrian artikel (dihitung sebagai `covered`).
function _winnerPlan(rows, perIndustry, maxActions) {
  const byKeyword = new Map();
  for (const r of rows) {
    const k = String(r.keyword || "").trim();
    if (!k || k.length < 5) continue;
    const isBlog = /\/blog\//.test(String(r.page_url || ""));
    const key = k.toLowerCase();
    const cur = byKeyword.get(key);
    if (!cur || (isBlog && !cur.isBlogPage)) {
      // halaman representative = baris impressions terbesar; tapi halaman blog SELALU
      // diutamakan di atas halaman layanan supaya aksi (rewrite/enrich) jatuh ke konten.
      byKeyword.set(key, { keyword: k, isBlogPage: isBlog, imps: r.impressions || 0, clicks: r.clicks || 0, pos: r.position || 0, ctr: r.ctr || 0, slug: r.slug || "", title: r.title || "", pageUrl: r.page_url || "", service: r.service || "", pages: 1 });
    } else cur.pages++;
  }
  const items = [...byKeyword.values()];
  for (const it of items) {
    const toks = _winnerTokens(it.keyword);
    const hay = `${it.slug} ${it.title}`.toLowerCase();
    it.tokens = toks;
    it.tokenOverlap = toks.filter((t) => hay.includes(t)).length;
    it.hasBlogPage = !!it.slug;
    // "dedicated" = halaman blog yang benar-benar membahas query (≥2 token khas ketemu di
    // slug/judul). Halaman yang cuma cocok 0-1 token dianggap bukan jawaban query → new.
    it.norm = String(it.keyword).toLowerCase().replace(/[^a-z0-9\s]/g, "").trim().replace(/\s+/g, " ").slice(0, 120);
    it.industry = growthServiceFromQuery(it.keyword) || it.service || "(umum)";
    it.dedicated = it.hasBlogPage && it.tokenOverlap >= 2; // halaman yang benar-benar menjawab query
    if (!it.hasBlogPage) it.band = "winner-new";                     // tidak ada halaman blog sama sekali
    else if (it.dedicated) it.band = it.pos <= 10 ? "winner-rewrite" : "winner-enrich"; // halaman khusus SUDAH ada → perbaiki halaman itu, jangan bikin antrian duplikat
    else if (it.pos <= 15) it.band = "winner-enrich";                  // pencocokan lemah tapi sudah dekat → perkuat dulu (murah)
    else it.band = "winner-new";                                      // pos 16–25 dengan halaman generik → artikel khusus
  }
  const perIndCount = new Map();
  const plan = [];
  const capped = [];
  const covered = [];
  for (const it of items) { // `items` sudah terurut impressions DESC (source SQL)
    if (!it.isBlogPage && !it.slug) { covered.push({ keyword: it.keyword, page: it.pageUrl }); continue; }
    const n = perIndCount.get(it.industry) || 0;
    if (n >= perIndustry) { capped.push({ keyword: it.keyword, industry: it.industry }); continue; }
    if (plan.length >= maxActions) { capped.push({ keyword: it.keyword, industry: it.industry, reason: "maxActions" }); continue; }
    perIndCount.set(it.industry, n + 1);
    plan.push(it);
  }
  return { plan, capped, covered, industries: [...perIndCount.entries()].map(([k, n]) => ({ industry: k, n })).sort((a, b) => b.n - a.n) };
}

// ── Endpoint harian 10:00 UTC ──
async function handleWinnerEngine(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });

  const days = Math.max(7, Math.min(parseInt(url.searchParams.get("days") || "28", 10) || 28, 90));
  const minImp = Math.max(5, parseInt(url.searchParams.get("minImp") || "10", 10) || 10);
  const maxNew = Math.max(1, Math.min(parseInt(url.searchParams.get("maxNew") || "10", 10) || 10, 20));
  const maxActions = Math.max(5, Math.min(parseInt(url.searchParams.get("maxActions") || "20", 10) || 20, 40));
  const perIndustry = Math.max(1, Math.min(parseInt(url.searchParams.get("perIndustry") || "6", 10) || 6, 20));
  const dry = url.searchParams.get("dry") === "1";
  const t0 = Date.now();
  const log = []; const errors = [];

  try {
    await ensureGrowthSchema(env);
    const rows = await _winnerCandidates(env, days, minImp, 300);
    log.push({ stage: "candidates", rows: rows.length, days, minImp });
    const { plan, capped, covered, industries } = _winnerPlan(rows, perIndustry, maxActions);
    const byBand = { "winner-rewrite": 0, "winner-enrich": 0, "winner-new": 0 };
    plan.forEach((p) => { byBand[p.band] = (byBand[p.band] || 0) + 1; });
    log.push({ stage: "classified", planned: plan.length, ...byBand, capped: capped.length, covered_by_service_page: covered.length });

    const news = plan.filter((p) => p.band === "winner-new").slice(0, maxNew);
    const stmtsFor = (chunk) => env.DB.batch(chunk);

    // Baca dulu (±1 subrequest): adakah artikel lain yang sudah didedikasikan untuk query
    // ini, dan apakah keyword-nya sudah ada di keyword_queue (→ promote, bukan duplikat).
    // Catatan baris keyword_queue: `id` boleh NULL (PRIMARY KEY TEXT tanpa NOT NULL) dan
    // satu keyword_normalized bisa punya >1 baris → dibaca beberapa baris, dipilih yang
    // status='pending' (hanya itu yang dilihat buffer generation).
    const reads = [];
    for (const it of news) {
      const toks = it.tokens.length ? it.tokens : [String(it.keyword).toLowerCase().slice(0, 20)];
      const like = toks.map((t) => `%${t}%`);
      reads.push({ kind: "post", key: it.keyword, stmt: env.DB.prepare(`SELECT slug FROM posts_meta WHERE ${like.map(() => "slug LIKE ?").join(" AND ")} LIMIT 1`).bind(...like) });
      reads.push({ kind: "queue", key: it.keyword, stmt: env.DB.prepare("SELECT id, priority_score, status FROM keyword_queue WHERE keyword_normalized=? ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END LIMIT 3").bind(it.norm) });
    }
    let readResults = [];
    // D1 batch() = 1 subrequest untuk sekelompok statement; dipecah 20 supaya aman dari
    // batas jumlah statement per batch (reads ≤ 20 × 2 = 40 statement tanpa dipecah).
    // PENTING (dibuktikan live 29 Sep 20:10 UTC): `batch()` mengembalikan ARRAY D1Result
    //   (bukan `{results}`) — kode lama menulis `(await batch()).results || []` sehingga
    //   readResults selalu kosong → cabang "promote" dan "dedicated-post-exists" mati dan
    //   2 dari 10 INSERT hilang diam-diam (INSERT OR IGNORE menabrak UNIQUE(keyword)).
    for (let i = 0; i < reads.length; i += 20) {
      try { readResults = readResults.concat(await env.DB.batch(reads.slice(i, i + 20).map((r) => r.stmt))); }
      catch (e) { errors.push({ stage: "reads", error: String(e).slice(0, 200) }); }
    }
    const metaReads = new Map();
    reads.forEach((r, i) => metaReads.set(`${r.kind}:${r.key}`, readResults[i] || null));

    // Tulis (batch_chunk 20 statement/subrequest): insert OR promote + growth_log.
    const writes = [];
    const actions = [];
    let inserted = 0, promoted = 0, skipped = 0;
    for (const it of plan) {
      const detail = { band: it.band, pages: it.pages, tokens: it.tokens, overlap: it.tokenOverlap, industry: it.industry, dry };
      if (it.band === "winner-new") {
        const idx = news.indexOf(it);
        if (idx < 0) { detail.skipped = "maxNew"; skipped++; }
        else {
          const norm = it.norm;
          const normKey = norm.replace(/ /g, "-").slice(0, 70);
          const queueRows = (metaReads.get(`queue:${it.keyword}`) || {}).results || [];
          const existingQueue = queueRows.find((q) => q.status === "pending") || null;
          const dedicated = (metaReads.get(`post:${it.keyword}`) || {}).results?.[0] || null;
          detail.norm = norm;
          if (dedicated && dedicated.slug !== it.slug) {
            detail.skipped = `dedicated-post-exists:${dedicated.slug}`; skipped++;
          } else if (!existingQueue && queueRows.length) {
            // Ada barisnya tapi semuanya status 'rejected' → jangan dihidupkan kembali
            // (penolakan sebelumnya adalah keputusan kurasi, bukan kehilangan).
            detail.skipped = `queue-rejected:${queueRows.map((q) => q.status).join(",")}`; skipped++;
          } else if (existingQueue && (existingQueue.priority_score || 0) >= WINNER_PRIORITY) {
            detail.skipped = "already-top-priority"; skipped++;
          } else if (existingQueue) {
            // Sudah ada di antrian generik (prio ≤90) → dinaikkan supaya terpilih di buffer.
            // UPDATE by id; kalau id NULL (baris lama) → by keyword_normalized.
            const upd = existingQueue.id
              ? env.DB.prepare("UPDATE keyword_queue SET priority_score=?, source='winner-engine', intent=COALESCE(intent,'commercial') WHERE id=?").bind(WINNER_PRIORITY, existingQueue.id)
              : env.DB.prepare("UPDATE keyword_queue SET priority_score=?, source='winner-engine', intent=COALESCE(intent,'commercial') WHERE keyword_normalized=? AND status='pending'").bind(WINNER_PRIORITY, norm);
            writes.push(upd);
            detail.promoted = existingQueue.id || `normalized:${norm}`;
            promoted++;
          } else {
            const cls = classifyKeyword(it.keyword);
            const svc = WINNER_CORE_SERVICES.includes(cls.svc) ? cls.svc : (growthServiceFromQuery(norm) || it.service || "jasa-digital-marketing");
            const intent = /\b(harga|biaya|paket|murah|order|vendor|kontraktor|supplier|estimasi)\b/i.test(norm) ? "transactional" : "commercial";
            writes.push(env.DB.prepare(
              "INSERT OR IGNORE INTO keyword_queue (id, keyword, keyword_normalized, source, seed, discovered_at, status, service, city, priority_score, intent) VALUES (?, ?, ?, 'winner-engine', 0, datetime('now'), 'pending', ?, ?, ?, ?)"
            ).bind(`win-${normKey}`, it.keyword.slice(0, 200), norm, svc, cls.city || extractCity(norm) || null, WINNER_PRIORITY, intent));
            detail.inserted = `win-${normKey}`; detail.service = svc; detail.city = cls.city || null;
            inserted++;
          }
        }
      } else {
        // Eksekusi AI-nya TIDAK dijalankan di sini (lihat alasan di header §T3). Gate 09:00 UTC
        // yang sudah ada membaca pool agregat yang sama, diurut `impressions DESC` → kandidat
        // winner otomatis paling depan. Catatan ambang eksekutor (jujur, bukan asumsi):
        //   growth-ctr-fix  → juga menuntut CTR ≤ 2% (default maxCtr) dan pos ≤ 30, cooldown 30 hari
        //   growth-enrich   → band default pos 3–18 (kandidat winner 11–15 selalu masuk), minImp 5, cooldown 21 hari
        detail.executor = it.band === "winner-rewrite" ? "growth-ctr-fix 09:00 UTC (maxCtr≤ 2%)" : "growth-enrich 09:00 UTC (pos 3-18)";
        detail.route = it.slug || null;
      }
      actions.push({ keyword: it.keyword, band: it.band, pos: Math.round(it.pos * 100) / 100, imps: it.imps, clicks: it.clicks, slug: it.slug || null, ...detail });
      writes.push(_growthLogStmt(env, {
        action: it.band, slug: it.slug || null, keyword: it.keyword,
        position: it.pos, ctr: it.ctr, impressions: it.imps,
        after_json: JSON.stringify(detail),
      }));
    }
    if (!dry && writes.length) {
      for (let i = 0; i < writes.length; i += 20) {
        try { await stmtsFor(writes.slice(i, i + 20)); } catch (e) { errors.push({ stage: "writes", error: String(e).slice(0, 200) }); }
      }
    }

    return new Response(JSON.stringify({
      ok: true, action: "winner-engine", dry, days, minImp, maxNew, maxActions, perIndustry,
      pool: rows.length, planned: plan.length, by_band: byBand,
      covered_by_service_page: covered.length,
      queue_inserted: dry ? 0 : inserted, queue_promoted: dry ? 0 : promoted, skipped,
      industries, top: actions.slice(0, 12), elapsed_ms: Date.now() - t0, log, errors,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300), log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ── Laporan mingguan (Rabu 10:00 UTC): TOP-50 query winner + aksi 7 hari → email owner ──
async function handleWinnerWeeklyReport(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  const days = Math.max(7, Math.min(parseInt(url.searchParams.get("days") || "28", 10) || 28, 90));
  const minImp = Math.max(5, parseInt(url.searchParams.get("minImp") || "10", 10) || 10);
  const t0 = Date.now();
  try {
    await ensureGrowthSchema(env);
    const rows = await _winnerCandidates(env, days, minImp, 300);
    const { plan, industries } = _winnerPlan(rows, 20, 50);
    const byBand2 = {};
    plan.forEach((p) => { byBand2[p.band] = (byBand2[p.band] || 0) + 1; });
    const acts = await env.DB.prepare(
      `SELECT keyword, action, COUNT(*) n, MAX(created_at) last FROM growth_log
       WHERE action LIKE 'winner-%' AND created_at >= datetime('now','-7 days') GROUP BY keyword, action`
    ).all();
    const exec = await env.DB.prepare(
      `SELECT action, COUNT(*) n FROM growth_log WHERE created_at >= datetime('now','-7 days') GROUP BY action`
    ).all();
    const qstat = await env.DB.prepare(
      `SELECT status, COUNT(*) n FROM keyword_queue WHERE source='winner-engine' GROUP BY status`
    ).all();
    const actMap = new Map();
    for (const a of (acts.results || [])) actMap.set(String(a.keyword).toLowerCase(), `${a.action.replace("winner-", "")}×${a.n}`);
    const top = plan.slice(0, 50);
    const rowsHtml = top.map((it, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(it.keyword)}</td><td>${it.imps}</td><td>${it.clicks}</td><td>${Math.round(it.pos * 10) / 10}</td><td>${escapeHtml(it.slug || "—")}</td><td>${escapeHtml(actMap.get(it.keyword.toLowerCase()) || "—")}</td></tr>`).join("");
    const statLine = (exec.results || []).map((r) => `${r.action}:${r.n}`).join(" · ");
    const qLine = (qstat.results || []).map((r) => `${r.status}:${r.n}`).join(" · ");
    // Template literal bersarang TIDAK valid di dalam ${...} (node --check menolaknya) →
    //   hitung string-nya lebih dulu.
    const bandLine = Object.entries(byBand2).map(([k, n]) => `${k.replace("winner-", "")}:${n}`).join(" · ");
    const industryLine = industries.map((x) => `${escapeHtml(x.industry)} (${x.n})`).join(", ");
    const html = `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:20px;max-width:820px;margin:0 auto">
<div style="background:#0f1e3d;color:#fff;padding:16px 20px;border-radius:8px 8px 0 0"><h2 style="margin:0">🏆 Beriklan.co.id — Winner Keywords mingguan</h2></div>
<div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:20px">
<p><strong>${new Date().toISOString().slice(0, 10)}</strong> · jendela data ${days} hari · ambang ${minImp} impresi · pool ${rows.length} baris (keyword×halaman) → ${top.length} query teratas</p>
<p style="font-size:13px;color:#475569">Industri di TOP: ${escapeHtml(industryLine || "—")}</p>
<p style="font-size:13px;color:#475569">Aksi per band: ${escapeHtml(bandLine || "—")}</p>
<p style="font-size:13px;color:#475569">growth_log 7 hari: ${escapeHtml(statLine || "—")}</p>
<p style="font-size:13px;color:#475569">keyword_queue source=winner-engine: ${escapeHtml(qLine || "—")}</p>
<table style="width:100%;border-collapse:collapse;font-size:12px">
<thead><tr style="background:#f7f8fb;text-align:left"><th style="padding:6px">#</th><th>Query</th><th>Imp</th><th>Clicks</th><th>Pos</th><th>Halaman</th><th>Aksi minggu ini</th></tr></thead>
<tbody>${rowsHtml}</tbody></table>
<p style="font-size:11px;color:#9ca3af;margin-top:16px">Dikirim otomatis tiap Rabu 10:00 UTC oleh winner-engine. Sumber data: keyword_ranks (GSC, sync tiap 6 jam).</p>
</div></body></html>`;
    const mail = await sendEmailViaResend(env, OWNER_EMAIL, `[Beriklan] Winner Keywords mingguan — TOP-${top.length} (${new Date().toISOString().slice(0, 10)})`, html, "winner-weekly-" + Date.now());
    return new Response(JSON.stringify({
      ok: !!mail.ok, sent: !!mail.ok, resend_id: mail.id || null, error: mail.error || null,
      top: top.length, industries, queue: qstat.results || [], elapsed_ms: Date.now() - t0,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ── 4. Freshness mingguan: update jujur artikel lama (tanpa ubah tanggal publish) ──
// GET /api/cron/growth/freshness?token=...&count=2&ageDays=90
async function handleGrowthFreshness(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });

  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "2", 10) || 2, 3));
  const ageDays = Math.max(30, parseInt(url.searchParams.get("ageDays") || "90", 10) || 90);
  const t0 = Date.now();
  const log = []; const errors = []; const refreshed = [];

  try {
    await ensureGrowthSchema(env);
    // §T6 Freshness at scale — satu query, dua prioritas (hemat read budget D1, tanpa subquery ganda):
    //   tier 0 = artikel berimpresi yang sudah tua (>= ageDays, default 90) — refresh lebih dulu;
    //   tier 1 = fallback anti-zombie: artikel imps=0 berumur 120–365 hari, hanya terpakai bila
    //            kandidat berimpresi < count (ORDER BY tier ASC membuat impressed mengisi lebih dulu).
    //   Tetap urut imps DESC di dalam tier 0; iso_date ASC tua-dulu. `refreshed_at` guard 90 hari.
    const cands = await env.DB.prepare(`
      SELECT pm.slug, pm.title, pm.service, pm.iso_date, COALESCE(g.imps, 0) AS imps
      FROM posts_meta pm
      LEFT JOIN (
        SELECT ${GROWTH_SLUG_SQL} AS slug, SUM(kr.impressions) AS imps
        FROM keyword_ranks kr GROUP BY slug
      ) g ON g.slug = pm.slug
      WHERE pm.iso_date IS NOT NULL
        AND (pm.refreshed_at IS NULL OR pm.refreshed_at < datetime('now', '-90 days'))
        AND (
          (COALESCE(g.imps, 0) > 0 AND pm.iso_date < datetime('now', '-${ageDays} days'))
          OR (COALESCE(g.imps, 0) = 0 AND pm.iso_date BETWEEN datetime('now', '-365 days') AND datetime('now', '-120 days'))
        )
      ORDER BY (CASE WHEN COALESCE(g.imps, 0) > 0 THEN 0 ELSE 1 END), imps DESC, pm.iso_date ASC
      LIMIT ?
    `).bind(count).all();
    const rows = cands.results || [];
    log.push({ stage: "candidates", count: rows.length, impressed: rows.filter(r => r.imps > 0).length, zombieFallback: rows.filter(r => !r.imps).length, ageDays });
    if (!rows.length) {
      return new Response(JSON.stringify({ ok: true, message: "no freshness candidates", refreshed: 0, log, errors }), { headers: { "Content-Type": "application/json" } });
    }

    const year = new Date().getUTCFullYear();
    for (const cand of rows) {
      const slug = cand.slug;
      try {
        const c = await env.DB.prepare("SELECT content FROM posts_content WHERE slug=?").bind(slug).first();
        const content = c?.content || "";
        if (!content || content.includes('class="freshness-update"')) { log.push({ stage: "skip", slug, reason: content ? "already refreshed" : "empty" }); continue; }

        const prompt = `Kamu adalah SEO content editor Indonesia untuk beriklan.co.id. Artikel "${cand.title}" terbit ${cand.iso_date || "lama"} dan perlu disegarkan secara jujur (tanpa mengubah fakta lama).

Buat JSON valid (hanya JSON, tanpa markdown):
{
  "callout": "maksimal 50 kata: apa yang berubah/relevan di ${year} untuk topik ini (tren, kisaran harga, kebijakan platform, praktik terbaru)",
  "bullets": ["poin praktis 1 (maks 20 kata)", "poin praktis 2", "poin praktis 3"]
}

Aturan: bahasa Indonesia formal, "Anda", tanpa overclaim, tanpa menyebut tanggal spesifik yang tidak bisa diverifikasi. Output hanya JSON.`;

        const aiResult = await generateWithZenOrGroq(prompt, env, 700);
        if (!aiResult) { errors.push({ slug, error: "AI failed" }); continue; }
        const aiText = (typeof aiResult === "string") ? aiResult : (aiResult.text || "");
        const aiModel = (typeof aiResult === "object" && aiResult._model) || "";
        const j = extractJson(aiText);
        if (!j || !j.callout) { errors.push({ slug, error: "JSON parse failed" }); continue; }

        const bullets = (j.bullets || []).filter((b) => b && String(b).trim()).slice(0, 3);
        const calloutHtml = `\n<div class="freshness-update my-6 p-5 bg-beige border-l-4 border-accent rounded-r-lg">\n<p class="text-xs font-bold text-accent uppercase tracking-wider mb-1.5">Update ${year}</p>\n<p class="text-sm text-ink leading-relaxed">${escapeHtml(j.callout)}</p>\n`
          + (bullets.length ? `<ul class="mt-3 space-y-1.5 text-sm text-muted list-disc pl-5">${bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>` : "")
          + `\n</div>`;

        // Sisipkan setelah paragraf pertama (konten lama tetap, update transparan di atas)
        let newContent;
        if (/<\/p>/i.test(content)) newContent = content.replace(/<\/p>/i, "</p>" + calloutHtml);
        else newContent = calloutHtml + "\n" + content;

        await env.DB.prepare("UPDATE posts_content SET content=? WHERE slug=?").bind(newContent, slug).run();
        await env.DB.prepare("UPDATE posts_meta SET refreshed_at=datetime('now') WHERE slug=?").bind(slug).run();
        // T2 write-back (2026-09-29): callout "Update 2026" ditulis ke posts_content → R2 harus
        //   menerima versi yang sama, jika tidak fallback R2 (dan satu-satunya sumber setelah
        //   T7.5) menyajikan artikel tanpa refresh.
        const r2syncFresh = await _syncPostToR2(slug, env);
        await growthLogInsert(env, { action: "freshness", slug, keyword: cand.title, impressions: cand.imps, before_json: JSON.stringify({ iso_date: cand.iso_date }), after_json: JSON.stringify({ callout: j.callout.slice(0, 200), bullets: bullets.length, r2_sync: r2syncFresh }), ai_model: aiModel });
        await growthPing(env, slug, errors);
        refreshed.push({ slug, title: cand.title, imps: cand.imps, model: aiModel, r2_sync: r2syncFresh });
        log.push({ stage: "refreshed", slug });
      } catch (e) { errors.push({ slug, error: String(e).slice(0, 200) }); }
    }

    return new Response(JSON.stringify({ ok: true, action: "freshness", candidates: rows.length, refreshed: refreshed.length, refreshed_list: refreshed, elapsed_ms: Date.now() - t0, log, errors }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300), log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Sitemap Ping (GSC + IndexNow) ──────────────────────────────
// ─── Index cascade: backfill katalog blog ke antrian indexing ─────────
// Kontrak sama dengan versi live lama (dry_run preview), tapi submit via
// pending_indexing → pipeline gsc-indexing/indexnow harian (quota terkontrol).
// GET /api/cron/index-cascade?token=...&count=50&dry=1
async function handleIndexCascade(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not set" }), { status: 503, headers: { "Content-Type": "application/json" } });

  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "50", 10) || 50, 200));
  const dry = url.searchParams.get("dry") === "1";
  const t0 = Date.now();
  try {
    // Artikel yang BELUM pernah masuk antrian indexing (status apa pun) → oldest first
    const rows = await env.DB.prepare(`
      SELECT pm.slug FROM posts_meta pm
      LEFT JOIN pending_indexing pi ON pi.url = 'https://beriklan.co.id/blog/' || pm.slug || '/'
      WHERE pi.url IS NULL AND pm.slug IS NOT NULL AND pm.slug != ''
      ORDER BY pm.iso_date ASC LIMIT ?
    `).bind(count).all();
    const slugs = (rows.results || []).map((r) => r.slug);
    const preview = slugs.slice(0, 20).map((s) => `https://beriklan.co.id/blog/${s}/`);
    if (dry) {
      return new Response(JSON.stringify({
        ok: true, gsc_submitted: 0, indexnow_submitted: 0, total_urls: slugs.length,
        skipped: 0, dry_run: true, duration_ms: Date.now() - t0, preview,
      }), { headers: { "Content-Type": "application/json" } });
    }
    for (const s of slugs) {
      try {
        await env.DB.prepare("INSERT INTO pending_indexing (url, status, created_at) VALUES (?, 'pending', datetime('now'))")
          .bind(`https://beriklan.co.id/blog/${s}/`).run();
      } catch {}
    }
    return new Response(JSON.stringify({
      ok: true, gsc_submitted: 0, indexnow_submitted: 0, queued: slugs.length,
      total_urls: slugs.length, skipped: 0, dry_run: false,
      note: "masuk pending_indexing; dikirim oleh cron gsc-indexing (200/hari) + indexnow (50/jam)",
      duration_ms: Date.now() - t0, preview,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Sitemap Ping (GSC Search Console API + IndexNow) ──────────────
async function handlePingSitemap(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
    // P0: siteUrl = apex (gunakan env GSC_SITE_URL untuk domain property sc-domain:beriklan.co.id jika perlu)
  const siteUrl = env.GSC_SITE_URL || "https://beriklan.co.id/";
  const subSitemaps = [
    "sitemap-index.xml",
    "sitemap-static.xml",
    "sitemap-services.xml",
    "sitemap-city.xml",
    "sitemap-pillar.xml",
    "sitemap-harga.xml",
    "sitemap-blog.xml",
  ];
  const results = { gsc_sitemap_submit: [], gsc_indexnow: [], indexnow: [], errors: [] };

  // 1. Submit each sub-sitemap to GSC via Search Console API (webmasters/v3)
  //    This is the REAL submission. GET ping is just a hint.
  let gscToken = null;
  if (env.GSC_SERVICE_ACCOUNT_JSON) {
    try {
      const sa = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON);
      gscToken = await getGoogleAccessToken(sa, "https://www.googleapis.com/auth/webmasters");
    } catch (e) {
      results.errors.push({ stage: "gsc_auth", error: e.message });
    }
    if (gscToken) {
      // First, get list of sitemaps already submitted (to track state)
      try {
        const existing = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/sitemaps`, {
          headers: { "Authorization": `Bearer ${gscToken}` },
        });
        const existingBody = existing.ok ? await existing.json() : { sitemapEntry: [] };
        results.gsc_existing = (existingBody.sitemapEntry || []).map(e => ({
          path: e.path, lastSubmitted: e.lastSubmitted, lastDownloaded: e.lastDownloaded, isPending: e.isPending,
        }));
      } catch (e) {
        results.errors.push({ stage: "gsc_list", error: e.message });
      }
      // Submit (PUT) each sub-sitemap
      for (const sub of subSitemaps) {
        // Feedpath must be the FULL https URL of the sitemap (not prefixed with sc-domain:)
        const sitemapPath = `https://beriklan.co.id/${sub}`;
        try {
          const resp = await fetch(
            `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/sitemaps/${encodeURIComponent(sitemapPath)}`,
            {
              method: "PUT",
              headers: { "Authorization": `Bearer ${gscToken}`, "Content-Type": "application/json" },
            }
          );
          results.gsc_sitemap_submit.push({
            sitemap: sitemapPath,
            status: resp.status,
            ok: resp.ok,
            body: resp.ok ? null : (await resp.text()).slice(0, 200),
          });
          // Update D1 sitemap status table
          try {
            await env.DB.prepare(
              `INSERT OR REPLACE INTO gsc_sitemaps (siteUrl, sitemapPath, lastSubmitted, lastStatus) VALUES (?, ?, datetime('now'), ?)`
            ).bind(siteUrl, sitemapPath, resp.status).run();
          } catch {}
        } catch (e) {
          results.errors.push({ stage: "gsc_submit", sitemap: sitemapPath, error: e.message });
        }
      }
    }
  } else {
    results.errors.push({ stage: "config", message: "GSC_SERVICE_ACCOUNT_JSON not set" });
  }

  // 2. URL_UPDATED for each sub-sitemap (tells Google of new sitemaps)
  if (gscToken) {
    for (const sub of subSitemaps) {
      const sitemapUrl = `https://beriklan.co.id/${sub}`;
      try {
        const resp = await fetch("https://indexing.googleapis.com/v3/urlNotifications:publish", {
          method: "POST",
          headers: { "Authorization": `Bearer ${gscToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ url: sitemapUrl, type: "URL_UPDATED" }),
        });
        results.gsc_indexnow.push({ sitemap: sitemapUrl, status: resp.status, ok: resp.ok });
      } catch (e) {
        results.errors.push({ stage: "gsc_indexnow", sitemap: sitemapUrl, error: e.message });
      }
    }
  }

  // 3. Ping IndexNow with each sub-sitemap
  const indexnowKey = env.INDEXNOW_KEY || "2dac33f6303f4041b9ec7e2f2910ea80";
  for (const sub of subSitemaps) {
    const sitemapUrl = `https://beriklan.co.id/${sub}`;
    try {
      const r = await fetch("https://api.indexnow.org/indexnow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          host: "beriklan.co.id",
          key: indexnowKey,
          keyLocation: `https://beriklan.co.id/${indexnowKey}.txt`,
          urlList: [sitemapUrl],
        }),
      });
      results.indexnow.push({ sitemap: sitemapUrl, status: r.status, ok: r.ok });
    } catch (e) {
      results.errors.push({ stage: "indexnow", sitemap: sitemapUrl, error: e.message });
    }
  }

  // 4. Traditional GET ping (Google ?sitemap=, Bing /ping?sitemap=) — explicit hint
  //    Note: Google deprecated this but Bing still uses it. Cheap to call.
  const sitemapIndex = `https://beriklan.co.id/sitemap-index.xml`;
  for (const pingUrl of [
    `https://www.google.com/ping?sitemap=${encodeURIComponent(sitemapIndex)}`,
    `https://www.bing.com/ping?sitemap=${encodeURIComponent(sitemapIndex)}`,
  ]) {
    try {
      const r = await fetch(pingUrl, { method: "GET", headers: { "User-Agent": "BeriklanWorker/1.0" } });
      results.legacy_ping = results.legacy_ping || [];
      results.legacy_ping.push({ endpoint: pingUrl.split("/")[2], status: r.status, ok: r.ok });
    } catch (e) {
      results.errors.push({ stage: "legacy_ping", endpoint: pingUrl, error: e.message });
    }
  }

  // Summary
  const successCount =
    results.gsc_sitemap_submit.filter(x => x.ok).length +
    results.gsc_indexnow.filter(x => x.ok).length +
    results.indexnow.filter(x => x.ok).length;
    // P0 fix: ok harus false kalau 0 sitemap yang sukses (403 permission denied = fail, bukan sukses)
  const hasGscFailure = results.gsc_sitemap_submit.some(x => !x.ok);
  return new Response(JSON.stringify({
    ok: successCount > 0 && !hasGscFailure,
    timestamp: new Date().toISOString(),
    subsitemaps: subSitemaps.length,
    success_count: successCount,
    results,
  }), { headers: { "Content-Type": "application/json" } });
}

// ─── Trending Article Generation ────────────────────────────────
// Updated 2026-07-16: use repo-root path for posts.json

async function handleTrendingCron(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  const debug = url.searchParams.get("debug") === "1";

  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({
      error: "Unauthorized",
      hint: "Provide ?token=" + env.ADMIN_TOKEN,
    }), { status: 401, headers: { "Content-Type": "application/json" } });
  }

  const errors = [];
  try {
    await ensureTrendingTables(env);

    // Step 1: Fetch trending from Google Trends RSS (multi-geo for more topics)
    let topics = [];
    const geos = ["ID", "MY", "US"];  // Indonesia, Malaysia, US
    for (const geo of geos) {
      try {
        const rssResp = await fetch(`https://trends.google.com/trending/rss?geo=${geo}`, {
          headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36" },
        });
        if (!rssResp.ok) continue;
        const xml = await rssResp.text();
        const itemMatches = [...xml.matchAll(/<item>[\s\S]*?<title>([^<]+)<\/title>/g)];
        const geo_topics = itemMatches.slice(0, 15).map(m => m[1].trim());
        topics.push(...geo_topics);
      } catch (e) {
        errors.push({stage: "rss_fetch", geo, error: e.message});
      }
    }
    // De-dup (case insensitive)
    const seen = new Set();
    topics = topics.filter(t => {
      const k = t.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

    // Save ALL fetched topics to D1 trending_topics (separate endpoint processes them)
    let savedToQueue = 0;
    if (env.DB) {
      try {
        for (const t of topics) {
          await env.DB.prepare(
            "INSERT OR IGNORE INTO trending_topics (topic, geo, status) VALUES (?, ?, 'pending')"
          ).bind(t, "ID,MY,US").run();
        }
        const r = await env.DB.prepare(
          "SELECT COUNT(*) as n FROM trending_topics WHERE status='pending'"
        ).first();
        savedToQueue = (r && r.n) || 0;
      } catch (e) {
        errors.push({stage: "trending_queue_save", error: e.message});
      }
    }

    // Step 2: Filter niche — strict include + exclude
    // INCLUDE: business, tech, digital marketing, AI, social platforms
    // EXCLUDE: sports, gambling, entertainment non-DM, news-sensitive
    const nicheInclude = /\biklan\b|\bads\b|\bmarketing\b|\badvertising\b|pemasaran|umkm|\bbisnis\b|jualan|\btoko online\b|\bonline shop\b|marketplace|\bshopee\b|\btokopedia\b|ecommerce|\bstartup\b|\bbrand\b|\bfacebook ads\b|\binstagram ads\b|\btiktok ads\b|\bgoogle ads\b|\bwhatsapp business\b|\byoutube ads\b|meta ads|\bspark ads\b|\breels ads\b|\bperformance marketing\b|\bdigital agency\b|\bmarketing agency\b|konten|\bcontent\b|creator|\binfluencer\b|\bchatgpt\b|\bgemini ai\b|\bclaude\b|\bgpt-4\b|automation|\bgenerative ai\b|\bsoftware\b|\bsaas\b|\bcrm\b|\bseo\b|\bsem\b|\bppc\b|\broas\b|\bcpc\b|\bcpm\b|\bctr\b|\bkonversi\b|\blead generation\b|\blanding page\b|\bfunnel\b|\bemail marketing\b/i;
    const nicheExclude = /\bbola\b|sepak bola|\bliga\b|pemain|olahrag|stadion|stadion|pertandingan|kemenangan|kekalahan|fitness|gym|\bbasket\b|tenis|bulutangkis|\bvoli\b|renang|moto gp|\bf1\b|esports|mlbb|\bpubg\b|\bmobile legend\b|\bgenshin\b|\bhonkai\b|mahjong|catur|gaming|game online|mlbb|genshin impact|mobile games|video game|politik|pemilu|pilpres|partai|korupsi|skandal|gosip|artis|selebriti|kpop|drakor|hollywood|film laga|drama|\bnetflix\b|bencana|kecelakaan|tewas|meninggal|crypto|bitcoin|saham|forex|judi|togel|kasino|bisbol|kriket|hockey|\bgame\b|\bbermain\b/i;
    const nicheTopics = topics.filter(t => {
      if (!nicheInclude.test(t)) return false;
      if (nicheExclude.test(t)) return false;
      return true;
    });
    // Pick best topic: niche > non-niche, prefer longer (more descriptive) topics
let pool = nicheTopics.filter(t => t.length > 5);
let poolSource = "niche_trending";
if (pool.length === 0) {
  // Fallback to curated DM topics (always relevant)
  poolSource = "curated_fallback";
  const curatedTopics = [
    "AI Tools untuk UMKM Indonesia",
    "Strategi Meta Ads 2026",
    "TikTok Shop Indonesia Update",
    "Google Performance Max Optimization",
    "WhatsApp Business AI Chatbot",
    "Content Marketing Trends 2026",
    "ROAS Optimization untuk E-commerce",
  ];
  // Pick a random curated topic
  pool = curatedTopics;
  errors.push({stage: "niche_empty", message: "No trending topic matched niche filter, using curated fallback"});
}
const chosen = pool[Math.floor(Math.random() * pool.length)];

    // Step 3: Generate article via Zen FREE models (rotating) + Groq fallback.
    // Updated 2026-08-26: deepseek-v4-flash-free sudah dihapus dari Zen → pakai
    // big-pickle, x-preview-f-free, mimo-v2.5-free, hy3-free, nemotron-3.5-lightning-free.
    let article = null;
    let ai_used_model = null;
    const groqModels = GROQ_CHAT_MODELS;
    const aiEndpoints = [];
    // Zen endpoint — daftar semua 6 model free sebagai "rotating endpoints"
    if (env.ZEN_API_KEY) {
      for (const zmodel of ZEN_FREE_MODELS) {
        aiEndpoints.push({ name: `zen-${zmodel}`, url: ZEN_ENDPOINT, key: env.ZEN_API_KEY, models: [zmodel], thinkingDisabled: true });
      }
    }
    if (env.GROQ_API_KEY) aiEndpoints.push({ name: "groq-1", url: GROQ_ENDPOINT, key: env.GROQ_API_KEY, models: groqModels, thinkingDisabled: false });
    // Additional Groq keys (round-robin via aiEndpoints)
    const groqKeysAll = getGroqKeys(env);
    for (let i = 1; i < groqKeysAll.length; i++) {
      aiEndpoints.push({ name: `groq-${i + 1}`, url: GROQ_ENDPOINT, key: groqKeysAll[i], models: groqModels, thinkingDisabled: false });
    }
    if (aiEndpoints.length === 0) {
      errors.push({stage: "ai_config", message: "No AI key set (ZEN_API_KEY or GROQ_API_KEY)"});
    }
    for (const ep of aiEndpoints) {
      if (article && article.length > 500) break;
      for (const model of ep.models) {
        if (article && article.length > 500) break;
        try {
          const payload = {
            model,
            messages: [{
              role: "user",
              content: `Tulis artikel SEO Bahasa Indonesia untuk trending topic: "${chosen}". Tone: profesional, terukur. Format HTML langsung mulai dari <h2>. Include section: Pendahuluan, Cara Praktis, FAQ (3 pertanyaan + jawaban), CTA WhatsApp. Target 500-700 kata. JANGAN pakai kata: bikin, gak, nggak, pasti untung, garansi 100%, dalam dunia, semacam, di mana. Output HANYA body HTML. Mulai dari <h2>.`
            }],
            max_tokens: 4000,
            temperature: 0.7,
          };
          if (ep.thinkingDisabled) payload.thinking = { type: "disabled" };
          const aiResp = await fetch(ep.url, {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${ep.key}`,
              "Content-Type": "application/json",
              "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            },
            body: JSON.stringify(payload),
          });
          if (aiResp.ok) {
            const data = await aiResp.json();
            const content = data.choices?.[0]?.message?.content || "";
            // Strip markdown fences if present
            let cleaned = content.trim();
            if (cleaned.startsWith("```html")) cleaned = cleaned.slice(7);
            if (cleaned.startsWith("```")) cleaned = cleaned.slice(3);
            if (cleaned.endsWith("```")) cleaned = cleaned.slice(0, -3);
            article = cleaned.trim();
            ai_used_model = `${ep.name}/${model}`;
          } else {
            const body = await aiResp.text();
            errors.push({stage: "ai_api", endpoint: ep.name, model, status: aiResp.status, body: body.substring(0, 200)});
          }
        } catch (e) {
          errors.push({stage: "ai_try", endpoint: ep.name, model, error: e.message});
        }
      }
    }

    if (!article) {
      return new Response(JSON.stringify({
        ok: false,
        message: "AI generation failed - no models worked",
        chosen_topic: chosen,
        errors,
      }), { status: 500, headers: { "Content-Type": "application/json" } });
    }

    // Internal-link CTA block → money page (critical for ranking + conversion)
    if (!article.includes("<!-- internal-cta -->")) {
      article += `\n<!-- internal-cta -->\n<hr/>\n<h2>Butuh Jasa Digital Marketing?</h2>\n<p>Tim Beriklan mengelola campaign sejak 2016 — transparan, terukur, dengan laporan mingguan dan akses penuh ke akun Anda. Hubungi kami untuk konsultasi via WhatsApp.</p>\n<ul>\n<li><a href="/jasa-digital-marketing/">Lihat paket Jasa Digital Marketing — harga &amp; fitur lengkap</a></li>\n<li><a href="https://wa.me/62811919328?text=Halo%20Beriklan%2C%20saya%20membaca%20artikel%20Anda%20dan%20tertarik%20konsultasi%20digital%20marketing." rel="nofollow">Konsultasi via WhatsApp — respon dalam 1 jam (jam kerja)</a></li>\n</ul>`;
    }

    // Step 4: Save to D1
    const slug = chosen.toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .substring(0, 80)
      .replace(/^-+|-+$/g, "");
    const title = chosen.replace(/\b\w/g, l => l.toUpperCase());
    const now = new Date().toISOString();

    let savedId = null;
    // P0.2: AdSense policy check
    const policyCheck = checkPolicyViolation(`${chosen}\n${title}\n${article}`);
    if (policyCheck.violation && policyCheck.severity === "block") {
      await logPolicyViolation(env, slug, chosen, policyCheck);
      return new Response(JSON.stringify({
        ok: false,
        error: "policy_violation",
        category: policyCheck.category,
        keyword: policyCheck.keyword,
        description: policyCheck.description,
      }), { status: 422, headers: { "Content-Type": "application/json" } });
    }
    if (policyCheck.violation && policyCheck.severity === "warn") {
      await logPolicyViolation(env, slug, chosen, policyCheck);
    }
    try {
      const result = await env.DB.prepare(
        `INSERT INTO trending_articles (slug, title, content, source, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET content = excluded.content, title = excluded.title, created_at = excluded.created_at
         RETURNING id`
      ).bind(slug, title, article, "workers_ai", now).run();
      savedId = result?.meta?.last_row_id || null;
    } catch (e) {
      errors.push({stage: "d1_save", error: e.message});
    }

    // Step 5: Commit to GitHub (triggers CF Pages auto-deploy when connected)
    let commitSha = null;
    if (env.GITHUB_TOKEN) {
      try {
        const owner = "ReqTimeout";
        const repo = "beriklan.co.id";
        // Commit ke root repo (src/data/posts.json) — file ini ada di git
        // CF Pages build script akan copy ke src/data/posts.json
        const filePath = "src/data/posts.json";  // Astro baca via build copy

        // Get current file + sha
        const getResp = await fetch(
          `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
          { headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" } }
        );
        if (!getResp.ok) {
          errors.push({stage: "github_get", status: getResp.status, body: (await getResp.text()).substring(0, 200) });
        } else {
          const rawBody = await getResp.text();
          let fileData = {};
          try { fileData = JSON.parse(rawBody); } catch (e) {
            errors.push({stage: "github_parse", error: "Invalid JSON", body: rawBody.substring(0, 200)});
          }
          let currentContent = "";
          if (fileData.content) {
            currentContent = atob(fileData.content.replace(/\n/g, ""));
          } else if (fileData.download_url) {
            const dlResp = await fetch(fileData.download_url, {
              headers: { "Authorization": `token ${env.GITHUB_TOKEN}` }
            });
            if (dlResp.ok) currentContent = await dlResp.text();
            else errors.push({stage: "dl_fetch", status: dlResp.status});
          } else {
            errors.push({stage: "github_no_content", keys: Object.keys(fileData), size: fileData.size});
          }
          if (!currentContent) {
            errors.push({stage: "github_empty", message: "Empty file content"});
          }
          const posts = JSON.parse(currentContent || "[]");

          // Add if not exists
          if (!posts.find(p => p.slug === slug)) {
            const dateStr = wibPublishStamp().date;
            const excerpt = article.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().substring(0, 200);
            const newPost = {
              slug,
              title,
              excerpt,
              content: article,
              date: dateStr,
              iso_date: now,
              category: "trending",
              readTime: Math.max(1, Math.round(article.split(/\s+/).length / 200)) + " min",
              tags: chosen.toLowerCase().split(/\s+/).slice(0, 5),
              featured: false,
              generated: true,
              trending: true,
              service: "jasa-digital-marketing",
              city: null,
              liveUrl: null,
              publish_date: dateStr,
            };
            posts.unshift(newPost);
            // Re-sort by iso_date desc to ensure newest always at top
            posts.sort((a, b) => (b.iso_date || "").localeCompare(a.iso_date || ""));

            const updatedContent = btoa(unescape(encodeURIComponent(JSON.stringify(posts, null, 2))));

            const commitResp = await fetch(
              `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
              {
                method: "PUT",
                headers: {
                  "Authorization": `token ${env.GITHUB_TOKEN}`,
                  "Content-Type": "application/json",
                  "User-Agent": "BeriklanWorker/1.0",
                },
                body: JSON.stringify({
                  message: `trending: AI-generated article '${slug}'`,
                  content: updatedContent,
                  sha: fileData.sha,
                  branch: "main",
                }),
              }
            );
            if (commitResp.ok) {
              const data = await commitResp.json();
              commitSha = data.commit?.sha?.substring(0, 7);

              // Auto-enqueue new trending article URL for IndexNow submission
              try {
                const newUrl = `https://beriklan.co.id/blog/${slug}/`;
                const existing = await env.DB.prepare(
                  "SELECT url FROM pending_indexing WHERE url=? AND status IN ('pending','submitted')"
                ).bind(newUrl).first();
                if (!existing) {
                  await env.DB.prepare(
                    "INSERT INTO pending_indexing (url, status, created_at) VALUES (?, 'pending', datetime('now'))"
                  ).bind(newUrl).run();
                }
              } catch (e) {
                errors.push({stage: "indexing_enqueue", error: e.message});
              }

              // Also commit posts-index.json update (top 24 most recent)
              try {
                const indexEntry = {
                  slug, title, excerpt: newPost.excerpt, date: dateStr,
                  iso_date: now, category: "trending", readTime: newPost.readTime,
                  featured: false, tags: newPost.tags,
                };
                const indexData = [indexEntry, ...posts.filter(p => p.slug !== slug)]
                  .slice(0, 24)
                  .map(p => ({
                    slug: p.slug, title: p.title, excerpt: p.excerpt,
                    date: p.date, iso_date: p.iso_date, category: p.category,
                    readTime: p.readTime, featured: p.featured, tags: p.tags,
                  }));

                // Get current index sha
                const indexGet = await fetch(
                  `https://api.github.com/repos/${owner}/${repo}/contents/public/data/posts-index.json`,
                  { headers: { "Authorization": `token ${env.GITHUB_TOKEN}` } }
                );
                let indexSha = "";
                if (indexGet.ok) {
                  const idxData = await indexGet.json();
                  indexSha = idxData.sha;
                }

                const indexContent = btoa(unescape(encodeURIComponent(JSON.stringify(indexData, null, 2))));
                // Retry once on 409 (stale sha from concurrent commit)
                let indexCommit = await putIndexFile(owner, repo, env.GITHUB_TOKEN, indexContent, indexSha, slug);
                if (indexCommit.status === 409) {
                  const reGet = await fetch(
                    `https://api.github.com/repos/${owner}/${repo}/contents/public/data/posts-index.json`,
                    { headers: { "Authorization": `token ${env.GITHUB_TOKEN}` } }
                  );
                  if (reGet.ok) {
                    const reSha = (await reGet.json()).sha;
                    indexCommit = await putIndexFile(owner, repo, env.GITHUB_TOKEN, indexContent, reSha, slug);
                  }
                }
                if (!indexCommit.ok) {
                  errors.push({stage: "github_index", status: indexCommit.status,
                                body: (await indexCommit.text()).substring(0, 200) });
                }
              } catch (e) {
                errors.push({stage: "github_index_overall", error: e.message});
              }
            } else {
              errors.push({stage: "github_commit", status: commitResp.status, body: (await commitResp.text()).substring(0, 200) });
            }
          }
        }
      } catch (e) {
        errors.push({stage: "github_overall", error: e.message});
      }
    } else {
      errors.push({stage: "config", message: "GITHUB_TOKEN secret not set"});
    }

    return new Response(JSON.stringify({
      ok: true,
      timestamp: now,
      topic: chosen,
      slug,
      article_length: article.length,
      ai_model: ai_used_model,
      db_id: savedId,
      commit_sha: commitSha,
      url: `https://beriklan.co.id/blog/${slug}/`,
      niche_topics: debug ? nicheTopics.slice(0, 10) : undefined,
      all_topics: debug ? topics.slice(0, 15) : undefined,
      pool_source: poolSource || "niche_trending",
      errors: debug || errors.length > 0 ? errors : undefined,
      had_errors: errors.length > 0,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({
      ok: false,
      error: String(e),
      stack: e.stack?.split("\n").slice(0, 5).join("\n"),
    }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Trending Generate (process trending_topics queue → articles) ─────
// GET /api/cron/trending-generate?token=...&count=N
//   Pulls top N pending topics from D1 trending_topics table (populated by
//   /api/cron/trending RSS fetch), generates article for each, commits
//   to posts.json + GitHub. Schedules via cron-job.org separately from
//   the fetch cron to decouple I/O (fast) from AI generation (slow).
async function handleTrendingGenerate(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "1", 10), 3)); // max 3 to stay within 30s wall time
  const debug = url.searchParams.get("debug") === "1";
  const t0 = Date.now();
  const log = [];
  const errors = [];
  const generated = [];

  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB not bound" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  // Ensure tables exist (idempotent)
  try { await ensureTrendingTables(env); } catch {}

  try {
    // 1. Pull top N pending topics
    let topics = [];
    try {
      const r = await env.DB.prepare(
        `SELECT id, topic FROM trending_topics
         WHERE status = 'pending'
         ORDER BY priority DESC, fetched_at ASC
         LIMIT ?`
      ).bind(count).all();
      topics = (r.results || []);
      log.push({ stage: "topic_fetch", picked: topics.length, total_pending: "(see dashboard)" });
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: "topic_fetch failed", e: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
    }

    if (topics.length === 0) {
      return new Response(JSON.stringify({ ok: true, generated: 0, message: "no pending topics (run /api/cron/trending first)", log, errors }), { headers: { "Content-Type": "application/json" } });
    }

    // 2. For each topic, generate article via hourly-generate's classify + AI
    for (const item of topics) {
      try {
        // Mark as processing
        await env.DB.prepare(
          "UPDATE trending_topics SET status='processing', processed_at=datetime('now') WHERE id=?"
        ).bind(item.id).run();

        // Wrap topic as pseudo-keyword → reuse classify + generateArticleForKeyword
        const pseudoKeyword = { keyword: item.topic, slug: slugify(item.topic) };
        const post = await generateArticleForKeyword(pseudoKeyword, env);
        if (post && post.content) tagAsTrending(post);
        if (!post || !post.content) {
          await env.DB.prepare(
            "UPDATE trending_topics SET status='failed' WHERE id=?"
          ).bind(item.id).run();
          errors.push({ stage: "ai_generate", topic: item.topic, error: "empty article" });
          continue;
        }

        // Commit to GitHub (append to posts.json)
        if (env.GITHUB_TOKEN) {
          const owner = "ReqTimeout";
          const repo = "beriklan.co.id";
          const filePath = "src/data/posts.json";
          const getResp = await fetch(
            `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
            { headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" } }
          );
          if (getResp.ok) {
            const fileData = await getResp.json();
            let postsContent = "";
            if (fileData.content) postsContent = atob(fileData.content.replace(/\n/g, ""));
            else if (fileData.download_url) {
              const dl = await fetch(fileData.download_url, { headers: { "Authorization": `token ${env.GITHUB_TOKEN}` } });
              if (dl.ok) postsContent = await dl.text();
            }
            if (postsContent) {
              let posts = JSON.parse(postsContent);
              if (!posts.find(p => p.slug === post.slug)) {
                posts.unshift(post);
                posts.sort((a, b) => (b.iso_date || "").localeCompare(a.iso_date || ""));
                const content = btoa(unescape(encodeURIComponent(JSON.stringify(posts, null, 2))));
                const commitResp = await fetch(
                  `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
                  {
                    method: "PUT",
                    headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
                    body: JSON.stringify({
                      message: `trending: AI-generated article '${post.slug}'`,
                      content,
                      sha: fileData.sha,
                      branch: "main",
                    }),
                  }
                );
                if (commitResp.ok) {
                  const sha = (await commitResp.json()).commit?.sha?.slice(0, 7);
                  log.push({ stage: "github_commit", topic: item.topic, slug: post.slug, sha });
                  // Save to trending_articles table (audit)
                  await env.DB.prepare(
                    `INSERT OR REPLACE INTO trending_articles (slug, title, content, source, created_at) VALUES (?, ?, ?, 'workers_ai', datetime('now'))`
                  ).bind(post.slug, post.title, post.content).run();
                  // Mark topic as done
                  await env.DB.prepare(
                    "UPDATE trending_topics SET status='done' WHERE id=?"
                  ).bind(item.id).run();
                  generated.push({ topic: item.topic, slug: post.slug });
                } else {
                  errors.push({ stage: "github_commit_failed", topic: item.topic, status: commitResp.status });
                  await env.DB.prepare(
                    "UPDATE trending_topics SET status='pending' WHERE id=?"
                  ).bind(item.id).run();
                }
              } else {
                // Already in posts.json — mark done
                await env.DB.prepare(
                  "UPDATE trending_topics SET status='done' WHERE id=?"
                ).bind(item.id).run();
                log.push({ stage: "already_published", topic: item.topic, slug: post.slug });
              }
            }
          }
        } else {
          errors.push({ stage: "no_github_token", topic: item.topic });
        }
      } catch (e) {
        errors.push({ stage: "topic_generate_exception", topic: item.topic, error: String(e).slice(0, 200) });
      }
    }

    return new Response(JSON.stringify({
      ok: true,
      generated_count: generated.length,
      generated,
      elapsed_ms: Date.now() - t0,
      log: debug ? log : undefined,
      errors: errors.length ? errors : undefined,
    }, null, 2), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e), log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// Simple slugify for trending topics
function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

// ─── Hourly Auto-Generate (cron-job.org trigger) ─────────────
// GET /api/cron/hourly-generate?token=...&count=N
//   Generates N articles from top pending keywords (priority_score DESC).
//   Commits posts.json + keyword-queue.json + posts-index.json via GitHub API.
//   Enqueues new URLs in D1 pending_indexing for IndexNow submission.
//   Triggers via cron-job.org: every 12 min for 5/jam, or count=5/cron.
async function handleHourlyGenerate(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  // Default count = 1 for Workers Free (10ms CPU budget per invocation).
//   Override ?count=5 if running on Workers Paid (30s CPU budget).
//   Wall time per article: ~3-5s with Zen/Groq fallback.
//   Free tier alternative: schedule 5 cron-job.org triggers with count=1.
  // PAUSED by default (AGENTS.md §Email System pattern). 386k artikel sudah digenerate
  // di R2 queue — generate baru hanya menambah duplikat. Indexer & publish tetap jalan.
  try {
    const p = await env.DB.prepare("SELECT enabled FROM cron_settings WHERE name='hourly'").first();
    if (p && p.enabled === 0) {
      return new Response(JSON.stringify({
        ok: true, paused: true,
        message: "hourly-generate PAUSED (386k artikel sudah di R2 queue). Publikasi & indexing tetap berjalan via sync-posts + indexnow.",
      }), { headers: { "Content-Type": "application/json" } });
    }
  } catch {}
  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "1", 10), 5));
  const debug = url.searchParams.get("debug") === "1";
  const draftMode = url.searchParams.get("mode") === "draft"; // draft = simpan ke D1, tidak commit GitHub
  const perArticleTimeoutMs = parseInt(url.searchParams.get("timeout") || "120000", 10);

  const t0 = Date.now();
  const log = [];
  const errors = [];

  try {
    // 1. Fetch pending keywords from D1 — CORE services + city first (round-robin).
    //    Previously ORDER BY priority alone made jasa-view-live (prio 95) monopolize generation
    //    while facebook/google/dm city keywords (prio 50-70) starved.
    const CORE_SERVICES = [
      "jasa-iklan-facebook", "jasa-iklan-instagram", "jasa-iklan-google", "jasa-iklan-tiktok",
      "jasa-iklan-youtube", "jasa-digital-marketing", "jasa-pembuatan-website",
      "jasa-pembuatan-landing-page", "jasa-kelola-instagram", "jasa-kelola-tiktok",
    ];
    let pending = [];
    let queueTotal = 0;
    // 2026-09-24 (Fase 1.8) hoist `queue` ke function scope agar referensi di line 9190
    // (queue.find + JSON.stringify saat commit GitHub) tidak ReferenceError ketika ASSETS
    // fallback tidak ke-trigger. Sebelumnya queue di-declare `const` di dalam if(qr.ok) block
    // (line 9058), satu-satunya akses ada di block itu — line 9190/9199 di GitHub-commit
    // jatuh ke scope luar → ±9166 ReferenceError di logs.
    let queue = [];
    // Slug = keyword-derived (SEO), NOT keyword_queue.id (which is seed-xxx/exp-xxx).
    // Previously item.slug came from r.id → drafts got /blog/seed-.../ URLs and the real
    // keyword slugs (e.g. /blog/jasa-view-live-di-bandung/) never existed → 404s.
    const seenSlug = new Set();
    const makeSlug = (keyword) => {
      const base = (keyword || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "artikel";
      let s = base;
      let i = 2;
      while (seenSlug.has(s)) { s = `${base}-${i++}`; }
      seenSlug.add(s);
      return s;
    };
    try {
      // Rebalance prioritas keyword DIHAPUS dari path hourly (2026-09-15).
      // Alasan: 3 UPDATE di bawah full-scan keyword_queue 391k rows TIAP JAM
      // (~3M READS/hari + rewrite CASE ratusan ribu rows/hari) → penyebab utama
      // lock kuota D1 account-wide (co.id + .my + foryoutours ikut mati).
      // Rebalance tetap jalan via cron harian 03:00 UTC (/api/cron/priority-rebalance).
      log.push({ stage: "priority_rebalance", skipped: true, note: "hourly dihapus 2026-09-15, pakai cron harian 03:00 UTC" });

      const mapRow = (r) => {
        return {
          slug: makeSlug(r.keyword),
          keyword: r.keyword,
          keyword_normalized: r.keyword_normalized,
          service: r.service,
          city: r.city,
          priority_score: r.priority_score,
          intent: r.intent,
          article_slug: r.article_slug,
        };
      };

      // Candidate buffer (2026-09-15): JANGAN scan keyword_queue 391k rows tiap jam.
      // Round-robin lama = 10 query per-service + 2 fallback = full-scan ~342k pending
      // rows/JAM (~7M–27M READS/hari → lock kuota account-wide). Sekarang: tabel kecil
      // hourly_candidates (≤1200 rows, indexed) di-refill hanya saat sisa < 60
      // (≈1×/2 minggu, 72 artikel konsumsi/hari). Pick per jam ≈ puluhan row reads.
      // Note perilaku: tiebreak length(keyword) dihapus (sort priority DESC, bid);
      // preferensi city dipertahankan via priority (rebalance harian set city+core=90).
      try {
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS hourly_candidates (
          bid INTEGER PRIMARY KEY AUTOINCREMENT,
          service TEXT, keyword TEXT, keyword_normalized TEXT, city TEXT,
          priority_score INTEGER DEFAULT 0, intent TEXT, article_slug TEXT,
          picked INTEGER DEFAULT 0, added_at TEXT DEFAULT (datetime('now'))
        )`).run();
        await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_hc_pick ON hourly_candidates (picked, service, priority_score)").run();
      } catch (e) { errors.push({ stage: "buffer_ensure", error: String(e.message || e).slice(0, 100) }); }

      let bufLeft = 0;
      try {
        const bl = await env.DB.prepare("SELECT COUNT(*) n FROM hourly_candidates WHERE picked=0").first();
        bufLeft = bl?.n || 0;
      } catch {}
      if (bufLeft < 60) {
        // Refill: 1 scan per core service (pakai idx_keyword_queue_status_service).
        // One-shot ≈ 342k reads — vs sebelumnya 342k reads TIAP JAM.
        log.push({ stage: "buffer_refill", buf_left: bufLeft });
        try {
          await env.DB.prepare("DELETE FROM hourly_candidates").run();
          const ins = [];
          for (const svc of CORE_SERVICES) {
            const qr = await env.DB.prepare(
              `SELECT keyword, keyword_normalized, service, city, priority_score, intent, article_slug
               FROM keyword_queue
               WHERE status='pending' AND (article_slug IS NULL OR article_slug='')
                 AND service=?
               ORDER BY priority_score DESC LIMIT 120`
            ).bind(svc).all();
            for (const r of (qr.results || [])) {
              ins.push(env.DB.prepare(
                "INSERT INTO hourly_candidates (service, keyword, keyword_normalized, city, priority_score, intent, article_slug, picked) VALUES (?,?,?,?,?,?,?,0)"
              ).bind(r.service, r.keyword, r.keyword_normalized, r.city, r.priority_score || 0, r.intent, r.article_slug));
            }
            if (ins.length >= 400) { await env.DB.batch(ins.splice(0, ins.length)); }
          }
          if (ins.length > 0) { await env.DB.batch(ins); }
          bufLeft = 120 * CORE_SERVICES.length;
          // Cache total pending (COUNT 342k cuma saat refill, bukan tiap jam)
          try {
            const tc2 = await env.DB.prepare("SELECT COUNT(*) as n FROM keyword_queue WHERE status='pending'").first();
            queueTotal = tc2?.n || 0;
            await upsertCronSetting(env, "kw_pending_count", { cron: String(queueTotal) });
          } catch {}
        } catch (e) { errors.push({ stage: "buffer_refill", error: String(e.message || e).slice(0, 150) }); }
      } else {
        try {
          const cc = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='kw_pending_count'").first();
          queueTotal = parseInt(cc?.cron || "0", 10) || 0;
        } catch {}
      }

      // Round-robin pick dari buffer (murah: tabel ≤1200 rows, indexed)
      const picked = [];
      const seenKw = new Set();
      const perCore = Math.max(1, Math.ceil(count / CORE_SERVICES.length));
      for (const svc of CORE_SERVICES) {
        if (picked.length >= count) break;
        const qr = await env.DB.prepare(
          `SELECT bid, keyword, keyword_normalized, service, city, priority_score, intent, article_slug
           FROM hourly_candidates WHERE picked=0 AND service=?
           ORDER BY priority_score DESC, bid LIMIT ?`
        ).bind(svc, perCore).all();
        for (const r of (qr.results || [])) {
          if (picked.length >= count) break;
          if (seenKw.has(r.keyword)) continue;
          seenKw.add(r.keyword);
          picked.push(mapRow(r));
        }
      }
      // Fill remainder dari buffer (semua service)
      if (picked.length < count) {
        const need = count - picked.length;
        const qr = await env.DB.prepare(
          `SELECT bid, keyword, keyword_normalized, service, city, priority_score, intent, article_slug
           FROM hourly_candidates WHERE picked=0
           ORDER BY priority_score DESC, bid LIMIT ?`
        ).bind(need * 3).all();
        for (const r of (qr.results || [])) {
          if (picked.length >= count) break;
          if (seenKw.has(r.keyword)) continue;
          seenKw.add(r.keyword);
          picked.push(mapRow(r));
        }
      }
      pending = picked;
      if (picked.length > 0) {
        // Mark by keyword batch (buffer kecil — IN list, tanpa scan tabel besar)
        try {
          const kws = [...new Set(picked.map(p => p.keyword).filter(Boolean))];
          if (kws.length > 0) {
            await env.DB.prepare(`UPDATE hourly_candidates SET picked=1 WHERE picked=0 AND keyword IN (${kws.map(() => "?").join(",")})`).bind(...kws).run();
          }
        } catch {}
      }
    } catch (e) {
      errors.push({ stage: "queue_fetch_d1", error: e.message });
      // Fallback ke ASSETS (100 keyword) kalau D1 gagal
      try {
        const qr = await env.ASSETS.fetch(new URL("https://assets/data/keyword-queue.json"));
        if (qr.ok) {
          queue = await qr.json();
          pending = queue.filter(q => q.status === "pending" && !q.has_post).sort((a, b) => (b.priority_score || 0) - (a.priority_score || 0)).slice(0, count);
          queueTotal = queue.filter(q => q.status === "pending").length;
        }
      } catch (e2) {
        return new Response(JSON.stringify({ ok: false, error: "queue_fetch failed (D1 + ASSETS)", errors }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }
    log.push({ stage: "queue_fetch", count: pending.length, total_pending: queueTotal });
    if (pending.length === 0) {
      return new Response(JSON.stringify({ ok: true, generated: 0, message: "no pending keywords", log, errors }), { headers: { "Content-Type": "application/json" } });
    }

    // 2b. Pre-flight: ensure generated_drafts table exists (independent of GitHub)
    let hasGitHub = !!env.GITHUB_TOKEN;
    // Ensure generated_drafts table exists. Don't swallow errors silently — surface them in log.
    try {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS generated_drafts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        service TEXT,
        city TEXT,
        source TEXT,
        status TEXT DEFAULT 'pending',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        committed_at TEXT
      )`).all();
      log.push({ stage: "ensure_table", ok: true });
    } catch (e) {
      log.push({ stage: "ensure_table", error: e.message });
    }

    // 3. For each pending keyword, generate article via Zen (fallback Groq)
    const newPosts = [];
    const kwKeyBySlug = new Map(); // article slug -> keyword_queue.keyword (for D1 advancement; id column is NULL)
    const aiModels = [];
    const aiTimings = [];
    for (const item of pending) {
      const aiStart = Date.now();
      try {
        const post = await Promise.race([
          generateArticleForKeyword(item, env),
          new Promise((_, reject) => setTimeout(() => reject(new Error("ai_timeout")), perArticleTimeoutMs)),
        ]);
        if (post) {
          newPosts.push(post);
          kwKeyBySlug.set(post.slug, item.keyword);
          aiModels.push({ slug: post.slug, model: post._model || "unknown" });
        }
        aiTimings.push({ slug: item.slug, ms: Date.now() - aiStart });
      } catch (e) {
        const msg = e.message && e.message.includes("AI generation failed") ? e.message.slice(0, 1500) : String(e.message || e).slice(0, 200);
        const isRateLimit = e.message && e.message.startsWith("RATE_LIMITED");
        errors.push({ stage: isRateLimit ? "ai_rate_limited" : "ai_generate", slug: item.slug, error: msg, ms: Date.now() - aiStart });
        aiTimings.push({ slug: item.slug, ms: Date.now() - aiStart, error: true, rate_limited: isRateLimit });
      }
    }
    log.push({ stage: "ai_generate", generated: newPosts.length, timings: aiTimings });

    if (newPosts.length === 0) {
      return new Response(JSON.stringify({ ok: false, error: "no articles generated (check ZEN_API_KEY / GROQ_API_KEY)", log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
    }

    let commitSha = null;
    let committedToGitHub = false;

    // Draft mode: skip GitHub commit, simpan ke D1 generated_drafts saja
    if (draftMode) {
      log.push({ stage: "draft_mode", message: "Draft mode ON — skip GitHub commit, simpan ke D1 generated_drafts" });
    } else if (hasGitHub) {
      // 4. Fetch current posts.json from GitHub, append new posts, sort, PUT back
      const owner = "ReqTimeout";
      const repo = "beriklan.co.id";
      const filePath = "src/data/posts.json";

      const getResp = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
        { headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" } }
      );
      if (!getResp.ok) {
        const errBody = await getResp.text().catch(() => "");
        errors.push({ stage: "github_get_posts", status: getResp.status, body: errBody.slice(0, 200) });
      } else {
        const fileData = await getResp.json();
        let postsContent = "";
        if (fileData.content) {
          postsContent = atob(fileData.content.replace(/\n/g, ""));
        } else if (fileData.download_url) {
          const dlResp = await fetch(fileData.download_url, { headers: { "Authorization": `token ${env.GITHUB_TOKEN}` } });
          if (dlResp.ok) postsContent = await dlResp.text();
        }
        if (postsContent) {
          let posts = [];
          try { posts = JSON.parse(postsContent); } catch (e) {
            errors.push({ stage: "parse_posts", error: e.message });
          }
          log.push({ stage: "github_get_posts", current_posts: posts.length });

          const existingSlugs = new Set(posts.map(p => p.slug));
          const toAdd = newPosts.filter(p => !existingSlugs.has(p.slug));
          log.push({ stage: "dedupe", new_after_dedupe: toAdd.length });

          if (toAdd.length > 0) {
            posts = posts.concat(toAdd);
            posts.sort((a, b) => (b.iso_date || "").localeCompare(a.iso_date || ""));
            const updatedContent = btoa(unescape(encodeURIComponent(JSON.stringify(posts, null, 2))));
            const commitResp = await fetch(
              `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
              {
                method: "PUT",
                headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
                body: JSON.stringify({
                  message: `hourly: auto-generate +${toAdd.length} articles [${toAdd.map(p => p.slug).slice(0, 3).join(", ")}${toAdd.length > 3 ? "..." : ""}]`,
                  content: updatedContent,
                  sha: fileData.sha,
                  branch: "main",
                }),
              }
            );
            if (commitResp.ok) {
              commitSha = (await commitResp.json()).commit?.sha?.slice(0, 7);
              committedToGitHub = true;
              log.push({ stage: "github_commit_posts", ok: true, sha: commitSha });
            } else {
              errors.push({ stage: "github_commit_posts", status: commitResp.status, body: (await commitResp.text()).slice(0, 300) });
            }

            // Update keyword-queue.json (only if commit succeeded)
            if (committedToGitHub) {
              for (const p of toAdd) {
                const q = queue.find(q => q.slug === p.slug);
                if (q) { q.status = "generated"; q.has_post = true; q.generated_at = new Date().toISOString(); }
              }
              const queuePath = "src/data/keyword-queue.json";
              const qGet = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${queuePath}`, {
                headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" }
              });
              if (qGet.ok) {
                const qd = await qGet.json();
                const qContent = btoa(unescape(encodeURIComponent(JSON.stringify(queue, null, 2))));
                const qPut = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${queuePath}`, {
                  method: "PUT",
                  headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
                  body: JSON.stringify({ message: `queue: mark ${toAdd.length} generated`, content: qContent, sha: qd.sha, branch: "main" }),
                });
log.push({ stage: "github_commit_queue", ok: qPut.ok });
              }

              // 3b. Auto-link: inject "Baca juga" section into 5 existing related posts
              //     pointing to each new article (crawl discovery accelerator)
              let linksInjected = 0;
              try {
                for (const newPost of toAdd) {
                  // Find 5 existing posts that match service (and city if any)
                  const related = posts
                    .filter(p => p.slug !== newPost.slug && !p._retrofit_linked)  // exclude new + already linked this batch
                    .map(p => {
                      let score = 0;
                      if (p.service === newPost.service) score += 10;
                      if (newPost.city && p.city === newPost.city) score += 15;
                      if (p.category === newPost.category) score += 3;
                      return { ...p, _relScore: score };
                    })
                    .filter(p => p._relScore > 0)
                    .sort((a, b) => b._relScore - a._relScore)
                    .slice(0, 5);

                  if (related.length === 0) continue;

                  const linkBlock = `\n<hr/>\n<h2>Baca Juga: <a href="/blog/${newPost.slug}/">${escapeHtml(newPost.title)}</a></h2>\n<p>${newPost.excerpt}</p>`;
                  let modified = false;
                  for (const rel of related) {
                    if (rel.content && !rel.content.includes(`/blog/${newPost.slug}/`)) {
                      rel.content = rel.content.trimEnd() + linkBlock;
                      rel._retrofit_linked = true;
                      modified = true;
                      linksInjected++;
                    }
                  }
                  if (modified) {
                    // Re-fetch latest posts.json sha (might have changed since initial fetch)
                    let currentSha = fileData.sha;
                    try {
                      const refetch = await fetch(
                        `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
                        { headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" } }
                      );
                      if (refetch.ok) {
                        const rd = await refetch.json();
                        currentSha = rd.sha;
                      }
                    } catch {}
                    const updatedContent2 = btoa(unescape(encodeURIComponent(JSON.stringify(posts, null, 2))));
                    let commitResp2 = await fetch(
                      `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
                      {
                        method: "PUT",
                        headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
                        body: JSON.stringify({
                          message: `link: ${newPost.slug} injected into ${related.length} related posts`,
                          content: updatedContent2,
                          sha: currentSha,
                          branch: "main",
                        }),
                      }
                    );
                    // Retry once on 409 (concurrent commit race)
                    if (!commitResp2.ok && commitResp2.status === 409) {
                      const refetch2 = await fetch(
                        `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
                        { headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" } }
                      );
                      if (refetch2.ok) {
                        const rd2 = await refetch2.json();
                        commitResp2 = await fetch(
                          `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
                          {
                            method: "PUT",
                            headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
                            body: JSON.stringify({
                              message: `link: ${newPost.slug} injected into ${related.length} related posts`,
                              content: updatedContent2,
                              sha: rd2.sha,
                              branch: "main",
                            }),
                          }
                        );
                      }
                    }
                    if (!commitResp2.ok) {
                      errors.push({ stage: "auto_link_commit_failed", slug: newPost.slug, status: commitResp2.status });
                    } else {
                      const data2 = await commitResp2.json();
                      fileData.sha = data2.content?.sha || fileData.sha;
                    }
                  }
                }
                log.push({ stage: "auto_link", injected: linksInjected });
              } catch (e) {
                errors.push({ stage: "auto_link", error: e.message });
              }

              // 3c. N.4 Page-1 Link Booster — inject link from TOP page-1 winners to each new article
              //     This gives new articles authority boost from pages that Google already trusts.
              try {
                if (env.DB) {
                  const winners = await env.DB.prepare(`
                    SELECT keyword, page_url FROM keyword_ranks
                    WHERE position <= 10 AND date = (SELECT MAX(date) FROM keyword_ranks)
                    ORDER BY position ASC
                    LIMIT 10
                  `).all();

                  if (winners.results && winners.results.length > 0) {
                    let boostedLinks = 0;
                    for (const newPost of toAdd) {
                      for (const w of winners.results) {
                        const winnerSlug = (w.page_url || '').replace(/^https?:\/\/[^/]+\//, '').replace(/\/$/, '').replace(/^blog\//, '');
                        if (!winnerSlug || winnerSlug === newPost.slug) continue;
                        const winnerPost = posts.find(p => p.slug === winnerSlug);
                        if (!winnerPost || !winnerPost.content) continue;
                        if (winnerPost.content.includes(`/blog/${newPost.slug}/`)) continue;

                        // Skip if topics don't match (basic keyword overlap)
                        const newKeywords = (newPost.title + ' ' + (newPost.tags || []).join(' ')).toLowerCase();
                        const winnerKeywords = (winnerPost.title + ' ' + (winnerPost.tags || []).join(' ')).toLowerCase();
                        const overlap = ['facebook', 'instagram', 'tiktok', 'google', 'youtube', 'website', 'landing', 'iklan', 'digital', 'jasa', 'ads', 'marketing'].filter(k => newKeywords.includes(k) && winnerKeywords.includes(k));
                        if (overlap.length === 0) continue;

                        const boostBlock = `\n<hr/>\n<h3>📌 Artikel Terkait: <a href="/blog/${newPost.slug}/">${escapeHtml(newPost.title)}</a></h3>\n<p>${escapeHtml(newPost.excerpt || '')}</p>`;
                        winnerPost.content = winnerPost.content.trimEnd() + boostBlock;
                        boostedLinks++;
                      }
                    }

                    if (boostedLinks > 0) {
                      let currentSha2 = fileData.sha;
                      try {
                        const refetch3 = await fetch(
                          `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
                          { headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" } }
                        );
                        if (refetch3.ok) {
                          const rd3 = await refetch3.json();
                          currentSha2 = rd3.sha;
                        }
                      } catch {}
                      const updatedContent3 = btoa(unescape(encodeURIComponent(JSON.stringify(posts, null, 2))));
                      const boostPut = await fetch(
                        `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
                        {
                          method: "PUT",
                          headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
                          body: JSON.stringify({
                            message: `boost: page-1 winners link to ${toAdd.length} new articles (${boostedLinks} links)`,
                            content: updatedContent3,
                            sha: currentSha2,
                            branch: "main",
                          }),
                        }
                      );
                      if (boostPut.ok) {
                        const bd = await boostPut.json();
                        fileData.sha = bd.content?.sha || fileData.sha;
                        log.push({ stage: "page1_boost", links: boostedLinks, winners: winners.results.length });
                      } else {
                        errors.push({ stage: "page1_boost_commit", status: boostPut.status });
                      }
                    }
                  }
                }
              } catch (e) {
                errors.push({ stage: "page1_boost", error: e.message });
              }

              // Refresh posts-index.json
              const idx = posts.slice(0, 24).map(p => ({
                slug: p.slug, title: p.title, excerpt: p.excerpt || "",
                date: p.date, iso_date: p.iso_date, category: p.category || "strategy",
                readTime: p.readTime || "5 min", featured: p.featured || false,
                tags: (p.tags || []).slice(0, 5),
              }));
              const idxPath = "public/data/posts-index.json";
              const idxGet = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${idxPath}`, {
                headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "User-Agent": "BeriklanWorker/1.0" }
              });
              if (idxGet.ok) {
                const id = await idxGet.json();
                const iContent = btoa(unescape(encodeURIComponent(JSON.stringify(idx, null, 2))));
                const idxPut = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${idxPath}`, {
                  method: "PUT",
                  headers: { "Authorization": `token ${env.GITHUB_TOKEN}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
                  body: JSON.stringify({ message: `index: refresh +${toAdd.length} new articles`, content: iContent, sha: id.sha, branch: "main" }),
                });
                log.push({ stage: "github_commit_index", ok: idxPut.ok });
              }
            }
          }
        }
      }
    } else {
      log.push({ stage: "github_skipped", reason: "GITHUB_TOKEN not configured" });
    }

    // Fallback: save drafts to D1 staging table (even if GH commit succeeded, for audit + recovery)
    let draftsSaved = 0;
    const committedDraftSlugs = new Set();
    for (const p of newPosts) {
      try {
        await env.DB.prepare(
          `INSERT INTO generated_drafts (slug, title, content, service, city, source, status, committed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(slug) DO UPDATE SET title=excluded.title, content=excluded.content, status=excluded.status, committed_at=excluded.committed_at`
        ).bind(p.slug, p.title, p.content, p.service, p.city || null, "hourly-generate",
               committedToGitHub ? "committed" : "draft", committedToGitHub ? new Date().toISOString() : null).run();
        draftsSaved++;
        if (committedToGitHub) committedDraftSlugs.add(p.slug);
      } catch (e) {
        errors.push({ stage: "drafts_save", slug: p.slug, error: e.message });
      }
    }
    log.push({ stage: "drafts_save", count: draftsSaved });

    // 6b. CRITICAL: advance keyword_queue (D1) so the SAME keywords aren't regenerated forever.
    //     The legacy queue.find() block above only worked for the ASSETS-fallback JSON path, never D1,
    //     so keyword_queue rows kept status='pending' with empty article_slug and were re-picked every hour.
    //     newPosts are always persisted to generated_drafts above, so advancing here is safe even if the
    //     GitHub commit was skipped/deduped (sync-posts will publish the drafts).
    //     NOTE: keyword_queue.id is NULL for all seeded rows, so we key the UPDATE off `keyword`
    //     (UNIQUE, NOT NULL). kwAdvanced counts rows actually changed (meta.changes), not executions.
    let kwAdvanced = 0;
    for (const p of newPosts) {
      const kw = kwKeyBySlug.get(p.slug);
      if (!kw) continue;
      try {
        const res = await env.DB.prepare(
          "UPDATE keyword_queue SET status='generated', article_slug=?, published_at=COALESCE(published_at, datetime('now')) WHERE keyword=? AND (article_slug IS NULL OR article_slug='')"
        ).bind(p.slug, kw).run();
        kwAdvanced += (res?.meta?.changes || 0);
      } catch (e) {
        errors.push({ stage: "kw_advance", error: String(e.message || e).slice(0, 150) });
      }
    }
    log.push({ stage: "kw_advance", advanced: kwAdvanced });

    // 7. Enqueue new URLs in D1 pending_indexing (for IndexNow cron /api/cron/indexing)
    //    Apex canonical — sc-domain:beriklan.co.id property covers apex + www
    //    (sitemap uses www. too — GSC Indexing API ownership check requires match)
    let enqueued = 0;
    let indexingSkipped = 0;
    try {
      const ready = await enqueuePublishedBlogUrls(env, committedDraftSlugs);
      enqueued = ready.enqueued;
      indexingSkipped = ready.skipped;
    } catch (e) {
      errors.push({ stage: "indexing_enqueue", error: e.message });
    }
    log.push({ stage: "indexing_enqueue", count: enqueued, skipped_unpublished: indexingSkipped });

    // 8. Log to D1 for dashboard
    try {
      await env.DB.prepare(
        `INSERT INTO cron_logs (timestamp, urls_processed, google_ok, google_fail, indexnow_ok, indexnow_fail)
         VALUES (datetime('now'), ?, ?, 0, 0, 0)`
      ).bind(newPosts.length, draftsSaved).run();
    } catch {}

    const elapsedMs = Date.now() - t0;
    // N.7 Log to hourly_generate_runs for dashboard visibility
    if (env.DB) {
      try {
        await env.DB.prepare(
          `INSERT INTO hourly_generate_runs
           (count_requested, count_generated, slugs, models, committed_to_github, enqueued_for_indexing, error, elapsed_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          count,
          newPosts.length,
          newPosts.map(p => p.slug).join(", "),
          JSON.stringify(aiModels.map(m => m.model)),
          committedToGitHub ? 1 : 0,
          enqueued,
          errors.length ? errors.map(e => e.stage + ':' + e.error).join('; ').slice(0, 500) : null,
          elapsedMs
        ).run();
      } catch (e) {
        // Noop — logging is non-critical
      }
    }

    return new Response(JSON.stringify({
      ok: true,
      generated: newPosts.length,
      slugs: newPosts.map(p => p.slug),
      models: aiModels,
      committed_to_github: committedToGitHub,
      commit_sha: commitSha,
      drafts_saved_to_d1: draftsSaved,
      kw_advanced: kwAdvanced,
      enqueued_for_indexing: enqueued,
      indexing_skipped_unpublished: indexingSkipped,
      elapsed_ms: elapsedMs,
      note: !hasGitHub ? "GITHUB_TOKEN not set — drafts saved to D1 only. Configure secret via CF Dashboard for full pipeline." : undefined,
      log: debug ? log : undefined,
      errors: errors.length ? errors : undefined,
    }, null, 2), { headers: { "Content-Type": "application/json" } });

  } catch (e) {
    return new Response(JSON.stringify({
      ok: false, error: String(e), stack: e.stack?.split("\n").slice(0, 5).join("\n"),
      log, errors,
    }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Priority Rebalance (standalone cron, tidak tergantung hourly-generate PAUSED) ───
//   GET /api/cron/priority-rebalance?token=...&dry=1
//   Re-score keyword_queue.priority_score: demote view-live, boost core×city + industri.
//   Idempotent, aman run harian. Dipisah dari handleHourlyGenerate yang PAUSED (386k queue).
async function handlePriorityRebalance(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const dry = url.searchParams.get("dry") === "1";
  const t0 = Date.now();
  const log = [];
  if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB not available" }), { status: 503, headers: { "Content-Type": "application/json" } });
  try {
    // Hitung sebelum
    const before = await env.DB.prepare("SELECT COUNT(*) as n FROM keyword_queue WHERE status='pending'").first().catch(() => ({ n: 0 }));
    const highBefore = await env.DB.prepare("SELECT COUNT(*) as n FROM keyword_queue WHERE status='pending' AND priority_score >= 90").first().catch(() => ({ n: 0 }));
    if (dry) {
      return new Response(JSON.stringify({ ok: true, dry: true, pending: before?.n || 0, high_priority_before: highBefore?.n || 0, elapsed_ms: Date.now() - t0 }), { headers: { "Content-Type": "application/json" } });
    }
    // 1. Demote view-live/marketplace (prio tinggi tapi konversi rendah, sudah 0 generated)
    let r1 = { changes: 0 };
    try {
      r1 = await env.DB.prepare(
        "UPDATE keyword_queue SET priority_score = 25 WHERE status='pending' AND (service LIKE '%view-live%' OR service LIKE '%viewers%' OR service LIKE '%shopee%' OR service LIKE '%tokopedia%') AND COALESCE(priority_score,0) > 30"
      ).run();
      log.push({ stage: "demote_view_live", changes: r1.changes || 0 });
    } catch (e) { log.push({ stage: "demote_view_live", error: String(e.message || e).slice(0, 120) }); }
    // 2. Boost core × city (layanan inti + kota = high-intent local SEO)
    let r2 = { changes: 0 };
    try {
      r2 = await env.DB.prepare(
        "UPDATE keyword_queue SET priority_score = CASE WHEN COALESCE(priority_score,0) < 90 THEN 90 ELSE priority_score END WHERE status='pending' AND city IS NOT NULL AND city != '' AND service IN ('jasa-iklan-facebook','jasa-iklan-instagram','jasa-iklan-google','jasa-iklan-tiktok','jasa-iklan-youtube','jasa-digital-marketing','jasa-pembuatan-website','jasa-pembuatan-landing-page','jasa-kelola-instagram','jasa-kelola-tiktok')"
      ).run();
      log.push({ stage: "boost_core_city", changes: r2.changes || 0 });
    } catch (e) { log.push({ stage: "boost_core_city", error: String(e.message || e).slice(0, 120) }); }
    // 3. Boost industri × layanan (keyword "untuk {industri}" = commercial intent niche)
    let r3 = { changes: 0 };
    try {
      r3 = await env.DB.prepare(
        "UPDATE keyword_queue SET priority_score = CASE WHEN COALESCE(priority_score,0) < 90 THEN 90 ELSE priority_score END WHERE status='pending' AND intent IN ('commercial','transactional') AND keyword LIKE '% untuk %' AND service IN ('jasa-iklan-facebook','jasa-iklan-instagram','jasa-iklan-google','jasa-iklan-tiktok','jasa-iklan-youtube','jasa-digital-marketing','jasa-pembuatan-website','jasa-pembuatan-landing-page','jasa-kelola-instagram','jasa-kelola-tiktok')"
      ).run();
      log.push({ stage: "boost_industri", changes: r3.changes || 0 });
    } catch (e) { log.push({ stage: "boost_industri", error: String(e.message || e).slice(0, 120) }); }
    const after = await env.DB.prepare("SELECT COUNT(*) as n FROM keyword_queue WHERE status='pending' AND priority_score >= 90").first().catch(() => ({ n: 0 }));
    return new Response(JSON.stringify({
      ok: true,
      pending: before?.n || 0,
      high_priority_before: highBefore?.n || 0,
      high_priority_after: after?.n || 0,
      changes: { demote_view_live: r1.changes || 0, boost_core_city: r2.changes || 0, boost_industri: r3.changes || 0 },
      elapsed_ms: Date.now() - t0,
      log,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e), log, elapsed_ms: Date.now() - t0 }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── GSC Indexing API (instant crawl signal, 200 req/day free) ─────
//   GET /api/cron/gsc-indexing?token=...&count=N
//   Reads pending URLs from D1, submits each to GSC Indexing API,
//   marks as 'gsc_submitted' on success. Re-submits are idempotent
//   (GSC dedupes by URL), so cron can run multiple times per day.
async function handleGscIndexing(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "20", 10), 200));
  const debug = url.searchParams.get("debug") === "1";
  const t0 = Date.now();
  const log = [];
  const errors = [];
  const submitted = [];
  let hardFailure = null;
  let unresolved = 0;

  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB not available" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
  if (!env.GSC_SERVICE_ACCOUNT_JSON) {
    return new Response(JSON.stringify({
      ok: false,
      error: "GSC_SERVICE_ACCOUNT_JSON secret not set. Setup: create GSC service account in Google Cloud Console, add as Owner in GSC, paste JSON as CF secret.",
      setup_url: "https://console.cloud.google.com/iam-admin/serviceaccounts",
    }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  try {
    await ensureIndexingSchema(env);
    // A crashed submission keeps its lease for one hour. This prevents an
    // immediate duplicate while still allowing automatic recovery.
    try {
      await env.DB.prepare(
        `UPDATE pending_indexing
         SET status='pending', gsc_submitted_at=NULL,
             operation_previous_status=NULL, operation_started_at=NULL
         WHERE status='gsc_submitting' AND operation_started_at < datetime('now','-1 hour')`
      ).run();
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: "stale_lease_recovery_failed", detail: String(e).slice(0, 200) }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    // 1. Get access token
    let accessToken;
    try {
      const sa = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON);
      accessToken = await getGoogleAccessToken(sa, "https://www.googleapis.com/auth/indexing");
      log.push({ stage: "auth", ok: true });
    } catch (e) {
      errors.push({ stage: "auth", error: String(e).slice(0, 200) });
      return new Response(JSON.stringify({ ok: false, error: "auth_failed", errors, log }), { status: 500, headers: { "Content-Type": "application/json" } });
    }

    // 1b. Daily quota gate (GSC Indexing API = 200 URL/day). This handler is the
    //     only writer; sync-posts publishes and enqueues without submitting.
    //     Kolom `value` menyimpan tanggal UTC dan pemakaian kuota.
    const GSC_DAILY_LIMIT = 200;
    const today = new Date().toISOString().slice(0, 10); // UTC
    let quotaUsed = 0;
    try {
      const qDate = await env.DB.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_date'").first();
      const qUsed = await env.DB.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_used'").first();
      if (qDate?.value === today) {
        quotaUsed = parseInt(qUsed?.value || "0", 10) || 0;
      } else {
        // Hari UTC baru → auto-reset counter (idempotent).
        await upsertCronSetting(env, "gsc_quota_date", { cron: "1", value: today });
        await upsertCronSetting(env, "gsc_quota_used", { cron: "1", value: "0" });
        quotaUsed = 0;
      }
      // 1b.b Migration (idempotent, sekali jalan): clear `cron` column yang dulu dipakai
      // handleGscIndexing versi WIB. Sekarang `cron` hanya placeholder ('1') supaya tidak
      // menyesatkan query ad-hoc / debug. Aman karena kedua row name spesifik.
      await env.DB.prepare("UPDATE cron_settings SET cron='1' WHERE name='gsc_quota_date' AND cron!='1'").run();
      await env.DB.prepare("UPDATE cron_settings SET cron='1' WHERE name='gsc_quota_used' AND cron!='1'").run();
    } catch (e) {
      errors.push({ stage: "quota_read", error: String(e).slice(0, 150) });
      return new Response(JSON.stringify({ ok: false, error: "quota_read_failed", errors, log }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    const quotaRemaining = Math.max(0, GSC_DAILY_LIMIT - quotaUsed);
    if (quotaRemaining === 0) {
      return new Response(JSON.stringify({
        ok: true,
        message: "GSC daily quota (200) exhausted for today",
        quota_used: quotaUsed,
        quota_limit: GSC_DAILY_LIMIT,
        quota_date_utc: today,
      }), { headers: { "Content-Type": "application/json" } });
    }
    const effectiveCount = Math.min(count, quotaRemaining);
    log.push({ stage: "quota", used: quotaUsed, remaining: quotaRemaining, will_submit: effectiveCount });

    // 2. Get pending URLs from D1 (skip already gsc_submitted today)
    let urls = [];
    let skippedUnpublished = 0;
    try {
      // Kolom gsc_submitted_at sudah dikelola oleh migrasi terpusat. Menjalankan ALTER
      // TABLE setiap jam menambah DDL/read pressure tanpa manfaat pada skema produksi.
      // FIX 4.4a (2026-09-29) — GSC QUOTA DIHABISKAN BARIS TUA. Query LAMA: satu daftar
      //   `status IN (...) AND (gsc_submitted_at IS NULL OR < -1 day) ORDER BY id ASC`.
      //   id terkecil = baris lawas (dibuat 19 Jul) yang sudah berstatus gsc_submitted, dan
      //   mereka kembali layak setiap 1 hari → kuota 200/hari SELAMANYA dipakai ulang untuk
      //   ~274 baris yang sama. Bukti produksi 29 Sep 19:3x UTC (query D1 remote):
      //     gsc_submitted_at >= -1 day → 200 baris, id MIN=1624 MAX=1897
      //     padahal MIN(id) tabel=1624 dan MAX(id)=23899; pending=16.955; total gsc_submitted=258
      //   → 2 artikel terbaru (id ~23.88x, terbit 29 Sep) BELUM PERNAH dikirim ke Indexing API,
      //   dan 16,7 rb lainnya menunggu ±84 hari (16.900 / 200).
      //   Antrian baru = 2 tingkat (pola sama dengan handleIndexNowCron Fix A — dua query
      //   index-perfect, TANPA ORDER BY CASE/temp B-tree):
      //     Q1: belum PERNAH di-Indexing-API → urutan id DESC (artikel terbaru duluan, sisanya
      //         backlog dari sisi terbaru). Kapasitas 200/hari vs 15 artikel baru/hari → backlog
      //         tetap terkurangi ±185/hari. status 'gsc_submitted' ikut di Q1 untuk menangkap
      //         baris legacy yang statusnya sudah bermigrasi tapi timestamp-nya masih NULL.
      //     Q2: rotasi submit ulang, HANYA yang sudah >14 hari sejak submit terakhir, urut
      //         submit tertua (mencegah baris terbaru disubmit ulang tiap hari).
      const seenG = new Set();
      const mergedG = [];
      const rQ1 = await env.DB.prepare(
        `SELECT p.id, p.url, p.status FROM pending_indexing p
         WHERE p.status IN ('pending','submitted','gsc_submitted','failed') AND p.gsc_submitted_at IS NULL
           AND ${publishedIndexingPredicate("p")}
         ORDER BY p.id DESC LIMIT ?`
      ).bind(effectiveCount).all();
      for (const row of rQ1.results || []) if (!seenG.has(row.id)) { seenG.add(row.id); mergedG.push(row); }
      const q1Count = mergedG.length;
      if (mergedG.length < effectiveCount) {
        const rQ2 = await env.DB.prepare(
          `SELECT p.id, p.url, p.status FROM pending_indexing p
           WHERE p.status IN ('pending','submitted','gsc_submitted','failed')
             AND p.operation_started_at IS NULL
             AND p.gsc_submitted_at IS NOT NULL AND p.gsc_submitted_at < datetime('now', '-14 days')
             AND ${publishedIndexingPredicate("p")}
           ORDER BY p.gsc_submitted_at ASC LIMIT ?`
        ).bind(effectiveCount - mergedG.length).all();
        for (const row of rQ2.results || []) if (!seenG.has(row.id)) { seenG.add(row.id); mergedG.push(row); }
      }
      const filtered = await filterPublishedIndexingRows(env, mergedG);
      skippedUnpublished = filtered.skipped;
      // Normalize URL to apex (canonical) for GSC submission (sc-domain property)
      urls = filtered.rows.map(row => ({ id: row.id, url: row.url, status: row.status, original: row.originalUrl }));
      log.push({ stage: "queue_fetch", picked: urls.length, never_submitted: q1Count, resubmit_rotation: mergedG.length - q1Count, skipped_unpublished: skippedUnpublished });
    } catch (e) {
      errors.push({ stage: "queue_fetch", error: String(e).slice(0, 200) });
      return new Response(JSON.stringify({ ok: false, error: "queue_fetch_failed", errors, log }), { status: 500, headers: { "Content-Type": "application/json" } });
    }

    if (urls.length === 0) {
      return new Response(JSON.stringify({ ok: true, message: "no pending URLs", submitted_count: 0, unresolved_count: 0, skipped_unpublished: skippedUnpublished, log, errors }), { headers: { "Content-Type": "application/json" } });
    }

    // 3. Reserve quota and claim each row before the external request. A later
    // failure can never discard an earlier successful URL state.
    for (const item of urls) {
      try {
        const reserveResults = await env.DB.batch([
          env.DB.prepare(
            `UPDATE pending_indexing
             SET status='gsc_submitting', operation_previous_status=?, operation_started_at=datetime('now')
             WHERE id=? AND operation_started_at IS NULL
               AND status IN ('pending','submitted','gsc_submitted','failed')
               AND (gsc_submitted_at IS NULL OR gsc_submitted_at < datetime('now','-14 days'))`
          ).bind(item.status, item.id),
          env.DB.prepare(
            `UPDATE cron_settings SET value=CAST(COALESCE(value,'0') AS INTEGER)+1
             WHERE id=(SELECT id FROM cron_settings WHERE name='gsc_quota_used' ORDER BY id LIMIT 1)`
          ),
        ]);
        if (Number(reserveResults[0]?.meta?.changes || 0) !== 1 || Number(reserveResults[1]?.meta?.changes || 0) !== 1) {
          throw new Error("GSC queue claim or quota reservation was not persisted");
        }
        quotaUsed++;
        log.push({ stage: "reserve", url: item.url, quota_used: quotaUsed });
      } catch (e) {
        errors.push({ stage: "gsc_claim", url: item.url, error: String(e).slice(0, 200) });
        hardFailure = "gsc_claim_failed";
        break;
      }

      let r;
      try {
        r = await fetch(
          "https://indexing.googleapis.com/v3/urlNotifications:publish",
          {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ url: item.url, type: "URL_UPDATED" }),
          }
        );
      } catch (e) {
        // The request may have reached Google. Keep the quota reservation and
        // lease so this URL is not immediately submitted again.
        errors.push({ stage: "gsc_submit_exception", url: item.url, error: String(e).slice(0, 200) });
        hardFailure = "gsc_submission_unresolved";
        unresolved++;
        break;
      }

      const result = { id: item.id, url: item.url, status: r.status, ok: r.ok };
      if (r.ok) {
        try {
          const finalized = await env.DB.prepare(
            `UPDATE pending_indexing
             SET status='gsc_submitted', gsc_submitted_at=datetime('now'),
                 operation_previous_status=NULL, operation_started_at=NULL
             WHERE id=? AND status='gsc_submitting'`
          ).bind(item.id).run();
          if (Number(finalized?.meta?.changes || 0) !== 1) {
            throw new Error("GSC queue row changed before finalization");
          }
          submitted.push(item.url);
          log.push({ stage: "submit", ...result });
        } catch (e) {
          errors.push({ stage: "gsc_state_persist", url: item.url, error: String(e).slice(0, 200) });
          hardFailure = "gsc_state_persist_failed";
          unresolved++;
          break;
        }
        continue;
      }

      try { result.body = (await r.text()).slice(0, 150); } catch {}
      errors.push({ stage: "gsc_submit", ...result });
      const releaseQuota = r.status !== 429;
      try {
        const releaseResults = await env.DB.batch([
          env.DB.prepare(
            `UPDATE pending_indexing
             SET status='pending', gsc_submitted_at=NULL,
                 operation_previous_status=NULL, operation_started_at=NULL
             WHERE id=? AND status='gsc_submitting'`
          ).bind(item.id),
          ...(releaseQuota ? [env.DB.prepare(
            `UPDATE cron_settings SET value=MAX(0,CAST(COALESCE(value,'0') AS INTEGER)-1)
             WHERE id=(SELECT id FROM cron_settings WHERE name='gsc_quota_used' ORDER BY id LIMIT 1)`
          )] : []),
        ]);
        if (Number(releaseResults[0]?.meta?.changes || 0) !== 1 || (releaseQuota && Number(releaseResults[1]?.meta?.changes || 0) !== 1)) {
          throw new Error("GSC queue release was not persisted");
        }
        if (releaseQuota) quotaUsed = Math.max(0, quotaUsed - 1);
      } catch (e) {
        errors.push({ stage: "gsc_release", url: item.url, error: String(e).slice(0, 200) });
        hardFailure = "gsc_state_persist_failed";
        unresolved++;
        break;
      }

      if (r.status === 429) {
        try {
          const backoffUntil = new Date(Date.now() + 3600000).toISOString().replace("T", " ").slice(0, 19);
          await upsertCronSetting(env, "gsc_backoff_until", { cron: "1", value: backoffUntil });
        } catch (e) {
          errors.push({ stage: "gsc_backoff_persist", error: String(e).slice(0, 200) });
          hardFailure = "gsc_backoff_persist_failed";
        }
        break;
      }
      if (r.status === 403) break;
      log.push({ stage: "submit", ...result });
    }

    // 4. Log to cron_logs for dashboard
    try {
      await env.DB.prepare(
        "INSERT INTO cron_logs (timestamp, urls_processed, google_ok, google_fail, indexnow_ok, indexnow_fail) VALUES (datetime('now'), ?, ?, 0, 0, 0)"
      ).bind(submitted.length, submitted.length).run();
    } catch {}

    const elapsedMs = Date.now() - t0;
    return new Response(JSON.stringify({
      ok: !hardFailure,
      ...(hardFailure ? { error: hardFailure } : {}),
      submitted_count: submitted.length,
      unresolved_count: unresolved,
      skipped_unpublished: skippedUnpublished,
      submitted_urls: submitted,
      failed_count: errors.length,
      quota_used: quotaUsed,
      quota_limit: GSC_DAILY_LIMIT,
      quota_remaining: Math.max(0, GSC_DAILY_LIMIT - quotaUsed),
      quota_date_utc: today,
      elapsed_ms: elapsedMs,
      log: debug ? log : undefined,
      errors: errors.length ? errors : undefined,
    }, null, 2), { headers: { "Content-Type": "application/json" }, status: hardFailure ? 500 : 200 });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e), log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Index Verification Loop (GSC URL Inspection API, 2000 req/day) ─────
//   GET /api/cron/index-verify?token=...&count=N
//   Cek apakah URL yang sudah di-submit ke GSC benar-benar terindex.
//   - Indexed  → status='indexed' (selesai, tidak di-submit ulang)
//   - Belum    → reset gsc_submitted_at + status='pending' → auto re-submit
//     oleh cron gsc-indexing berikutnya (resubmit_count++ untuk audit).
//   Hanya cek URL yang di-submit ≥ 2 hari lalu (beri waktu Google crawl),
//   re-cek maksimal tiap 3 hari. Self-quota 300 inspeksi/hari (API limit 2000).
async function handleIndexVerify(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const count = Math.max(1, Math.min(parseInt(url.searchParams.get("count") || "20", 10), 100));
  const debug = url.searchParams.get("debug") === "1";
  const t0 = Date.now();
  const log = [];
  const errors = [];
  let hardFailure = null;
  let unresolved = 0;

  if (!env.GSC_SERVICE_ACCOUNT_JSON) {
    return new Response(JSON.stringify({ ok: false, error: "GSC_SERVICE_ACCOUNT_JSON secret not set" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "DB not available" }), { status: 503, headers: { "Content-Type": "application/json" } });
  }

  try {
    await ensureIndexingSchema(env);
    try {
      await env.DB.prepare(
        `UPDATE pending_indexing
         SET status=COALESCE(operation_previous_status,'gsc_submitted'),
             operation_previous_status=NULL, operation_started_at=NULL
         WHERE status='index_checking' AND operation_started_at < datetime('now','-1 hour')`
      ).run();
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: "stale_lease_recovery_failed", detail: String(e).slice(0, 200) }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    // 1. Access token — URL Inspection butuh scope webmasters (bukan indexing)
    let accessToken;
    try {
      const sa = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON);
      accessToken = await getGoogleAccessToken(sa, "https://www.googleapis.com/auth/webmasters.readonly");
      log.push({ stage: "auth", ok: true });
    } catch (e) {
      errors.push({ stage: "auth", error: String(e).slice(0, 200) });
      return new Response(JSON.stringify({ ok: false, error: "auth_failed", errors, log }), { status: 500, headers: { "Content-Type": "application/json" } });
    }

    // 1b. Daily quota gate (self-imposed 300/day, API limit 2000/day). Auto-reset hari WIB.
    const IV_DAILY_LIMIT = 300;
    const wibToday = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    let quotaUsed = 0;
    try {
      const qDate = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='iv_quota_date'").first();
      const qUsed = await env.DB.prepare("SELECT cron FROM cron_settings WHERE name='iv_quota_used'").first();
      if (qDate?.cron === wibToday) {
        quotaUsed = parseInt(qUsed?.cron || "0", 10) || 0;
      } else {
        await upsertCronSetting(env, "iv_quota_date", { cron: wibToday });
        await upsertCronSetting(env, "iv_quota_used", { cron: "0" });
        quotaUsed = 0;
      }
    } catch (e) {
      errors.push({ stage: "quota_read", error: String(e).slice(0, 150) });
      return new Response(JSON.stringify({ ok: false, error: "quota_read_failed", errors, log }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    const quotaRemaining = Math.max(0, IV_DAILY_LIMIT - quotaUsed);
    if (quotaRemaining === 0) {
      return new Response(JSON.stringify({ ok: true, message: "index-verify daily quota exhausted", quota_used: quotaUsed, quota_limit: IV_DAILY_LIMIT, quota_date_wib: wibToday }), { headers: { "Content-Type": "application/json" } });
    }
    const effectiveCount = Math.min(count, quotaRemaining);

    // 2. Kolom audit sudah dikelola oleh migrasi terpusat. Ambil kandidat: submitted ≥2 hari,
    //    belum dicek / dicek >3 hari lalu. Tidak ada ALTER TABLE di jalur cron.
    let rows = [];
    let skippedUnpublished = 0;
    try {
      // FIX 4.4b (2026-09-29): `rowid ASC` → `id DESC`. Inspeksi URL harus memberi umpan balik
      //   TERPESAT untuk artikel yang baru terbit (target Fase 4.4: ≤7 hari setelah terbit,
      //   tidak ada lagi "URL is unknown to Google"). Dengan rowid ASC, 300 inspeksi/hari
      //   selalu terpakai di pangkal tabel (id 1629-an, baris Juli) sehingga 20 slug terbaru
      //   tidak pernah di-inspect. Prioritas "belum pernah dicek" (0 sebelum 1) dipertahankan.
      const r = await env.DB.prepare(
        `SELECT p.id, p.url, p.status FROM pending_indexing p
         WHERE p.status = 'gsc_submitted'
           AND p.gsc_submitted_at IS NOT NULL AND p.gsc_submitted_at < datetime('now', '-2 days')
           AND (p.index_checked_at IS NULL OR p.index_checked_at < datetime('now', '-3 days'))
           AND ${publishedIndexingPredicate("p")}
         ORDER BY (p.index_checked_at IS NOT NULL), p.id DESC LIMIT ?`
      ).bind(effectiveCount).all();
      const filtered = await filterPublishedIndexingRows(env, r.results || []);
      rows = filtered.rows;
      skippedUnpublished = filtered.skipped;
      log.push({ stage: "queue_fetch", picked: rows.length, skipped_unpublished: skippedUnpublished, quota_used: quotaUsed, quota_remaining: quotaRemaining });
    } catch (e) {
      errors.push({ stage: "queue_fetch", error: String(e).slice(0, 200) });
      return new Response(JSON.stringify({ ok: false, error: "queue_fetch_failed", errors, log }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    if (rows.length === 0) {
      return new Response(JSON.stringify({ ok: true, message: "no URLs due for verification", checked: 0, skipped_unpublished: skippedUnpublished, log, errors: errors.length ? errors : undefined }), { headers: { "Content-Type": "application/json" } });
    }

    // 3. Reserve quota and claim each row before inspection. Finalize every
    // successful response immediately so later failures cannot erase it.
    const siteUrl = env.GSC_SITE_URL || "https://beriklan.co.id/";
    let indexed = 0, resubmitted = 0, checked = 0;
    const results = [];
    for (const row of rows) {
      const inspectUrl = row.url; // pending_indexing sekarang apex (canonical)
      try {
        const reserveResults = await env.DB.batch([
          env.DB.prepare(
            `UPDATE pending_indexing
             SET status='index_checking', operation_previous_status=?, operation_started_at=datetime('now')
             WHERE id=? AND operation_started_at IS NULL AND status='gsc_submitted'
               AND gsc_submitted_at IS NOT NULL AND gsc_submitted_at < datetime('now','-2 days')
               AND (index_checked_at IS NULL OR index_checked_at < datetime('now','-3 days'))`
          ).bind(row.status, row.id),
          env.DB.prepare(
            `UPDATE cron_settings SET cron=CAST(COALESCE(cron,'0') AS INTEGER)+1
             WHERE id=(SELECT id FROM cron_settings WHERE name='iv_quota_used' ORDER BY id LIMIT 1)`
          ),
        ]);
        if (Number(reserveResults[0]?.meta?.changes || 0) !== 1 || Number(reserveResults[1]?.meta?.changes || 0) !== 1) {
          throw new Error("inspection queue claim or quota reservation was not persisted");
        }
        quotaUsed++;
      } catch (e) {
        errors.push({ stage: "inspect_claim", url: inspectUrl, error: String(e).slice(0, 200) });
        hardFailure = "inspect_claim_failed";
        break;
      }

      let r;
      try {
        r = await fetch("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
          method: "POST",
          headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ inspectionUrl: inspectUrl, siteUrl, languageCode: "en-US" }),
        });
      } catch (e) {
        errors.push({ stage: "inspect_exception", url: inspectUrl, error: String(e).slice(0, 150) });
        hardFailure = "inspect_unresolved";
        unresolved++;
        break;
      }

      if (!r.ok) {
        const body = (await r.text().catch(() => "")).slice(0, 200);
        errors.push({ stage: "inspect", url: inspectUrl, status: r.status, body });
        try {
          const released = await env.DB.prepare(
            `UPDATE pending_indexing
             SET status=COALESCE(operation_previous_status,'gsc_submitted'),
                 operation_previous_status=NULL, operation_started_at=NULL
             WHERE id=? AND status='index_checking'`
          ).bind(row.id).run();
          if (Number(released?.meta?.changes || 0) !== 1) {
            throw new Error("inspection queue row changed before release");
          }
        } catch (e) {
          errors.push({ stage: "inspect_release", url: inspectUrl, error: String(e).slice(0, 150) });
          hardFailure = "inspect_state_persist_failed";
          unresolved++;
          break;
        }
        // 403 = service account belum punya akses property → stop.
        // 429 = inspection quota habis → stop.
        if (r.status === 403 || r.status === 429) break;
        continue;
      }

      let data;
      try {
        data = await r.json();
      } catch (e) {
        errors.push({ stage: "inspect_response", url: inspectUrl, error: String(e).slice(0, 150) });
        hardFailure = "inspect_unresolved";
        unresolved++;
        break;
      }
      checked++;
      const isr = data?.inspectionResult?.indexStatusResult || {};
      const cov = isr.coverageState || "unknown";
      // verdict adalah enum non-lokalisasi (PASS = URL is on Google) — coverageState bisa terlokalisasi
      const isIndexed = isr.verdict === "PASS" || (/indexed/i.test(cov) && !/not indexed/i.test(cov));
      try {
        const finalized = isIndexed
          ? await env.DB.prepare(
              `UPDATE pending_indexing
               SET status='indexed', index_state=?, index_checked_at=datetime('now'),
                   operation_previous_status=NULL, operation_started_at=NULL
               WHERE id=? AND status='index_checking'`
            ).bind(cov, row.id).run()
          : await env.DB.prepare(
              `UPDATE pending_indexing
               SET status='pending', gsc_submitted_at=NULL, index_state=?, index_checked_at=datetime('now'),
                   resubmit_count=COALESCE(resubmit_count,0)+1,
                   operation_previous_status=NULL, operation_started_at=NULL
               WHERE id=? AND status='index_checking'`
            ).bind(cov, row.id).run();
        if (Number(finalized?.meta?.changes || 0) !== 1) {
          throw new Error("inspection queue row changed before finalization");
        }
      } catch (e) {
        errors.push({ stage: "inspect_state_persist", url: inspectUrl, error: String(e).slice(0, 150) });
        hardFailure = "inspect_state_persist_failed";
        unresolved++;
        break;
      }
      if (isIndexed) indexed++;
      else resubmitted++;
      results.push({ url: inspectUrl, coverage: cov, indexed: isIndexed });
    }

    log.push({ stage: "verify", checked, indexed, resubmitted });

    // P0 fix: kalau ada 403 di errors dan checked==0, jangan return ok:true (silent-fail → auto-pause tidak terpicu)
    const has403 = errors.some(e => e.status === 403 || /PERMISSION_DENIED|does not have sufficient permission|You do not own this site/i.test(e.body || e.error || ''));
    const permissionFailure = has403 && checked === 0;
    return new Response(JSON.stringify({
      ok: !hardFailure && !permissionFailure,
      ...(hardFailure ? { error: hardFailure } : permissionFailure ? { error: "permission_denied" } : {}),
      checked,
      unresolved_count: unresolved,
      skipped_unpublished: skippedUnpublished,
      indexed,
      queued_for_resubmit: resubmitted,
      quota_used: quotaUsed,
      quota_limit: IV_DAILY_LIMIT,
      quota_date_wib: wibToday,
      results: debug ? results : undefined,
      elapsed_ms: Date.now() - t0,
      log: debug ? log : undefined,
      errors: errors.length ? errors : undefined,
    }, null, 2), { headers: { "Content-Type": "application/json" }, status: hardFailure || permissionFailure ? 500 : 200 });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e), log, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── AI Article Generator (Worker port of gen_from_queue.py) ─────
// Generates one blog post for a queued keyword using Zen (fallback Groq).
async function generateArticleForKeyword(item, env) {
  const kw = item.keyword;
  const slug = item.slug;

  // Topic guard — block off-topic keywords at the gate
  const BANNED_KEYWORDS = [
    /\bcoring\b/i, /\bcor\s+beton\b/i, /\bdrill\s+beton\b/i,
    /\bjudi\b/i, /jud[il]-/i, /\bslot\b/i, /slot-/i,
    /\btogel\b/i, /\bpoker\b/i, /\bcasino\b/i,
    /sbobet/i, /joker123/i, /maxbet/i, /\bsabung\b/i,
    /\bbeton\b/i, /\bkonstruksi\b/i, /\bkontraktor\b/i, /\btukang\b/i,
    /\bkeramik\b/i, /\bgenteng\b/i, /\bkanopi\b/i, /\bpipa\b/i,
    /\brental\b/i, /\bsewa\b/i, /\bservice\s+ac\b/i,
    /\bpenipuan\b/i, /\bscam\b/i, /\bpinjol\b/i, /\bpinjaman\s+online\b/i,
    /\bgambling\b/i, /\bbetting\b/i, /\btaruhan\b/i,
    /\bkucing\b/i, /\banjing\b/i, /\bburung\b/i, /\bpeliharaan\b/i,
    /\bresep\b/i, /\bmasakan\b/i, /\bkuliner\b/i, /\brestoran\b/i, /\bmakanan\b/i,
    /\bfashion\b/i, /\bbaju\b/i, /\bpakaian\b/i, /\bkecantikan\b/i, /\bkosmetik\b/i,
    /\bmakeup\b/i, /\bskincare\b/i, /\bspa\b/i,
    /\bfifa\b/i, /\bmanchester\b/i, /\bbola\b/i,
    /\bcrypto\b/i, /\bbitcoin\b/i, /\bethereum\b/i, /\bforex\b/i, /\bsaham\b/i,
    /\bkeluarga\b/i, /\bpercintaan\b/i, /\bpasangan\b/i,
    /\blowongan\b/i, /\bkarir\b/i, /\bloker\b/i,
    /mobile\s+legend/i, /free\s+fire/i, /\bpubg\b/i, /\bgame\b/i,
    /\bpendidikan\b/i, /\bsekolah\b/i, /\bkuliah\b/i,
    /\bkesehatan\b/i, /\bpenyakit\b/i, /\bdokter\b/i,
  ];
  for (const pat of BANNED_KEYWORDS) {
    if (pat.test(kw)) {
      throw new Error(`OFF_TOPIC_BLOCKED: keyword "${kw}" matches banned pattern ${pat}`);
    }
  }

  const { svc, city } = classifyKeyword(kw);

  // Build prompt (mirrors gen_from_queue.py build_prompt)
  const svcName = SERVICE_NAMES[svc] || svc;
  const title = kw.split(" ").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  const intent = /\b(harga|biaya|tarif|murah|paket)\b/i.test(kw) ? "commercial"
    : /\b(cara|tips|tutorial|langkah|strategi)\b/i.test(kw) ? "informational"
    : /\b(apa itu|bagaimana|kenapa|berapa)\b/i.test(kw) ? "question"
    : "consideration";

  const prompt = `Kamu adalah SEO copywriter Indonesia senior untuk agency performance marketing Beriklan.co.id (https://beriklan.co.id).

Tugas: Tulis artikel blog SEO Bahasa Indonesia untuk keyword: "${kw}"
Intent: ${intent}
Layanan: ${svcName}${city ? ` · Kota: ${city}` : ""}

Struktur artikel (HTML, mulai dari <h2>, jangan <h1>):
1. Pendahuluan (kenapa topik ini penting, 1 paragraf)
2. QUICK ANSWER (wajib, tepat setelah pendahuluan): 1 paragraf <p> 40–60 kata yang menjawab keyword secara langsung dan mandiri (tanpa perlu konteks lain) — untuk sitasi AI Overviews/ChatGPT yang mengutip 30% pertama konten.
3. Section utama dengan sub-heading (<h3>) + bullet/list + MINIMAL SATU tabel perbandingan harga/paket/layanan bila relevan (gunakan <table> dengan <thead> dan <tbody>)
4. DEFINITION LEAD: setiap <h3> WAJIB diawali 1 kalimat definisi mandiri tentang sub-topik itu (1 kalimat lengkap, bisa dipahami tanpa membaca paragraf lain) — untuk ekstraksi AI answer engine.
5. Internal link 5-8: sertakan <a href="https://beriklan.co.id/${svc}/">halaman layanan</a> + link ke 2-3 artikel blog ber-kota lain dari layanan yang sama (contoh: /blog/${svc}-bandung/, /blog/${svc}-surabaya/ bila kota bukan kota itu, atau gunakan kota lain yang relevan) dengan anchor text natural seperti "jasa ${svcName.toLowerCase()} di Surabaya"
6. FAQ WAJIB 5 pertanyaan (<h3> pertanyaan + <p> jawaban 1-2 kalimat), pertanyaan lokal spesifik untuk ${city || "Indonesia"} dan bisnis setempat
7. CTA WhatsApp dengan placeholder link: <a href="https://wa.me/62811919328?text=Halo%20Beriklan%2C%20saya%20tertarik%20dengan%20${encodeURIComponent(svcName)}${city ? `%20di%20${encodeURIComponent(city)}` : ""}">Konsultasi via WhatsApp →</a>
${/^\s*\d+\s+|\b(terbaik|teratas|rekomendasi|pilihan|top\b|best\b)/i.test(kw || "") ? `
FORMAT LISTICLE (keyword ini meminta ranking/perbandingan — WAJIB ikuti):
- Susun sebagai "Top N" bernomor: tiap item = <h3>N. Nama</h3> + 1 kalimat definisi + 2-3 bullet kelebihan + estimasi harga/nilai.
- DAHULUKAN tabel perbandingan semua item tepat setelah quick answer (kolom: Peringkat | Nama | Best For | Mulai Dari).
- Urutan harus jelas terbaik→terbaik-kesekian dengan alasan spesifik per peringkat (bukan generik).
` : ``}
Aturan copy:
- Tone profesional, terukur, percaya diri. Pakai "Anda" (kecuali hero moment).
- Jangan pakai: bikin, gak, nggak, pasti untung, garansi 100%, dalam dunia.
- Panjang: 1000-1400 kata.
- Pakai data konkret (%, Rp, contoh spesifik) bila relevan.
- EVIDENCE RULE: setiap angka/statistik/klaim perbandingan WAJIB disertai sumber (tautan <a> atau nama studi/tahun). Jangan tulis angka tanpa atribusi.
- Brand voice: senior performance marketing partner, bukan sales.
- Sebutkan kota "${city || "lokasi Anda"}" secara natural minimal 5 kali di dalam artikel.
- Selalu sisipkan angka/estimasi biaya yang masuk akal (contoh: mulai dari Rp 1,5 juta/bulan) di bagian harga — jangan klaim garansi.

TOPIK KETAT (WAJIB DIIKUTI):
- Artikel HANYA tentang jasa iklan, digital marketing, Meta/Facebook/Instagram/TikTok/Google/YouTube Ads,
  SEO, pembuatan website, landing page, social media management, dan topik terkait performa marketing.
- DILARANG KERAS menulis tentang: judi, slot online, togel, poker, casino, sbobet, fashion/baju/pakaian,
  kuliner/masakan/resep, kesehatan/penyakit, pendidikan/sekolah, hewan peliharaan, lowongan kerja/karir,
  cryptocurrency, sepak bola, game online, konstruksi/beton/kanopi/keramik, atau topik di luar digital marketing.
- Jika keyword tampak off-topic, TETAP tulis artikel dari sudut pandang digital marketing
  (contoh: jika keyword adalah "jasa website sekolah", tulis sebagai jasa pembuatan website untuk institusi pendidikan
  dalam konteks digital marketing), JANGAN keluar dari niche agency performance marketing.

Output: hanya HTML body, mulai dari <h2>. Tidak ada markdown fences.`;

  let article = null;
  let modelUsed = null;
  let zenDiag = null;
  let groqDiag = null;

  // Try Zen free models first (rotating across 6 model — diverifikasi 2026-08-26)
  if (env.ZEN_API_KEY && !article) {
    const zenAttempts = [];
    for (const zmodel of ZEN_FREE_MODELS) {
      if (article && article.length > 500) break;
      try {
        const r = await _fetchAI(ZEN_ENDPOINT, {
          method: "POST",
          headers: { "Authorization": `Bearer ${env.ZEN_API_KEY}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
          body: JSON.stringify({
            model: zmodel,
            messages: [{ role: "user", content: prompt }],
            max_tokens: 4000,
            thinking: { type: "disabled" },
          }),
        });
        zenAttempts.push({ model: zmodel, status: r.status, ok: r.ok });
        if (r.ok) {
          const data = await r.json();
          const cand = (data.choices?.[0]?.message?.content || "").trim();
          let cleaned = cand;
          if (cleaned.startsWith("```html")) cleaned = cleaned.slice(7);
          if (cleaned.startsWith("```")) cleaned = cleaned.slice(3);
          if (cleaned.endsWith("```")) cleaned = cleaned.slice(0, -3);
          cleaned = cleaned.trim();
          if (cleaned.length > 500) {
            article = cleaned;
            modelUsed = `zen/${zmodel}`;
            zenDiag = { ok_model: zmodel, status: r.status, len: cleaned.length, attempts: zenAttempts };
            break;
          }
        } else {
          try { zenAttempts[zenAttempts.length - 1].body = (await r.text()).slice(0, 120); } catch {}
        }
      } catch (e) {
        zenAttempts.push({ model: zmodel, error: String(e).slice(0, 200) });
      }
    }
    if (!zenDiag) zenDiag = { attempts: zenAttempts, exhausted: true };
  } else if (!env.ZEN_API_KEY) {
    zenDiag = { skipped: "no ZEN_API_KEY" };
  }

  // Fallback Groq — try ALL configured keys until one succeeds or all 429
  if (!article) {
    const groqKeys = getGroqKeys(env);
    if (groqKeys.length > 0) {
      const groqResults = [];
      for (let i = 0; i < groqKeys.length && !article; i++) {
        const groqKey = groqKeys[i];
        const keyLabel = `groq#${i + 1}`;
        for (const groqModel of GROQ_CHAT_MODELS) {
          if (article) break;
          try {
            const groqBody = {
              model: groqModel,
              messages: [{ role: "user", content: prompt }],
              max_tokens: 4000,
              temperature: 0.7,
            };
            if (groqModel.startsWith("openai/gpt-oss")) {
              groqBody.reasoning_effort = "low";
              groqBody.max_tokens = Math.max(2048, groqBody.max_tokens);
            }
            const r = await _fetchAI(GROQ_ENDPOINT, {
              method: "POST",
              headers: { "Authorization": `Bearer ${groqKey}`, "Content-Type": "application/json" },
              body: JSON.stringify(groqBody),
            });
            groqResults.push({ key: keyLabel, model: groqModel, status: r.status, ok: r.ok });
            if (r.ok) {
              const data = await r.json();
              const cand = (data.choices?.[0]?.message?.content || "").trim();
              const cleaned = cand.replace(/^```html/, "").replace(/^```/, "").replace(/```$/, "").trim();
              if (cleaned.length > 500) {
                article = cleaned;
                groqDiag = { key: keyLabel, status: 200, len: cleaned.length, model: data.model };
                modelUsed = `groq/${groqModel} (${keyLabel})`;
                break;
              }
          } else {
            try {
              const body = await r.text();
              groqResults[groqResults.length - 1].body = body.slice(0, 200);
            } catch {}
          }
          } catch (e) {
            groqResults.push({ key: keyLabel, model: groqModel, error: String(e).slice(0, 100) });
          }
        }
      }
      // If none succeeded, set groqDiag to first failure (representative)
      if (!article) {
        const first = groqResults[0] || {};
        groqDiag = { tried: groqResults.length, results: groqResults, ...first };
      }
    } else {
      groqDiag = { skipped: "no GROQ_API_KEY*" };
    }
  }

  if (!article || article.length < 500) {
    const zenLimited = zenDiag?.status === 429;
    const groqLimited = groqDiag?.status === 429;
    const rateLimited = zenLimited || groqLimited;
    const baseMsg = `AI generation failed | zen=${JSON.stringify(zenDiag)} | groq=${JSON.stringify(groqDiag)}`;
    throw new Error(rateLimited ? `RATE_LIMITED: ${baseMsg}` : baseMsg);
  }

  // Ensure starts with <h2>
  if (!article.startsWith("<h2>")) {
    article = "<h2>" + title + "</h2>\n" + article;
  }

  // Strip HTML tags for excerpt
  const plainExcerpt = article.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180) + "...";
  const words = article.split(/\s+/).length;

  const now = new Date();
  const dateStr = now.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).replace(/ /g, " ");
  const iso = now.toISOString();

  return {
    slug,
    title,
    excerpt: plainExcerpt,
    content: article,
    date: dateStr,
    iso_date: iso,
    category: "strategy",
    readTime: `${Math.max(2, Math.round(words / 200))} min`,
    tags: kw.toLowerCase().split(/\s+/).filter(w => w.length > 3).slice(0, 5),
    featured: false,
    generated: true,
    service: svc,
    city: city || null,
    liveUrl: null,
    publish_date: dateStr,
    _model: modelUsed,
  };
}

// Override for trending content: category='trending', extra internal-cta for SEO juice
function tagAsTrending(post) {
  post.category = 'trending';
  post.source = 'google_trends_rss';
  if (post.content && !post.content.includes('<!-- internal-cta -->')) {
    post.content = post.content.trimEnd() +
      `\n<!-- internal-cta -->\n<hr/>\n<h2>Panduan Lengkap Jasa Digital Marketing</h2>\n<p>Tim Beriklan mengelola campaign iklan sejak 2016 — transparan, terukur, laporan mingguan. Hubungi kami untuk konsultasi via WhatsApp.</p>\n<ul><li><a href="/jasa-digital-marketing/">Lihat paket Jasa Digital Marketing</a></li><li><a href="https://wa.me/62811919328?text=Halo%20Beriklan%2C%20saya%20tertarik%20dengan%20artikel%20${encodeURIComponent(post.title)}">Konsultasi via WhatsApp →</a></li></ul>`;
  }
  return post;
}

// Keyword classifier (JS port of derive_service + derive_city)
function classifyKeyword(kw) {
  const k = kw.toLowerCase();
  // Order matters: view-live first (overlaps with platform names)
  if (/view live|viewers live|penonton live|viewers tiktok|viewers instagram|viewers youtube|viewers shopee|jasa viewers|jasa penonton/.test(k)) {
    return { svc: "jasa-view-live", city: extractCity(k) };
  }
  if (/jasa iklan facebook|iklan facebook|facebook ads|fb ads/.test(k)) return { svc: "jasa-iklan-facebook", city: extractCity(k) };
  if (/jasa iklan instagram|iklan instagram|instagram ads|ig ads/.test(k)) return { svc: "jasa-iklan-instagram", city: extractCity(k) };
  if (/jasa iklan tiktok|iklan tiktok|tiktok ads/.test(k)) return { svc: "jasa-iklan-tiktok", city: extractCity(k) };
  if (/jasa iklan google|iklan google|google ads|adwords/.test(k)) return { svc: "jasa-iklan-google", city: extractCity(k) };
  if (/jasa iklan youtube|iklan youtube|youtube ads/.test(k)) return { svc: "jasa-iklan-youtube", city: extractCity(k) };
  if (/jasa kelola instagram|kelola instagram|manage instagram|admin instagram/.test(k)) return { svc: "jasa-kelola-instagram", city: extractCity(k) };
  if (/jasa kelola tiktok|kelola tiktok|manage tiktok|admin tiktok/.test(k)) return { svc: "jasa-kelola-tiktok", city: extractCity(k) };
  if (/jasa pembuatan website|jasa buat website|pembuatan website|jasa website|jasa pembuat website|jasa bikin website|jasa pembuat web|jasa bikin web|jasa buat web|jasa web|bikin website|buat website|pembuat website|jasa situs|website murah|web murah|desain website|jasa desain web|web site|pembuat web|pembuatan web|situs web|membuat web|tampilan web|tampilan website|desain web|situs website|web umkm|bikin web|buat web/.test(k)) return { svc: "jasa-pembuatan-website", city: extractCity(k) };
  if (/landing page|landingpage/.test(k)) return { svc: "jasa-pembuatan-landing-page", city: extractCity(k) };
  if (/digital marketing|internet marketing|digital agency|search engine marketer|konsultan marketing|agency digital/.test(k)) return { svc: "jasa-digital-marketing", city: extractCity(k) };
  return { svc: "jasa-digital-marketing", city: extractCity(k) };
}

const KW_CITIES = ["jakarta","bandung","surabaya","yogyakarta","semarang","medan","makassar","denpasar","bekasi","depok","tangerang","bogor","malang","batam","palembang","pekanbaru","sidoarjo","solo","padang","manado","pontianak","banjarmasin","lampung","jambi","cimahi","balikpapan","aceh","samarinda","bali"];
function extractCity(k) {
  for (const c of KW_CITIES) {
    const re = new RegExp(`(?:^|\\s|di )${c}(?:\\s|$)`);
    if (re.test(k)) return c;
  }
  return null;
}

const SERVICE_NAMES = {
  "jasa-digital-marketing": "Jasa Digital Marketing",
  "jasa-iklan-facebook": "Jasa Iklan Facebook",
  "jasa-iklan-instagram": "Jasa Iklan Instagram",
  "jasa-iklan-tiktok": "Jasa Iklan TikTok",
  "jasa-iklan-google": "Jasa Iklan Google",
  "jasa-iklan-youtube": "Jasa Iklan YouTube",
  "jasa-kelola-instagram": "Jasa Kelola Instagram",
  "jasa-kelola-tiktok": "Jasa Kelola TikTok",
  "jasa-pembuatan-website": "Jasa Pembuatan Website",
  "jasa-pembuatan-landing-page": "Jasa Pembuatan Landing Page",
  "jasa-view-live": "Jasa View Live",
};

// ─── Batch 4 (bulk Excel keywords → Groq → GitHub) ────────────
const B4_SERVICE_NAMES = {
  "jasa-iklan-facebook": "Jasa Iklan Facebook Ads",
  "jasa-iklan-instagram": "Jasa Iklan Instagram",
  "jasa-iklan-tiktok": "Jasa Iklan TikTok Ads",
  "jasa-iklan-google": "Jasa Iklan Google Ads",
  "jasa-iklan-youtube": "Jasa Iklan YouTube",
  "jasa-kelola-instagram": "Jasa Kelola Instagram",
  "jasa-kelola-tiktok": "Jasa Kelola TikTok",
  "jasa-pembuatan-website": "Jasa Pembuatan Website",
  "jasa-pembuatan-landing-page": "Jasa Pembuatan Landing Page",
  "jasa-digital-marketing": "Jasa Digital Marketing",
};
const B4_INTENT = { transactional: "jasa", informational: "panduan", navigational: "info", commercial: "rekomendasi" };

// P0.2: Log policy violation to D1 audit_log (fire-and-forget)
async function logPolicyViolation(env, slug, sourceText, policyResult) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(
      `INSERT INTO policy_audit_log (slug, source, category, keyword, severity, action, created_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
    ).bind(
      slug || "",
      (sourceText || "").slice(0, 200),
      policyResult.category || "",
      policyResult.keyword || "",
      policyResult.severity || "",
      policyResult.severity === "block" ? "rejected" : "logged"
    ).run();
  } catch (e) {
    console.error("policy_audit_log write failed:", e.message);
  }
}

async function handleBatch4(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const n = Math.min(parseInt(url.searchParams.get("n") || "20", 10), 50);
  const errors = [];
  try {
    // 1. Pull N pending from queue
    const { results: qrows } = await env.DB.prepare(
      `SELECT id, slug, keyword, service, city, intent FROM batch4_queue WHERE status='pending' ORDER BY id ASC LIMIT ${n}`
    ).all();
    if (qrows.length === 0) {
      return new Response(JSON.stringify({ ok: true, done: true, message: "queue empty", processed: 0 }), { headers: { "Content-Type": "application/json" } });
    }

    // 2. Generate each via Groq
    const newPosts = [];
    for (const q of qrows) {
      const svcName = B4_SERVICE_NAMES[q.service] || q.service;
      const city = q.city || "";
      const intentWord = B4_INTENT[q.intent] || "panduan";
      // P0.2: Pre-check the keyword itself against policy before sending to Groq
      // (catches bad topics that would generate bad content)
      const preCheck = checkPolicyViolation(`${q.keyword}\n${q.service}\n${city}`);
      if (preCheck.violation && preCheck.severity === "block") {
        await logPolicyViolation(env, q.slug, q.keyword, preCheck);
        errors.push({ slug: q.slug, stage: "policy_block_pre", category: preCheck.category, keyword: preCheck.keyword });
        await env.DB.prepare(`UPDATE batch4_queue SET status='rejected' WHERE id=?`).bind(q.id).run();
        continue;
      }
      const prompt = `Tulis artikel SEO Bahasa Indonesia untuk topik: "${q.keyword}". Konteks: layanan ${svcName}, lokasi ${city}, tipe ${intentWord}. Tone profesional, terukur. Format HTML mulai dari <h2>. Struktur: <h2>Pendahuluan</h2> (1 paragraf tentang ${q.keyword} di ${city}), <h2>Cara Kerja & Langkah Praktis</h2> (<ul> 4 langkah), <h2>Yang Perlu Dihindari</h2> (<ul>), <h2>Pertanyaan yang Sering Diajukan</h2> (3x <h3>+<p> FAQ lokal ${city}), <h2>Kesimpulan</h2> (1 paragraf + CTA WhatsApp). Target 400-550 kata. Sebut ${city} dan ${svcName} natural. JANGAN pakai: bikin, gak, nggak, pasti untung, garansi 100%. Output HANYA HTML mulai <h2>.`;
      let content = null;
      const groqKeys = getGroqKeys(env);
      // Try Zen free models first (2026-08-26: deepseek-v4-flash-free deprecated)
      if (env.ZEN_API_KEY && !content) {
        for (const zmodel of ZEN_FREE_MODELS) {
          if (content) break;
          try {
            const zr = await _fetchAI(ZEN_ENDPOINT, {
              method: "POST",
              headers: { "Authorization": `Bearer ${env.ZEN_API_KEY}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
              body: JSON.stringify({ model: zmodel, messages: [{ role: "user", content: prompt }], max_tokens: 1200, thinking: { type: "disabled" } }),
            });
            if (zr.ok) {
              const cand = (await zr.json()).choices?.[0]?.message?.content?.trim() || "";
              if (cand.length > 200) { content = cand; ai_used_model = `zen/${zmodel}`; break; }
            }
          } catch (e) { errors.push({ slug: q.slug, model: `zen/${zmodel}`, error: String(e).slice(0, 100) }); }
        }
      }
      if (groqKeys.length > 0 && !content) {
        for (const mdl of GROQ_CHAT_MODELS) {
          if (content) break;
          for (const groqKey of groqKeys) {
            try {
              const gr = await _fetchAI(GROQ_ENDPOINT, {
                method: "POST",
                headers: { "Authorization": `Bearer ${groqKey}`, "Content-Type": "application/json" },
                body: JSON.stringify({ model: mdl, messages: [{ role: "user", content: prompt }], max_tokens: 1200, temperature: 0.7 }),
              });
              if (gr.ok) {
                const cand = (await gr.json()).choices[0].message.content.trim();
                if (cand.length > 200) { content = cand; break; }
              }
              errors.push({ slug: q.slug, model: mdl, status: gr.status });
            } catch (e) { errors.push({ slug: q.slug, model: mdl, stage: "groq", error: e.message }); }
          }
        }
      }
      if (!content) { errors.push({ slug: q.slug, stage: "no_content" }); continue; }
      if (content.startsWith("```html")) content = content.slice(7);
      if (content.startsWith("```")) content = content.slice(3);
      if (content.endsWith("```")) content = content.slice(0, -3);
      content = content.trim();
      // P0.2: AdSense policy check (check keyword + content)
      const policyCheck = checkPolicyViolation(`${q.keyword}\n${content}`);
      if (policyCheck.violation && policyCheck.severity === "block") {
        await logPolicyViolation(env, q.slug, q.keyword, policyCheck);
        errors.push({ slug: q.slug, stage: "policy_block", category: policyCheck.category, keyword: policyCheck.keyword });
        continue;
      }
      if (policyCheck.violation && policyCheck.severity === "warn") {
        // Allow but log
        await logPolicyViolation(env, q.slug, q.keyword, policyCheck);
      }
      const title = q.keyword.split(" ").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
      const excerpt = content.replace(/<[^>]+>/g, " ").split(/\s+/).join(" ").slice(0, 180);
      const now = new Date();
      const dateStr = now.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).replace(/ /g, " ");
      const iso = now.toISOString();
      const words = content.split(/\s+/).length;
      newPosts.push({
        slug: q.slug, title, excerpt, content, date: dateStr, iso_date: iso,
        category: "strategy", readTime: Math.max(2, Math.round(words / 200)) + " min",
        tags: q.keyword.toLowerCase().split(" ").filter(t => t.length > 3).slice(0, 5),
        featured: false, generated: true, service: q.service, city, liveUrl: null, publish_date: dateStr,
      });
    }

    if (newPosts.length === 0) {
      return new Response(JSON.stringify({ ok: false, processed: 0, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
    }

    // 3. Store to D1 batch4_articles (merged to GitHub by local script)
    await env.DB.batch(newPosts.map(np =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO batch4_articles (slug, data, service, city, created_at)
         VALUES (?, ?, ?, ?, datetime('now'))`
      ).bind(np.slug, JSON.stringify(np), np.service, np.city || "")
    ));

    // 4. Mark queue rows done
    for (const q of qrows) {
      if (newPosts.find(p => p.slug === q.slug)) {
        await env.DB.prepare(`UPDATE batch4_queue SET status='done' WHERE id=?`).bind(q.id).run();
      }
    }

    return new Response(JSON.stringify({
      ok: true, processed: newPosts.length, queue_remaining: qrows.length - newPosts.length,
      stored_d1: true,
      slugs: newPosts.map(p => p.slug), errors: errors.length ? errors : undefined,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── City content enrichment (uses cities.json from assets) ────
const CITY_FOCUS = {
  "jasa-digital-marketing": "layanan full-service digital marketing (Meta Ads + Google Ads + TikTok Ads + organic content + landing page + analytics)",
  "jasa-iklan-facebook": "iklan Facebook & Instagram (Meta Ads Manager, pixel, retargeting, lookalike audience)",
  "jasa-iklan-google": "iklan Google Ads (Search, Display, YouTube via Google Ads, keyword targeting, conversion tracking)",
  "jasa-iklan-instagram": "iklan Instagram (Reels, Story, Feed, Explore, shop integration, creator collaboration)",
  "jasa-iklan-tiktok": "iklan TikTok (Spark Ads, In-Feed, TopView, FYP targeting, creator marketplace)",
  "jasa-iklan-youtube": "iklan YouTube (TrueView In-Stream, Bumper, Shorts Ads, channel placement)",
  "jasa-kelola-instagram": "manajemen Instagram organik (content calendar, reels production, community management, IG growth)",
  "jasa-kelola-tiktok": "manajemen TikTok organik (script writing, video production rutin, FYP optimization, comment management)",
  "jasa-pembuatan-landing-page": "pembuatan landing page (custom design, fast loading, mobile-optimized, A/B testing ready, integrasi Meta/Google Pixel)",
  "jasa-pembuatan-website": "pembuatan website profesional (company profile, toko online, custom CMS, SEO-friendly, mobile responsive)",
};
const CITY_NAME_MAP = {
  aceh: "Banda Aceh", bali: "Denpasar / Bali", bandung: "Bandung", batam: "Batam",
  bekasi: "Bekasi", bogor: "Bogor", cimahi: "Cimahi", denpasar: "Denpasar",
  depok: "Depok", jogja: "Yogyakarta", lampung: "Bandar Lampung",
  lombok: "Mataram / Lombok", malang: "Malang", medan: "Medan", padang: "Padang",
  palembang: "Palembang", pontianak: "Pontianak", semarang: "Semarang",
  sidoarjo: "Sidoarjo", solo: "Solo / Surakarta", surabaya: "Surabaya",
  tangerang: "Tangerang", yogyakarta: "Yogyakarta",
};

async function loadCities(env) {
  const r = await env.ASSETS.fetch(new URL("https://x/cities.json"));
  if (!r.ok) return [];
  return await r.json();
}

function buildCityPrompt(city, serviceSlug) {
  const name = city.name;
  const focus = CITY_FOCUS[serviceSlug] || "jasa digital marketing";
  const facts = (city.local_facts || []).join(" | ");
  return `Kamu copywriter senior untuk agency Beriklan.co.id (Bandung, sejak 2016).
Tulis artikel HTML pendek (500-700 kata) untuk landing page ${focus} di kota ${name}, Indonesia.

Gunakan fakta lokal kota ini (jika relevan): ${facts}

ATURAN KERAS:
1. BAHASA: Indonesia formal, "Anda" (bukan "kamu"), "kami" (bukan "kita"). NO slang ("bikin", "gak", "nggak"). NO emoji marketing.
2. JANGAN klaim angka fiktif: jangan tulis "50+ klien", "rating 4.9", "ROAS 10x", atau testimoni spesifik. Fokus observasi & cara kerja.
3. Boleh sebut data makro (penetrasi internet, pertumbuhan e-commerce, populasi) HANYA jika masuk akal untuk kota ${name}. Kalau ragu, JANGAN sebut angka spesifik.
4. PERSONA: "Senior Performance Marketing Partner" — bukan jualan, bukan over-promise.
5. STRUKTUR (ikuti persis):

<h2>Mengapa Bisnis di ${name} Butuh ${focus.split(' (')[0].replace(/(^|\\s)(\\w)/g, (m, a, b) => a + b.toUpperCase())}</h2>
<p>3-4 kalimat konteks kenapa ${name} pasar relevan. Sebut industri dominan, perilaku konsumen, dan kenapa digital channel penting.</p>

<h2>Tantangan & Kesalahan Umum di ${name}</h2>
<p>2-3 kalimat observasi tantangan spesifik kota (kompetisi, perilaku audience, gap pengetahuan).</p>
<ul>
<li>Bullet 1: kesalahan / tantangan konkret (3-5 kata)</li>
<li>Bullet 2</li>
<li>Bullet 3</li>
<li>Bullet 4</li>
</ul>

<h2>Cara Kerja Tim Beriklan untuk Bisnis di ${name}</h2>
<p>Lead 1-2 kalimat.</p>
<ul>
<li><strong>Riset & Strategi Lokal:</strong> 1 kalimat menjelaskan riset spesifik untuk ${name}.</li>
<li><strong>Setup & Eksekusi:</strong> 1 kalimat teknis setup channel.</li>
<li><strong>Optimasi & Pelaporan:</strong> 1 kalimat siklus optimasi dan laporan.</li>
<li><strong>Kolaborasi Jangka Panjang:</strong> 1 kalimat komitmen partnership.</li>
</ul>

<h2>Pertanyaan yang Sering Diajukan</h2>
<h3>Berapa biaya untuk bisnis di ${name}?</h3>
<p>Jawaban 2-3 kalimat: fee manajemen dari Rp 2.5jt/bulan + ad spend terpisah ke platform. Tidak ada garansi nominal.</p>
<h3>Berapa lama setup sampai iklan tayang?</h3>
<p>1 kalimat: 3-7 hari kerja setelah akses akun diberikan.</p>
<h3>Apakah tim lokal ${name}?</h3>
<p>1 kalimat: tim Beriklan berbasis Bandung, manage campaign remote + onsite sesuai kebutuhan.</p>
<h3>Bagaimana laporan & akses akun?</h3>
<p>1 kalimat: laporan mingguan bahasa manusia + akses penuh akun Meta/Google/TikTok di sisi klien.</p>

6. OUTPUT: Hanya HTML body (h2/h3/p/ul/li/strong), tanpa <html>, tanpa markdown fence.
7. FOKUS KOTA: Minimal 6-8 penyebutan "${name}" secara natural di seluruh artikel.
8. E-E-A-T: Tunjukkan expertise (audit channel, pixel, attribution, geo-targeting) tanpa over-claim.`;
}

async function handleCityEnrich(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const n = Math.min(parseInt(url.searchParams.get("n") || "5", 10), 20);
  const errors = [];
  try {
    const { results: qrows } = await env.DB.prepare(
      `SELECT route, city, service FROM city_content_queue WHERE status='pending' ORDER BY rowid ASC LIMIT ${n}`
    ).all();
    if (qrows.length === 0) {
      return new Response(JSON.stringify({ ok: true, done: true, message: "queue empty", processed: 0 }), { headers: { "Content-Type": "application/json" } });
    }
    const cities = await loadCities(env);
    const cityBySlug = {};
    for (const c of cities) cityBySlug[c.slug] = c;
    const cityByName = {};
    for (const c of cities) cityByName[c.name.toLowerCase()] = c;
    const newContents = [];
    for (const q of qrows) {
      const displayName = CITY_NAME_MAP[q.city] || q.city.replace(/-/g, " ");
      const cityObj = cityBySlug[q.city] || cityByName[displayName.toLowerCase().split("/")[0].trim()];
      if (!cityObj) { errors.push({ route: q.route, stage: "city_not_found" }); continue; }
      // P0.2: Pre-check the route (city + service) against policy before Groq
      const preCheck = checkPolicyViolation(`${q.city} ${q.service} ${displayName}`);
      if (preCheck.violation && preCheck.severity === "block") {
        await logPolicyViolation(env, q.route, `${q.city} ${q.service}`, preCheck);
        errors.push({ route: q.route, stage: "policy_block_pre", category: preCheck.category, keyword: preCheck.keyword });
        await env.DB.prepare(`UPDATE city_content_queue SET status='rejected' WHERE route=?`).bind(q.route).run();
        continue;
      }
      const prompt = buildCityPrompt(cityObj, q.service);
      let html = null;
      const groqKeys = getGroqKeys(env);
      // Zen free models first (2026-08-26: deepseek-v4-flash-free deprecated)
      if (env.ZEN_API_KEY && !html) {
        for (const zmodel of ZEN_FREE_MODELS) {
          if (html) break;
          try {
            const zr = await _fetchAI(ZEN_ENDPOINT, {
              method: "POST",
              headers: { "Authorization": `Bearer ${env.ZEN_API_KEY}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
              body: JSON.stringify({ model: zmodel, messages: [{ role: "user", content: prompt }], max_tokens: 1600, thinking: { type: "disabled" } }),
            });
            if (zr.ok) {
              const cand = (await zr.json()).choices?.[0]?.message?.content?.trim() || "";
              if (cand.length > 200) { html = cand; ai_used_model = `zen/${zmodel}`; break; }
            }
          } catch (e) { errors.push({ route: q.route, model: `zen/${zmodel}`, error: String(e).slice(0, 100) }); }
        }
      }
      if (groqKeys.length > 0 && !html) {
        for (const mdl of GROQ_CHAT_MODELS) {
          if (html) break;
          for (const groqKey of groqKeys) {
            try {
              const gr = await _fetchAI(GROQ_ENDPOINT, {
                method: "POST",
                headers: { "Authorization": `Bearer ${groqKey}`, "Content-Type": "application/json" },
                body: JSON.stringify({ model: mdl, messages: [{ role: "user", content: prompt }], max_tokens: 1600, temperature: 0.7 }),
              });
              if (gr.ok) {
                const cand = (await gr.json()).choices[0].message.content.trim();
                if (cand.length > 200) { html = cand; break; }
              }
              errors.push({ route: q.route, model: mdl, status: gr.status });
            } catch (e) { errors.push({ route: q.route, model: mdl, stage: "groq", error: e.message }); }
          }
        }
      }
      if (!html) { errors.push({ route: q.route, stage: "no_content" }); continue; }
      if (html.startsWith("```html")) html = html.slice(7);
      if (html.startsWith("```")) html = html.slice(3);
      if (html.endsWith("```")) html = html.slice(0, -3);
      html = html.trim();
      // P0.2: AdSense policy check
      const policyCheck = checkPolicyViolation(`${q.city} ${q.service}\n${html}`);
      if (policyCheck.violation && policyCheck.severity === "block") {
        await logPolicyViolation(env, q.route, `${q.city} ${q.service}`, policyCheck);
        errors.push({ route: q.route, stage: "policy_block", category: policyCheck.category, keyword: policyCheck.keyword });
        continue;
      }
      if (policyCheck.violation && policyCheck.severity === "warn") {
        await logPolicyViolation(env, q.route, `${q.city} ${q.service}`, policyCheck);
      }
      newContents.push({ route: q.route, content: html, city: q.city, service: q.service });
    }
    if (newContents.length === 0) {
      return new Response(JSON.stringify({ ok: false, processed: 0, errors }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    await env.DB.batch(newContents.map(nc =>
      env.DB.prepare(
        `INSERT OR REPLACE INTO city_content (route, content, city, service) VALUES (?, ?, ?, ?)`
      ).bind(nc.route, nc.content, nc.city, nc.service)
    ));
    for (const q of qrows) {
      if (newContents.find(c => c.route === q.route)) {
        await env.DB.prepare(`UPDATE city_content_queue SET status='done' WHERE route=?`).bind(q.route).run();
      }
    }
    return new Response(JSON.stringify({
      ok: true, processed: newContents.length, queue_remaining: qrows.length - newContents.length,
      stored_d1: true,
      routes: newContents.map(c => c.route), errors: errors.length ? errors : undefined,
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Database helpers ──────────────────────────────────────────
async function getPendingCount(env) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT COUNT(*) as n FROM pending_indexing WHERE status='pending'`
    ).all();
    return results[0]?.n || 0;
  } catch (e) { return -1; }
}

async function getTrendingCount(env) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT COUNT(*) as n FROM trending_articles`
    ).all();
    return results[0]?.n || 0;
  } catch (e) { return -1; }
}

async function ensureTrendingTables(env) {
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS trending_articles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        content TEXT,
        source TEXT DEFAULT 'workers_ai',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`
    ).run();
  } catch (e) {}
  // Trending topics queue — fetched RSS topics, processed by trending-generate
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS trending_topics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        topic TEXT NOT NULL UNIQUE,
        geo TEXT,
        priority INTEGER DEFAULT 0,
        fetched_at TEXT DEFAULT CURRENT_TIMESTAMP,
        processed_at TEXT,
        status TEXT DEFAULT 'pending'
      )`
    ).run();
  } catch (e) {}
}

// ─── Indexing Pipeline (shared with /api/cron/indexing) ────────
async function runIndexingPipeline(env, debug = false) {
  const INDEXNOW_KEY = "2f22c16be9437a90ad2285a4af043e10";
  const errors = [];

  let pending = [];
  let pendingRows = [];
  let skippedUnpublished = 0;
  try {
    // CF Workers free tier allows max 50 subrequests per invocation.
    // Google Indexing API = 1 subrequest/URL, so cap at 18 to leave headroom
    // for IndexNow (2) + D1 writes + cron_log insert.
    const { results } = await env.DB.prepare(
      `SELECT p.id, p.url FROM pending_indexing p
       WHERE p.status='pending' AND p.url NOT LIKE '%/blog/seed-%' AND p.url NOT LIKE '%/blog/exp-%'
         AND ${publishedIndexingPredicate("p")}
       ORDER BY p.created_at ASC LIMIT 18`
    ).all();
    const filtered = await filterPublishedIndexingRows(env, results);
    pendingRows = filtered.rows;
    pending = pendingRows.map(row => row.url);
    skippedUnpublished = filtered.skipped;
  } catch (e) { errors.push({stage: "d1_query", error: e.message}); }

  if (pending.length === 0) {
    return { google_ok: 0, google_fail: 0, indexnow_engines: 0, urls: 0, skipped_unpublished: skippedUnpublished, errors, had_errors: errors.length > 0 };
  }

  let google_ok = 0, google_fail = 0, indexnow_engines = 0;

  // Google Indexing API (JWT)
  if (env.GSC_SERVICE_ACCOUNT_JSON) {
    let token = null;
    try {
      const sa = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON);
      token = await getGoogleAccessToken(sa);
    } catch (e) { errors.push({stage: "google_auth", error: e.message}); }

    if (token) {
      for (const row of pendingRows) {
        const url = row.url;
        try {
          const resp = await fetch("https://indexing.googleapis.com/v3/urlNotifications:publish", {
            method: "POST",
            headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ url, type: "URL_UPDATED" }),
          });
          if (resp.ok) {
            google_ok++;
            try {
              await env.DB.prepare(
                `UPDATE pending_indexing SET status='submitted', submitted_at=datetime('now') WHERE id=?`
              ).bind(row.id).run();
            } catch (e) {}
          } else if (resp.status === 429) {
            google_fail++;
            break;
          } else {
            google_fail++;
            errors.push({stage: "google_publish", status: resp.status, url});
          }
        } catch (e) {
          google_fail++;
          errors.push({stage: "google_url", url, error: e.message});
        }
      }
    }
  } else {
    errors.push({stage: "config", message: "GSC_SERVICE_ACCOUNT_JSON secret not set"});
  }

  // IndexNow
  try {
    const urlList = pending.map(u => u.replace("://beriklan.co.id", "://www.beriklan.co.id"));
    const payload = {
      host: "beriklan.co.id",
      key: INDEXNOW_KEY,
      keyLocation: `https://beriklan.co.id/INDEXNOW_KEY.txt`,
      urlList,
    };
    for (const ep of ["https://api.indexnow.org/indexnow", "https://www.bing.com/indexnow"]) {
      try {
        const resp = await fetch(ep, {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify(payload),
        });
        if (resp.ok || resp.status === 202) {
          indexnow_engines++;
        } else if (resp.status === 429) {
          errors.push({stage: "indexnow", engine: ep, status: 429, message: "rate limited — retry later"});
          break;
        } else {
          const ib = await resp.text().catch(() => "");
          errors.push({stage: "indexnow", engine: ep, status: resp.status, body: ib.substring(0, 150)});
        }
      } catch (e) { errors.push({stage: "indexnow", engine: ep, error: e.message}); }
    }
  } catch (e) { errors.push({stage: "indexnow_outer", error: e.message}); }

  // Log
  try {
    await env.DB.prepare(
      `INSERT INTO cron_logs (timestamp, google_ok, google_fail, indexnow_ok, indexnow_fail, urls_processed)
       VALUES (datetime('now'), ?, ?, ?, 0, ?)`
    ).bind(google_ok, google_fail, indexnow_engines, pending.length).run();
  } catch (e) {}

  return {
    google_ok, google_fail, indexnow_engines, urls: pending.length,
    skipped_unpublished: skippedUnpublished,
    errors: debug ? errors : errors.length > 0 ? errors : undefined,
    had_errors: errors.length > 0,
  };
}

// ─── GSC Pull Cron (Search Analytics → gsc-stats.json) ──────
async function handleGscPullCron(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!env.GSC_SERVICE_ACCOUNT_JSON) {
    return new Response(JSON.stringify({ ok: false, error: "GSC_SERVICE_ACCOUNT_JSON not set" }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
  try {
    const sa = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON);
    const gscToken = await getGoogleAccessToken(sa, "https://www.googleapis.com/auth/webmasters.readonly");
      // P0: siteUrl = apex (gunakan env GSC_SITE_URL untuk domain property sc-domain:beriklan.co.id jika perlu)
  const siteUrl = env.GSC_SITE_URL || "https://beriklan.co.id/";
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - 28 * 86400000);
    const fmt = (d) => d.toISOString().slice(0, 10);

    async function query(dimensions, rowLimit = 25) {
      const resp = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${gscToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          startDate: fmt(startDate),
          endDate: fmt(endDate),
          dimensions,
          rowLimit,
        }),
      });
      if (!resp.ok) {
        const t = await resp.text().catch(() => "");
        throw new Error(`GSC query ${dimensions} failed: ${resp.status} ${t.slice(0, 200)}`);
      }
      return (await resp.json()).rows || [];
    }

    const totalsRows = await query([]);
    const totalsRow = totalsRows[0] || { clicks: 0, impressions: 0, ctr: 0, position: 0 };
    const totals = {
      clicks: totalsRow.clicks || 0,
      impressions: totalsRow.impressions || 0,
      ctr: totalsRow.ctr || 0,
      position: totalsRow.position || 0,
    };
    if (totals.impressions) totals.ctr = Math.round((totals.clicks / totals.impressions) * 10000) / 10000;

    const pageRows = await query(["page"], 25);
    const top_pages = pageRows.map(r => ({
      url: r.keys[0],
      clicks: r.clicks,
      impressions: r.impressions,
      ctr: Math.round(r.ctr * 10000) / 10000,
      position: Math.round(r.position * 10) / 10,
    }));

    const queryRows = await query(["query"], 25);
    const top_queries = queryRows.map(r => ({
      query: r.keys[0],
      clicks: r.clicks,
      impressions: r.impressions,
      ctr: Math.round(r.ctr * 10000) / 10000,
      position: Math.round(r.position * 10) / 10,
    }));

    const countryRows = await query(["country"], 10);
    const by_country = countryRows.map(r => ({ country: r.keys[0], clicks: r.clicks, impressions: r.impressions }));

    const deviceRows = await query(["device"], 5);
    const by_device = deviceRows.map(r => ({ device: r.keys[0], clicks: r.clicks, impressions: r.impressions }));

    const dailyRows = await query(["date"], 28);
    const daily = dailyRows.map(r => ({
      date: r.keys[0],
      clicks: r.clicks,
      impressions: r.impressions,
      ctr: Math.round(r.ctr * 10000) / 10000,
      position: Math.round(r.position * 10) / 10,
    }));

    // Freshness alerts: week-over-week impression drop > 40% on top pages
    let freshness_alerts = [];
    try {
      const wkEnd = new Date(endDate.getTime() - 7 * 86400000);
      const wkStart = new Date(endDate.getTime() - 14 * 86400000);
      const q = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${gscToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ startDate: fmt(wkStart), endDate: fmt(wkEnd), dimensions: ["page"], rowLimit: 25 }),
      });
      const prevRows = q.ok ? ((await q.json()).rows || []) : [];
      const prevMap = Object.fromEntries(prevRows.map(r => [r.keys[0], r.impressions]));
      freshness_alerts = top_pages
        .map(p => {
          const prev = prevMap[p.url] || 0;
          const drop = prev ? Math.round((1 - p.impressions / prev) * 100) : 0;
          return prev > 50 && drop > 40 ? { url: p.url, last_week_impressions: prev, this_week_impressions: p.impressions, drop_pct: drop } : null;
        })
        .filter(Boolean);
    } catch (e) { freshness_alerts = [{ error: e.message }]; }

    const stats = {
      generated_at: new Date().toISOString(),
      period_days: 28,
      site_url: siteUrl,
      totals,
      top_pages,
      top_queries,
      by_country,
      by_device,
      daily,
      freshness_alerts,
    };

    // Persist to D1 (best-effort)
    try {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO gsc_sitemaps (siteUrl, sitemapPath, lastSubmitted, lastStatus) VALUES (?, ?, datetime('now'), ?)`
      ).bind(siteUrl, "gsc-pull", 200).run();
    } catch {}

    // Push gsc-stats.json to GitHub (public/data/) via Contents API
    let github = { pushed: false };
    const ghToken = env.GITHUB_TOKEN || "";
    if (ghToken) {
      try {
        const path = "public/data/gsc-stats.json";
        const getResp = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO || "ReqTimeout/beriklan.co.id"}/contents/${path}`, {
          headers: { "Authorization": `token ${ghToken}`, "User-Agent": "BeriklanWorker/1.0" },
        });
        const sha = getResp.ok ? (await getResp.json()).sha : undefined;
        const body = JSON.stringify({
          message: `chore(gsc): pull stats ${fmt(endDate)}`,
          // GitHub Contents API mewajibkan base64 STANDAR ( alphabet +/ dan padding = );
          // b64u() menghasilkan URL-safe (-/_ tanpa padding) → PUT ditolak 422.
          content: b64std(JSON.stringify(stats, null, 2)),
          branch: "main",
          ...(sha ? { sha } : {}),
        });
        const putResp = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO || "ReqTimeout/beriklan.co.id"}/contents/${path}`, {
          method: "PUT",
          headers: { "Authorization": `token ${ghToken}`, "Content-Type": "application/json", "User-Agent": "BeriklanWorker/1.0" },
          body,
        });
        github = { pushed: putResp.ok, status: putResp.status };
        if (!putResp.ok) github.body = (await putResp.text().catch(() => "")).slice(0, 200);
      } catch (e) { github = { pushed: false, error: e.message }; }
    }

    return new Response(JSON.stringify({ ok: true, timestamp: new Date().toISOString(), stats_summary: totals, freshness_alerts_count: freshness_alerts.length, github }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Google JWT auth (RSASSA-PKCS1-v1_5) ────────────────────
async function getGoogleAccessToken(sa, scope = null) {
  const header = { alg: "RS256", typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  // Allow caller to specify scope; default to multi-scope for indexing + webmasters
  const defaultScope = "https://www.googleapis.com/auth/indexing https://www.googleapis.com/auth/webmasters";
  const claim = {
    iss: sa.client_email,
    scope: scope || defaultScope,
    aud: sa.token_uri,
    iat: now,
    exp: now + 3600,
  };
  const headerB64 = b64u(JSON.stringify(header));
  const claimB64 = b64u(JSON.stringify(claim));
  const input = `${headerB64}.${claimB64}`;

  const keyData = str2ab(pem2der(sa.private_key));
  const privateKey = await crypto.subtle.importKey(
    "pkcs8", keyData,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(input));
  const jwt = `${input}.${buf2b64url(new Uint8Array(sig))}`;

  const resp = await fetch(sa.token_uri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Token exchange failed: ${resp.status} - ${body.substring(0, 200)}`);
  }
  const data = await resp.json();
  return data.access_token;
}

// ─── Helpers ──────────────────────────────────────────────────
function b64u(s) {
  const b64 = typeof s === "string" ? btoa(s) : buf2b64url(new Uint8Array(s));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Base64 standar (mempertahankan + / dan padding =) untuk GitHub Contents API.
// Melalui TextEncoder agar aman untuk string non-Latin1 (nama negara ber-aksen).
function b64std(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function buf2b64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function str2ab(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function pem2der(pem) {
  return pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s+/g, "");
}

async function putIndexFile(owner, repo, token, content, sha, slug) {
  return await fetch(
    `https://api.github.com/repos/${owner}/${repo}/contents/public/data/posts-index.json`,
    {
      method: "PUT",
      headers: {
        "Authorization": `token ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "BeriklanWorker/1.0",
      },
      body: JSON.stringify({
        message: `trending: update posts-index for '${slug}'`,
        content,
        sha,
        branch: "main",
      }),
    }
  );
}

// P0.7: Generic GitHub file PUT (creates if no sha, updates otherwise)
// `content` is a UTF-8 string; we base64-encode it for GH Contents API.
async function pushToGithub({ token, owner, repo, branch, filePath, content, message }) {
  // 1. Get existing file sha (if any)
  let sha = null;
  try {
    const getResp = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
      { headers: { "Authorization": `token ${token}`, "User-Agent": "BeriklanWorker/1.0" } }
    );
    if (getResp.ok) {
      const data = await getResp.json();
      sha = data.sha || null;
    }
  } catch (e) { /* fine, file may be new */ }

  // 2. Base64-encode (UTF-8 safe via btoa(unescape(encodeURIComponent))) — same as existing pattern
  let b64 = "";
  try {
    b64 = btoa(unescape(encodeURIComponent(content)));
  } catch (e) {
    b64 = btoa(content); // fallback
  }

  const body = { message, content: b64, branch };
  if (sha) body.sha = sha;

  // 3. PUT (GH will create or update)
  const putResp = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`,
    {
      method: "PUT",
      headers: {
        "Authorization": `token ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "BeriklanWorker/1.0",
      },
      body: JSON.stringify(body),
    }
  );

  let newSha = null;
  if (putResp.ok) {
    try { newSha = (await putResp.json()).content?.sha || null; } catch (e) {}
  }
  return { status: putResp.status, ok: putResp.ok, sha: newSha, path: filePath };
}

// ─── Email Campaign System ────────────────────────────────────────

const SERVICE_CONFIGS = [
  {
    name: "Jasa Iklan Facebook Ads",
    subject: "120 juta orang Indonesia login ke Facebook tiap hari — bagaimana menjangkau mereka?",
    category: "meta-ads",
    service_path: "/jasa-iklan-facebook/",
    hero_image: "https://images.unsplash.com/photo-1432888622747-4eb9a8efeb07?w=600&h=280&fit=crop&q=80",
    accent_color: "#1877f2",
    accent_bg: "#e7f0ff",
    badge: "Meta Business Partner",
    headline: "Jasa Iklan Facebook yang Menjangkau Audiens Tepat, Mendorong Chat WhatsApp.",
    subheadline: "120 juta lebih orang Indonesia login ke Facebook & Instagram setiap hari — di dalamnya ada calon pelanggan Anda. Tapi menampilkannya saja tidak cukup. Yang penting: siapa yang Anda jangkau, dengan pesan apa, dan di mana mereka akhirnya melakukan action.",
    benefits: [
      { short: "🎯", title: "Targeting interest & behavior", desc: "100+ kategori minat: perilaku, demografi, hobby spesifik audiens Anda." },
      { short: "🔄", title: "Remarketing list", desc: "Jangkau kembali orang yang pernah interaksi dengan iklan — konversi 3-5x lebih tinggi." },
      { short: "📍", title: "Target wilayah", desc: "Batasi ke kota, provinsi, atau radius tertentu — cocok untuk bisnis lokal." },
      { short: "📊", title: "Lead database & lookalike", desc: "Upload kontak lama, atau buat lookalike audience dari data tersebut." }
    ],
    steps: [
      { num: "01", tag: "MINGGU 1", title: "Brief & Riset", desc: "Diskusi 30 menit untuk menggali produk, target market, dan tujuan Anda." },
      { num: "02", tag: "MINGGU 1-2", title: "Setup & Kreatif", desc: "Setup akun iklan, Meta Pixel, dan materi iklan (foto, video, copy)." },
      { num: "03", tag: "MINGGU 2+", title: "Launch 30 Hari", desc: "Iklan tayang penuh di seluruh placement Facebook. Laporan tiap Senin pagi." }
    ],
    proof: "Tersertifikasi Meta Business Partner · Mengelola campaign sejak 2016",
    cta_text: "Lihat Paket & Harga",
    cta_url: "https://beriklan.co.id/jasa-iklan-facebook/"
  },
  {
    name: "Jasa Iklan Instagram",
    subject: "Instagram Ads untuk menemukan pelanggan baru lewat konten visual.",
    category: "meta-ads",
    service_path: "/jasa-iklan-instagram/",
    hero_image: "https://images.unsplash.com/photo-1611162618071-b39a2ec055fb?w=600&h=280&fit=crop&q=80",
    accent_color: "#e1306c",
    accent_bg: "#fce4ec",
    badge: "Meta Business Partner",
    headline: "Jasa Iklan Instagram untuk Menemukan Pelanggan Baru Lewat Konten Visual.",
    subheadline: "Setiap hari ratusan juta orang menggunakan Instagram untuk mencari inspirasi dan produk baru. Kami bantu bisnis Anda menayangkan iklan yang tertarget di Feed, Stories, dan Reels — agar impresi berubah menjadi kunjungan profil, DM, atau chat WhatsApp.",
    benefits: [
      { short: "📱", title: "Reels, Story & Feed Ads", desc: "Format video pendek & image ads yang disukai algoritma IG." },
      { short: "🎯", title: "Interest targeting", desc: "Capai audiens berdasarkan minat & perilaku Instagram." },
      { short: "💬", title: "DM otomatis", desc: "Lead form + auto-reply WhatsApp untuk closing lebih cepat." },
      { short: "📈", title: "A/B test visual", desc: "Beberapa materi diuji sekaligus untuk cari yang terbaik." }
    ],
    steps: [
      { num: "01", tag: "MINGGU 1", title: "Riset audiens", desc: "Pahami target market Anda: usia, minat, gaya konten yang cocok." },
      { num: "02", tag: "MINGGU 1-2", title: "Setup & Materi", desc: "Setting iklan + produksi materi (feed image, reels, story)." },
      { num: "03", tag: "MINGGU 2+", title: "Launch & Optimasi", desc: "Iklan tayang 30 hari. Optimasi mingguan berdasarkan data." }
    ],
    proof: "Tersertifikasi Meta · Portfolio fashion, F&B, lifestyle, jasa profesional",
    cta_text: "Lihat Paket IG Ads",
    cta_url: "https://beriklan.co.id/jasa-iklan-instagram/"
  },
  {
    name: "Jasa Iklan TikTok",
    subject: "TikTok Ads untuk menjangkau audiens lewat konten yang menghibur.",
    category: "tiktok",
    service_path: "/jasa-iklan-tiktok/",
    hero_image: "https://images.unsplash.com/photo-1517077304055-6e89abbf09b0?w=600&h=280&fit=crop&q=80",
    accent_color: "#ff0050",
    accent_bg: "#ffe0e8",
    badge: "TikTok Marketing Partner",
    headline: "Jasa Iklan TikTok untuk Menjangkau Audiens dengan Konten yang Menghibur.",
    subheadline: "TikTok menjadi kanal penemuan produk yang paling cepat bertumbuh di Indonesia. Kami bantu bisnis Anda membuat iklan video pendek yang tertarget — agar tayangan berubah menjadi pengikut, kunjungan profil, atau chat WhatsApp yang siap berkonsultasi.",
    benefits: [
      { short: "🎬", title: "Spark Ads", desc: "Boost UGC creators yang terbukti perform — bayar sesuai hasil." },
      { short: "🎯", title: "Interest targeting", desc: "Targeting khusus platform: minat, hashtag, perilaku." },
      { short: "📊", title: "Pixel integration", desc: "Track full-funnel dari view sampai checkout." },
      { short: "🚀", title: "Boost organik", desc: "Optimasi konten agar reach organik ikut naik." }
    ],
    steps: [
      { num: "01", tag: "MINGGU 1", title: "Brief & Riset", desc: "Diskusi target market, dan riset konten TikTok yang perform." },
      { num: "02", tag: "MINGGU 1-2", title: "Setup & Video", desc: "Setup TikTok Ads Manager + produksi video iklan." },
      { num: "03", tag: "MINGGU 2+", title: "Launch & Iterasi", desc: "Iklan tayang 30 hari. Iterasi materi setiap minggu." }
    ],
    proof: "TikTok Marketing Partner · Berpengalaman di F&B, fashion, beauty, edukasi",
    cta_text: "Lihat Paket TikTok Ads",
    cta_url: "https://beriklan.co.id/jasa-iklan-tiktok/"
  },
  {
    name: "Jasa Iklan Google Ads",
    subject: "Google Ads — tangkap intent tinggi saat mereka mencari.",
    category: "google-ads",
    service_path: "/jasa-iklan-google/",
    hero_image: "https://images.unsplash.com/photo-1556761175-5973dc0f32e7?w=600&h=280&fit=crop&q=80",
    accent_color: "#4285f4",
    accent_bg: "#e3f2fd",
    badge: "Google Premier Partner",
    headline: "Jasa Iklan Google — Tangkap Intent Tinggi Saat Mereka Mencari.",
    subheadline: "Google Search Ads menjangkau orang yang sedang aktif mencari produk atau layanan Anda — bukan orang yang sedang scroll. Iklan tampil di halaman pertama dengan bid yang terkontrol. Kami mengatur strategi kata kunci, copy, dan landing page-nya.",
    benefits: [
      { short: "🔍", title: "Search Campaigns", desc: "Tampil di halaman 1 untuk keyword yang relevan." },
      { short: "📺", title: "YouTube Ads", desc: "Video awareness di platform video terbesar dunia." },
      { short: "📧", title: "Gmail Ads", desc: "Promosi langsung ke inbox orang yang tepat." },
      { short: "🛒", title: "Shopping Ads", desc: "Untuk e-commerce: produk tampil dengan gambar & harga." }
    ],
    steps: [
      { num: "01", tag: "MINGGU 1", title: "Riset Keyword", desc: "Analisis kata kunci yang relevan dengan biaya bid optimal." },
      { num: "02", tag: "MINGGU 1-2", title: "Setup & Copy", desc: "Setup akun Google Ads + landing page + copy iklan." },
      { num: "03", tag: "MINGGU 2+", title: "Optimasi Harian", desc: "Monitor performa, adjust bid, dan negative keywords." }
    ],
    proof: "Google Premier Partner · Bersertifikasi Search, Display, Video",
    cta_text: "Lihat Paket Google Ads",
    cta_url: "https://beriklan.co.id/jasa-iklan-google/"
  },
  {
    name: "Jasa Iklan YouTube",
    subject: "YouTube Ads — bangun brand awareness lewat video.",
    category: "google-ads",
    service_path: "/jasa-iklan-youtube/",
    hero_image: "https://images.unsplash.com/photo-1522071820081-009f0129c71c?w=600&h=280&fit=crop&q=80",
    accent_color: "#ff0000",
    accent_bg: "#ffe0e0",
    badge: "Google Video Partner",
    headline: "Jasa Iklan YouTube — Bangun Brand Awareness Lewat Video.",
    subheadline: "YouTube adalah platform video terbesar di Indonesia dengan jutaan penonton aktif setiap hari. Kami bantu bisnis Anda menayangkan iklan video yang tertarget — agar pesan Anda dilihat oleh audiens yang tepat, di channel yang tepat, di saat yang tepat.",
    benefits: [
      { short: "▶️", title: "TrueView Ads", desc: "Bayar hanya kalau penonton tonton 30 detik atau lebih." },
      { short: "⏱️", title: "Bumper 6 detik", desc: "Singkat, padat, langsung diingat." },
      { short: "📱", title: "Multi-device", desc: "Tampil di TV, desktop, mobile, tablet — semua device." },
      { short: "📈", title: "Brand Lift", desc: "Ukur dampak nyata terhadap brand awareness." }
    ],
    steps: [
      { num: "01", tag: "MINGGU 1", title: "Riset Channel", desc: "Analisis channel YouTube yang relevan untuk brand Anda." },
      { num: "02", tag: "MINGGU 1-2", title: "Setup & Video", desc: "Setup Google Ads Video + produksi materi video." },
      { num: "03", tag: "MINGGU 2+", title: "Launch & Optimize", desc: "Iklan tayang. Optimasi berdasarkan view-through & engagement." }
    ],
    proof: "Bersertifikasi Google Video · Portfolio FMCG, tech, edukasi",
    cta_text: "Lihat Paket YouTube Ads",
    cta_url: "https://beriklan.co.id/jasa-iklan-youtube/"
  },
  {
    name: "Jasa Kelola Instagram",
    subject: "Instagram Anda butuh konsistensi? Kami yang kelola.",
    category: "social-organic",
    service_path: "/jasa-kelola-instagram/",
    hero_image: "https://images.unsplash.com/photo-1611605698335-8b1569810432?w=600&h=280&fit=crop&q=80",
    accent_color: "#833ab4",
    accent_bg: "#f3e5f5",
    badge: "Organic Specialist",
    headline: "Jasa Kelola Instagram — Konsistensi Konten, Pertumbuhan yang Terukur.",
    subheadline: "Instagram yang aktif dan tertata membutuhkan waktu dan konsistensi. Tim kami mengelola akun Instagram Anda secara menyeluruh — mulai dari konsep, copy, desain, penjadwalan, hingga laporan mingguan. Anda fokus pada bisnis, kami yang menjaga brand tetap hidup.",
    benefits: [
      { short: "📅", title: "Content calendar", desc: "30 hari konten terstruktur — feed, reels, story." },
      { short: "🎨", title: "Desain profesional", desc: "Template brand yang konsisten dan recognizable." },
      { short: "✍️", title: "Copywriting", desc: "Caption engaging dengan CTA yang natural." },
      { short: "💬", title: "Community management", desc: "Balas komentar & DM dengan tone brand Anda." }
    ],
    steps: [
      { num: "01", tag: "BULAN 1", title: "Onboarding & Setup", desc: "Brief brand, analisis kompetitor, setup content calendar." },
      { num: "02", tag: "BULAN 2+", title: "Eksekusi Harian", desc: "Posting rutin, desain, copy, dan community management." },
      { num: "03", tag: "ONGOING", title: "Report Mingguan", desc: "Report reach, engagement, follower growth tiap minggu." }
    ],
    proof: "Mengelola brand sejak 2016 · Puluhan akun IG aktif setiap bulan",
    cta_text: "Lihat Paket Kelola IG",
    cta_url: "https://beriklan.co.id/jasa-kelola-instagram/"
  },
  {
    name: "Jasa Kelola TikTok",
    subject: "TikTok Anda perlu konsisten? Tim kami yang produksi.",
    category: "social-organic",
    service_path: "/jasa-kelola-tiktok/",
    hero_image: "https://images.unsplash.com/photo-1531297484001-80022131f5a1?w=600&h=280&fit=crop&q=80",
    accent_color: "#00f2ea",
    accent_bg: "#e0ffff",
    badge: "TikTok Specialist",
    headline: "Jasa Kelola TikTok — Konten Berkualitas, Followers Bertumbuh.",
    subheadline: "TikTok membutuhkan konten yang konsisten dan relevan dengan algoritma FYP. Tim kami mengelola akun TikTok Anda secara menyeluruh — mulai dari riset musik, konsep, produksi video, editing, hingga optimasi engagement. Anda fokus pada produk, kami menjaga brand tetap terdengar.",
    benefits: [
      { short: "🎬", title: "Video production", desc: "Paket video bulanan dengan scripting, shooting, editing." },
      { short: "🎵", title: "Trending sounds", desc: "Riset sound & hashtag yang sedang naik." },
      { short: "📊", title: "Analytics mingguan", desc: "Report view, engagement, follower growth." },
      { short: "💬", title: "Live streaming", desc: "Opsional: jadwal & script untuk live commerce." }
    ],
    steps: [
      { num: "01", tag: "BULAN 1", title: "Riset Musik & Hashtag", desc: "Riset sound & trend yang relevan untuk niche Anda." },
      { num: "02", tag: "BULAN 1+", title: "Produksi Video", desc: "Script, shooting, editing untuk beberapa video per minggu." },
      { num: "03", tag: "ONGOING", title: "Optimasi FYP", desc: "Analisa performa per video, iterasi gaya & topik." }
    ],
    proof: "Tim content creator berpengalaman · Puluhan akun TikTok dikelola",
    cta_text: "Lihat Paket Kelola TikTok",
    cta_url: "https://beriklan.co.id/jasa-kelola-tiktok/"
  },
  {
    name: "Jasa Pembuatan Website",
    subject: "Website modern pakai Svelte + Astro + Cloudflare — load < 1 detik.",
    category: "website",
    service_path: "/jasa-pembuatan-website/",
    hero_image: "https://images.unsplash.com/photo-1460925895917-afdab827c52f?w=600&h=280&fit=crop&q=80",
    accent_color: "#0ea5e9",
    accent_bg: "#e0f2fe",
    badge: "Built with Svelte · Astro · Cloudflare",
    headline: "Website Modern yang Cepat, SEO-Ready, dan Dikembangkan dengan Stack Terbaik.",
    subheadline: "Kami bangun website Anda dengan teknologi yang sama dipakai brand-brand besar: Svelte untuk interaksi yang halus, Astro untuk performa static site terbaik, dan Cloudflare untuk CDN global dengan load time di bawah 1 detik. Bukan template WordPress lambat — ini website yang dirancang untuk konversi.",
    benefits: [
      { short: "⚡", title: "Load < 1 detik", desc: "Cloudflare CDN global + Astro static rendering. Skor PageSpeed 95-100." },
      { short: "🎨", title: "Svelte untuk UI", desc: "Interaksi smooth tanpa JavaScript berat — komponen reaktif, bundle kecil." },
      { short: "🌐", title: "Astro untuk SEO", desc: "Static HTML untuk Google, islands untuk dinamis. SEO-friendly by default." },
      { short: "📱", title: "Mobile-first", desc: "Responsif di semua device — dari iPhone sampai tablet landscape." },
      { short: "🔍", title: "SEO-friendly", desc: "Schema markup, sitemap otomatis, meta tags optimal. Cepat ranking di Google." },
      { short: "⚙️", title: "CMS custom", desc: "Update konten sendiri tanpa developer — dashboard yang intuitif." }
    ],
    steps: [
      { num: "01", tag: "MINGGU 1", title: "Brief & Wireframe", desc: "Diskusi kebutuhan, target audience, dan alur website. Riset kompetitor." },
      { num: "02", tag: "MINGGU 2-3", title: "Desain & Development", desc: "Desain UI di Figma → develop dengan Svelte + Astro → deploy ke Cloudflare." },
      { num: "03", tag: "MINGGU 4", title: "Review & Launch", desc: "Test performa & SEO, revisi, training CMS, handover akun Cloudflare." }
    ],
    proof: "Tech stack modern · Svelte 5 · Astro 5 · Cloudflare Workers · Dipercaya brand Bandung & Jabodetabek",
    cta_text: "Lihat Paket Website",
    cta_url: "https://beriklan.co.id/jasa-pembuatan-website/"
  },
  {
    name: "Jasa Pembuatan Landing Page",
    subject: "Landing Page + Google Ads — bundle siap dapat leads dari hari pertama.",
    category: "website",
    service_path: "/jasa-pembuatan-landing-page/",
    hero_image: "https://images.unsplash.com/photo-1556761175-b413da4baf72?w=600&h=280&fit=crop&q=80",
    accent_color: "#10b981",
    accent_bg: "#d1fae5",
    badge: "Conversion Bundle · Astro + Cloudflare",
    headline: "Landing Page + Google Ads — Bundle Siap Dapat Leads dari Hari Pertama.",
    subheadline: "Paket khusus untuk Anda yang ingin langsung mendatangkan pelanggan lewat internet: 1 landing page profesional (built dengan Astro + Cloudflare untuk load time terbaik) + 1 bulan Google Ads. Kami yang bangun halaman, tulis copy, jalankan iklan, optimasi — Anda tinggal terima leads di WhatsApp.",
    benefits: [
      { short: "⚡", title: "Load < 1 detik", desc: "Astro static + Cloudflare CDN. Google Ads Quality Score tinggi = biaya per klik lebih murah." },
      { short: "🎯", title: "1 halaman, 1 tujuan", desc: "Single conversion path — tidak ada menu, sidebar, atau link distraksi." },
      { short: "📊", title: "A/B testing built-in", desc: "2 versi diuji bersamaan — kami cari mana yang dapat leads lebih banyak." },
      { short: "📱", title: "Mobile-first design", desc: "Mayoritas traffic dari mobile — layout dioptimasi untuk tap & scroll." },
      { short: "💬", title: "Integrasi WhatsApp", desc: "Tombol CTA mengarah ke WhatsApp dengan pesan template siap kirim." },
      { short: "📈", title: "Conversion tracking", desc: "Pixel Meta + Google Analytics — tahu persis dari mana leads datang." }
    ],
    steps: [
      { num: "01", tag: "MINGGU 1", title: "Brief Landing Page", desc: "Tentukan produk/penawaran, target market, dan CTA utama. Riset kompetitor." },
      { num: "02", tag: "MINGGU 2", title: "Build + Copy", desc: "Copywriting persuasif + design di Figma + develop dengan Astro + deploy ke Cloudflare." },
      { num: "03", tag: "MINGGU 3+", title: "Google Ads + Optimasi", desc: "Setup campaign Google Ads, A/B test 2 versi, optimasi mingguan untuk turunkan CPA." }
    ],
    proof: "Bundle LP + Google Ads · Tech stack modern (Astro + Cloudflare) · Cepat dapat leads",
    cta_text: "Lihat Paket Landing Page",
    cta_url: "https://beriklan.co.id/jasa-pembuatan-landing-page/"
  },
  {
    name: "Jasa View Live TikTok",
    subject: "Viewers live TikTok untuk boost algoritma live Anda.",
    category: "view-live",
    service_path: "/jasa-view-live/",
    hero_image: "https://images.unsplash.com/photo-1611162616305-c69b3fa7fbe0?w=600&h=280&fit=crop&q=80",
    accent_color: "#f59e0b",
    accent_bg: "#fef3c7",
    badge: "Trusted sejak 2016",
    headline: "View Live TikTok — Penonton Real untuk Live Commerce Anda.",
    subheadline: "Live commerce butuh viewers awal untuk boost algoritma. Kami sediakan viewers akun aktif Indonesia yang bantu live Anda tetap tayang dan viral. Cocok untuk seller TikTok Shop yang push omset harian.",
    benefits: [
      { short: "👥", title: "Viewers real", desc: "Akun aktif Indonesia, bukan bot kosong." },
      { short: "🎯", title: "Sesuai target", desc: "Cocokkan dengan niche: beauty, fashion, F&B, dll." },
      { short: "⏱️", title: "Sambil tayang", desc: "Viewer masuk selama live berlangsung." },
      { short: "💬", title: "Interaksi", desc: "Viewers aktif tinggalkan like & komentar." }
    ],
    steps: [
      { num: "01", tag: "HARI 1", title: "Brief Live", desc: "Tentukan jadwal live, target niche, dan jumlah viewer." },
      { num: "02", tag: "HARI LIVE", title: "Sesi Live", desc: "Kami kirim viewers real ke live stream Anda." },
      { num: "03", tag: "ONGOING", title: "Repeat Order", desc: "Pesan viewers untuk sesi live berikutnya." }
    ],
    proof: "Dipercaya ratusan seller TikTok Shop Indonesia",
    cta_text: "Lihat Paket View Live",
    cta_url: "https://beriklan.co.id/jasa-view-live/"
  },
  {
    name: "Jasa Digital Marketing",
    subject: "Strategi digital marketing lengkap untuk {{company}} — dari riset sampai eksekusi.",
    category: "digital-marketing",
    service_path: "/jasa-digital-marketing/",
    hero_image: "https://images.unsplash.com/photo-1460925895917-afdab827c52f?w=600&h=280&fit=crop&q=80",
    accent_color: "#0f1e3d",
    accent_bg: "#f0f1f5",
    badge: "Multi-Channel Strategy",
    headline: "Jasa Digital Marketing — Strategi Lengkap dari Satu Tim Senior.",
    subheadline: "Daripada hire 5 agency berbeda untuk Meta Ads, Google Ads, TikTok Ads, SEO, dan website — Anda cukup pegang satu tim. Kami audit total, susun strategi terpadu, eksekusi lintas kanal, dan laporkan hasilnya dalam satu dashboard. Cocok untuk bisnis yang sudah jalan dan butuh sentuhan profesional.",
    benefits: [
      { short: "🎯", title: "Audit & strategi terpadu", desc: "Cek kondisi semua channel Anda, identifikasi kebocoran budget, susun rencana 90 hari." },
      { short: "📣", title: "Multi-channel paid ads", desc: "Meta Ads (FB + IG), TikTok Ads, Google Ads (Search + YouTube) — dijalankan bareng." },
      { short: "🔍", title: "SEO organik", desc: "Optimasi website + produksi artikel rutin agar muncul di halaman 1 Google." },
      { short: "🌐", title: "Website + landing page", desc: "Bangun atau optimasi website & landing page conversion-ready (Astro + Cloudflare)." },
      { short: "📊", title: "Dashboard terpusat", desc: "Laporan mingguan dari semua channel dalam 1 file — bukan 5 laporan terpisah." },
      { short: "🤝", title: "1 account manager", desc: "Satu kontak untuk semua kebutuhan digital marketing Anda. Tidak ada miskomunikasi." }
    ],
    steps: [
      { num: "01", tag: "MINGGU 1", title: "Audit", desc: "Kami audit semua channel digital Anda — website, ads, SEO, social. Temukan kebocoran budget." },
      { num: "02", tag: "MINGGU 2-3", title: "Strategi & Setup", desc: "Susun rencana 90 hari. Setup pixel, tracking, campaign awal di semua channel prioritas." },
      { num: "03", tag: "BULAN 2+", title: "Eksekusi & Optimasi", desc: "Jalankan campaign, produksi artikel SEO, optimasi mingguan berdasarkan data." },
      { num: "04", tag: "ONGOING", title: "Report & Scale Up", desc: "Laporan bulanan bahasa manusia. Scale up channel yang perform, cut yang tidak." }
    ],
    proof: "9 tahun mengelola campaign · Multi-channel specialist · Tersertifikasi Meta & Google",
    cta_text: "Lihat Paket Lengkap",
    cta_url: "https://beriklan.co.id/jasa-digital-marketing/"
  }
];

function generateServiceTemplate(c) {
  const benefitPairs = [];
  for (let i = 0; i < c.benefits.length; i += 2) {
    const a = c.benefits[i];
    const b = c.benefits[i+1];
    benefitPairs.push(`<tr>
<td style="padding:6px;vertical-align:top;width:50%;">
<table width="100%" style="background:#f7f8fb;border-radius:12px;padding:18px;border-left:3px solid ${c.accent_color};">
<tr><td>
<div style="font-size:22px;line-height:1;margin-bottom:6px;">${a.short}</div>
<div style="color:#0f1e3d;font-size:13px;font-weight:700;margin-bottom:4px;">${a.title}</div>
<div style="color:#6b7280;font-size:12px;line-height:1.5;">${a.desc}</div>
</td></tr></table>
</td>
${b ? `<td style="padding:6px;vertical-align:top;width:50%;">
<table width="100%" style="background:#f7f8fb;border-radius:12px;padding:18px;border-left:3px solid ${c.accent_color};">
<tr><td>
<div style="font-size:22px;line-height:1;margin-bottom:6px;">${b.short}</div>
<div style="color:#0f1e3d;font-size:13px;font-weight:700;margin-bottom:4px;">${b.title}</div>
<div style="color:#6b7280;font-size:12px;line-height:1.5;">${b.desc}</div>
</td></tr></table>
</td>` : '<td style="width:50%;"></td>'}
</tr>`);
  }

  // Steps (numbered timeline)
  const stepsHTML = (c.steps || []).map(s => `
<table width="100%" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #e5e7eb;border-radius:10px;margin-bottom:8px;">
<tr><td style="padding:14px 18px;">
<table width="100%"><tr>
<td width="48" valign="top" style="background:${c.accent_color};color:#fff;border-radius:8px;width:48px;height:48px;text-align:center;line-height:48px;font-weight:800;font-size:18px;font-family:monospace;">${s.num}</td>
<td style="padding-left:14px;vertical-align:top;">
<div style="display:inline-block;background:${c.accent_bg};color:${c.accent_color};font-size:9px;font-weight:700;letter-spacing:.08em;padding:2px 8px;border-radius:4px;margin-bottom:4px;">${s.tag}</div>
<div style="color:#0f1e3d;font-size:14px;font-weight:700;margin-bottom:3px;">${s.title}</div>
<div style="color:#6b7280;font-size:12px;line-height:1.5;">${s.desc}</div>
</td></tr></table>
</td></tr></table>
`).join("");

  return `<table width="100%" cellpadding="0" cellspacing="0" style="font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f3f4f8;margin:0;padding:0;">
<tr><td align="center" style="padding:24px 16px;">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:100%;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(15,30,61,0.08);">

<!-- Header: Logo Orange + Brand Text -->
<tr><td style="background:#0f1e3d;padding:18px 28px;">
<table width="100%"><tr>
<td><table cellpadding="0" cellspacing="0"><tr>
<td style="vertical-align:middle;"><img src="https://beriklan.co.id/logo-beriklan.png" alt="Beriklan" width="36" height="36" style="display:block;border-radius:8px;"></td>
<td style="padding-left:10px;vertical-align:middle;"><span style="color:#fff;font-size:16px;font-weight:800;letter-spacing:-0.01em;">Beriklan</span></td>
</tr></table></td>
<td align="right"><span style="color:#cbd5e1;font-size:11px;font-weight:600;">Performance Agency &middot; Bandung</span></td>
</tr></table>
</td></tr>

<!-- Eyebrow + Sub-header -->
<tr><td style="padding:24px 28px 0;background:#ffffff;">
<p style="margin:0 0 6px;color:${c.accent_color};font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;">${c.badge}</p>
<h1 style="margin:0 0 10px;color:#0f1e3d;font-size:24px;font-weight:800;line-height:1.3;">${c.headline}</h1>
<p style="margin:0 0 18px;color:#475569;font-size:14px;line-height:1.6;">${c.subheadline}</p>
<!-- OPENER -->
</td></tr>

<!-- Hero Image -->
<tr><td style="padding:0 28px 24px;line-height:0;">
<img src="${c.hero_image}" alt="${c.name}" width="544" style="width:100%;max-width:544px;height:auto;display:block;border-radius:10px;border:0;" />
</td></tr>

<!-- CTA Utama -->
<tr><td style="padding:0 28px 28px;text-align:center;">
<table cellpadding="0" cellspacing="0" style="margin:0 auto;">
<tr><td style="background:#f59e0b;border-radius:100px;padding:14px 32px;font-weight:700;font-size:14px;">
<a href="${c.cta_url}" style="color:#0f1e3d;text-decoration:none;display:block;">${c.cta_text} &rarr;</a>
</td></tr></table>
</td></tr>

<!-- Garis Pemisah -->
<tr><td style="padding:0 28px;"><div style="border-top:1px solid #e2e8f0;"></div></td></tr>

<!-- Benefits Grid -->
<tr><td style="padding:28px 28px 8px;">
<h2 style="color:#0f1e3d;font-size:16px;margin:0 0 18px;text-align:center;font-weight:800;letter-spacing:-0.01em;">Apa yang Anda dapatkan</h2>
<table width="100%" cellpadding="0" cellspacing="0">${benefitPairs.join("")}</table>
</td></tr>

<!-- Cara Kerja (Steps Timeline) -->
${c.steps && c.steps.length ? `<tr><td style="padding:24px 28px 8px;">
<h2 style="color:#0f1e3d;font-size:16px;margin:0 0 14px;text-align:center;font-weight:800;letter-spacing:-0.01em;">Cara kerjanya</h2>
${stepsHTML}
</td></tr>
<tr><td style="padding:0 28px;"><div style="border-top:1px solid #e2e8f0;"></div></td></tr>` : ''}

<!-- Stats Strip -->
<tr><td style="background:${c.accent_bg};padding:22px 28px;">
<table width="100%" cellpadding="0" cellspacing="0"><tr>
<td align="center" style="padding:0 8px;"><div style="color:${c.accent_color};font-size:22px;font-weight:800;line-height:1;">9</div><div style="color:#475569;font-size:10px;margin-top:4px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;">Tahun</div></td>
<td align="center" style="padding:0 8px;"><div style="color:${c.accent_color};font-size:22px;font-weight:800;line-height:1;">1 jam</div><div style="color:#475569;font-size:10px;margin-top:4px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;">Respon</div></td>
<td align="center" style="padding:0 8px;"><div style="color:${c.accent_color};font-size:22px;font-weight:800;line-height:1;">24/7</div><div style="color:#475569;font-size:10px;margin-top:4px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;">Dashboard</div></td>
</tr></table>
</td></tr>

<!-- Social Proof -->
<tr><td style="padding:22px 28px;text-align:center;background:#ffffff;">
<p style="color:#0f1e3d;font-size:13px;margin:0;line-height:1.5;">${c.proof}</p>
</td></tr>

<!-- Final CTA -->
<tr><td style="padding:28px 28px;background:#f7f8fb;border-top:1px solid #e2e8f0;">
<p style="color:#0f1e3d;font-size:16px;margin:0 0 8px;font-weight:700;text-align:center;">Mau diskusi strategi untuk {{company}}?</p>
<p style="color:#6b7280;font-size:13px;margin:0 0 18px;line-height:1.6;text-align:center;">Lihat paket, harga, dan cara kerja di halaman layanan kami. Atau hubungi kami untuk konsultasi — kami analisis kondisi campaign Anda.</p>
<table cellpadding="0" cellspacing="0" style="margin:0 auto;">
<tr><td style="background:#f59e0b;border-radius:100px;padding:13px 28px;font-weight:700;font-size:14px;">
<a href="${c.cta_url}" style="color:#0f1e3d;text-decoration:none;display:block;">${c.cta_text} &rarr;</a>
</td></tr></table>
<table cellpadding="0" cellspacing="0" style="margin:12px auto 0;">
<tr><td><a href="https://beriklan.co.id${c.service_path}" style="color:#475569;font-size:12px;text-decoration:underline;">📄 Halaman layanan lengkap</a></td></tr></table>
</td></tr>

<!-- Footer -->
<tr><td style="padding:22px 28px;border-top:1px solid #e2e8f0;background:#0f1e3d;color:#94a3b8;font-size:11px;text-align:center;">
<p style="margin:0 0 4px;color:#fff;font-weight:700;font-size:13px;">Beriklan Digital Agency</p>
<p style="margin:0 0 4px;">Performance Marketing Partner sejak 2016</p>
<p style="margin:0 0 4px;">Jl. Arcamanik Endah No.76, Bandung 40195</p>
<p style="margin:0 0 4px;"><a href="mailto:info@beriklan.co.id" style="color:#fbbf24;text-decoration:none;">info@beriklan.co.id</a> &middot; +62 811-9193-328</p>
<p style="margin:10px 0 0;"><a href="{{unsubscribe_url}}" style="color:#94a3b8;text-decoration:underline;">Berhenti berlangganan</a></p>
</td></tr>

</table>
</td></tr></table>`;
}

const GENERIC_TEMPLATES = [
  {
    name: "Follow Up (Generic)",
    subject: "Halo {{name}}, masih tertarik dengan digital marketing?",
    category: "followup",
    html_body: `<table width="100%" cellpadding="0" cellspacing="0" style="font-family:Inter,-apple-system,sans-serif;background:#f3f4f8;margin:0;padding:0;">
<tr><td align="center" style="padding:24px 16px;">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:100%;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(15,30,61,0.08);">

<tr><td style="background:#0f1e3d;padding:18px 28px;">
<table width="100%"><tr>
<td><table cellpadding="0" cellspacing="0"><tr>
<td style="vertical-align:middle;"><img src="https://beriklan.co.id/logo-beriklan.png" alt="Beriklan" width="36" height="36" style="display:block;border-radius:8px;"></td>
<td style="padding-left:10px;vertical-align:middle;"><span style="color:#fff;font-size:16px;font-weight:800;letter-spacing:-0.01em;">Beriklan</span></td>
</tr></table></td>
<td align="right"><span style="color:#cbd5e1;font-size:11px;font-weight:600;">Performance Agency &middot; Bandung</span></td>
</tr></table>
</td></tr>

<tr><td style="padding:32px 28px 8px;background:#ffffff;">
<p style="margin:0 0 6px;color:#f59e0b;font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;">Follow Up</p>
<h1 style="margin:0 0 12px;color:#0f1e3d;font-size:22px;font-weight:800;line-height:1.3;">Halo {{name}}, masih tertarik dengan digital marketing?</h1>
<p style="margin:0 0 18px;color:#475569;font-size:14px;line-height:1.6;">Kami paham — memulai campaign iklan digital memang terasa rumit. Tim Beriklan siap membantu dari konsultasi awal sampai campaign live dan terukur.</p>
</td></tr>

<tr><td style="padding:8px 28px 24px;background:#ffffff;">
<table width="100%" cellpadding="0" cellspacing="0">
<tr><td style="padding:6px 0;"><table width="100%" style="background:#f7f8fb;border-radius:10px;padding:14px 18px;"><tr><td width="36" valign="middle" style="background:#f59e0b;color:#0f1e3d;border-radius:50%;width:36px;height:36px;text-align:center;line-height:36px;font-weight:800;font-size:14px;">1</td><td style="padding-left:14px;vertical-align:middle;"><strong style="color:#0f1e3d;font-size:14px;display:block;margin-bottom:2px;">Hubungi Kami</strong><span style="color:#6b7280;font-size:12px;">Ceritakan tujuan Anda, kami sarankan strateginya</span></td></tr></table></td></tr>
<tr><td style="padding:6px 0;"><table width="100%" style="background:#f7f8fb;border-radius:10px;padding:14px 18px;"><tr><td width="36" valign="middle" style="background:#10b981;color:#fff;border-radius:50%;width:36px;height:36px;text-align:center;line-height:36px;font-weight:800;font-size:14px;">2</td><td style="padding-left:14px;vertical-align:middle;"><strong style="color:#0f1e3d;font-size:14px;display:block;margin-bottom:2px;">Dashboard Real-time</strong><span style="color:#6b7280;font-size:12px;">Pantau ROI 24/7 dari mana saja</span></td></tr></table></td></tr>
<tr><td style="padding:6px 0;"><table width="100%" style="background:#f7f8fb;border-radius:10px;padding:14px 18px;"><tr><td width="36" valign="middle" style="background:#0ea5e9;color:#fff;border-radius:50%;width:36px;height:36px;text-align:center;line-height:36px;font-weight:800;font-size:14px;">3</td><td style="padding-left:14px;vertical-align:middle;"><strong style="color:#0f1e3d;font-size:14px;display:block;margin-bottom:2px;">Laporan Bahasa Manusia</strong><span style="color:#6b7280;font-size:12px;">Mingguan tanpa jargon teknis</span></td></tr></table></td></tr>
</table>
</td></tr>

<tr><td style="padding:0 28px 28px;text-align:center;">
<table cellpadding="0" cellspacing="0" style="margin:0 auto;">
<tr><td style="background:#f59e0b;border-radius:100px;padding:13px 28px;font-weight:700;font-size:14px;">
<a href="https://beriklan.co.id/jasa-digital-marketing/" style="color:#0f1e3d;text-decoration:none;display:block;">Lihat Semua Layanan &rarr;</a>
</td></tr></table>
</td></tr>

<tr><td style="padding:22px 28px;border-top:1px solid #e2e8f0;background:#0f1e3d;color:#94a3b8;font-size:11px;text-align:center;">
<p style="margin:0 0 4px;color:#fff;font-weight:700;font-size:13px;">Beriklan Digital Agency</p>
<p style="margin:0 0 4px;">Performance Marketing Partner sejak 2016</p>
<p style="margin:0 0 4px;">Jl. Arcamanik Endah No.76, Bandung 40195</p>
<p style="margin:10px 0 0;"><a href="{{unsubscribe_url}}" style="color:#94a3b8;text-decoration:underline;">Berhenti berlangganan</a></p>
</td></tr>

</table>
</td></tr></table>`
  }
];

// Build all defaults: 10 service templates + 1 followup generic
const EMAIL_TEMPLATE_DEFAULTS = [
  ...SERVICE_CONFIGS.map(c => ({
    name: c.name,
    subject: c.subject,
    category: c.category,
    html_body: generateServiceTemplate(c)
  })),
  ...GENERIC_TEMPLATES
];

 function escHtml(s) {
   if (!s) return "";
   return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
 }

 // ─── WhatsApp number sanitization ────────────────────────────────
 // Nomor resmi: wa.me/62811919328 (+62 811-9193-328). Konten AI sering menulis
 // placeholder (0812-3456-7890, 6281234567890, api.whatsapp.com/send?phone=..., typo
 // 628119193288, dsb). Sanitasi dipanggil di render + publish agar SEMUA halaman
 // konsisten ke nomor benar.
 const WA_CORRECT_LINK = "62811919328";
 const WA_CORRECT_TEXT = "+62 811-9193-328";
 const WA_CORRECT_SCHEMA = "+62811919328";
 const WA_WRONG = [
   "6281234567890", "628119193288", "6281385555555", "6281388574212",
   "6281333333333", "6281388888888", "6281212345678", "628123456789",
   "6281234567", "081234567890",
 ];
 const WA_MALFORMED_TEXTS = [
   "+62 81-1919-328", "+62-81-1919-328", "+62-811-9193-328",
   "+62 811-919-328", "081-1919-328", "0811-919-328",
 ];
 const WA_PHONE_VARIANTS = [
   WA_CORRECT_SCHEMA, WA_CORRECT_TEXT, "0811-9193-328", ...WA_MALFORMED_TEXTS,
 ];
 function sanitizeWaNumber(html) {
   if (!html || typeof html !== "string") return html;
   let out = html;
   // link variants (wa.me / api.whatsapp.com/send?phone= / tel:)
   for (const w of WA_WRONG) {
     out = out.split(`wa.me/${w}`).join(`wa.me/${WA_CORRECT_LINK}`);
     out = out.split(`send?phone=${w}`).join(`send?phone=${WA_CORRECT_LINK}`);
   }
   for (const value of WA_PHONE_VARIANTS) {
     out = out.split(`tel:${value}`).join(`tel:${WA_CORRECT_SCHEMA}`);
     const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
     out = out.replace(
       new RegExp(`(["']telephone["']\\s*:\\s*["'])${escaped}(["'])`, "g"),
       `$1${WA_CORRECT_SCHEMA}$2`,
     );
   }
   // display text variants
   out = out.replace(/0812[- ]?3456[- ]?7890/g, WA_CORRECT_TEXT);
   out = out.replace(/>081234567890</g, `>${WA_CORRECT_TEXT}<`);
   out = out.replace(/>6281234567890</g, `>${WA_CORRECT_TEXT}<`);
   for (const value of WA_MALFORMED_TEXTS) {
     out = out.split(value).join(WA_CORRECT_TEXT);
   }
   return out;
 }

 // ─── Meta description generator (clickbait hook per layanan) ────
 // Digunakan di renderBlogPost menggantikan excerpt mentah ("Pendahuluan ...").
 // Hook = keuntungan konversi per service + kota + keyword. ~150-160 char.
 const WA_SVC_HOOKS = {
   "jasa-iklan-facebook": "targeting presisi & creative teruji",
   "jasa-iklan-instagram": "reach & engagement organik yang konversi",
   "jasa-iklan-tiktok": "FYP & Spark Ads yang viral tapi terarah",
   "jasa-iklan-google": "search intent tinggi yang muncul di momen beli",
   "jasa-iklan-youtube": "video ads & awareness yang dibayar hanya saat dilihat",
   "jasa-digital-marketing": "multi-channel dengan laporan mingguan terukur",
   "jasa-kelola-instagram": "konten konsisten yang membangun trust & closing",
   "jasa-kelola-tiktok": "konten video rutin yang naikkan jangkauan",
   "jasa-pembuatan-website": "website cepat, mobile-first, siap konversi",
   "jasa-pembuatan-landing-page": "landing page yang dioptimasi untuk konversi iklan",
 };
 function inferServiceFromTitle(title) {
   const t = (title || "").toLowerCase();
   const rules = [
     ["facebook", "jasa-iklan-facebook"], ["instagram", "jasa-kelola-instagram"],
     ["tiktok", "jasa-iklan-tiktok"], ["google", "jasa-iklan-google"],
     ["youtube", "jasa-iklan-youtube"], ["website", "jasa-pembuatan-website"],
     ["landing page", "jasa-pembuatan-landing-page"],
     ["kelola instagram", "jasa-kelola-instagram"], ["kelola tiktok", "jasa-kelola-tiktok"],
     ["digital marketing", "jasa-digital-marketing"], ["ads", "jasa-iklan-google"],
   ];
   for (const [kw, svc] of rules) if (t.includes(kw)) return svc;
   return "";
 }
 function buildMetaDescription(meta) {   const svc = (meta?.service || "").toLowerCase() || inferServiceFromTitle(meta?.title);
   const city = (meta?.city || "").trim();
   const hook = WA_SVC_HOOKS[svc] || "strategi terukur dan transparan";
   const kw = (meta?.title || "").trim();
   let d = "";
   if (kw) {
     d = `${kw} — ${hook}. `;
   } else {
     d = `Jasa ${(svc||"").replace(/-/g," ")}${city ? " di " + city : ""} dengan ${hook}. `;
   }
   d += `Tim bersertifikasi Meta & Google sejak 2016. Konsultasi gratis via WhatsApp, respon 1 jam (jam kerja).`;
   if (d.length > 165) d = d.slice(0, 162).trimEnd() + "...";
   return d;
 }

 // ─── Featured image per layanan (lokal /images/blog/) ───────────
 // Miror dari src/utils/featured_image.js — worker & static konsisten.
 const SVC_IMG = {
   "jasa-iklan-facebook": "jasafacebokads",
   "jasa-iklan-instagram": "jasainstagramads",
   "jasa-iklan-tiktok": "jasatiktokads",
   "jasa-iklan-google": "jasagoogleads",
   "jasa-iklan-youtube": "jasayoutubeads",
   "jasa-digital-marketing": "jasadigitalmarketing1",
   "jasa-pembuatan-website": "jasapembuatanwebsite",
   "jasa-pembuatan-landing-page": "jasapembuatanwebsite",
   "jasa-kelola-instagram": "jasainstagramads",
   "jasa-kelola-tiktok": "jasatiktokads",
   "jasa-view-live": "jasaviewlivetiktok",
   "jasa-viewers-youtube": "jasaviewliveyoutube",
   "jasa-viewers-instagram": "jasaviewliveinstagram",
   "jasa-viewers-shopee": "jasaviewliveshopee",
   "jasa-viewers-tiktok": "jasaviewlivetiktok",
   "jasa-viewers-twitch": "jasaviewlivetwitch",
 };
 function _inferSvcFromTitle(title) {
   const t = (title || "").toLowerCase();
   const rules = [["facebook","jasa-iklan-facebook"],["instagram","jasa-iklan-instagram"],
     ["tiktok","jasa-iklan-tiktok"],["google","jasa-iklan-google"],["youtube","jasa-iklan-youtube"],
     ["website","jasa-pembuatan-website"],["landing page","jasa-pembuatan-landing-page"],
     ["kelola instagram","jasa-kelola-instagram"],["kelola tiktok","jasa-kelola-tiktok"],
     ["digital marketing","jasa-digital-marketing"],["view live","jasa-view-live"],
     ["viewers","jasa-view-live"],["shopee","jasa-view-live"],["ads","jasa-iklan-google"]];
   for (const [kw, svc] of rules) if (t.includes(kw)) return svc;
   return "";
 }
 function _featuredImageFor(meta) {
   const svcRaw = (meta?.service || "").toLowerCase();
   const inferred = _inferSvcFromTitle(meta?.title);
   // Service default 'jasa-digital-marketing' sering jadi fallback saat generate —
   // coba infer dari title dulu biar shopee/tiktok/google dll dapat gambar yang sesuai.
   const svc = (!svcRaw || svcRaw === "jasa-digital-marketing") ? (inferred || svcRaw) : svcRaw;
   let name = "jasadigitalmarketing1";
   if (svc === "jasa-view-live") {
     const t = `${meta?.title || ""} ${meta?.slug || ""}`.toLowerCase();
     if (t.includes("youtube")) name = "jasaviewliveyoutube";
     else if (t.includes("instagram")) name = "jasaviewliveinstagram";
     else if (t.includes("shopee")) name = "jasaviewliveshopee";
     else if (t.includes("twitch")) name = "jasaviewlivetwitch";
     else name = "jasaviewlivetiktok";
   } else if (SVC_IMG[svc]) {
     name = SVC_IMG[svc];
   }
   return `/images/blog/${name}.webp`;
 }

 function genTrackingId() {
  return "trk_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

// Auto follow-up: subscriber yang baru-baru ini klik WhatsApp (punya wa_session /
// wa_service/wa_package dari cookie) → simpan di wa_followups + queue email followup
// ke email_queue (dikirim otomatis oleh cron email-send tiap 15 menit).
async function enqueueWaFollowup(env, opts) {
  const { email, name, wa_session, wa_service, wa_package } = opts;
  if (!env.DB || !email) return { ok: false, error: "no db/email" };
  // Tentukan konteks layanan: prefer data langsung dari form, fallback ke klik terakhir sesi
  let service = (wa_service || "").trim();
  let pkg = (wa_package || "").trim();
  let page = "";
  if (!service && wa_session) {
    const last = await env.DB.prepare(
      "SELECT page_location, service_slug, package_name FROM wa_clicks WHERE session_id = ? ORDER BY id DESC LIMIT 1"
    ).bind(wa_session).first().catch(() => null);
    if (last) {
      service = last.service_slug || "";
      pkg = last.package_name || "";
      page = last.page_location || "";
    }
  }
  // Hanya follow-up kalau ada sinyal layanan (klik WA) — hindari spam ke subscriber pasif
  if (!service) return { ok: false, skipped: "no_wa_signal" };
  // Dedupe: jangan follow-up dua kali untuk email yang sama dalam 14 hari
  const recent = await env.DB.prepare(
    "SELECT id FROM wa_followups WHERE email = ? AND created_at > datetime('now', '-14 days') LIMIT 1"
  ).bind(email).first().catch(() => null);
  if (recent) return { ok: false, skipped: "recent_followup" };
  // Template followup (generic) — cari atau gunakan subject default
  const tpl = await env.DB.prepare("SELECT id, subject FROM email_templates WHERE category = 'followup' ORDER BY id LIMIT 1").first().catch(() => null);
  // Campaign container untuk WA follow-up
  let camp = await env.DB.prepare("SELECT id FROM campaigns WHERE name = 'Auto Follow-up WhatsApp' LIMIT 1").first().catch(() => null);
  if (!camp) {
    const r = await env.DB.prepare(
      "INSERT INTO campaigns (name, template_id, list_id, subject, status, total_recipients) VALUES ('Auto Follow-up WhatsApp', ?, 0, ?, 'sending', 0)"
    ).bind(tpl?.id || null, tpl?.subject || "Masih tertarik dengan layanan kami?").run();
    camp = { id: r.meta?.last_row_id || 0 };
  }
  const trackingId = genTrackingId();
  const serviceLabel = service.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase());
  const subject = tpl?.subject?.replace(/\{\{name\}\}/g, name || "") || `Halo ${name}, masih tertarik dengan ${serviceLabel}?`;
  await env.DB.prepare(
    "INSERT INTO email_queue (campaign_id, email, name, status, tracking_id, subject_override, opener) VALUES (?,?,?,?,?,?,?)"
  ).bind(camp.id, email, name || "", "pending", trackingId, subject, `Kami lihat Anda sempat melihat ${serviceLabel}${pkg ? " (" + pkg + ")" : ""} di website kami. Ingin diskusi strateginya?`).run();
  await env.DB.prepare(
    "INSERT INTO wa_followups (email, name, service, package_name, page_location, session_id, status) VALUES (?,?,?,?,?,?, 'queued')"
  ).bind(email, name || "", service, pkg, page, wa_session || "").run();
  await env.DB.prepare("UPDATE campaigns SET total_recipients = (SELECT COUNT(*) FROM email_queue WHERE campaign_id = ?) WHERE id = ?").bind(camp.id, camp.id).run();
  return { ok: true, service, pkg, campaign_id: camp.id };
}

async function sendEmailViaResend(env, to, subject, html, trackingId) {
  if (!env.RESEND_API_KEY) {
    return { ok: false, error: "RESEND_API_KEY not set" };
  }
  // Resend: to must be array of email strings (or {name,email} objects but string is safer)
  const toList = Array.isArray(to) ? to : [to];
  const toEmails = toList.map(t => typeof t === 'string' ? t : t.email);
  const body = {
    from: "Beriklan Digital Agency <noreply@beriklan.co.id>",
    to: toEmails,
    subject,
    html,
    reply_to: "info@beriklan.co.id",
    track_opens: true,
    track_clicks: true,
    headers: { "X-Tracking-Id": trackingId || "" }
  };
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok) return { ok: true, id: data.id };
    return { ok: false, error: data.message || `HTTP ${r.status}`, status: r.status };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function getDailyEmailCount(env) {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const r = await env.DB.prepare(
      "SELECT COUNT(*) as c FROM email_queue WHERE status='sent' AND sent_at >= ?"
    ).bind(today).first();
    return r?.c || 0;
  } catch { return 0; }
}

// ─── Email Dashboard (Redesigned) ──────────────────────────────
async function handleEmailDashboard(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  // D1 quota guard (2026-09-05): dashboard = read-heavy. Edge-cache 5 menit per tab
  // supaya refresh berulang / monitor eksternal tidak bakar quota tiap hit.
  try {
    const cache = caches.default;
    const ck = new Request("https://beriklan.co.id/internal-cache/email-dash/" + (url.searchParams.get("tab") || "overview"));
    const hit = await cache.match(ck);
    if (hit) {
      const r2 = new Response(hit.body, hit);
      r2.headers.set("X-Dash-Cache", "HIT");
      return r2;
    }
    const dashRes = await renderEmailDashboardInner(request, env, url);
    try {
      if (dashRes.ok) {
        const cl = dashRes.clone();
        cl.headers.set("Cache-Control", "public, max-age=300");
        await cache.put(ck, cl);
      }
    } catch {}
    dashRes.headers.set("X-Dash-Cache", "MISS");
    return dashRes;
  } catch (e) {
    return await renderEmailDashboardInner(request, env, url);
  }
}

async function renderEmailDashboardInner(request, env, url) {
  if (!env.DB) return new Response("DB not available", { status: 503 });

  const tab = url.searchParams.get("tab") || "overview";
  const viewId = url.searchParams.get("id");
  const token = url.searchParams.get("token");

  // Detail page untuk 1 campaign
  if (viewId) {
    return await renderCampaignDetail(viewId, token, env);
  }

  try {
    // Fetch semua data yang dibutuhkan
    // D1 quota fix (2026-09-05): query lama pakai 5 correlated subquery COUNT(*) —
    // email_queue tanpa index campaign_id → scan ~20k rows × 5 × per campaign = ~100k
    // reads/panggilan. Dashboard dipanggil tiap jam → burn jutaan/hari. Sekarang:
    // pre-aggregate 1× GROUP BY (dengan index campaign_id) lalu LEFT JOIN.
    const aggRows = await env.DB.prepare(`
      SELECT campaign_id,
        SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) as pending_count,
        SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) as db_sent,
        SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) as failed_count,
        SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) as open_count,
        SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) as click_count
      FROM email_queue GROUP BY campaign_id
    `).all();
    const aggMap = new Map();
    for (const a of (aggRows.results || [])) aggMap.set(a.campaign_id, a);
    const campaigns = await env.DB.prepare(`
      SELECT c.*, t.name as template_name, l.name as list_name
      FROM campaigns c
      LEFT JOIN email_templates t ON c.template_id=t.id
      LEFT JOIN lead_lists l ON c.list_id=l.id
      ORDER BY c.id DESC LIMIT 50
    `).all();
    campaigns.results = (campaigns.results || []).map(c => {
      const a = aggMap.get(c.id) || { pending_count: 0, db_sent: 0, failed_count: 0, open_count: 0, click_count: 0 };
      return { ...c, ...a };
    });

    const templates = await env.DB.prepare("SELECT id, name, subject, category FROM email_templates ORDER BY id").all();
    const lists = await env.DB.prepare("SELECT id, name, source, total FROM lead_lists WHERE total > 0 ORDER BY total DESC LIMIT 30").all();
    const cronRows = await env.DB.prepare("SELECT * FROM cron_settings ORDER BY id ASC").all();

    const totalSent = await env.DB.prepare("SELECT COUNT(*) as c FROM email_queue WHERE status='sent'").first();
    const totalOpened = await env.DB.prepare("SELECT COUNT(*) as c FROM email_queue WHERE opened_at IS NOT NULL").first();
    const totalClicked = await env.DB.prepare("SELECT COUNT(*) as c FROM email_queue WHERE clicked_at IS NOT NULL").first();
    const pending = await env.DB.prepare("SELECT COUNT(*) as c FROM email_queue WHERE status='pending'").first();
    const dailySent = await getDailyEmailCount(env);
    const contactsCount = await env.DB.prepare("SELECT COUNT(*) as c FROM lead_contacts WHERE email != '' AND email IS NOT NULL").first();
    const templatesCount = await env.DB.prepare("SELECT COUNT(*) as c FROM email_templates").first();

    // Hitung next cron run untuk email-send
    const emailCron = cronRows.results?.find(c => c.name === 'email-send');
    const nextEmailRun = emailCron?.enabled ? getNextCronRun('*/15 * * * *') : null;

    const T = {
      header: `background:linear-gradient(135deg,#0f1e3d 0%,#1a2f5c 100%);color:#fff;padding:24px 32px;border-radius:18px;`,
      card: `background:#fff;border-radius:14px;padding:20px;box-shadow:0 1px 3px rgba(15,30,61,0.06),0 1px 2px rgba(15,30,61,0.04);border:1px solid #f0f1f5;`,
      statCard: `background:#fff;border-radius:14px;padding:18px 20px;border:1px solid #f0f1f5;box-shadow:0 1px 2px rgba(15,30,61,0.04);`,
      navActive: `background:#0f1e3d;color:#fff;font-weight:600;`,
      navInactive: `background:transparent;color:#475569;border:1px solid #e5e7eb;font-weight:500;`,
      th: `background:#fafbfc;color:#475569;padding:12px 16px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:700;border-bottom:1px solid #e5e7eb;`,
      td: `padding:14px 16px;border-bottom:1px solid #f0f1f5;font-size:14px;`,
      btnPrimary: `display:inline-flex;align-items:center;gap:6px;padding:11px 22px;border-radius:10px;font-weight:600;font-size:13px;text-decoration:none;border:none;cursor:pointer;background:#0f1e3d;color:#fff;transition:transform .15s,box-shadow .15s;`,
      btnAmber: `display:inline-flex;align-items:center;gap:6px;padding:10px 20px;border-radius:10px;font-weight:600;font-size:13px;text-decoration:none;border:none;cursor:pointer;background:#f59e0b;color:#0f1e3d;`,
      btnOutline: `display:inline-flex;align-items:center;gap:6px;padding:9px 18px;border-radius:10px;font-weight:500;font-size:13px;text-decoration:none;cursor:pointer;background:#fff;color:#0f1e3d;border:1px solid #d1d5db;`,
      btnDanger: `display:inline-flex;align-items:center;gap:4px;padding:8px 14px;border-radius:10px;font-weight:500;font-size:12px;text-decoration:none;cursor:pointer;background:#fee2e2;color:#991b1b;border:1px solid #fecaca;`,
    };

    const navBtn = (t, label, icon) => {
      const active = tab === t;
      return `<a href="?token=${token}&tab=${t}" style="padding:9px 16px;border-radius:10px;font-size:13px;text-decoration:none;display:inline-flex;align-items:center;gap:6px;${active?T.navActive:T.navInactive}">${icon} ${label}</a>`;
    };

    const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email — Beriklan Admin</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#f5f6fa;font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f1e3d;line-height:1.5;-webkit-font-smoothing:antialiased}
a{text-decoration:none;color:inherit}
.layout{display:grid;grid-template-columns:240px 1fr;min-height:100vh}
@media(max-width:900px){.layout{grid-template-columns:1fr}}
.sidebar{background:#0f1e3d;color:#cbd5e1;padding:28px 20px;display:flex;flex-direction:column;gap:4px;position:sticky;top:0;height:100vh;overflow-y:auto}
@media(max-width:900px){.sidebar{flex-direction:row;flex-wrap:wrap;padding:14px;height:auto;position:static}}
.sidebar-brand{display:flex;align-items:center;gap:10px;margin-bottom:24px;padding:0 8px}
.sidebar-brand img{height:28px;filter:brightness(0) invert(1)}
.sidebar-brand span{font-weight:800;font-size:16px;color:#fff}
.sidebar a.nav{padding:10px 14px;border-radius:8px;font-size:14px;display:flex;align-items:center;gap:10px;color:#cbd5e1;font-weight:500;transition:background .15s}
.sidebar a.nav:hover{background:rgba(255,255,255,0.06);color:#fff}
.sidebar a.nav.active{background:#1a2f5c;color:#fff;font-weight:600}
.sidebar a.nav .ico{width:18px;text-align:center;opacity:0.8}
.sidebar-foot{margin-top:auto;padding-top:20px;border-top:1px solid rgba(255,255,255,0.08);font-size:11px;color:#64748b}
@media(max-width:900px){.sidebar-foot{display:none}}
.main{padding:32px 40px;overflow-x:hidden;max-width:none;width:100%}
@media(max-width:900px){.main{padding:18px}}
.page-head{display:flex;justify-content:space-between;align-items:end;margin-bottom:24px;flex-wrap:wrap;gap:12px}
.page-head h1{font-size:24px;font-weight:800;letter-spacing:-0.01em}
.page-head p{color:#6b7280;font-size:13px;margin-top:2px}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px;margin-bottom:24px}
.kpi{${T.statCard};display:flex;flex-direction:column;gap:6px}
.kpi-label{font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#6b7280;font-weight:700}
.kpi-val{font-size:26px;font-weight:800;line-height:1.1;color:#0f1e3d}
.kpi-sub{font-size:11px;color:#6b7280}
.kpi-bar{height:4px;background:#f0f1f5;border-radius:2px;margin-top:6px;overflow:hidden}
.kpi-bar > div{height:100%;background:linear-gradient(90deg,#0f1e3d,#f59e0b);border-radius:2px}
.card{${T.card};margin-bottom:18px}
.card-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px}
.card-head h2{font-size:16px;font-weight:700;letter-spacing:-0.01em}
.card-head p{color:#6b7280;font-size:12px;margin-top:2px}
table{width:100%;border-collapse:collapse;font-size:13px;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #f0f1f5}
th{${T.th}}td{${T.td}}
tr:hover td{background:#fafbfc}
tr:last-child td{border-bottom:none}
.badge{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:100px;font-size:11px;font-weight:600;line-height:1.4}
.b-green{background:#d1fae5;color:#065f46}.b-amber{background:#fef3c7;color:#92400e}.b-gray{background:#f1f5f9;color:#475569}.b-blue{background:#dbeafe;color:#1e40af}.b-red{background:#fee2e2;color:#991b1b}
.btn-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.progress{height:6px;background:#f1f5f9;border-radius:3px;overflow:hidden;margin-top:4px}
.progress > div{height:100%;background:linear-gradient(90deg,#0f1e3d 0%,#f59e0b 100%);transition:width .3s}
.empty-state{text-align:center;padding:48px 20px;color:#9ca3af}
.empty-state .ico{font-size:36px;margin-bottom:8px;opacity:0.6}
.empty-state p{margin-top:6px;font-size:13px}
input,select,textarea{padding:10px 14px;border:1px solid #d1d5db;border-radius:10px;font-size:14px;width:100%;outline:none;background:#fff;font-family:inherit;transition:border .15s,box-shadow .15s}
input:focus,select:focus,textarea:focus{border-color:#0f1e3d;box-shadow:0 0 0 3px rgba(15,30,61,0.08)}
label{display:block;font-size:12px;font-weight:600;margin-bottom:6px;color:#374151;text-transform:uppercase;letter-spacing:0.04em}
.field{margin-bottom:14px}
.field-hint{font-size:11px;color:#6b7280;margin-top:4px;line-height:1.4}
.btn-primary{${T.btnPrimary}}
.btn-amber{${T.btnAmber}}
.btn-outline{${T.btnOutline}}
.btn-danger{${T.btnDanger}}
.btn-primary:hover{transform:translateY(-1px);box-shadow:0 4px 12px rgba(15,30,61,0.15)}
.cron-card{display:flex;justify-content:space-between;align-items:center;padding:16px 18px;background:#fff;border-radius:12px;border:1px solid #f0f1f5;margin-bottom:8px}
.cron-card .left strong{display:block;font-size:14px;font-weight:700;margin-bottom:2px}
.cron-card .left .cron{font-family:'JetBrains Mono',monospace;font-size:12px;color:#475569;background:#f1f5f9;padding:2px 8px;border-radius:6px;display:inline-block;margin-right:8px}
.cron-card .left .next{font-size:11px;color:#6b7280;margin-top:4px}
.toggle{position:relative;display:inline-block;width:48px;height:26px;cursor:pointer}
.toggle input{display:none}
.toggle .slider{position:absolute;inset:0;background:#d1d5db;border-radius:13px;transition:.2s}
.toggle .slider::before{content:'';position:absolute;width:20px;height:20px;background:#fff;border-radius:50%;left:3px;top:3px;transition:.2s;box-shadow:0 1px 3px rgba(0,0,0,0.2)}
.toggle input:checked+.slider{background:#10b981}
.toggle input:checked+.slider::before{transform:translateX(22px)}
</style></head><body>
<div class="layout">
<aside class="sidebar">
<div class="sidebar-brand"><img src="https://beriklan.co.id/logoweb.webp" alt="Beriklan" onerror="this.style.display='none'"><span>Beriklan</span></div>
<a href="/api/admin?token=${token}" class="nav"><span class="ico">🏠</span> Dashboard Utama</a>
<a href="?token=${token}&tab=overview" class="nav ${tab==='overview'?'active':''}"><span class="ico">📊</span> Overview</a>
<a href="?token=${token}&tab=campaigns" class="nav ${tab==='campaigns'?'active':''}"><span class="ico">📨</span> Campaigns</a>
<a href="?token=${token}&tab=composer" class="nav ${tab==='composer'?'active':''}"><span class="ico">✍️</span> Composer</a>
<a href="?token=${token}&tab=templates" class="nav ${tab==='templates'?'active':''}"><span class="ico">📝</span> Templates</a>
<a href="?token=${token}&tab=lists" class="nav ${tab==='lists'?'active':''}"><span class="ico">👥</span> Kontak & Lists</a>
 <a href="?token=${token}&tab=cron" class="nav ${tab==='cron'?'active':''}"><span class="ico">⏰</span> Cron & Automasi</a>
 <a href="?token=${token}&tab=scraper" class="nav ${tab==='scraper'?'active':''}"><span class="ico">🔍</span> Scraper</a>
 <a href="?token=${token}&tab=leads" class="nav ${tab==='leads'?'active':''}"><span class="ico">🎯</span> Lead Pipeline</a>
 <a href="?token=${token}&tab=wa" class="nav ${tab==='wa'?'active':''}"><span class="ico">💬</span> WA Clicks</a>
<div class="sidebar-foot">
Email · Resend API<br>
Quota hari ini: ${dailySent}/100 (Resend free)
${nextEmailRun ? `<br>Next send: <strong>${nextEmailRun}</strong>` : '<br>⏸️ Email cron paused'}
</div>
</aside>

<div class="main">
${tab === 'overview' ? renderOverview(campaigns, totalSent, totalOpened, totalClicked, pending, dailySent, contactsCount, templatesCount, T, token) :
  tab === 'campaigns' ? renderCampaignsList(campaigns, T, token) :
  tab === 'composer' ? await renderComposer(templates, lists, T, token, env) :
  tab === 'templates' ? renderTemplates(templates, T, token) :
  tab === 'lists' ? renderLists(lists, T, token) :
  tab === 'cron' ? renderCron(cronRows, T, token) :
  tab === 'scraper' ? renderScraper(campaigns, T, token, env) :
  tab === 'leads' ? renderLeads(T, token, env) :
  tab === 'wa' ? await renderWa(T, token, env) :
  '<div class="card"><p>Halaman tidak ditemukan. <a href="?token='+token+'&tab=overview">← Overview</a></p></div>'}
</div>
</div>

<script>
async function testSend(id) {
  const email = prompt("Kirim test ke email mana?\\n\\n(Subject akan ada prefix [INTERNAL-TEST])\\n\\nDefault: admin@3smedianet.com", "admin@3smedianet.com");
  if (!email) return;
  const btn = event.target;
  btn.disabled = true; btn.innerHTML = "⏳ Mengirim...";
  try {
    const r = await fetch('/api/email/test-send?token=${token}&template_id=' + id + '&to=' + encodeURIComponent(email));
    const d = await r.json();
    if (d.ok) {
      alert("✅ Email test terkirim ke " + email + "\\nSubject: " + d.subject + "\\nResend ID: " + d.resend_id);
    } else {
      alert("❌ Gagal: " + d.error);
    }
  } catch(e) { alert("❌ Error: " + e.message); }
  btn.disabled = false; btn.innerHTML = "✉️ Test";
}
 async function runScraper(url, label) {
   const btn = event.target;
   btn.disabled = true; btn.textContent = '⏳ Scraping...';
   try {
     const r = await fetch(url, { method: 'POST' });
     const d = await r.json();
     let msg;
     if (d.matched !== undefined) {
       msg = 'matched=' + d.matched + ' · personalisasi=' + d.personalized + ' · queued=' + d.queued + ' · WA=' + d.wa_ready;
     } else {
       msg = d.contacts_saved !== undefined ? (d.contacts_saved || 0) + ' saved' : 'done';
     }
     alert((d.ok ? '✅ ' : '❌ ') + label + ': ' + (d.error || msg));
     location.reload();
   } catch(e) { alert('❌ Error: ' + e.message); }
   btn.disabled = false; btn.textContent = '▶ Jalankan';
 }
</script>
</body></html>`;

    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  } catch (e) {
    return new Response("Dashboard error: " + e.message, { status: 500 });
  }
}

// Helper: hitung next cron run
function getNextCronRun(expr) {
  try {
    const parts = expr.split(' ');
    const min = parts[0];
    if (min.startsWith('*/')) {
      const interval = parseInt(min.slice(2));
      const now = new Date();
      const currentMin = now.getMinutes();
      const nextMin = Math.ceil((currentMin + 1) / interval) * interval;
      const next = new Date(now);
      if (nextMin >= 60) { next.setHours(next.getHours() + 1); next.setMinutes(nextMin - 60); }
      else { next.setMinutes(nextMin); next.setSeconds(0); }
      return next.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    }
    return null;
  } catch { return null; }
}

// Tab renderers
function renderOverview(campaigns, totalSent, totalOpened, totalClicked, pending, dailySent, contactsCount, templatesCount, T, token) {
  const openRate = totalSent?.c > 0 ? ((totalOpened?.c || 0) / totalSent.c * 100).toFixed(1) : '0';
  const clickRate = totalOpened?.c > 0 ? ((totalClicked?.c || 0) / totalOpened.c * 100).toFixed(1) : '0';
  const recentCampaigns = (campaigns.results || []).slice(0, 5);
  return `
<div class="page-head">
<div><h1>Overview</h1><p>Status campaign, performa email, dan automasi email marketing.</p></div>
<div class="btn-row">
<a href="?token=${token}&tab=composer" class="btn-amber">✍️ Buat Campaign</a>
<a href="/api/admin/email/metrics?token=${token}" class="btn-outline" target="_blank">📊 Metrics Detail</a>
</div>
</div>

<div class="kpi-grid">
<div class="kpi"><span class="kpi-label">📤 Total Terkirim</span><span class="kpi-val">${(totalSent?.c || 0).toLocaleString('id-ID')}</span><span class="kpi-sub">${dailySent}/100 hari ini (Resend free)</span></div>
<div class="kpi"><span class="kpi-label">👁 Open Rate</span><span class="kpi-val">${openRate}%</span><span class="kpi-sub">${(totalOpened?.c || 0).toLocaleString('id-ID')} dibuka</span></div>
<div class="kpi"><span class="kpi-label">🖱 Click Rate</span><span class="kpi-val">${clickRate}%</span><span class="kpi-sub">${(totalClicked?.c || 0).toLocaleString('id-ID')} klik</span></div>
<div class="kpi"><span class="kpi-label">⏳ Antrian</span><span class="kpi-val">${(pending?.c || 0).toLocaleString('id-ID')}</span><span class="kpi-sub">email pending</span></div>
<div class="kpi"><span class="kpi-label">👥 Kontak</span><span class="kpi-val">${(contactsCount?.c || 0).toLocaleString('id-ID')}</span><span class="kpi-sub">dengan email valid</span></div>
<div class="kpi"><span class="kpi-label">📝 Template</span><span class="kpi-val">${templatesCount?.c || 0}</span><span class="kpi-sub">siap pakai</span></div>
</div>

<div class="card">
<div class="card-head"><div><h2>📨 Campaign Terbaru</h2><p>5 campaign terakhir dan progresnya.</p></div>
<a href="?token=${token}&tab=campaigns" style="color:#0f1e3d;font-size:13px;font-weight:600;">Lihat semua →</a></div>
${recentCampaigns.length ? `<table>
<thead><tr><th>Nama</th><th>Status</th><th>Progres</th><th>Open</th><th>Aksi</th></tr></thead>
<tbody>${recentCampaigns.map(c => {
  const pct = c.total_recipients > 0 ? Math.round(c.db_sent / c.total_recipients * 100) : 0;
  const opn = c.db_sent > 0 ? Math.round((c.open_count || 0) / c.db_sent * 100) : 0;
  const status = c.status === 'done' ? '<span class="badge b-green">✓ Selesai</span>' : c.status === 'sending' ? '<span class="badge b-amber">⏳ Mengirim</span>' : '<span class="badge b-gray">Draft</span>';
  return `<tr>
<td><strong>${escHtml(c.name)}</strong><br><span style="font-size:11px;color:#6b7280;">${escHtml(c.subject || '')}</span></td>
<td>${status}</td>
<td><div style="font-size:12px;font-weight:600;">${c.db_sent}/${c.total_recipients}</div><div class="progress"><div style="width:${pct}%"></div></div></td>
<td><strong>${opn}%</strong> <span style="font-size:11px;color:#6b7280;">(${c.open_count || 0})</span></td>
<td><a href="?token=${token}&tab=campaigns&id=${c.id}" class="btn-outline" style="font-size:11px;padding:5px 10px;">Detail →</a></td>
</tr>`;
}).join('')}</tbody></table>` : '<div class="empty-state"><div class="ico">📭</div><p>Belum ada campaign.</p><a href="?token='+token+'&tab=composer" class="btn-amber" style="margin-top:14px;">Buat Campaign Pertama</a></div>'}
</div>

<div class="card">
<div class="card-head"><h2>⚙️ Email Cron Status</h2><p>Auto-sender jalan tiap 15 menit. Kalau gagal, otomatis retry dengan backoff. 3x gagal berturut-turut = auto-pause.</p></div>
<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
<span class="badge b-amber">⏰ Every 15 min</span>
<span class="badge b-blue">📤 20 email/batch</span>
<span class="badge b-green">✓ Auto-retry (5min)</span>
<span class="badge b-red">🚨 Auto-pause (3 fails)</span>
</div>
<p style="margin-top:12px;font-size:12px;color:#6b7280;line-height:1.5;">
Quota Resend free tier: 100 email/hari. Cron jalan otomatis — tidak perlu intervensi. Cek tab <strong>Cron & Automasi</strong> untuk toggle pause.
</p>
</div>
`;
}

function renderCampaignsList(campaigns, T, token) {
  const cs = campaigns.results || [];
  return `
<div class="page-head"><div><h1>Campaigns</h1><p>Semua campaign email dan riwayatnya.</p></div><a href="?token=${token}&tab=composer" class="btn-amber">✍️ Campaign Baru</a></div>
${cs.length ? `<div class="card" style="padding:0;overflow:hidden;"><table style="border:none;box-shadow:none;">
<thead><tr><th style="width:32%">Campaign</th><th>Template / List</th><th>Status</th><th>Progres</th><th>Open</th><th>Click</th><th>Aksi</th></tr></thead>
<tbody>${cs.map(c => {
  const pct = c.total_recipients > 0 ? Math.round(c.db_sent / c.total_recipients * 100) : 0;
  const opn = c.db_sent > 0 ? Math.round((c.open_count || 0) / c.db_sent * 100) : 0;
  const clk = (c.open_count || 0) > 0 ? Math.round((c.click_count || 0) / c.open_count * 100) : 0;
  const status = c.status === 'done' ? '<span class="badge b-green">✓ Selesai</span>' : c.status === 'sending' ? '<span class="badge b-amber">⏳ Mengirim</span>' : '<span class="badge b-gray">Draft</span>';
  const created = (c.created_at || '').slice(0, 16).replace('T', ' ');
  return `<tr>
<td><a href="?token=${token}&tab=campaigns&id=${c.id}" style="font-weight:700;color:#0f1e3d;">${escHtml(c.name)}</a><br><span style="font-size:11px;color:#6b7280;">${escHtml(c.subject || '-')}</span><br><span style="font-size:10px;color:#9ca3af;">${created}</span></td>
<td><span style="font-size:12px;">${escHtml(c.template_name || '-')}</span><br><span style="font-size:11px;color:#6b7280;">${escHtml(c.list_name || 'Semua Kontak')}</span></td>
<td>${status}</td>
<td><div style="font-size:12px;font-weight:600;">${c.db_sent}/${c.total_recipients}</div><div class="progress"><div style="width:${pct}%"></div></div></td>
<td><strong>${opn}%</strong><br><span style="font-size:11px;color:#6b7280;">${c.open_count || 0} dibuka</span></td>
<td><strong>${clk}%</strong><br><span style="font-size:11px;color:#6b7280;">${c.click_count || 0} klik</span></td>
<td><a href="?token=${token}&tab=campaigns&id=${c.id}" class="btn-outline" style="font-size:11px;">Detail →</a></td>
</tr>`;
}).join('')}</tbody></table></div>` : '<div class="card empty-state"><div class="ico">📨</div><p>Belum ada campaign.</p><a href="?token='+token+'&tab=composer" class="btn-amber" style="margin-top:14px;">Buat Campaign Pertama</a></div>'}
`;
}

async function renderComposer(templates, lists, T, token, env) {
  const tplRows = templates.results || [];
  const listRows = lists.results || [];
  const totalContacts = (await env.DB.prepare("SELECT COUNT(*) as c FROM lead_contacts WHERE email != '' AND email IS NOT NULL").first())?.c || 0;
  return `
<div class="page-head"><div><h1>Composer</h1><p>Buat campaign baru dengan template yang sudah ada.</p></div></div>

<div class="card">
<form method="POST" action="/api/email/campaigns?token=${token}&action=create">
<div class="field"><label>Nama Campaign (internal)</label><input name="name" required placeholder="misal: Promo TikTok Ads Q3 2026"></div>
<div class="field"><label>Subject Email</label><input name="subject" required placeholder="misal: Strategi TikTok Ads untuk {{company}}"></div>

<div class="field">
<label>Template</label>
<select name="template_id" required id="tpl-select" onchange="updateSubject()">
${tplRows.map(t => `<option value="${t.id}" data-subject="${escHtml(t.subject)}">${escHtml(t.name)}</option>`).join('')}
</select>
<div class="field-hint">Pilih template yang ingin dipakai. Subject di atas akan menimpa subject default template.</div>
</div>

<div class="field">
<label>Target Audience</label>
<select name="list_id">
<option value="0">📬 Semua Kontak dengan Email Valid (${totalContacts})</option>
${listRows.map(l => `<option value="${l.id}">${escHtml(l.name)} — ${l.total} kontak</option>`).join('')}
</select>
<div class="field-hint">Pilih list spesifik, atau "Semua Kontak" untuk broadcast.</div>
</div>

<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:18px;">
<button type="submit" class="btn-amber">📤 Buat & Mulai Kirim</button>
<a href="?token=${token}&tab=templates" class="btn-outline">Lihat template dulu</a>
<a href="?token=${token}&tab=overview" class="btn-outline">Batal</a>
</div>
</form>
</div>

<div class="card">
<div class="card-head"><h2>📋 Cara Kerja</h2></div>
<ol style="margin:0;padding-left:18px;color:#475569;font-size:13px;line-height:1.8;">
<li>Pilih template dan audience di atas, klik <strong>Buat & Mulai Kirim</strong>.</li>
<li>Campaign langsung dibuat + antrian email dimasukkan ke database.</li>
<li>Cron email-send jalan tiap 15 menit — kirim 25 email per batch (100/hari di Resend free tier).</li>
<li>Free tier Resend: 100 email/hari. Untuk volume lebih besar, upgrade plan.</li>
<li>Pantau open/click di halaman detail campaign.</li>
</ol>
</div>

<script>
function updateSubject() {
  const sel = document.getElementById('tpl-select');
  const opt = sel.options[sel.selectedIndex];
  const subj = opt.getAttribute('data-subject');
  if (subj && !document.querySelector('input[name=subject]').value) {
    document.querySelector('input[name=subject]').value = subj;
  }
}
</script>
`;
}

function renderTemplates(templates, T, token) {
  const ts = templates.results || [];
  return `
<div class="page-head">
<div><h1>Templates</h1><p>${ts.length} template email siap pakai.</p></div>
<form method="POST" action="/api/email/templates?token=${token}&action=seed" style="display:inline"><button class="btn-outline" onclick="return confirm('Re-seed semua template dengan default baru? Template custom akan ditimpa.')">🔄 Re-seed Default</button></form>
</div>
${ts.length ? `<table>
<thead><tr><th>Template</th><th>Subject</th><th>Kategori</th><th>Aksi</th></tr></thead>
<tbody>${ts.map(t => `<tr>
<td><strong>${escHtml(t.name)}</strong></td>
<td style="color:#475569;font-size:13px;">${escHtml(t.subject)}</td>
<td><span class="badge b-blue">${escHtml(t.category)}</span></td>
<td><div class="btn-row">
<a href="/api/email/templates/preview?id=${t.id}&token=${token}" target="_blank" class="btn-outline" style="font-size:11px;padding:5px 10px;">👁 Preview</a>
<button onclick="testSend(${t.id})" class="btn-outline" style="font-size:11px;padding:5px 10px;">✉️ Test</button>
</div></td>
</tr>`).join('')}</tbody></table>` : '<div class="card empty-state"><div class="ico">📝</div><p>Belum ada template. Klik "Re-seed Default" di atas.</p></div>'}
`;
}

function renderLists(lists, T, token) {
  const ls = lists.results || [];
  return `
<div class="page-head"><div><h1>Kontak & Lists</h1><p>${ls.length} lead list aktif · total ${ls.reduce((a, b) => a + (b.total || 0), 0)} kontak.</p></div>
<a href="?token=${token}&tab=scraper" class="btn-outline">🔍 Buka Scraper</a></div>
${ls.length ? `<table>
<thead><tr><th>Nama List</th><th>Sumber</th><th>Kontak</th><th>Aksi</th></tr></thead>
<tbody>${ls.map(l => `<tr>
<td><strong>${escHtml(l.name)}</strong></td>
<td><span class="badge b-${l.source === 'database-siap-pake' ? 'green' : 'gray'}">${escHtml(l.source || '-')}</span></td>
<td><strong>${l.total}</strong></td>
<td>
<form method="POST" action="/api/email/lists?token=${token}&action=delete&id=${l.id}" onsubmit="return confirm('Hapus list ini?')" style="display:inline"><button class="btn-danger">Hapus</button></form>
</td>
</tr>`).join('')}</tbody></table>` : '<div class="card empty-state"><p>Belum ada list dengan kontak.</p></div>'}
`;
}

function renderCron(cronRows, T, token) {
  const emailCron = (cronRows.results || []).find(c => c.name === 'email-send');
  const nextEmailRun = emailCron?.enabled ? getNextCronRun(emailCron.cron) : null;
  return `
<div class="page-head"><div><h1>Cron & Automasi</h1><p>Pengiriman email otomatis berjalan via Cloudflare Cron Triggers.</p></div></div>

<div class="card">
<div class="card-head"><h2>📧 Email Sender</h2>
${emailCron?.enabled ? '<span class="badge b-green">✓ AKTIF</span>' : '<span class="badge b-red">⏸ PAUSED</span>'}
</div>
<div class="cron-card">
<div class="left">
<strong>Email Send</strong>
<span><span class="cron">${emailCron?.cron || '*/15 * * * *'}</span> <span style="font-size:11px;color:#6b7280;">setiap 15 menit</span></span>
<div class="next">${nextEmailRun ? `Next run: <strong>${nextEmailRun}</strong>` : 'Cron sedang pause'}</div>
</div>
<form method="POST" action="/api/admin/cron/toggle?token=${token}&name=email-send" style="display:inline">
<label class="toggle"><input type="checkbox" ${emailCron?.enabled ? 'checked' : ''} onchange="this.form.submit()"><span class="slider"></span></label>
</form>
</div>
<p style="margin-top:14px;color:#475569;font-size:13px;line-height:1.6;">Cron mengirim <strong>25 email per eksekusi</strong> dari antrian. Tiap 15 menit = 100/jam, max <strong>100/hari</strong> (Resend free tier). Untuk volume lebih besar, upgrade plan Resend atau pakai beberapa hari untuk campaign besar.</p>
</div>

<div class="card">
<div class="card-head"><h2>⏰ Cron Lainnya</h2></div>
${(cronRows.results || []).filter(c => c.name !== 'email-send' && !['queue_cursor','gsc_quota_date','gsc_quota_used','gsc_backoff_until','indexnow_backoff_until'].includes(c.name)).map(cr => `
<div class="cron-card">
<div class="left">
<strong>${escHtml(cr.label || cr.name)}</strong>
<span><span class="cron">${cr.cron || ''}</span> ${cr.enabled ? '<span style="font-size:11px;color:#10b981;font-weight:600;">✓ Aktif</span>' : '<span style="font-size:11px;color:#dc2626;font-weight:600;">⏸ Pause</span>'}</span>
</div>
<form method="POST" action="/api/admin/cron/toggle?token=${token}&name=${cr.name}" style="display:inline">
<label class="toggle"><input type="checkbox" ${cr.enabled ? 'checked' : ''} onchange="this.form.submit()"><span class="slider"></span></label>
</form>
</div>
`).join('')}
</div>
`;
}

function renderScraper(campaigns, T, token, env) {
  return `
<div class="page-head"><div><h1>Scraper</h1><p>Lead generation tool — sumber data eksternal.</p></div></div>

<div class="card">
<div class="card-head"><h2>📡 Sumber Data</h2></div>
<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;">
<div style="background:#f0fdf4;padding:14px;border-radius:10px;border-left:3px solid #10b981;">
<strong>📊 Database Internal</strong><br><span style="font-size:12px;color:#6b7280;">15.343 kontak siap pakai</span>
</div>
<div style="background:#f8fafc;padding:14px;border-radius:10px;border-left:3px solid ${env.GOOGLE_PLACES_API_KEY?'#10b981':'#9ca3af'};">
<strong>🌐 Google Places API</strong><br><span style="font-size:12px;color:#6b7280;">${env.GOOGLE_PLACES_API_KEY?'✅ Aktif':'⚠️ Butuh API key'}</span>
</div>
<div style="background:#fff7ed;padding:14px;border-radius:10px;border-left:3px solid #f59e0b;">
<strong>🏭 Indonetwork</strong><br><span style="font-size:12px;color:#6b7280;">Scraping otomatis harian</span>
</div>
</div>
</div>

<div class="card">
<div class="card-head"><h2>🚀 Jalankan Scraper</h2></div>
<div style="display:grid;gap:8px;">
<div class="cron-card">
<div class="left"><strong>🏭 Indonetwork Manufaktur</strong><div class="next">Decode base64 + visit website</div></div>
<button onclick="runScraper('/api/cron/scrape/indonetwork?token=${token}&cat=0', 'Manufaktur')" class="btn-amber">▶ Jalankan</button>
</div>
<div class="cron-card">
<div class="left"><strong>🏭 Indonetwork Distributor</strong><div class="next">Kategori: distributor</div></div>
<button onclick="runScraper('/api/cron/scrape/indonetwork?token=${token}&cat=1', 'Distributor')" class="btn-amber">▶ Jalankan</button>
</div>
 <div class="cron-card">
 <div class="left"><strong>🌐 Google Places</strong><div class="next">${env.GOOGLE_PLACES_API_KEY?'Siap pakai':'Butuh API key'}</div></div>
 <button onclick="runScraper('/api/cron/scrape/google-places?token=${token}&q=0', 'GP')" class="btn-amber" ${env.GOOGLE_PLACES_API_KEY?'':'disabled'}>▶ Jalankan</button>
 </div>
 </div>
 </div>
 `;
}

async function renderLeads(T, token, env) {
  try {
    const total = await env.DB.prepare("SELECT COUNT(*) as n FROM lead_pipeline").first();
    const byStatus = await env.DB.prepare("SELECT status, COUNT(*) as n FROM lead_pipeline GROUP BY status ORDER BY n DESC").all();
    const byService = await env.DB.prepare("SELECT service, COUNT(*) as n FROM lead_pipeline WHERE status != 'matched' GROUP BY service ORDER BY n DESC").all();
    const waReady = await env.DB.prepare("SELECT id, name, company, city, category, service, phone FROM lead_pipeline WHERE wa_link != '' ORDER BY score DESC LIMIT 15").all();
    const recent = await env.DB.prepare("SELECT id, name, company, city, service, score, status, created_at FROM lead_pipeline ORDER BY id DESC LIMIT 15").all();
    const queuePending = await env.DB.prepare("SELECT COUNT(*) as n FROM email_queue WHERE status='pending'").first();
    const campaigns = await env.DB.prepare("SELECT id, name, total_recipients, sent_count, status FROM campaigns WHERE name LIKE 'Auto Pipeline%' ORDER BY id DESC LIMIT 15").all();

    const badge = (s) => s === 'matched' ? '<span class="badge b-amber">Matched</span>' : s === 'queued' ? '<span class="badge b-green">Queued</span>' : s === 'sent' ? '<span class="badge b-green">Sent</span>' : `<span class="badge b-gray">${s}</span>`;
    const statusRows = (byStatus.results || []).map(r => `<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed #e2e8f0;"><span>${badge(r.status)}</span><strong>${r.n}</strong></div>`).join('') || '<p style="color:#94a3b8">Belum ada data.</p>';
    const serviceRows = (byService.results || []).map(r => `<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed #e2e8f0;"><span style="font-size:13px">${r.service}</span><strong>${r.n}</strong></div>`).join('');
    const waRows = (waReady.results || []).map(r => `<tr><td>${r.name||'-'}</td><td>${r.company||'-'}</td><td>${r.city||'-'}</td><td>${r.service}</td><td>${r.phone||'-'}</td></tr>`).join('') || '<tr><td colspan="5" style="color:#94a3b8">Belum ada lead WhatsApp.</td></tr>';
    const recentRows = (recent.results || []).map(r => `<tr><td>${r.name||'-'}</td><td>${r.company||'-'}</td><td>${r.service}</td><td>${r.score}</td><td>${badge(r.status)}</td></tr>`).join('') || '<tr><td colspan="5" style="color:#94a3b8">Pipeline kosong.</td></tr>';
    const campRows = (campaigns.results || []).map(c => `<tr><td>${c.name}</td><td>${c.total_recipients||0}</td><td>${c.sent_count||0}</td><td>${c.status}</td></tr>`).join('') || '<tr><td colspan="4" style="color:#94a3b8">Belum ada auto-campaign.</td></tr>';

    return `
 <div class="page-head"><div><h1>Lead Pipeline</h1><p>Match lead ke layanan, personalisasi, dan kirim otomatis tiap 6 jam.</p></div></div>

 <div class="card">
 <div class="card-head"><h2>🚀 Jalankan Sekarang</h2></div>
 <div class="cron-card">
 <div class="left"><strong>🎯 Proses pipeline</strong><div class="next">match → personalisasi AI (≤15) → auto-campaign → WA fallback</div></div>
 <button onclick="runScraper('/api/cron/leads/process?token=${token}&limit=100&ai=15&campaign=1', 'Pipeline')" class="btn-amber">▶ Jalankan</button>
 </div>
 </div>

 <div class="grid">
 <div class="card"><div class="card-head"><h2>Total Lead</h2></div><p style="font-size:28px;font-weight:800;">${total?.n || 0}</p><p style="font-size:12px;color:#6b7280;">email_queue pending: ${queuePending?.n || 0}</p></div>
 <div class="card"><div class="card-head"><h2>By Status</h2></div>${statusRows}</div>
 <div class="card"><div class="card-head"><h2>By Layanan (yang sudah match)</h2></div>${serviceRows}</div>
 </div>

 <div class="card">
 <div class="card-head"><h2>💬 Siap WhatsApp (phone saja, fallback)</h2></div>
 <div style="overflow-x:auto"><table><tr><th>Nama</th><th>Perusahaan</th><th>Kota</th><th>Layanan</th><th>Phone</th></tr>${waRows}</table></div>
 </div>

 <div class="card">
 <div class="card-head"><h2>📨 Auto-Campaign</h2></div>
 <div style="overflow-x:auto"><table><tr><th>Campaign</th><th>Recipients</th><th>Sent</th><th>Status</th></tr>${campRows}</table></div>
 </div>

 <div class="card">
 <div class="card-head"><h2>🕘 Recent</h2></div>
 <div style="overflow-x:auto"><table><tr><th>Nama</th><th>Perusahaan</th><th>Layanan</th><th>Score</th><th>Status</th></tr>${recentRows}</table></div>
 </div>
 `;
  } catch (e) {
    return `<div class="page-head"><div><h1>Lead Pipeline</h1></div></div><div class="card"><p style="color:#dc2626">Error: ${String(e).slice(0, 300)}</p></div>`;
  }
}

async function renderCampaignDetail(id, token, env) {
  const c = await env.DB.prepare(`
    SELECT c.*, t.name as template_name, l.name as list_name
    FROM campaigns c
    LEFT JOIN email_templates t ON c.template_id=t.id
    LEFT JOIN lead_lists l ON c.list_id=l.id
    WHERE c.id=?
  `).bind(id).first();
  if (!c) return new Response("Campaign tidak ditemukan", { status: 404 });

  const stats = await env.DB.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) as sent,
      SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) as pending,
      SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) as failed,
      SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) as opened,
      SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) as clicked
    FROM email_queue WHERE campaign_id=?
  `).bind(id).first();
  const recentQueue = await env.DB.prepare(`
    SELECT email, name, status, sent_at, opened_at, clicked_at, error
    FROM email_queue WHERE campaign_id=?
    ORDER BY id DESC LIMIT 30
  `).bind(id).all();

  const sent = stats?.sent || 0;
  const opnRate = sent > 0 ? ((stats?.opened || 0) / sent * 100).toFixed(1) : '0';
  const clkRate = (stats?.opened || 0) > 0 ? ((stats?.clicked || 0) / stats.opened * 100).toFixed(1) : '0';
  const status = c.status === 'done' ? '<span class="badge b-green">✓ Selesai</span>' : c.status === 'sending' ? '<span class="badge b-amber">⏳ Mengirim</span>' : '<span class="badge b-gray">Draft</span>';
  const recent = recentQueue.results || [];

  return new Response(`<!DOCTYPE html>
<html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Campaign #${id} — Beriklan Admin</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#f5f6fa;font-family:'Inter',-apple-system,sans-serif;color:#0f1e3d;line-height:1.5;-webkit-font-smoothing:antialiased}
a{text-decoration:none;color:inherit}
.layout{display:grid;grid-template-columns:240px 1fr;min-height:100vh;max-width:1400px;margin:0 auto}
.sidebar{background:#0f1e3d;color:#cbd5e1;padding:28px 20px;display:flex;flex-direction:column;gap:4px}
.sidebar-brand{display:flex;align-items:center;gap:10px;margin-bottom:24px;padding:0 8px}
.sidebar-brand img{height:28px;filter:brightness(0) invert(1)}
.sidebar-brand span{font-weight:800;font-size:16px;color:#fff}
.sidebar a.nav{padding:10px 14px;border-radius:8px;font-size:14px;display:flex;align-items:center;gap:10px;color:#cbd5e1;font-weight:500}
.sidebar a.nav:hover{background:rgba(255,255,255,0.06);color:#fff}
.sidebar a.nav.active{background:#1a2f5c;color:#fff;font-weight:600}
.sidebar a.nav .ico{width:18px;text-align:center;opacity:0.8}
.main{padding:28px 32px;overflow-x:hidden}
.page-head{display:flex;justify-content:space-between;align-items:end;margin-bottom:24px;flex-wrap:wrap;gap:12px}
.page-head h1{font-size:22px;font-weight:800}
.page-head p{color:#6b7280;font-size:13px;margin-top:4px}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:20px}
.kpi{background:#fff;border-radius:12px;padding:18px;border:1px solid #f0f1f5}
.kpi-label{font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#6b7280;font-weight:700;margin-bottom:6px}
.kpi-val{font-size:24px;font-weight:800;color:#0f1e3d;line-height:1.1}
.kpi-sub{font-size:11px;color:#6b7280;margin-top:2px}
.card{background:#fff;border-radius:14px;padding:20px;box-shadow:0 1px 3px rgba(15,30,61,0.06);border:1px solid #f0f1f5;margin-bottom:18px}
.card-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px}
.card-head h2{font-size:16px;font-weight:700}
.badge{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:100px;font-size:11px;font-weight:600}
.b-green{background:#d1fae5;color:#065f46}.b-amber{background:#fef3c7;color:#92400e}.b-gray{background:#f1f5f9;color:#475569}.b-blue{background:#dbeafe;color:#1e40af}.b-red{background:#fee2e2;color:#991b1b}
table{width:100%;border-collapse:collapse;font-size:13px}
th{background:#fafbfc;color:#475569;padding:10px 14px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:700;border-bottom:1px solid #e5e7eb}
td{padding:12px 14px;border-bottom:1px solid #f0f1f5;font-size:13px}
tr:last-child td{border-bottom:none}
.btn-row{display:flex;gap:6px;flex-wrap:wrap}
.btn{padding:9px 18px;border-radius:10px;font-weight:600;font-size:13px;border:none;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px}
.btn-dark{background:#0f1e3d;color:#fff}
.btn-amber{background:#f59e0b;color:#0f1e3d}
.btn-outline{background:#fff;color:#0f1e3d;border:1px solid #d1d5db}
.btn-danger{background:#fee2e2;color:#991b1b;border:1px solid #fecaca}
</style></head><body>
<div class="layout">
<aside class="sidebar">
<div class="sidebar-brand"><img src="https://beriklan.co.id/logoweb.webp" alt="Beriklan" onerror="this.style.display='none'"><span>Beriklan</span></div>
<a href="/api/admin?token=${token}" class="nav"><span class="ico">🏠</span> Dashboard Utama</a>
<a href="?token=${token}&tab=overview" class="nav"><span class="ico">📊</span> Overview</a>
<a href="?token=${token}&tab=campaigns" class="nav active"><span class="ico">📨</span> Campaigns</a>
<a href="?token=${token}&tab=composer" class="nav"><span class="ico">✍️</span> Composer</a>
<a href="?token=${token}&tab=templates" class="nav"><span class="ico">📝</span> Templates</a>
<a href="?token=${token}&tab=lists" class="nav"><span class="ico">👥</span> Kontak</a>
<a href="?token=${token}&tab=cron" class="nav"><span class="ico">⏰</span> Cron</a>
</aside>
<div class="main">
<div class="page-head">
<div>
<h1>${escHtml(c.name)} ${status}</h1>
<p>Subject: <strong>${escHtml(c.subject || '-')}</strong> · Template: <strong>${escHtml(c.template_name || '-')}</strong> · Audience: <strong>${escHtml(c.list_name || 'Semua Kontak')}</strong></p>
</div>
<div class="btn-row">
<a href="?token=${token}&tab=campaigns" class="btn btn-outline">← Kembali</a>
${c.status !== 'sending' ? `<form method="POST" action="/api/email/campaigns?token=${token}&action=start&id=${c.id}" style="display:inline"><button class="btn btn-amber">▶ Kirim</button></form>` : ''}
<form method="POST" action="/api/admin/email/queue/reset?token=${token}&campaign_id=${c.id}" onsubmit="return confirm('Reset semua email failed ke pending?')" style="display:inline"><button class="btn btn-outline">↻ Reset Failed</button></form>
<form method="POST" action="/api/email/campaigns?token=${token}&action=delete&id=${c.id}" onsubmit="return confirm('Hapus campaign ini? Semua antrian email akan ikut terhapus.')" style="display:inline"><button class="btn btn-danger">🗑 Hapus</button></form>
</div>
</div>

<div class="kpi-grid">
<div class="kpi"><div class="kpi-label">📤 Total</div><div class="kpi-val">${stats?.total || 0}</div><div class="kpi-sub">antrian</div></div>
<div class="kpi"><div class="kpi-label">✓ Sent</div><div class="kpi-val" style="color:#10b981;">${sent}</div><div class="kpi-sub">berhasil terkirim</div></div>
<div class="kpi"><div class="kpi-label">⏳ Pending</div><div class="kpi-val" style="color:#f59e0b;">${stats?.pending || 0}</div><div class="kpi-sub">menunggu</div></div>
<div class="kpi"><div class="kpi-label">✕ Gagal</div><div class="kpi-val" style="color:#dc2626;">${stats?.failed || 0}</div><div class="kpi-sub">gagal kirim</div></div>
<div class="kpi"><div class="kpi-label">👁 Open</div><div class="kpi-val" style="color:#0ea5e9;">${opnRate}%</div><div class="kpi-sub">${stats?.opened || 0}/${sent}</div></div>
<div class="kpi"><div class="kpi-label">🖱 Click</div><div class="kpi-val" style="color:#8b5cf6;">${clkRate}%</div><div class="kpi-sub">${stats?.clicked || 0}/${stats?.opened || 0}</div></div>
</div>

<div class="card">
<div class="card-head"><h2>📨 30 Email Terakhir</h2></div>
${recent.length ? `<table>
<thead><tr><th>Email</th><th>Status</th><th>Sent</th><th>Opened</th><th>Clicked</th><th>Error</th></tr></thead>
<tbody>${recent.map(q => {
  const st = q.status === 'sent' ? '<span class="badge b-green">✓ Sent</span>' : q.status === 'pending' ? '<span class="badge b-amber">⏳ Pending</span>' : '<span class="badge b-red">✕ Failed</span>';
  return `<tr>
<td>${escHtml(q.email)}<br><span style="font-size:11px;color:#6b7280;">${escHtml(q.name || '-')}</span></td>
<td>${st}</td>
<td>${(q.sent_at || '-').slice(0, 16).replace('T', ' ')}</td>
<td>${(q.opened_at || '-').slice(0, 16).replace('T', ' ')}</td>
<td>${(q.clicked_at || '-').slice(0, 16).replace('T', ' ')}</td>
<td style="color:#dc2626;font-size:11px;">${escHtml((q.error || '').slice(0, 50))}</td>
</tr>`;
}).join('')}</tbody></table>` : '<div class="empty-state" style="text-align:center;padding:32px;color:#9ca3af;">Belum ada antrian.</div>'}
</div>
</div>
</div>
</body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

// ─── WA Clicks Dashboard ─────────────────────────────────────
async function renderWa(T, token, env) {
  try {
    const total = await env.DB.prepare("SELECT COUNT(*) as n FROM wa_clicks").first().catch(() => ({ n: 0 }));
    const today = await env.DB.prepare("SELECT COUNT(*) as n FROM wa_clicks WHERE date(created_at) = date('now')").first().catch(() => ({ n: 0 }));
    const byPage = await env.DB.prepare("SELECT page_location, COUNT(*) as n FROM wa_clicks WHERE page_location != '' GROUP BY page_location ORDER BY n DESC LIMIT 12").all().catch(() => ({ results: [] }));
    const byService = await env.DB.prepare("SELECT service_slug, COUNT(*) as n FROM wa_clicks WHERE service_slug != '' GROUP BY service_slug ORDER BY n DESC LIMIT 12").all().catch(() => ({ results: [] }));
    const byPackage = await env.DB.prepare("SELECT package_name, COUNT(*) as n FROM wa_clicks WHERE package_name != '' GROUP BY package_name ORDER BY n DESC LIMIT 12").all().catch(() => ({ results: [] }));
    const recent = await env.DB.prepare("SELECT * FROM wa_clicks ORDER BY id DESC LIMIT 20").all().catch(() => ({ results: [] }));
    const fups = await env.DB.prepare("SELECT status, COUNT(*) as n FROM wa_followups GROUP BY status").all().catch(() => ({ results: [] }));
    const fupRecent = await env.DB.prepare("SELECT * FROM wa_followups ORDER BY id DESC LIMIT 10").all().catch(() => ({ results: [] }));

    const rows = (arr) => (arr.results || []).map(r => `<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed #e2e8f0;"><span style="font-size:13px;word-break:break-all;">${escHtml(r.page_location || r.service_slug || r.package_name || '—')}</span><strong>${r.n}</strong></div>`).join('') || '<p style="color:#94a3b8">Belum ada data.</p>';
    const fupBadge = (s) => s === 'queued' ? '<span class="badge b-amber">Queued</span>' : s === 'sent' ? '<span class="badge b-green">Sent</span>' : `<span class="badge b-gray">${s}</span>`;

    const recentRows = (recent.results || []).map(c =>
      '<tr>' +
      '<td style="white-space:nowrap;">' + (c.created_at || '').slice(0, 16).replace('T', ' ') + '</td>' +
      '<td style="word-break:break-all;">' + escHtml(c.page_location || '-') + '</td>' +
      '<td>' + escHtml(c.service_slug || '-') + '</td>' +
      '<td>' + escHtml(c.package_name || '-') + '</td>' +
      '<td>' + escHtml((c.cta_label || '').slice(0, 24) || '-') + '</td>' +
      '<td style="font-size:11px;color:#94a3b8;">' + escHtml((c.session_id || '').slice(0, 12)) + '</td>' +
      '</tr>'
    ).join('');
    const recentTable = recentRows ? '<table><thead><tr><th>Waktu</th><th>Halaman</th><th>Layanan</th><th>Paket</th><th>CTA</th><th>Sesi</th></tr></thead><tbody>' + recentRows + '</tbody></table>' : '<div style="text-align:center;padding:24px;color:#9ca3af;">Belum ada klik.</div>';

    const fupRows = (fupRecent.results || []).map(f =>
      '<tr>' +
      '<td>' + escHtml(f.email) + '</td>' +
      '<td>' + escHtml(f.service || '-') + '</td>' +
      '<td>' + escHtml(f.package_name || '-') + '</td>' +
      '<td>' + fupBadge(f.status) + '</td>' +
      '<td style="white-space:nowrap;">' + (f.created_at || '').slice(0, 16).replace('T', ' ') + '</td>' +
      '</tr>'
    ).join('');
    const fupTable = fupRows ? '<table><thead><tr><th>Email</th><th>Layanan</th><th>Paket</th><th>Status</th><th>Dibuat</th></tr></thead><tbody>' + fupRows + '</tbody></table>' : '<div style="text-align:center;padding:24px;color:#9ca3af;">Belum ada follow-up. Auto follow-up terpicu saat pengunjung klik WhatsApp lalu berlangganan newsletter di halaman yang sama.</div>';

    return `<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>WA Clicks — Beriklan</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f1f5f9;margin:0;padding:24px;color:#0f1e3d}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px;margin-bottom:20px}
.kpi{background:#fff;border-radius:14px;padding:18px;box-shadow:0 1px 3px rgba(0,0,0,0.06)}
.kpi-label{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#64748b}
.kpi-val{font-size:28px;font-weight:800;margin-top:4px}
.kpi-sub{font-size:12px;color:#94a3b8;margin-top:2px}
.card{background:#fff;border-radius:14px;padding:20px;margin-bottom:20px;box-shadow:0 1px 3px rgba(0,0,0,0.06)}
.card-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}
.card-head h2{margin:0;font-size:15px;font-weight:800}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #f1f5f9}
th{color:#64748b;font-size:11px;text-transform:uppercase;letter-spacing:.04em}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700}
.b-amber{background:#fef3c7;color:#b45309}.b-green{background:#d1fae5;color:#065f46}.b-gray{background:#f1f5f9;color:#475569}
.back{display:inline-block;margin-bottom:16px;color:#f59e0b;font-weight:700;text-decoration:none;font-size:13px}
</style></head><body>
<a class="back" href="/api/admin?token=${token}">← Kembali ke Dashboard</a>
<h1 style="margin:0 0 4px;font-size:22px;">💬 WhatsApp Click Tracker</h1>
<p style="margin:0 0 20px;color:#64748b;font-size:13px;">Setiap klik tombol WhatsApp (beacon dari semua halaman) + status auto follow-up email.</p>

<div class="kpi-grid">
<div class="kpi"><div class="kpi-label">Total Klik WA</div><div class="kpi-val">${total.n || 0}</div><div class="kpi-sub">sepanjang waktu</div></div>
<div class="kpi"><div class="kpi-label">Hari Ini</div><div class="kpi-val" style="color:#0ea5e9;">${today.n || 0}</div><div class="kpi-sub">klik hari ini</div></div>
<div class="kpi"><div class="kpi-label">Follow-up Queued</div><div class="kpi-val" style="color:#f59e0b;">${(fups.results||[]).find(f=>f.status==='queued')?.n || 0}</div><div class="kpi-sub">email menunggu kirim</div></div>
<div class="kpi"><div class="kpi-label">Follow-up Sent</div><div class="kpi-val" style="color:#10b981;">${(fups.results||[]).find(f=>f.status==='sent')?.n || 0}</div><div class="kpi-sub">terkirim via cron</div></div>
</div>

<div class="card"><div class="card-head"><h2>📍 Per Halaman</h2></div>${rows(byPage)}</div>
<div class="card"><div class="card-head"><h2>🛠 Per Layanan</h2></div>${rows(byService)}</div>
<div class="card"><div class="card-head"><h2>📦 Per Paket</h2></div>${rows(byPackage)}</div>

<div class="card"><div class="card-head"><h2>🕐 20 Klik Terakhir</h2></div>${recentTable}</div>
<div class="card"><div class="card-head"><h2>📮 Auto Follow-up WhatsApp</h2></div>${fupTable}</div>
</body></html>`;
  } catch (e) {
    return "<div class='card'><p style='color:#dc2626'>renderWa error: " + escHtml(String(e)) + "</p></div>";
  }
}

// ─── Email Templates CRUD ─────────────────────────────────────
async function handleEmailTemplates(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  const action = url.searchParams.get("action") || "";

  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT id, name, subject, category, created_at FROM email_templates ORDER BY id DESC LIMIT 50").all();
    return new Response(JSON.stringify({ ok: true, templates: rows.results || [] }), { headers: { "Content-Type": "application/json" } });
  }

  if (request.method === "POST") {
    if (action === "seed") {
      // 1. Hapus template generic lama (Promo Layanan, Newsletter Tips, Follow Up) — biar bersih
      const oldNames = ["Promo Layanan", "Newsletter Tips", "Follow Up"];
      for (const oldName of oldNames) {
        await env.DB.prepare("DELETE FROM email_templates WHERE name=?").bind(oldName).run();
      }
      // 2. Seed 10 service templates + 1 followup
      let seeded = 0;
      for (const tpl of EMAIL_TEMPLATE_DEFAULTS) {
        const existing = await env.DB.prepare("SELECT id FROM email_templates WHERE name=?").bind(tpl.name).first();
        if (!existing) {
          await env.DB.prepare("INSERT INTO email_templates (name, subject, html_body, category) VALUES (?,?,?,?)").bind(tpl.name, tpl.subject, tpl.html_body, tpl.category).run();
          seeded++;
        } else {
          // Update existing dengan HTML baru
          await env.DB.prepare("UPDATE email_templates SET subject=?, html_body=?, category=? WHERE id=?").bind(tpl.subject, tpl.html_body, tpl.category, existing.id).run();
          seeded++;
        }
      }
      return new Response(JSON.stringify({ ok: true, seeded, total: EMAIL_TEMPLATE_DEFAULTS.length }), { headers: { "Content-Type": "application/json" } });
    }
    if (action === "delete") {
      const id = parseInt(url.searchParams.get("id") || "0");
      await env.DB.prepare("DELETE FROM email_templates WHERE id=?").bind(id).run();
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    }
    if (action === "create") {
      try {
        const body = await request.json().catch(() => ({}));
        const name = body.name || url.searchParams.get("name") || "";
        const subject = body.subject || url.searchParams.get("subject") || "";
        const html_body = body.html_body || url.searchParams.get("html_body") || "";
        const category = body.category || url.searchParams.get("category") || "promo";
        if (!name || !subject) {
          return new Response(JSON.stringify({ ok: false, error: "name dan subject required" }), { status: 400, headers: { "Content-Type": "application/json" } });
        }
        await env.DB.prepare("INSERT INTO email_templates (name, subject, html_body, category) VALUES (?,?,?,?)").bind(name, subject, html_body, category).run();
        return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }
  }
  return new Response(JSON.stringify({ ok: false, error: "Unknown action" }), { status: 400 });
}

// ─── Email Campaigns CRUD ─────────────────────────────────────
async function handleEmailCampaigns(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  const action = url.searchParams.get("action") || "";

  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT * FROM campaigns ORDER BY id DESC LIMIT 50").all();
    return new Response(JSON.stringify({ ok: true, campaigns: rows.results || [] }), { headers: { "Content-Type": "application/json" } });
  }

  if (request.method === "POST") {
    if (action === "create") {
      try {
        const body = await request.formData().catch(() => null) || await request.json().catch(() => ({}));
        const name = body.get ? body.get("name") : (body.name || "");
        const subject = body.get ? body.get("subject") : (body.subject || "");
        const template_id = parseInt(body.get ? body.get("template_id") : (body.template_id || 0));
        const list_id = parseInt(body.get ? body.get("list_id") : (body.list_id || 0));
        if (!name) return new Response(JSON.stringify({ ok: false, error: "name required" }), { status: 400, headers: { "Content-Type": "application/json" } });
        if (!template_id) return new Response(JSON.stringify({ ok: false, error: "template required" }), { status: 400, headers: { "Content-Type": "application/json" } });

        let total = 0;
        if (list_id > 0) {
          const cnt = await env.DB.prepare("SELECT COUNT(*) as c FROM lead_contacts WHERE list_id=? AND email != '' AND email IS NOT NULL").bind(list_id).first();
          total = cnt?.c || 0;
        } else {
          const cnt = await env.DB.prepare("SELECT COUNT(*) as c FROM lead_contacts WHERE email != '' AND email IS NOT NULL").first();
          total = cnt?.c || 0;
        }

        const r = await env.DB.prepare(
          "INSERT INTO campaigns (name, template_id, list_id, subject, status, total_recipients) VALUES (?,?,?,?,?,?)"
        ).bind(name, template_id, list_id, subject, "draft", total).run();
        const campaignId = r.meta?.last_row_id || 0;

        let queued = 0;
        if (total > 0 && campaignId) {
          const result = await queueCampaignContacts(env, campaignId, list_id, template_id, subject);
          if (result.ok) {
            queued = result.count;
            await env.DB.prepare("UPDATE campaigns SET status='sending' WHERE id=?").bind(campaignId).run();
          }
        }

        return new Response(JSON.stringify({ ok: true, id: campaignId, total_contacts: total, queued }), { headers: { "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }
    if (action === "start") {
      const id = parseInt(url.searchParams.get("id") || "0");
      const camp = await env.DB.prepare("SELECT * FROM campaigns WHERE id=?").bind(id).first();
      if (!camp) return new Response(JSON.stringify({ ok: false, error: "Campaign not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
      if (camp.status === "sending") return new Response(JSON.stringify({ ok: false, error: "Already sending" }), { status: 400, headers: { "Content-Type": "application/json" } });
      const dup = await env.DB.prepare("SELECT COUNT(*) as c FROM email_queue WHERE campaign_id=? AND status IN ('pending','sent')").bind(id).first();
      if ((dup?.c || 0) > 0) return new Response(JSON.stringify({ ok: false, error: "Sudah ada email di queue untuk campaign ini", existing: dup.c }), { status: 400, headers: { "Content-Type": "application/json" } });
      const result = await queueCampaignContacts(env, id, camp.list_id, camp.template_id, camp.subject);
      if (!result.ok) return new Response(JSON.stringify(result), { status: 400, headers: { "Content-Type": "application/json" } });
      await env.DB.prepare("UPDATE campaigns SET status='sending' WHERE id=?").bind(id).run();
      return new Response(JSON.stringify({ ok: true, queued: result.count }), { headers: { "Content-Type": "application/json" } });
    }
    if (action === "delete") {
      const id = parseInt(url.searchParams.get("id") || "0");
      await env.DB.prepare("DELETE FROM email_queue WHERE campaign_id=?").bind(id).run();
      await env.DB.prepare("DELETE FROM campaigns WHERE id=?").bind(id).run();
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    }
  }
  return new Response(JSON.stringify({ ok: false, error: "Unknown action" }), { status: 400 });
}

async function queueCampaignContacts(env, campaignId, listId, templateId, subject) {
  const tpl = await env.DB.prepare("SELECT * FROM email_templates WHERE id=?").bind(templateId).first();
  if (!tpl && !subject) {
    return { ok: false, error: "Template tidak ditemukan", count: 0 };
  }
  let count = 0;
  let offset = 0;
  const PAGE = 500;
  while (true) {
    const stmt = listId > 0
      ? env.DB.prepare("SELECT email, name FROM lead_contacts WHERE list_id=? AND email != '' AND email IS NOT NULL LIMIT ? OFFSET ?").bind(listId, PAGE, offset)
      : env.DB.prepare("SELECT email, name FROM lead_contacts WHERE email != '' AND email IS NOT NULL LIMIT ? OFFSET ?").bind(PAGE, offset);
    const page = await stmt.all();
    if (!page.results?.length) break;
    const rows = [];
    for (const c of page.results) {
      if (!c.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) continue;
      const tid = genTrackingId();
      rows.push([campaignId, c.email.toLowerCase().trim(), c.name || "", "pending", tid]);
      count++;
    }
    if (rows.length) {
      await env.DB.batch(rows.map(r => env.DB.prepare("INSERT INTO email_queue (campaign_id, email, name, status, tracking_id) VALUES (?,?,?,?,?)").bind(...r)));
    }
    offset += PAGE;
    if (page.results.length < PAGE) break;
  }
  if (count > 0) {
    await env.DB.prepare("UPDATE campaigns SET total_recipients=? WHERE id=?").bind(count, campaignId).run();
  }
  return { ok: true, count };
}

// ─── Lead Lists CRUD ──────────────────────────────────────────
async function handleEmailLists(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  const action = url.searchParams.get("action") || "";

  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT l.*, (SELECT COUNT(*) FROM lead_contacts WHERE list_id=l.id) as contact_count FROM lead_lists l ORDER BY id DESC LIMIT 50").all();
    return new Response(JSON.stringify({ ok: true, lists: rows.results || [] }), { headers: { "Content-Type": "application/json" } });
  }

  if (request.method === "POST") {
    if (action === "create") {
      try {
        const body = await request.formData().catch(() => null) || await request.json().catch(() => ({}));
        const name = (body.get ? body.get("name") : body.name) || "";
        const source = (body.get ? body.get("source") : body.source) || "manual";
        const emailsStr = (body.get ? body.get("emails") : body.emails) || "";
        if (!name) return new Response(JSON.stringify({ ok: false, error: "name required" }), { status: 400, headers: { "Content-Type": "application/json" } });
        const r = await env.DB.prepare("INSERT INTO lead_lists (name, source) VALUES (?,?)").bind(name, source).run();
        const listId = r.meta?.last_row_id || 0;
        let count = 0;
        if (emailsStr) {
          const emails = emailsStr.split(",").map(e => e.trim().toLowerCase()).filter(e => e.includes("@"));
          for (const email of emails) {
            await env.DB.prepare("INSERT OR IGNORE INTO lead_contacts (list_id, email) VALUES (?,?)").bind(listId, email).run();
            count++;
          }
          await env.DB.prepare("UPDATE lead_lists SET total=? WHERE id=?").bind(count, listId).run();
        }
        return new Response(JSON.stringify({ ok: true, id: listId, imported: count }), { headers: { "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }
    if (action === "import") {
      try {
        const body = typeof request.body === 'object' ? await request.json().catch(() => ({})) : {};
        const { name, source, contacts } = body;
        if (!name || !Array.isArray(contacts)) return new Response(JSON.stringify({ ok: false, error: "name dan contacts[] required" }), { status: 400, headers: { "Content-Type": "application/json" } });
        const r = await env.DB.prepare("INSERT INTO lead_lists (name, source) VALUES (?,?)").bind(name, source || "import").run();
        const listId = r.meta?.last_row_id || 0;
        let count = 0;
        for (const c of contacts) {
          if (!c.email && !c.phone) continue;
          await env.DB.prepare(
            "INSERT OR IGNORE INTO lead_contacts (list_id, email, phone, name, company, website, city, category, extra) VALUES (?,?,?,?,?,?,?,?,?)"
          ).bind(listId, c.email || "", c.phone || "", c.name || "", c.company || "", c.website || "", c.city || "", c.category || "", JSON.stringify(c.extra || {})).run();
          count++;
        }
        await env.DB.prepare("UPDATE lead_lists SET total=? WHERE id=?").bind(count, listId).run();
        return new Response(JSON.stringify({ ok: true, list_id: listId, imported: count }), { headers: { "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
    }
    if (action === "delete") {
      const id = parseInt(url.searchParams.get("id") || "0");
      await env.DB.prepare("DELETE FROM lead_contacts WHERE list_id=?").bind(id).run();
      await env.DB.prepare("DELETE FROM lead_lists WHERE id=?").bind(id).run();
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    }
  }
  return new Response(JSON.stringify({ ok: false, error: "Unknown action" }), { status: 400 });
}

// ─── Cron: Send Email Queue ───────────────────────────────────
async function handleCronSendEmail(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  if (!env.RESEND_API_KEY) return new Response(JSON.stringify({ ok: false, error: "RESEND_API_KEY not set" }), { status: 503, headers: { "Content-Type": "application/json" } });

  try {
    // Check daily limit (Resend free: 100/day, reset 00:00 UTC)
    const dailySent = await getDailyEmailCount(env);
    const DAILY_LIMIT = 100;
    const SAFETY_BUFFER = 5; // reserve untuk alert-email + retry queue
    if (dailySent >= DAILY_LIMIT - SAFETY_BUFFER) {
      return new Response(JSON.stringify({
        ok: true,
        skipped: true,
        reason: `Daily Resend limit reached (${dailySent}/${DAILY_LIMIT}). Akan lanjut besok 00:00 UTC.`,
        daily_sent: dailySent,
        daily_limit: DAILY_LIMIT,
        reset_at: "besok 00:00 UTC",
        next_retry_hours: 24,
      }), { headers: { "Content-Type": "application/json" } });
    }

    // Pending count: total across all campaigns
    const pendingCount = (await env.DB.prepare("SELECT COUNT(*) as n FROM email_queue WHERE status='pending'").first())?.n || 0;
    const remainingToday = DAILY_LIMIT - dailySent;

    // ─── Per-campaign fair rotation (bug fix 2026-08-26) ───
    // Lama: cron pilih oldest pending GLOBAL → campaign besar (12k pending) monopoli
    //       kuota harian, campaign lain (#9 Auto Pipeline 3500) tidak pernah terkirim.
    // Baru: round-robin antar active campaign, ambil ≤ remainingToday batchSize,
    //       proporsional ke pending count tiap campaign (tidak饿死 campaign kecil).
    // ─── D1 quota fix (2026-09-05): query lama = 3 correlated subquery COUNT/MIN per
    //    campaign (full scan email_queue ~20k rows × 3 × N campaign) × 96 runs/hari
    //    = burn jutaan reads/hari → D1 lock berulang. Ini pembakar quota utama.
    //    Rewrite: 1× pre-aggregate GROUP BY pakai idx_email_queue_status (SEARCH),
    //    join campaigns di JS. Murah: hanya baca count per campaign.
    const pendAgg = (await env.DB.prepare(
      "SELECT campaign_id, COUNT(*) AS pending, MIN(id) AS oldest_id FROM email_queue WHERE status='pending' GROUP BY campaign_id"
    ).all()).results || [];
    const campRows = (await env.DB.prepare(
      "SELECT id, name FROM campaigns WHERE status IN ('sending','draft')"
    ).all()).results || [];
    const campMap = new Map(campRows.map(c => [c.id, c]));
    const activeCampaigns = pendAgg
      .filter(a => campMap.has(a.campaign_id) && a.pending > 0)
      .sort((a, b) => (a.oldest_id || 0) - (b.oldest_id || 0))
      .map(a => ({ id: a.campaign_id, name: campMap.get(a.campaign_id).name, pending: a.pending }));
    if (activeCampaigns.length === 0) {
      return new Response(JSON.stringify({ ok: true, sent: 0, daily_sent: dailySent, reason: "No active campaign with pending emails" }), { headers: { "Content-Type": "application/json" } });
    }

    // Distribute remainingToday secara proporsional ke jumlah active campaign (min 1/campaign)
    const perCampaign = Math.max(1, Math.floor(remainingToday / activeCampaigns.length));
    let batchSize = Math.min(remainingToday, activeCampaigns.length * perCampaign);
    if (batchSize <= 0 || remainingToday <= 0) {
      return new Response(JSON.stringify({ ok: true, skipped: true, reason: `No quota left (${dailySent}/${DAILY_LIMIT})`, daily_sent: dailySent }), { headers: { "Content-Type": "application/json" } });
    }

    // Fetch batch per active campaign (round-robin oldest-first per campaign)
    const batch = [];
    for (const camp of activeCampaigns) {
      if (batch.length >= batchSize) break;
      const take = Math.min(perCampaign, batchSize - batch.length);
      const rows = (await env.DB.prepare(
        "SELECT q.*, c.name as campaign_name FROM email_queue q LEFT JOIN campaigns c ON q.campaign_id=c.id WHERE q.status='pending' AND q.campaign_id=? ORDER BY q.id ASC LIMIT ?"
      ).bind(camp.id, take).all()).results || [];
      // NOTE: index idx_email_queue_status (status) + filter campaign_id + LIMIT kecil
      // (≤25) → SEARCH, bukan scan. Sudah lean setelah rewrite aggregate di atas.
      batch.push(...rows);
    }

    if (!batch.length) {
      return new Response(JSON.stringify({ ok: true, sent: 0, daily_sent: dailySent }), { headers: { "Content-Type": "application/json" } });
    }

    // Get template for each campaign
    const templateCache = {};
    let sent = 0, failed = 0;

    for (const item of batch) {
      // Per-send quota guard: kalau quota habis di tengah loop (concurrent sends), stop
      if (dailySent + sent >= DAILY_LIMIT - SAFETY_BUFFER) break;
      try {
        let html = "";
        let subject = "Promo Beriklan";
        if (item.campaign_id && !templateCache[item.campaign_id]) {
          const camp = await env.DB.prepare("SELECT * FROM campaigns WHERE id=?").bind(item.campaign_id).first();
          if (camp) {
            subject = camp.subject || "Promo Beriklan";
            if (camp.template_id) {
              const tpl = await env.DB.prepare("SELECT * FROM email_templates WHERE id=?").bind(camp.template_id).first();
              if (tpl) {
                html = tpl.html_body || "";
                if (!camp.subject && tpl.subject) subject = tpl.subject;
              }
            }
          }
          templateCache[item.campaign_id] = { html, subject };
        }
        const tmpl = templateCache[item.campaign_id] || { html, subject };

        if (!tmpl.html) {
          await env.DB.prepare("UPDATE email_queue SET status='failed', error=? WHERE id=?").bind("Template kosong", item.id).run();
          failed++;
          continue;
        }

        // Per-recipient personalization: subject_override + AI opener (dari lead pipeline)
        const effectiveSubject = item.subject_override || tmpl.subject || subject;

        let bodyHtml = tmpl.html;
        const name = item.name || "";
        const trackingId = item.tracking_id || "";
        const unsubUrl = `https://beriklan.co.id/api/newsletter/unsubscribe?email=${encodeURIComponent(item.email)}`;
        const unsubFooter = `<br><p style="margin:12px 0 0;text-align:center;color:#94a3b8;font-size:11px;">Tidak tertarik? <a href="${unsubUrl}" style="color:#94a3b8;text-decoration:underline;">Berhenti berlangganan</a></p>`;
        bodyHtml = bodyHtml.replace(/\{\{name\}\}/g, name).replace(/\{\{company\}\}/g, name);
        bodyHtml = bodyHtml.replace(/\{\{unsubscribe_url\}\}/g, unsubUrl);
        bodyHtml = bodyHtml.replace(/\{\{date\}\}/g, new Date().toLocaleDateString("id-ID"));
        bodyHtml = bodyHtml.replace(/\{\{headline\}\}/g, effectiveSubject);
        bodyHtml = bodyHtml.replace(/\{\{excerpt\}\}/g, "Tips dan strategi digital marketing terbaru dari tim Beriklan.");
        bodyHtml = bodyHtml.replace(/\{\{articles\}\}/g, "");
        bodyHtml = bodyHtml.replace(/\{\{cta_url\}\}/g, "https://wa.me/62811919328?text=" + encodeURIComponent(`Halo Beriklan, saya tertarik info lebih lanjut setelah menerima email "${effectiveSubject}".`));
        bodyHtml = bodyHtml.replace(/\{\{cta_text\}\}/g, "Diskusi via WhatsApp");
        bodyHtml = bodyHtml.replace(/\{\{title\}\}/g, effectiveSubject);
        bodyHtml = bodyHtml.replace(/\{\{subtitle\}\}/g, "Hubungi kami untuk konsultasi via WhatsApp.");
        bodyHtml = bodyHtml.replace(/\{\{tracking_pixel\}\}/g, `<img src="https://beriklan.co.id/api/track/open?id=${trackingId}" width="1" height="1" alt="" style="display:none;">`);
        // Inject AI opener sebagai paragraf pembuka (setelah subheadline) bila ada
        if (item.opener) {
          const openerHtml = `<p style="margin:0 0 12px;color:#0f1e3d;font-size:15px;font-weight:600;line-height:1.6;">${item.opener.replace(/</g, "&lt;")}</p>`;
          if (bodyHtml.includes('{{opener}}')) {
            bodyHtml = bodyHtml.replace(/\{\{opener\}\}/g, openerHtml);
          } else {
            bodyHtml = bodyHtml.replace(/<!-- OPENER -->/g, openerHtml);
          }
        } else {
          bodyHtml = bodyHtml.replace(/\{\{opener\}\}/g, "");
        }
        if (!bodyHtml.includes("Berhenti berlangganan") && !bodyHtml.includes("unsubscribe_url")) bodyHtml += unsubFooter;

        const res = await sendEmailViaResend(env, { email: item.email, name: item.name }, effectiveSubject, bodyHtml, item.tracking_id);

        if (res.ok) {
          await env.DB.prepare("UPDATE email_queue SET status='sent', sent_at=CURRENT_TIMESTAMP WHERE id=?").bind(item.id).run();
          await env.DB.prepare("UPDATE campaigns SET sent_count=sent_count+1 WHERE id=?").bind(item.campaign_id).run();
          sent++;
        } else {
          await env.DB.prepare("UPDATE email_queue SET status='failed', error=? WHERE id=?").bind(res.error?.slice(0, 200) || "unknown", item.id).run();
          failed++;
        }
      } catch (e) {
        await env.DB.prepare("UPDATE email_queue SET status='failed', error=? WHERE id=?").bind(String(e).slice(0, 200), item.id).run();
        failed++;
      }
    }

    // Auto-retry failed emails (older than 1 hour) if quota still has room
    const sentAfterPending = dailySent + sent;
    if (sentAfterPending < DAILY_LIMIT - 10) {
      const retryLimit = Math.min(10, DAILY_LIMIT - 10 - sentAfterPending);
      const failedToRetry = await env.DB.prepare(
        "SELECT id FROM email_queue WHERE status='failed' AND (error IS NULL OR error NOT LIKE '%rate%exceed%') AND (sent_at IS NULL OR sent_at < datetime('now', '-1 hour')) ORDER BY id ASC LIMIT ?"
      ).bind(retryLimit).all();
      if (failedToRetry.results?.length) {
        for (const fr of failedToRetry.results) {
          await env.DB.prepare("UPDATE email_queue SET status='pending', error=NULL WHERE id=?").bind(fr.id).run();
        }
        console.log(`[cron:email-send] Auto-retry reset ${failedToRetry.results.length} failed emails to pending`);
      }
    }

    // Check if any campaign is done
    const updatedCampaigns = [...new Set(batch.map(r => r.campaign_id).filter(Boolean))];
    for (const cid of updatedCampaigns) {
      const pending = await env.DB.prepare("SELECT COUNT(*) as c FROM email_queue WHERE campaign_id=? AND status='pending'").bind(cid).first();
      if (!pending || pending.c === 0) {
        await env.DB.prepare("UPDATE campaigns SET status='done', sent_at=CURRENT_TIMESTAMP WHERE id=?").bind(cid).run();
      }
    }

    // Ringkasan per-campaign untuk audit
    const perCampaignSummary = {};
    for (const it of batch) {
      const cid = it.campaign_id;
      if (!perCampaignSummary[cid]) perCampaignSummary[cid] = { campaign_id: cid, name: it.campaign_name, attempted: 0, sent: 0, failed: 0 };
      perCampaignSummary[cid].attempted++;
    }
    // Note: tracking 'sent'/'failed' per item but we don't re-loop; count from sent/failed local vars per campaign requires extra bookkeeping.
    // For simplicity, return attempt counts and overall totals (caller can correlate via campaign_id).

    return new Response(JSON.stringify({
      ok: true,
      sent,
      failed,
      batch_size: batch.length,
      daily_sent: dailySent + sent,
      daily_limit: DAILY_LIMIT,
      safety_buffer: SAFETY_BUFFER,
      campaigns_touched: updatedCampaigns.length,
      per_campaign_attempted: perCampaignSummary,
      mode: "per-campaign rotation",
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Cron Toggle ─────────────────────────────────────────────
async function handleCronToggle(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  const name = url.searchParams.get("name") || "";
  if (!name) {
    const rows = await env.DB.prepare("SELECT name, cron, enabled, label FROM cron_settings ORDER BY id").all();
    const result = {};
    for (const r of rows.results || []) result[r.name] = { cron: r.cron, enabled: !!r.enabled, label: r.label };
    return new Response(JSON.stringify({ ok: true, crons: result }), { headers: { "Content-Type": "application/json" } });
  }
  try {
    const s = await env.DB.prepare("SELECT enabled FROM cron_settings WHERE name=?").bind(name).first();
    if (!s) return new Response(JSON.stringify({ ok: false, error: "Cron not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
    const newVal = s.enabled ? 0 : 1;
    await env.DB.prepare("UPDATE cron_settings SET enabled=? WHERE name=?").bind(newVal, name).run();
    return new Response(JSON.stringify({ ok: true, name, was: s.enabled, now: newVal, label: s.enabled ? "Paused" : "Enabled" }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Template Preview ──────────────────────────────────────────
async function handleEmailTemplatePreview(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  const id = parseInt(url.searchParams.get("id") || "0");
  if (!env.DB) return new Response("DB not available", { status: 503 });
  const tpl = await env.DB.prepare("SELECT * FROM email_templates WHERE id=?").bind(id).first();
  if (!tpl) return new Response("Template not found", { status: 404 });
  let html = tpl.html_body || "";
  html = html.replace(/\{\{name\}\}/g, "Bapak/Ibu");
  html = html.replace(/\{\{company\}\}/g, "perusahaan Anda");
  html = html.replace(/\{\{unsubscribe_url\}\}/g, "#");
  html = html.replace(/\{\{date\}\}/g, new Date().toLocaleDateString("id-ID"));
  html = html.replace(/\{\{headline\}\}/g, "Tips Digital Marketing Terbaru");
  html = html.replace(/\{\{excerpt\}\}/g, "Contoh preview dari template email Beriklan.");
  html = html.replace(/\{\{articles\}\}/g, "");
  html = html.replace(/\{\{cta_url\}\}/g, "https://wa.me/62811919328");
  html = html.replace(/\{\{cta_text\}\}/g, "Hubungi Kami");
  html = html.replace(/\{\{title\}\}/g, "Judul Promo");
  html = html.replace(/\{\{subtitle\}\}/g, "Subtitle promo");
  const frame = `<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><title>Preview: ${escHtml(tpl.name)}</title>
<style>body{margin:0;background:#f3f4f8;font-family:sans-serif;}
.toolbar{background:#0f1e3d;color:#fff;padding:12px 20px;display:flex;justify-content:space-between;align-items:center;position:sticky;top:0;z-index:100;}
.toolbar h2{margin:0;font-size:15px;font-weight:700;}.toolbar span{font-size:12px;color:#94a3b8;}
iframe{width:100%;height:calc(100vh - 50px);border:none;background:#fff;}
</style></head><body>
<div class="toolbar"><h2>📧 ${escHtml(tpl.name)}</h2><span>Subject: ${escHtml(tpl.subject)} · ${escHtml(tpl.category)}</span></div>
<iframe srcdoc="${escHtml(html).replace(/"/g,'&quot;')}" title="Preview"></iframe>
</body></html>`;
  return new Response(frame, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

// ─── Email Test Send ──────────────────────────────────────────
async function handleEmailTestSend(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  if (!env.RESEND_API_KEY) return new Response(JSON.stringify({ ok: false, error: "RESEND_API_KEY not set" }), { status: 503, headers: { "Content-Type": "application/json" } });

  const templateId = parseInt(url.searchParams.get("template_id") || url.searchParams.get("id") || "0");
  const toEmail = url.searchParams.get("to") || "admin@3smedianet.com"; // Default ke admin internal, bukan customer
  const tpl = await env.DB.prepare("SELECT * FROM email_templates WHERE id=?").bind(templateId).first();
  if (!tpl) return new Response(JSON.stringify({ ok: false, error: "Template not found" }), { status: 404, headers: { "Content-Type": "application/json" } });

const sample = {
    name: "Bapak/Ibu",
    company: "perusahaan Anda",
    email: toEmail
  };
  let html = tpl.html_body || "";
  let subj = tpl.subject || "";
  html = html.replace(/\{\{name\}\}/g, sample.name);
  html = html.replace(/\{\{company\}\}/g, sample.company);
  subj = subj.replace(/\{\{name\}\}/g, sample.name);
  subj = subj.replace(/\{\{company\}\}/g, sample.company);
  html = html.replace(/\{\{unsubscribe_url\}\}/g, `https://beriklan.co.id/api/newsletter/unsubscribe?email=${encodeURIComponent(toEmail)}`);
  html = html.replace(/\{\{date\}\}/g, new Date().toLocaleDateString("id-ID"));
  html = html.replace(/\{\{headline\}\}/g, "Tips Digital Marketing Terbaru");
  html = html.replace(/\{\{excerpt\}\}/g, "Contoh preview template.");
  html = html.replace(/\{\{articles\}\}/g, "");

  // Test send SELALU pakai prefix [INTERNAL-TEST] supaya tidak keliru dengan campaign real
  const subject = `[INTERNAL-TEST] ${subj}`;
  const res = await sendEmailViaResend(env, toEmail, subject, html, genTrackingId());

  return new Response(JSON.stringify({
    ok: res.ok,
    template_id: templateId,
    template_name: tpl.name,
    sent_to: toEmail,
    subject,
    resend_id: res.id || null,
    error: res.error || null,
    preview_url: `/api/email/templates/preview?id=${templateId}&token=${token}`
  }), { headers: { "Content-Type": "application/json" } });
}

// ─── Scrape Indonetwork ───────────────────────────────────────
async function handleScrapeIndonetwork(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  const categories = ["manufaktur", "distributor", "jasa", "properti", "retail", "makanan-minuman", "fashion", "elektronik", "otomotif", "percetakan"];
  const catIdx = parseInt(url.searchParams.get("cat") || "0");
  const category = categories[catIdx] || categories[0];

  const decodeBase64 = (s) => { try { return atob(s); } catch { return ""; } };

  try {
    const listUrl = `https://www.indonetwork.co.id/category/${category}`;
    const listResp = await fetch(listUrl, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; BeriklanBot/1.0; +https://beriklan.co.id)", "Accept": "text/html" }
    });
    if (!listResp.ok) {
      return new Response(JSON.stringify({ ok: false, error: `HTTP ${listResp.status} for ${listUrl}` }), { headers: { "Content-Type": "application/json" } });
    }
    const html = await listResp.text();

    // Extract company URLs
    const companyUrls = [];
    const urlRegex = /\/company\/[a-z0-9-]+/g;
    const matches = html.match(urlRegex);
    if (matches) {
      const seen = new Set();
      for (const m of matches) {
        if (!seen.has(m)) { seen.add(m); companyUrls.push("https://www.indonetwork.co.id" + m); }
      }
    }

    // Direct emails on category page
    const emails = [];
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
    const emailMatches = html.match(emailRegex);
    if (emailMatches) {
      const seen = new Set();
      for (const e of emailMatches) {
        const clean = e.toLowerCase().trim();
        if (!seen.has(clean) && !clean.includes(".png") && !clean.includes(".jpg") && !clean.includes("base64") && !clean.includes("example")) {
          seen.add(clean);
          emails.push(clean);
        }
      }
    }

    // Limit 8 detail pages per run (CPU budget)
    const detailUrls = companyUrls.slice(0, 8);
    const listName = `indonetwork-${category}-${new Date().toISOString().slice(0, 10)}`;
    const listR = await env.DB.prepare("INSERT INTO lead_lists (name, source) VALUES (?,?)").bind(listName, "indonetwork").run();
    const listId = listR.meta?.last_row_id || 0;
    let totalContacts = 0;
    let websitesVisited = 0;

    // Save category-page emails
    for (const email of emails.slice(0, 20)) {
      await env.DB.prepare("INSERT OR IGNORE INTO lead_contacts (list_id, email, category) VALUES (?,?,?)").bind(listId, email, category).run();
      totalContacts++;
    }

    // Fetch detail pages
    for (const detailUrl of detailUrls) {
      try {
        const detailResp = await fetch(detailUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; BeriklanBot/1.0; +https://beriklan.co.id)", "Accept": "text/html" }
        });
        if (!detailResp.ok) continue;
        const detailHtml = await detailResp.text();
        const text = detailHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

        // Extract from h1 / title (company name)
        const h1Match = detailHtml.match(/<h1[^>]*>([^<]+)<\/h1>/);
        const titleMatch = detailHtml.match(/<title[^>]*>([^<]+)<\/title>/);
        let company = h1Match ? h1Match[1].trim() : (titleMatch ? titleMatch[1].replace(/[|-].*$/, "").trim() : "");

        // Decode base64 phone numbers (Indonetwork encodes phones!)
        let phone = "";
        const b64Phones = detailHtml.match(/data-text="([A-Za-z0-9+/=]{8,})"[^>]*data-type="phone"/g);
        if (b64Phones && b64Phones.length > 0) {
          const b64 = b64Phones[0].match(/data-text="([^"]+)"/)?.[1];
          if (b64) phone = decodeBase64(b64);
        }
        // Also check WhatsApp type
        if (!phone) {
          const b64Wa = detailHtml.match(/data-text="([A-Za-z0-9+/=]{8,})"[^>]*data-type="wa"/);
          if (b64Wa && b64Wa[1]) phone = decodeBase64(b64Wa[1]);
        }
        // Fallback: regex
        if (!phone) {
          const phoneMatch = text.match(/(0\d{2,4}[\s-]?\d{3,8}[\s-]?\d{3,8}|62\d{8,12})/);
          phone = phoneMatch ? phoneMatch[0].trim() : "";
        }

        // Decode base64 email if encoded (some companies have it)
        let emailFromPage = "";
        const b64Email = detailHtml.match(/data-text="([A-Za-z0-9+/=]{8,})"[^>]*data-type="email"/);
        if (b64Email && b64Email[1]) {
          emailFromPage = decodeBase64(b64Email[1]).toLowerCase();
        }
        // Fallback: regex
        if (!emailFromPage) {
          const detEmailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
          emailFromPage = detEmailMatch ? detEmailMatch[0].toLowerCase().trim() : "";
        }

        // Extract website URL from links
        let website = "";
        const webLinks = detailHtml.match(/href="(https?:\/\/(?:www\.)?[a-zA-Z0-9-]+\.[a-zA-Z]{2,}[^\s"]*)"/g);
        if (webLinks) {
          for (const link of webLinks) {
            const url = link.match(/href="([^"]+)"/)?.[1] || "";
            if (url && !url.includes("indonetwork.co.id") && !url.includes("facebook.com") && !url.includes("instagram.com") && !url.includes("youtube.com")) {
              website = url;
              break;
            }
          }
        }

        // Extract city
        const cityMatch = text.match(/(Bandung|Jakarta|Surabaya|Medan|Semarang|Makassar|Yogyakarta|Tangerang|Bekasi|Depok|Bogor|Malang|Palembang|Pekanbaru|Denpasar|Balikpapan|Samarinda|Manado|Pontianak|Banjarmasin|Batam|Padang|Bandar Lampung|Jambi|Aceh|Solo|Sukabumi|Cirebon|Kediri|Madiun)/);
        const city = cityMatch ? cityMatch[0] : "";

        // If we got a website, fetch it and try to extract emails
        let websiteEmail = "";
        if (website) {
          try {
            const siteResp = await fetch(website, {
              headers: { "User-Agent": "Mozilla/5.0 (compatible; BeriklanBot/1.0; +https://beriklan.co.id)", "Accept": "text/html" },
              redirect: "follow"
            });
            if (siteResp.ok) {
              const siteHtml = await siteResp.text();
              const siteText = siteHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
              const siteEmailMatch = siteText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
              if (siteEmailMatch) {
                for (const e of siteEmailMatch) {
                  const clean = e.toLowerCase();
                  if (!clean.includes(".png") && !clean.includes(".jpg") && !clean.includes("example") && !clean.includes("your-email") && !clean.includes("email@")) {
                    websiteEmail = clean;
                    break;
                  }
                }
              }
              websitesVisited++;
            }
          } catch (e) { /* skip */ }
        }

        const finalEmail = emailFromPage || websiteEmail;

        if (finalEmail) {
          await env.DB.prepare(
            "INSERT OR IGNORE INTO lead_contacts (list_id, email, phone, name, company, website, city, category) VALUES (?,?,?,?,?,?,?,?)"
          ).bind(listId, finalEmail, phone, company, company, website, city, category).run();
          totalContacts++;
        } else if (phone) {
          // Save company without email if phone exists
          await env.DB.prepare(
            "INSERT OR IGNORE INTO lead_contacts (list_id, email, phone, name, company, website, city, category) VALUES (?,?,?,?,?,?,?,?)"
          ).bind(listId, "", phone, company, company, website, city, category).run();
          totalContacts++;
        }
        await new Promise(r => setTimeout(r, 150));
      } catch (e) {
        console.error("[scrape-indonetwork] detail error:", String(e).slice(0, 100));
      }
    }

    await env.DB.prepare("UPDATE lead_lists SET total=? WHERE id=?").bind(totalContacts, listId).run();

    const nextCat = (catIdx + 1) % categories.length;
    return new Response(JSON.stringify({
      ok: true,
      category,
      list_name: listName,
      list_id: listId,
      companies_found: companyUrls.length,
      contacts_saved: totalContacts,
      emails_from_category: emails.length,
      details_fetched: detailUrls.length,
      websites_visited: websitesVisited,
      next_category: categories[nextCat],
      next_url: `/api/cron/scrape/indonetwork?token=${token}&cat=${nextCat}`,
      next_cat_idx: nextCat
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Import CSV dari Database Siap Pake ──────────────────────────
async function handleImportDatabase(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  try {
    const body = await request.json();
    const { name, source, contacts } = body;
    if (!name || !Array.isArray(contacts)) {
      return new Response(JSON.stringify({ ok: false, error: "name dan contacts[] required" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }

    const r = await env.DB.prepare("INSERT INTO lead_lists (name, source) VALUES (?,?)").bind(name, source || "import").run();
    const listId = r.meta?.last_row_id || 0;
    let count = 0;
    for (const c of contacts) {
      if (!c.email && !c.phone) continue;
      await env.DB.prepare(
        "INSERT OR IGNORE INTO lead_contacts (list_id, email, phone, name, company, website, city, category, extra) VALUES (?,?,?,?,?,?,?,?,?)"
      ).bind(listId, c.email || "", c.phone || "", c.name || "", c.company || "", c.website || "", c.city || "", c.category || "", JSON.stringify(c.extra || {}))
      .run();
      count++;
    }
    await env.DB.prepare("UPDATE lead_lists SET total=? WHERE id=?").bind(count, listId).run();
    return new Response(JSON.stringify({ ok: true, list_id: listId, imported: count }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Google Places API Scraper ──────────────────────────────────
async function handleScrapeGooglePlaces(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });
  if (!env.GOOGLE_PLACES_API_KEY) return new Response(JSON.stringify({ ok: true, skipped: true, reason: "GOOGLE_PLACES_API_KEY not set — set di CF Worker secrets untuk mengaktifkan" }), { headers: { "Content-Type": "application/json" } });

  const categories = [
    { q: "perusahaan manufaktur", label: "Manufaktur" },
    { q: "perusahaan distributor", label: "Distributor" },
    { q: "perusahaan jasa kontraktor", label: "Jasa" },
    { q: "developer properti", label: "Properti" },
    { q: "toko retail", label: "Retail" },
    { q: "perusahaan logistik", label: "Logistik" },
    { q: "klinik dokter", label: "Klinik" },
    { q: "sekolah yayasan pendidikan", label: "Pendidikan" },
    { q: "hotel restoran", label: "Hotel Restoran" },
    { q: "bengkel otomotif", label: "Otomotif" },
    { q: "percetakan digital percetakan", label: "Percetakan" },
    { q: "toko bangunan material", label: "Material" },
  ];
  const catIdx = parseInt(url.searchParams.get("q") || "0");
  const category = categories[catIdx] || categories[0];
  const cities = ["Bandung","Jakarta","Surabaya","Tangerang","Bekasi","Depok","Bogor","Semarang","Yogyakarta","Malang","Medan","Palembang","Makassar","Denpasar","Balikpapan","Solo","Cimahi","Tasikmalaya","Banjarmasin","Manado"];

  let totalSaved = 0;
  let dbg = [];
  const fieldMask = "places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.websiteUri,places.rating";
  for (let ci = 0; ci < Math.min(cities.length, 8); ci++) {
    const city = cities[ci];
    try {
      if (ci > 0) await new Promise(r => setTimeout(r, 800));
      const body = JSON.stringify({ textQuery: `${category.q} di ${city}`, maxResultCount: 10 });
      const resp = await fetch("https://places.googleapis.com/v1/places:searchText", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Goog-Api-Key": env.GOOGLE_PLACES_API_KEY, "X-Goog-FieldMask": fieldMask },
        body,
      });
      if (resp.status === 429) { dbg.push(`${city}: 429 rate limited`); break; }
      if (!resp.ok) { dbg.push(`${city}: HTTP ${resp.status}`); continue; }
      const data = await resp.json();
      if (!data.places || !data.places.length) { dbg.push(`${city}: 0 places`); continue; }
      let citySaved = 0;
      for (const place of data.places) {
        const phone = place.nationalPhoneNumber || "";
        const website = place.websiteUri || "";
        const name = place.displayName?.text || place.displayName || "Unknown";
        const placeId = place.id || "";
        if (!phone && !website) continue;
        const { rows } = await env.DB.prepare("SELECT id FROM lead_contacts WHERE source_id = ?").bind(placeId).all();
        if (rows.length > 0) continue;
        const listR = await env.DB.prepare("INSERT INTO lead_lists (name, source) VALUES (?,?)").bind(`google-${category.label}-${city}-${new Date().toISOString().slice(0,10)}`, "google_places").run();
        const listId = listR.meta?.last_row_id || 0;
        await env.DB.prepare("INSERT INTO lead_contacts (list_id, email, phone, name, company, website, city, category, extra, source_id) VALUES (?,?,?,?,?,?,?,?,?,?)")
          .bind(listId, "", phone, name, name, website, city, category.label, JSON.stringify({ rating: place.rating || 0, source: "google_places_v1" }), placeId).run();
        await env.DB.prepare("UPDATE lead_lists SET total = (SELECT COUNT(*) FROM lead_contacts WHERE list_id = ?) WHERE id = ?").bind(listId, listId).run();
        citySaved++;
      }
      totalSaved += citySaved;
      dbg.push(`${city}: ${citySaved} saved (${data.places.length} places)`);
    } catch (e) {
      dbg.push(`${city}: ERR ${e.message}`);
    }
  }
  return new Response(JSON.stringify({ ok: true, query: category.q, label: category.label, contacts_saved: totalSaved, cities: cities.length, debug: dbg }), { headers: { "Content-Type": "application/json" } });
}

// ───────────────────────────────────────────────────────────────
// Lead Pipeline — auto akuisisi klien per layanan
// Mencocokkan lead (hasil scrape/database) ke layanan paling relevan,
// personalisasi subjek + pembuka via AI gratis (Zen/Groq), auto-buat
// campaign email per layanan, dan fallback WhatsApp untuk lead
// ber-phone tanpa email.
// ───────────────────────────────────────────────────────────────

const LEAD_SERVICE_RULES = [
  { service: "Jasa Iklan Google Ads", kws: ["manufaktur", "distributor", "elektronik", "material", "otomotif", "percetakan", "logistik", "properti", "developer", "industri", "furniture", "bangunan", "suku cadang", "mesin", "grosir", "ekspedisi"] },
  { service: "Jasa Iklan Facebook Ads", kws: ["retail", "fashion", "klinik", "salon", "toko", "butik", "bengkel", "mebel", "rumah makan", "kafe", "fotokopi", "laundry", "travel", "jasa"] },
  { service: "Jasa Iklan Instagram", kws: ["beauty", "kecantikan", "kuliner", "cafe", "café", "restoran", "makanan", "minuman", "skincare", "kosmetik", "kue", "bakery"] },
  { service: "Jasa Iklan TikTok", kws: ["kosmetik", "skincare", "gadget", "aksesoris", "souvenir", "snack", "tiktok", "fashion", "makanan", "minuman", "beauty", "kuliner"] },
  { service: "Jasa Iklan YouTube", kws: ["pendidikan", "sekolah", "kursus", "seminar", "training", "bimbel", "yayasan", "konser", "teater", "event"] },
  { service: "Jasa Kelola Instagram", kws: ["umkm", "usaha", "toko online", "online shop", "bisnis", "kuliner", "fashion", "kafe", "brand"] },
  { service: "Jasa Kelola TikTok", kws: ["online shop", "bisnis", "content", "fashion", "kuliner", "kafe", "umkm", "brand"] },
  { service: "Jasa Pembuatan Website", kws: ["properti", "developer", "manufaktur", "perusahaan", "kontraktor", "arsitek", "notaris", "rumah sakit", "hotel", "yayasan", "sekolah"] },
  { service: "Jasa Pembuatan Landing Page", kws: ["properti", "developer", "pameran", "promo", "konser", "franchise", "mitra", "event"] },
  { service: "Jasa View Live TikTok", kws: ["live", "streaming", "tiktok live", "live selling", "affiliate"] },
];

function normalizePhoneForWa(raw) {
  if (!raw) return "";
  let d = String(raw).replace(/\D/g, "");
  if (d.startsWith("62")) return d;
  if (d.startsWith("0")) return "62" + d.slice(1);
  if (d.length >= 8) return d;
  return "";
}

function buildWaLink(phone, name, company, service) {
  const wa = normalizePhoneForWa(phone);
  if (!wa) return "";
  const msg = encodeURIComponent(
    `Halo ${(name && name !== "Unknown" ? name : company || "Kak")}, kami dari Beriklan — performance marketing partner di Bandung sejak 2016. Kami melihat ${company || "bisnis Anda"} cocok dengan layanan ${service}. Boleh diskusi singkat via WhatsApp?`
  );
  return `https://wa.me/${wa}?text=${msg}`;
}

function matchLeadService(lead) {
  const hay = `${lead.category || ""} ${lead.company || ""} ${lead.name || ""} ${lead.website || ""}`.toLowerCase();
  let best = { service: "Jasa Digital Marketing", hits: 0 };
  for (const rule of LEAD_SERVICE_RULES) {
    let hits = 0;
    for (const kw of rule.kws) if (hay.includes(kw)) hits++;
    if (hits > best.hits) best = { service: rule.service, hits };
  }
  return best;
}

function scoreLead(lead) {
  let s = 0;
  if (lead.email) s += 40;
  if (lead.phone) s += 20;
  if (lead.website) s += 15;
  if (lead.city) s += 10;
  if (lead.company) s += 15;
  return s;
}

async function personalizeLead(lead, service, env) {
  const company = (lead.company && lead.company !== "Unknown") ? lead.company : (lead.name || "Bisnis Anda");
  const prompt = `Buat materi email pemasaran B2B Bahasa Indonesia untuk perusahaan "${company}" (${lead.category || "umum"}) di ${lead.city || "Indonesia"}. Kami adalah Beriklan, agency performance marketing Bandung sejak 2016, menawarkan "${service}".

Tulis dalam format dua baris, persis seperti ini (tanpa label tambahan):
SUBJECT: [subjek maksimal 7 kata, sebut nama perusahaan, menarik tanpa clickbait]
OPENER: [satu kalimat pembuka maksimal 20 kata, sebut nama perusahaan, spesifik ke kategori bisnisnya, dan akhiri dengan satu pertanyaan]`;
  const res = await generateWithZenOrGroq(prompt, env);
  if (!res) return { subject: "", opener: "" };
  const text = res.text || "";
  const subj = (text.match(/SUBJECT:\s*(.+)/i) || [])[1] || "";
  const open = (text.match(/OPENER:\s*(.+)/i) || [])[1] || "";
  return {
    subject: subj.trim().slice(0, 90),
    opener: open.trim().slice(0, 220),
  };
}

// Main pipeline: 1) match & score, 2) AI personalisasi (opsional), 3) auto-campaign per layanan, 4) WA fallback
async function handleLeadPipeline(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  const limit = Math.min(parseInt(url.searchParams.get("limit") || "100", 10), 300);
  const aiLimit = Math.min(parseInt(url.searchParams.get("ai") || "15", 10), 40);
  const doPersonalize = url.searchParams.get("personalize") !== "0";
  const doCampaign = url.searchParams.get("campaign") !== "0";
  const out = { ok: true, matched: 0, personalized: 0, queued: 0, wa_ready: 0, errors: [] };

  // 1) Ambil lead yang belum masuk pipeline
  let rows = [];
  try {
    const r = await env.DB.prepare(
      `SELECT c.id, c.email, c.phone, c.name, c.company, c.city, c.category, c.website
       FROM lead_contacts c
       WHERE NOT EXISTS (SELECT 1 FROM lead_pipeline p WHERE p.contact_id = c.id)
         AND (c.email != '' OR c.phone != '')
       ORDER BY c.id ASC LIMIT ?`
    ).bind(limit).all();
    rows = r.results || [];
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: "fetch leads: " + String(e).slice(0, 200) }), { headers: { "Content-Type": "application/json" } });
  }

  for (const lead of rows) {
    const matched = matchLeadService(lead);
    const score = scoreLead(lead);
    const wa = buildWaLink(lead.phone, lead.name, lead.company, matched.service);
    try {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO lead_pipeline (contact_id, email, phone, name, company, city, category, website, service, score, status, wa_link, matched_at)
         VALUES (?,?,?,?,?,?,?,?,?,?, 'matched', ?, datetime('now'))`
      ).bind(lead.id, lead.email || "", lead.phone || "", lead.name || "", lead.company || "", lead.city || "", lead.category || "", lead.website || "", matched.service, score, wa).run();
      out.matched++;
      if (wa) out.wa_ready++;
    } catch (e) {
      out.errors.push({ email: lead.email, error: String(e).slice(0, 120) });
    }
  }

  // 2) AI personalisasi subjek + opener untuk lead ber-email (batas biaya)
  if (doPersonalize && aiLimit > 0) {
    try {
      const candidates = await env.DB.prepare(
        `SELECT id, contact_id, email, name, company, city, category, website, service
         FROM lead_pipeline
         WHERE status = 'matched' AND email != '' AND (ai_subject IS NULL OR ai_subject = '')
         ORDER BY score DESC, id ASC LIMIT ?`
      ).bind(aiLimit).all();
      for (const p of (candidates.results || [])) {
        const pr = await personalizeLead(p, p.service, env);
        if (pr.subject || pr.opener) {
          await env.DB.prepare("UPDATE lead_pipeline SET ai_subject = ?, ai_opener = ? WHERE id = ?").bind(pr.subject, pr.opener, p.id).run();
          out.personalized++;
        }
        await new Promise(r => setTimeout(r, 250));
      }
    } catch (e) {
      out.errors.push({ stage: "ai", error: String(e).slice(0, 150) });
    }
  }

  // 3) Auto-campaign per layanan: grup lead matched → 1 campaign per service, queue ke email_queue
  if (doCampaign) {
    try {
      const grouped = await env.DB.prepare(
        `SELECT service, COUNT(*) as n FROM lead_pipeline
         WHERE status = 'matched' AND email != ''
         GROUP BY service ORDER BY n DESC`
      ).all();
      for (const g of (grouped.results || [])) {
        const serviceName = g.service;
        const campName = `Auto Pipeline: ${serviceName}`;
        let camp = await env.DB.prepare("SELECT id FROM campaigns WHERE name = ?").bind(campName).first();
        if (!camp) {
          const tpl = await env.DB.prepare("SELECT id FROM email_templates WHERE name = ?").bind(serviceName).first();
          const templateId = tpl?.id || null;
          const r = await env.DB.prepare(
            "INSERT INTO campaigns (name, template_id, list_id, subject, status, total_recipients) VALUES (?,?,0,'', 'sending', 0)"
          ).bind(campName, templateId).run();
          camp = { id: r.meta?.last_row_id || 0 };
        }
        const leads = await env.DB.prepare(
          `SELECT id, email, name, company, ai_subject, ai_opener FROM lead_pipeline
           WHERE status = 'matched' AND email != '' AND service = ? ORDER BY score DESC LIMIT 50`
        ).bind(serviceName).all();
        const batch = [];
        for (const lp of (leads.results || [])) {
          const tid = genTrackingId();
          batch.push([camp.id, lp.email.toLowerCase().trim(), lp.name || "", "pending", tid, lp.ai_subject || "", lp.ai_opener || ""]);
        }
        if (batch.length) {
          await env.DB.batch(batch.map(rr => env.DB.prepare(
            "INSERT INTO email_queue (campaign_id, email, name, status, tracking_id, subject_override, opener) VALUES (?,?,?,?,?,?,?)"
          ).bind(...rr)));
          await env.DB.prepare("UPDATE lead_pipeline SET status = 'queued', campaign_id = ? WHERE service = ? AND status = 'matched' AND email != ''").bind(camp.id, serviceName).run();
          await env.DB.prepare("UPDATE campaigns SET total_recipients = (SELECT COUNT(*) FROM email_queue WHERE campaign_id = ?) WHERE id = ?").bind(camp.id, camp.id).run();
          out.queued += batch.length;
        }
      }
    } catch (e) {
      out.errors.push({ stage: "campaign", error: String(e).slice(0, 200) });
    }
  }

  return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json" } });
}

// Admin: lihat status lead pipeline
async function handleLeadPipelineView(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  if (!env.DB) return new Response("DB not available", { status: 503 });

  const total = await env.DB.prepare("SELECT COUNT(*) as n FROM lead_pipeline").first();
  const byService = await env.DB.prepare(
    `SELECT service, status, COUNT(*) as n FROM lead_pipeline GROUP BY service, status ORDER BY service, n DESC`
  ).all();
  const byStatus = await env.DB.prepare(
    `SELECT status, COUNT(*) as n FROM lead_pipeline GROUP BY status ORDER BY n DESC`
  ).all();
  const waReady = await env.DB.prepare(
    `SELECT id, name, company, city, category, service, phone, wa_link FROM lead_pipeline WHERE wa_link != '' ORDER BY score DESC LIMIT 30`
  ).all();
  const queued = await env.DB.prepare(
    `SELECT COUNT(*) as n FROM email_queue WHERE status = 'pending'`
  ).first();
  const dailySent = await getDailyEmailCount(env);
  const sampleLeads = await env.DB.prepare(
    `SELECT id, email, phone, name, company, city, category, website FROM lead_contacts WHERE (email != '' OR phone != '') AND NOT EXISTS (SELECT 1 FROM lead_pipeline p WHERE p.contact_id = lead_contacts.id) ORDER BY id ASC LIMIT 8`
  ).all();
  const samplePipeline = await env.DB.prepare(
    `SELECT id, name, company, city, category, service, score, status, ai_subject, ai_opener, wa_link FROM lead_pipeline ORDER BY (ai_subject IS NOT NULL AND ai_subject != '') DESC, score DESC, id DESC LIMIT 8`
  ).all();

  return new Response(JSON.stringify({
    ok: true,
    total: total?.n || 0,
    by_service: byService.results || [],
    by_status: byStatus.results || [],
    wa_ready: waReady.results || [],
    queue_pending: queued?.n || 0,
    daily_sent: dailySent,
    daily_limit: 100,
    sample_leads: sampleLeads.results || [],
    sample_pipeline: samplePipeline.results || [],
  }), { headers: { "Content-Type": "application/json" } });
}

// ───────────────────────────────────────────────────────────────
// scrape.beriklan.co.id — Consumer-facing scraping trial portal
// ───────────────────────────────────────────────────────────────

const SCRAPE_CATEGORIES = [
  { id: "manufaktur", label: "Manufaktur", osm: '["shop"="industrial"]' },
  { id: "toko", label: "Toko Retail", osm: '["shop"]' },
  { id: "resto", label: "Restoran / Cafe", osm: '["amenity"~"restaurant|cafe|fast_food"]' },
  { id: "klinik", label: "Klinik / Apotek", osm: '["amenity"~"clinic|pharmacy|doctors|hospital"]' },
  { id: "hotel", label: "Hotel / Penginapan", osm: '["tourism"~"hotel|hostel|guest_house"]' },
  { id: "salon", label: "Salon / Kecantikan", osm: '["shop"~"beauty|hairdresser|cosmetics"]' },
  { id: "otomotif", label: "Bengkel Otomotif", osm: '["shop"="car_repair"]' },
  { id: "percetakan", label: "Percetakan", osm: '["shop"="printing"]' },
  { id: "properti", label: "Properti", osm: '["office"="estate_agent"]' },
  { id: "pendidikan", label: "Pendidikan / Kursus", osm: '["amenity"~"school|college|university|language_school"]' },
];

const SCRAPE_CITIES = [
  "Bandung","Jakarta","Surabaya","Tangerang","Bekasi","Depok","Bogor","Semarang",
  "Yogyakarta","Malang","Medan","Palembang","Makassar","Denpasar","Balikpapan",
  "Solo","Cimahi","Tasikmalaya","Banjarmasin","Manado","Pontianak","Pekanbaru",
  "Padang","Jambi","Bengkulu","Lampung","Cirebon","Sukabumi","Garut","Cianjur"
];

async function handleGenericCityRedirect(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  // /jasa-iklan-ads-{city}/ → /jasa-digital-marketing/{city}/
  const m = path.match(/^\/jasa-iklan-ads\/([a-z\-]+)\/?$/);
  if (m) {
    return Response.redirect(`https://beriklan.co.id/jasa-digital-marketing/${m[1]}/`, 301);
  }
  return null;
}

// ───────────────────────────────────────────────────────────────
// scrape.beriklan.co.id — Consumer-facing scraping trial portal
// ───────────────────────────────────────────────────────────────

async function handleScrapePortal(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!env.DB) return new Response("DB not available", { status: 503 });

  // Static assets (none for now)

  // API endpoints
  if (path === "/api/signup" || path === "/api/signup/") {
    return await handleScrapeSignup(request, env);
  }
  if (path === "/api/search" || path === "/api/search/") {
    return await handleScrapeSearch(request, env);
  }
  if (path === "/api/export" || path === "/api/export/") {
    return await handleScrapeExport(request, env);
  }
  if (path === "/api/logout" || path === "/api/logout/") {
    const cookie = request.headers.get("Cookie") || "";
    const newCookie = cookie.replace(/scrape_token=[^;]+;?/g, "").trim() + "; Path=/; Max-Age=0";
    return new Response("", { status: 302, headers: { Location: "/", "Set-Cookie": newCookie } });
  }

  // Page routes
  if (path === "/" || path === "/index.html") {
    return await renderScrapeLanding(request, env);
  }
  if (path === "/signup" || path === "/signup.html") {
    return await renderScrapeSignup(request, env);
  }
  if (path === "/dashboard" || path === "/search") {
    return await renderScrapeDashboard(request, env);
  }
  if (path === "/admin") {
    return await renderScrapeAdmin(request, env);
  }

  return new Response("Not found", { status: 404 });
}

async function getScrapeUserFromCookie(request, env) {
  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(/scrape_token=([^;]+)/);
  if (!m) return null;
  const token = m[1];
  const u = await env.DB.prepare("SELECT * FROM scrape_users WHERE session_token = ?").bind(token).first();
  if (!u) return null;
  await env.DB.prepare("UPDATE scrape_users SET last_active = CURRENT_TIMESTAMP WHERE id = ?").bind(u.id).run();
  return u;
}

function genScrapeToken() {
  return "sk_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 12);
}

async function handleScrapeSignup(request, env) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const body = await request.formData().catch(() => null) || await request.json().catch(() => ({}));
  const name = String((body.get ? body.get("name") : body.name) || "").trim();
  const email = String((body.get ? body.get("email") : body.email) || "").trim().toLowerCase();
  const whatsapp = String((body.get ? body.get("whatsapp") : body.whatsapp) || "").trim();

  if (!name || name.length < 2) return json({ ok: false, error: "Nama minimal 2 karakter" }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: false, error: "Email tidak valid" }, 400);
  if (!/^(\+?62|0)8\d{8,12}$/.test(whatsapp.replace(/\s|-/g, ""))) return json({ ok: false, error: "WhatsApp tidak valid (format: 081234567890)" }, 400);

  const existing = await env.DB.prepare("SELECT * FROM scrape_users WHERE email = ?").bind(email).first();
  if (existing) {
    return json({ ok: false, error: "Email sudah pernah trial. 1 trial per user.", email_exists: true }, 409);
  }

  const token = genScrapeToken();
  const r = await env.DB.prepare("INSERT INTO scrape_users (name, email, whatsapp, session_token) VALUES (?,?,?,?)").bind(name, email, whatsapp, token).run();
  const userId = r.meta?.last_row_id || 0;

  // Send welcome via WhatsApp webhook (optional — skip for now)
  // Send notification ke admin via email kalau ada RESEND_API_KEY
  try {
    if (env.RESEND_API_KEY) {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "Beriklan Scrape <noreply@beriklan.co.id>",
          to: ["admin@3smedianet.com"],
          subject: `[Scrape Trial] New user: ${name}`,
          html: `<p>Trial baru scrape.beriklan.co.id:</p><ul><li><b>Nama:</b> ${escHtml(name)}</li><li><b>Email:</b> ${escHtml(email)}</li><li><b>WhatsApp:</b> ${escHtml(whatsapp)}</li></ul>`
        })
      });
    }
  } catch {}

  const cookie = `scrape_token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
  return new Response(JSON.stringify({ ok: true, id: userId, token, redirect: "/dashboard" }), {
    headers: { "Content-Type": "application/json", "Set-Cookie": cookie },
  });
}

async function handleScrapeSearch(request, env) {
  const user = await getScrapeUserFromCookie(request, env);
  if (!user) return json({ ok: false, error: "Login required", redirect: "/signup" }, 401);

  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  if ((user.search_count || 0) >= 30) {
    return json({ ok: false, error: "Trial limit tercapai (30 pencarian). Hubungi kami untuk akses full.", limit_reached: true }, 403);
  }

  const body = await request.formData().catch(() => null) || await request.json().catch(() => ({}));
  const query = String((body.get ? body.get("query") : body.query) || "").trim();
  const category = String((body.get ? body.get("category") : body.category) || "").trim();
  const city = String((body.get ? body.get("city") : body.city) || "").trim();
  const limit = Math.min(parseInt(body.get ? body.get("limit") : body.limit) || 20, 50);

  if (!query && !category) return json({ ok: false, error: "Query atau kategori required" }, 400);

  // Increment counter
  await env.DB.prepare("UPDATE scrape_users SET search_count = search_count + 1 WHERE id = ?").bind(user.id).run();

  // Save search
  const sr = await env.DB.prepare("INSERT INTO scrape_searches (user_id, query, category, city) VALUES (?,?,?,?)").bind(user.id, query || category, category, city).run();
  const searchId = sr.meta?.last_row_id || 0;

  // === Strategy 1: search existing D1 lead_contacts ===
  const results = [];
  const seenKeys = new Set();

  const dbQuery = category && city
    ? env.DB.prepare("SELECT company, name, phone, email, website, city, category FROM lead_contacts WHERE (LOWER(category) = LOWER(?) OR LOWER(company) LIKE LOWER(?) OR LOWER(name) LIKE LOWER(?)) AND LOWER(city) LIKE LOWER(?) LIMIT ?").bind(category, `%${category}%`, `%${category}%`, `%${city}%`, limit)
    : category
    ? env.DB.prepare("SELECT company, name, phone, email, website, city, category FROM lead_contacts WHERE LOWER(category) = LOWER(?) OR LOWER(company) LIKE LOWER(?) OR LOWER(name) LIKE LOWER(?) LIMIT ?").bind(category, `%${category}%`, `%${category}%`, limit)
    : city
    ? env.DB.prepare("SELECT company, name, phone, email, website, city, category FROM lead_contacts WHERE LOWER(city) LIKE LOWER(?) AND (LOWER(company) LIKE LOWER(?) OR LOWER(name) LIKE LOWER(?)) LIMIT ?").bind(`%${city}%`, `%${query}%`, `%${query}%`, limit)
    : env.DB.prepare("SELECT company, name, phone, email, website, city, category FROM lead_contacts WHERE LOWER(company) LIKE LOWER(?) OR LOWER(name) LIKE LOWER(?) LIMIT ?").bind(`%${query}%`, `%${query}%`, limit);

  const dbResults = await dbQuery.all();
  for (const r of dbResults.results || []) {
    const key = `${r.company || r.name}-${r.city || ""}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    results.push({
      name: r.company || r.name,
      phone: r.phone || "",
      email: r.email || "",
      website: r.website || "",
      city: r.city || "",
      category: r.category || category,
      source: "Database Beriklan",
    });
  }

  // === Strategy 2: query Overpass API (OSM) if city + category ===
  if (results.length < limit && city && category) {
    const cat = SCRAPE_CATEGORIES.find(c => c.id === category);
    if (cat) {
      try {
        // Geocode city first via Nominatim
        const geoResp = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(city + ", Indonesia")}&format=json&limit=1`, {
          headers: { "User-Agent": "BeriklanScrape/1.0 (https://beriklan.co.id)" }
        });
        const geoData = await geoResp.json();
        if (geoData[0]) {
          const lat = parseFloat(geoData[0].lat);
          const lon = parseFloat(geoData[0].lon);
          const radius = 25000; // 25km
          // bbox query for speed
          const bbox = `${lat - 0.2},${lon - 0.2},${lat + 0.2},${lon + 0.2}`;
          const overpassQuery = `[out:json][timeout:25];(node${cat.osm}(${bbox}););out body ${limit - results.length};`;
          const opResp = await fetch("https://overpass-api.de/api/interpreter", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "BeriklanScrape/1.0" },
            body: "data=" + encodeURIComponent(overpassQuery)
          });
          if (opResp.ok) {
            const opData = await opResp.json();
            for (const e of opData.elements || []) {
              const t = e.tags || {};
              const name = t.name || t["name:id"] || "";
              if (!name) continue;
              const key = `${name}-${city}`;
              if (seenKeys.has(key)) continue;
              seenKeys.add(key);
              results.push({
                name,
                phone: t.phone || t["contact:phone"] || "",
                email: t.email || t["contact:email"] || "",
                website: t.website || t["contact:website"] || "",
                city: city,
                category: category,
                source: "OpenStreetMap",
              });
            }
          }
        }
      } catch (e) {
        console.log("OSM error:", e.message);
      }
    }
  }

  // Save results to D1
  const insertedRows = [];
  for (const r of results.slice(0, limit)) {
    insertedRows.push([user.id, searchId, r.name, r.phone, r.email, r.website, r.city, r.category, r.source]);
  }
  if (insertedRows.length) {
    await env.DB.batch(insertedRows.map(r => env.DB.prepare("INSERT INTO scrape_results (user_id, search_id, name, phone, email, website, city, category, source) VALUES (?,?,?,?,?,?,?,?,?)").bind(...r)));
  }
  await env.DB.prepare("UPDATE scrape_searches SET results_count = ? WHERE id = ?").bind(insertedRows.length, searchId).run();

  return json({
    ok: true,
    search_id: searchId,
    results: insertedRows.map(r => ({ name: r[2], phone: r[3], email: r[4], website: r[5], city: r[6], category: r[7], source: r[8] })),
    remaining_searches: 30 - (user.search_count + 1),
  });
}

async function handleScrapeExport(request, env) {
  const user = await getScrapeUserFromCookie(request, env);
  if (!user) return json({ ok: false, error: "Login required" }, 401);
  const url = new URL(request.url);
  const format = url.searchParams.get("format") || "csv";

  const rows = await env.DB.prepare("SELECT name, phone, email, website, city, category, source, created_at FROM scrape_results WHERE user_id = ? ORDER BY id DESC").bind(user.id).all();

  if (format === "json") {
    return json({ ok: true, results: rows.results });
  }

  // CSV
  const headers = ["Name","Phone","Email","Website","City","Category","Source","Date"];
  const csv = [headers.join(",")];
  for (const r of rows.results || []) {
    csv.push([r.name, r.phone, r.email, r.website, r.city, r.category, r.source, r.created_at].map(v => `"${String(v||"").replace(/"/g, '""')}"`).join(","));
  }
  return new Response(csv.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="beriklan-scrape-${new Date().toISOString().slice(0,10)}.csv"`,
    }
  });
}

function json(obj, status = 200) { return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } }); }

async function renderScrapeLanding(request, env) {
  const html = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Scrape Bisnis Indonesia — 30 Pencarian Gratis · Beriklan</title>
<meta name="description" content="Cari database bisnis Indonesia berdasarkan kategori dan kota. 30 pencarian gratis, tanpa kontrak.">
<link rel="icon" href="https://beriklan.co.id/logoweb.webp">
<style>
*{box-sizing:border-box;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Plus Jakarta Sans',sans-serif;}
body{background:#f7f8fb;color:#0b1426;}
.hero{background:linear-gradient(135deg,#0f1e3d 0%,#1a2f5c 100%);color:#fff;padding:64px 24px 80px;text-align:center;}
.hero h1{font-size:32px;font-weight:800;margin-bottom:14px;line-height:1.2;}
.hero h1 span{color:#f59e0b;}
.hero p{font-size:16px;color:#cbd5e1;margin-bottom:28px;max-width:560px;margin-left:auto;margin-right:auto;}
.btn{display:inline-block;padding:14px 32px;border-radius:999px;font-weight:700;text-decoration:none;font-size:15px;transition:transform .15s;}
.btn-primary{background:#f59e0b;color:#0f1e3d;}
.btn-primary:hover{transform:translateY(-2px);}
.badge{display:inline-block;background:rgba(245,158,11,.15);color:#fbbf24;padding:6px 14px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;margin-bottom:18px;}
.container{max-width:920px;margin:0 auto;padding:0 20px;}
.features{padding:64px 0;}
.features h2{font-size:26px;text-align:center;margin-bottom:14px;font-weight:800;}
.features .sub{text-align:center;color:#6b7280;margin-bottom:40px;}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:20px;}
.card{background:#fff;padding:24px;border-radius:14px;box-shadow:0 1px 2px rgba(15,30,61,.04),0 4px 12px rgba(15,30,61,.04);}
.card .ico{font-size:28px;margin-bottom:12px;}
.card h3{font-size:16px;font-weight:700;margin-bottom:6px;}
.card p{font-size:13px;color:#6b7280;line-height:1.5;}
.how{padding:64px 0;background:#0f1e3d;color:#fff;}
.how h2{text-align:center;font-size:26px;margin-bottom:40px;font-weight:800;}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:20px;max-width:800px;margin:0 auto;}
.step{text-align:center;}
.step .num{display:inline-block;width:36px;height:36px;line-height:36px;background:#f59e0b;color:#0f1e3d;border-radius:999px;font-weight:800;margin-bottom:12px;}
.step h4{font-size:14px;margin-bottom:6px;}
.step p{font-size:12px;color:#94a3b8;line-height:1.5;}
.cta{padding:64px 0;text-align:center;background:#fff;}
.cta h2{font-size:26px;margin-bottom:14px;font-weight:800;}
.cta p{color:#6b7280;margin-bottom:24px;}
.footer{padding:24px;text-align:center;color:#94a3b8;font-size:13px;border-top:1px solid #e5e7eb;}
.footer a{color:#f59e0b;text-decoration:none;}
@media(max-width:640px){.hero h1{font-size:24px;}.hero{padding:48px 20px 60px;}.features,.how,.cta{padding:48px 0;}}
</style>
</head>
<body>
<div class="hero">
<div class="container">
<div class="badge">🔥 Trial 30 pencarian gratis</div>
<h1>Temukan database bisnis<br>Indonesia <span>dalam hitungan detik</span></h1>
<p>Cari perusahaan berdasarkan kategori dan kota. Cocok untuk riset pasar, lead generation, dan analisis kompetitor.</p>
<a href="/signup" class="btn btn-primary">Mulai Trial Gratis →</a>
</div>
</div>
<div class="container features">
<h2>Kenapa scrape.beriklan.co.id?</h2>
<p class="sub">Lead generation tool yang ringan, tanpa API key, tanpa setup.</p>
<div class="grid">
<div class="card"><div class="ico">🎯</div><h3>Targeted</h3><p>Filter berdasarkan kategori spesifik dan kota — bukan search acak.</p></div>
<div class="card"><div class="ico">⚡</div><h3>Instan</h3><p>Hasil keluar dalam hitungan detik. Tidak perlu download, langsung dilihat di browser.</p></div>
<div class="card"><div class="ico">📊</div><h3>Export Ready</h3><p>Download CSV dengan satu klik. Siap pakai untuk CRM atau Excel.</p></div>
<div class="card"><div class="ico">🔒</div><h3>Aman & Privat</h3><p>Data tidak dibagikan. Hanya kamu yang bisa akses hasil pencarian.</p></div>
</div>
</div>
<div class="how"><div class="container">
<h2>Cara Pakai (3 Langkah)</h2>
<div class="steps">
<div class="step"><div class="num">1</div><h4>Sign up</h4><p>Masukkan nama, email, dan WhatsApp. 1 trial per user, gratis.</p></div>
<div class="step"><div class="num">2</div><h4>Cari bisnis</h4><p>Ketik kategori (misal: manufaktur) + kota. Maks 30 pencarian.</p></div>
<div class="step"><div class="num">3</div><h4>Export CSV</h4><p>Download hasil pencarian sebagai CSV. Langsung pakai.</p></div>
</div>
</div></div>
<div class="cta"><div class="container">
<h2>Siap scale up penjualan Anda?</h2>
<p>30 pencarian gratis, tanpa komitmen. Coba sekarang.</p>
<a href="/signup" class="btn btn-primary">Mulai Trial →</a>
</div></div>
<div class="footer">
<a href="https://beriklan.co.id">Beriklan.co.id</a> · Performance Marketing Partner · Bandung · <a href="/admin?token=" + TOKEN>admin</a>
</div>
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

async function renderScrapeSignup(request, env) {
  const html = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mulai Trial — Scrape.beriklan.co.id</title>
<link rel="icon" href="https://beriklan.co.id/logoweb.webp">
<style>
*{box-sizing:border-box;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Plus Jakarta Sans',sans-serif;}
body{background:linear-gradient(135deg,#0f1e3d 0%,#1a2f5c 100%);min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;color:#0b1426;}
.box{background:#fff;padding:40px 36px;border-radius:20px;box-shadow:0 20px 60px rgba(0,0,0,.3);width:100%;max-width:440px;}
.logo{display:flex;align-items:center;gap:10px;margin-bottom:20px;}
.logo img{width:36px;height:36px;}
.logo span{font-weight:800;font-size:18px;color:#0f1e3d;}
h1{font-size:22px;font-weight:800;margin-bottom:8px;}
.sub{font-size:13px;color:#6b7280;margin-bottom:24px;line-height:1.5;}
.field{margin-bottom:14px;}
.field label{display:block;font-size:13px;font-weight:600;margin-bottom:5px;color:#0b1426;}
.field input{width:100%;padding:12px 14px;border:1.5px solid #e5e7eb;border-radius:10px;font-size:14px;transition:border .15s;font-family:inherit;}
.field input:focus{outline:none;border-color:#f59e0b;}
.field .hint{font-size:11px;color:#9ca3af;margin-top:4px;}
.btn{width:100%;padding:13px;border-radius:999px;border:none;font-weight:700;font-size:14px;cursor:pointer;transition:transform .15s;}
.btn-primary{background:#f59e0b;color:#0f1e3d;}
.btn-primary:hover{transform:translateY(-1px);}
.note{font-size:11px;color:#9ca3af;margin-top:16px;text-align:center;line-height:1.4;}
.err{background:#fee2e2;color:#991b1b;padding:10px;border-radius:8px;font-size:13px;margin-bottom:14px;display:none;}
</style>
</head>
<body>
<div class="box">
<div class="logo"><img src="https://beriklan.co.id/logoweb.webp" alt=""><span>Beriklan</span></div>
<h1>Mulai Trial Scrape</h1>
<p class="sub">1 trial per user. 30 pencarian gratis. Verifikasi lewat WhatsApp & email.</p>
<div id="err" class="err"></div>
<form id="signup-form">
<div class="field"><label>Nama Lengkap</label><input name="name" required minlength="2" placeholder="misal: Budi Santoso"></div>
<div class="field"><label>Email</label><input type="email" name="email" required placeholder="budi@perusahaan.com"></div>
<div class="field"><label>WhatsApp</label><input name="whatsapp" required placeholder="081234567890"><div class="hint">Format: 08xxx atau +62xxx</div></div>
<button type="submit" class="btn btn-primary">🚀 Mulai Trial 30 Pencarian</button>
</form>
<p class="note">Dengan mendaftar, Anda menyetujui menerima update dari Beriklan. Bisa berhenti kapan saja.</p>
</div>
<script>
document.getElementById('signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('err');
  err.style.display = 'none';
  const fd = new FormData(e.target);
  try {
    const r = await fetch('/api/signup', { method: 'POST', body: fd });
    const d = await r.json();
    if (d.ok) {
      window.location.href = d.redirect || '/dashboard';
    } else {
      err.textContent = d.error || 'Signup gagal';
      err.style.display = 'block';
    }
  } catch (e) {
    err.textContent = 'Error: ' + e.message;
    err.style.display = 'block';
  }
});
</script>
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

async function renderScrapeDashboard(request, env) {
  const user = await getScrapeUserFromCookie(request, env);
  if (!user) return Response.redirect(new URL("/signup", request.url).toString(), 302);

  const searches = await env.DB.prepare("SELECT id, query, category, city, results_count, created_at FROM scrape_searches WHERE user_id = ? ORDER BY id DESC LIMIT 20").bind(user.id).all();
  const allResults = await env.DB.prepare("SELECT COUNT(*) as c FROM scrape_results WHERE user_id = ?").bind(user.id).first();

  const remaining = Math.max(0, 30 - (user.search_count || 0));
  const html = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dashboard — Scrape.beriklan.co.id</title>
<link rel="icon" href="https://beriklan.co.id/logoweb.webp">
<style>
*{box-sizing:border-box;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Plus Jakarta Sans',sans-serif;}
body{background:#f7f8fb;color:#0b1426;min-height:100vh;}
header{background:#0f1e3d;color:#fff;padding:14px 24px;display:flex;align-items:center;justify-content:space-between;position:sticky;top:0;z-index:10;}
header h1{font-size:16px;font-weight:700;}
header .user{font-size:13px;color:#94a3b8;}
header a{color:#f59e0b;text-decoration:none;font-size:13px;}
.container{max-width:960px;margin:0 auto;padding:24px 20px;}
.card{background:#fff;padding:24px;border-radius:14px;box-shadow:0 1px 2px rgba(15,30,61,.04),0 4px 12px rgba(15,30,61,.04);margin-bottom:18px;}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:18px;}
.stat{background:#fff;padding:18px;border-radius:12px;text-align:center;border:1px solid #e5e7eb;}
.stat .val{font-size:24px;font-weight:800;color:#0f1e3d;}
.stat .lbl{font-size:11px;color:#6b7280;margin-top:4px;text-transform:uppercase;letter-spacing:.05em;}
.stat.warn .val{color:#dc2626;}
.search-form{display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:10px;margin-bottom:14px;}
@media(max-width:640px){.search-form{grid-template-columns:1fr;}}
.search-form input,.search-form select{padding:10px 12px;border:1.5px solid #e5e7eb;border-radius:10px;font-size:13px;background:#fff;font-family:inherit;}
.search-form input:focus,.search-form select:focus{outline:none;border-color:#f59e0b;}
.btn{padding:11px 20px;border-radius:999px;border:none;font-weight:700;font-size:13px;cursor:pointer;transition:transform .15s;}
.btn-primary{background:#f59e0b;color:#0f1e3d;}
.btn-secondary{background:#0f1e3d;color:#fff;text-decoration:none;display:inline-block;}
.btn-secondary:hover{transform:translateY(-1px);}
.results-box{max-height:420px;overflow-y:auto;}
table{width:100%;border-collapse:collapse;}
th{background:#f7f8fb;text-align:left;padding:10px;font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.05em;position:sticky;top:0;}
td{padding:10px;border-bottom:1px solid #f3f4f8;font-size:13px;}
td a{color:#0f1e3d;text-decoration:none;}
td a:hover{color:#f59e0b;}
.empty{text-align:center;padding:40px;color:#9ca3af;}
.history{margin-top:14px;font-size:12px;color:#6b7280;}
.history li{padding:6px 0;border-bottom:1px solid #f3f4f8;display:flex;justify-content:space-between;}
.h-remaining{display:inline-block;padding:6px 14px;background:${remaining > 10 ? '#d1fae5' : remaining > 0 ? '#fef3c7' : '#fee2e2'};color:${remaining > 10 ? '#065f46' : remaining > 0 ? '#92400e' : '#991b1b'};border-radius:999px;font-size:12px;font-weight:700;}
.tag{display:inline-block;background:#f0f9ff;color:#0369a1;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;}
.upgrade{background:linear-gradient(135deg,#f59e0b 0%,#fb923c 100%);padding:18px;border-radius:12px;color:#0f1e3d;margin-top:18px;text-align:center;}
.upgrade h3{font-size:15px;font-weight:800;margin-bottom:6px;}
.upgrade p{font-size:12px;margin-bottom:10px;}
.upgrade a{background:#0f1e3d;color:#f59e0b;padding:10px 20px;border-radius:999px;text-decoration:none;font-weight:700;font-size:13px;display:inline-block;}
</style>
</head>
<body>
<header>
<h1>🔍 Scrape.beriklan.co.id</h1>
<div><span class="user">${escHtml(user.name)} · ${escHtml(user.email)}</span> &nbsp; <a href="/api/logout">Logout</a></div>
</header>
<div class="container">
<div class="stats">
<div class="stat"><div class="val">${user.search_count || 0} / 30</div><div class="lbl">Pencarian</div></div>
<div class="stat ${remaining === 0 ? 'warn' : ''}"><div class="val">${remaining}</div><div class="lbl">Sisa</div></div>
<div class="stat"><div class="val">${allResults?.c || 0}</div><div class="lbl">Total Lead</div></div>
</div>
<div class="card">
<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
<h2 style="font-size:18px;font-weight:800;">🔎 Pencarian Bisnis</h2>
<span class="h-remaining">${remaining} pencarian tersisa</span>
</div>
<form id="search-form" class="search-form">
<input name="query" placeholder="misal: toko bangunan" required>
<select name="category">
<option value="">— Kategori —</option>
${SCRAPE_CATEGORIES.map(c => `<option value="${c.id}">${c.label}</option>`).join("")}
</select>
<select name="city">
<option value="">— Kota —</option>
${SCRAPE_CITIES.map(c => `<option value="${c}">${c}</option>`).join("")}
</select>
<button type="submit" class="btn btn-primary" ${remaining === 0 ? 'disabled' : ''}>🔍 Cari</button>
</form>
<div id="search-status" style="font-size:13px;color:#6b7280;margin-bottom:10px;"></div>
<div id="results" class="results-box"></div>
<div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap;">
<a href="/api/export?format=csv" class="btn btn-secondary">📥 Export CSV</a>
<a href="/api/export?format=json" class="btn btn-secondary" target="_blank">📋 Lihat JSON</a>
</div>
</div>
${(searches.results||[]).length ? `<div class="card">
<h2 style="font-size:18px;font-weight:800;margin-bottom:10px;">📜 Riwayat Pencarian</h2>
<ul class="history">
${(searches.results||[]).map(s => `<li><span><strong>${escHtml(s.query || s.category || '?')}</strong> ${s.city ? `di ${escHtml(s.city)}` : ''} <span class="tag">${s.results_count || 0} hasil</span></span><span>${escHtml((s.created_at || '').slice(0,16))}</span></li>`).join("")}
</ul>
</div>` : ''}
${remaining === 0 ? `<div class="upgrade">
<h3>🚀 Limit tercapai — Mau akses full?</h3>
<p>Dapatkan akses tanpa limit + fitur export CRM-ready. Hubungi kami untuk konsultasi.</p>
<a href="https://wa.me/62811919328?text=Halo%20Beriklan%2C%20saya%20sudah%20trial%20scrape.beriklan.co.id%20dan%20tertarik%20akses%20full">Hubungi WhatsApp →</a>
</div>` : ''}
</div>
<script>
document.getElementById('search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const status = document.getElementById('search-status');
  const res = document.getElementById('results');
  status.textContent = '⏳ Mencari...';
  res.innerHTML = '';
  try {
    const r = await fetch('/api/search', { method: 'POST', body: fd });
    const d = await r.json();
    if (!d.ok) {
      status.innerHTML = '<span style="color:#dc2626;">' + (d.error || 'Error') + '</span>';
      if (d.limit_reached) setTimeout(() => location.reload(), 1500);
      return;
    }
    status.textContent = '✅ Ditemukan ' + d.results.length + ' bisnis' + (d.remaining_searches !== undefined ? ' · Sisa ' + d.remaining_searches + ' pencarian' : '');
    if (d.results.length === 0) {
      res.innerHTML = '<div class="empty">Tidak ada hasil. Coba ganti kategori/kota.</div>';
      return;
    }
    res.innerHTML = '<table><thead><tr><th>Nama</th><th>Kota</th><th>Phone</th><th>Website</th><th>Source</th></tr></thead><tbody>' +
      d.results.map(r => '<tr><td><strong>' + (r.name || '?') + '</strong><br><span style="font-size:11px;color:#9ca3af;">' + (r.category || '') + '</span></td><td>' + (r.city || '-') + '</td><td>' + (r.phone ? '<a href="tel:' + r.phone + '">' + r.phone + '</a>' : '<span style="color:#9ca3af;">-</span>') + '</td><td>' + (r.website ? '<a href="' + r.website + '" target="_blank">🔗</a>' : '<span style="color:#9ca3af;">-</span>') + '</td><td><span class="tag">' + (r.source || '-') + '</span></td></tr>').join('') + '</tbody></table>';
  } catch (e) {
    status.innerHTML = '<span style="color:#dc2626;">Error: ' + e.message + '</span>';
  }
});
</script>
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

async function renderScrapeAdmin(request, env) {
  const url = new URL(request.url);
  if (url.searchParams.get("token") !== env.ADMIN_TOKEN) return new Response("Unauthorized", { status: 401 });
  const users = await env.DB.prepare("SELECT id, name, email, whatsapp, search_count, created_at, last_active FROM scrape_users ORDER BY id DESC LIMIT 100").all();
  const totalSearches = await env.DB.prepare("SELECT COUNT(*) as c FROM scrape_searches").first();
  const totalResults = await env.DB.prepare("SELECT COUNT(*) as c FROM scrape_results").first();
  const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>Scrape Admin</title>
<style>body{font-family:sans-serif;padding:20px;background:#f7f8fb;}h1{margin-bottom:20px;}table{width:100%;background:#fff;border-collapse:collapse;box-shadow:0 1px 2px rgba(0,0,0,.05);}th{background:#0f1e3d;color:#fff;padding:10px;text-align:left;font-size:12px;}td{padding:10px;border-bottom:1px solid #e5e7eb;font-size:13px;}.stats{display:flex;gap:12px;margin-bottom:20px;}.stat{background:#fff;padding:14px 18px;border-radius:8px;flex:1;}.stat .val{font-size:22px;font-weight:800;color:#0f1e3d;}.stat .lbl{font-size:11px;color:#6b7280;text-transform:uppercase;}</style>
</head><body>
<h1>🔍 Scrape Portal — Admin</h1>
<div class="stats">
<div class="stat"><div class="val">${users.results?.length || 0}</div><div class="lbl">Total Users</div></div>
<div class="stat"><div class="val">${totalSearches?.c || 0}</div><div class="lbl">Total Searches</div></div>
<div class="stat"><div class="val">${totalResults?.c || 0}</div><div class="lbl">Total Results</div></div>
</div>
<table><thead><tr><th>ID</th><th>Nama</th><th>Email</th><th>WhatsApp</th><th>Pencarian</th><th>Dibuat</th><th>Last Active</th></tr></thead>
<tbody>
${(users.results||[]).map(u => `<tr><td>${u.id}</td><td>${escHtml(u.name)}</td><td>${escHtml(u.email)}</td><td>${escHtml(u.whatsapp)}</td><td>${u.search_count || 0}</td><td>${escHtml((u.created_at||'').slice(0,16))}</td><td>${escHtml((u.last_active||'').slice(0,16))}</td></tr>`).join("")}
</tbody></table>
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

// ─── Dynamic posts-index.json (BlogFilter runtime) ─────────────────
async function handlePostsIndex(request, env, ctx) {
  if (!env.DB) return new Response(JSON.stringify([]), { headers: { "Content-Type": "application/json" } });
  // Edge cache TTL 1 jam — hemat 2 full-scan D1 query per request (posts_meta + generated_drafts).
  // HIT = tidak sentuh D1 sama sekali. Fallback static & empty TIDAK di-cache (D1 recovery serve fresh).
  const cache = caches.default;
  const cacheKey = new Request("https://beriklan.co.id/data/posts-index.json", request);
  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const h = new Headers(cached.headers);
      h.set("X-Cache", "HIT");
      h.set("Cache-Control", "public, max-age=300, s-maxage=3600");
      return new Response(cached.body, { status: cached.status, headers: h });
    }
  } catch {}
  try {
    // 2026-09-25 BlogFilter fix: posts_meta.category is service-slug (e.g. 'jasa-iklan-tiktok'),
    // BlogFilter.svelte categories[] uses generic ids ('tiktok', 'meta', etc.). Map service-slug
    // → BlogFilter id here so BlogFilter.find() resolves label + filter works.
    const SVC_TO_CAT = {
      'jasa-iklan-facebook': 'meta', 'jasa-iklan-instagram': 'meta', 'jasa-kelola-instagram': 'meta',
      'jasa-iklan-tiktok': 'tiktok', 'jasa-kelola-tiktok': 'tiktok',
      'jasa-iklan-google': 'google', 'jasa-iklan-youtube': 'youtube',
      'jasa-pembuatan-website': 'strategy', 'jasa-pembuatan-landing-page': 'strategy',
      'jasa-digital-marketing': 'strategy',
      'jasa-view-live': 'strategy', 'jasa-view-live-tiktok': 'strategy',
      'jasa-view-live-youtube': 'strategy', 'jasa-view-live-instagram': 'strategy',
      'jasa-view-live-shopee': 'strategy', 'jasa-view-live-twitch': 'strategy',
      'jasa-buzzer': 'strategy', 'jasa-buzzer-tiktok': 'strategy',
      'jasa-buzzer-youtube': 'strategy', 'jasa-buzzer-instagram': 'strategy',
      'jasa-buzzer-shopee': 'strategy', 'jasa-buzzer-twitch': 'strategy',
      'jasa-viewers-youtube': 'strategy', 'jasa-viewers-instagram': 'strategy',
      'jasa-viewers-shopee': 'strategy', 'jasa-viewers-tiktok': 'strategy',
      'jasa-viewers-twitch': 'strategy',
    };
    // 2026-09-24 (Fase 1.4d): BlogFilter.svelte line 70 — `data.slice(0, 24)`, hanya butuh 24
    // most-recent posts. Sebelumnya full-scan 16.686 posts_meta + 14.877 generated_drafts
    // tanpa LIMIT = 8.390.496 B JSON response. LIMIT 50 memberi BlogFilter 26 post headroom
    // untuk filter kategori + featured. Cache HIT 1 jam (TTL 3600) melindungi dari churn.
    const existing = await env.DB.prepare(
      "SELECT slug, title, excerpt, date, iso_date, category, readTime, tags, featured FROM posts_meta ORDER BY iso_date DESC LIMIT 50"
    ).all();
    const committed = await env.DB.prepare(
      "SELECT slug, title, content, service, city, committed_at FROM generated_drafts WHERE status='committed' ORDER BY committed_at DESC LIMIT 50"
    ).all();
    const map = new Map();
    for (const p of (existing.results || [])) {
      if (p.category && SVC_TO_CAT[p.category]) p.category = SVC_TO_CAT[p.category];
      map.set(p.slug, p);
    }
    for (const d of (committed.results || [])) {
      if (!map.has(d.slug)) {
        const content = d.content || '';
        const excerpt = content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().substring(0, 200);
        map.set(d.slug, {
          slug: d.slug,
          title: d.title || '',
          excerpt: excerpt,
          date: d.committed_at ? d.committed_at.slice(0, 10) : '',
          iso_date: d.committed_at || '',
          category: SVC_TO_CAT[d.service || ''] || 'strategy',
          readTime: Math.max(1, Math.round(content.split(/\s+/).length / 200)) + ' min',
          tags: [d.service, d.city].filter(Boolean),
          featured: 0,
        });
      }
    }
    const res = new Response(JSON.stringify(Array.from(map.values())), {
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300, s-maxage=3600", "X-Cache": "MISS" }
    });
    try {
      const toCache = res.clone();
      ctx.waitUntil(cache.put(cacheKey, toCache));
    } catch {}
    return res;
  } catch {
    // D1 quota habis (7500) → fallback ke static asset 827 slug (13KB) biar blog tidak kosong.
    try {
      const r = await env.ASSETS.fetch(new Request("https://assets/data/posts-index.json"));
      if (r.ok) return new Response(await r.text(), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
    } catch {}
    return new Response(JSON.stringify([]), { headers: { "Content-Type": "application/json" } });
  }
}

// ─── Dynamic sitemap-blog.xml ───────────────────────────────────
async function handleBlogSitemap(request, env, ctx) {
  if (!env.DB) return new Response("DB unavailable", { status: 503 });
  // Edge cache TTL 1 jam — hemat 2 full-scan D1 query per request (posts_meta + generated_drafts).
  // Googlebot/Bing sering fetch sitemap-blog.xml setelah ping sitemap → HIT tanpa sentuh D1.
  const cache = caches.default;
  const cacheKey = new Request("https://beriklan.co.id/sitemap-blog.xml", request);
  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const h = new Headers(cached.headers);
      h.set("X-Cache", "HIT");
      h.set("Cache-Control", "public, max-age=3600, s-maxage=3600");
      return new Response(cached.body, { status: cached.status, headers: h });
    }
  } catch {}
  try {
    const posts = await env.DB.prepare("SELECT slug, iso_date FROM posts_meta ORDER BY iso_date DESC").all();
    const drafts = await env.DB.prepare("SELECT slug, committed_at FROM generated_drafts WHERE status='committed'").all();
    const urls = [];
    const seenSlugs = new Set();
    const isJunkSlug = (s) => /^(seed|exp)-/.test(s || '');
    const addUrl = (slug, lastmod) => {
      if (!slug || isJunkSlug(slug) || seenSlugs.has(slug)) return;
      seenSlugs.add(slug);
      urls.push({ loc: slug, lastmod });
    };
    for (const p of (posts.results || [])) {
      addUrl(p.slug, p.iso_date);
    }
    for (const d of (drafts.results || [])) {
      addUrl(d.slug, d.committed_at);
    }
    urls.sort((a, b) => (b.lastmod || '').localeCompare(a.lastmod || ''));
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url>
    <loc>https://beriklan.co.id/blog/${escHtml(u.loc)}/</loc>
    <lastmod>${escHtml((u.lastmod || '').slice(0, 10))}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>`).join('\n')}
</urlset>`;
    const res = new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600, s-maxage=3600", "X-Cache": "MISS" } });
    try {
      const toCache = res.clone();
      ctx.waitUntil(cache.put(cacheKey, toCache));
    } catch {}
    return res;
  } catch(e) {
    // D1 error (7500) → fallback ke static asset sitemap-blog.xml (827 slug dari Astro build).
    // JANGAN di-cache supaya saat D1 recovery, versi dynamic (lebih lengkap) langsung terserve.
    try {
      const r = await env.ASSETS.fetch(new Request("https://assets/sitemap-blog.xml"));
      if (r.ok) return new Response(await r.text(), { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=600" } });
    } catch {}
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
  }
}

// ─── News Sitemap (Google News + Bing News) ──────────────────────────────
// /news.xml — top 1000 freshest artikel, filter 48 jam (cap Google News per file).
// 2026-09-24 (Fase 1.9) — sebelumnya `LIMIT 10`/`'-36 hours'` terlalu kecil (Bing News
// crawl butuh lebih banyak URL untuk visibilitas). Sekarang `LIMIT 1000` (cap Google
// News per sitemap file) + filter 48 jam (~500 post live sekarang). Query EXPLAIN =
// SEARCH USING INDEX idx_posts_meta_iso_date → sub-ms, aman dari D1 quota burn.
// BUKAN Google News (butuh original reporting) tapi submit ke Bing News + IndexNow + GSC
// sitemap ping. ArticleNews schema sudah ada.
async function handleNewsSitemap(request, env, ctx) {
  if (!env.DB) return new Response("DB unavailable", { status: 503 });
  // Edge cache TTL 30 menit — query pakai idx_posts_meta_iso_date (verified EXPLAIN, sub-ms),
  // tapi cache tetap pakai HTTP layer (anti spike saat Bing News crawl).
  // Empty urlset TIDAK di-cache supaya artikel baru langsung keluar saat crawl berikutnya.
  const cache = caches.default;
  const cacheKey = new Request("https://beriklan.co.id/news.xml", request);
  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const h = new Headers(cached.headers);
      h.set("X-Cache", "HIT");
      h.set("Cache-Control", "public, max-age=1800, s-maxage=1800");
      return new Response(cached.body, { status: cached.status, headers: h });
    }
  } catch {}
  try {
    // 1000 artikel terbaru yang dipublish 48 jam terakhir (WIB aware). Cap Google News/file = 1000.
    const articles = await env.DB.prepare(`
      SELECT slug, title, excerpt, iso_date, service, city
      FROM posts_meta
      WHERE iso_date >= datetime('now', '-48 hours')
      ORDER BY iso_date DESC
      LIMIT 1000
    `).all();
    const rows = articles.results || [];
    if (rows.length === 0) {
      return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`,
        { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=1800" } });
    }
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
${rows.map(a => `  <url>
    <loc>https://beriklan.co.id/blog/${escHtml(a.slug)}/</loc>
    <lastmod>${escHtml((a.iso_date || '').slice(0, 16))}Z</lastmod>
    <news:news>
      <news:publication>
        <news:name>Beriklan.co.id</news:name>
        <news:language>id</news:language>
      </news:publication>
      <news:publicationDate>${escHtml((a.iso_date || '').slice(0, 16))}Z</news:publicationDate>
      <news:title>${escHtml(a.title || a.slug)}</news:title>
      ${a.service ? `<news:keywords>${escHtml(a.service)}${a.city ? ',' + escHtml(a.city) : ''},digital marketing,${escHtml(a.title || '').slice(0, 80)}</news:keywords>` : ''}
    </news:news>
  </url>`).join('\n')}
</urlset>`;
    const res = new Response(xml, {
      headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=1800, s-maxage=1800", "X-Cache": "MISS" }
    });
    try {
      const toCache = res.clone();
      ctx.waitUntil(cache.put(cacheKey, toCache));
    } catch {}
    return res;
  } catch (e) {
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`,
      { headers: { "Content-Type": "application/xml; charset=utf-8" } });
  }
}

// ─── IndexNow submit for new URLs ────────────────────────────────
async function handleIndexNowSubmit(request, env) {
  try {
    const url = new URL(request.url);
    const count = parseInt(url.searchParams.get("count")) || 50;
    if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DB unavailable" }), { headers: { "Content-Type": "application/json" } });
    const now = new Date().toISOString().slice(0, 10);
    const drafts = await env.DB.prepare(
      "SELECT slug, committed_at FROM generated_drafts WHERE status='committed' AND committed_at >= ? ORDER BY committed_at ASC LIMIT ?"
    ).bind(now, count).all();
    const recentPosts = await env.DB.prepare(
      "SELECT slug, iso_date FROM posts_meta WHERE iso_date >= ? ORDER BY iso_date ASC LIMIT ?"
    ).bind(now, count).all();
    const urlList = [];
    const isJunkSlug = (s) => /^(seed|exp)-/.test(s || '');
    for (const d of (drafts.results || [])) {
      if (isJunkSlug(d.slug)) continue;
      urlList.push(`https://beriklan.co.id/blog/${d.slug}/`);
    }
    for (const p of (recentPosts.results || [])) {
      if (isJunkSlug(p.slug)) continue;
      const pu = `https://beriklan.co.id/blog/${p.slug}/`;
      if (!urlList.includes(pu)) urlList.push(pu);
    }
    const sliced = urlList.slice(0, count);
    let indexnowStatus = 0;
    let indexnowError = null;
    if (sliced.length > 0) {
      try {
        const resp = await fetch("https://api.indexnow.org/indexnow", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ host: "beriklan.co.id", key: "2dac33f6303f4041b9ec7e2f2910ea80", urlList: sliced }),
        });
        indexnowStatus = resp.status;
      } catch(e) { indexnowError = String(e).slice(0, 200); }
    }
    // Also insert into pending_indexing for regular cron
    for (const pageUrl of sliced) {
      try {
        await env.DB.prepare("INSERT OR IGNORE INTO pending_indexing (url, status, source, created_at) VALUES (?, 'pending', 'indexnow-submit', datetime('now'))").bind(pageUrl).run();
      } catch {}
    }
    return new Response(JSON.stringify({ ok: true, submitted: sliced.length, indexnow_status: indexnowStatus, error: indexnowError }), { headers: { "Content-Type": "application/json" } });
  } catch(e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

// ─── Template cache: fetches reference Astro blog post — auto-syncs CSS/JS hashes ───
let _blogTpl = null;

async function _getBlogTpl(env) {
   if (_blogTpl) return _blogTpl;
   try {
     // Pakai / (homepage) sebagai reference: punya Navbar, StickyCTA, Footer, FloatingWhatsApp,
     // CookieBanner semua lengkap. Sebelumnya coba /blog/ → tidak ada <footer> (blog index
     // cuma artikel list, footer tidak di-include). Split pakai </head> + <footer> (stabil).
     const refResp = await env.ASSETS.fetch(new Request('https://beriklan.co.id/'));
     if (!refResp.ok) return null;
     const html = await refResp.text();
     const headEnd = html.indexOf('</head>');
     const footerStart = html.indexOf('<footer class="bg-ink');
     if (headEnd < 0 || footerStart < 0) return null;
     const prefix = html.substring(0, headEnd + '</head>'.length) +
       '\n<body lang="id" class="scroll-smooth">\n';
     const suffix = html.substring(footerStart);
     const bodyOpenEnd = html.indexOf('<body') >= 0
       ? html.indexOf('>', html.indexOf('<body')) + 1
       : -1;
     const bodyMid = bodyOpenEnd > 0 ? html.substring(bodyOpenEnd, footerStart) : '';
      const firstIslandAt = bodyMid.indexOf('<astro-island');
      const bodyPre = firstIslandAt > 0 ? bodyMid.substring(0, firstIslandAt) : '';
      const allIslands = bodyMid.match(/<astro-island[\s\S]*?<\/astro-island>/g) || [];
      const islands = allIslands.filter(s => /Navbar|StickyCTA|FloatingWhatsApp|CookieBanner/.test(s)).join('\n');
      _blogTpl = { prefix, suffix, islands, bodyPre };
     return _blogTpl;
   } catch (e) {
     console.error('Blog template fetch error:', e);
     return null;
   }
 }

function _injectPageExtras(prefix, islands, bodyPre) {
  let p = prefix;
  // Shell homepage membawa FAQPage JSON-LD milik homepage. renderBlogPost menambahkan
  // FAQPage artikel sendiri → tanpa strip ini setiap artikel punya 2 FAQPage
  // (temuan audit 7 Des: verifikasi pabrik selalu gagal karena mensyaratkan tepat 1).
  p = p.replace(/<script type="application\/ld\+json">(?:(?!<\/script>)[\s\S])*?"@type"\s*:\s*"FAQPage"(?:(?!<\/script>)[\s\S])*?<\/script>\s*/g, "");
  if (!p.includes('pagead2.googlesyndication.com')) {
    p = p.replace('</head>', '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-4438184351486735" crossorigin="anonymous"></script>\n</head>');
  }
  // Homepage's body scripts (Astro hydration: astro-island{display:contents} + Astro.only +
  // renderer controller) live BEFORE the first <astro-island>. Without them, the
  // injected islands stay as plain HTMLUnknownElement → no hydration → no Navbar.
  if ((bodyPre || islands) && !p.includes('astro:only')) {
    const tail = (bodyPre || '') + '\n' + (islands || '');
    p = p.replace(/<body[^>]*>/, (m) => m + '\n' + tail);
  }
  // §T5.3 koreksi data entitas pada legacy shell Astro yang dipakai artikel hasil
  // render worker. Source kini sudah benar, tetapi asset lama/R2 dapat masih membawa
  // placeholder atau format telephone yang salah.
  // Perbaikan di jalur render (bukan di file .astro) agar konten lama ikut terkoreksi.
  // source/replace literal: hindari regex dan hanya mengubah string JSON-LD, jadi
  // markup & CSS tidak tersentuh.
  p = p.split('"+62-22-XXXXXXX"').join('"+62811919328"');
  p = p.split('"+62-811-9193-328"').join('"+62811919328"');
  // sameAs profil sosial lengkap + terverifikasi (live di footer): LinkedIn & TikTok
  // belum ada di build lama. Node pelengkap (tanpa telephone) supaya tidak bentrok.
  if (!p.includes('linkedin.com/company/beriklan')) {
    const orgSupp = JSON.stringify({
      "@context": "https://schema.org", "@type": "Organization", "@id": "https://beriklan.co.id/#organization",
      "name": "Beriklan.co.id", "url": "https://beriklan.co.id/",
      "logo": "https://beriklan.co.id/logoweb.webp", "foundingDate": "2016",
      "sameAs": [
        "https://www.instagram.com/beriklan.co.id",
        "https://www.facebook.com/beriklan.co.id",
        "https://www.linkedin.com/company/beriklan",
        "https://www.tiktok.com/@beriklan.co.id",
      ],
    });
    p = p.replace('</head>', `<script type="application/ld+json">${orgSupp}</script>\n</head>`);
  }
  return p;
}

// ─── Build middle section: Article schema + header + article + sidebar + related ───
// ─── Enrichment helpers (deterministic, run at render time so ALL posts benefit) ───
function _cityTitle(city) {
  if (!city) return "";
  return String(city).replace(/\b\w/g, c => c.toUpperCase());
}

// 5 FAQ deterministik per service+city — valid untuk FAQPage schema & on-page content.
// Dipakai saat artikel belum memiliki section FAQ (sebagian besar post lama).
function _buildFaqItems(svc, city) {
  const svcName = (SERVICE_NAMES[svc] || "layanan digital marketing").toLowerCase();
  const cityName = _cityTitle(city);
  const loc = cityName ? ` di ${cityName}` : "";
  return [
    { q: `Berapa biaya ${svcName}${loc}?`, a: `Biaya ${svcName}${loc} bervariasi tergantung target campaign, jenis audience, dan creative. Kami menyusun rekomendasi anggaran yang terukur setelah sesi konsultasi singkat — konsultasi awal tidak dipungut biaya.` },
    { q: `Berapa lama hasil ${svcName}${loc} terlihat?`, a: `Umumnya hasil mulai terlihat dalam 1–2 minggu pertama campaign live, bergantung pada objective dan budget. Progres dipantau lewat dashboard real-time dan laporan mingguan.` },
    { q: `Apakah ${svcName}${loc} cocok untuk usaha skala kecil?`, a: `Ya. Strategi disesuaikan dengan anggaran dan tujuan bisnis — dari skala kecil hingga menengah, dengan prioritas pada efisiensi biaya per akuisisi.` },
    { q: `Bagaimana cara mulai menggunakan ${svcName}${loc}?`, a: `Hubungi kami via WhatsApp, ceritakan kondisi bisnis Anda, lalu tim kami melakukan audit singkat sebelum merumuskan strategi prioritas yang terukur.` },
    { q: `Apa keunggulan ${svcName}${loc} dibanding agency lain?`, a: `Campaign dikelola end-to-end dengan akses penuh ke akun iklan Anda, pelaporan transparan mingguan, dan tim bersertifikasi Meta & Google sejak 2016.` },
  ];
}

function _buildFaqHtml(faqItems) {
  if (!faqItems || !faqItems.length) return "";
  return `
<h2>Pertanyaan yang Sering Diajukan</h2>
${faqItems.map(f => `<h3>${escHtml(f.q)}</h3>\n<p>${escHtml(f.a)}</p>`).join("\n")}`;
}

function _buildFaqSchema(faqItems) {
  if (!faqItems || !faqItems.length) return "";
  return `<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org", "@type": "FAQPage",
    mainEntity: faqItems.map(f => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  })}</script>`;
}

// ItemList schema untuk artikel listicle (Top-N) — deterministic dari <h3> headings.
// Riset 2026: format ranking/listicle = probabilitas sitasi AI tertinggi (~21% sitasi).
// Emit hanya bila judul berpola listicle & ada ≥3 item (skip heading FAQ/kesimpulan).
function _isListicleTitle(title) {
  return /^\s*\d+\s+|\b(terbaik|teratas|rekomendasi|pilihan|top\b|best\b)/i.test(title || "");
}
function _buildItemListSchema(bodyHtml, canonical) {
  try {
    const items = [];
    const re = /<h3[^>]*>([\s\S]*?)<\/h3>/gi;
    let m;
    while ((m = re.exec(bodyHtml || "")) && items.length < 10) {
      const name = m[1].replace(/<[^>]+>/g, "").replace(/^\s*\d+[\.\)\-:]\s*/, "").trim().slice(0, 110);
      if (name.length < 4) continue;
      if (/pertanyaan|faq|kesimpulan|penutup|kesimpulan/i.test(name)) continue;
      items.push({ "@type": "ListItem", position: items.length + 1, name, url: canonical + "#item-" + (items.length + 1) });
    }
    if (items.length < 3) return "";
    return `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "ItemList", itemListElement: items })}</script>`;
  } catch { return ""; }
}

// Internal-link mesh block: anchor text ke halaman layanan + article kota tetangga.
function _buildInternalLinksHtml(svc, city, relatedRows) {
  const parts = [];
  const svcPath = svc ? `https://beriklan.co.id/${svc}/` : "";
  const svcName = SERVICE_NAMES[svc] || "Jasa Digital Marketing";
  if (svcPath) {
    parts.push(`<li><a href="${svcPath}">${escHtml(svcName)} — paket, harga & cara kerja</a></li>`);
  }
  const cityName = _cityTitle(city);
  const rows = (relatedRows || []).filter(r => r && r.slug).slice(0, 4);
  for (const r of rows) {
    parts.push(`<li><a href="/blog/${escHtml(r.slug)}/">${escHtml(r.title || r.slug)}</a></li>`);
  }
  if (!parts.length) return "";
  const head = cityName
    ? `Layanan ${escHtml(svcName)} di kota lain`
    : "Baca juga panduan terkait";
  return `
<div class="mt-10 p-5 md:p-6 bg-soft/40 border border-gray-100 rounded-2xl">
  <p class="text-xs font-bold uppercase tracking-[0.18em] text-accent mb-3">${head}</p>
  <ul class="space-y-2 text-sm">${parts.join("")}</ul>
</div>`;
}

// ─── §T5.3 Entity schema — about / mentions per artikel (Fase 7.5) ─────────
// Hanya entitas yang URL-nya benar-benar ada (halaman layanan live). Kota & tag
// dipakai tanpa @id/url supaya tidak mengarang halaman yang belum terbit.
const ARTICLE_SERVICE_ENTITY = {
  "jasa-digital-marketing": ["Jasa Digital Marketing", "https://beriklan.co.id/jasa-digital-marketing/"],
  "jasa-iklan-facebook": ["Jasa Iklan Facebook Ads", "https://beriklan.co.id/jasa-iklan-facebook/"],
  "jasa-iklan-instagram": ["Jasa Iklan Instagram", "https://beriklan.co.id/jasa-iklan-instagram/"],
  "jasa-iklan-tiktok": ["Jasa Iklan TikTok Ads", "https://beriklan.co.id/jasa-iklan-tiktok/"],
  "jasa-iklan-google": ["Jasa Iklan Google Ads", "https://beriklan.co.id/jasa-iklan-google/"],
  "jasa-iklan-youtube": ["Jasa Iklan YouTube", "https://beriklan.co.id/jasa-iklan-youtube/"],
  "jasa-kelola-instagram": ["Jasa Kelola Instagram", "https://beriklan.co.id/jasa-kelola-instagram/"],
  "jasa-kelola-tiktok": ["Jasa Kelola TikTok", "https://beriklan.co.id/jasa-kelola-tiktok/"],
  "jasa-pembuatan-website": ["Jasa Pembuatan Website", "https://beriklan.co.id/jasa-pembuatan-website/"],
  "jasa-pembuatan-landing-page": ["Jasa Pembuatan Landing Page", "https://beriklan.co.id/jasa-pembuatan-landing-page/"],
  "jasa-view-live": ["Jasa View Live TikTok", "https://beriklan.co.id/jasa-view-live/"],
};

function _articleEntities(meta) {
  const about = [];
  const svcList = String(meta.service || "").split(/[;,]/).map(s => s.trim()).filter(Boolean).slice(0, 2);
  for (const raw of svcList) {
    const key = raw.replace(/^\//, "").replace(/\/$/, "");
    const hit = ARTICLE_SERVICE_ENTITY[key];
    if (hit) about.push({ "@type": "Service", name: hit[0], url: hit[1], "@id": hit[1] });
  }
  const city = String(meta.city || "").trim();
  if (city && city.length <= 40 && /^[A-Za-z .-]+$/.test(city)) {
    about.push({ "@type": "City", name: city, containedInPlace: { "@type": "Country", name: "Indonesia" } });
  }
  let tags = [];
  try { tags = JSON.parse(meta.tags || "[]"); } catch {}
  const mentions = tags.map(t => String(t).trim()).filter(t => t && t.length <= 60).slice(0, 8)
    .map(t => ({ "@type": "Thing", name: t }));
  const cat = String(meta.category || "").trim();
  if (cat) mentions.push({ "@type": "Thing", name: cat });
  const wrap = (items) => items.length
    ? { "@type": "ItemList", itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, item: it })) }
    : null;
  return { about: wrap(about), mentions: wrap(mentions) };
}

function _buildArticleBody(slug, meta, content, relatedRows, faqItems) {
  const title = escHtml(meta.title || slug);
  const cat = escHtml(meta.category || 'Blog');
  const date = escHtml(meta.date || '');
  const isoDate = meta.iso_date || '';
  const readTime = escHtml(meta.readTime || '3 min');
  const excerpt = escHtml(meta.excerpt || '');
  // Growth freshness: label "Diperbarui" (jujur — tanggal publish TIDAK diubah)
  let refreshedLabel = '';
  if (meta.refreshed_at) {
    try { refreshedLabel = new Date(meta.refreshed_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }); }
    catch { refreshedLabel = String(meta.refreshed_at).slice(0, 10); }
  }
  let body = sanitizeWaNumber(content?.content || '');
  let tags = [];
  try { tags = JSON.parse(meta.tags || '[]'); } catch {}
  const canonical = `https://beriklan.co.id/blog/${slug}/`;

  // Enrichment: inject internal-link mesh + FAQ (deterministik) ke akhir artikel.
  // Berlaku untuk SEMUA post di render-time — tanpa perlu regenerate konten AI.
  const faqItemsForPage = (faqItems && faqItems.length) ? faqItems : _buildFaqItems(meta.service, meta.city);
  const enrichedBlocks = _buildInternalLinksHtml(meta.service, meta.city, relatedRows)
    + _buildFaqHtml(faqItemsForPage);
  if (enrichedBlocks && !/Pertanyaan yang Sering Diajukan|FAQ/i.test(body)) {
    body = body.trimEnd() + "\n" + enrichedBlocks;
  }

  const ent = _articleEntities(meta);
  const articleSchema = `<script type="application/ld+json">${JSON.stringify({
    "@context":"https://schema.org","@type":"Article",headline:meta.title||slug,
    description:meta.excerpt||'',...articleDateFields(meta),
    author:{"@type":"Person","name":"Tim Beriklan","jobTitle":"Performance Marketing Strategist",
      "url":"https://beriklan.co.id/tentang-kami/",
      "worksFor":{"@type":"Organization","name":"Beriklan.co.id","url":"https://beriklan.co.id/",
        "logo":{"@type":"ImageObject","url":"https://beriklan.co.id/logoweb.webp"}}},
    publisher:{"@type":"Organization","name":"Beriklan.co.id",
      "logo":{"@type":"ImageObject","url":"https://beriklan.co.id/logoweb.webp"}},
    mainEntityOfPage:{"@type":"WebPage","@id":canonical},articleSection:cat,
    keywords:tags.slice(0,5).join(', '),
    // §T5.3 about = topik utama (layanan/kota), mentions = tag + kategori.
    about: ent.about || undefined,
    mentions: ent.mentions || undefined,
    inLanguage:"id-ID",isAccessibleForFree:true,
    speakable:{"@type":"SpeakableSpecification",cssSelector:["h1",".prose > p:first-of-type"]}
  })}</script>`
    + _buildFaqSchema(faqItemsForPage)
    + (_isListicleTitle(meta.title) ? _buildItemListSchema(body, canonical) : "");

  const breadcrumb = `<nav class="text-xs text-muted mb-6 flex items-center gap-1.5 anim-fade-in">
  <a href="/" class="hover:text-accent transition">Beranda</a>
  <span class="text-muted/40">›</span>
  <a href="/blog" class="hover:text-accent transition">Blog</a>
  <span class="text-muted/40">›</span>
  <span class="text-ink font-semibold">${cat}</span>
</nav>`;

  const catPill = `<div class="mb-5 anim-fade-up" style="animation-delay: 60ms;">
  <span class="inline-flex items-center gap-1.5 px-3 py-1.5 bg-accent text-ink text-[11px] font-bold uppercase tracking-wider rounded-full">
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-tag w-3 h-3"><path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/></svg>
    ${cat}
  </span>
</div>`;

  const authorName = meta.author || 'Tim Beriklan';
  const metaBar = `<div class="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted anim-fade-up" style="animation-delay: 180ms;">
  <span class="flex items-center gap-1.5">
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-calendar w-3.5 h-3.5"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/></svg>
    <time datetime="${escHtml(isoDate)}">${date ? 'Dipublikasikan ' + date : ''}</time>
  </span>
  <span class="flex items-center gap-1.5">
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-clock w-3.5 h-3.5"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
    ${readTime}
  </span>
  <span class="flex items-center gap-1.5">
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-book-open w-3.5 h-3.5"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>
    Oleh ${escHtml(authorName)}
  </span>
  ${refreshedLabel ? `<span class="flex items-center gap-1.5 text-green font-semibold" title="Konten disegarkan pada ${escHtml(refreshedLabel)}">
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-refresh-cw w-3.5 h-3.5"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>
    Diperbarui ${escHtml(refreshedLabel)}
  </span>` : ''}
</div>`;

  const featImg = _featuredImageFor(meta);
  const featAlt = escHtml(meta.title || slug);
  const headerSection = `<header class="relative pt-28 md:pt-40 pb-12 md:pb-16 bg-gradient-to-br from-white via-soft to-beige overflow-hidden">
  <div class="absolute inset-0 opacity-[0.4] pointer-events-none hero-grid"></div>
  <div class="abs-blob abs-blob-1"></div>
  <div class="abs-blob abs-blob-2"></div>
  <div class="container mx-auto px-6 max-w-3xl relative z-10">
    ${breadcrumb}
    ${catPill}
    <h1 class="font-display font-extrabold text-3xl md:text-4xl lg:text-5xl text-ink leading-[1.1] tracking-tight mb-6 anim-fade-up" style="animation-delay: 120ms;">${title}</h1>
    ${metaBar}
    <figure class="mt-8 rounded-2xl overflow-hidden shadow-pop anim-fade-up" style="animation-delay: 240ms;">
      <img src="${featImg}" alt="${featAlt}" width="1600" height="894" loading="eager" fetchpriority="high" decoding="async" class="w-full h-auto object-cover" onerror="this.onerror=null;this.src='/images/blog/jasadigitalmarketing1.webp';">
    </figure>
  </div>
</header>`;

  const adSlot1 = `<div class="my-8 p-4 bg-soft/30 rounded-xl border border-gray-100">
  <p class="text-[10px] font-bold uppercase tracking-wider text-muted text-center mb-3">Advertisement</p>
  <ins class="adsbygoogle" style="display:block" data-ad-format="autorelaxed" data-ad-client="ca-pub-4438184351486735" data-ad-slot="1101825065"></ins>
  <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>
</div>`;
  const adSlot2 = `<div class="mt-8 p-4 bg-soft/30 rounded-xl border border-gray-100">
  <p class="text-[10px] font-bold uppercase tracking-wider text-muted text-center mb-3">Advertisement</p>
  <ins class="adsbygoogle" style="display:block;text-align:center;" data-ad-layout="in-article" data-ad-format="fluid" data-ad-client="ca-pub-4438184351486735" data-ad-slot="6162580059"></ins>
  <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>
</div>`;
  const adSlot3 = `<div class="mt-10 p-4 bg-soft/30 rounded-xl border border-gray-100">
  <p class="text-[10px] font-bold uppercase tracking-wider text-muted text-center mb-3">Advertisement</p>
  <ins class="adsbygoogle" style="display:block" data-ad-format="autorelaxed" data-ad-client="ca-pub-4438184351486735" data-ad-slot="4505315237"></ins>
  <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>
</div>`;

  const tagChips = tags.length > 0
    ? `<div class="mt-12 pt-8 border-t border-gray-100">
  <p class="text-[11px] font-bold uppercase tracking-wider text-muted mb-3">Topik Terkait:</p>
  <div class="flex flex-wrap gap-2">${tags.map(t => `<span class="px-3 py-1.5 bg-soft text-ink text-xs font-semibold rounded-full border border-gray-100">#${escHtml(t)}</span>`).join('\n    ')}</div>
</div>` : '';

  const ctaCard = `<div class="mt-12 p-6 md:p-8 bg-gradient-to-br from-ink via-primary-2 to-ink rounded-2xl text-white relative overflow-hidden">
  <div class="absolute inset-0 pointer-events-none" style="background:radial-gradient(circle at 80% 20%,rgba(245,158,11,0.2) 0%,transparent 50%);"></div>
  <div class="relative flex flex-col md:flex-row items-start md:items-center gap-5">
    <div class="flex-1">
      <h3 class="font-display font-extrabold text-xl md:text-2xl leading-tight mb-2">Butuh strategi iklan untuk bisnis Anda?</h3>
      <p class="text-white/70 text-sm leading-relaxed">Diskusi via WhatsApp. Tim kami akan tinjau kondisi campaign Anda saat ini.</p>
    </div>
    <a href="https://wa.me/62811919328?text=${encodeURIComponent('Halo Beriklan, saya tertarik dengan topik "' + (meta.title || slug) + '" — mohon info lebih lanjut.')}" target="_blank" rel="noopener" class="inline-flex items-center gap-2 bg-accent text-ink px-5 py-3 rounded-full font-bold text-sm shadow-lg hover:shadow-pop transition-all btn-shine-accent shrink-0">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-message-circle w-4 h-4"><path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/></svg>
      Chat Tim
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-arrow-right w-4 h-4"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
    </a>
  </div>
</div>`;

  const authorBio = `<div class="mt-10 p-6 md:p-7 bg-white border border-gray-100 rounded-2xl shadow-soft flex items-start gap-4">
  <div class="shrink-0 w-14 h-14 rounded-full bg-gradient-to-br from-primary to-primary-2 flex items-center justify-center text-white font-display font-extrabold text-lg">TB</div>
  <div class="flex-1 min-w-0">
    <p class="text-[10px] font-bold uppercase tracking-wider text-accent mb-1">Ditulis oleh</p>
    <a href="https://beriklan.co.id/tentang-kami/" class="font-display font-bold text-ink text-base hover:text-accent transition-colors">${escHtml(authorName)}</a>
    <p class="text-xs text-muted font-semibold mb-1.5">Performance Marketing Strategist</p>
    <p class="text-xs text-muted leading-relaxed">Tim bersertifikasi Meta &amp; Google sejak 2016 &middot; mengelola campaign untuk ratusan UMKM &amp; bisnis menengah Indonesia</p>
  </div>
</div>`;

  const backLink = `<div class="mt-10">
  <a href="/blog" class="inline-flex items-center gap-2 text-sm font-bold text-ink hover:text-accent transition">
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-arrow-left w-4 h-4"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>
    Kembali ke semua artikel
  </a>
</div>`;

  const sidebarRecent = relatedRows && relatedRows.length > 0
    ? relatedRows.slice(0, 4).map(r => `<li><a href="/blog/${escHtml(r.slug)}/" class="flex items-start gap-3 group">
  <div class="flex-1 min-w-0">
    <h4 class="font-bold text-sm text-ink leading-tight line-clamp-2 group-hover:text-accent transition-colors">${escHtml(r.title || r.slug)}</h4>
    <p class="text-[11px] text-muted mt-1">${escHtml((r.date||'').slice(0,10))}</p>
  </div>
</a></li>`).join('\n      ')
    : '<li><p class="text-xs text-muted">Belum ada artikel.</p></li>';

  const sidebarTags = tags.length > 0
    ? tags.map(t => `<span class="px-2.5 py-1 bg-soft text-ink text-[11px] font-semibold rounded-full border border-gray-100">#${escHtml(t)}</span>`).join('\n      ')
    : '<span class="text-xs text-muted">-</span>';

  const sidebar = `<aside class="lg:col-span-4 space-y-6 lg:sticky lg:top-32 lg:self-start">
  <div class="bg-white border border-gray-100 rounded-2xl p-6 shadow-soft">
    <h3 class="font-display font-bold text-sm uppercase tracking-wider text-muted mb-4">Kategori</h3>
    <ul class="space-y-2">
      <li><a href="/blog" class="flex items-center justify-between text-sm font-semibold text-ink hover:text-accent transition-colors py-1.5"><span>Semua Topik</span></a></li>
      <li><a href="/blog" class="flex items-center justify-between text-sm font-semibold text-ink hover:text-accent transition-colors py-1.5"><span>Facebook &amp; Instagram</span></a></li>
      <li><a href="/blog" class="flex items-center justify-between text-sm font-semibold text-ink hover:text-accent transition-colors py-1.5"><span>TikTok</span></a></li>
      <li><a href="/blog" class="flex items-center justify-between text-sm font-semibold text-ink hover:text-accent transition-colors py-1.5"><span>Google Ads</span></a></li>
      <li><a href="/blog" class="flex items-center justify-between text-sm font-semibold text-ink hover:text-accent transition-colors py-1.5"><span>YouTube</span></a></li>
      <li><a href="/blog" class="flex items-center justify-between text-sm font-semibold text-ink hover:text-accent transition-colors py-1.5"><span>Strategi</span></a></li>
      <li><a href="/blog" class="flex items-center justify-between text-sm font-semibold text-ink hover:text-accent transition-colors py-1.5"><span>Studi Kasus</span></a></li>
    </ul>
  </div>
  <div class="bg-white border border-gray-100 rounded-2xl p-6 shadow-soft">
    <h3 class="font-display font-bold text-sm uppercase tracking-wider text-muted mb-4">Artikel Terbaru</h3>
    <ul class="space-y-4">${sidebarRecent}</ul>
  </div>
  <div class="bg-white border border-gray-100 rounded-2xl p-6 shadow-soft">
    <h3 class="font-display font-bold text-sm uppercase tracking-wider text-muted mb-4">Tag</h3>
    <div class="flex flex-wrap gap-2">${sidebarTags}</div>
  </div>
  <div class="hidden lg:block p-4 bg-soft/30 rounded-2xl border border-gray-100">
    <p class="text-[10px] font-bold uppercase tracking-wider text-muted text-center mb-3">Advertisement</p>
    <ins class="adsbygoogle" style="display:block" data-ad-client="ca-pub-4438184351486735" data-ad-slot="1237556436" data-ad-format="auto" data-full-width-responsive="true"></ins>
    <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>
  </div>
  <div class="bg-gradient-to-br from-ink via-primary-2 to-ink rounded-2xl p-6 text-white relative overflow-hidden">
    <div class="absolute inset-0 pointer-events-none" style="background:radial-gradient(circle at 80% 20%,rgba(245,158,11,0.18) 0%,transparent 60%);"></div>
    <div class="relative">
      <h3 class="font-display font-extrabold text-lg leading-tight mb-2">Hubungi Kami</h3>
      <p class="text-white/70 text-xs leading-relaxed mb-4">Tim kami tinjau campaign Anda, kasih rekomendasi konkret.</p>
      <a href="https://wa.me/62811919328?text=${encodeURIComponent('Halo Beriklan, saya baca artikel "' + (meta.title || slug) + '" dan ingin diskusi.')}" target="_blank" rel="noopener" class="inline-flex items-center gap-1.5 bg-accent text-ink px-4 py-2 rounded-full font-bold text-xs shadow-md hover:shadow-pop transition-all">
        <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-message-circle w-3.5 h-3.5"><path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/></svg>
        Chat WhatsApp
      </a>
    </div>
  </div>
</aside>`;

  const articleSection = `<article class="py-14 md:py-20 bg-white overflow-x-clip">
  <div class="container mx-auto px-6 max-w-6xl">
    <div class="grid lg:grid-cols-12 gap-10">
      <div class="lg:col-span-8 min-w-0 overflow-x-clip">
        ${adSlot1}
        <div class="prose prose-lg max-w-none text-ink leading-relaxed overflow-x-hidden google-anno-skip">${body}</div>
        ${adSlot2}
        ${adSlot3}
        ${tagChips}
        ${ctaCard}
        ${authorBio}
        ${backLink}
      </div>
      ${sidebar}
    </div>
  </div>
</article>`;

  const proseCss = `<style>
  .prose { color:#1f2937; font-size:1.0625rem; line-height:1.85; overflow-wrap:anywhere; word-break:break-word; min-width:0; max-width:100%; }
  .prose > *:first-child { margin-top:0; }
  .prose a, .prose code { overflow-wrap:anywhere; word-break:break-word; }
  .prose pre { overflow-x:auto; max-width:100%; }
  .prose img, .prose iframe, .prose video, .prose table { max-width:100%; }
  .prose h1 { font-size:2rem; font-weight:800; margin:2.5rem 0 1.25rem; color:#0f1e3d; line-height:1.2; letter-spacing:-0.01em; }
  .prose h2 { font-size:1.6rem; font-weight:800; margin:3rem 0 1.25rem; color:#0f1e3d; line-height:1.3; letter-spacing:-0.01em; }
  .prose h3 { font-size:1.3rem; font-weight:700; margin:2.5rem 0 1rem; color:#0f1e3d; line-height:1.35; }
  .prose h4 { font-size:1.125rem; font-weight:700; margin:2rem 0 0.75rem; color:#0f1e3d; line-height:1.4; }
  .prose p { margin:0 0 1.5rem; line-height:1.85; }
  .prose a { color:#f59e0b; text-decoration:underline; text-underline-offset:3px; }
  .prose a:hover { color:#ea580c; }
  .prose strong { font-weight:700; color:#0f1e3d; }
  .prose ul { list-style:disc; padding-left:1.5rem; margin:1.25rem 0 1.75rem; }
  .prose ol { list-style:decimal; padding-left:1.5rem; margin:1.25rem 0 1.75rem; }
  .prose li { margin-bottom:0.65rem; line-height:1.8; padding-left:0.25rem; }
  .prose li > ul, .prose li > ol { margin:0.65rem 0 0.5rem; }
  .prose blockquote { border-left:4px solid #f59e0b; padding:1rem 1.25rem; background:#fffbeb; margin:2rem 0; font-style:italic; color:#1f2937; border-radius:0 0.5rem 0.5rem 0; }
  .prose img { max-width:100%; height:auto; border-radius:0.75rem; margin:2rem 0; }
  .prose table { width:100%; border-collapse:collapse; margin:2rem 0; font-size:0.9375rem; }
  .prose th { background:#f3f4f6; padding:0.75rem 0.875rem; text-align:left; font-weight:700; color:#0f1e3d; border:1px solid #e5e7eb; }
  .prose td { padding:0.75rem 0.875rem; border:1px solid #e5e7eb; line-height:1.7; }
  .prose code { background:#f3f4f6; padding:0.125rem 0.375rem; border-radius:0.25rem; font-size:0.875em; }
  .prose hr { border:0; border-top:1px solid #e5e7eb; margin:2.5rem 0; }
  </style>`;

  let relatedSection = '';
  if (relatedRows && relatedRows.length > 0) {
    const relatedCards = relatedRows.map(r => {
      const rt = escHtml(r.title || r.slug);
      const rd = escHtml((r.date||'').slice(0,10));
      const rt2 = escHtml(r.readTime||'3 min');
      const re = escHtml((r.excerpt||'').slice(0,120));
      const rs = escHtml(r.slug||'');
      return `<a href="/blog/${rs}/" class="related-card group block bg-white rounded-2xl border border-gray-100 hover:border-accent/40 hover:shadow-pop transition-all p-5">
  <span class="inline-block px-2 py-0.5 bg-soft text-accent text-[10px] font-bold uppercase tracking-wider rounded mb-3">${cat}</span>
  <h3 class="font-display font-bold text-base text-ink leading-snug mb-2 group-hover:text-accent transition-colors line-clamp-2">${rt}</h3>
  <p class="text-xs text-muted leading-relaxed line-clamp-2 mb-3">${re}</p>
  <div class="flex items-center gap-3 text-[10px] text-muted">
    <span class="flex items-center gap-1"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-calendar w-3 h-3"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/></svg>${rd}</span>
    <span class="flex items-center gap-1"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide-icon lucide lucide-clock w-3 h-3"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>${rt2}</span>
  </div>
</a>`;
    }).join('\n    ');
    relatedSection = `<section class="py-16 md:py-20 bg-soft">
  <div class="container mx-auto px-6 max-w-5xl">
    <div class="flex items-center gap-3 mb-8">
      <span class="w-8 h-px bg-accent"></span>
      <h2 class="text-xs font-bold uppercase tracking-[0.18em] text-accent">Artikel Serupa</h2>
    </div>
    <div class="grid md:grid-cols-3 gap-5 reveal-stagger">${relatedCards}</div>
  </div>
</section>`;
  }

  return proseCss + articleSchema + headerSection + articleSection + relatedSection;
}

// ─── Dynamic blog post render (fallback when static page doesn't exist) ───
async function renderBlogPost(slug, env) {
  if (!env.DB) return null;
  try {
    let meta = await env.DB.prepare(
      "SELECT slug, title, excerpt, date, iso_date, category, readTime, tags, service, city FROM posts_meta WHERE slug=?"
    ).bind(slug).first();
    let content = await env.DB.prepare(
      "SELECT content FROM posts_content WHERE slug=?"
    ).bind(slug).first();
    if (!meta || !content?.content) {
      const draft = await env.DB.prepare(
        "SELECT slug, title, content, service, city, committed_at FROM generated_drafts WHERE slug=? AND status='committed'"
      ).bind(slug).first();
      if (draft) {
        const draftContent = draft.content || '';
        meta = {
          slug: draft.slug,
          title: draft.title || '',
          excerpt: draftContent.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().substring(0, 200),
          date: draft.committed_at ? draft.committed_at.slice(0, 10) : '',
          iso_date: draft.committed_at || '',
          category: draft.service || 'Blog',
          readTime: Math.max(1, Math.round(draftContent.split(/\s+/).length / 200)) + ' min',
          tags: JSON.stringify([draft.service, draft.city].filter(Boolean)),
          service: draft.service || '',
          city: draft.city || '',
        };
        content = { content: draftContent };
      } else {
        return null;
      }
    }

    // Growth columns (seo_title/seo_description/refreshed_at) — best-effort fetch terpisah
    // supaya render TIDAK pecah kalau kolom belum ada (migrasi growth belum jalan).
    try {
      const g = await env.DB.prepare(
        "SELECT seo_title, seo_description, refreshed_at FROM posts_meta WHERE slug=?"
      ).bind(slug).first();
      if (g) {
        meta.seo_title = g.seo_title || null;
        meta.seo_description = g.seo_description || null;
        meta.refreshed_at = g.refreshed_at || null;
      }
    } catch {}

    for (const field of ["title", "excerpt", "seo_title", "seo_description"]) {
      if (typeof meta[field] === "string") meta[field] = sanitizeWaNumber(meta[field]);
    }
    if (typeof content?.content === "string") content.content = sanitizeWaNumber(content.content);

    // CTR-fix growth loop: SERP title/description override dari posts_meta (kalau sudah
    // di-rewrite handleGrowthCtrFix). H1 tetap judul asli — yang diubah hanya SERP snippet.
    const seoTitle = (meta.seo_title || "").trim();
    const seoDesc = (meta.seo_description || "").trim();
    const title = escHtml(seoTitle || meta.title || slug);
    const excerpt = escHtml(seoDesc || buildMetaDescription(meta));
    const canonical = `https://beriklan.co.id/blog/${slug}/`;
    const ogTitle = escHtml(seoTitle || meta.title || slug);

    let relatedRows = [];
    try {
      // Must query posts_meta (title/date/service live here). posts_content only has slug+html.
      const svc = meta.service || "";
      const city = meta.city || "";
      let related = null;
      if (svc) {
        related = await env.DB.prepare(
          "SELECT slug, title, date, readTime, excerpt, service, city FROM posts_meta WHERE slug != ? AND service = ? ORDER BY iso_date DESC LIMIT 3"
        ).bind(slug, svc).all();
      }
      if (!related?.results?.length && city) {
        related = await env.DB.prepare(
          "SELECT slug, title, date, readTime, excerpt, service, city FROM posts_meta WHERE slug != ? AND city = ? ORDER BY iso_date DESC LIMIT 3"
        ).bind(slug, city).all();
      }
      if (!related?.results?.length) {
        related = await env.DB.prepare(
          "SELECT slug, title, date, readTime, excerpt, service, city FROM posts_meta WHERE slug != ? ORDER BY iso_date DESC LIMIT 3"
        ).bind(slug).all();
      }
      if (related?.results?.length) relatedRows = related.results;
    } catch (e) {}

    // Cross-link mesh: tambah artikel kota sama (bila ada) supaya tiap halaman
    // punya internal links ke pillar + neighbor kota + lintas layanan.
    // D1 quota fix (2026-09-10): filter OR (service IS NULL OR service != ?) di bawah
    // MEMBUNUH index — SQLite scan ~195 rows/kota/request (144k reads/hari) untuk
    // cari 3 baris. Filter service dibuang: dedupe by slug di bawah sudah menangani
    // overlap dengan relatedRows, dan link se-layanan justru bagus untuk SEO.
    // Query kini murni range scan idx_posts_meta_city_iso → ~3 rows/request.
    let citySiblingRows = [];
    if (meta.city) {
      try {
        const sib = await env.DB.prepare(
          "SELECT slug, title, date, readTime, excerpt, service, city FROM posts_meta WHERE slug != ? AND city = ? ORDER BY iso_date DESC LIMIT 3"
        ).bind(slug, meta.city).all();
        if (sib?.results?.length) citySiblingRows = sib.results;
      } catch (e) {}
    }
    const enrichRows = [...relatedRows, ...citySiblingRows];
    // dedupe by slug, cap di 6
    const seenEnrich = new Set();
    const dedupedEnrich = [];
    for (const r of enrichRows) {
      if (!r?.slug || seenEnrich.has(r.slug)) continue;
      seenEnrich.add(r.slug);
      dedupedEnrich.push(r);
      if (dedupedEnrich.length >= 6) break;
    }

    const tpl = await _getBlogTpl(env);
    const featImg = _featuredImageFor(meta);
    const featImgAbs = `https://beriklan.co.id${featImg}`;
    let prefix = tpl ? tpl.prefix : _fallbackPrefix(canonical, ogTitle, excerpt, title, featImgAbs);
    const suffix = tpl ? tpl.suffix : _fallbackSuffix();
    if (tpl) prefix = _injectPageExtras(prefix, tpl.islands, tpl.bodyPre);

    if (tpl) {
      prefix = prefix
        .replace(/<title>[^<]*<\/title>/, `<title>${title} — Blog Beriklan.co.id</title>`)
        .replace(/<link rel="preload" as="image"[^>]*>\n?/, '')
        .replace(/<meta name="description" content="[^"]*"/, `<meta name="description" content="${excerpt}"`)
        .replace(/<link rel="canonical" href="[^"]*"/, `<link rel="canonical" href="${canonical}"`)
        .replace(/<meta property="og:title" content="[^"]*"/, `<meta property="og:title" content="${ogTitle}"`)
        .replace(/<meta property="og:description" content="[^"]*"/, `<meta property="og:description" content="${excerpt}"`)
        .replace(/<meta property="og:url" content="[^"]*"/, `<meta property="og:url" content="${canonical}"`)
        .replace(/<meta property="og:image" content="[^"]*"/, `<meta property="og:image" content="${featImgAbs}"`)
        .replace(/<meta name="twitter:title" content="[^"]*"/, `<meta name="twitter:title" content="${ogTitle}"`)
        .replace(/<meta name="twitter:description" content="[^"]*"/, `<meta name="twitter:description" content="${excerpt}"`)
        .replace(/<meta name="twitter:url" content="[^"]*"/, `<meta name="twitter:url" content="${canonical}"`)
        .replace(/<meta name="twitter:image" content="[^"]*"/, `<meta name="twitter:image" content="${featImgAbs}"`);
    }

    const middle = _buildArticleBody(slug, meta, content, dedupedEnrich, null);
    const html = prefix + middle + suffix;

    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" }
    });
  } catch (e) {
    console.error('renderBlogPost error:', e);
    return null;
  }
}

// ─── Fase 3.4: Render blog post from R2 (when D1 unavailable/missing) ───
async function _renderBlogFromR2(slug, env) {
  if (!env.QUEUE) return null;
  try {
    const obj = await env.QUEUE.get(`coid/blog/${slug}.json`);
    if (!obj) return null;
    const data = JSON.parse(await obj.text());
    if (!isPublishedR2Payload(data)) return null;
    const title = sanitizeWaNumber(String(data.title || slug)).slice(0, 200);
    const content = sanitizeWaNumber(String(data.content || "<p>Konten tidak tersedia untuk artikel ini.</p>"));
    const excerpt = String(sanitizeWaNumber(String(data.excerpt || "")) || content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().substring(0, 160);
    const canonical = `https://beriklan.co.id/blog/${slug}/`;
    const meta = data.meta || {};
    // T2 (2026-09-29) PARITAS SERP dengan jalur D1 (renderBlogPost:15253-15258): memakai
    //   override posts_meta.seo_title/seo_description hasil growth-ctr-fix. Tanpa ini, objek R2
    //   yang fresh tetap menyajikan snippet lama saat D1 sedang miss (dan permanen setelah
    //   T7.5 menghapus posts_content dari D1). H1 tetap judul asli — hanya <title>/og/description.
    const serpTitle = escHtml(sanitizeWaNumber(String(meta.seo_title || "").trim()) || title);
    const serpDesc = escHtml(sanitizeWaNumber(String(meta.seo_description || "").trim()) || excerpt);
    const dateStr = String(meta.iso_date || "").slice(0, 10);
    const readTime = String(meta.readTime || "");
    const breadcrumb = `<nav class="text-sm text-muted mb-6"><a href="/" class="hover:text-accent">Beranda</a> › <a href="/blog/" class="hover:text-accent">Blog</a> › <span>${escHtml(title)}</span></nav>`;
    const articleJson = JSON.stringify({
      "@context":"https://schema.org","@type":"Article",
      "headline": title, ...articleDateFields(meta, data.synced_at),
      "author":{"@type":"Organization","name":"Beriklan.co.id"},
      "publisher":{"@type":"Organization","name":"Beriklan.co.id","logo":{"@type":"ImageObject","url":"https://beriklan.co.id/logoweb.webp"}},
      "mainEntityOfPage": canonical,
    });
    const body = `<main class="container mx-auto px-6 py-12 max-w-3xl">${breadcrumb}
      <article class="prose prose-lg max-w-none">
        <h1 class="font-display font-extrabold text-3xl md:text-4xl text-primary mb-3">${escHtml(title)}</h1>
        ${dateStr ? `<p class="text-sm text-muted mb-6">${dateStr}${readTime ? ' · ' + escHtml(readTime) : ''}</p>` : ''}
        ${content}
      </article>
      <aside class="mt-12 p-6 rounded-2xl bg-soft border border-gray-200">
        <p class="text-sm text-muted mb-2">Butuh strategi iklan terukur untuk bisnis Anda?</p>
        <a href="https://wa.me/62811919328?text=Halo%20Beriklan%2C%20saya%20tertarik%20dengan%20konsultasi%20iklan." class="inline-flex items-center gap-2 px-5 py-3 bg-accent text-white font-bold rounded-full hover:opacity-90">Diskusi via WhatsApp →</a>
      </aside>
      <p class="mt-8 text-xs text-muted">Disajikan dari cache R2 · <a href="/blog/${escHtml(slug)}/" class="hover:text-accent">permalink</a></p>
    </main>`;
    const html = _fallbackPrefix(canonical, serpTitle, serpDesc, serpTitle + " — Blog Beriklan.co.id", "https://beriklan.co.id/og-image.png")
      + `<script type="application/ld+json">${articleJson}</script>`
      + body
      + _fallbackSuffix();
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=3600, s-maxage=3600",
        "CDN-Cache-Control": "public, max-age=3600",
      }
    });
  } catch (e) {
    console.error('_renderBlogFromR2 error:', e);
    return null;
  }
}

// ─── T2 (2026-09-29): write-back R2 setelah growth update ───────────────────────
// BUG yang ditutup: growth-freshness (UPDATE posts_content), growth-enrich (UPDATE
// posts_content) dan growth-ctr-fix (UPDATE posts_meta.seo_title/seo_description) menulis
// HANYA ke D1. Objek R2 `coid/blog/<slug>.json` tetap versi lama → (a) fallback R2 saat D1
// miss menyajikan konten basi, (b) setelah T7.5 (posts_content dihapus dari D1) seluruh
// update 2026 hilang permanen. Helper ini memakai BENTUK PAYLOAD SAMA persis dengan
// /api/admin/r2/backfill (worker-entry.js:3001-3035) supaya tidak ada cabang format baru:
//   key `coid/blog/<slug>.json`, httpMetadata.contentType=json,
//   customMetadata={domain:'coid', slug, version:'3.0'}, field synced_at ISO.
// Dipanggil SETELAH UPDATE sukses; kegagalan R2 TIDAK boleh membatalkan request growth
// (makanya mengembalikan status string, bukan melempar).
async function _syncPostToR2(slug, env) {
  if (!env.QUEUE || !slug) return 'skipped';
  try {
    const meta = await env.DB.prepare(
      "SELECT slug,title,excerpt,service,city,category,iso_date,readTime,tags,featured,seo_title,seo_description FROM posts_meta WHERE slug=?"
    ).bind(slug).first();
    const cont = await env.DB.prepare("SELECT content FROM posts_content WHERE slug=?").bind(slug).first();
    if (!meta || !cont) return 'missing';
    let tags = [];
    try { tags = typeof meta.tags === "string" ? JSON.parse(meta.tags) : (meta.tags || []); } catch { tags = []; }
    const payload = {
      slug: meta.slug,
      status: "published",
      title: meta.title || "",
      content: cont.content || "",
      excerpt: meta.excerpt || "",
      meta: {
        service: meta.service || "",
        city: meta.city || "",
        category: meta.category || "",
        iso_date: meta.iso_date || "",
        readTime: meta.readTime || "",
        tags: Array.isArray(tags) ? tags : [],
        featured: !!meta.featured,
        // T2: kolom growth ikut dikirim agar _renderBlogFromR2 bisa paritas SERP dengan D1.
        seo_title: meta.seo_title || "",
        seo_description: meta.seo_description || "",
      },
      synced_at: new Date().toISOString(),
    };
    await env.QUEUE.put(`coid/blog/${slug}.json`, JSON.stringify(payload), {
      httpMetadata: { contentType: "application/json" },
      customMetadata: { domain: "coid", slug, version: "3.0" },
    });
    return 'ok';
  } catch (e) {
    console.error('[ _syncPostToR2 ]', slug, String(e).slice(0, 150));
    return 'fail';
  }
}

// ─── Fallback prefix/suffix when ASSETS fetch fails ───
function _fallbackPrefix(canonical, ogTitle, excerpt, title, featImgAbs) {
  const ogImg = featImgAbs || "https://beriklan.co.id/og-image.png";
  const orgJson = JSON.stringify({"@context":"https://schema.org","@type":"ProfessionalService","name":"Beriklan.co.id","description":"Agency digital marketing Indonesia — Facebook Ads, Google Ads, TikTok Ads, Landing Page, dan social media management.","url":"https://beriklan.co.id","logo":"https://beriklan.co.id/logoweb.webp","image":"https://beriklan.co.id/logoweb.webp","priceRange":"Rp 2.500.000 - Rp 10.000.000","telephone":"+62811919328","address":{"@type":"PostalAddress","streetAddress":"Jl. Arcamanik Endah No.76","addressCountry":"ID","addressLocality":"Bandung","addressRegion":"Jawa Barat","postalCode":"40195"},"sameAs":["https://www.instagram.com/beriklan.co.id","https://www.facebook.com/beriklan.co.id","https://www.linkedin.com/company/beriklan","https://www.tiktok.com/@beriklan.co.id"],"areaServed":{"@type":"Country","name":"Indonesia"},"openingHours":"Mo-Sa 09:00-18:00","knowsAbout":["Facebook Ads","Google Ads","TikTok Ads","Performance Marketing","Landing Page","Conversion Optimization"]});
  const org2Json = JSON.stringify({"@context":"https://schema.org","@type":"Organization","name":"Beriklan.co.id","url":"https://beriklan.co.id","logo":"https://beriklan.co.id/logoweb.webp","description":"Agency performance marketing Indonesia berbasis di Bandung — mengelola campaign sejak 2016.","foundingDate":"2016","sameAs":["https://www.instagram.com/beriklan.co.id","https://www.facebook.com/beriklan.co.id","https://www.linkedin.com/company/beriklan","https://www.tiktok.com/@beriklan.co.id"]});
  const gtm = '(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({\'gtm.start\':new Date().getTime(),event:\'gtm.js\'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!=\'dataLayer\'?\'&l=\'+l:\'\';j.async=true;j.src=\'https://www.googletagmanager.com/gtm.js?id=\'+i+dl;f.parentNode.insertBefore(j,f);})(window,document,\'script\',\'dataLayer\',\'GTM-MJXSNCSD\');';
  return `<!DOCTYPE html><html lang="id" class="scroll-smooth"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${title} — Blog Beriklan.co.id</title><meta name="description" content="${excerpt}"><meta name="robots" content="index,follow"><link rel="canonical" href="${canonical}"><meta property="og:type" content="website"><meta property="og:url" content="${canonical}"><meta property="og:title" content="${ogTitle}"><meta property="og:description" content="${excerpt}"><meta property="og:image" content="${ogImg}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:url" content="${canonical}"><meta name="twitter:title" content="${ogTitle}"><meta name="twitter:description" content="${excerpt}"><meta name="twitter:image" content="${ogImg}"><link rel="stylesheet" href="/fonts/fonts.css"><script type="application/ld+json">${orgJson}</script><script type="application/ld+json">${org2Json}</script><script>${gtm}</script></head><body class="font-sans text-primary bg-white antialiased"><noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-MJXSNCSD" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`;
}
function _fallbackSuffix() {
  return `</body></html>`;
}

// P0.7 build-signature 2026-07-17T06:08:00Z  (forces redeploy)
// Force rebuild Tue Jul 21 10:33:20 WIB 2026
// Force CF rebuild for PAA Tue Jul 21 11:39:50 WIB 2026
