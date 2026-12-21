import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const distRoot = path.join(projectRoot, "dist/client");

const sha256 = (content) =>
  createHash("sha256").update(content, "utf8").digest("base64");

async function listHtml(dir, prefix = "") {
  const pages = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      pages.push(...(await listHtml(full, `${prefix}${entry.name}/`)));
    } else if (entry.name.endsWith(".html")) {
      pages.push(`${prefix}${entry.name}`);
    }
  }
  return pages;
}

const pages = await listHtml(distRoot);
assert.ok(pages.length > 0, "no built HTML pages found - run `npm run build` first");

let inlineScripts = 0;
let inlineStyles = 0;
const problems = [];

for (const page of pages) {
  const html = await readFile(path.join(distRoot, page), "utf8");
  const meta = html.match(
    /<meta http-equiv="content-security-policy" content="([^"]*)"/i,
  );
  if (!meta) {
    // Public/ static files are copied verbatim (e.g. a search-engine
    // verification page). They are only a problem if they carry inline code.
    assert.ok(
      !/<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(html) &&
        !/<style\b[^>]*>[\s\S]*?\S[\s\S]*?<\/style>/i.test(html),
      `${page}: meta CSP is missing but the page has inline code`,
    );
    continue;
  }
  const policy = meta[1];
  const scriptSrc = policy.match(/script-src ([^;]*)/)?.[1] ?? "";
  const styleSrc = policy.match(/style-src ([^;]*)/)?.[1] ?? "";
  const hashes = (value) =>
    new Set(
      [...value.matchAll(/'sha256-([^']+)'/g)].map((match) => match[1]),
    );

  assert.ok(
    !scriptSrc.includes("'unsafe-inline'"),
    `${page}: script-src must not contain 'unsafe-inline'`,
  );

  const scriptHashes = hashes(scriptSrc);
  for (const [, attrs, body] of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
  )) {
    if (/\bsrc=/.test(attrs) || /application\/ld\+json/.test(attrs)) continue;
    inlineScripts += 1;
    const digest = sha256(body);
    if (!scriptHashes.has(digest)) {
      problems.push(
        `${page}: inline script not covered by meta CSP: sha256-${digest}`,
      );
    }
  }

  const styleHashes = hashes(styleSrc);
  for (const [, body] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    inlineStyles += 1;
    const digest = sha256(body);
    if (!styleHashes.has(digest)) {
      problems.push(
        `${page}: inline style not covered by meta CSP: sha256-${digest}`,
      );
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}

console.log(
  `CSP inline coverage OK: ${pages.length} pages, ${inlineScripts} inline scripts, ${inlineStyles} inline styles`,
);
