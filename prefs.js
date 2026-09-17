import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {query, fetchUsage, PERIODS_SQL, MODELS_SQL, PROJECTS_SQL, HEATMAP_SQL,
  loadModelLimits, saveModelLimits, fetchModelLimits, matchModel, mostUsedGoModel} from './data.js';
import {
  CSS, colorForPct, fmtTokens, fmtReset, heatStorage, computeStreaks,
  makeMeter, makeYearHeatmap, makeMonthCalendar, makeWeekBars, makeStatRow,
} from './widgets.js';

const periodName = (p) => {
  switch (p) {
    case 'Hoy': return _('Hoy');
    case '7 días': return _('7 días');
    case 'Este mes': return _('Este mes');
    case 'Global': return _('Global');
    default: return p;
  }
};

export default class OpenCodeUsagePreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    this.initTranslations();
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
      subtitle: _('Usa opencode/x.y.z (de la última sesión) como User-Agent'),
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

  _buildStatsPage(settings) {
    const page = new Adw.PreferencesPage({
      title: _('Estadísticas'),
      icon_name: 'ocu-graph-symbolic',
    });

    /* --- Cuota: medidores + chips + leyenda --- */
    const groupQuota = new Adw.PreferencesGroup({
      title: _('Uso actual de OpenCode Go'),
      description: _('Cuota en vivo desde la API'),
    });

    const METRIC_INFO = [
      ['rolling', _('5 horas')],
      ['weekly', _('Semanal')],
      ['monthly', _('Mensual')],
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

    let effLimit = null;
    let effLabel = '';

    const resolveQuota = async () => {
      const cache = loadModelLimits();
      let refId = settings.get_string('reference-model');
      if (!refId)
        refId = await mostUsedGoModel();
      const hit = cache ? matchModel(cache.models, refId) : null;
      effLimit = hit ? hit.limit : null;
      effLabel = hit ? `${hit.model} · $${hit.limit}`
        : `respaldo $${settings.get_double('quota-monthly').toFixed(2)}`;
    };

    const updateRemaining = () => {
      const quota = effLimit ?? settings.get_double('quota-monthly');
      if (lastUsage)
        groupQuota.set_description(`${_('Cuota en vivo')} · ${effLabel || `$${quota.toFixed(2)}`} · 5h 20% · sem 50%`);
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
          remainLabels[key].set_label(`${_('queda')} ${remainPct}%  ·  $${usd.toFixed(2)}`);
        } else {
          remainLabels[key].set_label(`${_('queda')} ${remainPct}%`);
        }
      }
    };
    settings.connect('changed::quota-monthly', updateRemaining);
    settings.connect('changed::reference-model', async () => {
      await resolveQuota();
      updateRemaining();
    });

    meterRow.set_child(meterBox);
    groupQuota.add(meterRow);
    page.add(groupQuota);

    /* --- Actividad conmutable (Año / Mes / Semana · métrica) --- */
    const heat = heatStorage();

    const groupHeat = new Adw.PreferencesGroup({title: _('Actividad')});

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

    const viewNames = [['year', _('Año')], ['month', _('Mes')], ['week', _('Semana')]];
    const viewPills = mkPills(viewNames, name => stack.set_visible_child_name(name));
    stack.connect('notify::visible-child-name', () => {
      viewPills.select(stack.get_visible_child_name());
      if (typeof updateTotals === 'function') updateTotals();
    });

    const metricNames = [['tokens', _('Tokens')], ['cost', _('Coste')], ['sessions', _('Sesiones')]];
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
    heatLegend.append(new Gtk.Label({label: _('Menos'), css_classes: ['caption', 'dim-label']}));
    for (const cls of ['ocu-heat-1', 'ocu-heat-2', 'ocu-heat-3', 'ocu-heat-4'])
      heatLegend.append(new Gtk.Box({css_classes: ['ocu-dot', cls]}));
    heatLegend.append(new Gtk.Label({label: _('Más'), css_classes: ['caption', 'dim-label']}));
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
      title: _('Resúmenes'),
      subtitle: _('Hoy · 7 días · Este mes · Global'),
      expanded: true,
    });
    const folderModels = new Adw.ExpanderRow({title: _('Por modelo'), subtitle: _('Top 10 por coste')});
    const folderProjects = new Adw.ExpanderRow({title: _('Por proyecto'), subtitle: _('Top 10 por coste')});
    const groupLocal = new Adw.PreferencesGroup({
      title: _('Estadísticas locales'),
      description: _('Datos de opencode.db (solo lectura)'),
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
        await resolveQuota();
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
        streakLabel.set_label(`${_('Racha actual')}: ${current}  ·  ${_('Racha más larga')}: ${longest}`);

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
            title: periodName(r.periodo),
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
          folderModels.subtitle = _('Sin datos');
        for (const m of models) {
          const row = new Adw.ActionRow({
            title: m.modelo ?? _('(sin modelo)'),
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
          folderProjects.subtitle = _('Sin datos');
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

