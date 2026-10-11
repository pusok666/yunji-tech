#!/usr/bin/env bash
# Run externally too; a same-host probe cannot detect loss of this host.
set -euo pipefail
: "${YUNJI_HEALTH_URL:?Set exact HTTPS /api/health URL}"
[[ "$YUNJI_HEALTH_URL" == https://*/api/health ]] || exit 2
curl --fail --silent --show-error --max-time 15 "$YUNJI_HEALTH_URL"
threshold="${DISK_WARN_PERCENT:-75}"
[[ "$threshold" =~ ^[0-9]+$ ]] && (( threshold >= 1 && threshold <= 99 )) || exit 2
usage="$(df -P "${DISK_PATH:-.}" | awk 'NR==2 {gsub(/%/,"",$5); print $5}')"
[[ "$usage" =~ ^[0-9]+$ ]] || exit 2
printf 'Disk use: %s%% (warning %s%%)\n' "$usage" "$threshold"
if (( usage >= threshold )); then echo 'DISK_THRESHOLD_REACHED' >&2; exit 1; fi
# Exit code is suitable for a scheduler. Notification transport is not configured.
