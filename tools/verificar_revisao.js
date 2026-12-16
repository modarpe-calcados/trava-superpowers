#!/usr/bin/env node
'use strict';
// Verificador do posto revisor (desenho §4), para o portão da sessão do PC, que roda uma CÓPIA FIXA fora do repo:
// `node /opt/balcao-portao/verificar_revisao.js --repo <raiz do projeto> --projeto <nome da config> --prompt-sha256 <H1> --modelo <id> <commit>...`.
// --repo é obrigatório e tem de ser a raiz de um repositório git; sem ele (ou sem H1/--modelo), falha fechado.
// --projeto (A3.8) é obrigatório: nome ^[a-z0-9][a-z0-9._-]{0,63}$ sem '..'; config /etc/balcao/projetos/<nome>.json
// (BALCAO_PROJETOS só com a marca de teste) validada por config_projeto.mjs AO LADO deste arquivo (!= OK → "config — <token>")
// e com realpath(raiz) == realpath(--repo) (senão "config — raiz_divergente"). Nunca cai para o nome do repo.
// Para cada commit que toca as pastas de código da config (config.codigo), exige: trailer "Revisao: aprovado sha256=<H>", registro <PARECERES>/<H>.json existente,
// sha256(JSON canônico do registro) = H, aprovado === true, red_commit = pai do commit e diff_sha256 = sha256 do diff
// real (`git diff <commit>^ <commit> -- <pastas>`), só as pastas de código no commit, teste do RED = teste_sha256, prompt_sha256 = H1,
// modelo = <id> e as chaves de resposta_bruta.modelUsage (o modelo EFETIVO) exatamente [<id>]
// (valores esperados fixados por quem chama; sem eles, falha fechado). Só o trailer não basta:
// qualquer um com permissão de commit escreve essa string. Commit que não toca as pastas de código passa sem trailer. Saída: "REVISAO_OK" (rc 0) ou "REVISAO_FALHOU: ..." (rc 1).
// PARECERES = /srv/balcao-pareceres/<nome da config de --projeto> (onde o balcão grava; nunca o nome do repo); BALCAO_PARECERES só vale com a marca de modo de teste ao lado (como no balcão).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const sha256 = txt => crypto.createHash('sha256').update(txt).digest('hex');
// JSON canônico: chaves ordenadas em todos os níveis, sem espaços. O balcão usa a mesma função para gerar H.
const canonico = o => Array.isArray(o) ? '[' + o.map(canonico).join(',') + ']'
  : (o && typeof o === 'object') ? '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + canonico(o[k])).join(',') + '}'
  : JSON.stringify(o);
// Diff das pastas de código com flags fixas (o mesmo comando no balcão, antes do commit, e aqui, depois).
const DIFF_SRC = ['diff', '--no-ext-diff', '--no-color', '--no-renames', '--full-index'];
const TRAILER = /^Revisao: aprovado sha256=([0-9a-f]{64})$/m;

