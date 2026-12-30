/*
 * Capa de datos: todo sale de las interfaces oficiales de opencode v2.
 *
 *   opencode auth export   credenciales activas (token OAuth de Console o API key)
 *   opencode stats --json  estadísticas locales
 *   opencode api           rangos de fecha exactos de esas estadísticas
 *
 * Red: la cuota de Go (GET https://opencode.ai/zen/go/v1/usage con el token
 * del CLI) y, solo al pulsar Actualizar en Ofertas, las fuentes públicas de
 * límites y metadatos de modelos.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');
Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

const USAGE_URL = 'https://opencode.ai/zen/go/v1/usage';
const UA_CLIENT = 'cli';

const CLI_TIMEOUT_MS = 25000;
const CLI_SHORT_TIMEOUT_MS = 10000;
const STATS_TTL_MS = 60000;
const GO_MODEL_TTL_MS = 3600000;

const CACHE_DIR = () => GLib.get_user_cache_dir() + '/opencode-usage';
const MODELS_CACHE = () => CACHE_DIR() + '/go-models.json';
const GO_MODEL_CACHE = () => CACHE_DIR() + '/go-model.json';
const GO_CONSOLE_URL = 'https://opencode.ai/console/go';
const MODELSDEV_URL = 'https://models.dev/api.json';
const GO_MODELS_DOCS = [
  'https://raw.githubusercontent.com/anomalyco/opencode/dev/services/site/src/docs/content/console/go.mdx',
  'https://raw.githubusercontent.com/anomalyco/opencode/dev/services/www/src/docs/content/console/go.mdx',
];

/* ---------------------------------------------------------------- CLI v2 -- */

/* El CLI puede estar en el PATH o en la instalación de ~/.opencode. */
function cliCandidates() {
  return [
    'opencode',
    GLib.get_home_dir() + '/.opencode/bin/opencode',
    '/usr/local/bin/opencode',
    '/usr/bin/opencode',
  ];
}

let _cliBin = null;

