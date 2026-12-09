export function formatPriceCompact(value: number): string {
  const millions = value / 1_000_000;
  const formatted = new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 1,
  }).format(millions);
  return `от ${formatted} млн ₽`;
}

export function formatArea(from: number, to: number): string {
  return `${from}-${to} м²`;
}

export function formatPrice(value: number): string {
  return `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(value)} ₽`;
}

export function pluralizeRu(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(count);
  const lastTwo = abs % 100;
  const last = abs % 10;

  if (lastTwo >= 11 && lastTwo <= 14) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}