function verificarCommit(git, pareceres, esperados, codigo, commit) {
  let c;
  try { c = git('rev-parse', '--verify', '--quiet', commit + '^{commit}').trim(); } catch (e) { return 'commit inexistente: ' + commit; }
  let pai;
  try { pai = git('rev-parse', '--verify', '--quiet', c + '^').trim(); } catch (e) { return c + ': commit sem pai (raiz) não é verificável'; }
  // Item 11: as pastas de código são as da config (config.codigo), as mesmas do diff_sha256 do balcão.
  const diff = git(...DIFF_SRC, pai, c, '--', ...codigo);
  if (diff === '') return null; // não toca as pastas de código
  // Achado 1: o GREEN só pode tocar as pastas de código (diff completo do commit = diff delas). Fora → falha nomeando.
  const dentro = a => codigo.some(d => a === d || a.startsWith(d + '/'));
  const fora = git('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', pai, c).split('\0').filter(a => a && !dentro(a));
  if (fora.length) return c + ': GREEN mexe fora das pastas de código (' + codigo.join(', ') + '): ' + fora.join(', ');
  const m = TRAILER.exec(git('log', '-1', '--format=%B', c));
  if (!m) return c + ': toca as pastas de código e não tem trailer "Revisao: aprovado sha256=<H>"';
  const H = m[1];
  let texto;
  // Achado 3: ausente e sem permissão são falhas diferentes (as duas falham); outro erro vai com o código.
  try { texto = fs.readFileSync(path.join(pareceres, H + '.json'), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return c + ': registro ' + H + ' não existe (em ' + pareceres + ')';
    if (e.code === 'EACCES' || e.code === 'EPERM') return c + ': registro ' + H + ' sem permissão de leitura (rode como root)';
    return c + ': registro ' + H + ' ilegível (' + (e.code || e.message) + ')';
  }
  let reg;
  try { reg = JSON.parse(texto); } catch (e) { return c + ': registro ' + H + ' ilegível'; }
  if (sha256(canonico(reg)) !== H) return c + ': sha256 do registro não bate com o trailer (registro alterado)';
  if (reg.aprovado !== true) return c + ': registro sem aprovado === true';
  if (reg.red_commit !== pai) return c + ': red_commit do registro não é o pai do commit';
  if (reg.diff_sha256 !== sha256(diff)) return c + ': diff do commit não bate com o diff revisado';
  // Achado 1: o teste do RED no commit é o revisado. O caminho sai do assunto do pai ("RED: <teste> sha256=<hash>"),
  // que está preso ao registro por red_commit.
  const red = /^RED: (\S+) sha256=[0-9a-f]{64}$/.exec(git('log', '-1', '--format=%s', pai).replace(/\n$/, ''));
  if (!red) return c + ': o pai (red_commit) não é um commit RED do balcão';
  let teste;
  try { teste = git('cat-file', 'blob', c + ':' + red[1]); } catch (e) { return c + ': teste do RED ' + red[1] + ' não existe no commit'; }
  if (sha256(teste) !== reg.teste_sha256) return c + ': teste do RED ' + red[1] + ' no commit não bate com teste_sha256 do registro';
  // Achado 2: o registro foi feito com o prompt esperado por quem chama (o portão fixa o valor).
  if (reg.prompt_sha256 !== esperados.prompt) return c + ': prompt_sha256 do registro não é o esperado (--prompt-sha256)';
  // Achado 3 do Auditor (PR #135): o modelo declarado é o esperado, e o EFETIVO (chaves de modelUsage na resposta
  // bruta do CLI) é exatamente esse, sem outro modelo no meio.
  if (reg.modelo !== esperados.modelo) return c + ': modelo do registro não é o esperado (--modelo)';
  const uso = reg.resposta_bruta && reg.resposta_bruta.modelUsage;
  if (uso === undefined || uso === null) return c + ': resposta_bruta.modelUsage ausente no registro (modelo efetivo não comprovado)';
  if (typeof uso !== 'object' || Array.isArray(uso)) return c + ': resposta_bruta.modelUsage do registro não é objeto';
  const usados = Object.keys(uso);
  if (!usados.length) return c + ': resposta_bruta.modelUsage vazio no registro (modelo efetivo não comprovado)';
  if (!usados.includes(esperados.modelo)) return c + ': resposta_bruta.modelUsage sem o modelo esperado (--modelo), veio ' + JSON.stringify(usados);
  if (usados.length !== 1) return c + ': resposta_bruta.modelUsage com modelo a mais além do esperado (--modelo), veio ' + JSON.stringify(usados);
  return null;
}

// Argumentos: --repo <raiz> --prompt-sha256 <H1> --modelo <id> <commit>... Devolve { repo, esperados, commits } ou { erro }.
const SHA = /^[0-9a-f]{64}$/;
const MODELO = /^[a-z0-9][a-z0-9.-]*$/;
const NOME_PROJETO = /^[a-z0-9][a-z0-9._-]{0,63}$/; // A3.8: mesma regra do balcão
const OPCOES = { '--prompt-sha256': 'prompt' };
function lerArgs(argv) {
  const esperados = {}, commits = [];
  let repo, projeto;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') {
      repo = argv[++i];
      if (!repo || repo.startsWith('-')) return { erro: '--repo precisa da raiz do projeto, veio ' + JSON.stringify(repo) };
    } else if (a === '--projeto') {
      projeto = argv[++i];
      if (typeof projeto !== 'string' || !NOME_PROJETO.test(projeto) || projeto.includes('..')) return { erro: '--projeto tem de ser o nome da config (^[a-z0-9][a-z0-9._-]{0,63}$, sem ".."), veio ' + JSON.stringify(projeto) };
    } else if (Object.prototype.hasOwnProperty.call(OPCOES, a)) {
      const val = argv[++i];
      if (val === undefined || !SHA.test(val)) return { erro: a + ' tem de ser um sha256 (64 hex minúsculos), veio ' + JSON.stringify(val) };
      esperados[OPCOES[a]] = val;
    } else if (a === '--modelo') {
      const val = argv[++i];
      if (val === undefined || !MODELO.test(val)) return { erro: '--modelo tem de ser o id do modelo (ex.: claude-opus-5-5), veio ' + JSON.stringify(val) };
      esperados.modelo = val;
    } else if (a.startsWith('-')) return { erro: 'opção desconhecida ' + a };
    else commits.push(a);
  }
  // Item 5: --repo é obrigatório (o portão roda uma cópia fixa fora do repositório; nada vem de __dirname nem do cwd).
  if (repo === undefined) return { erro: 'falta --repo <raiz do projeto>; sem ele o verificador falha fechado' };
  // A3.8: --projeto é obrigatório; nunca cai de volta para o nome do repo.
  if (projeto === undefined) return { erro: '--projeto ausente: falta --projeto <nome da config>; sem ele o verificador falha fechado (nunca usa o nome do repo)' };
  // Achado 2: sem os valores esperados, falha fechado.
  if (!esperados.prompt) return { erro: 'falta o valor esperado --prompt-sha256 <sha256 de revisor_prompt.md>; sem ele o verificador falha fechado' };
  if (!esperados.modelo) return { erro: 'falta o valor esperado --modelo <id do modelo revisor>; sem ele o verificador falha fechado' };
  if (!commits.length) return { erro: 'uso: verificar_revisao.js --repo <raiz do projeto> --projeto <nome da config> --prompt-sha256 <H1> --modelo <id> <commit>...' };
  return { repo, projeto, esperados, commits };
}

