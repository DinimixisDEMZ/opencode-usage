/*
 * Capa de datos: todo sale de las interfaces oficiales de opencode v2.
 *
 *   opencode auth export   credenciales activas (token OAuth de Console o API key)
 *   opencode --version     versión del CLI (para el User-Agent)
 *   opencode stats --json  estadísticas locales
 *   opencode api           rangos de fecha exactos de esas estadísticas
 *
 * Lo único que requiere red es la cuota de Go:
 * GET https://opencode.ai/zen/go/v1/usage con el token que ya usa el propio CLI.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

const USAGE_URL = 'https://opencode.ai/zen/go/v1/usage';
const UA_CHANNEL = 'latest';
const UA_CLIENT = 'cli';

const CLI_TIMEOUT_MS = 25000;
const CLI_SHORT_TIMEOUT_MS = 10000;

const CACHE_DIR = () => GLib.get_user_cache_dir() + '/opencode-usage';
const MODELS_CACHE = () => CACHE_DIR() + '/go-models.json';
const GO_MODELS_DOCS = [
  'https://raw.githubusercontent.com/anomalyco/opencode/dev/services/www/src/docs/content/console/go.mdx',
  'https://raw.githubusercontent.com/anomalyco/opencode/dev/packages/web/src/content/docs/es/go.mdx',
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

/* ------------------------------------------------------------ versión/UA -- */

let _versionMemo = null;

async function cliVersion() {
  if (_versionMemo)
    return _versionMemo;
  try {
    const out = await runCli(['--version'], CLI_SHORT_TIMEOUT_MS);
    const m = out.match(/v?(\d+\.\d+(?:\.\d+)?)/);
    if (m)
      _versionMemo = m[1];
  } catch (_e) {
    /* sin versión: se usa el User-Agent de respaldo */
  }
  return _versionMemo;
}

function formatUserAgent(version) {
  return `opencode/${UA_CHANNEL}/${version}/${UA_CLIENT}`;
}

async function resolveUserAgent(settings) {
  if (settings.get_boolean('detect-version')) {
    const v = await cliVersion();
    if (v)
      return formatUserAgent(v);
  }
  return settings.get_string('user-agent');
}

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
async function fetchUsage(settings, {session} = {}) {
  const creds = await usageCredentials();
  if (creds.length === 0)
    throw new Error('sin credenciales de OpenCode (¿opencode auth login?)');

  const soup = session ?? new Soup.Session({timeout: 15});
  if (!session)
    soup.set_user_agent(await resolveUserAgent(settings));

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

/* ------------------------------------------------- modelo de referencia -- */

const DB_PATH = () => GLib.get_user_data_dir() + '/opencode/opencode.db';

async function query(sql) {
  const db = DB_PATH();
  if (!GLib.file_test(db, GLib.FileTest.EXISTS))
    return [];
  const proc = Gio.Subprocess.new(
    ['sqlite3', '-readonly', '-json', db, sql],
    Gio.SubprocessFlags.STDOUT_PIPE);
  const [stdout] = await proc.communicate_utf8_async(null, null);
  return JSON.parse(stdout || '[]');
}

const MOST_USED_SQL = `
SELECT json_extract(model, '$.id') AS m, COUNT(*) AS n
  FROM session
 WHERE json_extract(model, '$.providerID') = 'opencode-go'
   AND strftime('%Y-%m', time_updated/1000, 'unixepoch', 'localtime')
     = strftime('%Y-%m', 'now', 'localtime')
 GROUP BY m ORDER BY n DESC LIMIT 1;`;

/* Modelo Go más usado del mes, para la referencia automática del menú. */
async function mostUsedGoModel() {
  try {
    const rows = await query(MOST_USED_SQL);
    return rows?.[0]?.m ?? null;
  } catch (_e) {
    return null;
  }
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

function matchModel(models, id) {
  const n = normalizeModel(id);
  if (!n || !models?.length)
    return null;
  return models.find(m => normalizeModel(m.model) === n)
    ?? models.find(m => normalizeModel(m.model).startsWith(n))
    ?? models.find(m => n.startsWith(normalizeModel(m.model)))
    ?? null;
}

function loadModelLimits() {
  try {
    const [, contents] = Gio.File.new_for_path(MODELS_CACHE()).load_contents(null);
    return JSON.parse(new TextDecoder().decode(contents));
  } catch (_e) {
    return null;
  }
}

function saveModelLimits(models) {
  try {
    GLib.mkdir_with_parents(CACHE_DIR(), 0o755);
    const data = {fetchedAt: new Date().toISOString(), models};
    Gio.File.new_for_path(MODELS_CACHE()).replace_contents(
      new TextEncoder().encode(JSON.stringify(data)), null, false,
      Gio.FileCreateFlags.REPLACE_DESTINATION, null);
  } catch (_e) {
    /* sin caché */
  }
}

async function fetchModelLimits(settings) {
  const session = new Soup.Session({timeout: 20});
  session.set_user_agent(await resolveUserAgent(settings));

  let lastError = null;
  for (const url of GO_MODELS_DOCS) {
    try {
      const msg = Soup.Message.new('GET', url);
      msg.request_headers.append('Accept', 'text/plain');
      const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
      const models = parseModelLimits(new TextDecoder().decode(bytes.get_data()));
      if (models.length > 0)
        return models;
      lastError = new Error(`la documentación no contiene modelos: ${url}`);
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError ?? new Error('no se pudieron parsear los modelos de la documentación');
}

export {cliVersion, formatUserAgent, resolveUserAgent, usageCredentials, fetchUsage,
  mostUsedGoModel,
  parseModelLimits, normalizeModel, matchModel, loadModelLimits, saveModelLimits,
  fetchModelLimits};
