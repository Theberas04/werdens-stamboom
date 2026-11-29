#!/usr/bin/env bash
# Beheerderswachtwoord van Werdens Stamboom opnieuw zetten.
# In de container:   bash /opt/werdens-stamboom/deploy/reset-wachtwoord.sh
# Met eigen keuze:   NIEUW=mijn-wachtwoord bash deploy/reset-wachtwoord.sh
# Vanaf de host:     pct exec 140 -- bash /opt/werdens-stamboom/deploy/reset-wachtwoord.sh
set -euo pipefail
MAP="${MAP:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
DB="${DB_PATH:-$MAP/data/stamboom.db}"
DIENST="${DIENST:-werdens-stamboom}"
NIEUW="${NIEUW:-$(head -c 12 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 14)}"

[ -f "$DB" ] || { echo "[fout] Database niet gevonden: $DB" >&2; exit 1; }
command -v node >/dev/null || { echo "[fout] node niet gevonden." >&2; exit 1; }

# De afdruk direct in de database zetten: inloggen leest hem per verzoek,
# dus dit werkt ook zonder herstart (en zonder sqlite3-pakket).
node - "$DB" "$NIEUW" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const [dbPad, wachtwoord] = process.argv.slice(2);
const db = new DatabaseSync(dbPad);
const zout = crypto.randomBytes(16).toString('hex');
const afdruk = 'scrypt$' + zout + '$' + crypto.scryptSync(wachtwoord, zout, 64).toString('hex');
db.prepare("INSERT INTO instellingen (sleutel, waarde) VALUES ('admin_hash', ?) ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde").run(afdruk);
// Sinds de accounts bestaat de beheerder ook als gebruiker; beide plekken bijwerken.
const beheerder = db.prepare("SELECT id FROM gebruikers WHERE rol = 'beheerder' ORDER BY id LIMIT 1").get();
if (beheerder) {
  db.prepare('UPDATE gebruikers SET wachtwoord_hash = ?, actief = 1 WHERE id = ?').run(afdruk, beheerder.id);
  console.log(`Wachtwoord gezet voor het beheerdersaccount (id ${beheerder.id}).`);
} else {
  db.prepare("INSERT INTO gebruikers (naam, wachtwoord_hash, rol, aangemaakt) VALUES ('beheerder', ?, 'beheerder', ?)")
    .run(afdruk, new Date().toISOString());
  console.log('Beheerdersaccount aangemaakt.');
}
db.exec('DELETE FROM sessies');
console.log('Bestaande sessies zijn ingetrokken.');
NODE

if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$DIENST" 2>/dev/null; then
  systemctl restart "$DIENST" || true
fi
echo "Nieuw wachtwoord: $NIEUW"