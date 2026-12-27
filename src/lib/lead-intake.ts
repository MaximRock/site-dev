import { randomInt, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { leadTaskLabel } from "../data/lead.ts";
import {
  AUDIT_PROBLEM_OPTIONS,
  BUDGET_OPTIONS,
  HAS_SITE_OPTIONS,
  LEAD_KIND_LABELS,
  LEAD_KIND_TASK_LABELS,
  QUIZ_QUESTIONS,
  SITE_TASK_OPTIONS,
  TIMING_OPTIONS,
  featureLabels,
  isLeadKind,
  leadOptionLabel,
  normalizeFeatureValues,
  type LeadDetail,
  type LeadKind,
  type LeadOption,
} from "../data/lead-forms.ts";
import { normalizeSiteUrl } from "./lead-url.ts";
import { RETENTION_MS } from "./lead-store.ts";
import type { LeadRecord, LeadStore, OwnerDeliveryStatus } from "./lead-store.ts";
import {
  assessSpam,
  hashSpamValue,
  normalizeCommentPattern,
  normalizeContact,
  type SpamAssessment,
} from "./lead-anti-spam.ts";
import {
  buildTelegramStartUrl,
  createStartToken,
  hashStartToken,
} from "./lead-token.ts";

export const LEAD_HONEYPOT_FIELD = "website";
export const LEAD_FORM_STARTED_FIELD = "formStartedAt";
export const LEAD_IDEMPOTENCY_FIELD = "idempotencyKey";

const LEAD_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const LEAD_CODE_LENGTH = 6;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const FAST_SUBMIT_THRESHOLD_MS = 2000;
const DUPLICATE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_NAME_LENGTH = 100;
const MAX_CONTACT_LENGTH = 120;
const MAX_COMMENT_LENGTH = 2000;
const MAX_TASK_LENGTH = 64;
const MAX_SPHERE_LENGTH = 200;
const MAX_DETAIL_TOTAL_LENGTH = 1200;
const MAX_OWNER_TEXT_LENGTH = 4096;
const MAX_USER_AGENT_LENGTH = 300;
const MAX_REFERER_LENGTH = 500;
const TELEGRAM_API_DEFAULT_BASE = "https://api.telegram.org";
const TELEGRAM_REQUEST_TIMEOUT_MS = 8000;

export interface LeadIntakeLogger {
  error(message: string): void;
  warn?(message: string): void;
}

export interface LeadRequestContext {
  ip?: string | null;
  userAgent?: string | null;
  referer?: string | null;
}

export interface LeadIntakeOptions {
  botToken: string;
  ownerChatId: number;
  store: LeadStore;
  telegramApiBase?: string;
  now?: () => Date;
  logger?: LeadIntakeLogger;
  fetchImpl?: typeof fetch;
}

export interface LeadIntakeResponseBody {
  ok: boolean;
  message?: string;
  telegramStartUrl?: string | null;
}

export interface LeadIntakeResult {
  status: number;
  body: LeadIntakeResponseBody;
}

export interface LeadIntake {
  handle(payload: unknown, context?: LeadRequestContext): Promise<LeadIntakeResult>;
}

interface IntakeInput {
  kind: LeadKind;
  kindLabel: string | null;
  details: LeadDetail[];
  name: string;
  contact: string;
  task: string;
  taskLabel: string;
  taskKnown: boolean;
  comment: string;
  consent: boolean;
  clientKey: string | null;
  formStartedAt: string | null;
  formStartedAtProvided: boolean;
  suspiciouslyFast: boolean;
  requestNow: Date;
  ipHash: string | null;
  userAgent: string | null;
  referer: string | null;
}

interface OwnerMessageData {
  leadId: string;
  kind: LeadKind;
  kindLabel: string | null;
  details: LeadDetail[];
  name: string;
  contact: string;
  taskLabel: string;
  comment: string;
  consent: boolean;
  code: string;
  suspiciouslyFast: boolean;
  possibleSpam: boolean;
}

interface TelegramResult {
  ok: boolean;
  errorCode: string | null;
}

const defaultLogger: LeadIntakeLogger = {
  error: (message) => console.error(message),
  warn: (message) => console.warn(message),
};

const unavailableBody: LeadIntakeResponseBody = {
  ok: false,
  message: "Отправка заявок временно недоступна",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}

function getErrorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string") return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}

function toIso(date: Date): string {
  return date.toISOString();
}

function plusMs(date: Date, ms: number): string {
  return new Date(date.getTime() + ms).toISOString();
}

function cleanRequestText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLength);
}

