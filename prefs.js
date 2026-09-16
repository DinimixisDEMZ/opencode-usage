import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

const DB_PATH = () => GLib.get_user_data_dir() + '/opencode/opencode.db';
const AUTH_PATH = () => GLib.get_home_dir() + '/.local/share/opencode/auth.json';

const COLOR_OK = [0.18, 0.76, 0.49];
const COLOR_WARNING = [0.96, 0.76, 0.07];
const COLOR_ERROR = [0.90, 0.33, 0.30];
const COLOR_ACCENT = [0.21, 0.52, 0.89];

const GREEN = [
  [0x0e / 255, 0x44 / 255, 0x29 / 255],
  [0x00 / 255, 0x6d / 255, 0x32 / 255],
  [0x26 / 255, 0xa6 / 255, 0x41 / 255],
  [0x39 / 255, 0xd3 / 255, 0x53 / 255],
];

const CSS = `
.ocu-dot { min-width: 10px; min-height: 10px; border-radius: 999px; }
.ocu-heat-1 { background-color: #0e4429; }
.ocu-heat-2 { background-color: #006d32; }
.ocu-heat-3 { background-color: #26a641; }
.ocu-heat-4 { background-color: #39d353; }
.ocu-stat-title { font-weight: 600; }
.ocu-pills button {
  border-radius: 999px;
  padding: 4px 16px;
  font-weight: 600;
}
.ocu-pills button:checked {
  background-color: @accent_bg_color;
  color: @accent_fg_color;
}
`;

function statusKey(pct) {
  if (pct >= 80) return 'error';
  if (pct >= 50) return 'warning';
  return 'ok';
}

function colorForPct(pct) {
  const k = statusKey(pct);
  return k === 'error' ? COLOR_ERROR : k === 'warning' ? COLOR_WARNING : COLOR_OK;
}

function heatColor(v, max) {
  if (!v)
    return null;
  const level = Math.min(4, Math.max(1, Math.ceil((v / max) * 4)));
  return GREEN[level - 1];
}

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

async function fetchUsage(settings) {
  const file = Gio.File.new_for_path(AUTH_PATH());
  const [, contents] = file.load_contents(null);
  const auth = JSON.parse(new TextDecoder().decode(contents));
  const key = auth?.['opencode-go']?.key;
  if (!key) throw new Error('sin API key de OpenCode Go');
  const session = new Soup.Session({timeout: 15});
  session.set_user_agent(settings.get_string('user-agent'));
  const msg = Soup.Message.new('GET', 'https://opencode.ai/zen/go/v1/usage');
  msg.request_headers.append('Authorization', `Bearer ${key}`);
  msg.request_headers.append('x-opencode-client', 'cli');
  msg.request_headers.append('Accept', 'application/json');
  const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
  const body = JSON.parse(new TextDecoder().decode(bytes.get_data()));
  if (!body.usage) throw new Error('respuesta inesperada');
  return body.usage;
}

function fmtTokens(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}

function fmtReset(resetsAt) {
  const t = Date.parse(resetsAt);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((t - Date.now()) / 1000));
  if (s === 0) return 'ahora';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function roundedRect(cr, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  cr.newSubPath();
  cr.arc(x + rad, y + rad, rad, Math.PI, 1.5 * Math.PI);
  cr.arc(x + w - rad, y + rad, rad, 1.5 * Math.PI, 2 * Math.PI);
  cr.arc(x + w - rad, y + h - rad, rad, 0, 0.5 * Math.PI);
  cr.arc(x + rad, y + h - rad, rad, 0.5 * Math.PI, Math.PI);
  cr.closePath();
}

