#!/usr/bin/env bash
set -euo pipefail
REPO_BASE="https://raw.githubusercontent.com/diox3xin/haruspics-naistera/fusion-2.0-combined/server-plugin"
ST_DIR="\${ST_DIR:-}"
if [[ -z "$ST_DIR" ]]; then
  for candidate in "$PWD" "$HOME/SillyTavern" "/root/SillyTavern" "/opt/SillyTavern"; do
    if [[ -f "$candidate/config.yaml" ]]; then ST_DIR="$candidate"; break; fi
  done
fi
if [[ -z "$ST_DIR" || ! -f "$ST_DIR/config.yaml" ]]; then
  echo "Не удалось найти config.yaml. Укажите путь: ST_DIR=/путь/к/SillyTavern bash install.sh"
  exit 1
fi
CONFIG_FILE="$ST_DIR/config.yaml"
PLUGIN_DIR="$ST_DIR/plugins/harupics-mixmedia"
STAMP="$(date +%Y%m%d-%H%M%S)"
command -v python3 >/dev/null 2>&1 || { echo "Нужен python3."; exit 1; }
command -v curl >/dev/null 2>&1 || { echo "Нужен curl."; exit 1; }
mkdir -p "$PLUGIN_DIR"
TMP_INDEX="$PLUGIN_DIR/index.tmp.js"
TMP_PACKAGE="$PLUGIN_DIR/package.tmp.json"
trap 'rm -f "$TMP_INDEX" "$TMP_PACKAGE"' EXIT
curl -fsSL "$REPO_BASE/harupics-mixmedia/index.js" -o "$TMP_INDEX"
curl -fsSL "$REPO_BASE/harupics-mixmedia/package.json" -o "$TMP_PACKAGE"
if command -v node >/dev/null 2>&1; then node --check "$TMP_INDEX"; fi
[[ ! -f "$PLUGIN_DIR/index.js" ]] || cp "$PLUGIN_DIR/index.js" "$PLUGIN_DIR/index.js.backup-$STAMP"
mv "$TMP_INDEX" "$PLUGIN_DIR/index.js"
mv "$TMP_PACKAGE" "$PLUGIN_DIR/package.json"
cp "$CONFIG_FILE" "$CONFIG_FILE.harupics-backup-$STAMP"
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
echo "Harupics MixMedia Bridge установлен в: $PLUGIN_DIR"
echo "Резервная копия config.yaml: $CONFIG_FILE.harupics-backup-$STAMP"
SERVICE=""
for candidate in sillytavern sillytavern@default; do
  if systemctl list-unit-files "$candidate.service" --no-legend 2>/dev/null | grep -q "$candidate.service"; then SERVICE="$candidate"; break; fi
done
if [[ -n "$SERVICE" ]]; then
  echo "Перезапускаю службу $SERVICE..."
  systemctl restart "$SERVICE"
  sleep 2
  if systemctl is-active --quiet "$SERVICE"; then
    echo "Готово: SillyTavern запущен, серверный мост установлен."
  else
    echo "Служба не запустилась. Проверьте: systemctl status $SERVICE"
    exit 1
  fi
else
  echo "Служба systemd не найдена. Перезапустите SillyTavern вручную."
fi
