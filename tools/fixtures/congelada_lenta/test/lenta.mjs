// Prova congelada LENTA (A5.4P): ~1,5 s antes de conferir, para o revisor vigilante ver a jaula congelada rodando.
import assert from 'node:assert';
import { createRequire } from 'node:module';
await new Promise(ok => setTimeout(ok, 1500));
const dobro = createRequire(import.meta.url)('../src/dobro.js');
for (const n of [-3, 0, 4]) assert.strictEqual(dobro(n), n * 2);