async function runCli(args, timeoutMs = CLI_TIMEOUT_MS) {
  const candidates = _cliBin ? [_cliBin] : cliCandidates();
  let lastError = null;
  for (const bin of candidates) {
    try {
      const proc = Gio.Subprocess.new(
        [bin, ...args],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
      const cancellable = new Gio.Cancellable();
      let fired = false;
      const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
        fired = true;
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
      });
      try {
        const [stdout] = await proc.communicate_utf8_async(null, cancellable);
        _cliBin = bin;
        return stdout ?? '';
      } finally {
        if (!fired)
          GLib.source_remove(timer);
        else
          proc.force_exit();
      }
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError ?? new Error('opencode v2 no está disponible');
}

async function runCliJson(args, timeoutMs) {
  const out = await runCli(args, timeoutMs);
  try {
    return JSON.parse(out || 'null');
  } catch (e) {
    throw new Error(`opencode devolvió algo que no es JSON: ${String(e.message ?? e)}`);
  }
}

/* ---------------------------------------------------------------- UA -- */

/* Identidad fija de la extensión: no es una preferencia del usuario. */
const USER_AGENT = 'opencode-usage/1.0';

/* ---------------------------------------------------------- credenciales -- */

/* `opencode auth export` devuelve las credenciales activas del CLI: el token
   OAuth de Console que usa v2 y/o la API key de OpenCode Go. */
async function cliCredentials() {
  const list = await runCliJson(['auth', 'export'], CLI_SHORT_TIMEOUT_MS);
  if (!Array.isArray(list))
    return {oauth: null, key: null};
  const oauth = list.find(e => e?.integrationID === 'opencode' && e.active
    && e.value?.type === 'oauth')?.value ?? null;
  const key = list.find(e => e?.integrationID === 'opencode-go'
    && e.value?.key)?.value.key ?? null;
  return {oauth, key};
}

/* Candidatos en orden de preferencia: primero el token OAuth de v2 (el mismo
   que usa el CLI), después la API key de Go. */
async function usageCredentials() {
  let creds;
  try {
    creds = await cliCredentials();
  } catch (e) {
    throw new Error(`no se pudieron leer las credenciales de opencode: ${e.message ?? e}`);
  }
  const out = [];
  const expires = Number(creds.oauth?.expires ?? 0);
  if (creds.oauth?.access && (!expires || expires - 60000 > Date.now()))
    out.push({bearer: creds.oauth.access, orgID: creds.oauth.metadata?.orgID ?? null, kind: 'console'});
  if (creds.key)
    out.push({bearer: creds.key, orgID: null, kind: 'go'});
  return out;
}

/* -------------------------------------------------------------- cuota Go -- */

async function requestUsage(bearer, {orgID, session}) {
  const msg = Soup.Message.new('GET', USAGE_URL);
  msg.request_headers.append('Authorization', `Bearer ${bearer}`);
  msg.request_headers.append('x-opencode-client', UA_CLIENT);
  msg.request_headers.append('Accept', 'application/json');
  if (orgID)
    msg.request_headers.append('x-org-id', orgID);
  const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
  const body = JSON.parse(new TextDecoder().decode(bytes.get_data()));
  if (body.error)
    throw new Error(body.error.code
      ? `${body.error.code}: ${body.error.message ?? ''}`.trim()
      : body.error.message ?? 'respuesta inesperada');
  if (!body.usage)
    throw new Error('respuesta inesperada');
  return body.usage;
}

/* `session` es opcional: el menú del reloj pasa la suya para poder abortarla. */
async function fetchUsage({session} = {}) {
  const creds = await usageCredentials();
  if (creds.length === 0)
    throw new Error('sin credenciales de OpenCode (¿opencode auth login?)');

  const soup = session ?? new Soup.Session({timeout: 15});
  if (!session)
    soup.set_user_agent(USER_AGENT);

  let firstError = null;
  for (const c of creds) {
    try {
      return await requestUsage(c.bearer, {orgID: c.orgID, session: soup});
    } catch (e) {
      if (!firstError)
        firstError = e;
    }
  }
  throw firstError ?? new Error('respuesta inesperada');
}

/* ------------------------------------------------------------ estadísticas -- */

function startOfDay() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfMonth() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(1);
  return d.getTime();
}

let _allMemo = null;

/* Estadísticas globales (con modelos, actividad diaria y rachas). */
async function statsAll() {
  if (_allMemo && Date.now() - _allMemo.at < STATS_TTL_MS)
    return _allMemo.data;
  const data = await runCliJson(['stats', '--json', '--all', '--full']);
  _allMemo = {at: Date.now(), data};
  return data;
}

function normalizeStats(s) {
  if (!s)
    return null;
  const t = s.tokens ?? {};
  return {
    sessions: Number(s.sessions ?? 0),
    prompts: Number(s.prompts ?? 0),
    steps: Number(s.steps ?? 0),
    cost: Number(s.cost ?? 0),
    tokens: Number(t.input ?? 0) + Number(t.output ?? 0),
    cache: Number(t.cache?.read ?? 0),
    activeDays: s.activeDays ?? null,
    streak: s.streak ?? null,
    models: s.models ?? null,
    activity: s.activity ?? null,
  };
}

/* Rango exacto (epoch en ms) vía `opencode api`. */
async function statsRange(fromMs, toMs) {
  const out = await runCliJson(['api', 'experimental.session.stats',
    '--param', `from=${fromMs}`, '--param', `to=${toMs}`]);
  return out?.data ?? null;
}

function modelsOf(stats) {
  return (stats?.models ?? []).map(m => ({
    id: m.model?.id ?? null,
    providerID: m.model?.providerID ?? null,
    steps: Number(m.steps ?? 0),
    cost: Number(m.cost ?? 0),
    tokens: Number(m.tokens?.input ?? 0) + Number(m.tokens?.output ?? 0),
  })).filter(m => m.id);
}

