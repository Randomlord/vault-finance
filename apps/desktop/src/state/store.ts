import {
  ApiClient,
  ApiRequestError,
  AiLevel,
  DeviceApprovalChallenge,
  DeviceIdentity,
  type ConnectionStatus,
  type TokenPair,
  type User,
} from "@vault/shared";
import { applyTheme, isTheme, type Theme } from "@vault/design-tokens";
import { DEFAULT_REVIEW_PREFS, parseReviewPrefs, type ReviewPrefs } from "../lib/reviewPrefs.js";
import { create } from "zustand";
import {
  getPlatform,
  type BiometricResult,
  type BiometricStatus,
  type HostPlatform,
  type ProbeResult,
  type TailscaleActionResult,
  type TailscaleStatus,
} from "../platform/index.js";
import { getPrivateNetwork, usesTailscaleClient } from "../lib/privateNetwork.js";
import {
  alternateAddressKey,
  alternateTrust,
  downgradesTransport,
  makeReselect,
  newRoute,
  routedFetch,
  routedStreamFetch,
  type ServerRoute,
} from "../lib/serverRoute.js";
import { describeProbeFailure, runChecks, type UiCheck } from "../lib/startupChecks.js";
import { applyPhonePreviewLook, isPreview, signInPhonePreview } from "../platform/phonePreview.js";

export const APP_VERSION = "0.2.4";

export type Screen =
  | { name: "boot" }
  | { name: "connect"; error?: string }
  | { name: "trust"; address: string; probe: ProbeResult }
  | { name: "setup" }
  | { name: "login"; notice?: string }
  /** Password was right; this device waits for the server to approve it (ADR-0009). */
  | { name: "approval"; challenge: DeviceApprovalChallenge; userName: string }
  | { name: "shell" };

/**
 * The startup screen (shown while screen is "boot"). running → checks are
 * filling in; review → finished with warnings, about to open; blocked → an
 * error stops here until the user acts.
 */
export interface StartupState {
  phase: "running" | "review" | "blocked" | "done";
  checks: UiCheck[];
  /** The server answered, so "Continue anyway" can make sense. */
  canContinue: boolean;
}

/** Desktop self-update, shared by the header button and the Settings card. */
export type AppUpdateState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "none" }
  | { phase: "available"; version: string }
  | { phase: "installing"; version: string; progress: number }
  | { phase: "error"; message: string; version?: string };

export interface AppState {
  platform: HostPlatform;
  client: ApiClient;
  screen: Screen;
  serverAddress: string | null;
  /** The server to return to if the user backs out of the connect flow; null
   *  on first-ever launch (nothing to go back to). */
  priorAddress: string | null;
  /** The server's other address (say, home and VPN), if one has been added. */
  alternateAddress: string | null;
  /** Whichever address requests are going to right now. */
  activeAddress: string | null;
  connection: ConnectionStatus;
  user: User | null;
  theme: Theme;
  /** Settings → Finance reviews (per device). */
  reviewPrefs: ReviewPrefs;
  /** Assistant auto mode: apply its proposed changes without asking (per device). */
  aiAutoApply: boolean;
  /** Sidebar groups the user folded up, and whether the sidebar is shrunk to icons. Per device. */
  navCollapsed: string[];
  sidebarMini: boolean;
  /** Show the cash-flow diagram on Home (per device; on by default). */
  showSankey: boolean;
  /**
   * Show the start-up checks? Only for the household owner: remembered per
   * device from the last sign-in (startup runs before anyone signs in). On
   * until someone has signed in here, since a fresh install is the owner's.
   */
  showStartupChecks: boolean;
  setNavCollapsed(groups: string[]): Promise<void>;
  setSidebarMini(mini: boolean): Promise<void>;
  setShowSankey(show: boolean): Promise<void>;
  /** Lock after this many idle minutes (0 = never). Per device. */
  autoLockMinutes: number;
  /** Assistant AI level: Low (fast) … High (thinks first). Per device. */
  aiLevel: AiLevel;
  /** Whether AI is on AND configured — gates every AI surface (off by default). */
  aiVisible: boolean;
  /** The household's own name ("The Carters"); null until the owner sets one. */
  householdName: string | null;
  /**
   * A saved session exists but this device requires a biometric check before
   * showing it. The login screen renders in "locked" mode while this is set.
   */
  lockedUser: User | null;
  /** This device's biometric hardware, checked once at boot. */
  biometric: BiometricStatus | null;
  /** Users enrolled for biometric sign-in on this device, for the current server. */
  biometricUserIds: string[];
  appUpdate: AppUpdateState;
  startup: StartupState;
  /** Whether the OS keychain answered at boot (feeds the "This computer" check). */
  keychainOk: boolean;
  /** Last known Tailscale state on this computer; null where unsupported. */
  tailscale: TailscaleStatus | null;

