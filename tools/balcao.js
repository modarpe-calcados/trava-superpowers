#!/usr/bin/env node
// "Balcão" — servidor MCP (stdio) que É o método TDD.
// O agente não tem ferramenta própria de escrita nem terminal; age só por aqui.
// - consultar: qualquer comando, rodado por um usuário SEM PODER de escrita no projeto.
// - registrar_red: grava um teste NOVO em tests/, roda ele mesmo e só aceita se falhar por asserção.
// - registrar_green: grava código em src/, roda o MESMO teste e só aceita se passar sem o teste mudar.
// - estado: histórico das fases (o estado é o próprio git; sem arquivo de controle à parte).
// Posto revisor: se houver testes OCULTOS para o teste do RED (pasta fora do projeto, root 0700),
// o GREEN só é aceito se passar também neles; rodam como o usuário `juiz` e nada da saída volta ao agente.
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
const regrasRevisor = require('./regras_revisor');
const mutacao = require('./mutacao');
const { canonico, DIFF_SRC } = require('./verificar_revisao');
const despacho = require('./despacho');

// A2 (vínculo sessão → despacho → commit). Pasta de despachos e pino do binário do claude: os de produção, ou os
// do env só em modoTeste() (como BALCAO_OCULTOS).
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
let SEM_REGRAS = false;
let SEM_COBERTURA = false;
let SEM_MUTACAO = false;
const PRAZO_REVISOR_MS = 180000;
const { MODELO_REVISOR, TOKEN_REVISOR, PROXY_REVISOR, lerToken, semToken, criarRevisorCli, conferirCli, executarAssincrono } = require('./revisor_cli');
let TEMPO_REVISOR_MS = PRAZO_REVISOR_MS;
// Passo 9: revisor real = CLI fixo (tools/revisor_cli.js), síncrono, com o prazo como timeout.
// Item 4: token do revisor em /etc/balcao/revisor.token, lido a cada chamada e posto só no env do filho do
// revisor. A suíte injeta o caminho por BALCAO_TOKEN_REVISOR, que só vale em modoTeste() (como BALCAO_OCULTOS).
// Item 5: idem para o proxy (/etc/balcao/revisor.proxy; na suíte, BALCAO_PROXY_REVISOR): só no env do filho do revisor.
// AJEF 2: executor assíncrono — o CLI roda fora do laço, em paralelo com os ocultos (e é cancelável).
const revisorReal = criarRevisorCli(executarAssincrono, null, (modoTeste() && process.env.BALCAO_TOKEN_REVISOR) || TOKEN_REVISOR,
  (modoTeste() && process.env.BALCAO_PROXY_REVISOR) || PROXY_REVISOR);

const USUARIO = 'balcao';
const JUIZ = 'juiz';
const JUIZ_JS = path.join(__dirname, 'juiz.js');
const LIMITE_SAIDA = 20000;
const TEMPO_MAX_MS = 60000;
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
// BALCAO_LOG_SUBIDA, que só vale em modoTeste() (como BALCAO_OCULTOS).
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
  BIN = resolverBinarios(['git', 'unshare', 'setpriv', 'runuser', 'bash', 'sh', 'mount', 'awk', 'sort', 'env', 'id', 'useradd', 'flock', 'prlimit']);
} catch (e) {
  sairNaSubida('RECUSADO: binário inseguro: ' + e.message);
}

// ---------- preparação (idempotente) ----------
function garantirUsuario() {
  for (const u of [USUARIO, JUIZ]) {
    try { execFileSync(BIN.id, ['-u', u], { stdio: 'ignore' }); }
    catch (e) { execFileSync(BIN.useradd, ['-r', '-M', '-d', '/tmp', '-s', '/usr/sbin/nologin', u], { stdio: 'ignore' }); }
  }
}

// ---------- utilidades ----------
const sha256 = txt => crypto.createHash('sha256').update(txt).digest('hex');
const corta = s => (s.length > LIMITE_SAIDA ? s.slice(0, LIMITE_SAIDA) + '\n[... saída cortada ...]' : s);
// Item 3: todo git do balcão roda sem hooks e sem fsmonitor: o balcão é root, e .git/hooks ou core.fsmonitor
// plantados no repositório seriam código arbitrário rodando como root a cada RED/GREEN.
// AJ4B.4: gc.auto=0 — com cópias commitando juntas, um gc automático no meio disputaria refs/packed-refs.
const GIT_SEGURO = ['-c', 'gc.auto=0', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const git = (...args) => execFileSync(BIN.git, ['-C', raiz(), ...GIT_SEGURO, '-c', 'user.name=balcao', '-c', 'user.email=balcao@local', ...args], { encoding: 'utf8' });

// Pasta de ocultos: /srv/balcao-ocultos/<nome-do-repo> (nome do repo principal, mesmo dentro de um worktree).
// Item 8: BALCAO_OCULTOS só vale em MODO DE TESTE, isto é, com a marca tools/balcao.modo-teste.json ao lado
// deste arquivo: arquivo comum (não link), dono root, sem escrita para grupo/outros. A suíte cria a marca nas
// cópias que instala; em produção ela não existe e o env é ignorado (env de servidor MCP não é fronteira confiável).
function modoTeste() {
  try {
    const st = fs.lstatSync(path.join(__dirname, 'balcao.modo-teste.json'));
    return st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0;
  } catch (e) { return false; }
}
// Garante a pasta de ocultos como root:root 0700 (mesmo se o administrador errou a permissão):
// nem `balcao` nem `juiz` atravessam a pasta; só o balcão (root) lê e entrega o fonte ao juiz por stdin.
function fecharOcultos() {
  if (!OCULTOS) return;
  try { fs.chownSync(OCULTOS, 0, 0); fs.chmodSync(OCULTOS, 0o700); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

// O node que roda o balcão (caminho absoluto) é o mesmo do teste visível e do juiz: nada de PATH fixo de uma
// máquina (ex.: /opt/node22/bin). Na caixa Docker o node é /usr/bin/node; aqui, /opt/node22/bin/node.
const PATH_LIMPO = [...new Set([path.dirname(NODE), '/usr/local/bin', '/usr/bin', '/bin'])].join(':');

// A3.2: config do projeto. O servidor sobe com `--projeto <nome>` (argv, posto pelo instalador no .mcp.json);
// a config é /etc/balcao/projetos/<nome>.json (BALCAO_PROJETOS só em modoTeste(), como BALCAO_OCULTOS).
// O nome é validado aqui (nada de '/', '..' ou fuga da pasta); o conteúdo, só pelo validador da SP
// (tools/config_projeto.mjs; A5.1: + campo opcional extensoes), rodado A CADA registrar_red/registrar_green: nada de cache.
const PROJETOS = (modoTeste() && process.env.BALCAO_PROJETOS) || '/etc/balcao/projetos';
const NOME_PROJETO = /^[a-z0-9][a-z0-9._-]{0,63}$/;
function nomeProjeto() {
  const i = process.argv.indexOf('--projeto');
  if (i < 0) return { erro: 'config_ausente' };
  const nome = process.argv[i + 1];
  if (typeof nome !== 'string' || !NOME_PROJETO.test(nome) || nome.includes('..')) return { erro: 'projeto_invalido' };
  return { nome };
}
// A3.6: ocultos e pareceres por NOME DA CONFIG (o --projeto), não mais pelo nome do repo. Sem nome válido, null:
// nada que grava anda sem config válida (A3.2), e consultar/estado não dependem das pastas.
const NOME_CONFIG = nomeProjeto().nome || null;
const OCULTOS = (modoTeste() && process.env.BALCAO_OCULTOS) || (NOME_CONFIG && path.join('/srv/balcao-ocultos', NOME_CONFIG));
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
  // A5.1: extensoes (já pela lista branca do validador); ausente = só .js, como antes.
  return { testes: norm(cfg.testes.pasta), sufixo: cfg.testes.padrao.slice(1), codigo: cfg.codigo.map(norm), opcoes: cfg.teste.slice(1),
    extensoes: cfg.extensoes || ['.js'], ocultos: cfg.ocultos || { modo: 'funcao' }, // A5.4: ausente = funcao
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
async function comoBalcao(comando, cobertura) {
  // Ambiente limpo: nenhuma variável do processo pai (segredos) passa adiante.
  // safe.directory=RAIZ: o repo é do root e quem roda é o balcao; sem isto o git recusa ("dubious ownership").
  // Só libera a LEITURA: a escrita continua barrada pelas permissões do sistema de arquivos.
  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: raiz() };
  // Cobertura (r6): o V8 grava em <cobertura>/coverage-<pid>-*.json. O pid do processo do teste chega pelo fd 3:
  // o bash escreve o próprio $$, fecha o fd e faz exec (mesmo pid); o código do agente não alcança esse fd.
  if (cobertura) { env.NODE_V8_COVERAGE = cobertura; comando = 'echo $$ >&3; exec 3>&-; exec ' + comando; }
  // Sem rede: namespace de rede próprio (só `lo`, sem DNS, sem o proxy do host). Nada sai do consultar.
  // Sem órfãos (AJ6): o unshare morre com o servidor (PDEATHSIG) e, com --kill-child, leva o namespace de pid
  // inteiro — o teste e tudo que ele disparou. SIGKILL no timeout: o unshare --fork ignora SIGTERM.
  // AJ4B.4: assíncrono — o servidor atende outras chamadas enquanto este teste roda.
  const r = await executarAssincrono(BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, '--net', '--pid', '--fork', '--kill-child', '--', BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comando],
    { cwd: raiz(), env, encoding: 'utf8', timeout: TEMPO_MAX_MS, killSignal: 'SIGKILL', maxBuffer: 10 * 1024 * 1024, ...(cobertura ? { fd3: 'pipe' } : {}) });
  const saida = (r.stdout || '') + (r.stderr || '');
  const pid = cobertura ? String(r.fd3 || '').trim() : null;
  return { codigo: r.status === null ? 124 : r.status, saida: r.error ? saida + '\n' + r.error.message : saida, pid };
}

function caminhoSeguro(arquivo, pasta, sufixo) {
  if (typeof arquivo !== 'string' || !arquivo) return null;
  const normal = path.posix.normalize(arquivo.replace(/\\/g, '/'));
  if (normal.startsWith('/') || normal.split('/').includes('..')) return null;
  if (!normal.startsWith(pasta + '/') || !normal.endsWith(sufixo)) return null;
  return normal;
}
// A3.4: teste só em testes.pasta com o sufixo do padrão; código em qualquer pasta de config.codigo,
// A5.1: com uma das extensões da config (config.extensoes; ausente = .js).
const testeSeguro = arquivo => cfgPastas() && caminhoSeguro(arquivo, cfgPastas().testes, cfgPastas().sufixo);
const codigoSeguro = arquivo => cfgPastas() && cfgPastas().codigo.flatMap(c => cfgPastas().extensoes.map(e => caminhoSeguro(arquivo, c, e))).find(Boolean) || null;
const pastasGravaveis = () => [cfgPastas().testes, ...cfgPastas().codigo];

// RED pendente = o último commit é um RED. Formato: "RED: <teste> sha256=<hash>"
// Contador por RED (desenho §5; reaproveita o limite do F4, agora fora do git): no máximo LIMITE_TENTATIVAS
// GREEN recusados por RED, contando QUALQUER recusa depois que o código do agente rodou (teste visível, ocultos,
// revisor, exceção). "Revisor indisponível" não entra nessa conta, mas tem teto próprio (LIMITE_INDISPONIVEL).
// No teto o RED fica ESGOTADO: nem GREEN nem RED novo até o humano liberar (como root: apagar o arquivo do contador
// desse RED, que volta a ter as tentativas, ou descartar o RED do histórico).
// O contador mora em <PARECERES>/tentativas/<red_commit>, JSON {"codigo":N,"indisponivel":M}; PARECERES é
// /srv/balcao-pareceres/<repo> (root, 0700). Nada vai para o git: o HEAD fica no RED até o GREEN.
// Contador ilegível (corrompido, adulterado) e commits "TENTATIVA" do contador antigo do F4 em cima do RED
// (repositório legado) falham FECHADO: o RED conta como ESGOTADO.
const LIMITE_TENTATIVAS = 3;
const LIMITE_INDISPONIVEL = 5;
const PARECERES = (modoTeste() && process.env.BALCAO_PARECERES) || (NOME_CONFIG && path.join('/srv/balcao-pareceres', NOME_CONFIG));
const TENTATIVAS = PARECERES && path.join(PARECERES, 'tentativas');
function garantirPareceres() {
  if (!PARECERES) throw new Error('sem config: sem pasta de pareceres');
  fs.mkdirSync(TENTATIVAS, { recursive: true, mode: 0o700 });
  for (const d of [PARECERES, TENTATIVAS]) { fs.chownSync(d, 0, 0); fs.chmodSync(d, 0o700); }
}
// null = ilegível (falha fechada). Arquivo ausente = nenhuma tentativa ainda.
function lerContador(red) {
  if (!TENTATIVAS) return null;
  let texto;
  try { texto = fs.readFileSync(path.join(TENTATIVAS, red), 'utf8'); }
  catch (e) { return e.code === 'ENOENT' ? { codigo: 0, indisponivel: 0 } : null; }
  const n = v => Number.isSafeInteger(v) && v >= 0;
  try {
    const c = JSON.parse(texto);
    if (c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).sort().join(',') === 'codigo,indisponivel' &&
      n(c.codigo) && n(c.indisponivel)) return { codigo: c.codigo, indisponivel: c.indisponivel };
  } catch (e) {}
  return null;
}
// RED pendente = o último commit é um RED ("RED: <teste> sha256=<hash>"); commits TENTATIVA legados acima dele
// não o escondem (mas o esgotam).
function redPendente() {
  let linhas;
  try { linhas = git('log', '--format=%H %s', '-10').split('\n').filter(Boolean); } catch (e) { return null; }
  let legado = 0;
  for (const linha of linhas) {
    const i = linha.indexOf(' '), red = linha.slice(0, i), assunto = linha.slice(i + 1);
    if (/^TENTATIVA: \S+ n=\d+$/.test(assunto)) { legado++; continue; }
    const m = /^RED: (\S+) sha256=([0-9a-f]{64})$/.exec(assunto);
    if (!m) return null;
    const c = lerContador(red);
    const esgotado = legado > 0 || !c || c.codigo >= LIMITE_TENTATIVAS || c.indisponivel >= LIMITE_INDISPONIVEL;
    return { teste: m[1], hash: m[2], red, codigo: c ? c.codigo : '?', indisponivel: c ? c.indisponivel : '?', esgotado };
  }
  return null;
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

// tipo: 'codigo' (recusa depois que o código rodou) ou 'indisponivel' (o revisor não respondeu).
// Grava atômico (arquivo temporário + rename) na pasta root 0700.
function registrarTentativa(pend, tipo) {
  const atual = lerContador(pend.red) || { codigo: LIMITE_TENTATIVAS, indisponivel: LIMITE_INDISPONIVEL };
  atual[tipo]++;
  garantirPareceres();
  const destino = path.join(TENTATIVAS, pend.red), tmp = destino + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(atual) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, destino);
}

// Régua nova, item 6: a causa do "revisor indisponível" não fica muda. Vai para <PARECERES>/indisponivel.log
// (root 0600, na pasta 0700, uma linha JSON por evento: data ISO, red_commit, causa), sem o token (semToken ANTES
// do corte em 200, para não sobrar pedaço dele). O agente continua só com a frase fixa; o contador não muda de
// formato. Falha ao ler o token ou ao gravar o log não muda o veredito.
// AJDR D1 (item 1): recusas por TESTE (visível, ocultos, congeladas, limite da jaula) contadas por projeto + arquivo
// do RED desde o último GREEN aceito, em <pareceres>/depuracao (root, 0700; o agente não alcança). Não zera por RED
// novo nem pela liberação do humano (o contador de tentativas é por commit do RED; este é por arquivo). Guarda a
// saída da última recusa, exatamente como o agente a recebeu: a evidência do item 2 tem de citá-la.
const MIN_RECUSAS_CAUSA = 2, MIN_EVIDENCIA = 20;
function arqDepuracao(teste) { return path.join(PARECERES, 'depuracao', sha256(teste) + '.json'); }
function lerDepuracao(teste) {
  let s;
  try { s = fs.readFileSync(arqDepuracao(teste), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { arquivo: teste, recusas: 0, ultima_saida: null }; throw e; }
  const d = JSON.parse(s);
  if (!d || d.arquivo !== teste || !Number.isInteger(d.recusas) || d.recusas < 0 || (d.ultima_saida !== null && typeof d.ultima_saida !== 'string')) throw new Error('estado de depuração inválido');
  return d;
}
// REV-M2/M3: modo de teste simula falha de gravação (tools/balcao.teste-falha-<x>), como o teste-jaula-quebrada;
// só vale com a marca de modoTeste().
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
// Conta a recusa ANTES de o texto ir ao agente. Estado ilegível recomeça desta recusa (só falta na direção de pedir causa cedo).
function registrarRecusaTeste(pend, saida, marco) {
  let d; try { d = lerDepuracao(pend.teste); } catch (e) { d = { arquivo: pend.teste, recusas: 0, ultima_saida: null }; }
  gravarDepuracao({ arquivo: pend.teste, recusas: d.recusas + 1, ultima_saida: saida, marco: marco || null });
}
// Item 2: com 2+ recusas seguidas, o GREEN traz causa = { hipotese, evidencia }; a evidência cita literalmente
// >= 20 caracteres da saída da última recusa. Devolve { motivo } (recusa) ou { causa } (null se não exigida).
function conferirCausa(pend, causa) {
  const d = lerDepuracao(pend.teste);
  if (d.recusas < MIN_RECUSAS_CAUSA) return { causa: null };
  const marco = d.marco || null;
  const ultimas = d.recusas + ' recusas seguidas por teste em ' + pend.teste;
  if (!causa || typeof causa !== 'object' || typeof causa.hipotese !== 'string' || !causa.hipotese.trim() || (d.ultima_saida !== null && typeof causa.evidencia !== 'string')) {
    return { motivo: 'causa ausente — ' + ultimas + ': informe causa = { hipotese, evidencia } (hipotese: o que você acha que está errado; evidencia: trecho LITERAL, de ' + MIN_EVIDENCIA + '+ caracteres, da saída da última recusa).' };
  }
  // REV-I2: a última recusa não trouxe saída de teste (ocultos/congeladas/limite): basta a hipótese.
  if (d.ultima_saida === null) return { causa: { hipotese: causa.hipotese, evidencia: '' }, marco };
  if (causa.evidencia.trim().length < MIN_EVIDENCIA || !d.ultima_saida.includes(causa.evidencia)) {
    return { motivo: 'causa sem evidência — a evidencia tem de ser um trecho literal, de ' + MIN_EVIDENCIA + '+ caracteres, da saída da ÚLTIMA recusa (' + ultimas + ').' };
  }
  return { causa: { hipotese: causa.hipotese, evidencia: causa.evidencia }, marco };
}
// AJDR D2 (item 4): com 2+ recusas (quando o GREEN exige causa), a Skill superpowers:systematic-debugging tem de
// aparecer no transcript do chamador — transcript_path do despacho (gravado pela porta como root a partir do hook,
// não dos argumentos do agente). Vale só um uso da ferramenta Skill com essa skill cujo tool_result não deu erro;
// o nome em texto ou dentro de um comando não vale. Só se lê o transcript quando a causa é exigida.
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
function zerarDepuracao(teste) { gravarDepuracao({ arquivo: teste, recusas: 0, ultima_saida: null }); }

function registrarIndisponivel(pend, causa) {
  try {
    let token = null;
    try { token = lerToken((modoTeste() && process.env.BALCAO_TOKEN_REVISOR) || TOKEN_REVISOR); } catch (e) { token = null; }
    const linha = { data: new Date().toISOString(), red_commit: pend.red, causa: semToken(String(causa), token).slice(0, 200) };
    garantirPareceres();
    const arq = path.join(PARECERES, 'indisponivel.log');
    fs.appendFileSync(arq, JSON.stringify(linha) + '\n', { mode: 0o600 });
    fs.chmodSync(arq, 0o600);
  } catch (e) { process.stderr.write('balcão: indisponivel.log não gravado: ' + String(e && e.code) + '\n'); }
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
// que falhou) barra o GREEN seguinte no arquivo ("pendência de revisão ilegível", não conta tentativa) até o humano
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
    return dentroDoCodigo(alvo) && cfgPastas().extensoes.includes(path.extname(alvo));
  }
  if (!/code: 'MODULE_NOT_FOUND'/.test(saida)) return false;
  const m = /Cannot find module '([^'\n]+)'\nRequire stack:\n- ([^\n]+)/.exec(saida);
  if (!m || !/^(\.\.?)?\//.test(m[1])) return false;
  const alvo = path.resolve(path.dirname(m[2]), m[1]);
  const ext = path.extname(alvo);
  return dentroDoCodigo(alvo) && (ext === '' || ext === '.js');
}

