<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-icon-dark.png">
    <img src="docs/images/app-icon-light.png" width="96" height="96" alt="Vault Finance app icon">
  </picture>
</p>

<h1 align="center">Vault Finance</h1>

<p align="center">
  <strong>Private, self-hosted household finance.</strong><br>
  Budgets, cash flow, goals and investments on your computer and your iPhone,<br>
  served from a machine you own. Nothing leaves your hardware.
</p>

<p align="center">
  <a href="https://github.com/nomad9021/vault-finance/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/nomad9021/vault-finance?display_name=tag&sort=semver&color=1c1c1e"></a>
  <a href="https://github.com/nomad9021/vault-finance/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/nomad9021/vault-finance/ci.yml?branch=main&label=ci"></a>
  <a href="LICENSE"><img alt="AGPL-3.0 licence" src="https://img.shields.io/badge/licence-AGPL--3.0-1c1c1e"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux%20%C2%B7%20iPhone-1c1c1e">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.jpg">
    <img src="docs/images/hero-light.jpg" width="900" alt="Vault Finance on a desktop and an iPhone: net worth, budgets and the cash-flow diagram">
  </picture>
</p>

## Why Vault Finance

- **Yours, end to end.** A Fastify + PostgreSQL server runs on your own machine (Docker Compose), with its data in an encrypted volume (offered by the installer, on by default on Linux). The apps talk to it over your LAN or Tailscale with a pinned certificate. No accounts with us, no telemetry, ever.
- **The whole household.** One server, everyone's accounts. Each new device has to be approved, sign-in can use Face ID, Touch ID or Windows Hello, and the app locks itself the moment you look away.
- **See where it goes.** A cash-flow diagram from income to every category, weekly or monthly budgets that reset on their own, savings goals, net worth over time, bills, subscriptions, taxes and investments.
- **Desktop and iPhone.** Native apps for Windows, macOS and Linux with signed auto-updates, and an iPhone app with Face ID, a frosted Liquid Glass tab bar and a lock screen that shows nothing but a padlock.
- **AI if you want it.** Off by default. Bring your own: Ollama or any OpenAI-compatible server on your own GPU, or your own OpenAI / Anthropic key ([ADR-0006](docs/adr/0006-optional-multi-provider-ai.md)).

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/images/iphone-light-home.png" width="200" alt="iPhone Home: net worth chart, budgets and savings goals"><br><sub>Home</sub></td>
    <td align="center"><img src="docs/images/iphone-light-budgets.png" width="200" alt="iPhone Budgets"><br><sub>Budgets</sub></td>
    <td align="center"><img src="docs/images/iphone-light-transactions.png" width="200" alt="iPhone Transactions, grouped by day"><br><sub>Transactions</sub></td>
    <td align="center"><img src="docs/images/iphone-light-goals.png" width="200" alt="iPhone Savings goals"><br><sub>Savings goals</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/iphone-light-cashflow.png" width="200" alt="iPhone cash-flow diagram"><br><sub>Cash flow</sub></td>
    <td align="center"><img src="docs/images/iphone-dark-home.png" width="200" alt="iPhone Home in dark mode"><br><sub>Dark mode</sub></td>
    <td align="center"><img src="docs/images/iphone-dark-lock.png" width="200" alt="Locked: just a padlock while Face ID runs"><br><sub>Locked (Face ID)</sub></td>
    <td></td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/desktop-light-budgets.png" width="49%" alt="Desktop Budgets page">
  <img src="docs/images/desktop-dark-dashboard.png" width="49%" alt="Desktop dashboard in dark mode">
</p>

<sub>Screenshots use made-up demo data.</sub>

## Self-host it in 10 minutes

You need an **always-on computer** for the server: an old PC, a mini-PC, a NAS
or a virtual machine. **Ubuntu Server 24.04** is the easiest; Debian, Fedora
and Arch work too. It needs 2 GB of RAM and a few GB of disk. Then:

