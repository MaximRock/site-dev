#!/usr/bin/env node
/**
 * Static SEO audit of the built site (dist/client).
 *
 * Checks the invariants the SEO TZ depends on, against rendered HTML:
 * unique Title/Description, exactly one H1, canonical == page URL, robots
 * meta, OG/Twitter tags with an absolute og:image that exists on disk,
 * parseable JSON-LD with the expected schema types per page kind, sitemap
 * coverage of exactly the indexable pages, internal links that resolve,
 * and no raw /cases/ asset paths in the HTML.
 *
 * Usage: node scripts/seo-audit.mjs [distDir]   (default: dist/client)
 * Exit 1 when any error is found; warnings are printed but do not fail.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

// Keep in sync with SITE_URL in src/data/seo.ts.
const SITE_URL = "https://style-logic.ru";

const root = resolve(process.argv[2] ?? "dist/client");
if (!existsSync(root)) {
  console.error(`seo-audit: directory not found: ${root}\nRun "npm run build" first.`);
  process.exit(1);
}

const errors = [];
const warnings = [];
const err = (page, msg) => errors.push(`${page}: ${msg}`);
const warn = (page, msg) => warnings.push(`${page}: ${msg}`);

const listHtml = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listHtml(path);
    return entry.name.endsWith(".html") ? [path] : [];
  });

const pagePathOf = (file) => {
  const rel = relative(root, file).replace(/\\/g, "/");
  if (rel === "index.html") return "/";
  if (rel.endsWith("/index.html")) return "/" + rel.slice(0, -"index.html".length);
  return "/" + rel;
};

const metaContent = (html, attr, name) => {
  const match = html.match(new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`));
  return match ? match[1] : null;
};

const isThankYouPage = (path) => path.startsWith("/spasibo/");
const isUtilityNoindex = (path) => path === "/404.html" || isThankYouPage(path);

const expectedSchemaTypes = (path) => {
  if (path === "/") return ["Organization", "WebSite", "Service"];
  if (isUtilityNoindex(path)) return ["Organization", "WebSite"];
  if (path === "/uslugi/" || path === "/keysy/")
    return ["Organization", "WebSite", "BreadcrumbList", "ItemList"];
  if (path.startsWith("/uslugi/"))
    return ["Organization", "WebSite", "BreadcrumbList", "Service", "FAQPage"];
  if (path.startsWith("/keysy/"))
    return ["Organization", "WebSite", "BreadcrumbList", "CreativeWork"];
  return ["Organization", "WebSite", "BreadcrumbList"]; // legal pages
};

// Yandex Webmaster verification files live in public/ and are served as static
// proofs, not site pages. They carry no metadata and must stay untouched.
const isVerificationFile = (path) => /^\/yandex_[0-9a-f]+\.html$/i.test(path);

const files = listHtml(root).sort();
const pages = new Map(); // path -> { file, html, title, description, indexable }
const titles = new Map();
const descriptions = new Map();

for (const file of files) {
  const html = readFileSync(file, "utf8");
  const path = pagePathOf(file);
  if (isVerificationFile(path)) continue;
  const is404 = path === "/404.html";

  const titleMatches = [...html.matchAll(/<title>([^<]*)<\/title>/g)];
  const title = titleMatches.length === 1 ? titleMatches[0][1].trim() : "";
  if (titleMatches.length !== 1 || !title) err(path, `expected exactly one non-empty <title>, found ${titleMatches.length}`);

  const description = metaContent(html, "name", "description") ?? "";
  if (!description) err(path, "missing meta description");

  if (title) {
    if (titles.has(title)) err(path, `duplicate title "${title}" (also on ${titles.get(title)})`);
    else titles.set(title, path);
  }
  if (description) {
    if (descriptions.has(description)) err(path, `duplicate description (also on ${descriptions.get(description)})`);
    else descriptions.set(description, path);
  }
  if (title && (title.length < 15 || title.length > 70))
    warn(path, `title length ${title.length} outside 15..70`);
  if (description && (description.length < 70 || description.length > 170))
    warn(path, `description length ${description.length} outside 70..170`);
  if (path === "/") {
    if (title && (title.length < 40 || title.length > 45))
      err(path, `home title length ${title.length} outside 40..45`);
    if (description && (description.length < 120 || description.length > 130))
      err(path, `home description length ${description.length} outside 120..130`);
  }

  const h1Count = (html.match(/<h1[\s>]/g) ?? []).length;
  if (h1Count !== 1) err(path, `expected exactly one <h1>, found ${h1Count}`);

  const canonical = (html.match(/<link rel="canonical" href="([^"]*)"/) ?? [])[1] ?? null;
  if (!canonical) err(path, "missing canonical");
  else if (canonical !== SITE_URL + path)
    err(path, `canonical "${canonical}" != page URL "${SITE_URL + path}"`);

  const robots = metaContent(html, "name", "robots");
  const indexable = robots?.startsWith("index") ?? false;
  const noindexExpected = isUtilityNoindex(path);
  if (!robots) err(path, "missing robots meta");
  else if (noindexExpected && robots !== "noindex, follow")
    err(
      path,
      `${isThankYouPage(path) ? "thank-you page" : "404"} robots should be "noindex, follow", got "${robots}"`,
    );
  else if (!noindexExpected && !indexable)
    err(path, `page should be indexable, robots="${robots}"`);

  for (const [label, attr, name] of [
    ["og:type", "property", "og:type"],
    ["og:title", "property", "og:title"],
    ["og:description", "property", "og:description"],
    ["twitter:card", "name", "twitter:card"],
    ["twitter:title", "name", "twitter:title"],
    ["twitter:description", "name", "twitter:description"],
    ["twitter:image", "name", "twitter:image"],
  ]) {
    if (!metaContent(html, attr, name)) err(path, `missing ${label}`);
  }

  const ogUrl = metaContent(html, "property", "og:url");
  if (!ogUrl) err(path, "missing og:url");
  else if (canonical && ogUrl !== canonical) err(path, `og:url "${ogUrl}" != canonical "${canonical}"`);

  const ogImage = metaContent(html, "property", "og:image");
  if (!ogImage) err(path, "missing og:image");
  else if (!ogImage.startsWith(SITE_URL + "/"))
    err(path, `og:image is not an absolute ${SITE_URL} URL: "${ogImage}"`);
  else if (!existsSync(join(root, ogImage.slice(SITE_URL.length))))
    err(path, `og:image file is missing in build output: "${ogImage}"`);
  if (!metaContent(html, "property", "og:image:width") || !metaContent(html, "property", "og:image:height"))
    warn(path, "og:image dimensions (og:image:width/height) missing");

  const jsonLdBlocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  if (!jsonLdBlocks.length) err(path, "missing JSON-LD");
  const types = new Set();
  for (const [, block] of jsonLdBlocks) {
    let data;
    try {
      data = JSON.parse(block);
    } catch {
      err(path, "JSON-LD does not parse");
      continue;
    }
    const nodes = Array.isArray(data) ? data : data["@graph"] ?? [data];
    for (const node of nodes) {
      if (node["@context"] !== "https://schema.org")
        err(path, `JSON-LD node "${node["@type"] ?? "?"}" has @context "${node["@context"]}"`);
      if (node["@type"]) types.add(node["@type"]);
    }
  }
  for (const type of expectedSchemaTypes(path))
    if (!types.has(type)) err(path, `JSON-LD missing expected type "${type}" (found: ${[...types].join(", ") || "none"})`);

  if (html.includes("/cases/")) err(path, 'raw "/cases/" asset path in HTML');

  pages.set(path, { file, html, title, description, indexable });
}

// Internal links must resolve inside the build output.
const targetExists = (urlPath) => {
  if (urlPath === "/") return existsSync(join(root, "index.html"));
  const clean = urlPath.replace(/^\/+/, "");
  return (
    existsSync(join(root, clean)) ||
    existsSync(join(root, clean, "index.html")) ||
    existsSync(join(root, clean + ".html"))
  );
};
// /promo/<slug>/ pages are separate Astro builds (promos/<slug>), deployed
// next to the main site and mounted by nginx (deploy/nginx/style-logic.conf).
// They never appear in dist/client, so links to them resolve against the
// deployment registry in deploy/promos.json instead of the build output.
const promoSlugs = (() => {
  const registry = join(process.cwd(), "deploy/promos.json");
  if (!existsSync(registry)) return null;
  try {
    return new Set(Object.keys(JSON.parse(readFileSync(registry, "utf8"))));
  } catch {
    return null;
  }
})();

const pageForPath = (urlPath) => {
  if (!urlPath.startsWith("/")) return pages.get("/" + urlPath);
  if (pages.has(urlPath)) return pages.get(urlPath);
  if (!urlPath.endsWith("/") && pages.has(urlPath + "/")) return pages.get(urlPath + "/");
  return undefined;
};

for (const [path, page] of pages) {
  const seen = new Set();
  for (const [, href] of page.html.matchAll(/<a\s[^>]*href="([^"]*)"/g)) {
    if (!href.startsWith("/") || href.startsWith("//")) continue; // external, mailto:, tel:, #anchor
    const [urlPath, fragment] = href.split("#");
    const key = href;
    if (seen.has(key)) continue;
    seen.add(key);
    const promo = urlPath.match(/^\/promo\/([^/]+)\/?$/);
    if (promo) {
      if (!promoSlugs) warn(path, `cannot verify promo link (deploy/promos.json unreadable): "${href}"`);
      else if (!promoSlugs.has(promo[1]))
        err(path, `promo link slug is not in deploy/promos.json: "${href}"`);
      continue;
    }
    if (urlPath && !targetExists(urlPath)) {
      err(path, `internal link does not resolve: "${href}"`);
      continue;
    }
    if (fragment) {
      const target = pageForPath(urlPath || path);
      if (target && !target.html.includes(`id="${fragment}"`))
        warn(path, `link fragment "#${fragment}" has no matching id on target page: "${href}"`);
    }
  }
}

// Sitemap must cover exactly the indexable pages.
const sitemapPath = join(root, "sitemap.xml");
const indexablePaths = [...pages.entries()].filter(([, p]) => p.indexable).map(([path]) => path).sort();
if (!existsSync(sitemapPath)) {
  err("sitemap.xml", "missing in build output");
} else {
  const locs = [...readFileSync(sitemapPath, "utf8").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const locPaths = locs.map((loc) => {
    if (!loc.startsWith(SITE_URL)) err("sitemap.xml", `loc is not on ${SITE_URL}: "${loc}"`);
    return loc.slice(SITE_URL.length) || "/";
  });
  if (new Set(locPaths).size !== locPaths.length) err("sitemap.xml", "duplicate loc entries");
  for (const path of indexablePaths)
    if (!locPaths.includes(path)) err("sitemap.xml", `indexable page missing from sitemap: "${path}"`);
  for (const path of locPaths)
    if (!indexablePaths.includes(path)) err("sitemap.xml", `sitemap entry is not an indexable page: "${path}"`);
}

// robots.txt must point at the sitemap.
const robotsTxtPath = join(root, "robots.txt");
if (!existsSync(robotsTxtPath)) {
  err("robots.txt", "missing in build output");
} else {
  const robotsTxt = readFileSync(robotsTxtPath, "utf8");
  if (!robotsTxt.includes(`Sitemap: ${SITE_URL}/sitemap.xml`))
    err("robots.txt", `missing line "Sitemap: ${SITE_URL}/sitemap.xml"`);
  if (!/Disallow:\s*\/api\//.test(robotsTxt)) warn("robots.txt", "no Disallow for /api/");
}

console.log(`seo-audit: ${pages.size} page(s), ${indexablePaths.length} indexable, dir: ${relative(process.cwd(), root) || "."}`);
for (const w of warnings) console.log(`  warn  ${w}`);
for (const e of errors) console.log(`  ERROR ${e}`);
console.log(`seo-audit: ${errors.length} error(s), ${warnings.length} warning(s)`);
if (errors.length) process.exit(1);
console.log("seo-audit: OK");