function parseClientIp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !isIP(trimmed)) return null;
  return trimmed;
}

function generateLeadCode(existingCodes: Set<string>): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    let suffix = "";
    for (let index = 0; index < LEAD_CODE_LENGTH; index += 1) {
      const charIndex = randomInt(0, LEAD_CODE_ALPHABET.length);
      suffix += LEAD_CODE_ALPHABET[charIndex];
    }
    const code = `SL-${suffix}`;
    if (!existingCodes.has(code)) return code;
  }
  throw new Error("lead-code-generation-failed");
}

function buildOwnerText(data: OwnerMessageData): string {
  let lines: string[];
  if (data.kind === "site") {
    lines = [
      "Новая заявка",
      "",
      `Задача: ${data.taskLabel}`,
      `Имя: ${data.name}`,
      `Контакт: ${data.contact}`,
      `Комментарий: ${data.comment || "не указано"}`,
      `Согласие: ${data.consent ? "да" : "нет"}`,
      `Код заявки: ${data.code}`,
    ];
  } else {
    lines = [
      data.kindLabel ? `Новая заявка · ${data.kindLabel}` : "Новая заявка",
      "",
    ];
    for (const detail of data.details) {
      lines.push(`${detail.label}: ${detail.value}`);
    }
    lines.push(
      "",
      `Имя: ${data.name}`,
      `Контакт: ${data.contact}`,
      `Комментарий: ${data.comment || "не указано"}`,
      `Согласие: ${data.consent ? "да" : "нет"}`,
      `Код заявки: ${data.code}`,
    );
  }
  if (data.possibleSpam) {
    lines.push("Возможный спам: да");
  }
  if (data.suspiciouslyFast) {
    lines.push("Подозрительно быстрая отправка: да");
  }
  const text = lines.join("\n");
  return text.length > MAX_OWNER_TEXT_LENGTH
    ? text.slice(0, MAX_OWNER_TEXT_LENGTH)
    : text;
}

interface ParsedKindFields {
  kindLabel: string;
  taskLabel: string;
  details: LeadDetail[];
}

type ParseFieldsResult =
  | { ok: true; fields: ParsedKindFields }
  | { ok: false; message: string };

function detailsTotalLength(details: readonly LeadDetail[]): number {
  return details.reduce((total, item) => total + item.label.length + item.value.length, 0);
}

function finishFields(
  kindLabel: string,
  taskLabel: string,
  details: LeadDetail[],
): ParseFieldsResult {
  if (detailsTotalLength(details) > MAX_DETAIL_TOTAL_LENGTH) {
    return { ok: false, message: "Слишком длинное значение поля" };
  }
  return { ok: true, fields: { kindLabel, taskLabel, details } };
}

function requiredOptionLabel(
  value: unknown,
  options: readonly LeadOption[],
): { ok: true; label: string } | { ok: false; message: string } {
  if (value === undefined || value === null || value === "") {
    return { ok: false, message: "Заполнены не все обязательные поля" };
  }
  const label = leadOptionLabel(options, value);
  if (!label) return { ok: false, message: "Некорректный запрос" };
  return { ok: true, label };
}

function optionalOptionLabel(
  value: unknown,
  options: readonly LeadOption[],
): { ok: true; label: string | null } | { ok: false; message: string } {
  if (value === undefined || value === null || value === "") {
    return { ok: true, label: null };
  }
  const label = leadOptionLabel(options, value);
  if (!label) return { ok: false, message: "Некорректный запрос" };
  return { ok: true, label };
}

