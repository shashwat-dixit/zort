#!/usr/bin/env bash
# Deploy a zort image on the host (zort-hosted-pilot-approach.md D5). Installed as ~/zort/deploy.sh.
# The zort-deploy SSH key runs only this script (authorized_keys: command="...",restrict), so the
# argument arrives in SSH_ORIGINAL_COMMAND. By hand: deploy.sh <40-char sha> | deploy.sh rollback
set -euo pipefail
cd "$(dirname "$0")"
REPO=shashwat-dixit/zort
input="${SSH_ORIGINAL_COMMAND:-${1:-}}"
current=$(cat .current 2>/dev/null || true)
previous=$(cat .previous 2>/dev/null || true)

if [ "$input" = rollback ]; then
  # Swap: a second rollback goes forward again.
  [ -n "$previous" ] || { echo "No previous tag to roll back to." >&2; exit 1; }
  tag=$previous
  next_previous=$current
elif [[ "$input" =~ ^[0-9a-f]{40}$ ]]; then
  tag=$input
  next_previous=$previous
  if [ -n "$current" ] && [ "$current" != "$tag" ]; then next_previous=$current; fi
else
  echo "Usage: deploy.sh <40-character commit sha> | rollback" >&2
  exit 2
fi

docker network inspect portfolio_default >/dev/null 2>&1 \
  || { echo "The network portfolio_default is missing. Is the portfolio running?" >&2; exit 1; }

curl -fsSL "https://raw.githubusercontent.com/$REPO/$tag/deploy/compose.yml" -o compose.yml.new
mv compose.yml.new compose.yml
export ZORT_TAG=$tag
docker compose -f compose.yml pull --quiet
docker compose -f compose.yml up -d
echo "$tag" > .current
printf '%s\n' "$next_previous" > .previous

# Keep the current and previous images only. The disk is small.
docker image ls "ghcr.io/$REPO" --format '{{.Tag}}' \
  | grep -vxF -e "$tag" -e "${next_previous:-none}" \
  | xargs -r -I{} docker image rm "ghcr.io/$REPO:{}" >/dev/null 2>&1 || true
echo "Deployed $tag (previous: ${next_previous:-none})"
