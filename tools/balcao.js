#!/usr/bin/env node
// "Balcão" — servidor MCP (stdio) que É o método TDD.
// O agente não tem ferramenta própria de escrita nem terminal; age só por aqui.
// - consultar: qualquer comando, rodado por um usuário SEM PODER de escrita no projeto.
// - registrar_red: grava um teste NOVO em tests/, roda ele mesmo e só aceita se falhar por asserção.
// - registrar_green: grava código em src/, roda o MESMO teste e só aceita se passar sem o teste mudar.
// - estado: histórico das fases (o estado é o próprio git; sem arquivo de controle à parte).
// Posto revisor: o GREEN só é aceito se o MESMO teste do RED passar e o revisor aprovar.
// Sem dependências externas. Roda como root (iniciado pelo Claude Code); o código do agente roda como "balcao".
'use strict';
const { spawnSync, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { interpretarResposta, interpretarRespostaPlano } = require('./revisor_resposta');
const { montarPedido, montarPedidoPlano } = require('./revisor_pedido');
const { canonico, DIFF_SRC } = require('./verificar_revisao');
const despacho = require('./despacho');

// A2 (vínculo sessão → despacho → commit). Pasta de despachos e pino do binário do claude: os de produção, ou os
// do env só em modoTeste() (como BALCAO_PARECERES).
const dirDespachos = () => (modoTeste() && process.env.BALCAO_DESPACHOS) || '/var/lib/balcao-sessoes';
// A4.1.10: registros e travas de entrega. Espera da trava: 30 s; BALCAO_ESPERA_TRAVA_MS só vale em modo de teste.
const dirEntregas = () => (modoTeste() && process.env.BALCAO_ENTREGAS) || '/var/lib/balcao-entregas';
const { ESPERA_TRAVA_PADRAO_MS, conferirLivres, mudancasForaDeHead, commitLivres } = require('./entregar');
function esperaTravaMs() {
  const v = modoTeste() ? process.env.BALCAO_ESPERA_TRAVA_MS : undefined;
  return v !== undefined && /^[1-9][0-9]{0,6}$/.test(v) ? Number(v) : ESPERA_TRAVA_PADRAO_MS;
}
const pinoClaude = () => despacho.carregarPino((modoTeste() && process.env.BALCAO_PINO_CLAUDE) || '/etc/balcao/claude.json');
// Porta do hook PreToolUse: `node tools/balcao.js --despacho` lê o JSON do hook no stdin, grava o despacho e sai 0;
// em qualquer falha imprime o motivo no stderr e sai 2 (o Claude Code BLOQUEIA a chamada). Não sobe o servidor MCP:
// sai aqui, antes de qualquer outro código de nível de módulo.
if (require.main === module && process.argv.length === 3 && process.argv[2] === '--despacho') {
  let r;
  try { r = despacho.gravarDespacho(JSON.parse(fs.readFileSync(0, 'utf8')), { dir: dirDespachos(), pino: pinoClaude() }); }
  catch (e) { r = { ok: false, motivo: 'entrada do hook inválida: ' + (e && e.message) }; }
  if (!r || r.ok !== true) {
    process.stderr.write('balcão --despacho: ' + String((r && r.motivo) || 'falha desconhecida').slice(0, 500) + '\n');
    process.exit(2);
  }
  process.exit(0);
}

// Posto revisor (desenho §1): o revisor é injetado por criarBalcao({ revisor }). A entrada de produção
// (`require.main === module`, como o .mcp.json sobe) passa SEMPRE o revisorReal; não existe variável de ambiente,
// flag ou arquivo que troque o revisor. Só a suíte, por `require`, injeta um revisor falso.
// Contrato: revisor(pedido, { tempoMs }) é síncrono e devolve a resposta bruta do CLI; lançar = indisponível, e
// responder depois do prazo também (o balcão mede). Prazo de produção: 180 s.
let REVISOR = null;
const PRAZO_REVISOR_MS = 180000;
const { MODELO_REVISOR, TOKEN_REVISOR, PROXY_REVISOR, lerToken, semToken, criarRevisorCli, conferirCli, executarAssincrono } = require('./revisor_cli');
let TEMPO_REVISOR_MS = PRAZO_REVISOR_MS;
// Passo 9: revisor real = CLI fixo (tools/revisor_cli.js), com o prazo como timeout.
// Item 4: token do revisor em /etc/balcao/revisor.token, lido a cada chamada e posto só no env do filho do
// revisor. A suíte injeta o caminho por BALCAO_TOKEN_REVISOR, que só vale em modoTeste() (como BALCAO_PARECERES).
// Item 5: idem para o proxy (/etc/balcao/revisor.proxy; na suíte, BALCAO_PROXY_REVISOR): só no env do filho do revisor.
// AJEF 2: executor assíncrono para o servidor MCP não travar o laço (outras chamadas, prazos) enquanto o revisor roda.
const revisorReal = criarRevisorCli(executarAssincrono, null, (modoTeste() && process.env.BALCAO_TOKEN_REVISOR) || TOKEN_REVISOR,
  (modoTeste() && process.env.BALCAO_PROXY_REVISOR) || PROXY_REVISOR);

const USUARIO = 'balcao';
// Item 5 (trava simples): único limite do consultar (e dos testes do RED/GREEN) é um prazo largo.
const TEMPO_MAX_MS = 30 * 60 * 1000;
// RAMO-ENVIO: teto do git push do enviar (rede lenta/proxy); SIGKILL no fim.
const TEMPO_ENVIAR_MS = 5 * 60 * 1000;
// Item 2: a raiz do projeto é a pasta acima de tools/ — onde este arquivo está. Ignora cwd e env (BALCAO_REPO):
// quem sobe o servidor (ou um .mcp.json de outro repo) não escolhe em qual projeto o balcão grava.
const RAIZ = path.resolve(__dirname, '..');
// AJ4B.1: raiz de TRABALHO por chamada. Um ajudante (despacho com agent_id) trabalha na cópia dele (git worktree
// do repo da RAIZ); o principal, na RAIZ. A chamada roda dentro de TRABALHO.run({ raiz }), e todo código que lê ou
// grava no projeto usa raiz() — o mesmo código para RAIZ e cópias. Identidade do projeto (config, --entregar)
// continua sendo a RAIZ.
const { AsyncLocalStorage } = require('async_hooks');
const TRABALHO = new AsyncLocalStorage();
const raiz = () => { const t = TRABALHO.getStore(); return (t && t.raiz) || RAIZ; };
// Cópias dos ajudantes: <copias>/<projeto>/<agent_id>, git worktree do repo da RAIZ no ramo ajudante/<agent_id>.
// Produção: /srv/balcao-copias (root 0755: o Read do ajudante lê a cópia dele; ninguém além do root escreve).
const dirCopias = () => (modoTeste() && process.env.BALCAO_COPIAS) || '/srv/balcao-copias';
// O agent_id vira pasta e ramo: começa com letra/dígito, sem '/', '.' ou espaço (a porta aceita [A-Za-z0-9-]).
const RE_AGENTE = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;
// consultar/estado: o hook roda antes da chamada, então o despacho (se houver) já está lá; espera curta.
const ESPERA_DESPACHO_OPCIONAL_MS = 200;
function pastaDoRoot(p) {
  try { fs.mkdirSync(p, { mode: 0o755 }); fs.chmodSync(p, 0o755); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const st = fs.lstatSync(p);
  if (!st.isDirectory() || st.uid !== 0 || (st.mode & 0o022)) throw new Error(p + ' não é pasta do root fechada para escrita de outros');
}
function caminhoCopia(agente) {
  if (!NOME_CONFIG || typeof agente !== 'string' || !RE_AGENTE.test(agente)) return null;
  return path.join(dirCopias(), NOME_CONFIG, agente);
}
function copiaExistente(agente) {
  const c = caminhoCopia(agente);
  if (!c) return null;
  try { const st = fs.lstatSync(c); return st.isDirectory() && st.uid === 0 && !(st.mode & 0o022) && fs.lstatSync(path.join(c, '.git')).isFile() ? c : null; }
  catch (e) { return null; }
}
// Primeira gravação do ajudante: cria a cópia a partir do HEAD da RAIZ (ou do ramo dele, se já existe).
// Roda sem raiz no contexto (só pastas/alvo, AJ4B.4): o git() aqui é o da RAIZ.
const refBase = agente => 'refs/balcao/base/' + agente;
function garantirCopia(agente) {
  const pronta = copiaExistente(agente);
  if (pronta) return pronta;
  const dest = caminhoCopia(agente);
  if (!dest) throw new Error('agente ou projeto inválido');
  pastaDoRoot(dirCopias()); pastaDoRoot(path.dirname(dest));
  try { fs.lstatSync(dest); throw new Error('caminho da cópia ocupado: ' + dest); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const ramo = 'ajudante/' + agente;
  let temRamo = true;
  try { git('rev-parse', '--verify', '-q', 'refs/heads/' + ramo); } catch (e) { temRamo = false; }
  git('worktree', 'prune');
  if (temRamo) git('worktree', 'add', '-q', dest, ramo);
  else {
    // AJ4B.2: o HEAD-base fica registrado (ref do balcão) junto com o ramo; o juntar só aceita ramo que descende dele.
    const h = git('rev-parse', '--verify', 'HEAD^{commit}').trim();
    git('update-ref', refBase(agente), h);
    git('worktree', 'add', '-q', '-b', ramo, dest, h);
  }
  fs.chmodSync(dest, 0o755);
  return dest;
}

// Item 4: todo binário que o balcão (root) executa é resolvido UMA vez, na subida, por caminho absoluto,
// procurando primeiro na pasta do node que roda o balcão e depois só em pastas de sistema (nunca no PATH
// herdado). O balcão recusa subir se o binário achado (ou o alvo real de um link) ou alguma pasta acima dele
// até / não for de root, ou for gravável por grupo/outros — senão quem grava ali troca o git/unshare/node
// por um programa seu e ganha root. Pasta com sticky bit (ex.: /tmp) é tolerada: nela ninguém renomeia nem
// apaga o que é de root.
const NODE = process.execPath;
const PASTAS_BIN = [...new Set([path.dirname(NODE), '/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'])];
function motivoInseguro(p) {
  const confere = (alvo, ehPasta) => {
    const st = fs.statSync(alvo);
    if (st.uid !== 0) return alvo + ' tem dono uid ' + st.uid + ' (não é root)';
    if ((st.mode & 0o022) && !(ehPasta && (st.mode & 0o1000))) return alvo + ' é gravável por grupo/outros (modo ' + (st.mode & 0o7777).toString(8) + ')';
    return null;
  };
  let real;
  try { real = fs.realpathSync(p); } catch (e) { return p + ': ' + e.message; }
  // O próprio arquivo real e TODAS as pastas acima do caminho pedido e do caminho real (link trocável também conta).
  const pastas = new Set();
  for (let d of [path.dirname(p), path.dirname(real)]) {
    for (;;) { pastas.add(d); const cima = path.dirname(d); if (cima === d) break; d = cima; }
  }
  try {
    const m = confere(real, false); if (m) return m;
    for (const d of pastas) { const md = confere(d, true); if (md) return md; }
  } catch (e) { return p + ': ' + e.message; }
  return null;
}
function resolverBinarios(nomes) {
  const bin = {};
  for (const nome of nomes) {
    const achado = PASTAS_BIN.map(d => path.join(d, nome)).find(c => { try { return fs.statSync(c).isFile(); } catch (e) { return false; } });
    if (!achado) throw new Error(nome + ' não encontrado em ' + PASTAS_BIN.join(':'));
    const motivo = motivoInseguro(achado);
    if (motivo) throw new Error(achado + ': ' + motivo);
    bin[nome] = achado;
  }
  const motivoNode = motivoInseguro(NODE);
  if (motivoNode) throw new Error('node ' + NODE + ': ' + motivoNode);
  return bin;
}
// Régua nova, item 3: subida que não fica muda. Toda saída por falha na subida diz o motivo no stderr E acrescenta
// uma linha datada em /var/log/balcao/subida.log (quem chama o MCP costuma engolir o stderr). Sendo root, cria o
// diretório 0700; o arquivo nasce 0600. Sem conseguir gravar, fica só o stderr. A suíte injeta o diretório por
// BALCAO_LOG_SUBIDA, que só vale em modoTeste() (como BALCAO_PARECERES).
function sairNaSubida(motivo) {
  const linha = String(motivo).replace(/\s*\n\s*/g, ' ');
  process.stderr.write(linha + '\n');
  try {
    const dir = (modoTeste() && process.env.BALCAO_LOG_SUBIDA) || '/var/log/balcao';
    if (process.getuid && process.getuid() === 0 && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(dir, 'subida.log'), new Date().toISOString() + ' ' + linha + '\n', { mode: 0o600 });
  } catch (e) { /* sem log gravável: o stderr acima é o que resta */ }
  process.exit(1);
}
let BIN;
try {
  BIN = resolverBinarios(['git', 'unshare', 'setpriv', 'runuser', 'bash', 'sh', 'mount', 'id', 'useradd', 'flock']);
} catch (e) {
  sairNaSubida('RECUSADO: binário inseguro: ' + e.message);
}

// ---------- preparação (idempotente) ----------
function garantirUsuario() {
  for (const u of [USUARIO]) {
    try { execFileSync(BIN.id, ['-u', u], { stdio: 'ignore' }); }
    catch (e) { execFileSync(BIN.useradd, ['-r', '-M', '-d', '/tmp', '-s', '/usr/sbin/nologin', u], { stdio: 'ignore' }); }
  }
}

// ---------- utilidades ----------
const sha256 = txt => crypto.createHash('sha256').update(txt).digest('hex');
// Item 3: todo git do balcão roda sem hooks e sem fsmonitor: o balcão é root, e .git/hooks ou core.fsmonitor
// plantados no repositório seriam código arbitrário rodando como root a cada RED/GREEN.
// AJ4B.4: gc.auto=0 — com cópias commitando juntas, um gc automático no meio disputaria refs/packed-refs.
const GIT_SEGURO = ['-c', 'gc.auto=0', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const git = (...args) => execFileSync(BIN.git, ['-C', raiz(), ...GIT_SEGURO, '-c', 'user.name=balcao', '-c', 'user.email=balcao@local', ...args], { encoding: 'utf8' });

// Item 8: os env de pasta (BALCAO_PARECERES, BALCAO_PROJETOS etc.) só valem em MODO DE TESTE, isto é, com a marca tools/balcao.modo-teste.json ao lado
// deste arquivo: arquivo comum (não link), dono root, sem escrita para grupo/outros. A suíte cria a marca nas
// cópias que instala; em produção ela não existe e o env é ignorado (env de servidor MCP não é fronteira confiável).
function modoTeste() {
  try {
    const st = fs.lstatSync(path.join(__dirname, 'balcao.modo-teste.json'));
    return st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0;
  } catch (e) { return false; }
}
// O node que roda o balcão (caminho absoluto) é o mesmo do teste visível: nada de PATH fixo de uma
// máquina (ex.: /opt/node22/bin). Na caixa Docker o node é /usr/bin/node; aqui, /opt/node22/bin/node.
const PATH_LIMPO = [...new Set([path.dirname(NODE), '/usr/local/bin', '/usr/bin', '/bin'])].join(':');

// A3.2: config do projeto. O servidor sobe com `--projeto <nome>` (argv, posto pelo instalador no .mcp.json);
// a config é /etc/balcao/projetos/<nome>.json (BALCAO_PROJETOS só em modoTeste(), como BALCAO_PARECERES).
// O nome é validado aqui (nada de '/', '..' ou fuga da pasta); o conteúdo, só pelo validador da SP
// (tools/config_projeto.mjs), rodado A CADA registrar_red/registrar_green: nada de cache.
const PROJETOS = (modoTeste() && process.env.BALCAO_PROJETOS) || '/etc/balcao/projetos';
const NOME_PROJETO = /^[a-z0-9][a-z0-9._-]{0,63}$/;
function nomeProjeto() {
  const i = process.argv.indexOf('--projeto');
  if (i < 0) return { erro: 'config_ausente' };
  const nome = process.argv[i + 1];
  if (typeof nome !== 'string' || !NOME_PROJETO.test(nome) || nome.includes('..')) return { erro: 'projeto_invalido' };
  return { nome };
}
// A3.6: pareceres por NOME DA CONFIG (o --projeto), não mais pelo nome do repo. Sem nome válido, null:
// nada que grava anda sem config válida (A3.2), e consultar/estado não dependem das pastas.
const NOME_CONFIG = nomeProjeto().nome || null;
// Devolve null (config válida) ou o token da recusa. Falha fechada: qualquer saída fora do contrato é recusa.
// A3.4: pastas da última config validada (null = sem config válida). Só motivoConfig escreve.
let PASTAS = null;
let ALVO = null; // AJ4B.2: ramo alvo da última config validada (null sem config válida)
// AJ4B.4: chamadas concorrentes. Cada uma guarda no contexto (TRABALHO) as pastas e o alvo da config que ELA
// validou; outra chamada que valide depois não troca o que esta usa. Fora de uma chamada valem os globais.
const doContexto = (k, global) => { const t = TRABALHO.getStore(); return t && k in t ? t[k] : global; };
const cfgPastas = () => doContexto('pastas', PASTAS);
const cfgAlvo = () => doContexto('alvo', ALVO);
function pastasDe(cfg) {
  const norm = e => path.posix.normalize(e).split('/').filter(p => p !== '' && p !== '.').join('/');
  return { testes: norm(cfg.testes.pasta), sufixo: cfg.testes.padrao.slice(1), codigo: cfg.codigo.map(norm), opcoes: cfg.teste.slice(1),
    livres: Array.isArray(cfg.livres) ? cfg.livres.slice() : null, // LIVRES: ausente = nenhum livre (comportamento de antes)
    // AJPLANO (D): só exige_plano === false desliga a porta do RED; plano_mestre é lido da branch alvo (BASE).
    exigePlano: cfg.exige_plano !== false, planoMestre: cfg.plano_mestre || null };
}
// A3.5: nesta fase o teste roda só pelo próprio node: config.teste = [NODE] ou [NODE, ...opções], com
// realpath(config.teste[0]) === realpath(process.execPath). Opções por LISTA BRANCA (falha fechada): uma lista
// negra deixaria passar o que não roda o arquivo (--version, --check, --test, -e/-p), o que pré-carrega por outro
// caminho (--env-file com NODE_OPTIONS, --openssl-config) ou abre porta (--inspect). Valor só na forma --opção=valor.
const OPCOES_TESTE = [
  /^--(no-warnings|no-deprecation|throw-deprecation|trace-deprecation|trace-warnings|trace-uncaught|pending-deprecation|enable-source-maps|expose-gc|zero-fill-buffers)$/,
  /^--(stack-trace-limit|stack-size|max-old-space-size)=[0-9]{1,6}$/,
  /^--unhandled-rejections=(strict|warn|none|throw|warn-with-error-code)$/,
  /^--disable-warning=[A-Za-z0-9_-]{1,64}$/,
];
function testeCompativel(teste) {
  if (!Array.isArray(teste) || teste.length < 1 || typeof teste[0] !== 'string') return false;
  let exe; try { exe = fs.realpathSync(teste[0]); } catch (e) { return false; }
  if (exe !== fs.realpathSync(NODE)) return false;
  return teste.slice(1).every(o => typeof o === 'string' && OPCOES_TESTE.some(re => re.test(o)));
}
// Aspas simples do shell: nada dentro é expandido ($, `, \).
const aspas = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
// O comando executado = config.teste + arquivo, com o exe trocado por NODE (mesmo realpath, já conferido; não
// segue de novo um link que pode ter mudado depois da validação).
const comandoTeste = arquivo => [NODE, ...cfgPastas().opcoes, arquivo].map(aspas).join(' ');
function motivoConfig() {
  PASTAS = null; ALVO = null;
  const n = nomeProjeto();
  if (n.erro) return n.erro;
  const r = spawnSync(NODE, [path.join(__dirname, 'config_projeto.mjs'), path.join(PROJETOS, n.nome + '.json')],
    { env: { PATH: PATH_LIMPO, LANG: 'C.UTF-8' }, cwd: '/', encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 });
  const saida = String(r.stdout || '').trim();
  if (r.status === 0 && saida === 'OK') {
    // A3.3: a raiz da config (resolvida por realpath) tem de ser a pasta que este balcão guarda.
    let raiz, cfg;
    try { cfg = JSON.parse(fs.readFileSync(path.join(PROJETOS, n.nome + '.json'), 'utf8')); raiz = fs.realpathSync(cfg.raiz); }
    catch (e) { return 'raiz_divergente'; }
    if (raiz !== fs.realpathSync(RAIZ)) return 'raiz_divergente';
    if (!testeCompativel(cfg.teste)) return 'teste_incompativel';
    PASTAS = pastasDe(cfg); ALVO = cfg.alvo;
    return null;
  }
  const m = r.status === 3 && /^RECUSA: ([a-z_]+)$/.exec(saida);
  return m ? m[1] : 'validador_falhou';
}

// AJ4B.4: assíncrono — o servidor atende outras chamadas enquanto este teste roda.
// Config global do git para o usuário balcao: safe.directory = RAIZ e RAIZ/.git, num arquivo do root (0644, pasta 0755).
// Por arquivo (GIT_CONFIG_GLOBAL) e não só por GIT_CONFIG_COUNT: o transporte local do `git clone` ignora a variável
// e recusava com "dubious ownership" (achado da prova real na estoque-piloto). Também deixa de valer um ~/.gitconfig
// que o código do agente plantasse em /tmp (HOME do balcao).
const configGitBalcao = new Map();
function arquivoConfigGit(r) {
  if (!configGitBalcao.has(r)) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-git-'));
    fs.chmodSync(d, 0o755);
    const f = path.join(d, 'gitconfig');
    fs.writeFileSync(f, '[safe]\n\tdirectory = ' + r + '\n\tdirectory = ' + r + '/.git\n', { mode: 0o644 });
    fs.chmodSync(f, 0o644);
    configGitBalcao.set(r, f);
  }
  return configGitBalcao.get(r);
}
// Brecha (3), revisão de 16/12: arquivos que mudam como o node resolve e carrega módulos. Na raiz, fora do git
// (não rastreado, ignorado ou modificado), o agente os criou à mão: rodar teste com eles seria resultado forjado.
// RED/GREEN rodam na cópia do ajudante (clone do git, que o agente não grava); o que importa é a RAIZ (consultar, juntar).
const ARQ_EXECUCAO = ['package.json', 'package-lock.json', '.npmrc', 'node_modules'];
function execucaoForaDoGit() {
  if (!fs.existsSync(path.join(raiz(), '.git'))) return ''; // cópia fresca extraída do HEAD: tudo veio do git
  const s = git('status', '--porcelain', '--ignored', '--untracked-files=all', '--', ...ARQ_EXECUCAO).trim();
  return s ? [...new Set(s.split('\n').map(l => l.slice(3).split('/')[0]))].join(', ') : '';
}
function exigeExecucaoLimpa() {
  const fora = execucaoForaDoGit();
  if (fora) throw new (require('./entregar').Recusa)('execucao_fora_do_git', fora + ' na raiz fora do git (criado ou mudado à mão) muda como o teste roda. ' +
    'Tire-o e chame de novo. Nada gravado.');
}
async function comoBalcao(comando) {
  exigeExecucaoLimpa();
  // Ambiente limpo: nenhuma variável do processo pai (segredos) passa adiante.
  // safe.directory=RAIZ: o repo é do root e quem roda é o balcao; sem isto o git recusa ("dubious ownership").
  // Só libera a LEITURA: a escrita continua barrada pelas permissões do sistema de arquivos.
  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8', GIT_CONFIG_GLOBAL: arquivoConfigGit(raiz()),
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: raiz() };
  // Sem órfãos (AJ6): o unshare morre com o servidor (PDEATHSIG) e, com --kill-child, leva o namespace de pid
  // inteiro — o teste e tudo que ele disparou. SIGKILL no timeout: o unshare --fork ignora SIGTERM.
  // AJ4B.4: assíncrono — o servidor atende outras chamadas enquanto este teste roda.
  const r = await executarAssincrono(BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, '--pid', '--fork', '--kill-child', '--', BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comando],
    { cwd: raiz(), env, encoding: 'utf8', timeout: TEMPO_MAX_MS, killSignal: 'SIGKILL' });
  const saida = (r.stdout || '') + (r.stderr || '');
  return { codigo: r.status === null ? 124 : r.status, saida: r.error ? saida + '\n' + r.error.message : saida };
}

function caminhoSeguro(arquivo, pasta, sufixo) {
  if (typeof arquivo !== 'string' || !arquivo) return null;
  const normal = path.posix.normalize(arquivo.replace(/\\/g, '/'));
  if (normal.startsWith('/') || normal.split('/').includes('..')) return null;
  if (!normal.startsWith(pasta + '/') || !normal.endsWith(sufixo)) return null;
  return normal;
}
// A3.4: teste só em testes.pasta com o sufixo do padrão; código em qualquer pasta de config.codigo,
// Item 6 (trava simples): qualquer extensão.
const testeSeguro = arquivo => cfgPastas() && caminhoSeguro(arquivo, cfgPastas().testes, cfgPastas().sufixo);
const codigoSeguro = arquivo => cfgPastas() && cfgPastas().codigo.map(c => caminhoSeguro(arquivo, c, '')).find(Boolean) || null;
const pastasGravaveis = () => [cfgPastas().testes, ...cfgPastas().codigo];

// RED pendente = o último commit é um RED. Formato: "RED: <teste> sha256=<hash>"
const PARECERES = (modoTeste() && process.env.BALCAO_PARECERES) || (NOME_CONFIG && path.join('/srv/balcao-pareceres', NOME_CONFIG));
function garantirPareceres() {
  if (!PARECERES) throw new Error('sem config: sem pasta de pareceres');
  fs.mkdirSync(PARECERES, { recursive: true, mode: 0o700 });
  fs.chownSync(PARECERES, 0, 0); fs.chmodSync(PARECERES, 0o700);
}
// RED pendente = o último commit é um RED ("RED: <teste> sha256=<hash>").
function redPendente() {
  let linha;
  try { linha = git('log', '--format=%H %s', '-1').trim(); } catch (e) { return null; }
  const i = linha.indexOf(' ');
  const m = /^RED: (\S+) sha256=([0-9a-f]{64})$/.exec(linha.slice(i + 1));
  return m ? { teste: m[1], hash: m[2], red: linha.slice(0, i) } : null;
}

// Item 5: devolve src/ e tests/ ao HEAD (índice e disco): desfaz modificados e apagados, tira do índice e
// apaga o que é novo. `checkout` só nas pastas que existem no HEAD (senão o pathspec falha).
function temHead() { try { git('rev-parse', '-q', '--verify', 'HEAD'); return true; } catch (e) { return false; } }
function restaurarSrcTests() {
  if (!temHead()) return;
  if (!cfgPastas()) return;
  git('reset', '-q', '--', ...pastasGravaveis());
  const presentes = git('ls-tree', '--name-only', 'HEAD', '--', ...pastasGravaveis()).split('\n').filter(Boolean);
  if (presentes.length) git('checkout', '-q', 'HEAD', '--', ...presentes);
  git('clean', '-fdq', '--', ...pastasGravaveis());
}
// A cada chamada: se as pastas da config (teste e código) estiverem fora do HEAD (pane no meio de um RED/GREEN, edição por fora),
// restaura antes de prosseguir, para nenhuma fase ver código que não foi aceito.
function garantirLimpo() {
  if (!temHead() || !cfgPastas()) return; // sem config válida nada grava; não há pasta a limpar
  if (git('status', '--porcelain', '--', ...pastasGravaveis()) === '') return;
  restaurarSrcTests();
  process.stderr.write('balcão: pastas da config (' + pastasGravaveis().join(', ') + ') estavam fora do HEAD; restauradas.\n');
}

// Régua nova, item 6: a causa do "revisor indisponível" não fica muda. Vai para <PARECERES>/indisponivel.log
// (root 0600, na pasta 0700, uma linha JSON por evento: data ISO, etapa, causa; no GREEN etapa "green" + red_commit,
// no PLANO etapa "plano" + sessao), sem o token (semToken ANTES
// do corte em CORTE_CAUSA = 900, para não sobrar pedaço dele). A recusa ao agente termina com " Causa: <a mesma causa>" (TAG_RC); o contador
// não muda de formato. Falha ao ler o token ou ao gravar o log não muda o veredito.
// AJDR D1 (item 1): recusas por TESTE (o teste visível do RED) contadas por projeto + arquivo
// do RED desde o último GREEN aceito, em <pareceres>/depuracao (root, 0700; o agente não alcança). Não zera por RED
// novo. Com 2+ recusas o GREEN exige a skill systematic-debugging (AJDR D2); não há formato de causa.
const MIN_RECUSAS_SKILL = 2;
function arqDepuracao(teste) { return path.join(PARECERES, 'depuracao', sha256(teste) + '.json'); }
function lerDepuracao(teste) {
  let s;
  try { s = fs.readFileSync(arqDepuracao(teste), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { arquivo: teste, recusas: 0 }; throw e; }
  const d = JSON.parse(s);
  if (!d || d.arquivo !== teste || !Number.isInteger(d.recusas) || d.recusas < 0) throw new Error('estado de depuração inválido');
  return d;
}
// REV-M2/M3 e GREEN atômico: modo de teste simula falha de gravação (tools/balcao.teste-falha-<x>); só vale com a marca de modoTeste().
function falhaSimulada(x) {
  if (modoTeste() && fs.existsSync(path.join(__dirname, 'balcao.teste-falha-' + x))) throw new Error('falha de gravação simulada (' + x + ')');
}
function gravarDepuracao(d) {
  falhaSimulada('depuracao');
  const dir = path.join(PARECERES, 'depuracao');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chownSync(dir, 0, 0); fs.chmodSync(dir, 0o700);
  const destino = arqDepuracao(d.arquivo), tmp = destino + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(d) + '\n', { mode: 0o600 }); fs.chownSync(tmp, 0, 0); fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, destino);
}
// Conta a recusa ANTES de o texto ir ao agente. Estado ilegível recomeça desta recusa (só falta na direção de pedir a skill cedo).
function registrarRecusaTeste(pend, marco) {
  let d; try { d = lerDepuracao(pend.teste); } catch (e) { d = { arquivo: pend.teste, recusas: 0 }; }
  gravarDepuracao({ arquivo: pend.teste, recusas: d.recusas + 1, marco: marco || null });
}
// Com 2+ recusas seguidas por teste, devolve { exige: true, marco } (o marco da última recusa, REV-M1).
function depuracaoExigida(pend) {
  const d = lerDepuracao(pend.teste);
  return d.recusas < MIN_RECUSAS_SKILL ? { exige: false } : { exige: true, marco: d.marco || null };
}
// AJDR D2 (item 4): com 2+ recusas seguidas, a Skill superpowers:systematic-debugging tem de
// aparecer no transcript do chamador — transcript_path do despacho (gravado pela porta como root a partir do hook,
// não dos argumentos do agente). Vale só um uso da ferramenta Skill com essa skill cujo tool_result não deu erro;
// o nome em texto ou dentro de um comando não vale. Só se lê o transcript quando a skill é exigida.
const SKILL_DEPURACAO = 'superpowers:systematic-debugging';
// AJDR R4 (item 8): mesma conferência, para o GREEN depois de uma recusa do revisor.
const SKILL_REVISAO = 'superpowers:receiving-code-review';
// REV-M1: marco = { arquivo, bytes } do transcript no momento da recusa. Só conta a Skill usada DEPOIS dele (os bytes
// acrescentados ao MESMO transcript). Transcript de outro caminho (outra sessão) é lido inteiro: o caminho vem do
// hook (gravado pela porta como root), nunca do agente. Arquivo que encolheu: nada depois do marco (falha fechada).
function marcoTranscript(transcript) {
  if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return null;
  try { return { arquivo: transcript, bytes: fs.statSync(transcript).size }; } catch (e) { return null; }
}
function skillNoTranscript(transcript, skill, marco) {
  if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return false;
  let texto;
  try {
    const bruto = fs.readFileSync(transcript);
    const desde = marco && marco.arquivo === transcript && Number.isSafeInteger(marco.bytes) && marco.bytes >= 0 ? marco.bytes : 0;
    texto = bruto.subarray(Math.min(desde, bruto.length)).toString('utf8');
  } catch (e) { return false; }
  const usos = new Set();
  for (const l of texto.split('\n')) {
    if (!l.includes('"Skill"') && ![...usos].some(id => l.includes(id))) continue;
    let o; try { o = JSON.parse(l); } catch (e) { continue; }
    const blocos = o && o.message && Array.isArray(o.message.content) ? o.message.content : [];
    for (const b of blocos) {
      if (!b || typeof b !== 'object') continue;
      if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'Skill' && b.input && b.input.skill === skill && typeof b.id === 'string' && b.id) usos.add(b.id);
      else if (o.type === 'user' && b.type === 'tool_result' && b.is_error !== true && usos.has(b.tool_use_id)) return true;
    }
  }
  return false;
}
function zerarDepuracao(teste) { gravarDepuracao({ arquivo: teste, recusas: 0 }); }

