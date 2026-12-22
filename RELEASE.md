# Protocolo de updates de Ghosty para Chrome

Una sola fuente de verdad por cosa. Nadie (persona ni agente) escribe una versión o una copia a mano:
se lee de la fuente y se imita.

| Qué | Fuente única | Quién la lee |
|---|---|---|
| Versión de tienda | `store/VERSION` | `store/make-build.py` |
| Host nativo | `~/ghosty-studio/packages/browser-mcp/native-host/ghosty-native-host.mjs` | `install-host` del paquete; `scripts/install-native-host.sh` sólo lo llama |
| Protocolo con gs | `GHOSTY_BROWSER_PROTOCOL` en `ext/background.js` | gs (`app/lib/browser-relay.server.ts`) |
| Docs públicos | `ghosty-studio/app/docs/{es/navegador,en/browser}.md` | README sólo enlaza |

`ext/manifest.json` lleva la misma versión que `store/VERSION`: la escribe `make-build.py`, nadie la edita a mano. Tienda y desarrollo se distinguen por `channel` y `build` en `browser_status` (y el panel dice «· desarrollo»).

## Envío nuevo a la tienda
1. Ver en la ficha (Panel del desarrollador → Paquete) la versión publicada y si hay una en revisión.
   Si `store/VERSION` no es mayor que la publicada, se corrige `store/VERSION` primero.
2. Bancos en verde: `node scripts/sessions-e2e.mjs`, `node scripts/batch-e2e.mjs`,
   `node scripts/background-tabs-e2e.mjs`.
3. `python3 store/make-build.py --bump` → sube el parche en `store/VERSION` y arma `store/ghosty.zip`.
   (Sin `--bump` sólo rearma la misma versión, p. ej. para corregir el zip antes de enviarlo.)
4. Commit en el mismo momento: `store/VERSION` + código + docs. El repo siempre coincide con lo enviado.
5. `store/publish.sh submit` sube el zip y lo envía a revisión; `store/publish.sh status` dice la versión publicada y
   la enviada. Si ya hay una en revisión, no la toca. Usa una cuenta de servicio (config fuera del repo).
   A mano, si la API falla: la persona sube el zip y da «Enviar a revisión» (ninguna extensión puede tocar la Web Store).
   Si hay una revisión en curso, cancelarla reinicia la fila: decidirlo antes.
6. Si se tocó el host nativo: publicar `@ghostystudio/browser-mcp` (subir `version` en su
   `package.json`) para que llegue a todos; sin eso sólo se nota en la máquina de desarrollo.
7. Si cambió algo visible para el agente o la persona: docs es/en en ghosty-studio, README de
   browser-mcp y la skill `public/skills/ghosty-browser/SKILL.md` (subir su `version`); push a main
   de ghosty-studio = deploy, y luego `npm run skills:publish` (es manual).
8. Nota: /c no usa browser-mcp (habla con la extensión por el relay de gs); a /c le llegan los
   cambios con la extensión nueva, a la terminal con browser-mcp nuevo.
