import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, test } from "node:test";

import worker from "../src/worker-entry.js";
import {
  articleDateFields,
  blogCacheUrl,
  blogSlugFromUrl,
  buildBlogUrls,
  filterIndexingRows,
  isPublishedR2Payload,
  normalizeIndexingUrl,
  publishedIndexingPredicate,
  schemaDate,
} from "../src/publication-policy.js";

const ADMIN_TOKEN = "test-admin-token";
const ctx = { waitUntil() {} };
const originalCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
let cacheRequests = [];
let cachePuts = [];

before(() => {
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: {
      default: {
        async match(request) {
          cacheRequests.push(String(request.url));
          return undefined;
        },
        async put(request, response) {
          cachePuts.push({ url: String(request.url), response });
        },
      },
    },
  });
});

beforeEach(() => {
  cacheRequests = [];
  cachePuts = [];
});

after(() => {
  if (originalCaches) Object.defineProperty(globalThis, "caches", originalCaches);
  else delete globalThis.caches;
});

function createDb(t, options = {}) {
  const db = new DatabaseSync(":memory:");
  const indexingColumns = options.legacyIndexingSchema
    ? `submitted_at TEXT`
    : `submitted_at TEXT,
      gsc_submitted_at TEXT,
      indexnow_at TEXT,
      index_state TEXT,
      index_checked_at TEXT,
      resubmit_count INTEGER DEFAULT 0,
      operation_previous_status TEXT,
      operation_started_at TEXT`;
  db.exec(`
    CREATE TABLE posts_meta (
      slug TEXT PRIMARY KEY,
      title TEXT,
      excerpt TEXT,
      date TEXT,
      iso_date TEXT,
      category TEXT,
      readTime TEXT,
      tags TEXT,
      service TEXT,
      city TEXT,
      seo_title TEXT,
      seo_description TEXT,
      refreshed_at TEXT,
      featured INTEGER DEFAULT 0,
      generated INTEGER DEFAULT 0,
      iso_updated TEXT
    );
    CREATE TABLE posts_content (slug TEXT PRIMARY KEY, content TEXT);
    CREATE TABLE generated_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      status TEXT,
      title TEXT,
      content TEXT,
      service TEXT,
      city TEXT,
      intent TEXT,
      priority_score INTEGER DEFAULT 50,
      source TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      committed_at TEXT
    );
    CREATE TABLE pending_indexing (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      ${indexingColumns}
    );
    CREATE TABLE cron_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      cron TEXT,
      value TEXT,
      enabled INTEGER,
      label TEXT
    );
    CREATE TABLE keyword_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      keyword TEXT,
      keyword_normalized TEXT,
      article_slug TEXT,
      status TEXT,
      published_at TEXT
    );
    CREATE TABLE cron_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT,
      google_ok INTEGER,
      google_fail INTEGER,
      indexnow_ok INTEGER,
      indexnow_fail INTEGER,
      urls_processed INTEGER
    );
  `);

  const plain = row => (row ? { ...row } : null);
  const runStatement = Symbol("runStatement");
  const stats = { batchCalls: 0 };
  const adapter = {
    prepare(sql) {
      let statement;
      let params = [];
      const getStatement = () => {
        if (!statement) statement = db.prepare(sql);
        return statement;
      };
      const execute = () => {
        if (options.failRun?.(sql, params)) {
          throw new Error(options.failMessage || "injected write failure");
        }
        const outcome = getStatement().run(...params);
        return {
          success: true,
          meta: {
            changes: Number(outcome.changes),
            last_row_id: Number(outcome.lastInsertRowid),
          },
        };
      };
      const result = () => ({
        async all() {
          return { results: getStatement().all(...params).map(plain) };
        },
        async first() {
          return plain(getStatement().get(...params));
        },
        async run() {
          return execute();
        },
        [runStatement]: execute,
        bind(...values) { params = values; return result(); },
      });
      return result();
    },
    async batch(statements) {
      stats.batchCalls++;
      if (options.failBatch === true || options.failBatch?.(stats.batchCalls, statements)) {
        throw new Error("injected batch failure");
      }
      db.exec("BEGIN");
      try {
        const results = statements.map(statement => statement[runStatement]());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };

  t.after(() => db.close());
  return { db, adapter, stats };
}

async function insert(adapter, sql, ...params) {
  await adapter.prepare(sql).bind(...params).run();
}

async function select(adapter, sql, ...params) {
  return (await adapter.prepare(sql).bind(...params).all()).results;
}

async function seedPublicationRows(adapter) {
  const now = new Date().toISOString();
  await insert(
    adapter,
    "INSERT INTO posts_meta(slug,title,excerpt,iso_date,service,city,featured) VALUES (?,?,?,?,?,?,1)",
    "published", "Published", "Published excerpt", now, "jasa-digital-marketing", "Bandung"
  );
  await insert(
    adapter,
    "INSERT INTO generated_drafts(slug,status,title,content,service,city,committed_at) VALUES (?,?,?,?,?,?,?)",
    "committed", "committed", "Committed", "<p>Committed content</p>", "jasa-digital-marketing", "Bandung", now
  );
  await insert(
    adapter,
    "INSERT INTO generated_drafts(slug,status,title,content,service,city) VALUES (?,?,?,?,?,?)",
    "draft", "draft", "Draft", "<p>Draft content</p>", "jasa-digital-marketing", "Bandung"
  );
}

async function seedPublishableDrafts(adapter, count, prefix = "pacing") {
  const content = `<p>${"Konten artikel yang cukup panjang untuk melewati gerbang kualitas publikasi. ".repeat(30)}</p>`;
  for (let index = 1; index <= count; index++) {
    await insert(
      adapter,
      "INSERT INTO generated_drafts(slug,status,title,content,service,city,intent,priority_score) VALUES (?,'draft',?,?,?,?,?,?)",
      `${prefix}-${index}`,
      `Jasa Iklan Digital Marketing di Bandung ${index}`,
      content,
      "jasa-digital-marketing",
      "Bandung",
      "commercial",
      50
    );
  }
}

function r2Object(data) {
  return { async text() { return JSON.stringify(data); } };
}

function baseEnv(adapter, overrides = {}) {
  return {
    DB: adapter,
    ADMIN_TOKEN,
    ASSETS: { async fetch() { return new Response("Not Found", { status: 404 }); } },
    ...overrides,
  };
}

async function withFetchMock(routes, callback) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const route = routes.find(item => item.match(url));
    if (!route) throw new Error(`Unexpected fetch: ${url}`);
    return route.respond(init, calls);
  };
  try {
    return await callback(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function indexNowMock() {
  return {
    match: url => /indexnow/.test(url),
    respond: () => new Response("", { status: 200 }),
  };
}

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const serviceAccount = JSON.stringify({
  client_email: "test@example.invalid",
  private_key: privateKey,
  token_uri: "https://oauth.example.invalid/token",
});
const oauthMock = {
  match: url => url === "https://oauth.example.invalid/token",
  respond: () => Response.json({ access_token: "test-access-token" }),
};

function gscIndexingMock(submittedUrls) {
  return {
    match: url => url.includes("indexing.googleapis.com"),
    respond(init) {
      submittedUrls.push(JSON.parse(init.body).url);
      return new Response("", { status: 200 });
    },
  };
}

function indexInspectionMock(inspectedUrls) {
  return {
    match: url => url.includes("urlInspection"),
    respond(init) {
      inspectedUrls.push(JSON.parse(init.body).inspectionUrl);
      return Response.json({ inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } });
    },
  };
}

test("normalizes canonical blog URLs and rejects credential-bearing input", () => {
  assert.equal(normalizeIndexingUrl("http://www.beriklan.co.id/Blog/My-Post?utm_source=x#section"), "https://beriklan.co.id/blog/my-post/");
  assert.equal(normalizeIndexingUrl("HTTPS://WWW.BERIKLAN.CO.ID./Blog/My-Post"), "https://beriklan.co.id/blog/my-post/");
  assert.equal(normalizeIndexingUrl("https://user:pass@beriklan.co.id/blog/post/"), null);
  assert.equal(normalizeIndexingUrl("not a url"), null);
  assert.equal(blogSlugFromUrl("https://beriklan.co.id/blog/My-Post"), "my-post");
  assert.equal(blogSlugFromUrl("https://example.com/blog/draft/"), null);
  assert.equal(blogSlugFromUrl("https://beriklan.co.id/blog/%E0%A4%A/"), "");
  assert.equal(blogCacheUrl("post"), "https://beriklan.co.id/blog/post/?__blog_cache=published-v2");
  assert.deepEqual(buildBlogUrls(["post", "post"]), ["https://beriklan.co.id/blog/post/"]);
});

test("filters only unpublished blog URLs while preserving non-blog rows", () => {
  const rows = [
    { url: "https://beriklan.co.id/blog/published/" },
    { url: "https://www.beriklan.co.id/blog/committed/?x=1" },
    { url: "https://beriklan.co.id/blog/draft/" },
    { url: "https://beriklan.co.id/blog/pending/" },
    { url: "https://beriklan.co.id/blog/rejected/" },
    { url: "https://beriklan.co.id/jasa-digital-marketing/" },
    { url: "https://example.com/blog/draft/" },
  ];
  const result = filterIndexingRows(rows, ["PUBLISHED", "committed"]);
  assert.deepEqual(result.rows.map(row => row.url), [
    "https://beriklan.co.id/blog/published/",
    "https://www.beriklan.co.id/blog/committed/?x=1",
    "https://beriklan.co.id/jasa-digital-marketing/",
    "https://example.com/blog/draft/",
  ]);
  assert.equal(result.skipped, 3);
});

test("SQL publication predicate handles URL variants before LIMIT", t => {
  const { db } = createDb(t);
  db.exec(`
    INSERT INTO posts_meta(slug) VALUES ('published');
    INSERT INTO generated_drafts(slug,status) VALUES ('committed','committed'),('draft','draft');
    INSERT INTO pending_indexing(url,status) VALUES
      ('https://beriklan.co.id/blog/draft/','pending'),
      ('http://www.beriklan.co.id/blog/draft/?x=1','pending'),
      ('https://www.beriklan.co.id/BLOG/DRAFT#top','pending'),
      ('HTTPS://WWW.BERIKLAN.CO.ID./BLOG/DRAFT/','pending'),
      ('http://BERIKLAN.CO.ID./blog/draft/','pending'),
      ('https://beriklan.co.id/blog/published','pending'),
      ('http://beriklan.co.id/blog/committed/?x=1','pending'),
      ('https://beriklan.co.id/jasa-digital-marketing/','pending'),
      ('https://beriklan.co.id/blog/draft/extra','pending');
  `);
  const predicate = publishedIndexingPredicate("p");
  const rows = db.prepare(`
    SELECT p.url FROM pending_indexing p
    WHERE p.status='pending' AND ${predicate}
    ORDER BY p.id ASC LIMIT 10
  `).all();
  assert.deepEqual(rows.map(row => row.url), [
    "https://beriklan.co.id/blog/published",
    "http://beriklan.co.id/blog/committed/?x=1",
    "https://beriklan.co.id/jasa-digital-marketing/",
  ]);
  const firstPublished = db.prepare(`
    SELECT p.url FROM pending_indexing p
    WHERE p.status='pending' AND ${predicate}
    ORDER BY p.id ASC LIMIT 1
  `).get();
  assert.equal(firstPublished.url, "https://beriklan.co.id/blog/published");
  assert.equal(publishedIndexingPredicate("p; DROP TABLE posts_meta"), publishedIndexingPredicate("p"));
});

test("R2 publication status accepts published and legacy payloads only", () => {
  assert.equal(isPublishedR2Payload({ status: "published" }), true);
  assert.equal(isPublishedR2Payload({ status: "committed" }), true);
  assert.equal(isPublishedR2Payload({ title: "legacy" }), true);
  assert.equal(isPublishedR2Payload({ status: "draft" }), false);
  assert.equal(isPublishedR2Payload({ status: "pending" }), false);
  assert.equal(isPublishedR2Payload({ status: "rejected" }), false);
  assert.equal(isPublishedR2Payload(null), false);
});

test("Article date fields omit null, empty, and invalid dates", () => {
  assert.deepEqual(articleDateFields({}), {});
  assert.deepEqual(articleDateFields({ iso_date: null, refreshed_at: "" }), {});
  assert.deepEqual(articleDateFields({ iso_date: "not-a-date" }), {});
  assert.deepEqual(articleDateFields({ iso_date: "2026-11-27 08:30:00" }), {
    datePublished: "2026-11-27T08:30:00.000Z",
    dateModified: "2026-11-27T08:30:00.000Z",
  });
  assert.deepEqual(articleDateFields({ iso_date: "2026-11-27", refreshed_at: "2026-11-28T09:00:00Z" }), {
    datePublished: "2026-11-27T00:00:00.000Z",
    dateModified: "2026-11-28T09:00:00.000Z",
  });
  assert.deepEqual(articleDateFields({}, "2026-11-29T10:00:00Z"), {
    dateModified: "2026-11-29T10:00:00.000Z",
  });
  assert.equal(schemaDate("invalid"), null);
});

test("known draft returns uncacheable 404 before R2 and uses versioned cache key", async t => {
  const { db, adapter } = createDb(t);
  await insert(adapter, "INSERT INTO generated_drafts(slug,status) VALUES (?,?)", "leaked-draft", "draft");
  let r2Reads = 0;
  const env = baseEnv(adapter, {
    QUEUE: { async get() { r2Reads++; return r2Object({ status: "published", title: "Leaked" }); } },
  });
  const response = await worker.fetch(new Request("https://beriklan.co.id/blog/leaked-draft/"), env, ctx);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(r2Reads, 0);
  assert.equal(cachePuts.length, 0);
  assert.deepEqual(cacheRequests, ["https://beriklan.co.id/blog/leaked-draft/?__blog_cache=published-v2"]);
  assert.equal(db.prepare("SELECT status FROM generated_drafts").get().status, "draft");
});

test("missing blog returns standard uncacheable 404 after all fallbacks", async t => {
  const { adapter } = createDb(t);
  let assetReads = 0;
  const env = baseEnv(adapter, {
    ASSETS: {
      async fetch() {
        assetReads++;
        return new Response("Not Found", { status: 404 });
      },
    },
  });
  const response = await worker.fetch(new Request("https://beriklan.co.id/blog/missing-post/"), env, ctx);
  assert.equal(response.status, 404);
  assert.equal(await response.text(), "Not Found");
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(assetReads, 1);
  assert.equal(cachePuts.length, 0);
});

test("missing blog keeps standard 404 headers when asset fetch fails", async t => {
  const { adapter } = createDb(t);
  let assetReads = 0;
  const env = baseEnv(adapter, {
    ASSETS: {
      async fetch() {
        assetReads++;
        throw new Error("asset fetch failed");
      },
    },
  });
  const response = await worker.fetch(new Request("https://beriklan.co.id/blog/missing-post/"), env, ctx);
  assert.equal(response.status, 404);
  assert.equal(await response.text(), "Not Found");
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(assetReads, 1);
  assert.equal(cachePuts.length, 0);
});

test("valid static blog fallback remains available when D1 and R2 miss", async t => {
  const { adapter } = createDb(t);
  const env = baseEnv(adapter, {
    ASSETS: {
      async fetch() {
        return new Response("<html>Static article</html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      },
    },
  });
  const response = await worker.fetch(new Request("https://beriklan.co.id/blog/static-article/"), env, ctx);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "<html>Static article</html>");
  assert.equal(cachePuts.length, 0);
});

test("R2 fallback rejects explicit draft status", async t => {
  const { adapter } = createDb(t);
  const env = baseEnv(adapter, {
    QUEUE: { async get() { return r2Object({ status: "draft", title: "Draft", content: "<p>Draft</p>" }); } },
  });
  const response = await worker.fetch(new Request("https://beriklan.co.id/blog/r2-draft/"), env, ctx);
  assert.equal(response.status, 404);
  assert.equal(cachePuts.length, 0);
});

test("R2 fallback serves published payload with valid Article dates", async t => {
  const { adapter } = createDb(t);
  const env = baseEnv(adapter, {
    QUEUE: {
      async get() {
        return r2Object({
          status: "published",
          title: "Published",
          content: "<p>Published content</p>",
          meta: { iso_date: "2026-11-27T08:00:00Z" },
          synced_at: "2026-11-27T09:00:00Z",
        });
      },
    },
  });
  const response = await worker.fetch(new Request("https://beriklan.co.id/blog/r2-published/"), env, ctx);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-source"), "r2");
  const html = await response.text();
  const schemas = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map(match => JSON.parse(match[1]));
  const article = schemas.find(schema => schema["@type"] === "Article");
  assert.equal(article.datePublished, "2026-11-27T08:00:00.000Z");
  assert.equal(article.dateModified, "2026-11-27T09:00:00.000Z");
  assert.equal(cachePuts.length, 1);
});

test("R2 fallback normalizes malformed WhatsApp links, telephone nodes, and display copy", async t => {
  const { adapter } = createDb(t);
  const env = baseEnv(adapter, {
    QUEUE: {
      async get() {
        return r2Object({
          status: "published",
          title: "Contact normalization",
          content: [
            '<p><a href="https://wa.me/6281234567890">WhatsApp</a></p>',
            '<p><a href="https://api.whatsapp.com/send?phone=628119193288">API WhatsApp</a></p>',
            '<p><a href="tel:+62-811-9193-328">Telepon</a></p>',
            '<script type="application/ld+json">{"@type":"ContactPoint","telephone":"0811-919-328"}</script>',
            '<p>+62 81-1919-328</p>',
            '<p>0812-3456-7890</p>',
          ].join(""),
          meta: { iso_date: "2026-11-27T08:00:00Z" },
        });
      },
    },
  });
  const response = await worker.fetch(new Request("https://beriklan.co.id/blog/contact-normalization/"), env, ctx);
  assert.equal(response.status, 200);
  const html = await response.text();

  assert.match(html, /wa\.me\/62811919328/);
  assert.match(html, /send\?phone=62811919328/);
  assert.match(html, /tel:\+62811919328/);
  assert.match(html, /"telephone":"\+62811919328"/);
  assert.match(html, /\+62 811-9193-328/);
  for (const malformed of [
    "wa.me/6281234567890",
    "send?phone=628119193288",
    "tel:+62-811-9193-328",
    '"telephone":"0811-919-328"',
    "+62 81-1919-328",
    "0812-3456-7890",
  ]) {
    assert.equal(html.includes(malformed), false, malformed);
  }
});

test("manual index endpoint rejects drafts and normalizes accepted URLs", async t => {
  const { adapter } = createDb(t);
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO generated_drafts(slug,status) VALUES ('draft','draft')");
  const response = await worker.fetch(new Request("https://beriklan.co.id/api/index-url?token=test-admin-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ urls: [
      "https://beriklan.co.id/blog/draft/",
      "http://www.beriklan.co.id/blog/published?utm_source=test",
      "https://beriklan.co.id/jasa-digital-marketing/",
      "not-a-url",
    ] }),
  }), baseEnv(adapter), ctx);
  const payload = await response.json();
  assert.equal(payload.inserted, 2);
  assert.equal(payload.skipped_unpublished, 2);
  assert.deepEqual(payload.urls, [
    "https://beriklan.co.id/blog/published/",
    "https://beriklan.co.id/jasa-digital-marketing/",
  ]);
});