function parseAuditFields(payload: Record<string, unknown>): ParseFieldsResult {
  const siteUrl = normalizeSiteUrl(payload.siteUrl);
  if (!siteUrl.ok) return { ok: false, message: siteUrl.error };
  const details: LeadDetail[] = [{ label: "Сайт", value: siteUrl.url }];
  const problem = optionalOptionLabel(payload.problem, AUDIT_PROBLEM_OPTIONS);
  if (!problem.ok) return problem;
  if (problem.label) {
    details.push({ label: "Проблема", value: problem.label });
  }
  return finishFields(
    LEAD_KIND_LABELS.audit,
    LEAD_KIND_TASK_LABELS.audit,
    details,
  );
}

function parseSelectionFields(payload: Record<string, unknown>): ParseFieldsResult {
  if (typeof payload.sphere !== "string" || !payload.sphere.trim()) {
    return { ok: false, message: "Заполнены не все обязательные поля" };
  }
  const sphere = payload.sphere.trim();
  if (sphere.length > MAX_SPHERE_LENGTH) {
    return { ok: false, message: "Слишком длинное значение поля" };
  }
  const siteTask = requiredOptionLabel(payload.siteTask, SITE_TASK_OPTIONS);
  if (!siteTask.ok) return siteTask;

  const details: LeadDetail[] = [
    { label: "Сфера деятельности", value: sphere },
    { label: "Задача сайта", value: siteTask.label },
  ];

  const hasSite = optionalOptionLabel(payload.hasSite, HAS_SITE_OPTIONS);
  if (!hasSite.ok) return hasSite;
  if (hasSite.label) details.push({ label: "Есть сайт", value: hasSite.label });

  if (
    payload.siteUrl !== undefined &&
    payload.siteUrl !== null &&
    !(typeof payload.siteUrl === "string" && payload.siteUrl.trim() === "")
  ) {
    const siteUrl = normalizeSiteUrl(payload.siteUrl);
    if (!siteUrl.ok) return { ok: false, message: siteUrl.error };
    details.push({ label: "Адрес сайта", value: siteUrl.url });
  }

  if (
    payload.features !== undefined &&
    payload.features !== null &&
    !(Array.isArray(payload.features) && payload.features.length === 0)
  ) {
    if (!Array.isArray(payload.features)) {
      return { ok: false, message: "Некорректный запрос" };
    }
    const features = normalizeFeatureValues(payload.features);
    if (!features) return { ok: false, message: "Некорректный запрос" };
    details.push({ label: "Функционал", value: featureLabels(features) });
  }

  const budget = optionalOptionLabel(payload.budget, BUDGET_OPTIONS);
  if (!budget.ok) return budget;
  if (budget.label) details.push({ label: "Бюджет", value: budget.label });

  const timing = optionalOptionLabel(payload.timing, TIMING_OPTIONS);
  if (!timing.ok) return timing;
  if (timing.label) details.push({ label: "Сроки", value: timing.label });

  return finishFields(
    LEAD_KIND_LABELS.selection,
    LEAD_KIND_TASK_LABELS.selection,
    details,
  );
}

function parseQuizFields(payload: Record<string, unknown>): ParseFieldsResult {
  const answers = payload.answers;
  if (!isRecord(answers)) {
    return { ok: false, message: "Заполнены не все обязательные поля" };
  }
  const details: LeadDetail[] = [];
  for (const question of QUIZ_QUESTIONS) {
    const raw = answers[question.key];
    if (question.multiple) {
      if (raw === undefined || raw === null) {
        return { ok: false, message: "Заполнены не все обязательные поля" };
      }
      if (!Array.isArray(raw)) return { ok: false, message: "Некорректный запрос" };
      const normalized = normalizeFeatureValues(raw);
      if (!normalized) {
        return {
          ok: false,
          message:
            raw.length === 0
              ? "Заполнены не все обязательные поля"
              : "Некорректный запрос",
        };
      }
      details.push({ label: question.shortLabel, value: featureLabels(normalized) });
      continue;
    }
    const option = requiredOptionLabel(raw, question.options);
    if (!option.ok) return option;
    details.push({ label: question.shortLabel, value: option.label });
  }

  const budget = optionalOptionLabel(payload.budget, BUDGET_OPTIONS);
  if (!budget.ok) return budget;
  if (budget.label) details.push({ label: "Бюджет", value: budget.label });

  return finishFields(LEAD_KIND_LABELS.quiz, LEAD_KIND_TASK_LABELS.quiz, details);
}

