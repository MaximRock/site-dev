import { describe, expect, it } from "vitest";
import { formatArea, formatPrice, formatPriceCompact, pluralizeRu } from "./format";

describe("format", () => {
  it("formats prices in millions", () => {
    expect(formatPriceCompact(18_400_000)).toBe("от 18,4 млн ₽");
    expect(formatPriceCompact(9_200_000)).toBe("от 9,2 млн ₽");
  });

  it("formats a full price", () => {
    expect(formatPrice(18_400_000)).toContain("18");
    expect(formatPrice(18_400_000)).toContain("₽");
  });

  it("formats an area range", () => {
    expect(formatArea(64, 118)).toBe("64-118 м²");
  });

  it("pluralizes Russian nouns", () => {
    expect(pluralizeRu(1, "объект", "объекта", "объектов")).toBe("объект");
    expect(pluralizeRu(2, "объект", "объекта", "объектов")).toBe("объекта");
    expect(pluralizeRu(5, "объект", "объекта", "объектов")).toBe("объектов");
    expect(pluralizeRu(11, "объект", "объекта", "объектов")).toBe("объектов");
    expect(pluralizeRu(21, "объект", "объекта", "объектов")).toBe("объект");
  });
});
