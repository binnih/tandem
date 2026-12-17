<p align="center"><img src="docs/icon.png" alt="Tandem logo" width="120"></p>

<h1 align="center">Tandem</h1>

<p align="center"><b>One friendly web interface for Proxmox VE and TrueNAS, in a single Docker container.</b></p>

<p align="center"><a href="https://github.com/serversathome/tandem/releases"><img src="https://img.shields.io/github/v/release/serversathome/tandem" alt="Release"></a> <a href="https://github.com/serversathome/tandem/actions/workflows/publish.yml"><img src="https://github.com/serversathome/tandem/actions/workflows/publish.yml/badge.svg" alt="Build"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a></p>

Add your Proxmox and TrueNAS servers in the web page, as many of each as you have. Tandem
shows them side by side, explains things
in plain language, and lets you do the everyday jobs without hunting through two very
different web UIs.

![Tandem overview](docs/screenshots/theme-glass-dark.png)

**[Try the live demo](https://tandem.serversatho.me)** (sample data only, nothing real behind
it; it starts over every 30 minutes, so click anything).

```bash
docker run -d --name tandem -p 3040:8080 -e DEMO_MODE=true ghcr.io/serversathome/tandem:latest
```

> Status: early (0.1). Tested against Proxmox VE 9.3, TrueNAS 25.10 and TrueNAS 27.0-RC.1.
> It covers a lot, not yet everything the native UIs can do. See "Not yet".

## What you get that the native UIs do not give you

- **Every server on one page**, as many Proxmox and TrueNAS servers as you have, each with a plain-English "needs attention" list
- **How they depend on each other**: which Proxmox machines keep their disks on the TrueNAS, and what freezes if the NAS restarts
- **Script library for Proxmox**: browse the Proxmox VE Community Scripts (descriptions, categories, most installed, newest) and deploy one in a terminal inside Tandem
- **Every app on TrueNAS in one place**: catalog apps and every other container (Dockge, Portainer, plain compose, `docker run`), grouped by stack, with live usage, logs, shell, start / stop / restart
- **Datasets and folders in one tree**, clearly told apart, with how each dataset is shared
- **A file browser for TrueNAS**: walk pools, datasets and folders; create datasets and folders where you are
- **Disk health (SMART) is back on TrueNAS**: a plain verdict per disk, every attribute and statistic the drive reports in plain words, the key failure predictors marked, anything out of spec highlighted, self-test history, and short or long tests on demand
- **New datasets always get permissions on purpose**: TrueNAS's presets, with a simple grid for Unix permissions or the actual access-list entries
- **Step-by-step wizards** for new virtual machines and containers, with Windows presets and a review of exactly what is sent
- **Consoles without a second login**: a shell into containers and both hosts, and the screen of a virtual machine, inside Tandem

