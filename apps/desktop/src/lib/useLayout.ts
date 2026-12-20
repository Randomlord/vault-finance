import { useEffect, useState } from "react";
import { isAndroidUserAgent } from "../platform/androidHost.js";

/**
 * How much room the window has, expressed as the three shapes the shell knows
 * how to be. These thresholds match the breakpoints in components.css — if you
 * change one, change the other.
 *
 *   wide   ≥1200  full labelled sidebar
 *   medium  900   icon rail with tooltips
 *   narrow  <900  bottom tab bar, group pages as a top tab strip
 *
 * Android always uses the phone tab bar. Pixel-class WebViews (Pixel 9 Pro XL
 * reports 1344 physical pixels) would otherwise look "wide" and hide it.
 */
export type LayoutMode = "wide" | "medium" | "narrow";

export function layoutModeForWidth(width: number, android = false): LayoutMode {
  if (android) return "narrow";
  if (width < 900) return "narrow";
  if (width < 1200) return "medium";
  return "wide";
}

function androidPhone(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.platform === "android") {
    return true;
  }
  if (typeof navigator !== "undefined" && isAndroidUserAgent(navigator.userAgent)) {
    // The Tauri Android app is a phone shell. Desktop browsers on Android
    // visiting the LAN viewer are a different origin; this module only ships
    // inside the Tauri frontend bundle.
    return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  }
  return false;
}

function read(): LayoutMode {
  if (typeof window === "undefined") return "wide";
  return layoutModeForWidth(window.innerWidth, androidPhone());
}

export function useLayoutMode(): LayoutMode {
  const [mode, setMode] = useState<LayoutMode>(read);

  useEffect(() => {
    // Two queries cover all three modes and only fire on an actual crossing,
    // which is much cheaper than listening to every resize event.
    const narrow = window.matchMedia("(max-width: 899.98px)");
    const medium = window.matchMedia("(max-width: 1199.98px)");
    const update = () => setMode(read());
    narrow.addEventListener("change", update);
    medium.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      narrow.removeEventListener("change", update);
      medium.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  return mode;
}
