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

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const serverEntry = path.join(projectRoot, "dist", "server", "entry.mjs");
const BOT_TOKEN = "http-webhook-token";
const OWNER_CHAT_ID = 4242;
const WEBHOOK_SECRET = "http-webhook-secret";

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
  let nextMessageId = 2000;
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
        resultMessageId: null,
      };
      if (method === "sendMessage" || method === "copyMessage") {
        nextMessageId += 1;
        entry.resultMessageId = nextMessageId;
        requests.push(entry);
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
      requests.push(entry);
      response.statusCode = 200;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ ok: true, result: true }));
    });
  });

  return {
    requests,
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

async function spawnServer(env) {
  const child = spawn(process.execPath, ["dist/server/entry.mjs"], {
    cwd: projectRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const capture = (chunk) => {
    output = `${output}${chunk}`.slice(-8000);
  };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  return {
    child,
    getOutput: () => output,
    async stop() {
      child.kill("SIGTERM");
      await Promise.race([once(child, "exit"), delay(3000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

async function main() {
  try {
    await fs.access(serverEntry);
  } catch {
    throw new Error("dist/server/entry.mjs not found; run npm run build first");
  }

  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "telegram-webhook-http-smoke-"),
  );
  const storePath = path.join(root, "data", "leads.json");
  const telegram = createTelegramStub();
  const telegramPort = await telegram.listen();

  const baseEnv = {
    ...process.env,
    NODE_ENV: "development",
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_CHAT_ID: String(OWNER_CHAT_ID),
    TELEGRAM_API_BASE: `http://127.0.0.1:${telegramPort}`,
    LEAD_STORE_PATH: storePath,
  };
  const missingSecretPort = await getFreePort();
  const missingSecretServer = await spawnServer({
    ...baseEnv,
    PORT: String(missingSecretPort),
    HOST: "127.0.0.1",
    TELEGRAM_WEBHOOK_SECRET: "",
  });

  const appPort = await getFreePort();
  const appServer = await spawnServer({
    ...baseEnv,
    PORT: String(appPort),
    HOST: "127.0.0.1",
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
  });
  const baseUrl = `http://127.0.0.1:${appPort}`;

  function makeMessage(overrides = {}) {
    return {
      message_id: overrides.messageId ?? 1,
      from: {
        id: overrides.userId ?? overrides.chatId ?? 7001,
        is_bot: false,
      },
      chat: {
        id: overrides.chatId ?? 7001,
        type: overrides.chatType ?? "private",
      },
      date: Math.floor(Date.now() / 1000),
      ...(overrides.text !== undefined ? { text: overrides.text } : {}),
      ...(overrides.replyToMessageId !== undefined
        ? {
            reply_to_message: {
              message_id: overrides.replyToMessageId,
              chat: {
                id: overrides.chatId ?? 7001,
                type: overrides.chatType ?? "private",
              },
            },
          }
        : {}),
    };
  }

  async function postWebhook(
    update,
    options = {},
  ) {
    const headerSecret =
      options.secret === undefined ? WEBHOOK_SECRET : options.secret;
    const headers = { "Content-Type": "application/json" };
    if (headerSecret !== null) {
      headers["X-Telegram-Bot-Api-Secret-Token"] = headerSecret;
    }
    const response = await fetch(`${baseUrl}/api/telegram-webhook`, {
      method: "POST",
      headers,
      body:
        options.rawBody !== undefined
          ? options.rawBody
          : JSON.stringify(update),
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }

  try {
    // Server without secret returns 503.
    const missingSecretUrl = `http://127.0.0.1:${missingSecretPort}/api/telegram-webhook`;
    let missingSecretStatus = 0;
    for (let attempt = 0; attempt < 75; attempt += 1) {
      if (missingSecretServer.child.exitCode !== null) {
        throw new Error(
          `missing-secret server exited with ${missingSecretServer.child.exitCode}: ${missingSecretServer.getOutput()}`,
        );
      }
      try {
        const response = await fetch(missingSecretUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
          },
          body: JSON.stringify({ update_id: 1 }),
        });
        missingSecretStatus = response.status;
        await response.text();
        break;
      } catch {
        await delay(200);
      }
    }
    assert.equal(
      missingSecretStatus,
      503,
      `expected 503 without secret, got ${missingSecretStatus}: ${missingSecretServer.getOutput()}`,
    );
    await missingSecretServer.stop();

    let ready = false;
    for (let attempt = 0; attempt < 75; attempt += 1) {
      if (appServer.child.exitCode !== null) {
        throw new Error(
          `server exited with ${appServer.child.exitCode}: ${appServer.getOutput()}`,
        );
      }
      try {
        const probe = await postWebhook({}, { rawBody: "{}" });
        if (probe.status === 400) {
          ready = true;
          break;
        }
      } catch {
        // server not listening yet
      }
      await delay(200);
    }
    if (!ready) {
      throw new Error(`server did not become ready: ${appServer.getOutput()}`);
    }

    const missingHeader = await postWebhook({ update_id: 1000 }, { secret: null });
    assert.equal(missingHeader.status, 401);
    assert.deepEqual(missingHeader.body, { ok: false });

    const wrongHeader = await postWebhook({ update_id: 1001 }, { secret: "wrong" });
    assert.equal(wrongHeader.status, 401);

    const malformed = await postWebhook(null, { rawBody: "{bad json" });
    assert.equal(malformed.status, 400);

    const invalidUpdate = await postWebhook({ message: {} });
    assert.equal(invalidUpdate.status, 400);

    let requestsBefore = telegram.requests.length;
    const ignored = await postWebhook({
      update_id: 1002,
      edited_message: makeMessage({ text: "edited" }),
    });
    assert.equal(ignored.status, 200);
    assert.equal(telegram.requests.length, requestsBefore);

    // Create lead through real /api/send-lead, then bind via webhook.
    const leadPayload = {
      name: "Пётр",
      contact: "@petr",
      task: "new-site",
      comment: "Сайт для студии",
      consent: true,
      idempotencyKey: randomUUID(),
      formStartedAt: new Date(Date.now() - 5000).toISOString(),
    };
    const leadResponse = await fetch(`${baseUrl}/api/send-lead`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(leadPayload),
    });
    assert.equal(leadResponse.status, 200);
    const leadBody = await leadResponse.json();
    assert.equal(leadBody.ok, true);
    assert.match(
      leadBody.telegramStartUrl,
      /^https:\/\/t\.me\/style_logic_studio_bot\?start=[A-Za-z0-9_-]{43}$/,
    );
    const token = new URL(leadBody.telegramStartUrl).searchParams.get("start");
    assert.ok(token);
    const intakeRequests = telegram.requests.slice(requestsBefore);
    assert.equal(intakeRequests.length, 1);
    assert.equal(intakeRequests[0].method, "sendMessage");
    assert.equal(intakeRequests[0].body.chat_id, OWNER_CHAT_ID);

    requestsBefore = telegram.requests.length;
    const bindUpdate = {
      update_id: 1003,
      message: makeMessage({
        chatId: 7001,
        messageId: 7101,
        text: `/start ${token}`,
      }),
    };
    const bind = await postWebhook(bindUpdate);
    assert.equal(bind.status, 200);
    assert.deepEqual(bind.body, { ok: true });
    const bindRequests = telegram.requests.slice(requestsBefore);
    assert.equal(bindRequests.length, 2);
    assert.equal(bindRequests[0].method, "sendMessage");
    assert.equal(bindRequests[0].body.chat_id, 7001);
    assert.match(bindRequests[0].body.text, /^Здравствуйте, Пётр!/);
    assert.match(bindRequests[0].body.text, /Создать сайт с нуля/);
    assert.equal(bindRequests[1].body.chat_id, OWNER_CHAT_ID);
    assert.match(bindRequests[1].body.text, /Клиент перешёл в бот/);

    const rawAfterBind = await fs.readFile(storePath, "utf8");
    assert.equal(rawAfterBind.includes(token), false);
    const storedAfterBind = JSON.parse(rawAfterBind);
    assert.equal(storedAfterBind.leads.length, 1);
    assert.equal(storedAfterBind.leads[0].telegramChatId, 7001);
    assert.ok(storedAfterBind.leads[0].tokenUsedAt);
    assert.ok(
      storedAfterBind.processedUpdates.some((item) => item.updateId === 1003),
    );

    requestsBefore = telegram.requests.length;
    const duplicateBind = await postWebhook(bindUpdate);
    assert.equal(duplicateBind.status, 200);
    assert.equal(telegram.requests.length, requestsBefore);
    const storedAfterDuplicate = JSON.parse(
      await fs.readFile(storePath, "utf8"),
    );
    assert.equal(storedAfterDuplicate.leads[0].boundAt, storedAfterBind.leads[0].boundAt);
    assert.equal(storedAfterDuplicate.leads[0].telegramChatId, 7001);

    // Client text forwarding, owner reply draft, callback confirmation.
    requestsBefore = telegram.requests.length;
    const clientText = await postWebhook({
      update_id: 1004,
      message: makeMessage({
        chatId: 7001,
        messageId: 7102,
        text: "Клиентское сообщение через HTTP",
      }),
    });
    assert.equal(clientText.status, 200);
    const clientTextRequests = telegram.requests.slice(requestsBefore);
    assert.equal(clientTextRequests.length, 1);
    assert.equal(clientTextRequests[0].method, "sendMessage");
    assert.equal(clientTextRequests[0].body.chat_id, OWNER_CHAT_ID);
    assert.match(clientTextRequests[0].body.text, /Клиентское сообщение через HTTP/);
    assert.match(clientTextRequests[0].body.text, /Заявка SL-/);
    const forwardedMessageId = clientTextRequests[0].resultMessageId;
    assert.ok(forwardedMessageId);

    requestsBefore = telegram.requests.length;
    const ownerReplyMessageId = 7201;
    const ownerReply = await postWebhook({
      update_id: 1005,
      message: makeMessage({
        chatId: OWNER_CHAT_ID,
        userId: OWNER_CHAT_ID,
        messageId: ownerReplyMessageId,
        replyToMessageId: forwardedMessageId,
        text: "Ответ через вебхук",
      }),
    });
    assert.equal(ownerReply.status, 200);
    const ownerReplyRequests = telegram.requests.slice(requestsBefore);
    assert.equal(ownerReplyRequests.length, 1);
    assert.equal(ownerReplyRequests[0].method, "sendMessage");
    assert.equal(ownerReplyRequests[0].body.chat_id, OWNER_CHAT_ID);
    const replyButtons =
      ownerReplyRequests[0].body.reply_markup.inline_keyboard[0];
    const draftId = replyButtons[0].callback_data.slice("draft:send:".length);
    const draftCardId = ownerReplyRequests[0].resultMessageId;
    const storedAfterDraft = JSON.parse(await fs.readFile(storePath, "utf8"));
    assert.equal(storedAfterDraft.drafts.length, 1);
    assert.equal(storedAfterDraft.drafts[0].state, "pending");
    assert.equal(
      (await fs.readFile(storePath, "utf8")).includes("Ответ через вебхук"),
      false,
    );

    requestsBefore = telegram.requests.length;
    const confirm = await postWebhook({
      update_id: 1006,
      callback_query: {
        id: "cb-http-confirm",
        from: { id: OWNER_CHAT_ID, is_bot: false },
        message: {
          message_id: draftCardId,
          chat: { id: OWNER_CHAT_ID, type: "private" },
        },
        data: `draft:send:${draftId}`,
      },
    });
    assert.equal(confirm.status, 200);
    const confirmRequests = telegram.requests.slice(requestsBefore);
    assert.equal(confirmRequests.length, 3);
    assert.equal(confirmRequests[0].method, "copyMessage");
    assert.equal(confirmRequests[0].body.chat_id, 7001);
    assert.equal(confirmRequests[0].body.from_chat_id, OWNER_CHAT_ID);
    assert.equal(confirmRequests[0].body.message_id, ownerReplyMessageId);
    assert.equal(confirmRequests[1].method, "editMessageText");
    assert.equal(confirmRequests[1].body.text, "Отправлено");
    assert.equal(confirmRequests[2].method, "answerCallbackQuery");
    assert.equal(confirmRequests[2].body.text, "Отправлено");

    requestsBefore = telegram.requests.length;
    const duplicateConfirm = await postWebhook({
      update_id: 1006,
      callback_query: {
        id: "cb-http-confirm",
        from: { id: OWNER_CHAT_ID, is_bot: false },
        message: {
          message_id: draftCardId,
          chat: { id: OWNER_CHAT_ID, type: "private" },
        },
        data: `draft:send:${draftId}`,
      },
    });
    assert.equal(duplicateConfirm.status, 200);
    const duplicateConfirmRequests = telegram.requests.slice(requestsBefore);
    assert.equal(duplicateConfirmRequests.length, 1);
    assert.equal(duplicateConfirmRequests[0].method, "answerCallbackQuery");
    assert.equal(
      duplicateConfirmRequests[0].body.callback_query_id,
      "cb-http-confirm",
    );

    const rawStore = await fs.readFile(storePath, "utf8");
    assert.equal(rawStore.includes(token), false);
    assert.equal(rawStore.includes("Клиентское сообщение через HTTP"), false);
    assert.equal(rawStore.includes("Ответ через вебхук"), false);
    assert.equal(rawStore.includes(WEBHOOK_SECRET), false);
    assert.equal(rawStore.includes(BOT_TOKEN), false);
    const finalState = JSON.parse(rawStore);
    assert.equal(finalState.drafts[0].state, "sent");

    const serverOutput = `${appServer.getOutput()}\n${missingSecretServer.getOutput()}`;
    assert.equal(serverOutput.includes(token), false);
    assert.equal(serverOutput.includes(WEBHOOK_SECRET), false);
    assert.equal(serverOutput.includes(BOT_TOKEN), false);
    assert.equal(serverOutput.includes("Клиентское сообщение через HTTP"), false);
    assert.equal(serverOutput.includes("Ответ через вебхук"), false);

    console.log("ok: built webhook route 503 without secret, 401 wrong secret, 400 bad JSON/update");
    console.log("ok: secret check and ignored update types over HTTP");
    console.log("ok: /api/send-lead link binds client chat via webhook");
    console.log("ok: duplicate update_id ignored over HTTP");
    console.log("ok: client text, owner reply draft, confirm callback over HTTP");
    console.log("ok: no raw token, texts, secret, or bot token in store or server logs");
    console.log("telegram-webhook HTTP smoke: all checks passed");
  } finally {
    await appServer.stop();
    if (missingSecretServer.child.exitCode === null) {
      await missingSecretServer.stop();
    }
    await telegram.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("telegram-webhook HTTP smoke failed:", error);
  process.exitCode = 1;
});
