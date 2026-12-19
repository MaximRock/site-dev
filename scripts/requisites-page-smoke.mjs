import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const distRoot = path.join(projectRoot, "dist/client");

async function readBuilt(relativePath) {
  try {
    return await readFile(path.join(distRoot, relativePath), "utf8");
  } catch {
    throw new Error(`dist/client/${relativePath} not found; run npm run build first`);
  }
}

const SITE_URL = "https://style-logic.ru/";
const PAGE_URL = `${SITE_URL}requisites/`;
const TITLE = "Реквизиты и информация об исполнителе | СТИЛЬ и Логика";
const DESCRIPTION =
  "Реквизиты и сведения об исполнителе сайта style-logic.ru: Герасименко Ирина Викторовна, самозанятая, ИНН 614500193470, контакты и адрес.";
const H1 = "Реквизиты и информация об исполнителе";
const DATE_VALUE = "19 декабря 2026 года";
const DATE_TIME = "2026-12-19";

assert.equal(TITLE.length, 54, "Title length changed");
assert.equal(DESCRIPTION.length, 136, "Description length changed");

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
  assert.equal(values.length, 1, `${label}: expected exactly one <meta ${expected}>`);
  return values[0];
}

function getH1s(html, label) {
  const headings = [
    ...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g),
  ].map((match) => stripHtml(match[1]));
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

const html = await readBuilt("requisites/index.html");
const articleHtml = extractArticle(html, "/requisites/");
const articleText = stripHtml(articleHtml);

assert.equal(getTitle(html, "/requisites/"), TITLE);
assert.equal(
  getMeta(html, "name", "description", "/requisites/"),
  DESCRIPTION,
);
assert.equal(
  getMeta(html, "name", "robots", "/requisites/"),
  "index, follow",
);
assert.equal(getH1s(html, "/requisites/"), H1);

const canonicalTags = [...html.matchAll(/<link\b[^>]*>/g)]
  .map((match) => match[0])
  .filter((tag) => tag.includes('rel="canonical"'));
assert.equal(canonicalTags.length, 1, "expected exactly one canonical link");
const canonical = canonicalTags[0].match(/\bhref="([^"]*)"/)?.[1];
assert.equal(canonical, PAGE_URL);
assert.equal(getMeta(html, "property", "og:url", "/requisites/"), PAGE_URL);

const date = getTime(articleHtml, "requisites article");
assert.equal(date.datetime, DATE_TIME);
assert.equal(date.text, DATE_VALUE);
assert.ok(
  articleText.includes(`Информация актуальна на ${DATE_VALUE}`),
  "date label is missing or has an unexpected separator",
);
assert.equal(
  articleText.includes("Информация актуальна на:"),
  false,
  "date label should not contain a colon",
);

const sectionIds = [...articleHtml.matchAll(/<section id="([^"]+)"/g)].map(
  (match) => match[1],
);
assert.deepEqual(sectionIds, ["ispolnitel", "nalogovye-rekvizity", "kontakty"]);

const expectedHeadings = new Map([
  ["ispolnitel", "1. Исполнитель"],
  ["nalogovye-rekvizity", "2. Налоговые реквизиты"],
  ["kontakty", "3. Контактные данные"],
]);
for (const [id, expectedHeading] of expectedHeadings) {
  const section = articleHtml.match(
    new RegExp(`<section id="${id}"[^>]*>([\\s\\S]*?)<\\/section>`),
  );
  assert.ok(section, `section #${id} is missing`);
  const h2s = [...section[1].matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/g)];
  assert.equal(h2s.length, 1, `section #${id}: expected one <h2>`);
  assert.equal(stripHtml(h2s[0][1]), expectedHeading);
}

assert.equal((articleHtml.match(/<dl\b/g) ?? []).length, 3);
assert.equal((articleHtml.match(/<dt\b/g) ?? []).length, 7);
assert.equal((articleHtml.match(/<dd\b/g) ?? []).length, 7);

