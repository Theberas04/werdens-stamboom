#!/usr/bin/env bash
# Werdens Stamboom installeren op een Debian-machine of in een LXC.
# Draai dit vanuit de map met server.js, of met BRON=<pad> naar die map.
set -euo pipefail
MAP="${MAP:-/opt/werdens-stamboom}"
DIENST="${DIENST:-werdens-stamboom}"
GEBRUIKER="${GEBRUIKER:-werdens}"
POORT="${POORT:-80}"
DEMO="${DEMO:-0}"
BRON="${BRON:-$(pwd)}"

log(){ printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn(){ printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }
die(){ printf '\033[1;31m[fout]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Draai dit als root."
[ -f "$BRON/server.js" ] || die "server.js niet gevonden in $BRON (zet BRON=…)."

# De standaard Debian-sjabloon heeft geen curl; die halen we eerst op, anders
# stopt de installatie met "curl ontbreekt" voordat er iets geïnstalleerd is.
if ! command -v curl >/dev/null 2>&1; then
  log "Basispakketten installeren (curl, ca-certificates)…"
  apt-get update -qq 2>/dev/null || true
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl >/dev/null 2>&1 || true
fi
command -v curl >/dev/null || die "curl ontbreekt en kon niet geïnstalleerd worden (geen internet in de container?)."

# ---------------------------------------------------------------- Node
node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a*100+b>=2205?0:1)' 2>/dev/null
}
if ! node_ok; then
  log "Node 22 installeren (node:sqlite is nodig)…"
  apt-get update -qq 2>/dev/null || true
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl gnupg >/dev/null 2>&1 || true
  if ! node_ok; then
    curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource.sh 2>/dev/null \
      && bash /tmp/nodesource.sh >/dev/null 2>&1 \
      && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs >/dev/null 2>&1 || true
  fi
fi
if ! node_ok; then
  log "NodeSource lukte niet; officiële tarball proberen…"
  ARCH="$(dpkg --print-architecture 2>/dev/null || echo amd64)"
  case "$ARCH" in amd64) NODEARCH=x64 ;; arm64) NODEARCH=arm64 ;; *) NODEARCH=x64 ;; esac
  VERSIE="$(curl -fsSL https://nodejs.org/dist/index.json | grep -o '"version":"v22\.[0-9.]*"' | head -1 | cut -d'"' -f4)"
  [ -n "$VERSIE" ] || die "Kon geen Node 22-versie vinden."
  mkdir -p /usr/local/lib/nodejs
  curl -fsSL "https://nodejs.org/dist/${VERSIE}/node-${VERSIE}-linux-${NODEARCH}.tar.gz" -o /tmp/node.tar.gz \
    || die "Node downloaden mislukte."
  tar -xzf /tmp/node.tar.gz -C /usr/local/lib/nodejs
  ln -sf "/usr/local/lib/nodejs/node-${VERSIE}-linux-${NODEARCH}/bin/node" /usr/local/bin/node
  ln -sf "/usr/local/lib/nodejs/node-${VERSIE}-linux-${NODEARCH}/bin/npm" /usr/local/bin/npm
fi
node_ok || die "Node 22.5+ kon niet geïnstalleerd worden."
log "Node $(node -v)"

# ---------------------------------------------------------------- bestanden
if [ "$(readlink -f "$BRON")" != "$(readlink -f "$MAP" 2>/dev/null || echo "$MAP")" ]; then
  mkdir -p "$MAP"
  # Alleen kopiëren wat er echt is: een onvolledige bron mag geen halve
  # installatie achterlaten met een onduidelijke cp-fout.
  for deel in server.js package.json public scripts lib deploy; do
    [ -e "$BRON/$deel" ] || continue
    rm -rf "$MAP/$deel"
    cp -a "$BRON/$deel" "$MAP/"
  done
  # En meteen controleren of elke module die server.js vraagt is meegekomen.
  for m in $(grep -oE "require\('\./lib/[a-z]+(\.js)?'\)" "$MAP/server.js" \
      | sed "s#require('./##; s#')##; s#\.js\$##" | sort -u); do
    [ -s "$MAP/$m.js" ] || die "$m.js ontbreekt na het kopiëren; de bron in $BRON is onvolledig."
  done