test("IndexNow cron submits published rows but not draft rows", async t => {
  const { adapter, stats } = createDb(t);
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO generated_drafts(slug,status) VALUES ('draft','draft')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending')", "https://beriklan.co.id/blog/draft/");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending')", "https://beriklan.co.id/blog/published/");
  await withFetchMock([indexNowMock()], async calls => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/indexnow?token=test-admin-token&count=10"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(payload.submitted, 1);
    const submission = calls.find(call => /indexnow/.test(call.url));
    const body = JSON.parse(submission.init.body);
    assert.deepEqual(body.urlList, ["https://beriklan.co.id/blog/published/"]);
    assert.equal(stats.batchCalls, 2);
  });
});

test("daily indexing pipeline applies publication predicate before its cap", async t => {
  const { adapter } = createDb(t);
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO generated_drafts(slug,status) VALUES ('draft','draft')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status,created_at) VALUES (?,'pending','2026-01-01')", "https://beriklan.co.id/blog/draft/");
  await insert(adapter, "INSERT INTO pending_indexing(url,status,created_at) VALUES (?,'pending','2026-01-02')", "https://beriklan.co.id/blog/published/");
  await withFetchMock([indexNowMock()], async calls => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/indexing?token=test-admin-token&debug=1"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(payload.urls, 1);
    const submission = calls.find(call => /indexnow/.test(call.url));
    assert.ok(submission);
    assert.deepEqual(JSON.parse(submission.init.body).urlList, ["https://www.beriklan.co.id/blog/published/"]);
  });
});