function buildOwnerKeyboard(leadId: string) {
  return {
    inline_keyboard: [
      [
        {
          text: "Заблокировать",
          callback_data: `block:${leadId}`,
        },
      ],
    ],
  };
}

function parseFormStartedAt(
  value: unknown,
  requestNow: Date,
): { formStartedAt: string | null; suspiciouslyFast: boolean } {
  if (typeof value !== "string") {
    return { formStartedAt: null, suspiciouslyFast: false };
  }
  const parsedMs = Date.parse(value);
  if (!Number.isFinite(parsedMs)) {
    return { formStartedAt: null, suspiciouslyFast: false };
  }
  const elapsedMs = requestNow.getTime() - parsedMs;
  return {
    formStartedAt: new Date(parsedMs).toISOString(),
    suspiciouslyFast: elapsedMs >= 0 && elapsedMs < FAST_SUBMIT_THRESHOLD_MS,
  };
}

function isTokenActive(lead: LeadRecord, now: Date): boolean {
  if (lead.tokenUsedAt !== null || lead.telegramChatId !== null) return false;
  if (lead.tokenHash === null || lead.tokenExpiresAt === null) return false;
  const expiresMs = Date.parse(lead.tokenExpiresAt);
  return Number.isFinite(expiresMs) && expiresMs > now.getTime();
}

