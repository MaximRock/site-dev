import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { hashSpamValue } from "../src/lib/lead-anti-spam.ts";
import { createLeadIntake } from "../src/lib/lead-intake.ts";
import { createLeadStore, RETENTION_MS } from "../src/lib/lead-store.ts";
import { createStartToken, hashStartToken } from "../src/lib/lead-token.ts";

const T0 = Date.parse("2026-12-15T12:00:00.000Z");
const BOT_TOKEN = "test-bot-token";
const OWNER_CHAT_ID = 999;
const iso = (ms) => new Date(ms).toISOString();

function makePayload(overrides = {}) {
  return {
    name: "Иван",
    contact: "@ivan",
    task: "new-site",
    comment: "Нужен сайт",
    consent: true,
    idempotencyKey: randomUUID(),
    formStartedAt: new Date(T0 - 5000).toISOString(),
    ...overrides,
  };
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

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lead-intake-smoke-"));
  const storePath = path.join(root, "data", "leads.json");
  const telegram = createTelegramStub();
  const port = await telegram.listen();
  const errors = [];
  const warns = [];
  let nowMs = T0;
  let captchaMode = "passed";
  const captchaCalls = [];

  const store = createLeadStore({
    path: storePath,
    now: () => new Date(nowMs),
    logger: { error: () => undefined, warn: () => undefined },
  });
  const intake = createLeadIntake({
    botToken: BOT_TOKEN,
    ownerChatId: OWNER_CHAT_ID,
    store,
    telegramApiBase: `http://127.0.0.1:${port}`,
    now: () => new Date(nowMs),
    logger: {
      error: (message) => errors.push(message),
      warn: (message) => warns.push(message),
    },
    verifyCaptcha: async (input) => {
      captchaCalls.push(input);
      if (captchaMode === "failed") {
        return { status: "failed", errorCode: "rejected" };
      }
      if (captchaMode === "unavailable") {
        return { status: "unavailable", errorCode: "network" };
      }
      return { status: "passed", errorCode: null };
    },
  });

  try {
    const key = randomUUID();
    const payload = makePayload({ idempotencyKey: key });
    const first = await intake.handle(payload);

    assert.equal(first.status, 200);
    assert.equal(first.body.ok, true);
    assert.match(
      first.body.telegramStartUrl,
      /^https:\/\/t\.me\/style_logic_studio_bot\?start=[A-Za-z0-9_-]{43}$/,
    );
    assert.equal(telegram.requests.length, 1);
    assert.equal(telegram.requests[0].url, `/bot${BOT_TOKEN}/sendMessage`);
    assert.equal(telegram.requests[0].body.chat_id, OWNER_CHAT_ID);
    assert.equal("parse_mode" in telegram.requests[0].body, false);
    assert.match(telegram.requests[0].body.text, /Код заявки: SL-[2-9A-HJ-NP-Z]{6}/);
    assert.match(telegram.requests[0].body.text, /Задача: Создать сайт с нуля/);
    assert.match(telegram.requests[0].body.text, /Имя: Иван/);
    assert.match(telegram.requests[0].body.text, /Контакт: @ivan/);

    const stateAfterFirst = await store.read((state) => structuredClone(state));
    assert.equal(stateAfterFirst.leads.length, 1);
    const lead = stateAfterFirst.leads[0];
    assert.equal(lead.ownerDeliveryStatus, "sent");
    assert.equal(lead.ownerDeliveryErrorCode, null);
    assert.equal(lead.tokenHash, hashStartToken(createStartToken(BOT_TOKEN, lead.id)));
    assert.equal(lead.tokenExpiresAt, iso(T0 + RETENTION_MS.tokenTtl));
    assert.equal(lead.securityMeta.spamScore, 0);
    assert.equal(lead.securityMeta.spamLevel, "low");
    assert.deepEqual(lead.securityMeta.reasons, []);
    assert.equal(lead.securityMeta.captchaStatus, "passed");
    assert.equal(lead.securityMeta.ipHash, null);
    assert.equal(lead.securityMeta.userAgent, null);
    assert.equal(lead.securityMeta.referer, null);
    assert.equal(captchaCalls.length, 1);
    const token = new URL(first.body.telegramStartUrl).searchParams.get("start");
    assert.ok(token);
    assert.equal((await fs.readFile(storePath, "utf8")).includes(token), false);

    const duplicate = await intake.handle(payload);
    assert.deepEqual(duplicate, first);
    assert.equal(telegram.requests.length, 1);
    assert.equal(captchaCalls.length, 1);
    assert.equal(await store.read((state) => state.leads.length), 1);

    const concurrentPayload = makePayload({
      name: "Параллельный",
      contact: "@parallel_user",
      comment: "Нужен второй сайт для проверки",
    });
    const [concurrentA, concurrentB] = await Promise.all([
      intake.handle(concurrentPayload),
      intake.handle(concurrentPayload),
    ]);
    assert.deepEqual(concurrentA, concurrentB);
    assert.equal(telegram.requests.length, 2);
    assert.equal(await store.read((state) => state.leads.length), 2);

    const honeypotResult = await intake.handle(
      makePayload({ website: "https://spam.example" }),
    );
    assert.deepEqual(honeypotResult, { status: 200, body: { ok: true } });
    assert.equal(telegram.requests.length, 2);
    assert.equal(await store.read((state) => state.leads.length), 2);

    const emptyResult = await intake.handle({});
    assert.equal(emptyResult.status, 400);
    assert.equal(emptyResult.body.ok, false);
    assert.equal(telegram.requests.length, 2);

    const badKeyResult = await intake.handle(makePayload({ idempotencyKey: "short" }));
    assert.equal(badKeyResult.status, 400);
    assert.equal(telegram.requests.length, 2);

    const legacyResult = await intake.handle({
      name: "Пётр",
      contact: "+7 999 000-00-00",
      task: "consult",
      comment: "",
      consent: true,
    });
    assert.equal(legacyResult.status, 200);
    assert.equal(legacyResult.body.ok, true);
    assert.equal(telegram.requests.length, 3);
    assert.doesNotMatch(telegram.requests.at(-1).body.text, /Возможный спам: да/);
    const legacyLead = await store.read((state) =>
      state.leads.find((item) => item.name === "Пётр"),
    );
    assert.ok(legacyLead);
    assert.equal(legacyLead.ownerDeliveryStatus, "sent");
    assert.equal(legacyLead.securityMeta.spamScore, 10);
    assert.equal(legacyLead.securityMeta.spamLevel, "low");
    assert.deepEqual(legacyLead.securityMeta.reasons, ["missing_form_started_at"]);
    assert.equal(legacyLead.securityMeta.formStartedAt, null);

    const fastResult = await intake.handle(
      makePayload({
        name: "Быстрый",
        contact: "@fast_user",
        comment: "Хочу обсудить быстрый проект",
        formStartedAt: new Date(nowMs - 500).toISOString(),
      }),
    );
    assert.equal(fastResult.status, 200);
    assert.match(telegram.requests.at(-1).body.text, /Подозрительно быстрая отправка: да/);
    assert.doesNotMatch(telegram.requests.at(-1).body.text, /Возможный спам: да/);
    const fastLead = await store.read((state) =>
      state.leads.find((item) => item.name === "Быстрый"),
    );
    assert.ok(fastLead);
    assert.equal(fastLead.securityMeta.suspiciouslyFast, true);
    assert.equal(fastLead.securityMeta.formStartedAt, iso(nowMs - 500));
    assert.equal(fastLead.securityMeta.spamScore, 25);
    assert.deepEqual(fastLead.securityMeta.reasons, ["fast_submit"]);

    const invalidTimestampResult = await intake.handle(
      makePayload({
        name: "Анна",
        contact: "@anna_user",
        comment: "Нужен новый сайт для студии",
        formStartedAt: "not-a-date",
      }),
    );
    assert.equal(invalidTimestampResult.status, 200);
    const invalidTimestampLead = await store.read((state) =>
      state.leads.find((item) => item.name === "Анна"),
    );
    assert.ok(invalidTimestampLead);
    assert.equal(invalidTimestampLead.securityMeta.formStartedAt, null);
    assert.equal(invalidTimestampLead.securityMeta.spamScore, 10);
    assert.deepEqual(invalidTimestampLead.securityMeta.reasons, [
      "missing_form_started_at",
    ]);

    telegram.setMode("fail");
    const failedPayload = makePayload({
      name: "Сбой",
      contact: "@fail_user",
      comment: "Проверка доставки заявки",
    });
    const failedResult = await intake.handle(failedPayload);
    assert.equal(failedResult.status, 502);
    assert.equal(failedResult.body.ok, false);
    assert.equal(telegram.requests.length, 6);
    const failedLead = await store.read((state) =>
      state.leads.find((item) => item.ownerDeliveryStatus === "failed"),
    );
    assert.ok(failedLead);
    assert.equal(failedLead.ownerDeliveryErrorCode, "500");
    assert.ok(failedLead.tokenHash);

    telegram.setMode("ok");
    const retryResult = await intake.handle(failedPayload);
    assert.equal(retryResult.status, 200);
    assert.equal(retryResult.body.ok, true);
    assert.equal(telegram.requests.length, 7);
    const retriedLead = await store.read((state) =>
      state.leads.find((item) => item.id === failedLead.id),
    );
    assert.equal(retriedLead.ownerDeliveryStatus, "sent");
    assert.equal(retriedLead.ownerDeliveryErrorCode, null);
    assert.equal(
      (await store.read((state) => state.leads.length)),
      6,
    );

    await store.update((state) => {
      const usedLead = state.leads.find((item) => item.id === retriedLead.id);
      usedLead.tokenUsedAt = iso(nowMs);
      usedLead.telegramChatId = 7777;
      usedLead.boundAt = iso(nowMs);
    });
    const usedResult = await intake.handle(failedPayload);
    assert.deepEqual(usedResult, { status: 200, body: { ok: true, telegramStartUrl: null } });
    assert.equal(telegram.requests.length, 7);

    const leadsBeforeSpam = await store.read((state) => state.leads.length);
    const requestsBeforeSpam = telegram.requests.length;
    const captchaBeforeSpam = captchaCalls.length;
    const spamResult = await intake.handle(
      makePayload({
        name: "Мария",
        contact: "+79011888626",
        task: "consult",
        comment:
          "Если не получится дозвониться, напишите мне в макс или ватсап +79011888626",
      }),
    );
    assert.deepEqual(spamResult, { status: 200, body: { ok: true } });
    assert.equal(telegram.requests.length, requestsBeforeSpam);
    assert.equal(captchaCalls.length, captchaBeforeSpam);
    assert.equal(await store.read((state) => state.leads.length), leadsBeforeSpam);
    assert.ok(warns.some((message) => message.includes("spam rejected")));
    assert.ok(!warns.join("\n").includes("79011888626"));
    assert.ok(!warns.join("\n").includes("Мария"));

    const mediumResult = await intake.handle(
      makePayload({
        name: "Олег",
        contact: "+79990000001",
        task: "consult",
        comment: "Мой телефон +79990000001 для связи",
      }),
    );
    assert.equal(mediumResult.status, 200);
    assert.equal(mediumResult.body.ok, true);
    assert.match(telegram.requests.at(-1).body.text, /Возможный спам: да/);
    const mediumLead = await store.read((state) =>
      state.leads.find((item) => item.name === "Олег"),
    );
    assert.ok(mediumLead);
    assert.equal(mediumLead.securityMeta.spamLevel, "medium");
    assert.equal(mediumLead.securityMeta.spamScore, 45);
    assert.deepEqual(mediumLead.securityMeta.reasons, ["phone_in_comment"]);

    const leadsBeforeCaptchaFail = await store.read((state) => state.leads.length);
    const requestsBeforeCaptchaFail = telegram.requests.length;
    captchaMode = "failed";
    const captchaFailResult = await intake.handle(
      makePayload({
        name: "Без капчи",
        contact: "@captcha_fail",
        comment: "Проверка ошибки капчи",
      }),
    );
    assert.equal(captchaFailResult.status, 400);
    assert.equal(captchaFailResult.body.ok, false);
    assert.equal(captchaFailResult.body.code, "captcha_failed");
    assert.equal(telegram.requests.length, requestsBeforeCaptchaFail);
    assert.equal(await store.read((state) => state.leads.length), leadsBeforeCaptchaFail);

    captchaMode = "unavailable";
    const captchaDownResult = await intake.handle(
      makePayload({
        name: "Капча недоступна",
        contact: "@captcha_down",
        comment: "Проверка недоступности капчи",
      }),
    );
    assert.equal(captchaDownResult.status, 200);
    const captchaDownLead = await store.read((state) =>
      state.leads.find((item) => item.name === "Капча недоступна"),
    );
    assert.ok(captchaDownLead);
    assert.equal(captchaDownLead.securityMeta.captchaStatus, "unavailable");
    assert.equal(captchaDownLead.securityMeta.spamScore, 25);
    assert.equal(captchaDownLead.securityMeta.spamLevel, "low");
    assert.ok(captchaDownLead.securityMeta.reasons.includes("captcha_unavailable"));
    assert.doesNotMatch(telegram.requests.at(-1).body.text, /Возможный спам: да/);

    captchaMode = "passed";
    const longName = await intake.handle(
      makePayload({ name: "Д".repeat(101) }),
    );
    assert.equal(longName.status, 400);

    const metadataResult = await intake.handle(
      makePayload({
        name: "Метаданные",
        contact: "@meta_user",
        comment: "Проверка сохранения метаданных",
      }),
      {
        ip: "203.0.113.10",
        userAgent: "TestBrowser/1.0\nsecond line",
        referer: "https://style-logic.ru/",
      },
    );
    assert.equal(metadataResult.status, 200);
    const metadataLead = await store.read((state) =>
      state.leads.find((item) => item.name === "Метаданные"),
    );
    assert.ok(metadataLead);
    assert.equal(
      metadataLead.securityMeta.ipHash,
      hashSpamValue(BOT_TOKEN, "ip", "203.0.113.10"),
    );
    assert.match(metadataLead.securityMeta.ipHash, /^[a-f0-9]{64}$/);
    assert.equal(metadataLead.securityMeta.userAgent, "TestBrowser/1.0 second line");
    assert.equal(metadataLead.securityMeta.referer, "https://style-logic.ru/");
    assert.equal(
      (await fs.readFile(storePath, "utf8")).includes("203.0.113.10"),
      false,
    );

    const logged = [...errors, ...warns].join("\n");
    assert.ok(!logged.includes("Иван"));
    assert.ok(!logged.includes("@ivan"));
    assert.ok(!logged.includes("Нужен сайт"));
    assert.ok(!logged.includes(BOT_TOKEN));
    assert.ok(warns.every((message) => !message.includes("79011888626")));

    console.log("ok: valid lead, token URL, sent status, no raw token in store");
    console.log("ok: duplicate key returns same link without second owner message");
    console.log("ok: concurrent duplicate requests produce one lead/message");
    console.log("ok: honeypot, empty payload, invalid key, legacy payload");
    console.log("ok: fast-submit flag and invalid timestamp");
    console.log("ok: Telegram failure marks failed and retry delivers same lead");
    console.log("ok: used token returns no link and no extra message");
    console.log("ok: high spam silently dropped, medium marked, captcha fail/down handled");
    console.log("ok: input length limits and request metadata hash without raw IP");
    console.log("lead-intake smoke: all checks passed");
  } finally {
    await telegram.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("lead-intake smoke failed:", error);
  process.exitCode = 1;
});