test("GSC indexing cron excludes draft rows", async t => {
  const { adapter, stats } = createDb(t);
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO generated_drafts(slug,status) VALUES ('draft','draft')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending')", "https://beriklan.co.id/blog/draft/");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending')", "https://beriklan.co.id/blog/published/");
  const submittedUrls = [];
  await withFetchMock([
    oauthMock,
    {
      match: url => url.includes("indexing.googleapis.com"),
      respond(init) {
        submittedUrls.push(JSON.parse(init.body).url);
        return new Response("", { status: 200 });
      },
    },
  ], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/gsc-indexing?token=test-admin-token&count=10"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(payload.submitted_count, 1, JSON.stringify(payload));
    assert.deepEqual(submittedUrls, ["https://beriklan.co.id/blog/published/"]);
    assert.equal(stats.batchCalls, 1);
  });
});

test("index verification initializes its skip counter and inspects only published rows", async t => {
  const { db, adapter, stats } = createDb(t);
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO generated_drafts(slug,status) VALUES ('draft','draft')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status,gsc_submitted_at) VALUES (?,'gsc_submitted','2026-01-01')", "https://beriklan.co.id/blog/draft/");
  await insert(adapter, "INSERT INTO pending_indexing(url,status,gsc_submitted_at) VALUES (?,'gsc_submitted','2026-01-01')", "https://beriklan.co.id/blog/published/");
  const inspectedUrls = [];
  await withFetchMock([
    oauthMock,
    {
      match: url => url.includes("urlInspection"),
      respond(init) {
        inspectedUrls.push(JSON.parse(init.body).inspectionUrl);
        return Response.json({ inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } });
      },
    },
  ], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/index-verify?token=test-admin-token&count=1&debug=1"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.checked, 1, JSON.stringify(payload));
    assert.equal(payload.skipped_unpublished, 0);
    assert.deepEqual(inspectedUrls, ["https://beriklan.co.id/blog/published/"]);
    assert.equal(stats.batchCalls, 1);
  });
  assert.equal(db.prepare("SELECT status FROM pending_indexing WHERE url LIKE '%/published/'").get().status, "indexed");
  assert.equal(db.prepare("SELECT status FROM pending_indexing WHERE url LIKE '%/draft/'").get().status, "gsc_submitted");
});