/* Resúmenes por periodo: el CLI no tiene bandera de mes, así que ese rango
   se pide con from/to exactos. */
async function periodStats() {
  const [today, week, month] = await Promise.all([
    runCliJson(['stats', '--json', '--days', '0']).catch(() => null),
    runCliJson(['stats', '--json', '--days', '7']).catch(() => null),
    statsRange(startOfMonth(), Date.now()).catch(() => null),
  ]);
  const rows = [
    ['Hoy', today],
    ['7 días', week],
    ['Este mes', month],
  ];
  return rows.map(([periodo, s]) => ({periodo, ...(normalizeStats(s) ?? {
    sessions: 0, prompts: 0, steps: 0, cost: 0, tokens: 0, cache: 0,
    activeDays: null, streak: null, models: null, activity: null,
  })}));
}

/* Top de modelos por coste (global). */
async function topModels(limit = 10) {
  const stats = await statsAll();
  return modelsOf(stats).sort((a, b) => b.cost - a.cost).slice(0, limit);
}

/* Actividad diaria del CLI (pasos por día) → Map 'YYYY-MM-DD' -> {steps}. */
function activityMap(activity) {
  const map = new Map();
  for (const a of activity ?? []) {
    if (a?.date)
      map.set(a.date, {steps: Number(a.steps ?? 0)});
  }
  return map;
}

/* ------------------------------------------------- modelo de referencia -- */

async function readGoModelCache() {
  try {
    const [contents] = await Gio.File.new_for_path(GO_MODEL_CACHE())
      .load_contents_async(null);
    const c = JSON.parse(new TextDecoder().decode(contents));
    if (c?.model && c.updatedAt && Date.now() - Date.parse(c.updatedAt) < GO_MODEL_TTL_MS)
      return c.model;
  } catch (_e) {
    /* sin caché */
  }
  return null;
}

