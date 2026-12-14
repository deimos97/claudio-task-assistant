// Apps de casa que Claudio "ve" (finanzas; fitness en el futuro). Cada una tiene su BD y su web;
// Claudio solo les pregunta por HTTP en 127.0.0.1 con el contrato de módulo (docs/modulos.md):
//   GET  /api/module/summary  → texto para la foto del estado de cada turno
//   GET  /api/module/tools    → herramientas extra para Haiku (con prefijo: finance_…)
//   POST /api/module/tools/:n → ejecutarlas
//   GET  /api/module/nudges   → avisos para la pantalla;  POST /api/module/nudges/seen
// Si una app no responde, Claudio sigue sin ella: nunca rompe un turno.
import type Anthropic from '@anthropic-ai/sdk';
import { ENV } from './config.ts';
import { InputError } from './items.ts';

type Mod = { name: string; url: string };

// CLAUDIO_MODULES="finanzas=http://127.0.0.1:3131,fitness=…" (vacío = ninguna).
// Por defecto, el mismo entorno: Claudio dev → finanzas dev, prod → prod.
function config(): Mod[] {
  const env = process.env.CLAUDIO_MODULES;
  if (env !== undefined) {
    return env.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const [name, url] = s.split('=');
      return { name: name.trim(), url: url.trim().replace(/\/$/, '') };
    });
  }
  return [{ name: 'finanzas', url: ENV === 'prod' ? 'http://127.0.0.1:3130' : 'http://127.0.0.1:3131' }];
}
export const MODULES = config();

const TIMEOUT_MS = 1500;
const TOOLS_TTL_MS = 5 * 60_000;
const NUDGES_EVERY_MS = 60_000;

async function call<T>(m: Mod, path: string, body?: unknown, timeout = TIMEOUT_MS): Promise<T> {
  const res = await fetch(`${m.url}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok && res.status !== 400) throw new Error(`${m.name}${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

// Un aviso por app y por minuto como mucho en el log, para no llenarlo si una app está parada.
const lastWarn = new Map<string, number>();
function warn(m: Mod, e: unknown) {
  if (Date.now() - (lastWarn.get(m.name) ?? 0) < 60_000) return;
  lastWarn.set(m.name, Date.now());
  console.warn(`módulo ${m.name} no responde: ${e instanceof Error ? e.message : e}`);
}

// ---------- herramientas ----------

let toolsCache: { at: number; tools: Anthropic.Tool[]; owner: Map<string, Mod> } = { at: 0, tools: [], owner: new Map() };

/** Herramientas de todas las apps (en caché 5 min; si una falla se reintenta en el siguiente turno). */
export async function moduleTools(): Promise<Anthropic.Tool[]> {
  if (Date.now() - toolsCache.at < TOOLS_TTL_MS) return toolsCache.tools;
  const tools: Anthropic.Tool[] = [];
  const owner = new Map<string, Mod>();
  let complete = true;
  await Promise.all(MODULES.map(async (m) => {
    try {
      const r = await call<{ tools: Anthropic.Tool[] }>(m, '/api/module/tools');
      for (const t of r.tools) { tools.push(t); owner.set(t.name, m); }
    } catch (e) { complete = false; warn(m, e); }
  }));
  // Orden estable: no romper la caché del prompt por el orden de llegada
  tools.sort((a, b) => a.name.localeCompare(b.name));
  toolsCache = { at: complete ? Date.now() : 0, tools, owner };
  return tools;
}

export const isModuleTool = (name: string) => toolsCache.owner.has(name);

/** Ejecuta una herramienta de una app. Un error de la app vuelve al modelo como InputError. */
export async function runModuleTool(name: string, input: unknown): Promise<string> {
  const m = toolsCache.owner.get(name);
  if (!m) throw new InputError(`herramienta desconocida: ${name}`);
  let r: { ok: boolean; result?: unknown; error?: string };
  try {
    r = await call(m, `/api/module/tools/${encodeURIComponent(name)}`, input ?? {}, 10_000);
  } catch (e) {
    warn(m, e);
    throw new InputError(`${m.name} no responde ahora mismo`);
  }
  if (!r.ok) throw new InputError(r.error ?? `${m.name}: error`);
  return JSON.stringify(r.result);
}

// ---------- resumen para cada turno ----------

/** Un bloque de texto por app (las que no respondan se dicen como caídas). */
export async function moduleSummaries(): Promise<string[]> {
  return Promise.all(MODULES.map(async (m) => {
    try {
      return (await call<{ text: string }>(m, '/api/module/summary')).text;
    } catch (e) {
      warn(m, e);
      return `${m.name}: no responde ahora mismo (sus herramientas pueden fallar).`;
    }
  }));
}

// ---------- avisos ----------

export type ModuleNudge = { key: string; kind: string; label: string; ask: string };
let nudgeCache: ModuleNudge[] = [];

async function refreshNudges() {
  const all = await Promise.all(MODULES.map(async (m) => {
    try {
      const r = await call<{ nudges: { key: string; label: string; ask: string }[] }>(m, '/api/module/nudges');
      return r.nudges.map((n) => ({ key: `mod:${m.name}:${n.key}`, kind: m.name, label: n.label, ask: n.ask }));
    } catch (e) { warn(m, e); return []; }
  }));
  nudgeCache = all.flat();
}
if (MODULES.length) {
  void refreshNudges();
  setInterval(() => { void refreshNudges(); }, NUDGES_EVERY_MS).unref();
}

/** Avisos de las apps (de la última consulta, cada minuto): nudges() es síncrona. */
export const moduleNudges = () => nudgeCache;

/** "mod:finanzas:uncategorized" → se lo dice a la app y lo quita ya de la caché. */
export function seeModuleNudge(key: string): boolean {
  const m = /^mod:([a-z0-9_-]+):(.{1,120})$/.exec(key);
  const mod = m && MODULES.find((x) => x.name === m[1]);
  if (!m || !mod) return false;
  nudgeCache = nudgeCache.filter((n) => n.key !== key);
  call(mod, '/api/module/nudges/seen', { key: m[2] }).catch((e) => warn(mod, e));
  return true;
}
