// Нормализация и проверка адреса сайта из формы «Бесплатный разбор».
// Модуль без зависимостей от Node — используется и в браузере, и на сервере.

export const MAX_SITE_URL_LENGTH = 500;

export type SiteUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

const ALLOWED_SCHEME = /^https?:\/\//i;
const ANY_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const EXPLICIT_BAD_SCHEME = /^(javascript|data|vbscript|file|mailto|tel):/i;

export function normalizeSiteUrl(raw: unknown): SiteUrlResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "Укажите адрес сайта" };
  }
  let input = raw.trim();
  if (!input) {
    return { ok: false, error: "Укажите адрес сайта" };
  }
  if (input.length > MAX_SITE_URL_LENGTH) {
    return { ok: false, error: "Адрес сайта слишком длинный" };
  }
  if (/\s/.test(input)) {
    return { ok: false, error: "Адрес сайта не должен содержать пробелы" };
  }

  if (!ALLOWED_SCHEME.test(input)) {
    if (EXPLICIT_BAD_SCHEME.test(input)) {
      return { ok: false, error: "Ссылка должна начинаться с http:// или https://" };
    }
    if (ANY_SCHEME.test(input)) {
      return { ok: false, error: "Ссылка должна начинаться с http:// или https://" };
    }
    input = `https://${input}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return { ok: false, error: "Проверьте адрес сайта: нужен домен вида example.ru" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Ссылка должна начинаться с http:// или https://" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Проверьте адрес сайта: нужен домен вида example.ru" };
  }
  const hostname = parsed.hostname;
  if (
    !hostname ||
    !hostname.includes(".") ||
    hostname.startsWith(".") ||
    hostname.endsWith(".") ||
    hostname.includes("..")
  ) {
    return { ok: false, error: "Проверьте адрес сайта: нужен домен вида example.ru" };
  }
  if (parsed.href.length > MAX_SITE_URL_LENGTH) {
    return { ok: false, error: "Адрес сайта слишком длинный" };
  }

  return { ok: true, url: parsed.href };
}
