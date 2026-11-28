import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const WEB = new URL("../", import.meta.url);
const ROOT = new URL("../../", import.meta.url);
const MALFORMED_PHONE = /\+62-22-XXXXXXX|(?:\+62[\s-]?)?0?811-919-328|\+62[\s-]81-1919-328|\+62-811-9193-328|081-1919-328/i;
const THREE_MONTH_CONTRACT = /(?:minimum|minimal)\s+3\s+bulan|kontrak\s+3\s+bulan/i;

async function readWeb(relative) {
  return readFile(new URL(relative, WEB), "utf8");
}

async function readRoot(relative) {
  return readFile(new URL(relative, ROOT), "utf8");
}

test("approved pages use apex canonicals and the correct contact formats", async () => {
  const homepage = await readWeb("src/pages/index.astro");
  assert.match(homepage, /canonical="https:\/\/beriklan\.co\.id\/"/);
  assert.match(homepage, /url: "https:\/\/beriklan\.co\.id"/);
  assert.match(homepage, /image: "https:\/\/beriklan\.co\.id\/logoweb\.webp"/);
  assert.match(homepage, /telephone: "\+62811919328"/);

  const research = await readWeb("src/pages/riset/laporan-industri-iklan-digital-indonesia-2026.astro");
  assert.match(research, /canonical=\{`https:\/\/beriklan\.co\.id\$\{d\.url\}`\}/);

  const order = await readWeb("src/pages/order.astro");
  assert.match(order, /WhatsApp \+62 811-9193-328/);
  assert.doesNotMatch(order, MALFORMED_PHONE);
});

test("both generator copies keep the approved no-minimum-contract wording", async () => {
  for (const relative of ["scripts/seo/bulk_generate.py", "scripts/convert_excel.py", "scripts/gen_missing_city_pages.py"]) {
    for (const read of [readRoot, readWeb]) {
      const source = await read(relative);
      assert.match(source, /Tanpa kontrak minimum/, relative);
      assert.doesNotMatch(source, /minimum contract/i, relative);
      assert.doesNotMatch(source, THREE_MONTH_CONTRACT, relative);
    }
  }
});

test("both schema generators emit only the approved E.164 telephone", async () => {
  for (const read of [readRoot, readWeb]) {
    const source = await read("scripts/seo/inject_schema.py");
    assert.match(source, /"telephone": "\+62811919328"/);
    assert.doesNotMatch(source, MALFORMED_PHONE);
  }
});

test("worker retains runtime contact normalization and approved discovery copy", async () => {
  const worker = await readWeb("src/worker-entry.js");
  assert.match(worker, /const WA_CORRECT_LINK = "62811919328"/);
  assert.match(worker, /const WA_CORRECT_TEXT = "\+62 811-9193-328"/);
  assert.match(worker, /const WA_CORRECT_SCHEMA = "\+62811919328"/);
  assert.match(worker, /function sanitizeWaNumber\(html\)/);
  assert.match(worker, /let body = sanitizeWaNumber\(content\?\.content \|\| ''\)/);
  assert.match(worker, /const postContent = sanitizeWaNumber\(draft\.content \|\| ""\)/);
  assert.ok((worker.match(/Tidak ada kontrak minimum\. Paket manajemen bekerja per bulan/g) || []).length >= 2);
  assert.doesNotMatch(worker, /Minimum 3 bulan untuk hasil optimal|Kontrak minimum 3 bulan/i);
  assert.match(worker, /WhatsApp \+62 811-9193-328/);
});

test("build and focused test scripts run every P4-E/P4-F gate", async () => {
  const pkg = JSON.parse(await readWeb("package.json"));
  assert.match(pkg.scripts.build, /build_sitemaps\.py/);
  assert.match(pkg.scripts.build, /validate_local_schema\.py/);
  assert.match(pkg.scripts.build, /validate_sitemaps\.py/);
  assert.match(pkg.scripts["test:source-policy"], /p4ef-worker\.test\.mjs/);
  assert.match(pkg.scripts["test:source-policy"], /p4ef-source-policy\.test\.mjs/);
  assert.match(pkg.scripts["test:source-policy"], /test_validate_local_schema\.py/);
  assert.match(pkg.scripts["test:source-policy"], /test_offer_contract\.py/);
});
