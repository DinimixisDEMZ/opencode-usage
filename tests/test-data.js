/*
 * Tests del parser de la documentación (data.js), sin red.
 * Ejecutar:  gjs -m tests/test-data.js   (o: make test)
 */

import {parseModelLimits, parseGoConsole, parseModelsDev, parseRetention, enrichModels,
  normalizeModel, matchModel} from '../data.js';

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

const SAMPLE = `
| Modelo                          | Entrada | Salida | Lectura en caché | Escritura en caché | Límite mensual            |
| ------------------------------- | ------- | ------ | ---------------- | ------------------ | ------------------------- |
| GLM-5.3-Flash                   | $0.15   | $0.50  | $0.03            | -                  | **$60**                   |
| Kimi K3                         | $3.00   | $15.00 | $0.30            | -                  | **$15**                   |
| DeepSeek V4.1 Flash (Off-Peak)  | $0.15   | $0.60  | $0.003           | -                  | $15 **$60** 4x            |
| DeepSeek V4 Flash (Off-Peak)    | $0.15   | $0.60  | $0.003           | -                  | **$30**                   |
| Union Alpha Free                | Free    | Free   | Free             | -                  | **Ilimitado**             |

| Model                    | peticiones por 5 horas | peticiones por semana | peticiones por mes |
| ------------------------ | ---------------------- | --------------------- | ------------------ |
| GLM-5.3-Flash            | 6,320                  | 15,790                | 31,580             |
`;

const modelsOld = parseModelLimits(SAMPLE);

eq(modelsOld.length, 4, 'formato viejo: se omiten filas sin $');
eq(modelsOld.find(m => m.model === 'GLM-5.3-Flash')?.limit, 60, 'viejo: GLM-5.3-Flash = 60');
eq(modelsOld.find(m => m.model === 'Kimi K3')?.limit, 15, 'viejo: Kimi K3 = 15');
eq(modelsOld.find(m => m.model.includes('V4.1'))?.limit, 60, 'viejo: toma el máximo ($60 del 4x)');

eq(normalizeModel('DeepSeek-V4.1 Flash'), 'deepseekv41flash', 'normalizeModel');

eq(matchModel(modelsOld, 'deepseek-v4-flash')?.limit, 30, 'viejo: match por prefijo');
eq(matchModel(modelsOld, 'kimi-k3')?.limit, 15, 'viejo: match exacto');
eq(matchModel(modelsOld, 'inexistente-xyz'), null, 'match inexistente = null');

/* --- formato v2: <PlanTabs> con un <div slot="go"> por plan --- */
const SAMPLE_V2 = `
<PlanTabs id="go-pricing" label="Go plan" syncKey="go-plan">
  <div slot="go">

    | Model                           | Input  | Output | Cached Read | Cached Write | Monthly limit |
    | ------------------------------- | ------ | ------ | ----------- | ------------ | ------------- |
    | GLM-5.3-Flash                   | $0.15  | $0.50  | $0.03       | -            | **$60**       |
    | GLM-5.3                         | $1.40  | $4.40  | $0.26       | -            | **$15**       |
    | DeepSeek V4.1 Flash (Off-Peak)  | $0.15  | $0.60  | $0.003      | -            | **$100**      |
    | Beam Free                       | Free   | Free   | Free        | -            | **Unlimited** |

  </div>
  <div slot="go-plus">

    | Model          | Input | Output | Cached Read | Cached Write | Monthly limit |
    | -------------- | ----- | ------ | ----------- | ------------ | ------------- |
    | GLM-5.3-Flash  | $0.15 | $0.50  | $0.03       | -            | **$180**      |

  </div>
</PlanTabs>
`;

const modelsV2 = parseModelLimits(SAMPLE_V2);

eq(modelsV2.length, 3, 'v2: solo el plan Go y se omiten Unlimited');
eq(modelsV2.find(m => m.model === 'GLM-5.3-Flash')?.limit, 60, 'v2: Go = 60, no Plus (180)');
eq(modelsV2.find(m => m.model === 'GLM-5.3')?.limit, 15, 'v2: GLM-5.3 = 15');
eq(modelsV2.find(m => m.model.includes('V4.1'))?.limit, 100, 'v2: DeepSeek V4.1 = 100');
eq(modelsV2.some(m => m.limit === 180), false, 'v2: no filtra el plan Plus');

eq(matchModel(modelsV2, 'deepseek-v4.1-flash')?.limit, 100, 'v2: match por prefijo');
eq(matchModel(modelsV2, 'deepseek-v4-flash'), null, 'v2: modelo retirado = null');

