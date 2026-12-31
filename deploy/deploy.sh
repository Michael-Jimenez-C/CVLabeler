#!/usr/bin/env bash
# Despliega origin/master en la VM. Requiere allí Docker Compose y el repositorio ya clonado.
# deploy/secrets/.env.target define DEPLOY_HOST=usuario@host y DEPLOY_TARGET_PATH=/ruta/absoluta
# Opcional: SYNC_PATHS=local:remoto[,local2:remoto2], archivos locales fuera de git que se copian a la VM; el remoto es
# una ruta absoluta cuya carpeta ya existe. Los .pt de la raíz del repositorio remoto se pasan a la app; los que ya no estén en
# SYNC_PATHS se borran de la VM y de la app.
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

IFS=, read -ra sync_paths <<< "${SYNC_PATHS:-}"
for pair in "${sync_paths[@]}"; do
    if [[ "$pair" != ?*:/?* ]] || [ ! -f "${pair%%:*}" ]; then
        echo "SYNC_PATHS: '$pair' no tiene la forma local:/ruta/remota o el archivo local no existe" >&2
        exit 1
    fi
done

git fetch --quiet origin "$BRANCH"
if [ -n "$(git log --oneline "origin/$BRANCH..HEAD")" ] || [ -n "$(git status --porcelain)" ]; then
    echo "Aviso: hay cambios locales sin subir; solo se despliega origin/$BRANCH."
fi

echo "Desplegando $(git rev-parse --short "origin/$BRANCH") en $DEPLOY_HOST"
rsync -az --chmod=F600 "$ENV_FILE" "$DEPLOY_HOST:$DEPLOY_TARGET_PATH/.env"
for pair in "${sync_paths[@]}"; do
    echo "Copiando ${pair%%:*} a ${pair#*:}"
    rsync -az --chmod=F600 "${pair%%:*}" "$DEPLOY_HOST:${pair#*:}"
done

ssh "$DEPLOY_HOST" bash -s -- "$DEPLOY_TARGET_PATH" "$BRANCH" "$BACKUP_DIR" "$(printf %q "${SYNC_PATHS:-}")" <<'EOF'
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

# La imagen no incluye los .pt: se copian al volumen model_cache, donde la app los busca antes de descargarlos.
# Los que ya no están en SYNC_PATHS se borran; el resto del volumen (pesos del worker) no se toca.
IFS=, read -ra sync_paths <<< "${4:-}"
wanted=()
for pair in "${sync_paths[@]}"; do
    wanted+=("$(basename "${pair%%:*}")" "$(basename "${pair#*:}")")
done
for model in *.pt; do
    [ -f "$model" ] || continue
    if printf '%s\n' "${wanted[@]}" | grep -Fxq -- "$model"; then
        dc cp "./$model" "app:/tmp/cvlabeler-models/$model"
    else
        dc exec -T app rm -f -- "/tmp/cvlabeler-models/$model"
        rm -f -- "$model"
        echo "Borrado $model: ya no está en SYNC_PATHS"
    fi
done

# Validado: se conservan solo los 3 respaldos más recientes (el nombre lleva la fecha).
if [ -n "$backup" ]; then
    ls -1 "$backup_dir"/*.sql | sort -r | tail -n +4 | xargs -r -d '\n' rm --
fi
EOF
echo "Despliegue terminado"