fi
mkdir -p "$MAP/data/media"
id "$GEBRUIKER" >/dev/null 2>&1 || useradd --system --home "$MAP" --shell /usr/sbin/nologin "$GEBRUIKER"

# ---------------------------------------------------------------- omgeving
ENVFILE="/etc/${DIENST}.env"
if [ ! -f "$ENVFILE" ]; then
  WACHTWOORD="$(head -c 12 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 14)"
  cat > "$ENVFILE" <<EOF
# Werdens Stamboom — instellingen. Na een wijziging: systemctl restart ${DIENST}
POORT=${POORT}
BIND=0.0.0.0
DB_PATH=${MAP}/data/stamboom.db
DATA_DIR=${MAP}/data
# 1 = lezen mag zonder inloggen (alleen op een besloten netwerk doen)
OPENBAAR=0
# 1 = alleen achter https (zet dan een reverse proxy met TLS ervoor)
KOEKJE_BEVEILIGD=0
ADMIN_PASSWORD=${WACHTWOORD}
EOF
  chmod 600 "$ENVFILE"
fi
ADMIN_PW="$(sed -n 's/^ADMIN_PASSWORD=//p' "$ENVFILE" | tail -1)"

# ---------------------------------------------------------------- systemd
cat > "/etc/systemd/system/${DIENST}.service" <<EOF
[Unit]
Description=Werdens Stamboom
After=network-online.target

[Service]
Type=simple
User=${GEBRUIKER}
WorkingDirectory=${MAP}
EnvironmentFile=${ENVFILE}
ExecStart=/usr/bin/env node ${MAP}/server.js
Restart=always
RestartSec=3
# Poort 80 als gewone gebruiker: alleen de capaciteit om een lage poort te binden
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${MAP}

[Install]
WantedBy=multi-user.target
EOF
chown -R "$GEBRUIKER:$GEBRUIKER" "$MAP"
systemctl daemon-reload || warn "daemon-reload mislukte; herstart de dienst handmatig."
systemctl enable "$DIENST" >/dev/null 2>&1 || true

# ---------------------------------------------------------------- demo-data
# Standaard geen voorbeeldboom: je begint met een lege stamboom. Wil je de
# demo (familie Van Dalen) om mee te oefenen, installeer dan met DEMO=1.
if [ "$DEMO" = "1" ]; then
  if [ ! -s "$MAP/data/stamboom.db" ]; then
    log "Demo-data plaatsen (familie Van Dalen)…"
    su -s /bin/sh "$GEBRUIKER" -c "cd $MAP && DATA_DIR=$MAP/data DB_PATH=$MAP/data/stamboom.db ADMIN_PASSWORD='$ADMIN_PW' node scripts/seed-demo.js --leeg" \
      || warn "Demo-data plaatsen mislukte; de app start met een lege database."
  fi
else
  log "Geen demo-data: je begint met een lege stamboom."
fi

systemctl restart "$DIENST"
sleep 2
if systemctl is-active --quiet "$DIENST"; then
  log "Werdens Stamboom draait."
else
  journalctl -u "$DIENST" -n 20 --no-pager || true
  die "De dienst startte niet; zie de regels hierboven."
fi

IP="$(ip -4 -o addr show dev eth0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1 || true)"
cat <<EOF

Werdens Stamboom staat klaar.
  Adres:       http://${IP:-<ip-van-deze-machine>}${POORT:+:$POORT}
  Beheer:      systemctl status ${DIENST}
  Instellingen: ${ENVFILE}
  Database:    ${MAP}/data/stamboom.db
  Wachtwoord:  ${ADMIN_PW}
EOF
echo "  (Bewaar dit wachtwoord; wijzigen kan in de app onder Beheer → Instellingen of in $ENVFILE.)"