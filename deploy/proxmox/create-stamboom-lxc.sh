#!/usr/bin/env bash
# Maakt een unprivileged Debian-LXC en richt Werdens Stamboom daarin in.
# Wordt gestart door install.sh; los te draaien vanaf de Proxmox-host:
#   CTID=131 STATIC_IP=192.168.1.140/24 GATEWAY=192.168.1.1 ./create-stamboom-lxc.sh
set -euo pipefail
CTID="${CTID:-}"
CT_HOSTNAME="${CT_HOSTNAME:-werdens-stamboom}"
BRIDGE="${BRIDGE:-vmbr0}"
STATIC_IP="${STATIC_IP:-}"
GATEWAY="${GATEWAY:-}"
DNS_SERVER="${DNS_SERVER:-1.1.1.1}"
CORES="${CORES:-1}"
MEMORY="${MEMORY:-512}"
SWAP="${SWAP:-256}"
DISK="${DISK:-4}"
DEBIAN_MAJOR="${DEBIAN_MAJOR:-}"
OPSLAG="${OPSLAG:-}"
SJABLOON_OPSLAG="${SJABLOON_OPSLAG:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

log(){ printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn(){ printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }
die(){ printf '\033[1;31m[fout]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Draai dit als root op de Proxmox-host."
command -v pct >/dev/null || die "pct niet gevonden: dit is geen Proxmox VE-host."
command -v pveam >/dev/null || die "pveam niet gevonden."
for f in "$APP_DIR/server.js" "$APP_DIR/package.json" "$APP_DIR/public/index.html" \
         "$APP_DIR/public/inloggen.html" "$APP_DIR/scripts/seed-demo.js" "$APP_DIR/deploy/installeer.sh" \
         "$SCRIPT_DIR/provision-stamboom.sh"; do
  [ -f "$f" ] || die "$f ontbreekt (draai eerst install.sh)."
done

# ---------------------------------------------------------------- omgeving
BRIDGE_GEVONDEN=0
ip -o link show "$BRIDGE" >/dev/null 2>&1 && BRIDGE_GEVONDEN=1
if [ "$BRIDGE_GEVONDEN" != 1 ]; then
  BESCHIKBAAR="$(ip -o link show 2>/dev/null | awk -F': ' '{print $2}' | grep -E '^vmbr' | tr '\n' ' ' || true)"
  die "Bridge '$BRIDGE' bestaat niet. Beschikbaar: ${BESCHIKBAAR:-geen vmbr-interfaces}. Geef de juiste mee met BRIDGE=…"
fi
if [ -n "$STATIC_IP" ]; then
  [ -n "$GATEWAY" ] || die "Geef GATEWAY op bij STATIC_IP (bijv. GATEWAY=192.168.1.1)."
  NET0="name=eth0,bridge=${BRIDGE},ip=${STATIC_IP},gw=${GATEWAY},type=veth"
else
  NET0="name=eth0,bridge=${BRIDGE},ip=dhcp,type=veth"
fi

# Opslag: sjablonen en containerschijven staan vaak op verschillende opslag.
if [ -z "$OPSLAG" ]; then
  OPSLAG="$(pvesm status --content rootdir 2>/dev/null | awk 'NR>1 {print $1}' | head -1 || true)"
  [ -n "$OPSLAG" ] || die "Geen opslag voor container-schijven gevonden (pvesm status --content rootdir)."
  log "Container-schijf op opslag '$OPSLAG'."
fi
SJABLOON_LIJST="$(pvesm status --content vztmpl 2>/dev/null | awk 'NR>1 {print $1}' || true)"
[ -n "$SJABLOON_LIJST" ] || die "Geen opslag voor sjablonen gevonden (pvesm status --content vztmpl)."
if [ -z "$SJABLOON_OPSLAG" ]; then
  SJABLOON_OPSLAG="$(printf '%s\n' "$SJABLOON_LIJST" | head -1)"
fi

# ---------------------------------------------------------------- sjabloon
if [ -z "$DEBIAN_MAJOR" ]; then
  PVE="$(pveversion 2>/dev/null || true)"
  PVE_MAJOR="$(printf '%s' "$PVE" | sed -n 's|.*/\([0-9][0-9]*\)\..*|\1|p')"
  if [ -n "$PVE_MAJOR" ] && [ "$PVE_MAJOR" -ge 9 ]; then DEBIAN_MAJOR=13; else DEBIAN_MAJOR=12; fi
  log "Proxmox ${PVE:-onbekend} → Debian ${DEBIAN_MAJOR}-sjabloon."
fi
ARCH="$(dpkg --print-architecture 2>/dev/null || echo amd64)"
pveam update >/dev/null 2>&1 || warn "pveam update mislukte; de lokale sjabloonlijst wordt gebruikt."
TEMPLATE=""
# eerst kijken of er al een bruikbaar sjabloon op een van de opslagen staat
for s in $SJABLOON_LIJST; do
  GEVONDEN="$(pveam list "$s" 2>/dev/null | awk '{print $1}' | grep -E "debian-${DEBIAN_MAJOR}-standard_.*_${ARCH}\.tar" | sort -V | tail -1 || true)"
  if [ -n "$GEVONDEN" ]; then TEMPLATE="$(basename "$GEVONDEN")"; SJABLOON_OPSLAG="$s"; break; fi
done
if [ -z "$TEMPLATE" ]; then
  TEMPLATE="$(pveam available --section system 2>/dev/null | awk '{print $NF}' \
    | grep -E "^debian-${DEBIAN_MAJOR}-standard_.*_${ARCH}\.tar" | sort -V | tail -1 || true)"
fi
[ -n "$TEMPLATE" ] || die "Geen Debian ${DEBIAN_MAJOR}-sjabloon voor ${ARCH} gevonden (pveam available --section system)."
if ! pveam list "$SJABLOON_OPSLAG" 2>/dev/null | grep -q "$TEMPLATE"; then
  log "Sjabloon $TEMPLATE downloaden naar $SJABLOON_OPSLAG…"
  pveam download "$SJABLOON_OPSLAG" "$TEMPLATE" || die "Sjabloon downloaden mislukte."
fi

# ---------------------------------------------------------------- container-id
# Proxmox deelt de nummerruimte tussen containers en VM's: alleen naar lxc/
# kijken is niet genoeg, want dan kiest hij 100 terwijl daar al een VM staat en
# stopt `pct create` met "VM 100 already exists".
id_bezet() {
  pct status "$1" >/dev/null 2>&1 && return 0
  qm status "$1" >/dev/null 2>&1 && return 0
  [ -e "/etc/pve/lxc/$1.conf" ] && return 0
  [ -e "/etc/pve/qemu-server/$1.conf" ] && return 0
  return 1
}

# Proxmox weet zelf welke id vrij is: clusterbreed, inclusief VM's en inclusief
# containers die even niet bereikbaar zijn. Dat is betrouwbaarder dan zelf tellen.
vrije_id() {
  local voorstel
  voorstel="$(pvesh get /cluster/nextid 2>/dev/null | tr -d '"\''[:space:]' || true)"
  if [ -n "$voorstel" ] && [ "$voorstel" -ge "${CTID_VANAF:-100}" ] 2>/dev/null; then
    printf '%s' "$voorstel"
    return 0
  fi
  voorstel="${CTID_VANAF:-100}"
  while id_bezet "$voorstel"; do voorstel=$((voorstel + 1)); done
  printf '%s' "$voorstel"
}

# Herkent een container die eerder door dit script is gemaakt: dan hoef je na
# een mislukte inrichting niet opnieuw een container aan te maken, maar ga je
# verder waar het misging.
onze_container() {
  pct status "$1" >/dev/null 2>&1 || return 1
  local naam
  naam="$(pct config "$1" 2>/dev/null | sed -n 's/^hostname:[[:space:]]*//p' | head -1)"
  [ -n "$naam" ] && [ "$naam" = "$CT_HOSTNAME" ]
}

HERVAT=0
if [ -z "$CTID" ]; then
  CTID="$(vrije_id)"
elif id_bezet "$CTID"; then
  if onze_container "$CTID"; then
    HERVAT=1
    log "Container $CTID bestaat al en heet $CT_HOSTNAME; ik hervat met inrichten."
  else
    die "Container of VM $CTID bestaat al en is niet van deze app; kies een andere id of laat CTID weg."
  fi
fi

aanmaken() {
  pct create "$1" "${SJABLOON_OPSLAG}:vztmpl/${TEMPLATE}" \
    --hostname "$CT_HOSTNAME" --cores "$CORES" --memory "$MEMORY" --swap "$SWAP" \
    --rootfs "${OPSLAG}:${DISK}" --net0 "$NET0" --nameserver "$DNS_SERVER" \
    --unprivileged 1 --onboot 1 --ostype debian \
    --description "Werdens Stamboom — familiegeschiedenis, zelf gehost"
}

# Mocht de id toch bezet blijken (Proxmox ziet soms iets wat wij niet zien),
# dan schuift hij op in plaats van af te breken.
pogingen=0
while [ "$HERVAT" = 0 ]; do
  log "Container $CTID aanmaken (Debian $DEBIAN_MAJOR, ${STATIC_IP:-DHCP})…"
  if UITVOER="$(aanmaken "$CTID" 2>&1)"; then
    [ -n "$UITVOER" ] && printf '%s\n' "$UITVOER"
    break
  fi
  printf '%s\n' "$UITVOER" >&2
  case "$UITVOER" in
    *"already exists"*)
      [ "$pogingen" -lt 10 ] || die "Geen vrije container-id gevonden na 10 pogingen."
      log "Id $CTID is bezet; volgende id proberen…"
      CTID=$((CTID + 1))
      pogingen=$((pogingen + 1))
      ;;
    *)
      die "pct create mislukte (zie de melding hierboven)."
      ;;
  esac
