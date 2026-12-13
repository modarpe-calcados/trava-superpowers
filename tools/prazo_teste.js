// AJ-SAB: marca padronizada de prazo estourado nos helpers de teste que esperam com prazo.
// spawnSync/execFileSync daqui são os do child_process (mesmo resultado, mesma exceção); quando o timeout estoura,
// imprimem antes uma linha "FALHA-PRAZO ...". O motor de sabotagens (tools/sabotar.sh) lê essa linha: uma suíte que
// falhou com prazo estourado é INCONCLUSIVO (repete), nunca "mordeu". O teste continua conferindo o que conferia.
const cp = require('child_process');

function prazo(oque, ms) { console.log('FALHA-PRAZO ' + oque + ' estourou ' + ms + ' ms'); }
const nome = (c, a) => [c, ...(Array.isArray(a) ? a : [])].join(' ').slice(0, 120);
const ms = (a, o) => ((Array.isArray(a) ? o : a) || {}).timeout;

function spawnSync(c, a, o) {
  const r = cp.spawnSync(c, a, o);
  if (r.error && r.error.code === 'ETIMEDOUT') prazo('spawnSync ' + nome(c, a), ms(a, o));
  return r;
}
function execFileSync(c, a, o) {
  try { return cp.execFileSync(c, a, o); } catch (e) {
    if (e && e.code === 'ETIMEDOUT') prazo('execFileSync ' + nome(c, a), ms(a, o));
    throw e;
  }
}
module.exports = { spawnSync, execFileSync, prazo };
