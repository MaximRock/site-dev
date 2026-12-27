import { randomUUID } from "node:crypto";
import {
  hashSpamValue,
  normalizeCommentPattern,
  normalizeContact,
} from "./lead-anti-spam.ts";
import { RETENTION_MS } from "./lead-store.ts";
import type {
  DraftRecord,
  LeadRecord,
  LeadStore,
  RouteKind,
  RouteRecord,
  StoreData,
} from "./lead-store.ts";
import { hashStartToken } from "./lead-token.ts";
import { createTelegramApi } from "./telegram-api.ts";
import type {
  TelegramApi,
  TelegramBotCommand,
  TelegramInlineKeyboardMarkup,
} from "./telegram-api.ts";

export const LEAD_FORM_URL = "https://style-logic.ru/#selection";
export const TELEGRAM_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RATE_LIMIT_UPDATES_PER_MINUTE = 10;
const RATE_LIMIT_NOTICE_MS = 10 * MINUTE_MS;
const ORPHAN_FORWARDS_PER_DAY = 10;
const START_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const GREETING_V_TEXT =
  `Здравствуйте! Это студия „Style | Logic“. Чтобы мы могли помочь, оставьте заявку на сайте: ${LEAD_FORM_URL}. После отправки формы продолжим диалог здесь.`;
const TOKEN_REJECT_TEXT =
  `Ссылка для привязки уже использована или истекла. Оставьте новую заявку на сайте: ${LEAD_FORM_URL}`;
const ACTIVE_DIALOG_TEXT =
  "Диалог уже активен. Напишите вопрос или приложите файл — мы ответим здесь.";
const CLIENT_HELP_TEXT =
  `Напишите вопрос текстом или пришлите фото, документ, видео, аудио, голосовое или анимацию — сообщение придёт специалисту. Доступны команды /start и /help. Оставить заявку: ${LEAD_FORM_URL}`;
const CLIENT_UNKNOWN_COMMAND_TEXT =
  "Неизвестная команда. Доступны /start и /help.";
const FORM_HINT_TEXT = `Чтобы начать диалог, оставьте заявку на сайте: ${LEAD_FORM_URL}`;
const RATE_LIMIT_TEXT =
  "Слишком много сообщений. Попробуйте снова через минуту.";
const ORPHAN_LIMIT_TEXT =
  `Лимит сообщений исчерпан. Оставьте заявку на сайте: ${LEAD_FORM_URL}, чтобы продолжить диалог.`;
const UNSUPPORTED_CLIENT_TEXT =
  "Этот тип сообщения пока не поддерживается. Напишите текстом или пришлите фото, документ, видео, аудио, голосовое или анимацию.";
const OWNER_START_TEXT =
  "Бот активен. Отвечайте на пересланные сообщения клиентов — перед отправкой появится черновик с подтверждением. Список команд: /help.";
const OWNER_HELP_TEXT =
  "Команды:\n/help — эта справка\n/forget КОД — удалить заявку после подтверждения\n/forget в ответе на сообщение клиента — удалить заявку или диалог без заявки\n\nЧтобы ответить клиенту, ответьте на пересланное сообщение текстом или одним медиа. Бот покажет черновик с кнопками «Отправить» и «Отменить».\n\nКнопка «Заблокировать» под заявкой добавляет контакт и шаблон комментария в блок-лист на 30 дней.";
const OWNER_REPLY_HINT =
  "Ответьте на пересланное сообщение клиента текстом или одним медиа — бот покажет черновик с подтверждением. Список команд: /help.";
const OWNER_ALBUM_HINT =
  "Альбомы не поддерживаются. Ответьте текстом или отправьте одно медиа в ответ на сообщение клиента.";
const OWNER_REPLY_UNSUPPORTED_TEXT =
  "Ответить можно текстом или одним медиа: фото, документ, видео, аудио, голосовое или анимация. Ответьте на пересланное сообщение клиента заново.";
const FORGET_USAGE_TEXT =
  "Укажите код заявки: /forget SL-XXXXXX. Или ответьте командой /forget на сообщение клиента, чтобы удалить заявку или диалог без заявки.";
const FORGET_NOT_FOUND_TEXT = "Заявка с таким кодом не найдена.";
const FORGET_ALREADY_TEXT = "Заявка или диалог уже удалены.";
const DRAFT_EXPIRED_TEXT =
  "Черновик истёк, ответьте на сообщение ещё раз";

const UNSUPPORTED_CONTENT_KEYS = [
  "sticker",
  "location",
  "contact",
  "venue",
  "poll",
  "dice",
  "video_note",
  "game",
  "invoice",
  "story",
  "paid_media",
  "web_app_data",
  "users_shared",
  "chat_shared",
  "successful_payment",
  "giveaway",
  "giveaway_winners",
  "giveaway_completed",
] as const;

export interface TelegramBotLogger {
  error(message: string): void;
}

export interface TelegramBotOptions {
  botToken: string;
  ownerChatId: number;
  ownerUserId?: number | null;
  store: LeadStore;
  telegramApiBase?: string;
  now?: () => Date;
  logger?: TelegramBotLogger;
  fetchImpl?: typeof fetch;
}

export interface TelegramBot {
  handleUpdate(update: unknown): Promise<void>;
}

export class InvalidTelegramUpdateError extends Error {
  constructor() {
    super("Invalid Telegram update");
    this.name = "InvalidTelegramUpdateError";
  }
}

interface ParsedMessage {
  messageId: number;
  chatId: number;
  chatType: string;
  fromId: number | null;
  fromIsBot: boolean;
  text: string | null;
  mediaGroupId: string | null;
  replyToMessageId: number | null;
  media: boolean;
  unsupportedContent: boolean;
}