**1. Run one line on that computer.** Log in (at its keyboard, or with
`ssh you@its-address` from your own computer) and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/nomad9021/vault-finance/main/installers/server/bootstrap.sh | bash
```

It installs everything it needs (git, Docker), then walks you through six
questions. Press **Enter** to take the suggestion in `[brackets]`; nothing
changes until you confirm at the end.

| Step | What it asks | Not sure? |
|---|---|---|
| 1 | Where to keep your data, and whether to lock it with a passphrase | Enter, then **yes**. Write the passphrase down: there's no way back in without it. |
| 2 | Which port to use | Enter (8443) |
| 3 | AI assistant: none, Ollama or vLLM, on this machine or another one | **1 (no AI)** to start. **2 (Ollama)** works on any machine with 8 GB of RAM; **4 (vLLM)** is fastest with an NVIDIA graphics card. Already run Ollama, vLLM or LM Studio elsewhere? Pick 3 or 5 and type its address: the installer checks it and lists its models. |
| 4 | Create the owner account now | **No**: the app asks when you first connect. |
| 5 | Email, so the server can send invites | Optional. For Gmail, make an [app password](https://myaccount.google.com/apppasswords) first; the installer explains how and checks it works. |
| 6 | NetBird, to use the app away from home | Optional. Make a free account at [app.netbird.io](https://app.netbird.io), create an access token (Team → Users → you → Create Token) and paste it: the installer does the rest. |

When it finishes it prints your next steps, including the **address** to type
into the app and the **fingerprint** the app should show.

**2. Install the app** on your computer from the
[latest release](https://github.com/nomad9021/vault-finance/releases/latest):
`.msi` or `.exe` for Windows, `.dmg` for Mac, `.AppImage` or `.deb` for Linux,
`android.apk` for an Android phone (allow installs from your browser when
Android asks). The iPhone app is built on a Mac: see [docs/ios.md](docs/ios.md).

**3. Connect.** Open the app and type the address the installer printed (like
`https://192.168.1.50:8443`). The app shows the server's fingerprint once:
check it matches the installer's, then confirm. Create your owner account.

**4. Take the tour.** A guided tour starts on first sign-in: it dims the
screen, highlights each feature in turn, and lets you set each one up as you go
or skip it. Run it again any time from **Settings → Guided tour**.

**5. Invite your family** from **Settings → Members**. If you set up email,
they get the steps by email; otherwise copy the invite message and send it. With
NetBird set up, the invite has a **connection code**: they paste it into the app
and it connects them from anywhere.

**Keep it safe:** back up with `bash ~/vault-finance/installers/server/backup-server.sh --install-timer`
(an encrypted backup every night), and update from the app's **Settings → Updates**
or with `bash ~/vault-finance/installers/server/update-server.sh`. To change any
answer later, run the one line again: it remembers what you chose.

<details>
<summary><b>Something went wrong?</b></summary>

