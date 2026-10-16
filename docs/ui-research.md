# UI de agentes en el navegador — investigación (16 oct 2026)

Fuentes: docs oficiales cuando hubo; si algo viene de reseñas o no se pudo confirmar, se dice.

## Claude in Chrome (Anthropic)
- Panel lateral que se abre con el ícono de la barra y "se queda visible mientras navegas"; en Max/Team ya es una sesión de Cowork (hay "Switch back to classic" en los tres puntos). [Get started](https://support.claude.com/en/articles/12012173-claude-in-chrome)
- Indicador oficial documentado: **grupo de pestañas propio con otro color**; puedes arrastrar tus pestañas al grupo para dárselas. Notificaciones cuando pide permiso o termina. [Using safely](https://support.claude.com/en/articles/12012173-using-claude-in-chrome-safely)
- Modos: "Automatically approve" (default, pausa sólo si necesita aprobación) y "Manually approve" (Allow/Deny por acción); el panel recuerda el modo. [Troubleshooting](https://support.claude.com/en/articles/12902405)
- Conexión con Claude Code: `claude --chrome`, native messaging host + login de la misma cuenta/organización; `/chrome` muestra "Status: Enabled / Extension: Installed", "Reconnect extension" y "Select browser…". El grupo de pestañas va ligado a la sesión y se cierra con `/clear`. Login/CAPTCHA → pausa y te lo pasa. [Claude Code + Chrome](https://code.claude.com/docs/en/chrome)
- Ajustes escondidos: permisos por sitio, atajos "/", grabar flujos, tareas programadas (reloj arriba a la derecha). **No confirmado** en las docs: borde brillante en la página ni botón "Stop" sobre la página (se ve en uso, pero no lo encontré documentado).

## ChatGPT Atlas agent mode (OpenAI; Operator quedó absorbido)
- Se lanza desde el panel "Ask ChatGPT" o el "+" de una pestaña nueva; el agente navega/clica/escribe en la pestaña y **reporta el progreso en el panel** con frases tipo "Opening the first result". [Simon Willison](https://simonwillison.net/2025/Oct/21/introducing-chatgpt-atlas/) · [guía allthings.how](https://allthings.how/chatgpt-atlas-agent-mode-macos-setup-controls-workflows/)
- Indicador: overlay de "destellos" sobre la página mientras actúa + **barra abajo con "Take control" y "Stop"**. [Simon Willison](https://simonwillison.net/2025/Oct/21/introducing-chatgpt-atlas/)
- Pausa sola en sitios sensibles (bancos); modo "logged out" sin tus cookies; toggle de visibilidad de la página en la barra de direcciones. [Help center](https://help.openai.com/en/articles/12628199) (403 al leerlo; datos vía guía).
- Operator (2025): "takeover mode" para contraseñas/pagos, sin capturas mientras tú escribes; confirmación antes de enviar/comprar; "watch mode" en sitios sensibles. [OpenAI](https://openai.com/blog/introducing-operator)
- TechSpot reporta que Atlas se apagó (agosto); no lo confirmé con OpenAI. [TechSpot](https://www.techspot.com/news/113093-chatgpt-atlas-lasted-less-than-year-but-ai.html)

## Perplexity Comet
- Asistente en "sidecar" (panel junto a la página) que ve la página actual. [TechCrunch](https://techcrunch.com/2025/07/09/perplexity-launches-comet-an-ai-powered-web-browser/)
- Actualización de transparencia: muestra **cuándo** actúa por ti y **qué acciones** toma; puedes detenerlo o darle guía a media tarea. [createwith (secundaria)](https://www.createwith.com/tool/perplexity/updates/perplexity-updates-comet-with-more-transparent-assistant-controls)
- Tres modos: navego yo / "browse once" / automático; pide permiso antes de login o compra. Toggle "Act for me" en Ajustes → Assistant → Browser Control. [guideflow](https://www.guideflow.com/tutorial/how-to-turn-off-assistant-browsing-in-perplexity)
- No confirmé dónde vive el botón de detener ni si marca la pestaña.

## Browserbase / Browser Use (nube)
- No son extensión del usuario: el navegador vive en la nube y el humano entra por un **Live View** (URL embebible en iframe) para 2FA, credenciales o pasos difíciles. [Browserbase Live View](https://docs.browserbase.com/features/live-view)
- Browser Use: takeover = checkpoint; `keepAlive`, el humano abre `live_view_url`, luego se reanuda la misma sesión. Recomiendan un botón **"Continue"** explícito y tratar la URL de live view **como credencial**. [Browser Use](https://docs.browser-use.com/tips/live-view/human-takeover)
- No encontré extensión oficial de Browser Use con panel lateral.

## MultiOn
- Extensión de Chrome Web Store; para modo local hay que abrir la configuración desde el menú de extensiones (no el ícono flotante en la página) y prender **"API Enabled"**. Tope `max_steps` (default 3). [CrewAI docs](https://docs.crewai.com/en/tools/automation/multiontool) · [MultiOn quick start](https://docs.multion.ai/get-started/quick-start)
- Tiene un ícono flotante sobre la página. No confirmé UI de detener ni indicador de pestaña.

## Playwright MCP Bridge (Microsoft)
- `--extension` conecta el MCP al Chrome/Edge abierto con tus sesiones. [playwright-mcp](https://github.com/microsoft/playwright-mcp)
- Por default **apruebas cada conexión**; en el primer uso se abre una página para **elegir qué pestaña** se conecta. [extension README](https://github.com/microsoft/playwright/tree/main/packages/extension)
- Para saltar el diálogo: copias `PLAYWRIGHT_MCP_EXTENSION_TOKEN` del popup/página de estado y lo pegas en el `env` del MCP; token único por perfil.
- Cada cliente tiene **su propio grupo de pestañas** y sólo ve ese grupo; arrastrar pestañas cambia el acceso. La página de estado lista conexiones y deja desconectarlas una por una.

## Manus Browser Operator
- Conexión: conector "My Browser" en Manus → instala extensión (Chrome/Edge). Cada tarea pide **"Authorize"** de un solo uso. [Docs](https://manus.im/docs/features/browser-operator)
- Abre una pestaña nueva en un **grupo de pestañas con el nombre de la tarea**. [Blog](https://manus.im/blog/manus-browser-operator)
- Tomar control = **clic dentro de la pestaña**; detener = **cerrar la pestaña**. Todo queda en bitácora.
- "Preferred browser": un Chrome autorizado como default para correr desde otra compu. No documentan popup ni ajustes de la extensión.

## Patrones que adoptamos para Ghosty
1. **Reposo amable**: el panel en reposo saluda con estado de conexión en lenguaje humano ("Conectado a tu Ghosty") y nada técnico; sin botones rojos.
2. **Actuando = paso humano + pestaña**: una línea viva tipo Atlas ("Abriendo el primer resultado…") con el título/favicon de la pestaña donde actúa.
3. **Grupo de pestañas propio**, con color y nombre de la tarea (Claude/Manus/Playwright); el grupo es la frontera de lo que Ghosty puede tocar.
4. **Indicador en la página** mientras actúa: overlay/borde sutil + barra inferior con **Detener** y **Tomar control** (Atlas). Sólo aparecen al actuar.
5. **Detener grande y único** en el panel durante la acción; cerrar la pestaña o hacer clic en ella también cuenta como detener/tomar control (Manus).
6. **Pausa y entrega** en login, CAPTCHA, pagos y sitios sensibles; Ghosty no mira mientras el usuario escribe la contraseña (Operator/Claude Code).
7. **Conexión con token enmascarado**: mostrar `••••abcd` con botón "Copiar comando" que lleva el token completo; aprobar cada conexión si no hay token (Playwright).
8. **Lista de conexiones** con "Desconectar" por cliente y "Reconectar" visible (Playwright status page + `/chrome`).
9. **Ajustes técnicos escondidos** tras engrane/tres puntos: modo de aprobación (auto/manual, recordado), permisos por sitio, perfil, logs. Lo de todos los días queda afuera.
10. **Notificación al terminar o al pedir permiso**, para que el usuario no tenga que vigilar el panel (Claude in Chrome).
