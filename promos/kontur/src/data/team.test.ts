import { describe, expect, it } from "vitest";
import { AGENCY, TEAM } from "./team";

describe("team data", () => {
  it("has five specialists with unique first names", () => {
    expect(TEAM).toHaveLength(5);
    expect(new Set(TEAM.map((member) => member.name)).size).toBe(5);
  });

  it("has exactly one lead", () => {
    expect(TEAM.filter((member) => member.lead)).toHaveLength(1);
    expect(TEAM.find((member) => member.lead)?.name).toBe("Анна");
  });

  it("has complete profiles", () => {
    for (const member of TEAM) {
      expect(member.name).toMatch(/^[А-ЯЁ][а-яё]+$/u);
      expect(member.role.length).toBeGreaterThan(0);
      expect(member.focus.length).toBeGreaterThan(0);
      expect(member.bio.length).toBeGreaterThan(0);
    }
  });

  it("has agency details", () => {
    expect(AGENCY.address.length).toBeGreaterThan(0);
    expect(AGENCY.hours.length).toBeGreaterThan(0);
    expect(AGENCY.description.length).toBeGreaterThan(0);
  });
});