| Problem | Fix |
|---|---|
| *Docker isn't running* / *can't talk to Docker* | The installer says what to run. Usually log out and back in, then run the one line again. |
| The app can't reach the server | Check the server computer is on and both are on the same network. Run `cd ~/vault-finance/docker && docker compose ps`: every line should say *running* or *healthy*. |
| The fingerprint doesn't match | Stop. Check you typed the right address. Don't trust it until it matches. |
| After a restart the server is off | Your data is locked: run `bash ~/vault-finance/installers/server/vault-storage.sh unlock`. |
| The email check fails | Gmail needs an app password with 2-Step Verification on, not your normal password. |
| Anything else | `cd ~/vault-finance/docker && docker compose logs -f server`, and [docs/self-hosting.md](docs/self-hosting.md#11-troubleshooting). |

</details>

---

## Installation

You install the **server once** on an always-on machine, then install the
**desktop app** on each device you use. All the install tooling lives in
[`installers/`](installers/).

### 1. Install the server

#### One-line install (Linux)

On a fresh Linux server (Ubuntu/Debian, Fedora, or Arch), as root or a user
with sudo:

```bash
curl -fsSL https://raw.githubusercontent.com/nomad9021/vault-finance/main/installers/server/bootstrap.sh | bash
```

It installs git and Docker if they're missing, clones the repo to
`~/vault-finance`, and starts the guided installer below. Re-running it
updates the checkout and re-runs the installer with your saved answers. Set
`VF_DIR` to clone somewhere else, or pass installer flags with
`| bash -s -- --yes`. Prefer to read it first? It's
[`installers/server/bootstrap.sh`](installers/server/bootstrap.sh).

The rest of this section is the same thing, step by step.

#### Prerequisites

- A **64-bit machine that stays on** — a home server, NAS, mini-PC, or spare
  desktop. Ubuntu LTS (20.04/22.04/24.04), other Linux, or macOS all work.
- **Docker Engine + the Compose plugin.** The installer checks for these and
  stops with a clear message if they're missing.
- **git** — the server image is built from source during install.
- **Disk:** ~1 GB for app + database to start (grows with your data), plus
  **4–20 GB per AI model** if you enable local AI.
- **RAM:** 2 GB is plenty for the finance stack; add more only for a local AI
  model.

#### Ubuntu / Linux — step by step

Install Docker (official script — installs Engine, Compose, and buildx):

```bash
curl -fsSL https://get.docker.com | sudo sh
```

Make sure the Docker daemon is running now and starts on every boot:

```bash
sudo systemctl enable --now docker
```

Let your user run Docker without sudo, then **log out and back in** (or run
`newgrp docker` in the current terminal) — the new group doesn't apply to
shells that were already open:

```bash
sudo usermod -aG docker $USER
newgrp docker
```

Check it works without sudo — this should print a table, not an error:

```bash
docker ps
```

Install git if needed:

```bash
sudo apt-get update && sudo apt-get install -y git
```

Clone the repo:

```bash
git clone https://github.com/nomad9021/vault-finance.git
```

Run the guided installer and answer its questions:

```bash
cd ~/vault-finance
bash installers/server/install-server.sh
```

(If you're already inside the `vault-finance` folder, skip the `cd` — just run
the `bash …` line. `cd vault-finance` from inside it fails with
"No such file or directory".)

It asks:

- **Where to store your files** (`VAULT_DISK`) — put this on your big or
  dedicated drive if you have one (e.g. `/mnt/data/vault`). Holds the database,
  uploaded receipts, the TLS certificate, and any AI models.
- **Lock it with a passphrase?** — default yes (Linux). Everything in that
  folder goes into an encrypted volume nobody can read without your
  passphrase; after a restart, run `bash installers/server/vault-storage.sh
  unlock` to start the server again.
- **HTTPS port** (default `8443`).
- **AI assistant?** — none (default), Ollama or vLLM, bundled on this
  machine or running on another computer (any OpenAI-compatible server
  works: LM Studio, llama.cpp…). For another computer it checks the address
  and lists the models; bundled vLLM needs an NVIDIA card and the NVIDIA
  Container Toolkit. Switched on in the app automatically.
- **Owner account?** — create your login now, or later from the desktop app's
  setup wizard.
- **Email?** — Gmail (with an app password) or any SMTP provider, so the
  server can email invites. It signs in once to check the password works.
- **NetBird?** — for use away from home. Paste a NetBird access token and it
  creates the groups, the port-only rule and the keys for you.

The database password is generated for you. Then it writes `docker/.env`
(passwords hidden in the review), creates the data directories, runs
`docker compose up -d --build` (first build takes a few minutes), waits for the
API, and prints numbered next steps: the address to type into the app and the
fingerprint it should show. Run with `--dry-run` first if you
want to preview everything without touching Docker.

If the installer stops at the Docker check, it tells you which problem it hit:

| Message | Fix |
|---|---|
| *The Docker daemon isn't running* | `sudo systemctl enable --now docker` (the installer offers to run this for you) |
| *User '…' can't talk to Docker* | `sudo usermod -aG docker $USER`, then `newgrp docker` or log out and back in |
| *You're in the 'docker' group, but this shell doesn't know yet* | Log out and back in, or run `newgrp docker` |

Then re-run the installer.

#### Windows server (Docker Desktop)

```powershell
git clone https://github.com/nomad9021/vault-finance.git
cd vault-finance
pwsh -File installers\server\install-server.ps1
```

More detail — remote access, custom TLS, backups, updating, troubleshooting:
[docs/self-hosting.md](docs/self-hosting.md) and
[installers/server/](installers/server/).

### 2. Install the desktop app

Download the installer for your OS from the
[Releases page](https://github.com/nomad9021/vault-finance/releases/latest)
(`.exe`/`.msi` for Windows, `.dmg` for macOS, `.AppImage`/`.deb` for Linux),
or build it yourself — see [installers/desktop/](installers/desktop/).

### 3. Connect the desktop app

Open the app and enter your server address:

| How you reach the server | Address to enter |
|---|---|
| Same LAN | `https://192.168.x.x:8443` or `https://hostname.local:8443` |
| Tailscale / VPN | `https://<tailscale-ip-or-name>:8443` |
| Reverse proxy with real TLS | whatever hostname the proxy serves |

The server uses a self-signed certificate by default; the first connection
shows its fingerprint, you confirm once, and the app pins it. **Don't
port-forward 8443 to the open internet** — use Tailscale or a hardened reverse
proxy for remote access.

Every time it opens, the app runs a quick **system check** (network,
Tailscale, server, versions, database, disk, AI, bank sync). The household
owner sees it and gets a plain-language fix if anything is wrong; other
members just see the app icon while it starts, and a one-line explanation if
something stops it opening. Opening the app also syncs your bank data. If your server is on Tailscale and
Tailscale is off, the app can **turn it on for you** — from the connect
screen, the system check, or **Settings → Tailscale**. NetBird works the same way,
and the app can install it for you: with NetBird set up on the server (the
installer offers it), every invite carries a **connection code** that the invited
person pastes into the app to install NetBird, join and connect in one step. See
[docs/self-hosting.md](docs/self-hosting.md#netbird-with-connection-codes-least-setup-for-invited-people).

### 4. Name your household and add family members

The setup wizard asks for a **household name** (e.g. "The Carters") — it's
optional and the owner can change it any time in **Settings → Household**.
Everyone who signs in to your server is in that one household and shares its
accounts; add the other adults from **Settings → Family members** (connect your
email once and invite them by address, or create them a login with a temporary
password). The household name
shows on the sign-in screen and in the sidebar for all of you.

### 5. Approving new devices

The server has to **let each new device in** — a password alone isn't
enough. The first time a computer or phone signs in, it shows a 6-digit code
and waits. Approve it from a device that's already signed in (a prompt
appears — type the code and choose **Allow**), or on the server:

```bash
docker compose exec server vault approve 482913
```

The owner picks which of the two are allowed in **Settings → Approved
devices**, and can remove a lost device there. Devices that were already
signed in when you upgrade stay approved. Details:
[operations.md](docs/operations.md#3a-device-approval--the-server-lets-you-in).

### 6. (Optional) Sign in with Windows Hello, Touch ID, or your fingerprint

After signing in once with your password, open **Settings → Sign in with …**
and choose **Turn on**. From then on the app opens locked and asks for your
face / fingerprint / Windows Hello PIN; your password still works as a
fallback. Each person turns it on for themselves, on each computer.

| OS | What's used | Requirements |
|---|---|---|
| Windows 10/11 | Windows Hello (face, fingerprint, or PIN) | Set up in *Settings → Accounts → Sign-in options* |
| macOS | Touch ID | A Mac or keyboard with Touch ID, with a finger enrolled. Local Intel builds: [docs/macos-touchid.md](docs/macos-touchid.md) |
| Linux | Fingerprint reader via `fprintd` | `fprintd` installed, a [libfprint-supported reader](https://fprint.freedesktop.org/supported-devices.html), and a finger enrolled (`fprintd-enroll`) |
| iOS | Face ID or Touch ID | An iPhone with Face ID or Touch ID set up |
| Android | Biometric unlock (fingerprint or face) | A phone with a biometric sensor and an enrolled fingerprint or face. Custom fork builds: [docs/custom-fork-updates.md](docs/custom-fork-updates.md) |

Nothing biometric leaves your computer — the server only stores a revocable
per-device key ([ADR-0008](docs/adr/0008-biometric-sign-in.md)). Revoke a lost
device's key from the same Settings card.

### 7. Updating the desktop app

The **download button next to your avatar** (top right) checks for a new
release and shows a dot when one is waiting; click it and choose **Install &
restart**. The same controls are in **Settings → Updates**. Updates are
signature-checked before installing. On Linux this works for the `.AppImage`;
if you installed the `.deb` (or an extracted AppImage), download the new
version from the Releases page instead.

### 8. (Optional) Phone viewer

Open `https://<server-ip>:8443/` in your phone's browser for the read-only
mobile view, and add it to your home screen. It locks the moment you switch
away and signs out after a few minutes idle.

### 9. (Optional) The iPhone app

The full iPhone app is the desktop app built for iOS: the same screens with a
phone layout, Face ID, a Liquid Glass tab bar, swipe actions and pull to
refresh. It locks as soon as you swipe away, and the app switcher only ever
shows a padlock. It's built and signed on a Mac with your Apple ID (a free one
works, with installs that renew every 7 days); see [docs/ios.md](docs/ios.md).

---

## Repository layout

```
apps/
  desktop/        Tauri 2 + React desktop app (source)
  server/         Fastify + PostgreSQL API server
packages/         Shared workspace packages (schemas, API client, UI, tokens)
installers/
  server/         Interactive server installers (Linux/macOS + Windows)
  desktop/        How to get / build the desktop app
docker/           Docker Compose stack + Dockerfile (the server's build context)
design/           Design references
docs/             Guides, architecture, ADRs, self-hosting, releasing
scripts/          Repo tooling (dev stack, demo seed, version bump)
```

## Documentation

| Doc | What it covers |
|---|---|
| [how-it-works.md](docs/how-it-works.md) | Feature tour — what each screen does |
| [architecture.md](docs/architecture.md) | System overview, network diagram |
| [folder-structure.md](docs/folder-structure.md) | Monorepo layout |
| [database-schema.md](docs/database-schema.md) | PostgreSQL schema |
| [api-design.md](docs/api-design.md) | REST API, auth flows, streaming |
| [self-hosting.md](docs/self-hosting.md) | Deploying and operating your server |
| [operations.md](docs/operations.md) | Data location, 2FA, backups, lockout recovery |
| [ios.md](docs/ios.md) | Building and running the iPhone app |
| [releasing.md](docs/releasing.md) | Cutting desktop releases (maintainers) |
| [roadmap.md](docs/roadmap.md) | Milestones M1–M6 |
| [docs/adr/](docs/adr/) | Architecture decision records |

## Development

Requirements: Node 22+, pnpm 9 (via corepack), Docker (for the full stack).

```bash
pnpm install
pnpm build          # build all workspace packages
pnpm test           # server e2e tests run against a real embedded Postgres
pnpm --filter @vault/server dev   # dev server with hot reload
```

The server dev process needs a `DATABASE_URL` pointing at any Postgres 16+;
`docker compose -f docker/docker-compose.yml up -d postgres` gives you one.

## Status

**v0.2.0** adds the iPhone app and a new look on every platform: new icons, a
neutral palette, Liquid Glass on the floating controls, motion that never runs
past 300ms, weekly budgets, bank sync whenever the app opens, and start-up
checks shown only to the household owner. Phase 1 (M1–M6) is complete; see
[roadmap.md](docs/roadmap.md) for what's next.

## Licence

Vault Finance is free software under the [GNU Affero General Public License
v3.0](LICENSE) (AGPL-3.0-only). In short: you may use, study and change it, but
if you distribute it, or run a modified version for other people over a
network, you must make your complete source code available to them under the
same licence.

Copyright © 2026 nomad9021. Versions up to and including v0.2.0 were released
under the MIT licence.