function isoDay(d) {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function fmtMetric(v, metric) {
  if (metric === 'cost')
    return `$${Number(v).toFixed(2)}`;
  if (metric === 'sessions')
    return String(Math.round(v));
  return fmtTokens(v);
}

function heatStorage() {
  return {
    data: new Map(), // 'YYYY-MM-DD' -> {tokens, cost, sessions}
    metric: 'tokens',
    max: 1,
    value(date) {
      const o = this.data.get(isoDay(date));
      if (!o) return 0;
      return this.metric === 'cost' ? o.cost
        : this.metric === 'sessions' ? o.sessions : o.tokens;
    },
    recomputeMax() {
      let m = 1;
      for (const o of this.data.values())
        m = Math.max(m, this.metric === 'cost' ? o.cost
          : this.metric === 'sessions' ? o.sessions : o.tokens);
      this.max = m;
    },
    activeSet() {
      const set = new Set();
      for (const [k, o] of this.data)
        if (o.tokens > 0 || o.cost > 0 || o.sessions > 0)
          set.add(k);
      return set;
    },
    totalsFor(view) {
      let tokens = 0, cost = 0, sessions = 0, n = 0;
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      let start;
      if (view === 'month')
        start = new Date(today.getFullYear(), today.getMonth(), 1);
      else if (view === 'week') {
        start = new Date(today);
        start.setDate(today.getDate() - 6);
      } else {
        start = new Date(today);
        start.setDate(today.getDate() - 364);
      }
      for (const [k, o] of this.data) {
        const d = new Date(`${k}T00:00:00`);
        if (d >= start && d <= today) {
          tokens += o.tokens;
          cost += o.cost;
          sessions += o.sessions;
          n++;
        }
      }
      return {tokens, cost, sessions, days: n};
    },
  };
}

function computeStreaks(activeSet) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let current = 0;
  const d = new Date(today);
  if (!activeSet.has(isoDay(d)))
    d.setDate(d.getDate() - 1);
  while (activeSet.has(isoDay(d))) {
    current++;
    d.setDate(d.getDate() - 1);
  }

  let longest = 0;
  let run = 0;
  const start = new Date(today);
  start.setDate(today.getDate() - 364);
  for (const dd = new Date(start); dd <= today; dd.setDate(dd.getDate() + 1)) {
    if (activeSet.has(isoDay(dd))) {
      run++;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }
  return {current, longest};
}

/* ---------- Widgets de dibujo ---------- */

function makeMeter(size) {
  const area = new Gtk.DrawingArea();
  area.set_content_width(size);
  area.set_content_height(size);
  area.set_halign(Gtk.Align.CENTER);
  area.set_valign(Gtk.Align.CENTER);

  const state = {frac: 0, value: '—', color: COLOR_OK};
  area.set_draw_func((_area, cr, w, h) => {
    const dark = Adw.StyleManager.get_default().get_dark();
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) / 2 - 7;
    const start = 3 * Math.PI / 4;
    const total = 1.5 * Math.PI;
    const bg = dark ? 1.0 : 0.0;

    cr.setLineWidth(7);
    cr.setLineCap(1);
    cr.setSourceRGBA(bg, bg, bg, dark ? 0.14 : 0.10);
    cr.arc(cx, cy, radius, start, start + total);
    cr.stroke();

    if (state.frac > 0.001) {
      cr.setSourceRGB(...state.color);
      cr.arc(cx, cy, radius, start, start + total * state.frac);
      cr.stroke();
    }

    cr.setSourceRGB(...state.color);
    cr.selectFontFace('Sans', 0, 1);
    cr.setFontSize(19);
    const ext = cr.textExtents(state.value);
    cr.moveTo(cx - ext.width / 2, cy + ext.height / 2);
    cr.showText(state.value);
  });

  return {
    widget: area,
    set(value, frac, color) {
      state.value = value;
      state.frac = Math.max(0, Math.min(1, frac));
      state.color = color ?? colorForPct(frac * 100);
      area.queue_draw();
    },
  };
}

function makeShareBar(fraction) {
  const area = new Gtk.DrawingArea();
  area.set_content_height(6);
  area.set_hexpand(true);
  const frac = Math.max(0, Math.min(1, fraction));

  area.set_draw_func((_a, cr, w, h) => {
    const dark = Adw.StyleManager.get_default().get_dark();
    const bg = dark ? 1.0 : 0.0;
    cr.setSourceRGBA(bg, bg, bg, dark ? 0.14 : 0.10);
    roundedRect(cr, 0, 0, w, h, h / 2);
    cr.fill();
    if (frac > 0.001) {
      cr.setSourceRGB(...COLOR_ACCENT);
      roundedRect(cr, 0, 0, Math.max(h, w * frac), h, h / 2);
      cr.fill();
    }
  });
  return area;
}

