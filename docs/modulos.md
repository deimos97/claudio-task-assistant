# Apps de casa (módulos): finanzas, fitness…

Lee esto si vas a: conectar otra app a Claudio, cambiar cómo Claudio usa sus datos o depurar por qué no ve una app.

## Idea (decidida el 2026-12-14)

Cada app de casa tiene su repo, su BD, su web (`<app>.hotwheelsandbids.com`, con el login del portal) y sus migraciones. **Claudio no lee sus tablas.** Les pregunta por HTTP en `127.0.0.1` con un contrato común, así que una app caída o un cambio de esquema en ella no rompen a Claudio.

| App | Repo | dev | prod |
|---|---|---|---|
| Finanzas (solo de Javier) | `deimos97/finanzas` (privado) | `127.0.0.1:3131` | `127.0.0.1:3130` |
| Fitness | (futuro) | `:3141` | `:3140` |

## El contrato (lo implementa cada app)

| Método y ruta | Respuesta | Qué hace Claudio |
|---|---|---|
| `GET /api/module/summary` | `{ name, title, url, text }` | Añade `text` a la foto del estado de cada turno (bloque dinámico del `system`) |
| `GET /api/module/tools` | `{ tools: [{ name, description, input_schema }] }` | Las suma a sus herramientas (caché de 5 min, ordenadas por nombre). Nombres con prefijo de la app (`finance_`) |
| `POST /api/module/tools/:name` | `{ ok, result }` o `{ ok: false, error }` | Las ejecuta (10 s máx.). `ok: false` vuelve al modelo como `is_error` |
| `GET /api/module/nudges` | `{ nudges: [{ key, label, ask }] }` | Cada minuto. Salen como avisos con la clave `mod:<app>:<key>`, detrás de los de la casa |
| `POST /api/module/nudges/seen` | `{ ok }` | Al tocar o descartar el aviso |

Las app solo deben aceptar `/api/module/*` desde loopback. El contrato detallado de finanzas (sus herramientas) está en `docs/modulo.md` del repo `finanzas`.

## En Claudio

- `server/modules.ts`: lista de apps, llamadas con tiempo máximo (1,5 s el resumen y las herramientas, 10 s ejecutar), caché de herramientas y avisos.
- Lista de apps: por defecto finanzas del mismo entorno (dev → 3131, prod → 3130). Se cambia con `CLAUDIO_MODULES="finanzas=http://127.0.0.1:3131,fitness=…"`; vacío = ninguna.
- `server/chat.ts`: herramientas del turno = las propias + `moduleTools()`. Resumen con `moduleSummaries()`. Las herramientas de las apps no marcan `changed`, porque no tocan datos de Claudio.
- `server/nudges.ts`: añade `moduleNudges()` y reenvía `seeNudge('mod:…')` a la app.
- `web/app.js`: icono del aviso por app (`NUDGE_ICON.finanzas = 💶`).

## Monkey noises

- **Si una app no responde**, el turno sigue: su resumen dice "no responde ahora mismo" y en el log sale `módulo <app> no responde` (como mucho una vez por minuto). Si fallan las herramientas, se reintenta en el siguiente turno, no cada 5 min.
- **Claudio dev habla con finanzas dev** (BD de pruebas), no con prod.
