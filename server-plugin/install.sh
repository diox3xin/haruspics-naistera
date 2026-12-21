#!/usr/bin/env bash
set -euo pipefail

ST_DIR="${ST_DIR:-/root/SillyTavern}"
CONFIG_FILE="$ST_DIR/config.yaml"
PLUGIN_DIR="$ST_DIR/plugins/harupics-mixmedia"
PLUGIN_URL="https://raw.githubusercontent.com/diox3xin/haruspics-naistera/fusion-2.0-combined/server-plugin/harupics-mixmedia/index.js"

if [[ ! -f "$CONFIG_FILE" ]]; then
  echo "Не найден $CONFIG_FILE. Укажите правильный путь через ST_DIR=/путь/к/SillyTavern."
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "Для безопасного изменения config.yaml нужен python3."
  exit 1
fi

mkdir -p "$PLUGIN_DIR"
curl -fsSL "$PLUGIN_URL" -o "$PLUGIN_DIR/index.tmp.js"
curl -fsSL "https://raw.githubusercontent.com/diox3xin/haruspics-naistera/fusion-2.0-combined/server-plugin/harupics-mixmedia/package.json" -o "$PLUGIN_DIR/package.json"
node --check "$PLUGIN_DIR/index.tmp.js"
mv "$PLUGIN_DIR/index.tmp.js" "$PLUGIN_DIR/index.js"

python3 - "$CONFIG_FILE" <<'PY'
import pathlib, re, sys
p = pathlib.Path(sys.argv[1])
text = p.read_text(encoding="utf-8")
pattern = re.compile(r"(?m)^enableServerPlugins\s*:\s*.*$")
if pattern.search(text):
    text = pattern.sub("enableServerPlugins: true", text, count=1)
else:
    text = text.rstrip() + "\n\nenableServerPlugins: true\n"
p.write_text(text, encoding="utf-8")
PY

echo "Harupics MixMedia Bridge установлен."
echo "Перезапускаю SillyTavern..."
systemctl restart sillytavern
sleep 2
if systemctl is-active --quiet sillytavern; then
  echo "Готово: SillyTavern запущен, серверный мост установлен."
else
  echo "SillyTavern не запустился. Проверьте: systemctl status sillytavern"
  exit 1
fi
