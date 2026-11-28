import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, test } from "node:test";

import worker from "../src/worker-entry.js";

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

function createDb(t) {
  const db = new DatabaseSync(":memory:");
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
      featured INTEGER DEFAULT 0
    );
    CREATE TABLE posts_content (slug TEXT PRIMARY KEY, content TEXT);
    CREATE TABLE generated_drafts (
      slug TEXT,
      status TEXT,
      title TEXT,
      content TEXT,
      service TEXT,
      city TEXT,
      committed_at TEXT
    );
  `);

  const plain = row => (row ? { ...row } : null);
  const adapter = {
    prepare(sql) {
      let statement;
      let params = [];
      const getStatement = () => {
        if (!statement) statement = db.prepare(sql);
        return statement;
      };
      const result = () => ({
        async all() {
          return { results: getStatement().all(...params).map(plain) };
        },
        async first() {
          return plain(getStatement().get(...params));
        },
        async run() {
          const outcome = getStatement().run(...params);
          return {
            success: true,
            meta: {
              changes: Number(outcome.changes),
              last_row_id: Number(outcome.lastInsertRowid),
            },
          };
        },
      });
      return { ...result(), bind(...values) { params = values; return result(); } };
    },
  };

  t.after(() => db.close());
  return adapter;
}

async function insert(adapter, sql, ...params) {
  await adapter.prepare(sql).bind(...params).run();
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

function baseEnv(adapter, overrides = {}) {
  return {
    DB: adapter,
    ASSETS: { async fetch() { return new Response("Not Found", { status: 404 }); } },
    ...overrides,
  };
}

test("D1 blog rendering normalizes contact metadata, body links, and display copy", async t => {
  const adapter = createDb(t);
  const now = new Date().toISOString();
  await insert(
    adapter,
    "INSERT INTO posts_meta(slug,title,excerpt,date,iso_date,category,readTime,tags,service,city,seo_title,seo_description) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    "contact-normalization",
    "Contact normalization",
    "Excerpt +62 81-1919-328",
    now.slice(0, 10),
    now,
    "strategy",
    "3 min",
    "[]",
    "jasa-digital-marketing",
    "Bandung",
    "SEO +62-811-9193-328",
    "Description 0811-919-328"
  );
  await insert(
    adapter,
    "INSERT INTO posts_content(slug,content) VALUES (?,?)",
    "contact-normalization",
    [
      '<p><a href="https://wa.me/6281234567890">WhatsApp</a></p>',
      '<p><a href="https://api.whatsapp.com/send?phone=628119193288">API WhatsApp</a></p>',
      '<p><a href="tel:+62-811-9193-328">Telepon</a></p>',
      '<script type="application/ld+json">{"@type":"ContactPoint","telephone":"0811-919-328"}</script>',
      '<p>+62 81-1919-328</p>',
      '<p>0812-3456-7890</p>',
    ].join("")
  );

  const response = await worker.fetch(
    new Request("https://beriklan.co.id/blog/contact-normalization/"),
    baseEnv(adapter),
    ctx
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-source"), "d1");
  const html = await response.text();

  assert.match(html, /wa\.me\/62811919328/);
  assert.match(html, /send\?phone=62811919328/);
  assert.match(html, /tel:\+62811919328/);
  assert.match(html, /"telephone":"\+62811919328"/);
  assert.match(html, /SEO \+62 811-9193-328/);
  assert.match(html, /Description \+62 811-9193-328/);
  assert.match(html, /Excerpt \+62 811-9193-328/);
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

test("dynamic blog sitemap deduplicates committed rows and junk slugs", async t => {
  const adapter = createDb(t);
  await seedPublicationRows(adapter);
  await insert(
    adapter,
    "INSERT INTO generated_drafts(slug,status,title,content,service,city,committed_at) VALUES (?,?,?,?,?,?,?)",
    "committed", "committed", "Duplicate committed", "<p>Duplicate</p>", "jasa-digital-marketing", "Bandung", "2026-01-01T00:00:00Z"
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

test("News and LLM discovery surfaces exclude drafts and use approved contact copy", async t => {
  const adapter = createDb(t);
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

test("News sitemap emits the News namespace and valid UTC publication dates", async t => {
  const adapter = createDb(t);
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
  const adapter = createDb(t);
  const response = await worker.fetch(new Request("https://beriklan.co.id/news.xml"), baseEnv(adapter), ctx);

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^application\/xml/);
  assert.equal(
    await response.text(),
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>'
  );
  assert.equal(cachePuts.length, 0);
});

test("worker source has no legacy News publication tag", async () => {
  const source = await readFile(new URL("../src/worker-entry.js", import.meta.url), "utf8");
  assert.equal(source.includes("<news:publication_date>"), false);
  assert.equal((source.match(/<news:publicationDate>/g) || []).length, 1);
});