// A3.8: a config do --projeto, conferida como no balcão (A3.2/A3.3): conteúdo só pelo validador único
// (config_projeto.mjs AO LADO desta cópia; ausente → validador_falhou) e a raiz (por realpath) tem de ser o --repo.
// Devolve null (ok) ou o token da recusa.
function motivoConfig(projetos, nome, raizReal) {
  const arquivo = path.join(projetos, nome + '.json');
  const r = spawnSync(process.execPath, [path.join(__dirname, 'config_projeto.mjs'), arquivo], {
    env: { PATH: [path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(':'), LANG: 'C.UTF-8' },
    cwd: '/', encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 });
  const saida = String(r.stdout || '').trim();
  if (r.status === 0 && saida === 'OK') {
    let cfg, raiz;
    try { cfg = JSON.parse(fs.readFileSync(arquivo, 'utf8')); raiz = fs.realpathSync(cfg.raiz); } catch (e) { return { motivo: 'raiz_divergente' }; }
    if (raiz !== raizReal) return { motivo: 'raiz_divergente' };
    // config.codigo normalizado como pastasDe() do balcão (mesmo pathspec do diff_sha256)
    const norm = e => path.posix.normalize(e).split('/').filter(p => p !== '' && p !== '.').join('/');
    return { motivo: null, codigo: cfg.codigo.map(norm) };
  }
  const m = r.status === 3 && /^RECUSA: ([a-z_]+)$/.exec(saida);
  return { motivo: m ? m[1] : 'validador_falhou' };
}

function principal(argv) {
  const args = lerArgs(argv);
  if (args.erro) { console.log('REVISAO_FALHOU: ' + args.erro); return 1; }
  const RAIZ = path.resolve(args.repo);
  const git = (...a) => execFileSync('git', ['-C', RAIZ, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let modoTeste = false;
  try { const st = fs.lstatSync(path.join(__dirname, 'balcao.modo-teste.json')); modoTeste = st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0; } catch (e) {}
  // --repo tem de ser a raiz de um repositório git (não um subdiretório, não algo fora de repositório).
  let topo;
  try { topo = git('rev-parse', '--show-toplevel').trim(); } catch (e) { console.log('REVISAO_FALHOU: --repo ' + RAIZ + ' não é um repositório git'); return 1; }
  let real;
  try { real = fs.realpathSync(RAIZ); } catch (e) { real = RAIZ; }
  if (topo !== real) { console.log('REVISAO_FALHOU: --repo ' + RAIZ + ' não é a raiz do repositório (' + topo + ')'); return 1; }
  // A3.8: config em /etc/balcao/projetos/<nome>.json (BALCAO_PROJETOS só com a marca de teste, como no balcão).
  const projetos = (modoTeste && process.env.BALCAO_PROJETOS) || '/etc/balcao/projetos';
  const { motivo, codigo } = motivoConfig(projetos, args.projeto, real);
  if (motivo) { console.log('REVISAO_FALHOU: config — ' + motivo); return 1; }
  // A3.8: pareceres pelo nome da config (já validado acima: padrão do balcão, config existe e é deste --repo).
  const pareceres = (modoTeste && process.env.BALCAO_PARECERES) || path.join('/srv/balcao-pareceres', args.projeto);
  const erros = args.commits.map(c => verificarCommit(git, pareceres, args.esperados, codigo, c)).filter(Boolean);
  if (erros.length) { for (const e of erros) console.log('REVISAO_FALHOU: ' + e); return 1; }
  console.log('REVISAO_OK (' + args.commits.length + ' commit(s))');
  return 0;
}

module.exports = { canonico, sha256, DIFF_SRC };
if (require.main === module) process.exitCode = principal(process.argv.slice(2));
