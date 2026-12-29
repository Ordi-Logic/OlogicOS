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

**Core principle:** `core/` is an agnostic orchestrator. It contains no equipment- or service-specific logic: everything lives in the module folders (`modules`, `modules-homelab`, `modules-pro`, `modules-enterprise`). A module never imports the core (and vice versa); it only uses the services injected through `ctx` (`connectors`, `db`, `events`, `scheduler`, `crypto`, `logger`…) and, in the UI, the `@ologicos/sdk`. Modules are discovered by scanning `modules*/*/module.json` at startup (backend) and at build time via `import.meta.glob` (frontend). An invalid manifest only disables that module — it never crashes the core.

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

OlogicOS ships in three editions. The edition is set by an Ed25519-signed license key (`OLOGIC-V1.…`) verified **100 % offline** — entitlements never depend on a server. At each startup the instance reports its identifier, version, hardware basics and license key to `licensing.ordilogic.ca` (`OLOGICOS_LICENSING=off` disables it; see `docs/licences.md`). Without a key, the product runs as **Community**.

| | **Community** | **OlogicOS Pro** | **OlogicOS Enterprise** |
|---|:---:|:---:|:---:|
| License key | none | signed key | signed key |
| Active instances¹ | up to **5** | per key (**25** by default) | **unlimited** |
| Desktop (HUD), modules, MCP server, alerts, scheduler | ✅ | ✅ | ✅ |
| AI Copilot | ✅ | ✅ | ✅ |
| Report builder (`report-builder`) | — | ✅² | ✅ |
| Incident escalation policies (`incident-escalation`) | — | ✅² | ✅ |
| Automatic updates (`auto-updater`) | — | ✅² | ✅ |
| Remote storage integrations — S3, Google Drive, SFTP (`integrations-pro`) | — | ✅² | ✅ |
| Satellites (`satellites`) | — | — | ✅ |
| Multi-node cluster (`cluster`) | — | — | ✅ |
| External identity providers — LDAP/AD, OIDC (`external-auth`) | — | — | ✅ |
| LDAP server (`ldap-server`) | — | — | ✅ |
| SSO provider — OpenID Connect, forward-auth (`sso-provider`) | — | — | ✅ |
| Validity | — | fixed term or perpetual | fixed term or perpetual |
| Grace period after expiry | — | 14 days, rights unchanged | 14 days, rights unchanged |
| Support & updates window | community (GitHub) | until the date stated in the key | until the date stated in the key |

¹ Enabled instances, excluding system-seeded `singleton` modules and AI Copilot instances. At the limit, adding or re-enabling an instance is refused (`402 LICENSE_INSTANCE_LIMIT_REACHED`); existing instances are **never** disabled or removed.
² Features are listed in each key: an issued Pro key may include any subset. Reserved features only gate *creating / changing / launching new* items (`402 LICENSE_FEATURE_REQUIRED`); reading, deleting, monitoring, alerts and already-configured escalations keep working.

**After expiry**, a 14-day *grace period* keeps all rights and shows an amber banner in *System settings → License & Edition*. Afterwards Community limits apply to new additions only: supervision, alerts and backups are never interrupted.

- **Activate**: *System settings → License & Edition* (admin) — paste the key; it applies immediately, no restart.
- **Issue keys** (publisher): `node scripts-private/generate-license.js --client "Acme" --tier pro --instances 25 --months 12` — see [docs/licences.md](docs/licences.md).

---

## Available modules

**61 modules**, all available with **every license, Community included**, except **LDAP server** (Enterprise). Otherwise, the license limits the **number of active instances** (Community: 5; Pro: per key, 25 by default; Enterprise: unlimited). `singleton` modules (marked ◆) and the AI Copilot do not count towards this quota.