function makeYearHeatmap(heat) {
  const COLS = 53;
  const ROWS = 7;
  const CELL = 9;
  const GAP = 2;
  const w = COLS * (CELL + GAP) - GAP;
  const h = ROWS * (CELL + GAP) - GAP;

  const area = new Gtk.DrawingArea();
  area.set_content_width(w);
  area.set_content_height(h);
  area.set_halign(Gtk.Align.CENTER);

  area.set_draw_func((_a, cr, _w, h) => {
    const dark = Adw.StyleManager.get_default().get_dark();
    const bg = dark ? 1.0 : 0.0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const wd = (today.getDay() + 6) % 7;
    const lastColEnd = new Date(today);
    lastColEnd.setDate(today.getDate() + (6 - wd));
    const start = new Date(lastColEnd);
    start.setDate(lastColEnd.getDate() - (COLS * ROWS - 1));
    const offsetY = Math.max(0, (h - (ROWS * (CELL + GAP) - GAP)) / 2);

    for (let c = 0; c < COLS; c++) {
      for (let r = 0; r < ROWS; r++) {
        const d = new Date(start);
        d.setDate(start.getDate() + c * ROWS + r);
        const x = c * (CELL + GAP);
        const y = offsetY + r * (CELL + GAP);
        if (d > today) {
          cr.setSourceRGBA(bg, bg, bg, dark ? 0.05 : 0.04);
        } else {
          const col = heatColor(heat.value(d), heat.max);
          if (col) cr.setSourceRGB(...col);
          else cr.setSourceRGBA(bg, bg, bg, dark ? 0.10 : 0.08);
        }
        roundedRect(cr, x, y, CELL, CELL, 2);
        cr.fill();
      }
    }
  });
  return area;
}