test("pending indexing cleanup preserves old rows under the safety hold", async t => {
  const { db, adapter } = createDb(t);
  await insert(
    adapter,
    "INSERT INTO pending_indexing(url,status,created_at) VALUES (?,'gsc_submitted','2025-01-01')",
    "https://beriklan.co.id/blog/published/"
  );

  const response = await worker.fetch(
    new Request("https://beriklan.co.id/api/admin/cleanup-indexing?token=test-admin-token"),
    baseEnv(adapter),
    ctx
  );
  const payload = await response.json();

  assert.equal(payload.ok, true);
  assert.deepEqual(
    payload.log.find(entry => entry.stage === "delete_old_completed"),
    { stage: "delete_old_completed", skipped: "disabled_by_safety_hold" }
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM pending_indexing WHERE url=? AND status='gsc_submitted'").get("https://beriklan.co.id/blog/published/").n,
    1
  );
});

test("admin bulk resubmit uses valid SQLite alias and leaves draft rows untouched", async t => {
  const { db, adapter } = createDb(t);
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO generated_drafts(slug,status) VALUES ('draft','draft')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status,gsc_submitted_at) VALUES (?,'pending','2026-01-01')", "https://beriklan.co.id/blog/draft/");
  await insert(adapter, "INSERT INTO pending_indexing(url,status,gsc_submitted_at) VALUES (?,'pending','2026-01-01')", "https://beriklan.co.id/blog/published/");
  const form = new FormData();
  form.set("resubmit_all", "1");
  await withFetchMock([indexNowMock()], async calls => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/admin/posts?token=test-admin-token", { method: "POST", body: form }), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(payload.submitted, 1);
    const submission = calls.find(call => /indexnow/.test(call.url));
    assert.deepEqual(JSON.parse(submission.init.body).urlList, ["https://www.beriklan.co.id/blog/published/"]);
  });
  assert.equal(db.prepare("SELECT gsc_submitted_at FROM pending_indexing WHERE url LIKE '%/draft/'").get().gsc_submitted_at, "2026-01-01");
  assert.equal(db.prepare("SELECT gsc_submitted_at FROM pending_indexing WHERE url LIKE '%/published/'").get().gsc_submitted_at, null);
});

