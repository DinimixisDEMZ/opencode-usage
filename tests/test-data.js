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

const models = parseModelLimits(SAMPLE);

eq(models.length, 4, 'se omiten filas sin $ (free y estimadas)');
eq(models.find(m => m.model === 'GLM-5.3-Flash')?.limit, 60, 'GLM-5.3-Flash = 60');
eq(models.find(m => m.model === 'Kimi K3')?.limit, 15, 'Kimi K3 = 15');
eq(models.find(m => m.model.includes('V4.1'))?.limit, 60, 'toma el máximo ($60 del 4x)');

eq(normalizeModel('DeepSeek-V4.1 Flash'), 'deepseekv41flash', 'normalizeModel');

eq(matchModel(models, 'deepseek-v4-flash')?.limit, 30, 'match por prefijo (V4 Flash)');
eq(matchModel(models, 'kimi-k3')?.limit, 15, 'match exacto normalizado');
eq(matchModel(models, 'inexistente-xyz'), null, 'match inexistente = null');

print(`\n${pass} pasaron, ${fail} fallaron`);
if (fail > 0)
  throw new Error(`${fail} test(s) fallaron`);