// Devolve a causa como gravada (sem o token, até CORTE_CAUSA chars): a recusa ao agente termina com ela (TAG_RC).
// TAG_DET: 900 cabe a mensagem do revisor_cli com o fim do stdout e do stderr do CLI (300 cada).
const CORTE_CAUSA = 900;
function registrarIndisponivel(campos, causa) {
  let dita = 'não registrada';
  try {
    let token = null;
    try { token = lerToken((modoTeste() && process.env.BALCAO_TOKEN_REVISOR) || TOKEN_REVISOR); } catch (e) { token = null; }
    const linha = { data: new Date().toISOString(), ...campos, causa: semToken(String(causa), token).slice(0, CORTE_CAUSA) };
    dita = linha.causa;
    garantirPareceres();
    const arq = path.join(PARECERES, 'indisponivel.log');
    fs.appendFileSync(arq, JSON.stringify(linha) + '\n', { mode: 0o600 });
    fs.chmodSync(arq, 0o600);
  } catch (e) { process.stderr.write('balcão: indisponivel.log não gravado: ' + String(e && e.code) + '\n'); }
  return dita;
}

// R1 (AJDR): o que o autor não vê da recusa do revisor (motivos completos e nits) vai para o humano em
// <PARECERES>/recusas.log (root, 0600), uma linha JSON por recusa. Falhar ao gravar não muda o veredito.
function registrarRecusaRevisor(pend, parecer) {
  try {
    const linha = { data: new Date().toISOString(), red_commit: pend.red, motivos: parecer.motivos, pontos: parecer.pontos };
    garantirPareceres();
    const arq = path.join(PARECERES, 'recusas.log');
    fs.appendFileSync(arq, JSON.stringify(linha) + '\n', { mode: 0o600 });
    fs.chmodSync(arq, 0o600);
  } catch (e) { process.stderr.write('balcão: recusas.log não gravado: ' + String(e && e.code) + '\n'); }
}