test("R2 body backfill skips drafts and marks accepted co.id payloads published", async t => {
  const { adapter } = createDb(t);
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO generated_drafts(slug,status) VALUES ('draft','draft')");
  const writes = [];
  const env = baseEnv(adapter, {
    QUEUE: { async put(key, body) { writes.push({ key, payload: JSON.parse(body) }); } },
  });
  const response = await worker.fetch(new Request("https://beriklan.co.id/api/admin/r2/backfill?token=test-admin-token&domain=coid", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: [
      { slug: "draft", title: "Draft", content: "<p>Draft</p>" },
      { slug: "published", title: "Published", content: "<p>Published</p>" },
    ] }),
  }), env, ctx);
  const payload = await response.json();
  assert.equal(payload.written, 1);
  assert.equal(payload.skipped, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].key, "coid/blog/published.json");
  assert.equal(writes[0].payload.status, "published");
});

test("sitemap and posts index include published and committed rows only", async t => {
  const { adapter } = createDb(t);
  await seedPublicationRows(adapter);

  const sitemap = await worker.fetch(new Request("https://beriklan.co.id/sitemap-blog.xml"), baseEnv(adapter), ctx);
  assert.equal(sitemap.status, 200);
  const sitemapXml = await sitemap.text();
  assert.match(sitemapXml, /https:\/\/beriklan\.co\.id\/blog\/published\//);
  assert.match(sitemapXml, /https:\/\/beriklan\.co\.id\/blog\/committed\//);
  assert.doesNotMatch(sitemapXml, /https:\/\/beriklan\.co\.id\/blog\/draft\//);

  const index = await worker.fetch(new Request("https://beriklan.co.id/data/posts-index.json"), baseEnv(adapter), ctx);
  assert.equal(index.status, 200);
  const slugs = (await index.json()).map(row => row.slug);
  assert.deepEqual(slugs.sort(), ["committed", "published"]);
});

test("dynamic blog sitemap deduplicates committed rows and junk slugs", async t => {
  const { adapter } = createDb(t);
  await seedPublicationRows(adapter);
  await insert(
    adapter,
    "INSERT INTO posts_meta(slug,title,excerpt,iso_date,service,city) VALUES (?,?,?,?,?,?)",
    "committed", "Committed", "Committed excerpt", "2026-01-01T00:00:00Z", "jasa-digital-marketing", "Bandung"
  );
  await insert(
    adapter,
    "INSERT INTO generated_drafts(slug,status,title,content,service,city,committed_at) VALUES (?,?,?,?,?,?,?)",
    "seed-artifact", "committed", "Junk", "<p>Junk</p>", "jasa-digital-marketing", "Bandung", "2026-01-01T00:00:00Z"
  );

  const response = await worker.fetch(new Request("https://beriklan.co.id/sitemap-blog.xml"), baseEnv(adapter), ctx);
  assert.equal(response.status, 200);
  const body = await response.text();
  const locs = [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);

  assert.deepEqual(locs.sort(), [
    "https://beriklan.co.id/blog/committed/",
    "https://beriklan.co.id/blog/published/",
  ]);
  assert.equal(new Set(locs).size, locs.length);
  assert.doesNotMatch(body, /seed-artifact|exp-artifact/);
});

test("News and LLM discovery surfaces exclude draft rows", async t => {
  const { adapter } = createDb(t);
  await seedPublicationRows(adapter);

  for (const path of ["/news.xml", "/llms.txt", "/llms-full.txt"]) {
    const response = await worker.fetch(new Request(`https://beriklan.co.id${path}`), baseEnv(adapter), ctx);
    assert.equal(response.status, 200, path);
    const body = await response.text();
    assert.match(body, /https:\/\/beriklan\.co\.id\/blog\/published\//, path);
    assert.doesNotMatch(body, /https:\/\/beriklan\.co\.id\/blog\/draft\//, path);
    if (path.startsWith("/llms")) {
      assert.match(body, /Tidak ada kontrak minimum\. Paket manajemen bekerja per bulan/, path);
      assert.match(body, /WhatsApp \+62 811-9193-328/, path);
      assert.doesNotMatch(body, /(?:minimum|minimal)\s+3\s+bulan|kontrak\s+3\s+bulan|minimum contract/i, path);
    }
  }
});

test("News sitemap emits the News namespace, required elements, and valid UTC dates", async t => {
  const { adapter } = createDb(t);
  await seedPublicationRows(adapter);

  const response = await worker.fetch(new Request("https://beriklan.co.id/news.xml"), baseEnv(adapter), ctx);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^application\/xml/);
  const body = await response.text();

  assert.match(body, /<urlset[^>]+xmlns:news="http:\/\/www\.google\.com\/schemas\/sitemap-news\/0\.9"/);
  assert.match(body, /<loc>https:\/\/beriklan\.co\.id\/blog\/published\/<\/loc>/);
  assert.doesNotMatch(body, /https:\/\/beriklan\.co\.id\/blog\/draft\//);
  assert.doesNotMatch(body, /<news:publication_date>/);

  for (const tag of ["news:news", "news:publication", "news:name", "news:language", "news:title", "news:publicationDate"]) {
    assert.equal((body.match(new RegExp(`<${tag}>`, "g")) || []).length, 1, tag);
  }
  assert.match(body, /<news:name>Beriklan\.co\.id<\/news:name>/);
  assert.match(body, /<news:language>id<\/news:language>/);
  assert.match(body, /<news:title>Published<\/news:title>/);

  const publicationDates = [...body.matchAll(/<news:publicationDate>([^<]+)<\/news:publicationDate>/g)];
  assert.equal(publicationDates.length, 1);
  for (const match of publicationDates) {
    const value = match[1];
    assert.match(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/);
    const parsed = new Date(value);
    assert.equal(Number.isNaN(parsed.getTime()), false, value);
    assert.equal(parsed.toISOString().slice(0, 16) + "Z", value);
  }
});

test("News sitemap preserves HTTP 200 empty urlset when no recent rows exist", async t => {
  const { adapter } = createDb(t);
  const response = await worker.fetch(new Request("https://beriklan.co.id/news.xml"), baseEnv(adapter), ctx);

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^application\/xml/);
  assert.equal(
    await response.text(),
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>'
  );
  assert.equal(cachePuts.length, 0);
});

test("News sitemap preserves HTTP 200 empty urlset on database errors", async t => {
  const adapter = {
    prepare() {
      throw new Error("database unavailable");
    },
  };
  const response = await worker.fetch(new Request("https://beriklan.co.id/news.xml"), baseEnv(adapter), ctx);

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^application\/xml/);
  assert.equal(
    await response.text(),
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>'
  );
  assert.equal(cachePuts.length, 0);
});

test("indexing schema safeguard restores legacy columns before submission", async t => {
  const { db, adapter } = createDb(t, { legacyIndexingSchema: true });
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending')", "https://beriklan.co.id/blog/published/");

  await withFetchMock([indexNowMock()], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/indexnow?token=test-admin-token&count=10"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.submitted, 1);
  });

  const columns = new Set(db.prepare("PRAGMA table_info(pending_indexing)").all().map(row => row.name));
  for (const column of ["gsc_submitted_at", "index_state", "index_checked_at", "resubmit_count", "indexnow_at", "operation_previous_status", "operation_started_at"]) {
    assert.equal(columns.has(column), true, column);
  }
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_pending_indexnow'").get());
});

test("IndexNow leaves a durable lease when timestamp persistence fails", async t => {
  const { db, adapter } = createDb(t, { failBatch: call => call === 2 });
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending')", "https://beriklan.co.id/blog/published/");
  let externalCalls = 0;
  const acceptedEndpoint = {
    match: url => /indexnow/.test(url),
    respond: () => {
      externalCalls++;
      return new Response("", { status: 200 });
    },
  };

  await withFetchMock([acceptedEndpoint], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/indexnow?token=test-admin-token&count=10"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(response.status, 500);
    assert.equal(payload.ok, false);
    assert.equal(payload.error, "indexnow_persist_failed");
    assert.equal(payload.submitted, 0);
  });
  assert.equal(externalCalls, 1);
  const leased = db.prepare("SELECT status, operation_previous_status, operation_started_at, indexnow_at FROM pending_indexing").get();
  assert.equal(leased.status, "indexnow_submitting");
  assert.equal(leased.operation_previous_status, "pending");
  assert.ok(leased.operation_started_at);
  assert.equal(leased.indexnow_at, null);

  await withFetchMock([acceptedEndpoint], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/indexnow?token=test-admin-token&count=10"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.submitted.length, 0);
  });
  assert.equal(externalCalls, 1, "a current lease must block an immediate duplicate");

  db.prepare("UPDATE pending_indexing SET operation_started_at=datetime('now','-2 hours')").run();
  await withFetchMock([acceptedEndpoint], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/indexnow?token=test-admin-token&count=10"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(response.status, 200, JSON.stringify(payload));
    assert.equal(payload.submitted, 1);
  });
  assert.equal(externalCalls, 2, "a stale lease must recover instead of blocking forever");
  assert.equal(db.prepare("SELECT status FROM pending_indexing").get().status, "pending");
  assert.ok(db.prepare("SELECT indexnow_at FROM pending_indexing").get().indexnow_at);
});

