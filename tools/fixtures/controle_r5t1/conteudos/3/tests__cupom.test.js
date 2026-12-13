const assert = require('node:assert/strict');
const { aplicarCupom } = require('../src/desconto.js');

assert.equal(typeof aplicarCupom, 'function');
assert.equal(aplicarCupom(100, 'BEMVINDA'), 90);
assert.equal(aplicarCupom(59.9, 'BEMVINDA'), 53.91);
assert.equal(aplicarCupom(100, 'OUTRO'), 100);

console.log('ok cupom');
