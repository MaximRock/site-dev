import { chmod, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createTelegramBot, InvalidTelegramUpdateError } from "./telegram-bot.ts";
import type { TelegramBotLogger } from "./telegram-bot.ts";
import type { LeadStore } from "./lead-store.ts";

const DEFAULT_API_BASE = "https://api.telegram.org";
const DEFAULT_LONG_POLL_SECONDS = 25;
const DEFAULT_REQUEST_TIMEOUT_MS = 35_000;
const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

export interface TelegramPollerLogger extends TelegramBotLogger {
  info?(message: string): void;
}

export interface TelegramPollerOptions {
  botToken: string;
  ownerChatId: number;
  ownerUserId?: number | null;
  store: LeadStore;
  offsetPath?: string;
  telegramApiBase?: string;
  logger?: TelegramPollerLogger;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  longPollSeconds?: number;
  requestTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface TelegramPoller {
  start(): void;
  stop(): Promise<void>;
  pollOnce(): Promise<number>;
}

export class TelegramApiError extends Error {
  readonly method: string;
  readonly code: number | null;
  readonly retryAfterMs: number | null;

  constructor(
    method: string,
    code: number | null,
    description: string,
    retryAfterMs: number | null = null,
  ) {
    super(description || `${method} failed`);
    this.name = "TelegramApiError";
    this.method = method;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

interface TelegramApiEnvelope<T> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

interface TelegramUpdateRecord {
  update_id: number;
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getErrorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string") return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultLogger(): TelegramPollerLogger {
  return {
    error: (message) => console.error(message),
  };
}

async function readOffset(offsetPath: string): Promise<number> {
  try {
    const raw = await readFile(offsetPath, "utf8");
    const value = Number.parseInt(raw.trim(), 10);
    return Number.isInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

async function writeOffset(offsetPath: string, offset: number): Promise<void> {
  const temporary = `${offsetPath}.tmp`;
  await writeFile(temporary, `${offset}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, offsetPath);
}

export function createTelegramPoller(
  options: TelegramPollerOptions,
): TelegramPoller {
  const logger = options.logger ?? defaultLogger();
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const apiBase = (options.telegramApiBase ?? DEFAULT_API_BASE).replace(
    /\/+$/,
    "",
  );
  const offsetPath =
    options.offsetPath ??
    join(dirname(options.store.path), "telegram-offset");
  const longPollSeconds =
    options.longPollSeconds ?? DEFAULT_LONG_POLL_SECONDS;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const bot = createTelegramBot({
    botToken: options.botToken,
    ownerChatId: options.ownerChatId,
    ownerUserId: options.ownerUserId,
    store: options.store,
    telegramApiBase: options.telegramApiBase,
    now: options.now,
    logger,
    fetchImpl,
  });

  let running = false;
  let loopPromise: Promise<void> | null = null;
  let offset: number | null = null;
  let webhookCleared = false;
  let backoffMs = MIN_BACKOFF_MS;

  async function currentOffset(): Promise<number> {
    if (offset === null) offset = await readOffset(offsetPath);
    return offset;
  }

  async function persistOffset(nextOffset: number): Promise<void> {
    offset = nextOffset;
    try {
      await writeOffset(offsetPath, nextOffset);
    } catch (error) {
      logger.error(
        `[telegram-poller] offset write failed: ${getErrorCode(error)}`,
      );
    }
  }

  async function callApi<T>(
    method: string,
    payload: Record<string, unknown>,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(`${apiBase}/bot${options.botToken}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch (error) {
      throw new TelegramApiError(method, null, getErrorCode(error));
    }

    let envelope: TelegramApiEnvelope<T>;
    try {
      envelope = (await response.json()) as TelegramApiEnvelope<T>;
    } catch (error) {
      throw new TelegramApiError(method, response.status, getErrorCode(error));
    }

    if (!envelope.ok) {
      const retryAfter = envelope.parameters?.retry_after;
      throw new TelegramApiError(
        method,
        envelope.error_code ?? response.status,
        envelope.description ?? "Telegram API error",
        typeof retryAfter === "number" ? retryAfter * 1000 : null,
      );
    }

    return envelope.result as T;
  }

  async function pollOnce(): Promise<number> {
    if (!webhookCleared) {
      await callApi<boolean>("deleteWebhook", { drop_pending_updates: false });
      webhookCleared = true;
    }

    const result = await callApi<TelegramUpdateRecord[]>("getUpdates", {
      offset: await currentOffset(),
      limit: 100,
      timeout: longPollSeconds,
      allowed_updates: ["message", "callback_query"],
    });

    const updates = Array.isArray(result) ? result : [];
    let processed = 0;

    for (const update of updates) {
      const updateId = update.update_id;
      if (!Number.isInteger(updateId)) {
        logger.error("[telegram-poller] update without integer update_id");
        continue;
      }
      try {
        await bot.handleUpdate(update);
      } catch (error) {
        if (error instanceof InvalidTelegramUpdateError) {
          logger.error(`[telegram-poller] invalid update ${updateId}`);
          await persistOffset(updateId + 1);
          processed += 1;
          continue;
        }
        throw error;
      }

      await persistOffset(updateId + 1);
      processed += 1;
    }

    return processed;
  }

  function start(): void {
    if (loopPromise) return;
    running = true;
    loopPromise = (async () => {
      logger.info?.(`[telegram-poller] started at offset ${await currentOffset()}`);

      while (running) {
        try {
          const processed = await pollOnce();
          backoffMs = MIN_BACKOFF_MS;
          if (processed > 0) {
            logger.info?.(`[telegram-poller] processed ${processed} updates`);
          }
        } catch (error) {
          if (error instanceof TelegramApiError) {
            if (error.code === 409) {
              webhookCleared = false;
              continue;
            }
            if (error.code === 429) {
              await sleep(error.retryAfterMs ?? 5_000);
              continue;
            }
            if (error.code === 401) {
              logger.error("[telegram-poller] unauthorized");
              await sleep(60_000);
              continue;
            }
          }

          logger.error(
            `[telegram-poller] polling failed: ${getErrorCode(error)}`,
          );
          await sleep(backoffMs);
          backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
        }
      }

      logger.info?.("[telegram-poller] stopped");
    })()
      .catch((error) => {
        logger.error(
          `[telegram-poller] loop crashed: ${getErrorCode(error)}`,
        );
      })
      .finally(() => {
        loopPromise = null;
        running = false;
      });
  }

  async function stop(): Promise<void> {
    running = false;
    if (loopPromise) await loopPromise;
  }

  return { start, stop, pollOnce };
}
