import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup?version=3.0';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {loadModelLimits, matchModel} from './data.js';

const AUTH_PATH = '/.local/share/opencode/auth.json';
const USAGE_URL = 'https://opencode.ai/zen/go/v1/usage';
const AUTH_KEY = 'opencode-go';
const METRICS_KEYS = ['rolling', 'weekly', 'monthly'];

function metricLabel(key) {
  switch (key) {
    case 'rolling':
      return _('Uso de 5 horas');
    case 'weekly':
      return _('Uso Semanal');
    default:
      return _('Uso Mensual');
  }
}
const BAR_HEIGHT = 8;
const BAR_STATUS_COLORS = {
  warning: [0xe5 / 255, 0xa5 / 255, 0x0a / 255],
  exceeded: [0xe0 / 255, 0x1b / 255, 0x24 / 255],
};
const BAR_TRACK_ALPHA = 0.25;

/* Color de acento del Shell: [r,g,b] actual y suscripción a cambios. */
let _shellAccent = [0.21, 0.52, 0.89];
const _shellAccentListeners = new Set();
let _shellAccentHooked = false;

function shellAccent() {
  return _shellAccent;
}

function _readShellAccent() {
  try {
    const pair = St.ThemeContext.get_for_stage(global.stage)?.get_accent_color?.();
    const rgba = pair?.[0];
    if (rgba) {
      const s = rgba.to_string(); // "#rrggbb(ff)"
      _shellAccent = [
        parseInt(s.slice(1, 3), 16) / 255,
        parseInt(s.slice(3, 5), 16) / 255,
        parseInt(s.slice(5, 7), 16) / 255,
      ];
    }
  } catch (_e) {
    /* mantiene el último valor */
  }
}

function onShellAccentChanged(fn) {
  if (!_shellAccentHooked) {
    _shellAccentHooked = true;
    _readShellAccent();
    try {
      St.ThemeContext.get_for_stage(global.stage)
        .connect('notify::accent-color', () => {
          _readShellAccent();
          for (const f of _shellAccentListeners) f();
        });
    } catch (_e) {
      /* sin notificaciones de acento */
    }
  }
  _shellAccentListeners.add(fn);
  _readShellAccent();
  return () => _shellAccentListeners.delete(fn);
}

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');

const LOCAL_STATS_SQL = `
SELECT
  (SELECT version FROM session ORDER BY time_updated DESC LIMIT 1) AS version,
  (SELECT json_extract(model, '$.id') FROM session
     WHERE json_extract(model, '$.providerID') = 'opencode-go'
       AND strftime('%Y-%m', time_updated/1000, 'unixepoch', 'localtime')
           = strftime('%Y-%m', 'now', 'localtime')
     GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1) AS goModel;`;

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
  if (s === 0) return _('reiniciando...');
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return _('se reinicia en') + ` ${d}${_('d')} ${h}${_('h')}`;
  if (h > 0) return _('se reinicia en') + ` ${h}${_('h')} ${m}${_('m')}`;
  return _('se reinicia en') + ` ${m}${_('m')}`;
}

