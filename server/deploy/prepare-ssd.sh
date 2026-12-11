#!/bin/sh
# Підготовка SSD для даних журналу: розмітка, ext4 з міткою CT-DATA, постійне монтування в /srv/ct.
#   sudo sh prepare-ssd.sh                 — показати диски
#   sudo sh prepare-ssd.sh /dev/nvme0n1    — підготувати цей диск (УСЕ НА НЬОМУ БУДЕ СТЕРТО)
# Уже підготовлений диск (мітка CT-DATA) не стирається — лише додається монтування.
set -eu
[ "$(id -u)" -eq 0 ] || { echo "Запустіть через sudo"; exit 1; }
MNT=/srv/ct
ROOTDEV=$(lsblk -no PKNAME "$(findmnt -n -o SOURCE /)" 2>/dev/null || true)

if [ $# -eq 0 ]; then
  echo "Диски (системний — той, де «/» і /boot/firmware; дані журналу мають бути НЕ на ньому):"
  lsblk -o NAME,SIZE,MODEL,TRAN,FSTYPE,LABEL,MOUNTPOINTS
  echo; echo "Далі: sudo sh prepare-ssd.sh /dev/<диск>   (напр. /dev/nvme0n1 або /dev/sda)"
  exit 0
fi

DEV=$1
[ -b "$DEV" ] || { echo "$DEV — не диск"; exit 1; }
[ "$(lsblk -dno TYPE "$DEV")" = "disk" ] || { echo "$DEV — це розділ; вкажіть весь диск (напр. /dev/nvme0n1, а не /dev/nvme0n1p1)"; exit 1; }
NAME=$(basename "$DEV")
[ "$NAME" != "$ROOTDEV" ] || { echo "$DEV — системний диск (на ньому працює система). Його не можна"; exit 1; }
if lsblk -no MOUNTPOINTS "$DEV" | grep -q .; then
  if lsblk -no LABEL "$DEV" | grep -qx CT-DATA && findmnt -n "$MNT" >/dev/null; then echo "Диск уже підготовлений і змонтований у $MNT."; exit 0; fi
  echo "$DEV зараз використовується (змонтований). Від'єднайте його: sudo umount …"; exit 1
fi

PART=$(lsblk -nlpo NAME,LABEL "$DEV" | awk '$2=="CT-DATA"{print $1; exit}')
if [ -z "$PART" ]; then
  MODEL=$(lsblk -dno MODEL "$DEV" | sed 's/ *$//'); [ -n "$MODEL" ] || MODEL=$NAME
  echo "УВАГА: усе на диску $DEV ($MODEL, $(lsblk -dno SIZE "$DEV")) буде стерто без можливості відновлення."
  printf "Для підтвердження введіть назву диска (%s): " "$MODEL"; read -r ans
  [ "$ans" = "$MODEL" ] || { echo "Не збігається — нічого не змінено."; exit 1; }
  wipefs -a "$DEV" >/dev/null
  printf 'label: gpt\ntype=linux\n' | sfdisk --quiet "$DEV"
  udevadm settle
  PART=$(lsblk -nlpo NAME,TYPE "$DEV" | awk '$2=="part"{print $1; exit}')
  # ext4: найстійкіша до раптового вимкнення світла; -m 1 — 1% запасу для системи замість 5%
  mkfs.ext4 -F -q -L CT-DATA -m 1 "$PART"
  udevadm settle
fi
UUID=$(blkid -s UUID -o value "$PART")
mkdir -p "$MNT"
if ! grep -q "$UUID" /etc/fstab; then
  cp /etc/fstab /etc/fstab.before-ct
  # nofail — Pi завантажиться й без SSD (служби журналу тоді не стартують); noatime — менше записів
  echo "UUID=$UUID  $MNT  ext4  defaults,noatime,nofail,x-systemd.device-timeout=30s  0  2" >> /etc/fstab
  systemctl daemon-reload
fi
mount "$MNT"
mkdir -p "$MNT/data"
systemctl enable --now fstrim.timer >/dev/null 2>&1 || true
echo "Готово: SSD змонтовано в $MNT (вільно $(df -h --output=avail "$MNT" | tail -1 | tr -d ' ')). Далі: sudo sh install.sh"
