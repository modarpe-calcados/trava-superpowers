'use strict';
// Item 11: tools/verificar_revisao.js usa as pastas de código da config (config.codigo), não src/ fixo.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

function montar(codigo) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'verif-pastas-'));
  fs.chmodSync(base, 0o755);
  // cópia do verificador + validador + marca de modo de teste (root, 0644), como no balcao.test.js
  const dir = path.join(base, 'portao'); fs.mkdirSync(dir, { mode: 0o755 });
  for (const f of ['verificar_revisao.js', 'config_projeto.mjs']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'balcao.modo-teste.json'), '{}\n'); fs.chmodSync(path.join(dir, 'balcao.modo-teste.json'), 0o644);
  const raiz = path.join(base, 'proj'); fs.mkdirSync(raiz, { mode: 0o755 });
  const g = (...a) => execFileSync('git', ['-C', raiz, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(raiz, 'tests'));
  fs.writeFileSync(path.join(raiz, 'tests', '.gitkeep'), '');
  g('add', '-A'); g('commit', '-qm', 'base');
  const projetos = path.join(base, 'projetos'); fs.mkdirSync(projetos, { mode: 0o755 });
  const pareceres = path.join(base, 'pareceres'); fs.mkdirSync(pareceres, { mode: 0o700 });
  const cfg = { esquema: 1, raiz, claude: path.join(raiz, '.claude'), alvo: 'main', testes: { pasta: 'tests', padrao: '*.test.js' },
    codigo, teste: [process.execPath, '--test'] };
  fs.writeFileSync(path.join(projetos, 'proj.json'), JSON.stringify(cfg)); fs.chmodSync(path.join(projetos, 'proj.json'), 0o644);
  const commit = (arquivos, msg) => {
    for (const [rel, txt] of Object.entries(arquivos)) { fs.mkdirSync(path.dirname(path.join(raiz, rel)), { recursive: true }); fs.writeFileSync(path.join(raiz, rel), txt); }
    g('add', '-A'); g('commit', '-qm', msg);
    return g('rev-parse', 'HEAD').trim();
  };
  const verificar = c => {
    const r = spawnSync(process.execPath, [path.join(dir, 'verificar_revisao.js'), '--repo', raiz, '--projeto', 'proj',
      '--prompt-sha256', 'a'.repeat(64), '--modelo', 'claude-opus-5-5', c],
    { encoding: 'utf8', env: { ...process.env, BALCAO_PROJETOS: projetos, BALCAO_PARECERES: pareceres } });
    return { rc: r.status, saida: (r.stdout || '') + (r.stderr || '') };
  };
  return { marca: path.join(dir, 'balcao.modo-teste.json'), base, commit, verificar, fim: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test('commit que toca a pasta de código da config (lib/) sem trailer de revisão falha', () => {
  const m = montar(['lib']);
  try {
    const c = m.commit({ 'lib/x.js': 'module.exports = 1;\n' }, 'muda lib sem revisão');
    const v = m.verificar(c);
    assert.match(v.saida, /REVISAO_FALHOU/, v.saida);
    assert.match(v.saida, /trailer/, v.saida);
    assert.strictEqual(v.rc, 1, v.saida);
  } finally { m.fim(); }
});

test('com codigo ["lib"], GREEN que mexe também em tests/ falha nomeando o arquivo de fora', () => {
  const m = montar(['lib']);
  try {
    const c = m.commit({ 'lib/x.js': 'module.exports = 2;\n', 'tests/x.test.js': '// muda o teste\n' }, 'GREEN mexe fora');
    const v = m.verificar(c);
    assert.match(v.saida, /REVISAO_FALHOU/, v.saida);
    assert.match(v.saida, /tests\/x\.test\.js/, v.saida);
  } finally { m.fim(); }
});

test('src/ fora de config.codigo não é pasta de código: commit sem trailer em src/ passa', () => {
  const m = montar(['lib']);
  try {
    const c = m.commit({ 'src/y.js': 'module.exports = 3;\n' }, 'src não é código desta config');
    const v = m.verificar(c);
    assert.match(v.saida, /^REVISAO_OK/m, v.saida);
    assert.strictEqual(v.rc, 0, v.saida);
  } finally { m.fim(); }
});

test('várias pastas de código: a segunda (app/) também exige revisão', () => {
  const m = montar(['lib', 'app']);
  try {
    const c = m.commit({ 'app/z.js': 'module.exports = 4;\n' }, 'muda app sem revisão');
    const v = m.verificar(c);
    assert.match(v.saida, /REVISAO_FALHOU/, v.saida);
    assert.match(v.saida, /trailer/, v.saida);
  } finally { m.fim(); }
});

// Item 8 (cópia da regra do balcao.js): a marca de modo de teste só vale se for arquivo comum, de root, sem escrita para
// grupo/outros. Sem marca que valha, BALCAO_PROJETOS é ignorado e a config de brinquedo não é achada em /etc/balcao/projetos.
// Cada marca errada difere da certa em UMA propriedade, conferida no disco antes da chamada: a recusa só pode vir dela.
// Ambiente que não monta a marca (ex.: sem root) falha com "não provado", nunca pula.
const descreve = st => (st.isSymbolicLink() ? 'link' : st.isFile() ? 'arquivo' : 'outro') + ' uid=' + st.uid + ' modo=' + (st.mode & 0o777).toString(8);
for (const [nome, monta, disco, vale] of [
  ['certa (arquivo comum, root, 0644) vale', () => {}, 'arquivo uid=0 modo=644', true],
  ['com dono que não é root não vale', m => fs.chownSync(m.marca, 65534, 0), 'arquivo uid=65534 modo=644', false],
  ['gravável por outros não vale', m => fs.chmodSync(m.marca, 0o646), 'arquivo uid=0 modo=646', false],
  ['gravável pelo grupo não vale', m => fs.chmodSync(m.marca, 0o664), 'arquivo uid=0 modo=664', false],
  ['por link simbólico para um arquivo certo não vale', m => {
    const alvo = path.join(m.base, 'alvo.json'); fs.renameSync(m.marca, alvo); fs.symlinkSync(alvo, m.marca);
  }, 'link para arquivo uid=0 modo=644', false],
]) test('item 8: marca de modo de teste ' + nome, () => {
  const m = montar(['lib']);
  try {
    const c = m.commit({ 'src/y.js': 'module.exports = 5;\n' }, 'fora do código: só a config decide');
    monta(m);
    const st = fs.lstatSync(m.marca);
    assert.strictEqual(st.isSymbolicLink() ? 'link para ' + descreve(fs.statSync(m.marca)) : descreve(st), disco, 'não provado: o ambiente não montou a marca');
    const v = m.verificar(c);
    assert.match(v.saida, vale ? /^REVISAO_OK/m : /^REVISAO_FALHOU: config/m, v.saida);
    assert.strictEqual(v.rc, vale ? 0 : 1, v.saida);
  } finally { m.fim(); }
});