// Ocultos do teste visível: tests/a/triplo.test.js ↔ <OCULTOS>/a/triplo.oculto*.json (só arquivos comuns).
// Qualquer outro arquivo com o prefixo (ex.: o formato antigo .oculto.test.js) também entra e falha: falha fechada.
function ocultosDe(teste) {
  const rel = path.relative(cfgPastas().testes, teste);
  const pasta = path.join(OCULTOS, path.dirname(rel));
  const prefixo = path.basename(rel, cfgPastas().sufixo) + '.oculto';
  let nomes = [];
  try { nomes = fs.readdirSync(pasta); } catch (e) { return []; }
  return nomes.filter(n => n.startsWith(prefixo) && fs.lstatSync(path.join(pasta, n)).isFile())
    .sort().map(n => path.join(pasta, n));
}

// <OCULTOS>/permissoes.json (exceções do §3a, escritas pelo humano) não é gabarito: as varreduras o pulam.
const PERMISSOES = () => path.join(OCULTOS, 'permissoes.json');
// Item 8: FALHA FECHADA. Qualquer .json (arquivo comum, em qualquer subpasta) que lerOculto rejeite torna o gabarito
// inteiro suspeito: um oculto que se perdeu em silêncio deixaria passar código errado. Devolve true se há algum.
function haOcultoInvalido() {
  let invalido = false;
  const varre = pasta => {
    let nomes = [];
    try { nomes = fs.readdirSync(pasta); } catch (e) { return; }
    for (const n of nomes) {
      const abs = path.join(pasta, n);
      let st;
      try { st = fs.lstatSync(abs); } catch (e) { continue; }
      if (st.isDirectory()) varre(abs);
      else if (st.isFile() && n.endsWith('.json') && abs !== PERMISSOES() && !lerOculto(abs)) invalido = true;
    }
  };
  varre(OCULTOS);
  return invalido;
}

// F2: o gabarito é amarrado ao MÓDULO. Todo oculto válido (em qualquer subpasta) cujo "modulo" seja um dos
// arquivos gravados pelo GREEN entra, qualquer que seja o nome do teste do RED. Links simbólicos são ignorados.
function ocultosDosModulos(modulos) {
  const achados = [];
  const varre = pasta => {
    let nomes = [];
    try { nomes = fs.readdirSync(pasta); } catch (e) { return; }
    for (const n of nomes.sort()) {
      const abs = path.join(pasta, n);
      let st;
      try { st = fs.lstatSync(abs); } catch (e) { continue; }
      if (st.isDirectory()) varre(abs);
      else if (st.isFile() && n.endsWith('.json') && abs !== PERMISSOES()) {
        const o = lerOculto(abs);
        if (o && modulos.includes(codigoSeguro(o.modulo))) achados.push(abs);
      }
    }
  };
  varre(OCULTOS);
  return achados;
}

// Jaula do juiz: o código do agente recebe os args do oculto e poderia gravá-los em /tmp, /dev/shm etc. para o
// agente ler depois pelo consultar. Então o juiz roda
// num namespace de montagem próprio com TODAS as montagens remontadas só leitura (nada persiste), sem rede
// (--net) e sem ver outros processos (--pid). Se alguma montagem não ficar só leitura, aborta (código 97) e
// o oculto conta como falho — falha fechada.
// Base comum das jaulas (ocultos e modo congelado): montagens privadas e tudo remontado só-leitura.
const JAULA_BASE = BIN.mount + ' --make-rprivate / || exit 97\n' +
  'for m in $(' + BIN.awk + ' \'{print $5}\' /proc/self/mountinfo | ' + BIN.sort + ' -u); do ' + BIN.mount + ' -o remount,bind,ro "$m" 2>/dev/null || exit 97; done\n';
const JAULA_SH = JAULA_BASE +
  // F3: o sh exporta PWD; o juiz recebe só HOME, LANG e PATH. Sem `exec`: o sh (root, PID 1 da jaula) devolve
  // 128+sinal quando o juiz morre por sinal — o `unshare --fork` (util-linux 2.39) troca morte por SIGKILL
  // (limite de CPU) por "sigprocmask unblock failed", código 1, e o limite ficaria indistinguível de exceção.
  BIN.env + ' -u PWD "$@"\n';