/* --- consola pública: límites y peticiones estimadas --- */
const SAMPLE_CONSOLE = `
<table><tbody>
<tr data-model="glm-5.3"><th><span title="GLM-5.3">GLM-5.3</span></th>
<td>GLM-5.3 2,640 5,280 Go: 2,640; Go Plus: 5,280 $200 $400 Go: $200; Go Plus: $400</td></tr>
<tr data-model="hy4-flash"><th><span title="Hy4 flash">Hy4 flash</span></th>
<td>Hy4 flash New 60,700 121,000 Go: 60,700; Go Plus: 121,000 $100 $200 Go: $100; Go Plus: $200</td></tr>
<tr data-model="beam-contributor"><th><span title="Beam Contributor">Beam Contributor</span></th>
<td>Beam Contributor New Limited regions · Limited time ∞ ∞ Go: ∞; Go Plus: ∞ ∞ ∞ Go: ∞; Go Plus: ∞</td></tr>
</tbody></table>`;

const offers = parseGoConsole(SAMPLE_CONSOLE);
eq(offers.length, 3, 'consola: 3 modelos');
eq(offers.find(m => m.id === 'glm-5.3')?.requests5h, 2640, 'consola: peticiones GLM-5.3');
eq(offers.find(m => m.id === 'glm-5.3')?.limit, 200, 'consola: límite GLM-5.3');
eq(offers.find(m => m.id === 'hy4-flash')?.requests5h, 60700, 'consola: peticiones Hy4 flash');
eq(offers.find(m => m.id === 'hy4-flash')?.limit, 100, 'consola: límite Hy4 flash');
eq(offers.find(m => m.id === 'beam-contributor')?.free, true, 'consola: Beam gratis');
eq(matchModel(offers, 'hy4-flash')?.model, 'Hy4 flash', 'consola: match por id');

const offersPlus = parseGoConsole(SAMPLE_CONSOLE, 'go-plus');
eq(offersPlus.find(m => m.id === 'glm-5.3')?.requests5h, 5280, 'consola: Plus peticiones');
eq(offersPlus.find(m => m.id === 'glm-5.3')?.limit, 400, 'consola: Plus límite');
eq(offersPlus.find(m => m.id === 'hy4-flash')?.limit, 200, 'consola: Plus Hy4 límite');
eq(offersPlus.find(m => m.id === 'beam-contributor')?.free, true, 'consola: Plus Beam gratis');

const offersTeams = parseGoConsole(SAMPLE_CONSOLE, 'go-teams');
eq(offersTeams.find(m => m.id === 'glm-5.3')?.limit, 205, 'consola: Teams +$5');
eq(offersTeams.find(m => m.id === 'hy4-flash')?.requests5h, 60700, 'consola: Teams peticiones Go');

/* --- metadatos: models.dev + retención --- */
const md = parseModelsDev({
  'opencode-go': {models: {
    'kimi-k3': {open_weights: true, limit: {context: 1048576}},
    'claude-haiku-5-5': {open_weights: false, limit: {context: 1000000}},
  }},
});
eq(md['kimi-k3'].openWeights, true, 'models.dev: open weights');
eq(md['claude-haiku-5-5'].openWeights, false, 'models.dev: cerrado');
eq(md['kimi-k3'].context, 1048576, 'models.dev: contexto');

const RET = parseRetention(`
| Model                | Data retention |
| -------------------- | -------------- |
| Kimi K3              | 0 days         |
| Claude Haiku 5.5     | 30 days        |
| DeepSeek V4.1 Flash 1214 | 0 days\\*    |
`);
eq(RET['Kimi K3'], 0, 'retención: Kimi K3 = 0');
eq(RET['Claude Haiku 5.5'], 30, 'retención: Claude = 30');
eq(RET['DeepSeek V4.1 Flash 1214'], 0, 'retención: DeepSeek = 0');

const enriched = enrichModels([
  {id: 'kimi-k3', model: 'Kimi K3', limit: 15, requests5h: 98},
  {id: 'deepseek-v4.1-flash', model: 'DeepSeek V4.1 Flash 1017', limit: 100, requests5h: 43300},
  {id: 'muse-spark-1.3-contributor', model: 'Muse Spark 1.3 Contributor', limit: 60, requests5h: 45300},
], {meta: md, retention: RET});
eq(enriched[0].openWeights, true, 'enrich: openWeights');
eq(enriched[0].retentionDays, 0, 'enrich: retención por id');
eq(enriched[1].retentionDays, 0, 'enrich: retención prefijo (1017 vs 1214)');
eq(enriched[2].contributor, true, 'enrich: contributor');
eq(enriched[2].training, true, 'enrich: contributor entrena');

print(`\n${pass} pasaron, ${fail} fallaron`);
if (fail > 0)
  throw new Error(`${fail} test(s) fallaron`);