See all of these in [Screenshots](#screenshots), or click around the [live demo](https://tandem.serversatho.me).

More of the same idea:

- Backups of a machine across every backup storage, with restore (as a new machine or over
  the old one), notes, protection and removal.
- Tasks that ended with warnings say so, instead of looking like failures or successes.
- TrueNAS release notes shown as readable text before you update, and a choice of update profile.
- Several Proxmox and TrueNAS servers in one place, added from the web page with a guided setup. No keys in config files.
- Docker containers on every TrueNAS, not only the one Tandem runs on: remote servers are read through their own shell, with nothing to install there.
- An "All servers" view for almost every page: one merged list for VMs and containers, pools and disks, and alerts, and each server's own page one under the other for storage, backups, activity, datasets, files, shares, data protection, apps and TrueNAS machines.
- Right-click any row or card for a menu of what you can do with it.
- Built-in explanations for beginners: a small ? or a dotted word explains terms like dataset, snapshot and scrub when you hover or tap. One switch hides them all.
- Every table sorts by any column. Nothing scrolls sideways. Works on a phone.
- `READ_ONLY=true` turns the whole thing into a safe status page, enforced by the server.

## Several servers

Tandem is not limited to one Proxmox and one TrueNAS. Add every server you have from the
**Servers** page: each one gets a guided form that explains where to create its key, tests
the connection, and saves it. A Proxmox cluster is added once, by the address of any node.

- **Overview**: a card for every server, side by side, and one dependency table showing which
  Proxmox machines keep their disks on which TrueNAS.
- **Choose what you look at**: with two or more servers of a kind, the sidebar shows a chip for
  each. Pick **All**, a single server, or any few. All is the default.
  The arrow beside Proxmox, TrueNAS or Backup server folds that part of the menu away; the
  browser remembers it.
  Pages about one machine (Host & updates, and TrueNAS Network and Services) show a chip for
  each server of that kind at the top: choose one to switch. They open on the one you looked
  at last.
- **One merged list** across the servers you picked for virtual machines and containers, pools
  and disks (with every disk's health), and alerts. Each row says which server it is on, and
  opening it takes you there.
- **Each server's full page, one under the other**, for storage, backups, activity, datasets,
  files, shares, data protection, apps and TrueNAS machines. Every button still works, and an
  action always goes to the server whose section you pressed it in.
- **Pages that only make sense for one server** (host updates, network, services, scheduled
  tasks, system) ask which server first, so you always know what you are looking at.
- **Apps on every TrueNAS**: Docker containers that are not catalog apps show up for remote
  servers too. Tandem reads them through that server's own shell, so there is nothing to
  install there. It needs the key's user to be root or to have passwordless sudo.
- **Script library**: with more than one Proxmox, Deploy asks which server to install on.
- **Move a virtual machine or container to another Proxmox node**: another node of the same
  cluster, or another Proxmox server altogether. Pick the storage, network and ID there; a
  running VM can move live. Between separate servers this uses a Proxmox feature it still
  calls experimental.
- **Update catalog apps**: click "Update available", or update them all at once.
- **Copy or move a dataset to another pool or another TrueNAS**: right-click a dataset, pick the
  server (the same one is fine) and where to put it. The servers send the data directly to each other with TrueNAS replication.
  A move checks that the copy arrived before it deletes the original.
- **Copy a folder to another TrueNAS**: for ordinary folders that are not datasets, from the
  Files page.
- **Health & updates**: one page with every server's pending system and app updates, which
  running machines a TrueNAS restart would pause, machines with no backup in a week, and
  datasets with no snapshot schedule or no copy elsewhere.
- **Update all TrueNAS servers in one go**: Tandem takes them one at a time. For each it checks
  the pools, saves a copy of the configuration, installs the update, restarts the server and
  waits for it to come back healthy. You choose whether dependent Proxmox machines are shut
  down first or left to pause. The server Tandem runs on goes last, and a failure stops the run.
- **No more signing in to the Proxmox shell**: type a server's root password once (when adding
  it, or when a screen needs it) and Tandem adds its own key to that server, then forgets the
  password. The script library and host shell then open straight away.
- **Shell access without the root password**: if a server refuses root passwords over SSH
  (common when Proxmox Backup Server was installed by hand or in a container), Tandem makes
  its key first and gives you one line to paste into that server's own shell. Nothing about
  how the server accepts logins changes.
- **Disk health on Proxmox hosts too**: Host & updates lists each drive in the host with its
  health report (read through Proxmox's own API), wear on SSDs, temperature and age. Disks
  that need watching or are failing are highlighted, listed under Needs attention, and can
  send a notification.
- **Scheduled tasks (cron) on Proxmox and backup server hosts**, read over Tandem's shell
  access: every job in root's crontab, `/etc/crontab` and `/etc/cron.d`. Add, change, switch
  off and delete tasks in root's crontab (a copy is kept first) or Tandem's own
  `/etc/cron.d/tandem`; files that come from packages are shown and can be run, not changed.
- **The backup server is laid out like Proxmox and TrueNAS**: Backups, Jobs, Activity,
  Scheduled tasks and Host & updates. Host & updates has the same charts, facts, updates,
  disks and services as Proxmox's, plus its datastores.
- **Disk self-tests on Proxmox and backup server hosts** when shell access is set up, with
  the full report and test history from smartctl, like on TrueNAS.
- **Live figures for machines on TrueNAS**: processor, memory, address and disk use for each
  container, read from the kernel's own accounting because the TrueNAS API does not report
  them. Needs the key's user to be root or to have passwordless sudo.
- **Update all Proxmox servers in one go**: pending packages are installed on each server in
  turn, keeping your configuration files. Restarting for a new kernel is your choice.
- **Snapshot schedules from the dataset itself**: right-click a dataset to put it on a schedule or
  change the one it has (how often, when, how long to keep).
- **Download a whole folder as one zip** from the file browser, made on the fly without using
  space on the server.
- **Download and upload in the file browser**, single files or a whole folder from your
  computer. Uploaded files and folders take the owner of the folder they land in, so they fit
  in with what is already there (uploaded folders are ordinary folders, never datasets). If a file of that name is already there,
  Tandem asks first: replace it, keep both, or skip. `FILE_TRANSFER=false` switches both off.
- **Update the images of compose stacks**: Tandem runs the stack's own compose file on the
  server to pull newer images and recreate what changed.
- **Proxmox Backup Server (optional)**: add yours and get a card on the Overview and its own
  group in the sidebar.
  - *Overview*: space used, what deduplication saves, when the datastore will be full, and how
    many backups have been verified.
  - *Backups*: every machine's backups with their verified state; verify one now, or protect
    one from being removed.
  - *Jobs*: prune, clean-up (garbage collection) and verification with plain-language schedules
    and retention; run one now, change it, or add a missing one.
  - *Activity*: what the backup server has been doing, with logs.
- **Backup servers are part of Update all**: Health & updates lists their waiting packages,
  and with shell access set up (the root password once, as for Proxmox) Tandem installs them.
- **Get single files back from a backup**: on a machine's Backups tab, open a backup that is
  stored on a Proxmox Backup Server, go through its folders and download a file, or a folder
  as a zip, without restoring the whole machine.
  It needs an API token with the roles Datastore Admin and Audit on path `/` (Audit alone works
  for looking only).
- **Restore a whole machine, even one that no longer exists**: Proxmox, Backups lists every
  machine with backups that server can read, the deleted ones included, and restores any of them
  as a new machine (on its old ID when that is free, keeping its network addresses if you
  like). The backup server's Backups page offers the same from each machine's and each backup's
  menu; with more than one Proxmox server or node, you choose where it goes.
- **Clean out backups left behind**: the backup server's Backups page lists machines that no
  longer exist on Proxmox but still have backups (pruning always keeps the last few of every
  machine, so these stay forever). Remove them one at a time, or switch on a daily clean-up
  (on the backup server's Jobs page) that removes machines gone for a chosen number of days. It runs at 8:00 PM in your time zone,
  never right when it is switched on, and switching it on first lists what it will remove. Tandem only judges datastores that one
  of your added Proxmox servers backs up to, decides nothing while any Proxmox server is not
  answering, and never removes a machine with a protected backup. These are the only backups
  Tandem ever deletes.
- **Health & updates lists what needs attention** on every server: storage that is unavailable,
  failed backups and tasks, unhealthy pools and TrueNAS warnings.
- **Download a TrueNAS configuration file** from its Host & updates page.
- **Notifications through Apprise**, built in: add an address for ntfy, Gotify, Discord,
  Telegram, email, Pushover, Home Assistant or any of the 100+ services Apprise speaks to, and
  tick what you want to hear about: a server that stops answering, a node offline or lost
  quorum, storage unavailable or nearly full, a degraded pool, new TrueNAS alerts, failed
  backups or verifications, a failing disk, finished update runs, waiting updates and new
  Tandem releases. Tandem watches in the background with no browser open, sends each problem
  once, and (if you want) once more when it clears.
- **A search bar across the top** (Ctrl+K): machines, datasets, apps, shares, backups, scheduled tasks and storage on
  every server, narrowed down as you type.
- **Honest memory figures for TrueNAS**: what apps and the system really hold, the ZFS cache
  (given back on demand) and what is free are shown as three separate parts.
- **Start or shut down several machines at once**, across servers, from the combined list.
- **Back up on a schedule, to another pool or another TrueNAS**: one form (what, where, how
  often, how long to keep versions) instead of TrueNAS's three screens. One TrueNAS with two
  pools is enough. Tandem creates the snapshot schedule and the replication task (linking the
  two servers first when there are two), and runs the first backup. Every setting of a replication task
  can be changed afterwards, from Data protection or by right-clicking the dataset it backs up.

Screenshots of these are [below](#several-servers-1).

### Proxmox clusters

Add a cluster the same way as a single server: the address of any one node, and one API
token (tokens are cluster-wide). Tandem then shows every node and every machine on them, and
refuses a second node of the same cluster so nothing is listed twice.

- **It stays reachable when a node is down.** Tandem remembers the other nodes' addresses.
  If the one you typed stops answering it carries on through another node, says so under
  Health & updates, and goes back when the usual address returns.
- **Update all** updates each node in turn, one at a time, so the rest keep the cluster going.
- **Shell access set up once covers every node**, because Proxmox shares root's keys across
  the cluster.
- **Health & updates** warns when a node is offline or the cluster has lost quorum (too few
  nodes online for Proxmox to accept changes).
- **Moving machines between nodes**: a running virtual machine can go to any storage. A
  stopped one can only go ZFS to ZFS or non-ZFS to non-ZFS, and a container cannot arrive on
  ZFS from another kind. Tandem only offers storage that works and says why.

## Themes

Tandem ships eight looks, each in light and dark, picked from the Theme button. They are full
re-skins, not just colors.

All eight are pictured under [Screenshots](#screenshots).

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
    read_only: true
    volumes:
      - ./tandem-data:/data     # remembers the servers you add
    # environment:
    #   READ_ONLY: "true"       # look, do not touch
    #   ENABLE_SHELL: "true"    # terminals and VM screens in the browser (read Security first)
```

Docker creates the `tandem-data` folder next to the compose file on first start. If you point
`/data` at a folder that already exists and belongs to another user (a TrueNAS dataset owned
by `apps`, say), set `user:` to that owner instead, for example `user: "568:568"`.

Then open `http://<docker-host-ip>:3040`. Tandem greets you with **Add a Proxmox server** and
**Add a TrueNAS server**: each walks you through creating a key on that server, tests the
connection, and saves it. There is nothing to put in the compose file.

Add as many servers of each kind as you have. The Overview shows them all side by side, the
sidebar switches between them, and the dependency view works across every pair. A Proxmox
cluster is added once, by the address of any node.

Just want to look first? Try the [live demo](https://tandem.serversatho.me), or set
`DEMO_MODE: "true"`.

A fuller example, including the Docker socket for the Apps page, is in [`compose.yaml`](compose.yaml).

### About the keys

- **Proxmox**: a token for `root@pam` with "Privilege Separation" unticked gives full control.
  A token with fewer rights works too; Tandem simply cannot do (or sometimes see) what the
  token is not allowed to. Proxmox hides backups from tokens without backup rights, and Tandem
  tells you when that is the case.
- **TrueNAS**: the address **must be https**, because TrueNAS revokes any key it sees over
  plain http. Disk health and self-tests need the key's user to be root or to have
  passwordless sudo.
- **Where they are kept**: in `tandem-data/servers.json`, readable only by its owner.
  Keys are never sent back to a browser. Protect that folder like a password file.

## Updating

Every version is a tagged [release](https://github.com/serversathome/tandem/releases) with notes on
what changed. Tandem checks for a newer release every 12 hours and tells you in the page when
there is one (turn that off with `UPDATE_CHECK=false`).

    docker compose pull && docker compose up -d

Image tags:

| Tag | What you get |
|---|---|
| `latest` | The newest build of `main`. Moves often |
| `0.39.0` | Exactly that release. Never changes |
| `0.39` | The newest `0.39.x` release |

Watchtower and similar tools work with `latest`. Pin a version tag if you would rather update
on purpose.

## Everything it does

**Proxmox**
- Virtual machines and containers: create (step-by-step wizards), start, shut down, restart,
  force stop, delete; shell into containers; the screen of a virtual machine
- Script library: the Proxmox VE Community Scripts catalog with descriptions, categories,
  most installed and newest, deployed in a terminal on the host
- Snapshots: take, roll back, delete
- Backups: list across storages, back up now, restore, notes, protection, show the stored
  settings, remove
- Hardware and resources: memory, processors, firmware, display, disk controller; disks (grow,
  move, add, detach, delete), CD/DVD drives, network cards; passed-through devices are listed
- Network tab per machine, notes in Markdown, options (start at boot, order, protection,
  container features, guest agent, tags)
- History graphs per machine: processor, memory, network, disk, and waiting time (pressure)
- Storage and its contents, backup schedules, activity log with full task output
- Host: load, pending updates with changelogs, services, restart / shut down, shell

**TrueNAS** (25.04 and newer, including 27)
- Pools: health, usage, what uses the space, drive bays; scrub, expand, export / disconnect
- Disk health (SMART) and self-tests
- Datasets: create with a preset and explicit permissions, delete, snapshot; the folders inside
  each one; how each is shared; permissions shown for both Unix permissions and access lists
- Files: browse, create datasets and folders (a new folder takes its parent's owner and permissions)
- Snapshots: list, roll back, delete. SMB and NFS shares: create, switch on/off, remove
- Data protection: snapshot schedules, replication, cloud sync, scrubs
- Apps: catalog apps and every Docker container, by stack, with usage, logs, shell and controls
- Virtual machines and containers that TrueNAS runs: see, start, stop, edit, shell
- Scheduled tasks, network settings, services, alerts (with dismiss all)
- System: live graphs, updates with release notes and update profile, recent jobs, shell

## Settings

| Variable | Meaning |
|---|---|
| `DATA_DIR` | Where the server list is kept inside the container (default `/data`). Mount a volume there |
| `DOCKER_HOST` | Where the Docker engine is. Empty = use `/var/run/docker.sock` if it is mounted. Also accepts `tcp://host:2375` (for a socket proxy) |
| `DOCKER_ENABLED` | `false` = ignore Docker even if the socket is mounted |
| `DEMO_MODE` | `true` = sample data only |
| `DEMO_RESET_MINUTES` | With demo mode: start over with fresh sample data every N minutes (for a public demo) |
| `FILE_TRANSFER` | `false` = no file download or upload in the file browser |
| `ENABLE_SHELL` | `true` = allow terminals from the browser: TrueNAS host, any Docker container, Proxmox host and containers. Off by default; see Security |
| `READ_ONLY` | `true` = every change is refused by the server, not just hidden |
| `ALLOWED_HOSTS` | Hostnames Tandem may be reached by (comma separated). Needed behind a reverse proxy |
| `COMMUNITY_SCRIPTS` | `false` = hide the script library and never contact GitHub or community-scripts.org for it |
| `SCRIPT_ICONS` | `false` = no app icons in the script library (they are fetched by the server from the selfh.st icon collection) |
| `UPDATE_CHECK` | `false` = never ask GitHub whether a newer Tandem exists (default: checks every 12 hours, sends nothing about you) |
| `PORT` | Port inside the container (default 8080) |
| `TLS_CERT`, `TLS_KEY` | Paths (inside the container) to a certificate with its full chain and its key, in PEM. Tandem then serves HTTPS instead of HTTP on the same port. Needed to install it as an app on Android and desktop; see below |

Servers, their keys and whether to check their certificates are set in the web interface under **Servers**, not here.
Notifications are set up under **Notifications** in the web interface. Their addresses are kept in `notify.json` in the data folder (readable by the container only), and never shown again in full. `APPRISE_BIN` points Tandem at a different Apprise program if you build your own image.


## Install it as an app

Tandem can be installed like an app: its own icon on the home screen or desktop, its own window, no browser bars.

- **iPhone and iPad:** open Tandem in Safari, tap Share, then **Add to Home Screen**. This works over plain HTTP too.
- **Android (Chrome) and desktop (Chrome, Edge):** the browser menu offers **Install app** (or an install icon in the address bar). Browsers only offer this when the page comes over **HTTPS**, or from `localhost`. Over plain `http://192.168.x.x` you get at most a shortcut that opens in a normal tab.

For HTTPS you need a certificate your devices already trust. A self-signed one is not enough: browsers will not run an app's background part on a page with a certificate warning. Two ways:

1. **A reverse proxy you already run** (Nginx Proxy Manager, Caddy, Traefik) with a certificate for a name such as `tandem.example.com`, pointed at Tandem. Add that name to `ALLOWED_HOSTS`. Keep it reachable only from your own network or VPN (an access list in the proxy): Tandem has no login of its own.
2. **Tandem itself**: give it the certificate and key with `TLS_CERT` and `TLS_KEY` (mount them into the container, readable by it). A Let's Encrypt certificate for a name in your own domain works even when the name points at a private address, if you get it with the DNS challenge.

The app keeps nothing on the device: every screen is read live from your servers, and when the device cannot reach Tandem it says so instead of showing an old copy.

## Security: read this

**Tandem has no login.** Anyone who can open the page can do anything the API keys can,
which with root-level keys is everything. Run it only on a network you trust, never publish
its port to the internet, and if you reach it through a reverse proxy put authentication in
front (Authelia, Authentik, Cloudflare Access, basic auth).

That includes the **Servers** page: anyone who can reach Tandem can add, change or remove
servers, though never read a saved key back.

What Tandem does do:
- The keys stay in the server process and are never sent to the browser.
- Requests for an unexpected hostname are refused (blocks DNS-rebinding), and API calls
  need a same-origin header other websites cannot send (blocks cross-site requests).
- Destructive actions ask first; the worst ones make you type the name.
- Every change is written as one JSON line to the container log (`docker logs tandem | grep audit`),
  without parameters, so secrets never land there.
- `READ_ONLY=true` is enforced in the server. Scoped keys are respected too: give Tandem a
  `PVEAuditor` token or a TrueNAS read-only admin and it simply cannot change things.

### Shells

With `ENABLE_SHELL=true` Tandem can open a terminal in the browser on the TrueNAS host (as the
user the API key belongs to), inside any running Docker container, on the Proxmox host and in
Proxmox containers, and it can show the screen of a Proxmox virtual machine. That is a root shell handed to **anyone who can open Tandem**, and
Tandem has no login. Only turn it on behind real authentication. It is always off in
read-only mode. Every shell that is opened is written to the audit log (not what is typed).

Proxmox note: Proxmox only gives an automatic root shell to a root password login. With an API
token, even root's own, the host shell starts at Proxmox's normal `login:` prompt, so you sign in
as root there. Consoles of containers and screens of virtual machines need no extra login.

### Docker containers

TrueNAS's own API only knows about catalog apps, so to show every container (Dockge,
Portainer, plain compose, `docker run`) Tandem asks the Docker engine. It can reach it two ways:

- **The server Tandem runs on**: mount `/var/run/docker.sock` (the compose file has the line
  ready). Fastest, with live usage numbers.
- **Every other TrueNAS**: through that server's own shell, using the API key you already
  gave Tandem. Nothing to install there. The key's user must be root or have passwordless
  sudo, and it is a little slower.

Either way that is root-level access to the host. Tandem limits what can be done through it:
only list, details, logs, stats, start, stop, restart and remove are exposed, plus a shell
inside a container when `ENABLE_SHELL=true`. There is no way to create a container through
Tandem, and environment variable values are never sent to the browser (names only). Container
logs are shown as they are, so treat anyone who can open Tandem as someone who can read them.

### What Tandem keeps on disk

Everything is in the data folder (`./tandem-data` in the example):

- `servers.json`: your servers' addresses and API keys, and for Proxmox servers with shell
  access, Tandem's SSH key for that server (root on it).
- `config-copies/`: a daily copy of each TrueNAS's configuration (newest 14), if you leave
  that option ticked for the server. These files contain that server's secrets. Tandem never
  serves them to a browser; collect them from the folder when you need one.
- `notify.json`: your notification addresses, which usually hold a token or password, and
  which notifications you ticked. `notify-state.json`: what has already been reported, and the
  last 40 messages sent.

Protect that folder like a password file.

### What Tandem changes on your servers

Copying, moving or backing up between two TrueNAS servers makes them trust each other over
SSH. The first time, Tandem saves a key pair named `tandem` and a connection named
`tandem-<id>` on the server that connects, authorizes that key on the other, and switches on
the SSH service there if it was off. Scheduled backups are ordinary TrueNAS snapshot and
replication tasks named "Tandem backup: ...". All of it is visible, and removable, in TrueNAS.

## How it talks to the servers

- Proxmox: the REST API (`/api2/json`) with an API token.
- TrueNAS: the JSON-RPC 2.0 websocket (`wss://host/api/current`). The old REST API is removed
  in TrueNAS 27, so Tandem never uses it. Methods retired in 27 (`service.start/stop`) are
  avoided in favour of ones present on both (`service.control`).


## Not yet

Shrinking disks, installing new apps or editing compose files,
updating the image of a container that was not started from a compose file, creating TrueNAS virtual machines,
users and groups, a full access-list editor, pool creation and disk replacement, certificates.
Use the native UI for those for now.

## Building it yourself

```bash
git clone https://github.com/serversathome/tandem && cd tandem
docker compose -f compose.dev.yaml up --build     # add DEMO_MODE=true to .env for sample data
```

`server/` is a small Node service (its only dependency is `ws`). `web/` is React + Vite with
hand-written CSS and hand-drawn SVG charts (no UI or chart library).

## Screenshots

### Features

| | |
|---|---|
| **Overview on a phone** | **How the two servers depend on each other** |
| ![Overview on a phone](docs/screenshots/feat-phone.png) | ![How the two servers depend on each other](docs/screenshots/feat-depends.png) |
| **Script library** | **Apps: catalog and Docker together** |
| ![Script library](docs/screenshots/feat-scripts.png) | ![Apps: catalog and Docker together](docs/screenshots/feat-apps.png) |
| **Datasets and folders** | **File browser** |
| ![Datasets and folders](docs/screenshots/feat-datasets.png) | ![File browser](docs/screenshots/feat-files.png) |
| **Disk health** | **New dataset with permissions** |
| ![Disk health](docs/screenshots/feat-smart.png) | ![New dataset with permissions](docs/screenshots/feat-newdataset.png) |
| **New virtual machine wizard** | **A container page** |
| ![New virtual machine wizard](docs/screenshots/feat-vmwizard.png) | ![A container page](docs/screenshots/feat-guest.png) |
| **Back up a dataset on a schedule** | **Every setting of a replication task** |
| ![Backup wizard](docs/screenshots/feat-backup.png) | ![Replication editor](docs/screenshots/feat-replication.png) |
| **Backup server: can the backups be trusted** | **Every machine's backups, checked or not** |
| ![Backup server overview](docs/screenshots/feat-pbs.png) | ![Backups on the backup server](docs/screenshots/feat-pbs-backups.png) |
| **Backup server housekeeping jobs in plain words** | **Machines on TrueNAS with live figures** |
| ![Backup server jobs](docs/screenshots/feat-pbs-jobs.png) | ![TrueNAS machines](docs/screenshots/feat-machines.png) |
| **Search everything from the top bar** | **Move a machine to another node or server** |
| ![Search bar](docs/screenshots/feat-search.png) | ![Move a machine](docs/screenshots/feat-move.png) |
| **Notifications through Apprise** | |
| ![Notifications](docs/screenshots/feat-notify.png) | |

### Several servers

| | |
|---|---|
| **Every server on the Overview** | **Every VM and container, one list** |
| ![Overview with four servers](docs/screenshots/multi-overview.png) | ![All virtual machines and containers](docs/screenshots/multi-guests.png) |
| **Every pool and disk** | **Each server's shares on one page** |
| ![All pools and disks](docs/screenshots/multi-pools.png) | ![Shares on every TrueNAS](docs/screenshots/multi-shares.png) |
| **The Servers page** | **Health & updates: update everything from one list** |
| ![Servers](docs/screenshots/multi-servers.png) | ![Health and updates](docs/screenshots/multi-health.png) |

### Themes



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

## Credits

- [Proxmox VE Community Scripts](https://community-scripts.org) for the script library's
  catalog. Tandem only lists and launches their scripts; it is not affiliated with the project.
- [selfh.st icons](https://selfh.st/icons/) for app icons, [Lucide](https://lucide.dev) for
  two interface icons, [noVNC](https://novnc.com) for the virtual machine screen and
  [xterm.js](https://xtermjs.org) for terminals.

## License

[MIT](LICENSE).

## Trademarks

Proxmox and TrueNAS, and their logos, are trademarks of Proxmox Server Solutions GmbH and
iXsystems, Inc. Tandem is an independent project, not affiliated with or endorsed by either.
The logos appear only to show which product a section of the interface controls.
