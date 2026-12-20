/**
 * Android WebView host helpers for Pixel-class phones (including the
 * Pixel 9 Pro XL, whose panel is 1344×2992 physical pixels).
 *
 * The native plugin turns on a device-width viewport and writes WindowInsets
 * into `--safe-*`. This module covers the cases the WebView still gets wrong:
 * a layout width that looks like physical pixels, and applying insets if the
 * first native push landed before the document was ready.
 */

export interface AndroidInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
  ime: number;
}

/** True when the WebView is reporting physical pixels instead of CSS pixels. */
export function viewportLooksLikePhysicalPixels(
  innerWidth: number,
  screenWidth: number,
  devicePixelRatio: number,
): boolean {
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const cssWidth = screenWidth / dpr;
  return innerWidth >= 900 && cssWidth > 0 && innerWidth > cssWidth * 1.4;
}

/** Pin the viewport to CSS pixels when the WebView ignored device-width. */
export function ensureAndroidDeviceWidthViewport(
  doc: Document = document,
  win: Window = window,
): void {
  const meta = doc.querySelector('meta[name="viewport"]');
  if (!meta) return;
  meta.setAttribute(
    "content",
    "width=device-width, initial-scale=1.0, viewport-fit=cover, maximum-scale=1.0",
  );
  if (
    viewportLooksLikePhysicalPixels(win.innerWidth, win.screen.width, win.devicePixelRatio)
  ) {
    const dpr = win.devicePixelRatio > 0 ? win.devicePixelRatio : 1;
    const cssWidth = Math.max(320, Math.round(win.screen.width / dpr));
    meta.setAttribute(
      "content",
      `width=${cssWidth}, initial-scale=1.0, viewport-fit=cover, maximum-scale=1.0`,
    );
  }
}

function px(n: number): string {
  const v = Number.isFinite(n) && n > 0 ? n : 0;
  return `${Math.round(v * 100) / 100}px`;
}

/** Write native insets into the same `--safe-*` variables the iOS layout uses. */
export function applyAndroidInsets(insets: AndroidInsets, root: HTMLElement = document.documentElement): void {
  const ime = Number.isFinite(insets.ime) ? Math.max(0, insets.ime) : 0;
  const bottom = Math.max(Number.isFinite(insets.bottom) ? insets.bottom : 0, ime);
  root.style.setProperty("--safe-top", px(insets.top));
  root.style.setProperty("--safe-right", px(insets.right));
  root.style.setProperty("--safe-bottom", px(bottom));
  root.style.setProperty("--safe-left", px(insets.left));
  root.style.setProperty("--android-ime", px(ime));
  if (ime > 120) root.dataset.keyboard = "open";
  else if (root.dataset.keyboard === "open") delete root.dataset.keyboard;
}

export function isAndroidUserAgent(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /Android/i.test(ua);
}
