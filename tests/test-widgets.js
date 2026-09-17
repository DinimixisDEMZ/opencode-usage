/*
 * Tests de las funciones puras de widgets.js.
 * Ejecutar:  gjs -m tests/test-widgets.js   (o: make test)
 *
 * No requiere display: solo importa el módulo (que define widgets GTK,
 * pero no los instancia) y prueba la lógica de cálculo.
 */

import {
  fmtTokens, fmtMetric, fmtReset, colorForPct, heatColor,
  heatStorage, computeStreaks, accentColor,
} from '../widgets.js';

let pass = 0;
let fail = 0;

function eq(actual, expected, name) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
  } else {
    fail++;
    print(`  FALLO  ${name}: esperado ${e}, obtenido ${a}`);
  }
}

function ok(cond, name) {
  eq(!!cond, true, name);
}

/* --- fmtTokens --- */
eq(fmtTokens(0), '0', 'fmtTokens 0');
eq(fmtTokens(999), '999', 'fmtTokens 999');
eq(fmtTokens(1500), '2K', 'fmtTokens 1500');
eq(fmtTokens(1e6), '1.0M', 'fmtTokens 1M');
eq(fmtTokens(1.5e9), '1.5B', 'fmtTokens 1.5B');

/* --- fmtMetric --- */
eq(fmtMetric(1.5, 'cost'), '$1.50', 'fmtMetric cost');
eq(fmtMetric(2.7, 'sessions'), '3', 'fmtMetric sessions');
eq(fmtMetric(1500, 'tokens'), '2K', 'fmtMetric tokens');

/* --- colorForPct --- */
eq(colorForPct(10), accentColor(), 'colorForPct 10 (acento)');
eq(colorForPct(50), [0.96, 0.76, 0.07], 'colorForPct 50 (amarillo)');
eq(colorForPct(80), [0.90, 0.33, 0.30], 'colorForPct 80 (rojo)');

/* --- heatColor --- */
eq(heatColor(0, 10), null, 'heatColor 0');
eq(heatColor(10, 10), [0x39 / 255, 0xd3 / 255, 0x53 / 255], 'heatColor máximo');
eq(heatColor(1, 100), [0x0e / 255, 0x44 / 255, 0x29 / 255], 'heatColor mínimo');

/* --- fmtReset --- */
ok(fmtReset(new Date(Date.now() + 3600000).toISOString()).includes('h'),
  'fmtReset 1 hora');
eq(fmtReset('no-es-fecha'), '', 'fmtReset inválido');

/* --- heatStorage --- */
{
  const h = heatStorage();
  h.data = new Map([
    ['2026-09-14', {tokens: 100, cost: 1.5, sessions: 2}],
    ['2026-09-15', {tokens: 0, cost: 0, sessions: 0}],
  ]);
  h.metric = 'tokens';
  h.recomputeMax();
  eq(h.max, 100, 'heatStorage max (tokens)');
  h.metric = 'cost';
  h.recomputeMax();
  eq(h.max, 1.5, 'heatStorage max (cost)');
  eq(h.value(new Date(2026, 8, 14)), 1.5, 'heatStorage value (cost)');
  eq(h.activeSet().size, 1, 'heatStorage activeSet');
}

/* --- computeStreaks --- */
{
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const run = new Set();
  for (let i = 0; i < 3; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    run.add(iso(d));
  }
  eq(computeStreaks(run).current, 3, 'racha actual = 3');
  eq(computeStreaks(run).longest, 3, 'racha más larga = 3');

  eq(computeStreaks(new Set([iso(today)])).current, 1, 'racha actual = 1');
  eq(computeStreaks(new Set()).longest, 0, 'sin actividad = 0');
}

print(`\n${pass} pasaron, ${fail} fallaron`);
if (fail > 0)
  throw new Error(`${fail} test(s) fallaron`);