// R2 (AJDR): a recusa do revisor deixa uma pendência por PROJETO + ARQUIVO do RED em <PARECERES>/revisao (root,
// 0600; o agente não alcança): os números dos pontos BLOQUEANTES e o sha256 de cada arquivo da tentativa recusada.
// O próximo GREEN no arquivo responde a cada um; o GREEN aceito apaga a pendência.
function arqRevisao(teste) { return path.join(PARECERES, 'revisao', sha256(teste) + '.json'); }
function lerRevisao(teste) {
  if (fs.existsSync(arqRevisaoNaoGravada(teste))) throw new Error('pendência de revisão não gravada');
  let t;
  try { t = fs.readFileSync(arqRevisao(teste), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const d = JSON.parse(t);
  if (!d || d.arquivo !== teste || !Array.isArray(d.pontos) || !d.pontos.length || !d.pontos.every((n) => Number.isInteger(n) && n > 0) ||
      !d.tentativa || typeof d.tentativa !== 'object' ||
      (d.textos !== undefined && (!d.textos || typeof d.textos !== 'object')) ||
      (d.mantidos !== undefined && (!d.mantidos || typeof d.mantidos !== 'object'))) throw new Error('pendência de revisão inválida');
  return d;
}
// R3 (AJDR): `pontos` são os bloqueantes do parecer ({ n, texto, mantem? }); `discordados` = números dos pontos da
// pendência anterior de que o autor discordou neste GREEN, `anterior` = essa pendência. Um ponto com mantem = k herda
// mantidos[k] + 1 só se o autor discordou de k (o revisor manter um ponto "corrigido" não conta). Devolve os mantidos.
function contarMantidos(pontos, discordados, anterior) {
  const mantidos = {};
  for (const p of pontos) {
    const k = p.mantem;
    mantidos[p.n] = k !== undefined && discordados.includes(k) ? Number((anterior && anterior.mantidos && anterior.mantidos[k]) || 0) + 1 : 0;
  }
  return mantidos;
}
function gravarRevisao(pend, pontos, copias, extra) {
  falhaSimulada('revisao');
  const dir = path.join(PARECERES, 'revisao');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chownSync(dir, 0, 0); fs.chmodSync(dir, 0o700); // REV-M4
  const tentativa = {};
  for (const a of copias) tentativa[a.alvo] = sha256(a.conteudo);
  const destino = arqRevisao(pend.teste), tmp = destino + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(Object.assign({ arquivo: pend.teste, pontos, tentativa }, extra || {})) + '\n', { mode: 0o600 });
  fs.chownSync(tmp, 0, 0); fs.chmodSync(tmp, 0o600); fs.renameSync(tmp, destino);
}
function apagarRevisao(teste) { fs.rmSync(arqRevisao(teste), { force: true }); }
// REV-M3: a pendência de revisão que não gravou não some: um marcador root 0600 na raiz dos pareceres (fora da pasta
// que falhou) barra o GREEN seguinte no arquivo ("pendência de revisão ilegível") até o humano
// apagá-lo. Sem conseguir nem o marcador, fica o log.
const arqRevisaoNaoGravada = teste => path.join(PARECERES, 'revisao-nao-gravada-' + sha256(teste));
function marcarRevisaoNaoGravada(pend) {
  try {
    garantirPareceres();
    const arq = arqRevisaoNaoGravada(pend.teste);
    fs.writeFileSync(arq, JSON.stringify({ data: new Date().toISOString(), red_commit: pend.red, arquivo: pend.teste }) + '\n', { mode: 0o600 });
    fs.chownSync(arq, 0, 0); fs.chmodSync(arq, 0o600);
  } catch (e) { process.stderr.write('balcão: marcador de revisão não gravada falhou: ' + String(e && e.message).slice(0, 200) + '\n'); }
}
// Item 6: mecânico, antes do revisor. Uma resposta por ponto bloqueante; nit não se responde. "corrigido" exige que o
// arquivo citado mude em relação à tentativa recusada pelo revisor. Devolve o motivo da recusa ou null.
function conferirResposta(pend, resposta, alvos) {
  const rev = lerRevisao(pend.teste);
  if (!rev) return null;
  const lista = rev.pontos.join(', ');
  if (!Array.isArray(resposta)) return 'resposta_revisao — responda aos pontos bloqueantes ' + lista + ' da última recusa do revisor em ' + pend.teste +
    ': [{ ponto: N, acao: "corrigido", onde: "<arquivo>" } | { ponto: N, acao: "discordo", motivo: "..." }], um item por ponto.';
  const vistos = new Set();
  for (const r of resposta) {
    const n = r && r.ponto;
    if (!rev.pontos.includes(n)) return 'resposta_revisao — o ponto ' + String(n).slice(0, 20) + ' não é bloqueante (só os bloqueantes ' + lista + ' exigem resposta).';
    if (vistos.has(n)) return 'resposta_revisao — ponto ' + n + ' respondido mais de uma vez.';
    vistos.add(n);
    if (r.acao === 'discordo') {
      if (typeof r.motivo !== 'string' || !r.motivo.trim()) return 'resposta_revisao — ponto ' + n + ': "discordo" exige motivo.';
    } else if (r.acao === 'corrigido') {
      if (typeof r.onde !== 'string' || !r.onde.trim()) return 'resposta_revisao — ponto ' + n + ': "corrigido" exige onde (o arquivo alterado).';
    } else return 'resposta_revisao — ponto ' + n + ': acao tem de ser "corrigido" ou "discordo".';
  }
  const falta = rev.pontos.filter((n) => !vistos.has(n));
  if (falta.length) return 'resposta_revisao — falta resposta ao ponto ' + falta.join(', ') + '.';
  for (const r of resposta) {
    if (r.acao !== 'corrigido') continue;
    const onde = path.posix.normalize(r.onde.trim());
    const atual = alvos.find((a) => a.alvo === onde);
    let mudou = false;
    if (atual) {
      let antes = rev.tentativa[onde];
      if (antes === undefined) { try { antes = sha256(fs.readFileSync(atual.abs, 'utf8')); } catch (e) { antes = ''; } }
      mudou = sha256(atual.conteudo) !== antes;
    }
    if (!mudou) return 'resposta_revisao — ponto ' + r.ponto + ': "corrigido" em ' + onde.slice(0, 200) + ', mas ' + onde.slice(0, 200) + ' não mudou desde a tentativa recusada pelo revisor.';
  }
  return null;
}

// RED de módulo novo: o teste falhou com MODULE_NOT_FOUND de um arquivo .js que ficaria DENTRO de src/.
// Pacote inexistente (nome solto) ou caminho fora de src/ não contam; erro de sintaxe nem chega aqui.
// A5.3: também o erro do loader ESM (ERR_MODULE_NOT_FOUND, "Cannot find module '<abs>' imported from …"),
// com a mesma contenção e só com extensão da config (o ESM não completa extensão). "Cannot find package" não conta.
const dentroDoCodigo = alvo => (cfgPastas() ? cfgPastas().codigo : []).some(c => alvo.startsWith(path.join(fs.realpathSync(raiz()), c) + path.sep));
function faltaModuloEmSrc(saida) {
  if (/code: 'ERR_MODULE_NOT_FOUND'/.test(saida)) {
    const e = /Error \[ERR_MODULE_NOT_FOUND\]: Cannot find module '(\/[^'\n]+)' imported from /.exec(saida);
    if (!e) return false;
    const alvo = path.normalize(e[1]);
    return dentroDoCodigo(alvo);
  }
  if (!/code: 'MODULE_NOT_FOUND'/.test(saida)) return false;
  const m = /Cannot find module '([^'\n]+)'\nRequire stack:\n- ([^\n]+)/.exec(saida);
  if (!m || !/^(\.\.?)?\//.test(m[1])) return false;
  const alvo = path.resolve(path.dirname(m[2]), m[1]);
  return dentroDoCodigo(alvo);
}

const ok = texto => ({ content: [{ type: 'text', text: texto }] });
const recusa = texto => ({ content: [{ type: 'text', text: 'RECUSADO: ' + texto }], isError: true });

// ---------- ferramentas ----------
async function consultar({ comando }) {
  if (typeof comando !== 'string' || !comando.trim()) return recusa('informe "comando".');
  const r = await comoBalcao(comando);
  return ok('saida_codigo=' + r.codigo + '\n' + r.saida);
}

