// Prova congelada de exemplo (A5.4): devolve número.
import assert from 'node:assert';
import { createRequire } from 'node:module';
const dobro = createRequire(import.meta.url)('../src/dobro.js');
assert.strictEqual(typeof dobro(5), 'number');
