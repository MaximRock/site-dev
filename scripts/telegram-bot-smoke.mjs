import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  hashSpamValue,
  normalizeCommentPattern,
  normalizeContact,
} from "../src/lib/lead-anti-spam.ts";
import {
  createLeadStore,
  RETENTION_MS,
} from "../src/lib/lead-store.ts";
import {
  createStartToken,
  hashStartToken,
} from "../src/lib/lead-token.ts";
import {
  createTelegramApi,
  resolveTelegramApiBase,
} from "../src/lib/telegram-api.ts";
import {
  CLIENT_COMMANDS,
  configureBotCommands,
  OWNER_COMMANDS,
  startCleanupTimer,
  TELEGRAM_CLEANUP_INTERVAL_MS,
} from "../src/lib/telegram-bot.ts";
import {
  createTelegramWebhook,
  TELEGRAM_WEBHOOK_SECRET_HEADER,
} from "../src/lib/telegram-webhook.ts";

const T0 = Date.parse("2026-12-15T12:00:00.000Z");
const BOT_TOKEN = "webhook-test-token";
const OWNER_CHAT_ID = 9001;
const WEBHOOK_SECRET = "webhook-secret-value";
const FORM_URL = "https://style-logic.ru/#selection";
const MINUTE = 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

function makeLeadCode(index) {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let value = index;
  let suffix = "";
  for (let position = 0; position < 6; position += 1) {
    suffix = `${alphabet[value % alphabet.length]}${suffix}`;
    value = Math.floor(value / alphabet.length);
  }
  return `SL-${suffix}`;
}