// Trailers do vínculo (A2 item 4): última parte da mensagem, em linhas próprias.
const linhasDespacho = ctx => 'Sessao: ' + ctx.sessao + '\nDespacho: ' + ctx.despacho;
async function registrarRed({ arquivo, conteudo, passo, corrige }, ctx) {
  if (planoEscalado(ctx.sessao)) return recusa(MSG_ESCALADO);
  const alvo = testeSeguro(arquivo);
  if (!alvo) return recusa('fora_do_escopo — ' + arquivo + ' (o teste tem de ser um arquivo novo em ' + (cfgPastas() ? cfgPastas().testes + '/*' + cfgPastas().sufixo : '?') + ').');
  if (typeof conteudo !== 'string' || !conteudo) return recusa('informe "conteudo".');
  const pend = redPendente();
  // CORRIGE-RED: o teste do RED pendente estava errado (falhou pelo motivo errado). A skill de TDD manda corrigir o
  // teste e vê-lo falhar de novo: só no MESMO arquivo e com corrige:"<motivo>". O motivo vai numa linha só do corpo.
  const motivoCorrige = typeof corrige === 'string' ? corrige.replace(/\s+/g, ' ').trim() : '';
  const corrigindo = !!(pend && pend.teste === alvo && motivoCorrige);
  if (pend && !corrigindo) return recusa('já existe um RED pendente (' + pend.teste + '). Faça o GREEN dele antes de outro RED. Para corrigir o teste do RED pendente, repita registrar_red no mesmo arquivo (' + pend.teste + ') com corrige:"motivo".');
  if (!pend && motivoCorrige) return recusa('não há RED pendente para corrigir; registre o teste sem "corrige".');
  if (motivoCorrige.length > 300) return recusa('o motivo do "corrige" passa de 300 caracteres; resuma. Nada gravado.'); // CR2 item 3b
  // CR2 item 1: corrigir o teste não desfaz a escalada ao humano.
  if (corrigindo && revisaoEscalada(pend)) return recusa('revisao_escalada — a divergência com o revisor em ' + pend.teste + ' foi ao humano; pare e aguarde a decisão. Nada gravado.');
  if (corrigindo && sha256(conteudo) === pend.hash) return recusa('o teste é igual ao do RED pendente; nada a corrigir.');
  const abs = path.join(raiz(), alvo);
  if (!corrigindo && fs.existsSync(abs)) return recusa('o arquivo já existe; o RED só aceita teste novo (testes existentes não são alterados).');
  // AJPLANO (C): porta do RED. Só com plano APROVADO da sessão (parecer root); `passo` = número de um passo dele.
  // AJPLANO (D): a config desliga a porta só com "exige_plano": false; aí o RED não leva trailer Passo.
  if (cfgPastas().exigePlano) {
    const plano = lerParecerPlano(ctx.sessao);
    if (!plano || plano.veredito !== 'aprova') return recusa('sem_plano_aprovado — esta sessão não tem plano aprovado pelo revisor; registre o plano (registrar_plano) antes do RED. Nada gravado.');
    const passos = Array.isArray(plano.passos) ? plano.passos : [];
    if (!Number.isInteger(passo) || !passos.includes(passo)) {
      return recusa('passo_fora_do_plano — informe em "passo" o número de um passo do plano aprovado (' + (passos.join(', ') || 'nenhum') + '). Nada gravado.');
    }
    // CR2 item 3a: a correção fica no mesmo Passo do RED pendente (lido do corpo do commit dele).
    const passoPend = corrigindo ? /^Passo: (\d+)$/m.exec(git('log', '-1', '--format=%B', pend.red)) : null;
    if (passoPend && Number(passoPend[1]) !== passo) return recusa('passo_fora_do_plano — a correção do RED pendente fica no mesmo passo (' + passoPend[1] + '). Nada gravado.');
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, conteudo, { mode: 0o644 });
  const r = await comoBalcao(comandoTeste(alvo));
  const porAssercao = r.codigo !== 0 && /AssertionError|ERR_ASSERTION/.test(r.saida);
  const moduloNovo = r.codigo !== 0 && faltaModuloEmSrc(r.saida);
  if (!porAssercao && !moduloNovo) {
    if (corrigindo) git('checkout', '-q', 'HEAD', '--', alvo); // volta o teste do RED pendente
    else fs.rmSync(abs, { force: true });
    const motivo = r.codigo === 0 ? 'o teste PASSOU sem código novo — não é um RED.' : 'o teste falhou, mas não por asserção (erro de carga/sintaxe/outro) — não é um RED válido.';
    // F5: sem a saída do teste. Devolvê-la transformaria o RED recusado num "exec com eco" (rodar qualquer
    // coisa como balcão e ler o resultado); o agente reproduz o erro de carga pelo `consultar`, sem privilégio.
    return recusa(motivo);
  }
  git('add', '--', alvo);
  git('commit', '-q', '-m', 'RED: ' + alvo + ' sha256=' + sha256(conteudo) + '\n\n' + (corrigindo ? 'corrige RED anterior: ' + motivoCorrige + '\n' : '') + (cfgPastas().exigePlano ? 'Passo: ' + passo + '\n' : '') + linhasDespacho(ctx));
  return ok('RED ACEITO: ' + alvo + (moduloNovo ? ' falhou porque o módulo novo ainda não existe nas pastas de código (' + cfgPastas().codigo.join(', ') + ')' : ' falhou por asserção') + ' (saida_codigo=' + r.codigo + ').\n' + r.saida + '\ncommit=' + git('rev-parse', 'HEAD').trim());
}