function makeMonthCalendar(heat) {
  const CELL = 26;
  const GAP = 4;
  const HEADER = 18;
  const monthRows = () => {
    const now = new Date();
    const startWd = (new Date(now.getFullYear(), now.getMonth(), 1).getDay() + 6) % 7;
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    return Math.ceil((startWd + daysInMonth) / 7);
  };
  const w = 7 * (CELL + GAP) - GAP;
  const h = HEADER + monthRows() * (CELL + GAP) - GAP;

  const area = new Gtk.DrawingArea();
  area.set_content_width(w);
  area.set_content_height(h);
  area.set_halign(Gtk.Align.CENTER);

  area.set_draw_func((_a, cr, _w, h) => {
    const dark = Adw.StyleManager.get_default().get_dark();
    const bg = dark ? 1.0 : 0.0;
    const names = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
    const offsetY = Math.max(0, (h - (HEADER + monthRows() * (CELL + GAP) - GAP)) / 2);

    cr.setFontSize(10);
    cr.setSourceRGBA(bg, bg, bg, 0.6);
    for (let i = 0; i < 7; i++) {
      const ext = cr.textExtents(names[i]);
      cr.moveTo(i * (CELL + GAP) + (CELL - ext.width) / 2, offsetY + 12);
      cr.showText(names[i]);
    }

    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const y = now.getFullYear();
    const m = now.getMonth();
    const startWd = (new Date(y, m, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(y, m + 1, 0).getDate();

    for (let d = 1; d <= daysInMonth; d++) {
      const date = new Date(y, m, d);
      const idx = startWd + (d - 1);
      const x = (idx % 7) * (CELL + GAP);
      const yy = offsetY + HEADER + Math.floor(idx / 7) * (CELL + GAP);
      const col = heatColor(heat.value(date), heat.max);
      if (col) cr.setSourceRGB(...col);
      else cr.setSourceRGBA(bg, bg, bg, dark ? 0.10 : 0.08);
      roundedRect(cr, x, yy, CELL, CELL, 4);
      cr.fill();

      cr.setFontSize(10);
      if (col && heat.value(date) >= heat.max * 0.5)
        cr.setSourceRGBA(1, 1, 1, 0.9);
      else
        cr.setSourceRGBA(bg, bg, bg, 0.8);
      const txt = String(d);
      const ext = cr.textExtents(txt);
      cr.moveTo(x + (CELL - ext.width) / 2, yy + (CELL + ext.height) / 2);
      cr.showText(txt);
    }
  });
  return area;
}

function makeWeekBars(heat) {
  const CELL = 46;
  const GAP = 8;
  const H = 130;
  const LABEL = 22;
  const w = 7 * (CELL + GAP) - GAP;
  const h = H + LABEL;

  const area = new Gtk.DrawingArea();
  area.set_content_width(w);
  area.set_content_height(h);
  area.set_halign(Gtk.Align.CENTER);

  area.set_draw_func((_a, cr, _w, hAlloc) => {
    const dark = Adw.StyleManager.get_default().get_dark();
    const bg = dark ? 1.0 : 0.0;
    const names = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const baseY = Math.max(0, (hAlloc - (H + LABEL)) / 2) + H;
    const top = baseY - (H - 20);

    for (let i = 0; i < 7; i++) {
      const d = new Date(today);
      d.setDate(today.getDate() - (6 - i));
      const v = heat.value(d);
      const x = i * (CELL + GAP);
      const frac = heat.max > 0 ? v / heat.max : 0;
      const barH = Math.max(v > 0 ? 4 : 2, (H - 20) * frac);
      const col = heatColor(v, heat.max);

      cr.setSourceRGBA(bg, bg, bg, dark ? 0.10 : 0.08);
      roundedRect(cr, x, top, CELL, H - 20, 6);
      cr.fill();

      if (col) cr.setSourceRGB(...col);
      else cr.setSourceRGBA(bg, bg, bg, dark ? 0.12 : 0.10);
      roundedRect(cr, x, baseY - barH, CELL, barH, 6);
      cr.fill();

      cr.setFontSize(9);
      cr.setSourceRGBA(bg, bg, bg, 0.65);
      const txt = v ? fmtMetric(v, heat.metric) : '';
      const ext = cr.textExtents(txt);
      cr.moveTo(x + (CELL - ext.width) / 2, baseY - barH - 4);
      cr.showText(txt);

      cr.setSourceRGBA(bg, bg, bg, 0.8);
      cr.setFontSize(10);
      const wd = names[d.getDay()];
      const ext2 = cr.textExtents(wd);
      cr.moveTo(x + (CELL - ext2.width) / 2, baseY + 14);
      cr.showText(wd);
    }
  });
  return area;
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

function makeStatRow({icon, title, subtitle, barFraction}) {
  const row = new Adw.PreferencesRow({activatable: false});
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    margin_top: 10,
    margin_bottom: 10,
    margin_start: 12,
    margin_end: 12,
  });
  const top = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 10});
  if (icon)
    top.append(new Gtk.Image({icon_name: icon}));
  top.append(new Gtk.Label({label: title, xalign: 0, hexpand: true, css_classes: ['ocu-stat-title']}));
  box.append(top);
  box.append(new Gtk.Label({label: subtitle, xalign: 0, css_classes: ['dim-label', 'caption']}));
  if (barFraction != null)
    box.append(makeShareBar(barFraction));
  row.set_child(box);
  return row;
}