  /** Run the startup checks for the saved server, then open the app (or stop on an error). */
  runStartup(): Promise<void>;
  /** Leave the startup screen and continue to setup / sign-in / the app. */
  continueFromStartup(): Promise<void>;
  refreshTailscale(): Promise<TailscaleStatus | null>;
  /** Turn Tailscale on; opens the sign-in page in the browser when it needs one. */
  turnOnTailscale(): Promise<TailscaleActionResult | null>;
  turnOffTailscale(): Promise<TailscaleActionResult | null>;
  /** Make sure this install has its saved device identity for the current server. */
  ensureDeviceIdentity(): Promise<void>;
  /** Show the "waiting for approval" screen for a DEVICE_APPROVAL_REQUIRED answer. */
  awaitApproval(err: ApiRequestError, userName: string): boolean;

  /** Probe an address; route to trust confirmation or straight on. */
  connectTo(address: string): Promise<void>;
  /** User confirmed the fingerprint on the trust screen. */
  confirmTrust(): Promise<void>;
  /** Decide setup/login/shell for the active server. */
  routeForServer(): Promise<void>;
  signedIn(user: User): void;
  signOut(): Promise<void>;
  setTheme(theme: Theme): Promise<void>;
  setReviewPrefs(prefs: ReviewPrefs): Promise<void>;
  setAiAutoApply(on: boolean): Promise<void>;
  /** Hide everything behind the unlock screen; the session is kept for a quick unlock. */
  /** "away": the app left the screen (iPhone), so unlocking shows only a padlock first. */
  lock(reason?: "away"): void;
  /** The current lock happened because the app left the screen. */
  lockedAway: boolean;
  setAutoLockMinutes(minutes: number): Promise<void>;
  setAiLevel(level: AiLevel): Promise<void>;
  changeServer(): Promise<void>;
  /** Move requests to this address once a check has found it answering. */
  setActiveAddress(address: string): void;
  /**
   * Add the server's other address after checking it's the same server.
   * `confirmed` is the fingerprint the person has just approved, for a server
   * whose certificate there's no pin to compare with.
   */
  saveAlternateAddress(raw: string, confirmed?: string): Promise<SaveAlternateResult>;
  removeAlternateAddress(): Promise<void>;
  /** Back out of the connect screen, restoring the prior server. No-op (and no
   *  button shown) when there's no prior server to return to. */
  cancelConnect(): Promise<void>;
  /** Decline a trust prompt: return to the connect screen without pinning. */
  declineTrust(): void;
  /** Re-check AI status and update aiVisible (called after login and after saving AI settings). */
  refreshAiEnabled(): Promise<void>;
  setHouseholdName(name: string | null): void;
  /** Enroll the signed-in user: OS prompt, then a server-issued device key into the keychain. */
  enableBiometric(): Promise<BiometricResult>;
  /** Forget this device's key locally and revoke it on the server. */
  disableBiometric(): Promise<void>;
  /** OS prompt, then resume the locked session or sign in with the device key. */
  unlockWithBiometric(userId: string): Promise<BiometricResult>;
  checkAppUpdate(opts?: { silent?: boolean }): Promise<void>;
  installAppUpdate(): Promise<void>;
}

const TOKENS_KEY = "refresh-tokens";
const ADDRESS_KEY = "server-address";

export type SaveAlternateResult =
  | { status: "saved" }
  | { status: "confirm"; address: string; fingerprint: string }
  | { status: "error"; message: string };
