#!/usr/bin/env bash
# Install SSIP on Ubuntu: Docker, repo, secrets, containers, planning roles.
# Run on the server:  curl -fsSL <link to this file> | sudo bash
# or download it and:  sudo bash install.sh
set -euo pipefail

REPO=https://github.com/analytics-engineer/ssip.git
DIR=/opt/ssip

# 1. Docker and git
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
command -v git >/dev/null || { apt-get update && apt-get install -y git; }

# 2. Repo
[ -d "$DIR/.git" ] || git clone "$REPO" "$DIR"
cd "$DIR"
chown -R 1000:1000 extensions   # extension-dev builds as user node (uid 1000)

# 3. Secrets (only on the first run)
FIRST_RUN=no
if [ ! -f .env ]; then
  FIRST_RUN=yes
  sed "s/^DWH_PASSWORD=.*/DWH_PASSWORD=$(openssl rand -hex 24)/" .env.example > .env
  sed "s|^SUPERSET_SECRET_KEY=.*|SUPERSET_SECRET_KEY=$(openssl rand -base64 42 | tr -d '\n')|" \
    docker/.env-local.example.ssip > docker/.env-local
  echo "ADMIN_PASSWORD=$(openssl rand -hex 12)" >> docker/.env-local
fi

# 4. Extension: npm packages and the first build, then all containers
# -T and </dev/null: run reads stdin, with `curl | bash` it eats the script, in a terminal it stops
docker compose run --rm -T -w /workspace/planning/frontend extension-dev npm ci </dev/null
docker compose run --rm -T extension-dev superset-extensions build </dev/null
docker compose up -d

# 5. Only the demo actuals: remove the demo plan loaded by dwh/init
# over TCP: during dwh/init Postgres listens only on the socket, so this waits for the scripts
until docker compose exec -T dwh pg_isready -h 127.0.0.1 -U dwh -d dwh </dev/null >/dev/null 2>&1; do sleep 3; done
if [ "$FIRST_RUN" = yes ]; then
  docker compose exec -T dwh psql -U dwh -d dwh -c "DELETE FROM planning.plan WHERE changed_by = 'initial_load'" </dev/null
fi

# 6. Planning roles
until docker compose exec -T superset curl -fsS http://localhost:8088/health </dev/null >/dev/null 2>&1; do sleep 5; done
docker compose exec -T superset superset shell <<'PY'
from ssip.planning.roles import sync_roles
sync_roles()
PY

echo "Готово: http://<IP сервера>:8088/planning/"
echo "admin / $(grep '^ADMIN_PASSWORD=' docker/.env-local | cut -d= -f2)"
