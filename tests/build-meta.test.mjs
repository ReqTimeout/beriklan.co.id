import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import worker from "../src/worker-entry.js";
import { generateBuildMeta, SOURCE_FILES } from "../scripts/generate_build_meta.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

async function expectedSourceHash() {
  const fingerprint = createHash("sha256");
  for (const relativePath of SOURCE_FILES) {
    const contents = await readFile(path.join(root, relativePath));
    fingerprint.update(relativePath);
    fingerprint.update("\0");
    fingerprint.update(contents);
    fingerprint.update("\0");
  }
  return fingerprint.digest("hex");
}

function dbStub() {
  const statement = {
    async all() { return { results: [{ n: 0 }] }; },
    async first() { return { c: 0 }; },
  };
  return { prepare() { return statement; } };
}

test("generator records the tracked source fingerprint and Git state", async () => {
  for (const requiredInput of [
    "astro.config.mjs",
    "src/policy_filter.js",
    "src/redirects.generated.mjs",
    "scripts/gen_keyword_stats.py",
    "scripts/embed_redirects.mjs",
    "scripts/sitemap_per_type.js",
  ]) {
    assert.ok(SOURCE_FILES.includes(requiredInput), `missing fingerprint input: ${requiredInput}`);
  }

  const generated = await generateBuildMeta();
  const moduleUrl = new URL(`../src/build-meta.js?test=${Date.now()}`, import.meta.url);
  const { BUILD_META } = await import(moduleUrl);

  assert.equal(BUILD_META.id, generated.id);
  assert.match(BUILD_META.id, /^[0-9a-f]{12}-(dirty|clean)-[0-9a-f]{12}$/);
  assert.match(BUILD_META.source_sha256, /^[0-9a-f]{64}$/);
  assert.equal(BUILD_META.source_sha256, await expectedSourceHash());
  assert.equal(BUILD_META.git_commit, git(["rev-parse", "HEAD"]));
  assert.equal(BUILD_META.source_dirty, Boolean(git(["status", "--porcelain"])));
  assert.equal(Number.isNaN(Date.parse(BUILD_META.generated_at)), false);
});

test("health exposes the generated build identity", async () => {
  const { BUILD_META } = await import(`../src/build-meta.js?health=${Date.now()}`);
  const response = await worker.fetch(
    new Request("https://beriklan.co.id/api/health"),
    { DB: dbStub() },
    {},
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.status, "ok");
  assert.equal(payload.build, BUILD_META.id);
  assert.equal(payload.source_sha256, BUILD_META.source_sha256);
  assert.equal(payload.git_commit, BUILD_META.git_commit);
  assert.equal(payload.source_dirty, BUILD_META.source_dirty);
});
