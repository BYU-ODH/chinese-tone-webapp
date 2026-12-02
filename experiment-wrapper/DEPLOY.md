# Deployment

Each server runs a single instance of the experiment app behind an Apache
reverse proxy. The application runs as a dedicated Unix user in a Podman
container, with data and static files bind-mounted from the host.

Deploys are pull-based: a per-user systemd timer polls the configured
branch every minute, and when origin advances, the deploy user fetches and
hard-resets the checkout. If the commit changed `experiment-wrapper/` or
`docs/`, it then rebuilds.

The Django project lives in `experiment-wrapper/`, but the whole repository
is checked out on the server. `settings.py` serves the tone engine from
`../docs`, so the image is built from the repo root. Paths below are relative
to `experiment-wrapper/` unless they start with `docs/`.

## Architecture

```txt
Apache (443, TLS) ──→ 127.0.0.1:HOST_PORT → <app>.service (user <deploy-user>)

<deploy-user>-deploy.timer → <deploy-user>-deploy.service → poll-and-deploy.sh → deploy.sh
```

Apache serves `/static/` and `/media/reference/` directly from the host
filesystem. All other requests are proxied to the Podman container, except
the rest of `/media/`, which Apache refuses. See
`deploy/apache-vhost-example.conf` for an example configuration.

## Deployment files

| File | Purpose |
|---|---|
| `Dockerfile` | Builds the app image for Podman (Python 3.13, uv, gunicorn, Node for `import_phrases`) from the repo root |
| `.containerignore` | Build-context allowlist used by `podman build --ignorefile`: only `docs/` and `experiment-wrapper/` enter the image |
| `.env_template` | Template for the `.env` file used by deploy scripts to configure the Unix user, port, branch, and Gunicorn tuning |
| `config/secret_settings_template.py` | Template for the per-deployment Django settings (`DEBUG`, `SECRET_KEY`, hosts, proxy) |
| `deploy/quadlet.container.in` | Template for the Quadlet container unit |
| `deploy/deploy.service.in` | Template for the user-level `oneshot` service that runs `poll-and-deploy.sh` |
| `deploy/deploy.timer.in` | Template for the user-level timer that fires the deploy service every minute |
| `deploy/common.sh` | Shared helpers for loading `.env`, validating values, and locating the checkout, Quadlet and user-systemd paths |
| `deploy/install_quadlet.sh` | Renders and installs the Quadlet container unit (run on each deploy) |
| `deploy/install_deploy_timer.sh` | Renders and installs the deploy service+timer into `~/.config/systemd/user/` (run once at initial setup) |
| `deploy/manage.sh` | Runs Django management commands inside the running container |
| `deploy/entrypoint.sh` | Container entrypoint: runs migrate, collectstatic, starts gunicorn |
| `deploy/poll-and-deploy.sh` | Fetches `origin/$BRANCH`, hard-resets if it advanced, and execs `deploy.sh` if the app's files changed |
| `deploy/deploy.sh` | Refreshes the Quadlet, rebuilds the image, and restarts the container service |
| `deploy/apache-vhost-example.conf` | Example Apache reverse proxy config |

## Initial server setup

### 1. Host prerequisites

Install Podman and create a dedicated Unix user for the application:

```bash
sudo useradd \
  --create-home \
  --home-dir /home/tonetiger-dev \
  --shell /bin/bash \
  tonetiger-dev

sudo loginctl enable-linger tonetiger-dev
```

The deploy user's home directory lives under `/home/` so that Podman's
rootless storage and the systemd user runtime sit on the user partition
in a conventional location. The application checkout lives separately
under `/srv/`, owned by the same user.

`enable-linger` keeps `systemd --user` running after the SSH session
ends. The deploy timer runs entirely inside the user manager, so it needs
this.

`deploy.sh` builds with `podman build --ignorefile`, so the host needs
Podman 4.0 or later.

### 2. Clone the repo

Create `/srv/<deploy-user>/` (owned by the deploy user) and clone the
repository into `/srv/<deploy-user>/<repo-name>`:

```bash
sudo install -d -o tonetiger-dev -g tonetiger-dev /srv/tonetiger-dev
sudo -iu tonetiger-dev
git clone https://github.com/BYU-ODH/chinese-tone-webapp.git /srv/tonetiger-dev/chinese-tone-webapp
cd /srv/tonetiger-dev/chinese-tone-webapp/experiment-wrapper
git checkout main
```

The remaining steps run from `experiment-wrapper/`.

### 3. Create `.env`

```bash
cp .env_template .env
chmod 600 .env
```

`chmod 600` ensures the file (which can hold tuning values referenced by
other services) is readable only by the deploy user.

Edit `.env` and set at least:

- `DEPLOY_USER=tonetiger-dev`
- `APP_NAME=tonetiger-dev`
- `HOST_PORT=8011`. Pick a port nothing else on the host uses; other apps'
  instances may already hold 8001 and up.
- `BRANCH=main` to pin (typical for prod/staging), or leave blank to track whatever branch is currently checked out (typical for dev: `git checkout other-branch` and the next poll redeploys)
- `WORKERS=2`
- `THREADS=2`

The deployment scripts enforce `DEPLOY_USER` at runtime. If someone runs
`deploy.sh`, `install_quadlet.sh`, `install_deploy_timer.sh`, or
`manage.sh` from the wrong Unix user, the script exits instead of
touching the wrong instance.

`APP_NAME` becomes all of the following:

- The container systemd user service name: `tonetiger-dev.service`
- The deploy timer/service: `tonetiger-dev-deploy.timer` / `tonetiger-dev-deploy.service`
- The Podman container name: `tonetiger-dev`
- The local image tag: `localhost/tonetiger-dev:latest`

`BRANCH` controls what the deploy timer tracks:

- **Set** (e.g. `BRANCH=main`): the timer pins this deployment to that
  branch. Switching the checkout to another branch locally will not
  redirect the timer; the next poll will reset back to `origin/$BRANCH`.
- **Blank/unset**: the timer follows whatever branch is currently
  checked out. Run `git checkout other-branch` and the next poll will
  fetch `origin/other-branch` and deploy it. Useful on dev boxes.

### 4. Create `secret_settings.py`

```bash
cp config/secret_settings_template.py config/secret_settings.py
chmod 600 config/secret_settings.py
```

`chmod 600` ensures secrets (`SECRET_KEY`) are readable only by the deploy
user. They are never world-readable on the host, even though the file is
also bind-mounted read-only into the container.

`settings.py` imports `secret_settings.py` last, so its values override the
development defaults. Local development doesn't need the file. Edit it and
set at least:

- `DEBUG = False`
- `SECRET_KEY = "<unique random value>"`. Generate one with
  `python3 -c "import secrets; print(secrets.token_urlsafe(50))"`.
  Django refuses to start with the template's empty value.
- `ALLOWED_HOSTS = ["example.com"]` (use your actual domain)
- `SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")` tells
  Django that requests are HTTPS when Apache forwards them over plain
  HTTP to gunicorn. Apache must set `X-Forwarded-Proto: https` (see the
  example vhost) and must strip any incoming copy of that header from
  client requests so it can't be spoofed.
- `CSRF_TRUSTED_ORIGINS = ["https://example.com"]` lists the origins
  Django will accept CSRF tokens from. Behind a TLS proxy it is required:
  Django sees the request scheme as `http` until `SECURE_PROXY_SSL_HEADER`
  is honored, and CSRF checks compare against the public origin.
- `SESSION_COOKIE_SECURE` and `CSRF_COOKIE_SECURE` are `True` in the
  template. Leave them on.

### 5. Protect the SQLite database and recordings

The SQLite database lives at `data/db.sqlite3` (with `-wal` / `-shm`
sidecars; `settings.py` turns on WAL so gunicorn's workers don't block each
other). Learners' recordings are uploaded to `media/attempts/`. Both are
research data. Once they exist, lock them down:

```bash
chmod 600 data/db.sqlite3 data/db.sqlite3-wal data/db.sqlite3-shm 2>/dev/null || true
chmod 700 data media/attempts 2>/dev/null || true
```

`install_quadlet.sh` and the container entrypoint also enforce these
permissions on every deploy and start.

### 6. Install the container Quadlet and start the service

```bash
bash deploy/install_quadlet.sh
bash deploy/deploy.sh
```

`install_quadlet.sh` creates or updates:

- `~/.config/containers/systemd/tonetiger-dev.container`

The first `deploy.sh` builds the image and starts `tonetiger-dev.service`. The
service can't start before an image exists, because the Quadlet sets
`Pull=never`. The deploy script builds the image directly with `podman
build` (`.build` Quadlet units require Podman 5.0+; we target older hosts).

### 7. Install the deploy timer

```bash
bash deploy/install_deploy_timer.sh
```

This renders and installs:

- `~/.config/systemd/user/tonetiger-dev-deploy.service`, a oneshot service
  that runs `deploy/poll-and-deploy.sh`.
- `~/.config/systemd/user/tonetiger-dev-deploy.timer`, which fires the
  service 30s after boot and every 60s thereafter.

The installer also runs `systemctl --user daemon-reload` and
`systemctl --user enable --now <app>-deploy.timer`, so the timer is
active immediately and persists across reboots (because of `linger`).

### 8. Create accounts and content

Only do this once when initially setting up the instance. The SQLite database
lives on the host bind mount and persists across deploys.

