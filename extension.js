import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup?version=3.0';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const AUTH_PATH = '/.local/share/opencode/auth.json';
const USAGE_URL = {
  go: 'https://opencode.ai/zen/go/v1/usage',
  zen: 'https://opencode.ai/zen/v1/usage',
};
const AUTH_KEY = {
  go: 'opencode-go',
  zen: 'opencode',
};
const METRICS = [
  ['rolling', 'Uso de 5 horas'],
  ['weekly', 'Uso Semanal'],
  ['monthly', 'Uso Mensual'],
];
const BAR_HEIGHT = 8;
const BAR_COLORS = {
  ok: [0x26 / 255, 0xa2 / 255, 0x69 / 255],
  warning: [0xe5 / 255, 0xa5 / 255, 0x0a / 255],
  exceeded: [0xe0 / 255, 0x1b / 255, 0x24 / 255],
};
const BAR_TRACK = [0.5, 0.5, 0.5, 0.3];

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');

function fmtTokens(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}

const LOCAL_STATS_SQL = `
SELECT
  (SELECT printf('%.2f', COALESCE(SUM(cost), 0)) FROM session
     WHERE strftime('%Y-%m', time_updated/1000, 'unixepoch', 'localtime')
         = strftime('%Y-%m', 'now', 'localtime')) AS monthCost,
  (SELECT COALESCE(SUM(tokens_input + tokens_output), 0) FROM session
     WHERE strftime('%Y-%m', time_updated/1000, 'unixepoch', 'localtime')
         = strftime('%Y-%m', 'now', 'localtime')) AS monthTokens,
  (SELECT printf('%.2f', COALESCE(SUM(cost), 0)) FROM session
     WHERE date(time_updated/1000, 'unixepoch', 'localtime')
         = date('now', 'localtime')) AS todayCost,
  (SELECT COALESCE(SUM(tokens_input + tokens_output), 0) FROM session
     WHERE date(time_updated/1000, 'unixepoch', 'localtime')
         = date('now', 'localtime')) AS todayTokens,
  (SELECT version FROM session ORDER BY time_updated DESC LIMIT 1) AS version;`;

function roundedRect(cr, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  cr.newSubPath();
  cr.arc(x + rad, y + rad, rad, Math.PI, 1.5 * Math.PI);
  cr.arc(x + w - rad, y + rad, rad, 1.5 * Math.PI, 2 * Math.PI);
  cr.arc(x + w - rad, y + h - rad, rad, 0, 0.5 * Math.PI);
  cr.arc(x + rad, y + h - rad, rad, 0.5 * Math.PI, Math.PI);
  cr.closePath();
}

function fmtRemaining(resetsAt) {
  const t = Date.parse(resetsAt);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((t - Date.now()) / 1000));
  if (s === 0) return 'reiniciando...';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `se reinicia en ${d}d ${h}h`;
  if (h > 0) return `se reinicia en ${h}h ${m}m`;
  return `se reinicia en ${m}m`;
}

