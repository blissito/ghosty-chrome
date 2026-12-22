#!/usr/bin/env bash
# Chrome Web Store por API v2 (el panel no se puede operar con ninguna extensión).
#   store/publish.sh status    versión publicada y versión en revisión (sólo lee)
#   store/publish.sh submit    sube store/ghosty.zip y lo envía a revisión
# Config: ~/.config/ghosty-chrome-store.env. Sin llave en disco: gcloud pide un token corto a nombre de la cuenta de servicio.
set -euo pipefail
cd "$(dirname "$0")/.."
source "${CWS_ENV:-$HOME/.config/ghosty-chrome-store.env}"
API=https://chromewebstore.googleapis.com
ITEM="publishers/$CWS_PUBLISHER_ID/items/$CWS_ITEM_ID"
TOKEN=$(gcloud auth print-access-token --impersonate-service-account="$CWS_SERVICE_ACCOUNT" --scopes=https://www.googleapis.com/auth/chromewebstore 2>/dev/null) ||
  { echo "✗ gcloud no dio token: revisa 'gcloud auth login'"; exit 1; }
# El token va por stdin y no en los argumentos, para que no se vea en `ps`.
call() {
  local out code
  out=$(printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl -sS -K - -w '\n%{http_code}' "$@")
  code=${out##*$'\n'}; out=${out%$'\n'*}
  [ "$code" = 200 ] || { echo "✗ la tienda contestó $code: $(jq -r '.error.message // .' <<<"$out" 2>/dev/null || echo "$out")" >&2; return 1; }
  printf '%s' "$out"
}
status() { call "$API/v2/$ITEM:fetchStatus"; }
channel() { jq -r --arg k "$1" '.[$k] // empty | "\(.state) \([.distributionChannels[]?.crxVersion] | join(","))"'; }

case "${1:-status}" in
  status)
    s=$(status); echo "publicada: $(channel publishedItemRevisionStatus <<<"$s")"; echo "enviada:   $(channel submittedItemRevisionStatus <<<"$s")" ;;
  submit)
    v=$(cat store/VERSION); z=$(unzip -p store/ghosty.zip manifest.json | jq -r .version)
    [ "$v" = "$z" ] || { echo "✗ store/VERSION dice $v y el zip $z: corre make-build.py"; exit 1; }
    s=$(status)
    # Subir encima de una revisión en curso reinicia la fila: eso lo decide una persona.
    if [[ "$(channel submittedItemRevisionStatus <<<"$s")" == *PENDING* ]]; then echo "✗ ya hay una versión en revisión; no toco nada"; exit 1; fi
    r=$(call -X POST -T store/ghosty.zip "$API/upload/v2/$ITEM:upload"); st=$(jq -r .uploadState <<<"$r")
    for _ in $(seq 1 30); do [[ "$st" == *IN_PROGRESS* ]] || break; sleep 2; st=$(status | jq -r .lastAsyncUploadState); done
    [[ "$st" == *SUCCE* ]] || { echo "✗ la subida quedó en $st"; exit 1; }
    call -X POST -H 'content-type: application/json' -d '{}' "$API/v2/$ITEM:publish" | jq -r '"✓ '"$v"' enviada: \(.state)", (.warningInfo // empty | "avisos: \(tojson)")' ;;
  *) sed -n 2,5p "$0"; exit 1 ;;
esac
