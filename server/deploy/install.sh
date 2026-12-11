#!/bin/sh
# Встановлення або оновлення ct-server на Raspberry Pi (Raspberry Pi OS Lite, 64-bit).
# Запуск із теки, де лежить файл ct-server:   sudo sh install.sh
# Дані журналу — на SSD (типово /srv/ct/data; SSD готує deploy/prepare-ssd.sh). Інша тека: sudo CT_DATA=… sh install.sh
set -eu

DATA=${CT_DATA:-/srv/ct/data}

BIN=${1:-./ct-server}
[ "$(id -u)" -eq 0 ] || { echo "Запустіть через sudo"; exit 1; }
[ -f "$BIN" ] || { echo "Не знайдено $BIN — покладіть файл ct-server поруч зі скриптом"; exit 1; }
[ "$(uname -m)" = "aarch64" ] || echo "Увага: система $(uname -m), а збірка для aarch64 (Raspberry Pi 5)"

# LibreOffice (без графічної частини) для перетворення протоколів DOCX → PDF і шрифти, метрично сумісні з Word
if ! command -v soffice >/dev/null 2>&1; then
  echo "Встановлюю LibreOffice для PDF (кілька хвилин)…"
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends libreoffice-writer-nogui \
    fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea fonts-dejavu-core >/dev/null
fi
# Для резервних копій і дисків: розмітка (sfdisk), btrfs, здоров'я дисків (smartctl)
for c in sfdisk mkfs.btrfs smartctl; do
  command -v $c >/dev/null 2>&1 || { apt-get install -y -qq --no-install-recommends fdisk btrfs-progs smartmontools >/dev/null; break; }
done

# ── дані — лише на SSD, не на SD-карті з системою ──
PARENT=$(dirname "$DATA")
[ -d "$PARENT" ] || { echo "Немає теки $PARENT. Спершу підготуйте й змонтуйте SSD: sudo sh prepare-ssd.sh"; exit 1; }
MNT=$(findmnt -n -o TARGET -T "$PARENT")
if [ "$MNT" = "/" ] && [ "${CT_ALLOW_ROOT_DATA:-0}" != 1 ]; then
  echo "Тека даних $DATA — на SD-карті разом із системою."
  echo "Спершу підготуйте й змонтуйте SSD: sudo sh prepare-ssd.sh (або вкажіть CT_DATA=<тека на SSD>)."
  exit 1
fi
ROOTFLAG=""; [ "$MNT" = "/" ] && ROOTFLAG="--allow-root-disk"

id ct >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin ct
install -d -o ct -g ct -m 750 "$DATA" "$DATA/backups"

# Перед оновленням — знімок бази, і попередня версія програми лишається для відкату.
if [ -f /usr/local/bin/ct-server ] && [ -f "$DATA/journal.db" ]; then
  SNAP=$DATA/backups/before-update-$(date +%Y%m%d-%H%M%S).db
  sudo -u ct CT_DATA="$DATA" /usr/local/bin/ct-server backup "$SNAP" && echo "Знімок бази: $SNAP"
  cp /usr/local/bin/ct-server /usr/local/bin/ct-server.prev
  # лишаємо 10 останніх знімків
  ls -1t "$DATA"/backups/before-update-*.db 2>/dev/null | tail -n +11 | xargs -r rm -f
fi

install -m 755 "$BIN" /usr/local/bin/ct-server.new
mv /usr/local/bin/ct-server.new /usr/local/bin/ct-server
install -m 644 "$(dirname "$0")/ct-server.service" /etc/systemd/system/ct-server.service
install -m 644 "$(dirname "$0")/ct-helper.service" /etc/systemd/system/ct-helper.service
install -d -m 755 /mnt/ct-backup
# позначка диска даних: без неї сервер не запуститься (захист від порожньої теки на SD, якщо SSD не змонтовано)
sudo -u ct /usr/local/bin/ct-server --data "$DATA" init-data $ROOTFLAG
# теку даних і її диск — службам; служби стартують лише після того, як SSD змонтовано
for svc in ct-server ct-helper; do
  install -d /etc/systemd/system/$svc.service.d
  {
    echo "# створено install.sh — тека даних журналу"
    echo "[Unit]"; echo "RequiresMountsFor=$DATA"
    echo "[Service]"; echo "Environment=CT_DATA=$DATA"
    [ $svc = ct-server ] && echo "ReadWritePaths=$DATA"
  } > /etc/systemd/system/$svc.service.d/data.conf
done

# ── обслуговування носіїв ──
# SSD: TRIM раз на тиждень (швидкість і довговічність)
systemctl enable --now fstrim.timer >/dev/null 2>&1 || true
# SD-карта: журнали системи не більше 100 МБ — менше записів на карту
install -d /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=100M\n' > /etc/systemd/journald.conf.d/ct-sd.conf
systemctl restart systemd-journald 2>/dev/null || true
if swapon --show=NAME --noheadings 2>/dev/null | grep -q '^/var\|^/swap'; then
  echo "Порада: файл підкачки лежить на SD-карті й зношує її. Pi 5 з 8 ГБ він не потрібен: sudo dphys-swapfile swapoff && sudo systemctl disable dphys-swapfile"
fi
systemctl daemon-reload
systemctl enable ct-helper ct-server >/dev/null 2>&1
systemctl restart ct-helper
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
# Нічні копії прибираються лише після звірки годинника з інтернетом (systemd-timesyncd)
timedatectl show -p NTP --value 2>/dev/null | grep -q yes || echo "Увімкніть звірку годинника з інтернетом: sudo timedatectl set-ntp true (без неї старі нічні копії не прибиратимуться)"
if command -v tailscale >/dev/null 2>&1; then
  tailscale serve status 2>/dev/null | grep -q 8080 || echo "Увімкніть доступ для пристроїв Tailscale:  sudo tailscale serve --bg 8080"
  if tailscale funnel status 2>/dev/null | grep -qi "funnel on"; then echo "УВАГА: увімкнено Tailscale Funnel (доступ з інтернету). Сервер усе одно відхиляє такі запити; вимкнути: sudo tailscale funnel reset"; fi
else
  echo "Tailscale не встановлено: curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up && sudo tailscale serve --bg 8080"
fi
if [ "$(sudo -u ct CT_DATA="$DATA" /usr/local/bin/ct-server user list | wc -l)" -eq 0 ]; then
  echo "Створіть адміна:  sudo -u ct CT_DATA=$DATA ct-server user add <логін> --name \"Ім'я\" --role admin"
fi
if [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" != "yes" ]; then
  echo "Увага: годинник не синхронізовано з інтернетом. Для Pi 5 варто поставити батарейку годинника (RTC), щоб після вимкнення світла без інтернету час був правильний."
fi
