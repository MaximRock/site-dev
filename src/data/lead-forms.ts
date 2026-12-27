// Варианты ответов и подписи для новых видов заявок.
// Один источник правды для форм, квиза и серверной валидации.

export const LEAD_KINDS = ["site", "audit", "selection", "quiz"] as const;
export type LeadKind = (typeof LEAD_KINDS)[number];
export type NewLeadKind = Exclude<LeadKind, "site">;

export const NEW_LEAD_KINDS: readonly NewLeadKind[] = ["audit", "selection", "quiz"];

export interface LeadOption {
  value: string;
  label: string;
}

export interface LeadDetail {
  label: string;
  value: string;
}

export const LEAD_KIND_LABELS: Record<NewLeadKind, string> = {
  audit: "Бесплатный разбор сайта",
  selection: "Бесплатный подбор решения",
  quiz: "Подбор по квизу",
};

// Короткие подписи для taskLabel: их читают существующие тексты Telegram-бота.
export const LEAD_KIND_TASK_LABELS: Record<NewLeadKind, string> = {
  audit: "разбор сайта",
  selection: "подбор сайта",
  quiz: "подбор сайта по квизу",
};

export const AUDIT_PROBLEM_OPTIONS: readonly LeadOption[] = [
  { value: "few-leads", label: "Мало заявок с сайта" },
  { value: "outdated", label: "Сайт устарел" },
  { value: "mobile", label: "Неудобно пользоваться с телефона" },
  { value: "design-structure", label: "Хочу улучшить дизайн и структуру" },
  { value: "seo", label: "Хочу улучшить SEO" },
  { value: "other", label: "Другое" },
];

export const SITE_TASK_OPTIONS: readonly LeadOption[] = [
  { value: "leads", label: "Получать больше заявок" },
  { value: "present", label: "Рассказать об услугах и ценах" },
  { value: "sell", label: "Продавать товары онлайн" },
  { value: "launch", label: "Запустить новый продукт или услугу" },
  { value: "other", label: "Другое" },
];

export const HAS_SITE_OPTIONS: readonly LeadOption[] = [
  { value: "none", label: "Сайта пока нет" },
  { value: "existing", label: "Сайт уже есть" },
];

export const FEATURE_UNKNOWN_VALUE = "unknown";

export const FEATURE_OPTIONS: readonly LeadOption[] = [
  { value: "request-form", label: "Форма заявки" },
  { value: "catalog", label: "Каталог товаров или услуг" },
  { value: "online-payment", label: "Онлайн-оплата" },
  { value: "online-booking", label: "Онлайн-запись" },
  { value: "crm-telegram", label: "Интеграция с CRM или Telegram" },
  { value: "blog", label: "Блог или новости" },
  { value: FEATURE_UNKNOWN_VALUE, label: "Пока не знаю" },
];

export const BUDGET_OPTIONS: readonly LeadOption[] = [
  { value: "up-to-20k", label: "До 20 000 ₽" },
  { value: "20-40k", label: "20 000–40 000 ₽" },
  { value: "40-80k", label: "40 000–80 000 ₽" },
  { value: "80k-plus", label: "От 80 000 ₽" },
  { value: "unknown", label: "Пока не знаю" },
];

export const TIMING_OPTIONS: readonly LeadOption[] = [
  { value: "asap", label: "Срочно, до 2 недель" },
  { value: "month", label: "В течение месяца" },
  { value: "1-3-months", label: "1–3 месяца" },
  { value: "flexible", label: "Пока не тороплюсь" },
];

export const QUIZ_SPHERE_OPTIONS: readonly LeadOption[] = [
  { value: "goods", label: "Товары / производство" },
  { value: "services", label: "Услуги / специалисты" },
  { value: "education", label: "Обучение / онлайн-курсы" },
  { value: "shop", label: "Магазин / торговля" },
  { value: "other", label: "Другое" },
];

export const QUIZ_PRESENCE_OPTIONS: readonly LeadOption[] = [
  { value: "none", label: "Сайта пока нет" },
  { value: "social", label: "Только соцсети или Авито" },
  { value: "landing", label: "Есть сайт-визитка или лендинг" },
  { value: "outdated", label: "Есть сайт, но он устарел" },
  { value: "new", label: "Есть сайт, хочу новый" },
];

export const QUIZ_FORMAT_OPTIONS: readonly LeadOption[] = [
  { value: "landing", label: "Лендинг" },
  { value: "visitka", label: "Сайт-визитка" },
  { value: "multipage", label: "Многостраничный сайт" },
  { value: "shop", label: "Каталог или интернет-магазин" },
  { value: "unknown", label: "Не знаю — нужна подсказка" },
];

export const QUIZ_QUESTION_KEYS = [
  "sphere",
  "presence",
  "siteTask",
  "format",
  "features",
  "timing",
] as const;

export type QuizQuestionKey = (typeof QUIZ_QUESTION_KEYS)[number];

export interface QuizQuestionDef {
  key: QuizQuestionKey;
  title: string;
  shortLabel: string;
  multiple: boolean;
  options: readonly LeadOption[];
}

export const QUIZ_QUESTIONS: readonly QuizQuestionDef[] = [
  {
    key: "sphere",
    title: "Чем занимается ваш бизнес?",
    shortLabel: "Сфера деятельности",
    multiple: false,
    options: QUIZ_SPHERE_OPTIONS,
  },
  {
    key: "presence",
    title: "Как сейчас представлен ваш бизнес в интернете?",
    shortLabel: "Представлен в интернете",
    multiple: false,
    options: QUIZ_PRESENCE_OPTIONS,
  },
  {
    key: "siteTask",
    title: "Какая основная задача будущего сайта?",
    shortLabel: "Задача сайта",
    multiple: false,
    options: SITE_TASK_OPTIONS,
  },
  {
    key: "format",
    title: "Какой формат сайта вам ближе?",
    shortLabel: "Формат сайта",
    multiple: false,
    options: QUIZ_FORMAT_OPTIONS,
  },
  {
    key: "features",
    title: "Какой функционал нужен?",
    shortLabel: "Функционал",
    multiple: true,
    options: FEATURE_OPTIONS,
  },
  {
    key: "timing",
    title: "Когда планируете запуск?",
    shortLabel: "Сроки запуска",
    multiple: false,
    options: TIMING_OPTIONS,
  },
];

export const QUIZ_QUESTION_BY_KEY: Record<QuizQuestionKey, QuizQuestionDef> =
  Object.fromEntries(QUIZ_QUESTIONS.map((question) => [question.key, question])) as Record<
    QuizQuestionKey,
    QuizQuestionDef
  >;

export function isLeadKind(value: unknown): value is LeadKind {
  return typeof value === "string" && (LEAD_KINDS as readonly string[]).includes(value);
}

export function leadOptionLabel(options: readonly LeadOption[], value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = options.find((option) => option.value === value);
  return match ? match.label : null;
}

// Возвращает нормализованный список значений функций или null, если данные невалидны.
// «Пока не знаю» всегда остаётся единственным значением.
export function normalizeFeatureValues(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const normalized: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    if (!FEATURE_OPTIONS.some((option) => option.value === item)) return null;
    if (!normalized.includes(item)) normalized.push(item);
  }
  if (normalized.length === 0) return null;
  if (normalized.includes(FEATURE_UNKNOWN_VALUE)) return [FEATURE_UNKNOWN_VALUE];
  return normalized;
}

export function featureLabels(values: readonly string[]): string {
  return values.map((value) => leadOptionLabel(FEATURE_OPTIONS, value) ?? value).join(", ");
}
