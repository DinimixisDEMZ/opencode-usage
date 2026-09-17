import Gtk from 'gi://Gtk?version=4.0';
import Adw from 'gi://Adw?version=1';

const COLOR_WARNING = [0.96, 0.76, 0.07];
const COLOR_ERROR = [0.90, 0.33, 0.30];

/* Escala del heatmap (estilo GitHub). El acento se resuelve en tiempo real. */
const GREEN = [
  [0x0e / 255, 0x44 / 255, 0x29 / 255],
  [0x00 / 255, 0x6d / 255, 0x32 / 255],
  [0x26 / 255, 0xa6 / 255, 0x41 / 255],
  [0x39 / 255, 0xd3 / 255, 0x53 / 255],
];

/* Color de acento actual, cacheado y actualizado al cambiar la preferencia. */
let _accent = [0.21, 0.52, 0.89];
let _accentHooked = false;
const _accentListeners = new Set();

function accentColor() {
  return _accent;
}

function _refreshAccent() {
  try {
    const sm = Adw.StyleManager.get_default();
    const rgba = sm.accent_color_rgba;
    if (rgba)
      _accent = [rgba.red, rgba.green, rgba.blue];
  } catch (_e) {
    /* usa el valor anterior */
  }
  for (const fn of _accentListeners)
    fn();
}

function onAccentChanged(fn) {
  if (!_accentHooked) {
    _accentHooked = true;
    try {
      Adw.StyleManager.get_default().connect('notify::accent-color', _refreshAccent);
      Adw.StyleManager.get_default().connect('notify::accent-color-rgba', _refreshAccent);
    } catch (_e) {
      /* sin notificaciones de acento */
    }
  }
  _accentListeners.add(fn);
  _refreshAccent();
  return () => _accentListeners.delete(fn);
}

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
  return k === 'error' ? COLOR_ERROR : k === 'warning' ? COLOR_WARNING : accentColor();
}

function heatColor(v, max) {
  if (!v)
    return null;
  const level = Math.min(4, Math.max(1, Math.ceil((v / max) * 4)));
  return GREEN[level - 1];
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


function makeMeter(size) {
  const area = new Gtk.DrawingArea();
  area.set_content_width(size);
  area.set_content_height(size);
  area.set_halign(Gtk.Align.CENTER);
  area.set_valign(Gtk.Align.CENTER);

  const state = {frac: 0, value: '—', color: accentColor()};
  const off = onAccentChanged(() => area.queue_draw());
  area.connect('destroy', () => off());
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
      cr.setSourceRGB(...accentColor());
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

export {CSS, colorForPct, heatColor, fmtTokens, fmtMetric, fmtReset, heatStorage, computeStreaks,
  accentColor, onAccentChanged,
  makeMeter, makeYearHeatmap, makeMonthCalendar, makeWeekBars, makeStatRow};