export function createLeadIntake(options: LeadIntakeOptions): LeadIntake {
  const now = options.now ?? (() => new Date());
  const logger = options.logger ?? defaultLogger;
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = (options.telegramApiBase ?? TELEGRAM_API_DEFAULT_BASE).replace(/\/+$/, "");
  const inFlight = new Map<string, Promise<LeadIntakeResult>>();

  async function sendOwnerMessage(data: OwnerMessageData): Promise<TelegramResult> {
    try {
      const response = await fetchImpl(`${apiBase}/bot${options.botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: options.ownerChatId,
          text: buildOwnerText(data),
          reply_markup: buildOwnerKeyboard(data.leadId),
        }),
        signal: AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS),
      });

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        return { ok: false, errorCode: `http_${response.status}` };
      }

      if (isRecord(parsed) && parsed.ok === true) {
        return { ok: true, errorCode: null };
      }
      if (isRecord(parsed) && typeof parsed.error_code === "number") {
        return { ok: false, errorCode: String(parsed.error_code) };
      }
      return { ok: false, errorCode: `http_${response.status}` };
    } catch (error) {
      return { ok: false, errorCode: getErrorCode(error) };
    }
  }

  async function markDelivery(
    leadId: string,
    status: OwnerDeliveryStatus,
    errorCode: string | null,
  ): Promise<void> {
    await options.store.update((state) => {
      const lead = state.leads.find((item) => item.id === leadId);
      if (!lead) return;
      lead.ownerDeliveryStatus = status;
      lead.ownerDeliveryErrorCode = errorCode;
    });
  }

  function leadToOwnerData(lead: LeadRecord): OwnerMessageData {
    return {
      leadId: lead.id,
      kind: lead.kind ?? "site",
      kindLabel: lead.kindLabel ?? null,
      details: lead.details ?? [],
      name: lead.name,
      contact: lead.contact,
      taskLabel: lead.taskLabel,
      comment: lead.comment,
      consent: lead.consent,
      code: lead.code,
      suspiciouslyFast: lead.securityMeta?.suspiciouslyFast === true,
      possibleSpam: lead.securityMeta?.spamLevel === "medium",
    };
  }

  async function resumeExisting(lead: LeadRecord, input: IntakeInput): Promise<LeadIntakeResult> {
    const expectedToken = createStartToken(options.botToken, lead.id);
    const expectedHash = hashStartToken(expectedToken);
    const tokenActive =
      isTokenActive(lead, input.requestNow) && lead.tokenHash === expectedHash;

    if (lead.ownerDeliveryStatus === "sent") {
      return {
        status: 200,
        body: {
          ok: true,
          telegramStartUrl: tokenActive ? buildTelegramStartUrl(expectedToken) : null,
        },
      };
    }

    if (lead.tokenUsedAt !== null || lead.telegramChatId !== null) {
      return {
        status: 200,
        body: { ok: true, telegramStartUrl: null },
      };
    }

    if (!tokenActive) {
      const tokenExpiresAt = plusMs(input.requestNow, RETENTION_MS.tokenTtl);
      await options.store.update((state) => {
        const stored = state.leads.find((item) => item.id === lead.id);
        if (!stored) return;
        stored.tokenHash = expectedHash;
        stored.tokenExpiresAt = tokenExpiresAt;
        stored.tokenUsedAt = null;
      });
    }

    const sendResult = await sendOwnerMessage(leadToOwnerData(lead));
    if (!sendResult.ok) {
      await markDelivery(lead.id, "failed", sendResult.errorCode);
      logger.error(`[lead-intake] telegram send failed: ${sendResult.errorCode ?? "unknown"}`);
      return {
        status: 502,
        body: { ok: false, message: "Не удалось доставить заявку" },
      };
    }

    await markDelivery(lead.id, "sent", null);
    return {
      status: 200,
      body: { ok: true, telegramStartUrl: buildTelegramStartUrl(expectedToken) },
    };
  }

  async function createNew(
    input: IntakeInput,
    idempotencyKey: string,
    assessment: SpamAssessment,
  ): Promise<LeadIntakeResult> {
    const leadId = randomUUID();
    const token = createStartToken(options.botToken, leadId);
    const tokenHash = hashStartToken(token);
    const createdAt = toIso(input.requestNow);
    const tokenExpiresAt = plusMs(input.requestNow, RETENTION_MS.tokenTtl);
    const idempotencyExpiresAt = plusMs(input.requestNow, RETENTION_MS.idempotency);

    let code = "";
    await options.store.update((state) => {
      const existingCodes = new Set(state.leads.map((lead) => lead.code));
      code = generateLeadCode(existingCodes);
      const lead: LeadRecord = {
        id: leadId,
        code,
        name: input.name,
        contact: input.contact,
        task: input.task,
        taskLabel: input.taskLabel,
        ...(input.kind !== "site"
          ? {
              kind: input.kind,
              kindLabel: input.kindLabel ?? undefined,
              details: input.details,
            }
          : {}),
        comment: input.comment,
        consent: input.consent,
        createdAt,
        ownerDeliveryStatus: "pending",
        ownerDeliveryErrorCode: null,
        tokenHash,
        tokenExpiresAt,
        tokenUsedAt: null,
        telegramChatId: null,
        boundAt: null,
        securityMeta: {
          suspiciouslyFast: input.suspiciouslyFast,
          formStartedAt: input.formStartedAt,
          recordedAt: createdAt,
          spamScore: assessment.score,
          spamLevel: assessment.level,
          reasons: assessment.reasons,
          ipHash: input.ipHash,
          userAgent: input.userAgent,
          referer: input.referer,
        },
      };
      state.leads.push(lead);
      state.idempotency = state.idempotency.filter((entry) => entry.key !== idempotencyKey);
      state.idempotency.push({
        key: idempotencyKey,
        leadId,
        createdAt,
        expiresAt: idempotencyExpiresAt,
      });
    });

    const sendResult = await sendOwnerMessage({
      leadId,
      kind: input.kind,
      kindLabel: input.kindLabel,
      details: input.details,
      name: input.name,
      contact: input.contact,
      taskLabel: input.taskLabel,
      comment: input.comment,
      consent: input.consent,
      code,
      suspiciouslyFast: input.suspiciouslyFast,
      possibleSpam: assessment.level === "medium",
    });

    if (!sendResult.ok) {
      await markDelivery(leadId, "failed", sendResult.errorCode);
      logger.error(`[lead-intake] telegram send failed: ${sendResult.errorCode ?? "unknown"}`);
      return {
        status: 502,
        body: { ok: false, message: "Не удалось доставить заявку" },
      };
    }

    await markDelivery(leadId, "sent", null);
    return {
      status: 200,
      body: { ok: true, telegramStartUrl: buildTelegramStartUrl(token) },
    };
  }

  async function runIntake(
    input: IntakeInput,
    clientKey: string | null,
  ): Promise<LeadIntakeResult> {
    const idempotencyKey = clientKey ?? `internal_${randomUUID()}`;
    const nowMs = input.requestNow.getTime();

    const snapshot = await options.store.read((state) => {
      if (clientKey) {
        const entry = state.idempotency.find((item) => item.key === clientKey);
        if (entry) {
          const lead = state.leads.find((item) => item.id === entry.leadId) ?? null;
          if (lead && Date.parse(entry.expiresAt) > nowMs) {
            return {
              existingLead: lead,
              existingContacts: [] as string[],
              existingCommentPatterns: [] as string[],
              activeBlocks: new Set<string>(),
            };
          }
        }
      }

      const existingContacts: string[] = [];
      const existingCommentPatterns: string[] = [];
      for (const lead of state.leads) {
        const ageMs = nowMs - Date.parse(lead.createdAt);
        if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > DUPLICATE_WINDOW_MS) {
          continue;
        }
        existingContacts.push(normalizeContact(lead.contact));
        const pattern = normalizeCommentPattern(lead.comment);
        if (pattern) existingCommentPatterns.push(pattern);
      }
      const activeBlocks = new Set<string>();
      for (const block of state.spamBlocks) {
        if (Date.parse(block.expiresAt) > nowMs) {
          activeBlocks.add(`${block.kind}:${block.valueHash}`);
        }
      }
      return { existingLead: null, existingContacts, existingCommentPatterns, activeBlocks };
    });

    if (snapshot.existingLead) {
      return resumeExisting(snapshot.existingLead, input);
    }

    const normalizedContact = normalizeContact(input.contact);
    const contactHash = hashSpamValue(options.botToken, "contact", normalizedContact);
    const commentPattern = normalizeCommentPattern(input.comment);
    const commentHash = commentPattern
      ? hashSpamValue(options.botToken, "comment", commentPattern)
      : null;
    const blockedByContact = snapshot.activeBlocks.has(`contact:${contactHash}`);
    const blockedByComment =
      commentHash !== null && snapshot.activeBlocks.has(`comment:${commentHash}`);
    if (blockedByContact || blockedByComment) {
      logger.warn?.(
        `[lead-intake] blocked by spam blocklist reasons=${blockedByContact ? "contact" : "comment"}`,
      );
      return { status: 200, body: { ok: true } };
    }

    const assessment = assessSpam({
      name: input.name,
      contact: input.contact,
      comment: input.comment,
      taskKnown: input.taskKnown,
      formStartedAtProvided: input.formStartedAtProvided,
      suspiciouslyFast: input.suspiciouslyFast,
      existingContacts: snapshot.existingContacts,
      existingCommentPatterns: snapshot.existingCommentPatterns,
    });

    if (assessment.level === "high") {
      logger.warn?.(
        `[lead-intake] spam rejected score=${assessment.score} reasons=${assessment.reasons.join(",")}`,
      );
      return { status: 200, body: { ok: true } };
    }

    return createNew(input, idempotencyKey, assessment);
  }

  async function runSafely(
    input: IntakeInput,
    clientKey: string | null,
  ): Promise<LeadIntakeResult> {
    try {
      return await runIntake(input, clientKey);
    } catch (error) {
      logger.error(`[lead-intake] failed: ${getErrorCode(error)}`);
      return { status: 503, body: unavailableBody };
    }
  }

  async function handle(
    payload: unknown,
    context: LeadRequestContext = {},
  ): Promise<LeadIntakeResult> {
    if (!isRecord(payload)) {
      return {
        status: 400,
        body: { ok: false, message: "Некорректный запрос" },
      };
    }

    const honeypotValue = payload[LEAD_HONEYPOT_FIELD];
    if (typeof honeypotValue === "string" && honeypotValue.trim() !== "") {
      return { status: 200, body: { ok: true } };
    }

    const requestNow = now();
    const rawKind = payload.kind;
    let kind: LeadKind = "site";
    if (rawKind !== undefined) {
      if (!isLeadKind(rawKind)) {
        return {
          status: 400,
          body: { ok: false, message: "Некорректный запрос" },
        };
      }
      kind = rawKind;
    }

    const name = asText(payload.name).trim();
    const contact = asText(payload.contact).trim();
    const comment = asText(payload.comment).trim();
    const legacyTask = kind === "site" ? asText(payload.task).trim() : "";
    const consent = payload.consent === true;

    if (
      name.length > MAX_NAME_LENGTH ||
      contact.length > MAX_CONTACT_LENGTH ||
      comment.length > MAX_COMMENT_LENGTH ||
      (kind === "site" && legacyTask.length > MAX_TASK_LENGTH)
    ) {
      return {
        status: 400,
        body: { ok: false, message: "Слишком длинное значение поля" },
      };
    }

    const rawKey = payload[LEAD_IDEMPOTENCY_FIELD];
    let clientKey: string | null = null;
    if (rawKey !== undefined && rawKey !== null) {
      if (typeof rawKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(rawKey)) {
        return {
          status: 400,
          body: { ok: false, message: "Некорректный запрос" },
        };
      }
      clientKey = rawKey;
    }

    if (!name || !contact || !consent) {
      return {
        status: 400,
        body: { ok: false, message: "Заполнены не все обязательные поля" },
      };
    }

    let task = "";
    let resolvedTaskLabel = "не указана";
    let taskKnown = false;
    let kindLabel: string | null = null;
    let details: LeadDetail[] = [];

    if (kind === "site") {
      task = legacyTask;
      const taskLabel = leadTaskLabel(task);
      resolvedTaskLabel = taskLabel ?? "не указана";
      taskKnown = taskLabel !== null;
    } else {
      const parsed =
        kind === "audit"
          ? parseAuditFields(payload)
          : kind === "selection"
            ? parseSelectionFields(payload)
            : parseQuizFields(payload);
      if (!parsed.ok) {
        return {
          status: 400,
          body: { ok: false, message: parsed.message },
        };
      }
      task = kind;
      resolvedTaskLabel = parsed.fields.taskLabel;
      taskKnown = true;
      kindLabel = parsed.fields.kindLabel;
      details = parsed.fields.details;
    }

    const formMeta = parseFormStartedAt(payload[LEAD_FORM_STARTED_FIELD], requestNow);
    const requestIp = parseClientIp(context.ip);

    const input: IntakeInput = {
      kind,
      kindLabel,
      details,
      name,
      contact,
      task,
      taskLabel: resolvedTaskLabel,
      taskKnown,
      comment,
      consent,
      clientKey,
      formStartedAt: formMeta.formStartedAt,
      formStartedAtProvided: formMeta.formStartedAt !== null,
      suspiciouslyFast: formMeta.suspiciouslyFast,
      requestNow,
      ipHash: requestIp ? hashSpamValue(options.botToken, "ip", requestIp) : null,
      userAgent: cleanRequestText(context.userAgent, MAX_USER_AGENT_LENGTH),
      referer: cleanRequestText(context.referer, MAX_REFERER_LENGTH),
    };

    if (clientKey) {
      const pending = inFlight.get(clientKey);
      if (pending) return pending;
      const promise = runSafely(input, clientKey).finally(() => {
        inFlight.delete(clientKey);
      });
      inFlight.set(clientKey, promise);
      return promise;
    }

    return runSafely(input, null);
  }

  return { handle };
}
