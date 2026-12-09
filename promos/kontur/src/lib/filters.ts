import type { PropertyType, RoomBand } from "../data/properties";

export type TypeFilter = "all" | PropertyType;
export type BudgetFilter = "all" | "under-12" | "12-20" | "over-20";
export type RoomsFilter = "all" | RoomBand;
export type AreaFilter = "all" | "to-60" | "60-120" | "from-120";
export type CityFilter = "all" | string;
export type SortKey = "featured" | "price-asc" | "price-desc" | "area-desc";

export interface FilterOption<T extends string = string> {
  value: T;
  label: string;
}

export interface CatalogFilters {
  type: TypeFilter;
  budget: BudgetFilter;
  rooms: RoomsFilter;
  area: AreaFilter;
  city: CityFilter;
  sort: SortKey;
}

export interface FilterableProperty {
  type: PropertyType;
  priceFrom: number;
  areaFrom: number;
  areaTo: number;
  roomBands: RoomBand[];
  city: string;
}

export const DEFAULT_FILTERS: CatalogFilters = {
  type: "all",
  budget: "all",
  rooms: "all",
  area: "all",
  city: "all",
  sort: "featured",
};

export const TYPE_OPTIONS: FilterOption<TypeFilter>[] = [
  { value: "all", label: "Все" },
  { value: "newbuild", label: "Новостройки" },
  { value: "commercial", label: "Коммерческая" },
  { value: "country", label: "Загородная" },
];

export const BUDGET_OPTIONS: FilterOption<BudgetFilter>[] = [
  { value: "all", label: "Любой бюджет" },
  { value: "under-12", label: "До 12 млн" },
  { value: "12-20", label: "12-20 млн" },
  { value: "over-20", label: "От 20 млн" },
];

export const ROOM_OPTIONS: FilterOption<RoomsFilter>[] = [
  { value: "all", label: "Любые" },
  { value: "studio", label: "Студии" },
  { value: "1-2", label: "1-2 комнаты" },
  { value: "3-plus", label: "3+ комнаты" },
  { value: "house", label: "Дома" },
  { value: "office", label: "Офисы" },
];

export const AREA_OPTIONS: FilterOption<AreaFilter>[] = [
  { value: "all", label: "Любая" },
  { value: "to-60", label: "До 60 м²" },
  { value: "60-120", label: "60-120 м²" },
  { value: "from-120", label: "От 120 м²" },
];

export const SORT_OPTIONS: FilterOption<SortKey>[] = [
  { value: "featured", label: "Сначала подобранные" },
  { value: "price-asc", label: "Цена по возрастанию" },
  { value: "price-desc", label: "Цена по убыванию" },
  { value: "area-desc", label: "Площадь по убыванию" },
];

export function getCityOptions(cities: string[]): FilterOption[] {
  return [
    { value: "all", label: "Все города" },
    ...[...new Set(cities)]
      .sort((a, b) => a.localeCompare(b, "ru"))
      .map((city) => ({
        value: city,
        label: city,
      })),
  ];
}

export function matchesFilters(property: FilterableProperty, filters: CatalogFilters): boolean {
  if (filters.type !== "all" && property.type !== filters.type) return false;
  if (filters.city !== "all" && property.city !== filters.city) return false;
  if (filters.rooms !== "all" && !property.roomBands.includes(filters.rooms)) return false;

  if (filters.budget === "under-12" && property.priceFrom >= 12_000_000) return false;
  if (
    filters.budget === "12-20" &&
    (property.priceFrom < 12_000_000 || property.priceFrom >= 20_000_000)
  ) {
    return false;
  }
  if (filters.budget === "over-20" && property.priceFrom < 20_000_000) return false;

  if (filters.area === "to-60" && property.areaFrom > 60) return false;
  if (filters.area === "60-120" && (property.areaTo < 60 || property.areaFrom > 120)) return false;
  if (filters.area === "from-120" && property.areaTo < 120) return false;

  return true;
}

export function sortProperties<T extends FilterableProperty & { order?: number }>(
  properties: T[],
  sort: SortKey,
): T[] {
  const result = [...properties];

  switch (sort) {
    case "price-asc":
      return result.sort((a, b) => a.priceFrom - b.priceFrom);
    case "price-desc":
      return result.sort((a, b) => b.priceFrom - a.priceFrom);
    case "area-desc":
      return result.sort((a, b) => b.areaTo - a.areaTo);
    default:
      return result.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }
}