const THEME_KEY = "theme";
const REVIEW_PREFS_KEY = "review-prefs";
const AI_AUTO_APPLY_KEY = "ai-auto-apply";
const AI_LEVEL_KEY = "ai-level";
const AUTO_LOCK_KEY = "auto-lock-minutes";
const NAV_COLLAPSED_KEY = "nav-collapsed";
const SIDEBAR_MINI_KEY = "sidebar-mini";
const SHOW_SANKEY_KEY = "show-cashflow-diagram";
const STARTUP_CHECKS_KEY = "startup-checks";
export const AUTO_LOCK_DEFAULT = 5;
export function parseStringList(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function parseAutoLock(raw: string | null): number {
  const n = raw === null ? AUTO_LOCK_DEFAULT : Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 240 ? n : AUTO_LOCK_DEFAULT;
}
/** Non-secret list of enrolled user ids, so the login screen needn't touch the keychain. */
const biometricUsersKey = (address: string) => `biometric-users:${address}`;
/** Keychain entry holding `{ id, key }` for one user's device key on one server. */
export const deviceKeySecret = (address: string, userId: string) =>
  `device-key:${address}:${userId}`;

/** Keychain entry for this install's identity on one server (ADR-0009). */
const deviceIdentityKey = (address: string) => `device-identity:${address}`;
let deviceIdentity: DeviceIdentity | null = null;
/** This install's identity for the current server (null until loaded). */
export const currentDeviceIdentity = (): DeviceIdentity | null => deviceIdentity;

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Load (or create on first use) the device id + secret this install uses
 * with `address`. Kept in the OS keychain; if that's unavailable, in the app's
 * settings file so the device isn't asked for approval on every launch.
 */
async function loadDeviceIdentity(platform: HostPlatform, address: string): Promise<DeviceIdentity> {
  const key = deviceIdentityKey(address);
  const parse = (raw: string | null) => {
    try {
      return raw ? DeviceIdentity.parse(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  };
  const fromKeychain = parse(await withTimeout(platform.getSecret(key), 3000, "keychain read").catch(() => null));
  if (fromKeychain) return fromKeychain;
  const fromStore = parse(await platform.loadValue(key).catch(() => null));
  if (fromStore) return fromStore;

  const fresh: DeviceIdentity = { deviceId: crypto.randomUUID(), deviceSecret: randomSecret() };
  try {
    await platform.setSecret(key, JSON.stringify(fresh));
  } catch {
    await platform.saveValue(key, JSON.stringify(fresh)).catch(() => {});
  }
  return fresh;
}

// Tokens live outside React state: the ApiClient reads them synchronously and
// they must never trigger re-renders. Persisted to the platform secret store.
let tokens: TokenPair | null = null;
let route: ServerRoute = newRoute("");
const getRoute = () => route;
let platformRef: HostPlatform | null = null;

function persistTokens(next: TokenPair | null) {
  tokens = next;
  if (!platformRef) return;
  // Best-effort: the in-memory `tokens` above already drives this session, so
  // a locked/unavailable OS keychain just means the session won't survive a
  // restart — it must never throw into the caller.
  void (next
    ? platformRef.setSecret(TOKENS_KEY, JSON.stringify(next))
    : platformRef.deleteSecret(TOKENS_KEY)
  ).catch((err) => console.error("keychain write failed; session is memory-only", err));
}

export const useApp = create<AppState>((set, get) => ({
  // Filled in by bootstrap() before the first render; the casts keep the
  // store type honest for every consumer after boot.
  platform: null as unknown as HostPlatform,
  client: null as unknown as ApiClient,
  screen: { name: "boot" },
  serverAddress: null,
  priorAddress: null,
  alternateAddress: null,
  activeAddress: null,
  connection: "online",
  user: null,
  theme: "light",
  reviewPrefs: DEFAULT_REVIEW_PREFS,
  aiAutoApply: false,
  aiLevel: "medium",
  autoLockMinutes: AUTO_LOCK_DEFAULT,
  navCollapsed: [],
  sidebarMini: false,
  showSankey: true,
  showStartupChecks: true,
  aiVisible: false,
  householdName: null,
  lockedUser: null,
  biometric: null,
  biometricUserIds: [],
  appUpdate: { phase: "idle" },
  startup: { phase: "running", checks: [], canContinue: false },
  keychainOk: true,
  tailscale: null,

  async ensureDeviceIdentity() {
    const { platform, serverAddress } = get();
    if (!serverAddress) return;
    try {
      deviceIdentity = await loadDeviceIdentity(platform, serverAddress);
    } catch (err) {
      console.error("couldn't load this device's identity", err);
    }
  },

  awaitApproval(err, userName) {
    if (err.code !== "DEVICE_APPROVAL_REQUIRED") return false;
    const parsed = DeviceApprovalChallenge.safeParse(err.fields);
    if (!parsed.success) return false;
    set({ screen: { name: "approval", challenge: parsed.data, userName } });
    return true;
  },

  async runStartup() {
    const { platform, client, serverAddress, keychainOk } = get();
    if (!serverAddress) {
      set({ screen: { name: "connect" } });
      return;
    }
    set({ screen: { name: "boot" }, startup: { phase: "running", checks: [], canContinue: false } });
    const outcome = await runChecks(
      {
        platform,
        client,
        address: serverAddress,
        appVersion: APP_VERSION,
        keychainOk,
        hasSession: tokens !== null,
        alternateAddress: get().alternateAddress,
        onRoute: get().setActiveAddress,
      },
      (checks) => set({ startup: { phase: "running", checks, canContinue: false } }),
    );
    if (outcome.tailscale) set({ tailscale: outcome.tailscale });
    const canContinue = outcome.probe?.reachable === true;
    if (outcome.blocked) {
      set({ startup: { phase: "blocked", checks: outcome.checks, canContinue } });
      return;
    }
    const warned = outcome.checks.some((c) => c.level === "warn");
    set({ startup: { phase: warned ? "review" : "done", checks: outcome.checks, canContinue } });
    // With warnings, the startup screen shows them briefly and continues itself.
    if (!warned) await get().continueFromStartup();
  },

  async continueFromStartup() {
    if (get().screen.name !== "boot") return;
    set((st) => ({ startup: { ...st.startup, phase: "done" } }));
    try {
      await get().routeForServer();
    } catch (err) {
      console.error("routing to server failed", err);
      set({ screen: { name: "connect", error: "Couldn't reach the saved server. Check the address below." } });
    }
  },

  async refreshTailscale() {
    const { platform } = get();
    if (!platform.tailscaleStatus || !usesTailscaleClient(getPrivateNetwork())) {
      set({ tailscale: null });
      return null;
    }
    const status = await platform.tailscaleStatus().catch(() => null);
    set({ tailscale: status });
    return status;
  },

  async turnOnTailscale() {
    const { platform } = get();
    if (!platform.tailscaleUp) return null;
    const result = await platform.tailscaleUp();
    set({ tailscale: result.status });
    if (result.status.authUrl && platform.openExternal) {
      await platform.openExternal(result.status.authUrl).catch(() => {});
    }
    return result;
  },

  async turnOffTailscale() {
    const { platform } = get();
    if (!platform.tailscaleDown) return null;
    const result = await platform.tailscaleDown();
    set({ tailscale: result.status });
    return result;
  },

  async connectTo(rawAddress) {
    const address = normalizeAddress(rawAddress);
    if (!address) {
      set({ screen: { name: "connect", error: "Enter a server address, e.g. https://192.168.1.10:8443" } });
      return;
    }
    const { platform } = get();
    const probe = await platform.probeServer(address);
    if (!probe.reachable) {
      const why = describeProbeFailure(probe, address);
      set({ screen: { name: "connect", error: `${why.detail} ${why.hint}` } });
      void get().refreshTailscale();
      return;
    }

    const alreadyPinned = await platform.getPin(address);
    const needsTrust =
      platform.kind === "tauri" && !probe.trustedByOs && !alreadyPinned;

    set({ serverAddress: address });
    await platform.saveValue(ADDRESS_KEY, address);
    rebuildClient(set, get, address);
    await loadAlternateAddress(set, get, address);
    await get().ensureDeviceIdentity();

    if (needsTrust) {
      set({ screen: { name: "trust", address, probe } });
    } else {
      await get().routeForServer();
    }
  },

  async confirmTrust() {
    const { screen, platform } = get();
    if (screen.name !== "trust") return;
    await platform.trustServer(screen.address, screen.probe.fingerprint ?? null);
    await get().routeForServer();
  },

  async routeForServer() {
    const { client } = get();
    try {
      const { needsSetup } = await client.setupStatus();
      if (needsSetup) {
        set({ screen: { name: "setup" } });
        return;
      }
      await loadBiometricUsers(set, get);
      if (tokens) {
        try {
          const user = await client.me();
          // Dev-only design preview: straight in (phonePreview.ts).
          if (import.meta.env.DEV && isPreview()) {
            // The preview device has Face ID on for this profile.
            const address = get().serverAddress;
            if (address) {
              set({ biometricUserIds: [user.id] });
              void get().platform.saveValue(biometricUsersKey(address), JSON.stringify([user.id]));
            }
            get().signedIn(user);
            return;
          }
          // The app always opens locked: keep the session, but make the
          // user prove it's them first (biometrics or their password).
          set({ user: null, lockedUser: user, screen: { name: "login" } });
          return;
        } catch {
          persistTokens(null); // stale/revoked session — fall through to login
        }
      }
      set({ screen: { name: "login" } });
    } catch {
      set({
        screen: {
          name: "connect",
          error: "Reached the address, but it didn't answer like a Vault Finance server.",
        },
      });
    }
  },

  signedIn(user) {
    set({ user, lockedUser: null, lockedAway: false, screen: { name: "shell" } });
    // Only the owner sees the start-up checks on this device from now on.
    const showStartupChecks = user.role === "owner";
    set({ showStartupChecks });
    void get().platform.saveValue(STARTUP_CHECKS_KEY, showStartupChecks ? "on" : "off").catch(() => {});
    void get().refreshAiEnabled();
    get()
      .client.household()
      .then((h) => set({ householdName: h.name }))
      .catch(() => {});
  },

  setHouseholdName(name) {
    set({ householdName: name });
  },

  async enableBiometric() {
    const { platform, client, serverAddress, user } = get();
    if (!serverAddress || !user) return { ok: false, reason: "unavailable" };
    const status = await platform.biometricStatus();
    set({ biometric: status });
    if (!status.available) {
      return { ok: false, reason: "unavailable", ...(status.reason ? { message: status.reason } : {}) };
    }

    const check = await platform.biometricAuthenticate(`Turn on ${status.label} for Vault Finance`);
    if (!check.ok) return check;

    const created = await client.createDeviceKey({
      deviceName: platform.deviceName,
      platform: platform.platformName,
    });
    try {
      await platform.setSecret(deviceKeySecret(serverAddress, user.id), JSON.stringify(created));
    } catch {
      // No keychain, no biometric sign-in — don't leave a live key behind.
      await client.revokeDeviceKey(created.id).catch(() => {});
      return {
        ok: false,
        reason: "unavailable",
        message: "Couldn't save to this computer's keychain, so biometric sign-in can't be turned on.",
      };
    }
    await saveBiometricUsers(set, get, [...new Set([...get().biometricUserIds, user.id])]);
    return { ok: true };
  },

  async disableBiometric() {
    const { platform, client, serverAddress, user } = get();
    if (!serverAddress || !user) return;
    const secretName = deviceKeySecret(serverAddress, user.id);
    const stored = await platform.getSecret(secretName).catch(() => null);
    const id = parseDeviceKey(stored)?.id;
    if (id) await client.revokeDeviceKey(id).catch(() => {});
    await platform.deleteSecret(secretName).catch(() => {});
    await saveBiometricUsers(set, get, get().biometricUserIds.filter((u) => u !== user.id));
  },

  async unlockWithBiometric(userId) {
    const { platform, client, serverAddress, lockedUser } = get();
    if (!serverAddress) return { ok: false, reason: "unavailable" };
    const label = get().biometric?.label ?? "biometrics";
    const check = await platform.biometricAuthenticate("Sign in to Vault Finance");
    if (!check.ok) return check;

    // Same person as the saved session: just let them back in.
    if (lockedUser?.id === userId && tokens) {
      get().signedIn(lockedUser);
      return { ok: true };
    }

    const stored = parseDeviceKey(
      await platform.getSecret(deviceKeySecret(serverAddress, userId)).catch(() => null),
    );
    const forget = () =>
      saveBiometricUsers(set, get, get().biometricUserIds.filter((u) => u !== userId));
    if (!stored) {
      await forget();
      return {
        ok: false,
        reason: "unavailable",
        message: `This device's ${label} key is missing. Sign in with your password, then turn it back on in Settings.`,
      };
    }
    // A different person's session was waiting — end it before switching.
    if (tokens) await client.logout();
    try {
      const result = await client.loginWithDeviceKey({
        key: stored.key,
        deviceName: platform.deviceName,
        platform: platform.platformName,
      });
      get().signedIn(result.user);
      return { ok: true };
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        await platform.deleteSecret(deviceKeySecret(serverAddress, userId)).catch(() => {});
        await forget();
        return {
          ok: false,
          reason: "unavailable",
          message: `${label} sign-in was turned off for this device. Sign in with your password.`,
        };
      }
      return {
        ok: false,
        reason: "unavailable",
        message:
          err instanceof ApiRequestError && err.code === "RATE_LIMITED"
            ? "Too many attempts — wait a few minutes and try again."
            : "Lost the connection to the server.",
      };
    }
  },

  async checkAppUpdate({ silent = false } = {}) {
    const { platform, appUpdate } = get();
    if (platform.kind !== "tauri") return;
    if (appUpdate.phase === "checking" || appUpdate.phase === "installing") return;
    if (!silent) set({ appUpdate: { phase: "checking" } });
    try {
      const update = await platform.checkForUpdate();
      set({ appUpdate: update ? { phase: "available", version: update.version } : { phase: "none" } });
    } catch (err) {
      // Background checks stay quiet (offline laptops shouldn't nag); a check
      // the user asked for reports why it failed.
      set({
        appUpdate: silent
          ? appUpdate
          : {
              phase: "error",
              message: err instanceof Error ? err.message : "Couldn't reach the update server.",
            },
      });
    }
  },

  async installAppUpdate() {
    const { platform, appUpdate } = get();
    if (appUpdate.phase !== "available" && !(appUpdate.phase === "error" && appUpdate.version)) {
      return;
    }
    const version = appUpdate.version!;
    set({ appUpdate: { phase: "installing", version, progress: 0 } });
    try {
      await platform.installUpdateAndRestart((progress) =>
        set({ appUpdate: { phase: "installing", version, progress } }),
      );
    } catch (err) {
      set({
        appUpdate: {
          phase: "error",
          version,
          message: err instanceof Error ? err.message : String(err || "The update failed to install."),
        },
      });
    }
  },

  async refreshAiEnabled() {
    try {
      const status = await get().client.aiStatus();
      set({ aiVisible: status.enabled && status.configured });
    } catch {
      set({ aiVisible: false });
    }
  },

  lockedAway: false,

  lock(reason) {
    const { user, screen } = get();
    if (!user || screen.name !== "shell") return;
    set({ user: null, lockedUser: user, aiVisible: false, lockedAway: reason === "away", screen: { name: "login" } });
  },

  async setNavCollapsed(navCollapsed) {
    set({ navCollapsed });
    await get().platform.saveValue(NAV_COLLAPSED_KEY, JSON.stringify(navCollapsed));
  },

  async setShowSankey(showSankey) {
    set({ showSankey });
    await get().platform.saveValue(SHOW_SANKEY_KEY, showSankey ? "on" : "off");
  },

  async setSidebarMini(sidebarMini) {
    set({ sidebarMini });
    await get().platform.saveValue(SIDEBAR_MINI_KEY, sidebarMini ? "on" : "off");
  },

  async setAutoLockMinutes(autoLockMinutes) {
    set({ autoLockMinutes });
    await get().platform.saveValue(AUTO_LOCK_KEY, String(autoLockMinutes));
  },

  async signOut() {
    await get().client.logout();
    set({ user: null, lockedUser: null, aiVisible: false, screen: { name: "login" } });
  },

  async setTheme(theme) {
    applyTheme(theme);
    set({ theme });
    await get().platform.saveValue(THEME_KEY, theme);
  },

  async setReviewPrefs(reviewPrefs) {
    set({ reviewPrefs });
    await get().platform.saveValue(REVIEW_PREFS_KEY, JSON.stringify(reviewPrefs));
  },

  async setAiAutoApply(aiAutoApply) {
    set({ aiAutoApply });
    await get().platform.saveValue(AI_AUTO_APPLY_KEY, aiAutoApply ? "on" : "off");
  },

  async setAiLevel(aiLevel) {
    set({ aiLevel });
    await get().platform.saveValue(AI_LEVEL_KEY, aiLevel);
  },

  /** Settings → connect to a different server. Keeps the pin; drops the session. */
  async changeServer() {
    // Non-destructive: keep the current server/session so the user can cancel
    // back out. The old server is only replaced once a new connection actually
    // succeeds (connectTo persists the new address). Remember where we were so
    // the connect screen can offer a way back.
    set({ priorAddress: get().serverAddress, screen: { name: "connect" } });
  },

  setActiveAddress(address) {
    route.active = address;
    set({ activeAddress: address });
  },

  async saveAlternateAddress(raw, confirmed) {
    const { platform, serverAddress } = get();
    const address = normalizeAddress(raw);
    if (!serverAddress) return { status: "error", message: "Connect to a server first." };
    if (!address) return { status: "error", message: "Enter an address, e.g. https://100.64.0.5:8443" };
    if (address === serverAddress) {
      return { status: "error", message: "That's the address you're already using. Enter the server's other address." };
    }
    if (downgradesTransport(serverAddress, address)) {
      return { status: "error", message: "The second address has to start with https://, so your sign-in stays encrypted." };
    }
    const probe = await platform.probeServer(address);
    if (!probe.reachable) {
      return {
        status: "error",
        message:
          "That address didn't answer. It has to answer once so the app can check it's your server. If it's a VPN address, turn the VPN on and try again.",
      };
    }
    const trust = alternateTrust(platform.kind, await platform.getPin(serverAddress), probe);
    if (trust.kind === "mismatch") {
      return {
        status: "error",
        message:
          "That address has a different security certificate from your server, so it wasn't added. Check that it's the same server.",
      };
    }
    if (trust.kind === "confirm" && trust.fingerprint !== confirmed) {
      return { status: "confirm", address, fingerprint: trust.fingerprint };
    }
    if (trust.kind !== "os") await platform.trustServer(address, trust.fingerprint);
    await platform.saveValue(alternateAddressKey(serverAddress), address);
    route.alternate = address;
    set({ alternateAddress: address });
    return { status: "saved" };
  },

  async removeAlternateAddress() {
    const { platform, serverAddress, alternateAddress } = get();
    if (!serverAddress || !alternateAddress) return;
    await platform.deleteValue(alternateAddressKey(serverAddress));
    await platform.forgetPin(alternateAddress);
    route.alternate = null;
    route.active = serverAddress;
    set({ alternateAddress: null, activeAddress: serverAddress });
  },

  async cancelConnect() {
    const prior = get().priorAddress;
    if (!prior) return;
    set({ priorAddress: null, serverAddress: prior });
    await get().platform.saveValue(ADDRESS_KEY, prior);
    rebuildClient(set, get, prior);
    await loadAlternateAddress(set, get, prior);
    await get().ensureDeviceIdentity();
    await get().routeForServer();
  },

  declineTrust() {
    set({ screen: { name: "connect" } });
  },
}));

function parseDeviceKey(raw: string | null): { id: string; key: string } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { id?: unknown; key?: unknown };
    return typeof v.id === "string" && typeof v.key === "string" ? { id: v.id, key: v.key } : null;
  } catch {
    return null;
  }
}