const OpenCodeUsageSection = GObject.registerClass(
class OpenCodeUsageSection extends PopupMenu.PopupBaseMenuItem {
  constructor(extension) {
    super({reactive: false, can_focus: false});
    this.add_style_class_name('ocu-section');
    this._ext = extension;
    this._settings = extension.getSettings();
    this._data = {};
    this._planError = {};
    this._localStats = null;
    this._refreshToken = 0;
    this._session = new Soup.Session({timeout: 15});
    this._session.set_user_agent(this._settings.get_string('user-agent'));

    this._contentBox = new St.BoxLayout({
      vertical: true,
      style_class: 'ocu-content',
      x_expand: true,
    });
    this.add_child(this._contentBox);
    this.x_expand = true;

    this._settings.connect('changed::show-go', () => this._refresh());
    this._settings.connect('changed::show-zen', () => this._refresh());
    this._settings.connect('changed::user-agent', () => this._refresh());
    this._settings.connect('changed::detect-version', () => this._refresh());
  }

  _plans() {
    const plans = [];
    if (this._settings.get_boolean('show-go')) plans.push('go');
    if (this._settings.get_boolean('show-zen')) plans.push('zen');
    return plans;
  }

  _readAuth() {
    try {
      const file = Gio.File.new_for_path(GLib.get_home_dir() + AUTH_PATH);
      const [, contents] = file.load_contents(null);
      return JSON.parse(new TextDecoder().decode(contents));
    } catch (e) {
      return null;
    }
  }

  async _fetchPlan(plan) {
    const auth = this._readAuth();
    const key = auth?.[AUTH_KEY[plan]]?.key;
    if (!key) throw new Error(`sin API key de ${plan} en auth.json`);
    const msg = Soup.Message.new('GET', USAGE_URL[plan]);
    msg.request_headers.append('Authorization', `Bearer ${key}`);
    msg.request_headers.append('x-opencode-client', 'cli');
    msg.request_headers.append('Accept', 'application/json');
    const bytes = await this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
    const body = JSON.parse(new TextDecoder().decode(bytes.get_data()));
    if (!body.usage) throw new Error('respuesta inesperada');
    return body.usage;
  }

  async _readLocalStats() {
    try {
      const dbPath = GLib.get_user_data_dir() + '/opencode/opencode.db';
      if (!GLib.file_test(dbPath, GLib.FileTest.EXISTS))
        return null;
      const proc = Gio.Subprocess.new(
        ['sqlite3', '-readonly', '-json', dbPath, LOCAL_STATS_SQL],
        Gio.SubprocessFlags.STDOUT_PIPE);
      const [stdout] = await proc.communicate_utf8_async(null, null);
      const rows = JSON.parse(stdout)[0];
      if (!rows) return null;
      return {
        monthCost: rows.monthCost ?? '0.00',
        monthTokens: Number(rows.monthTokens ?? 0),
        todayCost: rows.todayCost ?? '0.00',
        todayTokens: Number(rows.todayTokens ?? 0),
        version: rows.version ?? null,
      };
    } catch (e) {
      return null;
    }
  }

  _userAgent(version) {
    if (this._settings.get_boolean('detect-version') && version)
      return `opencode/${version}`;
    return this._settings.get_string('user-agent');
  }

  async refresh() {
    const token = ++this._refreshToken;
    const stats = await this._readLocalStats();
    this._session.set_user_agent(this._userAgent(stats?.version));
    const plans = this._plans();
    const data = {};
    const errors = {};
    await Promise.all(plans.map(async p => {
      try {
        data[p] = await this._fetchPlan(p);
      } catch (e) {
        errors[p] = String(e.message ?? e);
      }
    }));
    if (token !== this._refreshToken)
      return; // hay una actualización más reciente en curso
    this._data = data;
    this._planError = errors;
    this._localStats = stats;
    this._rebuild();
  }

  _refresh() {
    this.refresh();
  }

  _fillKey(status, pct) {
    if (status && status !== 'ok')
      return status === 'exceeded' || status === 'limited' ? 'exceeded' : 'warning';
    if (pct >= 80) return 'exceeded';
    if (pct >= 50) return 'warning';
    return 'ok';
  }

  _makeBar(pct, colorKey) {
    const area = new St.DrawingArea({style_class: 'ocu-bar', x_expand: true});
    area.set_height(BAR_HEIGHT);
    area.connect('repaint', () => {
      const cr = area.get_context();
      const [w, h] = area.get_surface_size();
      cr.setSourceRGBA(...BAR_TRACK);
      roundedRect(cr, 0, 0, w, h, h / 2);
      cr.fill();
      const fw = Math.round(w * pct / 100);
      if (fw > 0) {
        cr.setSourceRGBA(...BAR_COLORS[colorKey], 1);
        roundedRect(cr, 0, 0, fw, h, h / 2);
        cr.fill();
      }
      cr.$dispose();
    });
    area.connect('notify::width', () => area.queue_repaint());
    return area;
  }

  _makeIconButton(iconName, accessibleName, onClick) {
    const button = new St.Button({
      style_class: 'ocu-icon-button',
      can_focus: true,
      accessible_name: accessibleName,
      child: new St.Icon({icon_name: iconName, style_class: 'ocu-icon'}),
    });
    button.connect('clicked', onClick);
    return button;
  }

  _makeHeader() {
    const header = new St.BoxLayout({style_class: 'ocu-header-row', x_expand: true});
    header.add_child(new St.Label({
      text: 'Uso de OpenCode',
      style_class: 'ocu-header',
      x_expand: true,
    }));
    header.add_child(this._makeIconButton(
      'view-refresh-symbolic', 'Actualizar', () => this.refresh()));
    header.add_child(this._makeIconButton(
      'preferences-system-symbolic', 'Preferencias',
      () => this._ext.openPreferences()?.catch?.(() => {})));
    return header;
  }

  _rebuild() {
    this._contentBox.destroy_all_children();

    this._contentBox.add_child(this._makeHeader());

    const plans = this._plans();
    if (plans.length === 0) {
      this._contentBox.add_child(new St.Label({
        text: '  Ningún plan activado en Preferencias.',
        style_class: 'ocu-sub',
      }));
      return;
    }

    for (const plan of plans) {
      const usage = this._data?.[plan];

      if (plans.length > 1) {
        this._contentBox.add_child(new St.Label({
          text: plan === 'go' ? 'Go' : 'Zen',
          style_class: 'ocu-plan-title',
        }));
      }

      if (!usage) {
        this._contentBox.add_child(new St.Label({
          text: `  No disponible: ${this._planError?.[plan] ?? 'sin datos'}`,
          style_class: 'ocu-sub',
        }));
        continue;
      }

      for (const [key, label] of METRICS) {
        const m = usage[key];
        if (!m) continue;
        const pct = Math.min(100, m.percent ?? 0);

        const row = new St.BoxLayout({vertical: true});
        const rowTop = new St.BoxLayout();
        const nameLabel = new St.Label({text: label, style_class: 'ocu-row-label', x_expand: true});
        const pctLabel = new St.Label({text: `${pct}%`});
        rowTop.add_child(nameLabel);
        rowTop.add_child(pctLabel);

        const bar = this._makeBar(pct, this._fillKey(m.status, pct));

        const sub = new St.Label({
          text: `  ${fmtRemaining(m.resetsAt)}`,
          style_class: 'ocu-sub',
        });

        row.add_child(rowTop);
        row.add_child(bar);
        row.add_child(sub);
        this._contentBox.add_child(row);
      }
    }

    const footer = this._makeFooter();
    if (footer)
      this._contentBox.add_child(footer);
  }

  _makeFooter() {
    const s = this._localStats;
    if (!s) return null;

    const box = new St.BoxLayout({
      style_class: 'ocu-footer',
      x_expand: true,
    });
    const today = new St.Label({
      text: `Hoy $${s.todayCost} · ${fmtTokens(s.todayTokens)} tok`,
      style_class: 'ocu-sub',
      x_expand: true,
    });
    today.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
    const month = new St.Label({
      text: `Mes $${s.monthCost} · ${fmtTokens(s.monthTokens)} tok`,
      style_class: 'ocu-sub',
    });
    box.add_child(today);
    box.add_child(month);
    return box;
  }

  destroy() {
    if (this._session) this._session.abort();
    super.destroy();
  }
});

export default class OpenCodeUsageExtension extends Extension {
  enable() {
    const dateMenu = Main.panel.statusArea.dateMenu;
    if (!dateMenu) {
      console.warn('[opencode-usage] no se encontró el menú de fecha/notificaciones');
      return;
    }
    this._dateMenu = dateMenu;

    this._section = new OpenCodeUsageSection(this);
    this._dateMenu.menu.addMenuItem(this._section);

    this._openId = this._dateMenu.menu.connect('open-state-changed', (_m, open) => {
      if (open) this._section.refresh();
    });

    this._section.refresh();
  }

  disable() {
    if (this._dateMenu && this._openId)
      this._dateMenu.menu.disconnect(this._openId);
    this._openId = null;

    this._section?.destroy();
    this._section = null;
    this._dateMenu = null;
  }
}
