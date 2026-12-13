#!/usr/bin/env bash
# Test d'intégration du module postgres-manager contre des PostgreSQL jetables (conteneurs).
#   scripts/test-postgres-real.sh                 # versions 13 et 17
#   PG_VERSIONS="14 16" scripts/test-postgres-real.sh
# N'utilise AUCUN serveur existant : chaque conteneur est créé ici (mot de passe aléatoire, port local aléatoire,
# lié à 127.0.0.1) et seuls ces conteneurs sont arrêtés à la sortie.
set -euo pipefail
cd "$(dirname "$0")/.."
RUNTIME="${CONTAINER_RUNTIME:-}"
if [ -z "$RUNTIME" ]; then
  for c in docker podman; do command -v "$c" >/dev/null 2>&1 && RUNTIME="$c" && break; done
fi
[ -n "$RUNTIME" ] || { echo "Aucun runtime de conteneurs (docker/podman) trouvé." >&2; exit 2; }

STARTED=()
cleanup() { for n in "${STARTED[@]:-}"; do [ -n "$n" ] && "$RUNTIME" rm -f "$n" >/dev/null 2>&1 || true; done; }
trap cleanup EXIT

rc=0
for v in ${PG_VERSIONS:-13 17}; do
  name="ologicos-pgtest-$v-$$-$RANDOM"
  pw="$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)"
  echo "== PostgreSQL $v =="
  "$RUNTIME" run -d --rm --name "$name" -e POSTGRES_PASSWORD="$pw" -p 127.0.0.1::5432 "postgres:$v" >/dev/null
  STARTED+=("$name")
  ready=0
  for _ in $(seq 1 60); do
    if "$RUNTIME" exec "$name" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; then
      # l'image redémarre une fois après initdb : exiger deux réponses positives espacées
      sleep 2; "$RUNTIME" exec "$name" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && { ready=1; break; }
    fi
    sleep 1
  done
  [ "$ready" = 1 ] || { echo "PostgreSQL $v n'est pas prêt." >&2; rc=1; continue; }
  hostport="$("$RUNTIME" port "$name" 5432/tcp | head -n1)"
  port="${hostport##*:}"
  TEST_PG_URI="postgres://postgres:$pw@127.0.0.1:$port/postgres" TEST_PG_MAJOR="$v" \
    npm test -w @ologicos/backend -- src/postgres-real.test.js || rc=1
done
exit $rc
