import { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID } from "astro:env/server";
import { getLeadStore } from "../../lib/lead-store";
import { ensureCleanupTimer } from "../../lib/telegram-bot";
import {
  createTelegramWebhook,
  secretsMatch,
  TELEGRAM_WEBHOOK_SECRET_HEADER,
} from "../../lib/telegram-webhook";
import type { TelegramWebhook } from "../../lib/telegram-webhook";

export const prerender = false;

let webhook: TelegramWebhook | null = null;
let webhookKey = "";

function getTelegramApiBase(): string | undefined {
  if (process.env.NODE_ENV === "production") return undefined;
  const configured = process.env.TELEGRAM_API_BASE?.trim();
  return configured || undefined;
}

function getWebhookSecret(): string {
  return process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "";
}

function json(status: number, ok: boolean): Response {
  return new Response(JSON.stringify({ ok }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function getOwnerUserId(): number | undefined {
  const raw = process.env.TELEGRAM_OWNER_USER_ID?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

function getWebhook(
  botToken: string,
  ownerChatId: number,
  webhookSecret: string,
): TelegramWebhook {
  const telegramApiBase = getTelegramApiBase();
  const ownerUserId = getOwnerUserId();
  const key = `${botToken}\u0000${ownerChatId}\u0000${ownerUserId ?? ""}\u0000${webhookSecret}\u0000${telegramApiBase ?? ""}`;
  if (!webhook || webhookKey !== key) {
    webhook = createTelegramWebhook({
      botToken,
      ownerChatId,
      ownerUserId,
      webhookSecret,
      store: getLeadStore(),
      telegramApiBase,
    });
    webhookKey = key;
  }
  ensureCleanupTimer(getLeadStore());
  return webhook;
}

export async function POST({ request }: { request: Request }): Promise<Response> {
  const webhookSecret = getWebhookSecret();
  if (!webhookSecret) {
    console.error("[telegram-webhook] TELEGRAM_WEBHOOK_SECRET is not configured");
    return json(503, false);
  }

  const receivedSecret = request.headers.get(TELEGRAM_WEBHOOK_SECRET_HEADER);
  if (!secretsMatch(webhookSecret, receivedSecret)) {
    return json(401, false);
  }

  const botToken = TELEGRAM_BOT_TOKEN;
  const chatId = TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) {
    console.error("[telegram-webhook] Telegram bot configuration is incomplete");
    return json(503, false);
  }

  const ownerChatId = Number(chatId);
  if (!Number.isInteger(ownerChatId)) {
    console.error("[telegram-webhook] invalid TELEGRAM_CHAT_ID");
    return json(503, false);
  }

  ensureCleanupTimer(getLeadStore());
  return getWebhook(botToken, ownerChatId, webhookSecret).handle(request);
}

ensureCleanupTimer(getLeadStore());
