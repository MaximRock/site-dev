import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RETENTION_MS } from "../src/lib/lead-store.ts";
import { TELEGRAM_CLEANUP_INTERVAL_MS } from "../src/lib/telegram-bot.ts";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const privacySource = await readFile(
  path.join(projectRoot, "src/pages/privacy.astro"),
  "utf8",
);
const builtPath = path.join(projectRoot, "dist/client/privacy/index.html");
let builtHtml;
try {
  builtHtml = await readFile(builtPath, "utf8");
} catch {
  throw new Error("dist/client/privacy/index.html not found; run npm run build first");
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function plural(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function formatDuration(ms) {
  if (ms <= 2 * DAY_MS && ms % HOUR_MS === 0) {
    const hours = ms / HOUR_MS;
    return `${hours} ${plural(hours, "час", "часа", "часов")}`;
  }
  if (ms % DAY_MS === 0) {
    const days = ms / DAY_MS;
    return `${days} ${plural(days, "день", "дня", "дней")}`;
  }
  if (ms % HOUR_MS === 0) {
    const hours = ms / HOUR_MS;
    return `${hours} ${plural(hours, "час", "часа", "часов")}`;
  }
  assert.equal(ms % MINUTE_MS, 0, `unexpected duration ${ms}`);
  const minutes = ms / MINUTE_MS;
  return `${minutes} ${plural(minutes, "минута", "минуты", "минут")}`;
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
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

const sourceSection = privacySource.match(
  /<section id="telegram-bot">([\s\S]*?)<\/section>/,
);
assert.ok(sourceSection, "telegram-bot section is missing from privacy.astro");
const sourceText = stripHtml(sourceSection[1]);

const sectionIds = [
  ...privacySource.matchAll(/<\/?section id="([^"]+)"/g),
].map((match) => match[1]);
const navIds = [
  ...privacySource.matchAll(/\{ id: "([^"]+)", title:/g),
].map((match) => match[1]);
assert.equal(sectionIds.length, 17);
assert.deepEqual(navIds, sectionIds);
assert.equal(new Set(sectionIds).size, sectionIds.length);
assert.equal(sectionIds[9], "telegram-bot");
assert.equal(sectionIds[16], "kontakty");

const headings = [
  ...privacySource.matchAll(/<h2>(\d+)\.\s*([^<]+)<\/h2>/g),
].map((match) => ({ number: Number(match[1]), title: match[2] }));
assert.equal(headings.length, 17);
for (const [index, heading] of headings.entries()) {
  assert.equal(heading.number, index + 1, `heading ${heading.title} is out of order`);
}
assert.match(headings[9].title, /Telegram-бота/);
assert.match(headings[16].title, /Контактная информация Оператора/);

const retentionFacts = [
  [
    `статусе sent (доставлена Оператору) — ${formatDuration(RETENTION_MS.sentLead)}`,
    "sent lead retention",
  ],
  [
    `(pending или failed), — ${formatDuration(RETENTION_MS.undeliveredLead)}`,
    "undelivered lead retention",
  ],
  [
    `служебные метки формы — ${formatDuration(RETENTION_MS.securityMeta)}`,
    "security meta retention",
  ],
  [
    `токена привязки — ${formatDuration(RETENTION_MS.tokenTtl)}`,
    "binding token TTL",
  ],
  [
    `маршруты пересылки сообщений — ${formatDuration(RETENTION_MS.route)}`,
    "route retention",
  ],
  [
    `черновики подтверждений — ${formatDuration(RETENTION_MS.draft)}`,
    "draft retention",
  ],
  [
    `записи идемпотентности — ${formatDuration(RETENTION_MS.idempotency)}`,
    "idempotency retention",
  ],
  [
    `update_id) — ${formatDuration(RETENTION_MS.processedUpdate)}`,
    "processed updates retention",
  ],
  [
    `orphan-диалоги — ${formatDuration(RETENTION_MS.orphan)}`,
    "orphan retention",
  ],
  [
    `ограничения частоты сообщений — ${formatDuration(RETENTION_MS.rateLimit)}`,
    "rate limit retention",
  ],
  [
    `таймеру раз в ${formatDuration(TELEGRAM_CLEANUP_INTERVAL_MS)}`,
    "cleanup interval",
  ],
];

const requiredTopics = [
  ["@style_logic_studio_bot", "bot username"],
  ["chat_id", "Telegram chat id"],
  ["message_id", "Telegram message ids"],
  ["update_id", "processed update ids"],
  ["JSON-хранилище", "server JSON storage"],
  ["не сохраняются", "message content is not stored"],
  ["не записываются в журналы сервера", "logs have no message content"],
  ["файлы не скачиваются", "files are not downloaded to server"],
  ["Telegram API", "Telegram API role"],
  ["владелец-оператор", "owner-only access"],
  ["личном чате", "owner private chat"],
  ["кнопкой в боте", "owner reply confirmation"],
  ["bearer-ссылкой", "bearer link nature"],
  ["сквозное шифрование (end-to-end)", "no end-to-end encryption disclosure"],
  ["orphan-диалог", "orphan dialogs"],
  ["/forget", "forget command deletion"],
  ["копии сообщений", "Telegram history copies remain"],
  ["истории Telegram", "Telegram history limitation"],
  ["раздела 17", "operator contacts reference"],
];

const builtText = stripHtml(builtHtml);
for (const [needle, label] of [...retentionFacts, ...requiredTopics]) {
  assert.ok(
    sourceText.includes(needle),
    `privacy.astro bot section is missing ${label}: ${needle}`,
  );
  assert.ok(
    builtText.includes(needle),
    `built privacy page is missing ${label}: ${needle}`,
  );
}
assert.ok(
  builtText.includes("Обработка данных при использовании Telegram-бота"),
  "built page has no bot section heading",
);
assert.ok(builtText.includes("Редакция от"), "built page has no revision date");
assert.ok(
  builtText.includes("Редакция от: 21 декабря 2026 года"),
  "built page revision date does not match",
);
assert.equal(
  builtHtml.includes('id="telegram-bot"'),
  true,
  "built page has no telegram-bot anchor",
);
assert.equal(
  builtHtml.includes('href="#telegram-bot"'),
  true,
  "built page TOC has no telegram-bot link",
);

console.log("ok: 17 sections and TOC anchors match headings");
console.log("ok: bot section covers data, storage, Telegram role, bearer link, orphan dialogs");
console.log("ok: all retention periods match RETENTION_MS and cleanup interval");
console.log("ok: deletion via /forget, contacts reference, and Telegram history limitation present");
console.log("ok: built HTML contains the updated policy and revision date");
console.log("privacy-policy smoke: all checks passed");