```bash
bash deploy/manage.sh createsuperuser
bash deploy/manage.sh import_phrases   # optional: docs/multi-syllable/phrases.js
```

`seed_demo` also works (`bash deploy/manage.sh seed_demo`), but it creates
a **superuser `teacher` and a student `student`, both with the published
password `tonetiger`**. Never run it on a publicly reachable instance. If you
do, change both passwords right away (`bash deploy/manage.sh changepassword
teacher`).

Native reference recordings that items link to (`Item.reference_audio`)
are uploaded through `/admin/` into `media/reference/`.

## How deploys happen

**All deployments come from a git branch on `origin`.** The deploy
process hard-resets the checkout to `origin/<branch>` on every run, so
any uncommitted edits to tracked files and any local-only commits are
destroyed. Untracked files and files in `.gitignore` (including
database, recordings, secrets, env, etc.) persist. To ship a change, push
it to the branch this deployment tracks. Never edit tracked files
directly on the server.

Once the timer is installed, deploys are automatic:

1. Every minute, `<app>-deploy.timer` triggers `<app>-deploy.service`.
2. That service runs `deploy/poll-and-deploy.sh` as the deploy user
   inside the user systemd manager. There is no namespace hardening, and
   it has full access to `~/.config/`, `/run/user/$UID`, and the rootless
   Podman storage.
3. `poll-and-deploy.sh` resolves the target branch: `$BRANCH` from
   `.env` if set, otherwise the currently checked-out branch (errors if
   `BRANCH` is unset and HEAD is detached). It then runs
   `git fetch --quiet origin <branch>`, and if `HEAD` is behind
   `origin/<branch>`, runs `git reset --hard origin/<branch>`.
4. It then compares the git trees of `experiment-wrapper/` and `docs/` at
   `HEAD` with those recorded in `var/deployed-tree` by the last deploy. If
   they match, it exits without doing anything. Most commits to this
   repository are research scripts and notes that never reach the
   container, so they update the checkout without a rebuild or restart.
5. Otherwise it execs `deploy/deploy.sh`.
6. `deploy.sh` records the new trees in `var/deployed-tree`, then runs
   `install_quadlet.sh`, `podman build` (context: the repo root), `systemctl
   --user restart <app>.service`, and `podman image prune -f`.

`deploy.sh` records the trees before it builds, so a commit that fails to
build is not retried every minute. The next commit that changes the app
triggers a fresh attempt. Fix the problem and push, or rerun
`bash deploy/deploy.sh` by hand.

To push a new release: merge to the configured `BRANCH` on GitHub. The
next timer tick picks it up.

### Watching deploys

```bash
sudo -iu tonetiger-dev
systemctl --user status tonetiger-dev-deploy.timer
journalctl --user -u tonetiger-dev-deploy.service -f
```

### Forcing a deploy now

To poll now instead of waiting for the next tick:

```bash
sudo -iu tonetiger-dev
systemctl --user start tonetiger-dev-deploy.service
```

That still deploys only if the app's files changed. To rebuild and
restart regardless (for example after a failed build, or to pick up a
changed `.env`):

```bash
sudo -iu tonetiger-dev
cd /srv/tonetiger-dev/chinese-tone-webapp/experiment-wrapper
bash deploy/deploy.sh
```

### Switching branches on a dev deployment

If `BRANCH` is left blank in `.env`, the timer follows the currently
checked-out branch. To redirect the deployment to a different branch:

```bash
sudo -iu tonetiger-dev
cd /srv/tonetiger-dev/chinese-tone-webapp
git fetch origin
git checkout other-branch
# next timer tick (≤60s) will fetch origin/other-branch and deploy it,
# or force it now:
systemctl --user start tonetiger-dev-deploy.service
```

### Hotfixing a pinned deployment

When `BRANCH` is pinned (e.g. `BRANCH=main` on prod), `git checkout`
won't redirect the timer, because the next tick resets back to
`origin/main`. To ship a hotfix without merging it into the tracked branch
yet, push a hotfix branch to `origin` and temporarily repoint `BRANCH` in
`.env`. `.env` is re-read on every poll, so no service restart is needed.

```bash
# 1. On your laptop: push the hotfix branch to origin.
git push origin hotfix-urgent-thing

# 2. On the server: point the timer at the hotfix branch.
sudo -iu tonetiger-dev
cd /srv/tonetiger-dev/chinese-tone-webapp/experiment-wrapper
sed -i 's/^BRANCH=.*/BRANCH=hotfix-urgent-thing/' .env
systemctl --user start tonetiger-dev-deploy.service  # deploy now
```

Once the fix has been merged back into the normal release branch and
that branch contains everything the hotfix had, restore the original
`BRANCH` value so the deployment goes back to tracking the release
branch:

