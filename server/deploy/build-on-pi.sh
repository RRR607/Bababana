#!/bin/sh
# Зібрати ct-server на самому Raspberry Pi (без GitHub) і встановити.
# Запуск з теки server/ репозиторію:   sh deploy/build-on-pi.sh
# Перший раз ставить інструменти збірки (Rust) і збирає ~20–40 хв; наступні збірки — кілька хвилин.
set -eu
cd "$(dirname "$0")/.."

[ "$(uname -m)" = "aarch64" ] || echo "Увага: це не 64-бітна система ARM ($(uname -m)) — програма буде для неї, а не для Pi"

if ! command -v cc >/dev/null 2>&1 || ! command -v pkg-config >/dev/null 2>&1; then
  echo "Встановлюю інструменти збірки…"
  sudo apt-get update -qq
  sudo apt-get install -y -qq build-essential pkg-config curl >/dev/null
fi
if ! command -v cargo >/dev/null 2>&1; then
  if [ -x "$HOME/.cargo/bin/cargo" ]; then
    PATH="$HOME/.cargo/bin:$PATH"
  else
    echo "Встановлюю Rust (rustup)…"
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
    PATH="$HOME/.cargo/bin:$PATH"
  fi
fi

echo "Збираю ct-server (перший раз довго — Pi при цьому гріється, це нормально)…"
# по 2 потоки: на Pi 5 з 8 ГБ вистачить пам'яті й не перегріється
cargo build --release --jobs 2

mkdir -p dist/ct-server
cp target/release/ct-server deploy/*.service deploy/install.sh deploy/prepare-ssd.sh dist/ct-server/
echo "Готово: $(./target/release/ct-server --version). Встановлюю…"
cd dist/ct-server && sudo sh install.sh ./ct-server