async function loadBiometricUsers(
  set: (partial: Partial<AppState>) => void,
  get: () => AppState,
) {
  const { platform, serverAddress } = get();
  let ids: string[] = [];
  if (serverAddress) {
    try {
      const raw = await platform.loadValue(biometricUsersKey(serverAddress));
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) ids = parsed.filter((x): x is string => typeof x === "string");
    } catch (err) {
      console.error("loading biometric enrollments failed", err);
    }
  }
  set({ biometricUserIds: ids });
}

async function saveBiometricUsers(
  set: (partial: Partial<AppState>) => void,
  get: () => AppState,
  ids: string[],
) {
  set({ biometricUserIds: ids });
  const { platform, serverAddress } = get();
  if (serverAddress) await platform.saveValue(biometricUsersKey(serverAddress), JSON.stringify(ids));
}

function normalizeAddress(raw: string): string | null {
  let s = raw.trim().replace(/\/+$/, "");
  if (!s) return null;
  if (!/^https?:\/\//.test(s)) s = `https://${s}`;
  try {
    return new URL(s).origin;
  } catch {
    return null;
  }
}

/** Saved per server, so a different server never inherits this one's second address. */
async function loadAlternateAddress(
  set: (partial: Partial<AppState>) => void,
  get: () => AppState,
  address: string,
) {
  const alternate = await get().platform.loadValue(alternateAddressKey(address)).catch(() => null);
  route.alternate = alternate;
  set({ alternateAddress: alternate });
}

function rebuildClient(
  set: (partial: Partial<AppState>) => void,
  get: () => AppState,
  address: string,
) {
  const { platform } = get();
  route = newRoute(address);
  set({ alternateAddress: null, activeAddress: address });
  const findAddress = makeReselect(platform, getRoute);
  const reselect = async () => {
    await findAddress();
    set({ activeAddress: route.active });
  };
  const client = new ApiClient({
    baseUrl: address,
    clientVersion: APP_VERSION,
    fetchImpl: routedFetch(platform.fetchImpl, getRoute, reselect),
    streamFetchImpl: routedStreamFetch(platform.streamFetchImpl, getRoute),
    getTokens: () => tokens,
    setTokens: persistTokens,
    getDeviceIdentity: () => deviceIdentity,
    onAuthLost: () => {
      // During the startup checks, let them finish: routing afterwards sees
      // no session and lands on sign-in anyway.
      if (get().screen.name === "boot") {
        set({ user: null, lockedUser: null });
        return;
      }
      set({ user: null, lockedUser: null, screen: { name: "login" } });
    },
    onConnectionChange: (connection) => set({ connection }),
  });
  set({ client });
}

/**
 * Reject if `p` doesn't settle within `ms`. Used to guard boot-critical calls
 * that talk to the OS (the keychain in particular): on Linux a locked or
 * unavailable Secret Service can block indefinitely, and the app must still
 * boot — a missing session just means "logged out", never a frozen spinner.
 */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms),
    ),
  ]);
}