```bash
sudo -iu tonetiger-dev
cd /srv/tonetiger-dev/chinese-tone-webapp/experiment-wrapper
sed -i 's/^BRANCH=.*/BRANCH=main/' .env
systemctl --user start tonetiger-dev-deploy.service
```

Don't leave a deployment pointed at a hotfix branch. Future merges to
`main` won't deploy until you switch it back.

## Viewing logs and status

```bash
sudo -iu tonetiger-dev
systemctl --user status tonetiger-dev.service
journalctl --user -u tonetiger-dev.service -f
```

## Running management commands

```bash
sudo -iu tonetiger-dev
cd /srv/tonetiger-dev/chinese-tone-webapp/experiment-wrapper
bash deploy/manage.sh showmigrations  # list migration status (applied vs pending)
bash deploy/manage.sh shell           # open an interactive Django shell in the container
```

## Key configuration notes

- **Dedicated Unix user**: The application runs under a dedicated Unix user (e.g. `tonetiger-dev`) with its home directory at `/home/<user>/` and its checkout at `/srv/<user>/<repo-name>/`. The scripts enforce this with `DEPLOY_USER` and a checkout ownership check.
- **Pull-based deploys**: The deploy timer runs entirely inside the deploy user's own `systemd --user` instance, so there is no external runner with a hardened mount namespace fighting Podman, Quadlet, or rootless container storage. `loginctl enable-linger <user>` is required for the timer to fire when no one is logged in.
- **Build context is the repo root**: The image needs `docs/` (the tone engine) as well as `experiment-wrapper/`. The repo root also holds large, untracked research data (`tone_perfect/`, `ToneAudio_*/`, audio zips, TTS output) that must never enter an image. `.containerignore` therefore ignores everything and allows only `docs/` and `experiment-wrapper/` back in. `deploy.sh` passes it with `--ignorefile` because it isn't at the context root.
- **Restrictive file permissions**: `.env`, `config/secret_settings.py`, and the SQLite database files are kept at `chmod 600`, and `data/` and `media/attempts/` at `chmod 700`. Secrets, the database and learners' recordings are readable only by the deploy user. `install_quadlet.sh` and the entrypoint reapply these on every deploy and start.
- **Rootless services**: The deployment scripts refuse to run as `root`. All Quadlets install into `~/.config/containers/systemd/` and the deploy timer into `~/.config/systemd/user/` for the application user.
- **SQLite database**: Stored in `data/db.sqlite3` with WAL/SHM files alongside it. The container finds it through `EXPERIMENT_DB_DIR`, set in the Quadlet; without it (local development) the database stays at `experiment-wrapper/db.sqlite3`. The `data/` bind mount preserves all of them across rebuilds.
- **Static files**: `manage.py collectstatic` writes static assets (with a hash added to filenames) and `staticfiles.json` to `STATIC_ROOT` (`staticfiles/`) on the host. That includes the tone engine from `docs/`. Apache serves this directory directly at `/static/`. Templates must use Django's `{% static %}` tag so deployed pages reference the hashed filenames. This is a deployment-only step: `settings.py` selects the hashed `ManifestStaticFilesStorage` only when `DEBUG` is False, so development and tests serve the source files directly and never need to run `collectstatic`.
- **Engine modules and caching**: Only the entry module (`multi-syllable/tone-phrase-trainer.js`, named in `base.html`) is loaded by its hashed name. It imports the rest of the engine by unhashed relative paths (`../single-word/audio.js`), which `collectstatic` also writes. The example vhost therefore sends `Cache-Control: no-cache` for `/static/`, so browsers revalidate after a deploy. Only files whose names carry the 12-digit content hash are cached long-term.
- **Media files**: `media/reference/` holds native reference recordings that items play to learners. Apache serves it at `/media/reference/`. `media/attempts/` holds every learner's recorded attempt. It is research data, never served by Apache or Django, and the example vhost denies the rest of `/media/` outright.
- **Apache file access**: Apache must be able to traverse the checkout path and read `staticfiles/` and `media/reference/`. Set ownership, group membership, or ACLs accordingly. Don't grant Apache access to `data/` or `media/attempts/`.
- **HTTPS**: Browsers only allow microphone access on secure origins, so the app is unusable over plain HTTP. Terminate TLS at Apache.
- **External CDN**: The engine loads Praat and RNNoise WASM from `cdn.jsdelivr.net` at runtime, so learners' browsers need to reach it. The server itself does not.
- **Gunicorn**: Runs with `--preload`. Set `WORKERS` and `THREADS` in `.env`; tune `WORKERS` based on available CPU cores, and only increase `THREADS` if requests spend significant time waiting on the DB or other I/O.
- **SELinux hosts**: The container Quadlet sets `SecurityLabelDisable=true` so the app and Apache can share the same host directories without relabeling them for container-only access.
