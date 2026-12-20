import { describe, expect, it } from "vitest";
import { layoutModeForWidth } from "./useLayout.js";

describe("layoutModeForWidth", () => {
  it("uses the phone tab bar below 900px", () => {
    expect(layoutModeForWidth(412)).toBe("narrow");
    expect(layoutModeForWidth(899)).toBe("narrow");
  });

  it("uses the rail and sidebar at desktop widths", () => {
    expect(layoutModeForWidth(900)).toBe("medium");
    expect(layoutModeForWidth(1200)).toBe("wide");
  });

  it("keeps the phone tab bar on Android even at 1344px", () => {
    expect(layoutModeForWidth(1344, true)).toBe("narrow");
    expect(layoutModeForWidth(412, true)).toBe("narrow");
  });
});
