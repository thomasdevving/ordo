import { describe, expect, it } from "vitest";
import { dayStart } from "../src/ui/Home";

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime() / 1000;

describe("betting days", () => {
  it("counts a game after midnight as tonight", () => {
    const now = at(4, 15);
    expect(dayStart(now, 1)).toBe(at(5, 6));
    expect(at(5, 0, 55)).toBeLessThan(dayStart(now, 1));
    expect(dayStart(now, 2)).toBe(at(6, 6));
  });

  it("keeps the evening's day until 6am", () => {
    expect(dayStart(at(5, 2), 0)).toBe(at(4, 6));
    expect(dayStart(at(5, 2), 1)).toBe(at(5, 6));
    expect(dayStart(at(5, 7), 0)).toBe(at(5, 6));
  });
});

import { isTestPool } from "../src/data/markets";

describe("test pools", () => {
  it("keeps the devnet test scripts' pools off the board", () => {
    expect(isTestPool("LIVETEST-1796395296")).toBe(true);
    expect(isTestPool("RECEIPT-1796378359")).toBe(true);
    expect(isTestPool("Philadelphia vs Atlanta")).toBe(false);
  });
});
