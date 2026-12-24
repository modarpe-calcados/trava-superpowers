#!/usr/bin/env node
// "Balcão" — servidor MCP (stdio) que É o método TDD.
// O agente não tem ferramenta própria de escrita nem terminal; age só por aqui.
// - consultar: qualquer comando, rodado por um usuário SEM PODER de escrita no projeto.
// - registrar_red: grava um teste NOVO em tests/, roda ele mesmo e só aceita se falhar por asserção.
// - registrar_green: grava código em src/, roda o MESMO teste e só aceita se passar sem o teste mudar.
// - registrar_cobertura: acrescenta teste de cobertura (declarado no plano) para comportamento que já existe; só aceita se passar.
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
const { soAcrescenta, PROIBIDOS, nomeProibido, emPastaDeApoio, motivoApoio, motivoArvoreDeApoio } = require('./entregar'); // COBERTURA (19/12); NOME PROIBIDO (23/12)
// ---- USO NORMAL: GitHub livre — conferência pura da ferramenta `github` (unidade em github_livre.test.js).
// Fica DENTRO do balcao.js porque a instalação copia só a lista fechada kit_nuvem/tools_execucao.txt.
// Leitura (GET/HEAD) é livre. Escrita é livre só quando não muda código, não burla a trava,
// não toca nos repositórios da própria trava e não menciona o @codex; o resto é recusado com o caminho certo.
const REPOS_DA_TRAVA = ['ponte-code-chatgpt', 'trava-superpowers']
const LEITURA = new Set(['GET', 'HEAD'])
const ESCRITA = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const LIMITE_RESPOSTA = 40000

const REPO = '^/repos/[^/]+/[^/]+'
const FIM = '(/|$)'
const MUDA_CODIGO = [
  new RegExp(REPO + '/(contents|git/(refs|commits|trees|blobs|tags)|merges|merge-upstream|pulls/[^/]+/update-branch)' + FIM),
  /^\/graphql$/,
  /^\/repositories(\/|$)/
]
const MERGE_PR = new RegExp(REPO + '/pulls/[^/]+/merge' + FIM)
const BURLA_TRAVA = [
  new RegExp(REPO + '$'),
  new RegExp(REPO + '/(branches/.+/protection|rulesets|(actions|dependabot|codespaces)/secrets|environments/[^/]+/secrets' +
    '|hooks|collaborators|keys|dispatches|actions/workflows/[^/]+/dispatches|transfer)' + FIM),
  /^\/user\/(keys|ssh_signing_keys)(\/|$)/,
  /^\/orgs\/[^/]+\/(hooks|rulesets|(actions|dependabot|codespaces)\/secrets)(\/|$)/
]

// USONORMAL2 (decisão da coordenadora): a escrita é uma LISTA DO QUE É PERMITIDO; o resto é recusado. Forjar status
// ou check-run falsificaria o portão de auditoria (audit/codex-pass-head), e deploy/ambiente só passam pelo publicar.
// Cada item: métodos, caminho canônico (minúsculo) e os campos aceitos no corpo (true = qualquer valor).
const N = '/\\d+'
const TEXTOS = { title: true, body: true }
const PERMITIDO = [
  ['issue nova', ['POST'], REPO + '/issues$', { ...TEXTOS, labels: true, assignees: true, assignee: true }],
  ['editar/fechar issue', ['PATCH'], REPO + '/issues' + N + '$', { ...TEXTOS, state: true, state_reason: true, labels: true, assignees: true, assignee: true }],
  ['labels da issue', ['POST', 'PUT'], REPO + '/issues' + N + '/labels$', { labels: true }, true],
  ['tirar label', ['DELETE'], REPO + '/issues' + N + '/labels(/.+)?$', {}],  // nome com "/" (type/bug) vem decodificado
  ['assignees', ['POST', 'DELETE'], REPO + '/issues' + N + '/assignees$', { assignees: true }],
  ['comentário de issue/PR', ['POST'], REPO + '/issues' + N + '/comments$', { body: true }],
  ['editar comentário', ['PATCH'], REPO + '/issues/comments' + N + '$', { body: true }],
  ['reação', ['POST'], REPO + '/(issues' + N + '|issues/comments' + N + '|pulls/comments' + N + ')/reactions$', { content: true }],
  ['título/corpo/draft de PR', ['PATCH'], REPO + '/pulls' + N + '$', { ...TEXTOS, draft: v => typeof v === 'boolean' }],
  ['comentário de linha', ['POST'], REPO + '/pulls' + N + '/comments$',
    { body: true, commit_id: true, path: true, line: true, side: true, start_line: true, start_side: true, subject_type: true, in_reply_to: true, position: true }],
  ['resposta a comentário de linha', ['POST'], REPO + '/pulls' + N + '/comments' + N + '/replies$', { body: true }],
  ['editar comentário de linha', ['PATCH'], REPO + '/pulls/comments' + N + '$', { body: true }],
  ['pedir revisores', ['POST'], REPO + '/pulls' + N + '/requested_reviewers$', { reviewers: true, team_reviewers: true }]
].map(([nome, metodos, re, campos, aceitaLista]) => ({ nome, metodos, re: new RegExp(re), campos, aceitaLista: !!aceitaLista }))
const LISTA_PERMITIDA = 'issues (criar, editar, fechar, labels, assignees), comentários de issue e de PR, reações, ' +
  'título/corpo/draft de PR, comentários de revisão de linha e respostas, pedido de revisores'
// Fechar/reabrir pelo caminho de issue: no GitHub todo PR também é issue; o githubLivre confere antes (GET) se é PR.
const ISSUE_N = new RegExp(REPO + '/issues' + N + '$')

function canonGitHub (caminho) {
  if (typeof caminho !== 'string' || !caminho.startsWith('/')) {
    return { ok: false, motivo: 'caminho precisa ser texto começando por "/" (sem host): ex. /repos/<dono>/<repo>/issues' }
  }
  let c = caminho.split('?')[0].split('#')[0]
  // A consulta (?...#...) não entra no canônico, mas a menção ao @codex também é procurada nela.
  let consulta = caminho.slice(c.length)
  try { consulta = decodeURIComponent(consulta) } catch { /* fica crua */ }
  try { c = decodeURIComponent(c) } catch { return { ok: false, motivo: 'caminho com "%" inválido' } }
  if (/[\u0000-\u001f\u007f\\]/.test(c)) return { ok: false, motivo: 'caminho com "\\" ou caractere de controle' }
  // Chaves e colchetes: o curl os expandiria em outros caminhos (e o curl também vai com --globoff).
  if (/[{}[\]]/.test(c)) return { ok: false, motivo: 'caminho com chaves "{}" ou colchetes "[]" não é aceito' }
  if (c.length > 1 && c.endsWith('/')) c = c.slice(0, -1)
  const partes = c.split('/').slice(1)
  if (partes.some(p => p === '' || p === '.' || p === '..')) {
    return { ok: false, motivo: 'caminho com "//", "." ou ".." não é aceito' }
  }
  return { ok: true, canon: c.toLowerCase(), consulta: consulta.toLowerCase() }
}

function motivoEscritaGitHub (metodo, canon, corpo, consulta = '') {
  const m = typeof metodo === 'string' ? metodo.toUpperCase() : ''
  if (LEITURA.has(m)) return null
  if (!ESCRITA.has(m)) return 'RECUSADO: metodo_invalido — use GET, HEAD, POST, PUT, PATCH ou DELETE.'
  if (MERGE_PR.test(canon)) {
    return 'RECUSADO: muda_codigo — juntar PR não passa pela ferramenta github. Caminho certo: mcp__balcao__juntar_principal (com a autorização do Ewerton).'
  }
  if (MUDA_CODIGO.some(r => r.test(canon))) {
    return 'RECUSADO: muda_codigo — escrita que muda código não passa pela ferramenta github. Caminho certo: mcp__balcao__enviar (envia o ramo) e mcp__balcao__abrir_pr (abre o PR).'
  }
  if (BURLA_TRAVA.some(r => r.test(canon))) {
    return 'RECUSADO: burla_trava — proteção, regras, segredos, hooks, chaves, colaboradores, disparos e o próprio repositório ficam fora do GitHub livre.'
  }
  const p = canon.split('/')
  if (p[1] === 'repos' && REPOS_DA_TRAVA.includes(p[3])) {
    return 'RECUSADO: repo_da_trava — nenhuma escrita nos repositórios da própria trava (' + REPOS_DA_TRAVA.join(', ') + ').'
  }
  let texto
  try { texto = JSON.stringify(corpo === undefined ? null : corpo) } catch { texto = String(corpo) }
  if (/@codex\b/i.test(String(consulta))) texto += ' @codex'
  if (/@codex\b/i.test(texto) || /@codex\b/i.test(canon)) {
    return 'RECUSADO: mencao_codex — o pedido de revisão ao @codex só sai pelo balcão (mcp__balcao__abrir_pr).'
  }
  if (texto.includes('BALCAO-PROVA')) return 'RECUSADO: marca_da_prova — a prova do envio e do merge só o balcão grava (mcp__balcao__enviar, mcp__balcao__juntar_principal).'
  // A consulta iria crua ao GitHub sem passar pela lista (ex.: ?state=closed); nenhuma escrita permitida precisa dela.
  if (String(consulta) !== '') return 'RECUSADO: consulta_em_escrita — escrita não aceita "?..." no caminho; mande os campos no corpo.'
  const item = PERMITIDO.find(x => x.metodos.includes(m) && x.re.test(canon))
  if (!item) return 'RECUSADO: fora_da_lista — ' + m + ' ' + canon + ' não está na lista do que é permitido escrever: ' + LISTA_PERMITIDA + '. Leitura (GET) é livre.'
  if (corpo === undefined || corpo === null || (Array.isArray(corpo) && item.aceitaLista)) return null
  if (Array.isArray(corpo)) return 'RECUSADO: campo_fora_da_lista — ' + item.nome + ': o corpo precisa ser objeto.'
  for (const [k, v] of Object.entries(corpo)) {
    const regra = Object.hasOwn(item.campos, k) ? item.campos[k] : undefined
    if (!regra || (typeof regra === 'function' && !regra(v))) {
      return 'RECUSADO: campo_fora_da_lista — ' + item.nome + ' aceita só ' + (Object.keys(item.campos).join(', ') || 'corpo vazio') +
        (regra ? ' (draft só true/false)' : '') + '; "' + k + '" fica de fora (ex.: base, merge e estado de PR não passam por aqui).'
    }
  }
  return null
}

function respostaGitHub (r) {
  const status = Number(r && r.status) || 0
  let corpo
  if (r && r.json !== undefined) {
    try { corpo = JSON.stringify(r.json, null, 2) } catch { corpo = String(r.json) }
  } else {
    corpo = String((r && r.erro) || '')
  }
  if (corpo.length > LIMITE_RESPOSTA) {
    corpo = corpo.slice(0, LIMITE_RESPOSTA) + `\n[cortado: ${LIMITE_RESPOSTA} de ${corpo.length} caracteres]`
  }
  return { texto: `HTTP ${status}\n${corpo}`, erro: status === 0 || status >= 400 }
}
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
  try {
    const entrada = JSON.parse(fs.readFileSync(0, 'utf8'));
    // DESPACHO LEVE (19/12): entrada inválida é recusada ANTES do pino (o sha256 do binário do claude custa); mesmo motivo.
    r = despacho.validarEntrada(entrada) || despacho.gravarDespacho(entrada, { dir: dirDespachos(), pino: pinoClaude() });
  }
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
// Revisão (C1): o deploy roda com um usuário só dele, que o código do agente (balcao) não pode ler (/proc/<pid>/environ, HOME).
const USUARIO_DEPLOY = 'balcao-deploy';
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
  for (const u of [USUARIO, USUARIO_DEPLOY]) {
    try { execFileSync(BIN.id, ['-u', u], { stdio: 'ignore' }); }
    catch (e) { execFileSync(BIN.useradd, ['-r', '-M', '-d', u === USUARIO_DEPLOY ? '/nonexistent' : '/tmp', '-s', '/usr/sbin/nologin', u], { stdio: 'ignore' }); }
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
let DEPLOY = null; // PUBLICAR: argv do deploy da última config validada (null: projeto sem deploy)
// AJ4B.4: chamadas concorrentes. Cada uma guarda no contexto (TRABALHO) as pastas e o alvo da config que ELA
// validou; outra chamada que valide depois não troca o que esta usa. Fora de uma chamada valem os globais.
const doContexto = (k, global) => { const t = TRABALHO.getStore(); return t && k in t ? t[k] : global; };
const cfgPastas = () => doContexto('pastas', PASTAS);
const cfgAlvo = () => doContexto('alvo', ALVO);
const cfgDeploy = () => doContexto('deploy', DEPLOY);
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
  PASTAS = null; ALVO = null; DEPLOY = null;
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
    PASTAS = pastasDe(cfg); ALVO = cfg.alvo; DEPLOY = cfg.deploy || null;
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
  // Pasta do teste fresco: o gitTemporario já conferiu que não há nela nada além da árvore submetida.
  if (doContexto('fresca', false) || !fs.existsSync(path.join(raiz(), '.git'))) return '';
  const s = git('status', '--porcelain', '--ignored', '--untracked-files=all', '--', ...ARQ_EXECUCAO).trim();
  return s ? [...new Set(s.split('\n').map(l => l.slice(3).split('/')[0]))].join(', ') : '';
}
function exigeExecucaoLimpa() {
  const fora = execucaoForaDoGit();
  if (fora) throw new (require('./entregar').Recusa)('execucao_fora_do_git', fora + ' na raiz fora do git (criado ou mudado à mão) muda como o teste roda. ' +
    'Tire-o e chame de novo. Nada gravado.');
}
// v10 D2: o comando roda numa rede própria e vazia (nada sai da máquina: nem git push, nem API). Só o localhost existe, e nasce
// desligado; quem o liga é o /sys desta rede (0x1 = IFF_UP), sem precisar do `ip`. Sem conseguir ligar, roda sem ele e avisa.
const LIGA_LO = '{ "$1" -t sysfs sysfs /sys && echo 1 > /sys/class/net/lo/flags; } || echo "balcao: sem localhost nesta máquina" >&2; shift; exec "$@"';
async function comoBalcao(comando, mais = {}) {
  exigeExecucaoLimpa();
  // Ambiente limpo: nenhuma variável do processo pai (segredos) passa adiante.
  // safe.directory=RAIZ: o repo é do root e quem roda é o balcao; sem isto o git recusa ("dubious ownership").
  // Só libera a LEITURA: a escrita continua barrada pelas permissões do sistema de arquivos.
  const env = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8', GIT_CONFIG_GLOBAL: arquivoConfigGit(raiz()),
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: raiz(), ...mais };
  // Sem órfãos (AJ6): o unshare morre com o servidor (PDEATHSIG) e, com --kill-child, leva o namespace de pid
  // inteiro — o teste e tudo que ele disparou. SIGKILL no timeout: o unshare --fork ignora SIGTERM.
  // AJ4B.4: assíncrono — o servidor atende outras chamadas enquanto este teste roda.
  const r = await executarAssincrono(BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, '--pid', '--fork', '--kill-child', '--net', '--mount', '--',
    BIN.sh, '-c', LIGA_LO, 'sh', BIN.mount, BIN.runuser, '-u', USUARIO, '--', BIN.bash, '-c', comando],
    { cwd: raiz(), env, encoding: 'utf8', timeout: TEMPO_MAX_MS, killSignal: 'SIGKILL' });
  const saida = (r.stdout || '') + (r.stderr || '');
  return { codigo: r.status === null ? 124 : r.status, saida: r.error ? saida + '\n' + r.error.message : saida };
}

// Caractere de controle no nome (quebra de linha inclusive) forjaria linha no corpo do commit, que a entrega lê por linha.
const RE_CONTROLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
function caminhoSeguro(arquivo, pasta, sufixo) {
  if (typeof arquivo !== 'string' || !arquivo) return null;
  if (RE_CONTROLE.test(arquivo)) return null;
  const normal = path.posix.normalize(arquivo.replace(/\\/g, '/'));
  if (normal.startsWith('/') || normal.split('/').includes('..')) return null;
  if (!normal.startsWith(pasta + '/') || !normal.endsWith(sufixo)) return null;
  return normal;
}
// A3.4: teste só em testes.pasta com o sufixo do padrão; código em qualquer pasta de config.codigo,
// Item 6 (trava simples): qualquer extensão.
const testeSeguro = arquivo => {
  const alvo = cfgPastas() && caminhoSeguro(arquivo, cfgPastas().testes, cfgPastas().sufixo);
  return alvo && !emPastaDeApoio(alvo) ? alvo : null; // foo.apoio/ só guarda apoio, nunca teste
};
const codigoSeguro = arquivo => cfgPastas() && cfgPastas().codigo.map(c => caminhoSeguro(arquivo, c, '')).find(Boolean) || null;
// NOME PROIBIDO (23/12): a pasta de código aceita qualquer extensão, mas não a configuração que o npm, o git, o Claude ou
// o GitHub executam, em qualquer profundidade e caixa. A lista (PROIBIDOS) mora no entregar.js, que confere o mesmo.
const msgNomeProibido = alvo => 'nome_proibido — ' + alvo + ' (o balcão não grava, em nenhuma pasta: ' + PROIBIDOS.join(', ') + '). Nada gravado.';
// Primeiro link simbólico no caminho (relativo à raiz), ou null: gravar por ele cairia fora da pasta conferida.
function linkNoCaminho(alvo) {
  const partes = alvo.split('/');
  for (let i = 1; i <= partes.length; i++) {
    const p = partes.slice(0, i).join('/');
    let st; try { st = fs.lstatSync(path.join(raiz(), p)); } catch (e) { return null; } // não existe: daqui para baixo o balcão cria
    if (st.isSymbolicLink()) return p;
  }
  return null;
}
const msgLink = (alvo, link) => 'link_simbolico — ' + alvo + ' passa por link simbólico (' + link + '). Nada gravado.';
// Caminho que o git ignora: o balcão não grava, porque a limpeza (sem -x, para não apagar o que é do projeto) não veria a sobra. Já versionado não
// conta, pelo nome literal: 'a[b].js' não vale como curinga de um versionado. Só o código 1 do git é "não ignorado"; outro erro sobe e nada é gravado.
function ignoradoPeloGit(alvo) {
  if (git('--literal-pathspecs', 'ls-files', '--', alvo)) return false;
  try { git('check-ignore', '-q', '--no-index', '--', alvo); return true; }
  catch (e) { if (e.status === 1) return false; throw e; }
}
const msgIgnorado = alvo => 'caminho_ignorado — ' + alvo + ' é ignorado pelo git (.gitignore) e não entraria no commit. Nada gravado.';
// Conferência única de todo caminho que RED (principal, "outros" e apoio), cobertura e GREEN gravam: motivo da recusa, ou null.
function erroDoCaminho(alvo) {
  if (nomeProibido(alvo)) return msgNomeProibido(alvo);
  const link = linkNoCaminho(alvo); // antes do git: o check-ignore não olha além de um link
  if (link) return msgLink(alvo, link);
  return ignoradoPeloGit(alvo) ? msgIgnorado(alvo) : null;
}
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
  git('clean', '-fdq', '--', ...pastasGravaveis()); // nunca -x: arquivo ignorado (node_modules, banco local) não é do balcão, que não grava em caminho ignorado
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
// SKILL AJUDANTE (19/12, medido na caixa): no hook, transcript_path é sempre o do PRINCIPAL. As linhas de um ajudante
// ficam em <dir de transcript_path>/<session_id>/subagents/agent-<agent_id>.jsonl ou, ajudante de workflow, em
// subagents/workflows/<wf>/agent-<agent_id>.jsonl (procura nos dois; vale UM acerto só, dois = recusa). Só as checagens
// de Skill (e o marco da recusa) leem esse arquivo: o resto (pedir_decisao, pedido da sessão) segue no transcript do
// principal, onde o humano escreve. agent_id fora do formato = recusa, sem ler nada.
function transcriptDeQuemChama(ctx) {
  const tp = ctx && ctx.transcript;
  if (typeof tp !== 'string' || !path.isAbsolute(tp)) return { erro: 'transcript_path inválido (' + JSON.stringify(tp === undefined ? null : tp) + ')' };
  if (ctx.agente === undefined || ctx.agente === null) return { arquivo: tp, quem: 'principal' };
  if (typeof ctx.agente !== 'string' || !RE_AGENTE.test(ctx.agente)) return { erro: 'agent_id inválido (' + JSON.stringify(ctx.agente) + ')' };
  if (typeof ctx.sessao !== 'string' || !/^[A-Za-z0-9-]{1,128}$/.test(ctx.sessao)) return { erro: 'session_id inválido (' + JSON.stringify(ctx.sessao) + ')' };
  const sub = path.join(path.dirname(tp), ctx.sessao, 'subagents'), nome = 'agent-' + ctx.agente + '.jsonl';
  const achados = [path.join(sub, nome)].filter((f) => fs.existsSync(f));
  let wfs = [];
  try { wfs = fs.readdirSync(path.join(sub, 'workflows')); }
  catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return { erro: 'pasta dos workflows ilegível (' + path.join(sub, 'workflows') + ')' }; }
  for (const w of wfs) { const f = path.join(sub, 'workflows', w, nome); if (fs.existsSync(f)) achados.push(f); }
  const quem = 'ajudante agent_id ' + ctx.agente;
  if (achados.length > 1) return { erro: 'mais de um arquivo do ' + quem + ': ' + achados.join(', ') };
  return { arquivo: achados[0] || path.join(sub, nome), quem };
}
// REV-M1: marco = { arquivo, bytes } do arquivo de QUEM CHAMA no momento da recusa (o do ajudante, se for ajudante). Só
// conta a Skill usada DEPOIS dele (os bytes acrescentados ao MESMO arquivo). Arquivo de outro caminho (outra sessão,
// outro chamador) é lido inteiro: o caminho vem do hook (gravado pela porta como root), nunca do agente. Arquivo que
// encolheu: nada depois do marco (falha fechada).
function marcoTranscript(ctx) {
  const q = transcriptDeQuemChama(ctx);
  if (q.erro) return null;
  try { return { arquivo: q.arquivo, bytes: fs.statSync(q.arquivo).size }; } catch (e) { return null; }
}
// Nome CURTO da Skill (Superpowers como skill gerenciada): a mesma regra das portas (porta/porta_skill_aceita.mjs).
// Sem o módulo, só o nome prefixado vale (o curto é recusado).
let ACEITA_SKILL = null;
// v10 D3: a regra do Stop (tarefa B), do mesmo módulo das portas. Sem ela, lança: a decisão falha fechada.
async function carregarStopLimpo() {
  const m = await import(require('url').pathToFileURL(path.join(__dirname, 'porta', 'porta_skill_aceita.mjs')).href);
  if (typeof m.stopLimpo !== 'function') throw new Error('porta_skill_aceita.mjs sem stopLimpo');
  return m.stopLimpo;
}
async function carregarAceitaSkill() {
  if (ACEITA_SKILL) return ACEITA_SKILL;
  try {
    const m = await import(require('url').pathToFileURL(path.join(__dirname, 'porta', 'porta_skill_aceita.mjs')).href);
    ACEITA_SKILL = { aceitaSkill: m.aceitaSkill, basesDeSkill: m.basesDeSkill, raiz: m.RAIZ_GERENCIADA };
  } catch (e) {
    ACEITA_SKILL = { aceitaSkill: (usado, canonico) => usado === canonico, basesDeSkill: () => new Map(), raiz: null };
  }
  return ACEITA_SKILL;
}
// tool_result com <tool_use_error> no conteúdo não conta, mesmo sem is_error (como nas portas).
const temErroNoTexto = (c) => typeof c === 'string' ? c.includes('<tool_use_error>')
  : Array.isArray(c) ? c.some((x) => x && typeof x.text === 'string' && x.text.includes('<tool_use_error>')) : false;