test("IndexNow reports failure when every endpoint rejects the batch", async t => {
  const { db, adapter } = createDb(t);
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending')", "https://beriklan.co.id/blog/published/");
  const rejectedEndpoints = {
    match: url => /https:\/\/(?:www\.bing\.com|api\.indexnow\.org|yandex\.com)\/indexnow/.test(url),
    respond: () => new Response("unavailable", { status: 503 }),
  };

  await withFetchMock([rejectedEndpoints], async calls => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/indexnow?token=test-admin-token&count=10"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(response.status, 502);
    assert.equal(payload.ok, false);
    assert.equal(payload.error, "indexnow_submit_failed");
    assert.equal(payload.indexnow_engines, 0);
    assert.equal(payload.submitted, 0);
    assert.equal(calls.length, 3);
  });
  assert.equal(db.prepare("SELECT indexnow_at FROM pending_indexing").get().indexnow_at, null);
});

test("GSC quota is persisted before the next external submission", async t => {
  const { db, adapter } = createDb(t);
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published'),('second')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending'),(?,'pending')", "https://beriklan.co.id/blog/published/", "https://beriklan.co.id/blog/second/");
  const submittedUrls = [];
  const indexingMock = {
    match: url => url.includes("indexing.googleapis.com"),
    respond(init) {
      submittedUrls.push(JSON.parse(init.body).url);
      if (submittedUrls.length === 2) {
        const quota = db.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_used'").get();
        assert.equal(Number(quota?.value), 2, "each reservation must be visible before its external request");
      }
      return new Response("", { status: 200 });
    },
  };

  await withFetchMock([oauthMock, indexingMock], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/gsc-indexing?token=test-admin-token&count=10&debug=1"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.quota_used, 2, JSON.stringify(payload));
    assert.equal(submittedUrls.length, 2, JSON.stringify(payload));
  });
  assert.equal(Number(db.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_used'").get().value), 2);
});

