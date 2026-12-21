import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  normalizeConsentPrefs,
  parseStoredConsent,
  readStoredConsent,
  serializeStoredConsent,
} from "../src/lib/cookie-consent.ts";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const distRoot = path.join(projectRoot, "dist/client");

const CONSENT_VERSION = 1;
const STORAGE_KEY = "sl-cookie-consent";
const SETTINGS_LABEL = "Настройки cookie";
const SAMPLE_DATE = new Date("2026-12-19T15:30:00.000Z");
const SAMPLE_DATE_ISO = SAMPLE_DATE.toISOString();

const validRecord = {
  version: CONSENT_VERSION,
  necessary: true,
  analytics: true,
  webvisor: true,
  date: SAMPLE_DATE_ISO,
};
const validRaw = JSON.stringify(validRecord);

// Unit checks for the consent model.
assert.equal(parseStoredConsent(null, CONSENT_VERSION), null);
assert.equal(parseStoredConsent("", CONSENT_VERSION), null);
assert.equal(parseStoredConsent(undefined, CONSENT_VERSION), null);
assert.equal(readStoredConsent(null, STORAGE_KEY, CONSENT_VERSION), null);
assert.equal(
  readStoredConsent(
    {
      getItem() {
        throw new Error("storage is blocked");
      },
    },
    STORAGE_KEY,
    CONSENT_VERSION,
  ),
  null,
);
assert.equal(
  readStoredConsent({ getItem: () => null }, STORAGE_KEY, CONSENT_VERSION),
  null,
);

for (const raw of ["{", "not-json", "null", "42", '"text"', "[]"]) {
  assert.equal(
    parseStoredConsent(raw, CONSENT_VERSION),
    null,
    `malformed JSON or non-object must be rejected: ${raw}`,
  );
}

const wrongVersions = [
  { ...validRecord, version: 0 },
  { ...validRecord, version: 2 },
  { ...validRecord, version: "1" },
  { ...validRecord, version: undefined },
];
for (const record of wrongVersions) {
  assert.equal(
    parseStoredConsent(JSON.stringify(record), CONSENT_VERSION),
    null,
    `wrong version must be rejected: ${JSON.stringify(record.version)}`,
  );
}

const wrongTypes = [
  { ...validRecord, necessary: false },
  { ...validRecord, necessary: undefined },
  { ...validRecord, analytics: "true" },
  { ...validRecord, analytics: 1 },
  { ...validRecord, analytics: undefined },
  { ...validRecord, webvisor: "false" },
  { ...validRecord, webvisor: 0 },
  { ...validRecord, webvisor: undefined },
  { ...validRecord, date: "" },
  { ...validRecord, date: "not-a-date" },
  { ...validRecord, date: 123 },
  { ...validRecord, date: undefined },
];
for (const record of wrongTypes) {
  assert.equal(
    parseStoredConsent(JSON.stringify(record), CONSENT_VERSION),
    null,
    `invalid field type must be rejected: ${JSON.stringify(record)}`,
  );
}

assert.deepEqual(normalizeConsentPrefs(null), {
  necessary: true,
  analytics: false,
  webvisor: false,
});
assert.deepEqual(
  normalizeConsentPrefs({ analytics: false, webvisor: true }),
  {
    necessary: true,
    analytics: false,
    webvisor: false,
  },
);
assert.deepEqual(
  normalizeConsentPrefs({ analytics: true, webvisor: true }),
  {
    necessary: true,
    analytics: true,
    webvisor: true,
  },
);
const ignoredWebvisor = parseStoredConsent(
  JSON.stringify({
    version: CONSENT_VERSION,
    necessary: true,
    analytics: false,
    webvisor: true,
    date: SAMPLE_DATE_ISO,
  }),
  CONSENT_VERSION,
);
assert.deepEqual(ignoredWebvisor, {
  version: CONSENT_VERSION,
  necessary: true,
  analytics: false,
  webvisor: false,
  date: SAMPLE_DATE_ISO,
});

const serialized = serializeStoredConsent(
  { necessary: true, analytics: true, webvisor: false },
  CONSENT_VERSION,
  SAMPLE_DATE,
);
assert.deepEqual(JSON.parse(serialized), {
  version: CONSENT_VERSION,
  necessary: true,
  analytics: true,
  webvisor: false,
  date: SAMPLE_DATE_ISO,
});
assert.deepEqual(parseStoredConsent(serialized, CONSENT_VERSION), {
  version: CONSENT_VERSION,
  necessary: true,
  analytics: true,
  webvisor: false,
  date: SAMPLE_DATE_ISO,
});
assert.deepEqual(
  readStoredConsent(
    { getItem: (key) => (key === STORAGE_KEY ? validRaw : null) },
    STORAGE_KEY,
    CONSENT_VERSION,
  ),
  validRecord,
);
assert.throws(
  () => serializeStoredConsent(validRecord, 0, SAMPLE_DATE),
  RangeError,
);
assert.throws(
  () => serializeStoredConsent(validRecord, CONSENT_VERSION, new Date("invalid")),
  RangeError,
);

