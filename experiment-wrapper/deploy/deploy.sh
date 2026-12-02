#!/bin/bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$script_dir/common.sh"

require_non_root_user
load_deploy_env
require_deploy_user_context

app_root="$(app_root)"
repo_root="$(repo_root)"
cd "$repo_root"

echo "Deploying $(git rev-parse --short HEAD) at $(date)"

# Recorded before building, so poll-and-deploy.sh doesn't rebuild a broken
# commit every minute.
mkdir -p "$app_root/var"
app_tree >"$(deployed_tree_file)"

bash "$script_dir/install_quadlet.sh"
# The build context is the repo root (the image needs docs/ as well as the app);
# the allowlist in .containerignore keeps research data out of it.
podman build \
    -t "$(build_image_tag)" \
    -f "$app_root/Dockerfile" \
    --ignorefile "$app_root/.containerignore" \
    "$repo_root"
systemctl --user restart "$(container_service_name)"

podman image prune -f

echo "Deploy complete"
