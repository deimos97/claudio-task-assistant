# Backend: BD, copias y chat con Haiku

Lee esto si vas a: cambiar el esquema de la BD, restaurar una copia, tocar el chat o sus herramientas, o configurar la clave de Anthropic.

## Datos (fuera del repo)

| Qué | Dónde |
|---|---|
| BD de dev / prod | `~/.claudio/dev/claudio.db` · `~/.claudio/prod/claudio.db` |
| Copias | `~/.claudio/<entorno>/backups/claudio-<UTC>-auto.db` (al arrancar y cada 24 h; se guardan 14) y `…-pre-migracion-N.db` (antes de cada migración; no se borran) |
| Clave de Anthropic | `~/.claudio/anthropic-key` (`chmod 600`), común a dev y prod. Si existe `ANTHROPIC_API_KEY` en el entorno, gana esa |

Se pueden mover con `CLAUDIO_HOME` (todo) o `CLAUDIO_DATA_DIR` (solo los datos de un entorno).

### Poner la clave (Javier)

Copia la clave de console.anthropic.com al portapapeles y:

```bash
mkdir -p ~/.claudio && chmod 700 ~/.claudio && (umask 077; pbpaste > ~/.claudio/anthropic-key)
```

Así no queda en el historial de la shell. Comprobar: `curl -s localhost:3111/api/health` → `"chat": true`. Si se cambia la clave, reiniciar el servicio (el cliente se crea una vez).

### Restaurar una copia

```bash
launchctl bootout gui/$(id -u)/com.deimos97.claudio.prod
cp ~/.claudio/prod/claudio.db ~/.claudio/prod/claudio-antes-de-restaurar.db
cp ~/.claudio/prod/backups/<copia>.db ~/.claudio/prod/claudio.db && rm -f ~/.claudio/prod/claudio.db-wal ~/.claudio/prod/claudio.db-shm
scripts/install-agent.sh prod
```

## Migraciones

- Ficheros `server/migrations/NNN_nombre.sql`; la versión aplicada está en `PRAGMA user_version`.
- Se aplican solas al arrancar, en transacción y tras una copia `pre-migracion-N`. En dev al guardar (por `--watch`), en prod al desplegar.
- Nunca editar una migración ya aplicada: crear la siguiente.

## Fechas

Todo en **hora local de Madrid** como texto que ordena bien: `"YYYY-MM-DD"` (todo el día) o `"YYYY-MM-DDTHH:MM"`. Así el modelo no hace cuentas de zonas horarias. Los sellos internos (`created_at`, `done_at`) van en UTC ISO.

## Chat (`server/chat.ts`)

- Modelo `claude-haiku-5-5` con `effort: "low"`; bucle manual de herramientas (máx. 8 llamadas por turno).
- Herramientas:
  - Agenda: `list_items`, `create_item`, `update_item`, `complete_item`, `delete_item` (con `category`, `owner`, `priority` y, en tareas, `start_at`: desde cuándo avisar; antes no salen en "Próximo" pero Claudio sí las ve).
  - Listas: `list_add` (crea la lista si no existe; no duplica lo pendiente), `list_check`, `list_edit`, `list_remove`, `list_clear`.
  - Mantenimiento: `create_routine`, `update_routine`, `routine_done`, `routine_history`, `delete_routine`, `log_reading`.
  - Pantalla: `show` (ver `docs/interfaz.md`).
  - Apps de casa: las de cada app (`finance_*`…), que se piden y ejecutan por HTTP (`server/modules.ts`, ver `docs/modulos.md`). Su resumen va también en la foto del estado.
  - Un error de validación vuelve al modelo como `tool_result` con `is_error`, para que lo corrija o lo diga.
- Una sola conversación para todas las pantallas; los turnos se atienden de uno en uno. Se guardan solo el texto del usuario y la respuesta final (`chat_messages`); el contexto son los últimos 20 mensajes **de las últimas 3 horas**.
- En cada turno se le da **una foto del estado con ids** (bloque dinámico del `system`, detrás de la parte en caché): agenda pendiente, rutinas con su próxima fecha, listas con sus entradas pendientes, contadores con su ritmo, categorías en uso y el tiempo. Contesta con ella sin llamar a `list_items`, y sabe los ids para cambiar cosas.
- **Quién habla:** `POST /api/chat` acepta `who` (`javier`/`ana`). Va en el bloque dinámico ("Te habla: Ana") y se guarda en `chat_messages.who`; en el historial, cada mensaje de usuario lleva delante `[Ana]` o `[Javier]`.
- La fecha y hora actual van en un segundo bloque del `system`, después del prompt fijo (que lleva `cache_control`).

## Rutinas (motor de mantenimiento, `server/routines.ts`)

- Una rutina vence **por tiempo** (`every_days` desde `last_done_at`), **por uso** (`every_amount` del contador desde `last_done_value`) o **lo primero**. La próxima fecha se calcula al leer, no se guarda.
- Ritmo de uso = (última lectura − primera del último año) / días entre ellas. Con él se proyecta el día en que el contador llega al objetivo. Con menos de dos lecturas no hay fecha por uso.
- Nunca hecha (`last_done_at` vacío) y por tiempo → toca hoy.
- `routine_done` apunta en `routine_log` y actualiza `last_done_*` (no retrocede si se apunta una vez anterior). Si se dice el valor del contador, también cuenta como lectura; si no, se usa el estimado.
- Activos y contadores se crean solos la primera vez que se nombran (`asset` + `unit`).
- Cada rutina trae `progress` (parte del ciclo pasada: 0 recién hecha, 1 toca) y `cycle` ("día 3 de 5"), para el anillo del panel.

