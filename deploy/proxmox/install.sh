#!/usr/bin/env bash
# Werdens Stamboom als Debian LXC op Proxmox VE, rechtstreeks vanaf GitHub.
# Op de Proxmox-host als root:
#   bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/install.sh)
# Alleen ophalen en controleren, niets aanmaken:
#   FETCH_ONLY=1 bash <(curl -fsSL …/install.sh)
set -euo pipefail
REPO="${REPO:-Theberas04/werdens-stamboom}"
BRANCH="${BRANCH:-main}"
RAW_BASE="${RAW_BASE:-https://raw.githubusercontent.com/${REPO}/${BRANCH}}"
TARGET_DIR="${TARGET_DIR:-/root/werdens-stamboom-proxmox}"
FETCH_ONLY="${FETCH_ONLY:-0}"
FILES=(
  "deploy/proxmox/create-stamboom-lxc.sh"
  "deploy/proxmox/provision-stamboom.sh"
  "deploy/proxmox/update-from-github.sh"
  "deploy/proxmox/README.md"
  "deploy/installeer.sh"
  "deploy/reset-wachtwoord.sh"
  "server.js"
  "package.json"
  "lib/pdf.js"
  "lib/drukwerk.js"
  "lib/onderzoek.js"
  "lib/update.js"
  "scripts/seed-demo.js"
  "public/index.html"
  "public/inloggen.html"
  "public/favicon.svg"
  "public/manifest.webmanifest"
  "public/sw.js"
  "public/icon-192.png"
  "public/icon-512.png"
  "public/icon-512-maskable.png"
  "public/apple-touch-icon.png"
  "public/assets/werdens-media-logo.png"
)
log(){ printf '\033[1;36m==>\033[0m %s\n' "$*"; }
# Vangt een vergeten bestand in FILES: server.js zegt zelf welke modules het nodig heeft.
controleer_modules() {
  local map="$1" m
  [ -s "$map/server.js" ] || return 0
  for m in $(grep -oE "require\('\./lib/[a-z]+\.js'\)" "$map/server.js" | sed "s#require('./##; s#')##" | sort -u); do
    [ -s "$map/$m" ] || die "server.js vraagt om $m, maar dat bestand is niet opgehaald; zet het in FILES."
  done
}
die(){ printf '\033[1;31m[fout]\033[0m %s\n' "$*" >&2; exit 1; }

if [ "$FETCH_ONLY" != 1 ]; then
  [ "$(id -u)" -eq 0 ] || die "Draai dit als root op de Proxmox-host."
  command -v pct >/dev/null 2>&1 || die "pct niet gevonden: dit is geen Proxmox VE-host."
  [ -e /etc/pve ] || die "/etc/pve ontbreekt: dit is geen Proxmox VE-host."
fi
command -v curl >/dev/null 2>&1 || die "curl ontbreekt; installeer curl en probeer opnieuw."
mkdir -p "$TARGET_DIR"
log "Bestanden ophalen uit GitHub ($REPO, $BRANCH)…"
for f in "${FILES[@]}"; do
  out="$TARGET_DIR/$f"
  mkdir -p "$(dirname "$out")"
  # Cache-buster: ook kort na een push levert GitHub zo de nieuwste versie.
  curl -fsSL --retry 3 --max-time 60 "$RAW_BASE/$f?cb=$(date +%s)" -o "$out" \
    || die "Download mislukt: $f. Is de repository openbaar?"
  [ -s "$out" ] || die "Leeg bestand ontvangen: $f"
done
grep -q "Werdens Stamboom" "$TARGET_DIR/public/index.html" || die "index.html lijkt geen Werdens Stamboom-app."
grep -q '"display"' "$TARGET_DIR/public/manifest.webmanifest" || die "manifest.webmanifest is geen geldig webapp-manifest."
grep -q 'pct create' "$TARGET_DIR/deploy/proxmox/create-stamboom-lxc.sh" || die "LXC-script lijkt onvolledig."
grep -q 'Werdens Stamboom' "$TARGET_DIR/deploy/installeer.sh" || die "Installatiescript lijkt onvolledig."
controleer_modules "$TARGET_DIR"
for f in "$TARGET_DIR"/deploy/proxmox/*.sh "$TARGET_DIR/deploy/installeer.sh"; do
  bash -n "$f" || die "Syntaxfout in $f"
done
node -e '1' >/dev/null 2>&1 || true
chmod +x "$TARGET_DIR"/deploy/proxmox/*.sh "$TARGET_DIR/deploy/installeer.sh"
if [ "$FETCH_ONLY" = 1 ]; then
  log "FETCH_ONLY=1: de bestanden staan in $TARGET_DIR; er is niets geïnstalleerd."
  ls -R "$TARGET_DIR" | head -40
  exit 0
fi
cd "$TARGET_DIR/deploy/proxmox"
exec ./create-stamboom-lxc.sh