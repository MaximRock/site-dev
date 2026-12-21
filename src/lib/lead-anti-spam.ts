import { createHmac } from "node:crypto";

export const SPAM_SCORE_THRESHOLD_HIGH = 70;
export const SPAM_SCORE_THRESHOLD_MEDIUM = 30;

export const SPAM_REASONS = [
  "phone_in_comment",
  "other_phone_in_comment",
  "messenger_cta",
  "duplicate_contact",
  "duplicate_comment",
  "link_in_text",
  "fast_submit",
  "missing_form_started_at",
  "task_unknown",
  "captcha_unavailable",
] as const;

export type SpamReason = (typeof SPAM_REASONS)[number];
export type SpamLevel = "low" | "medium" | "high";
export type CaptchaStatus = "passed" | "unavailable";

export const SPAM_WEIGHTS: Record<SpamReason, number> = {
  phone_in_comment: 45,
  other_phone_in_comment: 20,
  messenger_cta: 30,
  duplicate_contact: 50,
  duplicate_comment: 40,
  link_in_text: 20,
  fast_submit: 25,
  missing_form_started_at: 10,
  task_unknown: 10,
  captcha_unavailable: 25,
};

export interface SpamAssessment {
  score: number;
  level: SpamLevel;
  reasons: SpamReason[];
}

export interface SpamAssessmentInput {
  name: string;
  contact: string;
  comment: string;
  taskKnown: boolean;
  formStartedAtProvided: boolean;
  suspiciouslyFast: boolean;
  captchaUnavailable: boolean;
  existingContacts?: readonly string[];
  existingCommentPatterns?: readonly string[];
}

export type SpamHashKind = "ip" | "contact" | "comment";

const PHONE_CANDIDATE_PATTERN = /(?:\+?\d[\d\s().-]{8,}\d)/g;
const LINK_PATTERN =
  /(?:https?:\/\/|www\.|(?:[a-z0-9-]+\.)+(?:ru|com|net|org|рф|su|io|me|app|site|shop|store|online|pro|xyz|info|biz|dev)(?:\b|\/))/i;
const MESSENGER_PATTERN =
  /(?:whats\s*app|ватсап+|вотсап|вацап|\bwa\.me\b|\bmax\.ru\b|\bmax\b|макс|telegram|телеграм|телега|\bтг\b)/i;
const CTA_PATTERN = /(?:напиш|пиш[ии]|позвон|звон[ии]|звонок|свяж|дозвон|отвеч)/i;

function normalizeText(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/ё/g, "е");
}

export function normalizePhone(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 11 && (digits[0] === "7" || digits[0] === "8")) {
    return `7${digits.slice(1)}`;
  }
  if (digits.length === 10) {
    return `7${digits}`;
  }
  return null;
}

export function extractPhoneNumbers(value: string): string[] {
  const matches = value.match(PHONE_CANDIDATE_PATTERN) ?? [];
  const phones = new Set<string>();
  for (const match of matches) {
    const phone = normalizePhone(match);
    if (phone) phones.add(phone);
  }
  return [...phones];
}

export function normalizeContact(value: string): string {
  const trimmed = value.normalize("NFKC").trim();
  if (/^[+\d\s().-]+$/.test(trimmed)) {
    const phone = normalizePhone(trimmed);
    if (phone) return `phone:${phone}`;
  }
  const telegram = trimmed.match(/^(?:@|(?:https?:\/\/)?t\.me\/)([A-Za-z0-9_]{4,32})$/i);
  if (telegram) return `tg:${telegram[1].toLowerCase()}`;
  return `text:${normalizeText(trimmed).replace(/\s+/g, " ")}`;
}

export function normalizeCommentPattern(value: string): string | null {
  let text = normalizeText(value);
  text = text.replace(PHONE_CANDIDATE_PATTERN, " # ");
  text = text.replace(/\d+/g, " # ");
  text = text.replace(/[^\p{L}#]+/gu, " ").replace(/\s+/g, " ").trim();
  const words = text.split(" ").filter((word) => /[a-zа-я]/.test(word));
  const letters = words.join("");
  if (letters.length < 20 || words.length < 3) return null;
  return text;
}

export function hasMessengerCta(value: string): boolean {
  const text = normalizeText(value);
  return MESSENGER_PATTERN.test(text) && CTA_PATTERN.test(text);
}

export function hasLink(value: string): boolean {
  return LINK_PATTERN.test(value);
}

export function hashSpamValue(
  secret: string,
  kind: SpamHashKind,
  value: string,
): string {
  return createHmac("sha256", secret)
    .update(`spam-hash:v1:${kind}:${value}`)
    .digest("hex");
}

export function isSpamReason(value: unknown): value is SpamReason {
  return typeof value === "string" && (SPAM_REASONS as readonly string[]).includes(value);
}

export function isSpamLevel(value: unknown): value is SpamLevel {
  return value === "low" || value === "medium" || value === "high";
}

export function isCaptchaStatus(value: unknown): value is CaptchaStatus {
  return value === "passed" || value === "unavailable";
}

function sumReasons(reasons: readonly SpamReason[]): number {
  return reasons.reduce((sum, reason) => sum + SPAM_WEIGHTS[reason], 0);
}

export function assessSpam(input: SpamAssessmentInput): SpamAssessment {
  const reasons: SpamReason[] = [];
  const contactPhone = normalizePhone(input.contact);
  const commentPhones = extractPhoneNumbers(input.comment);

  if (contactPhone && commentPhones.includes(contactPhone)) {
    reasons.push("phone_in_comment");
  } else if (commentPhones.some((phone) => phone !== contactPhone)) {
    reasons.push("other_phone_in_comment");
  }

  if (hasMessengerCta(`${input.name}\n${input.comment}`)) {
    reasons.push("messenger_cta");
  }

  const normalizedContact = normalizeContact(input.contact);
  if (input.existingContacts?.includes(normalizedContact)) {
    reasons.push("duplicate_contact");
  }

  const commentPattern = normalizeCommentPattern(input.comment);
  if (
    commentPattern &&
    input.existingCommentPatterns?.includes(commentPattern)
  ) {
    reasons.push("duplicate_comment");
  }

  if (hasLink(`${input.name}\n${input.comment}`)) {
    reasons.push("link_in_text");
  }
  if (input.suspiciouslyFast) {
    reasons.push("fast_submit");
  }
  if (!input.formStartedAtProvided) {
    reasons.push("missing_form_started_at");
  }
  if (!input.taskKnown) {
    reasons.push("task_unknown");
  }

  const baseScore = sumReasons(reasons);
  let score = baseScore;
  if (input.captchaUnavailable) {
    reasons.push("captcha_unavailable");
    score += SPAM_WEIGHTS.captcha_unavailable;
  }

  // Недоступность CAPTCHA не должна приводить к молчаливому отсеву:
  // high определяется только по признакам самого содержимого заявки.
  const level: SpamLevel =
    baseScore >= SPAM_SCORE_THRESHOLD_HIGH
      ? "high"
      : score >= SPAM_SCORE_THRESHOLD_MEDIUM
        ? "medium"
        : "low";

  return { score, level, reasons };
}