console.log("ok: consent module rejects missing, malformed, wrong-version and wrong-type records");
console.log("ok: webvisor is normalized to analytics and valid records round-trip with version");

// Built HTML checks.
async function readBuilt(relativePath) {
  try {
    return await readFile(path.join(distRoot, relativePath), "utf8");
  } catch {
    throw new Error(
      `dist/client/${relativePath} not found; run npm run build first`,
    );
  }
}

function stripHtml(value) {
  return value
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&laquo;/g, "«")
    .replace(/&raquo;/g, "»")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function extractArticle(html, label) {
  const match = html.match(/<article\b[^>]*>[\s\S]*?<\/article>/);
  assert.ok(match, `${label}: <article> is missing`);
  return match[0];
}

function getTitle(html, label) {
  const titles = [...html.matchAll(/<title>([^<]*)<\/title>/g)];
  assert.equal(titles.length, 1, `${label}: expected exactly one <title>`);
  return titles[0][1].trim();
}

function getMeta(html, attr, key, label) {
  const expected = `${attr}="${key}"`;
  const values = [...html.matchAll(/<meta\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => tag.includes(expected))
    .map((tag) => tag.match(/\bcontent="([^"]*)"/)?.[1])
    .filter((value) => value !== undefined);
  assert.equal(
    values.length,
    1,
    `${label}: expected exactly one <meta ${expected}>`,
  );
  return values[0];
}

function getH1(html, label) {
  const headings = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map(
    (match) => stripHtml(match[1]),
  );
  assert.equal(headings.length, 1, `${label}: expected exactly one <h1>`);
  return headings[0];
}

function getTime(html, label) {
  const times = [
    ...html.matchAll(
      /<time\b[^>]*datetime="([^"]+)"[^>]*>([\s\S]*?)<\/time>/g,
    ),
  ].map((match) => ({ datetime: match[1], text: stripHtml(match[2]) }));
  assert.equal(times.length, 1, `${label}: expected exactly one <time>`);
  return times[0];
}

const htmlEntries = (await readdir(distRoot, { recursive: true }))
  .map((entry) => String(entry).split(path.sep).join("/"))
  .filter((entry) => entry.endsWith(".html"))
  .sort();
assert.ok(htmlEntries.length > 0, "no built HTML pages found");

const servicePages = htmlEntries.filter((entry) =>
  path.basename(entry).startsWith("yandex_"),
);
const layoutPages = htmlEntries.filter(
  (entry) => !path.basename(entry).startsWith("yandex_"),
);
assert.equal(
  servicePages.length,
  1,
  "expected exactly one non-layout Yandex service page",
);
assert.ok(layoutPages.includes("index.html"), "home page is missing");
assert.ok(layoutPages.includes("privacy/index.html"), "/privacy/ is missing");
assert.ok(layoutPages.includes("cookies/index.html"), "/cookies/ is missing");