function createTelegramStub() {
  const requests = [];
  const failures = new Map();
  let nextMessageId = 1000;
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
      const method = request.url.split("/").pop() ?? "";
      const entry = {
        url: request.url,
        method,
        body: parsed,
        ok: true,
        resultMessageId: null,
      };
      requests.push(entry);

      const remaining = failures.get(method) ?? 0;
      if (remaining > 0) {
        failures.set(method, remaining - 1);
        entry.ok = false;
        response.statusCode = 500;
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            ok: false,
            error_code: 500,
            description: "stub failure",
          }),
        );
        return;
      }

      if (method === "sendMessage" || method === "copyMessage") {
        nextMessageId += 1;
        entry.resultMessageId = nextMessageId;
        response.statusCode = 200;
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            ok: true,
            result: { message_id: nextMessageId },
          }),
        );
        return;
      }

      response.statusCode = 200;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ ok: true, result: true }));
    });
  });

  return {
    requests,
    failNext(method, count = 1) {
      failures.set(method, (failures.get(method) ?? 0) + count);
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
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-bot-smoke-"));
  const storePath = path.join(root, "data", "leads.json");
  const telegram = createTelegramStub();
  const telegramPort = await telegram.listen();
  const telegramBase = `http://127.0.0.1:${telegramPort}`;
  const logs = [];
  const logger = {
    error: (message) => logs.push(message),
    warn: (message) => logs.push(message),
  };
  let nowMs = T0;
  const store = createLeadStore({
    path: storePath,
    now: () => new Date(nowMs),
    logger,
  });
  const webhook = createTelegramWebhook({
    botToken: BOT_TOKEN,
    ownerChatId: OWNER_CHAT_ID,
    webhookSecret: WEBHOOK_SECRET,
    store,
    telegramApiBase: telegramBase,
    now: () => new Date(nowMs),
    logger,
  });

  let nextUpdateId = 1;
  let nextMessageId = 100;
  let leadSequence = 0;
  let callbackSequence = 0;

  function headers(secret = WEBHOOK_SECRET) {
    const result = { "Content-Type": "application/json" };
    if (secret !== null) {
      result[TELEGRAM_WEBHOOK_SECRET_HEADER] = secret;
    }
    return result;
  }

  async function postUpdate(update, options = {}) {
    const body =
      options.rawBody !== undefined
        ? options.rawBody
        : JSON.stringify(update);
    const response = await webhook.handle(
      new Request("http://127.0.0.1/api/telegram-webhook", {
        method: "POST",
        headers: headers(
          options.secret === undefined ? WEBHOOK_SECRET : options.secret,
        ),
        body,
      }),
    );
    let parsedBody = null;
    try {
      parsedBody = await response.json();
    } catch {
      parsedBody = null;
    }
    return { status: response.status, body: parsedBody };
  }

  function nextUpdate() {
    const id = nextUpdateId;
    nextUpdateId += 1;
    return id;
  }

  function makeMessage(overrides = {}) {
    nextMessageId += 1;
    const chatId = overrides.chatId ?? 1001;
    const userId = overrides.userId ?? chatId;
    const message = {
      message_id: overrides.messageId ?? nextMessageId,
      from: { id: userId, is_bot: overrides.fromIsBot === true },
      chat: { id: chatId, type: overrides.chatType ?? "private" },
      date: Math.floor(nowMs / 1000),
    };
    if (overrides.text !== undefined) message.text = overrides.text;
    if (overrides.photo) {
      message.photo = [{ file_id: overrides.photo, width: 100, height: 100 }];
    }
    if (overrides.sticker) {
      message.sticker = { file_id: overrides.sticker };
    }
    if (overrides.mediaGroupId) {
      message.media_group_id = overrides.mediaGroupId;
    }
    if (overrides.replyToMessageId !== undefined) {
      message.reply_to_message = {
        message_id: overrides.replyToMessageId,
        chat: { id: chatId, type: overrides.chatType ?? "private" },
      };
    }
    if (overrides.extra) {
      Object.assign(message, overrides.extra);
    }
    return message;
  }

  function messageUpdate(overrides, updateId = nextUpdate()) {
    const message =
      overrides && typeof overrides.message_id === "number"
        ? overrides
        : makeMessage(overrides);
    return { update_id: updateId, message };
  }

  function callbackUpdate(overrides = {}) {
    const callbackId = overrides.callbackId ?? `cb-${++callbackSequence}`;
    return {
      update_id: overrides.updateId ?? nextUpdate(),
      callback_query: {
        id: callbackId,
        from: {
          id: overrides.fromId ?? OWNER_CHAT_ID,
          is_bot: overrides.fromIsBot === true,
        },
        message: {
          message_id: overrides.messageId ?? 1,
          chat: {
            id: overrides.chatId ?? OWNER_CHAT_ID,
            type: overrides.chatType ?? "private",
          },
          ...(typeof overrides.messageText === "string"
            ? { text: overrides.messageText }
            : {}),
        },
        data: overrides.data ?? "",
      },
    };
  }

  async function addLead(overrides = {}) {
    leadSequence += 1;
    const id = overrides.id ?? randomUUID();
    const token = createStartToken(BOT_TOKEN, id);
    const lead = {
      id,
      code: overrides.code ?? makeLeadCode(leadSequence),
      name: overrides.name ?? `Клиент ${leadSequence}`,
      contact: overrides.contact ?? "@client",
      task: "new-site",
      taskLabel: overrides.taskLabel ?? "Создать сайт с нуля",
      comment: overrides.comment ?? "Комментарий",
      consent: true,
      createdAt: overrides.createdAt ?? iso(nowMs),
      ownerDeliveryStatus: overrides.ownerDeliveryStatus ?? "sent",
      ownerDeliveryErrorCode: null,
      tokenHash: overrides.tokenHash ?? hashStartToken(token),
      tokenExpiresAt:
        overrides.tokenExpiresAt ?? iso(nowMs + RETENTION_MS.tokenTtl),
      tokenUsedAt: overrides.tokenUsedAt ?? null,
      telegramChatId: overrides.telegramChatId ?? null,
      boundAt: overrides.boundAt ?? null,
      securityMeta: null,
    };
    await store.update((state) => {
      state.leads.push(lead);
      state.idempotency.push({
        key: `idem-${id}`,
        leadId: id,
        createdAt: iso(nowMs),
        expiresAt: iso(nowMs + RETENTION_MS.idempotency),
      });
    });
    return { lead, token };
  }

  async function getState() {
    return store.read((state) => structuredClone(state));
  }

  function sendMessagesTo(chatId) {
    return telegram.requests.filter(
      (request) =>
        request.method === "sendMessage" &&
        request.body &&
        request.body.chat_id === chatId,
    );
  }

  function copyMessagesTo(chatId) {
    return telegram.requests.filter(
      (request) =>
        request.method === "copyMessage" &&
        request.body &&
        request.body.chat_id === chatId,
    );
  }

  function callbackAnswers(callbackId) {
    return telegram.requests.filter(
      (request) =>
        request.method === "answerCallbackQuery" &&
        request.body &&
        request.body.callback_query_id === callbackId,
    );
  }

  function lastRequest() {
    return telegram.requests.at(-1);
  }

  try {
    // Auth, malformed request, ignored update types.
    const ignoredUpdate = messageUpdate(
      makeMessage({ chatId: 111, text: "ignored" }),
    );
    const missingSecret = await postUpdate(ignoredUpdate, { secret: null });
    assert.equal(missingSecret.status, 401);
    assert.deepEqual(missingSecret.body, { ok: false });
    assert.equal(telegram.requests.length, 0);

    const wrongSecret = await postUpdate(ignoredUpdate, { secret: "wrong" });
    assert.equal(wrongSecret.status, 401);
    assert.equal(telegram.requests.length, 0);

    const emptySecretWebhook = createTelegramWebhook({
      botToken: BOT_TOKEN,
      ownerChatId: OWNER_CHAT_ID,
      webhookSecret: "",
      store,
      telegramApiBase: telegramBase,
      now: () => new Date(nowMs),
      logger,
    });
    const emptySecretResponse = await emptySecretWebhook.handle(
      new Request("http://127.0.0.1/api/telegram-webhook", {
        method: "POST",
        headers: headers(WEBHOOK_SECRET),
        body: JSON.stringify(ignoredUpdate),
      }),
    );
    assert.equal(emptySecretResponse.status, 503);
    assert.equal(telegram.requests.length, 0);

    const malformedJson = await postUpdate(null, { rawBody: "{bad json" });
    assert.equal(malformedJson.status, 400);
    assert.equal(telegram.requests.length, 0);

    const invalidUpdate = await postUpdate({ message: {} });
    assert.equal(invalidUpdate.status, 400);
    assert.equal(telegram.requests.length, 0);

    const channelUpdate = await postUpdate({
      update_id: nextUpdate(),
      channel_post: makeMessage({
        chatId: -100123,
        chatType: "channel",
        text: "channel post",
      }),
    });
    assert.equal(channelUpdate.status, 200);
    assert.equal(telegram.requests.length, 0);

    const groupUpdate = await postUpdate(
      messageUpdate(
        makeMessage({ chatId: -200123, chatType: "group", text: "group text" }),
      ),
    );
    assert.equal(groupUpdate.status, 200);
    assert.equal(telegram.requests.length, 0);

    const editedUpdate = await postUpdate({
      update_id: nextUpdate(),
      edited_message: makeMessage({ chatId: 222, text: "edited" }),
    });
    assert.equal(editedUpdate.status, 200);
    assert.equal(telegram.requests.length, 0);

    const serviceUpdate = await postUpdate(
      messageUpdate(
        makeMessage({
          chatId: 223,
          extra: { new_chat_members: [{ id: 223, is_bot: false }] },
        }),
      ),
    );
    assert.equal(serviceUpdate.status, 200);
    assert.equal(telegram.requests.length, 0);

    const stateAfterIgnored = await getState();
    assert.ok(stateAfterIgnored.processedUpdates.length >= 1);

    // Binding by token, idempotent repeat, foreign/unsent/expired token rejection.
    const leadA = await addLead({
      name: "Иван Уникальный",
      contact: "@ivan_unique",
      comment: "Уникальный комментарий",
      taskLabel: "Создать сайт с нуля",
    });

    let requestStart = telegram.requests.length;
    const bindUpdate = messageUpdate(
      makeMessage({ chatId: 1001, text: `/start ${leadA.token}` }),
    );
    const bindResult = await postUpdate(bindUpdate);
    assert.equal(bindResult.status, 200);
    assert.deepEqual(bindResult.body, { ok: true });
    const bindRequests = telegram.requests.slice(requestStart);
    assert.equal(bindRequests.length, 2);
    assert.equal(bindRequests[0].method, "sendMessage");
    assert.equal(bindRequests[0].body.chat_id, 1001);
    assert.match(
      bindRequests[0].body.text,
      /^Здравствуйте, Иван Уникальный! Это студия „Style \| Logic“\./,
    );
    assert.match(
      bindRequests[0].body.text,
      /получили вашу заявку по задаче „Создать сайт с нуля“/,
    );
    assert.equal("parse_mode" in bindRequests[0].body, false);
    assert.equal(bindRequests[1].method, "sendMessage");
    assert.equal(bindRequests[1].body.chat_id, OWNER_CHAT_ID);
    assert.match(
      bindRequests[1].body.text,
      new RegExp(`Клиент перешёл в бот: ${leadA.lead.code} · Иван Уникальный`),
    );
    assert.equal("parse_mode" in bindRequests[1].body, false);

    let state = await getState();
    let boundLead = state.leads.find((item) => item.id === leadA.lead.id);
    assert.equal(boundLead.telegramChatId, 1001);
    assert.equal(boundLead.tokenUsedAt, iso(nowMs));
    assert.equal(boundLead.boundAt, iso(nowMs));
    const boundAtOriginal = boundLead.boundAt;

    requestStart = telegram.requests.length;
    const repeatBind = await postUpdate(
      messageUpdate({ chatId: 1001, text: `/start ${leadA.token}` }),
    );
    assert.equal(repeatBind.status, 200);
    const repeatRequests = telegram.requests.slice(requestStart);
    assert.equal(repeatRequests.length, 1);
    assert.equal(repeatRequests[0].body.chat_id, 1001);
    assert.match(repeatRequests[0].body.text, /Диалог уже активен/);
    assert.doesNotMatch(repeatRequests[0].body.text, /Здравствуйте/);
    state = await getState();
    boundLead = state.leads.find((item) => item.id === leadA.lead.id);
    assert.equal(boundLead.boundAt, boundAtOriginal);
    assert.equal(
      sendMessagesTo(OWNER_CHAT_ID).filter((request) =>
        request.body.text.includes("Клиент перешёл в бот"),
      ).length,
      1,
    );

    requestStart = telegram.requests.length;
    const foreignToken = await postUpdate(
      messageUpdate({ chatId: 1002, text: `/start ${leadA.token}` }),
    );
    assert.equal(foreignToken.status, 200);
    const foreignRequests = telegram.requests.slice(requestStart);
    assert.equal(foreignRequests.length, 1);
    assert.equal(foreignRequests[0].body.chat_id, 1002);
    assert.match(foreignRequests[0].body.text, new RegExp(FORM_URL));
    assert.doesNotMatch(foreignRequests[0].body.text, /Иван Уникальный/);
    assert.doesNotMatch(
      foreignRequests[0].body.text,
      /Создать сайт с нуля/,
    );
    assert.doesNotMatch(foreignRequests[0].body.text, new RegExp(leadA.token));
    state = await getState();
    assert.equal(
      state.leads.find((item) => item.id === leadA.lead.id).telegramChatId,
      1001,
    );

    const pendingLead = await addLead({
      name: "Ожидающий",
      ownerDeliveryStatus: "pending",
    });
    const failedLead = await addLead({
      name: "Сбойный",
      ownerDeliveryStatus: "failed",
    });
    for (const [leadEntry, chatId] of [
      [pendingLead, 1003],
      [failedLead, 1004],
    ]) {
      requestStart = telegram.requests.length;
      const rejection = await postUpdate(
        messageUpdate({
          chatId,
          userId: chatId,
          text: `/start ${leadEntry.token}`,
        }),
      );
      assert.equal(rejection.status, 200);
      const rejectionRequests = telegram.requests.slice(requestStart);
      assert.equal(rejectionRequests.length, 1);
      assert.match(rejectionRequests[0].body.text, /использована или истекла/);
      const updated = await getState();
      const record = updated.leads.find((item) => item.id === leadEntry.lead.id);
      assert.equal(record.telegramChatId, null);
      assert.equal(record.tokenUsedAt, null);
    }

    const expiredLead = await addLead({
      name: "Просроченный",
      tokenExpiresAt: iso(nowMs + MINUTE),
    });
    nowMs += 2 * MINUTE;
    requestStart = telegram.requests.length;
    const expiredAttempt = await postUpdate(
      messageUpdate({ chatId: 1005, text: `/start ${expiredLead.token}` }),
    );
    assert.equal(expiredAttempt.status, 200);
    const expiredRequests = telegram.requests.slice(requestStart);
    assert.equal(expiredRequests.length, 1);
    assert.match(expiredRequests[0].body.text, /использована или истекла/);
    state = await getState();
    assert.equal(
      state.leads.find((item) => item.id === expiredLead.lead.id).telegramChatId,
      null,
    );

    requestStart = telegram.requests.length;
    const malformedToken = await postUpdate(
      messageUpdate({ chatId: 1006, text: "/start short-token" }),
    );
    assert.equal(malformedToken.status, 200);
    const malformedRequests = telegram.requests.slice(requestStart);
    assert.equal(malformedRequests.length, 1);
    assert.match(malformedRequests[0].body.text, /использована или истекла/);

    requestStart = telegram.requests.length;
    const unknownToken = await postUpdate(
      messageUpdate({ chatId: 1007, text: `/start ${"A".repeat(43)}` }),
    );
    assert.equal(unknownToken.status, 200);
    const unknownRequests = telegram.requests.slice(requestStart);
    assert.equal(unknownRequests.length, 1);
    assert.match(unknownRequests[0].body.text, /использована или истекла/);

    // Generic /start creates orphan; orphan text is forwarded without being stored.
    requestStart = telegram.requests.length;
    const orphanStart = await postUpdate(
      messageUpdate({ chatId: 3001, text: "/start" }),
    );
    assert.equal(orphanStart.status, 200);
    const orphanStartRequests = telegram.requests.slice(requestStart);
    assert.equal(orphanStartRequests.length, 1);
    assert.equal(orphanStartRequests[0].body.chat_id, 3001);
    assert.match(orphanStartRequests[0].body.text, new RegExp(FORM_URL));
    state = await getState();
    let orphan = state.orphans.find((item) => item.chatId === 3001);
    assert.ok(orphan);
    assert.equal(
      orphan.expiresAt,
      iso(nowMs + RETENTION_MS.orphan),
    );

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: 3001,
        messageId: 3002,
        text: "Нужен сайт для студии",
      }),
    );
    const orphanForwardRequests = telegram.requests.slice(requestStart);
    assert.equal(orphanForwardRequests.length, 1);
    assert.equal(orphanForwardRequests[0].method, "sendMessage");
    assert.equal(orphanForwardRequests[0].body.chat_id, OWNER_CHAT_ID);
    assert.match(
      orphanForwardRequests[0].body.text,
      /^Диалог без заявки с сайта\n\nНужен сайт для студии$/,
    );
    const orphanRouteMsgId = orphanForwardRequests[0].resultMessageId;
    assert.ok(orphanRouteMsgId);
    state = await getState();
    const orphanRoute = state.routes.find(
      (route) =>
        route.ownerMessageId === orphanRouteMsgId &&
        route.clientChatId === 3001,
    );
    assert.ok(orphanRoute);
    assert.equal(orphanRoute.leadId, null);
    assert.equal(orphanRoute.kind, "client_text");

    // Bound client text, duplicate update_id, photo copy, unsupported sticker.
    requestStart = telegram.requests.length;
    const textUpdate = messageUpdate({
      chatId: 1001,
      messageId: 303,
      text: "Хочу обсудить проект",
    });
    const textResult = await postUpdate(textUpdate);
    assert.equal(textResult.status, 200);
    let forwarded = telegram.requests.slice(requestStart);
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].body.chat_id, OWNER_CHAT_ID);
    assert.match(
      forwarded[0].body.text,
      new RegExp(
        `^Заявка ${leadA.lead.code} · Иван Уникальный · Создать сайт с нуля\\n\\nХочу обсудить проект$`,
      ),
    );
    assert.doesNotMatch(forwarded[0].body.text, /@ivan_unique/);
    assert.doesNotMatch(forwarded[0].body.text, /Уникальный комментарий/);
    const routeTextAId = forwarded[0].resultMessageId;
    const routesBeforeDuplicate = (await getState()).routes.length;

    requestStart = telegram.requests.length;
    const duplicateText = await postUpdate(textUpdate);
    assert.equal(duplicateText.status, 200);
    assert.equal(telegram.requests.length, requestStart);
    assert.equal((await getState()).routes.length, routesBeforeDuplicate);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: 1001,
        messageId: 4001,
        photo: "photo-file-id",
        extra: { caption: "подпись к фото" },
      }),
    );
    forwarded = telegram.requests.slice(requestStart);
    assert.equal(forwarded.length, 2);
    assert.equal(forwarded[0].method, "sendMessage");
    assert.equal(forwarded[0].body.chat_id, OWNER_CHAT_ID);
    assert.match(forwarded[0].body.text, /Медиа от клиента/);
    assert.equal(forwarded[1].method, "copyMessage");
    assert.equal(forwarded[1].body.chat_id, OWNER_CHAT_ID);
    assert.equal(forwarded[1].body.from_chat_id, 1001);
    assert.equal(forwarded[1].body.message_id, 4001);
    assert.equal("parse_mode" in forwarded[0].body, false);
    state = await getState();
    const photoHeaderRoute = state.routes.find(
      (route) => route.ownerMessageId === forwarded[0].resultMessageId,
    );
    const photoCopyRoute = state.routes.find(
      (route) => route.ownerMessageId === forwarded[1].resultMessageId,
    );
    assert.equal(photoHeaderRoute.kind, "client_media_header");
    assert.equal(photoHeaderRoute.leadId, leadA.lead.id);
    assert.equal(photoCopyRoute.kind, "client_media");
    assert.equal(photoCopyRoute.leadId, leadA.lead.id);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: 1001,
        messageId: 4002,
        sticker: "sticker-file-id",
      }),
    );
    const stickerRequests = telegram.requests.slice(requestStart);
    assert.equal(stickerRequests.length, 2);
    assert.equal(stickerRequests[0].body.chat_id, 1001);
    assert.match(stickerRequests[0].body.text, /не поддерживается/);
    assert.equal(stickerRequests[1].body.chat_id, OWNER_CHAT_ID);
    assert.match(stickerRequests[1].body.text, /неподдерживаемый тип/);
    state = await getState();
    assert.ok(
      state.routes.some(
        (route) =>
          route.ownerMessageId === stickerRequests[1].resultMessageId &&
          route.kind === "client_notice",
      ),
    );
    assert.equal(
      copyMessagesTo(OWNER_CHAT_ID).some(
        (request) => request.body.message_id === 4002,
      ),
      false,
    );

    // Telegram send failure still returns 200 and logs only the code.
    telegram.failNext("sendMessage", 1);
    requestStart = telegram.requests.length;
    const apiFailureUpdate = messageUpdate({
      chatId: 1001,
      messageId: 4010,
      text: "Сообщение при сбое API",
    });
    const apiFailureResult = await postUpdate(apiFailureUpdate);
    assert.equal(apiFailureResult.status, 200);
    assert.deepEqual(apiFailureResult.body, { ok: true });
    const failedSend = telegram.requests.slice(requestStart);
    assert.equal(failedSend.length, 1);
    assert.equal(failedSend[0].ok, false);
    assert.ok(
      logs.some((line) => line.includes("sendMessage failed: 500")),
    );
    assert.equal(
      logs.some((line) => line.includes("Сообщение при сбое API")),
      false,
    );

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: 1001,
        messageId: 4011,
        text: "Сообщение после сбоя",
      }),
    );
    assert.equal(telegram.requests.slice(requestStart).length, 1);

    // Bound chat rate limit: 10 updates per minute, one notice per 10 minutes.
    const leadE = await addLead({
      name: "Лимит Чата",
      telegramChatId: 4001,
      boundAt: iso(nowMs),
      tokenUsedAt: iso(nowMs),
    });
    requestStart = telegram.requests.length;
    for (let index = 0; index < 10; index += 1) {
      await postUpdate(
        messageUpdate({
          chatId: 4001,
          messageId: 4100 + index,
          text: `Сообщение ${index}`,
        }),
      );
    }
    assert.equal(telegram.requests.slice(requestStart).length, 10);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({ chatId: 4001, messageId: 4111, text: "Одиннадцатое" }),
    );
    let limitedRequests = telegram.requests.slice(requestStart);
    assert.equal(limitedRequests.length, 1);
    assert.equal(limitedRequests[0].body.chat_id, 4001);
    assert.match(limitedRequests[0].body.text, /Слишком много сообщений/);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({ chatId: 4001, messageId: 4112, text: "Двенадцатое" }),
    );
    assert.equal(telegram.requests.length, requestStart);

    state = await getState();
    assert.equal(
      state.routes.filter((route) => route.leadId === leadE.lead.id).length,
      10,
    );
    nowMs += MINUTE + 1000;
    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({ chatId: 4001, messageId: 4113, text: "После минуты" }),
    );
    assert.equal(telegram.requests.slice(requestStart).length, 1);
    assert.equal(
      telegram.requests.at(-1).body.chat_id,
      OWNER_CHAT_ID,
    );

    // Orphan daily limit: 10 forwarded messages per 24h; notice is rate limited.
    await postUpdate(
      messageUpdate({ chatId: 5001, messageId: 5000, text: "/start" }),
    );
    requestStart = telegram.requests.length;
    for (let index = 0; index < 10; index += 1) {
      nowMs += MINUTE + 1000;
      await postUpdate(
        messageUpdate({
          chatId: 5001,
          messageId: 5001 + index,
          text: `Орфан ${index}`,
        }),
      );
    }
    const orphanForwards = telegram.requests
      .slice(requestStart)
      .filter((request) => request.body.chat_id === OWNER_CHAT_ID);
    assert.equal(orphanForwards.length, 10);

    requestStart = telegram.requests.length;
    nowMs += MINUTE + 1000;
    await postUpdate(
      messageUpdate({ chatId: 5001, messageId: 5020, text: "Орфан 10" }),
    );
    let orphanLimitRequests = telegram.requests.slice(requestStart);
    assert.equal(orphanLimitRequests.length, 1);
    assert.equal(orphanLimitRequests[0].body.chat_id, 5001);
    assert.match(orphanLimitRequests[0].body.text, new RegExp(FORM_URL));

    requestStart = telegram.requests.length;
    nowMs += MINUTE + 1000;
    await postUpdate(
      messageUpdate({ chatId: 5001, messageId: 5021, text: "Орфан 11" }),
    );
    assert.equal(telegram.requests.length, requestStart);
    state = await getState();
    assert.equal(
      state.routes.filter(
        (route) => route.leadId === null && route.clientChatId === 5001,
      ).length,
      10,
    );

    // Owner reply creates draft; confirm delivers once; repeats are idempotent.
    requestStart = telegram.requests.length;
    const ownerReplyMsgId = 8001;
    const draftReplyUpdate = messageUpdate({
      chatId: OWNER_CHAT_ID,
      userId: OWNER_CHAT_ID,
      messageId: ownerReplyMsgId,
      replyToMessageId: routeTextAId,
      text: "Ответ клиенту: начнём завтра",
    });
    await postUpdate(draftReplyUpdate);
    const draftCardRequests = telegram.requests.slice(requestStart);
    assert.equal(draftCardRequests.length, 1);
    assert.equal(draftCardRequests[0].method, "sendMessage");
    assert.equal(draftCardRequests[0].body.chat_id, OWNER_CHAT_ID);
    assert.ok(draftCardRequests[0].body.reply_markup);
    const draftButtons = draftCardRequests[0].body.reply_markup.inline_keyboard[0];
    assert.equal(draftButtons.length, 2);
    assert.equal(draftButtons[0].text, "Отправить");
    assert.equal(draftButtons[1].text, "Отменить");
    const draftId = draftButtons[0].callback_data.slice("draft:send:".length);
    assert.equal(draftButtons[1].callback_data, `draft:cancel:${draftId}`);
    const draftCardId = draftCardRequests[0].resultMessageId;
    assert.equal(copyMessagesTo(1001).length, 0);
    state = await getState();
    let draft = state.drafts.find((item) => item.id === draftId);
    assert.ok(draft);
    assert.equal(draft.state, "pending");
    assert.equal(draft.leadId, leadA.lead.id);
    assert.equal(draft.clientChatId, 1001);
    assert.equal(draft.ownerChatId, OWNER_CHAT_ID);
    assert.equal(draft.ownerSourceMessageId, ownerReplyMsgId);
    assert.equal(draft.cardMessageId, draftCardId);
    assert.equal(draft.errorCode, null);
    assert.equal("text" in draft, false);

    requestStart = telegram.requests.length;
    const foreignCallback = await postUpdate(
      callbackUpdate({
        callbackId: "cb-foreign",
        fromId: 1001,
        chatId: 1001,
        messageId: draftCardId,
        data: `draft:send:${draftId}`,
      }),
    );
    assert.equal(foreignCallback.status, 200);
    assert.equal(telegram.requests.length, requestStart);
    assert.equal((await getState()).drafts.find((item) => item.id === draftId).state, "pending");

    requestStart = telegram.requests.length;
    const confirmCallback = callbackUpdate({
      callbackId: "cb-confirm-1",
      messageId: draftCardId,
      data: `draft:send:${draftId}`,
    });
    const confirmResult = await postUpdate(confirmCallback);
    assert.equal(confirmResult.status, 200);
    const confirmRequests = telegram.requests.slice(requestStart);
    assert.equal(confirmRequests.length, 3);
    assert.equal(confirmRequests[0].method, "copyMessage");
    assert.equal(confirmRequests[0].body.chat_id, 1001);
    assert.equal(confirmRequests[0].body.from_chat_id, OWNER_CHAT_ID);
    assert.equal(confirmRequests[0].body.message_id, ownerReplyMsgId);
    assert.equal(confirmRequests[1].method, "editMessageText");
    assert.equal(confirmRequests[1].body.chat_id, OWNER_CHAT_ID);
    assert.equal(confirmRequests[1].body.message_id, draftCardId);
    assert.equal(confirmRequests[1].body.text, "Отправлено");
    assert.deepEqual(confirmRequests[1].body.reply_markup, {
      inline_keyboard: [],
    });
    assert.equal(confirmRequests[2].method, "answerCallbackQuery");
    assert.equal(confirmRequests[2].body.callback_query_id, "cb-confirm-1");
    assert.equal(confirmRequests[2].body.text, "Отправлено");
    state = await getState();
    draft = state.drafts.find((item) => item.id === draftId);
    assert.equal(draft.state, "sent");
    assert.equal(draft.errorCode, null);
    assert.ok(draft.decidedAt);

    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-confirm-2",
        messageId: draftCardId,
        data: `draft:send:${draftId}`,
      }),
    );
    const repeatConfirmRequests = telegram.requests.slice(requestStart);
    assert.equal(repeatConfirmRequests.length, 1);
    assert.equal(repeatConfirmRequests[0].method, "answerCallbackQuery");
    assert.equal(repeatConfirmRequests[0].body.text, "Уже отправлено");

    requestStart = telegram.requests.length;
    await postUpdate(confirmCallback);
    const duplicateCallbackRequests = telegram.requests.slice(requestStart);
    assert.equal(duplicateCallbackRequests.length, 1);
    assert.equal(duplicateCallbackRequests[0].method, "answerCallbackQuery");
    assert.equal(
      duplicateCallbackRequests[0].body.callback_query_id,
      "cb-confirm-1",
    );
    assert.equal(
      copyMessagesTo(1001).filter(
        (request) => request.body.message_id === ownerReplyMsgId,
      ).length,
      1,
    );

    // Cancel draft; repeat cancel; confirm cancelled draft does not deliver.
    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8002,
        replyToMessageId: routeTextAId,
        text: "Отменить этот ответ",
      }),
    );
    const cancelCard = lastRequest();
    const cancelButtons = cancelCard.body.reply_markup.inline_keyboard[0];
    const draftToCancelId = cancelButtons[0].callback_data.slice(
      "draft:send:".length,
    );
    const cancelCardId = cancelCard.resultMessageId;
    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-cancel-1",
        messageId: cancelCardId,
        data: `draft:cancel:${draftToCancelId}`,
      }),
    );
    const cancelRequests = telegram.requests.slice(requestStart);
    assert.equal(cancelRequests.length, 2);
    assert.equal(cancelRequests[0].method, "editMessageText");
    assert.equal(cancelRequests[0].body.text, "Отменено");
    assert.equal(cancelRequests[1].method, "answerCallbackQuery");
    assert.equal(cancelRequests[1].body.text, "Отменено");
    assert.equal((await getState()).drafts.find((item) => item.id === draftToCancelId).state, "cancelled");

    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-cancel-2",
        messageId: cancelCardId,
        data: `draft:cancel:${draftToCancelId}`,
      }),
    );
    let repeatCancelRequests = telegram.requests.slice(requestStart);
    assert.equal(repeatCancelRequests.length, 1);
    assert.equal(repeatCancelRequests[0].body.text, "Черновик уже отменён");

    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-send-cancelled",
        messageId: cancelCardId,
        data: `draft:send:${draftToCancelId}`,
      }),
    );
    repeatCancelRequests = telegram.requests.slice(requestStart);
    assert.equal(repeatCancelRequests.length, 1);
    assert.equal(repeatCancelRequests[0].method, "answerCallbackQuery");
    assert.equal(
      copyMessagesTo(1001).some(
        (request) => request.body.message_id === 8002,
      ),
      false,
    );

    // Delivery failure marks draft failed and allows a fresh reply.
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8003,
        replyToMessageId: routeTextAId,
        text: "Ответ с ошибкой доставки",
      }),
    );
    const failedCard = lastRequest();
    const failedDraftId = failedCard.body.reply_markup.inline_keyboard[0][0].callback_data.slice(
      "draft:send:".length,
    );
    const failedCardId = failedCard.resultMessageId;
    telegram.failNext("copyMessage", 1);
    requestStart = telegram.requests.length;
    const failedConfirm = await postUpdate(
      callbackUpdate({
        callbackId: "cb-failed-delivery",
        messageId: failedCardId,
        data: `draft:send:${failedDraftId}`,
      }),
    );
    assert.equal(failedConfirm.status, 200);
    const failedConfirmRequests = telegram.requests.slice(requestStart);
    assert.equal(failedConfirmRequests.length, 3);
    assert.equal(failedConfirmRequests[0].method, "copyMessage");
    assert.equal(failedConfirmRequests[0].ok, false);
    assert.equal(failedConfirmRequests[1].method, "editMessageText");
    assert.match(failedConfirmRequests[1].body.text, /Не доставлено: 500/);
    assert.deepEqual(failedConfirmRequests[1].body.reply_markup, {
      inline_keyboard: [],
    });
    assert.equal(failedConfirmRequests[2].method, "answerCallbackQuery");
    assert.match(failedConfirmRequests[2].body.text, /Не доставлено: 500/);
    state = await getState();
    draft = state.drafts.find((item) => item.id === failedDraftId);
    assert.equal(draft.state, "failed");
    assert.equal(draft.errorCode, "500");
    assert.ok(logs.some((line) => line.includes("client delivery failed: 500")));

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8004,
        replyToMessageId: routeTextAId,
        text: "Повтор после ошибки",
      }),
    );
    const retryCard = lastRequest();
    const retryDraftId = retryCard.body.reply_markup.inline_keyboard[0][0].callback_data.slice(
      "draft:send:".length,
    );
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-retry-delivery",
        messageId: retryCard.resultMessageId,
        data: `draft:send:${retryDraftId}`,
      }),
    );
    assert.equal(
      copyMessagesTo(1001).some(
        (request) => request.body.message_id === 8004,
      ),
      true,
    );
    assert.equal((await getState()).drafts.find((item) => item.id === retryDraftId).state, "sent");

    // Reply off-route, plain owner message, album hint.
    const draftsBeforeHint = (await getState()).drafts.length;
    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8005,
        replyToMessageId: 999999,
        text: "Мимо маршрута",
      }),
    );
    let hintRequests = telegram.requests.slice(requestStart);
    assert.equal(hintRequests.length, 1);
    assert.equal(hintRequests[0].method, "sendMessage");
    assert.match(hintRequests[0].body.text, /Ответьте на пересланное сообщение/);
    assert.equal((await getState()).drafts.length, draftsBeforeHint);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8006,
        text: "Просто сообщение без reply",
      }),
    );
    hintRequests = telegram.requests.slice(requestStart);
    assert.equal(hintRequests.length, 1);
    assert.match(hintRequests[0].body.text, /Ответьте на пересланное сообщение/);
    assert.equal((await getState()).drafts.length, draftsBeforeHint);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8007,
        replyToMessageId: routeTextAId,
        photo: "album-photo",
        mediaGroupId: "album-1",
      }),
    );
    hintRequests = telegram.requests.slice(requestStart);
    assert.equal(hintRequests.length, 1);
    assert.match(hintRequests[0].body.text, /Альбомы не поддерживаются/);
    assert.equal((await getState()).drafts.length, draftsBeforeHint);

    // Expired draft callback.
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8008,
        replyToMessageId: routeTextAId,
        text: "Просроченный черновик",
      }),
    );
    const expiredCard = lastRequest();
    const expiredDraftId = expiredCard.body.reply_markup.inline_keyboard[0][0].callback_data.slice(
      "draft:send:".length,
    );
    nowMs += 11 * MINUTE;
    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-expired-draft",
        messageId: expiredCard.resultMessageId,
        data: `draft:send:${expiredDraftId}`,
      }),
    );
    const expiredDraftRequests = telegram.requests.slice(requestStart);
    assert.equal(expiredDraftRequests.length, 1);
    assert.equal(expiredDraftRequests[0].method, "answerCallbackQuery");
    assert.match(expiredDraftRequests[0].body.text, /Черновик истёк/);
    assert.equal(
      (await getState()).drafts.find((item) => item.id === expiredDraftId),
      undefined,
    );

    // Owner group routing: ownerChatId is a supergroup, the owner is a user in it.
    const GROUP_OWNER_CHAT_ID = -100200300;
    const groupWebhook = createTelegramWebhook({
      botToken: BOT_TOKEN,
      ownerChatId: GROUP_OWNER_CHAT_ID,
      ownerUserId: OWNER_CHAT_ID,
      webhookSecret: WEBHOOK_SECRET,
      store,
      telegramApiBase: telegramBase,
      now: () => new Date(nowMs),
      logger,
    });
    async function postGroupUpdate(update) {
      const response = await groupWebhook.handle(
        new Request("http://127.0.0.1/api/telegram-webhook", {
          method: "POST",
          headers: headers(),
          body: JSON.stringify(update),
        }),
      );
      assert.equal(response.status, 200);
    }

    const draftsBeforeGroup = (await getState()).drafts.length;
    requestStart = telegram.requests.length;
    await postGroupUpdate(
      messageUpdate({
        chatId: GROUP_OWNER_CHAT_ID,
        chatType: "supergroup",
        userId: 777001,
        messageId: 8101,
        replyToMessageId: routeTextAId,
        text: "Чужой в группе",
      }),
    );
    assert.equal((await getState()).drafts.length, draftsBeforeGroup);
    assert.equal(
      telegram.requests
        .slice(requestStart)
        .some((request) => request.body?.chat_id === GROUP_OWNER_CHAT_ID),
      false,
    );

    requestStart = telegram.requests.length;
    await postGroupUpdate(
      messageUpdate({
        chatId: GROUP_OWNER_CHAT_ID,
        chatType: "supergroup",
        userId: OWNER_CHAT_ID,
        messageId: 8102,
        replyToMessageId: routeTextAId,
        text: "Групповой ответ клиенту",
      }),
    );
    const groupRequests = telegram.requests.slice(requestStart);
    assert.equal(groupRequests.length, 1);
    assert.equal(groupRequests[0].method, "sendMessage");
    assert.equal(groupRequests[0].body.chat_id, GROUP_OWNER_CHAT_ID);
    const groupCardId =
      groupRequests[0].body.reply_markup.inline_keyboard[0][0].callback_data.slice(
        "draft:send:".length,
      );
    const groupDraft = (await getState()).drafts.find(
      (item) => item.id === groupCardId,
    );
    assert.ok(groupDraft);
    assert.equal(groupDraft.state, "pending");
    assert.equal(groupDraft.ownerChatId, GROUP_OWNER_CHAT_ID);
    assert.equal(groupDraft.cardMessageId, groupRequests[0].resultMessageId);

    requestStart = telegram.requests.length;
    await postGroupUpdate(
      callbackUpdate({
        callbackId: "cb-group-stranger",
        chatId: GROUP_OWNER_CHAT_ID,
        chatType: "supergroup",
        fromId: 777001,
        messageId: groupRequests[0].resultMessageId,
        data: `draft:send:${groupCardId}`,
      }),
    );
    assert.equal(
      (await getState()).drafts.find((item) => item.id === groupCardId).state,
      "pending",
    );
    assert.equal(
      telegram.requests
        .slice(requestStart)
        .some((request) => request.method === "copyMessage"),
      false,
    );

    requestStart = telegram.requests.length;
    await postGroupUpdate(
      callbackUpdate({
        callbackId: "cb-group-owner",
        chatId: GROUP_OWNER_CHAT_ID,
        chatType: "supergroup",
        fromId: OWNER_CHAT_ID,
        messageId: groupRequests[0].resultMessageId,
        data: `draft:send:${groupCardId}`,
      }),
    );
    const groupConfirmRequests = telegram.requests.slice(requestStart);
    assert.ok(
      groupConfirmRequests.some(
        (request) =>
          request.method === "copyMessage" &&
          request.body.chat_id === 1001,
      ),
    );
    assert.equal(
      (await getState()).drafts.find((item) => item.id === groupCardId).state,
      "sent",
    );

    // Client and owner commands.
    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({ chatId: 1001, messageId: 9001, text: "/help" }),
    );
    let commandRequests = telegram.requests.slice(requestStart);
    assert.equal(commandRequests.length, 1);
    assert.equal(commandRequests[0].body.chat_id, 1001);
    assert.match(commandRequests[0].body.text, /Доступны команды \/start и \/help/);
    assert.match(commandRequests[0].body.text, new RegExp(FORM_URL));

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({ chatId: 1001, messageId: 9002, text: "/unknown" }),
    );
    commandRequests = telegram.requests.slice(requestStart);
    assert.equal(commandRequests.length, 1);
    assert.match(commandRequests[0].body.text, /Неизвестная команда/);
    assert.equal(commandRequests[0].body.chat_id, 1001);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: 1001,
        messageId: 9003,
        text: `/forget ${leadA.lead.code}`,
      }),
    );
    commandRequests = telegram.requests.slice(requestStart);
    assert.equal(commandRequests.length, 1);
    assert.match(commandRequests[0].body.text, /Неизвестная команда/);
    assert.ok(
      (await getState()).leads.some((item) => item.id === leadA.lead.id),
    );

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 9100,
        text: "/help",
      }),
    );
    commandRequests = telegram.requests.slice(requestStart);
    assert.equal(commandRequests.length, 1);
    assert.match(commandRequests[0].body.text, /\/forget КОД/);
    assert.match(commandRequests[0].body.text, /Заблокировать/);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 9101,
        text: "/start",
      }),
    );
    commandRequests = telegram.requests.slice(requestStart);
    assert.equal(commandRequests.length, 1);
    assert.match(commandRequests[0].body.text, /Бот активен/);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 9102,
        text: "/forget SL-AAAAAA",
      }),
    );
    commandRequests = telegram.requests.slice(requestStart);
    assert.equal(commandRequests.length, 1);
    assert.match(commandRequests[0].body.text, /Заявка с таким кодом не найдена/);

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 9103,
        text: "/forget",
      }),
    );
    commandRequests = telegram.requests.slice(requestStart);
    assert.equal(commandRequests.length, 1);
    assert.match(commandRequests[0].body.text, /Укажите код заявки/);

    // Forget lead with confirmation removes lead, routes, drafts, idempotency, rate limits.
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8300,
        replyToMessageId: routeTextAId,
        text: "Черновик перед удалением",
      }),
    );
    const preDeleteDraft = lastRequest();
    const preDeleteDraftId = preDeleteDraft.body.reply_markup.inline_keyboard[0][0].callback_data.slice(
      "draft:send:".length,
    );
    assert.ok(
      (await getState()).drafts.some((item) => item.id === preDeleteDraftId),
    );

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8301,
        text: `/forget ${leadA.lead.code}`,
      }),
    );
    let forgetRequests = telegram.requests.slice(requestStart);
    assert.equal(forgetRequests.length, 1);
    assert.match(forgetRequests[0].body.text, new RegExp(leadA.lead.code));
    let forgetButtons = forgetRequests[0].body.reply_markup.inline_keyboard[0];
    assert.equal(forgetButtons[0].callback_data, `forget:confirm:lead:${leadA.lead.id}`);
    assert.equal(forgetButtons[1].callback_data, `forget:cancel:lead:${leadA.lead.id}`);
    const cancelForgetCardId = forgetRequests[0].resultMessageId;

    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-forget-cancel",
        messageId: cancelForgetCardId,
        data: `forget:cancel:lead:${leadA.lead.id}`,
      }),
    );
    const cancelForgetRequests = telegram.requests.slice(requestStart);
    assert.equal(cancelForgetRequests.length, 2);
    assert.equal(cancelForgetRequests[0].body.text, "Удаление отменено.");
    assert.equal(cancelForgetRequests[1].body.text, "Отмена");
    assert.ok(
      (await getState()).leads.some((item) => item.id === leadA.lead.id),
    );

    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8302,
        text: `/forget ${leadA.lead.code}`,
      }),
    );
    const confirmForgetCard = lastRequest();
    const confirmForgetCardId = confirmForgetCard.resultMessageId;
    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-forget-confirm",
        messageId: confirmForgetCardId,
        data: `forget:confirm:lead:${leadA.lead.id}`,
      }),
    );
    forgetRequests = telegram.requests.slice(requestStart);
    assert.equal(forgetRequests.length, 2);
    assert.equal(forgetRequests[0].method, "editMessageText");
    assert.equal(
      forgetRequests[0].body.text,
      `Заявка ${leadA.lead.code} удалена.`,
    );
    assert.deepEqual(forgetRequests[0].body.reply_markup, {
      inline_keyboard: [],
    });
    assert.equal(forgetRequests[1].method, "answerCallbackQuery");
    assert.equal(forgetRequests[1].body.text, "Заявка удалена");
    state = await getState();
    assert.equal(
      state.leads.some((item) => item.id === leadA.lead.id),
      false,
    );
    assert.equal(
      state.routes.some((route) => route.leadId === leadA.lead.id),
      false,
    );
    assert.equal(
      state.drafts.some((item) => item.id === preDeleteDraftId),
      false,
    );
    assert.equal(
      state.idempotency.some((item) => item.leadId === leadA.lead.id),
      false,
    );
    assert.equal(
      state.rateLimits.some((item) => item.chatId === 1001),
      false,
    );

    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-forget-confirm-repeat",
        messageId: confirmForgetCardId,
        data: `forget:confirm:lead:${leadA.lead.id}`,
      }),
    );
    forgetRequests = telegram.requests.slice(requestStart);
    assert.equal(forgetRequests.length, 2);
    assert.equal(forgetRequests[0].body.text, "Заявка уже удалена.");
    assert.equal(forgetRequests[1].body.text, "Заявка уже удалена");

    // Block owner button adds HMAC contact/comment blocks, is idempotent and cascades on /forget.
    const blockLead = (
      await addLead({
        id: "lead-block-test",
        code: "SL-BLK234",
        name: "Спамер",
        contact: "+7 (999) 123-45-67",
        comment:
          "Если не получится дозвониться, напишите мне в ватсап +79991234567",
      })
    ).lead;
    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-block",
        messageId: 8500,
        data: `block:${blockLead.id}`,
        messageText: `Новая заявка\nКод заявки: ${blockLead.code}`,
      }),
    );
    let blockRequests = telegram.requests.slice(requestStart);
    assert.equal(blockRequests.length, 2);
    assert.equal(blockRequests[0].method, "editMessageText");
    assert.match(blockRequests[0].body.text, /Новая заявка/);
    assert.match(blockRequests[0].body.text, /Заблокировано\./);
    assert.deepEqual(blockRequests[0].body.reply_markup, {
      inline_keyboard: [],
    });
    assert.equal(blockRequests[1].method, "answerCallbackQuery");
    assert.equal(blockRequests[1].body.text, "Отправитель заблокирован");
    state = await getState();
    assert.equal(state.spamBlocks.length, 2);
    assert.ok(
      state.spamBlocks.every(
        (block) =>
          block.source === "owner" &&
          block.sourceLeadId === blockLead.id &&
          /^[a-f0-9]{64}$/.test(block.valueHash),
      ),
    );
    const contactBlock = state.spamBlocks.find((block) => block.kind === "contact");
    const commentBlock = state.spamBlocks.find((block) => block.kind === "comment");
    assert.equal(
      contactBlock.valueHash,
      hashSpamValue(BOT_TOKEN, "contact", normalizeContact(blockLead.contact)),
    );
    assert.equal(
      commentBlock.valueHash,
      hashSpamValue(
        BOT_TOKEN,
        "comment",
        normalizeCommentPattern(blockLead.comment),
      ),
    );
    const blockSerialized = JSON.stringify(state.spamBlocks);
    assert.ok(!blockSerialized.includes("999"));
    assert.ok(!blockSerialized.includes("ватсап"));
    assert.equal(contactBlock.expiresAt, iso(nowMs + RETENTION_MS.spamBlock));

    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-block-repeat",
        messageId: 8500,
        data: `block:${blockLead.id}`,
        messageText: `Новая заявка\nКод заявки: ${blockLead.code}\n\nЗаблокировано.`,
      }),
    );
    blockRequests = telegram.requests.slice(requestStart);
    assert.equal(blockRequests[0].body.text.match(/Заблокировано\./g)?.length, 1);
    assert.equal(blockRequests[1].body.text, "Уже заблокировано");
    assert.equal((await getState()).spamBlocks.length, 2);

    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-block-missing",
        messageId: 8501,
        data: "block:00000000-0000-0000-0000-000000000000",
      }),
    );
    blockRequests = telegram.requests.slice(requestStart);
    assert.equal(blockRequests.length, 1);
    assert.equal(blockRequests[0].method, "answerCallbackQuery");
    assert.equal(blockRequests[0].body.text, "Заявка не найдена");

    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8502,
        text: `/forget ${blockLead.code}`,
      }),
    );
    const blockForgetCard = lastRequest();
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-block-forget-confirm",
        messageId: blockForgetCard.resultMessageId,
        data: `forget:confirm:lead:${blockLead.id}`,
      }),
    );
    state = await getState();
    assert.equal(state.leads.some((item) => item.id === blockLead.id), false);
    assert.equal(state.spamBlocks.length, 0);

    // Forget orphan via reply with confirmation.
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8399,
        replyToMessageId: orphanRouteMsgId,
        text: "Черновик orphan",
      }),
    );
    const orphanPreDeleteDraft = lastRequest();
    const orphanPreDeleteDraftId =
      orphanPreDeleteDraft.body.reply_markup.inline_keyboard[0][0].callback_data.slice(
        "draft:send:".length,
      );
    assert.ok(
      (await getState()).drafts.some(
        (item) => item.id === orphanPreDeleteDraftId,
      ),
    );

    requestStart = telegram.requests.length;
    await postUpdate(
      messageUpdate({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: 8400,
        replyToMessageId: orphanRouteMsgId,
        text: "/forget",
      }),
    );
    let orphanForgetRequests = telegram.requests.slice(requestStart);
    assert.equal(orphanForgetRequests.length, 1);
    assert.match(
      orphanForgetRequests[0].body.text,
      /Удалить диалог без заявки/,
    );
    const orphanForgetButtons =
      orphanForgetRequests[0].body.reply_markup.inline_keyboard[0];
    assert.equal(orphanForgetButtons[0].callback_data, `forget:confirm:orphan:3001`);
    assert.equal(orphanForgetButtons[1].callback_data, `forget:cancel:orphan:3001`);
    const orphanForgetCardId = orphanForgetRequests[0].resultMessageId;

    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-orphan-forget-confirm",
        messageId: orphanForgetCardId,
        data: "forget:confirm:orphan:3001",
      }),
    );
    orphanForgetRequests = telegram.requests.slice(requestStart);
    assert.equal(orphanForgetRequests.length, 2);
    assert.equal(orphanForgetRequests[0].body.text, "Диалог без заявки удалён.");
    assert.equal(orphanForgetRequests[1].body.text, "Диалог удалён");
    state = await getState();
    assert.equal(
      state.orphans.some((item) => item.chatId === 3001),
      false,
    );
    assert.equal(
      state.routes.some(
        (route) =>
          route.leadId === null && route.clientChatId === 3001,
      ),
      false,
    );
    assert.equal(
      state.drafts.some((item) => item.id === orphanPreDeleteDraftId),
      false,
    );
    assert.equal(
      state.rateLimits.some((item) => item.chatId === 3001),
      false,
    );

    requestStart = telegram.requests.length;
    await postUpdate(
      callbackUpdate({
        callbackId: "cb-orphan-forget-repeat",
        messageId: orphanForgetCardId,
        data: "forget:confirm:orphan:3001",
      }),
    );
    orphanForgetRequests = telegram.requests.slice(requestStart);
    assert.equal(orphanForgetRequests.length, 2);
    assert.equal(orphanForgetRequests[0].body.text, "Диалог уже удалён.");
    assert.equal(orphanForgetRequests[1].body.text, "Диалог уже удалён");

    // Command scopes via setMyCommands.
    const api = createTelegramApi({
      botToken: BOT_TOKEN,
      apiBase: telegramBase,
    });
    requestStart = telegram.requests.length;
    const commandSetup = await configureBotCommands(api, OWNER_CHAT_ID, logger);
    assert.deepEqual(commandSetup, { defaultScope: true, ownerScope: true });
    const commandRequestsLog = telegram.requests.slice(requestStart);
    assert.equal(commandRequestsLog.length, 2);
    assert.equal(commandRequestsLog[0].method, "setMyCommands");
    assert.deepEqual(commandRequestsLog[0].body.scope, { type: "default" });
    assert.deepEqual(
      commandRequestsLog[0].body.commands.map((item) => item.command),
      ["start", "help"],
    );
    assert.equal(commandRequestsLog[1].method, "setMyCommands");
    assert.deepEqual(commandRequestsLog[1].body.scope, {
      type: "chat",
      chat_id: OWNER_CHAT_ID,
    });
    assert.deepEqual(
      commandRequestsLog[1].body.commands.map((item) => item.command),
      ["start", "help", "forget"],
    );
    assert.deepEqual(
      CLIENT_COMMANDS.map((item) => item.command),
      ["start", "help"],
    );
    assert.deepEqual(
      OWNER_COMMANDS.map((item) => item.command),
      ["start", "help", "forget"],
    );

    // API base is forced to official Telegram in production.
    assert.equal(
      resolveTelegramApiBase({
        NODE_ENV: "production",
        TELEGRAM_API_BASE: "http://127.0.0.1:1234",
      }),
      "https://api.telegram.org",
    );
    assert.equal(
      resolveTelegramApiBase({
        NODE_ENV: "development",
        TELEGRAM_API_BASE: "http://127.0.0.1:1234/",
      }),
      "http://127.0.0.1:1234",
    );
    const originalNodeEnv = process.env.NODE_ENV;
    const capturedUrls = [];
    try {
      process.env.NODE_ENV = "production";
      const productionApi = createTelegramApi({
        botToken: "prod-token",
        apiBase: "http://127.0.0.1:1234",
        fetchImpl: async (url) => {
          capturedUrls.push(String(url));
          return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      });
      await productionApi.sendMessage({
        chatId: OWNER_CHAT_ID,
        text: "production check",
      });
    } finally {
      if (originalNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = originalNodeEnv;
      }
    }
    assert.equal(capturedUrls.length, 1);
    assert.ok(
      capturedUrls[0].startsWith("https://api.telegram.org/botprod-token/sendMessage"),
    );

    // Cleanup timer runs store cleanup and is unref'd.
    assert.equal(TELEGRAM_CLEANUP_INTERVAL_MS, 6 * 60 * 60 * 1000);
    const timerRoot = path.join(root, "timer");
    let timerNowMs = T0;
    const timerLogs = [];
    const timerStore = createLeadStore({
      path: path.join(timerRoot, "leads.json"),
      now: () => new Date(timerNowMs),
      logger: {
        error: (message) => timerLogs.push(message),
        warn: (message) => timerLogs.push(message),
      },
    });
    await timerStore.update((state) => {
      state.processedUpdates.push({
        updateId: 777,
        processedAt: iso(T0),
        expiresAt: iso(T0 + MINUTE),
      });
      state.orphans.push({
        chatId: 555,
        createdAt: iso(T0),
        lastActivityAt: iso(T0),
        expiresAt: iso(T0 + MINUTE),
      });
    });
    timerNowMs = T0 + 2 * MINUTE;
    const timer = startCleanupTimer(timerStore, {
      intervalMs: 15,
      logger: {
        error: (message) => timerLogs.push(message),
      },
    });
    assert.equal(timer.hasRef(), false);
    try {
      let cleaned = false;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const current = await timerStore.read((state) => ({
          processedUpdates: state.processedUpdates.length,
          orphans: state.orphans.length,
        }));
        if (current.processedUpdates === 0 && current.orphans === 0) {
          cleaned = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(cleaned, true);
    } finally {
      clearInterval(timer);
    }
    assert.deepEqual(timerLogs, []);

    // Store failures before processing return 503 and log only the code.
    const failingLogs = [];
    const failingStore = {
      async read() {
        const error = new Error("disk failure");
        error.code = "EIO";
        throw error;
      },
      async update() {
        const error = new Error("disk failure");
        error.code = "EIO";
        throw error;
      },
    };
    const failingWebhook = createTelegramWebhook({
      botToken: BOT_TOKEN,
      ownerChatId: OWNER_CHAT_ID,
      webhookSecret: WEBHOOK_SECRET,
      store: failingStore,
      telegramApiBase: telegramBase,
      now: () => new Date(nowMs),
      logger: { error: (message) => failingLogs.push(message) },
    });
    const failingResponse = await failingWebhook.handle(
      new Request("http://127.0.0.1/api/telegram-webhook", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(
          messageUpdate(
            makeMessage({
              chatId: 9999,
              text: "Секретный текст при сбое хранилища",
            }),
          ),
        ),
      }),
    );
    assert.equal(failingResponse.status, 503);
    assert.deepEqual(await failingResponse.json(), { ok: false });
    assert.ok(
      failingLogs.some((line) =>
        line.includes("[telegram-webhook] update failed: EIO"),
      ),
    );
    assert.equal(
      failingLogs.some((line) => line.includes("Секретный текст")),
      false,
    );

    // Privacy checks: no texts, tokens, secrets, or PII in storage and logs.
    const rawStore = await fs.readFile(storePath, "utf8");
    for (const forbidden of [
      leadA.token,
      pendingLead.token,
      failedLead.token,
      expiredLead.token,
      leadE.token,
      "Хочу обсудить проект",
      "Нужен сайт для студии",
      "подпись к фото",
      "sticker-file-id",
      "photo-file-id",
      "Ответ клиенту: начнём завтра",
      "Ответ с ошибкой доставки",
      "Повтор после ошибки",
      "Черновик перед удалением",
      "Иван Уникальный",
      "@ivan_unique",
      "Уникальный комментарий",
      "WEBHOOK_SECRET",
      WEBHOOK_SECRET,
      BOT_TOKEN,
    ]) {
      assert.equal(
        rawStore.includes(forbidden),
        false,
        `store leaked ${forbidden}`,
      );
    }
    const rawLogs = logs.join("\n");
    for (const forbidden of [
      leadA.token,
      pendingLead.token,
      failedLead.token,
      expiredLead.token,
      leadE.token,
      "Хочу обсудить проект",
      "Нужен сайт для студии",
      "Ответ клиенту: начнём завтра",
      "Иван Уникальный",
      "@ivan_unique",
      "Уникальный комментарий",
      WEBHOOK_SECRET,
      BOT_TOKEN,
    ]) {
      assert.equal(
        rawLogs.includes(forbidden),
        false,
        `logs leaked ${forbidden}`,
      );
    }
    assert.equal(
      telegram.requests.some(
        (request) => request.body && "parse_mode" in request.body,
      ),
      false,
    );

    console.log("ok: secret check 401/503, malformed JSON 400, ignored update types");
    console.log("ok: token binding, greeting A, owner notice, idempotent repeat");
    console.log("ok: foreign/unsent/expired/unknown token rejection without PII");
    console.log("ok: generic /start orphan, text forwarding, duplicate update_id");
    console.log("ok: media header plus copyMessage routes, unsupported type notice");
    console.log("ok: Telegram API failure returns 200 and logs code only");
    console.log("ok: bound chat 10/min limit and orphan 10/24h limit with notices");
    console.log("ok: reply draft, confirm/cancel, failed delivery, expired draft");
    console.log("ok: off-route reply, owner album hint, non-owner callback ignored");
    console.log("ok: owner group routing, stranger in group ignored");
    console.log("ok: /help, /forget usage/not-found, lead and orphan forget confirm");
    console.log("ok: block button adds hashed contact/comment blocks, idempotent, forget cascades");
    console.log("ok: setMyCommands scopes, production API base guard");
    console.log("ok: cleanup timer unref and removes expired records");
    console.log("ok: storage failure returns 503; no texts/tokens/PII in store or logs");
    console.log("telegram-bot smoke: all checks passed");
  } finally {
    await telegram.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("telegram-bot smoke failed:", error);
  process.exitCode = 1;
});
