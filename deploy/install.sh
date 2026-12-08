#!/usr/bin/env bash
set -euo pipefail
if [[ $(id -u) != 0 ]]; then echo 'Запустите через sudo bash deploy/install.sh'; exit 1; fi
source /etc/os-release
case "$ID" in ubuntu|debian) ;; *) echo 'Скрипт рассчитан на Ubuntu/Debian.'; exit 1;; esac
SOURCE=$(cd "$(dirname "$0")/.." && pwd)
DOMAIN=dtaas-platform.ru
APP=/opt/dtaas-platform
ENVFILE=/etc/dtaas-platform.env
if [[ -e /etc/nginx/sites-enabled/dtaas-platform.conf && ! -e "$APP/current" ]]; then echo 'Найдена существующая конфигурация домена. Требуется проверить её перед установкой.'; exit 1; fi
if [[ ! -e "$APP/current" ]] && command -v nginx >/dev/null && nginx -T 2>/dev/null | grep -Eq 'server_name[^;]*[[:space:]]dtaas-platform\.ru([[:space:];])'; then echo 'Домен уже обслуживается nginx. Сохраните и проверьте его текущую конфигурацию перед установкой.'; exit 1; fi
apt-get update
apt-get install -y ca-certificates curl gnupg nginx certbot python3-certbot-nginx openssl tar
if ! command -v node >/dev/null || ! node -e 'if(Number(process.versions.node.split(".")[0])<22)process.exit(1)'; then
  install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o /tmp/dtaas-nodesource.asc
  gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg /tmp/dtaas-nodesource.asc
  echo 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main' > /etc/apt/sources.list.d/dtaas-node.list
  apt-get update
  apt-get install -y nodejs
fi
if ! systemctl is-active --quiet dtaas-platform && ss -ltn | grep -q ':3210 '; then echo 'Порт 3210 занят другим сервисом.'; exit 1; fi
id dtaas-platform >/dev/null 2>&1 || useradd --system --home-dir "$APP" --shell /usr/sbin/nologin dtaas-platform
install -d "$APP/releases" /var/lib/dtaas-platform/analytics
chown -R dtaas-platform:dtaas-platform /var/lib/dtaas-platform
if [[ ! -f "$ENVFILE" ]]; then
  umask 077
  PASS=$(openssl rand -hex 18)
  cat > "$ENVFILE" <<EOF
HOST=127.0.0.1
PORT=3210
ANALYTICS_DATA_DIR=/var/lib/dtaas-platform/analytics
ANALYTICS_USER=admin
ANALYTICS_PASSWORD=$PASS
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-chat
EOF
fi
if ! grep -Eq '^DEEPSEEK_API_KEY=.+$' "$ENVFILE"; then
  if ! IFS= read -r -s -p 'Введите ключ DeepSeek API (ввод скрыт): ' DTAAS_DEEPSEEK_KEY </dev/tty; then
    echo 'Нужен ключ DeepSeek API. Укажите его в /etc/dtaas-platform.env и повторите установку.'; exit 1
  fi
  printf '\n'
  if [[ ! "$DTAAS_DEEPSEEK_KEY" =~ ^sk-[A-Za-z0-9_-]{10,}$ ]]; then echo 'Неверный формат ключа DeepSeek.'; exit 1; fi
  sed -i '/^DEEPSEEK_API_KEY=/d' "$ENVFILE"
  printf 'DEEPSEEK_API_KEY=%s\n' "$DTAAS_DEEPSEEK_KEY" >> "$ENVFILE"
  unset DTAAS_DEEPSEEK_KEY
fi
chmod 600 "$ENVFILE"
RELEASE="$APP/releases/$(date -u +%Y%m%dT%H%M%SZ)-$$"
install -d "$RELEASE"
tar -C "$SOURCE" --exclude=.git --exclude=.env --exclude=data --exclude=node_modules --exclude=artifacts -cf - . | tar -C "$RELEASE" -xf -
cd "$RELEASE"
node --test tests/*.test.mjs
if [[ -L "$APP/current" ]]; then readlink -f "$APP/current" > "$APP/previous-release"; fi
ln -sfn "$RELEASE" "$APP/current.next"
mv -Tf "$APP/current.next" "$APP/current"
cat > /etc/systemd/system/dtaas-platform.service <<EOF
[Unit]
Description=DTaaS platform
After=network.target
[Service]
Type=simple
User=dtaas-platform
Group=dtaas-platform
WorkingDirectory=$APP/current
EnvironmentFile=$ENVFILE
ExecStart=$(command -v node) server.mjs
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/dtaas-platform
UMask=0077
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable dtaas-platform
systemctl restart dtaas-platform
for i in {1..15}; do if curl -fsS http://127.0.0.1:3210/api/kv/health >/dev/null; then break; fi; sleep 1; done
if ! curl -fsS http://127.0.0.1:3210/api/kv/health >/dev/null; then
  if [[ -f "$APP/previous-release" ]]; then PREVIOUS=$(cat "$APP/previous-release"); ln -sfn "$PREVIOUS" "$APP/current"; systemctl restart dtaas-platform; fi
  echo 'Проверка запуска не пройдена. Посмотрите journalctl -u dtaas-platform.'; exit 1
fi
install -d /etc/nginx/sites-available /etc/nginx/sites-enabled /etc/nginx/snippets
# Both the website and the working KV agent run on this server.
cat > /etc/nginx/snippets/dtaas-kv.conf <<'EOF'
location /api/kv/ {
    proxy_pass http://127.0.0.1:3210;
    proxy_set_header Host $host;
    proxy_set_header Origin $http_origin;
    proxy_read_timeout 60s;
}
EOF
if [[ ! -f /etc/nginx/sites-available/dtaas-platform.conf ]]; then
cat > /etc/nginx/sites-available/dtaas-platform.conf <<'EOF'
server {
    listen 80;
    server_name dtaas-platform.ru;
    client_max_body_size 64k;
    include /etc/nginx/snippets/dtaas-kv.conf;
    location = /analytics { return 403; }
    location /analytics/ { return 403; }
    location = /api/analytics/report { return 403; }
    location = /api/analytics/export.csv { return 403; }
    location / {
        proxy_pass http://127.0.0.1:3210;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
    }
}
EOF
fi
ln -sfn /etc/nginx/sites-available/dtaas-platform.conf /etc/nginx/sites-enabled/dtaas-platform.conf
nginx -t
systemctl enable --now nginx
systemctl reload nginx
# Explicit domains only; no unrelated websites or certificates are changed.
if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect; then
  # HTTP redirects to HTTPS after certbot; password-protected reports are now safe to enable.
  sed -i '/location = \/analytics { return 403; }/d; /location \/analytics\/ { return 403; }/d; /location = \/api\/analytics\/report { return 403; }/d; /location = \/api\/analytics\/export.csv { return 403; }/d' /etc/nginx/sites-available/dtaas-platform.conf
  nginx -t
  systemctl reload nginx
  systemctl enable --now certbot.timer
  curl -fsS "https://$DOMAIN/" >/dev/null
  printf '\nПлатформа: https://%s/\nСтатистика: https://%s/analytics\nЛогин: admin\nПароль: см. ANALYTICS_PASSWORD в /etc/dtaas-platform.env\n' "$DOMAIN" "$DOMAIN"
else
  echo "Сайт запущен по HTTP. Сертификат не получен; статистика закрыта до настройки HTTPS. Проверьте DNS и доступность портов 80/443, затем повторите скрипт."
  exit 1
fi