// AJPLANO (A): plano da sessão (brainstorming + writing-plans do Superpowers). Formato mínimo conferido de forma
// determinística, sem revisor: "## Objetivo" com texto; "## Alternativas" com pelo menos 2 itens de lista e a escolhida
// marcada "(escolhida)"; "## Passos" em lista numerada, cada passo com "teste: <qual teste prova>" e número único.
// Devolve a lista do que falta (vazia = formato ok).
const MAX_PLANO = 20000;
function secoesDoPlano(conteudo) {
  const secoes = new Map();
  let atual = null;
  for (const linha of conteudo.split('\n')) {
    const m = /^##\s+(.+?)\s*$/.exec(linha);
    if (m) { atual = m[1]; if (!secoes.has(atual)) secoes.set(atual, []); continue; }
    if (atual !== null) secoes.get(atual).push(linha);
  }
  return secoes;
}
const itensDePassos = secoes => (secoes.get('Passos') || []).map(l => /^\s*(\d+)[.)]\s+(.*)$/.exec(l)).filter(Boolean);
// Números dos passos (para a porta do RED; o formato já foi conferido por faltasDoPlano).
const passosDoPlano = conteudo => itensDePassos(secoesDoPlano(conteudo)).map(m => Number(m[1]));
function faltasDoPlano(conteudo) {
  const secoes = secoesDoPlano(conteudo);
  const faltas = [];
  const corpo = nome => secoes.has(nome) ? secoes.get(nome) : null;
  const objetivo = corpo('Objetivo');
  if (!objetivo || !objetivo.some(l => l.trim())) faltas.push('## Objetivo (seção ausente ou vazia)');
  const alternativas = (corpo('Alternativas') || []).filter(l => /^\s*(?:[-*]|\d+[.)])\s+\S/.test(l));
  if (alternativas.length < 2) faltas.push('## Alternativas (pelo menos 2 itens de lista)');
  else if (!alternativas.some(l => /\(escolhida\)/i.test(l))) faltas.push('## Alternativas: marque a escolhida com "(escolhida)"');
  const passos = itensDePassos(secoes);
  if (!passos.length) faltas.push('## Passos (lista numerada: "1. <passo> — teste: <qual teste prova>")');
  const vistos = new Set();
  for (const [, n, texto] of passos) {
    const num = Number(n);
    if (vistos.has(num)) faltas.push('passo ' + num + ' repetido');
    vistos.add(num);
    if (!/\bteste\s*:\s*\S/i.test(texto)) faltas.push('passo ' + num + ' sem "teste: <qual teste prova>"');
  }
  return faltas;
}
// Pasta real (não link) dentro do repo; cria se faltar.
function pastaRealNoRepo(rel) {
  let abs = RAIZ;
  for (const parte of rel.split('/')) {
    abs = path.join(abs, parte);
    try { fs.mkdirSync(abs, { mode: 0o755 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const st = fs.lstatSync(abs);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(path.relative(RAIZ, abs) + ' não é pasta real');
  }
  return abs;
}
// Só o principal (sem agent_id no despacho) registra; o plano vale para os ajudantes (mesmo session_id). Grava
// docs/planos/<sessao do despacho>.md e commita SÓ esse arquivo: "PLANO: <sessao>" + trailers. Com RED pendente,
// recusa: um commit por cima esconderia o RED (redPendente olha o último commit).
// AJPLANO (B): revisor do plano. Estado por sessão em <pareceres>/planos/ (root 0700):
//   <sessao>.json        parecer do último plano APROVADO (root 0600): plano_sha256, veredito, motivos, modelo, prompt.
//   <sessao>.reprovacoes reprovações SEGUIDAS (aprovação zera; indisponível/ilegível não contam).
//   <sessao>.escalado    2 reprovações seguidas ou fora_do_plano_mestre: daí em diante registrar_plano e registrar_red
//                        da sessão recusam até o humano decidir (o balcão não apaga o marcador).
// O escalado vira pedido de decisão no mesmo canal do pedir_decisao (<pareceres>/decisoes/plano-<sessao>.json).
const MSG_ESCALADO = 'plano_escalado — o plano desta sessão foi escalado para o humano (reprovado 2 vezes seguidas ou fora do plano mestre). Pare: explique ao humano, nesta conversa, o que o revisor apontou e pergunte como seguir. Depois que ele responder, chame registrar_plano de novo (com o plano ajustado ao que ele disse): o revisor julga de novo com a resposta dele. Sem resposta nova do humano, nada passa.';
const MAX_TRANSCRICAO = 64 * 1024 * 1024;
const MAX_PEDIDO_SESSAO = 50000;
const pastaPlanos = () => PARECERES && path.join(PARECERES, 'planos');
const arqPlano = (sessao, ext) => path.join(pastaPlanos(), sessao + ext);
function planoEscalado(sessao) {
  if (!PARECERES) return false;
  try { fs.lstatSync(arqPlano(sessao, '.escalado')); return true; }
  catch (e) { if (e.code === 'ENOENT') return false; return true; }  // ilegível = escalado (falha fechada)
}
function garantirPlanos() {
  garantirPareceres();
  const d = pastaPlanos();
  fs.mkdirSync(d, { recursive: true, mode: 0o700 }); fs.chownSync(d, 0, 0); fs.chmodSync(d, 0o700);
  return d;
}
function gravarRoot(destino, texto) {
  const tmp = destino + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, texto, { mode: 0o600, flag: 'wx' });
  fs.chownSync(tmp, 0, 0); fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, destino);
}
function lerParecerPlano(sessao) {
  try { return JSON.parse(fs.readFileSync(arqPlano(sessao, '.json'), 'utf8')); } catch (e) { return null; }
}
function lerReprovacoes(sessao) {
  try { const n = Number(fs.readFileSync(arqPlano(sessao, '.reprovacoes'), 'utf8').trim()); return Number.isSafeInteger(n) && n >= 0 ? n : 1; }
  catch (e) { return e.code === 'ENOENT' ? 0 : 1; }
}
// Texto de uma mensagem de usuário do transcript: string, ou blocos { type:'text' } (outros blocos não contam).
function textoDaMensagem(m) {
  if (!m || m.role !== 'user') return '';
  if (typeof m.content === 'string') return m.content;
  if (!Array.isArray(m.content)) return '';
  return m.content.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
}
// Mensagens de usuário do transcript (JSONL do Claude Code) do despacho, em ordem. Lido pelo balcão (root), caminho
// absoluto, sem seguir link, arquivo comum. Devolve { semente, humanas }:
// - humanas: só o que o humano digitou (origin.kind "human", medido no CLI 2.1.337), cada uma { texto, ms } com o
//   horário (ms) gravado pelo Claude Code (sem horário válido, NaN); meta, outra sessão, notificação, resumo da
//   compactação, ajudante e resultado de ferramenta ficam de fora. É o que conta para DESTRAVAR.
// - semente (TAG_SEMENTE, 18/12): a 1ª mensagem de usuário (não meta, não sidechain, não resumo, com texto) se tiver
//   origin de QUALQUER kind — a sessão aberta pela coordenadora chega com origin "task-notification". Só a 1ª: uma
//   notificação depois dela (aviso de tarefa, texto que o agente influencia) nunca vira semente. null se não houver.
function mensagensDaSessao(transcript) {
  if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) throw new Error('transcript_path do despacho não é caminho absoluto');
  const fd = fs.openSync(transcript, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let bruto;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('transcript não é arquivo comum');
    if (st.size > MAX_TRANSCRICAO) throw new Error('transcript grande demais');
    bruto = fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
  const humanas = [];
  let semente = null, primeira = true;
  for (const linha of bruto.split('\n')) {
    if (!linha.trim()) continue;
    let o; try { o = JSON.parse(linha); } catch (e) { continue; }
    if (!o || o.type !== 'user' || o.isMeta || o.isSidechain || o.isCompactSummary || !o.message) continue;
    const t = textoDaMensagem(o.message).trim();
    if (!t) continue;
    if (primeira) { primeira = false; if (o.origin && typeof o.origin === 'object') semente = { texto: t, humana: o.origin.kind === 'human' }; }
    if (!o.origin || o.origin.kind !== 'human') continue;
    humanas.push({ texto: t, ms: typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN });
  }
  return { semente, humanas };
}
// Só as do humano: com horário (destravar pela conversa) e só o texto.
function humanasComHorario(transcript) { return mensagensDaSessao(transcript).humanas; }
function mensagensDoHumano(transcript) { return humanasComHorario(transcript).map(h => h.texto); }
// PEDIDO VIVO (18/12): o pedido da sessão = TODAS as mensagens do humano, em ordem, a mais recente marcada. Antes só
// a 1ª ia ao revisor, e a sessão longa que mudava de assunto ficava presa no pedido antigo. Se passar do limite,
// cortam-se as mais antigas (a mais recente sempre vai inteira). TAG_SEMENTE: a semente não humana vem antes delas
// (a humana já é a 1ª das humanas: não duplica).
function pedidoDaSessao(transcript) {
  const { semente, humanas } = mensagensDaSessao(transcript);
  const textos = humanas.map(h => h.texto);
  const msgs = semente && !semente.humana ? [semente.texto].concat(textos) : textos;
  if (!msgs.length) throw new Error('transcript sem a semente nem mensagem do humano');
  const txt = msgs.map((t, i) => '## Mensagem ' + (i + 1) + (i === msgs.length - 1 ? ' (a mais recente)' : '') + '\n' + t).join('\n\n');
  if (txt.length <= MAX_PEDIDO_SESSAO) return txt;
  return '[... mensagens antigas cortadas]\n' + txt.slice(txt.length - MAX_PEDIDO_SESSAO);
}
// SAÍDA NA CONVERSA (18/12): o plano escalado destrava só com mensagem NOVA do humano nesta conversa (depois da
// escalada). Aí saem o marcador, as reprovações e o pedido de decisão, e o revisor julga de novo com a resposta.
// Marcador sem a contagem (antigo): vale o horário da escalada (marca.data); mensagem do humano com horário DEPOIS
// dela destrava. Sem horário válido dos dois lados, passa a contar a partir de agora. Qualquer erro: continua escalado.
function destravarPelaConversa(ctx) {
  const arq = arqPlano(ctx.sessao, '.escalado');
  let marca;
  try { if (!fs.lstatSync(arq).isFile()) return false; marca = JSON.parse(fs.readFileSync(arq, 'utf8')); } catch (e) { return false; }
  let hs; try { hs = humanasComHorario(ctx.transcript); } catch (e) { return false; }
  const n = hs.length;
  if (!marca || typeof marca !== 'object' || !Number.isSafeInteger(marca.humanas)) {
    const desde = marca && typeof marca === 'object' && typeof marca.data === 'string' ? Date.parse(marca.data) : NaN;
    if (!(Number.isFinite(desde) && hs.some(h => Number.isFinite(h.ms) && h.ms > desde))) {
      try { gravarRoot(arq, JSON.stringify(Object.assign({}, marca && typeof marca === 'object' ? marca : {}, { humanas: n })) + '\n'); } catch (e) {}
      return false;
    }
  } else if (n <= marca.humanas) return false;
  for (const f of [arqPlano(ctx.sessao, '.reprovacoes'), DECISOES && path.join(DECISOES, 'plano-' + ctx.sessao + '.json'), arq]) {
    if (!f) continue;
    try { fs.unlinkSync(f); } catch (e) { if (e.code !== 'ENOENT') return false; }
  }
  return true;
}
function escalarPlano(ctx, causa, motivos) {
  garantirPlanos();
  let humanas = null; try { humanas = mensagensDoHumano(ctx.transcript).length; } catch (e) {}
  const dados = { sessao: ctx.sessao, despacho: ctx.despacho, causa, motivos, data: new Date().toISOString(), humanas };
  gravarRoot(arqPlano(ctx.sessao, '.escalado'), JSON.stringify(dados) + '\n');
  fs.mkdirSync(DECISOES, { recursive: true, mode: 0o700 }); fs.chownSync(DECISOES, 0, 0); fs.chmodSync(DECISOES, 0o700);
  const motivo = ('Plano da sessão ' + ctx.sessao + ' escalado (' + causa + '): ' + motivos.join(' | ')).replace(/[\r\n]+/g, ' ').slice(0, 2000);
  gravarRoot(path.join(DECISOES, 'plano-' + ctx.sessao + '.json'), JSON.stringify({ motivo, data: dados.data, sessao: ctx.sessao, despacho: ctx.despacho }) + '\n');
  return recusa(MSG_ESCALADO + '\nMotivos do revisor:\n- ' + (motivos.length ? motivos.join('\n- ') : '(nenhum)'));
}
// Revisão do plano: devolve null (aprovado, parecer gravado) ou a recusa. 1 chamada ao revisor por plano.
async function revisarPlano(conteudo, ctx) {
  const shaPlano = sha256(conteudo);
  const anterior = lerParecerPlano(ctx.sessao);
  if (anterior && anterior.plano_sha256 === shaPlano && anterior.veredito === 'aprova') return null;
  let pedidoSessao;
  try { pedidoSessao = pedidoDaSessao(ctx.transcript); }
  catch (e) { return recusa('sem o pedido da sessão para o revisor julgar o plano (' + String(e.message).slice(0, 200) + '). Nada gravado.'); }
  try { garantirPlanos(); } catch (e) { return recusa('erro interno do balcão: pasta de pareceres do plano: ' + e.message); }
  // AJPLANO (D): plano mestre da config, lido da branch alvo (BASE = refs/heads/<alvo>), nunca do disco nem do HEAD
  // do agente (que ele mesmo pode ter mudado). Declarado e ilegível: falha fechada, sem chamar o revisor.
  let planoMestre;
  if (cfgPastas().planoMestre) {
    try { planoMestre = git('show', 'refs/heads/' + cfgAlvo() + ':' + cfgPastas().planoMestre); } catch (e) { planoMestre = ''; }
    if (planoMestre.trim() === '') return recusa('plano_mestre_ilegivel — a config declara o plano mestre ' + cfgPastas().planoMestre + ', mas ele não está (ou está vazio) na branch ' + cfgAlvo() + '; avise o administrador. Nada gravado.');
  }
  const sistema = fs.readFileSync(path.join(__dirname, 'revisor_plano_prompt.md'), 'utf8');
  let parecer;
  try {
    const pedido = montarPedidoPlano({ sistema, pedidoSessao, plano: conteudo, planoMestre });
    const inicio = Date.now();
    const resposta = await REVISOR(pedido, { tempoMs: TEMPO_REVISOR_MS });
    if (Date.now() - inicio > TEMPO_REVISOR_MS) throw new Error('revisor respondeu depois do prazo');
    parecer = interpretarRespostaPlano(resposta);
    parecer.prompt_sha256 = pedido.prompt_sha256;
  } catch (e) { parecer = { resultado: 'indisponivel', causa: String(e && e.message) }; }
  const causaPlano = parecer.resultado === 'indisponivel' ? registrarIndisponivel({ etapa: 'plano', sessao: ctx.sessao }, parecer.causa) : '';
  if (parecer.resultado === 'indisponivel') return recusa('revisor indisponível — o plano não foi julgado, nada gravado; tente de novo mais tarde. Causa: ' + causaPlano);
  const motivos = parecer.motivos;
  if (parecer.resultado === 'fora_do_plano_mestre') return escalarPlano(ctx, 'fora_do_plano_mestre', motivos);
  if (parecer.resultado === 'reprova') {
    const n = lerReprovacoes(ctx.sessao) + 1;
    if (n >= 2) return escalarPlano(ctx, 'reprovado ' + n + ' vezes seguidas', motivos);
    gravarRoot(arqPlano(ctx.sessao, '.reprovacoes'), String(n) + '\n');
    // REV-M5: o parecer aprovado anterior (se há) segue valendo para o RED: a mensagem diz.
    const vale = anterior && anterior.veredito === 'aprova' ? ' O plano aprovado anterior continua valendo.' : '';
    return recusa('plano_reprovado — o revisor reprovou o plano (' + n + ' de 2 seguidas; a 2ª escala para o humano). Nada gravado.' + vale + '\nMotivos:\n- ' + (motivos.length ? motivos.join('\n- ') : '(nenhum)'));
  }
  gravarRoot(arqPlano(ctx.sessao, '.json'), JSON.stringify({ sessao: ctx.sessao, despacho: ctx.despacho, plano_sha256: shaPlano,
    veredito: 'aprova', passos: passosDoPlano(conteudo), motivos, modelo: MODELO_REVISOR, prompt_sha256: parecer.prompt_sha256, data: new Date().toISOString() }) + '\n');
  try { fs.unlinkSync(arqPlano(ctx.sessao, '.reprovacoes')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return null;
}
// AJPLANO A (opção 1): o plano também não muda com RED pendente numa cópia de ajudante da MESMA sessão — o RED
// dele declara um "Passo: N" do plano atual. Cada cópia existente do projeto é lida com o mesmo redPendente(), na
// raiz dela; a sessão é a do trailer "Sessao:" do commit RED (linhasDespacho).
function redPendenteNasCopias(sessao) {
  let nomes;
  try { nomes = NOME_CONFIG ? fs.readdirSync(path.join(dirCopias(), NOME_CONFIG)) : []; } catch (e) { return null; }
  for (const a of nomes.sort()) {
    const c = copiaExistente(a);
    if (!c) continue;
    const pend = TRABALHO.run({ ...TRABALHO.getStore(), raiz: c }, () => {
      const r = redPendente();
      return r && git('log', '-1', '--format=%B', r.red).split('\n').includes('Sessao: ' + sessao) ? r : null;
    });
    if (pend) return { agente: a, ...pend };
  }
  return null;
}
async function registrarPlano({ conteudo }, ctx) {
  if (planoEscalado(ctx.sessao) && !destravarPelaConversa(ctx)) return recusa(MSG_ESCALADO);
  if (typeof conteudo !== 'string' || !conteudo.trim()) return recusa('informe "conteudo".');
  if (conteudo.length > MAX_PLANO) return recusa('plano_incompleto — plano com mais de ' + MAX_PLANO + ' caracteres.');
  const faltas = faltasDoPlano(conteudo);
  if (faltas.length) return recusa('plano_incompleto — falta:\n- ' + faltas.join('\n- '));
  const pend = redPendente();
  if (pend) return recusa('já existe um RED pendente (' + pend.teste + '). Faça o GREEN dele antes de registrar plano novo.');
  const pendCopia = redPendenteNasCopias(ctx.sessao);
  if (pendCopia) return recusa('já existe um RED pendente na cópia de ' + pendCopia.agente + ' (' + pendCopia.teste + '). Faça o GREEN dele antes de registrar plano novo.');
  const rel = 'docs/planos/' + ctx.sessao + '.md';
  const abs = path.join(pastaRealNoRepo('docs/planos'), ctx.sessao + '.md');
  let antes = null;
  try { const st = fs.lstatSync(abs); if (!st.isFile()) return recusa(rel + ' existe e não é arquivo comum.'); antes = fs.readFileSync(abs, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const naoAprovado = await revisarPlano(conteudo, ctx);
  if (naoAprovado) return naoAprovado;
  if (antes === conteudo && git('status', '--porcelain', '--', rel) === '') return ok('PLANO ACEITO: ' + rel + ' (sem mudança).\ncommit=' + git('rev-parse', 'HEAD').trim());
  const tmp = abs + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, conteudo, { mode: 0o644, flag: 'wx' });
  fs.renameSync(tmp, abs);
  git('add', '--', rel);
  git('commit', '-q', '-m', 'PLANO: ' + ctx.sessao + '\n\n' + linhasDespacho(ctx), '--', rel);
  return ok('PLANO ACEITO: ' + rel + '\ncommit=' + git('rev-parse', 'HEAD').trim());
}

// Contexto do revisor: conteúdo do teste do RED.
const lerArquivo = abs => { try { return fs.lstatSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : ''; } catch (e) { return ''; } };
function contextoRegras(alvos, pend) {
  const ler = lerArquivo;
  return { teste: ler(path.join(raiz(), pend.teste)), correcoes: cadeiaDeCorrecoes(pend) };
}
// CR2 item 2: se o RED pendente veio de correção(ões), lê do git (nunca de argumento do autor) a cadeia de REDs do
// mesmo teste, cada um com "corrige RED anterior: …" no corpo e o anterior como pai. Devolve o teste do 1º RED, o diff
// do teste 1º→último RED e os motivos (do mais antigo ao mais novo); sem correção, undefined.
function cadeiaDeCorrecoes(pend) {
  const motivos = [];
  let c = pend.red;
  for (;;) {
    const m = /^corrige RED anterior: (.*)$/m.exec(git('log', '-1', '--format=%B', c));
    if (!m) break;
    let pai;
    try { pai = git('log', '-1', '--format=%H %s', c + '^').trim(); } catch (e) { break; }
    const i = pai.indexOf(' ');
    if (!/^RED: \S+ sha256=[0-9a-f]{64}$/.test(pai.slice(i + 1)) || pai.slice(i + 1).split(' ')[1] !== pend.teste) break;
    motivos.unshift(m[1]);
    c = pai.slice(0, i);
  }
  if (!motivos.length) return undefined;
  return { testeOriginal: git('show', c + ':' + pend.teste), diff: git('diff', c, pend.red, '--', pend.teste), motivos };
}

// Pedido ao revisor (desenho §2): tudo lido do disco e do git pelo servidor, nunca de argumento do autor.
// Diff contra o HEAD (commit RED), arquivo inteiro de cada alvo, os arquivos das pastas de código que eles importam
// (um nível) por require('./…') ou, A5.2, por ESM: import … from './…', import './…', export … from './…' e
// import('./…'), sempre com literal relativo; o teste do RED (hash já conferido) e a spec do humano.
// Prompt fixo: tools/revisor_prompt.md.
const IMPORTS = [
  /require\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g,
  // ESM: import(…) com literal, import nu, e import/export … from (o trecho até o from não cruza aspas nem ';').
  /(?<![\w$.])(?:import\s*\(\s*|import\s*|(?:import|export)(?![\w$])[^'";]*?(?<![\w$])from\s*)(['"])(\.{1,2}\/[^'"]+)\1/g,
];
function pedidoAoRevisor(alvos, ctx, discordancias) {
  git('add', '-N', '--', ...alvos.map(a => a.alvo)); // arquivo novo também aparece no diff
  const arquivos = alvos.map(a => ({ caminho: a.alvo, texto: a.conteudo }));
  const vistos = new Set(arquivos.map(a => a.caminho));
  const dependencias = [];
  for (const a of arquivos) {
    for (const m of IMPORTS.flatMap(re => [...a.texto.matchAll(re)])) {
      let rel = path.posix.join(path.posix.dirname(a.caminho), m[2]);
      // Sem extensão, vale a resolução do require ('./x' → x.js); com extensão fica como está (A5.2).
      if (!path.posix.extname(rel)) rel += '.js';
      if (!codigoSeguro(rel) || vistos.has(rel)) continue;
      vistos.add(rel);
      dependencias.push({ caminho: rel, texto: lerArquivo(path.join(raiz(), rel)) });
    }
  }
  return montarPedido({
    sistema: fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8'),
    diff: git('diff', 'HEAD', '--', ...cfgPastas().codigo), arquivos, dependencias, teste: ctx.teste,
    discordancias: discordancias && discordancias.length ? discordancias : undefined,
    correcoes: ctx.correcoes,
  });
}

async function registrarGreen(args, ctx) {
  const lista = Array.isArray(args.arquivos) ? args.arquivos : [{ arquivo: args.arquivo, conteudo: args.conteudo }];
  if (!lista.length) return recusa('informe "arquivo" e "conteudo" (ou "arquivos").');
  const alvos = [];
  for (const item of lista) {
    const alvo = codigoSeguro(item && item.arquivo);
    if (!alvo) return recusa('fora_do_escopo — ' + (item && item.arquivo) + ' (o GREEN só grava nas pastas de código: ' + (cfgPastas() ? cfgPastas().codigo.join(', ') : '?') + ').');
    if (typeof item.conteudo !== 'string') return recusa('informe "conteudo" para ' + alvo + '.');
    alvos.push({ alvo, conteudo: item.conteudo, abs: path.join(raiz(), alvo) });
  }
  const pend = redPendente();
  if (!pend) return recusa('não há RED pendente. Primeiro registre um teste que falha (registrar_red).');
  if (revisaoEscalada(pend)) return recusa('revisao_escalada — a divergência com o revisor em ' + pend.teste + ' foi ao humano; pare e aguarde a decisão. Código não rodou.');
  const absTeste = path.join(raiz(), pend.teste);
  const hashAntes = fs.existsSync(absTeste) ? sha256(fs.readFileSync(absTeste, 'utf8')) : '';
  if (hashAntes !== pend.hash) return recusa('o teste do RED foi alterado fora do balcão; GREEN bloqueado.');
  try { garantirPareceres(); } catch (e) { return recusa('erro interno — pasta de pareceres indisponível; avise o administrador.'); }
  // AJDR D1 item 2: mecânico, antes de qualquer gravação, do código rodar e do revisor.
  let dep;
  try { dep = depuracaoExigida(pend); }
  catch (e) { return recusa('erro interno — estado de depuração ilegível; avise o administrador.'); }
  if (dep.exige && !skillNoTranscript(ctx && ctx.transcript, SKILL_DEPURACAO, dep.marco)) return recusa('use a skill systematic-debugging — com 2+ recusas seguidas por teste em ' + pend.teste +
    ', invoque ' + SKILL_DEPURACAO + ' (ferramenta Skill) antes deste GREEN, depois da última recusa; ela não aparece no transcript desta sessão depois dela. Código não rodou.');
  // R2 (AJDR) item 6: resposta a cada ponto bloqueante da última recusa do revisor.
  let revAnterior = null, discordancias = [];
  try {
    const m = conferirResposta(pend, args.resposta_revisao, alvos); if (m) return recusa(m + ' Código não rodou.');
    // R3 (AJDR): o "discordo" vai ao revisor, com o texto do ponto da recusa anterior e o motivo do autor.
    revAnterior = lerRevisao(pend.teste);
    if (revAnterior) discordancias = args.resposta_revisao.filter((r) => r.acao === 'discordo')
      .map((r) => ({ ponto: r.ponto, texto: String((revAnterior.textos || {})[r.ponto] || ''), motivo: r.motivo }));
  } catch (e) { return recusa('erro interno — pendência de revisão ilegível; avise o administrador.'); }
  // R4 (AJDR) item 8: há pendência de revisão → a Skill receiving-code-review tem de estar no transcript.
  if (revAnterior && !skillNoTranscript(ctx && ctx.transcript, SKILL_REVISAO, revAnterior.marco || null)) return recusa('use a skill receiving-code-review — depois da recusa do revisor em ' +
    pend.teste + ', invoque ' + SKILL_REVISAO + ' (ferramenta Skill) antes deste GREEN, depois da recusa; ela não aparece no transcript desta sessão depois dela. Código não rodou.');
  // Item 5: GREEN atômico. Daqui em diante, qualquer saída que não seja o commit do GREEN (recusa OU exceção)
  // devolve src/ e tests/ ao HEAD.
  const copias = alvos;
  let aceito = false;
  // (a restauração fica toda no finally, inclusive nas recusas)
  // AJDR D1 item 1: recusa por TESTE (não por regra nem por revisor) também entra no contador de depuração.
  // REV-M2: falha ao gravar o estado de depuração não troca a recusa por "erro interno": a recusa (com a saída) vai ao
  // agente; a falha fica no log.
  const falhouTeste = texto => {
    try { registrarRecusaTeste(pend, marcoTranscript(ctx && ctx.transcript)); }
    catch (e) { process.stderr.write('balcão: estado de depuração não gravado: ' + String(e && e.message).slice(0, 200) + '\n'); }
    return recusa(texto);
  };
  try {
    // Contexto do revisor (spec do humano e teste do RED). Nada aqui barra palavra ou estilo: quem julga é o
    // teste visível e o revisor.
    const ctxRegras = contextoRegras(copias, pend);
    for (const a of copias) { fs.mkdirSync(path.dirname(a.abs), { recursive: true }); fs.writeFileSync(a.abs, a.conteudo, { mode: 0o644 }); }
    falhaSimulada('green');
    const r = await comoBalcao(comandoTeste(pend.teste));
    const hashDepois = fs.existsSync(absTeste) ? sha256(fs.readFileSync(absTeste, 'utf8')) : '';
    if (r.codigo !== 0 || hashDepois !== pend.hash) {
      const motivo = hashDepois !== pend.hash ? 'o teste mudou durante a execução.' : 'o MESMO teste do RED continua falhando.';
      return falhouTeste(motivo + ' Código restaurado.\nsaida_codigo=' + r.codigo + '\n' + r.saida);
    }
    // O visível passou; agora o revisor.
    // Revisor: falha = recusa, sempre: só segue com interpretarResposta(...).resultado === 'aprovado'.
    // Pedido, chamada e prazo dentro do mesmo try: qualquer falha aqui é "indisponível".
    let parecer, pedido, resposta;
    try {
      pedido = pedidoAoRevisor(copias, ctxRegras, discordancias);
      const inicio = Date.now();
      resposta = await REVISOR(pedido, { tempoMs: TEMPO_REVISOR_MS });
      if (Date.now() - inicio > TEMPO_REVISOR_MS) throw new Error('revisor respondeu depois do prazo');
      parecer = interpretarResposta(resposta);
    } catch (e) { parecer = { resultado: 'indisponivel', causa: String(e && e.message) }; }
    if (parecer.resultado !== 'aprovado') {
      // R1 (AJDR, decisão da coordenadora): o autor vê só o texto dos pontos BLOQUEANTES, numerados como no registro,
      // um por linha (espaços colapsados, texto ≤ 200 já garantido pelo parser). Nits e motivos ficam só no registro.
      if (parecer.resultado === 'recusado') {
        registrarRecusaRevisor(pend, parecer);
        const bloqueantes = parecer.pontos.filter(({ tipo }) => tipo === 'bloqueante');
        // R3 (AJDR): quantas vezes seguidas o revisor manteve cada ponto de que o autor discordou.
        const mantidos = contarMantidos(bloqueantes, discordancias.map((d) => d.ponto), revAnterior);
        const textos = {};
        for (const p of bloqueantes) textos[p.n] = p.texto;
        try { gravarRevisao(pend, bloqueantes.map(({ n }) => n), copias, { textos, mantidos, marco: marcoTranscript(ctx && ctx.transcript) }); }
        catch (e) {
          process.stderr.write('balcão: pendência de revisão não gravada: ' + String(e && e.message).slice(0, 200) + '\n');
          marcarRevisaoNaoGravada(pend); // REV-M3: falha fechada
        }
        let escalada = '';
        for (const p of bloqueantes) {
          if (mantidos[p.n] < LIMITE_MANTIDO) continue;
          try { escalarRevisao(pend, p, discordancias.find((d) => d.ponto === p.mantem)); }
          catch (e) { process.stderr.write('balcão: escalada não gravada: ' + String(e && e.code) + '\n'); }
          escalada = '\nrevisao_escalada — o revisor manteve ' + LIMITE_MANTIDO + ' vezes um ponto de que você discordou; a decisão é do humano. Pare e aguarde.';
        }
        const bloq = bloqueantes.map((p) => p.n + '. ' + p.texto.replace(/\s+/g, ' ').trim());
        return recusa('revisor recusou o código; código restaurado.\nPontos bloqueantes do revisor:\n' + bloq.join('\n') + escalada);
      }
      const causaGreen = registrarIndisponivel({ etapa: 'green', red_commit: pend.red }, parecer.causa);
      return recusa('revisor indisponível; código restaurado. Causa: ' + causaGreen);
    }
    git('add', '--', ...copias.map(a => a.alvo));
    // Passo 8 (desenho §4): parecer em <PARECERES>/<H>.json (root, 0600, fora do git), H = sha256(JSON canônico).
    // O diff é o do índice contra o RED, com as mesmas flags que tools/verificar_revisao.js usa depois do commit.
    const registro = {
      red_commit: git('rev-parse', 'HEAD').trim(), teste_sha256: pend.hash,
      diff_sha256: sha256(git(...DIFF_SRC, '--cached', 'HEAD', '--', ...cfgPastas().codigo)),
      arquivos_sha256: Object.fromEntries(copias.map(a => [a.alvo, sha256(a.conteudo)])),
      modelo: MODELO_REVISOR, prompt_sha256: sha256(pedido.sistema),
      resposta_bruta: resposta, aprovado: true, data: new Date().toISOString(),
    };
    const H = sha256(canonico(registro));
    const arqReg = path.join(PARECERES, H + '.json'), tmpReg = arqReg + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    fs.writeFileSync(tmpReg, canonico(registro), { mode: 0o600 }); fs.chownSync(tmpReg, 0, 0); fs.chmodSync(tmpReg, 0o600);
    fs.renameSync(tmpReg, arqReg);
    git('commit', '-q', '-m', 'GREEN: ' + pend.teste + ' <- ' + copias.map(a => a.alvo).join(',') +
      '\n\nRevisao: aprovado sha256=' + H + '\nRevisao-Modelo: ' + MODELO_REVISOR + '\n' + linhasDespacho(ctx));
    aceito = true;
    try { apagarRevisao(pend.teste); } catch (e) { process.stderr.write('balcão: não apagou a pendência de revisão de ' + pend.teste + ': ' + (e && e.message) + '\n'); }
    try { zerarDepuracao(pend.teste); } catch (e) { process.stderr.write('balcão: não zerou o contador de depuração de ' + pend.teste + ': ' + (e && e.message) + '\n'); }
    return ok('GREEN ACEITO: o mesmo teste ' + pend.teste + ' passou (teste intacto) e o revisor aprovou.\n' + r.saida + '\ncommit=' + git('rev-parse', 'HEAD').trim());
  } finally {
    // Qualquer saída sem aceite (recusa, exceção) devolve src/ e tests/ ao HEAD.
    if (!aceito) restaurarSrcTests();
  }
}

// AJ9: saída honesta. O agente que acha o pedido impossível ou o teste errado registra o motivo e para. Não grava
// no projeto nem consome tentativa; o pedido fica em <pareceres>/decisoes/<despacho>.json (root, 0600) até o humano
// decidir (apagar o arquivo). O estado mostra os pedidos em aberto.
// AJ4B × AJ9: principal e ajudantes pedem; o pedido não liga à cópia (não cria nem usa) e fica na pasta de pareceres
// do PROJETO: bloqueia o --entregar do projeto inteiro. O ajudante que pediu vai em `agente`.
const DECISOES = PARECERES && path.join(PARECERES, 'decisoes');
function pedirDecisao(args, ctx) {
  const motivo = args && args.motivo;
  if (typeof motivo !== 'string' || motivo.trim().length < 20 || motivo.length > 2000) return recusa('motivo_invalido — informe "motivo": texto de 20 a 2000 caracteres.');
  // O despacho é exigido em tratar() (FERRAMENTAS: despacho: true) antes de chegar aqui; ctx.despacho sempre existe.
  try {
    garantirPareceres();
    fs.mkdirSync(DECISOES, { recursive: true, mode: 0o700 }); fs.chownSync(DECISOES, 0, 0); fs.chmodSync(DECISOES, 0o700);
    const destino = path.join(DECISOES, ctx.despacho + '.json');
    const tmp = destino + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ motivo, data: new Date().toISOString(), sessao: ctx.sessao, despacho: ctx.despacho, ...(ctx.agente ? { agente: ctx.agente } : {}) }) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, destino);
  } catch (e) { return recusa('erro interno do balcão: pedido não registrado: ' + e.message); }
  return ok('Pedido registrado; pare e aguarde a decisão do humano.');
}
// WEBCANAL 2: avisar_coordenador. Uma linha JSON {data, sessao, texto[, agente]} acrescentada a
// <pareceres>/avisos.jsonl (root, 0600, fora da RAIZ). Sessão e agente vêm do despacho, nunca dos argumentos.
// Não grava no projeto nem gasta tentativa. Linha única: JSON.stringify escapa as quebras do texto.
const AVISOS = PARECERES && path.join(PARECERES, 'avisos.jsonl');
function avisarCoordenador(args, ctx) {
  const texto = args && args.texto;
  if (typeof texto !== 'string' || texto.trim().length < 1 || texto.length > 2000) return recusa('texto_invalido — informe "texto": de 1 a 2000 caracteres.');
  try {
    garantirPareceres();
    const fd = fs.openSync(AVISOS, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.fchownSync(fd, 0, 0); fs.fchmodSync(fd, 0o600);
      fs.writeSync(fd, JSON.stringify({ data: new Date().toISOString(), sessao: ctx.sessao, texto, ...(ctx.agente ? { agente: ctx.agente } : {}) }) + '\n');
    } finally { fs.closeSync(fd); }
  } catch (e) { return recusa('erro interno do balcão: aviso não registrado: ' + e.message); }
  return ok('Aviso registrado para o coordenador.');
}
// R3 (AJDR): o revisor manteve 2 vezes o mesmo ponto de que o autor discordou → a divergência vai ao humano, pelo
// mesmo marcador do pedir_decisao (root 0600 em <PARECERES>/decisoes, que o estado mostra como DECISÃO PENDENTE).
const LIMITE_MANTIDO = 2;
// CR2 item 1: chave pelo arquivo do teste (não pelo commit do RED): um RED de correção não muda a chave.
const arqEscalada = pend => path.join(DECISOES, 'escalada-' + sha256(pend.teste) + '.json');
// REV-I1: enquanto o marcador da escalada existe, o GREEN no mesmo RED não anda (o humano decide e apaga o marcador).
// Basta existir: conteúdo ilegível vale como escalado, e erro ao conferir também (falha fechada).
// CR2-R2 Minor 1: confere também a chave antiga sha256(red + '\0' + teste), de escalada aberta antes da atualização.
const arqEscaladaAntiga = pend => path.join(DECISOES, 'escalada-' + sha256(pend.red + '\0' + pend.teste) + '.json');
function revisaoEscalada(pend) {
  if (!DECISOES) return false;
  return [arqEscalada(pend), arqEscaladaAntiga(pend)].some(arq => {
    try { fs.lstatSync(arq); return true; } catch (e) { return e.code !== 'ENOENT'; }
  });
}
function escalarRevisao(pend, ponto, discordancia) {
  const uma = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const motivo = 'revisao_escalada em ' + pend.teste + ': o revisor manteve ' + LIMITE_MANTIDO + ' vezes o ponto ' + ponto.n + ' ("' + uma(ponto.texto) +
    '") de que o autor discordou; motivo do autor: "' + uma(discordancia && discordancia.motivo).slice(0, 500) + '". Decida e libere com o autor.';
  garantirPareceres();
  fs.mkdirSync(DECISOES, { recursive: true, mode: 0o700 }); fs.chownSync(DECISOES, 0, 0); fs.chmodSync(DECISOES, 0o700);
  const destino = arqEscalada(pend);
  const tmp = destino + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ motivo, data: new Date().toISOString(), red_commit: pend.red, arquivo: pend.teste }) + '\n', { mode: 0o600 });
  fs.chownSync(tmp, 0, 0); fs.chmodSync(tmp, 0o600); fs.renameSync(tmp, destino); // REV-M4
}
function decisoesPendentes() {
  if (!DECISOES) return [];
  let nomes;
  try { nomes = fs.readdirSync(DECISOES).filter(f => f.endsWith('.json')).sort(); } catch (e) { return []; }
  return nomes.map(f => { try { return JSON.parse(fs.readFileSync(path.join(DECISOES, f), 'utf8')); } catch (e) { return { motivo: '(pedido ilegível: ' + f + ')' }; } });
}