done

STATUS="$(pct status "$CTID" 2>/dev/null || true)"
case "$STATUS" in
  *running*) ;;
  *) if ! pct start "$CTID"; then
       warn "Container startte niet. Inspecteer met: pct start $CTID --debug"
       warn "Opruimen kan met: pct destroy $CTID (en daarna het sjabloon opnieuw downloaden)."
       die "Afgebroken."
     fi ;;
esac
KLAAR=0
for _ in $(seq 1 60); do
  if pct exec "$CTID" -- true >/dev/null 2>&1; then KLAAR=1; break; fi
  sleep 2
done
[ "$KLAAR" = 1 ] || die "Container werd niet bereikbaar via pct exec."

"$SCRIPT_DIR/provision-stamboom.sh" "$CTID" || die "Inrichten mislukte. Herstel met: $SCRIPT_DIR/provision-stamboom.sh $CTID"

IP="$(pct exec "$CTID" -- ip -4 -o addr show dev eth0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1 || true)"
[ -n "$IP" ] || IP="${STATIC_IP%%/*}"
WACHTWOORD="$(pct exec "$CTID" -- sed -n 's/^ADMIN_PASSWORD=//p' /etc/werdens-stamboom.env 2>/dev/null | tail -1 || true)"
cat <<EOF

Werdens Stamboom is geïnstalleerd in LXC $CTID.

  Adres:      http://${IP}/
  Wachtwoord: ${WACHTWOORD:-zie /etc/werdens-stamboom.env in de container}
  Beheer:     pct exec $CTID -- systemctl status werdens-stamboom
  Logboek:    pct exec $CTID -- journalctl -u werdens-stamboom -n 50
  Bijwerken:  bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/update-from-github.sh) $CTID
EOF