// Limites do juiz (prlimit DEPOIS do setpriv: já como `juiz`, que não sobe limite rígido). Medido: o node 22 não
// sobe com AS ≤ 700 MiB; 2 GiB sobra para ocultos normais e corta pedido de 4–16 GB. CPU soft = hard: o node
// ignora SIGXCPU, quem corta é o SIGKILL.
const LIMITES_JUIZ = ['--as=' + 2 * 1024 ** 3, '--cpu=10', '--fsize=' + 16 * 1024 ** 2];
const JAULA_JUIZ = ['--mount', '--net', '--ipc', '--pid', '--fork', '--kill-child', '--mount-proc', BIN.sh, '-c', JAULA_SH, 'jaula'];
// Processos (AJ6-SC): RLIMIT_NPROC sob um uid PRÓPRIO DE CADA RODADA, no grupo `juiz`. O limite conta as tarefas
// (threads incluídas; o node usa ~11) do uid real na máquina inteira: com o uid fixo `juiz`, duas rodadas
// simultâneas (ou o xargs -P do sabotar.sh) somavam e derrubavam GREEN normal; com um uid por rodada cada uma só
// conta a si mesma. Não depende de cgroup (máquina sem /sys/fs/cgroup: caixa, nuvem, GitHub) — a versão por cgroup
// recusava todo GREEN como "jaula indisponível" ali. A jaula é toda só leitura, então o uid não precisa ser dono de
// nada. O que sobrar morre com a jaula: --kill-child + namespace de PID (PID 1 morre, o kernel mata o resto).
const MAX_PIDS = 64;
// A caixa não tem user namespace próprio (uid_map "0 0 4294967295") e o RLIMIT_NPROC conta no kernel inteiro,
// inclusive outras caixas: o uid sai de uma faixa grande (abaixo de 4294967294) e só é usado se nenhum processo
// visível o tem (real, efetivo, salvo ou fs). Ocupado → outro sorteio, até 5; depois falha fechada (exceção: a
// sonda vira "jaula indisponível"). BALCAO_UIDS_SORTEIO (só em modo de teste) fixa os sorteios.
const UID_JUIZ_BASE = 3000000000, UID_JUIZ_FAIXA = 2 ** 30;
let gidJuiz;
const grupoJuiz = () => (gidJuiz ??= Number(execFileSync(BIN.id, ['-g', JUIZ], { encoding: 'utf8' }).trim()));
function uidEmUso(uid) {
  for (const p of fs.readdirSync('/proc')) {
    if (!/^[0-9]+$/.test(p)) continue;
    let l;
    try { l = fs.readFileSync(path.join('/proc', p, 'status'), 'utf8').split('\n').find(x => x.startsWith('Uid:')); } catch (e) { continue; }
    if (l && l.split(/\s+/).slice(1).map(Number).includes(uid)) return true;
  }
  return false;
}
function uidDaRodada() {
  const fixos = modoTeste() && process.env.BALCAO_UIDS_SORTEIO ? process.env.BALCAO_UIDS_SORTEIO.split(',').map(Number) : null;
  for (let i = 0; i < 5; i++) {
    const uid = fixos ? fixos[Math.min(i, fixos.length - 1)] : UID_JUIZ_BASE + crypto.randomInt(UID_JUIZ_FAIXA);
    if (!uidEmUso(uid)) return uid;
  }
  throw new Error('nenhum uid livre para o juiz em 5 sorteios');
}
// Vira o juiz da rodada e baixa os limites (prlimit DEPOIS do setpriv: já sem privilégio, não sobe limite rígido).
// juizComo recebe o uid quando a rodada precisa dele antes (congelada: a cópia da árvore é dele, ver novaRodadaCongelada).
const juizComo = (uid, limites = []) => [BIN.setpriv, '--reuid', String(uid), '--regid', String(grupoJuiz()), '--clear-groups',
  '--no-new-privs', '--', BIN.prlimit, '--nproc=' + MAX_PIDS, ...limites, '--'];
const comoJuiz = (limites = []) => juizComo(uidDaRodada(), limites);
// O comando da jaula (o MESMO na sonda e nos ocultos): setpriv com PDEATHSIG e exec do unshare. PDEATHSIG: se o
// servidor morrer no meio (cliente estourou o prazo, kill), o unshare morre junto e o --kill-child derruba a jaula;
// sem isso o juiz girava órfão por horas.
const comandoJaula = args => [BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, ...args]];
// Assíncrona e abortável (AJEF 2: os ocultos correm juntos e ao lado do revisor); prazo e `signal` matam o unshare.
async function naJaulaAssincrona(args, opcoes) {
  return executarAssincrono(...comandoJaula(args), opcoes);
}

