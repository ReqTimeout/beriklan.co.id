// One publication rule for blog serving, discovery, and indexing.
// posts_meta is authoritative; generated_drafts is publishable only when committed.
export const BLOG_CACHE_VERSION = "published-v2";

export function blogCacheUrl(slug) {
  return `https://beriklan.co.id/blog/${encodeURIComponent(slug)}/?__blog_cache=${BLOG_CACHE_VERSION}`;
}

export function normalizeIndexingUrl(value) {
  const raw = String(value || "").trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    if (["www.beriklan.co.id", "www.beriklan.co.id."].includes(parsed.hostname)) {
      parsed.hostname = "beriklan.co.id";
    } else if (parsed.hostname === "beriklan.co.id.") {
      parsed.hostname = "beriklan.co.id";
    }
    if (parsed.hostname === "beriklan.co.id" && parsed.protocol === "http:") parsed.protocol = "https:";
    parsed.hash = "";
    parsed.search = "";
    if (/^\/blog\/[^/]+\/?$/i.test(parsed.pathname)) {
      const slug = parsed.pathname.split("/")[2].toLowerCase();
      parsed.pathname = `/blog/${slug}/`;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function blogSlugFromUrl(value) {
  const normalized = normalizeIndexingUrl(value);
  if (!normalized) return null;
  const parsed = new URL(normalized);
  if (parsed.hostname !== "beriklan.co.id") return null;
  const match = parsed.pathname.match(/^\/blog\/([^/]+)\/?$/i);
  if (!match) return null;
  try { return decodeURIComponent(match[1]).toLowerCase(); }
  catch { return ""; }
}

export function buildBlogUrls(slugs) {
  return [...new Set(slugs)].map(
    slug => `https://beriklan.co.id/blog/${encodeURIComponent(slug)}/`
  );
}

export function filterIndexingRows(rows, publishedSlugs) {
  const published = new Set([...publishedSlugs].map(slug => String(slug).toLowerCase()));
  const indexable = [];
  let skipped = 0;
  for (const row of rows) {
    const slug = blogSlugFromUrl(row.url);
    if (slug !== null && !published.has(slug)) {
      skipped++;
      continue;
    }
    indexable.push(row);
  }
  return { rows: indexable, skipped };
}

export function isPublishedR2Payload(data) {
  if (!data || typeof data !== "object") return false;
  if (data.status === undefined || data.status === null || data.status === "") return true;
  return ["published", "committed"].includes(String(data.status).toLowerCase());
}

export function schemaDate(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  let normalized = raw.replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) normalized += "T00:00:00Z";
  else if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(normalized)) normalized += "Z";
  const parsed = new Date(normalized);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

export function articleDateFields(meta = {}, syncedAt = "") {
  const datePublished = schemaDate(meta.iso_date);
  const dateModified = schemaDate(meta.refreshed_at) || schemaDate(syncedAt) || datePublished;
  return {
    ...(datePublished ? { datePublished } : {}),
    ...(dateModified ? { dateModified } : {}),
  };
}

export function publishedIndexingPredicate(alias = "p") {
  const safeAlias = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(alias) ? alias : "p";
  let canonical = `lower(${safeAlias}.url)`;
  for (const [from, to] of [
    ["https://www.beriklan.co.id./", "https://beriklan.co.id/"],
    ["http://www.beriklan.co.id./", "https://beriklan.co.id/"],
    ["https://beriklan.co.id./", "https://beriklan.co.id/"],
    ["http://beriklan.co.id./", "https://beriklan.co.id/"],
    ["https://www.beriklan.co.id/", "https://beriklan.co.id/"],
    ["http://www.beriklan.co.id/", "https://beriklan.co.id/"],
    ["http://beriklan.co.id/", "https://beriklan.co.id/"],
  ]) {
    canonical = `replace(${canonical}, '${from}', '${to}')`;
  }
  const withoutQuery = `substr(${canonical}, 1, instr(${canonical} || '?', '?') - 1)`;
  const withoutHash = `substr(${withoutQuery}, 1, instr(${withoutQuery} || '#', '#') - 1)`;
  const blogPath = `rtrim(substr(${withoutHash}, length('https://beriklan.co.id/blog/') + 1), '/')`;
  return `(
    ${canonical} NOT LIKE 'https://beriklan.co.id/blog/%'
    OR EXISTS (
      SELECT 1 FROM posts_meta pm
      WHERE lower(${blogPath}) = lower(pm.slug)
    )
    OR EXISTS (
      SELECT 1 FROM generated_drafts gd
      WHERE gd.status = 'committed'
        AND lower(${blogPath}) = lower(gd.slug)
    )
  )`;
}
