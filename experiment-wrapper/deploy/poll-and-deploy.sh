#!/bin/bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$script_dir/common.sh"

require_non_root_user
load_deploy_env
require_deploy_user_context

repo_root="$(repo_root)"
cd "$repo_root"

branch="$BRANCH"
if [ -z "$branch" ]; then
    branch="$(git branch --show-current)"
    if [ -z "$branch" ]; then
        printf 'poll-and-deploy: BRANCH not set in .env and HEAD is detached; nothing to track\n' >&2
        exit 1
    fi
fi

git fetch --quiet origin "$branch"

# rev-parse gives the full commit hash for HEAD and origin/branch, so this checks if
# the currently checked-out commit is the same as the latest commit on origin/branch.
if [ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/$branch")" ]; then
    git reset --hard "origin/$branch"
fi

# Rebuild only when experiment-wrapper/ or docs/ differ from what deploy.sh last
# attempted. Most commits to this repo are research scripts and notes, which the
# container never sees. A failed deploy is not retried until the next commit that
# changes those paths; run deploy.sh by hand to retry sooner.
if [ "$(app_tree)" = "$(cat "$(deployed_tree_file)" 2>/dev/null)" ]; then
    exit 0
fi

exec "$script_dir/deploy.sh"
