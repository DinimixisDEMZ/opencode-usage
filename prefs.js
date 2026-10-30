import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {loadModelLimits, saveModelLimits, fetchModelLimits} from './data.js';

export default class OpenCodeUsagePreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    this.initTranslations();
    const settings = this.getSettings();
    window.set_search_enabled(false);

    const iconDir = `${this.path ?? GLib.build_filenamev([
      GLib.get_user_data_dir(), 'gnome-shell', 'extensions', this.uuid,
    ])}/icons`;
    try {
      Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(iconDir);
    } catch (_e) {
      /* iconos del tema por defecto */
    }

    window.add(this._buildGeneralPage(settings));
    window.add(this._buildAdvancedPage(settings));
  }


  _buildGeneralPage(settings) {
    const page = new Adw.PreferencesPage({
      title: _('General'),
      icon_name: 'ocu-settings-symbolic',
    });
    const groupUi = new Adw.PreferencesGroup({title: _('Planes mostrados')});

    const addSwitch = (key, title, subtitle) => {
      const row = new Adw.ActionRow({title, subtitle});
      const sw = new Gtk.Switch({active: settings.get_boolean(key), valign: Gtk.Align.CENTER});
      settings.bind(key, sw, 'active', 0);
      row.add_suffix(sw);
      groupUi.add(row);
    };
    addSwitch('show-go', _('Mostrar uso de OpenCode Go'), _('Sección en el menú del reloj'));

    page.add(groupUi);

    const groupQuota = new Adw.PreferencesGroup({
      title: _('Cuota'),
      description: _('Los límites de 5h y semanal son el 20% y el 50% del mensual (documentación de OpenCode Go).'),
    });

    const rowModel = new Adw.ComboRow({
      title: _('Modelo de referencia'),
      subtitle: _('Determina la cuota mensual con la que se calcula el restante'),
    });
    const quotaHint = (n, when) => n === 0
      ? _('Pulsa "Actualizar" para cargar los modelos y sus cuotas desde la documentación oficial.')
      : `${n} ${_('modelos cargados')}${when ? ' · ' + when.slice(0, 10) : ''} · 5h 20% · semanal 50% · mensual 100%.`;

    const rebuildModelList = () => {
      const cache = loadModelLimits();
      const models = cache?.models ?? [];
      const list = new Gtk.StringList();
      list.append(_('Automático (modelo más usado)'));
      for (const m of models)
        list.append(`${m.model} — $${m.limit}`);
      rowModel.set_model(list);
      const current = settings.get_string('reference-model');
      const i = current ? models.findIndex(m => m.model === current) : -1;
      rowModel.set_selected(i >= 0 ? i + 1 : 0);
      groupQuota.set_description(quotaHint(models.length, cache?.fetchedAt));
    };
    rowModel.connect('notify::selected', () => {
      const models = loadModelLimits()?.models ?? [];
      const sel = rowModel.get_selected();
      settings.set_string('reference-model',
        sel === 0 ? '' : (models[sel - 1]?.model ?? ''));
    });

    const rowRefresh = new Adw.ActionRow({
      title: _('Modelos y cuotas'),
      subtitle: _('Desde la documentación oficial de OpenCode Go'),
    });
    const btnRefresh = new Gtk.Button({label: _('Actualizar'), valign: Gtk.Align.CENTER});
    btnRefresh.connect('clicked', async () => {
      btnRefresh.set_sensitive(false);
      btnRefresh.set_label('…');
      try {
        saveModelLimits(await fetchModelLimits(settings));
        rebuildModelList();
      } catch (e) {
        rowRefresh.set_subtitle(_('Error') + ': ' + e.message);
      } finally {
        btnRefresh.set_label('Actualizar');
        btnRefresh.set_sensitive(true);
      }
    });
    rowRefresh.add_suffix(btnRefresh);

    const rowQuota = new Adw.SpinRow({
      title: _('Cuota mensual de respaldo (US$)'),
      subtitle: _('Se usa si no hay modelos cargados'),
      digits: 2,
      adjustment: new Gtk.Adjustment({
        lower: 0, upper: 1000, step_increment: 5,
        value: settings.get_double('quota-monthly'),
      }),
    });
    rowQuota.connect('notify::value', () => {
      settings.set_double('quota-monthly', rowQuota.value);
    });

    groupQuota.add(rowModel);
    groupQuota.add(rowRefresh);
    groupQuota.add(rowQuota);
    rebuildModelList();
    page.add(groupQuota);

    return page;
  }

  _buildAdvancedPage(settings) {
    const page = new Adw.PreferencesPage({
      title: _('Avanzado'),
      icon_name: 'ocu-sliders-symbolic',
    });
    const groupAdv = new Adw.PreferencesGroup({
      title: _('Red'),
      description: _('Cloudflare bloquea User-Agents genéricos; hay que imitar el del CLI de opencode.'),
    });

    const rowDetect = new Adw.ActionRow({
      title: _('Detectar versión de OpenCode'),
      subtitle: _('Usa el User-Agent del CLI v2 (opencode/canal/versión/cli) de la última sesión'),
    });
    const swDetect = new Gtk.Switch({
      active: settings.get_boolean('detect-version'),
      valign: Gtk.Align.CENTER,
    });
    settings.bind('detect-version', swDetect, 'active', 0);
    rowDetect.add_suffix(swDetect);
    groupAdv.add(rowDetect);

    const rowUa = new Adw.EntryRow({title: _('User-Agent (respaldo)')});
    rowUa.set_text(settings.get_string('user-agent'));
    rowUa.connect('notify::text', () => settings.set_string('user-agent', rowUa.text));
    rowUa.set_sensitive(!settings.get_boolean('detect-version'));
    settings.connect('changed::detect-version', () => {
      rowUa.set_sensitive(!settings.get_boolean('detect-version'));
    });
    groupAdv.add(rowUa);

    page.add(groupAdv);
    return page;
  }

}
