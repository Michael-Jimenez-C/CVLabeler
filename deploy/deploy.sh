#!/usr/bin/env bash
# Despliega origin/master en la VM. Requiere allí Docker Compose y el repositorio ya clonado.
# deploy/secrets/.env.target define DEPLOY_HOST=usuario@host y DEPLOY_TARGET_PATH=/ruta/absoluta
# Opcional: BACKUP_DIR, carpeta de respaldos en la VM. Se crea una sola vez, en la VM:
#   sudo install -d -m 700 -o "$USER" /var/backups/cvlabeler
set -euo pipefail
cd "$(dirname "$0")/.."

BRANCH=master
ENV_FILE=deploy/secrets/.env.prod

source deploy/secrets/.env.target
: "${DEPLOY_HOST:?define DEPLOY_HOST en deploy/secrets/.env.target}"
: "${DEPLOY_TARGET_PATH:?define DEPLOY_TARGET_PATH en deploy/secrets/.env.target}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/cvlabeler}"

if pending=$(grep -E '^[A-Z0-9_]+=.*(change-me|generate-a-random-secret)' "$ENV_FILE" | cut -d= -f1 | grep -vx DEMO_PASSWORD); then
    echo "Variables con valores de ejemplo en $ENV_FILE:" $pending >&2
    exit 1
fi

git fetch --quiet origin "$BRANCH"
if [ -n "$(git log --oneline "origin/$BRANCH..HEAD")" ] || [ -n "$(git status --porcelain)" ]; then
    echo "Aviso: hay cambios locales sin subir; solo se despliega origin/$BRANCH."
fi

echo "Desplegando $(git rev-parse --short "origin/$BRANCH") en $DEPLOY_HOST"
rsync -az --chmod=F600 "$ENV_FILE" "$DEPLOY_HOST:$DEPLOY_TARGET_PATH/.env"

ssh "$DEPLOY_HOST" bash -s -- "$DEPLOY_TARGET_PATH" "$BRANCH" "$BACKUP_DIR" <<'EOF'
set -euo pipefail
cd "$1"
backup_dir="$3"
if [ ! -d "$backup_dir" ] || [ ! -w "$backup_dir" ]; then
    echo "$backup_dir no existe o no es escribible. Créala con: sudo install -d -m 700 -o $(id -un) $backup_dir" >&2
    exit 1
fi
git pull --ff-only origin "$2"

# </dev/null evita que Compose consuma el resto de este script.
dc() { docker compose -f compose.yaml -f compose.external-s3.yaml "$@" </dev/null; }

# La app migra la base al arrancar: respaldo previo, salvo en el primer despliegue.
backup=
if [ -n "$(dc ps -q db)" ]; then
    backup="$backup_dir/$(date +%F-%H%M%S).sql"
    (
        umask 077
        dc exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$backup.part"
        mv "$backup.part" "$backup"
    )
    echo "Respaldo: $backup"
fi

# Compose solo recrea lo que cambió, incluido el .env.
dc up -d --build

# La app no responde hasta terminar las migraciones. Se consulta dentro del contenedor.
echo "Esperando a que la aplicación responda..."
ok=
for _ in $(seq 60); do
    if dc exec -T app python -c 'import urllib.request as u; u.urlopen("http://127.0.0.1:8000/", timeout=3)' 2>/dev/null; then
        ok=1
        break
    fi
    sleep 2
done
dc ps
if [ -z "$ok" ]; then
    dc logs --tail 50 app
    echo "La aplicación no responde. No se borró ningún respaldo${backup:+; el previo es $backup}" >&2
    exit 1
fi

# Validado: se conservan solo los 3 respaldos más recientes (el nombre lleva la fecha).
if [ -n "$backup" ]; then
    ls -1 "$backup_dir"/*.sql | sort -r | tail -n +4 | xargs -r -d '\n' rm --
fi
EOF
echo "Despliegue terminado"
