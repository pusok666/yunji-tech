#!/usr/bin/env bash
# Run externally too; a same-host probe cannot detect loss of this host.
set -euo pipefail
: "${YUNJI_HEALTH_URL:?Set exact HTTPS /api/health URL}"
[[ "$YUNJI_HEALTH_URL" == https://*/api/health ]] || exit 2
curl --fail --silent --show-error --max-time 15 "$YUNJI_HEALTH_URL"
df -P
# Exit code is suitable for a scheduler. Notification transport is not configured.