const OpenCodeUsageSection = GObject.registerClass(
class OpenCodeUsageSection extends PopupMenu.PopupBaseMenuItem {
  constructor(extension) {
    super({reactive: false, can_focus: false});
    this.add_style_class_name('ocu-section');
    this._ext = extension;
    this._settings = extension.getSettings();
    this._usage = null;
    this._usageError = null;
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
    this._settings.connect('changed::user-agent', () => this._refresh());
    this._settings.connect('changed::detect-version', () => this._refresh());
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

  async _fetchUsage() {
    const auth = this._readAuth();
    const key = auth?.[AUTH_KEY]?.key;
    if (!key) throw new Error(_('sin API key de OpenCode Go en auth.json'));
    const msg = Soup.Message.new('GET', USAGE_URL);
    msg.request_headers.append('Authorization', `Bearer ${key}`);
    msg.request_headers.append('x-opencode-client', 'cli');
    msg.request_headers.append('Accept', 'application/json');
    const bytes = await this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
    const body = JSON.parse(new TextDecoder().decode(bytes.get_data()));
    if (!body.usage) throw new Error(_('respuesta inesperada'));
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
        version: rows.version ?? null,
        goModel: rows.goModel ?? null,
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
    let usage = null;
    let usageError = null;
    if (this._settings.get_boolean('show-go')) {
      try {
        usage = await this._fetchUsage();
      } catch (e) {
        usageError = String(e.message ?? e);
      }
    }
    if (token !== this._refreshToken)
      return; // hay una actualización más reciente en curso
    this._usage = usage;
    this._usageError = usageError;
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

  _fillColor(colorKey) {
    return BAR_STATUS_COLORS[colorKey] ?? shellAccent();
  }

  _makeBar(pct, colorKey) {
    const area = new St.DrawingArea({style_class: 'ocu-bar', x_expand: true});
    area.set_height(BAR_HEIGHT);
    const off = onShellAccentChanged(() => area.queue_repaint());
    area.connect('destroy', () => off());
    area.connect('repaint', () => {
      const cr = area.get_context();
      const [w, h] = area.get_surface_size();
      cr.setSourceRGBA(0.5, 0.5, 0.5, BAR_TRACK_ALPHA);
      roundedRect(cr, 0, 0, w, h, h / 2);
      cr.fill();
      const fw = Math.round(w * pct / 100);
      if (fw > 0) {
        cr.setSourceRGBA(...this._fillColor(colorKey), 1);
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
      text: _('Uso de OpenCode'),
      style_class: 'ocu-header',
      x_expand: true,
    }));
    header.add_child(this._makeIconButton(
      'view-refresh-symbolic', _('Actualizar'), () => this.refresh()));
    header.add_child(this._makeIconButton(
      'preferences-system-symbolic', _('Preferencias'), () => {
        // Cerrar el menú del reloj antes de abrir la ventana de Preferencias,
        // si no esta se abre por detrás y pasa desapercibida.
        Main.panel.statusArea.dateMenu?.menu?.close();
        this._ext.openPreferences()?.catch?.(() => {});
      }));
    return header;
  }

  _rebuild() {
    this._contentBox.destroy_all_children();

    this._contentBox.add_child(this._makeHeader());

    if (!this._settings.get_boolean('show-go')) {
      this._contentBox.add_child(new St.Label({
        text: '  ' + _('OpenCode Go desactivado en Preferencias.'),
        style_class: 'ocu-sub',
      }));
      return;
    }

    if (!this._usage) {
      this._contentBox.add_child(new St.Label({
        text: '  ' + _('No disponible') + ': ' + (this._usageError ?? _('sin datos')),
        style_class: 'ocu-sub',
      }));
      return;
    }

    for (const key of METRICS_KEYS) {
      const label = metricLabel(key);
      const m = this._usage[key];
      if (!m) continue;
      const pct = Math.min(100, m.percent ?? 0);

      const row = new St.BoxLayout({vertical: true});
      const rowTop = new St.BoxLayout();
      const nameLabel = new St.Label({text: _(label), style_class: 'ocu-row-label', x_expand: true});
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

    const footer = this._makeFooter();
    if (footer)
      this._contentBox.add_child(footer);
  }

  _quotaInfo() {
    const monthly = this._usage?.monthly;
    if (!monthly)
      return null;
    const cache = loadModelLimits();
    const ref = this._settings.get_string('reference-model') || this._localStats?.goModel || '';
    const hit = cache ? matchModel(cache.models, ref) : null;
    const limit = hit ? hit.limit : this._settings.get_double('quota-monthly');
    if (!limit)
      return null;
    const pct = Math.min(100, monthly.percent ?? 0);
    return {
      limit,
      used: limit * pct / 100,
      left: limit * (1 - pct / 100),
    };
  }

  _makeFooter() {
    const q = this._quotaInfo();
    if (!q) return null;

    const box = new St.BoxLayout({
      style_class: 'ocu-footer',
      x_expand: true,
    });
    const used = new St.Label({
      text: `${_('Mes')} $${q.used.toFixed(2)} / $${q.limit.toFixed(2)}`,
      style_class: 'ocu-sub',
      x_expand: true,
    });
    used.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
    const left = new St.Label({
      text: `${_('queda')} $${q.left.toFixed(2)}`,
      style_class: 'ocu-sub',
    });
    box.add_child(used);
    box.add_child(left);
    return box;
  }

  destroy() {
    if (this._session) this._session.abort();
    super.destroy();
  }
});

export default class OpenCodeUsageExtension extends Extension {
  enable() {
    this.initTranslations();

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