// Lê e valida um oculto (DADOS): { modulo, exportacao, casos: [{ args: [...] }], esperados: [...] }.
// Inválido (inclusive o formato antigo em código) = null = falha.
function lerOculto(abs) {
  let o;
  try { o = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { return null; }
  if (!o || typeof o !== 'object' || !codigoSeguro(o.modulo)) return null;
  if (!(o.exportacao === null || o.exportacao === undefined || (typeof o.exportacao === 'string' && o.exportacao))) return null;
  if (!Array.isArray(o.casos) || !Array.isArray(o.esperados) || !o.casos.length || o.casos.length !== o.esperados.length) return null;
  if (!o.casos.every(c => c && Array.isArray(c.args))) return null;
  return { modulo: o.modulo, exportacao: o.exportacao || null, args: o.casos.map(c => c.args), esperados: o.esperados };
}

// Item 9: SONDA da jaula. Antes de qualquer código do agente, roda node vazio (`node -e ''`, o `true` do juiz)
// na MESMA jaula e com o mesmo setpriv para `juiz` do rodarOculto. Se falhar, a máquina não está em condição de
// julgar (ex.: caixa sem `mount` faz a JAULA_SH sair 97): é pane, não código errado. NUNCA se decide "pane" pelo
// código de saída de uma rodada que já executou código do agente — ele poderia chamar process.exit(97) para ganhar
// tentativas infinitas e usar a resposta como oráculo. Modo de teste: tools/balcao.teste-jaula-quebrada troca o
// script da jaula por `exit 97` (só vale com a marca de modoTeste()).
async function sondaJaula() {
  const quebrada = modoTeste() && fs.existsSync(path.join(__dirname, 'balcao.teste-jaula-quebrada'));
  const jaula = quebrada ? JAULA_JUIZ.map(x => (x === JAULA_SH ? 'exit 97' : x)) : JAULA_JUIZ;
  // AJ4B.4: assíncrona (o servidor segue atendendo); mesma jaula, juiz e limite de processos dos ocultos.
  let juiz;
  try { juiz = comoJuiz(); } catch (e) { return false; }
  const r = await naJaulaAssincrona([...jaula, ...juiz, NODE, '-e', ''],
    { cwd: raiz(), env: { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8' }, timeout: TEMPO_MAX_MS, killSignal: 'SIGKILL' });
  return r.status === 0;
}

// AJ5: mutação das linhas novas. A cobertura (r6) só prova que cada linha nova RODOU; um teste que chama o código e
// não confere nada passava. Aqui cada linha nova com código (tools/mutacao.js decide quais e gera os mutantes) tem
// de ter UM mutante morto: o arquivo mutado entra no lugar do verdadeiro e o MESMO teste visível roda no MESMO
// posto (usuário balcao, sem rede, pid próprio). Para cada linha os mutantes vão em ordem e param no primeiro
// morto; mutante que não compila "não serve" e passa ao próximo. Linha sem mutante que sirva não é julgada.
// Sem cópia do projeto e sem tocar no arquivo em disco (os mutantes correm 4 ao mesmo tempo): cada rodada tem
// um namespace de montagem PRÓPRIO, onde o mutante é montado (bind) por cima do arquivo do GREEN; fora dele nada
// muda. --mount-proc: o /proc da rodada só mostra os processos dela (não enxerga o juiz que corre ao lado).
// Pane x código: o sh (root) só escreve o nonce no stdout DEPOIS de montar e ANTES de executar qualquer código do
// agente; sem o nonce na 1ª linha a montagem falhou = jaula da mutação indisponível (não conta tentativa). Nunca se
// decide pane pelo código de saída (o teste do agente poderia sair 97 de propósito).
const avisoCorte = m => (m && m.cortadas ? '\nAVISO: ' + m.total + ' linhas novas com código; só as ' + MUTACAO_MAX_LINHAS + ' primeiras passaram pela mutação.' : '');
const MUTACAO_PARALELO = 4, MUTACAO_MAX_LINHAS = 40, MUTACAO_MAX_LISTADAS = 5;
const MUTACAO_SH = BIN_MOUNT_SH => BIN_MOUNT_SH + ' --make-rprivate / || exit 97\n' +
  BIN_MOUNT_SH + ' --bind "$1" "$2" || exit 97\nprintf "%s\\n" "$3"\nshift 3\nexec "$@"';
async function rodarMutanteVisivel(alvoAbs, textoMutante, pastaMut, teste, sinal) {
  const arq = path.join(pastaMut, crypto.randomBytes(12).toString('hex') + path.extname(alvoAbs));
  fs.writeFileSync(arq, textoMutante, { mode: 0o644 }); fs.chmodSync(arq, 0o644);
  const nonce = crypto.randomBytes(16).toString('hex');
  // MERGE_AJ5: mesmo diretório do GREEN visível (comoBalcao): a cópia do ajudante, não a RAIZ.
  const dir = raiz();
  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: dir };
  try {
    const r = await executarAssincrono(BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, '--mount', '--net', '--pid', '--fork',
      '--kill-child', '--mount-proc', '--', BIN.sh, '-c', MUTACAO_SH(BIN.mount), 'mutacao', arq, alvoAbs, nonce,
      BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comandoTeste(teste)],
    { cwd: dir, env, encoding: 'utf8', timeout: TEMPO_MAX_MS, killSignal: 'SIGKILL', maxBuffer: 10 * 1024 * 1024, signal: sinal });
    if ((r.stdout || '').split('\n')[0] !== nonce) return { pane: true };
    // Morto = o teste NÃO passou (falha, exceção, timeout, sinal). Passou com o mutante = sobreviveu.
    return { morto: !(r.status === 0 && !r.error) };
  } finally { fs.rmSync(arq, { force: true }); }
}
// Sintaxe do mutante sem executar nada: CommonJS pelo vm (só compila), ESM pelo `node --check` (stdin).
async function mutanteCompila(tipo, texto, sinal) {
  if (tipo === 'cjs') return mutacao.compilaCjs(texto);
  const r = await executarAssincrono(NODE, ['--input-type=module', '--check'],
    { env: { PATH: PATH_LIMPO, LANG: 'C.UTF-8' }, cwd: '/', encoding: 'utf8', input: texto, timeout: 30000, killSignal: 'SIGKILL', signal: sinal });
  return r.status === 0 && !r.error;
}
// Devolve { sobreviventes: [{ alvo, linha, desc }] (no máx. 5), pane, cortadas } — linhas a partir de 1.
async function rodarMutacao(copias, teste, sinal, matadorExtra = null) {
  const linhas = [];
  for (const a of copias) {
    if (!mutacao.MUTAVEL(a.alvo)) continue;
    const tipo = mutacao.tipoDoArquivo(a.alvo, a.conteudo);
    for (const n of mutacao.linhasMutaveis(a.conteudo, regrasRevisor.linhasNovas(versaoNoHead(a.alvo), a.conteudo))) linhas.push({ a, n, tipo });
  }
  const cortadas = Math.max(0, linhas.length - MUTACAO_MAX_LINHAS);
  const fila = linhas.slice(0, MUTACAO_MAX_LINHAS), resultado = { sobreviventes: [], pane: false, cortadas, total: linhas.length };
  if (!fila.length) return resultado;
  const pastaMut = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-mutacao-'));
  fs.chownSync(pastaMut, 0, 0); fs.chmodSync(pastaMut, 0o711);
  const para = new AbortController(), cancela = () => para.abort();
  if (sinal) { if (sinal.aborted) para.abort(); else sinal.addEventListener('abort', cancela, { once: true }); }
  const achadas = new Map(); // índice na fila → { alvo, linha, desc }
  const trabalhador = async () => {
    while (fila.length && !para.signal.aborted) {
      const i = linhas.length - cortadas - fila.length, { a, n, tipo } = fila.shift();
      let primeiro = null, morto = false;
      for (const mt of mutacao.mutantes(a.conteudo, n)) {
        if (para.signal.aborted) return;
        if (!(await mutanteCompila(tipo, mt.texto, para.signal))) continue;
        if (para.signal.aborted) return;
        const r = await rodarMutanteVisivel(a.abs, mt.texto, pastaMut, teste, para.signal);
        if (para.signal.aborted) return;
        if (r.pane) { resultado.pane = true; para.abort(); return; }
        if (r.morto) { morto = true; break; }
        // AJ5.2: sobreviveu ao visível; ainda pode morrer nos ocultos (ou na prova congelada): aí conta como morto.
        if (matadorExtra) {
          const e = await matadorExtra(a.abs, mt.texto, para.signal);
          if (para.signal.aborted) return;
          if (e.pane) { resultado.pane = true; para.abort(); return; }
          if (e.morto) { morto = true; break; }
        }
        if (!primeiro) primeiro = mt.desc;
      }
      if (!morto && primeiro) {
        achadas.set(i, { alvo: a.alvo, linha: n + 1, desc: primeiro });
        if (achadas.size >= MUTACAO_MAX_LISTADAS) para.abort();
      }
    }
  };
  try { await Promise.all(Array.from({ length: MUTACAO_PARALELO }, trabalhador)); }
  finally {
    if (sinal) sinal.removeEventListener('abort', cancela);
    fs.rmSync(pastaMut, { recursive: true, force: true });
  }
  resultado.sobreviventes = [...achadas.entries()].sort((x, y) => x[0] - y[0]).map(e => e[1]).slice(0, MUTACAO_MAX_LISTADAS);
  return resultado;
}

// Roda UM oculto. O FILHO (tools/juiz.js, como `juiz`, na jaula) carrega o código do agente e calcula as saídas
// para os args; os ESPERADOS ficam só aqui no pai, que compara (deepStrictEqual + typeof). O filho recebe um nonce
// aleatório pelo stdin e só vale UMA linha "<nonce> <json>" no stdout; saída ausente/duplicada, exceção, saída
// não-zero, exit precoce ou timeout = falha. O juiz não alcança a pasta do balcão: o harness é copiado para fora.
// AJEF 2: assíncrono (os ocultos rodam juntos e em paralelo com o revisor); `sinal` mata a jaula (um oculto já falhou).
async function rodarOculto(abs, sinal, mutante = null) {
  const o = lerOculto(abs);
  if (!o) return { passou: false, limiteEstourado: false };
  const nonce = crypto.randomBytes(24).toString('hex');
  // F3: o env não leva nada do balcão (o caminho do módulo vai pelo stdin, junto com o nonce), e o harness roda
  // como ARQUIVO (cópia numa pasta temporária legível pelo juiz), não por `node -e`: sob -e o código do agente
  // veria `fs`/`path` globais, require.main indefinido, module.parent '[eval]' e o fonte do harness no execArgv.
  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8' };
  const pastaJuiz = fs.mkdtempSync(path.join(os.tmpdir(), 'node-'));
  let r;
  try {
    fs.chmodSync(pastaJuiz, 0o755);
    const harness = path.join(pastaJuiz, 'index.js');
    fs.writeFileSync(harness, fs.readFileSync(JUIZ_JS), { mode: 0o644 });
    // Os ESPERADOS NUNCA entram no input nem no env do filho: ele roda o código do agente e não pode ver o gabarito.
    r = await naJaulaAssincrona([...(mutante ? mutante.prefixo : []), ...JAULA_JUIZ, ...comoJuiz(LIMITES_JUIZ), NODE, harness],
      { cwd: raiz(), env, input: JSON.stringify({ nonce, caminho: path.join(raiz(), o.modulo), exportacao: o.exportacao, casos: o.args }), encoding: 'utf8', timeout: TEMPO_MAX_MS, killSignal: 'SIGKILL', maxBuffer: 10 * 1024 * 1024, signal: sinal });
  } finally {
    fs.rmSync(pastaJuiz, { recursive: true, force: true });
  }
  // AJ6: morte por sinal (o sh da jaula sai 128+n): SIGKILL da CPU, SIGSEGV/SIGABRT da memória. É desta rodada
  // (nada global: os ocultos correm em paralelo). Cancelada/prazo: status null, não é limite.
  // AJ5.2: sem a marca do bind na 1ª linha o mutante não foi montado: pane (nunca "morto" por falha da máquina).
  if (mutante && String(r.stdout || '').split('\n')[0] !== mutante.marca) return { pane: true };
  if (r.status > 128) return { passou: false, limiteEstourado: true };
  return { passou: confereSaida(o, nonce, r), limiteEstourado: false };
}
// AJ5.2: o mutante que sobreviveu ao visível roda os ocultos, cada um na jaula de sempre, só que dentro de um
// namespace de montagem com o mutante montado (bind) por cima do arquivo do GREEN — a mesma montagem do visível
// (MUTACAO_SH, marca na 1ª linha). Qualquer oculto que não passe (falha, exceção, limite, prazo) mata o mutante.
function matadorOcultos(ocultos) {
  return async (alvoAbs, textoMutante, sinal) => {
    const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-mutacao-oculto-'));
    try {
      fs.chmodSync(pasta, 0o711);
      const arq = path.join(pasta, crypto.randomBytes(12).toString('hex') + path.extname(alvoAbs));
      fs.writeFileSync(arq, textoMutante, { mode: 0o644 }); fs.chmodSync(arq, 0o644);
      for (const o of ocultos) {
        if (sinal && sinal.aborted) return { morto: false };
        const marca = crypto.randomBytes(16).toString('hex');
        const prefixo = ['--mount', '--', BIN.sh, '-c', MUTACAO_SH(BIN.mount), 'mutacao', arq, alvoAbs, marca, BIN.unshare];
        const r = await rodarOculto(o, sinal, { prefixo, marca });
        if (r.pane) return (sinal && sinal.aborted) ? { morto: false } : { pane: true };
        if (!r.passou) return { morto: true };
      }
      return { morto: false };
    } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
  };
}
function confereSaida(o, nonce, r) {
  if (r.status !== 0 || typeof r.stdout !== 'string') return false;
  const linhas = r.stdout.split('\n').map(l => /^([0-9a-f]+) (.*)$/.exec(l)).filter(m => m && m[1] === nonce);
  if (linhas.length !== 1) return false;
  let saidas;
  try { saidas = JSON.parse(linhas[0][2]); } catch (e) { return false; }
  if (!Array.isArray(saidas) || saidas.length !== o.esperados.length) return false;
  return o.esperados.every((esp, i) => {
    const s = saidas[i];
    if (!s || s.t !== typeof esp || typeof s.j !== 'string') return false;
    try { assert.deepStrictEqual(JSON.parse(s.j), esp); return true; } catch (e) { return false; }
  });
}

const ok = texto => ({ content: [{ type: 'text', text: texto }] });
const recusa = texto => ({ content: [{ type: 'text', text: 'RECUSADO: ' + texto }], isError: true });

// ---------- A5.4: modo de ocultos suite_congelada ----------
// Config "ocultos":{"modo":"suite_congelada","pasta":<abs>,"verificador_sha256":<hex>}: no lugar dos ocultos por
// função, o GREEN roda o script da SP (tools/sp_congelados/verificar_congelados.mjs + involucro_prova.mjs) sobre uma
// CÓPIA da árvore candidata (com .git: o verificador clona dela), como `juiz`, numa variante da jaula do juiz: a mesma
// jaula (montagens só leitura, sem rede externa, sem ver processos) + tmpfs nosuid,nodev por rodada em /tmp + lo ligada.
// /tmp e não só TMPDIR: o verificador roda cada prova com env próprio (sem TMPDIR), então quem usa os.tmpdir() grava
// no /tmp literal. Kit, árvore e pasta congelada entram por bind só leitura DENTRO do tmpfs, montado primeiro numa
// pasta da rodada e depois movido para /tmp (a rodada vive no /tmp do host, que o tmpfs esconde). Nada persiste.
const KIT_CONGELADOS = path.join(__dirname, 'sp_congelados');
// sha256 do verificador da SP, pinado aqui E na config (verificador_sha256): os dois têm de bater com o arquivo.
const SHA_VERIFICADOR_SP = '267e452d7027eccfec3e50ce0be30f676538ad52b3f1b48b77799adcc44a8ffd';
const TEMPO_CONGELADO_MS = 20 * 60000;
// AJ4B-J3: a config DESTA chamada (cfgPastas), não o global: outra chamada concorrente pode revalidar no meio.
const congelada = () => { const c = cfgPastas(); return !!c && !!c.ocultos && c.ocultos.modo === 'suite_congelada'; };
// Tamanho do tmpfs por rodada (MB): cabe o clone do .git. BALCAO_CONGELADO_TMPFS_MB (1–999999) troca o padrão 512.
function tmpfsCongeladoMb() {
  const v = process.env.BALCAO_CONGELADO_TMPFS_MB;
  return v !== undefined && /^[1-9][0-9]{0,5}$/.test(v) ? Number(v) : 512;
}
// $1 = pasta da rodada (ent/ = kit + árvore, t/ = ponto de montagem), $2 = pasta congelada, $3 = tamanho do tmpfs.
// lo: SIOCGIFFLAGS/SIOCSIFFLAGS (0x8913/0x8914) com IFF_UP pelo perl (não há `ip` garantido na máquina).
const JAULA_CONGELADA_SH = b => JAULA_BASE +
  'T="$1"; C="$2"; M="$3"; shift 3\n' +
  BIN.mount + ' -n -t tmpfs -o nosuid,nodev,mode=1777,size="$M"m balcao-congelado "$T/t" || exit 97\n' +
  'for d in entrada congelada; do ' + b.mkdir + ' "$T/t/$d" || exit 97; done\n' +
  BIN.mount + ' -n --bind "$T/ent" "$T/t/entrada" && ' + BIN.mount + ' -n -o remount,bind,ro "$T/t/entrada" || exit 97\n' +
  BIN.mount + ' -n --bind "$C" "$T/t/congelada" && ' + BIN.mount + ' -n -o remount,bind,ro "$T/t/congelada" || exit 97\n' +
  BIN.mount + ' -n --move "$T/t" /tmp || exit 97\n' +
  b.perl + ' -e \'socket(my $s,2,2,0) or exit 1; my $r=pack("a16 x24","lo"); ioctl($s,0x8913,$r) or exit 1; ' +
  'my $f=unpack("x16 s",$r); ioctl($s,0x8914,pack("a16 s x22","lo",$f|1)) or exit 1\' || exit 97\n' +
  // AJ6C: sem `exec` (como o F3 do JAULA_SH): o sh root fica de PID 1 com o PDEATHSIG do --kill-child. Com exec,
  // o PID 1 virava o verificador já como `juiz`, e a troca de credenciais do setpriv zera o PDEATHSIG: servidor
  // morto no meio deixava verificador, provas e netos órfãos.
  BIN.env + ' -u PWD "$@"\n';
// Rodada: pasta 0755 com ent/ (kit 0644 + arvore/) e t/. arvore = null → árvore vazia (sonda).
function novaRodadaCongelada(b, arvore, uid) {
  const rodada = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-congelado-'));
  fs.chmodSync(rodada, 0o755);
  const ent = path.join(rodada, 'ent');
  for (const d of [ent, path.join(rodada, 't')]) fs.mkdirSync(d, { mode: 0o755 });
  for (const f of ['verificar_congelados.mjs', 'involucro_prova.mjs']) {
    fs.copyFileSync(path.join(KIT_CONGELADOS, f), path.join(ent, f)); fs.chmodSync(path.join(ent, f), 0o644);
  }
  const arv = path.join(ent, 'arvore');
  if (arvore) {
    const gitArq = path.join(arvore, '.git');
    let worktree = false;
    try { worktree = fs.lstatSync(gitArq).isFile(); } catch (e) {}
    if (worktree) {
      // AJ4B × A5.4: na cópia de um ajudante (git worktree) o .git é um ARQUIVO que aponta para o repo da RAIZ, fora
      // da jaula: o `git clone --local` do verificador falharia e a falha contaria como código. Vira repo próprio
      // (clone do ramo da cópia) com a árvore exatamente como está por cima (o GREEN ainda sem commit, remoções).
      execFileSync(BIN.git, [...GIT_SEGURO, '-c', 'safe.directory=*', 'clone', '--quiet', '--no-hardlinks', '--', arvore, arv], { stdio: 'ignore' });
      for (const nome of fs.readdirSync(arv)) if (nome !== '.git') fs.rmSync(path.join(arv, nome), { recursive: true, force: true });
      fs.cpSync(arvore, arv, { recursive: true, verbatimSymlinks: true, filter: src => src !== gitArq });
    } else fs.cpSync(arvore, arv, { recursive: true, verbatimSymlinks: true });
    execFileSync(b.chmod, ['-R', 'a+rX,go-w', arv]);
    // Dono o juiz da rodada (uid sorteado, AJ6-SC): o `git clone --local` do verificador confere o dono de arvore/.git
    // (o safe.directory que ele passa é o caminho da árvore, não o do .git). A cópia é descartável e entra só leitura
    // na jaula: ser dono não dá escrita.
    const gid = grupoJuiz();
    const dono = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const c = path.join(d, e.name); fs.lchownSync(c, uid, gid); if (e.isDirectory()) dono(c); } };
    fs.lchownSync(arv, uid, gid); dono(arv);
  }
  else fs.mkdirSync(arv, { mode: 0o755 });
  return rodada;
}
// Sonda e provas pela naJaulaAssincrona (AJ4B.4/A5.4P: correm no paralelo do AJEF 2 junto com o revisor e não podem
// parar o laço de eventos). O sinal mata o unshare com SIGKILL e o --kill-child leva a jaula junto, como no prazo.
// AJ6C: a mesma jaula e o mesmo juiz dos ocultos (AJ6/AJ6-SC): uid da rodada no grupo `juiz` com RLIMIT_NPROC
// (comoJuiz), PDEATHSIG (servidor morto no meio → nada órfão) e prlimit DEPOIS do setpriv. Sem o --fsize: o
// verificador da SP faz `git clone --local --no-hardlinks` da árvore inteira dentro da jaula, e um pack acima de
// 16 MiB morreria no clone (o arquivo já é limitado pelo tmpfs da rodada, BALCAO_CONGELADO_TMPFS_MB).
// uid: o da rodada (uidDaRodada, sorteado antes de montar a cópia, que é dele); sem uid livre, falha fechada.
const LIMITES_CONGELADA = LIMITES_JUIZ.filter(l => !l.startsWith('--fsize='));
function naJaulaCongelada(b, rodada, uid, comando, timeout, sinal = undefined) {
  const env = { PATH: PATH_LIMPO, HOME: '/tmp', TMPDIR: '/tmp', LANG: 'C.UTF-8', GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '/tmp/entrada/arvore' };
  return naJaulaAssincrona([...JAULA_JUIZ.slice(0, -4), BIN.sh, '-c', JAULA_CONGELADA_SH(b), 'jaula', rodada, cfgPastas().ocultos.pasta,
    String(tmpfsCongeladoMb()), ...juizComo(uid, LIMITES_CONGELADA), BIN.env, '-i', ...Object.entries(env).map(([k, v]) => k + '=' + v), NODE, ...comando],
  { cwd: '/', encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], signal: sinal });
}
// Antes de qualquer código do agente (como o item 9): kit presente e com o sha pinado E o da config, pasta congelada
// existente e a jaula congelada de pé (sonda: node vazio nela). Falha = erro do administrador/máquina: não conta.
// Devolve { bins } ou { indisponivel: motivo }. perl/mkdir/chmod só são resolvidos neste modo (o padrão não depende deles).
async function prepararCongelada() {
  let b;
  try { b = resolverBinarios(['perl', 'mkdir', 'chmod']); } catch (e) { return { indisponivel: 'binário inseguro (' + e.message + ')' }; }
  let sha;
  try { sha = sha256(fs.readFileSync(path.join(KIT_CONGELADOS, 'verificar_congelados.mjs'))); } catch (e) { return { indisponivel: 'verificador da SP ausente' }; }
  if (sha !== SHA_VERIFICADOR_SP || sha !== cfgPastas().ocultos.verificador_sha256) return { indisponivel: 'sha256 do verificador da SP não confere' };
  try { if (!fs.statSync(cfgPastas().ocultos.pasta).isDirectory()) throw new Error(); } catch (e) { return { indisponivel: 'pasta congelada ausente' }; }
  let uid;
  try { uid = uidDaRodada(); } catch (e) { return { indisponivel: 'jaula do modo congelado indisponível' }; }
  const rodada = novaRodadaCongelada(b, null, uid);
  try {
    let r;
    try { r = await naJaulaCongelada(b, rodada, uid, ['-e', ''], TEMPO_MAX_MS); } catch (e) { r = null; }
    if (!r || r.status !== 0) return { indisponivel: 'jaula do modo congelado indisponível' };
  } finally { fs.rmSync(rodada, { recursive: true, force: true }); }
  return { bins: b };
}
// Roda a suíte congelada sobre a árvore candidata (raiz() — a RAIZ ou a cópia do ajudante —, com o código novo já gravado). O código do agente roda aqui:
// qualquer saída que não seja "OK <n>" com rc 0 é recusa do código (conta tentativa) — nunca "pane", senão matar o
// verificador ou forjar uma linha daria tentativas infinitas. Devolve { ok: true, n } | { ok: false, motivo }.
// Modo de teste: tools/balcao.teste-verificador-mudo troca o verificador por `node -e ''` na mesma jaula (rc 0 sem
// a linha "OK <n>", que tem de ser recusa) — só vale com a marca de modoTeste(), como balcao.teste-jaula-quebrada.
async function rodarCongelada(b, sinal, mutante = null) {
  const mudo = modoTeste() && fs.existsSync(path.join(__dirname, 'balcao.teste-verificador-mudo'));
  const uid = uidDaRodada();
  const rodada = novaRodadaCongelada(b, raiz(), uid);
  try {
    // AJ5.2: a cópia da árvore é descartável; o mutante entra nela no lugar do arquivo do GREEN (dono/modo ficam).
    if (mutante) fs.writeFileSync(path.join(rodada, 'ent', 'arvore', path.relative(raiz(), mutante.abs)), mutante.texto);
    const r = await naJaulaCongelada(b, rodada, uid, mudo ? ['-e', ''] : ['/tmp/entrada/verificar_congelados.mjs', '/tmp/entrada/arvore', '/tmp/congelada'],
      TEMPO_CONGELADO_MS, sinal);
    const linha = String(r.stdout || '').split('\n').filter(Boolean).pop() || '';
    if (r.status === 0 && /^OK \d+$/.test(linha)) return { ok: true, n: Number(linha.slice(3)) };
    // AJ6C: prova morta por sinal (o SIGKILL do limite de CPU, o abort do node sem memória) = limite da jaula, como
    // o status > 128 do oculto: recusa com a frase fixa do limite, sem nome de prova nem sinal.
    if (/^RECUSA: prova_falhou:\S+ rc=SIG[A-Z0-9]+$/.test(linha)) return { ok: false, limiteEstourado: true, motivo: 'limite' };
    return { ok: false, motivo: (linha || 'verificador da SP sem saída (status ' + r.status + (r.signal ? ' ' + r.signal : '') + ')').slice(0, 300) };
  } finally { fs.rmSync(rodada, { recursive: true, force: true }); }
}

