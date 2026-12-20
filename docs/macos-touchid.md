# macOS Touch ID unlock (Intel MacBook Pro)

Vault Finance can unlock with Touch ID on a Mac that has the sensor,
including a 2016 Intel MacBook Pro with Touch Bar. The fingerprint never
leaves the Mac. After the local check succeeds, the app reads a
server-issued device key from the **Login Keychain** and either resumes
the saved session or signs in with that key. Password sign-in always
stays available.

## What this build uses

| Piece | Choice | Why |
|---|---|---|
| Touch ID prompt | Apple `LocalAuthentication` (`LAContext`, `deviceOwnerAuthenticationWithBiometrics`) | System dialog; works without a paid Apple Developer account |
| Secret storage | Legacy **Login Keychain** (`SecKeychain`, user domain) | Works for ad-hoc signed apps (`codesign --sign -`) |
| Not used | Data Protection Keychain, `keychain-access-groups`, provisioning profiles | Those return `errSecMissingEntitlement` (-34018) on ad-hoc signatures |

The server API is unchanged: `POST /auth/device-keys` and
`POST /auth/login/device-key`. TLS certificate pinning is unchanged.

## Turn it on

1. Sign in once with your password.
2. Open **Settings → Sign in with Touch ID** and choose **Turn on**.
3. Approve the Touch ID prompt.

The next time the app opens or locks, it asks for Touch ID. Cancel the
prompt, choose **Use Password** on the system dialog, or tap **Use
password instead** to type the Vault Finance password.

A 2016 13-inch MacBook Pro **without** Touch Bar has no Touch ID sensor.
Settings then reports that Touch ID is unavailable, and password sign-in
continues to work.

## Build on the Intel Mac

See [`scripts/build-macos-intel.sh`](../scripts/build-macos-intel.sh).
From the repo root, on macOS:

```bash
bash scripts/build-macos-intel.sh
```

The script checks for Xcode Command Line Tools, Rust, Node 22+, and pnpm 9,
adds the `x86_64-apple-darwin` target, builds the shared workspace packages
(`pnpm --filter '@vault/desktop^...' build`), builds the `.app` and `.dmg`,
then runs `codesign --force --deep --sign -`.

A 2016 MacBook Pro officially supports up to macOS Monterey and Xcode 14.2.
If that machine cannot install a toolchain new enough for this Tauri
release, build on a current Mac or run
[`.github/workflows/build-macos-intel.yml`](../.github/workflows/build-macos-intel.yml)
(`workflow_dispatch`) and download the Intel `.dmg` artifact.

## First launch of an ad-hoc signed build

Ad-hoc signing is not notarization. Gatekeeper will ask you to approve
the app once:

- **macOS 15 and later:** open the app, dismiss the warning, then
  **System Settings → Privacy & Security → Open Anyway**.
- **Earlier macOS:** right-click the app → **Open**.

If macOS says the app is damaged:

```bash
xattr -cr "/Applications/Vault Finance.app"
```

The first Login Keychain access can show a macOS password prompt. Choose
**Always Allow** so later unlocks stay quiet. Rebuilding the app changes
its ad-hoc signature (`cdhash`), so macOS may ask again after an update.

## Server

Point the app at the existing LAN server, for example
`https://192.168.4.44:8443`, and confirm the self-signed certificate
fingerprint once. Touch ID does not change pinning or the device-key API.
