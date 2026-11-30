#!/usr/bin/env bash
# Richt Werdens Stamboom in binnen een bestaande LXC (of Debian-machine).
# Wordt aangeroepen door create-stamboom-lxc.sh met het container-id.
set -euo pipefail
CTID="${1:-${CTID:-}}"
GEBRUIKER="${GEBRUIKER:-werdens}"
MAP="${MAP:-/opt/werdens-stamboom}"
DEMO="${DEMO:-1}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

log(){ printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die(){ printf '\033[1;31m[fout]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Draai dit als root."

# Bestanden klaarzetten: in de container als er een id is, anders lokaal.
if [ -n "$CTID" ]; then
  command -v pct >/dev/null || die "pct niet gevonden."
  log "Bestanden naar container $CTID kopiëren…"
  TAR="$(mktemp /tmp/stamboom-XXXXXX.tar.gz)"
  # Alles wat installeer.sh nodig heeft. `lib/` en `deploy/` horen erbij: zonder
  # lib/ stopt de kopieerstap met "cannot stat lib".
  tar -czf "$TAR" -C "$APP_DIR" server.js package.json public scripts lib deploy
  pct push "$CTID" "$TAR" /root/stamboom.tar.gz || die "Kopiëren mislukte."
  rm -f "$TAR"
  pct exec "$CTID" -- bash -c "mkdir -p /root/stamboom-bron && tar -xzf /root/stamboom.tar.gz -C /root/stamboom-bron"
  log "Inrichten in de container…"
  pct exec "$CTID" -- bash -c "cd /root/stamboom-bron && BRON=/root/stamboom-bron MAP=$MAP GEBRUIKER=$GEBRUIKER DEMO=$DEMO bash deploy/installeer.sh"
  exit $?
fi

[ -f "$APP_DIR/server.js" ] || die "Draai dit vanuit de repository (server.js ontbreekt)."
BRON="$APP_DIR" MAP="$MAP" GEBRUIKER="$GEBRUIKER" DEMO="$DEMO" bash "$APP_DIR/deploy/installeer.sh"