const facts = Object.fromEntries(
  [...articleHtml.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/g)].map(
    (match) => [stripHtml(match[1]), stripHtml(match[2])],
  ),
);
assert.deepEqual(facts, {
  "Исполнитель": "Герасименко Ирина Викторовна",
  "Правовой статус":
    "физическое лицо, применяющее специальный налоговый режим «Налог на профессиональный доход» (самозанятая), без регистрации ИП.",
  "ИНН": "614500193470",
  "ОГРН/ОГРНИП":
    "отсутствует, поскольку исполнитель не зарегистрирован в качестве юридического лица или индивидуального предпринимателя.",
  "Электронная почта": "styleandlogic@yandex.ru",
  "Телефон": "+7 (928) 168-52-70",
  "Адрес": "346330, г. Донецк, РО, ул. Горького, д. 12Б",
});

const addressMatch = articleHtml.match(/<address\b[^>]*>([\s\S]*?)<\/address>/);
assert.ok(addressMatch, "contact <address> is missing");
const addressHtml = addressMatch[1];
const emailLink = addressHtml.match(
  /<a\b[^>]*href="mailto:styleandlogic@yandex\.ru"[^>]*>([\s\S]*?)<\/a>/,
);
assert.ok(emailLink, "mailto link is missing from <address>");
assert.equal(stripHtml(emailLink[1]), "styleandlogic@yandex.ru");
const phoneLink = addressHtml.match(
  /<a\b[^>]*href="tel:\+79281685270"[^>]*>([\s\S]*?)<\/a>/,
);
assert.ok(phoneLink, "tel link is missing from <address>");
assert.equal(stripHtml(phoneLink[1]), "+7 (928) 168-52-70");
assert.equal(
  (articleHtml.match(/href="mailto:/g) ?? []).length,
  1,
  "article should contain exactly one mailto link",
);
assert.equal(
  (articleHtml.match(/href="tel:/g) ?? []).length,
  1,
  "article should contain exactly one tel link",
);
assert.match(
  articleHtml,
  /<a\b[^>]*href="\/privacy\/"[^>]*>[\s\S]*?Политика обработки персональных данных[\s\S]*?<\/a>/,
);

const jsonLdBlocks = [
  ...html.matchAll(
    /<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
  ),
];
assert.ok(jsonLdBlocks.length >= 1, "JSON-LD blocks are missing");
const jsonLdNodes = jsonLdBlocks.flatMap((block, index) => {
  let parsed;
  try {
    parsed = JSON.parse(block[1]);
  } catch (error) {
    assert.fail(`JSON-LD block ${index + 1} is invalid: ${error.message}`);
  }
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed["@graph"])) return parsed["@graph"];
  return [parsed];
});
const jsonLdTypes = jsonLdNodes.map((node) => node["@type"]);
for (const type of ["Organization", "WebSite", "BreadcrumbList"]) {
  assert.ok(jsonLdTypes.includes(type), `JSON-LD missing expected type "${type}"`);
}
for (const forbidden of ["Person", "ProfilePage"]) {
  assert.equal(
    jsonLdTypes.includes(forbidden),
    false,
    `JSON-LD should not include "${forbidden}"`,
  );
}
const breadcrumbNodes = jsonLdNodes.filter(
  (node) => node["@type"] === "BreadcrumbList",
);
assert.equal(breadcrumbNodes.length, 1, "expected exactly one BreadcrumbList");
assert.deepEqual(
  breadcrumbNodes[0].itemListElement.map(({ position, name, item }) => ({
    position,
    name,
    item,
  })),
  [
    { position: 1, name: "Главная", item: SITE_URL },
    { position: 2, name: H1, item: PAGE_URL },
  ],
);

const homeHtml = await readBuilt("index.html");
for (const [label, pageHtml] of [
  ["home page", homeHtml],
  ["/requisites/", html],
]) {
  const footer = pageHtml.match(/<footer\b[^>]*>[\s\S]*?<\/footer>/);
  assert.ok(footer, `${label}: <footer> is missing`);
  const links = [
    ...footer[0].matchAll(
      /<a\b[^>]*href="\/requisites\/"[^>]*>([\s\S]*?)<\/a>/g,
    ),
  ];
  assert.equal(
    links.length,
    1,
    `${label}: expected exactly one footer link to /requisites/`,
  );
  assert.equal(stripHtml(links[0][1]), H1);
}

const sitemap = await readBuilt("sitemap.xml");
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
  (match) => match[1],
);
assert.equal(locs.length, 17, "sitemap should contain 17 URLs");
assert.equal(new Set(locs).size, 17, "sitemap contains duplicate URLs");
assert.ok(locs.includes(PAGE_URL), "sitemap is missing /requisites/");
assert.ok(locs.includes(`${SITE_URL}privacy/`), "sitemap is missing /privacy/");
assert.ok(locs.includes(`${SITE_URL}cookies/`), "sitemap is missing /cookies/");
const sitemapEntry = sitemap.match(
  new RegExp(
    `<url>\\s*<loc>${escapeRegex(PAGE_URL)}</loc>[\\s\\S]*?</url>`,
  ),
);
assert.ok(sitemapEntry, "/requisites/ sitemap entry is missing");
assert.match(sitemapEntry[0], /<changefreq>yearly<\/changefreq>/);
assert.match(sitemapEntry[0], /<priority>0\.3<\/priority>/);

const robotsTxt = await readBuilt("robots.txt");
assert.equal(
  robotsTxt,
  "User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /404.html\n\nSitemap: https://style-logic.ru/sitemap.xml\n",
  "robots.txt changed",
);

const policyChecks = [
  {
    path: "privacy/index.html",
    label: "/privacy/",
    title: "Политика обработки персональных данных | СТИЛЬ и Логика",
    description:
      "Порядок обработки и защиты персональных данных пользователей сайта style-logic.ru и Telegram-бота студии в соответствии с Федеральным законом № 152-ФЗ.",
    heading: "Политика обработки персональных данных",
    dateLabel: "Редакция от",
    dateValue: "15 декабря 2026 года",
    dateTime: "2026-12-15",
    sections: 17,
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
  },
];
for (const policy of policyChecks) {
  const policyHtml = await readBuilt(policy.path);
  assert.equal(getTitle(policyHtml, policy.label), policy.title);
  assert.equal(
    getMeta(policyHtml, "name", "description", policy.label),
    policy.description,
  );
  assert.equal(
    getMeta(policyHtml, "name", "robots", policy.label),
    "index, follow",
  );
  assert.equal(getH1s(policyHtml, policy.label), policy.heading);
  const policyArticle = extractArticle(policyHtml, policy.label);
  const policyTime = getTime(policyArticle, policy.label);
  assert.equal(policyTime.datetime, policy.dateTime);
  assert.equal(policyTime.text, policy.dateValue);
  assert.ok(
    stripHtml(policyArticle).includes(
      `${policy.dateLabel}: ${policy.dateValue}`,
    ),
    `${policy.label}: revision date changed`,
  );
  assert.equal(
    (policyHtml.match(/<section\b/g) ?? []).length,
    policy.sections,
    `${policy.label}: section count changed`,
  );
}

console.log("ok: /requisites/ title, description, robots, canonical and og:url");
console.log("ok: one H1, date, three sections, seven dl facts, address, mailto and tel");
console.log("ok: JSON-LD has Organization, WebSite and BreadcrumbList without Person/ProfilePage");
console.log("ok: footer link present on home page and /requisites/");
console.log("ok: sitemap has 17 URLs with /requisites/ and robots.txt is unchanged");
console.log("ok: /privacy/ and /cookies/ titles, dates and section counts unchanged");
console.log("requisites page smoke: all checks passed");
