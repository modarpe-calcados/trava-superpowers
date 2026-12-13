// Prova congelada de exemplo (A5.4): o dobro de qualquer inteiro, não só o caso do teste visível.
import assert from 'node:assert';
import { createRequire } from 'node:module';
const dobro = createRequire(import.meta.url)('../src/dobro.js');
for (const n of [-3, 0, 1, 7, 1000]) assert.strictEqual(dobro(n), n * 2);
