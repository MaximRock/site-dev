import { describe, expect, it } from "vitest";
import { PROPERTIES } from "../data/properties";
import { DEFAULT_FILTERS, matchesFilters, sortProperties } from "./filters";

describe("catalog filters", () => {
  it("filters by type", () => {
    const result = PROPERTIES.filter((property) =>
      matchesFilters(property, { ...DEFAULT_FILTERS, type: "commercial" }),
    );
    expect(result.map((property) => property.slug)).toEqual(["port-business-center"]);
  });

  it("filters by budget and rooms", () => {
    const result = PROPERTIES.filter((property) =>
      matchesFilters(property, { ...DEFAULT_FILTERS, budget: "under-12", rooms: "studio" }),
    );
    expect(result.map((property) => property.slug)).toEqual(["riverline-lofts"]);
  });

  it("filters by area and city", () => {
    const result = PROPERTIES.filter((property) =>
      matchesFilters(property, { ...DEFAULT_FILTERS, area: "from-120", city: "Москва" }),
    );
    expect(result.map((property) => property.slug)).toEqual(["port-business-center"]);
  });

  it("returns an empty list when nothing matches", () => {
    const result = PROPERTIES.filter((property) =>
      matchesFilters(property, {
        ...DEFAULT_FILTERS,
        type: "country",
        budget: "under-12",
      }),
    );
    expect(result).toHaveLength(0);
  });

  it("sorts by price and area", () => {
    const ascending = sortProperties(PROPERTIES, "price-asc");
    const descending = sortProperties(PROPERTIES, "price-desc");
    const byArea = sortProperties(PROPERTIES, "area-desc");

    expect(ascending[0]?.slug).toBe("riverline-lofts");
    expect(descending[0]?.slug).toBe("lesnoy-kvartal");
    expect(byArea[0]?.slug).toBe("lesnoy-kvartal");
  });

  it("keeps the curated order for featured sorting", () => {
    const result = sortProperties(PROPERTIES, "featured");
    expect(result.map((property) => property.slug)).toEqual(
      PROPERTIES.map((property) => property.slug),
    );
  });
});