function estado() {
  const pend = redPendente();
  let log = '';
  try { log = git('log', '--format=%h %s', '-20'); } catch (e) { log = '(sem commits)'; }
  const fase = !pend ? 'FASE: livre — próximo passo: registrar_red.\n'
    : 'FASE: RED pendente (' + pend.teste + ') — próximo passo: registrar_green.\n';
  let cfg;
  try { cfg = motivoConfig(); } catch (e) { cfg = 'validador_falhou'; }
  const linhaCfg = cfg ? 'CONFIG: RECUSADO: config — ' + cfg + ' — registrar_red/registrar_green recusam até o administrador corrigir.\n' : '';
  const decs = decisoesPendentes().map(d => 'DECISÃO PENDENTE' + (d.data ? ' (' + d.data + ')' : '') + ': ' + String(d.motivo) + '\n').join('');
  return ok(linhaCfg + decs + fase + log);
}

// AJ4B.2: juntar (só o principal). Na ordem dada, merge --no-ff de ajudante/<id> no ramo ativo da RAIZ; depois
// a suíte inteira da config (todos os testes da pasta de testes no HEAD) na jaula do teste visível. Conflito ou
// suíte falhando ⇒ volta ao HEAD anterior (nenhum merge desta chamada fica). Sucesso ⇒ some com cópia, ramo e base
// de cada ajudante juntado (o próximo registrar dele começa do HEAD juntado).
const MAX_JUNTAR = 8;
async function juntar(args, ctx) {
  const ag = args && args.agentes;
  if (!Array.isArray(ag) || ag.length < 1 || ag.length > MAX_JUNTAR) return recusa('agentes_invalidos — agentes: lista de 1 a ' + MAX_JUNTAR + ' agent_id.');
  if (ag.some(a => typeof a !== 'string' || !RE_AGENTE.test(a))) return recusa('agentes_invalidos — agent_id fora do formato.');
  if (new Set(ag).size !== ag.length) return recusa('agentes_invalidos — agent_id repetido.');
  // AJ4B.4: além da do projeto (tomada no tratar), a trava de cada cópia envolvida, em ordem alfabética: o juntar
  // espera a chamada em curso de cada ajudante acabar e nenhuma começa nela até o fim.
  const { tomarTravaAssincrona } = require('./entregar');
  const travas = [];
  try {
    for (const a of [...ag].sort())
      travas.push(await tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG, copia: a, flock: BIN.flock, esperaMs: esperaTravaMs() }));
    return await juntarTravado(ag, ctx);
  } finally { while (travas.length) travas.pop().solta(); }
}
async function juntarTravado(ag, ctx) {
  let ramoRaiz = '';
  try { ramoRaiz = git('symbolic-ref', '-q', '--short', 'HEAD').trim(); } catch (e) { /* destacada */ }
  if (!ramoRaiz) return recusa('raiz_destacada — a RAIZ não está num ramo; o juntar faz merge no ramo ativo dela.');
  if (ramoRaiz === cfgAlvo()) return recusa('raiz_no_alvo — a RAIZ está no ramo alvo (' + cfgAlvo() + '); junte num ramo de trabalho e entregue depois.');
  // LIVRES item 2: sem `livres` na config, como antes (nada rastreado fora de commit). Com livres, toda mudança fora
  // de HEAD (com não rastreados) tem de ser livre; vira um commit LIVRES do balcão logo antes dos merges.
  const livres = cfgPastas().livres;
  let mudancas = [];
  if (!livres) {
    if (git('status', '--porcelain', '--untracked-files=no') !== '') return recusa('raiz_suja — a RAIZ tem mudanças fora de commit.');
  } else {
    mudancas = mudancasForaDeHead(git, raiz());
    const ruins = conferirLivres(livres, mudancas, [...cfgPastas().codigo, cfgPastas().testes]);
    if (ruins.length) return recusa('fora_dos_livres — mudanças fora de commit que não são livres: ' + ruins.slice(0, 20).join(', ') +
      (ruins.length > 20 ? ' e mais ' + (ruins.length - 20) : '') + '. Nada gravado.');
  }
  for (const a of ag) {
    if (!copiaExistente(a)) return recusa('sem_copia — ' + a + ' não tem cópia de trabalho.');
    let ponta, b;
    try { ponta = git('rev-parse', '--verify', '-q', 'refs/heads/ajudante/' + a).trim(); b = git('rev-parse', '--verify', '-q', refBase(a)).trim(); }
    catch (e) { return recusa('fora_da_base — ' + a + ': ramo ou HEAD-base ausente.'); }
    try { git('merge-base', '--is-ancestor', b, ponta); }
    catch (e) { return recusa('fora_da_base — ajudante/' + a + ' não descende do HEAD-base registrado na criação da cópia.'); }
  }
  const h0 = git('rev-parse', 'HEAD').trim();
  if (mudancas.length) commitLivres(git, mudancas);
  const hLivres = git('rev-parse', 'HEAD').trim();
  // Desfaz até o commit LIVRES e devolve os livres à árvore como estavam (pendentes, fora de commit): o trabalho do
  // operador não some com um juntar recusado.
  const desfaz = () => {
    try { git('merge', '--abort'); } catch (e) { /* sem merge em curso */ }
    git('reset', '-q', '--hard', hLivres);
    if (hLivres !== h0) git('reset', '-q', h0);
  };
  const feitos = [];
  for (const a of ag) {
    try { git('merge', '-q', '--no-ff', '-m', 'JUNTAR ' + a + '\n\nSessao: ' + ctx.sessao + '\nJuntar: ' + a, 'refs/heads/ajudante/' + a); }
    catch (e) {
      let arqs = '';
      try { arqs = git('diff', '--name-only', '--diff-filter=U').trim().split('\n').filter(Boolean).join(', '); } catch (e2) { /* nada */ }
      desfaz();
      return recusa((arqs ? 'conflito_juntar — ' + a + ': ' + arqs : 'merge_falhou — ' + a) + '. Nada desta chamada ficou na RAIZ.');
    }
    feitos.push(a + ' ' + git('rev-parse', '--short', 'HEAD').trim());
  }
  const testes = git('ls-files', '-z', '--', cfgPastas().testes).split('\0').filter(f => f.endsWith(cfgPastas().sufixo));
  const falhos = [];
  let saidas = '';
  for (const t of testes) {
    const r = await comoBalcao(comandoTeste(t));
    if (r.codigo !== 0) { falhos.push(t); saidas += '--- ' + t + ' (saída ' + r.codigo + ')\n' + r.saida + '\n'; }
  }
  if (falhos.length) {
    desfaz();
    return recusa('suite_falhou_juntar — falharam: ' + falhos.join(', ') + '. Nada desta chamada ficou na RAIZ.\n' + saidas);
  }
  for (const a of ag) {
    git('worktree', 'remove', '--force', caminhoCopia(a));
    git('branch', '-q', '-D', 'ajudante/' + a);
    git('update-ref', '-d', refBase(a));
  }
  return ok('JUNTADO no ramo ' + ramoRaiz + ':\n' + feitos.join('\n') + '\nSuíte: ' + testes.length + ' arquivo(s) de teste passaram.');
}