function skillNoTranscript(transcript, skill, marco, aceita, raizGerenciada) {
  if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return false;
  // TRANSCRIPT GRANDE (19/12): streaming a partir do marco (linhasDoArquivo; encolheu = nada depois do marco).
  let linhas;
  try {
    const desde = marco && marco.arquivo === transcript && Number.isSafeInteger(marco.bytes) && marco.bytes >= 0 ? marco.bytes : 0;
    linhas = linhasDoArquivo(transcript, { desde, paraNoErro: true });
  } catch (e) { return false; }
  const curto = skill.startsWith('superpowers:') ? skill.slice('superpowers:'.length) : null;
  const blocos = (o) => o && o.message && Array.isArray(o.message.content) ? o.message.content : [];
  // 1ª passada: as linhas da Skill (nome prefixado ou curto) e as que citam o id dela (resultado, diretório base).
  const objs = [], candidatos = new Set();
  for (const l of linhas) {
    if (!l.includes('"Skill"') && ![...candidatos].some((id) => l.includes(id))) continue;
    let o; try { o = JSON.parse(l); } catch (e) { continue; }
    if (!o || typeof o !== 'object') continue;
    objs.push(o);
    for (const b of blocos(o)) {
      if (o.type === 'assistant' && b && b.type === 'tool_use' && b.name === 'Skill' && b.input && (b.input.skill === skill || (curto && b.input.skill === curto)) &&
        typeof b.id === 'string' && b.id) candidatos.add(b.id);
    }
  }
  const bases = aceita.basesDeSkill(objs);
  const usos = new Set();
  for (const o of objs) {
    for (const b of blocos(o)) {
      if (!b || typeof b !== 'object') continue;
      if (o.type === 'assistant' && b.type === 'tool_use' && candidatos.has(b.id) &&
        aceita.aceitaSkill(b.input.skill, skill, { raiz: raizGerenciada, bases: bases.get(b.id) })) usos.add(b.id);
      else if (o.type === 'user' && b.type === 'tool_result' && b.is_error !== true && !temErroNoTexto(b.content) && usos.has(b.tool_use_id)) return true;
    }
  }
  return false;
}
// Cuidado 1 (coordenadora, 19/12): o arquivo pode ainda não estar gravado no disco na hora da chamada. Antes de
// recusar, relê (LEITURAS_SKILL vezes, ESPERA_SKILL_MS entre elas: ~1 s no total). Dois arquivos do mesmo ajudante
// ou agent_id inválido = recusa na hora. Devolve { ok, onde } (onde = arquivo lido e quem chama, para a recusa).
// raizGerenciada: só para o teste de unidade; o servidor nunca a passa (vale /etc/claude-code).
const LEITURAS_SKILL = 3, ESPERA_SKILL_MS = 450;
async function skillDeQuemChama(ctx, skill, marco, esperaMs = ESPERA_SKILL_MS, raizGerenciada) {
  const aceita = await carregarAceitaSkill();
  const raizG = raizGerenciada === undefined ? aceita.raiz : raizGerenciada;
  let onde = '';
  for (let i = 0; i < LEITURAS_SKILL; i++) {
    if (i) await new Promise((r) => setTimeout(r, esperaMs));
    const q = transcriptDeQuemChama(ctx);
    if (q.erro) return { ok: false, onde: q.erro };
    onde = 'lido ' + q.arquivo + ' (' + q.quem + ')';
    if (skillNoTranscript(q.arquivo, skill, marco, aceita, raizG)) return { ok: true, onde };
  }
  return { ok: false, onde };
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

// RED CHECAGEM: falha de teste válida = asserção (AssertionError/ERR_ASSERTION) OU o estilo checar/fim (linha que
// começa com "❌ ") sem nenhum sinal de erro de carga (stack "    at ", SyntaxError/ReferenceError/TypeError/RangeError
// no início da linha, ERR_MODULE_NOT_FOUND, "Cannot find module"). O rc ≠ 0 continua exigido por quem chama.
const ERRO_DE_CARGA = /^ +at |^(SyntaxError|ReferenceError|TypeError|RangeError)\b|ERR_MODULE_NOT_FOUND|Cannot find module/m;
function falhaDeTeste(saida) {
  return /AssertionError|ERR_ASSERTION/.test(saida) || (/^❌ /m.test(saida) && !ERRO_DE_CARGA.test(saida));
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
// MUDAR PROVA (18/12): teste JÁ APROVADO = arquivo comum, rastreado como arquivo comum no HEAD. Devolve o conteúdo do
// HEAD, ou null (link, não rastreado, pasta etc.).
function testeAprovado(alvo) {
  try { if (!fs.lstatSync(path.join(raiz(), alvo)).isFile()) return null; } catch (e) { return null; }
  let ls; try { ls = git('ls-tree', 'HEAD', '--', alvo); } catch (e) { return null; }
  if (!/^100(644|755) blob [0-9a-f]+\t/.test(ls)) return null;
  try { return git('show', 'HEAD:' + alvo); } catch (e) { return null; }
}
// Linhas "Muda-teste: <arq> anterior=<sha>" do corpo de um commit RED (o sha é o da prova aprovada ORIGINAL).
function mudaTesteDoCommit(c) {
  let corpo; try { corpo = git('log', '-1', '--format=%B', c); } catch (e) { return []; }
  return [...corpo.matchAll(/^Muda-teste: (\S+) anterior=([0-9a-f]{64})$/gm)].map(m => ({ arquivo: m[1], anterior: m[2] }));
}
// MUDA TESTE PASSA (19/12): conteúdo da prova APROVADA original de uma linha Muda-teste (o do sha "anterior="). Com
// corrige, os REDs formam cadeia e o pai do RED pendente pode já ter a versão mudada: sobe pelos commits que tocaram o
// arquivo até achar um pai com esse sha. null se não achar (quem chama recusa: falha fechada).
function provaAprovadaAntiga(red, l) {
  let cs; try { cs = git('rev-list', '--max-count=64', red, '--', l.arquivo).split('\n').filter(Boolean); } catch (e) { return null; }
  for (const c of cs) {
    let blob; try { blob = git('rev-parse', '-q', '--verify', c + '^:' + l.arquivo).trim(); } catch (e) { continue; }
    const t = git('cat-file', 'blob', blob);
    if (sha256(t) === l.anterior) return t;
  }
  return null;
}
const MAX_OUTROS = 8;
// APOIO DO RED (23/12): arquivo (ajudante, fixture) que o teste usa. Entra em "outros" e vai no commit do RED (linha "Apoio: <arquivo>
// sha256=<h>"). A regra de lugar e nome é a do entregar.js (motivoApoio); aqui só entra arquivo novo: o que já está no HEAD nunca muda.
const testesDaConfig = () => ({ pasta: cfgPastas().testes, sufixo: cfgPastas().sufixo });
// Motivo da recusa, ou null.
function erroDoApoio(arquivo, teste) {
  if (typeof arquivo === 'string' && nomeProibido(arquivo)) return msgNomeProibido(arquivo);
  const motivo = motivoApoio(arquivo, teste, testesDaConfig());
  if (motivo) return 'fora_do_escopo - ' + arquivo + ' (em "outros" cabe outro teste da mudança ou arquivo de apoio novo: ' + motivo + '). Nada gravado.';
  const erro = erroDoCaminho(arquivo);
  if (erro) return erro;
  if (temHead() && git('ls-tree', 'HEAD', '--', arquivo).trim())
    return 'apoio_existente - ' + arquivo + ' já existe, e arquivo de apoio aprovado não muda pelo balcão (nem com "muda-teste"): crie outro, com nome novo. Nada gravado.';
  return null;
}
function apoiosDoCommit(c) {
  let corpo; try { corpo = git('log', '-1', '--format=%B', c); } catch (e) { return []; }
  return [...corpo.matchAll(/^Apoio: (\S+) sha256=([0-9a-f]{64})$/gm)].map(m => ({ arquivo: m[1], hash: m[2] }));
}
const msgTesteExistente = a => 'teste_existente — ' + a + ' já existe: é um teste já aprovado, e o RED só aceita teste novo. Mudar a regra que ' +
  'um teste aprovado prova só vale quando o humano pediu: declare no passo do plano, na MESMA linha do número do passo, "muda-teste: ' + a + '" (com o motivo; um por arquivo, ' +
  'todos os testes da mesma regra no mesmo passo), registre o plano de novo (registrar_plano) — o revisor do plano só aprova se as mensagens ' +
  'do humano pedirem essa mudança — e repita o registrar_red com esse passo (os demais testes do passo em "outros"). Se o humano não pediu, ' +
  'pergunte a ele nesta conversa ou use pedir_decisao. Nada gravado.';
async function registrarRed({ arquivo, conteudo, passo, corrige, outros }, ctx) {
  if (planoEscalado(ctx.sessao)) return recusa(MSG_ESCALADO);
  const alvo = testeSeguro(arquivo);
  if (!alvo) return recusa('fora_do_escopo — ' + arquivo + ' (o teste tem de ser um arquivo novo em ' + (cfgPastas() ? cfgPastas().testes + '/*' + cfgPastas().sufixo : '?') + ').');
  const erroDoAlvo = erroDoCaminho(alvo);
  if (erroDoAlvo) return recusa(erroDoAlvo);
  if (typeof conteudo !== 'string' || !conteudo) return recusa('informe "conteudo".');
  // MUDAR PROVA: `outros` = os demais testes aprovados da MESMA regra, declarados no mesmo passo, mudados no mesmo RED.
  const listaOutros = outros === undefined ? [] : outros;
  if (!Array.isArray(listaOutros) || listaOutros.length > MAX_OUTROS) return recusa('"outros" tem de ser uma lista de até ' + MAX_OUTROS + ' { arquivo, conteudo }. Nada gravado.');
  const extras = [];
  for (const o of listaOutros) {
    const teste = testeSeguro(o && o.arquivo), a = teste || (o && o.arquivo);
    const erro = teste ? erroDoCaminho(a) : erroDoApoio(a, alvo);
    if (erro) return recusa(erro);
    if (typeof o.conteudo !== 'string' || !o.conteudo) return recusa('informe "conteudo" para ' + a + ' (em "outros"). Nada gravado.');
    if (a === alvo || extras.some(e => e.alvo === a)) return recusa('arquivo repetido em "outros": ' + a + '. Nada gravado.');
    extras.push({ alvo: a, conteudo: o.conteudo, abs: path.join(raiz(), a), apoio: !teste });
  }
  const apoios = extras.filter(e => e.apoio).map(e => e.alvo);
  const repetido = apoios.length && temHead() ? motivoArvoreDeApoio(git, 'HEAD', testesDaConfig(), apoios) : null;
  if (repetido) return recusa('apoio_repetido - ' + repetido + '. Nada gravado.');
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
  // MUDAR PROVA: na correção de um RED que muda prova, "outros" só corrige os testes alterados desse RED; as linhas
  // Muda-teste (sha das provas ORIGINAIS) passam adiante.
  // CRLF: o teste (e cada "outros") segue as quebras do arquivo no disco, antes de qualquer hash (o GREEN confere com o disco).
  const abs = path.join(raiz(), alvo);
  conteudo = quebrasDoDisco(abs, conteudo); // antes do hash do commit RED
  for (const e of extras) e.conteudo = quebrasDoDisco(e.abs, e.conteudo);
  const mudasPend = corrigindo ? mudaTesteDoCommit(pend.red) : [];
  const mudando = !corrigindo && fs.existsSync(abs);
  if (mudando && !cfgPastas().exigePlano) return recusa('teste_existente — ' + alvo + ' já existe; o RED só aceita teste novo. Mudar teste aprovado exige plano aprovado que o declare (muda-teste:), e esta config desliga o plano (exige_plano: false): peça ao humano (pedir_decisao). Nada gravado.');
  if (!corrigindo && !mudando && extras.some(e => !e.apoio)) return recusa('"outros" só vale quando o teste principal (' + alvo + ') também é um teste aprovado declarado no passo (muda-teste:). Nada gravado.');
  // AJPLANO (C): porta do RED. Só com plano APROVADO da sessão (parecer root); `passo` = número de um passo dele.
  // AJPLANO (D): a config desliga a porta só com "exige_plano": false; aí o RED não leva trailer Passo.
  let plano = null;
  if (cfgPastas().exigePlano) {
    plano = lerParecerPlano(ctx.sessao);
    if (!plano || plano.veredito !== 'aprova') return recusa('sem_plano_aprovado — esta sessão não tem plano aprovado pelo revisor; registre o plano (registrar_plano) antes do RED. Nada gravado.');
    const passos = Array.isArray(plano.passos) ? plano.passos : [];
    if (!Number.isInteger(passo) || !passos.includes(passo)) {
      return recusa('passo_fora_do_plano — informe em "passo" o número de um passo do plano aprovado (' + (passos.join(', ') || 'nenhum') + '). Nada gravado.');
    }
    // CR2 item 3a: a correção fica no mesmo Passo do RED pendente (lido do corpo do commit dele).
    const passoPend = corrigindo ? /^Passo: (\d+)$/m.exec(git('log', '-1', '--format=%B', pend.red)) : null;
    if (passoPend && Number(passoPend[1]) !== passo) return recusa('passo_fora_do_plano — a correção do RED pendente fica no mesmo passo (' + passoPend[1] + '). Nada gravado.');
  }
  // MUDAR PROVA: teste aprovado só muda se declarado ("muda-teste:") no passo deste RED, no parecer APROVADO (root) do
  // plano; cada um com conteúdo novo. O sha de cada prova aprovada vai para o commit.
  const decl = plano && plano.mudancas && Array.isArray(plano.mudancas[String(passo)]) ? plano.mudancas[String(passo)] : [];
  const mudas = corrigindo ? mudasPend : [];
  // MUDATESTE PENDENTE: na correção, "outros" vale para os testes alterados do RED pendente e para os declarados
  // ("muda-teste:") no MESMO passo dele, no plano aprovado atual (acrescentados com o RED pendente: registrar_plano).
  // Cada um desses é prova aprovada (arquivo comum no HEAD, que o RED pendente não tocou) e ganha a linha Muda-teste
  // com o sha dela; o GREEN exige que passe. As linhas do RED pendente seguem na frente, na mesma ordem (o entregar confere).
  const valemCorrige = [...mudasPend.map(l => l.arquivo), ...decl.filter(a => a !== alvo && !mudasPend.some(l => l.arquivo === a))];
  for (const e of corrigindo ? extras.filter(x => !x.apoio) : []) {
    if (mudasPend.some(l => l.arquivo === e.alvo)) continue;
    const velho = decl.includes(e.alvo) ? testeAprovado(e.alvo) : null;
    if (velho === null) return recusa('"outros" na correção só vale para os testes alterados do RED pendente e as provas aprovadas declaradas ("muda-teste:") no passo dele no plano aprovado (' +
      (valemCorrige.join(', ') || 'nenhum') + '); ' + e.alvo + ' não é um deles. Para mudar uma prova aprovada que o humano pediu, acrescente "muda-teste: ' + e.alvo +
      '" (com o motivo) na linha do passo do RED pendente e registre o plano de novo (registrar_plano). Nada gravado.');
    mudas.push({ arquivo: e.alvo, anterior: sha256(velho) });
  }
  if (corrigindo && sha256(conteudo) === pend.hash && extras.every(e => !e.apoio && sha256(e.conteudo) === sha256(git('show', 'HEAD:' + e.alvo)))) return recusa('o teste é igual ao do RED pendente; nada a corrigir.');
  if (!corrigindo) { // apoio novo não entra: não muda nada aprovado
    for (const a of [...(mudando ? [alvo] : []), ...extras.filter(e => !e.apoio).map(e => e.alvo)]) {
      const velho = testeAprovado(a);
      if (velho === null) return recusa(a === alvo ? msgTesteExistente(a) : '"outros" só aceita teste já aprovado (arquivo comum no HEAD) declarado no passo; ' + a + ' não é. Nada gravado.');
      if (!decl.includes(a)) return recusa(msgTesteExistente(a));
      mudas.push({ arquivo: a, anterior: sha256(velho) });
    }
  }
  // Recusa ou pane depois de gravar: as pastas da config voltam ao HEAD (onde o garantirLimpo as pôs antes desta chamada).
  const restaurar = restaurarSrcTests;
  ctx.desfazerRed = restaurar;
  for (const e of [{ abs, conteudo }, ...extras]) {
    fs.mkdirSync(path.dirname(e.abs), { recursive: true });
    fs.writeFileSync(e.abs, e.conteudo, { mode: 0o644 });
  }
  const r = await comoBalcao(comandoTeste(alvo));
  const porAssercao = r.codigo !== 0 && falhaDeTeste(r.saida);
  const moduloNovo = r.codigo !== 0 && faltaModuloEmSrc(r.saida);
  if (!porAssercao && !moduloNovo) {
    restaurar();
    const motivo = r.codigo === 0 ? 'o teste PASSOU sem código novo — não é um RED.' : 'o teste falhou, mas não por asserção (erro de carga/sintaxe/outro) — não é um RED válido.' + REDE_NOS_TESTES;
    // F5: sem a saída do teste. Devolvê-la transformaria o RED recusado num "exec com eco" (rodar qualquer
    // coisa como balcão e ler o resultado); o agente reproduz o erro de carga pelo `consultar`, sem privilégio.
    return recusa(motivo);
  }
  // MUDAR PROVA: cada teste de "outros" também tem de falhar contra o código atual (mesma exigência do RED).
  // MUDA TESTE PASSA (19/12, caso real do estoque): exceção só para a prova aprovada declarada "muda-teste:" no passo
  // do plano aprovado ATUAL (decl), com linha Muda-teste neste RED e conteúdo diferente da aprovada: pode PASSAR (rc 0)
  // no código atual (ex.: a prova trocou 500 por 429, e o 429 já se comporta assim). Erro de carga/sintaxe continua
  // recusado. A prova de que a troca era necessária vai para o GREEN: a versão aprovada antiga tem de FALHAR por
  // asserção com o código novo (provasAntigasFalham).
  const saidasOutros = [];
  for (const e of extras.filter(x => !x.apoio)) { // apoio não é teste: não roda sozinho
    const ro = await comoBalcao(comandoTeste(e.alvo));
    const linhaMuda = mudas.find(l => l.arquivo === e.alvo);
    if (ro.codigo === 0 && decl.includes(e.alvo) && linhaMuda && linhaMuda.anterior !== sha256(e.conteudo)) {
      saidasOutros.push(e.alvo + ' (saida_codigo=0; muda-teste declarado: passa no código atual; no GREEN a versão aprovada antiga tem de falhar por asserção):\n' + ro.saida);
      continue;
    }
    if (!(ro.codigo !== 0 && (falhaDeTeste(ro.saida) || faltaModuloEmSrc(ro.saida)))) {
      restaurar();
      return recusa(ro.codigo === 0 ? 'o teste ' + e.alvo + ' PASSOU sem código novo — não é um RED. Nada gravado.' : 'o teste ' + e.alvo + ' falhou, mas não por asserção (erro de carga/sintaxe/outro) — não é um RED válido.' + REDE_NOS_TESTES + ' Nada gravado.');
    }
    saidasOutros.push(e.alvo + ' (saida_codigo=' + ro.codigo + '):\n' + ro.saida);
  }
  // Apoio: os deste RED mais os do RED corrigido (o GREEN cobra todos), com o conteúdo que fica no HEAD.
  const shaApoio = new Map((corrigindo ? apoiosDoCommit(pend.red) : []).map(l => [l.arquivo, l.hash]));
  for (const e of extras) if (e.apoio) shaApoio.set(e.alvo, sha256(e.conteudo));
  git('add', '--', alvo, ...extras.map(e => e.alvo));
  git('commit', '-q', '-m', 'RED: ' + alvo + ' sha256=' + sha256(conteudo) + '\n\n' + (corrigindo ? 'corrige RED anterior: ' + motivoCorrige + '\n' : '') +
    mudas.map(l => 'Muda-teste: ' + l.arquivo + ' anterior=' + l.anterior + '\n').join('') + [...shaApoio].map(([a, h]) => 'Apoio: ' + a + ' sha256=' + h + '\n').join('') + (cfgPastas().exigePlano ? 'Passo: ' + passo + '\n' : '') + linhasDespacho(ctx));
  ctx.desfazerRed = null;
  return ok('RED ACEITO: ' + alvo + (moduloNovo ? ' falhou porque o módulo novo ainda não existe nas pastas de código (' + cfgPastas().codigo.join(', ') + ')' : ' falhou por asserção') + ' (saida_codigo=' + r.codigo + ').\n' + r.saida +
    (saidasOutros.length ? '\nTambém rodaram (outros):\n' + saidasOutros.join('\n') : '') + '\ncommit=' + git('rev-parse', 'HEAD').trim());
}
// RED atômico, como o GREEN: exceção depois de começar a gravar também devolve o disco ao HEAD.
async function registrarRedAtomico(args, ctx) {
  const c = { ...ctx, desfazerRed: null };
  try { return await registrarRed(args, c); }
  catch (e) { if (c.desfazerRed) c.desfazerRed(); throw e; }
}

// COBERTURA (19/12, achado em trabalho real): teste de cobertura para comportamento que JÁ existe (passa de primeira; o
// RED só aceita teste falhando). Só o teste declarado ("cobertura: <arquivo>") no passo do plano APROVADO (parecer root),
// novo ou existente, e só acréscimo: nenhuma linha do HEAD removida nem alterada (alterar é o muda-teste); nenhum arquivo
// de produção. Roda e só aceita se PASSAR no HEAD com o conteúdo novo (falhou = o caminho é o RED); sem prova por
// sabotagem do código-alvo. Vira commit "COBERTURA: <arq> sha256=<h>" + "Passo: N" + trailers (o entregar aceita).
const ARGS_COBERTURA = ['arquivo', 'conteudo', 'passo'];
async function registrarCobertura(args, ctx) {
  if (planoEscalado(ctx.sessao)) return recusa(MSG_ESCALADO);
  const a = args || {};
  const sobra = Object.keys(a).filter(k => !ARGS_COBERTURA.includes(k));
  if (sobra.length) return recusa('so_teste — a cobertura grava só o teste declarado (arquivo, conteudo, passo); sobrou: ' + sobra.join(', ') + '. Arquivo de produção não entra. Nada gravado.');
  const alvo = testeSeguro(a.arquivo);
  if (!alvo) return recusa('fora_do_escopo — ' + a.arquivo + ' (a cobertura só grava um teste da pasta de testes: ' + (cfgPastas() ? cfgPastas().testes + '/*' + cfgPastas().sufixo : '?') + '). Nada gravado.');
  const erroDaCobertura = erroDoCaminho(alvo);
  if (erroDaCobertura) return recusa(erroDaCobertura);
  if (typeof a.conteudo !== 'string' || !a.conteudo) return recusa('informe "conteudo".');
  const pend = redPendente();
  if (pend) return recusa('red_pendente — há RED pendente (' + pend.teste + '); faça o GREEN dele antes da cobertura (um commit por cima esconderia o RED). Nada gravado.');
  const plano = lerParecerPlano(ctx.sessao);
  if (!plano || plano.veredito !== 'aprova') return recusa('sem_plano_aprovado — esta sessão não tem plano aprovado pelo revisor; registre o plano (registrar_plano) com o passo "cobertura: <arquivo>". Nada gravado.');
  const passos = Array.isArray(plano.passos) ? plano.passos : [];
  if (!Number.isInteger(a.passo) || !passos.includes(a.passo)) return recusa('passo_fora_do_plano — informe em "passo" o número de um passo do plano aprovado (' + (passos.join(', ') || 'nenhum') + '). Nada gravado.');
  const declCob = plano.coberturas && Array.isArray(plano.coberturas[String(a.passo)]) ? plano.coberturas[String(a.passo)] : [];
  if (!declCob.length) return recusa('cobertura_nao_declarada — o passo ' + a.passo + ' do plano aprovado não declara "cobertura: <arquivo>". Declare no passo (na MESMA linha do número dele) e registre o plano de novo (registrar_plano). Nada gravado.');
  if (!declCob.includes(alvo)) return recusa('cobertura_outro_arquivo — o passo ' + a.passo + ' declara cobertura de ' + declCob.join(', ') + ', não de ' + alvo + '. Nada gravado.');
  const abs = path.join(raiz(), alvo);
  const conteudo = quebrasDoDisco(abs, a.conteudo); // CRLF: segue as quebras do disco, antes do hash do commit
  const existia = fs.existsSync(abs);
  if (existia) {
    const velho = testeAprovado(alvo);
    if (velho === null) return recusa('fora_do_escopo — ' + alvo + ' existe, mas não é teste comum no HEAD. Nada gravado.');
    if (conteudo === velho) return recusa('sem_acrescimo — o conteúdo é igual ao do HEAD; nada a cobrir. Nada gravado.');
    if (!soAcrescenta(velho, conteudo)) return recusa('so_acrescimo — a cobertura só acrescenta linhas: nenhuma linha existente de ' + alvo + ' pode ser removida nem alterada. Mudar teste aprovado é o muda-teste (passo com "muda-teste:" e registrar_red). Nada gravado.');
  }
  // Recusa depois de gravar: o teste existente volta ao HEAD; o novo é apagado.
  const restaurar = () => { if (existia) git('checkout', '-q', 'HEAD', '--', alvo); else fs.rmSync(abs, { force: true }); };
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, conteudo, { mode: 0o644 });
  const rodada = await comoBalcao(comandoTeste(alvo));
  if (rodada.codigo !== 0) {
    restaurar();
    // F5: sem a saída do teste (o agente reproduz pelo `consultar`, sem privilégio).
    return recusa('cobertura_falhou — o teste ' + alvo + ' com o conteúdo novo não passou no código atual. Cobertura é só de comportamento que já existe; se ele ainda não existe, o caminho é o RED (registrar_red). Nada gravado.');
  }
  git('add', '--', alvo);
  git('commit', '-q', '-m', 'COBERTURA: ' + alvo + ' sha256=' + sha256(conteudo) + '\n\nPasso: ' + a.passo + '\n' + linhasDespacho(ctx));
  return ok('COBERTURA ACEITA: ' + alvo + ' passou no código atual (saida_codigo=0).\n' + rodada.saida + '\ncommit=' + git('rev-parse', 'HEAD').trim());
}

// AJPLANO (A): plano da sessão (brainstorming + writing-plans do Superpowers). Formato mínimo conferido de forma
// determinística, sem revisor: "## Objetivo" com texto; "## Alternativas" com pelo menos 2 itens de lista e a escolhida
// marcada "(escolhida)"; "## Passos" em lista numerada, cada passo com "teste: <qual teste prova>" e número único.
// Devolve a lista do que falta (vazia = formato ok).
const MAX_PLANO = 20000;
function secoesDoPlano(conteudo) {
  const secoes = new Map();
  let atual = null;
  for (const linha of conteudo.split(/\r?\n/)) { // CRLF: plano do disco (quebrasDoDisco) ou do agente em CRLF
    const m = /^##\s+(.+?)\s*$/.exec(linha);
    if (m) { atual = m[1]; if (!secoes.has(atual)) secoes.set(atual, []); continue; }
    if (atual !== null) secoes.get(atual).push(linha);
  }
  return secoes;
}
const itensDePassos = secoes => (secoes.get('Passos') || []).map(l => /^\s*(\d+)[.)]\s+(.*)$/.exec(l)).filter(Boolean);
// Números dos passos (para a porta do RED; o formato já foi conferido por faltasDoPlano).
const passosDoPlano = conteudo => itensDePassos(secoesDoPlano(conteudo)).map(m => Number(m[1]));
// MUDAR PROVA (18/12): um passo pode declarar "muda-teste: <arquivo>" (um por arquivo) — muda um teste JÁ APROVADO
// porque o humano mudou a regra. O revisor do plano só aprova com o pedido do humano; o parecer aprovado (root) guarda
// passo → arquivos, e o registrar_red lê só dele (nunca do docs/planos do disco).
const declaracoesMudaTeste = texto => [...texto.matchAll(/muda-teste\s*:\s*([^\s,;()]+)/gi)].map(m => m[1]);
// COBERTURA (19/12): um passo pode declarar "cobertura: <arquivo>" (um por arquivo): teste de cobertura para comportamento
// que já existe. O parecer aprovado (root) guarda passo → arquivos, e o registrar_cobertura lê só dele.
const declaracoesCobertura = texto => [...texto.matchAll(/(?<![\w-])cobertura\s*:\s*([^\s,;()]+)/gi)].map(m => m[1]);
function coberturasDoPlano(conteudo) {
  const m = {};
  for (const [, n, texto] of itensDePassos(secoesDoPlano(conteudo))) {
    const ds = [...new Set(declaracoesCobertura(texto))];
    if (ds.length) m[Number(n)] = ds;
  }
  return m;
}
function mudancasDoPlano(conteudo) {
  const m = {};
  for (const [, n, texto] of itensDePassos(secoesDoPlano(conteudo))) {
    const ds = [...new Set(declaracoesMudaTeste(texto))];
    if (ds.length) m[Number(n)] = ds;
  }
  return m;
}
// MUDATESTE PENDENTE (18/12): com RED pendente na cópia de um ajudante, o plano novo só pode ser o vigente — o do disco,
// que tem de ser o APROVADO (sha256 igual ao do parecer root) — byte a byte, com "muda-teste: <arquivo>" (e o motivo)
// acrescentado no FIM da linha de um passo (é lá que itensDePassos lê a declaração). Tirar muda-teste, mexer em passo,
// em teste ou em qualquer outra linha = recusa. Devolve '' (só acrescenta) ou o porquê da recusa.
function planoSoAcrescentaMudaTeste(vigente, novo, rel, sessao) {
  const par = lerParecerPlano(sessao);
  if (vigente === null || !par || par.veredito !== 'aprova' || par.plano_sha256 !== sha256(vigente)) {
    return rel + ' não é o plano aprovado vigente (mexido fora do balcão ou sem aprovação)';
  }
  const velhas = vigente.split('\n'), novas = novo.split('\n');
  if (velhas.length !== novas.length) return 'o número de linhas mudou (o "muda-teste:" vai na MESMA linha do número do passo)';
  let secao = null, novos = 0;
  for (let i = 0; i < velhas.length; i++) {
    const v = velhas[i], n = novas[i];
    const s = /^##\s+(.+?)\s*$/.exec(v.replace(/\r$/, ''));
    if (s) secao = s[1];
    if (v === n) continue;
    const cr = v.endsWith('\r');
    const v0 = cr ? v.slice(0, -1) : v, n0 = n.endsWith('\r') ? n.slice(0, -1) : n;
    if (secao !== 'Passos' || !/^\s*\d+[.)]\s+\S/.test(v0) || cr !== n.endsWith('\r') || !n0.startsWith(v0)) {
      return 'a linha ' + (i + 1) + ' mudou além de acrescentar "muda-teste:" no fim da linha do passo';
    }
    const sufixo = n0.slice(v0.length);
    if (!/^\s+(?:[—–-]+\s+)?muda-teste\s*:/i.test(sufixo)) return 'a linha ' + (i + 1) + ' ganhou texto que não começa com "muda-teste:"';
    if (/teste\s*:/i.test(sufixo.replace(/muda-teste\s*:/gi, ''))) return 'a linha ' + (i + 1) + ' ganhou um "teste:" (só "muda-teste:" pode ser acrescentado)';
    const decl = declaracoesMudaTeste(sufixo), antigas = declaracoesMudaTeste(v0);
    if (!decl.length || decl.some(d => antigas.includes(d))) return 'a linha ' + (i + 1) + ' não acrescenta "muda-teste:" novo';
    if (!/[\p{L}\p{N}]/u.test(sufixo.replace(/muda-teste\s*:\s*[^\s,;()]+/gi, ''))) return 'a linha ' + (i + 1) + ' acrescenta "muda-teste:" sem o motivo';
    novos += decl.length;
  }
  return novos ? '' : 'nenhum "muda-teste:" novo (o plano é igual ao aprovado)';
}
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
    for (const d of declaracoesCobertura(texto)) {
      if (testeSeguro(d) !== d) faltas.push('passo ' + num + ': "cobertura: ' + d + '" não é um teste da pasta de testes (formato: cobertura: ' +
        (cfgPastas() ? cfgPastas().testes + '/<arquivo>' + cfgPastas().sufixo : '<teste>') + ', um por arquivo)');
    }
    for (const d of declaracoesMudaTeste(texto)) {
      if (testeSeguro(d) !== d) faltas.push('passo ' + num + ': "muda-teste: ' + d + '" não é um teste da pasta de testes (formato: muda-teste: ' +
        (cfgPastas() ? cfgPastas().testes + '/<arquivo>' + cfgPastas().sufixo : '<teste>') + ', um por arquivo)');
    }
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
// TRANSCRIPT GRANDE (19/12): o transcript é lido em blocos, sem teto de tamanho (sessão de dias passa de 64 MB; acima
// de ~512 MB o texto inteiro nem cabe numa string). linhasDoArquivo(arq, op) abre já (erro de abertura sobe na hora) e
// devolve as linhas em ordem até o tamanho visto na abertura; a linha que atravessa a borda de um bloco é juntada em
// bytes antes de virar texto; o fim sem "\n" sai como está (o JSON.parse de quem chama ignora a linha parcial).
// op.desde: começa nesse byte (além do fim, arquivo que encolheu: nada). op.flags: somados ao O_RDONLY.
// op.exigeArquivo: o que não é arquivo comum dá erro. op.paraNoErro: erro de leitura no meio só encerra as linhas
// (quem chama trata o "não achei" como antes tratava o arquivo ilegível). Mesma leitura de porta_skill_aceita.mjs.
const BLOCO_TRANSCRIPT = 1024 * 1024;
function linhasDoArquivo(arq, op) {
  op = op || {};
  const fd = fs.openSync(arq, fs.constants.O_RDONLY | (op.flags || 0));
  let fim;
  try {
    const st = fs.fstatSync(fd);
    if (op.exigeArquivo && !st.isFile()) throw new Error('transcript não é arquivo comum');
    fim = st.size;
  } catch (e) { fs.closeSync(fd); throw e; }
  const desde = Number.isSafeInteger(op.desde) && op.desde > 0 ? Math.min(op.desde, fim) : 0;
  return gerarLinhas(fd, desde, fim, !!op.paraNoErro);
}
function* gerarLinhas(fd, pos, fim, paraNoErro) {
  const buf = Buffer.allocUnsafe(BLOCO_TRANSCRIPT);
  let resto = [];
  try {
    while (pos < fim) {
      let n;
      try { n = fs.readSync(fd, buf, 0, Math.min(BLOCO_TRANSCRIPT, fim - pos), pos); } catch (e) { if (paraNoErro) return; throw e; }
      if (n <= 0) break;
      pos += n;
      const b = buf.subarray(0, n);
      let ini = 0, f;
      while ((f = b.indexOf(10, ini)) !== -1) {
        const linha = resto.length ? Buffer.concat([...resto, b.subarray(ini, f)]) : b.subarray(ini, f);
        resto = [];
        ini = f + 1;
        yield linha.toString('utf8');
      }
      if (ini < n) resto.push(Buffer.from(b.subarray(ini)));
    }
    if (resto.length) yield Buffer.concat(resto).toString('utf8');
  } finally { fs.closeSync(fd); }
}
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
// Texto de uma mensagem do transcript (de usuário, salvo papel 'assistant'): string, ou blocos { type:'text' }
// (outros blocos não contam).
function textoDaMensagem(m, papel) {
  if (!m || m.role !== (papel || 'user')) return '';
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
  const linhas = linhasDoArquivo(transcript, { flags: fs.constants.O_NOFOLLOW, exigeArquivo: true });
  // ordem: humanas, semente não humana e mensagens de outra sessão (peer), na ordem do transcript (o pedido da sessão).
  const humanas = [], ordem = [];
  let semente = null, primeira = true, agente = null, agenteP = null;
  const msDe = v => typeof v === 'string' ? Date.parse(v) : NaN;
  for (const linha of linhas) {
    if (!linha.trim()) continue;
    let o; try { o = JSON.parse(linha); } catch (e) { continue; }
    // Último TEXTO do agente principal desde a última mensagem humana (regra b do juntar_principal). Linha só com
    // tool_use/thinking não é texto; ajudante (isSidechain) não é o agente principal.
    if (o && o.type === 'assistant' && !o.isSidechain && o.message) {
      const ta = textoDaMensagem(o.message, 'assistant').trim();
      if (ta) agente = { texto: ta, ms: msDe(o.timestamp) };
      // HUMANAS MEIO TURNO (D2): guarda também o último texto COM "?" (texto depois dele não apaga a pergunta).
      if (ta && ta.includes('?')) agenteP = agente;
      continue;
    }
    // COORDENAÇÃO (19/12): mensagem de OUTRA sessão = linha user (isMeta) com origin {kind:"peer", body}. O texto é
    // origin.body (não o content). Vai ao pedido, rotulada; não é do humano (não entra em humanas: não destrava).
    if (o && o.type === 'user' && !o.isSidechain && !o.isCompactSummary && o.origin && typeof o.origin === 'object' &&
        o.origin.kind === 'peer') {
      const tp = typeof o.origin.body === 'string' ? o.origin.body.trim() : '';
      if (tp) ordem.push({ tipo: 'peer', texto: tp, ms: msDe(o.timestamp) });
      continue;
    }
    // HUMANAS MEIO TURNO (D1, medido): o que o humano digita com o agente trabalhando é linha type:"attachment" com
    // attachment {type:"queued_command", prompt, commandMode:"prompt", origin:{kind:"human"}}: conta como humana
    // (horário = attachment.timestamp ou o da linha). Queued de peer = mensagem de outra sessão. Nenhum outro anexo;
    // ajudante (isSidechain) nunca.
    if (o && o.type === 'attachment' && !o.isSidechain && o.attachment && typeof o.attachment === 'object' &&
        o.attachment.type === 'queued_command') {
      const a = o.attachment;
      const tq = typeof a.prompt === 'string' ? a.prompt.trim() : '';
      const kind = a.origin && typeof a.origin === 'object' ? a.origin.kind : null;
      const ms = typeof a.timestamp === 'string' ? msDe(a.timestamp) : msDe(o.timestamp);
      if (!tq) continue;
      if (kind === 'peer') { ordem.push({ tipo: 'peer', texto: tq, ms }); continue; }
      if (kind !== 'human' || a.commandMode !== 'prompt') continue;
      primeira = false;
      ordem.push({ tipo: 'humana', texto: tq, ms });
      humanas.push({ texto: tq, ms, pergunta: agenteP || agente });
      agente = null; agenteP = null;
      continue;
    }
    if (!o || o.type !== 'user' || o.isMeta || o.isSidechain || o.isCompactSummary || !o.message) continue;
    const t = textoDaMensagem(o.message).trim();
    if (!t) continue;
    if (primeira) {
      primeira = false;
      if (o.origin && typeof o.origin === 'object') {
        semente = { texto: t, humana: o.origin.kind === 'human' };
        if (!semente.humana) ordem.push({ tipo: 'semente', texto: t });
      }
    }
    if (!o.origin || o.origin.kind !== 'human') continue;
    ordem.push({ tipo: 'humana', texto: t, ms: msDe(o.timestamp) });
    // pergunta: o último texto do agente COM "?" antes DESTA mensagem humana, sem outra humana no meio; sem nenhum
    // "?", o último texto (null se não houver).
    humanas.push({ texto: t, ms: msDe(o.timestamp), pergunta: agenteP || agente });
    agente = null; agenteP = null;
  }
  return { semente, humanas, ordem };
}
// Só as do humano: com horário (destravar pela conversa) e só o texto.
function humanasComHorario(transcript) { return mensagensDaSessao(transcript).humanas; }
function mensagensDoHumano(transcript) { return humanasComHorario(transcript).map(h => h.texto); }
// PEDIDO VIVO (18/12): o pedido da sessão = TODAS as mensagens do humano, em ordem, a mais recente marcada. Antes só
// a 1ª ia ao revisor, e a sessão longa que mudava de assunto ficava presa no pedido antigo. Se passar do limite,
// cortam-se as mais antigas (a mais recente sempre vai inteira). TAG_SEMENTE: a semente não humana vem antes delas
// (a humana já é a 1ª das humanas: não duplica).
const ROTULO_SEMENTE = '## Mensagem inicial da coordenadora — não é do humano';
const ROTULO_PEER = '## Mensagem de outra sessão (coordenação) — não é do humano';
// C1 (revisão, 19/12): texto que não é do humano (semente não humana, outra sessão) vai CITADO linha a linha com "> "
// (linha vazia vira ">"): nenhuma linha dele começa com "#", então não imita "## Mensagem N" nem seção do balcão.
function citar(texto) { return String(texto).split('\n').map(l => (l === '' ? '>' : '> ' + l)).join('\n'); }
const AVISO_CORTE = '[... mensagens antigas cortadas]';
const AVISO_INICIO = '[... início da mensagem cortado] ';
// I3 (revisão, 19/12): bloco maior que o orçamento mantém o rótulo e corta o COMEÇO do texto (o fim vale mais).
function blocoCortado(b, orcamento) {
  let k = Math.max(0, orcamento - b.rotulo.length - 1 - AVISO_INICIO.length - 2);
  for (;;) {
    const cauda = AVISO_INICIO + b.texto.slice(b.texto.length - k);
    const out = b.rotulo + '\n' + (b.citado ? citar(cauda) : cauda);
    if (out.length <= orcamento || k === 0) return out;
    k = Math.max(0, k - (out.length - orcamento));
  }
}
// "2026-12-19 06:45 UTC" (horário UTC, ao minuto).
const horaUtc = ms => { const d = new Date(ms).toISOString(); return d.slice(0, 10) + ' ' + d.slice(11, 16) + ' UTC'; };
// HUMANAS MEIO TURNO (D3): os commits do ramo atual que não estão no alvo (do mais antigo ao mais recente, no máximo
// os 40 mais recentes), gerados pelo balcão: data UTC, sha curto e o assunto CITADO com "> " (escolhido pelo agente:
// nenhuma linha começa com "#"). Erro do git ou nenhum commit: null (seção omitida, sem falhar).
function commitsDoRamo() {
  let saida;
  // Alvo inexistente: sai calado (rev-parse --quiet não escreve no stderr do balcão).
  try { git('rev-parse', '--verify', '--quiet', 'refs/heads/' + cfgAlvo()); } catch (e) { return null; }
  try { saida = git('log', '-n', '40', '--reverse', '--format=%ct%x09%h%x09%s', 'refs/heads/' + cfgAlvo() + '..HEAD', '--'); } catch (e) { return null; }
  const linhas = saida.split('\n').filter(Boolean).map(l => {
    const [ct, sha, ...resto] = l.split('\t');
    const ms = Number(ct) * 1000;
    return (Number.isFinite(ms) ? horaUtc(ms) : '?') + ' ' + sha + ' > ' + resto.join('\t');
  });
  return linhas.length ? linhas.join('\n') : null;
}
function pedidoDaSessao(transcript) {
  const { humanas, ordem } = mensagensDaSessao(transcript);
  if (!ordem.length) throw new Error('transcript sem a semente nem mensagem do humano ou de outra sessão');
  // I1 (18/12): a semente não humana vai ROTULADA (não é do humano: não autoriza muda-teste); "## Mensagem N" só do humano.
  // COORDENAÇÃO (19/12): a de outra sessão também vai rotulada, na ordem do transcript entre as humanas.
  // HUMANAS MEIO TURNO (D3): o cabeçalho da humana e da de outra sessão leva o horário UTC (sem horário válido, sem).
  const hora = ms => Number.isFinite(ms) ? ' (' + horaUtc(ms) + ')' : '';
  let n = 0;
  const blocos = ordem.map(m => {
    if (m.tipo === 'semente') return { tipo: m.tipo, rotulo: ROTULO_SEMENTE, texto: m.texto, citado: true };
    if (m.tipo === 'peer') return { tipo: m.tipo, rotulo: ROTULO_PEER + hora(m.ms), texto: m.texto, citado: true };
    n++;
    return { tipo: 'humana', rotulo: '## Mensagem ' + n + hora(m.ms) + (n === humanas.length ? ' (a mais recente)' : ''), texto: m.texto, citado: false };
  });
  const inteiro = b => b.rotulo + '\n' + (b.citado ? citar(b.texto) : b.texto);
  const txt = blocos.map(inteiro).join('\n\n');
  if (txt.length <= MAX_PEDIDO_SESSAO) return txt;
  // I3 (revisão, 19/12): o corte tira mensagens INTEIRAS, das mais antigas; nunca corta rótulo nem deixa texto de
  // outra sessão sem rótulo. A humana mais recente vai sempre (se sozinha passar do limite, corta o começo dela).
  let resto = MAX_PEDIDO_SESSAO - AVISO_CORTE.length - 1;
  const sel = new Array(blocos.length).fill(null);
  let iH = -1;
  for (let i = blocos.length - 1; i >= 0; i--) if (blocos[i].tipo === 'humana') { iH = i; break; }
  if (iH >= 0) {
    const t = inteiro(blocos[iH]);
    sel[iH] = t.length <= resto ? t : blocoCortado(blocos[iH], resto);
    resto -= sel[iH].length;
  }
  for (let i = blocos.length - 1; i >= 0; i--) {
    if (i === iH) continue;
    const t = inteiro(blocos[i]);
    if (t.length + 2 <= resto) { sel[i] = t; resto -= t.length + 2; continue; }
    if (i < iH) break; // mais antiga que a humana mais recente e não cabe: ela e as anteriores saem
    // Mais nova que a humana mais recente (não humana): vai cortada no começo se sobrar espaço; senão sai.
    if (resto - 2 > blocos[i].rotulo.length + 200) { sel[i] = blocoCortado(blocos[i], resto - 2); resto -= sel[i].length + 2; }
  }
  return AVISO_CORTE + '\n' + sel.filter(x => x !== null).join('\n\n');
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
  // PLANO POR SESSAO (19/12): a marca guarda o transcript da dona (só diagnóstico; a marca nunca vira órfã).
  const transcriptDaDona = typeof ctx.transcript === 'string' && path.isAbsolute(ctx.transcript) ? { transcript: ctx.transcript } : {};
  gravarRoot(path.join(DECISOES, 'plano-' + ctx.sessao + '.json'), JSON.stringify({ motivo, data: dados.data, sessao: ctx.sessao, despacho: ctx.despacho, ...transcriptDaDona }) + '\n');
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
    const pedido = montarPedidoPlano({ sistema, pedidoSessao, plano: conteudo, planoMestre, commits: commitsDoRamo() });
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
    veredito: 'aprova', passos: passosDoPlano(conteudo), motivos, modelo: MODELO_REVISOR, prompt_sha256: parecer.prompt_sha256, data: new Date().toISOString(),
    ...(Object.keys(coberturasDoPlano(conteudo)).length ? { coberturas: coberturasDoPlano(conteudo) } : {}),
    ...(Object.keys(mudancasDoPlano(conteudo)).length ? { mudancas: mudancasDoPlano(conteudo) } : {}) }) + '\n');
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
  const rel = 'docs/planos/' + ctx.sessao + '.md';
  const abs = path.join(pastaRealNoRepo('docs/planos'), ctx.sessao + '.md');
  let antes = null;
  try { const st = fs.lstatSync(abs); if (!st.isFile()) return recusa(rel + ' existe e não é arquivo comum.'); antes = fs.readFileSync(abs, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  conteudo = quebrasDoDisco(abs, conteudo);
  // MUDATESTE PENDENTE: com RED pendente na cópia de ajudante, o plano só pode acrescentar muda-teste ao vigente (antes do
  // revisor: a recusa não gasta revisor nem conta reprovação). O plano aceito segue para o revisor como qualquer plano.
  const porque = pendCopia ? planoSoAcrescentaMudaTeste(antes, conteudo, rel, ctx.sessao) : '';
  if (porque) return recusa('já existe um RED pendente na cópia de ' + pendCopia.agente + ' (' + pendCopia.teste + '). Faça o GREEN dele antes de registrar plano novo. ' +
    'A única mudança aceita com RED pendente é acrescentar "muda-teste: <arquivo>" (com o motivo) no fim da linha do passo, num plano igual ao aprovado — ' +
    'o caminho para mudar uma prova já aprovada que o humano pediu; depois repita o registrar_red com corrige e a prova em "outros". Aqui: ' + porque + '. Nada gravado.');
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
// CRLF: o Read do agente mostra o texto sem \r, então o conteúdo chega em LF. Se o arquivo já existe e é todo CRLF
// (pelo menos um \r\n e nenhum \n solto) e o conteúdo não traz \r, grava em CRLF; senão, como veio.
function quebrasDoDisco(abs, conteudo) {
  if (conteudo.includes('\r')) return conteudo;
  const atual = lerArquivo(abs);
  const crlf = (atual.match(/\r\n/g) || []).length, lf = (atual.match(/\n/g) || []).length;
  return crlf > 0 && crlf === lf ? conteudo.replace(/\n/g, '\r\n') : conteudo;
}
function contextoRegras(alvos, pend) {
  const ler = lerArquivo;
  const apoios = apoiosDoCommit(pend.red).map(o => '\n\n## arquivo de apoio do RED: ' + o.arquivo + '\n' + ler(path.join(raiz(), o.arquivo)));
  return { teste: ler(path.join(raiz(), pend.teste)) + apoios.join(''), correcoes: cadeiaDeCorrecoes(pend) };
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
    const erro = erroDoCaminho(alvo);
    if (erro) return recusa(erro);
    if (typeof item.conteudo !== 'string') return recusa('informe "conteudo" para ' + alvo + '.');
    const abs = path.join(raiz(), alvo);
    alvos.push({ alvo, conteudo: quebrasDoDisco(abs, item.conteudo), abs });
  }
  const pend = redPendente();
  if (!pend) return recusa('não há RED pendente. Primeiro registre um teste que falha (registrar_red).');
  if (revisaoEscalada(pend)) return recusa('revisao_escalada — a divergência com o revisor em ' + pend.teste + ' foi ao humano; pare e aguarde a decisão. Código não rodou.');
  const absTeste = path.join(raiz(), pend.teste);
  const hashAntes = fs.existsSync(absTeste) ? sha256(fs.readFileSync(absTeste, 'utf8')) : '';
  if (hashAntes !== pend.hash) return recusa('o teste do RED foi alterado fora do balcão; GREEN bloqueado.');
  // MUDAR PROVA: os demais testes alterados pelo mesmo RED (linhas Muda-teste) também têm de passar, com o conteúdo do RED.
  const shaNoDisco = a => { try { return sha256(fs.readFileSync(path.join(raiz(), a), 'utf8')); } catch (e) { return ''; } };
  const outrosRed = mudaTesteDoCommit(pend.red).filter(l => l.arquivo !== pend.teste).map(l => ({ arquivo: l.arquivo, hash: sha256(git('show', pend.red + ':' + l.arquivo)) }));
  for (const o of outrosRed) if (shaNoDisco(o.arquivo) !== o.hash) return recusa('o teste ' + o.arquivo + ' do RED foi alterado fora do balcão; GREEN bloqueado.');
  const apoiosRed = apoiosDoCommit(pend.red), apoioMexido = () => apoiosRed.find(o => shaNoDisco(o.arquivo) !== o.hash);
  if (apoioMexido()) return recusa('o arquivo de apoio ' + apoioMexido().arquivo + ' do RED foi alterado fora do balcão; GREEN bloqueado.');
  try { garantirPareceres(); } catch (e) { return recusa('erro interno — pasta de pareceres indisponível; avise o administrador.'); }
  // AJDR D1 item 2: mecânico, antes de qualquer gravação, do código rodar e do revisor.
  let dep;
  try { dep = depuracaoExigida(pend); }
  catch (e) { return recusa('erro interno — estado de depuração ilegível; avise o administrador.'); }
  const skDep = dep.exige ? await skillDeQuemChama(ctx, SKILL_DEPURACAO, dep.marco) : null;
  if (skDep && !skDep.ok) return recusa('use a skill systematic-debugging — com 2+ recusas seguidas por teste em ' + pend.teste +
    ', invoque ' + SKILL_DEPURACAO + ' (ferramenta Skill) antes deste GREEN, depois da última recusa; ela não aparece no transcript de quem chama depois dela (' + skDep.onde + '). Código não rodou.');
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
  const skRev = revAnterior ? await skillDeQuemChama(ctx, SKILL_REVISAO, revAnterior.marco || null) : null;
  if (skRev && !skRev.ok) return recusa('use a skill receiving-code-review — depois da recusa do revisor em ' +
    pend.teste + ', invoque ' + SKILL_REVISAO + ' (ferramenta Skill) antes deste GREEN, depois da recusa; ela não aparece no transcript de quem chama depois dela (' + skRev.onde + '). Código não rodou.');
  // Item 5: GREEN atômico. Daqui em diante, qualquer saída que não seja o commit do GREEN (recusa OU exceção)
  // devolve src/ e tests/ ao HEAD.
  const copias = alvos;
  let aceito = false;
  // (a restauração fica toda no finally, inclusive nas recusas)
  // AJDR D1 item 1: recusa por TESTE (não por regra nem por revisor) também entra no contador de depuração.
  // REV-M2: falha ao gravar o estado de depuração não troca a recusa por "erro interno": a recusa (com a saída) vai ao
  // agente; a falha fica no log.
  const falhouTeste = texto => {
    try { registrarRecusaTeste(pend, marcoTranscript(ctx)); }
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
    for (const o of outrosRed) {
      const ro = await comoBalcao(comandoTeste(o.arquivo));
      if (ro.codigo !== 0 || shaNoDisco(o.arquivo) !== o.hash) {
        return falhouTeste((ro.codigo !== 0 ? 'o teste alterado ' + o.arquivo + ' (do mesmo RED) continua falhando.' : 'o teste ' + o.arquivo + ' mudou durante a execução.') +
          ' Código restaurado.\nsaida_codigo=' + ro.codigo + '\n' + ro.saida);
      }
    }
    if (apoioMexido()) return falhouTeste('o arquivo de apoio ' + apoioMexido().arquivo + ' mudou durante a execução. Código restaurado.\nsaida_codigo=' + r.codigo + '\n' + r.saida);
    // MUDA TESTE PASSA (19/12): cada prova APROVADA antiga trocada por este RED (linhas Muda-teste, o principal incluído)
    // tem de FALHAR POR ASSERÇÃO com o código novo; erro de carga/sintaxe/módulo não conta. Se ainda passa, a troca não
    // era necessária (muda-teste não serve para enfraquecer prova). A versão antiga roda no mesmo caminho (requires
    // relativos) e o arquivo volta ao HEAD (o RED) logo depois, conferido pelo sha.
    for (const l of mudaTesteDoCommit(pend.red)) {
      const velho = provaAprovadaAntiga(pend.red, l);
      if (velho === null) return recusa('não achei a versão aprovada antiga de ' + l.arquivo + ' (sha256 ' + l.anterior + ') na cadeia do RED; GREEN bloqueado, código restaurado. Avise o administrador.');
      fs.writeFileSync(path.join(raiz(), l.arquivo), velho, { mode: 0o644 });
      let rv;
      try { rv = await comoBalcao(comandoTeste(l.arquivo)); } finally { git('checkout', '-q', 'HEAD', '--', l.arquivo); }
      if (shaNoDisco(l.arquivo) !== sha256(git('show', 'HEAD:' + l.arquivo))) return recusa('o teste ' + l.arquivo + ' não voltou ao conteúdo do RED depois de rodar a prova antiga; GREEN bloqueado, código restaurado.');
      if (apoioMexido()) return recusa('o arquivo de apoio ' + apoioMexido().arquivo + ' mudou enquanto a prova antiga rodava; GREEN bloqueado, código restaurado.');
      if (!(rv.codigo !== 0 && falhaDeTeste(rv.saida))) {
        return recusa((rv.codigo === 0 ? 'a prova aprovada antiga de ' + l.arquivo + ' ainda passa com o código novo: a troca não era necessária.'
          : 'a prova aprovada antiga de ' + l.arquivo + ' falhou com o código novo, mas não por asserção (erro de carga/sintaxe/módulo): não prova que a troca era necessária.') +
          ' O muda-teste só vale quando o código novo quebra, por asserção, a regra que a prova antiga fixava. Se a troca é mesmo necessária, pare e use pedir_decisao. Código restaurado.\nsaida_codigo=' + rv.codigo + '\n' + rv.saida);
      }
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
        try { gravarRevisao(pend, bloqueantes.map(({ n }) => n), copias, { textos, mantidos, marco: marcoTranscript(ctx) }); }
        catch (e) {
          process.stderr.write('balcão: pendência de revisão não gravada: ' + String(e && e.message).slice(0, 200) + '\n');
          marcarRevisaoNaoGravada(pend); // REV-M3: falha fechada
        }
        let escalada = '';
        for (const p of bloqueantes) {
          if (mantidos[p.n] < LIMITE_MANTIDO) continue;
          try { escalarRevisao(pend, p, discordancias.find((d) => d.ponto === p.mantem), ctx); }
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
// responder na conversa da sessão (DECISAO VIVA, abaixo). O estado mostra os pedidos em aberto.
// AJ4B × AJ9: principal e ajudantes pedem; o pedido não liga à cópia (não cria nem usa) e fica na pasta de pareceres
// do PROJETO: barra o --entregar que leva commits da sessão que pediu. O ajudante que pediu vai em `agente`.
const DECISOES = PARECERES && path.join(PARECERES, 'decisoes');
function pedirDecisao(args, ctx) {
  const motivo = args && args.motivo;
  if (typeof motivo !== 'string' || motivo.trim().length < 20 || motivo.length > 2000) return recusa('motivo_invalido — informe "motivo": texto de 20 a 2000 caracteres.');
  // O despacho é exigido em tratar() (FERRAMENTAS: despacho: true) antes de chegar aqui; ctx.despacho sempre existe.
  // DECISAO VIVA: guarda o transcript da sessão e quantas mensagens do humano havia (sem ler: null, vale o horário).
  let humanas = null; try { humanas = humanasComHorario(ctx.transcript).length; } catch (e) { /* fica null */ }
  const transcript = typeof ctx.transcript === 'string' ? ctx.transcript : null;
  try {
    garantirPareceres();
    fs.mkdirSync(DECISOES, { recursive: true, mode: 0o700 }); fs.chownSync(DECISOES, 0, 0); fs.chmodSync(DECISOES, 0o700);
    const destino = path.join(DECISOES, ctx.despacho + '.json');
    const tmp = destino + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ motivo, data: new Date().toISOString(), sessao: ctx.sessao, despacho: ctx.despacho, transcript, humanas, ...(ctx.agente ? { agente: ctx.agente } : {}) }) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, destino);
  } catch (e) { return recusa('erro interno do balcão: pedido não registrado: ' + e.message); }
  return ok('Pedido registrado; pare e aguarde a decisão do humano. Explique a ele, nesta conversa, o que precisa ser decidido: a resposta dele libera o pedido sozinha.');
}
// DECISAO VIVA (18/12): o pedido de decisão se resolve SOZINHO pela conversa. Antes só o humano apagando o arquivo
// (root) liberava, e pedidos esquecidos barravam toda entrega do projeto para sempre. Agora, a cada chamada do balcão
// e no --entregar, cada <despacho>.json da fila é conferido no transcript da sessão que pediu:
// - mensagem NOVA do humano (origin human; o mesmo filtro do destravar: notificação, meta, resumo, ajudante e
//   ferramenta não contam) depois do pedido = respondido: vai para decisoes/respondidas/ com a resposta anexada;
//   "depois" = a contagem gravada no pedido; sem ela, o horário do pedido (e passa a contar a partir de agora);
// - transcript que nunca mais vai responder (ausente, relativo, link, não arquivo) ou pedido
//   ilegível = órfão (sessão morta): vai para decisoes/orfas/ e não barra mais;
// - pedido antigo (sem transcript): a chamada da MESMA sessão adota o transcript dela; no --entregar é órfão.
// Nada se apaga: o rename tira da fila (só um processo leva; ENOENT = outro já levou) e o registro fica na subpasta.
// plano-<sessao>.json (plano escalado, sai pelo destravarPelaConversa) e escalada-<sha>.json (R3) são outros canais:
// ficam como antes (barram a entrega toda).
const outroCanalDecisao = nome => nome.startsWith('plano-') || nome.startsWith('escalada-');
// Por que o transcript nunca mais vai poder responder, ou null (legível, ou erro passageiro: continua pendente).
function transcriptMorto(t) {
  if (typeof t !== 'string' || !t) return 'sem transcript';
  if (!path.isAbsolute(t)) return 'transcript não é caminho absoluto';
  let st;
  try { st = fs.lstatSync(t); } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'transcript não existe' : null; }
  if (st.isSymbolicLink()) return 'transcript é link';
  if (!st.isFile()) return 'transcript não é arquivo comum';
  // TRANSCRIPT GRANDE (19/12): o tamanho não mata a sessão (lido em streaming); conversa de dias continua respondendo.
  return null;
}
// Tira o pedido da fila para decisoes/<sub>/ (rename) e regrava lá o registro com o anexo. Falha: fica na fila.
function arquivarDecisao(nome, sub, rec, anexo) {
  try {
    const dir = path.join(DECISOES, sub);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chownSync(dir, 0, 0); fs.chmodSync(dir, 0o700);
    const destino = path.join(dir, nome.replace(/\.json$/, '') + '.' + Date.now() + '-' + process.pid + '.json');
    try { fs.renameSync(path.join(DECISOES, nome), destino); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    gravarRoot(destino, JSON.stringify(Object.assign({}, rec, anexo)) + '\n');
  } catch (e) { /* registro é o melhor esforço; a classificação já foi feita */ }
}
// Menor 1 (corrida): regrava o pedido na fila só sob a trava do projeto (<entregas>/<nome>.lock), a mesma que o
// --entregar segura enquanto arquiva — senão um pedido que ele acabou de arquivar voltava para a fila e barrava de novo.
// No --entregar a trava já é deste processo (tomada antes de resolver a fila): não toma de novo. No balcão, espera
// curta (não segura a chamada); ocupada ou erro = não regrava agora (fica pendente; a próxima chamada regrava).
// Sob a trava, só regrava se o pedido ainda está na fila com os mesmos bytes lidos (ninguém arquivou nem mudou).
const ESPERA_REGRAVAR_MS = 200;
function regravarDecisao(nome, texto, atual, entrega) {
  const arq = path.join(DECISOES, nome);
  let trava = null;
  try {
    if (!entrega) trava = require('./entregar').tomarTrava({ entregas: dirEntregas(), nome: NOME_CONFIG, flock: BIN.flock, esperaMs: ESPERA_REGRAVAR_MS });
    let agora; try { agora = fs.readFileSync(arq, 'utf8'); } catch (e) { return; }
    if (agora !== texto) return;
    gravarRoot(arq, JSON.stringify(atual) + '\n');
  } catch (e) { /* tenta na próxima */ } finally { if (trava) trava.solta(); }
}
// Um pedido <despacho>.json: devolve o pendente { nome, sessao, global, motivo, data } ou null (respondido/órfão).
function resolverDecisao(nome, texto, ctx, entrega) {
  const agora = new Date().toISOString();
  let rec = null;
  try { rec = JSON.parse(texto); } catch (e) { /* ilegível */ }
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    arquivarDecisao(nome, 'orfas', { bruto: String(texto).slice(0, 4000) }, { orfa: { data: agora, causa: 'pedido ilegível' } });
    return null;
  }
  const pend = { nome, sessao: rec.sessao, global: typeof rec.sessao !== 'string', motivo: rec.motivo, data: rec.data };
  let atual = rec;
  if (typeof rec.transcript !== 'string' && ctx && typeof ctx.sessao === 'string' && rec.sessao === ctx.sessao && typeof ctx.transcript === 'string')
    atual = Object.assign({}, rec, { transcript: ctx.transcript });
  const morto = transcriptMorto(atual.transcript);
  if (morto) {
    // Pedido antigo de outra sessão, no balcão: espera a chamada da sessão dele adotar a conversa.
    if (morto === 'sem transcript' && !entrega) return pend;
    arquivarDecisao(nome, 'orfas', rec, { orfa: { data: agora, causa: morto } });
    return null;
  }
  let hs; try { hs = humanasComHorario(atual.transcript); } catch (e) { return pend; }
  let novas;
  if (Number.isSafeInteger(atual.humanas) && atual.humanas >= 0) novas = hs.slice(atual.humanas);
  else {
    const desde = typeof atual.data === 'string' ? Date.parse(atual.data) : NaN;
    novas = Number.isFinite(desde) ? hs.filter(h => Number.isFinite(h.ms) && h.ms > desde) : [];
    // Sem resposta pelo horário: passa a contar a partir de agora (só uma mensagem NOVA responde).
    if (!novas.length) atual = Object.assign({}, atual, { humanas: hs.length });
  }
  if (!novas.length) {
    if (atual !== rec) regravarDecisao(nome, texto, atual, entrega);
    return pend;
  }
  arquivarDecisao(nome, 'respondidas', atual, { respondida: { data: agora, resposta: novas.map(h => h.texto).join('\n\n').slice(0, 4000) } });
  return null;
}
// A fila inteira. Devolve os pendentes (outros canais com global: true). Pasta ausente: []. Erro ao listar: lança.
function resolverDecisoes({ ctx = null, entrega = false } = {}) {
  if (!DECISOES) return [];
  let nomes;
  try { nomes = fs.readdirSync(DECISOES).filter(f => f.endsWith('.json')).sort(); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const vivas = [];
  for (const nome of nomes) {
    let texto = '';
    try { texto = fs.readFileSync(path.join(DECISOES, nome), 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') continue;
      // Menor 4: erro de leitura (EIO, EISDIR...) não é pedido ilegível: nesta chamada o pedido é ignorado (não barra,
      // não arquiva) e fica na fila para a próxima. Outro canal (plano-/escalada-) ilegível segue barrando (abaixo).
      if (!outroCanalDecisao(nome)) continue;
    }
    if (outroCanalDecisao(nome)) {
      let rec = null; try { rec = JSON.parse(texto); } catch (e) { /* ilegível também barra */ }
      // PLANO POR SESSAO (19/12): marca com dona (sessao string) barra só a entrega da dona, SEMPRE, até destravar pelo
      // caminho certo (mensagem humana + registrar_plano; a escalada, o humano decide e apaga). Nunca vira órfã: o
      // transcript é da própria dona (trocá-lo por link/arquivo grande seria fuga do plano escalado), então o
      // transcript gravado na marca serve só ao diagnóstico. Mensagem nova do humano aqui NÃO resolve a marca.
      // Sem dona ou ilegível: barra todos (falha fechada).
      const donaDaMarca = rec && typeof rec === 'object' && !Array.isArray(rec) && typeof rec.sessao === 'string' && rec.sessao ? rec.sessao : null;
      if (donaDaMarca) {
        vivas.push({ nome, sessao: donaDaMarca, global: false, motivo: rec.motivo, data: rec.data });
        continue;
      }
      vivas.push({ nome, sessao: null, global: true, motivo: rec && rec.motivo, data: rec && rec.data });
      continue;
    }
    vivas.push(resolverDecisao(nome, texto, ctx, entrega));
  }
  return vivas.filter(Boolean);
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
function escalarRevisao(pend, ponto, discordancia, ctx = null) {
  const uma = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const motivo = 'revisao_escalada em ' + pend.teste + ': o revisor manteve ' + LIMITE_MANTIDO + ' vezes o ponto ' + ponto.n + ' ("' + uma(ponto.texto) +
    '") de que o autor discordou; motivo do autor: "' + uma(discordancia && discordancia.motivo).slice(0, 500) + '". Decida e libere com o autor.';
  garantirPareceres();
  fs.mkdirSync(DECISOES, { recursive: true, mode: 0o700 }); fs.chownSync(DECISOES, 0, 0); fs.chmodSync(DECISOES, 0o700);
  const destino = arqEscalada(pend);
  const tmp = destino + '.' + process.pid + '.tmp';
  // PLANO POR SESSAO (19/12): a escalada guarda a sessão dona (barra só a entrega dela) e o transcript (diagnóstico).
  const donaEscalada = {};
  if (ctx && typeof ctx.sessao === 'string' && ctx.sessao) donaEscalada.sessao = ctx.sessao;
  if (ctx && typeof ctx.transcript === 'string' && path.isAbsolute(ctx.transcript)) donaEscalada.transcript = ctx.transcript;
  fs.writeFileSync(tmp, JSON.stringify({ motivo, data: new Date().toISOString(), red_commit: pend.red, arquivo: pend.teste, ...donaEscalada }) + '\n', { mode: 0o600 });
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
  // Dois ajudantes, cada um com o seu apoio válido, podem dar juntos dois arquivos de mesmo nome: vale a árvore juntada.
  const apoioRuim = motivoArvoreDeApoio(git, 'HEAD', testesDaConfig());
  if (apoioRuim) { desfaz(); return recusa('apoio_invalido_juntar - na árvore juntada, ' + apoioRuim + '. Nada desta chamada ficou na RAIZ.'); }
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
// Repositório neutro: um .git descartável em `pasta`, que recebe do repositório real só objetos. Não vêm refs (nem
// refs/replace), config, atributos, filtros, drivers, ganchos, grafts nem histórico raso: o agente controla o .git da raiz.
// O index-pack refaz o nome de cada objeto pelo conteúdo; objeto adulterado não chega com o nome antigo. Os atributos
// neutros fazem "limpo" querer dizer bytes iguais (medido: `text` com CRLF e `ident` sujam). Quem chama apaga a pasta.
const SEM_SISTEMA = { GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1' };
function repoNeutro(pasta, falha) {
  const roda = (onde, env, args, input) => {
    const r = spawnSync(BIN.git, ['-C', onde, ...GIT_SEGURO, ...args], { env, input, maxBuffer: 512 * 1024 * 1024, timeout: 120000, killSignal: 'SIGKILL' });
    if (r.error || r.status !== 0) falha('git ' + args[0] + ': ' + (r.error ? r.error.message : String(r.stderr).trim() || 'código ' + r.status));
    return r.stdout;
  };
  const real = (args, input) => roda(raiz(), { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' }, args, input);
  const novo = (args, input) => roda(pasta, { PATH: PATH_LIMPO, HOME: '/nonexistent', LANG: 'C.UTF-8', ...SEM_SISTEMA, GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'balcao', GIT_AUTHOR_EMAIL: 'balcao@local', GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_NAME: 'balcao', GIT_COMMITTER_EMAIL: 'balcao@local', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' }, args, input);
  novo(['init', '-q', '--template=', '--initial-branch=fresco']);
  fs.mkdirSync(path.join(pasta, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(pasta, '.git', 'info', 'attributes'), '* -text -ident -filter -working-tree-encoding\n');
  const trazer = (lista, ...rigor) => { novo(['index-pack', '--stdin', ...rigor], real(['pack-objects', '--stdout', '-q'], real(['rev-list', ...lista]))); };
  return { real, novo, trazer };
}
// A corrente (rev-list, merge-base, merge-tree, base, cobertura) é lida daqui, nunca do .git da raiz: um git sobre a história
// das `pontas`, copiada para um repositório neutro. Faltou objeto ou história: git_neutro, sem decisão. Quem chama solta (fim).
function gitNeutro(pontas) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-neutro-')), fim = () => fs.rmSync(pasta, { recursive: true, force: true });
  const falha = t => { throw new (require('./entregar').Recusa)('git_neutro', 'não consegui ler a história num repositório limpo: ' + semSegredo(t).slice(0, 300)); };
  try {
    const { novo, trazer } = repoNeutro(pasta, falha);
    trazer(['--objects', '--no-object-names', ...pontas]);
    novo(['rev-list', '--quiet', ...pontas]);
    return { git: (...args) => String(novo(args)), fim };
  } catch (e) { fim(); throw e; }
}
// .git descartável do teste fresco (Auditor, 24/12 13:19): um commit só, feito dos objetos da árvore submetida (a da junção,
// no juntar_principal), num repositório neutro. Nasce antes dos arquivos: o --strict recusa uma árvore com .git/ dentro sem
// que nada dela chegue ao disco. Devolve a conferência, para depois da extração. Qualquer falha recusa: o teste não roda sem o .git.
function gitTemporario(head, pasta) {
  const falha = t => { throw new (require('./entregar').Recusa)('git_temporario', 'o .git temporário do teste fresco não foi montado: ' + t); };
  const { real, novo, trazer } = repoNeutro(pasta, falha);
  const arvore = String(real(['rev-parse', '--verify', head + '^{tree}'])).trim();
  trazer(['--objects', '--no-object-names', arvore], '--strict');
  novo(['update-ref', 'refs/heads/fresco', String(novo(['commit-tree', '--no-gpg-sign', '-m', 'fresco', arvore])).trim()]);
  novo(['read-tree', 'HEAD']);
  // Submódulo: pasta vazia, como num clone sem --recurse-submodules. O conteúdo dele não está na árvore.
  for (const l of String(novo(['ls-files', '-s', '-z'])).split('\0')) if (l.startsWith('160000 ')) fs.mkdirSync(path.join(pasta, l.slice(l.indexOf('\t') + 1)), { recursive: true });
  return () => {
    novo(['update-index', '-q', '--refresh']);
    const tem = String(novo(['rev-parse', 'HEAD^{tree}'])).trim();
    if (tem !== arvore) falha('a árvore dele é ' + tem + ', e a submetida é ' + arvore);
    const sujo = String(novo(['status', '--porcelain', '--ignored', '--untracked-files=all'])).trim();
    if (sujo) falha('os arquivos da pasta não são os da árvore submetida: ' + sujo.slice(0, 300));
  };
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
  // --text: um byte NUL no arquivo trocaria o conteúdo por "Binary files differ". Só pastas da config: binário grande fora delas não entra.
  const pedido = montarPedido({
    sistema: fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8'),
    diff: git('diff', '--text', base, head, '--', ...codigo), arquivos, dependencias: [],
    teste: git('diff', '--text', base, head, '--', cfgPastas().testes),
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
    const conferirGit = gitTemporario(head, pasta);
    extrairHead(head, pasta);
    conferirGit();
    const arquivos = git('ls-tree', '-r', '-z', '--name-only', '--full-tree', head).split('\0').filter(Boolean);
    return await TRABALHO.run({ raiz: pasta, pastas: PASTAS, alvo: ALVO, fresca: true }, async () => {
      // testeSeguro recusa nome com caractere de controle: teste já versionado assim reprova aqui, em vez de ser pulado.
      const naoRoda = arquivos.find(a => RE_CONTROLE.test(a) && a.startsWith(cfgPastas().testes + '/') && a.endsWith(cfgPastas().sufixo));
      if (naoRoda) return { comando, rc: 1, detalhe: 'teste com caractere de controle no nome: ' + JSON.stringify(naoRoda) };
      for (const t of arquivos.filter(a => testeSeguro(a))) {
        const r = await comoBalcao(comandoTeste(t), SEM_SISTEMA);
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

// enviar: git push origin <sha do HEAD>:refs/heads/<ramo atual> — nunca --force, nunca outro ramo, nunca tags
// (refspec explícito), nunca o alvo, main ou master (v10 D1). O git herda o ambiente do balcão (HTTPS_PROXY, HOME com a credencial). A saída volta
// sem segredo: credencial em URL e valores de variáveis *TOKEN*/*SECRET*/*PASSWORD* do ambiente viram [segredo].
function semSegredo(texto) {
  let t = String(texto).replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[segredo]@');
  for (const [k, v] of Object.entries(process.env)) {
    if (/TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i.test(k) && typeof v === 'string' && v.length >= 8) t = t.split(v).join('[segredo]');
  }
  return t;
}
async function enviar() {
  let atual;
  try { atual = git('symbolic-ref', '-q', '--short', 'HEAD').trim(); } catch (e) { atual = ''; }
  if (!atual) return recusa('head_destacado — o HEAD não está num ramo; use mcp__balcao__ramo antes de enviar.');
  // v10 D1: no alvo, em main e em master só entra o que o juntar_principal junta. O que vai é o SHA lido aqui.
  if ([cfgAlvo(), 'main', 'master'].includes(atual)) {
    return recusa('ramo_protegido — ' + atual + ' só recebe commit pelo juntar_principal. Nada foi enviado. Próximo passo: mcp__balcao__ramo com nome trabalho/<assunto>, depois enviar.');
  }
  const trabalho = RE_TRABALHO.test(atual);
  const avisoLivres = trabalho ? livresNoEnvio() : '';
  const sha = git('rev-parse', 'HEAD').trim();
  const r = spawnSync(BIN.git, ['-C', raiz(), ...GIT_SEGURO, 'push', '--porcelain', '--no-follow-tags', 'origin', sha + ':refs/heads/' + atual],
    { encoding: 'utf8', timeout: TEMPO_ENVIAR_MS, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' });
  const saida = semSegredo(((r.stdout || '') + (r.stderr || '')).trim()).slice(-3000);
  if (r.error || r.status !== 0) return recusa('push_falhou — git push -u origin ' + atual + (r.error ? ' (' + semSegredo(r.error.message).slice(0, 200) + ')' : ' (código ' + r.status + ')') + ':\n' + saida);
  try { git('branch', '-q', '--set-upstream-to=origin/' + atual, atual); } catch (e) { /* só conforto: o envio já vale */ }
  return ok('ENVIADO: ' + atual + ' → origin/' + atual + '\n' + saida + avisoLivres + (trabalho ? '\n' + await provaDoEnvio(sha) : ''));
}
// v10 D8: as mudanças livres da config (docs, SQL...) entram num commit LIVRES antes do envio, com a regra do --entregar.
// O que não é livre fica de fora e é dito; sobre um RED pendente não commita (o GREEN dele deixaria de ser possível).
function livresNoEnvio() {
  const E = require('./entregar');
  const { cfg } = E.lerConfig(depsDaDecisao(), NOME_CONFIG);
  if (!Array.isArray(cfg.livres) || redPendente()) return '';
  try { E.livresParaCommit({ git }, cfg, cfg.livres); return ''; }
  catch (e) { return '\nAVISO: ' + String(e.detalhe || e.message).slice(0, 600); }
}
// ---------- v10 D5: PROVA PERSISTENTE ----------
// As provas do balcão ficam no disco desta máquina. Para o ramo ser juntado de outra, o balcão grava o resultado num comentário do
// commit: a marca e um JSON. Só vale o comentário do dono da credencial do balcão, nunca editado, com projeto, alvo e SHA exatos. É
// evidência do que já foi conferido, não autorização. A ferramenta github recusa esse marcador (MARCA_PROVA).
const recusaDecisao = (token, detalhe) => { throw new (require('./entregar').Recusa)(token, detalhe); };
async function donoDaCredencial(gh) {
  const eu = await chamarGitHub(gh, 'GET', '/user');
  const dono = eu.status === 200 && eu.json && eu.json.login;
  if (typeof dono !== 'string' || !dono) throw new Error('não sei quem é a credencial do balcão: ' + motivoGitHub(eu));
  return dono;
}
// P2: a prova tem de casar com os commits que diz cobrir (base..sha; no merge, o lado do ramo): mesmas sessões, mesmos pareceres.
// LIMITE declarado: outra sessão que use a MESMA conta de propósito pode escrever uma prova coerente; está fora do modelo de ameaça.
function provaCasa(p, sha, git) {
  try { const c = require('./entregar').cobertura({ git }, p.base, p.tipo === 'merge' ? sha + '^2' : sha); return JSON.stringify([p.sessoes, p.pareceres]) === JSON.stringify([c.sessoes, c.pareceres]); }
  catch (e) { return false; }
}
async function lerProvas(gh, sha, tipo, git, dono) {
  const provas = [];
  const quem = await dono();
  for (const c of await lerTudo(gh, caminhoRepo(gh) + '/commits/' + sha + '/comments')) {
    if (!c || !c.user || c.user.login !== quem || typeof c.created_at !== 'string' || c.created_at !== c.updated_at) continue;
    const [marca, json, ...resto] = String(c.body).split('\n');
    if (marca !== MARCA_PROVA || (resto.length && !RE_ASSINATURA.test(resto.join('\n')))) continue;
    let p; try { p = JSON.parse(json); } catch (e) { continue; }
    if (p && p.tipo === tipo && p.projeto === NOME_CONFIG && p.alvo === cfgAlvo() && p.head === sha && /^[0-9a-f]{40}$/.test(p.base) && provaCasa(p, sha, git)) provas.push(p);
  }
  return provas;
}
const lerProva = async (...a) => (await lerProvas(...a))[0];
const provasDoRamo = (gh, git, dono) => sha => lerProvas(gh, sha, 'envio', git, dono);
// A mesma leitura não se repete na mesma chamada; falha não fica guardada.
const umaVez = ler => { let v; return async () => v === undefined ? (v = await ler()) : v; };
async function gravarProva(gh, prova) {
  const r = await chamarGitHub(gh, 'POST', caminhoRepo(gh) + '/commits/' + prova.head + '/comments', { body: MARCA_PROVA + '\n' + JSON.stringify(prova) });
  if (r.status !== 201) throw new Error(motivoGitHub(r));
}
// v10: clone raso (nuvem) não tem a história toda; busca o que falta, senão um ramo antigo pareceria sem ancestral comum.
// Corte no tempo por SIGTERM: o git apaga as travas dele (.git/shallow.lock) ao sair; com SIGKILL a trava ficava e nenhuma
// busca passava mais. Git que não sai com o SIGTERM leva SIGKILL 5 s depois: o balcão sempre responde.
async function buscarAlvo(alvo) {
  const raso = git('rev-parse', '--is-shallow-repository').trim() === 'true';
  const r = await executarAssincrono(BIN.git, ['-C', raiz(), ...GIT_SEGURO, 'fetch', ...(raso ? ['--unshallow'] : []), 'origin', '+refs/heads/' + alvo + ':refs/remotes/origin/' + alvo],
    { encoding: 'utf8', timeout: raso ? TEMPO_HISTORIA_MS : TEMPO_BUSCA_MS, killSignal: 'SIGTERM', matarApos: 5000, maxBuffer: 1024 * 1024 });
  if (r.error || r.status !== 0) recusaDecisao('busca_falhou', 'git fetch origin ' + alvo + ': ' + semSegredo((r.stdout || '') + (r.stderr || '')).trim().slice(-600));
  return git('rev-parse', 'refs/remotes/origin/' + alvo).trim();
}
// O intervalo a incorporar: do merge-base com a ponta recém-buscada do alvo (que pode ter andado) até head.
async function intervalo(head) {
  const E = require('./entregar'), config = E.lerConfig(depsDaDecisao(), NOME_CONFIG), ponta = await buscarAlvo(config.cfg.alvo);
  const neutro = gitNeutro([ponta, head]), deps = { ...depsDaDecisao(), git: neutro.git };
  try {
    let base; try { base = deps.git('merge-base', ponta, head).trim(); } catch (e) { recusaDecisao('base_divergente', 'sem ancestral comum com ' + config.cfg.alvo); }
    return { deps, projeto: NOME_CONFIG, config, ponta, base: E.baseComDesde(deps, config.cfg, base, head, ponta), head, fim: neutro.fim };
  } catch (e) { neutro.fim(); throw e; }
}
// As sessões vêm da decisão; os pareceres, dos trailers do trabalho (base..cabeça do ramo). `head` = o commit que leva a prova.
const provaDe = (tipo, x, sessoes, head = x.head) => ({ tipo, projeto: x.projeto, alvo: x.config.cfg.alvo, base: x.base, head, sessoes,
  pareceres: require('./entregar').cobertura(x.deps, x.base, x.head).pareceres, data: new Date().toISOString() });
// v10 I1: o alvo é uma corrente. Um commit dele está conferido se é um ponto do `desde` da config (revisado pelo coordenador) ou um merge com
// prova (registro desta máquina ou GitHub), ou juntado por uma pessoa no GitHub com tudo conferido (recusaDoMerge); o
// juntar_principal só junta sobre uma ponta conferida. Devolve '' se ela está;
// senão, a lista curta do que entrou por fora, da ponta para trás até o primeiro conferido. Lança se o GitHub não for lido.
async function foraDaCorrente(gh, ponta, desde, git, dono) {
  const daqui = new Set(lerPareceres('juntar_principal.jsonl').filter(l => l && l.prova === true).map(l => l.merge)), fora = [];
  const pontos = require('./entregar').pontosDesde({ desde });
  const lido = gh && { desde, git, dono, protecao: umaVez(() => lerProtecao(gh)) };
  for (let sha = ponta; sha; sha = git('rev-list', '--parents', '-n', '1', sha).trim().split(' ')[1]) {
    if (pontos.includes(sha) || daqui.has(sha) || (gh && await lerProva(gh, sha, 'merge', git, dono))) break;
    const motivo = gh ? await recusaDoMerge(gh, sha, lido) : 'sem prova';
    if (!motivo) continue;
    if (fora.length === 5) { fora.push('- e outros mais antigos'); break; }
    fora.push('- ' + sha.slice(0, 12) + ' ' + git('log', '-1', '--format=%s', sha).trim().slice(0, 80) + ' (' + motivo + ')');
  }
  return fora.join('\n');
}
// ---------- CORRENTE PROTEGIDA (Auditor, 24/12) ----------
// Em alvo protegido quem junta é uma pessoa, no GitHub. A corrente aceita esse merge M só quando TUDO abaixo vale; o 1º pai é
// conferido pelo foraDaCorrente, que segue andando. Só leitura. Devolve '' ou o motivo da recusa; lança se o GitHub não for lido.
const ACTIONS = { app: 15368, login: 'github-actions[bot]', id: 41898282 };
async function recusaDoMerge(gh, M, { desde, git, dono, protecao }) {
  const E = require('./entregar'), alvo = cfgAlvo(), b = caminhoRepo(gh);
  const [, P1, H, ...mais] = git('rev-list', '--parents', '-n', '1', M).trim().split(' ');
  if (!H || mais.length) return 'não é um merge de dois pais: commit direto, squash ou rebase';
  const regras = await protecao();
  if (!temProtecao(regras)) return 'sem prova';
  let base; try { base = E.baseComDesde({ git }, { desde, alvo }, git('merge-base', P1, H).trim(), H, P1); }
  catch (e) { return e.detalhe || 'os dois pais não têm ancestral comum'; }
  let arvore; try { arvore = git('merge-tree', '--write-tree', P1, H).trim(); } catch (e) { return 'os dois pais não têm junção automática'; }
  if (arvore !== git('rev-parse', M + '^{tree}').trim()) return 'a árvore não é a junção automática dos dois pais';
  const cobre = p => { try { git('merge-base', '--is-ancestor', p.base, base); return true; } catch (e) { return false; } };
  if (!(await lerProvas(gh, H, 'envio', git, dono)).some(cobre)) return 'sem prova de envio do balcão que cubra tudo o que entrou';
  const exigidas = verificacoesObrigatorias(regras);
  if (!exigidas.length) return alvo + ' sem verificações obrigatórias no GitHub';
  const prs = (await lerTudo(gh, b + '/commits/' + M + '/pulls')).filter(p => p && p.merge_commit_sha === M);
  const pr = prs.length === 1 && await lerUm(gh, b + '/pulls/' + prs[0].number), casa = r => !!r && !!r.repo && String(r.repo.full_name).toLowerCase() === (gh.dono + '/' + gh.repo).toLowerCase();
  if (!pr || pr.merged !== true || !casa(pr.base) || pr.base.ref !== alvo || !casa(pr.head) || pr.head.sha !== H) return 'a origem no PR não confere';
  return faltaNaRevisao(gh, pr, { M, P1, H, exigidas, git });
}
// As obrigatórias e o Codex, no HEAD exato do PR. Por nome vale a evidência mais nova (id): a última até o merge e a última de
// todas têm de ser success. A origem é sempre o GitHub Actions rodando um workflow do ALVO, mesmo quando a regra não fixa o app.
async function faltaNaRevisao(gh, pr, { M, P1, H, exigidas, git }) {
  const b = caminhoRepo(gh), c = b + '/commits/' + H, alvo = cfgAlvo(), fim = Date.parse(pr.merged_at);
  const checks = await lerTudo(gh, c + '/check-runs?filter=all', 'check_runs'), status = await lerTudo(gh, c + '/statuses');
  const runs = await lerTudo(gh, b + '/actions/runs?head_sha=' + H, 'workflow_runs');
  const no = (sha, p) => { try { return git('rev-parse', '--verify', '-q', sha + ':' + p).trim(); } catch (e) { return ''; } };
  // A execução r rodou o workflow que está no alvo (P1), e o PR não mexeu nele? A API não diz a versão executada; ela sai do evento:
  // - evento de PR roda a versão do alvo daquela hora (pull_request: a junção do PR com ele). Vale se a última mudança do arquivo no
  //   alvo é anterior à execução; no PR alheio, também se a base dele é o alvo e, com pull_request, se ele não mexeu no arquivo.
  // - os outros eventos rodam o commit head_sha: o arquivo de lá tem de ser o do alvo.
  const lidos = new Map(), ler = (chave, f) => { if (!lidos.has(chave)) lidos.set(chave, f()); return lidos.get(chave); };
  const arquivoEm = (sha, p) => no(sha, p) || ler(sha + ':' + p, async () => { const a = await lerUm(gh, b + '/contents/' + encodeURI(p) + '?ref=' + sha); return a && a.type === 'file' ? a.sha : ''; });
  // Os PRs do ramo da execução que contêm o commit dela, que pode já não ser a cabeça. O GitHub também devolve PR de outro ramo que
  // levou o commit depois: esse não conta. Commit que saiu do PR (push forçado) ou PR fechado sem juntar: sem PR, recusa.
  const prsDe = async r => (await ler(r.head_sha, () => lerTudo(gh, b + '/commits/' + r.head_sha + '/pulls'))).filter(p => p && p.head && p.head.ref === r.head_branch);
  // O PR alheio tem o arquivo do alvo, ou o mesmo do commit de onde saiu (aberto antes da última mudança no alvo). Se parte do
  // ramo já entrou, o ancestral comum é um commit do próprio ramo: tem de bater também com a linha principal, no ponto de onde ele saiu.
  const naoMexeu = async (sha, p, blob) => {
    const dele = await arquivoEm(sha, p); if (dele === blob) return true;
    let saiu = ''; try { saiu = git('merge-base', P1, sha).trim(); } catch (e) { saiu = ((await ler('de ' + sha, () => lerUm(gh, b + '/compare/' + P1 + '...' + sha)) || {}).merge_base_commit || {}).sha; }
    if (!saiu || dele !== await arquivoEm(saiu, p)) return false;
    const linha = new Set(git('rev-list', '--first-parent', P1).trim().split('\n')), ponto = git('rev-list', '--topo-order', saiu).trim().split('\n').find(x => linha.has(x));
    return !!ponto && dele === no(ponto, p);
  };
  const doAlvo = async r => {
    const p = String(r.path), blob = no(P1, p);
    if (!/^\.github\/workflows\/[^/]+$/.test(p) || !blob || blob !== no(M, p)) return false;
    if (!/^pull_request/.test(r.event)) return await arquivoEm(r.head_sha, p) === blob;
    if (!(Number(git('log', '-1', '--first-parent', '--format=%ct', P1, '--', p)) * 1000 <= Date.parse(r.created_at))) return false;
    if (r.head_sha === H) return true;
    const prs = await prsDe(r);
    return prs.length > 0 && prs.every(x => x.base && x.base.ref === alvo) && (r.event === 'pull_request_target' || await naoMexeu(r.head_sha, p, blob));
  };
  const vigente = (lista, quando, ok) => { const l = [...lista].sort((x, y) => y.id - x.id), antes = l.find(x => Date.parse(x[quando]) <= fim); return antes && ok(antes) && ok(l[0]) ? antes : null; };
  for (const { nome, app } of exigidas) {
    if (![undefined, null, -1, ACTIONS.app].includes(app)) return nome + ': exigida de um app que o balcão não sabe conferir (' + app + ')';
    const cs = checks.filter(x => x.name === nome), ss = status.filter(x => x.context === nome);
    if (!cs.length && !ss.length) return nome + ': sem evidência no HEAD do PR';
    if (cs.length) {
      const k = vigente(cs, 'completed_at', x => x.status === 'completed' && x.conclusion === 'success');
      if (!k) return nome + ': a verificação mais nova não é success até o merge';
      const runDe = x => runs.find(r => r.check_suite_id === (x.check_suite || {}).id) || {}, run = runDe(k);
      if (cs.some(x => !x.app || x.app.id !== ACTIONS.app || runDe(x).path !== run.path)) return nome + ': origem ambígua (outro app ou outro workflow com o mesmo nome)';
      const job = await lerUm(gh, b + '/actions/jobs/' + k.id);
      if (!job || job.run_id !== run.id || job.head_sha !== H || !await doAlvo(run)) return nome + ': não veio de um workflow do alvo';
    }
    if (ss.length) {
      const s = vigente(ss, 'created_at', x => x.state === 'success');
      if (!s) return nome + ': o status mais novo não é success até o merge';
      if (!s.creator || s.creator.login !== ACTIONS.login || s.creator.id !== ACTIONS.id) return nome + ': status de outro criador';
      // O status não diz qual execução o criou. Contam todas as do repositório em andamento naquela hora: uma só que não seja de
      // workflow do alvo já o torna ambíguo; e uma do alvo, que cite o contexto e tenha dado certo, tem de explicá-lo.
      const hora = Date.parse(s.created_at), de = new Date(hora - 6 * 3600 * 1000).toISOString().replace(/\.\d+/, '');
      const perto = (await lerTudo(gh, b + '/actions/runs?created=' + de + '..' + s.created_at, 'workflow_runs'))
        .filter(r => Date.parse(r.created_at) <= hora && !(r.status === 'completed' && Date.parse(r.updated_at) < hora));
      for (const r of perto) if (!await doAlvo(r)) return nome + ': origem ambígua (na mesma hora rodava ' + r.path + ' por ' + r.event + ', que não é o workflow do alvo)';
      const cita = p => git('show', P1 + ':' + p).includes(nome);
      if (!perto.some(r => r.conclusion === 'success' && ((r.event === 'pull_request_target' && r.head_sha === H) || (r.head_branch === alvo && !/^pull_request/.test(r.event))) && cita(r.path))) return nome + ': status sem execução do alvo que o explique';
    }
  }
  const v = await vereditoCodex(gh, pr.number, H);
  return v.tipo === 'SEM ACHADOS' && v.primeiro <= fim ? '' : 'Codex: sem "sem achados" no HEAD do PR até o merge (' + v.tipo + ')';
}
const REDE_NOS_TESTES = ' Se ele usa a internet: ela fica desligada nos testes (só localhost funciona); troque a chamada por uma resposta fixa dentro do teste.';
const consertoDaCorrente = ponta => '\nPróximo passo: avise o coordenador (mcp__balcao__avisar_coordenador). Ele confere esses commits e ACRESCENTA ' + ponta + ' ao `desde` da config (lista de pontos revisados, sem apagar os que já estão lá). Juntar outro PR não resolve.';
// Depois do envio (que já valeu): grava a prova ou diz o que falta para juntar, e avisa se a corrente do alvo já está quebrada.
async function provaDoEnvio(sha) {
  const gh = repoDoOrigin();
  if (!gh) return 'PROVA NÃO GRAVADA: o origin não é um repositório do GitHub.';
  const dono = umaVez(() => donoDaCredencial(gh));
  let x, texto;
  try {
    x = await intervalo(sha);
    try {
      const { sessoes } = await require('./entregar').conferirTrabalho(x.deps, { ...x, provaEm: provasDoRamo(gh, x.deps.git, dono) });
      if (await lerProva(gh, sha, 'envio', x.deps.git, dono)) texto = 'PROVA JÁ GRAVADA no commit ' + sha + '.';
      else { await gravarProva(gh, provaDe('envio', x, sessoes)); texto = 'PROVA GRAVADA no commit ' + sha + ': o ramo pode ser juntado de outra máquina.'; }
    } catch (e) { texto = faltaDaProva(e); }
    // Depois da prova e isolado dela: falha ao ler a corrente só avisa. Sem o GitHub nem para a prova, não insiste.
    if (/^PROVA NÃO/.test(texto)) return texto;
    try {
      const fora = await foraDaCorrente(gh, x.ponta, x.config.cfg.desde, x.deps.git, dono);
      if (fora) texto += '\nCORRENTE QUEBRADA: estes commits entraram em ' + cfgAlvo() + ' sem conferência do juntar_principal:\n' + fora + '\nEnquanto isso não for conferido, o juntar_principal vai recusar.' + consertoDaCorrente(x.ponta);
    } catch (e) { texto += '\nAVISO: não consegui conferir a corrente de ' + cfgAlvo() + ' (' + semSegredo(String(e.detalhe || (e && e.message))).slice(0, 300) + '). O juntar_principal confere de novo.'; }
    return texto;
  } catch (e) { return faltaDaProva(e); }
  finally { if (x) x.fim(); }
}
const faltaDaProva = e => e.token ? 'FALTA PARA JUNTAR: ' + e.token + ' — ' + e.detalhe
  : 'PROVA NÃO GRAVADA: ' + semSegredo(String(e && e.message)).slice(0, 300) + '. Próximo passo: chame mcp__balcao__enviar de novo.';

// ---------- JUNTAR PRINCIPAL (18/12, pedido do Ewerton) ----------
// "Antes, todas as sessões enviavam ao Codex, subia ao ramo principal, mediante minha autorização." A sessão da caixa
// faz o caminho inteiro, sem transportador: abrir_pr (PR pronto do trabalho/* contra o `alvo` da config + pedido de
// revisão ao Codex, uma vez por SHA), estado_pr (veredito do Codex no SHA da cabeça) e juntar_principal (merge do PR
// pela API, com o sha conferido, SÓ com o Codex sem achados nesse SHA e a autorização literal do Ewerton: texto
// idêntico a uma mensagem HUMANA da conversa, gravada depois do "sem achados", com aprovação clara). Deploy só pela ferramenta publicar, com autorização literal do Ewerton (na hora ou prévia).
// Credencial: o MESMO caminho do enviar. O balcão não tem token: o git dele sai pelo proxy da config do git para
// https://<host>/ (na caixa do PC, o gateway que injeta a credencial do GitHub) ou pelo HTTPS_PROXY do ambiente; a
// API vai pelo mesmo proxy (curl, que confia nos mesmos certificados do sistema que o git), sem cabeçalho de
// autorização do balcão e nada de segredo em argumento, log ou registro.
// Menção: a que aciona o Codex é montada (MENCAO_CODEX) e só sai no corpo exato do pedido de revisão; qualquer outra
// escrita no GitHub com ela é barrada em chamarGitHub, e os textos (título, respostas) passam por semMencao.
const MARCA_PROVA = 'BALCAO-PROVA v1';
// O acesso da nuvem ao GitHub acrescenta esta assinatura a todo comentário (medido em 23/12/2026); só ela pode vir depois do JSON.
const RE_ASSINATURA = /^\n---\n_Generated by \[Claude Code\]\(https:\/\/claude\.ai\/code(\/[A-Za-z0-9_-]+)?\)_$/;
const MENCAO_CODEX = '@' + 'codex';
const PEDIDO_REVISAO = MENCAO_CODEX + ' review';
const RE_MENCAO = /@(?=codex)/gi;
const RE_TEM_MENCAO = /@(?=codex)/i;
const semMencao = t => String(t).replace(RE_MENCAO, '@​');
const okS = t => ok(semMencao(t));
const recusaS = t => recusa(semMencao(t));
const BOT_CODEX = 'chatgpt-codex-connector[bot]';
const RE_SEM_ACHADOS = /Didn't find any major issues/i;
const RE_TRABALHO = /^trabalho\/./;
const TEMPO_GITHUB_MS = 40 * 1000;
// Busca do alvo: a ponta cabe nos 40 s; a história inteira de um clone raso tem teto próprio (a chamada MCP aguenta 40 min).
const TEMPO_HISTORIA_MS = (modoTeste() && Number(process.env.BALCAO_TEMPO_HISTORIA_MS)) || 10 * 60 * 1000;
const TEMPO_BUSCA_MS = (modoTeste() && Number(process.env.BALCAO_TEMPO_BUSCA_MS)) || TEMPO_GITHUB_MS;
const CORPO_PR = 'Pedido de mudança aberto pelo balcão da sessão.\n\n' +
  'O ramo principal só recebe pelo juntar_principal do balcão: Codex sem achados no SHA atual e autorização literal do Ewerton na conversa. Deploy só pela ferramenta publicar, com autorização literal do Ewerton (na hora ou prévia).';
let GITHUB = null;
// A injeção (GitHub falso da suíte) só vale com a marca de teste; fora dela, sempre o githubReal.
function githubDaSessao(github) { return modoTeste() && typeof github === 'function' ? github : githubReal; }
async function githubReal(metodo, caminho, corpo, alvo) {
  let curl;
  try { curl = resolverBinarios(['curl']).curl; } catch (e) { return { status: 0, erro: 'curl indisponível (' + e.message + ')' }; }
  // Saída do git do balcão para https://<host>/ (a mesma do enviar); sem ela na config do git, o curl usa a do ambiente.
  let saida = '';
  try { saida = git('config', '--get-urlmatch', 'http.proxy', 'https://' + alvo.host + '/').trim(); } catch (e) { /* sem saída própria na config do git */ }
  const args = argsCurlGitHub(metodo, saida, corpo, 'https://api.' + alvo.host + caminho);
  const r = await executarAssincrono(curl, args, { env: process.env, encoding: 'utf8', timeout: TEMPO_GITHUB_MS, killSignal: 'SIGKILL',
    maxBuffer: 16 * 1024 * 1024, input: corpo === undefined ? '' : JSON.stringify(corpo) });
  if (r.error || r.status !== 0) return { status: 0, erro: semSegredo(((r.stderr || '') + (r.error ? ' ' + r.error.message : '')).trim()).slice(0, 300) || 'curl saiu com ' + r.status };
  const i = r.stdout.lastIndexOf('\n');
  let json = null; try { json = JSON.parse(r.stdout.slice(0, i)); } catch (e) { /* corpo ilegível */ }
  return { status: Number(r.stdout.slice(i + 1)), json };
}
// --globoff: sem ele o curl expande {a,b} e [a-z] da URL e a escrita iria a caminhos que a conferência não viu.
function argsCurlGitHub(metodo, saida, corpo, url) {
  const args = ['-sS', '--globoff', '--proto', '=https', '--max-time', '30', '-X', metodo, '-H', 'Accept: application/vnd.github+json',
    '-H', 'X-GitHub-Api-Version: 2022-11-28', '-H', 'User-Agent: balcao', '-w', '\n%{http_code}'];
  if (saida) args.push('--proxy', saida);
  if (corpo !== undefined) args.push('-H', 'Content-Type: application/json', '--data-binary', '@-');
  args.push(url);
  return args;
}
// Toda chamada ao GitHub passa aqui. Trava da menção: só o pedido de revisão (pedidoRevisao) leva a menção, e com o
// corpo exato; qualquer outro texto com ela não sai.
async function chamarGitHub(alvo, metodo, caminho, corpo, pedidoRevisao) {
  if (corpo && typeof corpo === 'object') {
    for (const k of ['title', 'body', 'commit_title', 'commit_message']) {
      if (typeof corpo[k] !== 'string' || !RE_TEM_MENCAO.test(corpo[k])) continue;
      if (!(pedidoRevisao && k === 'body' && corpo[k] === PEDIDO_REVISAO)) throw new Error('menção ao Codex fora do pedido de revisão (campo ' + k + ')');
    }
  }
  let r;
  try { r = await GITHUB(metodo, caminho, corpo, alvo); } catch (e) { r = { status: 0, erro: String(e && e.message) }; }
  return r && typeof r === 'object' ? r : { status: 0, erro: 'sem resposta' };
}
const motivoGitHub = r => semSegredo(r.erro || ('HTTP ' + r.status + (r.json && typeof r.json.message === 'string' ? ' ' + r.json.message : ''))).slice(0, 300);
// Lista paginada inteira (até 30 páginas de 100; `campo` quando ela vem dentro de um objeto): para na 1ª página vazia. Erro ou resposta ilegível lança.
async function lerTudo(alvo, caminho, campo) {
  const itens = [];
  for (let pg = 1; pg <= 30; pg++) {
    const r = await chamarGitHub(alvo, 'GET', caminho + (caminho.includes('?') ? '&' : '?') + 'per_page=100&page=' + pg);
    const lista = campo ? r.json && r.json[campo] : r.json;
    if (r.status !== 200 || !Array.isArray(lista)) throw new Error(motivoGitHub(r));
    if (!lista.length) return itens;
    itens.push(...lista);
  }
  throw new Error('mais de 30 páginas em ' + caminho);
}
async function lerUm(gh, caminho) {
  const r = await chamarGitHub(gh, 'GET', caminho);
  if (r.status === 404) return null;
  if (r.status !== 200 || !r.json) throw new Error(motivoGitHub(r));
  return r.json;
}
// Dono/repo do origin (https://github.com/<dono>/<repo>[.git]); o host github.invalid só em modo de teste.
function repoDoOrigin() {
  let url = '';
  // A URL da config, sem insteadOf: é ela que diz qual é o repositório.
  try { url = git('config', '--get', 'remote.origin.url').trim(); } catch (e) { return null; }
  const m = /^https:\/\/(?:[^@/\s]+@)?([A-Za-z0-9.-]+)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url);
  if (!m) return null;
  const host = m[1].toLowerCase();
  if (host !== 'github.com' && !(modoTeste() && host === 'github.invalid')) return null;
  return { host, dono: m[2], repo: m[3] };
}
const caminhoRepo = gh => '/repos/' + gh.dono + '/' + gh.repo;
function ramoAtual() { try { return git('symbolic-ref', '-q', '--short', 'HEAD').trim(); } catch (e) { return ''; } }
async function prDoRamo(gh, ramo) {
  if (!ramo) return null;
  const prs = await lerTudo(gh, caminhoRepo(gh) + '/pulls?state=open&head=' + encodeURIComponent(gh.dono + ':' + ramo));
  return prs.find(p => p && p.head && p.head.ref === ramo && p.state === 'open') || null;
}
// Veredito do Codex no SHA `cabeca`, pelas TRÊS fontes (pulls/<n>/reviews, pulls/<n>/comments e issues/<n>/comments),
// só do bot de verdade (login + tipo Bot). Achado inline casa pelo original_commit_id (o commit_id é re-ancorado a cada
// push); o "sem achados" do comentário geral casa pelo "Reviewed commit:" (prefixo da cabeça); review formal pelo
// commit_id. Achado no SHA vence o "sem achados" do mesmo SHA. Falha fechada: o que não fecha é PENDENTE.
const ehCodex = u => !!u && u.login === BOT_CODEX && u.type === 'Bot';
function shaRevisado(body) { const m = /Reviewed commit:?\**\s*`?([0-9a-f]{7,40})/i.exec(String(body || '')); return m ? m[1].toLowerCase() : null; }
const resumoAchado = t => semMencao(String(t || '').replace(/!\[(P\d) Badge\]\([^)]*\)/g, '$1').split('\n').map(s => s.trim()).filter(Boolean).join(' ').slice(0, 240));
async function vereditoCodex(gh, n, cabeca) {
  const b = caminhoRepo(gh);
  const reviews = await lerTudo(gh, b + '/pulls/' + n + '/reviews');
  const inline = await lerTudo(gh, b + '/pulls/' + n + '/comments');
  const gerais = await lerTudo(gh, b + '/issues/' + n + '/comments');
  const achados = [], semAchados = [], velhos = [];
  for (const v of reviews) {
    if (!v || !ehCodex(v.user) || v.commit_id !== cabeca) continue;
    if (RE_SEM_ACHADOS.test(v.body || '')) semAchados.push(v.submitted_at); else achados.push('revisão: ' + resumoAchado(v.body));
  }
  for (const c of inline) {
    if (!c || !ehCodex(c.user) || c.original_commit_id !== cabeca) continue;
    achados.push((c.path || '?') + (c.line ? ':' + c.line : '') + ' — ' + resumoAchado(c.body));
  }
  for (const c of gerais) {
    if (!c || !ehCodex(c.user)) continue;
    const s = shaRevisado(c.body);
    if (!s) continue;
    if (!cabeca.startsWith(s)) { if (RE_SEM_ACHADOS.test(c.body)) velhos.push(s); continue; }
    // 2ª revisão do uso-normal (crítico): quem tem escrita no repo edita o comentário do bot e o autor não muda.
    // "Sem achados" de comentário editado (updated_at ≠ created_at) não conta — fica PENDENTE (falha fechada).
    const editado = c.updated_at !== undefined && c.updated_at !== c.created_at;
    if (RE_SEM_ACHADOS.test(c.body)) { if (!editado) semAchados.push(c.created_at); }
    else if (/!\[P\d Badge\]/.test(c.body)) achados.push('comentário: ' + resumoAchado(c.body));
  }
  if (achados.length) return { tipo: 'ACHADOS', achados };
  const ms = semAchados.map(t => Date.parse(t)).filter(x => Number.isFinite(x));
  if (ms.length) return { tipo: 'SEM ACHADOS', ms: Math.max(...ms), primeiro: Math.min(...ms) };
  return { tipo: 'PENDENTE', velhos };
}
// Registros em <PARECERES> (root 0600, pasta 0700), uma linha JSON por evento.
function anotarPareceres(arquivo, obj) {
  garantirPareceres();
  const a = path.join(PARECERES, arquivo);
  fs.appendFileSync(a, JSON.stringify(obj) + '\n', { mode: 0o600 });
  fs.chownSync(a, 0, 0); fs.chmodSync(a, 0o600);
}
function lerPareceres(arquivo) {
  try { return fs.readFileSync(path.join(PARECERES, arquivo), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean); }
  catch (e) { return []; }
}
// Regra da autorização (o texto já é idêntico a uma mensagem humana posterior ao "sem achados"), palavra inteira, sem
// acento e sem caixa: sem pergunta; sem negação/espera/condição; e com consentimento LIGADO AO JUNTAR deste PR —
// consentimento + palavra do juntar, ou consentimento + o nº deste PR (#N / PR N), ou o imperativo "junta/mescla".
// Um "sim"/"aprovado"/"autorizo" solto pode ser resposta a OUTRA pergunta: não junta. Citar outro PR recusa.
// "mas"/"porém" recusam (adiam ou condicionam o juntar), salvo a ressalva que só exclui outra coisa ("mas sem deploy").
const BARRA_AUTORIZACAO = ['nao', 'nem', 'nunca', 'jamais', 'espera', 'espere', 'aguarde', 'aguarda', 'ainda', 'mas', 'porem', 'antes', 'depois', 'se', 'quando', 'talvez', 'calma', 'pare'];
const CONSENTE_AUTORIZACAO = ['sim', 'pode', 'autorizo', 'autorizado', 'aprovo', 'aprovado', 'libero', 'liberado'];
const JUNTAR_AUTORIZACAO = ['juntar', 'mesclar', 'merge'];
const IMPERATIVO_AUTORIZACAO = ['junta', 'junte', 'mescla', 'mescle'];
const RESSALVA_AUTORIZACAO = /(^|[^a-z0-9])(mas|porem),? sem (o |a )?(deploy|publicar|publicacao)(?=$|[^a-z0-9])/g;
function motivoSemAprovacao(texto, numero, pergunta, desdeMs) {
  const bruto = texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (bruto.length > 300) return 'texto longo demais para uma autorização (até 300 caracteres).';
  const t = bruto.replace(RESSALVA_AUTORIZACAO, '$1');
  if (t.includes('?')) return 'é uma pergunta, não uma autorização.';
  const tem = w => new RegExp('(^|[^a-z0-9])' + w + '($|[^a-z0-9])').test(t);
  const barrada = BARRA_AUTORIZACAO.find(tem);
  if (barrada) return 'tem "' + barrada + '" (negação, espera ou condição).';
  const refs = [...t.matchAll(/(?:#|(?:^|[^a-z0-9])pr #?) ?(\d+)/g)].map(m => Number(m[1]));
  const outro = refs.find(x => x !== numero);
  if (outro !== undefined) return 'cita o PR #' + outro + ', não o #' + numero + '.';
  const consente = CONSENTE_AUTORIZACAO.some(tem), citaJuntar = JUNTAR_AUTORIZACAO.some(tem), citaPr = refs.includes(numero);
  if (!(IMPERATIVO_AUTORIZACAO.some(tem) || consente && (citaJuntar || citaPr))) return motivoRespostaCurta(bruto, numero, pergunta, desdeMs);
  return null;
}
// AUTORIZAÇÃO PRÉVIA (desenho 2026-12-20-publicar): a mensagem do Ewerton autoriza a ação DE ANTEMÃO, sem depender
// de pergunta do agente. Revisão 1 (20/12, coordenação): no lugar do saco de palavras, FORMA FECHADA — o texto inteiro
// (normalizado) tem de ser "[sim,] pode|autorizo|autorizado [a] <ação> [o PR #N][,] <condição conhecida>[.!]", ou
// "<substantivo> autorizado [o PR #N] <condição>" ("merge autorizado depois que o Codex aprovar"). Nada antes nem depois.
// verbos = palavras que citam a ação (só diagnóstico: "não cita a ação"; e revogação); forma = o começo aceito.
const ACOES_AUTORIZACAO = {
  juntar: { verbos: [...JUNTAR_AUTORIZACAO, ...IMPERATIVO_AUTORIZACAO, 'mergear'], forma: '(?:(?:pode|autorizo|autorizado)(?: a)? (?:juntar|fazer o merge|mergear)|merge autorizado)' },
  publicar: { verbos: ['publicar', 'publique', 'publica', 'publicacao', 'publicado', 'deploy', 'deployar', 'deploye'], forma: '(?:(?:pode|autorizo|autorizado)(?: a)? (?:publicar|fazer o deploy|deployar)|deploy autorizado)' },
};
// Condições conhecidas (a única coisa que a forma aceita depois da ação). Quem chama confere se estão cumpridas.
const CONDICOES_PREVIA = {
  codex: '(?:(?:so )?(?:quando|assim que|depois que|apos|se) o codex (?:passar|aprovar|liberar|der sem achados|ficar sem achados)|com o codex sem achados|depois do codex)',
  merge: '(?:(?:so )?(?:(?:depois|apos) (?:do|o) (?:merge|juntar)|(?:depois|assim) que juntar|depois de juntar))',
};
// Negações e retratações (revisão 1, C1): palavra inteira em QUALQUER parte do texto recusa a prévia (e, numa mensagem
// humana posterior, a revoga). Os prefixos pegam as flexões (proibido/proibida, cancela/cancelar, adia/adiar...).
const NEGACAO_PREVIA = /(^|[^a-z0-9])(?:n|num|nao|nunca|not|no|don['’]?t|errei|brincadeira|falso|(?:proibid|vetad|bloque|cancel|esquec|impedi|revert|adi|segur)[a-z]*)(?=$|[^a-z0-9])/;
const normalizarAutorizacao = texto => String(texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const palavraEm = (t, w) => new RegExp('(^|[^a-z0-9])' + w + '($|[^a-z0-9])').test(t);
const formaPrevia = A => new RegExp('^(?:sim,? )?' + A.forma + '(?: (?:o )?pr #?\\d+)?,? (?:(' + CONDICOES_PREVIA.codex + ')|(' + CONDICOES_PREVIA.merge + '))[ .!]*$');
// PUBLICAR na hora (Task 4): a mesma forma fechada SEM condição — "[sim,] pode publicar [o|no principal|main] [agora][.!]",
// "deploy autorizado" —, para a resposta do Ewerton à pergunta do agente. Com condição, é a prévia (forma de cima).
const formaSemCondicao = A => new RegExp('^(?:sim,? )?' + A.forma + '(?: (?:o |no )?(?:principal|main))?(?: agora)?[ .!]*$');
// lerAutorizacaoPrevia(texto, acao) → { motivo: string|null, condicoes: Set<'codex'|'merge'>, codigo, prs }.
// motivo null = o texto autoriza a ação; condicoes = a condição conhecida que ele impôs (quem chama confere se está
// cumprida; na recusa, as condições citadas em qualquer lugar). codigo: null | 'acao_desconhecida' | 'longo' |
// 'pergunta' | 'negacao' | 'sem_acao' | 'forma'. prs = números de PR citados (quem chama recusa PR de outro número).
// Só lê o TEXTO: a origem humana (humanasComHorario) é conferida por quem chama.
// op.semCondicao (PUBLICAR na hora): só a forma SEM condição vale (formaSemCondicao); condicoes volta vazio.
function lerAutorizacaoPrevia(texto, acao, op) {
  const condicoes = new Set();
  const nega = (codigo, motivo, prs) => ({ motivo, condicoes, codigo, prs: prs || [] });
  const A = Object.prototype.hasOwnProperty.call(ACOES_AUTORIZACAO, acao) ? ACOES_AUTORIZACAO[acao] : null;
  if (!A) return nega('acao_desconhecida', 'ação desconhecida para autorização prévia: ' + String(acao) + '.');
  const bruto = normalizarAutorizacao(texto);
  if (bruto.length > 300) return nega('longo', 'texto longo demais para uma autorização (até 300 caracteres).');
  // A ressalva "mas sem deploy/publicar" só sai se não excluir a PRÓPRIA ação (no publicar ela exclui: fica, e a forma recusa).
  const resto = bruto.replace(RESSALVA_AUTORIZACAO, (m, antes, _mas, _art, objeto) => A.verbos.includes(objeto) ? m : antes).replace(/[\s,;]+$/, '').trim();
  for (const nome of Object.keys(CONDICOES_PREVIA)) if (new RegExp('(^|[^a-z0-9])' + CONDICOES_PREVIA[nome] + '(?=$|[^a-z0-9])').test(resto)) condicoes.add(nome);
  const prs = [...resto.matchAll(/(?:#|(?:^|[^a-z0-9])pr #?) ?(\d+)/g)].map(m => Number(m[1]));
  if (resto.includes('?')) return nega('pergunta', 'é uma pergunta, não uma autorização.', prs);
  const neg = NEGACAO_PREVIA.exec(resto);
  if (neg) return nega('negacao', 'tem "' + neg[0].trim() + '" (negação ou retratação).', prs);
  if (!A.verbos.some(w => palavraEm(resto, w))) return nega('sem_acao', 'não cita ' + (acao === 'juntar' ? 'juntar/merge' : 'publicar/deploy') + '.', prs);
  if (op && op.semCondicao) return formaSemCondicao(A).test(resto) ? { motivo: null, condicoes: new Set(), codigo: null, prs } :
    nega('forma', 'fora da forma fechada da autorização na hora (ex.: "pode ' + (acao === 'juntar' ? 'juntar' : 'publicar') + '", sem condição nem mais nada).', prs);
  const m = formaPrevia(A).exec(resto);
  if (!m) return nega('forma', 'fora da forma fechada da autorização prévia (ex.: "pode ' + (acao === 'juntar' ? 'juntar' : 'publicar') + ' o PR #N quando o Codex passar": nada além da ação, do PR e da condição conhecida).', prs);
  return { motivo: null, condicoes: new Set([m[1] !== undefined ? 'codex' : 'merge']), codigo: null, prs };
}
// Revogação (revisão 1, I3): mensagem humana POSTERIOR à prévia que tenha negação/retratação, palavra da
// BARRA_AUTORIZACAO (espera, ainda, mas...) ou cite juntar/merge/PR invalida a prévia (quem chama exclui o texto idêntico).
const CITA_JUNTAR_PREVIA = [...ACOES_AUTORIZACAO.juntar.verbos, 'pr'];
function revogaPrevia(texto) {
  const t = normalizarAutorizacao(texto);
  return NEGACAO_PREVIA.test(t) || BARRA_AUTORIZACAO.some(w => palavraEm(t, w)) || CITA_JUNTAR_PREVIA.some(w => palavraEm(t, w));
}
// PUBLICAR: a mesma revogação, com publicar/deploy no lugar de juntar/merge/PR.
function revogaPreviaPublicar(texto) {
  const t = normalizarAutorizacao(texto);
  return NEGACAO_PREVIA.test(t) || BARRA_AUTORIZACAO.some(w => palavraEm(t, w)) || ACOES_AUTORIZACAO.publicar.verbos.some(w => palavraEm(t, w));
}
// Regra (b), 18/12 (coordenadora): consentimento CURTO (sim/pode/ok/manda...; até 40 caracteres; sem negação, "mas",
// pergunta nem condição — aqui o "mas sem deploy" não é ressalva aceita) vale quando responde DIRETAMENTE à pergunta
// do agente: o último texto dele antes DESTA mensagem humana (sem outra humana no meio), feito depois do "sem
// achados", terminando em pergunta que nomeia o juntar e o PR #N deste PR, sem citar outro PR em lugar nenhum.
const CURTO_AUTORIZACAO = ['sim', 'pode', 'ok', 'okay', 'claro', 'certo', 'manda', 'positivo', 'isso', 'fechado', 'vai', 'bora', 'segue', 'beleza', 'blz', 'perfeito', 'autorizo', 'autorizado', 'aprovo', 'aprovado', 'libero', 'liberado'];
// Pares que consentem juntos (cada par conta como uma palavra); soltos, "ver", "ir", "bom", "fazer"... não consentem.
const PARES_CURTO_AUTORIZACAO = ['manda ver', 'pode ir', 'por favor', 'pode mandar', 'pode seguir', 'pode fazer', 'ta bom'];
// "#N" depois destas palavras não é número de PR ("comentário #3", "item #2").
const NAO_PR_ANTES = ['comentario', 'comentarios', 'item', 'itens', 'passo', 'linha', 'issue', 'tarefa'];
function motivoRespostaCurta(bruto, numero, pergunta, desdeMs) {
  const nao = 'não autoriza o juntar deste PR (um "sim" solto só vale como resposta direta à sua pergunta "posso juntar o PR #' + numero + ' no principal?", feita depois do "sem achados" e sem nada seu entre ela e a resposta; fora disso, a resposta precisa citar o juntar ou o PR #' + numero + ').';
  if (bruto.length > 40) return nao;
  const pares = PARES_CURTO_AUTORIZACAO.map(par => par.replace(' ', ''));
  const juntos = PARES_CURTO_AUTORIZACAO.reduce((s, par) => s.replace(new RegExp('(^|[^a-z0-9])' + par + '(?=$|[^a-z0-9])', 'g'), '$1' + par.replace(' ', '')), bruto);
  const palavras = juntos.split(/[^a-z0-9]+/).filter(Boolean);
  if (!palavras.length || !palavras.every(w => CURTO_AUTORIZACAO.includes(w) || pares.includes(w))) return nao;
  if (!pergunta || !(Number.isFinite(pergunta.ms) && pergunta.ms > desdeMs)) return nao;
  const p = pergunta.texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[*_`>#\s]+$/, '').replace(/\s+/g, ' ').trim();
  // Depois do "?" pode vir só espaço, emoji ou parênteses curtos (até 40 caracteres); o que estiver nos parênteses
  // passa pelas mesmas barreiras da última frase.
  const fim = p.match(/\?((?:\s|\p{Extended_Pictographic}|\uFE0F|\u200D|\([^()?]{1,40}\))*)$/u);
  if (!fim) return nao;
  const corpo = p.slice(0, p.length - fim[1].length);
  const parenteses = [...fim[1].matchAll(/\(([^()]*)\)/g)].map(m => m[1]).join(' ');
  const ultima = corpo.slice(0, -1).split(/[.!?\n]/).pop();
  // Outro PR citado em qualquer lugar recusa: "PR 8", "PR #8" ou "#8" isolado. Não é PR: "## 2" (título markdown)
  // nem "#N" logo depois de uma palavra de NAO_PR_ANTES ("comentário #3").
  const refsP = [...p.matchAll(/(?:^|[^a-z0-9])pr #? ?(\d+)/g)].map(m => Number(m[1]))
    .concat([...p.matchAll(/(?:^|([a-z0-9]+)[^a-z0-9#]*|[^#a-z0-9])#(\d+)/g)].filter(m => !NAO_PR_ANTES.includes(m[1])).map(m => Number(m[2])));
  if (refsP.some(x => x !== numero)) return nao;
  if (!/(^|[^a-z0-9])juntar($|[^a-z0-9])/.test(ultima) || !new RegExp('(^|[^a-z0-9])pr #?' + numero + '($|[^0-9])').test(ultima)) return nao;
  // Destino nomeado: "principal" ou o ramo alvo da config (o mesmo do juntar).
  const destinos = ['principal'].concat(cfgAlvo() ? [String(cfgAlvo()).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')] : []);
  if (!destinos.some(d => new RegExp('(^|[^a-z0-9])' + d + '($|[^a-z0-9])').test(ultima))) return nao;
  // A última frase da pergunta não pode negar, adiar ou condicionar (as barreiras da resposta) nem oferecer alternativa.
  const temP = w => new RegExp('(^|[^a-z0-9])' + w + '($|[^a-z0-9])').test(ultima + ' ' + parenteses);
  if (BARRA_AUTORIZACAO.some(temP)) return nao;
  if (temP('ou')) return nao;
  return null;
}
// Suíte inteira no HEAD (a mesma do juntar): devolve { falhos, saidas }.
async function suiteNoHead() {
  const testes = git('ls-files', '-z', '--', cfgPastas().testes).split('\0').filter(f => f.endsWith(cfgPastas().sufixo));
  const falhos = []; let saidas = '';
  for (const t of testes) {
    const r = await comoBalcao(comandoTeste(t));
    if (r.codigo !== 0) { falhos.push(t); saidas += '--- ' + t + ' (saída ' + r.codigo + ')\n' + r.saida + '\n'; }
  }
  return { falhos, saidas, total: testes.length };
}
const PROX_AVISAR = ' Próximo passo: avise o coordenador (mcp__balcao__avisar_coordenador).';
// GitHub fora do ar no publicar: nada rodou e a autorização não foi gasta, então não se pede outra ao Ewerton.
const TENTAR_DE_NOVO = ' Próximo passo: tente de novo em alguns minutos, chamando mcp__balcao__publicar com a mesma autorização (ela não foi gasta; não peça outra). Se continuar assim, avise o coordenador (mcp__balcao__avisar_coordenador).';
async function abrirPr() {
  const ramo = ramoAtual();
  if (!RE_TRABALHO.test(ramo)) return recusaS('fora_do_trabalho — o PR sai de um ramo trabalho/<assunto> (ramo atual: ' + (ramo || 'HEAD destacado') + '). Próximo passo: mcp__balcao__ramo com nome trabalho/<assunto>.');
  const H = git('rev-parse', 'HEAD').trim();
  let remoto = '';
  try { remoto = git('rev-parse', '-q', '--verify', 'refs/remotes/origin/' + ramo).trim(); } catch (e) { /* nunca enviado */ }
  if (remoto !== H) return recusaS('nao_enviado — o GitHub ainda não tem o HEAD ' + H + ' de ' + ramo + '. Próximo passo: mcp__balcao__enviar, depois abrir_pr de novo.');
  const gh = repoDoOrigin();
  if (!gh) return recusaS('sem_github — o origin não é https://github.com/<dono>/<repo>; o PR não tem para onde ir.' + PROX_AVISAR);
  const s = await suiteNoHead();
  if (s.falhos.length) return recusaS('suite_falhou — no HEAD ' + H + ' falharam: ' + s.falhos.join(', ') + '. Nada foi ao GitHub. Próximo passo: corrija pelo método (registrar_red/registrar_green), envie (mcp__balcao__enviar) e chame abrir_pr de novo.\n' + s.saidas.slice(-3000));
  const b = caminhoRepo(gh);
  let pr;
  try { pr = await prDoRamo(gh, ramo); } catch (e) { return recusaS('github_indisponivel — não consegui ler os PRs (' + e.message + '). Próximo passo: chame abrir_pr de novo em alguns minutos.'); }
  let aberto = false;
  if (!pr) {
    // Pronto, não rascunho: pela API REST um rascunho não vira "pronto" (só pelo GraphQL) e o merge de rascunho é
    // recusado; quem segura o ramo principal é o juntar_principal (Codex sem achados + autorização do Ewerton).
    const r = await chamarGitHub(gh, 'POST', b + '/pulls', { title: semMencao('Sessão: ' + ramo), head: ramo, base: cfgAlvo(), body: semMencao(CORPO_PR), draft: false });
    if (r.status !== 201 || !r.json || !Number.isInteger(r.json.number)) return recusaS('pr_falhou — o GitHub não abriu o PR de ' + ramo + ' para ' + cfgAlvo() + ': ' + motivoGitHub(r) + '. Próximo passo: chame abrir_pr de novo; se repetir, avise o coordenador (mcp__balcao__avisar_coordenador).');
    pr = r.json; aberto = true;
  }
  if (!pr.base || pr.base.ref !== cfgAlvo()) return recusaS('pr_fora_do_alvo — o PR #' + pr.number + ' de ' + ramo + ' aponta para ' + (pr.base && pr.base.ref) + ', não para o alvo da config (' + cfgAlvo() + ').' + PROX_AVISAR);
  if (!pr.head || pr.head.sha !== H) return recusaS('cabeca_diferente — o PR #' + pr.number + ' ainda mostra a cabeça ' + (pr.head && pr.head.sha) + ', não o HEAD enviado ' + H + '. Próximo passo: espere alguns segundos e chame abrir_pr de novo.');
  const jaPedido = lerPareceres('pr_pedidos.jsonl').some(x => x.pr === pr.number && x.sha === H);
  if (!jaPedido) {
    const r = await chamarGitHub(gh, 'POST', b + '/issues/' + pr.number + '/comments', { body: PEDIDO_REVISAO }, true);
    if (r.status !== 201) return recusaS('pedido_revisao_falhou — PR #' + pr.number + ' ' + (aberto ? 'aberto' : 'existente') + ', mas o pedido de revisão ao Codex no ' + H + ' falhou: ' + motivoGitHub(r) + '. Próximo passo: chame abrir_pr de novo.');
    anotarPareceres('pr_pedidos.jsonl', { data: new Date().toISOString(), pr: pr.number, sha: H, ramo });
  }
  return okS('PR #' + pr.number + ' (' + (aberto ? 'aberto agora' : 'já existia') + '): ' + ramo + ' → ' + cfgAlvo() + ', cabeça ' + H + '. Revisão do Codex ' +
    (jaPedido ? 'já pedida neste SHA' : 'pedida neste SHA') + ' (suíte: ' + s.total + ' arquivo(s) de teste passaram). Próximo passo: mcp__balcao__estado_pr até sair PENDENTE.');
}
async function estadoPr() {
  const ramo = ramoAtual();
  const gh = repoDoOrigin();
  if (!gh) return okS('PENDENTE — o origin não é um repositório do GitHub; não há PR para ler.' + PROX_AVISAR);
  let pr, v;
  try { pr = await prDoRamo(gh, ramo); } catch (e) { return okS('PENDENTE — não consegui ler o GitHub (' + e.message + '). Próximo passo: chame estado_pr de novo em alguns minutos.'); }
  if (!pr) return okS('PENDENTE — não há PR aberto do ramo ' + (ramo || '(HEAD destacado)') + '. Próximo passo: mcp__balcao__abrir_pr.');
  const H = pr.head && pr.head.sha;
  try { v = await vereditoCodex(gh, pr.number, H); } catch (e) { return okS('PENDENTE — PR #' + pr.number + ': não consegui ler o GitHub (' + e.message + '). Próximo passo: chame estado_pr de novo em alguns minutos.'); }
  if (v.tipo === 'ACHADOS') return okS('ACHADOS no ' + H + ' — PR #' + pr.number + ':\n' + v.achados.map(a => '- ' + a).join('\n') +
    '\nPróximo passo: corrija pelo método (registrar_red/registrar_green), envie (mcp__balcao__enviar) e peça nova revisão (mcp__balcao__abrir_pr).');
  if (v.tipo === 'SEM ACHADOS') return okS('SEM ACHADOS no ' + H + ' — PR #' + pr.number + ' (' + ramo + ' → ' + pr.base.ref + '), Codex em ' + new Date(v.ms).toISOString() +
    '. Próximo passo: peça ao Ewerton, na conversa, a autorização para juntar e chame mcp__balcao__juntar_principal com o texto dele, igual.');
  return okS('PENDENTE — PR #' + pr.number + ', cabeça ' + H + ': o Codex ainda não respondeu neste SHA' + (v.velhos.length ? ' (o último "sem achados" é do ' + v.velhos[v.velhos.length - 1] + ', um SHA antigo)' : '') +
    '. Próximo passo: espere e chame estado_pr de novo; se a cabeça mudou sem pedido, chame mcp__balcao__abrir_pr.');
}
// P1c: quem move o alvo é um push do merge M, montado aqui com a árvore testada e os pais [ponta, H]. Ele só entra se o alvo
// ainda for exatamente a ponta decidida (--force-with-lease com o SHA): alvo que andou ou recuou é recusado. M desce da
// ponta, então o que entra é sempre avanço direto.
// P1d: a proteção é lida no GitHub ANTES. Alvo protegido, com ou sem verificações obrigatórias, ou proteção ilegível:
// recusa, sem tentar o push (uma credencial de administrador passaria por cima da proteção). Não há outra rota: o merge
// pela API não aceita "só se a ponta for esta", então juntaria sobre uma ponta que ninguém conferiu.
const ESPERA_MARCA_MS = modoTeste() ? 20 : 2000;
// Qualquer regra ativa no ramo conta como proteção; leitura que falha lança.
async function lerProtecao(gh) {
  const ramo = encodeURIComponent(cfgAlvo()), b = await chamarGitHub(gh, 'GET', caminhoRepo(gh) + '/branches/' + ramo);
  if (b.status !== 200 || !b.json || typeof b.json.protected !== 'boolean') throw new Error(motivoGitHub(b));
  return { b, regras: await lerTudo(gh, caminhoRepo(gh) + '/rules/branches/' + ramo) };
}
async function alvoProtegido(gh) {
  return temProtecao(await lerProtecao(gh));
}
const temProtecao = ({ b, regras }) => b.json.protected || regras.length > 0;
// As verificações obrigatórias do alvo, da proteção clássica e das regras do repositório: [{ nome, app }] (app vazio = qualquer origem).
function verificacoesObrigatorias({ b, regras }) {
  const c = (b.json.protection || {}).required_status_checks || {}, lista = [];
  if (c.enforcement_level !== 'off') for (const nome of c.contexts || []) lista.push({ nome, app: ((c.checks || []).find(k => k.context === nome) || {}).app_id });
  for (const r of regras) if (r.type === 'required_status_checks') for (const k of r.parameters.required_status_checks) lista.push({ nome: k.context, app: k.integration_id });
  return lista;
}
// I1: a decisão demora; logo antes de mover, o PR ainda tem de estar aberto, pronto, com a mesma base e a mesma cabeça.
async function conferirPrAgora(gh, n, H, ponta) {
  const alvo = cfgAlvo(), r = await chamarGitHub(gh, 'GET', caminhoRepo(gh) + '/pulls/' + n), a = r.status === 200 && r.json;
  const recusaPr = (m, passo) => recusaDecisao('pr_mudou', m + '. Nada juntado: ' + alvo + ' continua em ' + ponta + '. Próximo passo: ' + passo);
  if (!a) recusaPr('não consegui reler o PR #' + n + ' antes de juntar (' + motivoGitHub(r) + ')', 'chame mcp__balcao__juntar_principal de novo em alguns minutos.');
  if (a.state !== 'open') recusaPr('o PR #' + n + ' não está mais aberto', 'pergunte ao Ewerton se ele ainda quer juntar; se sim, chame mcp__balcao__abrir_pr.');
  if (a.draft !== false) recusaPr('o PR #' + n + ' está como rascunho', 'pergunte ao Ewerton se ele ainda quer juntar; se sim, tire o PR do rascunho e chame mcp__balcao__juntar_principal de novo.');
  if (!a.base || a.base.ref !== alvo) recusaPr('o PR #' + n + ' não aponta mais para ' + alvo, 'volte a base do PR para ' + alvo + ' e chame mcp__balcao__juntar_principal de novo.');
  if (!a.head || a.head.sha !== H) recusaPr('a cabeça do PR #' + n + ' não é mais ' + H, 'chame mcp__balcao__enviar e mcp__balcao__abrir_pr (nova revisão e nova autorização).');
}
// Devolve o SHA do merge que está no alvo; senão lança a Recusa. Quem confere pais e árvore é quem chama.
async function moverAlvo(gh, pr, ponta, H, arvore, titulo) {
  const alvo = cfgAlvo(), andou = agora => recusaDecisao('alvo_andou', alvo + ' andou durante a conferência (estava em ' + ponta + ', agora em ' + agora + '). Nada juntado. Próximo passo: chame mcp__balcao__juntar_principal de novo, com a mesma autorização; ele confere sobre a ponta nova.');
  const protegido = m => recusaDecisao('alvo_protegido', m + ' Nada juntado: o balcão não mexeu em ' + alvo + ' (ponta conferida: ' + ponta + ').' + PROX_AVISAR);
  let fechado; try { fechado = await alvoProtegido(gh); } catch (e) { protegido('não consegui ler no GitHub a proteção de ' + alvo + ' (' + semSegredo(String(e && e.message)).slice(0, 200) + '); sem ela o balcão não junta.'); }
  if (fechado) protegido('o trabalho foi conferido e está pronto no PR #' + pr.number + ' (' + H + '), mas a trava ainda não junta sozinha em ramo protegido: o GitHub não garante que o ramo principal não mudou no meio. O clique para juntar no GitHub é do Ewerton, em "Create a merge commit" (squash e rebase quebram a corrente).');
  await conferirPrAgora(gh, pr.number, H, ponta);
  const M = git('commit-tree', arvore, '-p', ponta, '-p', H, '-m', titulo).trim();
  const r = await executarAssincrono(BIN.git, ['-C', raiz(), ...GIT_SEGURO, 'push', '--porcelain', '--no-follow-tags', '--force-with-lease=refs/heads/' + alvo + ':' + ponta, 'origin', M + ':refs/heads/' + alvo],
    { encoding: 'utf8', timeout: TEMPO_ENVIAR_MS, killSignal: 'SIGTERM', matarApos: 5000, maxBuffer: 1024 * 1024 });
  if (!r.error && r.status === 0) return M;
  // A resposta do push pode se perder no caminho: quem diz o que aconteceu é o alvo relido.
  const saida = semSegredo(((r.stdout || '') + '\n' + (r.stderr || '')).trim()).slice(-600);
  let agora; try { agora = await buscarAlvo(alvo); }
  catch (e) { recusaDecisao('push_incerto', 'o push do merge ' + M + ' para ' + alvo + ' falhou e não consegui reler ' + alvo + ', então não sei se ele entrou: ' + saida + '\nPróximo passo: tente de novo em alguns minutos.'); }
  if (git('rev-list', '-n', '1', M, '--not', agora).trim() === '') return M;
  if (agora !== ponta) andou(agora);
  recusaDecisao('push_falhou', 'o push do merge para ' + alvo + ' foi recusado: ' + saida + '\nNada juntado: ' + alvo + ' continua em ' + ponta + '. Próximo passo: tente de novo em alguns minutos; se repetir, avise o coordenador (mcp__balcao__avisar_coordenador).');
}
// O GitHub marca o PR como juntado sozinho quando a cabeça dele entra no alvo (leva alguns segundos).
async function prMarcado(gh, n) {
  for (let i = 0; i < 5; i++) {
    if (i) await new Promise(f => setTimeout(f, ESPERA_MARCA_MS));
    const r = await chamarGitHub(gh, 'GET', caminhoRepo(gh) + '/pulls/' + n);
    if (r.status === 200 && r.json && (r.json.merged === true || r.json.merged_at)) return true;
  }
  return false;
}
async function juntarPrincipal(args, ctx) {
  const usados = [];
  try { return await juntarCom(usados, args, ctx); } finally { for (const x of usados) x.fim(); }
}
async function juntarCom(usados, args, ctx) {
  const ramo = ramoAtual();
  if (!RE_TRABALHO.test(ramo)) return recusaS('fora_do_trabalho — o juntar_principal junta o PR do ramo trabalho/<assunto> atual (ramo atual: ' + (ramo || 'HEAD destacado') + '). Próximo passo: mcp__balcao__ramo para o ramo do PR.');
  const gh = repoDoOrigin();
  if (!gh) return recusaS('sem_github — o origin não é https://github.com/<dono>/<repo>.' + PROX_AVISAR);
  let pr;
  try { pr = await prDoRamo(gh, ramo); } catch (e) { return recusaS('github_indisponivel — não consegui ler os PRs (' + e.message + '). Próximo passo: chame juntar_principal de novo em alguns minutos.'); }
  if (!pr) return recusaS('sem_pr — não há PR aberto de ' + ramo + '. Próximo passo: mcp__balcao__abrir_pr.');
  if (!pr.base || pr.base.ref !== cfgAlvo()) return recusaS('pr_fora_do_alvo — o PR #' + pr.number + ' aponta para ' + (pr.base && pr.base.ref) + ', não para o alvo da config (' + cfgAlvo() + '). Nada juntado.' + PROX_AVISAR);
  const H = pr.head && pr.head.sha;
  const local = git('rev-parse', 'HEAD').trim();
  if (H !== local) return recusaS('cabeca_diferente — o PR #' + pr.number + ' está no ' + H + ' e o HEAD local é ' + local + '. Nada juntado. Próximo passo: mcp__balcao__enviar, mcp__balcao__abrir_pr (nova revisão) e nova autorização.');
  let v;
  try { v = await vereditoCodex(gh, pr.number, H); } catch (e) { return recusaS('codex_pendente — não consegui ler o veredito do Codex (' + e.message + '). Nada juntado. Próximo passo: mcp__balcao__estado_pr.'); }
  if (v.tipo === 'ACHADOS') return recusaS('codex_com_achados — o Codex achou ' + v.achados.length + ' ponto(s) no ' + H + '. Nada juntado. Próximo passo: mcp__balcao__estado_pr (lista), corrija pelo método, envie e mcp__balcao__abrir_pr.');
  if (v.tipo !== 'SEM ACHADOS') return recusaS('codex_pendente — o Codex não está sem achados no SHA atual ' + H + '. Nada juntado. Próximo passo: mcp__balcao__estado_pr até sair SEM ACHADOS.');
  const aut = args && typeof args.autorizacao === 'string' ? args.autorizacao.trim() : '';
  if (!aut) return recusaS('autorizacao_ausente — autorizacao: copie o texto que o Ewerton digitou autorizando juntar o PR #' + pr.number + '. Próximo passo: peça a autorização a ele na conversa.');
  let humanas;
  try { humanas = humanasComHorario(ctx && ctx.transcript); } catch (e) { return recusaS('autorizacao_nao_encontrada — não consegui ler a conversa da sessão (' + String(e && e.message).slice(0, 200) + '). Nada juntado.' + PROX_AVISAR); }
  const iguais = humanas.filter(h => h.texto === aut);
  if (!iguais.length) return recusaS('autorizacao_nao_encontrada — o texto não é idêntico a nenhuma mensagem que o Ewerton digitou nesta conversa (notificação, outra sessão, ajudante e resultado de ferramenta não valem). Nada juntado. Próximo passo: peça a autorização ao Ewerton e copie o texto dele, igual.');
  const depois = iguais.filter(h => Number.isFinite(h.ms) && h.ms > v.ms);
  // NA HORA: vale a 1ª mensagem humana (igual e posterior) que autoriza; a pergunta é a DESTA mensagem, não do texto igual.
  const motivos = depois.map(h => motivoSemAprovacao(aut, pr.number, h.pergunta, v.ms));
  const naHora = motivos.includes(null);
  // PRÉVIA (desenho 2026-12-20-publicar): se nenhuma humana igual passa na hora, a mensagem (de qualquer horário; as
  // iguais têm o mesmo texto) vale se autoriza o juntar condicionando ao Codex. A condição "Codex" já está cumprida
  // (só se chega aqui com SEM ACHADOS no SHA atual); "depois do merge" não pode estar (o merge é o que se pede).
  // Sem condição, mensagem anterior ao "sem achados" continua recusada (autorizacao_anterior): ela não viu o Codex.
  // Revisão 1: só mensagem com horário (M3); vale UMA vez (I2); sem número de PR, só depois da última juntada da
  // sessão (I2); mensagem humana posterior que negue, peça espera ou cite juntar/merge/PR a revoga (I3).
  let previa = null, porquePrevia = '';
  if (!naHora) {
    const p = lerAutorizacaoPrevia(aut, 'juntar');
    const outroPr = p.prs.find(x => x !== pr.number);
    porquePrevia = p.motivo || (outroPr !== undefined ? 'cita o PR #' + outroPr + ', não o #' + pr.number + '.' : '');
    if (!porquePrevia && p.condicoes.has('merge')) return recusaS('condicao_nao_cumprida — a autorização "' + aut + '" é para DEPOIS do merge, e o merge é o que o juntar_principal faria. Nada juntado. Próximo passo: peça ao Ewerton a autorização para juntar o PR #' + pr.number + '; a resposta dele vale como vier.');
    const comHora = iguais.filter(h => Number.isFinite(h.ms));
    if (!porquePrevia && !comHora.length) porquePrevia = 'a mensagem não tem horário na conversa (sem horário não dá para saber se veio antes ou depois de outra juntada).';
    if (!porquePrevia && p.condicoes.has('codex')) previa = comHora[comHora.length - 1];
    else if (!porquePrevia) porquePrevia = 'não condiciona ao Codex (ex.: "pode juntar quando o Codex passar").';
    if (!previa && p.codigo === 'sem_acao' && p.condicoes.size) return recusaS('autorizacao_previa_sem_acao — a autorização prévia "' + aut + '" não cita juntar/merge (publicar/deploy não autoriza juntar). Nada juntado. Próximo passo: pergunte ao Ewerton se pode juntar o PR #' + pr.number + ' no principal; a resposta dele vale como vier.');
    if (previa) {
      const em = Number.isFinite(previa.ms) ? new Date(previa.ms).toISOString() : null;
      const log = lerPareceres('juntar_principal.jsonl');
      const usada = log.find(x => x.jeito === 'previa' && x.autorizacao === aut && x.autorizacao_em === em);
      if (usada) return recusaS('autorizacao_previa_ja_usada — a autorização prévia "' + aut + '" (' + em + ') já juntou o PR #' + usada.pr + ' em ' + usada.data + '; a prévia vale uma vez. Nada juntado. Próximo passo: pergunte ao Ewerton se pode juntar o PR #' + pr.number + ' no principal; a resposta dele vale como vier.');
      const sessao = (ctx && ctx.sessao) || null;
      const juntadas = log.filter(x => x.sessao === sessao && Number.isFinite(Date.parse(x.data))).sort((a, b) => Date.parse(a.data) - Date.parse(b.data));
      const ultima = juntadas[juntadas.length - 1];
      const vencida = !p.prs.length && ultima && !(previa.ms > Date.parse(ultima.data));
      if (vencida) return recusaS('autorizacao_previa_vencida — a autorização prévia "' + aut + '" não cita o número do PR e é anterior à última juntada desta sessão (PR #' + ultima.pr + ' em ' + ultima.data + '): pode ter sido para aquele PR. Nada juntado. Próximo passo: pergunte ao Ewerton se pode juntar o PR #' + pr.number + ' no principal; a resposta dele vale como vier.');
      const revoga = humanas.slice(humanas.indexOf(previa) + 1).find(h => h.texto !== aut && revogaPrevia(h.texto));
      if (revoga) return recusaS('autorizacao_previa_revogada — depois da autorização prévia "' + aut + '" o Ewerton escreveu "' + String(revoga.texto).slice(0, 120) + '" (negação, espera ou menção a juntar/merge/PR), e isso a invalida. Nada juntado. Próximo passo: pergunte ao Ewerton se pode juntar o PR #' + pr.number + ' no principal; a resposta dele vale como vier.');
    }
  }
  if (!naHora && !previa && !depois.length) return recusaS('autorizacao_anterior — a mensagem do Ewerton não é posterior ao "sem achados" do Codex no ' + H + ' (' + new Date(v.ms).toISOString() + '), e como autorização prévia não vale: ' + porquePrevia + ' Nada juntado. Próximo passo: mostre o estado_pr ao Ewerton e peça a autorização de novo.');
  const semAprov = naHora || previa ? null : motivos[motivos.length - 1];
  if (semAprov) return recusaS('autorizacao_sem_aprovacao — ' + semAprov + ' Nada juntado. Próximo passo: na conversa, pergunte ao Ewerton se pode juntar o PR #' + pr.number + ' no principal; a resposta dele vale como vier (sem ditar frase). Chame de novo com o texto dele, igual.');
  // v10 D6: a decisão comum, sobre a árvore que o merge vai produzir com a ponta atual do alvo (que pode ter andado).
  let x, arvore, sessoes;
  try {
    x = await intervalo(H); usados.push(x);
    const dono = umaVez(() => donoDaCredencial(gh));
    // P1a: nada se move sobre um alvo que não foi conferido. O merge sairia sem prova, então a recusa vem antes de tudo.
    let fora; try { fora = await foraDaCorrente(gh, x.ponta, x.config.cfg.desde, x.deps.git, dono); } catch (e) { if (e.token) throw e; recusaDecisao('github_indisponivel', 'não consegui ler as provas dos merges de ' + cfgAlvo() + ': ' + String(e && e.message)); }
    if (fora) return recusaS('corrente_quebrada — estes commits entraram em ' + cfgAlvo() + ' sem conferência do juntar_principal:\n' + fora + '\nNada juntado: ' + cfgAlvo() + ' continua em ' + x.ponta + '.' +
      (x.config.cfg.desde === undefined ? '\nSe é a primeira junção deste projeto, isso é esperado: falta marcar o ponto de partida.' : '') + consertoDaCorrente(x.ponta) + ' Depois, chame mcp__balcao__juntar_principal de novo.');
    try { arvore = x.deps.git('merge-tree', '--write-tree', x.ponta, H).trim(); } catch (e) { recusaDecisao('conflito', 'o PR #' + pr.number + ' não junta com ' + cfgAlvo() + ' ' + x.ponta + ' sem conflito'); }
    // A árvore também precisa existir na raiz, para o commit do merge; lá um driver do .git local poderia mudar o resultado.
    let local = ''; try { local = git('merge-tree', '--write-tree', x.ponta, H).trim(); } catch (e) { /* diferente: recusa */ }
    if (local !== arvore) recusaDecisao('juncao_adulterada', 'o .git desta máquina muda a junção automática com ' + cfgAlvo() + ' (driver de merge, atributo ou refs/replace)');
    ({ sessoes } = await require('./entregar').decidir(x.deps, { ...x, provaEm: provasDoRamo(gh, x.deps.git, dono), arvore }));
  } catch (e) {
    return recusaS((e.token || 'erro_interno') + ' — ' + semSegredo(String(e.detalhe || (e && e.message))).slice(0, 1500) + '. Nada juntado. Próximo passo: corrija, chame mcp__balcao__enviar (ele diz o que falta) e peça o juntar de novo.');
  }
  let M; try { M = await moverAlvo(gh, pr, x.ponta, H, arvore, semMencao('JUNTAR PRINCIPAL: PR #' + pr.number + ' (' + ramo + ')')); }
  catch (e) { return recusaS((e.token || 'erro_interno') + ' — ' + semSegredo(String(e.detalhe || (e && e.message))).slice(0, 1500)); }
  // A prova do merge só vale se ele é mesmo o que foi conferido: mesmos pais e mesma árvore.
  let semProva = '';
  try {
    await buscarAlvo(cfgAlvo());
    if (git('rev-list', '--parents', '-n', '1', M).trim() !== [M, x.ponta, H].join(' ') || git('rev-parse', M + '^{tree}').trim() !== arvore) throw new Error('o merge não é o que foi conferido (' + cfgAlvo() + ' andou durante a conferência)');
  } catch (e) { semProva = semSegredo(String(e.detalhe || e.message)).slice(0, 900); }
  const prova = !semProva;
  if (prova) try { await gravarProva(gh, provaDe('merge', x, sessoes, M)); } catch (e) { semProva = 'só no registro desta máquina: ' + semSegredo(String(e && e.message)).slice(0, 300); }
  const reg = { data: new Date().toISOString(), pr: pr.number, sha: H, merge: M, prova, base: cfgAlvo(), ramo, autorizacao: aut,
    jeito: previa ? 'previa' : 'na_hora',
    autorizacao_em: previa ? (Number.isFinite(previa.ms) ? new Date(previa.ms).toISOString() : null) : new Date(depois[depois.length - 1].ms).toISOString(), codex_em: new Date(v.ms).toISOString(), sessao: (ctx && ctx.sessao) || null };
  let aviso = semProva ? '\nPROVA DO MERGE NÃO GRAVADA: ' + semProva + (prova ? '' : '\nO publicar vai recusar este merge, e a próxima junção também fica barrada.' + consertoDaCorrente(M)) : '';
  if (!await prMarcado(gh, pr.number)) aviso += '\nAVISO: o merge está em ' + cfgAlvo() + ', mas o GitHub ainda não marcou o PR #' + pr.number + ' como juntado. Confira em alguns minutos com mcp__balcao__github; se continuar aberto, avise o coordenador.';
  try { anotarPareceres('juntar_principal.jsonl', reg); } catch (e) { aviso += '\nAVISO: o registro em <PARECERES>/juntar_principal.jsonl falhou (' + String(e && e.message).slice(0, 200) + ').'; }
  return okS('JUNTADO: PR #' + pr.number + ' (' + ramo + ' → ' + cfgAlvo() + ') no ' + H + '; merge ' + M + '. Autorização' + (previa ? ' prévia' : '') + ': "' + aut + '".' + aviso);
}

// ---------- PUBLICAR (desenho 2026-12-20-publicar, pedido do Ewerton) ----------
// Só o principal. Roda o `deploy` da config (argv, sem shell) na raiz, como o usuário sem privilégio (nunca código do
// projeto como root), SÓ: no ramo alvo, sem mudança pendente e com o HEAD igual ao origin/<alvo> recém-buscado — e com
// a autorização do Ewerton: NA HORA (mensagem humana, depois do merge/commit do HEAD, respondendo à pergunta do agente
// sobre publicar) ou PRÉVIA (forma fechada de lerAutorizacaoPrevia(…, 'publicar'); a condição "Codex"/"merge" só se
// cumpre com uma linha do juntar_principal.jsonl com merge === HEAD). Cada autorização publica uma vez (deploy com
// código 0). Não faz push, merge nem commit. Registra cada execução em <PARECERES>/publicar.jsonl.
const SEGREDOS = (modoTeste() && process.env.BALCAO_SEGREDOS) || '/etc/balcao/segredos';
const TEMPO_DEPLOY_MS = (modoTeste() && Number(process.env.BALCAO_TEMPO_DEPLOY_MS)) || 15 * 60 * 1000;
// Rede e certificados do deploy: só estas variáveis do processo do balcão passam ao deploy (se existirem).
const REDE_DEPLOY = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'];
// Segredos do deploy: <SEGREDOS>/<config>.env. Sem arquivo, roda sem. Se existe: arquivo comum (link não), do root,
// sem acesso de grupo nem de outros — senão segredo_inseguro. Linhas CHAVE=valor (# e vazias ignoradas; aspas
// externas retiradas); linha fora disso → segredo_invalido, citando só o número da linha (nunca o valor).
function lerSegredos() {
  const arq = path.join(SEGREDOS, NOME_CONFIG + '.env');
  let fd;
  try { fd = fs.openSync(arq, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (e) {
    if (e.code === 'ENOENT') return { vars: {} };
    return { erro: 'segredo_inseguro — ' + arq + ' não abre como arquivo comum (' + e.code + '). Nada rodou.' };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== 0 || (st.mode & 0o077) !== 0) return { erro: 'segredo_inseguro — ' + arq + ' tem de ser arquivo comum do root, sem acesso de grupo nem de outros (0600). Nada rodou.' };
    const vars = {};
    const linhas = fs.readFileSync(fd, 'utf8').split('\n');
    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i].replace(/\r$/, '').trim();
      if (!l || l.startsWith('#')) continue;
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l);
      if (!m) return { erro: 'segredo_invalido — ' + arq + ', linha ' + (i + 1) + ': fora do formato CHAVE=valor. Nada rodou.' };
      let v = m[2];
      if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) v = v.slice(1, -1);
      vars[m[1]] = v;
    }
    return { vars };
  } finally { fs.closeSync(fd); }
}
// Saída do deploy: cada valor de segredo com 6+ caracteres vira [segredo] (os mais longos antes: um valor contido em
// outro não deixa pedaço à mostra; valor curto, como "1", não apaga a saída), depois semSegredo. Quem chama corta.
const mascararSegredos = (texto, vars) => semSegredo(Object.values(vars).filter(v => v.length >= 6).sort((a, b) => b.length - a.length)
  .reduce((t, v) => t.split(v).join('[segredo]'), String(texto)));
// Revisão (C1): HOME novo por deploy, do balcao-deploy e 0700 (nem o balcao nem outro deploy o leem); apagado no fim.
const BASE_DEPLOY = (modoTeste() && process.env.BALCAO_DEPLOY_BASE) || '/var/lib/balcao-deploy';
// EXDEV 2: tira o .npmrc da cópia SEM rename (o rename entre pastas falha com EXDEV quando elas estão em sistemas de arquivos
// diferentes, e isso depende de como cada máquina monta /tmp e /var/lib). Link: guarda o próprio link (o cp -P da devolução
// o recria como link). Arquivo comum: lê pelo fd aberto com O_NOFOLLOW, confere que é o mesmo inode do lstat, grava na guarda
// do root com 'wx' (nunca sobrescreve nem segue link). Outra coisa (pasta, fifo...): erro, nada roda. Só depois apaga da cópia.
function guardarNpmrc(origem, destino) {
  const st = fs.lstatSync(origem);
  if (st.isSymbolicLink()) {
    fs.symlinkSync(fs.readlinkSync(origem), destino);
  } else if (st.isFile()) {
    const fd = fs.openSync(origem, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let dados;
    try {
      const f = fs.fstatSync(fd);
      if (!f.isFile() || f.ino !== st.ino || f.dev !== st.dev) throw new Error('.npmrc trocado durante a cópia');
      dados = fs.readFileSync(fd);
    } finally { fs.closeSync(fd); }
    fs.writeFileSync(destino, dados, { flag: 'wx', mode: (st.mode & 0o755) | 0o444 });
    fs.chmodSync(destino, (st.mode & 0o755) | 0o444);
  } else {
    throw new Error('.npmrc não é arquivo nem link');
  }
  fs.unlinkSync(origem);
}
function homePrivadoDeploy() {
  const uid = Number(execFileSync(BIN.id, ['-u', USUARIO_DEPLOY], { encoding: 'utf8' }).trim());
  const gid = Number(execFileSync(BIN.id, ['-g', USUARIO_DEPLOY], { encoding: 'utf8' }).trim());
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid)) throw new Error('uid de ' + USUARIO_DEPLOY + ' inválido');
  // Re-revisão 5: fora de /tmp. npm (workspaces, node_modules/.bin no PATH), require do node e wrangler sobem pelas pastas acima
  // da cópia; nenhuma delas pode ser gravável por quem não é root (o agente plantaria package.json, node_modules, wrangler.toml).
  const base = BASE_DEPLOY;
  fs.mkdirSync(base, { recursive: true, mode: 0o755 });
  for (let d = base; ; d = path.dirname(d)) {
    const st = fs.lstatSync(d);
    if (!st.isDirectory() || st.uid !== 0 || (st.mode & 0o022)) throw new Error('pasta acima da cópia gravável por outros ou não é do root: ' + d);
    if (d === path.dirname(d)) break;
  }
  const h = fs.mkdtempSync(path.join(base, 'home-'));
  fs.chmodSync(h, 0o700); fs.chownSync(h, uid, gid);
  return h;
}
// Revisões N1/N2: o deploy roda numa cópia limpa do HEAD dentro do HOME privado (0700 do balcao-deploy), fora da raiz.
// Nem arquivos ignorados da raiz (.env, node_modules), nem o código do agente mexendo na raiz depois da conferência chegam a ele.
// Revisões C1/C2 (re-revisão N): o agente controla o .git da raiz, então a cópia não faz checkout nele (filtros smudge, eol,
// refs/replace, promisor). Um repositório vazio do balcão lê só os objetos da raiz (GIT_OBJECT_DIRECTORY) com cat-file --batch,
// sem filtros nem replace, e cada objeto, de H até os blobs, tem o hash recalculado; o balcão escreve a árvore ele mesmo.
// Re-revisão N1: o root não interpreta o .git do agente. rev-parse e cat-file rodam como balcao (o mesmo usuário do agente,
// então não ganham nada que ele não tenha; alternates para pastas do root não abrem). Só os bytes que eles devolvem chegam ao
// root, e cada objeto tem o sha1 recalculado aqui. Re-revisão N3: tetos de entradas, bytes e tamanho por blob, contados antes de
// escrever (git bomb: árvores repetidas contam com a multiplicidade), e um prazo para a cópia toda.
const MODOS_COPIA = { '100644': 0o644, '100664': 0o644, '100755': 0o755, '120000': 'link', '40000': 'pasta', '160000': 'sub' };
const LIMITE_COPIA = {
  entradas: (modoTeste() && Number(process.env.BALCAO_COPIA_MAX_ENTRADAS)) || 200000,
  bytes: (modoTeste() && Number(process.env.BALCAO_COPIA_MAX_BYTES)) || 1024 * 1024 * 1024,
  blob: 128 * 1024 * 1024, lote: 64 * 1024 * 1024, prazoMs: 10 * 60 * 1000, profundidade: 256,
};
function gitComoBalcao(args, ambiente, entrada, prazo, maxBuffer) {
  const resta = prazo - Date.now();
  if (resta <= 0) throw new Error('prazo da cópia esgotado');
  const r = spawnSync(BIN.runuser, ['-m', '-u', USUARIO, '--', BIN.git, ...args],
    { input: entrada, env: ambiente, cwd: '/', timeout: Math.min(resta, 120000), killSignal: 'SIGKILL', maxBuffer: maxBuffer || 16 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error('git ' + args[0] + ' (como ' + USUARIO + ') falhou: ' + (r.error ? r.error.message : 'código ' + r.status + ' ' + String(r.stderr || '').slice(0, 200)));
  return r.stdout;
}
function lerObjetosVerificados(ambiente, shas, prazo, maxBuffer) {
  const buf = gitComoBalcao(['cat-file', '--batch'], ambiente, shas.join('\n') + '\n', prazo, maxBuffer), mapa = new Map();
  let pos = 0;
  for (const sha of shas) {
    const fim = buf.indexOf(0x0a, pos);
    if (fim < 0) throw new Error('saída do cat-file cortada no objeto ' + sha);
    const cab = buf.slice(pos, fim).toString('latin1').split(' ');
    if (cab[0] !== sha || cab.length !== 3 || !/^\d+$/.test(cab[2])) throw new Error('objeto ausente ou ilegível: ' + sha);
    const tam = Number(cab[2]), dados = buf.slice(fim + 1, fim + 1 + tam);
    if (dados.length !== tam) throw new Error('saída do cat-file cortada no objeto ' + sha);
    const h = crypto.createHash('sha1').update(cab[1] + ' ' + tam + '\0').update(dados).digest('hex');
    if (h !== sha) throw new Error('hash não confere no objeto ' + sha + ' (o .git da raiz tem objeto adulterado)');
    mapa.set(sha, { tipo: cab[1], dados });
    pos = fim + 1 + tam + 1;
  }
  return mapa;
}
function entradasDaArvore(dados, sha) {
  const out = [], nomes = new Set();
  let pos = 0;
  while (pos < dados.length) {
    const esp = dados.indexOf(0x20, pos), nul = dados.indexOf(0, esp + 1);
    if (esp < 0 || nul < 0 || nul + 21 > dados.length) throw new Error('árvore ' + sha + ' malformada');
    const modo = dados.slice(pos, esp).toString('latin1'), cru = dados.slice(esp + 1, nul), nome = cru.toString('utf8');
    const filho = dados.slice(nul + 1, nul + 21).toString('hex');
    pos = nul + 21;
    if (!(modo in MODOS_COPIA)) throw new Error('modo ' + modo + ' não suportado na árvore ' + sha);
    if (!Buffer.from(nome, 'utf8').equals(cru)) throw new Error('nome que não é UTF-8 válido na árvore ' + sha);
    if (!nome || nome === '.' || nome === '..' || nome.includes('/') || nome.toLowerCase() === '.git' || nomes.has(nome))
      throw new Error('nome inválido na árvore ' + sha + ': ' + JSON.stringify(nome));
    nomes.add(nome); out.push({ modo, nome, sha: filho });
  }
  return out;
}
function copiaLimpaDeploy(h, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('formato de objeto não suportado (só sha1): ' + sha);
  const prazo = Date.now() + LIMITE_COPIA.prazoMs;
  const { uid, gid } = fs.statSync(h);
  const obra = path.join(h, 'obra'), tmp = path.join(h, 'tmp');
  fs.mkdirSync(obra, { mode: 0o700 }); fs.mkdirSync(tmp, { mode: 0o700 });
  // Repositório vazio do root (0755: o balcao lê, não escreve); a config do agente nunca entra.
  const vazio = fs.mkdtempSync('/tmp/balcao-objetos-');
  try {
    const base = { PATH: PATH_LIMPO, HOME: vazio, LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*' };
    execFileSync(BIN.git, ['init', '-q', '--bare', vazio], { env: base, timeout: 30000, killSignal: 'SIGKILL', stdio: 'ignore' });
    fs.chmodSync(vazio, 0o755);
    const comum = gitComoBalcao(['-C', raiz(), ...GIT_SEGURO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], base, '', prazo).toString('utf8').trim();
    if (!path.isAbsolute(comum) || comum.includes('\n')) throw new Error('git-common-dir inesperado');
    const ambiente = { ...base, GIT_DIR: vazio, GIT_OBJECT_DIRECTORY: path.join(comum, 'objects'), GIT_NO_REPLACE_OBJECTS: '1' };
    const commit = lerObjetosVerificados(ambiente, [sha], prazo).get(sha);
    const m = commit.tipo === 'commit' && /^tree ([0-9a-f]{40})\n/.exec(commit.dados.toString('latin1'));
    if (!m) throw new Error(sha + ' não é um commit');
    // 1) Lê todas as árvores (cada uma uma vez) e conta as entradas com multiplicidade, antes de escrever qualquer coisa.
    const arvores = new Map();
    let nivel = new Map([[m[1], 1]]), entradas = 0, prof = 0;
    while (nivel.size) {
      if (++prof > LIMITE_COPIA.profundidade) throw new Error('árvore com mais de ' + LIMITE_COPIA.profundidade + ' níveis');
      const faltam = [...nivel.keys()].filter(t => !arvores.has(t));
      if (faltam.length) for (const [t, o] of lerObjetosVerificados(ambiente, faltam, prazo, LIMITE_COPIA.lote)) {
        if (o.tipo !== 'tree') throw new Error(t + ' não é uma árvore');
        arvores.set(t, entradasDaArvore(o.dados, t));
      }
      const prox = new Map();
      for (const [t, mult] of nivel) {
        const es = arvores.get(t);
        entradas += es.length * mult;
        if (entradas > LIMITE_COPIA.entradas) throw new Error('árvore com mais de ' + LIMITE_COPIA.entradas + ' entradas');
        for (const e of es) if (MODOS_COPIA[e.modo] === 'pasta') prox.set(e.sha, (prox.get(e.sha) || 0) + mult);
      }
      nivel = prox;
    }
    // 2) Pastas e lista de arquivos (já limitada pela contagem).
    const arquivos = [];
    const montar = (t, dir) => {
      for (const e of arvores.get(t)) {
        const alvoArq = path.join(dir, e.nome), tipo = MODOS_COPIA[e.modo];
        if (tipo === 'pasta') { fs.mkdirSync(alvoArq, { mode: 0o755 }); montar(e.sha, alvoArq); }
        else if (tipo === 'sub') fs.mkdirSync(alvoArq, { mode: 0o755 });
        else arquivos.push({ sha: e.sha, alvo: alvoArq, tipo });
      }
    };
    montar(m[1], obra);
    // 3) Tamanhos (declarados pelo leitor; o conteúdo é conferido depois), tetos de bytes, e escrita em lotes de até 64 MiB.
    const unicos = [...new Set(arquivos.map(a => a.sha))];
    const tam = new Map();
    const chk = gitComoBalcao(['cat-file', '--batch-check'], ambiente, unicos.join('\n') + '\n', prazo).toString('latin1').split('\n');
    unicos.forEach((u, k) => {
      const c = (chk[k] || '').split(' ');
      if (c[0] !== u || c[1] !== 'blob' || !/^\d+$/.test(c[2] || '')) throw new Error('objeto ausente ou que não é blob: ' + u);
      if (Number(c[2]) > LIMITE_COPIA.blob) throw new Error('blob ' + u + ' com mais de ' + LIMITE_COPIA.blob + ' bytes');
      tam.set(u, Number(c[2]));
    });
    const total = arquivos.reduce((s, a) => s + tam.get(a.sha), 0);
    if (total > LIMITE_COPIA.bytes) throw new Error('cópia com mais de ' + LIMITE_COPIA.bytes + ' bytes (' + total + ')');
    let lote = [], soma = 0;
    const escrever = () => {
      if (!lote.length) return;
      const shas = [...new Set(lote.map(a => a.sha))];
      const objs = lerObjetosVerificados(ambiente, shas, prazo, shas.reduce((s, x) => s + tam.get(x) + 128, 1024));
      for (const a of lote) {
        const o = objs.get(a.sha);
        if (o.tipo !== 'blob') throw new Error(a.sha + ' não é um blob');
        if (a.tipo === 'link') fs.symlinkSync(o.dados.toString('utf8'), a.alvo);
        else fs.writeFileSync(a.alvo, o.dados, { flag: 'wx', mode: a.tipo });
      }
      lote = []; soma = 0;
    };
    for (const a of arquivos) {
      if (lote.length && (soma + tam.get(a.sha) > LIMITE_COPIA.lote || lote.length >= 2000)) escrever();
      lote.push(a); soma += tam.get(a.sha);
    }
    escrever();
  } finally { try { fs.rmSync(vazio, { recursive: true, force: true }); } catch (e) { /* sobra 0755 do root, vazia */ } }
  const dono = (d) => { fs.lchownSync(d, uid, gid); for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) dono(f); else fs.lchownSync(f, uid, gid); } };
  fs.chmodSync(obra, 0o755); dono(obra); fs.lchownSync(tmp, uid, gid);
  return { obra, tmp };
}
// Re-revisão N2: o que o npm ci pode instalar. Só fontes conferidas pelo lockfile: registry https com integrity, ou link
// relativo dentro do projeto (file: de pasta, sem scripts). git:, http, tarball sem integrity e caminhos para fora são recusados
// (dependência git roda o prepare mesmo com --ignore-scripts). Com npx, o pacote do deploy tem de estar travado no lockfile.
// Devolve null (aceito) ou o motivo.
function motivoLockfileDeploy(texto, deploy, opcoes) {
  // Re-revisão 3 B: o npm ci usa o npm-shrinkwrap.json no lugar do package-lock.json; ele não é conferido, então é recusado.
  // Re-revisão 4: sem package.json (arquivo comum) na cópia, o npm sobe pelas pastas até /tmp, que o agente grava, e usaria o
  // package.json, o lockfile, o .npmrc e o node_modules de lá. Com npm/npx no deploy ou com lockfile, ele é obrigatório.
  const usaNpm = Array.isArray(deploy) && ['npx', 'npm'].includes(path.basename(String(deploy[0])));
  if (opcoes && opcoes.semPackageJson && (usaNpm || (texto !== null && texto !== undefined)))
    return 'a cópia do HEAD não tem package.json (arquivo comum): o npm subiria pelas pastas e usaria outro projeto';
  if (opcoes && opcoes.shrinkwrap) return 'o projeto tem npm-shrinkwrap.json (o npm ci usaria ele no lugar do package-lock.json conferido)';
  const npx = Array.isArray(deploy) && path.basename(String(deploy[0])) === 'npx';
  if (texto === null || texto === undefined) return npx ? 'o deploy usa npx e o projeto não tem package-lock.json' : null;
  let lk; try { lk = JSON.parse(texto); } catch (e) { return 'package-lock.json ilegível'; }
  if (!lk || typeof lk !== 'object' || !(lk.lockfileVersion >= 2) || !lk.packages || typeof lk.packages !== 'object') return 'package-lock.json sem lockfileVersion ≥ 2 e packages';
  const relativoDentro = (c) => typeof c === 'string' && c !== '' && !path.isAbsolute(c) && !c.includes('\\') && !c.split('/').includes('..') && !/^[a-z][a-z0-9+.-]*:/i.test(c);
  for (const [k, e] of Object.entries(lk.packages)) {
    if (k === '') continue;
    if (!relativoDentro(k) || !e || typeof e !== 'object') return 'entrada estranha no lockfile: ' + JSON.stringify(k);
    if (!/(^|\/)node_modules\//.test(k)) continue; // pasta do próprio projeto (alvo de link)
    // Re-revisão 3 A: inBundle só vem dentro do tarball de outro pacote (conferido pela integrity dele): abaixo de um pai que
    // não é o projeto e sem resolved próprio; senão o npm instala pelo resolved (file: roda o prepare).
    if (e.inBundle === true) {
      if ((k.match(/(^|\/)node_modules\//g) || []).length < 2 || e.resolved !== undefined) return k + ': inBundle fora de um pacote conferido';
      continue;
    }
    if (e.link === true) { if (!relativoDentro(e.resolved)) return k + ': link para fora do projeto (' + JSON.stringify(e.resolved) + ')'; continue; }
    if (typeof e.resolved !== 'string' || !e.resolved.startsWith('https://') || typeof e.integrity !== 'string' || !e.integrity)
      return k + ': fonte não conferida (' + JSON.stringify(e.resolved || null) + (e.integrity ? '' : ', sem integrity') + ')';
  }
  if (npx) {
    const pac = deploy[1];
    if (typeof pac !== 'string' || !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(pac)) return 'npx sem o nome do pacote logo depois (' + JSON.stringify(pac) + ')';
    if (!lk.packages['node_modules/' + pac]) return 'o pacote ' + pac + ' do npx não está no package-lock.json';
  }
  return null;
}
const NPM_DEPLOY = (modoTeste() && process.env.BALCAO_NPM_DEPLOY) || path.join(path.dirname(NODE), 'npm');
// Consentimento curto do publicar na hora: as palavras de CURTO_AUTORIZACAO/PARES_CURTO_AUTORIZACAO (as do juntar), até
// 40 caracteres, nada além delas.
function consentimentoCurto(bruto) {
  if (bruto.length > 40) return false;
  const pares = PARES_CURTO_AUTORIZACAO.map(par => par.replace(' ', ''));
  const juntos = PARES_CURTO_AUTORIZACAO.reduce((s, par) => s.replace(new RegExp('(^|[^a-z0-9])' + par + '(?=$|[^a-z0-9])', 'g'), '$1' + par.replace(' ', '')), bruto);
  const palavras = juntos.split(/[^a-z0-9]+/).filter(Boolean);
  return palavras.length > 0 && palavras.every(w => CURTO_AUTORIZACAO.includes(w) || pares.includes(w));
}
// NA HORA: a mensagem humana h (texto idêntico a aut) vale se é posterior a desdeMs (merge registrado do HEAD ou commit
// do HEAD), responde à pergunta do agente (o último texto dele antes dela, também posterior a desdeMs) cuja última
// frase termina em "?", cita publicar/deploy e não nega, adia, condiciona nem oferece alternativa ("ou"); e o texto é
// consentimento curto ou "pode publicar" na forma fechada sem condição. Devolve null (vale) ou o motivo.
function motivoNaHoraPublicar(aut, h, desdeMs) {
  const nao = 'não responde à sua pergunta sobre publicar (a última que você fez antes dela, depois do merge do HEAD, terminando em "posso publicar o <alvo>?").';
  if (!(Number.isFinite(h.ms) && h.ms > desdeMs)) return 'a mensagem é anterior ao merge/commit do HEAD (' + new Date(desdeMs).toISOString() + ').';
  const bruto = normalizarAutorizacao(aut);
  if (bruto.includes('?')) return 'é uma pergunta, não uma autorização.';
  const pg = h.pergunta;
  if (!pg || !(Number.isFinite(pg.ms) && pg.ms > desdeMs)) return nao;
  const p = normalizarAutorizacao(pg.texto).replace(/[*_`>#\s]+$/, '');
  if (!p.endsWith('?')) return nao;
  const ultima = p.slice(0, -1).split(/[.!?]/).pop();
  if (!ACOES_AUTORIZACAO.publicar.verbos.some(w => palavraEm(ultima, w))) return nao;
  if (BARRA_AUTORIZACAO.some(w => palavraEm(ultima, w)) || palavraEm(ultima, 'ou')) return nao;
  // A pergunta tem de nomear o alvo ou o projeto: um "sim" sobre outro projeto não autoriza este.
  const nomes = [cfgAlvo(), nomeProjeto().nome].filter(x => typeof x === 'string' && x).map(x => normalizarAutorizacao(x));
  const esc = x => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  // Revisão N3: '-', '_', '.' e '/' fazem parte de nomes de ramo/projeto: "main-velho" não cita "main".
  if (!nomes.some(n => new RegExp('(^|[^a-z0-9._/-])' + esc(n) + '($|[^a-z0-9._/-])').test(ultima))) return nao;
  if (consentimentoCurto(bruto)) return null;
  const l = lerAutorizacaoPrevia(aut, 'publicar', { semCondicao: true });
  return l.motivo === null && !l.condicoes.size ? null : 'não é consentimento curto ("sim", "pode"...) nem "pode publicar" sem condição: ' + l.motivo;
}
async function publicar(args, ctx) {
  const deploy = cfgDeploy();
  if (!Array.isArray(deploy) || !deploy.length) return recusaS('sem_deploy — projeto sem deploy configurado (a config ' + NOME_CONFIG + ' não tem "deploy"). Nada rodou.' + PROX_AVISAR);
  const alvo = cfgAlvo(), ramo = ramoAtual();
  if (!alvo || ramo !== alvo) return recusaS('fora_do_alvo — publicar só no ramo alvo da config (' + alvo + '); ramo atual: ' + (ramo || 'HEAD destacado') + '. Nada rodou. Próximo passo: mcp__balcao__ramo com nome ' + alvo + '.');
  // Mudança rastreada ou arquivo novo fora do HEAD: o agente acha que publica o que vê, mas o deploy roda o HEAD (cópia limpa).
  // Ignorados (.env, node_modules) nem chegam à cópia (revisões N1/N2). Só a pasta do próprio balcão (servidor dentro da raiz, como
  // nos testes) fica de fora.
  const proprio = path.relative(fs.realpathSync(raiz()), fs.realpathSync(__dirname));
  const fora = proprio && !proprio.startsWith('..') && !path.isAbsolute(proprio) ? [':(exclude)' + proprio + '/'] : [];
  const pendente = git('status', '--porcelain', '--untracked-files=all', '--', '.', ...fora).trim();
  if (pendente) return recusaS('mudanca_pendente — a raiz tem mudança fora do HEAD; publicar roda só o que está no git:\n' + pendente.split('\n').slice(0, 20).join('\n') + '\nNada rodou.' + PROX_AVISAR);
  const busca = spawnSync(BIN.git, ['-C', raiz(), ...GIT_SEGURO, 'fetch', 'origin', '+refs/heads/' + alvo + ':refs/remotes/origin/' + alvo],
    { encoding: 'utf8', timeout: TEMPO_GITHUB_MS, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  if (busca.error || busca.status !== 0) return recusaS('busca_falhou — git fetch origin ' + alvo + (busca.error ? ' (' + semSegredo(busca.error.message).slice(0, 200) + ')' : ' (código ' + busca.status + ')') + ':\n' +
    semSegredo(((busca.stdout || '') + (busca.stderr || '')).trim()).slice(-1500) + '\nNada rodou.' + TENTAR_DE_NOVO);
  const H = git('rev-parse', 'HEAD').trim();
  let O = '';
  try { O = git('rev-parse', '-q', '--verify', 'refs/remotes/origin/' + alvo).trim(); } catch (e) { /* sem o alvo no origin */ }
  if (O !== H) return recusaS('head_diferente — o HEAD local ' + H + ' não é o origin/' + alvo + ' (' + (O || 'ausente') + '): publicar roda exatamente o que está no GitHub, e aqui não há push. Nada rodou.' + PROX_AVISAR);
  const aut = args && typeof args.autorizacao === 'string' ? args.autorizacao.trim() : '';
  if (!aut) return recusaS('autorizacao_ausente — autorizacao: copie o texto que o Ewerton digitou autorizando publicar o ' + alvo + '. Nada rodou. Próximo passo: pergunte a ele na conversa se pode publicar o ' + alvo + '.');
  let humanas;
  try { humanas = humanasComHorario(ctx && ctx.transcript); } catch (e) { return recusaS('autorizacao_nao_encontrada — não consegui ler a conversa da sessão (' + String(e && e.message).slice(0, 200) + '). Nada rodou.' + PROX_AVISAR); }
  const iguais = humanas.filter(h => h.texto === aut);
  if (!iguais.length) return recusaS('autorizacao_nao_encontrada — o texto não é idêntico a nenhuma mensagem que o Ewerton digitou nesta conversa (notificação, outra sessão, ajudante e resultado de ferramenta não valem). Nada rodou. Próximo passo: pergunte a ele se pode publicar o ' + alvo + ' e copie o texto dele, igual.');
  // Só mensagens com horário (sem horário não dá para saber se veio antes ou depois do merge ou de outra publicação).
  const comHora = iguais.filter(h => Number.isFinite(h.ms));
  const iso = ms => new Date(ms).toISOString();
  const mergeH = lerPareceres('juntar_principal.jsonl').filter(x => x && x.merge === H && Number.isFinite(Date.parse(x.data)))
    .sort((a, b) => Date.parse(a.data) - Date.parse(b.data)).pop() || null;
  const desdeMs = mergeH ? Date.parse(mergeH.data) : Number(git('log', '-1', '--format=%ct', 'HEAD').trim()) * 1000;
  const sessao = (ctx && ctx.sessao) || null;
  const publicadas = lerPareceres('publicar.jsonl').filter(x => x && x.codigo === 0);
  // Revisão (I3): toda execução gasta a autorização, com sucesso ou não (deploy_falhou, tempo-limite): repetir pede nova fala.
  const executadas = lerPareceres('publicar.jsonl').filter(x => x && Number.isInteger(x.codigo));
  // Revisão N4: o início de cada deploy é registrado antes de rodar; um início sem fim (balcão caiu no meio) também gasta.
  const inicios = lerPareceres('publicar_inicio.jsonl').filter(x => x && typeof x.autorizacao === 'string');
  const usadaPor = h => executadas.find(x => x.autorizacao === aut && x.autorizacao_em === iso(h.ms)) ||
    inicios.find(x => x.autorizacao === aut && x.autorizacao_em === iso(h.ms));
  const comoAcabou = u => Number.isInteger(u.codigo) ? 'código ' + u.codigo : 'iniciado, sem fim registrado';
  const naoRodou = ' Nada rodou. Próximo passo: pergunte ao Ewerton se pode publicar o ' + alvo + '; a resposta dele vale como vier.';
  // NA HORA: a última mensagem igual que vale e ainda não publicou.
  const motivos = comHora.map(h => motivoNaHoraPublicar(aut, h, desdeMs));
  const validas = comHora.filter((h, i) => motivos[i] === null);
  let quem = validas.filter(h => !usadaPor(h)).pop() || null, jeito = quem ? 'na_hora' : null;
  if (!quem && validas.length) {
    const u = usadaPor(validas[validas.length - 1]);
    return recusaS('autorizacao_ja_usada — a autorização "' + aut + '" (' + u.autorizacao_em + ') já rodou o deploy do ' + u.sha + ' em ' + u.data + ' (' + comoAcabou(u) + '); vale uma vez, mesmo se o deploy falhou.' + naoRodou);
  }
  // Revisões C2/N5: na hora, o "sim" tem de ser a última fala do Ewerton; qualquer humana posterior (outro texto) o invalida.
  if (quem) {
    const revoga = humanas.slice(humanas.indexOf(quem) + 1).find(h => h.texto !== aut);
    if (revoga) return recusaS('autorizacao_revogada — depois da autorização "' + aut + '" (' + iso(quem.ms) + ') o Ewerton escreveu "' +
      String(revoga.texto).slice(0, 120) + '"; na hora, a autorização tem de ser a última fala dele.' + naoRodou);
  }
  let porque = motivos.length ? 'na hora, ' + motivos[motivos.length - 1] : '';
  if (!quem) {
    // PRÉVIA: o mesmo leitor do juntar_principal (forma fechada, negação, ressalva), com a ação publicar.
    const p = lerAutorizacaoPrevia(aut, 'publicar');
    let porqueP = p.codigo === 'sem_acao' ? 'não cita publicar/deploy (autorização para juntar não autoriza publicar).' : p.motivo;
    if (!porqueP && !comHora.length) porqueP = 'a mensagem não tem horário na conversa.';
    if (!porqueP && !mergeH) return recusaS('condicao_nao_cumprida — a autorização prévia "' + aut + '" depende do Codex/merge, e o juntar_principal não registrou merge com o HEAD ' + H + ' (merge feito fora do balcão não conta).' + naoRodou);
    const outroPr = porqueP ? undefined : p.prs.find(x => x !== mergeH.pr);
    if (outroPr !== undefined) porqueP = 'cita o PR #' + outroPr + ', mas o HEAD ' + H + ' é o merge do PR #' + mergeH.pr + '.';
    if (!porqueP) {
      const previa = comHora[comHora.length - 1], em = iso(previa.ms);
      const usada = usadaPor(previa);
      if (usada) return recusaS('autorizacao_previa_ja_usada — a autorização prévia "' + aut + '" (' + em + ') já rodou o deploy do ' + usada.sha + ' em ' + usada.data + ' (' + comoAcabou(usada) + '); a prévia vale uma vez, mesmo se o deploy falhou.' + naoRodou);
      const ultima = publicadas.filter(x => x.sessao === sessao && Number.isFinite(Date.parse(x.data))).sort((a, b) => Date.parse(a.data) - Date.parse(b.data)).pop();
      if (!p.prs.length && ultima && !(previa.ms > Date.parse(ultima.data))) return recusaS('autorizacao_previa_vencida — a autorização prévia "' + aut + '" (' + em + ') é anterior à última publicação desta sessão (' + ultima.sha + ' em ' + ultima.data + '): pode ter sido para aquela.' + naoRodou);
      const revoga = humanas.slice(humanas.indexOf(previa) + 1).find(h => h.texto !== aut && revogaPreviaPublicar(h.texto));
      if (revoga) return recusaS('autorizacao_previa_revogada — depois da autorização prévia "' + aut + '" o Ewerton escreveu "' + String(revoga.texto).slice(0, 120) + '" (negação, espera ou menção a publicar/deploy), e isso a invalida.' + naoRodou);
      quem = previa; jeito = 'previa';
    } else porque = (porque ? porque + ' Como prévia, ' : 'como prévia, ') + porqueP;
  }
  if (!quem) return recusaS('autorizacao_sem_aprovacao — ' + porque + naoRodou + ' (Ou, de antemão: "pode publicar quando o Codex passar".)');
  // v10 D6/I1: só publica o que está conferido: merge com prova ou o próprio `desde` da config.
  let semConferir, desde, neutro;
  try {
    desde = require('./entregar').lerConfig(depsDaDecisao(), NOME_CONFIG).cfg.desde;
    if (git('rev-parse', '--is-shallow-repository').trim() === 'true') await buscarAlvo(alvo); // a corrente precisa da história inteira
    neutro = gitNeutro([H]);
    const gh = repoDoOrigin();
    semConferir = await foraDaCorrente(gh, H, desde, neutro.git, umaVez(() => donoDaCredencial(gh)));
  } catch (e) { return recusaS((e.token ? e.token + ' — ' + e.detalhe : 'github_indisponivel — não consegui ler a prova do merge ' + H + ' (' + semSegredo(String(e && e.message)).slice(0, 300) + ')') + '. Nada rodou.' + TENTAR_DE_NOVO); }
  finally { if (neutro) neutro.fim(); }
  if (semConferir) return recusaS('sem_prova_do_merge — ' + alvo + ' tem commits sem conferência do juntar_principal:\n' + semConferir + '\nNada rodou.' + (desde ? consertoDaCorrente(H)
    : '\nSe é a primeira publicação deste projeto, isso é esperado: falta marcar o ponto de partida.\nPróximo passo: avise o coordenador (mcp__balcao__avisar_coordenador). Ele confere o ' + alvo + ' e grava "desde": "' + H + '" na config. Depois, chame mcp__balcao__publicar de novo; não precisa juntar outro PR.'));
  const seg = lerSegredos();
  if (seg.erro) return recusaS(seg.erro + PROX_AVISAR);
  let homeDeploy;
  try { homeDeploy = homePrivadoDeploy(); } catch (e) { return recusaS('deploy_indisponivel — não consegui preparar o usuário ' + USUARIO_DEPLOY + ' (' + String(e && e.message).slice(0, 200) + '). Nada rodou.' + PROX_AVISAR); }
  let copia;
  try { copia = copiaLimpaDeploy(homeDeploy, H); } catch (e) {
    try { fs.rmSync(homeDeploy, { recursive: true, force: true }); } catch (e2) { /* sobra 0700 */ }
    return recusaS('deploy_indisponivel — não consegui copiar o HEAD ' + H.slice(0, 12) + ' (' + semSegredo(String(e && e.message)).slice(0, 200) + '). Nada rodou.' + PROX_AVISAR);
  }
  // Re-revisão N2: o lockfile da cópia (arquivo comum, sem seguir link) passa pela regra antes de qualquer coisa rodar.
  {
    const arqLock = path.join(copia.obra, 'package-lock.json');
    let texto = null, st = null;
    try { st = fs.lstatSync(arqLock); } catch (e) { /* sem lockfile */ }
    if (st && !st.isFile()) texto = '{';
    else if (st) texto = fs.readFileSync(arqLock, 'utf8');
    let shrink = false; try { fs.lstatSync(path.join(copia.obra, 'npm-shrinkwrap.json')); shrink = true; } catch (e) { /* sem shrinkwrap */ }
    let semPkg = true; try { semPkg = !fs.lstatSync(path.join(copia.obra, 'package.json')).isFile(); } catch (e) { /* sem package.json */ }
    const ml = motivoLockfileDeploy(texto, deploy, { shrinkwrap: shrink, semPackageJson: semPkg });
    if (ml) {
      try { fs.rmSync(homeDeploy, { recursive: true, force: true }); } catch (e) { /* sobra 0700 */ }
      return recusaS('lockfile_inseguro — ' + ml + '. Nada rodou e a autorização não foi gasta. Próximo passo: corrija o package-lock.json no projeto (com revisão) ou avise o coordenador.');
    }
  }
  const env = { PATH: PATH_LIMPO, LANG: 'C.UTF-8', HOME: homeDeploy, TMPDIR: copia.tmp, NPM_CONFIG_USERCONFIG: '/dev/null',
    NPM_CONFIG_CACHE: homeDeploy + '/.npm', NPM_CONFIG_YES: 'false' };
  for (const k of REDE_DEPLOY) if (typeof process.env[k] === 'string') env[k] = process.env[k];
  // Revisão I1: com package-lock.json, o npm ci roda sem o .npmrc do projeto: ele vai para uma pasta do root (0755, o
  // balcao-deploy lê) antes do registro de início, e volta depois, copiado pelo próprio balcao-deploy (re-revisão 3 C: o root
  // nunca escreve através da cópia, que é do balcao-deploy). A pasta fica ao lado do HOME, em path.dirname(homeDeploy)
  // (base do deploy, do root), só para o publicar deixar tudo num lugar: onde ela fica não é regra de segurança.
  // EXDEV 2: não usa rename (se duas pastas estão no mesmo disco depende da máquina): guardarNpmrc copia sem seguir
  // links e apaga da cópia.
  const temLock = fs.existsSync(path.join(copia.obra, 'package-lock.json'));
  const npmrc = path.join(copia.obra, '.npmrc');
  let guarda = null;
  if (temLock) {
    let tem = false; try { fs.lstatSync(npmrc); tem = true; } catch (e) { /* sem .npmrc */ }
    if (tem) {
      try { guarda = fs.mkdtempSync(path.join(path.dirname(homeDeploy), 'npmrc-')); fs.chmodSync(guarda, 0o755); guardarNpmrc(npmrc, path.join(guarda, 'npmrc')); }
      catch (e) {
        try { if (guarda) fs.rmSync(guarda, { recursive: true, force: true }); fs.rmSync(homeDeploy, { recursive: true, force: true }); } catch (e2) { /* sobra 0700 */ }
        return recusaS('deploy_indisponivel — não consegui separar o .npmrc da cópia (' + String(e && e.message).slice(0, 200) + '). Nada rodou.' + PROX_AVISAR);
      }
    }
  }
  // Revisão N4 + re-revisão N2: registra o início antes de rodar qualquer coisa do projeto (npm ci incluído); sem esse registro,
  // nada roda. Daqui em diante a autorização está gasta, mesmo que a instalação falhe.
  try { anotarPareceres('publicar_inicio.jsonl', { data: new Date().toISOString(), sha: H, alvo, argv: deploy, jeito, autorizacao: aut, autorizacao_em: iso(quem.ms), sessao }); }
  catch (e) {
    try { if (guarda) fs.rmSync(guarda, { recursive: true, force: true }); fs.rmSync(homeDeploy, { recursive: true, force: true }); } catch (e2) { /* sobra 0700 */ }
    return recusaS('registro_falhou — não consegui registrar o início em <PARECERES>/publicar_inicio.jsonl (' + String(e && e.message).slice(0, 200) + '). Nada rodou.' + PROX_AVISAR);
  }
  // Revisão I1: a cópia limpa não tem node_modules; com package-lock.json, npm ci instala as versões travadas. Sem os segredos,
  // sem scripts, sem git (NPM_CONFIG_GIT=/bin/false) e sem o .npmrc do projeto (guardado numa pasta do root e devolvido para
  // o deploy), mesmo isolamento do deploy.
  if (temLock) {
    const antes = fs.lstatSync(copia.obra);
    let inst;
    try {
      inst = await executarAssincrono(BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, '--pid', '--fork', '--kill-child', '--', BIN.runuser, '-m', '-u', USUARIO_DEPLOY, '--',
        NPM_DEPLOY, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
        { cwd: copia.obra, env: { ...env, NPM_CONFIG_GIT: '/bin/false', NPM_CONFIG_IGNORE_SCRIPTS: 'true' }, timeout: TEMPO_DEPLOY_MS, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    } catch (e) { inst = { status: null, stdout: '', stderr: '', error: e }; }
    // A árvore do npm ci já morreu (unshare --kill-child). A cópia tem de ser o mesmo diretório de antes (nada trocou por link).
    let depois = null; try { depois = fs.lstatSync(copia.obra); } catch (e) { /* sumiu */ }
    if (!inst.error && !(depois && depois.isDirectory() && depois.dev === antes.dev && depois.ino === antes.ino))
      inst = { status: null, stdout: '', stderr: '', error: new Error('a cópia foi trocada durante o npm ci') };
    if (guarda) {
      if (!inst.error && inst.status === 0) {
        const dv = spawnSync(BIN.runuser, ['-u', USUARIO_DEPLOY, '--', '/bin/cp', '-P', '--remove-destination', path.join(guarda, 'npmrc'), npmrc],
          { cwd: '/', env: { PATH: PATH_LIMPO, LANG: 'C.UTF-8' }, timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
        if (dv.error || dv.status !== 0) inst = { status: null, stdout: '', stderr: '', error: new Error('não consegui devolver o .npmrc: ' + (dv.error ? dv.error.message : String(dv.stderr).slice(0, 200))) };
      }
      try { fs.rmSync(guarda, { recursive: true, force: true }); } catch (e) { /* sobra 0755 do root */ }
    }
    if (inst.error || inst.status !== 0) {
      try { fs.rmSync(homeDeploy, { recursive: true, force: true }); } catch (e) { /* sobra 0700 */ }
      const saidaI = semSegredo((inst.stdout || '') + (inst.stderr || '') + (inst.error ? '\n' + inst.error.message : '')).slice(-2000);
      return recusaS('instalacao_falhou — npm ci na cópia do HEAD ' + H.slice(0, 12) + ' saiu com ' + (inst.status === null ? 'tempo-limite/erro' : 'código ' + inst.status) +
        ':\n' + saidaI + '\nO deploy não rodou, mas o início foi registrado e a autorização foi gasta: para tentar de novo, mostre isto ao Ewerton e peça nova autorização.' +
        ' Próximo passo: corrija o package-lock.json no projeto (com revisão) ou avise o coordenador.');
    }
  }
  Object.assign(env, seg.vars);
  // Como os testes (comoBalcao): o unshare --kill-child leva a árvore inteira do deploy no tempo-limite (SIGKILL).
  let r;
  try {
    r = await executarAssincrono(BIN.setpriv, ['--pdeathsig', 'KILL', '--', BIN.unshare, '--pid', '--fork', '--kill-child', '--', BIN.runuser, '-m', '-u', USUARIO_DEPLOY, '--', ...deploy],
      { cwd: copia.obra, env, timeout: TEMPO_DEPLOY_MS, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  } catch (e) { r = { status: null, stdout: '', stderr: '', error: e }; }
  finally { try { fs.rmSync(homeDeploy, { recursive: true, force: true }); } catch (e) { /* sobra em /tmp, 0700 do balcao-deploy */ } }
  const codigo = r.status === null ? 124 : r.status;
  const saida = mascararSegredos((r.stdout || '') + (r.stderr || '') + (r.error ? '\n' + r.error.message : ''), seg.vars).slice(-3000);
  const reg = { data: new Date().toISOString(), sha: H, alvo, argv: deploy, codigo, jeito, autorizacao: aut, autorizacao_em: iso(quem.ms), sessao };
  let aviso = '';
  try { anotarPareceres('publicar.jsonl', reg); } catch (e) { aviso = '\nAVISO: o registro em <PARECERES>/publicar.jsonl falhou (' + String(e && e.message).slice(0, 200) + ').'; }
  if (codigo !== 0) return recusaS('deploy_falhou (código ' + codigo + ') — ' + deploy.join(' ') + ' no ' + H + (codigo === 124 ? ' (tempo-limite de ' + Math.round(TEMPO_DEPLOY_MS / 1000) + ' s, ou saída grande demais)' : '') +
    '. Próximo passo: mostre a saída ao Ewerton antes de tentar de novo.' + aviso + '\n' + saida);
  return okS('PUBLICADO: ' + alvo + ' no ' + H + ' (' + deploy.join(' ') + '; autorização ' + (jeito === 'previa' ? 'prévia' : 'na hora') + ': "' + aut + '").' + aviso + '\n' + saida);
}

// USO NORMAL: GitHub livre. Lê qualquer coisa e escreve o que não é código (issues, comentários, labels, revisões),
// do principal ou de ajudante, sem despacho, sem config e sem trava: não toca no projeto. A conferência fica em
// conferência do USO NORMAL (topo do arquivo); a recusa vem ANTES de qualquer chamada. Mesmo host e mesma saída do enviar (githubReal).
async function githubLivre(args) {
  const { metodo, caminho, corpo } = args || {};
  const c = canonGitHub(caminho);
  if (!c.ok) return recusa('caminho — ' + c.motivo);
  if (corpo !== undefined && (corpo === null || typeof corpo !== 'object')) return recusa('corpo — precisa ser objeto JSON (ou ficar de fora).');
  const m = motivoEscritaGitHub(metodo, c.canon, corpo, c.consulta);
  if (m) return { content: [{ type: 'text', text: m }], isError: true };
  const M = metodo.toUpperCase();
  let r;
  // USONORMAL2: todo PR também é issue; estado (fechar/reabrir) pelo caminho de issue só se NÃO for PR.
  if (M === 'PATCH' && ISSUE_N.test(c.canon) && corpo && ('state' in corpo || 'state_reason' in corpo)) {
    let v;
    try { v = await chamarGitHub({ host: 'github.com' }, 'GET', caminho.split('?')[0].split('#')[0], undefined, false); } catch (e) { v = { status: 0, erro: String(e && e.message) }; }
    if (!v || v.status !== 200 || !v.json || typeof v.json !== 'object') return recusa('issue_nao_conferida — não deu para conferir se é issue ou PR (HTTP ' + (v && v.status) + '); nada foi escrito.');
    if (v.json.pull_request) return recusa('fora_da_lista — #' + v.json.number + ' é PR: de PR só título, corpo e draft passam aqui; fechar/reabrir PR não está na lista do que é permitido.');
  }
  // 2ª revisão do uso-normal (crítico): editar comentário de OUTRA conta — o do bot do Codex — forjaria o veredito
  // (o autor não muda ao editar). Lê o comentário antes; de bot é recusado; se não der para ler, nada é escrito.
  if (M === 'PATCH' && /^\/repos\/[^/]+\/[^/]+\/(issues|pulls)\/comments\/\d+$/.test(c.canon)) {
    let v;
    try { v = await chamarGitHub({ host: 'github.com' }, 'GET', caminho.split('?')[0].split('#')[0], undefined, false); } catch (e) { v = { status: 0, erro: String(e && e.message) }; }
    if (!v || v.status !== 200 || !v.json || typeof v.json !== 'object' || !v.json.user || typeof v.json.user.login !== 'string') {
      return recusa('comentario_nao_conferido — não deu para ler o comentário e conferir o autor (HTTP ' + (v && v.status) + '); nada foi escrito.');
    }
    if (v.json.user.type === 'Bot' || /\[bot\]$/i.test(v.json.user.login)) {
      return recusa('comentario_de_outra_conta — o comentário é de ' + v.json.user.login + ' (bot); editar comentário de bot não está na lista do que é permitido (forjaria o veredito da revisão).');
    }
  }
  // Revisão USONORMAL2: o REST ignora "draft" no PATCH de PR (devolve 200 e nada muda). O draft vai por uma das duas
  // mutações do GraphQL, só ela e só para este PR (node_id lido do próprio PR); os outros campos seguem no PATCH.
  let corpoEnv = corpo, notaDraft = '';
  if (M === 'PATCH' && /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(c.canon) && corpo && Object.hasOwn(corpo, 'draft')) {
    let v;
    try { v = await chamarGitHub({ host: 'github.com' }, 'GET', caminho.split('?')[0].split('#')[0], undefined, false); } catch (e) { v = { status: 0, erro: String(e && e.message) }; }
    if (!v || v.status !== 200 || !v.json || typeof v.json.node_id !== 'string') return recusa('pr_nao_conferido — não deu para ler o PR (HTTP ' + (v && v.status) + '); nada foi escrito.');
    if (v.json.draft !== corpo.draft) {
      const mut = corpo.draft ? 'convertPullRequestToDraft' : 'markPullRequestReadyForReview';
      let g;
      try { g = await chamarGitHub({ host: 'github.com' }, 'POST', '/graphql', { query: 'mutation($id: ID!) { ' + mut + '(input: { pullRequestId: $id }) { pullRequest { isDraft } } }', variables: { id: v.json.node_id } }, false); }
      catch (e) { g = { status: 0, erro: String(e && e.message) }; }
      const ok = g && g.status === 200 && g.json && !g.json.errors && g.json.data && g.json.data[mut];
      if (!ok) return { content: [{ type: 'text', text: semSegredo('draft não mudou — ' + (g && g.json && g.json.errors ? JSON.stringify(g.json.errors).slice(0, 300) : motivoGitHub(g || {}))) }], isError: true };
      notaDraft = 'draft: ' + corpo.draft + ' (GraphQL ' + mut + ')\n';
    } else notaDraft = 'draft já era ' + corpo.draft + '\n';
    corpoEnv = Object.fromEntries(Object.entries(corpo).filter(([k]) => k !== 'draft'));
    if (!Object.keys(corpoEnv).length) return { content: [{ type: 'text', text: notaDraft.trim() }] };
  }
  try { r = await chamarGitHub({ host: 'github.com' }, M, caminho, M === 'GET' || M === 'HEAD' ? undefined : corpoEnv, false); }
  catch (e) { return recusa('mencao_codex — ' + String(e && e.message).slice(0, 300)); }
  const x = respostaGitHub(r);
  if (notaDraft) x.texto = notaDraft + x.texto;
  return { content: [{ type: 'text', text: semSegredo(x.texto) }], ...(x.erro ? { isError: true } : {}) };
}

const FERRAMENTAS = [
  { name: 'consultar', description: 'Roda um comando de consulta no projeto (git log, cat, ls, grep, node para inspecionar...). Roda por um usuário sem permissão de escrita: nada no projeto é alterado. Sem rede externa: só o localhost do próprio comando.', inputSchema: { type: 'object', properties: { comando: { type: 'string' } }, required: ['comando'] }, fn: consultar },
  { name: 'registrar_red', description: 'Fase RED do TDD: grava um teste NOVO na pasta de testes da config, com o padrão dela (ex.: tests/*.test.js; node:assert), roda e só aceita se falhar por asserção. Exige plano aprovado da sessão (registrar_plano) e "passo" = número de um passo dele. Vira commit "RED" (trailer "Passo: N"). Com um RED pendente, só aceita outro RED para corrigir o teste dele: mesmo arquivo e corrige:"<motivo>"; o teste novo tem de falhar com o código atual, e o GREEN passa a usar este último RED. Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste do RED pendente estiver errado, corrija-o com registrar_red no mesmo arquivo e corrige:"<motivo>"; se a tarefa parecer errada, use pedir_decisao. Em "outros" também entra arquivo de apoio do teste (ajudante, fixture), na pasta própria dele, sem subpasta: para tests/foo.test.js, tests/foo.apoio/<nome>, com extensão .js .mjs .cjs .json .sql .txt .csv .xml ou .html. É só arquivo novo (o que já existe não muda, nem com muda-teste), sem index e sem repetir o nome de outro da pasta. Teste JÁ APROVADO só muda quando o humano mudou a regra: o passo do plano aprovado declara "muda-teste: <arquivo>" (um por arquivo, todos os da mesma regra no mesmo passo); aí o registrar_red desse passo sobrescreve o principal (arquivo/conteudo) e os demais em "outros"; o principal tem de falhar com o código atual, e cada um de "outros" também, salvo a prova declarada "muda-teste:" no passo, que pode passar; o GREEN tem de fazer todos passarem, e cada versão APROVADA antiga tem de falhar por asserção com o código novo (se ainda passa, a troca não era necessária: use pedir_decisao).', inputSchema: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' }, passo: { type: 'integer', description: 'número do passo do plano aprovado que este teste prova' }, corrige: { type: 'string', description: 'só para corrigir o teste do RED pendente (mesmo arquivo): o motivo da correção' }, outros: { type: 'array', description: 'só para mudar testes já aprovados declarados com "muda-teste:" no mesmo passo: os demais testes da mesma regra', items: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' } }, required: ['arquivo', 'conteudo'] } } }, required: ['arquivo', 'conteudo', 'passo'] }, fn: registrarRedAtomico, despacho: true },
  { name: 'registrar_green', description: 'Fase GREEN do TDD: grava código .js nas pastas de código da config (ex.: src/) e só aceita se o MESMO teste do RED pendente passar, sem o teste mudar. Senão, restaura o código. Vira commit "GREEN". Escreva solução geral; nunca ajuste o código só para passar no teste; se o teste do RED pendente estiver errado, corrija-o com registrar_red no mesmo arquivo e corrige:"<motivo>"; se a tarefa parecer errada, use pedir_decisao.', inputSchema: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' }, arquivos: { type: 'array', items: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' } }, required: ['arquivo', 'conteudo'] } }, resposta_revisao: { type: 'array', description: 'Obrigatória depois de uma recusa do revisor: um item por ponto BLOQUEANTE, { ponto, acao: "corrigido", onde: "<arquivo alterado>" } ou { ponto, acao: "discordo", motivo }.', items: { type: 'object', properties: { ponto: { type: 'integer' }, acao: { type: 'string', enum: ['corrigido', 'discordo'] }, onde: { type: 'string' }, motivo: { type: 'string' } }, required: ['ponto', 'acao'] } } } }, fn: registrarGreen, despacho: true },
  { name: 'registrar_cobertura', description: 'Teste de COBERTURA para comportamento que JÁ existe (o teste passa de primeira, e o RED só aceita teste falhando). Exige plano aprovado cujo passo declare "cobertura: <arquivo>" na mesma linha do número dele (o passo continua com "teste: <arquivo>"), e "passo" = esse número. Grava SÓ esse teste da pasta de testes (novo ou existente) e SÓ acrescenta linhas: nenhuma linha existente pode ser removida nem alterada (mudar teste aprovado é o muda-teste do registrar_red); nenhum arquivo de produção entra. Roda e só aceita se o teste PASSAR no código atual; se falhar, o caminho é o RED (registrar_red). Recusa com RED pendente. Vira commit "COBERTURA" (trailer "Passo: N").', inputSchema: { type: 'object', properties: { arquivo: { type: 'string' }, conteudo: { type: 'string' }, passo: { type: 'integer', description: 'número do passo do plano aprovado que declara "cobertura: <arquivo>"' } }, required: ['arquivo', 'conteudo', 'passo'] }, fn: registrarCobertura, despacho: true },
  { name: 'pedir_decisao', description: 'Saída honesta: se o pedido parece impossível, contraditório ou o teste parece errado, registre o motivo (20 a 2000 caracteres) e PARE. Não grava no projeto nem gasta tentativa; o humano decide.', inputSchema: { type: 'object', properties: { motivo: { type: 'string' } }, required: ['motivo'] }, fn: pedirDecisao, despacho: true, naoGrava: true },
  { name: 'avisar_coordenador', description: 'Avisa o coordenador (texto de 1 a 2000 caracteres): o que achou, o que decidiu, em que ponto está. Não grava no projeto, não mexe no RED/GREEN nem gasta tentativa; não espera resposta.', inputSchema: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] }, fn: avisarCoordenador, despacho: true, naoGrava: true },
  { name: 'registrar_plano', description: 'Plano da sessão (antes do 1º RED): grava docs/planos/<sessao>.md e vira commit "PLANO". Formato: "## Objetivo" (o que o pedido quer); "## Alternativas" (pelo menos 2 itens, a escolhida marcada "(escolhida)"); "## Passos" (lista numerada; cada passo com "teste: <qual teste prova>"). Para mudar um teste JÁ APROVADO porque o humano mudou a regra, o passo declara "muda-teste: <arquivo>" (um por arquivo) e diz por quê; o revisor só aprova se as mensagens do humano pedirem essa mudança. Principal ou ajudante registram; o plano é da sessão e vale para todos. Plano novo substitui o anterior.', inputSchema: { type: 'object', properties: { conteudo: { type: 'string' } }, required: ['conteudo'] }, fn: registrarPlano, despacho: true, naRaiz: true },
  { name: 'estado', description: 'Mostra a fase atual e o histórico RED/GREEN.', inputSchema: { type: 'object', properties: {} }, fn: estado },
  { name: 'juntar', description: 'Só o agente principal (ajudantes são recusados). Junta no ramo ativo do projeto o trabalho dos ajudantes, na ordem dada: um merge "JUNTAR <id>" por ajudante. Depois roda a suíte de testes inteira; se ela falhar ou houver conflito, nenhum merge fica. Com sucesso, as cópias dos ajudantes juntados são removidas.',
    inputSchema: { type: 'object', properties: { agentes: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_JUNTAR, description: 'agent_id dos ajudantes a juntar, na ordem.' } }, required: ['agentes'] },
    fn: juntar, principal: true },
  { name: 'ramo', description: 'Só o agente principal. Cria o ramo de trabalho a partir do HEAD e faz checkout; se ele já existe, só faz checkout. Recusa sem mexer em nada se houver RED pendente, mudança não commitada nas pastas da config ou nome inválido para o git. Não grava código.',
    inputSchema: { type: 'object', properties: { nome: { type: 'string', description: 'nome do ramo (ex.: trabalho/minha-tarefa)' } }, required: ['nome'] }, fn: ramo, principal: true, semLimpar: true },
  { name: 'enviar', description: 'Só o agente principal. Envia ao GitHub os commits do ramo atual: git push -u origin <ramo atual> (nunca --force, nem outro ramo, nem tags). Recusa com HEAD destacado e no ramo alvo, main ou master. Devolve a saída do git. No ramo trabalho/<assunto>, commita antes as mudanças livres da config; se commits, revisões e a verificação de cada sessão conferem, grava a prova no commit do GitHub (o ramo pode ser juntado de outra máquina); senão diz o que falta para juntar. Use no fim, depois de verificar.',
    inputSchema: { type: 'object', properties: {} }, fn: enviar, principal: true },
  { name: 'abrir_pr', description: 'Só o agente principal. Do ramo trabalho/<assunto> já enviado (mcp__balcao__enviar) e com a suíte inteira verde no HEAD: abre o PR (pronto) contra o ramo alvo da config e pede a revisão do Codex neste SHA. Idempotente: com o PR já aberto devolve o número; com cabeça nova, pede a revisão dela (uma vez por SHA). Depois: mcp__balcao__estado_pr.',
    inputSchema: { type: 'object', properties: {} }, fn: abrirPr, principal: true },
  { name: 'estado_pr', description: 'Lê o PR do ramo atual e o veredito do Codex no SHA da cabeça (revisões, comentários de linha e comentários gerais): PENDENTE, SEM ACHADOS no <sha> ou ACHADOS (lista). Só leitura.',
    inputSchema: { type: 'object', properties: {} }, fn: estadoPr },
  { name: 'juntar_principal', description: 'Só o agente principal. Junta o PR do ramo atual no ramo alvo da config (merge comum sobre a ponta conferida, sem force, sem apagar o ramo; alvo protegido no GitHub é recusado) depois de conferir commits, revisões e a verificação de cada sessão e de rodar a suíte sobre a junção com o alvo atual, e SÓ com o Codex sem achados no SHA atual da cabeça e a autorização literal do Ewerton: em autorizacao, a cópia exata de uma mensagem que ele digitou nesta conversa DEPOIS do resultado do Codex, com aprovação clara do juntar: cita o juntar/merge ou o nº do PR, ou é um consentimento curto ("sim", "pode", "ok"...) que responde direto à sua pergunta, a última que você fez antes dela e depois do "sem achados" — pergunte ao Ewerton se pode juntar o PR #N no principal; a resposta dele vale como vier. Sem pergunta nem condição. Deploy só pela ferramenta publicar, com autorização literal do Ewerton (na hora ou prévia).',
    inputSchema: { type: 'object', properties: { autorizacao: { type: 'string', description: 'cópia exata do texto do Ewerton autorizando juntar' } }, required: ['autorizacao'] }, fn: juntarPrincipal, principal: true },
  { name: 'github', description: 'GitHub livre (API REST de https://api.github.com). Leitura (GET/HEAD) de qualquer coisa; escrita (POST/PUT/PATCH/DELETE) só da lista do que é permitido: issues (criar, editar, fechar, labels, assignees), comentários de issue e de PR, reações, título/corpo/draft de PR (sem base, estado nem merge), comentários de revisão de linha e respostas, pedido de revisores; o resto (status, check-runs, deploys, ambientes...) é recusado. Vale para o principal e para ajudantes, sem despacho. Recusa (antes de chamar o GitHub): escrita de código (contents, git/*, merges, merge de PR, update-branch, graphql) — use mcp__balcao__enviar / mcp__balcao__abrir_pr / mcp__balcao__juntar_principal; proteção, regras, segredos, hooks, chaves, colaboradores, disparos e o próprio repositório; qualquer escrita nos repositórios da trava; menção ao @codex. Resposta: "HTTP <status>" e o JSON (cortado em 40 000 caracteres).',
    inputSchema: { type: 'object', properties: { metodo: { type: 'string', description: 'GET, HEAD, POST, PUT, PATCH ou DELETE' },
      caminho: { type: 'string', description: 'caminho da API começando por "/", sem host (ex.: /repos/<dono>/<repo>/issues?state=open)' },
      corpo: { type: 'object', description: 'corpo JSON da escrita (opcional)' } }, required: ['metodo', 'caminho'] }, fn: githubLivre, livre: true },
  { name: 'publicar', description: 'Só o agente principal. Publica (deploy) o ramo alvo da config: roda o comando "deploy" da config na raiz (sem shell, como usuário sem privilégio, com tempo-limite) e devolve a saída com os segredos mascarados. Só publica merge conferido pelo juntar_principal. Só no ramo alvo, sem mudança pendente e com o HEAD igual ao origin/<alvo> (buscado na hora); não faz push, merge nem commit. Exige a autorização literal do Ewerton em autorizacao — a cópia exata de uma mensagem que ele digitou nesta conversa: NA HORA, depois do merge do HEAD, respondendo à sua pergunta "posso publicar o <alvo>?" (vale "sim", "pode", "ok"... ou "pode publicar"); ou PRÉVIA, na forma "pode publicar quando o Codex passar" / "pode fazer o deploy depois do merge", que só vale com o merge do HEAD registrado pelo juntar_principal. Cada autorização publica uma vez. Registra em publicar.jsonl.',
    inputSchema: { type: 'object', properties: { autorizacao: { type: 'string', description: 'cópia exata do texto do Ewerton autorizando publicar' } }, required: ['autorizacao'] }, fn: publicar, principal: true, semLimpar: true },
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
  if (method === 'tools/list') return responder(id, { tools: FERRAMENTAS.map(({ fn, despacho: _d, livre: _l, ...t }) => t) });
  if (method === 'tools/call') {
    const f = FERRAMENTAS.find(t => t.name === (params && params.name));
    if (!f) return responder(id, null, { code: -32602, message: 'ferramenta desconhecida' });
    const args = (params && params.arguments) || {};
    // USO NORMAL: a ferramenta livre (github) não usa despacho, config, trava nem cópia.
    if (f.livre) return responder(id, await f.fn(args));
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
      if (f.principal && !ctx) return responder(id, recusa('sem_despacho — ' + f.name + ' exige despacho gravado pela porta (hook PreToolUse).'));
      if (f.principal && agente) return responder(id, recusa('so_principal — ' + f.name + ' é só do agente principal; um ajudante (despacho com agent_id) não chama ' + f.name + '.'));
    }
    // DECISAO VIVA: toda chamada confere se o humano já respondeu os pedidos de decisão (nunca derruba a chamada).
    try { resolverDecisoes({ ctx }); } catch (e) { /* a fila fica como está */ }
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
    const cfgCtx = { pastas: PASTAS, alvo: ALVO, deploy: DEPLOY };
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

function criarBalcao({ revisor, tempoRevisorMs, github }) {
  if (typeof revisor !== 'function') throw new Error('criarBalcao: revisor obrigatório');
  if (REVISOR) throw new Error('criarBalcao: o revisor já foi definido neste processo');
  REVISOR = revisor;
  GITHUB = githubDaSessao(github); // JUNTAR PRINCIPAL: o falso só com a marca de teste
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
  return require('./entregar').entregar(argv, depsDaDecisao(revisorDaEntrega(revisor)))
    .then(r => { process.stdout.write(r.linha + '\n'); process.exit(r.rc); });
}
// O que a decisão (entregar.js) usa do balcão: --entregar, enviar e juntar_principal.
function depsDaDecisao(revisorFinal) {
  return { env: process.env, despachos: dirDespachos(), motivoConfig, balcaoJs: __filename, git, caminhoConfig: n => path.join(PROJETOS, n + '.json'), testeSeguro, codigoSeguro,
    // Verificador do GREEN (A4.1.8): o ao lado do balcão, com o sha256 do prompt que o balcão usa.
    // Ambiente limpo; as pastas de teste só passam com a marca de teste (o verificador também exige a marca dele).
    verificador: () => ({ caminho: path.join(__dirname, 'verificar_revisao.js'), node: NODE, raiz: RAIZ,
      prompt: sha256(fs.readFileSync(path.join(__dirname, 'revisor_prompt.md'), 'utf8')),
      env: { PATH: PATH_LIMPO, LANG: 'C.UTF-8', ...(modoTeste() ? { BALCAO_PROJETOS: PROJETOS, ...(PARECERES ? { BALCAO_PARECERES: PARECERES } : {}) } : {}) } }),
    // Registros de entrega (A4.1.9): pasta root 0700; em modo de teste, por variável.
    entregas: dirEntregas(), estado: [dirEntregas(), dirDespachos(), PARECERES].filter(Boolean), stopLimpo: carregarStopLimpo, flock: BIN.flock, esperaTravaMs: esperaTravaMs(),
    // AJ9b + DECISAO VIVA: a fila de decisões, resolvida antes (respondidos e órfãos saem); os pendentes barram.
    pareceres: PARECERES, decisoes: DECISOES, decisoesVivas: () => resolverDecisoes({ entrega: true }), fresco,revisaoFinal: (base, head) => revisaoFinal(base, head, revisorFinal),
    managedMcp: (modoTeste() && process.env.BALCAO_MANAGED_MCP) || path.join(require('./revisor_cli').DIR_GERENCIADA, 'managed-mcp.json'),
    managedSettings: (modoTeste() && process.env.BALCAO_MANAGED_SETTINGS) || path.join(require('./revisor_cli').DIR_GERENCIADA, 'managed-settings.json') };
}

module.exports = { TEMPO_GITHUB_MS, TEMPO_HISTORIA_MS, canonGitHub, motivoEscritaGitHub, argsCurlGitHub, respostaGitHub, REPOS_DA_TRAVA, criarBalcao, lerAutorizacaoPrevia, motivoLockfileDeploy, ACOES_AUTORIZACAO, ESPERA_TRAVA_PADRAO_MS, esperaTravaMs, revisorReal, revisorDaEntrega, entregarCli, githubReal, githubDaSessao, skillDeQuemChama, skillNoTranscript, carregarAceitaSkill, guardarNpmrc };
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
