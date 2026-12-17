<p align="center"><img src="docs/icon.png" alt="Tandem logo" width="120"></p>

<h1 align="center">Tandem</h1>

<p align="center"><b>One friendly web interface for Proxmox VE, TrueNAS and Proxmox Backup Server, in a single Docker container.</b></p>

<p align="center"><a href="https://github.com/serversathome/tandem/releases"><img src="https://img.shields.io/github/v/release/serversathome/tandem" alt="Release"></a> <a href="https://github.com/serversathome/tandem/actions/workflows/publish.yml"><img src="https://github.com/serversathome/tandem/actions/workflows/publish.yml/badge.svg" alt="Build"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a></p>

Add every Proxmox, TrueNAS and backup server you have in the web page. Tandem shows them side
by side, explains things in plain language, and does the everyday jobs across all of them
without hunting through three very different web UIs.

![Tandem overview](docs/screenshots/theme-glass-dark.png)

**[Try the live demo](https://tandem.serversatho.me)** (sample data, starts over every 30 minutes, so click anything) ·
**[Step-by-step guide](https://wiki.serversatho.me/tandem)**

Tested against Proxmox VE 9, TrueNAS 25.10 and 27, and Proxmox Backup Server 4.

## What makes it different

- **Every server on one page.** As many Proxmox, TrueNAS and backup servers as you have, one merged list of machines, pools, disks and alerts, and a plain-English *Needs attention* list.
- **How your servers depend on each other.** Which Proxmox machines keep their disks on which TrueNAS, and what pauses if the NAS restarts.
- **Update everything in one go.** Every TrueNAS one at a time (pools checked, configuration saved, restart, wait until healthy) and every Proxmox node in turn, with dependent machines handled your way.
- **Backups you can trust.** See whether each backup on Proxmox Backup Server has been read back, restore a whole machine (even one you deleted) to any Proxmox node, get single files out, and clean out the backups deleted machines leave behind.
- **Copy, move or back up a dataset** to another pool or another TrueNAS from one form, instead of TrueNAS's three screens.
- **Move a VM or container** to another node or another Proxmox server, live when it is running.
- **Every app on every TrueNAS**: catalog apps and plain Docker containers and compose stacks (Dockge, Portainer, `docker run`), with logs, shell and controls, read through each server's own shell.
- **Disk health in plain words** on every server: a verdict per drive, the attributes that predict failure, self-tests on demand.
- **The Proxmox community script library** built in, deployed in a terminal inside Tandem.
- **Honest numbers**: memory split into in use, ZFS cache and free wherever ZFS runs, and load shown as "Light: 1.0 of 12 threads busy".
- **Notifications through Apprise** (ntfy, Gotify, Discord, Telegram, email and 100+ more) for the problems and updates you pick, with no browser open.
- **Made for beginners**: built-in explanations of every term, wizards for new machines, eight complete themes, works on a phone and installs as an app.

<details>
<summary><b>Everything it does</b></summary>

**Proxmox**: create machines with step-by-step wizards; start, stop, restart, delete; snapshots; backups across every storage with restore, notes and protection; hardware, disks, network and options; per-machine history graphs; storage, backup schedules, activity with full task logs; host updates with changelogs, services, shell; clusters (added once, keeps working through another node when one is down, warns about quorum); scheduled tasks (cron) on the host over shell access.

**TrueNAS** (25.04 and newer, including 27): pools with drive bays, scrub, expand, export; disk health and self-tests; datasets and folders in one tree with how each is shared; datasets created with permissions on purpose; a file browser with upload, download and folders as zip; snapshots and snapshot schedules; SMB and NFS shares; replication, cloud sync and scrubs, with every replication setting editable; apps and Docker containers by stack, including updating compose stacks; the machines TrueNAS runs, with live figures; scheduled tasks, network, services, alerts; updates with readable release notes, a daily configuration copy and configuration download.

**Proxmox Backup Server**: space used, deduplication and when each datastore fills; every machine's backups with verify, protect and restore; prune, garbage collection and verification jobs in plain words; backups left behind by deleted machines, removed by hand or by a daily clean-up (it never removes a machine with a protected backup); activity, updates, disks, services and scheduled tasks.

**Everywhere**: a search bar for machines, datasets, apps, shares, backups, tasks and storage on every server (Ctrl+K); right-click menus on every row; start or stop several machines at once; consoles and VM screens without a second login; one-server pages switch servers with a chip.

**Not yet**: shrinking disks, installing new apps or editing compose files, creating TrueNAS virtual machines, users and groups, a full access-list editor, pool creation and disk replacement, certificates. Use the native UI for those.
</details>

## Quick start

```yaml
services:
  tandem:
    image: ghcr.io/serversathome/tandem:latest
    container_name: tandem
    ports: ["3040:8080"]
    restart: unless-stopped
    user: "0"                   # so it can write to the folder below; it holds no Linux capabilities
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    read_only: true             # Docker: its own program files cannot change (not Tandem's READ_ONLY setting)
    volumes:
      - ./tandem-data:/data     # remembers the servers you add
```

Open `http://<docker-host-ip>:3040` and click **Add a Proxmox server** or **Add a TrueNAS server**.
Each walks you through creating a key on that server, tests the connection and saves it: there
is nothing to put in the compose file. A fuller example, with the Docker socket for the Apps
page, is in [`compose.yaml`](compose.yaml). Just looking? `docker run -d -p 3040:8080 -e DEMO_MODE=true ghcr.io/serversathome/tandem:latest`.

**Keys**: a Proxmox token for `root@pam` with *Privilege Separation* unticked gives full control;
a smaller token works and Tandem only does what it allows. The TrueNAS address **must be https**
(TrueNAS revokes any key used over http). Keys are kept in `tandem-data/servers.json` and never
sent to a browser: protect that folder like a password file.

## Security: read this

**Tandem has no login.** Anyone who can open the page can do anything its API keys can, which
with root keys is everything, including adding and removing servers. Keep it on your LAN or VPN,
never forward a port to it, and put real authentication in front (Authentik, Authelia, Cloudflare
Access) if you reach it through a reverse proxy.

<details>
<summary>What Tandem does to protect you, and what it keeps and changes</summary>

- Keys stay in the server process and are never sent to a browser. Requests for an unexpected hostname are refused (DNS rebinding), and API calls need a same-origin header (cross-site requests).
- Destructive actions ask first; the worst make you type the name. Every change is one JSON line in the container log (`docker logs tandem | grep audit`), without secrets.
- `READ_ONLY=true` is enforced by the server, and scoped keys are respected: a `PVEAuditor` token or a TrueNAS read-only admin cannot change anything.
- `ENABLE_SHELL=true` hands a root shell to anyone who can open Tandem. Only turn it on behind real authentication. It is off in read-only mode.
- Docker access (the socket, or a TrueNAS's own shell) is limited to list, details, logs, stats, start, stop, restart and remove, plus a shell when enabled. Environment variable values are never sent to a browser.
- The data folder holds `servers.json` (addresses, keys, Tandem's SSH keys), `config-copies/` (daily TrueNAS configuration copies, which contain that server's secrets) and `notify.json` (notification addresses, usually with a token).
- Copying or backing up between two TrueNAS servers makes them trust each other over SSH: a key pair named `tandem`, a connection named `tandem-<id>`, and SSH switched on if it was off. Scheduled backups are ordinary TrueNAS tasks named "Tandem backup: ...". All of it is visible and removable in TrueNAS.
</details>

## Settings

Servers and notifications are set up in the web page. The environment variables you are most likely to want:

| Variable | What it does |
|---|---|
| `READ_ONLY` | `true` = a status page: every change is refused by the server |
| `ENABLE_SHELL` | `true` = terminals and VM screens in the browser (read Security first) |
| `ALLOWED_HOSTS` | Hostnames Tandem may be reached by, comma separated. Needed behind a reverse proxy |
| `TLS_CERT`, `TLS_KEY` | A certificate (full chain) and key in PEM: Tandem serves HTTPS on the same port. Needed to install it as an app on Android and desktop |
| `DEMO_MODE` | `true` = sample data only |

<details>
<summary>All settings</summary>

| Variable | What it does |
|---|---|
| `DATA_DIR` | Where the server list is kept inside the container (default `/data`) |
| `DOCKER_HOST` | Where the Docker engine is. Empty = `/var/run/docker.sock` if mounted; `tcp://host:2375` for a socket proxy |
| `DOCKER_ENABLED` | `false` = ignore Docker even if the socket is mounted |
| `DEMO_RESET_MINUTES` | With demo mode: fresh sample data every N minutes |
| `FILE_TRANSFER` | `false` = no download or upload in the file browser |
| `COMMUNITY_SCRIPTS` | `false` = hide the script library and never contact its sources |
| `SCRIPT_ICONS` | `false` = no app icons in the script library |
| `UPDATE_CHECK` | `false` = never ask GitHub whether a newer Tandem exists (default: every 12 hours) |
| `PORT` | Port inside the container (default 8080) |
| `APPRISE_BIN` | A different Apprise program, if you build your own image |
</details>

**Install it as an app**: on iPhone and iPad, Safari's Share > **Add to Home Screen** works over
plain HTTP. Android and desktop browsers only offer **Install app** over HTTPS with a certificate
your devices trust: put Tandem behind your reverse proxy, or give it `TLS_CERT` and `TLS_KEY`.
HTTPS does not add a login.

## Updating

Every version is a tagged [release](https://github.com/serversathome/tandem/releases) with notes,
and Tandem tells you in the page when a new one is out.

    docker compose pull && docker compose up -d

| Tag | What you get |
|---|---|
| `latest` | The newest build of `main` |
| `0.39.1` | Exactly that release. Never changes |
| `0.39` | The newest `0.39.x` release |

## Screenshots

| | |
|---|---|
| **How the servers depend on each other** | **Every VM and container, one list** |
| ![Dependencies](docs/screenshots/feat-depends.png) | ![All machines](docs/screenshots/multi-guests.png) |
| **Health & updates: update everything** | **Can the backups be trusted** |
| ![Health and updates](docs/screenshots/multi-health.png) | ![Backup server](docs/screenshots/feat-pbs.png) |
| **Apps: catalog and Docker together** | **Disk health** |
| ![Apps](docs/screenshots/feat-apps.png) | ![Disk health](docs/screenshots/feat-smart.png) |

<details>
<summary>More screenshots</summary>

| | |
|---|---|
| **Overview on a phone** | **Script library** |
| ![Overview on a phone](docs/screenshots/feat-phone.png) | ![Script library](docs/screenshots/feat-scripts.png) |
| **Datasets and folders** | **File browser** |
| ![Datasets and folders](docs/screenshots/feat-datasets.png) | ![File browser](docs/screenshots/feat-files.png) |
| **New dataset with permissions** | **New virtual machine wizard** |
| ![New dataset](docs/screenshots/feat-newdataset.png) | ![VM wizard](docs/screenshots/feat-vmwizard.png) |
| **A container page** | **Back up a dataset on a schedule** |
| ![Container page](docs/screenshots/feat-guest.png) | ![Backup wizard](docs/screenshots/feat-backup.png) |
| **Every setting of a replication task** | **Every machine's backups** |
| ![Replication editor](docs/screenshots/feat-replication.png) | ![Backups on the backup server](docs/screenshots/feat-pbs-backups.png) |
| **Backup server jobs in plain words** | **Machines on TrueNAS with live figures** |
| ![Backup server jobs](docs/screenshots/feat-pbs-jobs.png) | ![TrueNAS machines](docs/screenshots/feat-machines.png) |
| **Search everything** | **Move a machine** |
| ![Search](docs/screenshots/feat-search.png) | ![Move a machine](docs/screenshots/feat-move.png) |
| **Notifications** | **Every server on the Overview** |
| ![Notifications](docs/screenshots/feat-notify.png) | ![Overview](docs/screenshots/multi-overview.png) |
| **Every pool and disk** | **Each server's shares** |
| ![Pools](docs/screenshots/multi-pools.png) | ![Shares](docs/screenshots/multi-shares.png) |
| **The Servers page** | |
| ![Servers](docs/screenshots/multi-servers.png) | |
</details>

<details>
<summary>The eight themes</summary>

| Glass (default) | Glass, light |
|---|---|
| ![Glass dark](docs/screenshots/theme-glass-dark.png) | ![Glass light](docs/screenshots/theme-glass-light.png) |

| UniFi-style | UniFi-style, light |
|---|---|
| ![UniFi dark](docs/screenshots/theme-unifi-dark.png) | ![UniFi light](docs/screenshots/theme-unifi-light.png) |

| GNOME-style | macOS-style |
|---|---|
| ![GNOME](docs/screenshots/theme-gnome-dark.png) | ![macOS](docs/screenshots/theme-macos-light.png) |

| Windows XP-style | Terminal |
|---|---|
| ![Windows XP](docs/screenshots/theme-xp-light.png) | ![Terminal](docs/screenshots/theme-terminal-dark.png) |

| Nord | High contrast |
|---|---|
| ![Nord](docs/screenshots/theme-nord-dark.png) | ![High contrast](docs/screenshots/theme-contrast-dark.png) |
</details>

## Building it yourself

```bash
git clone https://github.com/serversathome/tandem && cd tandem
docker compose -f compose.dev.yaml up --build     # add DEMO_MODE=true to .env for sample data
```

`server/` is a small Node service (its only dependency is `ws`); `web/` is React + Vite with
hand-written CSS and hand-drawn SVG charts. Proxmox is reached through its REST API with a token,
TrueNAS through its JSON-RPC websocket (`/api/current`, never the REST API removed in 27).

## Credits, license, trademarks

Script catalog from [Proxmox VE Community Scripts](https://community-scripts.org) (not affiliated).
Icons from [selfh.st](https://selfh.st/icons/) and [Lucide](https://lucide.dev); [noVNC](https://novnc.com)
for VM screens and [xterm.js](https://xtermjs.org) for terminals. Licensed [MIT](LICENSE).
Proxmox and TrueNAS and their logos are trademarks of Proxmox Server Solutions GmbH and iXsystems,
Inc. Tandem is independent, not affiliated with or endorsed by either; the logos only show which
product a part of the interface controls.
