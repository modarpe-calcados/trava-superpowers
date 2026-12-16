'use strict';
// Unidade de tools/limpeza_teste.js (achado da SP, PR #4 7581573387): a suíte do balcão grava, como root, pastas de
// repositórios de teste em /srv/balcao-pareceres e /srv/balcao-copias (as pastas REAIS). Uma execução interrompida
// (timeout do sabotar.sh, sabotagem que derruba a suíte antes do finally) deixava essas pastas para trás, misturadas
// com pareceres legítimos. Regra: todo nome de teste usa o prefixo reservado zz-balcao-teste-<pid>-, e a suíte varre,
// na subida, as pastas com esse prefixo cujo <pid> já morreu. Nomes sem o prefixo nunca são tocados.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

let falhas = 0;
const confere = (nome, ok, extra) => {
  if (ok) return;
  falhas++;
  console.log('FALHOU: ' + nome + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra)));
};

const L = require('./limpeza_teste');

// PID que com certeza está morto: um filho que já terminou.
const pidMorto = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout.trim();

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'limpeza-teste-'));
try {
  const a = path.join(base, 'a'), b = path.join(base, 'b');
  fs.mkdirSync(a); fs.mkdirSync(b);
  const morto = 'zz-balcao-teste-' + pidMorto + '-prod-abc123abc123';
  const vivo = 'zz-balcao-teste-' + process.pid + '-prod-def456def456';
  const legitimos = ['ponte-code-chatgpt', 'estoque', 'repo-prod-000304e1587b-1', 'zz-balcao-teste-x-1', 'zz-balcao-teste--1'];
  for (const d of [a, b]) {
    fs.mkdirSync(path.join(d, morto)); fs.writeFileSync(path.join(d, morto, 'p.json'), '{}');
    fs.mkdirSync(path.join(d, vivo));
    for (const n of legitimos) fs.mkdirSync(path.join(d, n));
  }
  const removidos = L.varrerOrfaos([a, b, path.join(base, 'nao-existe')]);
  for (const d of [a, b]) {
    confere('órfão de pid morto é removido em ' + path.basename(d), !fs.existsSync(path.join(d, morto)));
    confere('pasta de pid vivo fica em ' + path.basename(d), fs.existsSync(path.join(d, vivo)));
    for (const n of legitimos) confere('nome fora do padrão fica: ' + n + ' em ' + path.basename(d), fs.existsSync(path.join(d, n)));
  }
  confere('varrerOrfaos devolve o que removeu', Array.isArray(removidos) && removidos.length === 2, removidos);

  const n1 = L.nomeTeste('prod'), n2 = L.nomeTeste('prod');
  confere('nomeTeste usa o prefixo com o pid desta execução', new RegExp('^zz-balcao-teste-' + process.pid + '-prod-[0-9a-f]{12}$').test(n1), n1);
  confere('nomeTeste não repete', n1 !== n2, [n1, n2]);
  confere('nomeTeste recusa tipo fora de [a-z]+', (() => { try { L.nomeTeste('../x'); return false; } catch (e) { return true; } })());

  // A suíte do balcão usa o prefixo e varre na subida (senão o achado volta).
  const fonte = fs.readFileSync(path.join(__dirname, 'balcao.test.js'), 'utf8');
  confere("balcao.test.js não cria mais nomes 'repo-prod-'/'repo-sonda-'", !/'repo-(prod|sonda)-'/.test(fonte));
  // Item 1 (trava simples): sem testes ocultos, a suíte não grava mais em /srv/balcao-ocultos.
  confere('balcao.test.js varre órfãos em /srv/balcao-pareceres e /srv/balcao-copias na subida (sem /srv/balcao-ocultos)',
    /varrerOrfaos\(\[\s*'\/srv\/balcao-pareceres',\s*'\/srv\/balcao-copias'\s*\]\)/.test(fonte) && !fonte.includes('/srv/balcao-ocultos'));
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
console.log(falhas ? 'FALHOU (' + falhas + ')' : 'TODOS_OK');
process.exit(falhas ? 1 : 0);