interface ParsedCallback {
  id: string;
  fromId: number | null;
  fromIsBot: boolean;
  data: string | null;
  messageId: number | null;
  messageChatId: number | null;
  messageChatType: string | null;
  messageText: string | null;
}

interface LeadSnapshot {
  id: string;
  code: string;
  name: string;
  taskLabel: string;
}

interface ClientContext {
  clientChatId: number;
  lead: LeadSnapshot | null;
}

interface ParsedCommand {
  command: string;
  args: string;
}

const defaultLogger: TelegramBotLogger = {
  error: (message) => console.error(message),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function getErrorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string") return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}

function snapshotLead(lead: LeadRecord): LeadSnapshot {
  return {
    id: lead.id,
    code: lead.code,
    name: lead.name,
    taskLabel: lead.taskLabel,
  };
}

export const CLIENT_COMMANDS: TelegramBotCommand[] = [
  { command: "start", description: "Начать диалог" },
  { command: "help", description: "Как отправить сообщение" },
];

export const OWNER_COMMANDS: TelegramBotCommand[] = [
  { command: "start", description: "Проверить бота" },
  { command: "help", description: "Подсказка по ответам" },
  { command: "forget", description: "Удалить заявку или диалог" },
];

export async function configureBotCommands(
  api: TelegramApi,
  ownerChatId: number,
  logger: TelegramBotLogger = defaultLogger,
): Promise<{ defaultScope: boolean; ownerScope: boolean }> {
  const defaultResult = await api.setMyCommands({
    commands: CLIENT_COMMANDS,
    scope: { type: "default" },
  });
  if (!defaultResult.ok) {
    logger.error(
      `[telegram-bot] setMyCommands default failed: ${defaultResult.errorCode ?? "unknown"}`,
    );
  }
  const ownerResult = await api.setMyCommands({
    commands: OWNER_COMMANDS,
    scope: { type: "chat", chat_id: ownerChatId },
  });
  if (!ownerResult.ok) {
    logger.error(
      `[telegram-bot] setMyCommands owner failed: ${ownerResult.errorCode ?? "unknown"}`,
    );
  }
  return {
    defaultScope: defaultResult.ok,
    ownerScope: ownerResult.ok,
  };
}

function buildGreetingA(name: string, taskLabel: string): string {
  return `Здравствуйте, ${name}! Это студия „Style | Logic“. Мы получили вашу заявку по задаче „${taskLabel}“ и передали её специалисту. Пишите сюда вопросы и прикладывайте файлы по проекту. Сообщения из этого чата не попадают другим клиентам — диалог видите только вы и наша студия. Отвечаем лично, обычно в течение рабочего дня.`;
}

function parseCommand(text: string): ParsedCommand | null {
  if (!text.startsWith("/")) return null;
  const firstSpace = text.search(/\s/);
  const head = (firstSpace === -1 ? text : text.slice(0, firstSpace)).slice(1);
  if (!head) return null;
  const atIndex = head.indexOf("@");
  const command = (atIndex === -1 ? head : head.slice(0, atIndex)).toLowerCase();
  if (!command) return null;
  const args = firstSpace === -1 ? "" : text.slice(firstSpace).trim();
  return { command, args };
}

function hasSupportedMedia(raw: Record<string, unknown>): boolean {
  if (Array.isArray(raw.photo) && raw.photo.length > 0) return true;
  return (
    isRecord(raw.document) ||
    isRecord(raw.video) ||
    isRecord(raw.audio) ||
    isRecord(raw.voice) ||
    isRecord(raw.animation)
  );
}

function hasUnsupportedContent(raw: Record<string, unknown>): boolean {
  return UNSUPPORTED_CONTENT_KEYS.some((key) => {
    const value = raw[key];
    return value !== undefined && value !== null;
  });
}

function parseMessage(raw: unknown): ParsedMessage | null {
  if (!isRecord(raw)) return null;
  const messageId = raw.message_id;
  if (!isInteger(messageId)) return null;
  if (!isRecord(raw.chat)) return null;
  const chatId = raw.chat.id;
  const chatType = raw.chat.type;
  if (!isInteger(chatId) || typeof chatType !== "string") return null;

  const from = isRecord(raw.from) ? raw.from : null;
  const fromId = from && isInteger(from.id) ? from.id : null;
  const fromIsBot = from?.is_bot === true;

  const text = typeof raw.text === "string" && raw.text.length > 0 ? raw.text : null;
  const media = hasSupportedMedia(raw);
  const unsupportedContent = hasUnsupportedContent(raw);
  if (text === null && !media && !unsupportedContent) return null;

  const reply = isRecord(raw.reply_to_message) ? raw.reply_to_message : null;
  const replyToMessageId =
    reply && isInteger(reply.message_id) ? reply.message_id : null;
  const mediaGroupId =
    typeof raw.media_group_id === "string" && raw.media_group_id.length > 0
      ? raw.media_group_id
      : null;

  return {
    messageId,
    chatId,
    chatType,
    fromId,
    fromIsBot,
    text,
    mediaGroupId,
    replyToMessageId,
    media,
    unsupportedContent,
  };
}

function parseCallback(raw: unknown): ParsedCallback | null {
  if (!isRecord(raw)) return null;
  const id = raw.id;
  if (typeof id !== "string" || id.length === 0) return null;
  const from = isRecord(raw.from) ? raw.from : null;
  const fromId = from && isInteger(from.id) ? from.id : null;
  const fromIsBot = from?.is_bot === true;
  const data = typeof raw.data === "string" ? raw.data : null;

  const message = isRecord(raw.message) ? raw.message : null;
  const messageId =
    message && isInteger(message.message_id) ? message.message_id : null;
  const chat = message && isRecord(message.chat) ? message.chat : null;
  const messageChatId = chat && isInteger(chat.id) ? chat.id : null;
  const messageChatType =
    chat && typeof chat.type === "string" ? chat.type : null;
  const messageText =
    message && typeof message.text === "string" ? message.text : null;

  return {
    id,
    fromId,
    fromIsBot,
    data,
    messageId,
    messageChatId,
    messageChatType,
    messageText,
  };
}

function findLeadByChat(state: StoreData, chatId: number): LeadRecord | null {
  const matches = state.leads.filter((lead) => lead.telegramChatId === chatId);
  if (matches.length === 0) return null;
  matches.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return matches[0];
}

function touchRateLimit(
  state: StoreData,
  chatId: number,
  nowMs: number,
  nowIso: string,
): StoreData["rateLimits"][number] {
  let record = state.rateLimits.find((item) => item.chatId === chatId);
  if (!record) {
    record = {
      chatId,
      windowStartedAt: null,
      windowCount: 0,
      dayStartedAt: null,
      dayCount: 0,
      lastNoticeAt: null,
      updatedAt: nowIso,
      expiresAt: new Date(nowMs + RETENTION_MS.rateLimit).toISOString(),
    };
    state.rateLimits.push(record);
  }
  record.updatedAt = nowIso;
  record.expiresAt = new Date(nowMs + RETENTION_MS.rateLimit).toISOString();
  return record;
}

function consumeMinute(
  record: StoreData["rateLimits"][number],
  nowMs: number,
  nowIso: string,
): boolean {
  if (
    record.windowStartedAt === null ||
    nowMs - Date.parse(record.windowStartedAt) >= MINUTE_MS
  ) {
    record.windowStartedAt = nowIso;
    record.windowCount = 0;
  }
  record.windowCount += 1;
  return record.windowCount <= RATE_LIMIT_UPDATES_PER_MINUTE;
}

function consumeOrphanDay(
  record: StoreData["rateLimits"][number],
  nowMs: number,
  nowIso: string,
): boolean {
  if (
    record.dayStartedAt === null ||
    nowMs - Date.parse(record.dayStartedAt) >= DAY_MS
  ) {
    record.dayStartedAt = nowIso;
    record.dayCount = 0;
  }
  if (record.dayCount >= ORPHAN_FORWARDS_PER_DAY) return false;
  record.dayCount += 1;
  return true;
}

function reserveNotice(
  record: StoreData["rateLimits"][number],
  nowMs: number,
  nowIso: string,
): boolean {
  if (
    record.lastNoticeAt !== null &&
    nowMs - Date.parse(record.lastNoticeAt) < RATE_LIMIT_NOTICE_MS
  ) {
    return false;
  }
  record.lastNoticeAt = nowIso;
  return true;
}

function buildContextHeader(context: ClientContext): string {
  if (context.lead) {
    return `Заявка ${context.lead.code} · ${context.lead.name} · ${context.lead.taskLabel}`;
  }
  return "Диалог без заявки с сайта";
}

function buildDraftCardText(lead: LeadSnapshot | null): string {
  if (lead) {
    return `Черновик ответа\nКод: ${lead.code}\nИмя: ${lead.name}\nЗадача: ${lead.taskLabel}\n\nОтправить этот ответ клиенту?`;
  }
  return "Черновик ответа\nДиалог без заявки с сайта\n\nОтправить этот ответ клиенту?";
}

function buildForgetKeyboard(
  targetType: "lead" | "orphan",
  targetId: string,
): TelegramInlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: "Удалить",
          callback_data: `forget:confirm:${targetType}:${targetId}`,
        },
        {
          text: "Отмена",
          callback_data: `forget:cancel:${targetType}:${targetId}`,
        },
      ],
    ],
  };
}

