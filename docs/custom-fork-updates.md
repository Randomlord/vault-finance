# Updating this custom fork

This fork keeps two client patches on top of upstream
[`nomad9021/vault-finance`](https://github.com/nomad9021/vault-finance):

- Intel macOS Touch ID unlock with the Login Keychain ([macos-touchid.md](macos-touchid.md))
- Pixel 9 Pro XL Android screen fit and biometric unlock

The server API (`POST /auth/device-keys`, `POST /auth/login/device-key`) and
TLS certificate pinning (`https://192.168.4.44:8443`) stay the same as
upstream.

## When upstream releases a new version

1. On GitHub, open [Randomlord/vault-finance](https://github.com/Randomlord/vault-finance)
   and click **Sync fork**.
2. Merge or rebase the custom branch onto the updated default branch and
   resolve any conflicts.
3. Open **Actions → Build Custom Clients → Run workflow**.
4. Leave the target as **both** (or pick `macos` / `android`).
5. When the run finishes, download the `vault-finance-macos-intel` `.dmg`
   and the `vault-finance-android` `.apk` artifacts.

Install the `.dmg` on the Intel Mac (first launch of an ad-hoc signed build:
**System Settings → Privacy & Security → Open Anyway**). Install the `.apk`
on the Pixel. After the permanent Android keystore is in place, later APKs
install in-place over the previous one.

## One-time Android signing key

Android will only update an installed app when the new APK is signed with
the **same** key. Generate a permanent keystore once, store it as GitHub
secrets, and keep a backup of the `.jks` file.

```bash
keytool -genkeypair -v \
  -keystore vault-finance-release.jks \
  -alias vault-finance \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storetype JKS

base64 -w 0 vault-finance-release.jks > vault-finance-release.jks.base64
```

On macOS, `base64` has no `-w 0`; use:

```bash
base64 -i vault-finance-release.jks | tr -d '\n' > vault-finance-release.jks.base64
```

Then add these repository secrets
(**Settings → Secrets and variables → Actions**):

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE` | contents of `vault-finance-release.jks.base64` |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password you chose |
| `ANDROID_KEY_ALIAS` | `vault-finance` |

Until those secrets exist, **Build Custom Clients** still produces an APK,
signed with a temporary key, and prints a reminder on the workflow summary.
