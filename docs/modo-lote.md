# Modo lote (`browser_batch`): diseño

## Qué es
Hoy el agente da un paso por llamada: navega → espera respuesta → da clic → espera → escribe…
Cada vuelta cuesta 1–3 s de modelo aunque la acción en Chrome tarde 50–300 ms. Con el modo lote el
agente manda **varios pasos en una sola llamada** cuando ya sabe lo que sigue, y Ghosty los corre en
fila sin volver a preguntarle al modelo.

```json
browser_batch {
  "actions": [
    { "name": "navigate", "input": { "url": "https://tienda.com/admin/pedidos" } },
    { "name": "click",    "input": { "target": "#pendientes" } },
    { "name": "type",     "input": { "target": "input[name=q]", "text": "hoy", "submit": true } },
    { "name": "wait_for", "input": { "text": "resultados" } },
    { "name": "get_page_text", "input": {} }
  ]
}
```
→ 1 vuelta de modelo en vez de 5. Mismo patrón que `browser_batch` de Claude in Chrome y que el
«code mode» de Anthropic/Cloudflare (menos idas y vueltas = más rápido y menos tokens).

## Por qué lote declarativo y no «el agente escribe JS»
En MV3 el service worker no puede evaluar código arbitrario (`eval` prohibido por CSP de la tienda),
y correr JS del modelo dentro de tus sesiones abiertas rompe las garantías de la ficha (nunca
contraseñas, captcha lo hace la persona, confirmación en acciones sensibles). Un lote de llamadas a
las tools que ya existen hereda todas esas reglas gratis.

## Reglas (implementado)
- `actions`: 1–20 pasos `{name, input}` (contrato de `browser_batch` de Claude in Chrome); `input` es
  el de la tool suelta. `tabId` opcional para todo el lote. No se anida.
- Cada paso pasa por `runCommand` (`ext/background.js`): mismos topes, «Detener», avisos de login,
  captcha y pagos, y puerta de confirmación.
- **Se corta** en: error, `needs_confirmation`, captcha o 2FA, diálogo (de la página o nativo) o
  selector de archivos, y si la URL cambió / se abrió pestaña y el siguiente paso trae un ref
  (patrón de browser-use: un ref vale hasta que cambia la página; con `target` selector o `text`
  sigue). Los avisos de login y de términos/pagos NO cortan (la puerta ya frena lo irreversible) y
  se dicen una sola vez por lote.
- Sólo el último paso toma snapshot (`quietTabs` → `withSnapshot` regresa sólo el renglón), salvo
  que aparezca un diálogo. Respuesta: `Lote: N/M pasos en X ms` + un bloque por paso.
- Avance en vivo «paso 3/5: …» (mantiene viva la llamada MCP).

## Medido (`scripts/batch-e2e.mjs`, 7 pasos sobre `fixtures/banco.html`)
- Respuesta: 1,433 caracteres en lote vs 4,642 sueltos (−69 %).
- Tiempo en Chrome: igual (~4.7 s); lo que se ahorra son las 6 vueltas de modelo (1–3 s c/u).

