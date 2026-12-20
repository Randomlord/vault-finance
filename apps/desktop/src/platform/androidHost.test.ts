import { describe, expect, it } from "vitest";
import {
  applyAndroidInsets,
  isAndroidUserAgent,
  viewportLooksLikePhysicalPixels,
} from "./androidHost.js";

describe("androidHost", () => {
  it("detects a Pixel 9 Pro XL WebView that reports physical pixels", () => {
    // 1344 physical px wide, ~3.5 dpr → ~384 CSS px. A broken viewport
    // reports innerWidth 1344, which would otherwise look like a desktop.
    expect(viewportLooksLikePhysicalPixels(1344, 1344, 3.5)).toBe(true);
    expect(viewportLooksLikePhysicalPixels(412, 1344, 3.5)).toBe(false);
  });

  it("recognises the Android WebView user agent", () => {
    expect(isAndroidUserAgent("Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro XL)")).toBe(true);
    expect(isAndroidUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe(false);
  });

  it("writes insets into the iOS --safe-* variables and lifts the keyboard", () => {
    const props = new Map<string, string>();
    const root = {
      dataset: {} as Record<string, string | undefined>,
      style: {
        setProperty(name: string, value: string) {
          props.set(name, value);
        },
      },
    };

    applyAndroidInsets({ top: 48, right: 0, bottom: 24, left: 0, ime: 0 }, root as unknown as HTMLElement);
    expect(props.get("--safe-top")).toBe("48px");
    expect(props.get("--safe-bottom")).toBe("24px");
    expect(root.dataset.keyboard).toBeUndefined();

    applyAndroidInsets({ top: 48, right: 0, bottom: 24, left: 0, ime: 320 }, root as unknown as HTMLElement);
    expect(props.get("--safe-bottom")).toBe("320px");
    expect(props.get("--android-ime")).toBe("320px");
    expect(root.dataset.keyboard).toBe("open");
  });
});
