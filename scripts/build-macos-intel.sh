#!/usr/bin/env bash
# Build an Intel (x86_64) macOS .app / .dmg of Vault Finance with Touch ID
# unlock, ad-hoc signed so it runs without a paid Apple Developer account.
#
# Target machine: Intel MacBook Pro, including the 2016 models that have
# Touch ID (Touch Bar). The triple is x86_64-apple-darwin.
#
# Prerequisites (install these first):
#   1. Xcode Command Line Tools:  xcode-select --install
#      Full Xcode is fine too. Accept the license: sudo xcodebuild -license accept
#   2. Rust (rustup):            https://rustup.rs
#   3. Node.js 22+:              https://nodejs.org  (or nvm / Homebrew)
#   4. pnpm 9:                   corepack enable && corepack prepare pnpm@9.15.4 --activate
#   5. wasm-pack:                cargo install wasm-pack --locked
#
# A 2016 MacBook Pro officially tops out at macOS Monterey and Xcode 14.2.
# Current Tauri / Rust toolchains may need a newer SDK than that Mac can
# install. If the local build fails for toolchain reasons, run the GitHub
# Actions workflow .github/workflows/build-macos-intel.yml on a current
# macOS runner; it cross-compiles the same Intel .dmg.
#
# Usage (from the repo root, on a Mac):
#   bash scripts/build-macos-intel.sh
#
# Output:
#   apps/desktop/src-tauri/target/x86_64-apple-darwin/release/bundle/macos/*.app
#   apps/desktop/src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/*.dmg

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

TARGET="x86_64-apple-darwin"
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-10.15}"

die() {
  echo "error: $*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. $2"
}

echo "==> Checking prerequisites"
[[ "$(uname -s)" == "Darwin" ]] || die "this script must run on macOS (found $(uname -s)). Use the GitHub Actions workflow on a Mac runner if you are on Linux."

need xcode-select "Install the Xcode Command Line Tools: xcode-select --install"
xcode-select -p >/dev/null 2>&1 || die "Xcode Command Line Tools are not selected. Run: xcode-select --install"
need rustc "Install Rust from https://rustup.rs"
need cargo "Install Rust from https://rustup.rs"
need rustup "Install Rust from https://rustup.rs"
need node "Install Node.js 22 or newer"
need pnpm "Enable pnpm 9: corepack enable && corepack prepare pnpm@9.15.4 --activate"
need codesign "codesign ships with the Xcode Command Line Tools"

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
[[ "$NODE_MAJOR" -ge 22 ]] || die "Node.js 22+ is required (found $(node -v))"

if ! command -v wasm-pack >/dev/null 2>&1; then
  echo "==> wasm-pack not found; installing with cargo"
  cargo install wasm-pack --locked
fi

echo "==> Host: $(uname -m)  target: $TARGET  deployment: $MACOSX_DEPLOYMENT_TARGET"
if [[ "$(uname -m)" != "x86_64" ]]; then
  echo "    note: this Mac is not Intel; the build will cross-compile an Intel binary."
fi

echo "==> Installing Rust targets"
rustup target add "$TARGET" wasm32-unknown-unknown

echo "==> Installing JavaScript dependencies"
pnpm install --frozen-lockfile

echo "==> Building shared workspace packages"
# Desktop `tsc` / Vite import `@vault/design-tokens`, `@vault/shared`, and
# `@vault/ui` from each package's `dist/`. Building those first avoids the
# "cannot find dist/index.d.ts" TypeScript errors from `pnpm tauri build`.
pnpm --filter '@vault/desktop^...' build

echo "==> Building Vault Finance for $TARGET (ad-hoc signing identity '-')"
# Local Intel builds do not ship auto-update artifacts: those need the
# maintainer's TAURI_SIGNING_PRIVATE_KEY. The .app/.dmg still install and run.
(
  cd "$ROOT/apps/desktop"
  pnpm tauri build \
    --target "$TARGET" \
    --bundles app,dmg \
    --config '{"bundle":{"createUpdaterArtifacts":false,"macOS":{"signingIdentity":"-"}}}'
)

BUNDLE_DIR="$ROOT/apps/desktop/src-tauri/target/$TARGET/release/bundle"
APP_PATH="$(find "$BUNDLE_DIR/macos" -maxdepth 1 -name '*.app' -print -quit 2>/dev/null || true)"
DMG_PATH="$(find "$BUNDLE_DIR/dmg" -maxdepth 1 -name '*.dmg' -print -quit 2>/dev/null || true)"

[[ -n "$APP_PATH" && -d "$APP_PATH" ]] || die "Tauri did not produce a .app under $BUNDLE_DIR/macos"

echo "==> Ad-hoc signing $APP_PATH"
# Deep ad-hoc signature. No Apple Developer identity, no entitlements file:
# Touch ID (LocalAuthentication) and the Login Keychain both work without
# Data Protection Keychain entitlements.
codesign --force --deep --sign - "$APP_PATH"
codesign --verify --deep --strict "$APP_PATH" || true
codesign -dv --verbose=2 "$APP_PATH" 2>&1 | sed 's/^/    /'

if [[ -n "$DMG_PATH" && -f "$DMG_PATH" ]]; then
  echo "==> Ad-hoc signing $DMG_PATH"
  codesign --force --sign - "$DMG_PATH" || true
fi

echo
echo "Build finished."
echo "  App: ${APP_PATH}"
[[ -n "$DMG_PATH" ]] && echo "  DMG: ${DMG_PATH}"
echo
echo "Install: open the .dmg and drag Vault Finance to Applications."
echo "First launch of an un-notarized build:"
echo "  macOS 15+: open the app, dismiss the warning, then System Settings →"
echo "             Privacy & Security → Open Anyway."
echo "  Earlier:   right-click the app → Open."
echo "If macOS says the app is damaged:"
echo "  xattr -cr \"/Applications/Vault Finance.app\""
echo
echo "Then connect to your LAN server (for example https://192.168.4.44:8443),"
echo "confirm the certificate fingerprint, sign in with your password, and turn"
echo "on Settings → Sign in with Touch ID."
