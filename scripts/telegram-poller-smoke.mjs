import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLeadStore, RETENTION_MS } from "../src/lib/lead-store.ts";
import { createStartToken, hashStartToken } from "../src/lib/lead-token.ts";
import {
  createTelegramPoller,
  TelegramApiError,
} from "../src/lib/telegram-poller.ts";

const T0 = Date.parse("2026-12-15T12:00:00.000Z");
const BOT_TOKEN = "poller-test-token";
const OWNER_CHAT_ID = 9001;
const CLIENT_CHAT_ID = 4242;
const iso = (ms) => new Date(ms).toISOString();

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-poller-smoke-"));
  const storePath = path.join(root, "data", "leads.json");
  const offsetPath = path.join(root, "telegram-offset");
  const logs = [];
  const logger = {
    error: (message) => logs.push(message),
    info: (message) => logs.push(message),
  };
  const store = createLeadStore({
    path: storePath,
    now: () => new Date(T0),
    logger,
  });

  const leadId = randomUUID();
  const token = createStartToken(BOT_TOKEN, leadId);
  await store.update((state) => {
    state.leads.push({
      id: leadId,
      code: "SL-POLLER",
      name: "Тестовая персона",
      contact: "@stage6_test",
      task: "new-site",
      taskLabel: "Создать сайт с нуля",
      comment: "Проверка long polling",
      consent: true,
      createdAt: iso(T0),
      ownerDeliveryStatus: "sent",
      ownerDeliveryErrorCode: null,
      tokenHash: hashStartToken(token),
      tokenExpiresAt: iso(T0 + RETENTION_MS.tokenTtl),
      tokenUsedAt: null,
      telegramChatId: null,
      boundAt: null,
      securityMeta: null,
    });
  });

  const calls = [];
  const getUpdatesBatches = [];
  let deleteWebhookCount = 0;
  let conflictNext = false;
  let nextMessageId = 1000;

  async function fetchImpl(url, init) {
    const method = String(url).split("/").pop();
    const body = JSON.parse(init.body);
    calls.push({ method, body });

    if (method === "deleteWebhook") {
      deleteWebhookCount += 1;
      return jsonResponse({ ok: true, result: true });
    }

    if (method === "getUpdates") {
      if (conflictNext) {
        conflictNext = false;
        return jsonResponse(
          {
            ok: false,
            error_code: 409,
            description:
              "Conflict: can't use getUpdates method while webhook is active",
          },
          409,
        );
      }
      const batch = getUpdatesBatches.shift() ?? [];
      return jsonResponse({ ok: true, result: batch });
    }

    if (method === "sendMessage" || method === "copyMessage") {
      nextMessageId += 1;
      return jsonResponse({
        ok: true,
        result: { message_id: nextMessageId },
      });
    }

    return jsonResponse({ ok: true, result: true });
  }

  function createPoller() {
    return createTelegramPoller({
      botToken: BOT_TOKEN,
      ownerChatId: OWNER_CHAT_ID,
      store,
      offsetPath,
      telegramApiBase: "http://telegram.test",
      fetchImpl,
      logger,
      now: () => new Date(T0),
      longPollSeconds: 0,
    });
  }

  function startUpdate() {
    return {
      update_id: 1000,
      message: {
        message_id: 1,
        from: { id: CLIENT_CHAT_ID, is_bot: false, first_name: "Тест" },
        chat: { id: CLIENT_CHAT_ID, type: "private" },
        date: Math.floor(T0 / 1000),
        text: `/start ${token}`,
        entities: [{ type: "bot_command", offset: 0, length: 6 }],
      },
    };
  }

  function sendMessages() {
    return calls.filter((call) => call.method === "sendMessage");
  }

  function getUpdatesCalls() {
    return calls.filter((call) => call.method === "getUpdates");
  }

  await fs.writeFile(offsetPath, "1000\n", { mode: 0o600 });
  getUpdatesBatches.push([startUpdate()]);
  const poller = createPoller();

  const processed = await poller.pollOnce();
  assert.equal(processed, 1);
  assert.equal(deleteWebhookCount, 1);
  assert.equal(getUpdatesCalls()[0].body.offset, 1000);
  assert.equal(getUpdatesCalls()[0].body.timeout, 0);
  assert.deepEqual(getUpdatesCalls()[0].body.allowed_updates, [
    "message",
    "callback_query",
  ]);
  assert.equal((await fs.readFile(offsetPath, "utf8")).trim(), "1001");

  const boundLead = await store.read((state) =>
    state.leads.find((lead) => lead.id === leadId),
  );
  assert.ok(boundLead);
  assert.equal(boundLead.telegramChatId, CLIENT_CHAT_ID);
  assert.equal(boundLead.tokenUsedAt, iso(T0));
  assert.equal(boundLead.boundAt, iso(T0));

  const messages = sendMessages();
  assert.equal(messages.length, 2);
  assert.equal(messages[0].body.chat_id, CLIENT_CHAT_ID);
  assert.match(messages[0].body.text, /Тестовая персона/);
  assert.match(messages[0].body.text, /Создать сайт с нуля/);
  assert.equal(messages[1].body.chat_id, OWNER_CHAT_ID);
  assert.ok(
    messages.every((message) => !String(message.body.text).includes(token)),
  );
  console.log("ok: deleteWebhook, offset, binding and greeting");

  await fs.writeFile(offsetPath, "1000\n", { mode: 0o600 });
  getUpdatesBatches.push([startUpdate()]);
  const restarted = createPoller();
  const messagesBeforeDuplicate = sendMessages().length;
  const duplicateProcessed = await restarted.pollOnce();
  assert.equal(duplicateProcessed, 1);
  assert.equal(sendMessages().length, messagesBeforeDuplicate);
  assert.equal((await fs.readFile(offsetPath, "utf8")).trim(), "1001");
  assert.equal(deleteWebhookCount, 2);
  console.log("ok: duplicate update does not repeat the greeting");

  getUpdatesBatches.push([{ update_id: 1005 }]);
  const invalidProcessed = await restarted.pollOnce();
  assert.equal(invalidProcessed, 1);
  assert.equal((await fs.readFile(offsetPath, "utf8")).trim(), "1006");
  console.log("ok: empty update is confirmed and skipped");

  conflictNext = true;
  await assert.rejects(
    () => restarted.pollOnce(),
    (error) => error instanceof TelegramApiError && error.code === 409,
  );
  assert.ok(
    logs.every((line) => !line.includes(token) && !line.includes("Тестовая персона")),
  );
  console.log("ok: conflict is surfaced, logs contain no texts or tokens");

  await fs.rm(root, { recursive: true, force: true });
}

await main();