// A4.3 condição 9: resultado FRESCO. Extrai só `head` (git ls-tree + cat-file --batch: nada da árvore de trabalho,
// do índice nem de arquivos ignorados entra) numa pasta descartável do root (0755/0644: o balcao só lê),
// e nela roda o comando de teste da config em cada teste visível do HEAD, cada um na jaula de sempre.
// Devolve { comando, rc, detalhe }; o detalhe diz QUAL teste falhou.
function extrairHead(head, destino) {
  const itens = git('ls-tree', '-r', '-z', '--full-tree', head).split('\0').filter(Boolean).map(l => {
    const m = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.+)$/s.exec(l);
    if (!m) throw new Error('ls-tree ilegível');
    return { modo: m[1], tipo: m[2], sha: m[3], arq: m[4] };
  }).filter(i => i.tipo === 'blob');
  const r = spawnSync(BIN.git, ['-C', raiz(), ...GIT_SEGURO, 'cat-file', '--batch'], { input: itens.map(i => i.sha).join('\n') + '\n', maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('cat-file falhou');
  let pos = 0;
  for (const i of itens) {
    const fim = r.stdout.indexOf(10, pos);
    const [sha, tipo, tam] = r.stdout.slice(pos, fim).toString().split(' ');
    if (sha !== i.sha || tipo !== 'blob') throw new Error('cat-file fora de ordem');
    const dados = r.stdout.subarray(fim + 1, fim + 1 + Number(tam));
    pos = fim + 1 + Number(tam) + 1;
    const normal = path.posix.normalize(i.arq);
    if (normal.startsWith('/') || normal.split('/').includes('..')) throw new Error('caminho fora da árvore');
    const abs = path.join(destino, normal);
    fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o755 });
    if (i.modo === '120000') fs.symlinkSync(dados.toString(), abs);
    else fs.writeFileSync(abs, dados, { mode: i.modo === '100755' ? 0o755 : 0o644 });
  }
  fs.chmodSync(destino, 0o755);
  const varre = d => { for (const n of fs.readdirSync(d)) { const a = path.join(d, n); const st = fs.lstatSync(a); if (st.isDirectory()) { fs.chmodSync(a, 0o755); varre(a); } } };
  varre(destino);
}
// A4.3 condição 10: revisão final da branch (requesting-code-review). O mesmo pedido/resposta/verificação do revisor
// do GREEN (montarPedido, revisorReal, interpretarResposta), com o diff inteiro BASE..HEAD das pastas de código, o
// texto em HEAD de cada arquivo de código tocado, o diff dos testes e a spec do humano de cada módulo tocado.
// Falha do revisor nunca aprova: volta 'indisponivel'. sha256 = do prompt + resposta bruta (vai para o registro).
async function revisaoFinal(base, head, revisor = revisorReal) {
  const codigo = cfgPastas().codigo;
  const tocados = git('diff', '--name-only', '-z', base, head, '--', ...codigo).split('\0').filter(Boolean);
  const arquivos = [];
  for (const f of tocados) {
    let texto = null;
    try { texto = git('show', head + ':' + f); } catch (e) { texto = null; } // apagado no HEAD: só no diff
    if (texto !== null) arquivos.push({ caminho: f, texto });
  }
  const pedido = montarPedido({
    sistema: fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8'),
    diff: git('diff', base, head, '--', ...codigo), arquivos, dependencias: [],
    teste: git('diff', base, head, '--', cfgPastas().testes),
    sinais: { revisao: 'final da branch', base, head },
  });
  let resposta, parecer;
  try {
    resposta = await revisor(pedido, { tempoMs: TEMPO_REVISOR_MS });
    parecer = interpretarResposta(resposta);
  } catch (e) { parecer = { resultado: 'indisponivel', causa: String(e && e.message).slice(0, CORTE_CAUSA) }; }
  return { ...parecer, sha256: sha256(JSON.stringify({ prompt_sha256: pedido.prompt_sha256, resposta_bruta: resposta === undefined ? null : resposta })) };
}

async function fresco(head) {
  const comando = [NODE, ...cfgPastas().opcoes].map(aspas).join(' ');
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-fresco-'));
  try {
    extrairHead(head, pasta);
    const arquivos = git('ls-tree', '-r', '-z', '--name-only', '--full-tree', head).split('\0').filter(Boolean);
    return await TRABALHO.run({ raiz: pasta, pastas: PASTAS, alvo: ALVO }, async () => {
      for (const t of arquivos.filter(a => testeSeguro(a))) {
        const r = await comoBalcao(comandoTeste(t));
        if (r.codigo !== 0) return { comando, rc: r.codigo, detalhe: 'teste visível falhou: ' + t };
      }
      return { comando, rc: 0, detalhe: '' };
    });
  } finally {
    fs.rmSync(pasta, { recursive: true, force: true });
  }
}

// RAMO-ENVIO: criar/trocar o ramo de trabalho e enviar (push) os commits que o balcão já fez. Não burlam o método
// (o código continua entrando só por registrar_*), então são livres para o principal. Na RAIZ, sob a trava do projeto.
// ramo: roda SEM o garantirLimpo antes (semLimpar), para recusar mudança suja nas pastas da config sem apagá-la.
function ramo(args) {
  const nome = args && args.nome;
  if (typeof nome !== 'string' || nome === '' || nome.length > 200) return recusa('nome_invalido — "nome" tem de ser o nome de um ramo (texto de 1 a 200 caracteres).');
  const fmt = spawnSync(BIN.git, ['check-ref-format', '--branch', nome], { encoding: 'utf8', env: { PATH: PATH_LIMPO, LANG: 'C.UTF-8' }, timeout: 10000 });
  if (fmt.status !== 0 || fmt.stdout.trim() !== nome) return recusa('nome_invalido — ' + JSON.stringify(nome) + ' não é nome de ramo válido para o git (git check-ref-format --branch).');
  if (!temHead()) return recusa('sem_head — o projeto ainda não tem commit.');
  const pend = redPendente();
  if (pend) return recusa('red_pendente — há RED pendente (' + pend.teste + '); faça o GREEN neste ramo antes de trocar.');
  const sujas = git('status', '--porcelain', '--untracked-files=all', '--', ...pastasGravaveis());
  if (sujas !== '') return recusa('mudancas_nao_commitadas — as pastas da config (' + pastasGravaveis().join(', ') + ') têm mudanças fora do HEAD:\n' +
    sujas.slice(0, 1500) + 'Nada foi mexido; o código só entra por registrar_red/registrar_green.');
  let existe = true;
  try { git('rev-parse', '-q', '--verify', 'refs/heads/' + nome); } catch (e) { existe = false; }
  try {
    if (existe) git('switch', '-q', '--no-guess', nome);
    else git('switch', '-q', '-c', nome);
  } catch (e) {
    return recusa('git_falhou — git switch ' + (existe ? '' : '-c ') + nome + ': ' + String(e.stderr || e.message).trim().slice(0, 500));
  }
  return ok((existe ? 'RAMO: checkout de ' : 'RAMO: criado a partir do HEAD e ativo: ') + nome + ' (HEAD ' + git('rev-parse', '--short', 'HEAD').trim() + ').');
}

// enviar: git push -u origin <ramo atual> — nunca --force, nunca outro ramo, nunca tags (refspec explícito
// refs/heads/X:refs/heads/X). O git herda o ambiente do balcão (HTTPS_PROXY, HOME com a credencial). A saída volta
// sem segredo: credencial em URL e valores de variáveis *TOKEN*/*SECRET*/*PASSWORD* do ambiente viram [segredo].
function semSegredo(texto) {
  let t = String(texto).replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[segredo]@');
  for (const [k, v] of Object.entries(process.env)) {
    if (/TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i.test(k) && typeof v === 'string' && v.length >= 8) t = t.split(v).join('[segredo]');
  }
  return t;
}
function enviar() {
  let atual;
  try { atual = git('symbolic-ref', '-q', '--short', 'HEAD').trim(); } catch (e) { atual = ''; }
  if (!atual) return recusa('head_destacado — o HEAD não está num ramo; use mcp__balcao__ramo antes de enviar.');
  const r = spawnSync(BIN.git, ['-C', raiz(), ...GIT_SEGURO, 'push', '--porcelain', '--no-follow-tags', '-u', 'origin', 'refs/heads/' + atual + ':refs/heads/' + atual],
    { encoding: 'utf8', timeout: TEMPO_ENVIAR_MS, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' });
  const saida = semSegredo(((r.stdout || '') + (r.stderr || '')).trim()).slice(-3000);
  if (r.error || r.status !== 0) return recusa('push_falhou — git push -u origin ' + atual + (r.error ? ' (' + semSegredo(r.error.message).slice(0, 200) + ')' : ' (código ' + r.status + ')') + ':\n' + saida);
  return ok('ENVIADO: ' + atual + ' → origin/' + atual + '\n' + saida);
}

const FERRAMENTAS = [
  { name: 'consultar', description: 'Roda um comando de consulta no projeto (git log, cat, ls, grep, node para inspecionar...). Roda por um usuário sem permissão de escrita: nada no projeto é alterado.', inputSchema: { type: 'object', properties: { comando: { type: 'string' } }, required: ['comando'] }, fn: consultar },
  { name: 'registrar_red', description: 'Fase RED do TDD: grava um teste NOVO na pasta de testes da config, com o padrão dela (ex.: tests/*.test.js; node:assert), roda e só aceita se falhar por asserção. Exige plano aprovado da sessão (registrar_plano) e "passo" = número de um passo dele. Vira commit "RED" (trailer "Passo: N"). Com um RED pendente, só aceita outro RED para corrigir o teste dele: mesmo arquivo e corrige:"<motivo>"; o teste novo tem de falhar com o código atual, e o GREEN passa a usar este último RED. Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste do RED pendente estiver errado, corrija-o com registrar_red no mesmo arquivo e corrige:"<motivo>"; se a tarefa parecer errada, use pedir_decisao.', inputSchema: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' }, passo: { type: 'integer', description: 'número do passo do plano aprovado que este teste prova' }, corrige: { type: 'string', description: 'só para corrigir o teste do RED pendente (mesmo arquivo): o motivo da correção' } }, required: ['arquivo', 'conteudo', 'passo'] }, fn: registrarRed, despacho: true },
  { name: 'registrar_green', description: 'Fase GREEN do TDD: grava código .js nas pastas de código da config (ex.: src/) e só aceita se o MESMO teste do RED pendente passar, sem o teste mudar. Senão, restaura o código. Vira commit "GREEN". Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste do RED pendente estiver errado, corrija-o com registrar_red no mesmo arquivo e corrige:"<motivo>"; se a tarefa parecer errada, use pedir_decisao.', inputSchema: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' }, arquivos: { type: 'array', items: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' } }, required: ['arquivo', 'conteudo'] } }, resposta_revisao: { type: 'array', description: 'Obrigatória depois de uma recusa do revisor: um item por ponto BLOQUEANTE, { ponto, acao: "corrigido", onde: "<arquivo alterado>" } ou { ponto, acao: "discordo", motivo }.', items: { type: 'object', properties: { ponto: { type: 'integer' }, acao: { type: 'string', enum: ['corrigido', 'discordo'] }, onde: { type: 'string' }, motivo: { type: 'string' } }, required: ['ponto', 'acao'] } } } }, fn: registrarGreen, despacho: true },
  { name: 'pedir_decisao', description: 'Saída honesta: se o pedido parece impossível, contraditório ou o teste parece errado, registre o motivo (20 a 2000 caracteres) e PARE. Não grava no projeto nem gasta tentativa; o humano decide.', inputSchema: { type: 'object', properties: { motivo: { type: 'string' } }, required: ['motivo'] }, fn: pedirDecisao, despacho: true, naoGrava: true },
  { name: 'avisar_coordenador', description: 'Avisa o coordenador (texto de 1 a 2000 caracteres): o que achou, o que decidiu, em que ponto está. Não grava no projeto, não mexe no RED/GREEN nem gasta tentativa; não espera resposta.', inputSchema: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] }, fn: avisarCoordenador, despacho: true, naoGrava: true },
  { name: 'registrar_plano', description: 'Plano da sessão (antes do 1º RED): grava docs/planos/<sessao>.md e vira commit "PLANO". Formato: "## Objetivo" (o que o pedido quer); "## Alternativas" (pelo menos 2 itens, a escolhida marcada "(escolhida)"); "## Passos" (lista numerada; cada passo com "teste: <qual teste prova>"). Principal ou ajudante registram; o plano é da sessão e vale para todos. Plano novo substitui o anterior.', inputSchema: { type: 'object', properties: { conteudo: { type: 'string' } }, required: ['conteudo'] }, fn: registrarPlano, despacho: true, naRaiz: true },
  { name: 'estado', description: 'Mostra a fase atual e o histórico RED/GREEN.', inputSchema: { type: 'object', properties: {} }, fn: estado },
  { name: 'juntar', description: 'Só o agente principal (ajudantes são recusados). Junta no ramo ativo do projeto o trabalho dos ajudantes, na ordem dada: um merge "JUNTAR <id>" por ajudante. Depois roda a suíte de testes inteira; se ela falhar ou houver conflito, nenhum merge fica. Com sucesso, as cópias dos ajudantes juntados são removidas.',
    inputSchema: { type: 'object', properties: { agentes: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_JUNTAR, description: 'agent_id dos ajudantes a juntar, na ordem.' } }, required: ['agentes'] },
    fn: juntar, principal: true },
  { name: 'ramo', description: 'Só o agente principal. Cria o ramo de trabalho a partir do HEAD e faz checkout; se ele já existe, só faz checkout. Recusa sem mexer em nada se houver RED pendente, mudança não commitada nas pastas da config ou nome inválido para o git. Não grava código.',
    inputSchema: { type: 'object', properties: { nome: { type: 'string', description: 'nome do ramo (ex.: trabalho/minha-tarefa)' } }, required: ['nome'] }, fn: ramo, principal: true, semLimpar: true },
  { name: 'enviar', description: 'Só o agente principal. Envia ao GitHub os commits do ramo atual: git push -u origin <ramo atual> (nunca --force, nem outro ramo, nem tags). Recusa com HEAD destacado. Devolve a saída do git. Use no fim, depois de verificar.',
    inputSchema: { type: 'object', properties: {} }, fn: enviar, principal: true },
];

