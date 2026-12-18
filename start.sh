#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

podman compose build app worker
podman compose up -d --force-recreate app worker

for _ in {1..30}; do
    if curl --silent --fail http://localhost:8000/ >/dev/null; then
        printf '\nCVLabeler: http://localhost:8000\n'
        exit 0
    fi
    sleep 1
done

printf 'La aplicación no respondió. Últimos logs:\n' >&2
podman compose logs --tail 50 app
exit 1