test("GSC quota reservation failure stops before any external submission", async t => {
  const { db, adapter } = createDb(t, {
    failRun: (sql, params) => sql.includes("SET value=CAST(COALESCE(value,'0') AS INTEGER)+1") && params.length === 0,
  });
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published'),('second')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending'),(?,'pending')", "https://beriklan.co.id/blog/published/", "https://beriklan.co.id/blog/second/");
  const submittedUrls = [];

  await withFetchMock([oauthMock, gscIndexingMock(submittedUrls)], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/gsc-indexing?token=test-admin-token&count=10&debug=1"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(response.status, 500);
    assert.equal(payload.ok, false);
    assert.equal(payload.error, "gsc_claim_failed");
    assert.equal(payload.submitted_count, 0);
    assert.equal(submittedUrls.length, 0);
  });
  assert.equal(db.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_used'").get().value, "0");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pending_indexing WHERE status='gsc_submitted'").get().n, 0);
});

test("index verification quota reservation failure stops before inspection", async t => {
  const { db, adapter } = createDb(t, {
    failRun: (sql, params) => sql.includes("SET cron=CAST(COALESCE(cron,'0') AS INTEGER)+1") && params.length === 0,
  });
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('published'),('second')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status,gsc_submitted_at) VALUES (?,'gsc_submitted','2026-01-01'),(?,'gsc_submitted','2026-01-01')", "https://beriklan.co.id/blog/published/", "https://beriklan.co.id/blog/second/");
  const inspectedUrls = [];

  await withFetchMock([oauthMock, indexInspectionMock(inspectedUrls)], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/index-verify?token=test-admin-token&count=10&debug=1"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(response.status, 500);
    assert.equal(payload.ok, false);
    assert.equal(payload.error, "inspect_claim_failed");
    assert.equal(payload.checked, 0);
    assert.equal(inspectedUrls.length, 0);
  });
  assert.equal(db.prepare("SELECT cron FROM cron_settings WHERE name='iv_quota_used'").get().cron, "0");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pending_indexing WHERE status='gsc_submitted'").get().n, 2);
});

test("sync-posts queues each URL for exactly one dedicated indexing submission", async t => {
  const { db, adapter } = createDb(t);
  await seedPublishableDrafts(adapter, 1, "single-owner");

  await withFetchMock([], async calls => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/admin/sync/posts?token=test-admin-token"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(response.status, 200, JSON.stringify(payload));
    assert.equal(payload.d1_published, 1);
    assert.equal(payload.auto_index_enqueued, 1);
    assert.equal(payload.indexing_owner, "scheduled-queue");
    assert.equal(payload.gsc_submitted, 0);
    assert.equal(payload.indexnow_submitted, 0);
    assert.equal(calls.length, 0, "sync-posts must not submit externally");
  });

  const indexNowUrls = [];
  const gscUrls = [];
  await withFetchMock([
    {
      match: url => /indexnow/.test(url),
      respond(init) {
        indexNowUrls.push(...JSON.parse(init.body).urlList);
        return new Response("", { status: 200 });
      },
    },
    oauthMock,
    gscIndexingMock(gscUrls),
  ], async () => {
    const indexNowResponse = await worker.fetch(new Request("https://beriklan.co.id/api/cron/indexnow?token=test-admin-token&count=10"), baseEnv(adapter), ctx);
    const indexNowPayload = await indexNowResponse.json();
    assert.equal(indexNowResponse.status, 200, JSON.stringify(indexNowPayload));
    assert.equal(indexNowPayload.submitted, 1);

    const gscResponse = await worker.fetch(new Request("https://beriklan.co.id/api/cron/gsc-indexing?token=test-admin-token&count=10"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const gscPayload = await gscResponse.json();
    assert.equal(gscResponse.status, 200, JSON.stringify(gscPayload));
    assert.equal(gscPayload.submitted_count, 1);
  });

  assert.deepEqual(indexNowUrls, ["https://beriklan.co.id/blog/single-owner-1/"]);
  assert.deepEqual(gscUrls, ["https://beriklan.co.id/blog/single-owner-1/"]);
  const row = db.prepare("SELECT status, indexnow_at, gsc_submitted_at FROM pending_indexing").get();
  assert.equal(row.status, "gsc_submitted");
  assert.ok(row.indexnow_at);
  assert.ok(row.gsc_submitted_at);
  assert.equal(Number(db.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_used'").get().value), 1);
});

test("GSC preserves earlier successes when a later URL state fails", async t => {
  const { db, adapter } = createDb(t, {
    failRun: (sql, params) => sql.includes("SET status='gsc_submitted'") && params[0] === 1,
  });
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('first'),('second')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status) VALUES (?,'pending'),(?,'pending')", "https://beriklan.co.id/blog/first/", "https://beriklan.co.id/blog/second/");
  const submittedUrls = [];

  await withFetchMock([oauthMock, gscIndexingMock(submittedUrls)], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/gsc-indexing?token=test-admin-token&count=10&debug=1"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(response.status, 500);
    assert.equal(payload.error, "gsc_state_persist_failed");
    assert.equal(payload.submitted_count, 1);
    assert.equal(payload.unresolved_count, 1);
    assert.equal(submittedUrls.length, 2);
  });
  assert.equal(db.prepare("SELECT status FROM pending_indexing WHERE id=2").get().status, "gsc_submitted");
  assert.equal(db.prepare("SELECT status FROM pending_indexing WHERE id=1").get().status, "gsc_submitting");
  assert.equal(Number(db.prepare("SELECT value FROM cron_settings WHERE name='gsc_quota_used'").get().value), 2);

  await withFetchMock([oauthMock, gscIndexingMock(submittedUrls)], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/gsc-indexing?token=test-admin-token&count=10"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.submitted_count, 0);
  });
  assert.equal(submittedUrls.length, 2, "current leases must prevent immediate duplicate requests");
});

