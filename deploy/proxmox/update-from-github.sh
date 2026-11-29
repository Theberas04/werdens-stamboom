#!/usr/bin/env bash
# Een bestaande Werdens Stamboom-container bijwerken vanaf GitHub.
# Op de Proxmox-host:  ./update-from-github.sh <ctid>
# In de container:     bash update-from-github.sh
set -euo pipefail
CTID="${1:-${CTID:-}}"
REPO="${REPO:-Theberas04/werdens-stamboom}"
BRANCH="${BRANCH:-main}"
MAP="${MAP:-/opt/werdens-stamboom}"
DIENST="${DIENST:-werdens-stamboom}"

log(){ printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die(){ printf '\033[1;31m[fout]\033[0m %s\n' "$*" >&2; exit 1; }

bijwerken() {
  local tmp
  tmp="$(mktemp -d /tmp/stamboom-update-XXXXXX)"
  log "Nieuwste versie ophalen…"
  # sha uit de Atom-feed: geen API-limiet en geen CDN-cache
  local sha
  sha="$(curl -fsSL "https://github.com/${REPO}/commits/${BRANCH}.atom" \
    | grep -oE '[0-9a-f]{40}' | head -1 || true)"
  if [ -n "$sha" ]; then
    curl -fsSL "https://codeload.github.com/${REPO}/tar.gz/${sha}" -o "$tmp/bron.tar.gz" \
      || die "Downloaden mislukte."
  else
    curl -fsSL "https://codeload.github.com/${REPO}/tar.gz/refs/heads/${BRANCH}" -o "$tmp/bron.tar.gz" \
      || die "Downloaden mislukte."
  fi
  tar -xzf "$tmp/bron.tar.gz" -C "$tmp"
  local map
  map="$(find "$tmp" -maxdepth 1 -type d -name 'werdens-stamboom-*' | head -1)"
  [ -n "$map" ] || die "Onverwachte inhoud van de tarball."
  node --check "$map/server.js" || die "De nieuwe server.js heeft een syntaxfout; niets vervangen."
  mkdir -p "$MAP/data/media"
  cp -a "$map/server.js" "$map/package.json" "$MAP/"
  rm -rf "$MAP/public" "$MAP/scripts" "$MAP/lib"
  cp -a "$map/public" "$map/scripts" "$map/lib" "$MAP/"
  cp -a "$map/deploy/installeer.sh" "$MAP/deploy/installeer.sh" 2>/dev/null || true
  chown -R "$(stat -c %U "$MAP")" "$MAP"
  rm -rf "$tmp"
  systemctl restart "$DIENST" || die "Herstarten mislukte; zie journalctl -u $DIENST"
  log "Bijgewerkt naar ${sha:-$BRANCH}."
}

if [ -n "$CTID" ]; then
  [ "$(id -u)" -eq 0 ] || die "Draai dit als root op de Proxmox-host."
  command -v pct >/dev/null || die "pct niet gevonden."
  TMP="$(mktemp /tmp/update-XXXXXX.sh)"
  cp "$(readlink -f "${BASH_SOURCE[0]}")" "$TMP" 2>/dev/null || cp "$0" "$TMP"
  pct push "$CTID" "$TMP" /root/update-from-github.sh
  rm -f "$TMP"
  pct exec "$CTID" -- bash /root/update-from-github.sh
  IP="$(pct exec "$CTID" -- ip -4 -o addr show dev eth0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1 || true)"
  log "Klaar: http://${IP:-<ip>}/"
else
  [ "$(id -u)" -eq 0 ] || die "Draai dit als root."
  bijwerken
fi