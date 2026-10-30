/*
 * Tests del parser de la documentación (data.js), sin red.
 * Ejecutar:  gjs -m tests/test-data.js   (o: make test)
 */

import {parseModelLimits, normalizeModel, matchModel} from '../data.js';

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

print(`\n${pass} pasaron, ${fail} fallaron`);
if (fail > 0)
  throw new Error(`${fail} test(s) fallaron`);
