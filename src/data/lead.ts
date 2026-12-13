// Стабильные значения уходят в API; подписи можно менять без миграции.
export const LEAD_TASK_OPTIONS = [
  { value: "new-site", label: "Создать сайт с нуля" },
  { value: "redesign", label: "Переделать существующий сайт" },
  { value: "catalog", label: "Создать каталог продукции" },
  { value: "services", label: "Создать сайт для услуг" },
  { value: "consult", label: "Пока не знаю, нужна консультация" },
] as const;

export type LeadTask = (typeof LEAD_TASK_OPTIONS)[number]["value"];

export const LEAD_TASK_LABELS: Record<LeadTask, string> = Object.fromEntries(
  LEAD_TASK_OPTIONS.map(({ value, label }) => [value, label]),
) as Record<LeadTask, string>;

export function leadTaskLabel(value: string): string | null {
  return LEAD_TASK_OPTIONS.find((option) => option.value === value)?.label ?? null;
}
