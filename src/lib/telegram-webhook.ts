import { createHash, timingSafeEqual } from "node:crypto";
import { createTelegramBot } from "./telegram-bot.ts";
import { InvalidTelegramUpdateError } from "./telegram-bot.ts";
import type { TelegramBotLogger } from "./telegram-bot.ts";
import type { LeadStore } from "./lead-store.ts";

export const TELEGRAM_WEBHOOK_SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token";

export function secretsMatch(expected: string, received: string | null): boolean {
  if (received === null) return false;
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const receivedDigest = createHash("sha256").update(received, "utf8").digest();
  return timingSafeEqual(expectedDigest, receivedDigest);
}

export interface TelegramWebhookLogger {
  error(message: string): void;
}

export interface TelegramWebhookOptions {
  botToken: string;
  ownerChatId: number;
  ownerUserId?: number | null;
  webhookSecret: string;
  store: LeadStore;
  telegramApiBase?: string;
  now?: () => Date;
  logger?: TelegramWebhookLogger & TelegramBotLogger;
  fetchImpl?: typeof fetch;
}

export interface TelegramWebhook {
  handle(request: Request): Promise<Response>;
}

const defaultLogger: TelegramWebhookLogger = {
  error: (message) => console.error(message),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getErrorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string") return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}

function jsonResponse(status: number, ok: boolean): Response {
  return new Response(JSON.stringify({ ok }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function createTelegramWebhook(
  options: TelegramWebhookOptions,
): TelegramWebhook {
  const logger = options.logger ?? defaultLogger;
  const bot = createTelegramBot({
    botToken: options.botToken,
    ownerChatId: options.ownerChatId,
    ownerUserId: options.ownerUserId,
    store: options.store,
    telegramApiBase: options.telegramApiBase,
    now: options.now,
    logger,
    fetchImpl: options.fetchImpl,
  });

  return {
    async handle(request: Request): Promise<Response> {
      if (options.webhookSecret.length === 0) {
        return jsonResponse(503, false);
      }

      const received = request.headers.get(TELEGRAM_WEBHOOK_SECRET_HEADER);
      if (!secretsMatch(options.webhookSecret, received)) {
        return jsonResponse(401, false);
      }

      let update: unknown;
      try {
        update = await request.json();
      } catch {
        return jsonResponse(400, false);
      }

      try {
        await bot.handleUpdate(update);
        return jsonResponse(200, true);
      } catch (error) {
        if (error instanceof InvalidTelegramUpdateError) {
          return jsonResponse(400, false);
        }
        logger.error(`[telegram-webhook] update failed: ${getErrorCode(error)}`);
        return jsonResponse(503, false);
      }
    },
  };
}