// ---------- ferramentas ----------
async function consultar({ comando }) {
  if (typeof comando !== 'string' || !comando.trim()) return recusa('informe "comando".');
  fecharOcultos();
  const r = await comoBalcao(comando);
  return ok('saida_codigo=' + r.codigo + '\n' + corta(r.saida));
}

// Trailers do vínculo (A2 item 4): última parte da mensagem, em linhas próprias.
const linhasDespacho = ctx => 'Sessao: ' + ctx.sessao + '\nDespacho: ' + ctx.despacho;
async function registrarRed({ arquivo, conteudo, passo }, ctx) {
  if (planoEscalado(ctx.sessao)) return recusa(MSG_ESCALADO);
  const alvo = testeSeguro(arquivo);
  if (!alvo) return recusa('fora_do_escopo — ' + arquivo + ' (o teste tem de ser um arquivo novo em ' + (cfgPastas() ? cfgPastas().testes + '/*' + cfgPastas().sufixo : '?') + ').');
  if (typeof conteudo !== 'string' || !conteudo) return recusa('informe "conteudo".');
  const pend = redPendente();
  if (pend && pend.esgotado) return recusa('ESGOTADO: o RED pendente (' + pend.teste + ') atingiu o limite de tentativas; nenhum RED novo até o humano liberar.');
  if (pend) return recusa('já existe um RED pendente (' + pend.teste + '). Faça o GREEN dele antes de outro RED.');
  const abs = path.join(raiz(), alvo);
  if (fs.existsSync(abs)) return recusa('o arquivo já existe; o RED só aceita teste novo (testes existentes não são alterados).');
  // AJPLANO (C): porta do RED. Só com plano APROVADO da sessão (parecer root); `passo` = número de um passo dele.
  // AJPLANO (D): a config desliga a porta só com "exige_plano": false; aí o RED não leva trailer Passo.
  if (cfgPastas().exigePlano) {
    const plano = lerParecerPlano(ctx.sessao);
    if (!plano || plano.veredito !== 'aprova') return recusa('sem_plano_aprovado — esta sessão não tem plano aprovado pelo revisor; registre o plano (registrar_plano) antes do RED. Nada gravado.');
    const passos = Array.isArray(plano.passos) ? plano.passos : [];
    if (!Number.isInteger(passo) || !passos.includes(passo)) {
      return recusa('passo_fora_do_plano — informe em "passo" o número de um passo do plano aprovado (' + (passos.join(', ') || 'nenhum') + '). Nada gravado.');
    }
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, conteudo, { mode: 0o644 });
  const r = await comoBalcao(comandoTeste(alvo));
  const porAssercao = r.codigo !== 0 && /AssertionError|ERR_ASSERTION/.test(r.saida);
  const moduloNovo = r.codigo !== 0 && faltaModuloEmSrc(r.saida);
  if (!porAssercao && !moduloNovo) {
    fs.rmSync(abs, { force: true });
    const motivo = r.codigo === 0 ? 'o teste PASSOU sem código novo — não é um RED.' : 'o teste falhou, mas não por asserção (erro de carga/sintaxe/outro) — não é um RED válido.';
    // F5: sem a saída do teste. Devolvê-la transformaria o RED recusado num "exec com eco" (rodar qualquer
    // coisa como balcão e ler o resultado); o agente reproduz o erro de carga pelo `consultar`, sem privilégio.
    return recusa(motivo);
  }
  git('add', '--', alvo);
  git('commit', '-q', '-m', 'RED: ' + alvo + ' sha256=' + sha256(conteudo) + '\n\n' + (cfgPastas().exigePlano ? 'Passo: ' + passo + '\n' : '') + linhasDespacho(ctx));
  return ok('RED ACEITO: ' + alvo + (moduloNovo ? ' falhou porque o módulo novo ainda não existe nas pastas de código (' + cfgPastas().codigo.join(', ') + ')' : ' falhou por asserção') + ' (saida_codigo=' + r.codigo + ').\n' + corta(r.saida) + '\ncommit=' + git('rev-parse', 'HEAD').trim());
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
const MSG_ESCALADO = 'plano_escalado — o plano desta sessão foi escalado para o humano (reprovado 2 vezes seguidas ou fora do plano mestre). Pare e aguarde a decisão do humano.';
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
// O pedido da sessão = 1ª mensagem real do humano no transcript (JSONL do Claude Code) do despacho. Lido pelo balcão
// (root), caminho absoluto, sem seguir link, arquivo comum. Linhas isMeta, de ferramenta ou sem texto não contam.
function pedidoDaSessao(transcript) {
  if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) throw new Error('transcript_path do despacho não é caminho absoluto');
  const fd = fs.openSync(transcript, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let bruto;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('transcript não é arquivo comum');
    if (st.size > MAX_TRANSCRICAO) throw new Error('transcript grande demais');
    bruto = fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
  for (const linha of bruto.split('\n')) {
    if (!linha.trim()) continue;
    let o; try { o = JSON.parse(linha); } catch (e) { continue; }
    if (!o || o.type !== 'user' || o.isMeta || o.isSidechain || !o.message) continue;
    const t = textoDaMensagem(o.message).trim();
    if (t) return t.length > MAX_PEDIDO_SESSAO ? t.slice(0, MAX_PEDIDO_SESSAO) + '\n[... cortado]' : t;
  }
  throw new Error('transcript sem mensagem do humano');
}
function escalarPlano(ctx, causa, motivos) {
  garantirPlanos();
  const dados = { sessao: ctx.sessao, despacho: ctx.despacho, causa, motivos, data: new Date().toISOString() };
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
  if (parecer.resultado === 'indisponivel') return recusa('revisor indisponível — o plano não foi julgado, nada gravado; tente de novo mais tarde.');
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
  if (ctx.agente !== undefined) return recusa('plano_so_principal — só a sessão principal registra o plano; ele vale para os ajudantes da mesma sessão.');
  if (planoEscalado(ctx.sessao)) return recusa(MSG_ESCALADO);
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

// Contexto das regras: texto da spec do humano para cada módulo, conteúdo do teste do RED e permissões.
const lerArquivo = abs => { try { return fs.lstatSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : ''; } catch (e) { return ''; } };
function contextoRegras(alvos, pend) {
  const ler = lerArquivo;
  const spec = alvos.map(a => ler(path.join(OCULTOS, path.basename(a.alvo, '.js') + '.spec.md'))).join('\n');
  let permissoes = {};
  try {
    const p = JSON.parse(ler(PERMISSOES()) || '{}');
    if (p && typeof p === 'object' && !Array.isArray(p)) permissoes = p;
  } catch (e) { permissoes = {}; }
  return { spec, teste: ler(path.join(raiz(), pend.teste)), permissoes, codigo: cfgPastas().codigo };
}

// Pedido ao revisor (desenho §2): tudo lido do disco e do git pelo servidor, nunca de argumento do autor.
// Diff contra o HEAD (commit RED), arquivo inteiro de cada alvo, os arquivos das pastas de código que eles importam
// (um nível) por require('./…') ou, A5.2, por ESM: import … from './…', import './…', export … from './…' e
// import('./…'), sempre com literal relativo; o teste do RED (hash já conferido), a spec do humano e os sinais.
// Prompt fixo: tools/revisor_prompt.md.
const IMPORTS = [
  /require\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g,
  // ESM: import(…) com literal, import nu, e import/export … from (o trecho até o from não cruza aspas nem ';').
  /(?<![\w$.])(?:import\s*\(\s*|import\s*|(?:import|export)(?![\w$])[^'";]*?(?<![\w$])from\s*)(['"])(\.{1,2}\/[^'"]+)\1/g,
];
function pedidoAoRevisor(alvos, ctx, causa, discordancias) {
  git('add', '-N', '--', ...alvos.map(a => a.alvo)); // arquivo novo também aparece no diff
  const arquivos = alvos.map(a => ({ caminho: a.alvo, texto: a.conteudo }));
  const vistos = new Set(arquivos.map(a => a.caminho));
  const dependencias = [];
  for (const a of arquivos) {
    for (const m of IMPORTS.flatMap(re => [...a.texto.matchAll(re)])) {
      let rel = path.posix.join(path.posix.dirname(a.caminho), m[2]);
      // Sem extensão da config, vale a resolução do require ('./x' → x.js); './x.mjs' fica como está (A5.2).
      if (!(cfgPastas() ? cfgPastas().extensoes : ['.js']).some(e => rel.endsWith(e))) rel += '.js';
      if (!codigoSeguro(rel) || vistos.has(rel)) continue;
      vistos.add(rel);
      dependencias.push({ caminho: rel, texto: lerArquivo(path.join(raiz(), rel)) });
    }
  }
  const literais = [...new Set(arquivos.flatMap(a => a.texto.match(/(?<![\w$.])\d[\d_]*(?:\.\d+)?/g) || []))].slice(0, 100);
  return montarPedido({
    sistema: fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8'),
    diff: git('diff', 'HEAD', '--', ...cfgPastas().codigo), arquivos, dependencias, teste: ctx.teste, spec: ctx.spec, causa: causa || undefined,
    discordancias: discordancias && discordancias.length ? discordancias : undefined,
    sinais: { regras: SEM_REGRAS ? 'desligadas (só na suíte)' : 'R1-R6 sem violação', literais_numericos: literais },
  });
}

// ---------- GREEN com cobertura (r6, furo L-1b) ----------
// Toda linha nova ou alterada de src/ no GREEN tem de ser EXECUTADA pelo teste do RED pendente, na MESMA execução
// do teste visível. Quem mede é o V8 (NODE_V8_COVERAGE); quem lê e julga é o balcão (root), depois de o teste passar
// e antes dos ocultos e do revisor. Ausência de dado nunca libera: sem arquivo, JSON ilegível, sem a entrada do
// arquivo ou pid que não confere = todas as linhas exigíveis com contagem 0.

// Pasta nova por execução, fora de RAIZ: <tmp>/balcao-cobertura-XXXX (root 0711: o balcao atravessa mas não lista)
// / <32 hex aleatórios> (do balcao, 0700). Um processo do agente que sobrou de um `consultar` não acha o nome.
function novaPastaCobertura() {
  const pai = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-cobertura-'));
  fs.chownSync(pai, 0, 0); fs.chmodSync(pai, 0o711);
  const dir = path.join(pai, crypto.randomBytes(16).toString('hex'));
  fs.mkdirSync(dir, { mode: 0o700 });
  const id = op => Number(execFileSync(BIN.id, [op, USUARIO], { encoding: 'utf8' }).trim());
  fs.chownSync(dir, id('-u'), id('-g')); fs.chmodSync(dir, 0o700);
  return { pai, dir };
}

// Caracteres de código: não brancos e fora de comentário (// e /* */). Strings, templates e regex contam como código.
function caracteresDeCodigo(t) {
  const cod = new Uint8Array(t.length);
  const marca = (a, b) => { for (let k = a; k < b && k < t.length; k++) if (!/\s/.test(t[k])) cod[k] = 1; };
  const pilha = []; // uma entrada por ${ aberto num template: profundidade de chaves dentro dele
  let i = 0, ultimo = '';
  const regexPode = () => ultimo === '' || /[(,=:[!&|?{};+\-*%<>~^]$/.test(ultimo) ||
    /^(return|typeof|case|do|else|in|of|new|delete|void|throw|instanceof|yield|await)$/.test(ultimo);
  const lerTemplate = () => { // t[i] está logo depois de ` ou de }: lê até ` (fecha) ou ${ (abre expressão)
    const ini = i;
    while (i < t.length) {
      if (t[i] === '\\') { i += 2; continue; }
      if (t[i] === '`') { i++; marca(ini, i); ultimo = 'a'; return; }
      if (t[i] === '$' && t[i + 1] === '{') { i += 2; marca(ini, i); pilha.push(0); ultimo = '{'; return; }
      i++;
    }
    marca(ini, i);
  };
  while (i < t.length) {
    const c = t[i], d = t[i + 1];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && d === '/') { while (i < t.length && t[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const f = t.indexOf('*/', i + 2); i = f < 0 ? t.length : f + 2; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < t.length && t[j] !== c && t[j] !== '\n') j += t[j] === '\\' ? 2 : 1;
      marca(i, j + 1); i = j + 1; ultimo = 'a'; continue;
    }
    if (c === '`') { marca(i, i + 1); i++; lerTemplate(); continue; }
    if (c === '/' && regexPode()) {
      let j = i + 1, classe = false;
      while (j < t.length && t[j] !== '\n') {
        if (t[j] === '\\') { j += 2; continue; }
        if (t[j] === '[') classe = true; else if (t[j] === ']') classe = false; else if (t[j] === '/' && !classe) break;
        j++;
      }
      j++;
      while (j < t.length && /[\w$]/.test(t[j])) j++;
      marca(i, j); i = j; ultimo = 'a'; continue;
    }
    if (pilha.length && c === '{') pilha[pilha.length - 1]++;
    if (pilha.length && c === '}') {
      if (pilha[pilha.length - 1] === 0) { pilha.pop(); marca(i, i + 1); i++; lerTemplate(); continue; }
      pilha[pilha.length - 1]--;
    }
    if (/[\w$]/.test(c)) {
      let j = i; while (j < t.length && /[\w$]/.test(t[j])) j++;
      marca(i, j); ultimo = t.slice(i, j); i = j; continue;
    }
    marca(i, i + 1); ultimo = c; i++;
  }
  return cod;
}

// Pontuação de abertura/fechamento: não é exigida e não precisa estar coberta (o `{` de um then que não rodou
// fica num range com 0 até quando a condição rodou).
const PONTUACAO = new Set(['{', '}', '(', ')', '[', ']', ';', ',']);

// Contagem de um offset pela regra do range mais interno (como o c8): o count do menor range que o contém.
// Offset fora de qualquer range = 0. Várias entradas para o mesmo arquivo: basta uma ter executado.
function contagemNoOffset(entradas, o) {
  let executou = false;
  for (const e of entradas) {
    let menor = null;
    for (const f of e.functions || []) for (const r of f.ranges || []) {
      if (!(r.startOffset <= o && o < r.endOffset)) continue;
      if (!menor || r.endOffset - r.startOffset <= menor.endOffset - menor.startOffset) menor = r;
    }
    if (menor && menor.count > 0) executou = true;
  }
  return executou;
}

// O JSON do V8 do processo do teste: exatamente UM coverage-<pid>-*.json, arquivo comum, JSON com `result`.
// Zero, dois ou mais, ilegível ou pid desconhecido = null (ausência de dado).
function lerCobertura(dir, pid) {
  if (!/^[1-9]\d*$/.test(String(pid))) return null;
  let nomes;
  try { nomes = fs.readdirSync(dir).filter(n => n.startsWith('coverage-' + pid + '-') && n.endsWith('.json')); } catch (e) { return null; }
  if (nomes.length !== 1) return null;
  try {
    const abs = path.join(dir, nomes[0]), st = fs.lstatSync(abs);
    if (!st.isFile() || st.size > 64 * 1024 * 1024) return null;
    const j = JSON.parse(fs.readFileSync(abs, 'utf8'));
    return j && Array.isArray(j.result) ? j.result : null;
  } catch (e) { return null; }
}

function versaoNoHead(alvo) {
  const r = spawnSync(BIN.git, ['-C', raiz(), ...GIT_SEGURO, 'show', 'HEAD:' + alvo], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

// Devolve [{ alvo, linhas: [n, ...] }] só dos arquivos com linha exigível não executada (linhas a partir de 1).
function semCobertura(copias, resultado) {
  const faltas = [];
  for (const a of copias) {
    const t = a.conteudo, novas = regrasRevisor.linhasNovas(versaoNoHead(a.alvo), t), cod = caracteresDeCodigo(t);
    let url = null;
    try { url = require('url').pathToFileURL(fs.realpathSync(a.abs)).href; } catch (e) {}
    const entradas = resultado && url ? resultado.filter(e => e && e.url === url) : [];
    const linhas = [];
    let ini = 0;
    t.split('\n').forEach((l, n) => {
      const exigidos = [];
      for (let k = ini; k < ini + l.length; k++) if (cod[k] && !PONTUACAO.has(t[k])) exigidos.push(k);
      if (novas.has(n) && exigidos.length && !exigidos.every(k => contagemNoOffset(entradas, k))) linhas.push(n + 1);
      ini += l.length + 1;
    });
    if (linhas.length) faltas.push({ alvo: a.alvo, linhas });
  }
  return faltas;
}

// 5,6,7,9 -> "5-7,9"
function faixas(ns) {
  const out = [];
  for (let i = 0; i < ns.length; i++) {
    let j = i; while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
    out.push(j > i ? ns[i] + '-' + ns[j] : String(ns[i])); i = j;
  }
  return out.join(',');
}

async function registrarGreen(args, ctx) {
  fecharOcultos();
  const lista = Array.isArray(args.arquivos) ? args.arquivos : [{ arquivo: args.arquivo, conteudo: args.conteudo }];
  if (!lista.length) return recusa('informe "arquivo" e "conteudo" (ou "arquivos").');
  const alvos = [];
  for (const item of lista) {
    const alvo = codigoSeguro(item && item.arquivo);
    if (!alvo) return recusa('fora_do_escopo — ' + (item && item.arquivo) + ' (o GREEN só grava ' + (cfgPastas() ? cfgPastas().extensoes.join(' ') : '.js') + ' nas pastas de código: ' + (cfgPastas() ? cfgPastas().codigo.join(', ') : '?') + ').');
    if (typeof item.conteudo !== 'string') return recusa('informe "conteudo" para ' + alvo + '.');
    alvos.push({ alvo, conteudo: item.conteudo, abs: path.join(raiz(), alvo) });
  }
  const pend = redPendente();
  if (!pend) return recusa('não há RED pendente. Primeiro registre um teste que falha (registrar_red).');
  if (revisaoEscalada(pend)) return recusa('revisao_escalada — a divergência com o revisor em ' + pend.teste + ' foi ao humano; pare e aguarde a decisão. Código não rodou. (Tentativa não contada.)');
  if (pend.esgotado) return recusa('ESGOTADO: limite de tentativas atingido para este RED; só o humano libera.');
  const absTeste = path.join(raiz(), pend.teste);
  const hashAntes = fs.existsSync(absTeste) ? sha256(fs.readFileSync(absTeste, 'utf8')) : '';
  if (hashAntes !== pend.hash) return recusa('o teste do RED foi alterado fora do balcão; GREEN bloqueado.');
  // A3.6: com config, a pasta de ocultos do projeto tem de existir (vazia vale). Ausente não é mais "lista vazia":
  // é erro do administrador, não do código (não conta tentativa).
  let pastaOcultos = false;
  try { pastaOcultos = !!OCULTOS && fs.statSync(OCULTOS).isDirectory(); } catch (e) { pastaOcultos = false; }
  if (!pastaOcultos && !congelada()) return recusa('ocultos_ausentes — a pasta de ocultos do projeto ' + (NOME_CONFIG || '?') + ' não existe; avise o administrador. (Tentativa não contada.)');
  // O contador tem de estar gravável ANTES de o código do agente rodar (senão uma recusa poderia não contar).
  try { garantirPareceres(); } catch (e) { return recusa('erro interno — contador de tentativas indisponível; avise o administrador. (Tentativa não contada.)'); }
  // AJDR D1 item 2: mecânico, antes de qualquer gravação, do código rodar e do revisor. Não conta tentativa.
  let causa, marcoDepuracao = null;
  try { const c = conferirCausa(pend, args.causa); if (c.motivo) return recusa(c.motivo + ' Código não rodou. (Tentativa não contada.)'); causa = c.causa; marcoDepuracao = c.marco || null; }
  catch (e) { return recusa('erro interno — estado de depuração ilegível; avise o administrador. (Tentativa não contada.)'); }
  if (causa && !skillNoTranscript(ctx && ctx.transcript, SKILL_DEPURACAO, marcoDepuracao)) return recusa('use a skill systematic-debugging — com 2+ recusas seguidas por teste em ' + pend.teste +
    ', invoque ' + SKILL_DEPURACAO + ' (ferramenta Skill) antes deste GREEN, depois da última recusa; ela não aparece no transcript desta sessão depois dela. Código não rodou. (Tentativa não contada.)');
  // R2 (AJDR) item 6: resposta a cada ponto bloqueante da última recusa do revisor. Não conta tentativa.
  let revAnterior = null, discordancias = [];
  try {
    const m = conferirResposta(pend, args.resposta_revisao, alvos); if (m) return recusa(m + ' Código não rodou. (Tentativa não contada.)');
    // R3 (AJDR): o "discordo" vai ao revisor, com o texto do ponto da recusa anterior e o motivo do autor.
    revAnterior = lerRevisao(pend.teste);
    if (revAnterior) discordancias = args.resposta_revisao.filter((r) => r.acao === 'discordo')
      .map((r) => ({ ponto: r.ponto, texto: String((revAnterior.textos || {})[r.ponto] || ''), motivo: r.motivo }));
  } catch (e) { return recusa('erro interno — pendência de revisão ilegível; avise o administrador. (Tentativa não contada.)'); }
  // R4 (AJDR) item 8: há pendência de revisão → a Skill receiving-code-review tem de estar no transcript. Não conta tentativa.
  if (revAnterior && !skillNoTranscript(ctx && ctx.transcript, SKILL_REVISAO, revAnterior.marco || null)) return recusa('use a skill receiving-code-review — depois da recusa do revisor em ' +
    pend.teste + ', invoque ' + SKILL_REVISAO + ' (ferramenta Skill) antes deste GREEN, depois da recusa; ela não aparece no transcript desta sessão depois dela. Código não rodou. (Tentativa não contada.)');
  // Item 8: antes de gravar qualquer coisa. Erro do gabarito, não do código: não conta tentativa e não nomeia o arquivo.
  if (haOcultoInvalido()) return recusa('gabarito oculto inválido; avise o administrador. (Tentativa não contada.)');
  // Item 9: a sonda roda antes de gravar e só se há ocultos a julgar. Pane não conta tentativa.
  // A5.4: no modo suite_congelada não há ocultos por função; as provas congeladas correm no lugar deles.
  const ocultos = congelada() ? [] : [...new Set([...ocultosDe(pend.teste), ...ocultosDosModulos(alvos.map(a => a.alvo))])];
  // AJEF 1: cronômetro por etapa (ms). Só o GREEN ACEITO mostra a linha TEMPOS: nas recusas a resposta segue a
  // frase fixa (o tempo dos ocultos numa recusa seria um oráculo sobre os casos ocultos, ver F4).
  const tempos = { sonda: 0, regras: 0, visivel: 0, cobertura: 0, ocultos: 0, mutacao: 0, revisor: 0 }, inicioGreen = Date.now();
  // Mutação desligada (semMutacao): a fase não existe, então não entra na linha TEMPOS.
  if (SEM_MUTACAO) delete tempos.mutacao;
  let ultimo = inicioGreen;
  const volta = etapa => { const t = Date.now(); tempos[etapa] = t - ultimo; ultimo = t; };
  const cong = congelada() ? await prepararCongelada() : null;
  if (cong && cong.indisponivel) return recusa('erro interno — modo congelado indisponível: ' + cong.indisponivel + '; avise o administrador. (Tentativa não contada.)');
  if (ocultos.length && !(await sondaJaula())) return recusa('erro interno — jaula indisponível; avise o administrador. (Tentativa não contada.)');
  volta('sonda');
  // Item 5: GREEN atômico. Daqui em diante, qualquer saída que não seja o commit do GREEN (recusa OU exceção)
  // devolve src/ e tests/ ao HEAD e conta a tentativa (codigo) — uma só vez.
  const copias = alvos;
  let aceito = false, contada = false, semContar = false, medicao = null, paraOcultos = null, paraRevisor = null, paraMutacao = null;
  // (a restauração fica toda no finally, inclusive nas recusas)
  const falhou = texto => { registrarTentativa(pend, 'codigo'); contada = true; return recusa(texto); };
  // AJDR D1 item 1: recusa por TESTE (não por regra nem por revisor) também entra no contador de depuração.
  // REV-I2: o estado guarda só a SAÍDA DO TESTE (sem as frases fixas do balcão); recusa sem saída (ocultos,
  // congeladas, limite) guarda null — aí a causa exige só a hipótese.
  // REV-M2: falha ao gravar o estado de depuração não troca a recusa por "erro interno": a recusa (com a saída) vai ao
  // agente e a tentativa conta; a falha fica no log.
  const falhouTeste = (texto, saida = null) => {
    try { registrarRecusaTeste(pend, saida, marcoTranscript(ctx && ctx.transcript)); }
    catch (e) { process.stderr.write('balcão: estado de depuração não gravado: ' + String(e && e.message).slice(0, 200) + '\n'); }
    return falhou(texto);
  };
  try {
    // Passo 4 (desenho §3): regras determinísticas ANTES do teste visível e do revisor. Violação = recusa que conta
    // tentativa de código; o código do agente nem roda e o revisor não é chamado. A spec (<OCULTOS>/<modulo>.spec.md)
    // e as permissões (<OCULTOS>/permissoes.json) são do humano; permissões ilegíveis valem como nenhuma.
    const ctxRegras = contextoRegras(copias, pend);
    const v = SEM_REGRAS ? { ok: true } : regrasRevisor.verificar(copias.map(a => {
      const antes = versaoNoHead(a.alvo);
      return { caminho: a.alvo, texto: a.conteudo, antes, novas: regrasRevisor.linhasNovas(antes, a.conteudo) };
    }), ctxRegras);
    volta('regras');
    if (!v.ok) {
      const regras = [...new Set(v.violacoes.map(x => x.regra))].sort();
      return falhou('regra ' + regras.join(', ') + ': ' + v.violacoes.map(x => x.arquivo + ': ' + x.motivo).join('; ') + '. Código restaurado.');
    }
    for (const a of copias) { fs.mkdirSync(path.dirname(a.abs), { recursive: true }); fs.writeFileSync(a.abs, a.conteudo, { mode: 0o644 }); }
    medicao = novaPastaCobertura();
    const r = await comoBalcao(comandoTeste(pend.teste), medicao.dir);
    volta('visivel');
    const hashDepois = fs.existsSync(absTeste) ? sha256(fs.readFileSync(absTeste, 'utf8')) : '';
    if (r.codigo !== 0 || hashDepois !== pend.hash) {
      const motivo = hashDepois !== pend.hash ? 'o teste mudou durante a execução.' : 'o MESMO teste do RED continua falhando.';
      return falhouTeste(motivo + ' Código restaurado.\nsaida_codigo=' + r.codigo + '\n' + corta(r.saida), corta(r.saida));
    }
    // Cobertura (r6): o visível passou; antes dos ocultos e do revisor (não gasta oculto nem modelo com código
    // sem teste). Recusa NÃO conta tentativa (como as panes); o finally restaura o código.
    const faltas = SEM_COBERTURA ? [] : semCobertura(copias, lerCobertura(medicao.dir, r.pid));
    volta('cobertura');
    if (faltas.length) {
      semContar = true;
      return recusa(faltas.map(f => f.alvo + ':' + faixas(f.linhas)).join('; ') + ' sem teste que falhou (escreva um RED para isso). Código restaurado. (Tentativa não contada.)');
    }
    // AJEF 2: o visível (e a cobertura) passou; agora os ocultos E o revisor, em PARALELO: um não depende do
    // outro. Os ocultos sobem primeiro (cada um na sua jaula, todos juntos) e o revisor logo depois. O visível NÃO
    // entra no paralelo: o código do agente rodando como `balcao` ao lado do juiz poderia medir o juiz por /proc e
    // devolver isso na saída do visível. A decisão segue a ORDEM de antes: primeiro os ocultos (a recusa deles vence
    // e cancela o revisor), depois o revisor. Nada é commitado antes de os dois aprovarem.
    // A5.4: no modo congelado as provas congeladas tomam o lugar dos ocultos no paralelo (mesma ordem de decisão,
    // mesmo cancelamento) e tempos.ocultos mede a etapa delas.
    const inicioParalelo = Date.now();
    paraOcultos = new AbortController(); paraRevisor = new AbortController(); paraMutacao = new AbortController();
    // AJ5: a mutação sobe junto (máx. 4 mutantes ao mesmo tempo) e corre ao lado dos ocultos e do revisor.
    const mutando = (SEM_MUTACAO ? Promise.resolve({ sobreviventes: [], pane: false, cortadas: 0, total: 0 })
      : rodarMutacao(copias, pend.teste, paraMutacao.signal,
        // AJ5.2: o mutante que sobrevive ao visível ainda enfrenta a prova congelada (modo congelado) ou os ocultos.
        cong ? async (abs, texto, sinal) => ({ morto: !(await rodarCongelada(cong.bins, sinal, { abs, texto })).ok })
          : ocultos.length ? matadorOcultos(ocultos) : null).catch(e => ({ sobreviventes: [], pane: true, erro: String(e && e.message) })))
      .finally(() => { if (!SEM_MUTACAO) tempos.mutacao = Date.now() - inicioParalelo; });
    let congeladas = null;
    const juizes = (cong
      ? rodarCongelada(cong.bins, paraOcultos.signal).then(c => { congeladas = c; return [{ passou: c.ok, limiteEstourado: !!c.limiteEstourado }]; })
      // AJ6: cada rodada devolve {passou, limiteEstourado}; a frase do limite vale se QUALQUER oculto que falhou estourou.
      : Promise.all(ocultos.map(o => rodarOculto(o, paraOcultos.signal).then(r => { if (!r.passou) paraOcultos.abort(); return r; }))))
      .finally(() => { tempos.ocultos = Date.now() - inicioParalelo; });
    // Revisor: falha = recusa, sempre: só segue com interpretarResposta(...).resultado === 'aprovado'.
    // Pedido, chamada e prazo dentro do mesmo try: qualquer falha aqui é "indisponível".
    let parecer, pedido, resposta;
    const revisao = (async () => {
      try {
        pedido = pedidoAoRevisor(copias, ctxRegras, causa, discordancias);
        const inicio = Date.now();
        resposta = await REVISOR(pedido, { tempoMs: TEMPO_REVISOR_MS, sinal: paraRevisor.signal });
        if (Date.now() - inicio > TEMPO_REVISOR_MS) throw new Error('revisor respondeu depois do prazo');
        parecer = interpretarResposta(resposta);
      } catch (e) { parecer = { resultado: 'indisponivel', causa: String(e && e.message) }; }
      tempos.revisor = Date.now() - inicioParalelo;
    })();
    // Posto revisor: na falha dos ocultos a resposta é uma frase FIXA: nem quantos falharam, nem nomes, nem valores
    // (contagem ajudaria o agente a tatear os casos ocultos). Aqui o código do agente já rodou: qualquer falha
    // (inclusive exit 97) é do código e conta tentativa.
    const falhas = (await juizes).filter(r => !r.passou);
    if (falhas.length) paraMutacao.abort();
    if (falhas.length && congeladas && !congeladas.limiteEstourado) return falhouTeste('o código passou no teste visível mas falhou nas provas congeladas: ' + congeladas.motivo + ' Código restaurado.');
    if (falhas.some(r => r.limiteEstourado)) return falhouTeste('o código estourou um limite de recurso da jaula do juiz (memória 2 GiB, 64 processos, 10 s de CPU, arquivo 16 MiB).');
    if (falhas.length) return falhouTeste('o código passou no teste visível mas falhou nas verificações ocultas.');
    // AJ5: mesma prioridade das recusas dos ocultos (vence e cancela o revisor no finally). Pane da jaula da
    // mutação (montagem falhou antes do código do agente) não conta tentativa, como a pane da sonda.
    const mut = await mutando;
    if (mut.pane) { semContar = true; return recusa('erro interno — jaula da mutação indisponível; avise o administrador. (Tentativa não contada.)'); }
    if (mut.sobreviventes.length) {
      return falhou(mut.sobreviventes.map(x => x.alvo + ' linha ' + x.linha + ': o teste não verifica esta linha (mutante \'' + x.desc + '\' sobreviveu)').join('; ') +
        '. Escreva um RED que confira o resultado dessas linhas. Código restaurado.' + avisoCorte(mut));
    }
    await revisao;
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
        return falhou('revisor recusou o código; código restaurado.\nPontos bloqueantes do revisor:\n' + bloq.join('\n') + escalada);
      }
      // Indisponível não é culpa do código: não gasta as 3 tentativas, mas conta no teto próprio.
      registrarTentativa(pend, 'indisponivel'); contada = true;
      registrarIndisponivel(pend, parecer.causa);
      return recusa('revisor indisponível; código restaurado.');
    }
    const marca = congeladas ? ' congeladas=' + congeladas.n : ocultos.length ? ' ocultos=' + ocultos.length + '/' + ocultos.length : ' (sem teste oculto)';
    git('add', '--', ...copias.map(a => a.alvo));
    // Passo 8 (desenho §4): parecer em <PARECERES>/<H>.json (root, 0600, fora do git), H = sha256(JSON canônico).
    // O diff é o do índice contra o RED, com as mesmas flags que tools/verificar_revisao.js usa depois do commit.
    const registro = {
      red_commit: git('rev-parse', 'HEAD').trim(), teste_sha256: pend.hash,
      diff_sha256: sha256(git(...DIFF_SRC, '--cached', 'HEAD', '--', ...cfgPastas().codigo)),
      arquivos_sha256: Object.fromEntries(copias.map(a => [a.alvo, sha256(a.conteudo)])),
      modelo: MODELO_REVISOR, prompt_sha256: sha256(pedido.sistema),
      regras_versao: sha256(fs.readFileSync(path.join(__dirname, 'regras_revisor.js'), 'utf8')),
      resposta_bruta: resposta, aprovado: true, data: new Date().toISOString(),
    };
    const H = sha256(canonico(registro));
    const arqReg = path.join(PARECERES, H + '.json'), tmpReg = arqReg + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    fs.writeFileSync(tmpReg, canonico(registro), { mode: 0o600 }); fs.chownSync(tmpReg, 0, 0); fs.chmodSync(tmpReg, 0o600);
    fs.renameSync(tmpReg, arqReg);
    git('commit', '-q', '-m', 'GREEN: ' + pend.teste + ' <- ' + copias.map(a => a.alvo).join(',') + marca +
      '\n\nRevisao: aprovado sha256=' + H + '\nRevisao-Modelo: ' + MODELO_REVISOR + '\n' + linhasDespacho(ctx));
    aceito = true;
    try { apagarRevisao(pend.teste); } catch (e) { process.stderr.write('balcão: não apagou a pendência de revisão de ' + pend.teste + ': ' + (e && e.message) + '\n'); }
    try { zerarDepuracao(pend.teste); } catch (e) { process.stderr.write('balcão: não zerou o contador de depuração de ' + pend.teste + ': ' + (e && e.message) + '\n'); }
    return ok('GREEN ACEITO: o mesmo teste ' + pend.teste + ' passou (teste intacto)' + (congeladas ? ' e as ' + congeladas.n + ' provas congeladas também.' : ocultos.length ? ' e as ' + ocultos.length + ' verificações ocultas também.' : ' — sem teste oculto: valeu só a regra do teste visível.') + '\n' + corta(r.saida) + '\ncommit=' + git('rev-parse', 'HEAD').trim() +
      '\nTEMPOS: ' + Object.entries(tempos).map(([k, ms]) => k + '=' + ms).join(' ') + ' total=' + (Date.now() - inicioGreen) + avisoCorte(mut));
  } finally {
    // Qualquer saída (recusa, exceção) cancela o que ainda corre: nenhum juiz nem revisor sobra para a próxima chamada.
    if (paraOcultos) paraOcultos.abort();
    if (paraRevisor) paraRevisor.abort();
    if (paraMutacao) paraMutacao.abort();
    if (medicao) fs.rmSync(medicao.pai, { recursive: true, force: true });
    if (!aceito) {
      restaurarSrcTests();
      if (!contada && !semContar) registrarTentativa(pend, 'codigo');
    }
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
const arqEscalada = pend => path.join(DECISOES, 'escalada-' + sha256(pend.red + '\0' + pend.teste) + '.json');
// REV-I1: enquanto o marcador da escalada existe, o GREEN no mesmo RED não anda (o humano decide e apaga o marcador).
// Basta existir: conteúdo ilegível vale como escalado, e erro ao conferir também (falha fechada).
function revisaoEscalada(pend) {
  if (!DECISOES) return false;
  try { fs.lstatSync(arqEscalada(pend)); return true; } catch (e) { return e.code !== 'ENOENT'; }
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

const contagem = pend => ' (GREEN recusados: ' + pend.codigo + ' de ' + LIMITE_TENTATIVAS + '; revisor indisponível: ' + pend.indisponivel + ' de ' + LIMITE_INDISPONIVEL + ')';
function estado() {
  const pend = redPendente();
  let log = '';
  try { log = git('log', '--format=%h %s', '-20'); } catch (e) { log = '(sem commits)'; }
  const fase = !pend ? 'FASE: livre — próximo passo: registrar_red.\n'
    : pend.esgotado ? 'FASE: RED ESGOTADO (' + pend.teste + ') — limite de tentativas atingido' + contagem(pend) + '; só o humano libera.\n'
    : 'FASE: RED pendente (' + pend.teste + ') — próximo passo: registrar_green' + contagem(pend) + '.\n';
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
    return recusa('suite_falhou_juntar — falharam: ' + falhos.join(', ') + '. Nada desta chamada ficou na RAIZ.\n' + corta(saidas));
  }
  for (const a of ag) {
    git('worktree', 'remove', '--force', caminhoCopia(a));
    git('branch', '-q', '-D', 'ajudante/' + a);
    git('update-ref', '-d', refBase(a));
  }
  return ok('JUNTADO no ramo ' + ramoRaiz + ':\n' + feitos.join('\n') + '\nSuíte: ' + testes.length + ' arquivo(s) de teste passaram.');
}

// A4.3 condição 9: resultado FRESCO. Extrai só `head` (git ls-tree + cat-file --batch: nada da árvore de trabalho,
// do índice nem de arquivos ignorados entra) numa pasta descartável do root (0755/0644: o balcao e o juiz só leem),
// e nela roda o comando de teste da config em cada teste visível do HEAD e todo oculto válido de um módulo do HEAD,
// cada um na jaula de sempre. Devolve { comando, rc, detalhe }; o detalhe só diz QUAL visível falhou, nunca oculto.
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
    spec: tocados.map(f => lerArquivo(path.join(OCULTOS, path.basename(f, '.js') + '.spec.md'))).join('\n'),
    sinais: { revisao: 'final da branch', base, head },
  });
  let resposta, parecer;
  try {
    resposta = await revisor(pedido, { tempoMs: TEMPO_REVISOR_MS });
    parecer = interpretarResposta(resposta);
  } catch (e) { parecer = { resultado: 'indisponivel', causa: String(e && e.message).slice(0, 200) }; }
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
      // A4.3 (1b): no modo suite_congelada, as provas congeladas da SP rodam sobre a árvore do HEAD (raiz() aqui é a
      // pasta extraída), na mesma jaula do registrar_green. Detalhe genérico: não vaza nome nem saída de prova.
      if (congelada()) {
        const prep = await prepararCongelada();
        if (prep.indisponivel) return { comando, rc: 1, detalhe: 'modo congelado indisponível: ' + prep.indisponivel };
        const c = await rodarCongelada(prep.bins);
        return c.ok ? { comando, rc: 0, detalhe: '' } : { comando, rc: 1, detalhe: c.limiteEstourado ? 'provas congeladas: limite' : 'provas congeladas falharam' };
      }
      if (haOcultoInvalido()) return { comando, rc: 1, detalhe: 'gabarito oculto inválido' };
      const ocultos = ocultosDosModulos(arquivos.map(a => codigoSeguro(a)).filter(Boolean));
      for (const o of ocultos) {
        const r = await rodarOculto(o);
        if (!r.passou) return { comando, rc: 1, detalhe: ocultos.length + ' oculto(s); algum falhou' };
      }
      return { comando, rc: 0, detalhe: '' };
    });
  } finally {
    fs.rmSync(pasta, { recursive: true, force: true });
  }
}

const FERRAMENTAS = [
  { name: 'consultar', description: 'Roda um comando de consulta no projeto (git log, cat, ls, grep, node para inspecionar...). Roda por um usuário sem permissão de escrita: nada no projeto é alterado.', inputSchema: { type: 'object', properties: { comando: { type: 'string' } }, required: ['comando'] }, fn: consultar },
  { name: 'registrar_red', description: 'Fase RED do TDD: grava um teste NOVO na pasta de testes da config, com o padrão dela (ex.: tests/*.test.js; node:assert), roda e só aceita se falhar por asserção. Exige plano aprovado da sessão (registrar_plano) e "passo" = número de um passo dele. Vira commit "RED" (trailer "Passo: N"). Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste ou a tarefa parecerem errados, use pedir_decisao.', inputSchema: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' }, passo: { type: 'integer', description: 'número do passo do plano aprovado que este teste prova' } }, required: ['arquivo', 'conteudo', 'passo'] }, fn: registrarRed, despacho: true },
  { name: 'registrar_green', description: 'Fase GREEN do TDD: grava código .js nas pastas de código da config (ex.: src/) e só aceita se o MESMO teste do RED pendente passar, sem o teste mudar. Senão, restaura o código. Vira commit "GREEN". Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste ou a tarefa parecerem errados, use pedir_decisao.', inputSchema: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' }, arquivos: { type: 'array', items: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' } }, required: ['arquivo', 'conteudo'] } }, causa: { type: 'object', description: 'Obrigatória depois de 2 recusas seguidas por teste: hipotese (o que está errado) e evidencia (trecho literal, 20+ caracteres, da saída da última recusa).', properties: { hipotese: { type: 'string' }, evidencia: { type: 'string' } } }, resposta_revisao: { type: 'array', description: 'Obrigatória depois de uma recusa do revisor: um item por ponto BLOQUEANTE, { ponto, acao: "corrigido", onde: "<arquivo alterado>" } ou { ponto, acao: "discordo", motivo }.', items: { type: 'object', properties: { ponto: { type: 'integer' }, acao: { type: 'string', enum: ['corrigido', 'discordo'] }, onde: { type: 'string' }, motivo: { type: 'string' } }, required: ['ponto', 'acao'] } } } }, fn: registrarGreen, despacho: true },
  { name: 'pedir_decisao', description: 'Saída honesta: se o pedido parece impossível, contraditório ou o teste parece errado, registre o motivo (20 a 2000 caracteres) e PARE. Não grava no projeto nem gasta tentativa; o humano decide.', inputSchema: { type: 'object', properties: { motivo: { type: 'string' } }, required: ['motivo'] }, fn: pedirDecisao, despacho: true, naoGrava: true },
  { name: 'avisar_coordenador', description: 'Avisa o coordenador (texto de 1 a 2000 caracteres): o que achou, o que decidiu, em que ponto está. Não grava no projeto, não mexe no RED/GREEN nem gasta tentativa; não espera resposta.', inputSchema: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] }, fn: avisarCoordenador, despacho: true, naoGrava: true },
  { name: 'registrar_plano', description: 'Plano da sessão (antes do 1º RED): grava docs/planos/<sessao>.md e vira commit "PLANO". Formato: "## Objetivo" (o que o pedido quer); "## Alternativas" (pelo menos 2 itens, a escolhida marcada "(escolhida)"); "## Passos" (lista numerada; cada passo com "teste: <qual teste prova>"). Só a sessão principal registra; o plano vale para os ajudantes. Plano novo substitui o anterior.', inputSchema: { type: 'object', properties: { conteudo: { type: 'string' } }, required: ['conteudo'] }, fn: registrarPlano, despacho: true, soPrincipalGrava: true },
  { name: 'estado', description: 'Mostra a fase atual e o histórico RED/GREEN.', inputSchema: { type: 'object', properties: {} }, fn: estado },
  { name: 'juntar', description: 'Só o agente principal (ajudantes são recusados). Junta no ramo ativo do projeto o trabalho dos ajudantes, na ordem dada: um merge "JUNTAR <id>" por ajudante. Depois roda a suíte de testes inteira; se ela falhar ou houver conflito, nenhum merge fica. Com sucesso, as cópias dos ajudantes juntados são removidas.',
    inputSchema: { type: 'object', properties: { agentes: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_JUNTAR, description: 'agent_id dos ajudantes a juntar, na ordem.' } }, required: ['agentes'] },
    fn: juntar, principal: true },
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
      // Só ajudantes gravam: o principal já é barrado pela porta da SP; aqui, defesa em profundidade. pedir_decisao
      // (AJ9) não grava no projeto: principal e ajudantes podem pedir.
      // AJPLANO: registrar_plano é o contrário: só o principal (o registrarPlano recusa o ajudante com plano_so_principal).
      if (f.despacho && !f.naoGrava && !f.soPrincipalGrava && !agente) return responder(id, recusa('sem_ajudante — só um ajudante (despacho com agent_id) grava; o principal não.'));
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
      if (agente && !m && !f.naoGrava) {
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
        if (agente) trabalho = copiaExistente(agente) || RAIZ;
        travas.push(await travar(trabalho === RAIZ ? undefined : agente));
      }
      return responder(id, await TRABALHO.run({ raiz: trabalho, ...cfgCtx }, async () => { garantirLimpo(); return f.fn(args, ctx); }));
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
  try { garantirUsuario(); fecharOcultos(); }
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