const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Quietly look for a new desktop release shortly after launch, then every 6 hours. */
function startUpdateChecks() {
  const check = () => void useApp.getState().checkAppUpdate({ silent: true });
  setTimeout(check, 10_000);
  setInterval(check, UPDATE_CHECK_EVERY_MS);
}

/** Load persisted state and decide the first screen. Called once before render. */
export async function bootstrap(): Promise<void> {
  let platform: HostPlatform;
  try {
    platform = await getPlatform();
  } catch (err) {
    console.error("platform init failed", err);
    useApp.setState({ screen: { name: "connect" } });
    return;
  }
  platformRef = platform;
  useApp.setState({ platform });
  // Dev-only design preview (phonePreview.ts). The DEV check is here, at the
  // call site, so release builds drop the preview code entirely.
  if (import.meta.env.DEV) {
    applyPhonePreviewLook();
    await signInPhonePreview({
      getSecret: (k) => platform.getSecret(k),
      saveValue: (k, v) => platform.saveValue(k, v),
      setSecret: (k, v) => platform.setSecret(k, v),
      addressKey: ADDRESS_KEY,
      tokensKey: TOKENS_KEY,
      identityKey: deviceIdentityKey,
      biometricUsersKey,
    }).catch((err: unknown) => console.error("phone preview sign-in failed", err));
  }
  void platform.biometricStatus().then((biometric) => useApp.setState({ biometric }));
  startUpdateChecks();

  try {
    const storedTheme = await platform.loadValue(THEME_KEY);
    // Default to the light "premium" look (matches the design references); users
    // can switch to automatic/dark/oled/contrast in Settings.
    const theme: Theme = isTheme(storedTheme) ? storedTheme : "light";
    applyTheme(theme);
    useApp.setState({ theme });
  } catch (err) {
    console.error("loading theme failed; using default", err);
  }
  try {
    useApp.setState({
      reviewPrefs: parseReviewPrefs(await platform.loadValue(REVIEW_PREFS_KEY)),
      aiAutoApply: (await platform.loadValue(AI_AUTO_APPLY_KEY)) === "on",
      aiLevel: AiLevel.catch("medium").parse(await platform.loadValue(AI_LEVEL_KEY)),
      autoLockMinutes: parseAutoLock(await platform.loadValue(AUTO_LOCK_KEY)),
      navCollapsed: parseStringList(await platform.loadValue(NAV_COLLAPSED_KEY)),
      sidebarMini: (await platform.loadValue(SIDEBAR_MINI_KEY)) === "on",
      showSankey: (await platform.loadValue(SHOW_SANKEY_KEY)) !== "off",
      showStartupChecks: (await platform.loadValue(STARTUP_CHECKS_KEY)) !== "off",
    });
  } catch (err) {
    console.error("loading review preferences failed; using defaults", err);
  }

  // The OS keychain is best-effort: if it's locked, missing, or slow (common
  // on headless/autologin Linux), we boot logged-out rather than hang.
  try {
    const storedTokens = await withTimeout(
      platform.getSecret(TOKENS_KEY),
      3000,
      "keychain read",
    );
    if (storedTokens) tokens = JSON.parse(storedTokens) as TokenPair;
  } catch (err) {
    console.error("keychain unavailable; continuing without a saved session", err);
    tokens = null;
    useApp.setState({ keychainOk: false });
  }

  let address: string | null = null;
  try {
    address = await platform.loadValue(ADDRESS_KEY);
  } catch (err) {
    console.error("loading server address failed", err);
  }
  if (!address) {
    useApp.setState({ screen: { name: "connect" } });
    void useApp.getState().refreshTailscale();
    return;
  }

  useApp.setState({ serverAddress: address });
  rebuildClient((p) => useApp.setState(p), useApp.getState, address);
  await loadAlternateAddress((p) => useApp.setState(p), useApp.getState, address);
  await useApp.getState().ensureDeviceIdentity();
  try {
    await useApp.getState().runStartup();
  } catch (err) {
    console.error("startup checks failed", err);
    await useApp.getState().continueFromStartup();
  }
}
