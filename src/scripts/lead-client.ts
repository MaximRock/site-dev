// Клиентские помощники для новых форм и квиза. Только браузер, без Node-модулей.

export interface LeadSubmitResult {
  ok: boolean;
  message?: string;
  telegramStartUrl?: string | null;
}

export const LEAD_API_URL = "/api/send-lead";
export const THANK_YOU_TELEGRAM_KEY = "sl-thankyou-telegram";

const TELEGRAM_START_PATTERN =
  /^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=[A-Za-z0-9_-]+$/;
const REQUEST_TIMEOUT_MS = 10000;

export function createIdempotencyKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isTelegramStartUrl(value: unknown): value is string {
  return typeof value === "string" && TELEGRAM_START_PATTERN.test(value);
}

export function trackGoal(goal: string): void {
  try {
    (window as unknown as { __track?: (goal: string) => void }).__track?.(goal);
  } catch {
    // аналитика не должна ломать форму
  }
}

export async function submitLead(
  payload: Record<string, unknown>,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<LeadSubmitResult> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(LEAD_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new Error("invalid-response");
    }
    if (typeof data !== "object" || data === null) {
      throw new Error("invalid-response");
    }
    const record = data as Record<string, unknown>;
    return {
      ok: record.ok === true,
      message: typeof record.message === "string" ? record.message : undefined,
      telegramStartUrl:
        typeof record.telegramStartUrl === "string" ? record.telegramStartUrl : null,
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

export function redirectToThankYou(path: string, telegramStartUrl: unknown): void {
  if (!path.startsWith("/spasibo/")) {
    throw new Error("invalid-thank-you-path");
  }
  try {
    if (isTelegramStartUrl(telegramStartUrl)) {
      sessionStorage.setItem(THANK_YOU_TELEGRAM_KEY, telegramStartUrl);
    } else {
      sessionStorage.removeItem(THANK_YOU_TELEGRAM_KEY);
    }
  } catch {
    // приватный режим или отключённое хранилище — просто переходим
  }
  window.location.assign(path);
}

export function consumeThankYouTelegramUrl(): string | null {
  try {
    const value = sessionStorage.getItem(THANK_YOU_TELEGRAM_KEY);
    sessionStorage.removeItem(THANK_YOU_TELEGRAM_KEY);
    return isTelegramStartUrl(value) ? value : null;
  } catch {
    return null;
  }
}
