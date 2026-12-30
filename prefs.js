import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fetchUsage, periodStats, topModels, statsAll, activityMap,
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
    default: return p;
  }
};

/* El CLI no atribuye coste a sesiones recientes de Go: solo se muestra
   cuando es mayor que cero, para no dar la impresión de consumo gratuito. */
const statSubtitle = ({cost, steps, tokens}) => {
  const parts = [];
  if (cost > 0)
    parts.push(`$${cost.toFixed(2)}`);
  parts.push(`${steps} ${_('pasos')}`, `${fmtTokens(tokens)} tokens`);
  return parts.join('  ·  ');
};

/* Volumen de trabajo y de tokens (incluida la caché, que en Go explica la
   mayor parte de la lectura) en una sola línea. */
const periodSubtitle = r => {
  const parts = [];
  if (r.cost > 0)
    parts.push(`$${r.cost.toFixed(2)}`);
  parts.push(
    `${r.sessions} ${_('sesiones')}`,
    `${r.prompts} ${_('prompts')}`,
    `${r.steps} ${_('pasos')}`,
    `${fmtTokens(r.tokens)} tokens`,
  );
  if (r.cache > 0)
    parts.push(`${fmtTokens(r.cache)} ${_('de caché')}`);
  return parts.join('  ·  ');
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
    const offersPage = this._buildOffersPage(settings);
    window.add(offersPage);
    window.add(statsPage);
    window.add(this._buildGeneralPage(settings, window, offersPage));
  }


  _buildGeneralPage(settings, window, offersPage) {
    const page = new Adw.PreferencesPage({
      title: _('General'),
      icon_name: 'ocu-settings-symbolic',
    });
    const groupUi = new Adw.PreferencesGroup({title: _('Menú del reloj')});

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
      ? _('Pulsa "Actualizar" para cargar los modelos y sus cuotas desde la consola pública.')
      : `${n} ${_('modelos cargados')}${when ? ' · ' + when.slice(0, 10) : ''} · 5h 20% · semanal 50% · mensual 100%.`;

    let syncingModel = false;
    let currentModels = [];
    const rebuildModelList = async () => {
      syncingModel = true;
      const cache = await loadModelLimits(settings.get_string('plan'));
      const models = currentModels = cache?.models ?? [];
      const current = settings.get_string('reference-model');
      const list = new Gtk.StringList();
      list.append(_('Automático (modelo más usado)'));
      for (const m of models) {
        const tail = m.limit ? `$${m.limit}` : (m.free ? _('Gratis') : _('sin límite'));
        list.append(`${m.model} — ${tail}`);
      }
      const i = current ? models.findIndex(m => m.model === current) : -1;
      rowModel.set_model(list);
      rowModel.set_selected(i >= 0 ? i + 1 : 0);
      syncingModel = false;
      groupQuota.set_description(quotaHint(models.length, cache?.fetchedAt));
    };
    rowModel.connect('notify::selected', () => {
      if (syncingModel)
        return;
      const sel = rowModel.get_selected();
      settings.set_string('reference-model',
        sel === 0 ? '' : (currentModels[sel - 1]?.model ?? ''));
    });

    const rowRefresh = new Adw.ActionRow({
      title: _('Modelos y cuotas'),
      subtitle: _('Desde la consola pública de Go'),
    });
    const btnRefresh = new Gtk.Button({label: _('Actualizar'), valign: Gtk.Align.CENTER});
    btnRefresh.connect('clicked', async () => {
      btnRefresh.set_sensitive(false);
      btnRefresh.set_label('…');
      try {
        saveModelLimits(await fetchModelLimits(settings.get_string('plan')),
          settings.get_string('plan'));
        await rebuildModelList();
      } catch (e) {
        rowRefresh.set_subtitle(_('Error') + ': ' + e.message);
      } finally {
        btnRefresh.set_label('Actualizar');
        btnRefresh.set_sensitive(true);
      }
    });
    rowRefresh.add_suffix(btnRefresh);

    const rowOffers = new Adw.ActionRow({
      title: _('Ofertas y recomendación'),
      subtitle: _('Modelos ordenados por consumo'),
    });
    const btnOffers = new Gtk.Button({label: _('Ver'), valign: Gtk.Align.CENTER});
    btnOffers.connect('clicked', () => window.set_visible_page(offersPage));
    rowOffers.add_suffix(btnOffers);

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

    const PLANS = [['go', _('Go')], ['go-plus', _('Go Plus')], ['go-teams', _('Go Teams')]];
    const rowPlan = new Adw.ComboRow({
      title: _('Plan de OpenCode Go'),
      subtitle: _('Elige la columna de límites de la consola'),
    });
    const planList = new Gtk.StringList();
    for (const [, label] of PLANS)
      planList.append(label);
    rowPlan.set_model(planList);
    const planIdx = PLANS.findIndex(([id]) => id === settings.get_string('plan'));
    rowPlan.set_selected(planIdx >= 0 ? planIdx : 0);
    rowPlan.connect('notify::selected', () => {
      const id = PLANS[rowPlan.get_selected()]?.[0] ?? 'go';
      if (id === settings.get_string('plan'))
        return;
      settings.set_string('plan', id);
      btnRefresh.clicked();
    });

    groupQuota.add(rowPlan);
    groupQuota.add(rowModel);
    groupQuota.add(rowRefresh);
    groupQuota.add(rowOffers);
    groupQuota.add(rowQuota);
    rebuildModelList();
    page.add(groupQuota);

    return page;
  }

  _buildOffersPage(settings) {
    const page = new Adw.PreferencesPage({
      title: _('Ofertas'),
      icon_name: 'starred-symbolic',
    });

    const group = new Adw.PreferencesGroup({
      title: _('Modelos y ofertas'),
    });

    const rowSort = new Adw.ComboRow({title: _('Ordenar por')});
    const sortList = new Gtk.StringList();
    sortList.append(_('Menos consumo'));
    sortList.append(_('Mayor allowance'));
    rowSort.set_model(sortList);
    rowSort.set_selected(0);
    group.add(rowSort);

    const rowRefresh = new Adw.ActionRow({
      title: _('Actualizar ofertas'),
      subtitle: _('Desde la consola pública de Go'),
    });
    const btnRefresh = new Gtk.Button({label: _('Actualizar'), valign: Gtk.Align.CENTER});
    rowRefresh.add_suffix(btnRefresh);
    group.add(rowRefresh);

    const listGroup = new Adw.PreferencesGroup();
    page.add(group);
    page.add(listGroup);

    let models = [];
    let rows = [];
    const useButtons = new Map();

    /* Cambiar el modelo de referencia solo afecta a dos botones: recrear la
       lista perdería el scroll y el foco de la fila pulsada. */
    const setCurrent = model => {
      for (const [name, btn] of useButtons) {
        const inUse = name === model;
        btn.set_label(inUse ? _('En uso') : _('Usar'));
        btn.set_sensitive(!inUse);
      }
    };

    const fmtNum = n => n == null ? '—'
      : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const fmtContext = n => {
      if (!n)
        return null;
      if (n >= 1048576)
        return `${Math.round(n / 1048576)}M`;
      if (n >= 1000)
        return `${Math.round(n / 1000)}K`;
      return String(n);
    };
    const subtitleOf = m => {
      const parts = [];
      parts.push(m.free ? _('Gratis') : `${fmtNum(m.requests5h)} ${_('pet./5 h')}`);
      parts.push(m.limit ? `${_('límite')} $${m.limit}` : _('sin límite'));
      const ctx = fmtContext(m.context);
      if (ctx)
        parts.push(`${_('contexto')} ${ctx}`);
      if (m.retentionDays != null)
        parts.push(`${_('retención')} ${m.retentionDays} d`);
      return parts.join(' · ');
    };
    /* Dos ejes con vocabularios distintos pero del mismo IDK: candados para
       la licencia de los pesos, ojos para la privacidad de los datos. */
    const licenseIcon = m => {
      if (m.contributor)
        return ['ocu-padlock-exclamation-symbolic', _('Licencia especial (Contributor: comparte datos para entrenar)'), 'warning'];
      if (m.openWeights === true)
        return ['ocu-padlock-open-symbolic', _('Pesos abiertos (open weights)'), 'success'];
      if (m.openWeights === false)
        return ['ocu-padlock-closed-symbolic', _('Cerrado (propietario)'), 'error'];
      return null;
    };
    const dataIcon = m => {
      const ret = m.retentionDays != null ? ` · ${_('retención')} ${m.retentionDays} d` : '';
      if (m.contributor || m.training === true)
        return ['ocu-eye-open-symbolic', _('Recopila datos para entrenar: Sí') + ret, 'error'];
      if (m.training === false) {
        const retained = m.retentionDays != null && m.retentionDays > 0;
        return [retained ? 'ocu-eye-symbolic' : 'ocu-eye-closed-symbolic',
          _('No recopila para entrenar (por defecto)') + ret,
          retained ? 'warning' : 'success'];
      }
      return ['ocu-eye-symbolic', _('Recopilación de datos: según la configuración de privacidad') + ret, 'warning'];
    };

    const render = () => {
      for (const row of rows) {
        listGroup.remove(row);
        row.destroy();
      }
      rows = [];
      useButtons.clear();

      const sorted = [...models].sort((a, b) => {
        if (rowSort.get_selected() === 1) {
          const la = a.limit ?? (a.free ? Number.MAX_SAFE_INTEGER : -1);
          const lb = b.limit ?? (b.free ? Number.MAX_SAFE_INTEGER : -1);
          return lb - la;
        }
        const ra = a.free ? Number.MAX_SAFE_INTEGER : (a.requests5h ?? -1);
        const rb = b.free ? Number.MAX_SAFE_INTEGER : (b.requests5h ?? -1);
        if (rb !== ra)
          return rb - ra;
        return (b.limit ?? 0) - (a.limit ?? 0);
      });

      const current = settings.get_string('reference-model');
      sorted.forEach(m => {
        const row = new Adw.ActionRow({title: m.model, subtitle: subtitleOf(m)});
        const prefix = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
        for (const ic of [licenseIcon(m), dataIcon(m)]) {
          if (ic) {
            prefix.append(new Gtk.Image({
              icon_name: ic[0],
              tooltip_text: ic[1],
              css_classes: [ic[2]],
            }));
          }
        }
        if (prefix.get_first_child())
          row.add_prefix(prefix);
        const inUse = current === m.model;
        const use = new Gtk.Button({
          label: inUse ? _('En uso') : _('Usar'),
          valign: Gtk.Align.CENTER,
          tooltip_text: _('Usar como modelo de referencia'),
        });
        use.set_sensitive(!inUse);
        use.connect('clicked', () => {
          settings.set_string('reference-model', m.model);
          setCurrent(m.model);
        });
        useButtons.set(m.model, use);
        row.add_suffix(use);
        listGroup.add(row);
        rows.push(row);
      });
    };

    const refresh = async () => {
      btnRefresh.set_sensitive(false);
      btnRefresh.set_label('…');
      try {
        models = await fetchModelLimits(settings.get_string('plan'));
        saveModelLimits(models, settings.get_string('plan'));
        render();
      } catch (e) {
        rowRefresh.set_subtitle(_('Error') + ': ' + e.message);
      } finally {
        btnRefresh.set_label(_('Actualizar'));
        btnRefresh.set_sensitive(true);
      }
    };

    btnRefresh.connect('clicked', refresh);
    settings.connect('changed::plan', () => refresh());
    settings.connect('changed::reference-model',
      () => setCurrent(settings.get_string('reference-model')));
    rowSort.connect('notify::selected', render);
    (async () => {
      models = (await loadModelLimits(settings.get_string('plan')))?.models ?? [];
      render();
      if (models.length === 0)
        refresh();
    })();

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
      const cache = await loadModelLimits(settings.get_string('plan'));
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

    heatBox.append(viewPills.box);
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
        `${t.days} ${_('días activos')}  ·  ${fmtTokens(t.steps)} ${_('pasos')}`);
    }

    /* --- Carpetas locales --- */
    const folderPeriods = new Adw.ExpanderRow({
      title: _('Resúmenes'),
      subtitle: _('Hoy · 7 días · Este mes'),
      expanded: true,
    });
    const folderModels = new Adw.ExpanderRow({title: _('Por modelo'), subtitle: _('Top 10 por coste')});
    const groupLocal = new Adw.PreferencesGroup({
      title: _('Estadísticas locales'),
      description: _('Datos de opencode v2 (opencode stats --json)'),
    });
    groupLocal.add(folderPeriods);
    groupLocal.add(folderModels);
    page.add(groupLocal);

    /* --- Carga asíncrona --- */
    (async () => {
      try {
        const usage = await fetchUsage();
        for (const [key] of METRIC_INFO) {
          const m = usage[key];
          if (!m) continue;
          const pct = m.percent ?? 0;
          meters[key].set(`${pct}%`, pct / 100, colorForPct(pct));
          const reset = fmtReset(m.resetsAt);
          resetLabels[key].set_label(reset ? `${_('se reinicia en')} ${reset}` : '');
        }
        lastUsage = usage;
        await resolveQuota();
        updateRemaining();
      } catch (e) {
        groupQuota.set_description(`${_('No disponible')}: ${e.message}`);
      }

      try {
        const stats = await statsAll();
        heat.data = activityMap(stats?.activity);
        heat.recomputeMax();
        yearArea.queue_draw();
        monthArea.queue_draw();
        weekArea.queue_draw();

        const {current, longest} = computeStreaks(heat.activeSet());
        streakLabel.set_label(`${_('Racha actual')}: ${current}  ·  ${_('Racha más larga')}: ${longest}`);

        updateTotals();
      } catch (e) {
        groupHeat.set_description(`${_('No disponible')}: ${e.message}`);
      }

      try {
        const periods = await periodStats();
        const maxSteps = Math.max(1, ...periods.map(r => r.steps));
        for (const r of periods) {
          folderPeriods.add_row(makeStatRow({
            icon: 'ocu-analysis-symbolic',
            title: periodName(r.periodo),
            subtitle: periodSubtitle(r),
            barFraction: r.steps / maxSteps,
          }));
        }
      } catch (e) {
        folderPeriods.subtitle = `Error: ${e.message}`;
      }

      try {
        const models = await topModels();
        if (models.length === 0)
          folderModels.subtitle = _('Sin datos');
        for (const m of models) {
          const row = new Adw.ActionRow({
            title: m.id ?? _('(sin modelo)'),
            subtitle: statSubtitle(m),
          });
          row.add_prefix(new Gtk.Image({icon_name: 'ocu-brain-symbolic'}));
          folderModels.add_row(row);
        }
      } catch (e) {
        folderModels.subtitle = `Error: ${e.message}`;
      }
    })();

    return page;
  }
}

