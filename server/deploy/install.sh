#!/bin/sh
# Встановлення або оновлення ct-server на Raspberry Pi (Raspberry Pi OS Lite, 64-bit).
# Запуск із теки, де лежить файл ct-server:   sudo sh install.sh
set -eu

BIN=${1:-./ct-server}
[ "$(id -u)" -eq 0 ] || { echo "Запустіть через sudo"; exit 1; }
[ -f "$BIN" ] || { echo "Не знайдено $BIN — покладіть файл ct-server поруч зі скриптом"; exit 1; }
[ "$(uname -m)" = "aarch64" ] || echo "Увага: система $(uname -m), а збірка для aarch64 (Raspberry Pi 5)"

id ct >/dev/null 2>&1 || useradd --system --home-dir /var/lib/ct-server --shell /usr/sbin/nologin ct
install -d -o ct -g ct -m 750 /var/lib/ct-server /var/lib/ct-server/backups

# Перед оновленням — знімок бази, і попередня версія програми лишається для відкату.
if [ -f /usr/local/bin/ct-server ] && [ -f /var/lib/ct-server/journal.db ]; then
  SNAP=/var/lib/ct-server/backups/before-update-$(date +%Y%m%d-%H%M%S).db
  sudo -u ct CT_DATA=/var/lib/ct-server /usr/local/bin/ct-server backup "$SNAP" && echo "Знімок бази: $SNAP"
  cp /usr/local/bin/ct-server /usr/local/bin/ct-server.prev
  # лишаємо 10 останніх знімків
  ls -1t /var/lib/ct-server/backups/before-update-*.db 2>/dev/null | tail -n +11 | xargs -r rm -f
fi

install -m 755 "$BIN" /usr/local/bin/ct-server.new
mv /usr/local/bin/ct-server.new /usr/local/bin/ct-server
install -m 644 "$(dirname "$0")/ct-server.service" /etc/systemd/system/ct-server.service
systemctl daemon-reload
systemctl enable ct-server >/dev/null 2>&1
systemctl restart ct-server

# Перевірка: якщо нова версія не відповіла за 30 с — повертаємо попередню.
i=0
until curl -fsS http://127.0.0.1:8080/healthz >/dev/null 2>&1; do
  i=$((i + 1))
  if [ $i -ge 30 ]; then
    echo "Нова версія не запустилась."
    if [ -f /usr/local/bin/ct-server.prev ]; then
      mv /usr/local/bin/ct-server.prev /usr/local/bin/ct-server
      systemctl restart ct-server
      echo "Повернуто попередню версію. Журнал помилок: journalctl -u ct-server -n 50"
    fi
    exit 1
  fi
  sleep 1
done
echo "Готово: $(/usr/local/bin/ct-server --version) працює."
if [ "$(sudo -u ct CT_DATA=/var/lib/ct-server /usr/local/bin/ct-server user list | wc -l)" -eq 0 ]; then
  echo "Створіть адміна:  sudo -u ct CT_DATA=/var/lib/ct-server ct-server user add <логін> --name \"Ім'я\" --role admin"
fi
