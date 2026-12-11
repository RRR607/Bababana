#!/bin/sh
# Повне встановлення журналу КТ на Raspberry Pi 5 однією командою (з теки, де лежать ct-server і цей скрипт):
#     sudo sh setup.sh
# Питає лише логін/пароль адміністратора та вхід у Tailscale. Нічого не стирає й дисків не чіпає.
# Можна запускати повторно — зроблене пропускається (так само встановлюється й нова версія програми).
#
# Без SSD (тест): дані журналу на microSD разом із системою. Карта зношується від постійних записів
# і може пошкодитись — лише для перевірки, не для щоденної роботи.
set -eu
cd "$(dirname "$0")"
[ "$(id -u)" -eq 0 ] || exec sudo sh "$0" "$@"

DATA=/srv/ct/data
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
ask() { printf '%s ' "$1" >/dev/tty; read -r REPLY </dev/tty; }
# пароль — без відображення на екрані
askpw() { printf '%s ' "$1" >/dev/tty; stty -echo </dev/tty; read -r REPLY </dev/tty; stty echo </dev/tty; printf '\n' >/dev/tty; }

[ -f ./ct-server ] || { echo "Поруч немає файлу ct-server — запускайте з розпакованої теки ct-server-pi."; exit 1; }
[ "$(uname -m)" = "aarch64" ] || { echo "Це не 64-бітна система ARM ($(uname -m)). Потрібна Raspberry Pi OS (64-bit)."; exit 1; }

say "1/6  Оновлення системи (кілька хвилин)"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get -y -qq full-upgrade >/dev/null
apt-get install -y -qq curl >/dev/null

say "2/6  Годинник: Київ, звірка з інтернетом"
timedatectl set-timezone Europe/Kyiv 2>/dev/null || true
timedatectl set-ntp true 2>/dev/null || true

say "3/6  Де зберігати дані журналу"
# Якщо SSD уже підготовлено окремо (prepare-ssd.sh) і змонтовано в /srv/ct — дані там; інакше — на microSD (тест).
ONSD=0
if findmnt -n /srv/ct >/dev/null 2>&1; then
  echo "SSD змонтовано в /srv/ct — дані журналу будуть на ньому."
else
  echo "SSD немає — дані журналу будуть на microSD (тестовий режим)."
  ONSD=1
fi

say "4/6  Встановлення сервера журналу (LibreOffice для PDF — кілька хвилин)"
if [ "$ONSD" -eq 1 ]; then
  mkdir -p /srv/ct
  CT_ALLOW_ROOT_DATA=1 sh ./install.sh ./ct-server
else
  sh ./install.sh ./ct-server
fi

say "5/6  Адміністратор журналу"
CTU() { sudo -u ct env CT_DATA="$DATA" /usr/local/bin/ct-server "$@"; }
if [ "$(CTU user list | wc -l)" -eq 0 ]; then
  while :; do
    ask "Логін адміністратора (латиницею, напр. admin):"; LOGIN=$REPLY
    ask "Ім'я та прізвище:"; NAME=$REPLY
    askpw "Пароль (щонайменше 8 символів):"; PW=$REPLY
    askpw "Пароль ще раз:"
    if [ "$PW" != "$REPLY" ]; then echo "Паролі не збігаються — ще раз."; continue; fi
    # програма бере пароль зі змінної CT_PASSWORD (служба ct не має доступу до вашого термінала)
    if sudo -u ct env CT_DATA="$DATA" CT_PASSWORD="$PW" /usr/local/bin/ct-server user add "$LOGIN" --name "$NAME" --role admin; then break; fi
    echo "Не вдалося (див. причину вище) — ще раз."
  done
  PW=""
else
  echo "Користувачі вже є — пропускаю."
fi

say "6/6  Доступ з комп'ютерів клініки (Tailscale)"
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh
fi
if ! tailscale status >/dev/null 2>&1; then
  echo "Зараз з'явиться посилання — відкрийте його на будь-якому пристрої й увійдіть у свій обліковий запис Tailscale."
  tailscale up
fi
echo "Вмикаю доступ до журналу через Tailscale (tailscale serve)."
echo "Якщо нижче з'явиться посилання «Serve is not enabled… visit: https://login.tailscale.com/…» — відкрийте його"
echo "в браузері, натисніть увімкнути (HTTPS / Serve) — і скрипт продовжить сам."
tailscale serve --bg 8080
URL=$(tailscale serve status 2>/dev/null | grep -o 'https://[^ ]*' | head -1 || true)
[ -n "$URL" ] || URL="(адресу покаже команда: tailscale serve status)"

say "Готово"
echo "Журнал: $URL"
echo "На кожному ПК лікарів встановіть Tailscale (tailscale.com/download) і увійдіть у ту саму мережу."
echo "Далі в журналі як адміністратор: меню ☰ → «🔑 Пароль на видалення»."
echo "Лікарі: sudo -u ct CT_DATA=$DATA ct-server user add <логін> --name \"Ім'я Прізвище\""
if [ "$ONSD" -eq 1 ]; then
  echo "УВАГА: дані зараз на microSD (тест), не для щоденної роботи."
fi
exit 0