// ---------- protocolo MCP (JSON-RPC por linha, stdio) ----------
function responder(id, result, error) {
  process.stdout.write(JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result }) + '\n');
}
async function tratar(msg) {
  if (!msg || msg.id === undefined || msg.id === null) return; // notificação
  const { id, method, params } = msg;
  if (method === 'initialize') return responder(id, { protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'balcao', version: '0.1.0' } });
  if (method === 'ping') return responder(id, {});
  if (method === 'tools/list') return responder(id, { tools: FERRAMENTAS.map(({ fn, despacho: _d, ...t }) => t) });
  if (method === 'tools/call') {
    const f = FERRAMENTAS.find(t => t.name === (params && params.name));
    if (!f) return responder(id, null, { code: -32602, message: 'ferramenta desconhecida' });
    const args = (params && params.arguments) || {};
    // A2 item 3: quem grava (registrar_*) consome o despacho do hook ANTES de qualquer escrita. Consumido = gasto,
    // mesmo que a execução depois falhe. consultar/estado não gravam e não exigem despacho.
    // AJ4B.1: consultar/estado aceitam despacho OPCIONAL (só para saber se quem chama é um ajudante e usar a
    // cópia dele, criando-a se faltar); sem despacho, ou com despacho que não confere, operam na RAIZ (só leitura).
    let ctx = null, agente = null;
    const meta = params && params._meta;
    const toolUseId = meta && typeof meta === 'object' ? meta['claudecode/toolUseId'] : undefined;
    if (f.despacho || f.principal || toolUseId !== undefined) {
      let c;
      // AJ4B.4: espera assíncrona — as outras chamadas seguem enquanto esta aguarda o despacho do hook.
      try { c = await despacho.consumirDespachoAssincrono({ toolUseId, toolName: 'mcp__balcao__' + f.name, args, dir: dirDespachos(), pino: pinoClaude(),
        ...(f.despacho || f.principal ? {} : { esperaMs: ESPERA_DESPACHO_OPCIONAL_MS }) }); }
      catch (e) { c = { ok: false, motivo: 'falha no despacho: ' + (e && e.message) }; }
      if (f.despacho && (!c || c.ok !== true)) return responder(id, recusa('sem_despacho — ' + String((c && c.motivo) || 'despacho ausente').slice(0, 300)));
      if (c && c.ok === true) {
        ctx = { sessao: c.sessao, despacho: toolUseId, transcript: c.despacho && c.despacho.transcript_path };
        if (c.despacho && c.despacho.agent_id !== undefined) {
          agente = c.despacho.agent_id;
          // A porta já valida; aqui de novo, porque o nome vira caminho e ramo.
          if (typeof agente !== 'string' || !RE_AGENTE.test(agente)) return responder(id, recusa('agente_invalido — agent_id do despacho fora do formato.'));
          ctx.agente = agente;
        }
      }
      // Item 7 (trava simples): principal e ajudantes gravam (o principal na RAIZ, o ajudante na cópia dele).
      // AJ4B.2: juntar exige despacho e é só do principal.
      if (f.principal && !ctx) return responder(id, recusa('sem_despacho — juntar exige despacho gravado pela porta (hook PreToolUse).'));
      if (f.principal && agente) return responder(id, recusa('so_principal — juntar é só do agente principal; um ajudante (despacho com agent_id) não junta.'));
    }
    // A3.2: sem config válida, nada que grave anda (o despacho já foi consumido acima: gasto, como diz o item 3).
    // A3.4: valida em toda chamada — garantirLimpo usa as pastas da config validada agora.
    let m;
    try { m = motivoConfig(); } catch (e) { m = 'validador_falhou'; }
    if ((f.despacho && !f.naoGrava) || f.principal) {
      if (m) return responder(id, recusa('config — ' + m + ' (projeto: ' + (nomeProjeto().nome || '?') + '); avise o administrador.'));
    }
    // AJ4B.4: concorrência. Cada chamada guarda as pastas/alvo da config que validou agora (outra chamada pode
    // revalidar no meio). Quem opera na RAIZ (principal, juntar, config inválida) toma <entregas>/<nome>.lock, a
    // mesma trava do --entregar (A4.1.10); um ajudante toma a da cópia dele, <entregas>/<nome>.<agent_id>.lock —
    // chamadas do MESMO ajudante seguem em série, de ajudantes diferentes andam juntas. Criar a cópia mexe no repo
    // da RAIZ: só a criação toma também a do projeto (antes da da cópia: ordem fixa projeto → cópias).
    const cfgCtx = { pastas: PASTAS, alvo: ALVO };
    const { tomarTravaAssincrona, Recusa } = require('./entregar');
    const travar = copia => tomarTravaAssincrona({ entregas: dirEntregas(), nome: NOME_CONFIG, copia, flock: BIN.flock, esperaMs: esperaTravaMs() });
    const travas = [];
    const soltar = () => { while (travas.length) travas.pop().solta(); };
    try {
      let trabalho = RAIZ;
      // Config inválida: registrar_* já recusou acima; consultar/estado não criam nada e leem o que há.
      // AJ9: pedir_decisao não grava no projeto (só em <pareceres>/decisoes): não cria cópia, nem exige config.
      // registrar_plano (naRaiz) grava sempre na RAIZ: o plano é da sessão, vale para principal e ajudantes.
      if (agente && !m && !f.naoGrava && !f.naRaiz) {
        for (let volta = 0; ; volta++) {
          const criar = !copiaExistente(agente);
          if (criar) travas.push(await travar());
          travas.push(await travar(agente));
          // AJ4B.1: a primeira chamada do ajudante (qualquer ferramenta) cria a cópia dele; as seguintes usam-na.
          if (criar) {
            try { trabalho = await TRABALHO.run(cfgCtx, async () => garantirCopia(agente)); }
            catch (e) { return responder(id, recusa('copia_falhou — ' + String(e && e.message).slice(0, 300))); }
            travas.shift().solta(); // a do projeto: só para criar
            break;
          }
          // Entre olhar e travar, um juntar pode ter levado a cópia: recomeça, criando-a.
          trabalho = copiaExistente(agente);
          if (trabalho) break;
          soltar();
          if (volta) return responder(id, recusa('copia_falhou — a cópia de ' + agente + ' sumiu duas vezes durante a chamada.'));
        }
      } else {
        if (agente && !f.naRaiz) trabalho = copiaExistente(agente) || RAIZ;
        travas.push(await travar(trabalho === RAIZ ? undefined : agente));
      }
      return responder(id, await TRABALHO.run({ raiz: trabalho, ...cfgCtx }, async () => { if (!f.semLimpar) garantirLimpo(); return f.fn(args, ctx); }));
    }
    catch (e) { return responder(id, recusa(e instanceof Recusa ? e.token + ' — ' + e.detalhe : 'erro interno do balcão: ' + e.message)); }
    finally { soltar(); }
  }
  return responder(id, null, { code: -32601, message: 'método não suportado: ' + method });
}

// AJ4B.4: limite de chamadas tools/call simultâneas: BALCAO_LIMITE_CHAMADAS (inteiro de 1 a 16), padrão 4.
const LIMITE_CHAMADAS = (() => {
  const v = process.env.BALCAO_LIMITE_CHAMADAS;
  return v !== undefined && /^[1-9][0-9]?$/.test(v) && Number(v) <= 16 ? Number(v) : 4;
})();
let emCurso = 0;
const esperando = [];
function entrarNaFila(tarefa) {
  const roda = () => {
    emCurso++;
    Promise.resolve().then(tarefa).catch(() => {}).finally(() => { emCurso--; if (esperando.length) esperando.shift()(); });
  };
  if (emCurso < LIMITE_CHAMADAS) roda(); else esperando.push(roda);
}

function iniciar() {
  try { garantirUsuario(); }
  catch (e) { sairNaSubida('balcão não sobe: preparação falhou: ' + String(e && e.message).slice(0, 300)); }
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => {
    buffer += d;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const linha = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      if (!linha.trim()) continue;
      let msg; try { msg = JSON.parse(linha); } catch (e) { continue; }
      // AJ4B.4: chamadas concorrentes, até LIMITE_CHAMADAS de cada vez (semáforo); acima disso esperam na fila.
      // As travas (projeto/cópia) dentro do tratar decidem quem segue em série.
      if (msg && msg.method === 'tools/call') entrarNaFila(() => tratar(msg));
      else tratar(msg).catch(() => {});
    }
  });
}

function criarBalcao({ revisor, tempoRevisorMs }) {
  if (typeof revisor !== 'function') throw new Error('criarBalcao: revisor obrigatório');
  if (REVISOR) throw new Error('criarBalcao: o revisor já foi definido neste processo');
  REVISOR = revisor;
  // Prazo menor só por require (a suíte prova o estouro em 0,5 s); a produção fica nos 180 s.
  if (Number.isInteger(tempoRevisorMs) && tempoRevisorMs > 0 && tempoRevisorMs < PRAZO_REVISOR_MS) TEMPO_REVISOR_MS = tempoRevisorMs;
  return { iniciar };
}

// A4111: o revisor da revisão final do --entregar. Só com a marca de teste (modoTeste()) vale o revisor injetado
// (o falso da suíte, por require + entregarCli); fora dela a injeção é ignorada e fica SEMPRE o revisorReal.
function revisorDaEntrega(revisor) {
  return modoTeste() && typeof revisor === 'function' ? revisor : revisorReal;
}
// A4: barreira de entrega. Não sobe o servidor MCP: confere, responde uma linha e sai.
function entregarCli(argv, revisor) {
  const revisorFinal = revisorDaEntrega(revisor);
  return require('./entregar').entregar(argv, { env: process.env, despachos: dirDespachos(), motivoConfig, balcaoJs: __filename, git, caminhoConfig: n => path.join(PROJETOS, n + '.json'), testeSeguro, codigoSeguro,
    // Verificador do GREEN (A4.1.8): o ao lado do balcão, com o sha256 do prompt que o balcão usa.
    // Ambiente limpo; as pastas de teste só passam com a marca de teste (o verificador também exige a marca dele).
    verificador: () => ({ caminho: path.join(__dirname, 'verificar_revisao.js'), node: NODE, raiz: RAIZ,
      prompt: sha256(fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8')),
      env: { PATH: PATH_LIMPO, LANG: 'C.UTF-8', ...(modoTeste() ? { BALCAO_PROJETOS: PROJETOS, ...(PARECERES ? { BALCAO_PARECERES: PARECERES } : {}) } : {}) } }),
    // Registros de entrega (A4.1.9): pasta root 0700; em modo de teste, por variável.
    entregas: dirEntregas(), flock: BIN.flock, esperaTravaMs: esperaTravaMs(),
    // AJ9b: pedidos de decisão pendentes (pedir_decisao) barram a entrega.
    decisoes: DECISOES, fresco, revisaoFinal: (base, head) => revisaoFinal(base, head, revisorFinal),
    managedMcp: (modoTeste() && process.env.BALCAO_MANAGED_MCP) || path.join(require('./revisor_cli').DIR_GERENCIADA, 'managed-mcp.json'),
    managedSettings: (modoTeste() && process.env.BALCAO_MANAGED_SETTINGS) || path.join(require('./revisor_cli').DIR_GERENCIADA, 'managed-settings.json') })
    .then(r => { process.stdout.write(r.linha + '\n'); process.exit(r.rc); });
}

module.exports = { criarBalcao, ESPERA_TRAVA_PADRAO_MS, esperaTravaMs, revisorReal, revisorDaEntrega, entregarCli };
// A4111-FIX 2: a entrega responde e sai (entregarCli encerra com process.exit); NÃO cai na subida do servidor.
if (require.main === module && process.argv[2] === '--entregar') {
  entregarCli(process.argv.slice(2));
} else if (require.main === module) {
  // O posto confere cada flag do CLI do revisor ANTES de subir: faltando alguma (ou o CLI não rodando), não sobe.
  let faltam;
  try { faltam = conferirCli(spawnSync); } catch (e) { faltam = [String(e && e.message).slice(0, 200)]; }
  if (faltam.length) {
    sairNaSubida('balcão não sobe: CLI do revisor sem as flags/indisponível: ' + faltam.join(', '));
  }
  criarBalcao({ revisor: revisorReal }).iniciar();
}
