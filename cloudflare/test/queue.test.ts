import { describe, expect, it } from "vitest";
import { cleanName, estimateMinutes, ticketLabel, updateAverage } from "../src/queue";

describe("queue rules", () => {
  it("averages service time and clamps odd gaps", () => {
    expect(updateAverage(null, 10)).toBe(30);
    expect(updateAverage(null, 99999)).toBe(3600);
    expect(updateAverage(300, 600)).toBe(390);
  });

  it("estimates the wait", () => {
    expect(estimateMinutes(4, null)).toBe(24);
    expect(estimateMinutes(3, 120)).toBe(6);
  });

  it("tidies names and labels tickets", () => {
    expect(cleanName("  Barber   Gino ", true)).toBe("Barber Gino");
    expect(() => cleanName("", true)).toThrow(/name/);
    expect(cleanName("", false)).toBe("");
    expect(ticketLabel(7)).toBe("007");
  });
});
