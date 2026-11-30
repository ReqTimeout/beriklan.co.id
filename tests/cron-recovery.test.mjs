import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import worker from "../src/worker-entry.js";

const ADMIN_TOKEN = "test-admin-token";
const CRON_NAMES = [
  "sync-posts",
  "hourly",
  "indexnow",
  "gsc-indexing",
  "sitemap-ping",
  "email-send",
  "index-verify",
  "trending-fetch",
  "rank-sync",
  "growth-gsc-loop",
  "lead-pipeline",
  "trending-generate",
  "snippet-optimize",
  "pending-cleanup",
  "growth-enrich",
  "growth-ctr-fix",
  "winner-engine",
  "winner-weekly",
  "priority-rebalance",
  "growth-freshness",
  "content-refresh",
  "scrape-indonetwork",
  "scrape-google-places",
];

const INHERITED_CRON_NAMES = [
  "sitemap-ping",
  "trending-fetch",
  "rank-sync",
  "pending-cleanup",
];

function createDb(t, { omittedNames = [] } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE cron_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      cron TEXT,
      value TEXT,
      enabled INTEGER,
      label TEXT
    );
    CREATE TABLE cron_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cron_name TEXT,
      status TEXT,
      started_at TEXT,
      finished_at TEXT,
      duration_ms INTEGER,
      output TEXT,
      error TEXT
    );
    CREATE TABLE cron_retry_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cron_name TEXT,
      payload TEXT,
      attempts INTEGER DEFAULT 0,
      last_error TEXT,
      next_retry_at TEXT,
      status TEXT
    );
    CREATE TABLE pending_indexing (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      submitted_at TEXT,
      gsc_submitted_at TEXT,
      indexnow_at TEXT,
      index_state TEXT,
      index_checked_at TEXT,
      resubmit_count INTEGER DEFAULT 0,
      operation_previous_status TEXT,
      operation_started_at TEXT
    );
  `);
  const insertSetting = db.prepare(
    "INSERT INTO cron_settings (name, cron, enabled, label) VALUES (?, '1', 0, 'test paused')"
  );
  for (const name of CRON_NAMES) {
    if (!omittedNames.includes(name)) insertSetting.run(name);
  }

  const queries = [];
  const adapter = {
    prepare(sql) {
      let statement;
      let params = [];
      const getStatement = () => {
        if (!statement) statement = db.prepare(sql);
        return statement;
      };
      const record = method => {
        queries.push({ sql, params: [...params], method });
      };
      const result = () => ({
        async all() {
          record("all");
          return { results: getStatement().all(...params) };
        },
        async first() {
          record("first");
          return getStatement().get(...params) || null;
        },
        async run() {
          record("run");
          const outcome = getStatement().run(...params);
          return {
            success: true,
            meta: {
              changes: Number(outcome.changes),
              last_row_id: Number(outcome.lastInsertRowid),
            },
          };
        },
        bind(...values) {
          params = values;
          return result();
        },
      });
      return result();
    },
    async batch(statements) {
      throw new Error("Unexpected batch in disabled-cron scheduler test");
    },
  };

  t.after(() => db.close());
  return { db, adapter, queries };
}

async function withFixedDate(iso, callback) {
  const RealDate = globalThis.Date;
  const fixed = new RealDate(iso).getTime();
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixed);
      else super(...args);
    }
    static now() {
      return fixed;
    }
  };
  try {
    return await callback();
  } finally {
    globalThis.Date = RealDate;
  }
}

async function runScheduled(adapter, cron) {
  let pending;
  const ctx = {
    waitUntil(promise) {
      pending = promise;
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 200 });
  try {
    await worker.scheduled({ cron }, { DB: adapter, ADMIN_TOKEN }, ctx);
    if (pending) await pending;
    return Boolean(pending);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function settingChecks(queries) {
  return queries
    .filter(query => query.sql === "SELECT enabled FROM cron_settings WHERE name=?")
    .map(query => query.params[0]);
}

function countQueries(queries, predicate) {
  return queries.filter(predicate).length;
}

test("hourly scheduler runs publication first and rotates heavy work without fan-out", async t => {
  const { adapter, queries } = createDb(t);
  await withFixedDate("2026-11-29T01:00:00.000Z", () => runScheduled(adapter, "0 * * * *"));

  assert.deepEqual(settingChecks(queries), [
    "sync-posts",
    "hourly",
    "indexnow",
    "gsc-indexing",
    "sitemap-ping",
    "email-send",
    "rank-sync",
  ]);
  assert.equal(new Set(settingChecks(queries)).size, settingChecks(queries).length);
  assert.equal(
    countQueries(queries, query => query.sql.startsWith("INSERT INTO cron_runs")),
    0,
    "disabled jobs must return before cron_runs insertion"
  );
});

test("hourly scheduler skips email outside its gate and uses the next heavy slot", async t => {
  const { adapter, queries } = createDb(t);
  await withFixedDate("2026-11-29T02:07:00.000Z", () => runScheduled(adapter, "0 * * * *"));

  assert.deepEqual(settingChecks(queries), [
    "sync-posts",
    "hourly",
    "indexnow",
    "gsc-indexing",
    "sitemap-ping",
    "growth-gsc-loop",
  ]);
});

test("hourly maintenance runs once per invocation instead of once per job", async t => {
  const { db, adapter, queries } = createDb(t);
  await withFixedDate("2026-11-29T01:00:00.000Z", () => runScheduled(adapter, "0 * * * *"));

  assert.equal(
    countQueries(queries, query => query.sql.includes("UPDATE cron_runs SET status='timeout'")),
    1
  );
  assert.equal(
    countQueries(queries, query =>
      query.sql === "SELECT cron FROM cron_settings WHERE name=?" &&
      String(query.params[0]).startsWith("d1_read_meter_")
    ),
    1
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM cron_settings WHERE name LIKE 'd1_read_meter_%'").get().n,
    1
  );
});

test("non-hourly cron keeps its maintenance and unknown cron remains a no-op", async t => {
  const known = createDb(t);
  await withFixedDate("2026-11-30T03:00:00.000Z", () => runScheduled(known.adapter, "0 3 * * 1"));
  assert.deepEqual(settingChecks(known.queries), ["snippet-optimize"]);
  assert.equal(
    countQueries(known.queries, query => query.sql.includes("UPDATE cron_runs SET status='timeout'")),
    1
  );
  assert.equal(
    countQueries(known.queries, query =>
      query.sql === "SELECT cron FROM cron_settings WHERE name=?" &&
      String(query.params[0]).startsWith("d1_read_meter_")
    ),
    1
  );

  const unknown = createDb(t);
  const scheduled = await withFixedDate("2026-11-30T03:00:00.000Z", () =>
    runScheduled(unknown.adapter, "0 0 1 1 *")
  );
  assert.equal(scheduled, false);
  assert.equal(unknown.queries.length, 0);
});

test("split cron settings inherit the shared GSC pause state", async t => {
  const { db, adapter } = createDb(t, { omittedNames: INHERITED_CRON_NAMES });
  await withFixedDate("2026-11-29T01:00:00.000Z", () => runScheduled(adapter, "0 * * * *"));

  for (const name of INHERITED_CRON_NAMES) {
    const row = db.prepare("SELECT enabled FROM cron_settings WHERE name=?").get(name);
    assert.equal(row?.enabled, 0, `${name} must inherit the paused gsc-indexing gate`);
  }
});

test("midnight D1 recovery runs before pause-gated jobs", async t => {
  const { db, adapter, queries } = createDb(t);
  db.prepare("UPDATE cron_settings SET label='AUTO-PAUSED' WHERE name='rank-sync'").run();
  db.prepare(`
    INSERT INTO cron_retry_queue (cron_name, attempts, last_error, next_retry_at, status)
    VALUES ('rank-sync', 1, 'D1 DB is overloaded', datetime('now'), 'pending')
  `).run();

  await withFixedDate("2026-11-29T00:00:00.000Z", () => runScheduled(adapter, "0 * * * *"));

  const recoveryIndex = queries.findIndex(query =>
    query.sql.includes("UPDATE cron_settings SET enabled=1, label='Auto-resumed setelah D1 reset")
  );
  const firstPauseGateIndex = queries.findIndex(query =>
    query.sql === "SELECT enabled FROM cron_settings WHERE name=?"
  );
  assert.ok(recoveryIndex >= 0, "midnight recovery must run");
  assert.ok(firstPauseGateIndex > recoveryIndex, "recovery must precede the first pause gate");
  assert.equal(db.prepare("SELECT enabled FROM cron_settings WHERE name='rank-sync'").get().enabled, 1);
  assert.equal(db.prepare("SELECT status FROM cron_retry_queue WHERE cron_name='rank-sync'").get().status, "done");
});

test("midnight recovery precedes inherited cron seeding", async t => {
  const { db, adapter } = createDb(t, { omittedNames: INHERITED_CRON_NAMES });
  db.prepare("UPDATE cron_settings SET label='AUTO-PAUSED' WHERE name='gsc-indexing'").run();
  db.prepare(`
    INSERT INTO cron_retry_queue (cron_name, attempts, last_error, next_retry_at, status)
    VALUES ('gsc-indexing', 1, 'D1 DB is overloaded', datetime('now'), 'pending')
  `).run();

  await withFixedDate("2026-11-29T00:00:00.000Z", () => runScheduled(adapter, "0 * * * *"));

  assert.equal(db.prepare("SELECT enabled FROM cron_settings WHERE name='gsc-indexing'").get().enabled, 1);
  for (const name of INHERITED_CRON_NAMES) {
    const row = db.prepare("SELECT enabled FROM cron_settings WHERE name=?").get(name);
    assert.equal(row?.enabled, 1, `${name} must inherit the recovered parent state`);
  }
});

test("scheduler source keeps small indexing batches and sequential awaits", async () => {
  const source = await readFile(new URL("../src/worker-entry.js", import.meta.url), "utf8");
  const scheduled = source.slice(source.indexOf("async scheduled("), source.indexOf("// ─── Health"));

  assert.match(scheduled, /\/api\/cron\/indexnow\?token=\$\{TOKEN\}&count=20/);
  assert.match(scheduled, /\/api\/cron\/gsc-indexing\?token=\$\{TOKEN\}&count=10/);
  assert.doesNotMatch(scheduled, /Promise\.all/);
  assert.equal((scheduled.match(/await cleanupStuckCronRuns\(env\)/g) || []).length, 2);
  assert.equal((scheduled.match(/await flushD1Meter\(env\)/g) || []).length, 2);
});
