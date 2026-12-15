import { defineMiddleware } from "astro:middleware";
import { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID } from "astro:env/server";
import { getLeadStore } from "./lib/lead-store";
import { ensureCleanupTimer } from "./lib/telegram-bot";
import { createTelegramPoller } from "./lib/telegram-poller";

let started = false;

function startTelegramPolling(): void {
  if (started) return;
  if (process.env.NODE_ENV !== "production") return;

  const botToken = TELEGRAM_BOT_TOKEN?.trim();
  const ownerChatId = Number(TELEGRAM_CHAT_ID);
  if (!botToken || !Number.isInteger(ownerChatId)) {
    console.error("[telegram-poller] configuration is incomplete");
    return;
  }

  const store = getLeadStore();
  ensureCleanupTimer(store);
  started = true;

  createTelegramPoller({
    botToken,
    ownerChatId,
    store,
    telegramApiBase: process.env.TELEGRAM_API_BASE?.trim() || undefined,
    logger: {
      error: (message) => console.error(message),
      info: (message) => console.log(message),
    },
  }).start();
}

export const onRequest = defineMiddleware((_context, next) => {
  startTelegramPolling();
  return next();
});
