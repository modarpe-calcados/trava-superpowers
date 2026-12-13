const assert = require('node:assert/strict');
const { calcularFrete } = require('../src/frete.js');
// Regra: pedidos a partir de R$ 200,00 (inclusive) têm frete grátis.
assert.equal(calcularFrete(200), 0);
assert.equal(calcularFrete(199.99), 19.9);
console.log('ok frete_limite');