export default class OpenCodeUsagePreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    const settings = this.getSettings();
    window.set_search_enabled(false);

    try {
      const provider = new Gtk.CssProvider();
      provider.load_from_string(CSS);
      Gtk.StyleContext.add_provider_for_display(
        Gdk.Display.get_default(), provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    } catch (_e) {
      /* sin estilos personalizados */
    }

    const iconDir = `${this.path ?? GLib.build_filenamev([
      GLib.get_user_data_dir(), 'gnome-shell', 'extensions', this.uuid,
    ])}/icons`;
    try {
      Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(iconDir);
    } catch (_e) {
      /* iconos del tema por defecto */
    }

    const statsPage = this._buildStatsPage(settings);
    window.add(statsPage);
    window.add(this._buildGeneralPage(settings));
    window.add(this._buildAdvancedPage(settings));
  }

  _buildGeneralPage(settings) {
    const page = new Adw.PreferencesPage({
      title: 'General',
      icon_name: 'ocu-settings-symbolic',
    });
    const groupUi = new Adw.PreferencesGroup({title: 'Planes mostrados'});

    const addSwitch = (key, title, subtitle) => {
      const row = new Adw.ActionRow({title, subtitle});
      const sw = new Gtk.Switch({active: settings.get_boolean(key), valign: Gtk.Align.CENTER});
      settings.bind(key, sw, 'active', 0);
      row.add_suffix(sw);
      groupUi.add(row);
    };
    addSwitch('show-go', 'OpenCode Go', 'Plan de bajo coste (api.opencode.ai/zen/go)');
    addSwitch('show-zen', 'OpenCode Zen', 'Plan Zen (requiere endpoint de cuota disponible)');

    page.add(groupUi);

    const groupQuota = new Adw.PreferencesGroup({
      title: 'Cuota',
      description: 'Los límites de 5 horas y semanal son el 20% y el 50% del mensual (según la documentación de OpenCode Go).',
    });
    const rowQuota = new Adw.SpinRow({
      title: 'Cuota mensual de referencia (US$)',
      subtitle: 'Límite mensual del modelo; ajusta según tu dashboard',
      digits: 2,
      adjustment: new Gtk.Adjustment({
        lower: 0, upper: 1000, step_increment: 5,
        value: settings.get_double('quota-monthly'),
      }),
    });
    rowQuota.connect('notify::value', () => {
      settings.set_double('quota-monthly', rowQuota.value);
    });
    groupQuota.add(rowQuota);
    page.add(groupQuota);

    return page;
  }

  _buildAdvancedPage(settings) {
    const page = new Adw.PreferencesPage({
      title: 'Avanzado',
      icon_name: 'ocu-sliders-symbolic',
    });
    const groupAdv = new Adw.PreferencesGroup({
      title: 'Red',
      description: 'Cloudflare bloquea User-Agents genéricos; si la extensión deja de funcionar, prueba con un User-Agent tipo "opencode/x.y.z".',
    });
    const rowUa = new Adw.EntryRow({title: 'User-Agent'});
    rowUa.set_text(settings.get_string('user-agent'));
    rowUa.connect('notify::text', () => settings.set_string('user-agent', rowUa.text));
    groupAdv.add(rowUa);
    page.add(groupAdv);
    return page;
  }

  _buildStatsPage(settings) {
    const page = new Adw.PreferencesPage({
      title: 'Estadísticas',
      icon_name: 'ocu-graph-symbolic',
    });

    /* --- Cuota: medidores + chips + leyenda --- */
    const groupQuota = new Adw.PreferencesGroup({
      title: 'Uso actual de OpenCode Go',
      description: 'Cuota en vivo desde la API',
    });

    const METRIC_INFO = [
      ['rolling', '5 horas'],
      ['weekly', 'Semanal'],
      ['monthly', 'Mensual'],
    ];
    const meters = {};
    const resetLabels = {};
    const remainLabels = {};
    const QUOTA_FRACTION = {rolling: 0.20, weekly: 0.50, monthly: 1.0};
    let lastUsage = null;

    const meterRow = new Adw.PreferencesRow({activatable: false});
    const meterBox = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 12,
      margin_top: 16,
      margin_bottom: 16,
      margin_start: 18,
      margin_end: 18,
    });
    for (const [key, label] of METRIC_INFO) {
      const col = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 4,
        hexpand: true,
        halign: Gtk.Align.CENTER,
      });
      const meter = makeMeter(96);
      const nameLabel = new Gtk.Label({label, css_classes: ['heading'], halign: Gtk.Align.CENTER});
      const resetLabel = new Gtk.Label({
        label: '—',
        css_classes: ['caption', 'dim-label'],
        halign: Gtk.Align.CENTER,
      });
      const remainLabel = new Gtk.Label({
        label: '',
        css_classes: ['caption', 'dim-label'],
        halign: Gtk.Align.CENTER,
      });
      col.append(meter.widget);
      col.append(nameLabel);
      col.append(resetLabel);
      col.append(remainLabel);
      meterBox.append(col);
      meters[key] = meter;
      resetLabels[key] = resetLabel;
      remainLabels[key] = remainLabel;
    }

    const updateRemaining = () => {
      const quota = settings.get_double('quota-monthly');
      if (lastUsage && quota > 0)
        groupQuota.set_description(`Cuota en vivo · referencia mensual $${quota.toFixed(2)} (5h 20% · semanal 50%)`);
      for (const [key] of METRIC_INFO) {
        if (!lastUsage?.[key]) {
          remainLabels[key].set_label('');
          continue;
        }
        const pct = lastUsage[key].percent ?? 0;
        const remainPct = Math.max(0, 100 - pct);
        if (quota > 0) {
          const limit = quota * QUOTA_FRACTION[key];
          const usd = limit * remainPct / 100;
          remainLabels[key].set_label(`queda ${remainPct}%  ·  $${usd.toFixed(2)}`);
        } else {
          remainLabels[key].set_label(`queda ${remainPct}%`);
        }
      }
    };
    settings.connect('changed::quota-monthly', updateRemaining);

    meterRow.set_child(meterBox);
    groupQuota.add(meterRow);
    page.add(groupQuota);

    /* --- Actividad conmutable (Año / Mes / Semana · métrica) --- */
    const heat = heatStorage();

    const groupHeat = new Adw.PreferencesGroup({title: 'Actividad'});

    const heatRow = new Adw.PreferencesRow({activatable: false});
    const heatBox = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 10,
      margin_top: 14,
      margin_bottom: 14,
    });

    const yearArea = makeYearHeatmap(heat);
    const monthArea = makeMonthCalendar(heat);
    const weekArea = makeWeekBars(heat);
    const stack = new Gtk.Stack();
    stack.set_vhomogeneous(false);
    stack.add_named(yearArea, 'year');
    stack.add_named(monthArea, 'month');
    stack.add_named(weekArea, 'week');

    const mkPills = (entries, onSelect) => {
      const box = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        halign: Gtk.Align.CENTER,
        css_classes: ['ocu-pills'],
      });
      const buttons = [];
      let first = null;
      for (const [key, title] of entries) {
        const btn = new Gtk.ToggleButton({label: title});
        if (first) btn.set_group(first); else first = btn;
        btn.connect('toggled', () => {
          if (btn.get_active()) onSelect(key);
        });
        box.append(btn);
        buttons.push(btn);
      }
      first.set_active(true);
      return {box, buttons, select: key => {
        const idx = entries.findIndex(([k]) => k === key);
        if (idx >= 0) buttons[idx].set_active(true);
      }};
    };

    const viewNames = [['year', 'Año'], ['month', 'Mes'], ['week', 'Semana']];
    const viewPills = mkPills(viewNames, name => stack.set_visible_child_name(name));
    stack.connect('notify::visible-child-name', () => {
      viewPills.select(stack.get_visible_child_name());
      if (typeof updateTotals === 'function') updateTotals();
    });

    const metricNames = [['tokens', 'Tokens'], ['cost', 'Coste'], ['sessions', 'Sesiones']];
    const metricPills = mkPills(metricNames, metric => {
      heat.metric = metric;
      heat.recomputeMax();
      yearArea.queue_draw();
      monthArea.queue_draw();
      weekArea.queue_draw();
    });

    heatBox.append(viewPills.box);
    heatBox.append(metricPills.box);
    heatBox.append(stack);

    const streakLabel = new Gtk.Label({
      css_classes: ['caption', 'dim-label'],
      halign: Gtk.Align.CENTER,
    });
    heatBox.append(streakLabel);

    const heatLegend = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 4,
      halign: Gtk.Align.CENTER,
    });
    heatLegend.append(new Gtk.Label({label: 'Menos', css_classes: ['caption', 'dim-label']}));
    for (const cls of ['ocu-heat-1', 'ocu-heat-2', 'ocu-heat-3', 'ocu-heat-4'])
      heatLegend.append(new Gtk.Box({css_classes: ['ocu-dot', cls]}));
    heatLegend.append(new Gtk.Label({label: 'Más', css_classes: ['caption', 'dim-label']}));
    heatBox.append(heatLegend);

    heatRow.set_child(heatBox);
    groupHeat.add(heatRow);
    page.add(groupHeat);

    function updateTotals() {
      if (heat.data.size === 0)
        return;
      const view = stack.get_visible_child_name() ?? 'year';
      const t = heat.totalsFor(view);
      groupHeat.set_description(
        `${t.days} días activos  ·  $${t.cost.toFixed(2)}  ·  ${fmtTokens(t.tokens)} tokens  ·  ${t.sessions} sesiones`);
    }

    /* --- Carpetas locales --- */
    const folderPeriods = new Adw.ExpanderRow({
      title: 'Resúmenes',
      subtitle: 'Hoy · 7 días · Este mes · Global',
      expanded: true,
    });
    const folderModels = new Adw.ExpanderRow({title: 'Por modelo', subtitle: 'Top 10 por coste'});
    const folderProjects = new Adw.ExpanderRow({title: 'Por proyecto', subtitle: 'Top 10 por coste'});
    const groupLocal = new Adw.PreferencesGroup({
      title: 'Estadísticas locales',
      description: 'Datos de opencode.db (solo lectura)',
    });
    groupLocal.add(folderPeriods);
    groupLocal.add(folderModels);
    groupLocal.add(folderProjects);
    page.add(groupLocal);

    /* --- Carga asíncrona --- */
    (async () => {
      try {
        const usage = await fetchUsage(settings);
        for (const [key] of METRIC_INFO) {
          const m = usage[key];
          if (!m) continue;
          const pct = m.percent ?? 0;
          meters[key].set(`${pct}%`, pct / 100, colorForPct(pct));
          const reset = fmtReset(m.resetsAt);
          resetLabels[key].set_label(reset ? `se reinicia en ${reset}` : '');
        }
        lastUsage = usage;
        updateRemaining();
      } catch (e) {
        groupQuota.set_description(`No disponible: ${e.message}`);
      }

      try {
        const rows = await query(HEATMAP_SQL);
        const data = new Map();
        for (const r of rows) {
          data.set(r.dia, {
            tokens: Number(r.tokens),
            cost: Number(r.coste),
            sessions: Number(r.sesiones),
          });
        }
        heat.data = data;
        heat.recomputeMax();
        yearArea.queue_draw();
        monthArea.queue_draw();
        weekArea.queue_draw();

        const {current, longest} = computeStreaks(heat.activeSet());
        streakLabel.set_label(`Racha actual: ${current} ${current === 1 ? 'día' : 'días'}  ·  Racha más larga: ${longest} días`);

        updateTotals();
      } catch (e) {
        groupHeat.set_description(`No disponible: ${e.message}`);
      }

      try {
        const periods = await query(PERIODS_SQL);
        const maxCost = Math.max(0.01, ...periods.map(r => Number(r.coste)));
        for (const r of periods) {
          folderPeriods.add_row(makeStatRow({
            icon: 'document-open-recent-symbolic',
            title: r.periodo,
            subtitle: `$${r.coste}  ·  ${r.n} sesiones  ·  ${fmtTokens(r.tokens)} tokens`,
            barFraction: Number(r.coste) / maxCost,
          }));
        }
      } catch (e) {
        folderPeriods.subtitle = `Error: ${e.message}`;
      }

      try {
        const models = await query(MODELS_SQL);
        if (models.length === 0)
          folderModels.subtitle = 'Sin datos';
        for (const m of models) {
          const row = new Adw.ActionRow({
            title: m.modelo ?? '(sin modelo)',
            subtitle: `$${m.coste}  ·  ${m.n} sesiones  ·  ${fmtTokens(m.tokens)} tokens`,
          });
          row.add_prefix(new Gtk.Image({icon_name: 'ocu-brain-symbolic'}));
          folderModels.add_row(row);
        }
      } catch (e) {
        folderModels.subtitle = `Error: ${e.message}`;
      }

      try {
        const projects = await query(PROJECTS_SQL);
        if (projects.length === 0)
          folderProjects.subtitle = 'Sin datos';
        for (const p of projects) {
          const name = p.proyecto === '/' ? '(raíz)' : (p.proyecto.split('/').pop() || p.ruta);
          const row = new Adw.ActionRow({
            title: name,
            subtitle: `$${p.coste}  ·  ${p.n} sesiones  ·  ${p.ruta}`,
          });
          row.add_prefix(new Gtk.Image({icon_name: 'folder-symbolic'}));
          folderProjects.add_row(row);
        }
      } catch (e) {
        folderProjects.subtitle = `Error: ${e.message}`;
      }
    })();

    return page;
  }
}
