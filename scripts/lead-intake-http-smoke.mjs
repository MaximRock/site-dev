import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(projectRoot, "dist", "server", "entry.mjs");
const BOT_TOKEN = "http-test-token";
const OWNER_CHAT_ID = 4242;
const TEST_IP = "203.0.113.10";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

function createTelegramStub() {
  const requests = [];
  let mode = "ok";
  const server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      let parsed = null;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = null;
      }
      requests.push({ url: request.url, body: parsed });
      response.setHeader("Content-Type", "application/json");
      if (mode === "fail") {
        response.statusCode = 500;
        response.end(JSON.stringify({ ok: false, error_code: 500, description: "stub failure" }));
        return;
      }
      response.statusCode = 200;
      response.end(JSON.stringify({ ok: true, result: { message_id: requests.length } }));
    });
  });

  return {
    requests,
    setMode(nextMode) {
      mode = nextMode;
    },
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address === "object");
      return address.port;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function makePayload(overrides = {}) {
  return {
    name: "Мария",
    contact: "@maria",
    task: "redesign",
    comment: "Обновить сайт",
    consent: true,
    idempotencyKey: randomUUID(),
    formStartedAt: new Date(Date.now() - 5000).toISOString(),
    ...overrides,
  };
}

async function main() {
  try {
    await fs.access(serverEntry);
  } catch {
    throw new Error("dist/server/entry.mjs not found; run npm run build first");
  }

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lead-intake-http-smoke-"));
  const storePath = path.join(root, "data", "leads.json");
  const telegram = createTelegramStub();
  const telegramPort = await telegram.listen();
  const appPort = await getFreePort();
  let stderr = "";

  const child = spawn(process.execPath, ["dist/server/entry.mjs"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      PORT: String(appPort),
      HOST: "127.0.0.1",
      NODE_ENV: "development",
      TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_CHAT_ID: String(OWNER_CHAT_ID),
      TELEGRAM_API_BASE: `http://127.0.0.1:${telegramPort}`,
      LEAD_STORE_PATH: storePath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-8000);
  });

  const baseUrl = `http://127.0.0.1:${appPort}`;
  async function post(payload, headers = {}) {
    const response = await fetch(`${baseUrl}/api/send-lead`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Real-IP": TEST_IP,
        "User-Agent": "HTTP smoke browser",
        Referer: "https://style-logic.ru/",
        ...headers,
      },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    });
    return { status: response.status, body: await response.json() };
  }

  try {
    let ready = false;
    for (let attempt = 0; attempt < 75; attempt += 1) {
      if (child.exitCode !== null) {
        throw new Error(`server exited with ${child.exitCode}: ${stderr}`);
      }
      try {
        const probe = await fetch(`${baseUrl}/api/send-lead`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        await probe.text();
        if (probe.status === 400) {
          ready = true;
          break;
        }
      } catch {
        // server not listening yet
      }
      await delay(200);
    }
    if (!ready) throw new Error(`server did not become ready: ${stderr}`);

    const empty = await post({});
    assert.equal(empty.status, 400);
    assert.equal(empty.body.ok, false);

    const validKey = randomUUID();
    const validPayload = makePayload({ idempotencyKey: validKey });
    const valid = await post(validPayload);
    assert.equal(valid.status, 200);
    assert.equal(valid.body.ok, true);
    assert.match(
      valid.body.telegramStartUrl,
      /^https:\/\/t\.me\/style_logic_studio_bot\?start=[A-Za-z0-9_-]{43}$/,
    );
    assert.equal(telegram.requests.length, 1);
    assert.equal(telegram.requests[0].url, `/bot${BOT_TOKEN}/sendMessage`);
    assert.equal(telegram.requests[0].body.chat_id, OWNER_CHAT_ID);
    assert.match(telegram.requests[0].body.text, /Код заявки: SL-[2-9A-HJ-NP-Z]{6}/);

    const stored = JSON.parse(await fs.readFile(storePath, "utf8"));
    assert.equal(stored.schemaVersion, 2);
    assert.deepEqual(stored.spamBlocks, []);
    assert.equal(stored.leads.length, 1);
    assert.equal(stored.leads[0].ownerDeliveryStatus, "sent");
    const firstLead = stored.leads[0];
    assert.equal(firstLead.securityMeta.spamScore, 0);
    assert.equal(firstLead.securityMeta.spamLevel, "low");
    assert.match(firstLead.securityMeta.ipHash, /^[a-f0-9]{64}$/);
    assert.equal(firstLead.securityMeta.userAgent, "HTTP smoke browser");
    assert.equal(firstLead.securityMeta.referer, "https://style-logic.ru/");
    assert.equal(
      telegram.requests[0].body.reply_markup.inline_keyboard[0][0].callback_data,
      `block:${firstLead.id}`,
    );
    const rawStore = await fs.readFile(storePath, "utf8");
    assert.equal(rawStore.includes(TEST_IP), false);
    const token = new URL(valid.body.telegramStartUrl).searchParams.get("start");
    assert.ok(token);
    assert.equal(rawStore.includes(token), false);

    const duplicate = await post(validPayload);
    assert.deepEqual(duplicate, valid);
    assert.equal(telegram.requests.length, 1);

    const honeypot = await post(makePayload({ website: "https://spam.example" }));
    assert.deepEqual(honeypot, { status: 200, body: { ok: true } });
    assert.equal(telegram.requests.length, 1);
    assert.equal(JSON.parse(await fs.readFile(storePath, "utf8")).leads.length, 1);

    const legacy = await post({
      name: "Ольга",
      contact: "+7 999 111-22-33",
      task: "consult",
      consent: true,
    });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.ok, true);
    assert.equal(telegram.requests.length, 2);
    const afterLegacy = JSON.parse(await fs.readFile(storePath, "utf8"));
    assert.equal(afterLegacy.leads.length, 2);
    const legacyLead = afterLegacy.leads.find((lead) => lead.name === "Ольга");
    assert.equal(legacyLead.securityMeta.spamScore, 10);
    assert.deepEqual(legacyLead.securityMeta.reasons, ["missing_form_started_at"]);

    const telegramBeforeSpam = telegram.requests.length;
    const spam = await post(
      makePayload({
        name: "Мария",
        contact: "+79011888626",
        task: "consult",
        comment:
          "Если не получится дозвониться, напишите мне в макс или ватсап +79011888626",
      }),
    );
    assert.deepEqual(spam, { status: 200, body: { ok: true } });
    assert.equal(telegram.requests.length, telegramBeforeSpam);
    assert.equal(JSON.parse(await fs.readFile(storePath, "utf8")).leads.length, 2);

    telegram.setMode("fail");
    const failedPayload = makePayload({
      name: "Сбой",
      contact: "@fail_user",
      comment: "Проверка доставки заявки",
    });
    const failed = await post(failedPayload);
    assert.equal(failed.status, 502);
    assert.equal(failed.body.ok, false);
    assert.equal(telegram.requests.length, 3);
    const failedStored = JSON.parse(await fs.readFile(storePath, "utf8"));
    assert.equal(failedStored.leads.length, 3);
    assert.equal(
      failedStored.leads.find((lead) => lead.ownerDeliveryStatus === "failed")
        .ownerDeliveryErrorCode,
      "500",
    );

    telegram.setMode("ok");
    const retried = await post(failedPayload);
    assert.equal(retried.status, 200);
    assert.equal(retried.body.ok, true);
    assert.equal(telegram.requests.length, 4);
    const retriedStored = JSON.parse(await fs.readFile(storePath, "utf8"));
    assert.equal(retriedStored.leads.length, 3);
    assert.ok(retriedStored.leads.every((lead) => lead.ownerDeliveryStatus === "sent"));

    const badJson = await post("{bad json");
    assert.equal(badJson.status, 400);

    const auditResponse = await post({
      kind: "audit",
      name: "Алиса",
      contact: "@http_audit_user",
      siteUrl: "example.ru",
      problem: "mobile",
      comment: "Неудобно пользоваться с телефона",
      consent: true,
      idempotencyKey: randomUUID(),
      formStartedAt: new Date(Date.now() - 5000).toISOString(),
    });
    assert.equal(auditResponse.status, 200);
    assert.equal(auditResponse.body.ok, true);
    assert.match(
      telegram.requests.at(-1).body.text,
      /^Новая заявка · Бесплатный разбор сайта\n/,
    );
    assert.match(telegram.requests.at(-1).body.text, /Сайт: https:\/\/example\.ru\/\n/);
    assert.match(telegram.requests.at(-1).body.text, /Проблема: Неудобно пользоваться с телефона\n/);

    const selectionResponse = await post({
      kind: "selection",
      name: "Борис",
      contact: "@http_selection_user",
      sphere: "Пекарня",
      siteTask: "leads",
      hasSite: "existing",
      siteUrl: "bakery.example",
      features: ["request-form", "catalog"],
      budget: "40-80k",
      timing: "1-3-months",
      comment: "",
      consent: true,
      idempotencyKey: randomUUID(),
      formStartedAt: new Date(Date.now() - 5000).toISOString(),
    });
    assert.equal(selectionResponse.status, 200);
    assert.equal(selectionResponse.body.ok, true);
    assert.match(
      telegram.requests.at(-1).body.text,
      /^Новая заявка · Бесплатный подбор решения\n/,
    );
    assert.match(telegram.requests.at(-1).body.text, /Функционал: Форма заявки, Каталог товаров или услуг\n/);

    const quizResponse = await post({
      kind: "quiz",
      name: "Вера",
      contact: "@http_quiz_user",
      answers: {
        sphere: "education",
        presence: "none",
        siteTask: "launch",
        format: "multipage",
        features: ["online-booking"],
        timing: "flexible",
      },
      consent: true,
      idempotencyKey: randomUUID(),
      formStartedAt: new Date(Date.now() - 5000).toISOString(),
    });
    assert.equal(quizResponse.status, 200);
    assert.equal(quizResponse.body.ok, true);
    assert.match(telegram.requests.at(-1).body.text, /^Новая заявка · Подбор по квизу\n/);
    assert.match(telegram.requests.at(-1).body.text, /Формат сайта: Многостраничный сайт\n/);

    const storedWithKinds = JSON.parse(await fs.readFile(storePath, "utf8"));
    assert.equal(storedWithKinds.schemaVersion, 2);
    assert.equal(storedWithKinds.leads.length, 6);
    const storedAudit = storedWithKinds.leads.find((lead) => lead.name === "Алиса");
    assert.equal(storedAudit.kind, "audit");
    assert.deepEqual(storedAudit.details, [
      { label: "Сайт", value: "https://example.ru/" },
      { label: "Проблема", value: "Неудобно пользоваться с телефона" },
    ]);
    const storedSelection = storedWithKinds.leads.find((lead) => lead.name === "Борис");
    assert.equal(storedSelection.kind, "selection");
    assert.equal(storedSelection.details.length, 7);
    const storedQuiz = storedWithKinds.leads.find((lead) => lead.name === "Вера");
    assert.equal(storedQuiz.kind, "quiz");
    assert.equal(storedQuiz.details.length, 6);

    const badKindHttp = await post({
      kind: "bogus",
      name: "Неизвестный вид",
      contact: "@http_bad_kind",
      consent: true,
    });
    assert.equal(badKindHttp.status, 400);
    const badAuditHttp = await post({
      kind: "audit",
      name: "Плохой сайт",
      contact: "@http_bad_url",
      siteUrl: "not a url",
      consent: true,
    });
    assert.equal(badAuditHttp.status, 400);
    assert.equal(
      JSON.parse(await fs.readFile(storePath, "utf8")).leads.length,
      6,
    );

    assert.ok(!stderr.includes("79011888626"));
    assert.ok(!stderr.includes("Если не получится"));
    assert.ok(!stderr.includes(TEST_IP));
    assert.ok(!stderr.includes(BOT_TOKEN));

    console.log("ok: built server POST /api/send-lead empty payload -> 400");
    console.log("ok: valid POST creates lead, link, owner message with block button");
    console.log("ok: duplicate key returns same link with one message");
    console.log("ok: honeypot hides success without lead/message");
    console.log("ok: legacy payload without new fields works");
    console.log("ok: high-score spam silently rejected without lead/message");
    console.log("ok: Telegram 502 marks failed, retry delivers same lead");
    console.log("ok: request metadata hash stored without raw IP; logs contain no PII/secrets");
    console.log("ok: audit, selection and quiz via HTTP validate, store details and send Telegram");
    console.log("ok: HTTP rejects unknown kind and invalid URL without creating leads");
    console.log("lead-intake HTTP smoke: all checks passed");
  } finally {
    child.kill("SIGTERM");
    await Promise.race([once(child, "exit"), delay(3000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
    await telegram.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("lead-intake HTTP smoke failed:", error);
  process.exitCode = 1;
});