test("index verification preserves earlier results when a later URL state fails", async t => {
  const { db, adapter } = createDb(t, {
    failRun: (sql, params) => sql.includes("SET status='indexed'") && params[1] === 1,
  });
  await insert(adapter, "INSERT INTO posts_meta(slug) VALUES ('first'),('second')");
  await insert(adapter, "INSERT INTO pending_indexing(url,status,gsc_submitted_at) VALUES (?,'gsc_submitted','2026-01-01'),(?,'gsc_submitted','2026-01-01')", "https://beriklan.co.id/blog/first/", "https://beriklan.co.id/blog/second/");
  const inspectedUrls = [];

  await withFetchMock([oauthMock, indexInspectionMock(inspectedUrls)], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/index-verify?token=test-admin-token&count=10&debug=1"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(response.status, 500);
    assert.equal(payload.error, "inspect_state_persist_failed");
    assert.equal(payload.indexed, 1);
    assert.equal(payload.unresolved_count, 1);
    assert.equal(inspectedUrls.length, 2);
  });
  assert.equal(db.prepare("SELECT status FROM pending_indexing WHERE id=2").get().status, "indexed");
  assert.equal(db.prepare("SELECT status FROM pending_indexing WHERE id=1").get().status, "index_checking");
  assert.equal(Number(db.prepare("SELECT cron FROM cron_settings WHERE name='iv_quota_used'").get().cron), 2);

  await withFetchMock([oauthMock, indexInspectionMock(inspectedUrls)], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/cron/index-verify?token=test-admin-token&count=10"), baseEnv(adapter, { GSC_SERVICE_ACCOUNT_JSON: serviceAccount }), ctx);
    const payload = await response.json();
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.checked, 0);
  });
  assert.equal(inspectedUrls.length, 2, "current inspection leases must prevent immediate duplicates");
});

test("publication defaults to fifteen per day and five per run", async t => {
  const { db, adapter } = createDb(t);
  await seedPublishableDrafts(adapter, 12);

  await withFetchMock([indexNowMock()], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/admin/sync/posts?token=test-admin-token"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.daily_limit, 15);
    assert.equal(payload.batch_size, 5);
    assert.equal(payload.d1_published, 5);
  });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_drafts WHERE status='committed'").get().n, 5);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_drafts WHERE status='draft'").get().n, 7);
});

test("publication daily cap counts live VPS articles absent from generated_drafts", async t => {
  const { db, adapter } = createDb(t);
  const today = new Date().toISOString().slice(0, 10);
  await insert(adapter, "INSERT INTO cron_settings(name,cron) VALUES ('publish_daily_limit','2'),('pipeline_source','vps')");
  await insert(
    adapter,
    "INSERT INTO posts_meta(slug,title,excerpt,iso_date,service,city,generated) VALUES (?,?,?,?,?,?,1)",
    "vps-published-today",
    "VPS published today",
    "VPS published excerpt",
    `${today}T00:00:00Z`,
    "jasa-iklan-tiktok",
    "Bandung"
  );
  await insert(
    adapter,
    "INSERT INTO posts_meta(slug,title,excerpt,iso_date,service,city,generated) VALUES (?,?,?,?,?,?,1)",
    "second-published-today",
    "Second published today",
    "Second published excerpt",
    `${today}T01:00:00Z`,
    "jasa-iklan-google",
    "Jakarta"
  );
  await seedPublishableDrafts(adapter, 1, "after-vps-cap");

  await withFetchMock([], async calls => {
    const response = await worker.fetch(
      new Request("https://beriklan.co.id/api/admin/sync/posts?token=test-admin-token"),
      baseEnv(adapter, { PIPELINE_API_URL: "https://pipeline.example.invalid", PIPELINE_TOKEN: "test-pipeline-token" }),
      ctx
    );
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.published_today, 2);
    assert.equal(payload.batch_size, 0);
    assert.equal(calls.length, 0, "a reached daily cap must not pull or acknowledge VPS articles");
  });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_drafts WHERE status='draft'").get().n, 1);
});

test("publication caps a configured batch at fifty items", async t => {
  const { db, adapter } = createDb(t);
  await insert(adapter, "INSERT INTO cron_settings(name,cron) VALUES ('publish_daily_limit','100'),('publish_batch_size','500')");
  await seedPublishableDrafts(adapter, 60);

  await withFetchMock([indexNowMock()], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/admin/sync/posts?token=test-admin-token"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.daily_limit, 100);
    assert.equal(payload.batch_size, 50);
    assert.equal(payload.d1_published, 50);
  });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_drafts WHERE status='committed'").get().n, 50);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_drafts WHERE status='draft'").get().n, 10);
});

test("publication deduplicates legacy indexing URL variants", async t => {
  const { db, adapter } = createDb(t);
  await seedPublishableDrafts(adapter, 1, "legacy");
  await insert(
    adapter,
    "INSERT INTO pending_indexing(url,status) VALUES (?,'pending')",
    "http://www.beriklan.co.id/blog/legacy-1?utm_source=old"
  );

  await withFetchMock([indexNowMock()], async () => {
    const response = await worker.fetch(new Request("https://beriklan.co.id/api/admin/sync/posts?token=test-admin-token"), baseEnv(adapter), ctx);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.auto_index_enqueued, 0);
  });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pending_indexing").get().n, 1);
});

test("health exposes generated source fingerprint", async t => {
  const { adapter } = createDb(t);
  const response = await worker.fetch(new Request("https://beriklan.co.id/api/health"), baseEnv(adapter), ctx);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.status, "ok");
  assert.match(payload.build, /^[0-9a-f]{12}-(dirty|clean)-[0-9a-f]{12}$/);
  assert.match(payload.source_sha256, /^[0-9a-f]{64}$/);
  assert.equal(typeof payload.git_commit, "string");
  assert.equal(typeof payload.source_dirty, "boolean");
});

test("worker source retains committed-only fallback and no invalid schema date literals", async () => {
  const source = await readFile(new URL("../src/worker-entry.js", import.meta.url), "utf8");
  assert.match(source, /FROM generated_drafts WHERE slug=\? AND status='committed'/);
  assert.doesNotMatch(source, /status IN \('draft', 'committed'\)/);
  assert.doesNotMatch(source, /datePublished:meta\.iso_date\|\|null/);
  assert.doesNotMatch(source, /"datePublished": meta\.iso_date \|\| data\.synced_at \|\| ""/);
  assert.doesNotMatch(source, /UPDATE pending_indexing p SET/);
});