Only the 9 system modules ship with OlogicOS, in [`modules/`](modules/) (the `_template` folder is the scaffold used by `npm run new-module`). All other modules are optional: pick them in the first-run wizard or in the **Module catalog** app. They live in the [homelab](https://github.com/Ordi-Logic/OlogicOS-modules-homelab) (25), [pro](https://github.com/Ordi-Logic/OlogicOS-modules-pro) (23) and [enterprise](https://github.com/Ordi-Logic/OlogicOS-modules-enterprise) (4) repositories, checked out here as git submodules for development (see [docs/organisation-modules.md](docs/organisation-modules.md), in French).

> The **Collection** column names the repository that holds the module, **not** the license it requires: a module from the `pro` or `enterprise` collection installs and works on Community too (except `ldap-server`).

A few **features** inside some modules are reserved (✅* in the tables, detailed in the Description column); see [Editions & licensing](#editions--licensing).

### System & platform

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **Module catalog ◆** | `module-catalog` | system | ✅ | ✅ | ✅ | Install, update and remove OlogicOS modules in batches, with automatic rollback. |
| **Application catalog ◆** | `app-catalog` | system | ✅ | ✅ | ✅ | Deploy applications on your Docker, Linux, Proxmox (LXC) and Windows machines, and create your own recipes. |
| **File manager** | `file-manager` | system | ✅* | ✅* | ✅ | Browse and transfer files across storages: SFTP, S3, GridFS, local, system connectors and SSH hosts. *Reserved: SFTP, S3 and Google Drive sources need `integrations-pro`.* |
| **File editor ◆** | `file-editor` | system | ✅ | ✅ | ✅ | Edit text and configuration files from your storages, with syntax highlighting. |
| **Incident Center ◆** | `incident-center` | system | ✅* | ✅* | ✅ | NOC console: deduplicated alerts, topology correlation, maintenance windows and multi-level escalation. *Reserved: Creating or editing escalation policies needs `incident-escalation`.* |
| **System health** | `system-health` | system | ✅ | ✅ | ✅ | CPU, memory and disk of the machine hosting OlogicOS. |
| **OlogicOS Co-Pilot** | `ologicos-copilot` | system | ✅ | ✅ | ✅ | AI assistant and built-in MCP console: query and operate the homelab in natural language through the modules' MCP tools (Ollama, OpenAI-compatible, Anthropic). |

### Infrastructure & virtualization

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **Proxmox VE** | `proxmox-ve` | homelab | ✅ | ✅ | ✅ | Monitoring and administration of Proxmox VE servers and clusters through the REST API. |
| **VMware ESXi** | `vmware-esxi` | pro | ✅ | ✅ | ✅ | Monitor and manage VMware ESXi hosts and vCenter: VMs, storage, networking. |
| **Kubernetes** | `kubernetes` | enterprise | ✅ | ✅ | ✅ | Monitor and manage a Kubernetes cluster (k3s, RKE2): nodes, workloads, pods, networking, storage, logs, console, YAML and Helm. |
| **Docker Manager (multi-host)** | `docker-manager` | system | ✅ | ✅ | ✅ | Monitor and administer local or remote Docker engines (SSH, local socket, TCP proxy): containers, Compose stacks, logs, images, volumes and networks. |
| **Linux Host Monitor (remote hosts)** | `linux-host-monitor` | system | ✅ | ✅ | ✅ | Agentless (SSH) monitoring and maintenance of Linux machines: metrics, updates, systemd services, processes and reboot. |
| **Windows** | `windows` | pro | ✅ | ✅ | ✅ | Agentless monitoring of Windows servers and workstations (WinRM HTTPS + JEA or OpenSSH). |
| **Node.js / PM2** | `nodejs-pm2` | pro | ✅ | ✅ | ✅ | Deploy and manage Node.js applications run by PM2, on a Linux host or in Docker. |
| **GitHub** | `github` | pro | ✅ | ✅ | ✅ | Monitor and manage GitHub repositories (personal and organizations): CI, pull requests, issues, releases, security alerts and repository administration. |
| **SSH Bastion (unified terminal)** | `ssh-bastion` | pro | ✅ | ✅ | ✅ | SSH terminal client inside OlogicOS: targets from other modules, standalone hosts, ad-hoc sessions, audit and snippets. |

### Storage & backups

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **TrueNAS** | `truenas` | homelab | ✅ | ✅ | ✅ | Monitoring and administration of TrueNAS Scale / Core servers: ZFS pools, datasets, disks, snapshots, services and alerts. |
| **Ceph** | `ceph` | enterprise | ✅ | ✅ | ✅ | Monitor and manage a Ceph cluster through the Manager REST API: health, OSD, pools, RBD, CephFS, RGW, orchestrator. |
| **SeaweedFS** | `seaweedfs` | homelab | ✅ | ✅ | ✅ | Distributed object storage: monitoring, S3 identities, buckets, volumes and Docker or native install. |
| **Backups & Integrity** | `backup-monitor` | pro | ✅ | ✅ | ✅ | Backup monitoring (PBS, Proxmox VE, TrueNAS, webhook ingestion): health, RPO freshness, deduplication and integrity verification. |

### File & web servers

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **Web server** | `web-server` | homelab | ✅ | ✅ | ✅ | Publishes the files of a file-manager source over HTTP/HTTPS: FQDN, ports, certificates, authentication and statistics. |
| **Traefik** | `traefik` | pro | ✅ | ✅ | ✅ | Install or attach the Traefik reverse proxy and automatically publish OlogicOS services. |
| **SMB file server** | `smb-server` | pro | ✅ | ✅ | ✅ | Windows file sharing (SMB 2/3) where each folder comes from a file-manager source with its own permissions. Public or protected by accounts. |
| **NFS file server** | `nfs-server` | pro | ✅ | ✅ | ✅ | NFSv3 export (no external daemon) where each folder comes from a file-manager source. Authorisation by IP address and uid/gid mapping to OlogicOS accounts. Can be delegated to a satellite, replicated or not. |
| **FTP / FTPS server** | `ftp-server` | homelab | ✅ | ✅ | ✅ | FTP server (passive mode) with explicit FTPS: a root and sub-folders mounted from file manager sources, each with its own rights. Public or protected by accounts. |
| **SFTP server** | `sftp-server` | pro | ✅ | ✅ | ✅ | SFTP (SSH File Transfer Protocol) server: an optional root and sub-folders mounted from the file manager sources, with password or SSH key authentication. |
| **TFTP server** | `tftp-server` | pro | ✅ | ✅ | ✅ | TFTP server (UDP) exposing a single file manager source, built for PXE/iPXE network boot: ready-to-deploy templates (netboot.xyz, iPXE, pxelinux, GRUB, WinPE) and DHCP configuration help. |

### Network & security

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **OPNsense** | `opnsense` | homelab | ✅ | ✅ | ✅ | Monitoring and configuration of OPNsense firewalls through the REST API. |
| **Network devices (switches & routers)** | `network-devices` | pro | ✅ | ✅ | ✅ | Monitoring and administration of L2/L3 switches and routers (Cisco IOS, Cisco Small Business, TP-Link Omada, generic SNMP) driven by hardware profiles. |
| **Cisco Mobility Express (WLC & AP fleet)** | `cisco-mobility-express` | pro | ✅ | ✅ | ✅ | Monitoring and administration of a Cisco Mobility Express wireless controller (AireOS), its access points, SSIDs and Wi-Fi clients. |
| **NetBird** | `netbird` | homelab | ✅ | ✅ | ✅ | WireGuard mesh VPN: deployment, configuration, monitoring and satellites. |
| **AdGuard Home** | `adguard-home` | homelab | ✅ | ✅ | ✅ | Monitoring and administration of AdGuard Home instances: DNS, query log, local rewrites, filter lists. |
| **Cloudflare** | `cloudflare` | homelab | ✅ | ✅ | ✅ | Manage Cloudflare DNS zones and records, dynamic DNS (DDNS), cache, zone security, tunnels and the audit log through the Cloudflare API. |
| **Domains & DNS** | `domain-dns` | homelab | ✅ | ✅ | ✅ | DNS, dynamic DNS and domain expiry tracking: Route 53, Azure, Google, GoDaddy, easyDNS, DNS Made Easy, Cloudflare, DynDNS and DuckDNS. |
| **Certificates** | `certificates` | homelab | ✅ | ✅ | ✅ | Let's Encrypt, internal CA and self-signed TLS certificates, stored in the vault and renewed automatically. |
| **Network monitor** | `ping-monitor` | homelab | ✅ | ✅ | ✅ | Availability and latency of HTTP(S), TCP and ICMP targets. |
| **Network discovery & port scanner** | `network-scanner` | homelab | ✅ | ✅ | ✅ | Host inventory, port scan, service identification and drift detection per network segment. |
| **Network topology ◆** | `network-topology` | pro | ✅ | ✅ | ✅ | Interactive topology map (L2/L3 and virtualization) automatically correlated from the other modules. |
| **Shield ◆** | `security-shield` | pro | ✅ | ✅ | ✅ | Attack paths, risks and approved fixes. |
| **Syslog server** | `syslog-server` | homelab | ✅ | ✅ | ✅ | Receives and keeps device logs (OPNsense, switches, NAS…). |
| **LDAP server** | `ldap-server` | enterprise | — | — | ✅ | Read-only LDAP directory: your OlogicOS accounts and groups to sign in to other systems (applications, network devices, Linux). *Reserved: the whole server needs `ldap-server` (Enterprise).* |

### Hardware & printing

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **iDRAC / IPMI (out-of-band management)** | `server-oob` | pro | ✅ | ✅ | ✅ | Hardware, thermal and power supervision of physical servers through their BMC (Redfish and IPMI over LAN). |
| **UPS** | `ups` | pro | ✅ | ✅ | ✅ | UPS monitoring (NUT, SNMP), ordered machine shutdown and power-on. |
| **Network printers** | `printers` | homelab | ✅ | ✅ | ✅ | Network printer monitoring and printing (SNMP Printer-MIB, IPP/IPPS, JetDirect): supplies, trays, counters, alerts and PDF report printing. |

### Databases

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **MongoDB Manager** | `mongodb-manager` | pro | ✅ | ✅ | ✅ | Monitoring, data exploration, index management and performance diagnostics for MongoDB instances (standalone or replica set). |
| **SQL Server Manager** | `sqlserver-manager` | pro | ✅ | ✅ | ✅ | Monitoring, performance (DMVs), backups, indexes, activity and SQL Server Agent for Microsoft SQL Server instances. |
| **MySQL / MariaDB Manager** | `mysql-manager` | pro | ✅ | ✅ | ✅ | Monitoring, InnoDB locks, slow queries, processes, table maintenance and safe SQL exploration for MySQL 8/9 and MariaDB 10.5 to 11 servers. |
| **PostgreSQL Manager** | `postgres-manager` | pro | ✅ | ✅ | ✅ | Monitoring, locks, slow queries, sessions, maintenance and safe SQL exploration for PostgreSQL 13 to 17+ servers. |
| **Oracle Manager** | `oracle-manager` | enterprise | ✅ | ✅ | ✅ | Monitoring (sessions, tablespaces, blocking, costly SQL), SQL console and data source for Oracle Database. |

### Applications, media, home automation & telecom

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **WordPress** | `wordpress` | homelab | ✅ | ✅ | ✅ | Manage and monitor WordPress sites through their native REST API: posts, drafts, comments, plugins, health and latency. |
| **Plex Media Server** | `plex` | homelab | ✅ | ✅ | ✅ | Live playback, transcoding, library and maintenance monitoring for Plex Media Server instances. |
| **Jellyfin** | `jellyfin` | homelab | ✅ | ✅ | ✅ | Monitoring of live playback, transcoding, libraries and scheduled tasks on Jellyfin servers. |
| **Immich** | `immich` | homelab | ✅ | ✅ | ✅ | Immich photo library: monitoring, albums, users, external libraries and processing queues. |
| **qBittorrent** | `qbittorrent` | homelab | ✅ | ✅ | ✅ | Monitor and control qBittorrent clients (WebUI API v2): speeds, torrents, alternative speed mode, adding and managing downloads. |
| **Home Assistant** | `home-assistant` | homelab | ✅ | ✅ | ✅ | Real-time home automation, energy and environment: sensors, smart plugs, thermostats, covers, cameras, scenes and scripts from Home Assistant instances over a persistent WebSocket (no polling). |
| **VoIP.ms** | `voip-ms` | homelab | ✅ | ✅ | ✅ | IP telephony and SMS gateway: balance, SIP sub-accounts, DID numbers, calls, voicemail. |
| **Phones** | `mobile-devices` | homelab | ✅* | ✅ | ✅ | Paired Android phones: presence, battery, storage, location and network. *Phones do not count towards the general instance quota: 3 on Community, unlimited on Pro and Enterprise.* |

### Automation, analytics & tools

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **Automation engine ◆** | `automation-engine` | pro | ✅ | ✅ | ✅ | "If event then actions" rules across all modules: MCP tools, notifications, webhooks, scheduling. |
| **Safe updates ◆** | `safe-updates` | homelab | ✅ | ✅ | ✅ | Linux updates with a Proxmox snapshot, health check and rollback. |
| **Chart Studio** | `custom-charts` | pro | ✅ | ✅ | ✅ | Cross-module composite charts: overlay metrics from any module/instance on a common time grid, with dual Y axes, thresholds and templates. |
| **Report Studio ◆** | `report-builder` | pro | ✅* | ✅* | ✅ | Archived multi-module reports, printable and exportable (PDF, HTML, Markdown). *Reserved: Creating templates and generating reports needs `report-builder`.* |
| **IT Toolbox ◆** | `it-tools` | homelab | ✅ | ✅ | ✅ | Network, security and developer utilities, with no third-party service. |

✅* : module available, with limits: some features depend on the key (on Pro, only those listed in the key are unlocked), or a module-specific quota applies. — : requires a higher edition.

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