for (const relativePath of layoutPages) {
  const html = await readBuilt(relativePath);
  const label = `/${relativePath.replace(/(?:^|\/)index\.html$/, "")}`;

  const roots = [...html.matchAll(/<div\b[^>]*\bid="cookie-consent"[^>]*>/g)];
  assert.equal(
    roots.length,
    1,
    `${label}: expected exactly one #cookie-consent root`,
  );
  const root = roots[0][0];
  assert.match(
    root,
    new RegExp(`\\bdata-storage-key="${STORAGE_KEY}"`),
    `${label}: consent root storage key changed`,
  );
  assert.match(
    root,
    new RegExp(`\\bdata-consent-version="${CONSENT_VERSION}"`),
    `${label}: consent root version changed`,
  );

  const bodyTag = html.match(/<body\b[^>]*>/)?.[0];
  assert.ok(bodyTag, `${label}: <body> is missing`);
  assert.match(
    bodyTag,
    new RegExp(`\\bdata-consent-version="${CONSENT_VERSION}"`),
    `${label}: body consent version changed`,
  );

  const footers = [...html.matchAll(/<footer\b[^>]*>[\s\S]*?<\/footer>/g)];
  assert.equal(footers.length, 1, `${label}: expected exactly one <footer>`);
  const footer = footers[0][0];
  const footerButtons = [
    ...footer.matchAll(
      /<button\b[^>]*\bdata-cookie-settings\b[^>]*>([\s\S]*?)<\/button>/g,
    ),
  ];
  assert.equal(
    footerButtons.length,
    1,
    `${label}: expected one footer cookie settings button`,
  );
  const buttonTag = footerButtons[0][0];
  assert.match(buttonTag, /\btype="button"/, `${label}: settings control must be a button`);
  assert.match(
    buttonTag,
    /\baria-controls="cookie-consent"/,
    `${label}: settings button must control #cookie-consent`,
  );
  assert.equal(
    stripHtml(footerButtons[0][1]),
    SETTINGS_LABEL,
    `${label}: settings button label changed`,
  );
  assert.equal(
    (html.match(/\bdata-cookie-settings\b/g) ?? []).length,
    1,
    `${label}: expected exactly one cookie settings control on the page`,
  );

  const headTag = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/);
  assert.ok(headTag, `${label}: <head> is missing`);
  const headScripts = [...headTag[1].matchAll(/<script\b[^>]*>/gi)].map(
    (match) => match[0],
  );
  const metrikaInHead = headScripts.some(
    (tag) => /\bsrc\s*=/i.test(tag) && /(?:mc\.yandex\.ru|metrika)/i.test(tag),
  );
  assert.equal(
    metrikaInHead,
    false,
    `${label}: Metrika must not be connected by an external script in <head>`,
  );
  assert.equal(
    /<script\b[^>]*\bsrc=["'][^"']*(?:mc\.yandex\.ru|metrika)[^"']*["']/i.test(
      html,
    ),
    false,
    `${label}: Metrika must not be a static external script`,
  );
}

// Policy texts and section counts must stay unchanged by consent work.
// The hashes pin the normalized visible text of the rendered <article>.
const policyChecks = [
  {
    path: "privacy/index.html",
    label: "/privacy/",
    title: "Политика обработки персональных данных | СТИЛЬ и Логика",
    description:
      "Порядок обработки и защиты персональных данных пользователей сайта style-logic.ru и Telegram-бота студии в соответствии с Федеральным законом № 152-ФЗ.",
    heading: "Политика обработки персональных данных",
    dateLabel: "Редакция от",
    dateValue: "21 декабря 2026 года",
    dateTime: "2026-12-21",
    sections: 17,
    textSha256:
      "4990a4b6eb753a295a9f50de6857644f39637989a65fc94dad748ad19b47d2bf",
  },
  {
    path: "cookies/index.html",
    label: "/cookies/",
    title: "Политика использования cookie-файлов | СТИЛЬ и Логика",
    description:
      "Какие cookie-файлы использует сайт style-logic.ru, зачем нужна Яндекс Метрика и как управлять согласием.",
    heading: "Политика использования cookie-файлов",
    dateLabel: "Дата вступления в силу",
    dateValue: "12 ноября 2026 года",
    dateTime: "2026-11-12",
    sections: 13,
    textSha256:
      "c6a3560f4014cfeed4a95e2e847605119425c7dd16f19b00a9cb9e7f8baa0998",
  },
];
for (const policy of policyChecks) {
  const policyHtml = await readBuilt(policy.path);
  assert.equal(getTitle(policyHtml, policy.label), policy.title);
  assert.equal(
    getMeta(policyHtml, "name", "description", policy.label),
    policy.description,
  );
  assert.equal(getH1(policyHtml, policy.label), policy.heading);

  const articleText = stripHtml(extractArticle(policyHtml, policy.label));
  const time = getTime(policyHtml, policy.label);
  assert.equal(time.datetime, policy.dateTime);
  assert.equal(time.text, policy.dateValue);
  assert.ok(
    articleText.includes(`${policy.dateLabel}: ${policy.dateValue}`),
    `${policy.label}: revision date changed`,
  );
  assert.equal(
    (policyHtml.match(/<section\b/g) ?? []).length,
    policy.sections,
    `${policy.label}: section count changed`,
  );
  const hash = createHash("sha256").update(articleText).digest("hex");
  assert.equal(hash, policy.textSha256, `${policy.label}: policy text changed`);
}

console.log(`ok: all ${layoutPages.length} layout HTML pages carry consent version and footer settings button`);
console.log("ok: Metrika is not connected by an external script in built HTML");
console.log("ok: /privacy/ and /cookies/ texts, dates and section counts are unchanged");
console.log("cookie-consent smoke: all checks passed");
