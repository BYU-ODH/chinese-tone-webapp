#!/bin/bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$script_dir/common.sh"

reload_systemd=1

while [ "$#" -gt 0 ]; do
    case "$1" in
        --no-reload)
            reload_systemd=0
            ;;
        *)
            die "unknown option: $1"
            ;;
    esac
    shift
done

require_non_root_user
load_deploy_env
require_deploy_user_context

root="$(app_root)"
dest_dir="$(quadlet_dir)"

if [ ! -f "$root/config/secret_settings.py" ]; then
    die "missing $root/config/secret_settings.py; copy config/secret_settings_template.py first"
fi

# Enforce restrictive perms on sensitive files so they are never world-readable.
chmod 600 "$root/.env" "$root/config/secret_settings.py"

mkdir -p \
    "$root/data" \
    "$root/media/reference" \
    "$root/media/attempts" \
    "$root/staticfiles" \
    "$root/var" \
    "$dest_dir"

# Learners' recordings: research data, never served and readable only by the
# deploy user. Apache publishes media/reference/ alone (apache-vhost-example.conf).
chmod 700 "$root/data" "$root/media/attempts"

render_template "$root/deploy/quadlet.container.in" "$dest_dir/$APP_NAME.container"

if [ "$reload_systemd" -eq 1 ]; then
    systemctl --user daemon-reload
fi

printf 'Installed %s\n' "$dest_dir/$APP_NAME.container"
