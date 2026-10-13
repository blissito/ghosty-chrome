#!/usr/bin/env bash
# Instala el host nativo `studio.ghosty.browser`. Fuente única del host: el paquete browser-mcp de
# ghosty-studio (packages/browser-mcp/native-host/); este script sólo lo llama, para que no haya dos
# copias que se desfasen. Uso: ./scripts/install-native-host.sh [extension-id …] [--dir <carpeta extra>]
set -euo pipefail
MCP="${MCP:-$HOME/ghosty-studio/packages/browser-mcp/bin/browser-mcp.mjs}"
[ -f "$MCP" ] || { echo "✗ no encuentro $MCP (pon MCP=ruta/a/browser-mcp.mjs)"; exit 1; }
exec node "$MCP" install-host "$@"
