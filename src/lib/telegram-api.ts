export const TELEGRAM_API_DEFAULT_BASE = "https://api.telegram.org";
export const TELEGRAM_REQUEST_TIMEOUT_MS = 8000;

export interface TelegramInlineKeyboardButton {
  text: string;
  callback_data: string;
}

export interface TelegramInlineKeyboardMarkup {
  inline_keyboard: TelegramInlineKeyboardButton[][];
}

export interface TelegramMessageResult {
  message_id: number;
}

export interface TelegramBotCommand {
  command: string;
  description: string;
}

export type TelegramBotCommandScope =
  | { type: "default" }
  | { type: "chat"; chat_id: number };

export interface TelegramApiResult<T> {
  ok: boolean;
  result: T | null;
  errorCode: string | null;
}

export interface TelegramApi {
  sendMessage(input: {
    chatId: number;
    text: string;
    replyMarkup?: TelegramInlineKeyboardMarkup;
    replyToMessageId?: number;
  }): Promise<TelegramApiResult<TelegramMessageResult>>;
  copyMessage(input: {
    chatId: number;
    fromChatId: number;
    messageId: number;
    replyMarkup?: TelegramInlineKeyboardMarkup;
  }): Promise<TelegramApiResult<TelegramMessageResult>>;
  editMessageText(input: {
    chatId: number;
    messageId: number;
    text: string;
    replyMarkup?: TelegramInlineKeyboardMarkup;
  }): Promise<TelegramApiResult<unknown>>;
  answerCallbackQuery(input: {
    callbackQueryId: string;
    text?: string;
  }): Promise<TelegramApiResult<unknown>>;
  setMyCommands(input: {
    commands: TelegramBotCommand[];
    scope?: TelegramBotCommandScope;
  }): Promise<TelegramApiResult<unknown>>;
}

export interface TelegramApiOptions {
  botToken: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}

interface TelegramErrorResult {
  ok: false;
  errorCode: string;
}

interface TelegramRawResult {
  ok: true;
  result: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getErrorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string") return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}

export function resolveTelegramApiBase(
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.NODE_ENV === "production") return TELEGRAM_API_DEFAULT_BASE;
  const configured = env.TELEGRAM_API_BASE?.trim();
  return (configured || TELEGRAM_API_DEFAULT_BASE).replace(/\/+$/, "");
}

export function createTelegramApi(options: TelegramApiOptions): TelegramApi {
  const fetchImpl = options.fetchImpl ?? fetch;
  const productionBase =
    process.env.NODE_ENV === "production"
      ? TELEGRAM_API_DEFAULT_BASE
      : undefined;
  const apiBase = (
    productionBase ??
    options.apiBase ??
    resolveTelegramApiBase()
  ).replace(/\/+$/, "");

  async function call<T>(
    method: string,
    payload: Record<string, unknown>,
  ): Promise<TelegramApiResult<T>> {
    let raw: TelegramRawResult | TelegramErrorResult;
    try {
      const response = await fetchImpl(`${apiBase}/bot${options.botToken}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS),
      });

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        return { ok: false, result: null, errorCode: `http_${response.status}` };
      }

      if (isRecord(parsed) && parsed.ok === true) {
        raw = { ok: true, result: parsed.result };
      } else if (isRecord(parsed) && typeof parsed.error_code === "number") {
        raw = { ok: false, errorCode: String(parsed.error_code) };
      } else {
        raw = { ok: false, errorCode: `http_${response.status}` };
      }
    } catch (error) {
      raw = { ok: false, errorCode: getErrorCode(error) };
    }

    if (!raw.ok) {
      return { ok: false, result: null, errorCode: raw.errorCode };
    }
    return { ok: true, result: raw.result as T, errorCode: null };
  }

  return {
    sendMessage(input) {
      const payload: Record<string, unknown> = {
        chat_id: input.chatId,
        text: input.text,
      };
      if (input.replyMarkup) payload.reply_markup = input.replyMarkup;
      if (input.replyToMessageId !== undefined) {
        payload.reply_to_message_id = input.replyToMessageId;
      }
      return call<TelegramMessageResult>("sendMessage", payload);
    },

    copyMessage(input) {
      const payload: Record<string, unknown> = {
        chat_id: input.chatId,
        from_chat_id: input.fromChatId,
        message_id: input.messageId,
      };
      if (input.replyMarkup) payload.reply_markup = input.replyMarkup;
      return call<TelegramMessageResult>("copyMessage", payload);
    },

    editMessageText(input) {
      const payload: Record<string, unknown> = {
        chat_id: input.chatId,
        message_id: input.messageId,
        text: input.text,
        reply_markup: input.replyMarkup ?? { inline_keyboard: [] },
      };
      return call<unknown>("editMessageText", payload);
    },

    answerCallbackQuery(input) {
      const payload: Record<string, unknown> = {
        callback_query_id: input.callbackQueryId,
      };
      if (input.text) payload.text = input.text;
      return call<unknown>("answerCallbackQuery", payload);
    },

    setMyCommands(input) {
      const payload: Record<string, unknown> = {
        commands: input.commands,
      };
      if (input.scope) payload.scope = input.scope;
      return call<unknown>("setMyCommands", payload);
    },
  };
}
