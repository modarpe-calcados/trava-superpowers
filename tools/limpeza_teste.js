'use strict';
// Limpeza das pastas de teste que a suíte do balcão grava nas pastas REAIS de /srv (achado da SP, PR #4 7581573387).
// Todo nome de teste é zz-balcao-teste-<pid>-<tipo>-<12 hex>. Na subida, a suíte remove as pastas com esse prefixo
// cujo <pid> não está mais vivo (execução interrompida). Qualquer outro nome NUNCA é tocado.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PADRAO = /^zz-balcao-teste-([1-9][0-9]*)-[a-z]+-[0-9a-f]{12}(?:-[0-9]+)?$/;

function nomeTeste(tipo) {
  if (typeof tipo !== 'string' || !/^[a-z]+$/.test(tipo)) throw new Error('nomeTeste: tipo inválido');
  return 'zz-balcao-teste-' + process.pid + '-' + tipo + '-' + crypto.randomBytes(6).toString('hex');
}

const vivo = pid => fs.existsSync('/proc/' + pid);

function varrerOrfaos(pastas) {
  const removidos = [];
  for (const pasta of pastas) {
    let nomes;
    try { nomes = fs.readdirSync(pasta); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    for (const n of nomes) {
      const m = PADRAO.exec(n);
      if (!m || vivo(m[1])) continue;
      fs.rmSync(path.join(pasta, n), { recursive: true, force: true });
      removidos.push(path.join(pasta, n));
    }
  }
  return removidos;
}

module.exports = { nomeTeste, varrerOrfaos, PADRAO };