function buildForgetLeadCard(code: string): string {
  return `Удалить заявку ${code}?\n\nСерверные данные заявки, привязка, маршруты и черновики будут удалены. Копии сообщений в Telegram останутся.`;
}

function buildForgetOrphanCard(): string {
  return "Удалить диалог без заявки?\n\nСерверные данные диалога, маршруты и черновики будут удалены. Копии сообщений в Telegram останутся.";
}

export function createTelegramBot(options: TelegramBotOptions): TelegramBot {
  const now = options.now ?? (() => new Date());
  const logger = options.logger ?? defaultLogger;
  const api: TelegramApi = createTelegramApi({
    botToken: options.botToken,
    apiBase: options.telegramApiBase,
    fetchImpl: options.fetchImpl,
  });
  const inFlight = new Map<number, Promise<void>>();
  const ownerUserId =
    options.ownerUserId !== null &&
    options.ownerUserId !== undefined &&
    Number.isInteger(options.ownerUserId) &&
    options.ownerUserId > 0
      ? options.ownerUserId
      : null;

  function isOwnerUser(fromId: number | null): boolean {
    if (ownerUserId !== null) return fromId === ownerUserId;
    return fromId !== null;
  }

  async function sendTo(
    chatId: number,
    text: string,
    replyMarkup?: TelegramInlineKeyboardMarkup,
  ): Promise<number | null> {
    const result = await api.sendMessage({ chatId, text, replyMarkup });
    if (!result.ok) {
      logger.error(`[telegram-bot] sendMessage failed: ${result.errorCode ?? "unknown"}`);
      return null;
    }
    return result.result?.message_id ?? null;
  }

  async function answerCallback(
    callbackQueryId: string,
    text?: string,
  ): Promise<void> {
    const result = await api.answerCallbackQuery({ callbackQueryId, text });
    if (!result.ok) {
      logger.error(`[telegram-bot] answerCallbackQuery failed: ${result.errorCode ?? "unknown"}`);
    }
  }

  async function editCard(
    chatId: number,
    messageId: number | null,
    text: string,
  ): Promise<void> {
    if (messageId === null) return;
    const result = await api.editMessageText({
      chatId,
      messageId,
      text,
      replyMarkup: { inline_keyboard: [] },
    });
    if (!result.ok) {
      logger.error(`[telegram-bot] editMessageText failed: ${result.errorCode ?? "unknown"}`);
    }
  }

  async function addRoute(
    ownerMessageId: number,
    context: ClientContext,
    kind: RouteKind,
    createdAt: string,
  ): Promise<void> {
    await options.store.update((state) => {
      state.routes = state.routes.filter(
        (route) => route.ownerMessageId !== ownerMessageId,
      );
      const route: RouteRecord = {
        ownerMessageId,
        leadId: context.lead?.id ?? null,
        clientChatId: context.clientChatId,
        kind,
        createdAt,
      };
      state.routes.push(route);
    });
  }

  async function consumeClientMinute(
    chatId: number,
    nowDate: Date,
  ): Promise<{ allowed: boolean; noticeAllowed: boolean }> {
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    return options.store.update((state) => {
      const record = touchRateLimit(state, chatId, nowMs, nowIso);
      const allowed = consumeMinute(record, nowMs, nowIso);
      if (allowed) return { allowed: true, noticeAllowed: false };
      return {
        allowed: false,
        noticeAllowed: reserveNotice(record, nowMs, nowIso),
      };
    });
  }

  async function forwardText(
    msg: ParsedMessage,
    context: ClientContext,
    createdAt: string,
  ): Promise<void> {
    const text = `${buildContextHeader(context)}\n\n${msg.text ?? ""}`;
    const ownerMessageId = await sendTo(options.ownerChatId, text);
    if (ownerMessageId !== null) {
      await addRoute(ownerMessageId, context, "client_text", createdAt);
    }
  }

  async function forwardMedia(
    msg: ParsedMessage,
    context: ClientContext,
    createdAt: string,
  ): Promise<void> {
    const header = `${buildContextHeader(context)}\n\nМедиа от клиента`;
    const headerMessageId = await sendTo(options.ownerChatId, header);
    if (headerMessageId === null) return;
    await addRoute(headerMessageId, context, "client_media_header", createdAt);

    const copyResult = await api.copyMessage({
      chatId: options.ownerChatId,
      fromChatId: msg.chatId,
      messageId: msg.messageId,
    });
    if (!copyResult.ok || copyResult.result?.message_id == null) {
      logger.error(`[telegram-bot] copyMessage failed: ${copyResult.errorCode ?? "unknown"}`);
      return;
    }
    await addRoute(copyResult.result.message_id, context, "client_media", createdAt);
  }

  async function forwardUnsupported(
    msg: ParsedMessage,
    context: ClientContext,
    createdAt: string,
  ): Promise<void> {
    await sendTo(msg.chatId, UNSUPPORTED_CLIENT_TEXT);
    const ownerText = `${buildContextHeader(context)}\n\nКлиент отправил неподдерживаемый тип сообщения. Ответьте на это сообщение, чтобы ответить клиенту.`;
    const ownerMessageId = await sendTo(options.ownerChatId, ownerText);
    if (ownerMessageId !== null) {
      await addRoute(ownerMessageId, context, "client_notice", createdAt);
    }
  }

  async function handleClientStart(
    msg: ParsedMessage,
    args: string,
    nowDate: Date,
  ): Promise<void> {
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    if (args.length > 0) {
      const token = args.split(/\s+/)[0] ?? "";
      const outcome = await options.store.update((state) => {
        const record = touchRateLimit(state, msg.chatId, nowMs, nowIso);
        if (!consumeMinute(record, nowMs, nowIso)) {
          return {
            kind: "limited" as const,
            noticeAllowed: reserveNotice(record, nowMs, nowIso),
          };
        }
        if (!START_TOKEN_PATTERN.test(token)) return { kind: "reject" as const };
        const tokenHash = hashStartToken(token);
        const lead = state.leads.find((item) => item.tokenHash === tokenHash);
        if (!lead) return { kind: "reject" as const };
        if (lead.telegramChatId === msg.chatId) {
          return { kind: "same_chat" as const };
        }
        if (
          lead.telegramChatId !== null ||
          lead.tokenUsedAt !== null ||
          lead.ownerDeliveryStatus !== "sent"
        ) {
          return { kind: "reject" as const };
        }
        if (
          lead.tokenExpiresAt === null ||
          Date.parse(lead.tokenExpiresAt) <= nowMs
        ) {
          return { kind: "reject" as const };
        }
        lead.telegramChatId = msg.chatId;
        lead.boundAt = nowIso;
        lead.tokenUsedAt = nowIso;
        return { kind: "bound" as const, lead: snapshotLead(lead) };
      });

      if (outcome.kind === "limited") {
        if (outcome.noticeAllowed) await sendTo(msg.chatId, RATE_LIMIT_TEXT);
        return;
      }
      if (outcome.kind === "reject") {
        await sendTo(msg.chatId, TOKEN_REJECT_TEXT);
        return;
      }
      if (outcome.kind === "same_chat") {
        await sendTo(msg.chatId, ACTIVE_DIALOG_TEXT);
        return;
      }
      await sendTo(
        msg.chatId,
        buildGreetingA(outcome.lead.name, outcome.lead.taskLabel),
      );
      await sendTo(
        options.ownerChatId,
        `Клиент перешёл в бот: ${outcome.lead.code} · ${outcome.lead.name} · ${outcome.lead.taskLabel}`,
      );
      return;
    }

    const outcome = await options.store.update((state) => {
      const record = touchRateLimit(state, msg.chatId, nowMs, nowIso);
      if (!consumeMinute(record, nowMs, nowIso)) {
        return {
          kind: "limited" as const,
          noticeAllowed: reserveNotice(record, nowMs, nowIso),
        };
      }
      if (findLeadByChat(state, msg.chatId)) {
        return { kind: "bound" as const };
      }
      const existing = state.orphans.find((item) => item.chatId === msg.chatId);
      if (existing) {
        existing.lastActivityAt = nowIso;
        existing.expiresAt = new Date(nowMs + RETENTION_MS.orphan).toISOString();
      } else {
        state.orphans.push({
          chatId: msg.chatId,
          createdAt: nowIso,
          lastActivityAt: nowIso,
          expiresAt: new Date(nowMs + RETENTION_MS.orphan).toISOString(),
        });
      }
      return { kind: "orphan" as const };
    });

    if (outcome.kind === "limited") {
      if (outcome.noticeAllowed) await sendTo(msg.chatId, RATE_LIMIT_TEXT);
      return;
    }
    if (outcome.kind === "bound") {
      await sendTo(msg.chatId, ACTIVE_DIALOG_TEXT);
      return;
    }
    await sendTo(msg.chatId, GREETING_V_TEXT);
  }

  async function handleClientMessage(
    msg: ParsedMessage,
    nowDate: Date,
  ): Promise<void> {
    const command = msg.text ? parseCommand(msg.text) : null;
    if (command) {
      if (command.command === "start") {
        await handleClientStart(msg, command.args, nowDate);
        return;
      }
      const limit = await consumeClientMinute(msg.chatId, nowDate);
      if (!limit.allowed) {
        if (limit.noticeAllowed) await sendTo(msg.chatId, RATE_LIMIT_TEXT);
        return;
      }
      if (command.command === "help") {
        await sendTo(msg.chatId, CLIENT_HELP_TEXT);
      } else {
        await sendTo(msg.chatId, CLIENT_UNKNOWN_COMMAND_TEXT);
      }
      return;
    }

    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const outcome = await options.store.update((state) => {
      const record = touchRateLimit(state, msg.chatId, nowMs, nowIso);
      if (!consumeMinute(record, nowMs, nowIso)) {
        return {
          kind: "minute_limited" as const,
          noticeAllowed: reserveNotice(record, nowMs, nowIso),
        };
      }

      const lead = findLeadByChat(state, msg.chatId);
      if (!lead) {
        const orphan = state.orphans.find((item) => item.chatId === msg.chatId);
        if (!orphan) {
          return {
            kind: "unknown_chat" as const,
            noticeAllowed: reserveNotice(record, nowMs, nowIso),
          };
        }
        if (!consumeOrphanDay(record, nowMs, nowIso)) {
          return {
            kind: "orphan_day_limited" as const,
            noticeAllowed: reserveNotice(record, nowMs, nowIso),
          };
        }
        orphan.lastActivityAt = nowIso;
        orphan.expiresAt = new Date(nowMs + RETENTION_MS.orphan).toISOString();
        return {
          kind: "ok" as const,
          context: { clientChatId: msg.chatId, lead: null },
        };
      }

      return {
        kind: "ok" as const,
        context: { clientChatId: msg.chatId, lead: snapshotLead(lead) },
      };
    });

    if (outcome.kind === "minute_limited") {
      if (outcome.noticeAllowed) await sendTo(msg.chatId, RATE_LIMIT_TEXT);
      return;
    }
    if (outcome.kind === "unknown_chat") {
      if (outcome.noticeAllowed) await sendTo(msg.chatId, FORM_HINT_TEXT);
      return;
    }
    if (outcome.kind === "orphan_day_limited") {
      if (outcome.noticeAllowed) await sendTo(msg.chatId, ORPHAN_LIMIT_TEXT);
      return;
    }

    if (msg.media) {
      await forwardMedia(msg, outcome.context, nowIso);
    } else if (msg.text !== null) {
      await forwardText(msg, outcome.context, nowIso);
    } else if (msg.unsupportedContent) {
      await forwardUnsupported(msg, outcome.context, nowIso);
    }
  }

  async function handleForgetCommand(
    msg: ParsedMessage,
    args: string,
  ): Promise<void> {
    const codeArg = args.split(/\s+/)[0]?.trim() ?? "";
    if (codeArg.length > 0) {
      const code = codeArg.toUpperCase();
      const lead = await options.store.read(
        (state) =>
          state.leads.find((item) => item.code.toUpperCase() === code) ?? null,
      );
      if (!lead) {
        await sendTo(options.ownerChatId, FORGET_NOT_FOUND_TEXT);
        return;
      }
      await sendTo(
        options.ownerChatId,
        buildForgetLeadCard(lead.code),
        buildForgetKeyboard("lead", lead.id),
      );
      return;
    }

    if (msg.replyToMessageId !== null) {
      const target = await options.store.read((state) => {
        const route = state.routes.find(
          (item) => item.ownerMessageId === msg.replyToMessageId,
        );
        if (!route) return null;
        if (route.leadId !== null) {
          const lead = state.leads.find((item) => item.id === route.leadId);
          return lead
            ? { kind: "lead" as const, id: lead.id, code: lead.code }
            : { kind: "missing" as const };
        }
        const orphan = state.orphans.find(
          (item) => item.chatId === route.clientChatId,
        );
        return orphan
          ? { kind: "orphan" as const, chatId: orphan.chatId }
          : { kind: "missing" as const };
      });

      if (!target) {
        await sendTo(options.ownerChatId, OWNER_REPLY_HINT);
        return;
      }
      if (target.kind === "missing") {
        await sendTo(options.ownerChatId, FORGET_ALREADY_TEXT);
        return;
      }
      if (target.kind === "lead") {
        await sendTo(
          options.ownerChatId,
          buildForgetLeadCard(target.code),
          buildForgetKeyboard("lead", target.id),
        );
        return;
      }
      await sendTo(
        options.ownerChatId,
        buildForgetOrphanCard(),
        buildForgetKeyboard("orphan", String(target.chatId)),
      );
      return;
    }

    await sendTo(options.ownerChatId, FORGET_USAGE_TEXT);
  }

  async function handleOwnerMessage(
    msg: ParsedMessage,
    nowDate: Date,
  ): Promise<void> {
    const command = msg.text ? parseCommand(msg.text) : null;
    if (command) {
      if (command.command === "start") {
        await sendTo(options.ownerChatId, OWNER_START_TEXT);
        return;
      }
      if (command.command === "forget") {
        await handleForgetCommand(msg, command.args);
        return;
      }
      await sendTo(options.ownerChatId, OWNER_HELP_TEXT);
      return;
    }

    if (msg.mediaGroupId !== null) {
      await sendTo(options.ownerChatId, OWNER_ALBUM_HINT);
      return;
    }
    if (!msg.text && !msg.media) {
      await sendTo(options.ownerChatId, OWNER_REPLY_UNSUPPORTED_TEXT);
      return;
    }
    if (msg.replyToMessageId === null) {
      await sendTo(options.ownerChatId, OWNER_REPLY_HINT);
      return;
    }

    const nowIso = nowDate.toISOString();
    const outcome = await options.store.update((state) => {
      const route = state.routes.find(
        (item) => item.ownerMessageId === msg.replyToMessageId,
      );
      if (!route) return { kind: "no_route" as const };

      let targetLead: LeadSnapshot | null = null;
      if (route.leadId !== null) {
        const lead = state.leads.find((item) => item.id === route.leadId);
        if (!lead) return { kind: "no_route" as const };
        targetLead = snapshotLead(lead);
      } else {
        const orphan = state.orphans.find(
          (item) => item.chatId === route.clientChatId,
        );
        if (!orphan) return { kind: "no_route" as const };
      }

      const draft: DraftRecord = {
        id: randomUUID(),
        leadId: route.leadId,
        clientChatId: route.clientChatId,
        ownerChatId: options.ownerChatId,
        ownerSourceMessageId: msg.messageId,
        cardMessageId: null,
        state: "pending",
        createdAt: nowIso,
        expiresAt: new Date(
          nowDate.getTime() + RETENTION_MS.draft,
        ).toISOString(),
        decidedAt: null,
        errorCode: null,
      };
      state.drafts.push(draft);
      return { kind: "draft" as const, draftId: draft.id, targetLead };
    });

    if (outcome.kind === "no_route") {
      await sendTo(options.ownerChatId, OWNER_REPLY_HINT);
      return;
    }

    const cardMessageId = await sendTo(
      options.ownerChatId,
      buildDraftCardText(outcome.targetLead),
      {
        inline_keyboard: [
          [
            {
              text: "Отправить",
              callback_data: `draft:send:${outcome.draftId}`,
            },
            {
              text: "Отменить",
              callback_data: `draft:cancel:${outcome.draftId}`,
            },
          ],
        ],
      },
    );

    if (cardMessageId !== null) {
      await options.store.update((state) => {
        const draft = state.drafts.find((item) => item.id === outcome.draftId);
        if (draft && draft.state === "pending") {
          draft.cardMessageId = cardMessageId;
        }
      });
    }
  }

  async function handleDraftSendCallback(
    callback: ParsedCallback,
    draftId: string,
    nowDate: Date,
  ): Promise<void> {
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const outcome = await options.store.update((state) => {
      const draft = state.drafts.find((item) => item.id === draftId);
      if (!draft) return { kind: "missing" as const };
      if (draft.state !== "pending") {
        return { kind: "state" as const, state: draft.state };
      }
      if (Date.parse(draft.expiresAt) <= nowMs) {
        return { kind: "missing" as const };
      }
      draft.state = "sending";
      draft.decidedAt = nowIso;
      return {
        kind: "sending" as const,
        draft: {
          id: draft.id,
          clientChatId: draft.clientChatId,
          ownerChatId: draft.ownerChatId,
          ownerSourceMessageId: draft.ownerSourceMessageId,
          cardMessageId: draft.cardMessageId,
        },
      };
    });

    if (outcome.kind === "missing") {
      await answerCallback(callback.id, DRAFT_EXPIRED_TEXT);
      return;
    }
    if (outcome.kind === "state") {
      if (outcome.state === "sending") {
        await answerCallback(callback.id, "Уже отправляется");
      } else if (outcome.state === "sent") {
        await answerCallback(callback.id, "Уже отправлено");
      } else if (outcome.state === "cancelled") {
        await answerCallback(callback.id, "Черновик отменён");
      } else {
        await answerCallback(
          callback.id,
          "Черновик не доставлен, ответьте на сообщение заново",
        );
      }
      return;
    }

    const draft = outcome.draft;
    const copyResult = await api.copyMessage({
      chatId: draft.clientChatId,
      fromChatId: draft.ownerChatId,
      messageId: draft.ownerSourceMessageId,
    });
    const cardMessageId = draft.cardMessageId ?? callback.messageId;

    if (copyResult.ok) {
      await options.store.update((state) => {
        const stored = state.drafts.find((item) => item.id === draft.id);
        if (!stored) return;
        stored.state = "sent";
        stored.errorCode = null;
        stored.decidedAt = nowIso;
      });
      await editCard(options.ownerChatId, cardMessageId, "Отправлено");
      await answerCallback(callback.id, "Отправлено");
      return;
    }

    const errorCode = copyResult.errorCode ?? "unknown";
    await options.store.update((state) => {
      const stored = state.drafts.find((item) => item.id === draft.id);
      if (!stored) return;
      stored.state = "failed";
      stored.errorCode = errorCode;
      stored.decidedAt = nowIso;
    });
    logger.error(`[telegram-bot] client delivery failed: ${errorCode}`);
    await editCard(
      options.ownerChatId,
      cardMessageId,
      `Не доставлено: ${errorCode}\nОтветьте на исходное сообщение клиента ещё раз, чтобы повторить.`,
    );
    await answerCallback(callback.id, `Не доставлено: ${errorCode}`);
  }

  async function handleDraftCancelCallback(
    callback: ParsedCallback,
    draftId: string,
    nowDate: Date,
  ): Promise<void> {
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const outcome = await options.store.update((state) => {
      const draft = state.drafts.find((item) => item.id === draftId);
      if (!draft) return { kind: "missing" as const };
      if (draft.state === "pending") {
        if (Date.parse(draft.expiresAt) <= nowMs) {
          return { kind: "missing" as const };
        }
        draft.state = "cancelled";
        draft.decidedAt = nowIso;
        return {
          kind: "cancelled" as const,
          cardMessageId: draft.cardMessageId,
        };
      }
      return {
        kind: "state" as const,
        state: draft.state,
        cardMessageId: draft.cardMessageId,
      };
    });

    if (outcome.kind === "missing") {
      await answerCallback(callback.id, DRAFT_EXPIRED_TEXT);
      return;
    }
    if (outcome.kind === "cancelled") {
      await editCard(
        options.ownerChatId,
        outcome.cardMessageId ?? callback.messageId,
        "Отменено",
      );
      await answerCallback(callback.id, "Отменено");
      return;
    }
    if (outcome.state === "sending") {
      await answerCallback(callback.id, "Уже отправляется");
    } else if (outcome.state === "sent") {
      await answerCallback(callback.id, "Уже отправлено");
    } else if (outcome.state === "failed") {
      await answerCallback(callback.id, "Черновик не доставлен");
    } else {
      await answerCallback(callback.id, "Черновик уже отменён");
    }
  }

  async function handleForgetCallback(
    callback: ParsedCallback,
    data: string,
  ): Promise<void> {
    const parts = data.split(":");
    const action = parts[1];
    const targetType = parts[2];
    const targetId = parts.slice(3).join(":");
    if (
      parts[0] !== "forget" ||
      (action !== "confirm" && action !== "cancel") ||
      (targetType !== "lead" && targetType !== "orphan") ||
      targetId.length === 0
    ) {
      await answerCallback(callback.id, "Неизвестное действие");
      return;
    }

    if (action === "cancel") {
      await editCard(options.ownerChatId, callback.messageId, "Удаление отменено.");
      await answerCallback(callback.id, "Отмена");
      return;
    }

    if (targetType === "lead") {
      const result = await options.store.update((state) => {
        const lead = state.leads.find((item) => item.id === targetId);
        if (!lead) return { removed: false, code: null as string | null };
        const code = lead.code;
        const clientChatId = lead.telegramChatId;
        state.leads = state.leads.filter((item) => item.id !== targetId);
        state.routes = state.routes.filter((item) => item.leadId !== targetId);
        state.drafts = state.drafts.filter((item) => item.leadId !== targetId);
        state.idempotency = state.idempotency.filter(
          (item) => item.leadId !== targetId,
        );
        state.spamBlocks = state.spamBlocks.filter(
          (item) => item.sourceLeadId !== targetId,
        );
        if (
          clientChatId !== null &&
          !state.leads.some((item) => item.telegramChatId === clientChatId) &&
          !state.orphans.some((item) => item.chatId === clientChatId)
        ) {
          state.rateLimits = state.rateLimits.filter(
            (item) => item.chatId !== clientChatId,
          );
        }
        return { removed: true, code };
      });
      await editCard(
        options.ownerChatId,
        callback.messageId,
        result.removed && result.code
          ? `Заявка ${result.code} удалена.`
          : "Заявка уже удалена.",
      );
      await answerCallback(
        callback.id,
        result.removed ? "Заявка удалена" : "Заявка уже удалена",
      );
      return;
    }

    const chatId = Number(targetId);
    if (!Number.isInteger(chatId)) {
      await answerCallback(callback.id, "Неизвестное действие");
      return;
    }
    const removed = await options.store.update((state) => {
      const exists = state.orphans.some((item) => item.chatId === chatId);
      state.orphans = state.orphans.filter((item) => item.chatId !== chatId);
      state.routes = state.routes.filter(
        (item) => !(item.leadId === null && item.clientChatId === chatId),
      );
      state.drafts = state.drafts.filter(
        (item) => !(item.leadId === null && item.clientChatId === chatId),
      );
      if (!state.leads.some((item) => item.telegramChatId === chatId)) {
        state.rateLimits = state.rateLimits.filter(
          (item) => item.chatId !== chatId,
        );
      }
      return exists;
    });
    await editCard(
      options.ownerChatId,
      callback.messageId,
      removed ? "Диалог без заявки удалён." : "Диалог уже удалён.",
    );
    await answerCallback(
      callback.id,
      removed ? "Диалог удалён" : "Диалог уже удалён",
    );
  }

  async function handleBlockCallback(
    callback: ParsedCallback,
    leadId: string,
    nowDate: Date,
  ): Promise<void> {
    if (!/^[A-Za-z0-9-]{8,64}$/.test(leadId)) {
      await answerCallback(callback.id, "Неизвестное действие");
      return;
    }
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const expiresAt = new Date(nowMs + RETENTION_MS.spamBlock).toISOString();
    const result = await options.store.update((state) => {
      const lead = state.leads.find((item) => item.id === leadId);
      if (!lead) return { kind: "missing" as const };
      const entries: Array<{ kind: "contact" | "comment"; valueHash: string }> = [
        {
          kind: "contact",
          valueHash: hashSpamValue(
            options.botToken,
            "contact",
            normalizeContact(lead.contact),
          ),
        },
      ];
      const pattern = normalizeCommentPattern(lead.comment);
      if (pattern) {
        entries.push({
          kind: "comment",
          valueHash: hashSpamValue(options.botToken, "comment", pattern),
        });
      }
      const alreadyBlocked = entries.every((entry) =>
        state.spamBlocks.some(
          (block) =>
            block.kind === entry.kind &&
            block.valueHash === entry.valueHash &&
            block.sourceLeadId === lead.id &&
            Date.parse(block.expiresAt) > nowMs,
        ),
      );
      if (!alreadyBlocked) {
        state.spamBlocks = state.spamBlocks.filter(
          (block) =>
            !entries.some(
              (entry) =>
                entry.kind === block.kind && entry.valueHash === block.valueHash,
            ),
        );
        for (const entry of entries) {
          state.spamBlocks.push({
            id: randomUUID(),
            kind: entry.kind,
            valueHash: entry.valueHash,
            source: "owner",
            sourceLeadId: lead.id,
            createdAt: nowIso,
            expiresAt,
          });
        }
      }
      return { kind: "blocked" as const, code: lead.code, alreadyBlocked };
    });

    if (result.kind === "missing") {
      await answerCallback(callback.id, "Заявка не найдена");
      return;
    }

    const baseText =
      callback.messageText ?? `Заявка ${result.code}`;
    const nextText = baseText.includes("Заблокировано.")
      ? baseText
      : `${baseText}\n\nЗаблокировано.`;
    await editCard(options.ownerChatId, callback.messageId, nextText);
    await answerCallback(
      callback.id,
      result.alreadyBlocked ? "Уже заблокировано" : "Отправитель заблокирован",
    );
  }

  async function handleCallback(
    raw: unknown,
    nowDate: Date,
  ): Promise<void> {
    const callback = parseCallback(raw);
    if (!callback) return;
    if (callback.fromIsBot) return;
    if (!isOwnerUser(callback.fromId)) return;
    if (
      callback.messageChatId !== null &&
      callback.messageChatId !== options.ownerChatId
    ) {
      return;
    }

    const data = callback.data ?? "";
    if (data.startsWith("draft:send:")) {
      await handleDraftSendCallback(
        callback,
        data.slice("draft:send:".length),
        nowDate,
      );
      return;
    }
    if (data.startsWith("draft:cancel:")) {
      await handleDraftCancelCallback(
        callback,
        data.slice("draft:cancel:".length),
        nowDate,
      );
      return;
    }
    if (data.startsWith("forget:")) {
      await handleForgetCallback(callback, data);
      return;
    }
    if (data.startsWith("block:")) {
      await handleBlockCallback(callback, data.slice("block:".length), nowDate);
      return;
    }
    await answerCallback(callback.id, "Неизвестное действие");
  }

  async function handleMessage(
    raw: unknown,
    nowDate: Date,
  ): Promise<void> {
    const msg = parseMessage(raw);
    if (!msg) return;
    if (msg.fromIsBot) return;
    if (msg.chatId === options.ownerChatId) {
      if (!isOwnerUser(msg.fromId)) return;
      await handleOwnerMessage(msg, nowDate);
      return;
    }
    if (msg.chatType !== "private") return;
    if (
      ownerUserId !== null &&
      msg.chatId === ownerUserId &&
      msg.fromId === ownerUserId
    ) {
      await handleOwnerMessage(msg, nowDate);
      return;
    }
    await handleClientMessage(msg, nowDate);
  }

  async function handleDuplicate(update: Record<string, unknown>): Promise<void> {
    const rawCallback = update.callback_query;
    if (isRecord(rawCallback) && typeof rawCallback.id === "string") {
      await answerCallback(rawCallback.id);
    }
  }

  async function processUpdate(update: Record<string, unknown>, updateId: number): Promise<void> {
    const nowDate = now();
    const nowMs = nowDate.getTime();
    const duplicate = await options.store.read((state) =>
      state.processedUpdates.some(
        (item) => item.updateId === updateId && Date.parse(item.expiresAt) > nowMs,
      ),
    );
    if (duplicate) {
      await handleDuplicate(update);
      return;
    }

    if (isRecord(update.callback_query)) {
      await handleCallback(update.callback_query, nowDate);
    } else if (isRecord(update.message)) {
      await handleMessage(update.message, nowDate);
    }

    await options.store.update((state) => {
      state.processedUpdates = state.processedUpdates.filter(
        (item) => item.updateId !== updateId,
      );
      state.processedUpdates.push({
        updateId,
        processedAt: nowDate.toISOString(),
        expiresAt: new Date(nowMs + RETENTION_MS.processedUpdate).toISOString(),
      });
    });
  }

  async function handleUpdate(update: unknown): Promise<void> {
    if (!isRecord(update) || !isInteger(update.update_id)) {
      throw new InvalidTelegramUpdateError();
    }
    const updateId = update.update_id;
    const pending = inFlight.get(updateId);
    if (pending) return pending;
    const promise = processUpdate(update, updateId).finally(() => {
      inFlight.delete(updateId);
    });
    inFlight.set(updateId, promise);
    return promise;
  }

  return { handleUpdate };
}

export interface CleanupTimerOptions {
  intervalMs?: number;
  logger?: TelegramBotLogger;
}

export function startCleanupTimer(
  store: LeadStore,
  options: CleanupTimerOptions = {},
): ReturnType<typeof setInterval> {
  const intervalMs = options.intervalMs ?? TELEGRAM_CLEANUP_INTERVAL_MS;
  const logger = options.logger ?? defaultLogger;
  const timer = setInterval(() => {
    void store.cleanup().catch((error: unknown) => {
      logger.error(`[telegram-bot] cleanup failed: ${getErrorCode(error)}`);
    });
  }, intervalMs);
  timer.unref();
  return timer;
}

let sharedCleanupTimer: ReturnType<typeof setInterval> | null = null;

export function ensureCleanupTimer(
  store: LeadStore,
  options: CleanupTimerOptions = {},
): ReturnType<typeof setInterval> {
  if (!sharedCleanupTimer) {
    sharedCleanupTimer = startCleanupTimer(store, options);
  }
  return sharedCleanupTimer;
}