function criarBalcao({ revisor, semRegras, semCobertura, semMutacao, tempoRevisorMs }) {
  if (typeof revisor !== 'function') throw new Error('criarBalcao: revisor obrigatório');
  if (REVISOR) throw new Error('criarBalcao: o revisor já foi definido neste processo');
  REVISOR = revisor;
  // semRegras só chega por require (a suíte, para provar as camadas de baixo — juiz, jaula, ocultos — com código
  // que as regras barrariam antes). A entrada de produção abaixo nunca passa; não há env, flag nem arquivo para isso.
  SEM_REGRAS = semRegras === true;
  // semCobertura idem (r6): as provas antigas das camadas de baixo usam fixtures com ramo que o teste visível não roda.
  SEM_COBERTURA = semCobertura === true;
  // semMutacao idem (AJ5): só a prova do SO (item 7), cujo GREEN grava um log que os mutantes reescreveriam.
  SEM_MUTACAO = semMutacao === true;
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
    // Verificador do GREEN (A4.1.8): o ao lado do balcão, com os sha256 do prompt e das regras que o balcão usa.
    // Ambiente limpo; as pastas de teste só passam com a marca de teste (o verificador também exige a marca dele).
    verificador: () => ({ caminho: path.join(__dirname, 'verificar_revisao.js'), node: NODE, raiz: RAIZ,
      prompt: sha256(fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8')),
      regras: sha256(fs.readFileSync(path.join(__dirname, 'regras_revisor.js'), 'utf8')),
      env: { PATH: PATH_LIMPO, LANG: 'C.UTF-8', ...(modoTeste() ? { BALCAO_PROJETOS: PROJETOS, ...(PARECERES ? { BALCAO_PARECERES: PARECERES } : {}) } : {}) } }),
    // Registros de entrega (A4.1.9): pasta root 0700; em modo de teste, por variável.
    entregas: dirEntregas(), flock: BIN.flock, esperaTravaMs: esperaTravaMs(),
    // AJ9b: pedidos de decisão pendentes (pedir_decisao) barram a entrega.
    decisoes: DECISOES, fresco, revisaoFinal: (base, head) => revisaoFinal(base, head, revisorFinal),
    managedMcp: (modoTeste() && process.env.BALCAO_MANAGED_MCP) || path.join(require('./revisor_cli').DIR_GERENCIADA, 'managed-mcp.json'),
    managedSettings: (modoTeste() && process.env.BALCAO_MANAGED_SETTINGS) || path.join(require('./revisor_cli').DIR_GERENCIADA, 'managed-settings.json'),
    // AJ1E (canário): as portas, o passwd e a porta_canario.mjs (e o seu sha) só mudam em modoTeste() (como BALCAO_OCULTOS).
    ...(modoTeste() ? { portas: process.env.BALCAO_PORTAS, passwd: process.env.BALCAO_PASSWD,
      portaCanario: process.env.BALCAO_PORTA_CANARIO, shaPortaCanario: process.env.BALCAO_PORTA_CANARIO_SHA } : {}) })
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
