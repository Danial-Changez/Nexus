# Nexus

A self-hosted homelab dashboard for Proxmox and TrueNAS hosts, service uptime, Docker containers, Pi-hole and the \*arr stack.

![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Node.js 22.18 or newer](https://img.shields.io/badge/node-%E2%89%A522.18-green)

![The Nexus overview page: three hosts with CPU, memory and disk, and service status](docs/overview.png)

Nexus is a Svelte 5 single-page app served by a small Express 5 server written in TypeScript. The browser only talks to that server. The server calls Proxmox, TrueNAS, Docker, Pi-hole and your media services itself, so passwords and API keys never reach the browser.

I built Nexus for my own homelab and published it to show how it works, not as a maintained product.

You configure Nexus with one JSON file and a few environment variables. There is no database and no plugin system: the integrations listed below are the ones it has.

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Security](#security)
- [Limitations](#limitations)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Updating](#updating)
- [Configuration](#configuration)
- [Host metrics](#host-metrics)
- [Alerts and heartbeats](#alerts-and-heartbeats)
- [Wake-on-LAN and shutdown](#wake-on-lan-and-shutdown)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Development](#development)
- [Forking](#forking)
- [Credits](#credits)
- [License](#license)

## Features

- **Overview.** One status line names whatever is down and for how long. Below it are cards for each host (CPU, memory, disk, uptime, CPU and network sparklines) and the services you choose.
- **Host metrics.** CPU history per host from Proxmox, over 1 h, 6 h, 12 h or 24 h.
- **Service checks.** The server requests every service URL every 30 seconds. A 5xx response or no answer within 5 seconds counts as down. Each service shows its last 30 checks and a latency sparkline.
- **Alerts.** With SMTP set up, Nexus emails you when a service fails two checks in a row or a job misses its heartbeat, and once more when it recovers.
- **Job heartbeats.** Scheduled jobs such as backups call `/api/heartbeat/<job>` when they finish. A job that misses its window shows on the Overview and Services pages.
- **Dead-man ping.** With `HC_PING_URL` set, Nexus pings [Healthchecks.io](https://healthchecks.io) every 5 minutes while its checks run, so you hear about it when Nexus itself stops.
- **Containers.** Docker containers from each host's Docker Engine API, through a read-only socket proxy, grouped by host, with CPU and memory. Search by name, image or host, and sort by CPU or memory.
- **Network.** Receive and transmit history per host from Proxmox, from 10 minutes to 24 hours, and Pi-hole v6 query stats.
- **Media.** qBittorrent and NZBGet transfers, Sonarr and Radarr queues and missing counts, Prowlarr indexer totals, and the status of a self-hosted video downloader.
- **Models.** One grid of 3D-printable models from Printables and MakerWorld, plus MyMiniFactory and Cults3D when their keys are set: what's trending, or a keyword search, filtered by category, site and free-only and sorted by trending, popular, newest, best match, most liked or most downloaded. With a [Thingport](https://github.com/TautvydasDerzinskas/Thingport) token, the first page of Trending also lists what's trending on every other site Thingport supports, Thingiverse included. Each card links to the model, and with `THINGPORT_URL` set, an Import button sends it to Thingport.
- **Wake-on-LAN and shutdown.** Wake one PC with a magic packet and shut it down over SSH. Both stay off until you set an API token.
- **Keyboard and URLs.** `⌘K`, `Ctrl+K` or `/` opens a search over pages, services, containers and power actions. Keys `1` to `7` switch pages. Ranges, sorts and searches are kept in the URL, so you can bookmark a view.
- **Stale data stays visible.** If a host stops answering, its last values stay on screen, marked with their age.
- **Phone layout.** On narrow screens the sidebar becomes a bottom tab bar.

## Screenshots

| Containers | Network |
|---|---|
| ![The Containers page: Docker containers per host with status, CPU and memory](docs/containers.png) | ![The Network page: Pi-hole stats and an hour of traffic history per interface](docs/network.png) |

## How it works

![UML component diagram of Nexus: the browser SPA uses the Express server's REST API, loads service icons from jsDelivr and model thumbnails from the model sites' image hosts, and links to Thingport for imports; each server component depends on the upstream systems it calls, the models component on the 3D-model sites and Thingport, status on Healthchecks.io, alerts on an SMTP server, and scheduled jobs send heartbeats to the heartbeat component](docs/architecture.drawio.svg)

The browser polls the Nexus server, and the server calls each upstream system. The SVG embeds its draw.io source, so you can open `docs/architecture.drawio.svg` in [draw.io](https://www.drawio.com) to edit it.

Design decisions:

- **Server-side proxying.** Every API call the browser makes goes to one origin, the Nexus server (it loads only fonts, icons and thumbnails from elsewhere). The server logs in to each upstream service and reshapes its response to the fields the UI needs, which also keeps the client code free of each service's API quirks.
- **Shared upstream sessions and short caches.** Pi-hole and qBittorrent each get one shared login, and TrueNAS one WebSocket session. Proxmox resources are cached for 5 seconds, host history and TrueNAS pools for 60 seconds and containers for 10 seconds. Pi-hole and media stats are cached for 5 seconds, so several open dashboards make one set of upstream requests. After a failed qBittorrent login, Nexus waits 60 seconds before it tries again, because repeated failures make qBittorrent ban the client's IP.
- **Inline SVG icons.** The interface's own icons are SVG paths in `Icon.svelte`, so the UI needs no icon CDN. Service icons still come from jsDelivr because you choose them in `config.json`.
- **No build step for the server.** Node runs the server's TypeScript directly with its built-in type stripping (Node 22.18 or newer). Vite only builds the client to `dist/`.

The browser uses these endpoints:

| Method | Path | Returns |
|---|---|---|
| GET | `/api/config` | Hosts, services and the Wake-on-LAN label, without internal details |
| GET | `/api/status` | The last 30 checks for each service URL, and when a current outage began |
| GET | `/api/hosts` | CPU, memory, disk, uptime and network totals per host, or an `error` per host |
| GET | `/api/hosts/history` | The last day of CPU and network rates per host, from Proxmox |
| GET | `/api/containers` | Containers with CPU and memory, for each host with a `docker` URL |
| GET | `/api/heartbeats` | Each heartbeat job, its last beat and whether it is late |
| GET | `/api/pihole/stats` | Pi-hole summary stats |
| GET | `/api/media/stats` | Stats for each media service, or an `error` for each one that failed or is not configured |
| GET | `/api/video-dl` | Video downloader status |
| GET | `/api/models/search` | Models from every configured site, merged, with an error per site that failed, notes on filters a site could not apply, the configured sites, and whether a next page may have more. Query: `q`, `cat`, `sort` (`trending`, `popular`, `newest`, `relevance`, `liked`, `downloaded`), `free=1`, `src` (comma-separated site keys, `more` for Thingport's lists), `page` |
| GET | `/api/wol/status` | `{ "name": ..., "online": ... }` |
| POST | `/api/wol/wake` | Sends the magic packet. Needs `X-Nexus-Token`. |
| POST | `/api/wol/shutdown` | Runs the SSH shutdown. Needs `X-Nexus-Token`. |
| GET, POST | `/api/heartbeat/<job>` | Records a heartbeat for a job in `config.json`. Needs `X-Nexus-Token` set to the heartbeat token. |

The `/api/wol/*` endpoints exist only when `config.json` has a valid `wol` block.

## Security

- **There is no login.** Anyone who can reach Nexus can see your hosts, containers, download queues and Pi-hole stats. Keep it on your LAN or VPN. If it must be reachable from elsewhere, put it behind a reverse proxy that requires authentication and serves HTTPS.
- **Bind to localhost if only a local reverse proxy should reach Nexus.** Publish the port as `"127.0.0.1:3000:3000"` instead of `"3000:3000"`. With `network_mode: host` this does not apply: Nexus listens on all interfaces, so use a firewall.
- **What the browser receives.** `/api/config` sends only what the UI displays: host names and keys, service links and icons, and the Wake-on-LAN name and hostname. Proxmox resource IDs, Docker URLs, the MAC address, the SSH user and every password or API key stay server-side.
- **Host credentials can be read-only.** Nexus sends only GET requests to Proxmox and Docker, and only `auth.login_ex` and `pool.dataset.query` to TrueNAS, so a Proxmox token with the `PVEAuditor` role, a TrueNAS user with the Read-Only Administrator privilege and a socket proxy that allows only container reads are enough. It does not follow redirects.
- **Proxmox and TrueNAS need HTTPS.** Nexus refuses a `PROXMOX_URL` or `TRUENAS_URL` that does not start with `https://`, so the token and key never cross the network in clear text. TrueNAS also revokes an API key that arrives over plain HTTP.
- **Keep the socket proxy private.** With container reads allowed, the proxy also answers `GET /containers/<id>/json`, which includes each container's environment variables. Do not publish its port. Put it on a Docker network shared only with Nexus.
- **Wake and shutdown need a token.** Both stay disabled until `NEXUS_API_TOKEN` is set. The browser stores the token in local storage and sends it in a header, so serve Nexus over HTTPS if the token crosses a network you do not trust.
- **Heartbeats have their own token.** `/api/heartbeat/<job>` accepts only `NEXUS_HEARTBEAT_TOKEN`, never `NEXUS_API_TOKEN`, so a backup script's token can't wake or shut down your PC. Heartbeats answer `503` until it is set.
- **The container does not run as root.** It runs as the image's `node` user (UID 1000).
- **Third-party requests.** The browser loads fonts from Google Fonts and service icons from jsDelivr, and the Models page loads thumbnails from the model sites' own image hosts (any `https` host a site or Thingport names). Everything else comes from your Nexus server.
- **Model searches reach outside sites.** While the Models page is open, the server queries Printables and MakerWorld (`api.bambulab.com`) without any account, MyMiniFactory and Cults3D with your keys, and your Thingport instance with its read-only token. Keys and tokens stay on the server. Any client that can reach Nexus can trigger these queries, so they are bounded: each distinct upstream request is cached for 10 minutes (a failed one for 1 minute; a request refused by a cap is never cached), and each site has a request cap: 30 a minute for Printables, MakerWorld and MyMiniFactory, 10 a minute and 300 a day for Cults3D (under its small quota), and 60 a minute shared by all of Thingport's lists (18 per uncached first page). The Cults3D daily cap protects your account, which means a client on your network can use it up and pause Cults3D for everyone until midnight UTC. Upstream text is coerced to plain strings and numbers, and only `https` links and thumbnails reach the browser.

## Limitations

Check these before you run it yourself.

- **No login.** See [Security](#security) for how to keep it private.
- **Proxmox guests only.** CPU, memory and network come from the Proxmox API, so every host must be a Proxmox node, VM or LXC container. They are the numbers Proxmox shows: CPU is not split into user and system, and network is one total per host, not per interface.
- **No disk for VMs.** Proxmox reports no disk usage for VMs, so a VM's card shows Disk only when it is the TrueNAS host, which shows its fullest pool.
- **One Wake-on-LAN machine.** Shutdown only works on Windows with OpenSSH Server.
- **Fixed integrations.** Adding a service means writing a server module and a Svelte component.
- **Thingiverse only through Thingport.** Thingiverse's API sits behind a Cloudflare check that turns away Node's `fetch`, even with an app token, so Nexus can't search it. Thingport gets past it, so with `THINGPORT_TOKEN` set Thingiverse appears under More sites (trending only).
- **Short history.** The server keeps the last 30 checks per service (15 minutes) in memory and loses them on restart. Heartbeat times are in memory too, so after a restart each job gets its full interval plus grace before it counts as late. Alert state is lost too: a restart during an outage sends a second down email. Host charts show the last day of Proxmox's own history.
- **Dark theme and English only.**
- **No published image.** You build the Docker image from this repository.

## Requirements

- Docker with Compose v2, or Node.js 22.18 or newer to run without Docker.
- Proxmox VE 9 with an API token, for the host cards and the Metrics and Network pages. Earlier versions keep coarser history, so the shortest chart ranges may stay empty. See [Host metrics](#host-metrics).
- Optional, each one on its own:
  - TrueNAS 25.10 or newer, for pool usage on the TrueNAS card
  - A read-only Docker socket proxy on each Docker host, for the Containers page
  - An SMTP server, for alert emails
  - A [Healthchecks.io](https://healthchecks.io) check, for the dead-man ping
  - Pi-hole v6 (the v5 API is not supported)
  - qBittorrent 4 or 5
  - NZBGet
  - Sonarr and Radarr (API v3)
  - Prowlarr (API v1)

Leave a service out and its panel says it is not configured.

## Quick start

1. Clone the repository and create a config directory and an empty `.env`:

   ```bash
   git clone https://github.com/Danial-Changez/Nexus.git nexus
   cd nexus
   mkdir config
   cp examples/config.json config/config.json
   touch .env
   ```

2. Edit `config/config.json`. List your hosts under `hosts` and your links under `services`. Delete the `wol` block unless you plan to set up [Wake-on-LAN](#wake-on-lan-and-shutdown). The fields are described in [config.json](#configjson).

3. Add the URLs and credentials of the services you use to `.env`. See [Environment variables](#environment-variables) for an example.

4. Create `compose.yaml` in the same directory:

   ```yaml
   services:
     nexus:
       build: .
       env_file: .env
       ports:
         - "3000:3000"
       volumes:
         - ./config:/config:ro
       restart: unless-stopped

     docker-socket-proxy:
       image: tecnativa/docker-socket-proxy:lts
       environment:
         CONTAINERS: 1
       volumes:
         - /var/run/docker.sock:/var/run/docker.sock
       restart: unless-stopped
   ```

   Leave out `docker-socket-proxy` if you don't need the Containers page. See [Host metrics](#host-metrics) for proxies on other hosts.

5. Build and start it:

   ```bash
   docker compose up -d --build
   ```

Nexus is now running on port 3000, for example `http://localhost:3000` or `http://<server-ip>:3000`.

Check the log with `docker compose logs nexus`. At startup Nexus prints how many hosts and services it loaded, which media services it is skipping, and how many service URLs it will check.

## Updating

```bash
git pull
docker compose up -d --build
```

Your `config/` directory and `.env` are not part of the repository, so `git pull` leaves them alone.

## Configuration

Nexus reads two things at startup: `config.json` for what to show, and environment variables for where your services are and how to log in to them. Restart Nexus after changing either one:

```bash
docker compose restart nexus
```

### config.json

Nexus reads `/config/config.json`. Set `CONFIG_PATH` to use another path. If the file is missing or is not valid JSON, Nexus logs a warning and starts with an empty dashboard.

A shortened example (the full one is in [examples/config.json](examples/config.json)):

```json
{
  "services": [
    {
      "section": "Infrastructure",
      "items": [
        { "name": "Pi-hole", "icon": "pi-hole", "href": "https://pihole.example.com", "desc": "DNS & DHCP" }
      ]
    }
  ],
  "hosts": [
    { "name": "Docker VM", "key": "docker", "proxmox": "qemu/201", "docker": "http://docker-socket-proxy:2375" }
  ],
  "overview_services": ["Pi-hole"],
  "heartbeats": [
    { "job": "nightly-backup", "name": "Nightly backup", "interval": 86400, "grace": 3600 }
  ]
}
```

| Field | Description |
|---|---|
| `services` | Groups of links shown on the Services page. Each group has a `section` heading and a list of `items`. |
| `hosts` | Hosts to monitor. |
| `overview_services` | Service names to show on the Overview page. Omit it, or leave it empty, to show all services. |
| `heartbeats` | Optional. Scheduled jobs that report in. See [Heartbeats](#heartbeats). |
| `wol` | Optional. One machine to wake and shut down. See [Wake-on-LAN and shutdown](#wake-on-lan-and-shutdown). |

Each item in a `services` group:

| Field | Description |
|---|---|
| `name` | Label. `overview_services` refers to services by this name. |
| `icon` | A [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) name such as `sonarr`, or a full URL starting with `http`. |
| `href` | The link. The server also checks it every 30 seconds, unless `check` is set. |
| `check` | Optional. A URL the server checks instead of `href`, such as the app's LAN address when `href` is behind a sign-in page that always answers. It is never sent to the browser. |
| `desc` | Short text shown under the name. |

Each entry in `hosts`:

| Field | Description |
|---|---|
| `name` | Label. |
| `key` | Short ID used in API paths. The keys `docker`, `proxmox` and `truenas` get their own icons; any other key gets a generic server icon. A host keyed `docker` is left out of the Network page's total, on the assumption that it is a VM whose traffic its hypervisor already counts. |
| `proxmox` | The host's Proxmox resource ID: `node/<node>` for a Proxmox node, `qemu/<vmid>` for a VM or `lxc/<vmid>` for a container. `pvesh get /cluster/resources` lists them in its `id` column. |
| `docker` | Optional. Base URL of the host's Docker socket proxy, for example `http://docker-socket-proxy:2375`. Adds the host to the Containers page. |
| `truenas` | Optional. `true` shows the fullest TrueNAS pool as this host's Disk. Needs the `TRUENAS_*` variables. |

### Environment variables

All are optional. A service whose URL is unset is skipped. Pass them with `env_file` or `environment` in Compose. `npm run start` also reads a `.env` file in the current directory.

For every `*_URL`, give the base URL of the service. Nexus adds the API path itself.

| Variable | Description |
|---|---|
| `PIHOLE_URL` | Pi-hole base URL, without `/admin` or `/api` |
| `PIHOLE_PASSWORD` | Pi-hole admin password |
| `QBIT_URL` | qBittorrent web UI URL |
| `HOMEPAGE_VAR_QBIT_USER` | qBittorrent username |
| `HOMEPAGE_VAR_QBIT_PASS` | qBittorrent password |
| `NZBGET_URL` | NZBGet URL |
| `HOMEPAGE_VAR_NZBGET_USER` | NZBGet username |
| `HOMEPAGE_VAR_NZBGET_PASS` | NZBGet password |
| `SONARR_URL` | Sonarr URL |
| `HOMEPAGE_VAR_SONARR_KEY` | Sonarr API key |
| `RADARR_URL` | Radarr URL |
| `HOMEPAGE_VAR_RADARR_KEY` | Radarr API key |
| `PROWLARR_URL` | Prowlarr URL |
| `HOMEPAGE_VAR_PROWLARR_KEY` | Prowlarr API key |
| `VIDEO_DL_1_URL` | Video downloader API URL. See [the FAQ](#faq). |
| `THINGPORT_URL` | Thingport base URL, e.g. `https://models.example.com`. Adds an Import button to each model on the Models page. Unset, the button is hidden. |
| `THINGPORT_TOKEN` | A Thingport API token (Profile → API token) with only the `dashboard` scope. With `THINGPORT_URL`, adds **More sites**: Thingport's trending list for every site Nexus doesn't search directly. |
| `MYMINIFACTORY_KEY` | MyMiniFactory API key, from [Settings → Developer](https://www.myminifactory.com/settings/developer/application). Adds MyMiniFactory. |
| `CULTS3D_USER`, `CULTS3D_KEY` | Your Cults3D nickname and an API key from [cults3d.com/en/api/keys](https://cults3d.com/en/api/keys). Adds Cults3D. |
| `PROXMOX_URL` | Proxmox VE URL, for example `https://192.0.2.5:8006`. Must start with `https://`. |
| `PROXMOX_TOKEN_ID` | Proxmox API token ID, as `user@realm!name` |
| `PROXMOX_TOKEN_SECRET` | Proxmox API token secret |
| `TRUENAS_URL` | TrueNAS URL. Must start with `https://`. |
| `TRUENAS_API_USER` | The TrueNAS user the API key belongs to |
| `TRUENAS_API_KEY` | TrueNAS API key |
| `SMTP_HOST`, `SMTP_PORT` | Mail server for alerts. The port defaults to 465 with `SMTP_SECURE`, otherwise 587. |
| `SMTP_SECURE` | `true` for TLS from the start (port 465). Otherwise Nexus upgrades with STARTTLS, and with `SMTP_USER` set it refuses to send if the upgrade fails. |
| `SMTP_USER`, `SMTP_PASS` | Mail server login. Leave unset for a relay without login. |
| `ALERT_FROM`, `ALERT_TO` | Sender and recipient of alert emails. Alerts stay off unless these and `SMTP_HOST` are set. |
| `HC_PING_URL` | Healthchecks.io ping URL. Unset, the ping is off. |
| `NEXUS_API_TOKEN` | Required for wake and shutdown. Unset, both answer `503` and stay disabled. |
| `NEXUS_HEARTBEAT_TOKEN` | Required for heartbeats, and accepted only there. Unset, every beat answers `503`. |
| `CONFIG_PATH` | Config file path (default `/config/config.json`) |
| `PORT` | Server port (default `3000`) |
| `LOG_LEVEL` | `debug`, `info`, `warn` or `error` (default `info`) |
| `TZ` | Time zone for log timestamps and the times in alert emails (default `UTC`) |

An example `.env`. The addresses use each service's default port; change them to match yours.

```dotenv
PIHOLE_URL=http://192.168.1.2
PIHOLE_PASSWORD=change-me

QBIT_URL=http://192.168.1.20:8080
HOMEPAGE_VAR_QBIT_USER=admin
HOMEPAGE_VAR_QBIT_PASS=change-me

NZBGET_URL=http://192.168.1.20:6789
HOMEPAGE_VAR_NZBGET_USER=nzbget
HOMEPAGE_VAR_NZBGET_PASS=change-me

SONARR_URL=http://192.168.1.20:8989
HOMEPAGE_VAR_SONARR_KEY=your-sonarr-api-key
RADARR_URL=http://192.168.1.20:7878
HOMEPAGE_VAR_RADARR_KEY=your-radarr-api-key
PROWLARR_URL=http://192.168.1.20:9696
HOMEPAGE_VAR_PROWLARR_KEY=your-prowlarr-api-key

PROXMOX_URL=https://192.0.2.5:8006
PROXMOX_TOKEN_ID=nexus@pve!dashboard
PROXMOX_TOKEN_SECRET=your-token-secret

TRUENAS_URL=https://192.0.2.6
TRUENAS_API_USER=nexus
TRUENAS_API_KEY=your-truenas-api-key

SMTP_HOST=smtp.example.com
SMTP_SECURE=true
SMTP_USER=alerts@example.com
SMTP_PASS=change-me
ALERT_FROM=Nexus <alerts@example.com>
ALERT_TO=you@example.com

HC_PING_URL=https://hc-ping.com/your-check-uuid
NEXUS_API_TOKEN=change-me
NEXUS_HEARTBEAT_TOKEN=change-me-too
```

## Host metrics

### Proxmox

Nexus reads every host's CPU, memory, uptime and network from Proxmox. Create a user with read-only rights and an API token for it on the Proxmox node:

```bash
pveum user add nexus@pve
pveum acl modify / --users nexus@pve --roles PVEAuditor
pveum user token add nexus@pve dashboard --privsep 0
```

The last command prints the token secret once. Put `nexus@pve!dashboard` in `PROXMOX_TOKEN_ID` and the secret in `PROXMOX_TOKEN_SECRET`. With `--privsep 0` the token has exactly the user's rights, which `PVEAuditor` keeps read-only.

Proxmox serves a self-signed certificate by default. Copy `/etc/pve/pve-root-ca.pem` from the node to `config/ca.pem` and add `NODE_EXTRA_CA_CERTS=/config/ca.pem` to `.env`. Node reads one file, so to trust another CA as well, append its certificate to the same file.

### TrueNAS

Nexus reads pool usage over the TrueNAS JSON-RPC API (`wss://<host>/api/current`). Create a non-root user, give it the Read-Only Administrator privilege, and create an API key for it under **Credentials > Users > View API Keys**. Set `TRUENAS_URL`, `TRUENAS_API_USER` and `TRUENAS_API_KEY`, then add `"truenas": true` to the TrueNAS host in `config.json`.

### Docker

Run a [Docker socket proxy](https://github.com/Tecnativa/docker-socket-proxy) on each Docker host with only `CONTAINERS=1` set, and give the host a `docker` URL in `config.json`. Nexus requests `/containers/json` and `/containers/<id>/stats`. On the host that runs Nexus, the proxy in the [Quick start](#quick-start) compose file is reachable as `http://docker-socket-proxy:2375`. A proxy on another host must publish port 2375 to the Nexus host only, for example with a firewall rule, because it exposes container environment variables.

## Alerts and heartbeats

### Alerts

Set `SMTP_HOST`, `ALERT_FROM` and `ALERT_TO` (and `SMTP_USER` and `SMTP_PASS` if your server needs a login). Nexus then emails `ALERT_TO` when a service fails two checks in a row, about a minute, or a heartbeat has been late for two checks. When the service or job recovers, it sends one more email. Without these variables alerts are off, and the log says so once at startup.

### Heartbeats

List each job under `heartbeats` in `config.json`:

```json
"heartbeats": [
  { "job": "nightly-backup", "name": "Nightly backup", "interval": 86400, "grace": 3600 }
]
```

| Field | Description |
|---|---|
| `job` | ID used in the URL: letters, digits, `_`, `.` and `-` |
| `name` | Label. Defaults to `job`. |
| `interval` | Seconds between runs |
| `grace` | Optional. Extra seconds before a missed run counts. Default `0`. |

Set `NEXUS_HEARTBEAT_TOKEN` to a long random string, separate from `NEXUS_API_TOKEN`. At the end of each run, the job calls Nexus with it:

```bash
curl -fsS -X POST -H "X-Nexus-Token: $NEXUS_HEARTBEAT_TOKEN" https://nexus.example.com/api/heartbeat/nightly-backup
```

A job is late once `interval` plus `grace` seconds pass without a heartbeat, counted from its last one or from when Nexus started. Late jobs show in the Overview status line and on the Services page, and alert like a service that is down. The next heartbeat counts as the recovery.

### Healthchecks.io

Alerts can't tell you that Nexus itself stopped. For that, create a check on [Healthchecks.io](https://healthchecks.io) with a 5-minute period and a grace time of at least 5 minutes, so one lost ping is not an alarm, and set `HC_PING_URL` to its ping URL. Nexus pings it every 5 minutes, but only if its service checks finished in the last 5 minutes, so the check fails when Nexus stops, hangs or loses its network.

## Wake-on-LAN and shutdown

Nexus can wake one machine and, if it runs Windows, shut it down. The controls appear at the top of the Overview page and in the `⌘K` search.

### Set up waking

1. Turn on Wake-on-LAN in the machine's firmware and network adapter settings.
2. Add a `wol` block to `config.json`:

   ```json
   "wol": { "name": "My PC", "hostname": "my-pc.lan", "mac": "AA:BB:CC:DD:EE:FF" }
   ```

3. Set `NEXUS_API_TOKEN` in `.env` to a long random string, for example the output of `openssl rand -hex 32`.
4. Run the container on the host network so the magic packet reaches your LAN. Replace `ports` with `network_mode: host`:

   ```yaml
   services:
     nexus:
       build: .
       env_file: .env
       network_mode: host
       volumes:
         - ./config:/config:ro
       restart: unless-stopped
   ```

   Nexus then listens on port 3000 of the host itself (or on `PORT`). It also leaves the Compose network, so it can't reach the socket proxy by name. Publish the proxy with `ports: ["127.0.0.1:2375:2375"]` and change the host's `docker` URL to `http://127.0.0.1:2375`.

The first time you press Wake or Shut down, the browser asks for the token and keeps it in local storage. It is sent in the `X-Nexus-Token` header.

| Field | Description |
|---|---|
| `mac` | Required. The machine's MAC address, as `AA:BB:CC:DD:EE:FF` or `AA-BB-CC-DD-EE-FF`. Nexus also uses it to find the machine in Pi-hole's network table. If it is missing or malformed, Wake-on-LAN is disabled and the log says why. |
| `hostname` | The name Pi-hole knows the machine by. Used to pick its IP address for shutdown. |
| `name` | Label shown in the UI. Defaults to `hostname`. |
| `broadcast` | Broadcast address for the magic packet. Default `255.255.255.255`. Nexus sends to this address and to `255.255.255.255`, on UDP port 9. |
| `ssh_user` | Needed for Shut down. Without it, a shutdown request fails with `No ssh_user configured`. |

### On or off

Nexus asks Pi-hole whether the machine sent a DNS query in the last 5 minutes. If it did, the machine counts as on. This needs `PIHOLE_URL` to be set and the machine to use Pi-hole for DNS. Without Pi-hole, Wake still works, but Nexus always shows the machine as off and cannot shut it down.

After a wake, Nexus waits up to 3 minutes for the machine to come online and tells you if it does not.

### Set up shutdown

Shut down runs `shutdown /s /full /f /t 0` on the machine over SSH. `/f` closes open programs without asking, so unsaved work is lost. The button asks for a second click within 5 seconds before it sends anything.

1. Install and start OpenSSH Server on the Windows machine.
2. Create a key pair without a passphrase in `config/`. Nexus always reads the private key from `/config/ssh_key`, and the container runs as UID 1000, so that user must be able to read it:

   ```bash
   ssh-keygen -t ed25519 -N "" -C nexus -f config/ssh_key
   chmod 600 config/ssh_key
   sudo chown 1000:1000 config/ssh_key
   ```

3. Add the contents of `config/ssh_key.pub` to the account's `C:\Users\<user>\.ssh\authorized_keys`. For an administrator account, Windows OpenSSH reads `C:\ProgramData\ssh\administrators_authorized_keys` instead.
4. Set `ssh_user` in the `wol` block and restart Nexus.

Nexus looks up the machine's current IPv4 address in Pi-hole by its MAC address, not by hostname, because any device on the LAN can claim a hostname. It accepts the machine's SSH host key the first time it connects (`StrictHostKeyChecking=accept-new`) and stores it inside the container, so a recreated container trusts the first key it sees again.

## Troubleshooting

Set `LOG_LEVEL=debug` in `.env`, restart, and follow the log with `docker compose logs -f nexus`. At debug level Nexus also logs each host's errors and every failed container stats request.

<details>
<summary><strong>A host card shows an error</strong></summary>

The card shows what Proxmox answered. A `401` means `PROXMOX_TOKEN_ID` or `PROXMOX_TOKEN_SECRET` is wrong. `Proxmox has no resource qemu/201` means the host's `proxmox` ID does not match an `id` from `pvesh get /cluster/resources`. `fetch failed: DEPTH_ZERO_SELF_SIGNED_CERT` or another certificate code means Node does not trust the Proxmox certificate: see [Proxmox](#proxmox). Nexus does not follow redirects, so `PROXMOX_URL` must be the final URL.

</details>

<details>
<summary><strong>The Containers page is empty</strong></summary>

Only hosts with a `docker` URL in `config.json` appear. Test the proxy from the Nexus container:

```bash
docker compose exec nexus wget -qO- http://docker-socket-proxy:2375/containers/json
```

A `403` means the proxy lacks `CONTAINERS=1`. No answer means Nexus and the proxy do not share a network.

</details>

<details>
<summary><strong>The TrueNAS card has no Disk</strong></summary>

Nexus logs `TrueNAS pool usage failed` and why. Node gives no reason for a failed WebSocket connection, so for `TrueNAS connection failed` check that `TRUENAS_URL` starts with `https://`, that the API key belongs to `TRUENAS_API_USER`, and that Node trusts the TrueNAS certificate (add a self-signed one with `NODE_EXTRA_CA_CERTS`).

</details>

<details>
<summary><strong>A service shows as down but opens in my browser</strong></summary>

The check runs from the Nexus container, not from your browser. DNS, firewall rules and certificates apply from the container's point of view.

A self-signed or private-CA certificate makes the check fail, because Node rejects certificates it does not trust. Put your CA certificate in `config/` and add `NODE_EXTRA_CA_CERTS=/config/ca.pem` to `.env`.

Only a 5xx response or no answer within 5 seconds counts as down. Redirects and `401` or `403` responses count as up.

</details>

<details>
<summary><strong>A media panel says the credentials were rejected</strong></summary>

Check the variable names in `.env` against the [table above](#environment-variables), then restart Nexus. Environment variables are read only at startup. After a failed qBittorrent login, Nexus waits 60 seconds before it tries again.

</details>

<details>
<summary><strong>Wake works, but the machine always shows as off</strong></summary>

Nexus decides on or off from Pi-hole's network table. The machine must use Pi-hole for DNS, and the `mac` in `config.json` must match the MAC Pi-hole shows for it. Check Pi-hole's Network page.

</details>

<details>
<summary><strong>Shutdown fails with "Permission denied (publickey)"</strong></summary>

Check that `config/ssh_key` is owned by UID 1000 and has mode `600`, that `ssh_user` is right, and that the public key is in the file Windows reads. Administrator accounts use `C:\ProgramData\ssh\administrators_authorized_keys`.

</details>

<details>
<summary><strong>Changes to config.json do not show up</strong></summary>

Nexus reads `config.json` once at startup. Run `docker compose restart nexus`.

</details>

## FAQ

<details>
<summary><strong>Why are some variables named HOMEPAGE_VAR_...?</strong></summary>

The credential variables use the `HOMEPAGE_VAR_` prefix from [Homepage](https://github.com/gethomepage/homepage). If you already run Homepage with variables of the same names, both can read the same `.env`.

</details>

<details>
<summary><strong>What is the video downloader?</strong></summary>

A separate self-hosted service with an HTTP API. Nexus reads `GET /status` and `GET /history` from `VIDEO_DL_1_URL` and shows active downloads and recent attempts on the Media page. Unless you run a service with that API, leave the variable unset; the panel then says it is not configured.

</details>

<details>
<summary><strong>How often does the page refresh?</strong></summary>

Host cards and the Wake-on-LAN status refresh every 10 seconds, and media stats every 15 seconds. Service status, heartbeats, containers and Pi-hole stats refresh every 30 seconds, and host CPU and network history every minute. The video downloader panel refreshes every second while the Media page is open. Polling pauses while the tab is hidden and resumes when you come back.

</details>

<details>
<summary><strong>Does Nexus store anything?</strong></summary>

No. There is no database, and Nexus writes no files except SSH's `known_hosts` inside the container. Service check history and heartbeat times live in server memory. The browser keeps the wake/shutdown token in local storage.

</details>

<details>
<summary><strong>Can I make the text larger for a wall display?</strong></summary>

Text sizes come from the `--text-*` variables in `src/app.css`. Change them and rebuild the image.

</details>

<details>
<summary><strong>Can I add another integration?</strong></summary>

Not without code. Each integration is a module in `server/` and a component in `src/`. If you want a dashboard with many integrations ready to use, look at [Homepage](https://github.com/gethomepage/homepage), [Homarr](https://github.com/homarr-labs/homarr) or [Dashy](https://github.com/Lissy93/dashy).

</details>

## Development

You need Node.js 22.18 or newer. Run the API server and the Vite dev server side by side:

```bash
npm install
cp examples/config.json config.json
CONFIG_PATH=./config.json npm run start   # API server on :3000, reads .env if present
npm run dev                               # Vite on :5173, forwards /api to :3000
```

`config.json` and `.env` in the repository root are git-ignored.

To run a production build without Docker:

```bash
npm ci
npm run build
CONFIG_PATH=./config.json npm run start
```

Shutdown outside Docker also needs the `ssh` client on your `PATH` and the key at `/config/ssh_key`. That path is fixed.

### Scripts

| Script | Description |
|---|---|
| `dev` | Vite dev server with hot reload |
| `build` | Production client build to `dist/` |
| `start` | Run the Express server |
| `check` | Svelte and TypeScript checks for the client |
| `check:server` | TypeScript checks for the server |
| `lint` | ESLint (Svelte and TypeScript) |
| `test` | Server tests with Node's test runner |

### Project structure

```
nexus/
├── server/                 # Express API server (TypeScript, run by Node directly)
│   ├── index.ts            # Entry point: loads config, mounts middleware
│   ├── hosts.ts            # Host, history and container endpoints
│   ├── proxmox.ts          # Proxmox VE API: host metrics and RRD history
│   ├── truenas.ts          # TrueNAS JSON-RPC session and pool usage
│   ├── docker.ts           # Docker Engine API: containers and stats
│   ├── alerts.ts           # Two-failure alert rule and SMTP mailer
│   ├── heartbeat.ts        # Job heartbeats (/api/heartbeat/<job>)
│   ├── fixtures/           # Recorded upstream responses for the tests
│   ├── pihole-proxy.ts     # Pi-hole v6 login and stats
│   ├── media-proxy.ts      # qBittorrent, NZBGet, Sonarr, Radarr, Prowlarr
│   ├── video-dl-proxy.ts   # Video downloader status
│   ├── wol.ts              # Magic packet, Pi-hole status, SSH shutdown
│   ├── status.ts           # Service checks, history and Healthchecks.io ping
│   ├── status.test.ts      # Tests for the up/down rule and the Healthchecks.io gate
│   ├── hosts.test.ts       # Proxmox and Docker parsing against fixtures, host endpoints
│   ├── truenas.test.ts     # TrueNAS login and pool usage against a fake WebSocket server
│   ├── alerts.test.ts      # The two-failure alert rule
│   ├── alerts-smtp.test.ts # Alert mail through a fake SMTP server, from checks and heartbeats
│   ├── heartbeat.test.ts   # Heartbeat expiry, auth and config checks
│   ├── models/             # Model search (/api/models/search)
│   │   ├── index.ts        # Site registry, cache, request caps, merge, endpoint
│   │   ├── common.ts       # Shared types and upstream-data coercion
│   │   ├── catalog.json    # Sites, sorts and categories, shared with the Models page
│   │   └── <site>.ts       # One per site: Printables, MakerWorld, MyMiniFactory, Cults3D, Thingport
│   ├── models.test.ts      # Tests for every site's requests and mapping, the cache and the caps
│   ├── models-partial.test.ts       # A server with only some site credentials
│   ├── models-unconfigured.test.ts  # A server with none
│   ├── http.ts             # Fetch timeout, TTL cache, JSON endpoint helper
│   └── log.ts              # Levelled logger
├── src/
│   ├── App.svelte          # Root component, routing, data fetching
│   ├── app.css             # Design tokens (OKLCH) and global styles
│   ├── lib/
│   │   ├── components/     # Svelte 5 components
│   │   ├── api.ts          # Fetch helpers for the host and container endpoints
│   │   ├── pages.ts        # Pages for the sidebar, search and number-key shortcuts
│   │   ├── types.ts        # Shared types, service-icon CDN base
│   │   └── utils/          # Formatting, polling, URL state, chart helpers
│   └── pages/              # One component per page
├── docs/                   # Architecture diagram (draw.io SVG) and screenshots
├── examples/config.json    # Example configuration
├── Dockerfile              # Builds the client, runs the server as the node user
├── vite.config.ts          # Svelte plugin; forwards /api to :3000 in development
├── LICENSE
└── package.json
```

## Forking

I don't take issues or pull requests for Nexus. To adapt it, fork the repository; it is MIT licensed. These are the checks I run before each commit:

```bash
npm run check && npm run check:server && npm run lint && npm test
```

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org).

## Credits

- The colour palette and floating layout are adapted from [Arcane](https://github.com/getarcaneapp/arcane) (BSD-3-Clause).
- Service icons come from [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) (formerly `walkxcode/dashboard-icons`), loaded from jsDelivr.

## License

[MIT](LICENSE)