function writeGoModelCache(model) {
  try {
    GLib.mkdir_with_parents(CACHE_DIR(), 0o755);
    Gio.File.new_for_path(GO_MODEL_CACHE()).replace_contents(
      new TextEncoder().encode(JSON.stringify({updatedAt: new Date().toISOString(), model})),
      null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
  } catch (_e) {
    /* sin caché */
  }
}

/* El modelo Go más usado del mes. Se cachea porque el menú del reloj lo pide
   al abrirse y no puede esperar a `opencode stats`. */
async function mostUsedGoModel() {
  const cached = await readGoModelCache();
  if (cached)
    return cached;
  const pick = list => {
    const go = list.filter(m => m.providerID === 'opencode-go');
    return (go.sort((a, b) => b.steps - a.steps)[0] ?? go[0])?.id ?? null;
  };
  try {
    const month = modelsOf(await statsRange(startOfMonth(), Date.now()));
    const top = pick(month) ?? pick(modelsOf(await statsAll()));
    if (top) {
      writeGoModelCache(top);
      return top;
    }
  } catch (_e) {
    /* sin datos locales */
  }
  return null;
}

/* ------------------------------------------------- límites de la doc Go -- */

function normalizeModel(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/* La doc v2 agrupa las tablas en <PlanTabs> con un <div slot="go"> por plan.
   Nos quedamos solo con el plan Go (el del usuario), no Go Plus ni Teams. */
function goPlanSection(text) {
  const match = text.match(/<div\s+slot="go"\s*>([\s\S]*?)<\/div>/i);
  return match ? match[1] : text;
}

/* Extrae {model, limit} de la tabla markdown de la documentación de Go. */
function parseModelLimits(text) {
  const out = [];
  for (const line of goPlanSection(text).split('\n')) {
    const t = line.trim();
    if (!t.startsWith('|'))
      continue;
    const cells = t.split('|').map(c => c.trim());
    const model = cells[1] ?? '';
    if (!model || /^[-:]+$/.test(model) || ['modelo', 'model'].includes(model.toLowerCase()))
      continue;
    const limitCell = cells[cells.length - 2] ?? '';
    const nums = [...limitCell.matchAll(/\$(\d+(?:\.\d+)?)/g)].map(m => Number(m[1]));
    if (nums.length === 0)
      continue;
    out.push({model, limit: Math.max(...nums)});
  }
  return out;
}

/* La consola pública de Go trae la tabla real: modelo, peticiones estimadas
   por 5 h y límite mensual. La doc ya no publica esos límites. */
function decodeEntities(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function parseGoConsole(html, plan = 'go') {
  const out = [];
  const rows = html.matchAll(/<tr\b[^>]*data-model="([^"]+)"[^>]*>([\s\S]*?)<\/tr>/g);
  const column = plan === 'go-plus' ? 'Go Plus' : 'Go';
  for (const [, id, body] of rows) {
    const title = body.match(/title="([^"]+)"/);
    const name = decodeEntities(title ? title[1] : id);
    const text = decodeEntities(body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

    const reqM = text.match(new RegExp(`${column}:\\s*([\\d,]+|∞)`));
    const limM = text.match(new RegExp(`${column}:\\s*\\$([\\d,]+(?:\\.\\d+)?)`));
    const unlimited = new RegExp(`${column}:\\s*∞`).test(text);
    const requests5h = reqM && reqM[1] !== '∞'
      ? Number(reqM[1].replace(/,/g, '')) : null;
    let limit = limM ? Number(limM[1].replace(/,/g, '')) : null;
    /* Go Teams no tiene columna propia: $5 más por modelo sobre Go. */
    if (plan === 'go-teams' && limit != null)
      limit += 5;
    out.push({id, model: name, limit, requests5h, free: !limit && unlimited});
  }
  return out;
}

function matchModel(models, id) {
  const n = normalizeModel(id);
  if (!n || !models?.length)
    return null;
  const keys = m => [m.id, m.model].filter(Boolean).map(normalizeModel).filter(Boolean);
  return models.find(m => keys(m).includes(n))
    ?? models.find(m => keys(m).some(k => k.startsWith(n)))
    ?? models.find(m => keys(m).some(k => n.startsWith(k)))
    ?? null;
}

async function loadModelLimits(plan = null) {
  try {
    const [contents] = await Gio.File.new_for_path(MODELS_CACHE())
      .load_contents_async(null);
    const data = JSON.parse(new TextDecoder().decode(contents));
    if (plan && (data.plan ?? 'go') !== plan)
      return null;
    return data;
  } catch (_e) {
    return null;
  }
}

function saveModelLimits(models, plan = null) {
  try {
    GLib.mkdir_with_parents(CACHE_DIR(), 0o755);
    const data = {fetchedAt: new Date().toISOString(), plan, models};
    Gio.File.new_for_path(MODELS_CACHE()).replace_contents(
      new TextEncoder().encode(JSON.stringify(data)), null, false,
      Gio.FileCreateFlags.REPLACE_DESTINATION, null);
  } catch (_e) {
    /* sin caché */
  }
}

/* Metadatos de models.dev (open weights, contexto) y retención de la doc. */
function parseModelsDev(data, provider = 'opencode-go') {
  const models = data?.[provider]?.models ?? {};
  const out = {};
  for (const [id, m] of Object.entries(models)) {
    const ow = m.open_weights;
    out[id] = {
      openWeights: ow === true ? true : (ow === false ? false : null),
      context: m.limit?.context ?? null,
      output: m.limit?.output ?? null,
    };
  }
  return out;
}

function parseRetention(mdx) {
  const out = {};
  for (const line of mdx.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('|'))
      continue;
    const cells = t.split('|').map(c => c.trim());
    const name = cells[1] ?? '';
    const val = cells[cells.length - 2] ?? '';
    if (!name || /^[-:]+$/.test(name) || ['model', 'modelo'].includes(name.toLowerCase()))
      continue;
    const m = val.match(/(\d+)\s*days?/i);
    if (m)
      out[name] = Number(m[1]);
  }
  return out;
}

function findRetention(retention, model) {
  if (!retention)
    return null;
  const keys = [model.id, model.model].filter(Boolean).map(normalizeModel).filter(Boolean);
  const entries = Object.entries(retention).map(([k, v]) => [normalizeModel(k), v]);
  for (const k of keys) {
    const exact = entries.find(([ek]) => ek === k);
    if (exact)
      return exact[1];
  }
  for (const k of keys) {
    const partial = entries.find(([ek]) => ek.startsWith(k) || k.startsWith(ek));
    if (partial)
      return partial[1];
  }
  return null;
}

function enrichModels(models, {meta = {}, retention = {}} = {}) {
  return models.map(m => {
    const md = meta[m.id] ?? {};
    const contributor = /contributor/i.test(m.id ?? '') || /contributor/i.test(m.model ?? '');
    return {
      ...m,
      openWeights: md.openWeights ?? null,
      context: md.context ?? null,
      retentionDays: findRetention(retention, m),
      contributor,
      training: contributor,
    };
  });
}

async function fetchModelMetadata() {
  const session = new Soup.Session({timeout: 45});
  session.set_user_agent(USER_AGENT);

  const [meta, retention] = await Promise.all([
    (async () => {
      try {
        const msg = Soup.Message.new('GET', MODELSDEV_URL);
        msg.request_headers.append('Accept', 'application/json');
        const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
        return parseModelsDev(JSON.parse(new TextDecoder().decode(bytes.get_data())));
      } catch (_e) {
        return {};
      }
    })(),
    (async () => {
      try {
        const msg = Soup.Message.new('GET', GO_MODELS_DOCS[0]);
        msg.request_headers.append('Accept', 'text/plain');
        const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
        return parseRetention(new TextDecoder().decode(bytes.get_data()));
      } catch (_e) {
        return {};
      }
    })(),
  ]);

  return {meta, retention};
}

async function fetchModelLimits(plan = 'go') {
  const session = new Soup.Session({timeout: 20});
  session.set_user_agent(USER_AGENT);

  let models = [];
  // 1) Consola pública: límites y peticiones estimadas (fuente actual).
  try {
    const msg = Soup.Message.new('GET', GO_CONSOLE_URL);
    msg.request_headers.append('Accept', 'text/html');
    const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
    models = parseGoConsole(new TextDecoder().decode(bytes.get_data()), plan);
  } catch (_e) {
    /* sigue con la documentación */
  }

  // 2) Documentación (formato antiguo, por si la consola cambia).
  if (models.length === 0) {
    let lastError = null;
    for (const url of GO_MODELS_DOCS) {
      try {
        const msg = Soup.Message.new('GET', url);
        msg.request_headers.append('Accept', 'text/plain');
        const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
        const parsed = parseModelLimits(new TextDecoder().decode(bytes.get_data()));
        if (parsed.length > 0) {
          models = parsed;
          break;
        }
        lastError = new Error(`la documentación no contiene modelos: ${url}`);
      } catch (e) {
        lastError = e;
      }
    }
    if (models.length === 0)
      throw lastError ?? new Error('no se pudieron parsear los modelos de la documentación');
  }

  const extra = await fetchModelMetadata();
  return enrichModels(models, extra);
}

export {USER_AGENT, usageCredentials, fetchUsage,
  statsAll, periodStats, topModels, activityMap, mostUsedGoModel,
  parseModelLimits, parseGoConsole, parseModelsDev, parseRetention, enrichModels,
  normalizeModel, matchModel, loadModelLimits, saveModelLimits,
  fetchModelLimits};
