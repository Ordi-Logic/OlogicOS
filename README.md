<div align="center">

# OlogicOS (HomelabOS)

**A modular WebOS and central MCP server to run your homelab from a single pane of glass.**

🇬🇧 **English** · [🇫🇷 Français](README-FR.md)

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?logo=nodedotjs&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-7-47A248?logo=mongodb&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-server-blueviolet)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![License](https://img.shields.io/badge/License-ISC-blue)

</div>

---

## Overview

**OlogicOS**, by **Ordi-Logic**, is a modular **WebOS** for homelabs and small infrastructures: a desktop-like web interface (windows, widgets, virtual desktops, kiosk mode) where each piece of equipment or service — Proxmox, OPNsense, iDRAC, switches, databases, Plex… — is an independent, auto-discovered **module**. The same modules are exposed as tools through a built-in **MCP (Model Context Protocol) server**, so AI assistants can query and operate your infrastructure safely.

## ☕ Support

If OlogicOS saves you time, you can help keep the project alive with a coffee. Thank you! 🙏

<a href="https://www.buymeacoffee.com/ordilogicW" target="_blank">
  <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 50px !important;width: 217px !important;" >
</a>

---

## Table of contents

1. [Architecture & features](#architecture--features)
2. [Editions & licensing](#editions--licensing)
3. [Available modules](#available-modules)
4. [Installation & configuration](#installation--configuration)
5. [Development & creating modules](#development--creating-modules)
6. [Roadmap & contributing](#roadmap--contributing)

---

## Architecture & features

### Monorepo (npm workspaces)

| Folder | Package | Role |
|---|---|---|
| `core/backend` | `@ologicos/backend` | Node.js (ESM), Fastify 5, native `mongodb` driver (no Mongoose), Socket.io, event bus, scheduler, MCP server (`ologicos-mcp-server`), shared connectors |
| `core/frontend` | `@ologicos/frontend` | React 19, strict TypeScript, Vite, Tailwind CSS 4, Zustand, i18next |
| `core/shared` | `@ologicos/shared` | JSON Schemas (`module.schema.json`) and shared TypeScript types |
| `modules*/*` | one package per module | Autonomous modules, auto-discovered |

**Core principle:** `core/` is an agnostic orchestrator. It contains no equipment- or service-specific logic: everything lives in the module folders (`modules`, `modules-homelab`, `modules-pro`, `modules-enterprise`). A module never imports the core (and vice versa); it only uses the services injected through `ctx` (`connectors`, `db`, `events`, `scheduler`, `crypto`, `logger`…) and, in the UI, the `@ologicos/sdk`. Modules are discovered by scanning `modules/*/module.json` at startup (backend) and at build time via `import.meta.glob` (frontend). An invalid manifest only disables that module — it never crashes the core.

### Key features

- **Multi-instance** — each module supports 1 to N instances stored in MongoDB (except `singleton` modules). No device config in `.env`.
- **Security**
  - Short-lived **JWT** (15 min) with rotating refresh token; login rate limiting.
  - Secrets (`secret` / `encrypted` fields) encrypted with **AES-256-GCM** before storage, masked as `********` in API responses, with master-key rotation (`npm run crypto:rotate`).
  - **RBAC**: `admin`, `operator`, `viewer` (read-only) roles and per-user `allowedModules`; user management, system settings and an audit log (`audit_logs`, never containing secrets) for admins.
  - Strict CSP, HSTS when `COOKIE_SECURE=true`.
- **Bilingual UI (FR / EN) and multi-theme** — i18next namespaces per module, semantic `hud-*` design tokens, themes `ologicos-dark` / `ologicos-light`.
- **Desktop experience** — 1 to 8 virtual desktops per user, widgets and windowed workspaces, keyboard navigation, kiosk / wall-display mode (`?kiosk=true&cycle=true&interval=20`).
- **MCP server (Model Context Protocol)** — Streamable HTTP at `POST /mcp`, Bearer keys (one per client, read-only by default, scoped per module, revocable, SHA-256 hashed). Every module declares its tools as `readOnly` or `destructive`; acting tools are audited (`core.mcp.audit`) and arguments' values are never logged.
- **Event collection** — modules emit `<moduleId>.<event>` events on an event bus; those of `warning` level or higher (or `persist: true`) are stored in `system_events` with a TTL (`EVENTS_TTL_DAYS`) and pushed in real time over Socket.io. The *Automation Engine* module can react to them.
- **Scheduler** — per-instance jobs with random jitter, global and per-host concurrency limits, circuit breaker and exponential backoff; an unreachable target is a *result* (`ok` / `degraded` / `down`), not a crash.
- **Shared connectors** — `rest`, `ssh`, `telnet`, `snmp` (plus trap receiver), `mongo`, `mssql`, `pg`, `mysql`, `ipmi`, `net`, `docker`, `websocket`.
- **Single-origin production** — the backend serves the built frontend, `/api`, `/mcp` and `/socket.io`.

---

## Editions & licensing

OlogicOS ships in three editions. The edition is set by an Ed25519-signed license key (`OLOGIC-V1.…`) verified **100 % offline** — no activation server, no telemetry. Without a key, the product runs as **Community**.

| | **Community** | **OlogicOS Pro** | **OlogicOS Enterprise** |
|---|:---:|:---:|:---:|
| License key | none | signed key | signed key |
| Active instances¹ | up to **5** | per key (**25** by default) | **unlimited** |
| Desktop (HUD), modules, MCP server, alerts, scheduler | ✅ | ✅ | ✅ |
| AI Copilot (`ai-copilot`) | — | ✅² | ✅ |
| Report builder (`report-builder`) | — | ✅² | ✅ |
| Incident escalation policies (`incident-escalation`) | — | ✅² | ✅ |
| Automatic updates (`auto-updater`) | — | ✅² | ✅ |
| Remote storage integrations — S3, Google Drive, SFTP (`integrations-pro`) | — | ✅² | ✅ |
| Validity | — | fixed term or perpetual | fixed term or perpetual |
| Grace period after expiry | — | 14 days, rights unchanged | 14 days, rights unchanged |
| Support & updates window | community (GitHub) | until the date stated in the key | until the date stated in the key |

¹ Enabled instances, excluding system-seeded `singleton` modules. At the limit, adding or re-enabling an instance is refused (`402 LICENSE_INSTANCE_LIMIT_REACHED`); existing instances are **never** disabled or removed.
² Features are listed in each key: an issued Pro key may include any subset. Reserved features only gate *creating / changing / launching new* items (`402 LICENSE_FEATURE_REQUIRED`); reading, deleting, monitoring, alerts and already-configured escalations keep working.

**After expiry**, a 14-day *grace period* keeps all rights and shows an amber banner in *System settings → License & Edition*. Afterwards Community limits apply to new additions only: supervision, alerts and backups are never interrupted.

- **Activate**: *System settings → License & Edition* (admin) — paste the key; it applies immediately, no restart.
- **Issue keys** (publisher): `node scripts-private/generate-license.js --client "Acme" --tier pro --instances 25 --months 12` — see [docs/licences.md](docs/licences.md).

---

## Available modules

Only the system modules ship with OlogicOS, in [`modules/`](modules/) (the `_template` folder is the scaffold used by `npm run new-module`). All other modules are optional: pick them in the first-run wizard or in the **Catalog** app. They live in [homelab](https://github.com/Ordi-Logic/OlogicOS-modules-homelab), [pro](https://github.com/Ordi-Logic/OlogicOS-modules-pro) and [enterprise](https://github.com/Ordi-Logic/OlogicOS-modules-enterprise) repositories, checked out here as git submodules for development (see [docs/organisation-modules.md](docs/organisation-modules.md), in French).

### Infrastructure & virtualization

| Module | Id | Description |
|---|---|---|
| **Proxmox VE** | `proxmox-ve` | Monitoring and administration of Proxmox VE servers and clusters through the REST API. |
| **Docker Manager** | `docker-manager` | Local or remote Docker engines (SSH, local socket, TCP proxy): containers, Compose stacks, logs, images, volumes, networks. |
| **Linux Host Monitor** | `linux-host-monitor` | Agentless (SSH) monitoring and maintenance of Linux machines: metrics, updates, systemd services, processes, reboot. |
| **Windows** | `windows` | Agentless monitoring of Windows Server 2012 R2–2025 and Windows 10/11 (WinRM HTTPS + JEA, or OpenSSH): CPU, RAM, drives, services, event log, pending reboot. |
| **SSH Bastion** | `ssh-bastion` | Unified SSH terminal: targets from other modules, standalone hosts, ad-hoc sessions, audit and snippets. |
| **TrueNAS** | `truenas` | TrueNAS Scale / Core: ZFS pools, datasets, disks, snapshots, services and alerts. |
| **Backups & Integrity** | `backup-monitor` | Backup monitoring (PBS, Proxmox VE, TrueNAS, webhook ingestion): health, RPO freshness, deduplication, integrity verification. |

### Network & security

| Module | Id | Description |
|---|---|---|
| **OPNsense** | `opnsense` | Monitoring and configuration of OPNsense firewalls through the REST API. |
| **Network Devices** | `network-devices` | Monitoring and administration of L2/L3 switches and routers (Cisco IOS, Cisco Small Business, TP-Link Omada, generic SNMP) driven by hardware profiles. |
| **Cisco Mobility Express** | `cisco-mobility-express` | Cisco Mobility Express (AireOS) wireless controller: access points, SSIDs and Wi-Fi clients. |
| **AdGuard Home** | `adguard-home` | DNS, query log, local rewrites and filter lists. |
| **Cloudflare** | `cloudflare` | DNS zones and records, dynamic DNS, cache, zone security, tunnels, audit log. |
| **WordPress** | `wordpress` | Monitoring and management of WordPress sites through the REST API: posts and drafts, comment moderation, plugins, health and latency. |
| **Ping Monitor (Network monitor)** | `ping-monitor` | Availability and latency of HTTP(S), TCP and ICMP targets. |
| **Network Scanner** | `network-scanner` | Network discovery: host inventory, port scan, service identification and drift detection per network segment. |
| **Network Topology** | `network-topology` | Interactive topology map (L2/L3 and virtualization) automatically correlated from other modules (singleton). |

### Hardware (out-of-band)

| Module | Id | Description |
|---|---|---|
| **iDRAC / IPMI (Server OOB)** | `server-oob` | Hardware, thermal and power supervision of physical servers through their BMC (Redfish and IPMI over LAN). |

### Databases

| Module | Id | Description |
|---|---|---|
| **MongoDB Manager** | `mongodb-manager` | Monitoring, data exploration, index management and performance diagnostics (standalone or replica set). |
| **SQL Server Manager** | `sqlserver-manager` | Performance (DMVs), backups, indexes, activity and SQL Server Agent for Microsoft SQL Server. |
| **MySQL / MariaDB Manager** | `mysql-manager` | InnoDB locks, slow queries, processes, table maintenance and safe SQL exploration (MySQL 8/9, MariaDB 10.5–11). |
| **PostgreSQL Manager** | `postgres-manager` | Locks, slow queries, sessions, maintenance and safe SQL exploration (PostgreSQL 13 to 17+). |

### Media, home automation & telecom

| Module | Id | Description |
|---|---|---|
| **Plex Media Server** | `plex` | Live playback, transcoding, libraries and maintenance of Plex. |
| **Jellyfin** | `jellyfin` | Live playback, transcoding, libraries and scheduled tasks of Jellyfin. |
| **qBittorrent** | `qbittorrent` | Monitor and control qBittorrent clients (WebUI API v2): speeds, torrents, alternative speed mode, adding downloads. |
| **Home Assistant** | `home-assistant` | Real-time home automation, energy and environment over a persistent WebSocket: sensors, plugs, thermostats, covers, cameras, scenes, scripts. |
| **VoIP.ms** | `voip-ms` | IP telephony and SMS gateway: balance, SIP sub-accounts, DID numbers, calls, voicemail. |

### Platform & AI

| Module | Id | Description |
|---|---|---|
| **Automation Engine** | `automation-engine` | "If event then actions" rules across modules: MCP tools, notifications, webhooks, scheduling (singleton). |
| **OlogicOS Co-Pilot** | `ologicos-copilot` | AI assistant and built-in MCP console: query and operate the homelab in natural language (Ollama, OpenAI-compatible, Anthropic). |
| **System Health** | `system-health` | CPU, memory and disk of the machine hosting OlogicOS. |

---

## Installation & configuration

### Prerequisites

- **Node.js ≥ 20** and npm (workspaces)
- **MongoDB** reachable from the backend (the Docker setup ships MongoDB 7)
- Optional, depending on modules: `ipmitool` (IPMI), `nmap` (Network Scanner engine), Docker socket access (Docker Manager, local-socket mode)

### Docker (recommended)

```bash
cp .env.example .env        # then replace ALL "change-me" values
docker compose up -d
```

The UI is served by the backend at `http://<host>:3000` (or `$PORT`). MongoDB is not published; only the `app` service reaches it.

### Local

```bash
cp .env.example .env && npm install
npm run dev                                   # backend + Vite (MongoDB required)

# or production-like:
npm run build && npm start                    # restart the backend after each build
```

Generate secrets with `openssl rand -hex 32` (`JWT_SECRET`, `MASTER_ENCRYPTION_KEY`). The core refuses to start with weak values. Behind an HTTPS reverse proxy, set `COOKIE_SECURE=true` and forward `Upgrade` on `/socket.io`. See [docs/exploitation.md](docs/exploitation.md) for operations (backup, key rotation, MCP keys, troubleshooting).

### Environment variables

Defaults come from [`.env.example`](.env.example) and `core/backend/src/config/env.js`. Never commit your `.env`.

| Variable | Default | Description |
|---|---|---|
| `MONGO_URI` | `mongodb://localhost:27017` | MongoDB connection URI |
| `MONGO_DB` | `HomelabOS` | Database name |
| `APP_NAME` | `OlogicOS` | Product name |
| `HOST` | `0.0.0.0` | Listen address |
| `PORT` | `3000` | HTTP port (UI, `/api`, `/mcp`, `/socket.io`) |
| `LOG_LEVEL` | `info` | Log level |
| `JWT_SECRET` | `change-me` | **Required.** JWT signing secret (`openssl rand -hex 32`) |
| `MASTER_ENCRYPTION_KEY` | `change-me-64-hex-chars` | **Required.** AES-256-GCM master key, 64 hex chars (`openssl rand -hex 32`). Back it up separately from the database |
| `MASTER_ENCRYPTION_KEY_ID` | `k1` | Master key id (used for rotation) |
| `OLD_ENCRYPTION_KEYS` | — | Previous keys still readable, `k0:<hex>,k-1:<hex>` |
| `MCP_API_KEY` | `change-me` | Root MCP key (≥ 24 chars, otherwise ignored). Prefer dedicated keys via the *MCP Keys* app |
| `ADMIN_EMAIL` | `admin@example.com` | First administrator (bootstrap) |
| `ADMIN_PASSWORD` | `change-me` | First administrator password (≥ 8 chars, first start only) |
| `ACCESS_TOKEN_TTL` | `15m` | Access token lifetime |
| `REFRESH_TOKEN_TTL_DAYS` | `7` | Rotating refresh token lifetime (days) |
| `COOKIE_SECURE` | `false` | `true` behind HTTPS (also enables HSTS) |
| `LOGIN_RATE_LIMIT` | `10` | Login attempts / minute / IP |
| `CORS_ORIGINS` | — | Allowed CORS origins (comma-separated) |
| `SNMP_TRAP_PORT` | `0` | SNMP trap receiver port (`0` = disabled; e.g. `1162`) |
| `SNMP_TRAP_COMMUNITIES` | — | Accepted trap communities |
| `ALLOW_PUBLIC_SCAN` | `false` | Allow scanning public ranges (default: RFC 1918 / CGNAT only) |
| `NMAP_BIN` | `nmap` from PATH | Optional nmap binary (network-scanner) |
| `IPMITOOL_BIN` | `ipmitool` | ipmitool binary (server-oob, IPMI connector) |
| `DOCKER_SOCKET_ALLOWED` | — | Allow-list of Docker socket paths (docker-manager, local-socket mode) |
| `SCHEDULER_ENABLED` | `true` | Enable the job scheduler |
| `JOB_TIMEOUT_MS` | `60000` | Job timeout |
| `MAX_CONCURRENT_JOBS` | `6` | Global concurrent collections |
| `MAX_JOBS_PER_HOST` | `1` | Concurrent collections per target host |
| `JITTER_MAX_MS` | `60000` | Max initial random offset |
| `BREAKER_FAILURES` | `3` | Consecutive failures before the circuit breaker opens (instance `down`) |
| `BREAKER_BACKOFF_MS` | `120000,300000` | Retry steps while open (last one repeats) |
| `REST_DEFAULT_TIMEOUT_MS` | `15000` | Default REST timeout |
| `SSH_IDLE_MS` | `300000` | Close pooled SSH connection after idle time |
| `METRICS_TTL_DAYS` | `7` | Default TTL of module-declared collections |
| `EVENTS_TTL_DAYS` | `30` | Retention of persisted events |
| `MCP_RATE_LIMIT` | `120` | MCP requests / minute / IP |
| `MCP_TOOL_TIMEOUT_MS` | `30000` | MCP tool timeout |
| `MCP_ALLOWED_ORIGINS` | — | Allowed browser origins for `/mcp` (native MCP clients send none) |
| `BACKEND_URL` | `http://127.0.0.1:3000` | Vite dev proxy target for `/api` and `/socket.io` |
| `FRONTEND_DIR` | `core/frontend/dist` | Built frontend served by the backend (empty = API only) |
| `MODULES_DIR` | _(all `modules*`)_ | Single backend modules root (overrides the default list) |
| `MODULES_DIRS` | _(all `modules*`)_ | Backend module roots, separated by `:` (`;` on Windows) |
| `OLOGICOS_MODULES_DIR` | `./modules` | Modules directory scanned at build time by the frontend |

> Several runtime settings (retention, scheduler, sessions, password policy…) can also be changed live in the admin *System settings* app and then override the environment defaults.

### Tests

```bash
npm test                                      # backend (node --test)
npm test -w @ologicos/frontend                # frontend (Vitest)
npm run test:e2e -w @ologicos/frontend        # E2E (Playwright)
```

---

## Development & creating modules

```text
modules/<module-id>/
├── module.json          # manifest, validated against core/shared/schemas/module.schema.json
├── backend/
│   ├── index.js         # exports register(ctx) -> routes, jobs, MCP handlers
│   ├── routes.js        # Fastify routes mounted under /api/modules/<module-id>
│   ├── jobs.js          # scheduler jobs, run per instance
│   └── mcp.js           # MCP tools/resources implementation
├── ui/
│   ├── Widget.tsx       # compact desktop view
│   ├── Workspace.tsx    # full windowed application
│   └── Settings.tsx     # optional config UI
└── locales/
    ├── fr.json          # namespace mod:<module-id>
    └── en.json
```

```bash
npm run new-module my-switch -- "My switch"   # generate the scaffold from modules/_template
npm install                                   # attach the new workspace
```

Golden rules (full details in [CLAUDE.md](CLAUDE.md) and [docs/creer-un-module.md](docs/creer-un-module.md), written in French):

- No raw drivers in modules (`ssh2`, `mongodb`, `mssql`…): use `ctx.connectors`, `ctx.db`, `ctx.events`, `ctx.crypto`.
- MCP tools are named `<id_with_underscores>_<action>` and flagged `readOnly: true` or `destructive: true`.
- Mutation routes require `requireRole('admin', 'operator')` and an instance check via `ctx.getInstance(id)`.
- No hard-coded UI text (i18n FR + EN) and no hard-coded hex colors (use `hud-*` tokens).
- Never log or return secrets.

A module is "done" when tests pass, FR+EN i18n is complete, the manifest is valid and MCP tools are documented.

---

## Roadmap & contributing

### Roadmap

Based on the project's `TODO.md` and current direction (no commitment on dates):

- Scheduled events and reports (e.g. periodic report generation).
- More advanced settings menu with extended user management (user administration and RBAC already exist; this is about going further).
- Notes module.
- New connectors: report storage, e-mail, Slack, notifications.
- More media and storage modules.

### Contributing

1. Open an issue to discuss significant changes.
2. Follow the invariants of [CLAUDE.md](CLAUDE.md) (core/module isolation, least privilege, i18n FR/EN, `hud-*` tokens).
3. Add or update tests; `npm test` must stay green.
4. Document new MCP tools (`readOnly` / `destructive`) and keep both locale files complete.

---

## License

The source code is released under the ISC license — see [LICENSE](LICENSE) — © Ordi-Logic. The Pro / Enterprise editions are commercial usage rights (signed keys, support and update window) described in [Editions & licensing](#editions--licensing); the OlogicOS name and logo remain the property of Ordi-Logic.

<div align="center">

<a href="https://www.buymeacoffee.com/ordilogicW" target="_blank">
  <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 50px !important;width: 217px !important;" >
</a>

</div>