## Citas pasadas

Un evento sin `done_at` sigue saliendo 30 días después de pasar (`PAST_EVENT_DAYS` en `server/items.ts`), en rojo y con aviso "¿Lo tuviste?". `complete_item` sirve para tareas y para citas.

## Streaming

`chat(text, who, onText)` usa `messages.stream()` en cada paso del bucle de herramientas y va pasando el texto según llega. La respuesta final es todo el texto del turno (también el que escribe antes de usar una herramienta), unido con espacios. El log dice `chat: <ms> (primer texto <ms>)`.

## Gasto

Cada llamada al modelo se apunta en `api_usage` (tokens y coste en USD con los precios de Haiku 5.5: 0,10 $/M entrada, 0,50 $/M salida, caché a 0,1×) y el log del servicio dice `chat: <ms>, $<coste>` por turno.

Medido el 2026-11-18 con 8 órdenes de prueba (crear, mover, completar, borrar, preguntar): **0,0027 $ en total**, de 0,00007 $ a 0,0009 $ por mensaje (media 0,00034 $). El prompt fijo y las herramientas (~1.570 tokens) salen de la caché. 30 mensajes al día ≈ 0,30 $/mes. Whisper y la voz son locales: coste cero.

Con listas, rutinas y `show` (2026-11-18, 6 órdenes de prueba): ~0,001 $ por mensaje, porque hay más herramientas y la foto del estado es más larga. 30 mensajes al día ≈ 1 $/mes.

## API

| Ruta | Qué hace |
|---|---|
| `GET /api/health` | `{ok, env, version, chat, deploy}`; `chat` = hay clave; `deploy` = último despliegue automático (`{ok, commit, at}`) |
| `GET /api/upcoming` | tareas abiertas (vencidas incluidas) y eventos sin marcar (los pasados, hasta 30 días) |
| `GET /api/view?spec={…}` | lo que enseña el panel; sin `spec`, "Próximo" (eventos, tareas y rutinas de los próximos 14 días) |
| `POST /api/items/:id/done` | tarea hecha o cita tenida (`{"done": false}` la reabre) |
| `POST /api/routines/:id/done` | rutina hecha hoy (o `{done_at, value}`) |
| `GET /api/nudges` · `POST /api/nudges/seen` | avisos pendientes · `{key}` lo quita por hoy |
| `GET /api/items?done=1` · `POST /api/items` · `POST /api/items/:id` · `DELETE /api/items/:id` | gestión de citas y tareas (crear, cambiar solo lo que se envía, borrar) |
| `GET /api/lists` · `POST /api/lists/entries` · `POST /api/lists/clear` | listas con sus entradas · `{list, entries}` · `{list, whole?}` |
| `POST /api/entries/:id` · `DELETE /api/entries/:id` | cambiar o borrar una entrada |
| `GET /api/routines` · `POST /api/routines` · `POST /api/routines/:id` · `DELETE /api/routines/:id` | gestión de rutinas |
| `POST /api/entries/:id/done` | tacha una entrada de lista (`{"done": false}` la destacha) |
| `GET /api/weather` | tiempo ahora, hoy y mañana en Barajas (Open-Meteo, caché 15 min; `CLAUDIO_LAT`/`LON`/`PLACE` para cambiarlo) |
| `GET /api/chat` · `POST /api/chat` | últimos 30 mensajes · `{text, who?}` → `{reply, changed, view}`. Con `Accept: application/x-ndjson`, en trozos: `{"t":"text","d"}` según escribe el modelo y al final `{"t":"done",reply,changed,view}` o `{"t":"error",error}` |
| `POST /api/tts` | `{text, who?, context?}` → audio; `context` (la respuesta hasta esa frase) decide el idioma |
| `GET /api/usage` | gasto de la API de Anthropic: hoy, este mes y total (llamadas, tokens, USD) |
| `GET /api/stream` | SSE: `items` (cambió algo), `chat` (mensaje nuevo), `show` (Claudio enseña una vista), `ping` cada 25 s |

Los POST exigen `Content-Type: application/json` (protección CSRF).

## Monkey noises

- **Cada reinicio de dev hace una copia** (`--watch` reinicia al guardar): por eso solo se guardan las 14 últimas `-auto`.
- **Sin clave, el chat responde 503** con un mensaje claro y el campo de texto dice "Falta la clave de Anthropic".
- **El historial solo lleva texto, sin las llamadas a herramientas**: el modelo veía respuestas como "tienes X" sin ninguna consulta detrás y acababa "confesando" que no había mirado la lista (2026-11-18). Se arregló dándole la agenda en cada turno y diciéndole en el prompt que las herramientas de turnos pasados sí se ejecutaron.
- **Cambios hechos desde otro proceso** (un script con `node`) escriben en la BD pero no avisan a las pantallas: el bus de avisos vive dentro del servidor.
