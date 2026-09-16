import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

const DB_PATH = () => GLib.get_user_data_dir() + '/opencode/opencode.db';
const AUTH_PATH = () => GLib.get_home_dir() + '/.local/share/opencode/auth.json';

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

async function resolveUserAgent(settings) {
  try {
    if (settings.get_boolean('detect-version')) {
      const rows = await query('SELECT version FROM session ORDER BY time_updated DESC LIMIT 1;');
      const v = rows?.[0]?.version;
      if (v)
        return `opencode/${v}`;
    }
  } catch (_e) {
    /* usa el valor de respaldo */
  }
  return settings.get_string('user-agent');
}

async function fetchUsage(settings) {
  const file = Gio.File.new_for_path(AUTH_PATH());
  const [, contents] = file.load_contents(null);
  const auth = JSON.parse(new TextDecoder().decode(contents));
  const key = auth?.['opencode-go']?.key;
  if (!key) throw new Error('sin API key de OpenCode Go');
  const session = new Soup.Session({timeout: 15});
  session.set_user_agent(await resolveUserAgent(settings));
  const msg = Soup.Message.new('GET', 'https://opencode.ai/zen/go/v1/usage');
  msg.request_headers.append('Authorization', `Bearer ${key}`);
  msg.request_headers.append('x-opencode-client', 'cli');
  msg.request_headers.append('Accept', 'application/json');
  const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
  const body = JSON.parse(new TextDecoder().decode(bytes.get_data()));
  if (!body.usage) throw new Error('respuesta inesperada');
  return body.usage;
}

const PERIODS_SQL = `
SELECT 'Hoy' AS periodo, COUNT(*) AS n, printf('%.2f', COALESCE(SUM(cost), 0)) AS coste,
       COALESCE(SUM(tokens_input + tokens_output), 0) AS tokens
  FROM session
 WHERE date(time_updated/1000, 'unixepoch', 'localtime') = date('now', 'localtime')
UNION ALL
SELECT '7 días', COUNT(*), printf('%.2f', COALESCE(SUM(cost), 0)),
       COALESCE(SUM(tokens_input + tokens_output), 0)
  FROM session
 WHERE CAST(time_updated/1000 AS INTEGER) >= CAST(strftime('%s', 'now', '-7 days') AS INTEGER)
UNION ALL
SELECT 'Este mes', COUNT(*), printf('%.2f', COALESCE(SUM(cost), 0)),
       COALESCE(SUM(tokens_input + tokens_output), 0)
  FROM session
 WHERE strftime('%Y-%m', time_updated/1000, 'unixepoch', 'localtime')
     = strftime('%Y-%m', 'now', 'localtime')
UNION ALL
SELECT 'Global', COUNT(*), printf('%.2f', COALESCE(SUM(cost), 0)),
       COALESCE(SUM(tokens_input + tokens_output), 0)
  FROM session;`;

const MODELS_SQL = `
SELECT json_extract(model, '$.id') AS modelo, COUNT(*) AS n,
       printf('%.2f', SUM(cost)) AS coste,
       SUM(tokens_input + tokens_output) AS tokens
  FROM session
 GROUP BY modelo
 ORDER BY SUM(cost) DESC
 LIMIT 10;`;

const PROJECTS_SQL = `
SELECT COALESCE(p.name, p.worktree) AS proyecto, p.worktree AS ruta,
       COUNT(*) AS n, printf('%.2f', SUM(s.cost)) AS coste
  FROM session s
  JOIN project p ON p.id = s.project_id
 GROUP BY p.id
 ORDER BY SUM(s.cost) DESC
 LIMIT 10;`;

const HEATMAP_SQL = `
SELECT date(time_updated/1000, 'unixepoch', 'localtime') AS dia,
       COALESCE(SUM(tokens_input + tokens_output), 0) AS tokens,
       COALESCE(SUM(cost), 0) AS coste,
       COUNT(*) AS sesiones
  FROM session
 WHERE CAST(time_updated/1000 AS INTEGER)
       >= CAST(strftime('%s', 'now', '-364 days') AS INTEGER)
 GROUP BY dia;`;

export {query, fetchUsage, resolveUserAgent, PERIODS_SQL, MODELS_SQL, PROJECTS_SQL, HEATMAP_SQL};
