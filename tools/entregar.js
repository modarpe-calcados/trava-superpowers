'use strict';
const crypto = require('crypto');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
// Barreira `entregar` (A4, desenho DESENHO_A4_ENTREGAR.md): `node tools/balcao.js --entregar --projeto <nome> --head <sha>`.
// Saída: rc 0 + "ENTREGA_OK id=<id> head=<sha> base=<sha> alvo=<branch> registro_sha256=<sha256 do registro>", ou rc ≠ 0 + "ENTREGA_RECUSADA: <token> — <detalhe>".
// O balcao.js chama `entregar(argv, deps)`; as funções do balcão (config, git, revisão) chegam por `deps`.

const NOME_PROJETO = /^[a-z0-9][a-z0-9._-]{0,63}$/; // a mesma regex do --projeto do balcão
const RE_HEAD = /^[0-9a-f]{40}$/;

class Recusa extends Error {
  constructor(token, detalhe) { super(token + ' — ' + detalhe); this.token = token; this.detalhe = detalhe; }
}
const recusa = (token, detalhe) => { throw new Recusa(token, detalhe); };
// v10 P2: o material local (despacho, parecer ou conversa) NÃO EXISTE nesta máquina. Só esses três pontos chamam isto; a
// recusa não é lançada: entra em `faltas` com os commits que ficam sem conferência, e só uma prova do GitHub que cubra todos
// a supre. Qualquer outra recusa (material presente que diz não) é lançada na hora e é final.
const ausente = (faltas, commits, token, detalhe) => { faltas.push(Object.assign(new Recusa(token, detalhe), { ausente: true, commits })); };
const naoExiste = arq => { try { fs.lstatSync(arq); return false; } catch (e) { return e.code === 'ENOENT'; } };

// argv sem "node balcao.js": exatamente ['--entregar', '--projeto', <nome>, '--head', <sha>].
function lerArgv(argv) {
  const valor = flag => { const i = argv.indexOf(flag); return i < 0 ? undefined : argv[i + 1]; };
  const nome = valor('--projeto');
  if (nome === undefined) recusa('projeto_ausente', 'informe --projeto <nome>');
  if (typeof nome !== 'string' || !NOME_PROJETO.test(nome)) recusa('projeto_invalido', JSON.stringify(nome).slice(0, 80));
  const head = valor('--head');
  if (head === undefined) recusa('head_ausente', 'informe --head <sha de 40 hex>');
  if (typeof head !== 'string' || !RE_HEAD.test(head)) recusa('head_invalido', JSON.stringify(head).slice(0, 80));
  if (argv.length !== 5 || argv[0] !== '--entregar' || argv[1] !== '--projeto' || argv[3] !== '--head') {
    recusa('argv_invalido', 'uso: --entregar --projeto <nome> --head <sha>');
  }
  return { projeto: nome, head };
}

// Condição 2: a config do projeto pelo validador do A3 (motivoConfig do balcão: config_projeto.mjs sem alterar,
// raiz = esta pasta, teste compatível). O validador já exige `alvo` como branch válida.
function conferirConfig(deps) {
  const motivo = deps.motivoConfig();
  if (motivo) recusa('config', motivo);
}

// Condição 3 (achado 3 da SP): o managed-mcp (dono root, sem escrita alheia) registra ESTE balcão com o nome
// `balcao` — é desse nome que vêm as ferramentas mcp__balcao__* que o despacho reconhece — e com --projeto <nome>.
// args: [..., <caminho absoluto deste balcao.js>, '--projeto', <nome>, ...].
function conferirServidor(deps, projeto) {
  const arq = deps.managedMcp;
  let st, cfg;
  try { st = fs.lstatSync(arq); } catch (e) { recusa('servidor_nome', 'managed-mcp ausente: ' + arq); }
  if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022)) recusa('servidor_nome', 'managed-mcp não é arquivo do root sem escrita alheia: ' + arq);
  try { cfg = JSON.parse(fs.readFileSync(arq, 'utf8')); } catch (e) { recusa('servidor_nome', 'managed-mcp ilegível'); }
  const s = cfg && cfg.mcpServers && Object.prototype.hasOwnProperty.call(cfg.mcpServers, 'balcao') ? cfg.mcpServers.balcao : null;
  if (!s || typeof s !== 'object' || !Array.isArray(s.args)) recusa('servidor_nome', 'managed-mcp sem o servidor `balcao`');
  const eu = fs.realpathSync(deps.balcaoJs);
  const i = s.args.findIndex(a => {
    if (typeof a !== 'string' || !path.isAbsolute(a)) return false;
    try { return fs.realpathSync(a) === eu; } catch (e) { return false; }
  });
  if (i < 0) recusa('servidor_nome', '`balcao` do managed-mcp não aponta para ' + eu);
  if (s.args[i + 1] !== '--projeto' || s.args[i + 2] !== projeto) recusa('servidor_nome', '`balcao` do managed-mcp sem --projeto ' + projeto);
}

// Condição 4 (invariante de negações, RED k): o managed-settings (dono root, sem escrita alheia) nega as seis
// ferramentas pelo nome nu — "Bash(git:*)" nega só parte e não conta.
const NEGACOES = ['Bash', 'PowerShell', 'Monitor', 'Write', 'Edit', 'NotebookEdit'];
// v10 M1: o comando INTEIRO de um gancho dos kits (nuvem e PC): só os caminhos variam, e a falha tem de sair com 2. [1] script, [2] despacho.
const COMANDO_DO_KIT = /^(?:PORTA_[A-Z_]+=\/[\w./-]+ )?\/usr\/bin\/timeout -s KILL 20 (?:\/usr\/bin\/sudo -n )?\/[\w./-]+\/node (\/[\w./@+-]+)( --despacho)? \|\| (?:exit 2|\{ echo '[^']*' >&2; exit 2; \})$/;
// v10 D4: forma A (as seis negações) ou forma B (sandbox). Devolve protege(caminho): o agente não o escreve por ferramenta nenhuma.
function conferirProtecao(deps, cfg) {
  const arq = deps.managedSettings;
  let st, ger;
  try { st = fs.lstatSync(arq); } catch (e) { recusa('invariante_negacoes', 'managed-settings ausente: ' + arq); }
  if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022)) recusa('invariante_negacoes', 'managed-settings não é arquivo do root sem escrita alheia: ' + arq);
  try { ger = JSON.parse(fs.readFileSync(arq, 'utf8')); } catch (e) { recusa('invariante_negacoes', 'managed-settings ilegível'); }
  const deny = ger && ger.permissions && ger.permissions.deny;
  if (!Array.isArray(deny)) recusa('invariante_negacoes', 'managed-settings sem permissions.deny');
  const faltam = NEGACOES.filter(f => !deny.includes(f));
  if (!faltam.length) return () => true;
  // Forma B (v10 D4): as ferramentas ficam abertas, e quem protege é o sandbox + as regras e ganchos gerenciados.
  const objeto = v => v && typeof v === 'object' ? v : {};
  const lista = v => Array.isArray(v) ? v : [];
  const sb = objeto(ger.sandbox), ganchos = objeto(ger.hooks);
  const dentro = (p, d) => p === d || p.startsWith(d + '/');
  // O `*` da regra vale dentro de um componente (Edit(//var/lib/balcao*/**), do kit); outro metacaractere fica literal: não casa e recusa.
  const negaEdit = deny.map(r => /^Edit\(\/(\/.+)\/\*\*\)$/.exec(r)).filter(Boolean)
    .map(m => new RegExp('^' + m[1].split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '(/|$)'));
  const semEscrita = lista(objeto(sb.filesystem).denyWrite).filter(d => typeof d === 'string');
  const protege = p => semEscrita.some(d => dentro(p, d)) && negaEdit.some(r => r.test(p));
  const gancho = (evento, ferramentas, casa) => lista(ganchos[evento]).some(g => g && (!g.matcher || g.matcher === '*' ||
    ferramentas.every(f => String(g.matcher).split('|').includes(f))) && lista(g.hooks).some(h => h && h.type === 'command' && !h.async && !h.asyncRewake && casa(COMANDO_DO_KIT.exec(String(h.command)) || [])));
  const porta = nome => ([, script, despacho]) => !despacho && ['/etc/claude-code/porta/', '/etc/claude-code/'].some(d => script === d + nome + '.mjs');
  const despacho = m => { try { return !!m[2] && fs.realpathSync(m[1]) === fs.realpathSync(deps.balcaoJs); } catch (e) { return false; } };
  const gravam = Object.values(FERRAMENTA_DO_TIPO);
  let raiz; try { raiz = fs.realpathSync(cfg.raiz); } catch (e) { recusa('invariante_negacoes', 'raiz do projeto ilegível: ' + cfg.raiz); }
  const falta = Object.entries({
    'sandbox ligado': sb.enabled === true, 'sandbox.failIfUnavailable': sb.failIfUnavailable === true,
    'sandbox sem escape (allowUnsandboxedCommands: false)': sb.allowUnsandboxedCommands === false,
    'sandbox sem excludedCommands': sb.excludedCommands === undefined || (Array.isArray(sb.excludedCommands) && !sb.excludedCommands.length),
    'GitHub negado na rede do sandbox': ['github.com', '*.github.com'].every(d => lista(objeto(sb.network).deniedDomains).includes(d)),
    'allowManagedHooksOnly': ger.allowManagedHooksOnly === true, 'allowManagedPermissionRulesOnly': ger.allowManagedPermissionRulesOnly === true,
    'bypass desligado': ger.permissions.disableBypassPermissionsMode === 'disable', 'ganchos ligados': !ger.disableAllHooks,
    'gancho da porta': gancho('PreToolUse', gravam, porta('porta')), 'gancho do despacho deste balcão': gancho('PreToolUse', gravam, despacho),
    'gancho do Agent': gancho('PreToolUse', ['Agent'], porta('porta_agent')), 'gancho do Stop': gancho('Stop', [], porta('porta_stop')),
  }).filter(([, ok]) => !ok).map(([nome]) => nome);
  for (const d of [...[...cfg.codigo, cfg.testes.pasta, '.git', 'tools'].map(x => path.join(raiz, x)), '/etc', ...deps.estado])
    if (!protege(path.join(d, '.').replace(/\/$/, ''))) falta.push('pasta protegida (denyWrite e Edit negado): ' + d);
  if (falta.length) recusa('invariante_negacoes', 'managed-settings não nega: ' + faltam.join(', ') + '; e a proteção por sandbox está incompleta: ' + falta.join('; '));
  return protege;
}

// Condição 5: o --head pedido é o HEAD atual do repo e não há nada fora dele (índice, rastreados, não rastreados).
function conferirHead(deps, head, comLivres) {
  let atual, sujo;
  try { atual = deps.git('rev-parse', '--verify', '-q', 'HEAD^{commit}').trim(); } catch (e) { recusa('head_divergente', 'repo sem HEAD'); }
  if (atual !== head) recusa('head_divergente', 'HEAD atual é ' + atual);
  try { sujo = deps.git('status', '--porcelain', '--untracked-files=all'); } catch (e) { recusa('head_divergente', 'git status falhou'); }
  if (sujo !== '' && !comLivres) recusa('head_divergente', 'árvore de trabalho suja: ' + sujo.split('\n')[0]);
}

// A config já validada (condição 2): os bytes lidos UMA vez; daqui saem o alvo e o sha256 que vai ao registro.
function lerConfig(deps, projeto) {
  let bytes, cfg;
  try { bytes = fs.readFileSync(deps.caminhoConfig(projeto)); cfg = JSON.parse(bytes.toString('utf8')); }
  catch (e) { recusa('config', 'config ilegível depois de validada'); }
  if (!cfg || typeof cfg.alvo !== 'string') recusa('config', 'config sem alvo');
  return { cfg, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

// Condição 6: BASE = ponta da branch `alvo` (só refs/heads: tag de mesmo nome não serve); BASE ancestral de HEAD.
function conferirBase(deps, alvo, head) {
  let base;
  try { base = deps.git('rev-parse', '--verify', '-q', 'refs/heads/' + alvo + '^{commit}').trim(); }
  catch (e) { recusa('base_divergente', 'branch alvo inexistente: ' + alvo); }
  try { deps.git('merge-base', '--is-ancestor', base, head); }
  catch (e) { recusa('base_divergente', 'ponta de ' + alvo + ' (' + base + ') não é ancestral de HEAD'); }
  return base;
}

// Mudanças de um commit contra o pai: [{ status, caminho }] (sem detecção de renomeação: renomear = D + A).
function mudancas(deps, pai, c) {
  const campos = deps.git('diff-tree', '-r', '--no-renames', '--no-commit-id', '--name-status', '-z', pai, c).split('\0');
  const r = [];
  for (let i = 0; i + 1 < campos.length; i += 2) if (campos[i]) r.push({ status: campos[i], caminho: campos[i + 1] });
  return r;
}

// Condição 7: todo commit de BASE..HEAD é RED ou GREEN do balcão, na forma exata que o balcao.js grava:
//   RED: <teste> sha256=<h>                       GREEN: <teste> <- <a>,<b>
//                                                 
//   Sessao: <s>                                   Revisao: aprovado sha256=<H>
//   Despacho: <d>                                 Revisao-Modelo: <m>
//                                                 Sessao: <s>
//                                                 Despacho: <d>
// Trailers (regex do A2) nas duas últimas linhas, uma vez só → senão commit_sem_sessao. Linear desde BASE; RED =
// só o teste novo (testes.pasta) com aquele sha256; GREEN logo sobre o RED do mesmo teste, tocando exatamente os
// arquivos listados (config.codigo); sem RED pendente no fim; faixa vazia não é entrega → senão commit_estranho.
// O RED ainda pode levar testes mudados ("Muda-teste:") e arquivos de apoio ("Apoio:"): ver corpoDoRed e conferirApoios.
// A4.1.14: o Despacho de cada commit RED/GREEN tem de estar em <despachos>/usados/<d>.json (como o consumirDespacho
// do A2 deixa: arquivo do root 0600, lido sem seguir link, com o próprio tool_use_id), com a session_id do trailer
// Sessao e o tool_name da ferramenta do tipo do commit; um despacho só vale para UM commit → senão commit_sem_sessao.
// AJPLANO: o RED pode ter "Passo: N" (N ≥ 1) logo antes de Sessao; "PLANO: <s>" (despacho de registrar_plano da sessão s)
// só cria/altera docs/planos/<s>.md, fora de RED pendente. O passo não é reconferido contra o plano (o balcão já o faz).
const FERRAMENTA_DO_TIPO = { RED: 'mcp__balcao__registrar_red', GREEN: 'mcp__balcao__registrar_green', PLANO: 'mcp__balcao__registrar_plano' };
FERRAMENTA_DO_TIPO.COBERTURA = 'mcp__balcao__registrar_cobertura'; // COBERTURA (19/12)
function conferirUsado(deps, c, sessao, d, tipo, vistos, faltas) {
  const sem = motivo => recusa('commit_sem_sessao', c + ' (despacho ' + d + ': ' + motivo + ')');
  if (vistos.has(d)) sem('já é o despacho de ' + vistos.get(d));
  vistos.set(d, c);
  if (typeof deps.despachos !== 'string' || !path.isAbsolute(deps.despachos)) recusa('erro_interno', 'pasta de despachos não informada');
  const usados = path.join(deps.despachos, 'usados');
  const falta = motivo => ausente(faltas, [c], 'commit_sem_sessao', c + ' (despacho ' + d + ': ' + motivo + ')');
  for (const [p, modo] of [[deps.despachos, null], [usados, 0o700]]) {
    let st; try { st = fs.lstatSync(p); } catch (e) { if (naoExiste(p)) return falta(p + ' não existe'); sem(p + ' ilegível'); }
    if (!st.isDirectory() || st.uid !== 0 || (modo === null ? (st.mode & 0o022) : (st.mode & 0o7777) !== modo)) sem(p + ' não é pasta do root sem escrita alheia');
  }
  let reg = null;
  try { reg = require('./despacho').lerDespacho(path.join(usados, d + '.json'), d); }
  catch (e) { if (e && e.code === 'ENOENT') return falta('não está em usados/'); sem('usados/' + d + '.json ilegível (' + ((e && (e.code || e.message)) || e) + ')'); }
  if (!reg) sem('usados/' + d + '.json não é do root 0600 com esse tool_use_id');
  if (reg.session_id !== sessao) sem('session_id ' + JSON.stringify(reg.session_id) + ' ≠ Sessao ' + sessao);
  if (reg.tool_name !== FERRAMENTA_DO_TIPO[tipo]) sem('tool_name ' + JSON.stringify(reg.tool_name) + ' ≠ ' + FERRAMENTA_DO_TIPO[tipo]);
}

const RE_RED = /^RED: (\S+) sha256=([0-9a-f]{64})$/;
const RE_GREEN = /^GREEN: (\S+) <- (\S+)$/;
// AJPLANO: plano da sessão (registrar_plano) e o trailer do passo no RED ("Passo: N", N inteiro ≥ 1, logo antes de Sessao).
const RE_PLANO = /^PLANO: (\S+)$/;
const RE_PASSO = /^Passo: [1-9]\d*$/;
// COBERTURA (19/12): teste de cobertura (registrar_cobertura) para comportamento que já existe. Assunto, linha vazia,
// "Passo: N" e os trailers Sessao/Despacho.
const RE_COBERTURA = /^COBERTURA: (\S+) sha256=([0-9a-f]{64})$/;
// `novo` só acrescenta linhas a `velho`: cada linha de `velho` (com a quebra dela) aparece em `novo`, na mesma ordem;
// nenhuma removida nem alterada (as novas entram em qualquer ponto). Usado pelo balcão e pela condição 7.
function soAcrescenta(velho, novo) {
  const linhas = t => t.match(/[^\n]*\n|[^\n]+$/g) || [];
  const vs = linhas(velho);
  let i = 0;
  for (const l of linhas(novo)) if (i < vs.length && l === vs[i]) i++;
  return i === vs.length;
}
// I2 (18/12): 1ª linha do corpo do RED corrigido; o balcão grava o motivo numa linha só, sem espaço nas pontas.
const RE_CORRIGE = /^corrige RED anterior: \S(?:.*\S)?$/;
// MUDAR PROVA (18/12): RED que muda teste JÁ APROVADO (declarado no passo do plano aprovado, que o balcão confere): uma
// linha "Muda-teste: <arq> anterior=<sha256 da versão do pai>" por teste alterado, logo antes de "Passo: N" (obrigatório).
const RE_MUDA = /^Muda-teste: (\S+) anterior=([0-9a-f]{64})$/;
// APOIO DO RED (23/12): "outros" do registrar_red leva arquivo de apoio da pasta de testes (ajudante, fixture): uma linha
// "Apoio: <arq> sha256=<do conteúdo no commit>" por arquivo, depois das Muda-teste e antes do Passo.
const RE_APOIO = /^Apoio: (\S+) sha256=([0-9a-f]{64})$/;
// Corpo do RED entre a linha vazia e os trailers: [Muda-teste...] [Apoio...] [Passo: N]. Devolve { mudas, apoios }, ou null
// se o corpo está fora dessa forma (Muda-teste sem Passo, fora de ordem, mal formado ou outra linha qualquer).
function corpoDoRed(corpo) {
  let k = 0;
  while (k < corpo.length && RE_MUDA.test(corpo[k])) k++;
  let a = k;
  while (a < corpo.length && RE_APOIO.test(corpo[a])) a++;
  const resto = corpo.slice(a);
  if (resto.length > 1 || (resto.length === 1 && !RE_PASSO.test(resto[0]))) return null;
  if (k > 0 && resto.length !== 1) return null;
  return { mudas: corpo.slice(0, k).map(l => { const x = RE_MUDA.exec(l); return { arquivo: x[1], anterior: x[2] }; }),
    apoios: corpo.slice(k, a).map(l => { const x = RE_APOIO.exec(l); return { arquivo: x[1], hash: x[2] }; }) };
}
// Regra do arquivo de APOIO, uma só para o balcão (RED, juntar) e para o entregar. Cada teste tem a pasta própria dele, tests/foo.test.js →
// tests/foo.apoio/, sem subpasta; o nome tem uma extensão da lista e nenhum outro ponto. Assim o apoio não entra na frente de
// arquivo de outro teste, não cai em pasta que outro teste lê e não muda como o node, o git ou a sessão funcionam.
// `testes` = { pasta, sufixo } da config. As três devolvem null quando serve, ou o motivo.
const RE_ARQ_APOIO = /^[A-Za-z0-9_-]+\.(js|mjs|cjs|json|sql|txt|csv|xml|html)$/;
const emPastaDeApoio = caminho => caminho.split('/').slice(0, -1).some(parte => parte.endsWith('.apoio'));
const pastaDeApoio = (teste, testes) => teste.slice(0, -testes.sufixo.length) + '.apoio/';
function motivoNomeDeApoio(nome, testes) {
  if (nomeProibido(nome)) return 'nome proibido';
  if (!RE_ARQ_APOIO.test(nome)) return 'o nome tem de ser só letras sem acento, números, _ ou -, com uma extensão entre .js .mjs .cjs .json .sql .txt .csv .xml .html';
  if (nome.toLowerCase().endsWith(testes.sufixo.toLowerCase())) return 'segue o padrão de teste';
  return /^index\./i.test(nome) ? 'index não é aceito (o node o acha pelo nome da pasta)' : null;
}
function motivoApoio(caminho, teste, testes) {
  const pasta = pastaDeApoio(teste, testes);
  if (emPastaDeApoio(teste)) return teste + ' está dentro de uma pasta de apoio';
  if (typeof caminho !== 'string' || !caminho.startsWith(pasta)) return 'o apoio de ' + teste + ' fica só em ' + pasta;
  const nome = caminho.slice(pasta.length);
  return nome.includes('/') ? pasta + ' não tem subpasta' : motivoNomeDeApoio(nome, testes);
}
// As pastas de apoio de uma árvore inteira ([{ modo, caminho }]): só arquivo comum de nome aceito, e nunca dois com o mesmo nome sem a
// extensão (sem diferenciar maiúsculas): o require('./regra') escolheria um deles.
function motivoPastasDeApoio(itens, testes) {
  const vistos = new Map();
  for (const { modo, caminho } of itens) {
    const partes = caminho.startsWith(testes.pasta + '/') ? caminho.slice(testes.pasta.length + 1).split('/') : [];
    const k = partes.findIndex(parte => parte.endsWith('.apoio'));
    if (k < 0) continue;
    if (k !== partes.length - 2) return caminho + (k === partes.length - 1 ? ' não é pasta' : ': pasta de apoio não tem subpasta');
    if (modo !== '100644') return caminho + ' não é arquivo comum 100644';
    const nome = partes[k + 1], motivo = motivoNomeDeApoio(nome, testes);
    if (motivo) return caminho + ': ' + motivo;
    const chave = (caminho.slice(0, -nome.length) + nome.split('.')[0]).toLowerCase();
    if (vistos.has(chave)) return caminho + ' tem o mesmo nome de ' + vistos.get(chave) + ' (sem a extensão, sem diferenciar maiúsculas)';
    vistos.set(chave, caminho);
  }
  return null;
}
// A mesma conta na árvore de `rev` mais os arquivos que entrariam nela.
function motivoArvoreDeApoio(git, rev, testes, novos = []) {
  const itens = git('ls-tree', '-r', '-z', rev, '--', testes.pasta).split('\0').filter(Boolean)
    .map(l => ({ modo: l.slice(0, 6), caminho: l.slice(l.indexOf('\t') + 1) }));
  return motivoPastasDeApoio([...itens, ...novos.map(caminho => ({ modo: '100644', caminho }))], testes);
}
// Confere os apoios de um RED e devolve `mudou` sem os novos (o resto segue nas regras de sempre). As linhas do RED pendente
// (corrige) vêm na frente, na mesma ordem; as demais são arquivos novos deste commit. Apoio que já existe nunca muda.
function conferirApoios(deps, c, teste, apoios, doPend, mudou, estranho) {
  if (JSON.stringify(apoios.slice(0, doPend.length)) !== JSON.stringify(doPend)) estranho('RED corrigido sem as linhas Apoio do RED pendente');
  const novos = apoios.slice(doPend.length), nomes = novos.map(x => x.arquivo);
  if (new Set(nomes).size !== nomes.length) estranho('linha Apoio repetida');
  for (const { arquivo: a, hash } of novos) {
    const motivo = motivoApoio(a, teste, deps.testes);
    if (motivo) estranho(a + ' não serve de apoio: ' + motivo);
    if (!mudou.some(x => x.caminho === a && x.status === 'A')) estranho('Apoio ' + a + ' não é arquivo novo deste commit');
    if (!deps.git('ls-tree', c, '--', a).startsWith('100644 blob ')) estranho('Apoio ' + a + ': link simbólico ou modo diferente');
    if (crypto.createHash('sha256').update(deps.git('cat-file', 'blob', c + ':' + a)).digest('hex') !== hash) estranho('sha256 do apoio ' + a + ' não bate com a linha Apoio');
  }
  return mudou.filter(x => !nomes.includes(x.caminho));
}
function lerCommit(deps, c) {
  const bruto = deps.git('cat-file', 'commit', c);
  const corte = bruto.indexOf('\n\n');
  const pais = bruto.slice(0, corte).split('\n').filter(l => l.startsWith('parent ')).map(l => l.slice(7));
  const linhas = (corte < 0 ? '' : bruto.slice(corte + 2)).replace(/\n$/, '').split('\n');
  return { pais, linhas, n: linhas.length };
}

// Um commit RED/GREEN de um segmento linear (a linha principal ou o lado de um ajudante). st = { anterior, pend,
// vistos, commits }: anterior é o pai exigido; vistos é compartilhado entre os segmentos (despacho não se reusa).
function conferirSegmento(deps, c, st) {
  const { RE_ID, RE_SESSAO } = require('./despacho');
  const { pais, linhas, n } = lerCommit(deps, c);
  const ms = /^Sessao: (.*)$/.exec(linhas[n - 2] || ''), md = /^Despacho: (.*)$/.exec(linhas[n - 1] || '');
  const trailers = linhas.filter(l => /^(Sessao|Despacho|Juntar):/.test(l)).length;
  if (n < 4 || !ms || !md || !RE_SESSAO.test(ms[1]) || !RE_ID.test(md[1]) || trailers !== 2)
    recusa('commit_sem_sessao', c + ' sem trailers Sessao/Despacho válidos no fim');
  // Assunto nem RED nem GREEN: não há ferramenta a conferir; o commit_estranho abaixo recusa.
  let tipo = RE_RED.test(linhas[0]) ? 'RED' : RE_GREEN.test(linhas[0]) ? 'GREEN' : RE_PLANO.test(linhas[0]) ? 'PLANO' : null;
  if (!tipo && RE_COBERTURA.test(linhas[0])) tipo = 'COBERTURA';
  if (tipo) conferirUsado(deps, c, ms[1], md[1], tipo, st.vistos, st.faltas);
  const estranho = motivo => recusa('commit_estranho', c + ' (' + motivo + ')');
  if (pais.length !== 1 || pais[0] !== st.anterior) estranho('não é linear sobre o commit anterior');
  let mudou = mudancas(deps, st.anterior, c);
  const comum = { sha: c, sessao: ms[1], despacho: md[1] };
  let m;
  let corpo;
  // I2 (18/12): RED corrigido (corrige:"motivo" no balcão) = "corrige RED anterior: <motivo>" logo depois da linha vazia.
  const corrige = n >= 5 && RE_CORRIGE.test(linhas[2] || '');
  if ((m = RE_RED.exec(linhas[0])) && linhas[1] === '' && n >= 4 && (corpo = corpoDoRed(linhas.slice(corrige ? 3 : 2, n - 2)))) {
    const teste = m[1], { mudas, apoios } = corpo;
    mudou = conferirApoios(deps, c, teste, apoios, corrige && st.pend ? st.pend.apoios : [], mudou, estranho);
    if (corrige) {
      // Filho do RED pendente do MESMO teste; só regrava esse teste (status M). Se o RED da cadeia muda prova, repete
      // as MESMAS linhas Muda-teste (sha da prova ORIGINAL, conferido contra o pai do 1º RED da cadeia).
      if (!st.pend || st.pend.teste !== teste) estranho('corrige sem RED pendente do mesmo teste');
      // MUDATESTE PENDENTE (18/12): a correção pode ACRESCENTAR linhas Muda-teste (prova aprovada declarada no passo do
      // plano depois do RED), depois das do RED pendente (iguais, na mesma ordem). Cada nova: teste de testes.pasta, não
      // o do assunto nem repetida, tocada (M) neste commit e com o sha anterior = blob do pai (a prova aprovada: a cadeia
      // não a tocou). O commit toca só o teste do assunto e testes com Muda-teste, todos já existentes (M).
      const doPend = st.pend.mudas.length;
      if (JSON.stringify(mudas.slice(0, doPend)) !== JSON.stringify(st.pend.mudas)) estranho('RED corrigido com Muda-teste diferente do RED pendente');
      const permitidos = [teste, ...mudas.map(x => x.arquivo)];
      if (!mudou.length || mudou.some(x => x.status !== 'M' || !permitidos.includes(x.caminho))) estranho('RED corrigido não regrava só o teste do RED pendente e os testes com Muda-teste');
      const vistas = new Set(st.pend.mudas.map(x => x.arquivo));
      for (const x of mudas.slice(doPend)) {
        if (x.arquivo === teste || vistas.has(x.arquivo) || deps.testeSeguro(x.arquivo) !== x.arquivo || !mudou.some(y => y.caminho === x.arquivo)) {
          estranho('RED corrigido com Muda-teste novo inválido (' + x.arquivo + ')');
        }
        vistas.add(x.arquivo);
        const antes = deps.git('cat-file', 'blob', st.anterior + ':' + x.arquivo);
        if (crypto.createHash('sha256').update(antes).digest('hex') !== x.anterior) estranho('Muda-teste novo na correção de ' + x.arquivo + ': sha anterior não bate com o commit pai');
      }
    } else {
    if (st.pend) estranho('RED sobre RED pendente');
    if (deps.testeSeguro(teste) !== teste) estranho('teste fora de testes.pasta');
    if (!mudas.length) {
      if (mudou.length !== 1 || mudou[0].status !== 'A' || mudou[0].caminho !== teste) estranho('RED não é só o teste novo');
    } else {
      // MUDAR PROVA: só os testes declarados nas linhas Muda-teste (o do assunto entre eles), todos já existentes (M), cada
      // um com o sha anterior igual ao blob do pai.
      const declarados = mudas.map(x => x.arquivo);
      // (Muda-teste repetido cai na comparação de conjuntos abaixo: a lista ordenada não bate com a dos arquivos tocados.)
      if (!declarados.includes(teste) || declarados.some(a => deps.testeSeguro(a) !== a)) estranho('Muda-teste fora de testes.pasta ou sem o teste do assunto');
      if (mudou.some(x => x.status !== 'M') || JSON.stringify(mudou.map(x => x.caminho).sort()) !== JSON.stringify([...declarados].sort()))
        estranho('RED que muda teste não toca exatamente os testes declarados em Muda-teste');
      for (const x of mudas) {
        const antes = deps.git('cat-file', 'blob', st.anterior + ':' + x.arquivo);
        if (crypto.createHash('sha256').update(antes).digest('hex') !== x.anterior) estranho('Muda-teste de ' + x.arquivo + ': sha anterior não bate com o commit pai');
      }
    }
    } // fim do RED não corrigido
    const conteudo = deps.git('cat-file', 'blob', c + ':' + teste);
    if (crypto.createHash('sha256').update(conteudo).digest('hex') !== m[2]) estranho('sha256 do teste não bate com o assunto');
    st.pend = { teste, sha: c, mudas, apoios };
    st.commits.push({ ...comum, tipo: 'RED', teste });
  } else if ((m = RE_GREEN.exec(linhas[0])) && n === 6 && linhas[1] === '' &&
      /^Revisao: aprovado sha256=[0-9a-f]{64}$/.test(linhas[2]) && /^Revisao-Modelo: \S+$/.test(linhas[3])) {
    if (!st.pend || st.pend.teste !== m[1]) estranho('GREEN sem o RED do mesmo teste logo abaixo');
    const arqs = m[2].split(',');
    if (new Set(arqs).size !== arqs.length || arqs.some(a => deps.codigoSeguro(a) !== a)) estranho('arquivo fora de config.codigo');
    if (arqs.some(nomeProibido)) estranho('nome proibido no GREEN: ' + arqs.find(nomeProibido));
    const tocados = mudou.map(x => x.caminho).sort();
    if (mudou.some(x => x.status !== 'A' && x.status !== 'M') || JSON.stringify(tocados) !== JSON.stringify([...arqs].sort()))
      estranho('GREEN não toca exatamente os arquivos listados');
    st.pend = null;
    st.commits.push({ ...comum, tipo: 'GREEN', teste: m[1] });
  } else if ((m = RE_PLANO.exec(linhas[0])) && n === 4 && linhas[1] === '') {
    // Só o docs/planos/<sessao>.md da própria sessão (do trailer), criado ou alterado; nunca sobre RED pendente.
    if (st.pend) estranho('PLANO sobre RED pendente');
    if (m[1] !== ms[1]) estranho('PLANO de outra sessão');
    const arq = 'docs/planos/' + ms[1] + '.md';
    if (mudou.length !== 1 || (mudou[0].status !== 'A' && mudou[0].status !== 'M') || mudou[0].caminho !== arq) estranho('PLANO não é só ' + arq);
    st.commits.push({ ...comum, tipo: 'PLANO' });
  } else if ((m = RE_COBERTURA.exec(linhas[0])) && n === 5 && linhas[1] === '' && RE_PASSO.test(linhas[2])) {
    // COBERTURA (19/12): só um teste de testes.pasta, novo (A) ou existente (M) só com linhas acrescentadas, com o sha256
    // do assunto; nunca sobre RED pendente (o GREEN dele ficaria longe do RED).
    const teste = m[1];
    if (st.pend) estranho('COBERTURA sobre RED pendente');
    if (deps.testeSeguro(teste) !== teste) estranho('COBERTURA fora de testes.pasta');
    if (mudou.length !== 1 || mudou[0].caminho !== teste || (mudou[0].status !== 'A' && mudou[0].status !== 'M')) estranho('COBERTURA não é só o teste do assunto');
    const conteudo = deps.git('cat-file', 'blob', c + ':' + teste);
    if (crypto.createHash('sha256').update(conteudo).digest('hex') !== m[2]) estranho('sha256 da COBERTURA não bate com o assunto');
    if (mudou[0].status === 'M' && !soAcrescenta(deps.git('cat-file', 'blob', st.anterior + ':' + teste), conteudo)) estranho('COBERTURA remove ou altera linha do teste');
    st.commits.push({ ...comum, tipo: 'COBERTURA', teste });
  } else estranho('não é RED, GREEN, PLANO nem COBERTURA do balcão');
  st.anterior = c;
}

// AJ4B.3: merge "JUNTAR <id>" que a ferramenta juntar do balcao.js grava (git merge --no-ff):
//   JUNTAR <id>
//
//   Sessao: <s>
//   Juntar: <id>
// Dois pais: o 1º é o commit anterior da linha principal; o 2º é a ponta do ramo do ajudante. O lado (commits de
// pai1..pai2) é uma cadeia LINEAR de RED/GREEN que parte de um commit da linha principal e passa pela MESMA
// conferência de segmento (com os despachos vistos compartilhados) e termina sem RED pendente. O merge em si não
// traz nada próprio: cada arquivo do resultado é o de um dos pais, e só muda em relação a um pai o que o outro
// lado mudou desde a raiz do ramo.
const RE_AGENTE = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/; // o mesmo formato de agent_id do balcao.js
function conferirJuntar(deps, c, st) {
  const { RE_SESSAO } = require('./despacho');
  const { pais, linhas, n } = lerCommit(deps, c);
  const estranho = motivo => recusa('commit_estranho', c + ' (' + motivo + ')');
  const mj = /^JUNTAR (.*)$/.exec(linhas[0]);
  if (!mj) estranho('merge que não é JUNTAR do balcão');
  const ms = /^Sessao: (.*)$/.exec(linhas[2] || ''), mid = /^Juntar: (.*)$/.exec(linhas[3] || '');
  const trailers = linhas.filter(l => /^(Sessao|Despacho|Juntar):/.test(l)).length;
  if (n !== 4 || linhas[1] !== '' || !ms || !mid || !RE_SESSAO.test(ms[1]) || !RE_AGENTE.test(mj[1]) || mid[1] !== mj[1] || trailers !== 2)
    recusa('commit_sem_sessao', c + ' sem trailers Sessao/Juntar válidos no fim');
  if (pais.length !== 2 || pais[0] !== st.anterior) estranho('JUNTAR não tem 2 pais sobre o commit anterior');
  if (st.pend) estranho('JUNTAR sobre RED pendente');
  let lado;
  try { lado = deps.git('rev-list', '--reverse', '--topo-order', pais[0] + '..' + pais[1]).split('\n').filter(Boolean); }
  catch (e) { estranho('rev-list do lado falhou'); }
  if (!lado.length) estranho('JUNTAR sem commits do ajudante');
  const raizLado = lerCommit(deps, lado[0]).pais[0];
  if (!raizLado) estranho('lado do ajudante sem raiz');
  try { deps.git('merge-base', '--is-ancestor', raizLado, pais[0]); } catch (e) { estranho('lado do ajudante não parte da linha principal'); }
  const sub = { anterior: raizLado, pend: null, vistos: st.vistos, faltas: st.faltas, commits: st.commits };
  for (const l of lado) conferirSegmento(deps, l, sub);
  if (sub.anterior !== pais[1]) estranho('lado do ajudante não é linear até o 2º pai');
  if (sub.pend) estranho('lado do ajudante termina em RED sem GREEN');
  const nomes = (a, b) => new Set(mudancas(deps, a, b).map(x => x.caminho));
  const doPrincipal = nomes(raizLado, pais[0]), doLado = nomes(raizLado, pais[1]);
  const vsPrincipal = nomes(pais[0], c), vsLado = nomes(pais[1], c);
  for (const f of vsPrincipal) if (!doLado.has(f)) estranho('merge muda ' + f + ' que o ajudante não mudou');
  for (const f of vsLado) if (!doPrincipal.has(f)) estranho('merge muda ' + f + ' que a linha principal não mudou');
  for (const f of vsPrincipal) if (vsLado.has(f)) estranho('merge difere dos dois pais em ' + f);
  st.commits.push({ sha: c, sessao: ms[1], tipo: 'JUNTAR', agente: mj[1] });
  st.anterior = c;
}

// LIVRES item 3: o commit "LIVRES" que o juntar/entregar gravam (commitLivres), só na linha principal:
//   LIVRES
//
//   <caminho>          (um por linha: exatamente os caminhos que o commit toca)
// Linear sobre o anterior, com `livres` na config, sem RED pendente embaixo (o GREEN tem de ser filho do RED) e
// cada caminho passando no conferirLivres (arquivo regular = blob 100644/100755; removido; o resto é 'outro').
// Não entra nas sessões nem no verificador (só GREEN); a revisão final e o teste fresco só olham código e testes.
function conferirCommitLivres(deps, c, st, livres, reservadas) {
  const estranho = motivo => recusa('commit_estranho', c + ' (LIVRES ' + motivo + ')');
  const { pais, linhas, n } = lerCommit(deps, c);
  if (!livres) estranho('sem livres na config');
  if (pais.length !== 1 || pais[0] !== st.anterior) estranho('não tem um só pai, o commit anterior');
  if (st.pend) estranho('sobre RED pendente');
  const campos = deps.git('diff-tree', '-r', '--no-renames', '--no-commit-id', '--raw', '-z', st.anterior, c).split('\0');
  const itens = [];
  for (let i = 0; i + 1 < campos.length; i += 2) {
    if (!campos[i]) continue;
    const [, modo, , , status] = campos[i].replace(/^:/, '').split(' ');
    const tipo = status === 'D' ? 'removido' : modo === '100644' || modo === '100755' ? 'arquivo' : 'outro';
    itens.push({ caminho: campos[i + 1], tipo });
  }
  const corpo = linhas.slice(2), tocados = itens.map(x => x.caminho);
  if (n < 3 || linhas[1] !== '' || !itens.length || new Set(corpo).size !== corpo.length ||
      JSON.stringify([...corpo].sort()) !== JSON.stringify([...tocados].sort())) estranho('corpo não lista exatamente os caminhos tocados');
  const ruins = conferirLivres(livres, itens, reservadas);
  if (ruins.length) estranho('fora dos livres: ' + ruins.slice(0, 20).join(', '));
  st.commits.push({ sha: c, tipo: 'LIVRES' });
  st.anterior = c;
}
function conferirCommits(deps, base, head, cfg = {}, faltas = []) {
  const livres = Array.isArray(cfg.livres) ? cfg.livres : null;
  const testes = { pasta: pastaNormal(cfg.testes.pasta), sufixo: cfg.testes.padrao.slice(1) };
  deps = { ...deps, testes }; // vale também para o lado do ajudante (conferirJuntar)
  let lista;
  try { lista = deps.git('rev-list', '--reverse', '--first-parent', base + '..' + head).split('\n').filter(Boolean); }
  catch (e) { recusa('commit_estranho', 'rev-list falhou'); }
  if (!lista.length) recusa('commit_estranho', 'nada a entregar: BASE = HEAD');
  const st = { anterior: base, pend: null, vistos: new Map(), faltas, commits: [] };
  for (const c of lista) {
    const lc = lerCommit(deps, c);
    if (lc.linhas[0] === 'LIVRES') conferirCommitLivres(deps, c, st, livres, livres ? reservadasDe(cfg) : []);
    else if (lc.pais.length > 1) conferirJuntar(deps, c, st);
    else conferirSegmento(deps, c, st);
  }
  if (st.pend) recusa('commit_estranho', st.pend.sha + ' (RED sem GREEN)');
  // Cada RED foi conferido sozinho; dois deles (ou dois ajudantes) ainda podem pôr arquivos de mesmo nome na mesma pasta de apoio.
  const motivo = motivoArvoreDeApoio(deps.git, head, testes);
  if (motivo) recusa('commit_estranho', head + ' (pasta de apoio da árvore final: ' + motivo + ')');
  return st.commits;
}
// As sessões da entrega: os trailers Sessao dos commits que a condição 7 aceitou, sem repetição, ordenadas (vão ao registro).
const sessoesDe = commits => [...new Set(commits.filter(c => c.tipo !== 'LIVRES').map(c => c.sessao))].sort();

// Condição 8 (desenho §2, linha 7): cada GREEN passa no verificar_revisao.js, com o sha fixado aqui (o mesmo que
// vai ao registro) e os valores esperados de quem chama: --projeto, --modelo claude-opus-5-5, sha256 do
// revisor_prompt.md do balcão. O arquivo é conferido pelo sha antes de rodar; ele mora na pasta
// root do balcão (o balcao.js já o carrega), então não troca entre a conferência e o exec.
const SHA_VERIFICADOR = 'd4aff2ff9726024418fe5476911b86a7495836b4b39ebb76aeecfd0c2e061c5d';
const MODELO_REVISAO = 'claude-opus-5-5';
function conferirRevisoes(deps, projeto, commits, faltas) {
  const v = deps.verificador();
  let bytes;
  try { bytes = fs.readFileSync(v.caminho); } catch (e) { recusa('revisao_invalida', 'verificador ilegível: ' + v.caminho); }
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (sha !== SHA_VERIFICADOR) recusa('revisao_invalida', 'verificador ' + v.caminho + ' com sha256 ' + sha + ' (esperado ' + SHA_VERIFICADOR + ')');
  for (const c of commits) {
    if (c.tipo !== 'GREEN') continue;
    const r = spawnSync(v.node, [v.caminho, '--repo', v.raiz, '--projeto', projeto, '--prompt-sha256', v.prompt,
      '--modelo', MODELO_REVISAO, c.sha],
      { env: v.env, cwd: '/', encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024 });
    const saida = String(r.stdout || '').trim();
    if (r.status === 0 && /^REVISAO_OK \(1 commit\(s\)\)$/.test(saida)) continue;
    const detalhe = c.sha + ': ' + (saida.split('\n')[0] || 'verificador falhou (rc ' + r.status + ')').slice(0, 400);
    const parecer = cobertura(deps, c.sha + '^', c.sha).pareceres[0];
    if (parecer && naoExiste(path.join(deps.pareceres, parecer + '.json'))) ausente(faltas, [c.sha], 'revisao_invalida', detalhe);
    else recusa('revisao_invalida', detalhe);
  }
  return sha;
}

// Pasta do registro: diretório de verdade (não link), do root, sem acesso de grupo/outros. `criar` = mkdir 0700 se faltar.
function pastaSegura(d) {
  try { fs.mkdirSync(d, 0o700); } catch (e) { if (e.code !== 'EEXIST') recusa('registro_inseguro', 'não criou ' + d + ': ' + e.code); }
  let st;
  try { st = fs.lstatSync(d); } catch (e) { recusa('registro_inseguro', 'pasta ausente: ' + d); }
  if (!st.isDirectory() || st.uid !== 0 || (st.mode & 0o077)) recusa('registro_inseguro', d + ' não é pasta do root 0700');
}

// Registro (desenho §3, passo 9): <entregas>/<nome>/<id>.json, root 0600, O_EXCL; id = sha256(nome|base|head|tree|
// sha256 da config). Mesmo pedido de novo → o registro existente tem de ser este (fora `quando`): mesmo id, nada
// reescrito. A ref refs/balcao/entregas/<id> = head é criada só se não existir; existente em outro commit → recusa.
// Bytes do registro: a ÚNICA serialização (gravar e recalcular usam esta). `quando` vai por último.
const bytesDoRegistro = (dados, quando) => Buffer.from(JSON.stringify({ ...dados, quando }, null, 2) + '\n', 'utf8');
const quandoValido = q => typeof q === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(q) &&
  Number.isFinite(Date.parse(q)) && new Date(q).toISOString() === q;

// A4.1.15: registro já existente (pedido repetido; todas as conferências já foram refeitas antes de chegar aqui) →
// recalcula os bytes com os dados de agora e o `quando` gravado; só aceita se forem byte a byte iguais aos do disco.
// Nunca sobrescreve.
function idDoRegistro(deps, projeto, config, base, head) {
  const tree = deps.git('rev-parse', '--verify', '-q', head + '^{tree}').trim();
  return { tree, id: crypto.createHash('sha256').update([projeto, base, head, tree, config.sha256].join('|')).digest('hex') };
}
// A4.3-10: pedido repetido (mesmo id = o mesmo código, base e config) → o parecer da revisão final já gravado no
// registro do root vale de novo; o revisor não é chamado outra vez. Sem registro (ou sem o campo) → null. Um registro
// estranho não passa daqui: o gravarRegistro ainda o compara byte a byte com o recalculado.
function parecerJaRegistrado(deps, projeto, config, base, head) {
  const arq = path.join(deps.entregas, projeto, idDoRegistro(deps, projeto, config, base, head).id + '.json');
  let st;
  try { st = fs.lstatSync(arq); } catch (e) { return null; }
  if (!st.isFile() || st.uid !== 0 || (st.mode & 0o7777) !== 0o600) return null;
  let reg;
  try { reg = JSON.parse(fs.readFileSync(arq, 'utf8')); } catch (e) { return null; }
  const sha = reg && typeof reg === 'object' ? reg.parecer_final_sha256 : undefined;
  return typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha) ? sha : null;
}

function gravarRegistro(deps, projeto, config, base, head, commits, verificadorSha, testeFresco, parecerFinalSha) {
  const { tree, id } = idDoRegistro(deps, projeto, config, base, head);
  const dados = { projeto, alvo: config.cfg.alvo, base, head, tree, sessoes: sessoesDe(commits),
    commits, config_sha256: config.sha256, verificador_sha256: verificadorSha, parecer_final_sha256: parecerFinalSha, teste_fresco: testeFresco };
  const ref = 'refs/balcao/entregas/' + id;
  let refAtual = '';
  try { refAtual = deps.git('rev-parse', '--verify', '-q', ref).trim(); } catch (e) { refAtual = ''; }
  if (refAtual !== '' && refAtual !== head) recusa('registro_divergente', ref + ' já aponta para ' + refAtual);
  pastaSegura(deps.entregas);
  const pasta = path.join(deps.entregas, projeto);
  pastaSegura(pasta);
  const arq = path.join(pasta, id + '.json');
  const k = fs.constants;
  let fd = null, bytes = null;
  try { fd = fs.openSync(arq, k.O_WRONLY | k.O_CREAT | k.O_EXCL | k.O_NOFOLLOW, 0o600); }
  catch (e) { if (e.code !== 'EEXIST') recusa('registro_inseguro', 'não criou ' + arq + ': ' + e.code); }
  if (fd !== null) {
    try {
      fs.fchmodSync(fd, 0o600);
      bytes = bytesDoRegistro(dados, new Date().toISOString());
      fs.writeSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
  } else {
    let st, velho;
    try { st = fs.lstatSync(arq); } catch (e) { recusa('registro_divergente', arq + ' sumiu'); }
    if (!st.isFile() || st.uid !== 0 || (st.mode & 0o7777) !== 0o600) recusa('registro_divergente', arq + ' não é arquivo do root 0600');
    try { bytes = fs.readFileSync(arq); velho = JSON.parse(bytes.toString('utf8')); } catch (e) { recusa('registro_divergente', arq + ' ilegível'); }
    const quando = velho && typeof velho === 'object' && !Array.isArray(velho) ? velho.quando : undefined;
    if (!quandoValido(quando)) recusa('registro_divergente', arq + ' sem quando válido');
    if (!bytesDoRegistro(dados, quando).equals(bytes)) recusa('registro_divergente', arq + ' difere, byte a byte, do registro recalculado');
  }
  if (refAtual === '') {
    try { deps.git('update-ref', ref, head, '0'.repeat(40)); } catch (e) { recusa('registro_divergente', 'não criou ' + ref); }
  }
  return { id, registroSha: crypto.createHash('sha256').update(bytes).digest('hex') };
}

// Trava de entrega (A4.1.10, item 16): flock exclusivo em <entregas>/<nome>.lock, a MESMA para o --entregar e para o
// registrar_red/registrar_green. Arquivo do root 0600, aberto sem seguir link. O flock(1) recebe o fd herdado (3):
// a trava fica na descrição de arquivo aberta, que é deste processo — dura até fecharmos o fd. Espera limitada
// (esperaMs); estourou → ocupado_entrega. Devolve { solta() }; lança Recusa.
// Espera padrão da trava (item 16): 30 s. Exportada; o balcao.js usa esta mesma no --entregar e no registrar_red/green.
const ESPERA_TRAVA_PADRAO_MS = 30000;
// AJ4B.4: `copia` (agent_id) dá a trava DA CÓPIA, <entregas>/<nome>.<agent_id>.lock; sem ela, a do projeto.
// Ordem fixa para quem toma várias (juntar, --entregar): projeto primeiro, depois cópias por ordem alfabética.
function abrirTrava({ entregas, nome, copia, esperaMs }) {
  if (!NOME_PROJETO.test(String(nome))) recusa('erro_interno', 'nome do projeto inválido para a trava (quem chama valida antes)');
  if (copia !== undefined && !RE_AGENTE.test(String(copia))) recusa('erro_interno', 'agent_id inválido para a trava da cópia');
  if (!Number.isInteger(esperaMs) || esperaMs <= 0) recusa('erro_interno', 'espera da trava inválida');
  pastaSegura(entregas);
  const arq = path.join(entregas, nome + (copia === undefined ? '' : '.' + copia) + '.lock');
  const k = fs.constants;
  let fd;
  try { fd = fs.openSync(arq, k.O_RDWR | k.O_CREAT | k.O_NOFOLLOW | k.O_NONBLOCK, 0o600); }
  catch (e) { recusa('registro_inseguro', 'trava ' + arq + ': ' + e.code); }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== 0 || st.nlink !== 1) recusa('registro_inseguro', arq + ' não é arquivo do root');
    if ((st.mode & 0o7777) !== 0o600) fs.fchmodSync(fd, 0o600);
  } catch (e) { fs.closeSync(fd); throw e; }
  return { fd, arq, args: ['-x', '-w', String(esperaMs / 1000), '-E', '75', '3'], prazo: esperaMs + 15000 };
}
function travaTomada(t, status, erro, nome) {
  if (status === 75) recusa('ocupado_entrega', 'outra entrega/registro do projeto ' + nome + ' segura ' + t.arq + ' há mais de ' + Math.round((t.prazo - 15000) / 1000) + ' s');
  if (status !== 0) recusa('erro_interno', 'flock falhou (' + (erro ? erro.code : 'rc ' + status) + ')');
  return { solta: () => { try { fs.closeSync(t.fd); } catch (e) { /* já fechado */ } } };
}
function tomarTrava({ entregas, nome, copia, flock, esperaMs }) {
  const t = abrirTrava({ entregas, nome, copia, esperaMs });
  try {
    const r = spawnSync(flock, t.args, { stdio: ['ignore', 'ignore', 'pipe', t.fd], env: {}, timeout: t.prazo });
    return travaTomada(t, r.status, r.error, nome);
  } catch (e) { fs.closeSync(t.fd); throw e; }
}
// AJ4B.4: o servidor MCP atende chamadas concorrentes; a espera não pode parar o laço de eventos.
async function tomarTravaAssincrona({ entregas, nome, copia, flock, esperaMs }) {
  const t = abrirTrava({ entregas, nome, copia, esperaMs });
  try {
    const { status, erro } = await new Promise(resolve => {
      let filho, prazo = null, erro = null, feito = false;
      const fim = status => { if (!feito) { feito = true; clearTimeout(prazo); resolve({ status, erro }); } };
      try { filho = spawn(flock, t.args, { stdio: ['ignore', 'ignore', 'pipe', t.fd], env: {} }); }
      catch (e) { erro = e; return fim(null); }
      filho.on('error', e => { erro = e; fim(null); });
      filho.on('close', st => fim(st));
      filho.stderr.resume();
      prazo = setTimeout(() => { erro = Object.assign(new Error('flock ETIMEDOUT'), { code: 'ETIMEDOUT' }); try { filho.kill('SIGKILL'); } catch (e) { /* já saiu */ } }, t.prazo);
    });
    return travaTomada(t, status, erro, nome);
  } catch (e) { fs.closeSync(t.fd); throw e; }
}

// AJ9b + DECISAO VIVA (18/12): pedido de decisão pendente barra a entrega que leva commits da sessão que pediu.
// O agente declarou (pedir_decisao) a tarefa impossível/contraditória; o pedido fica em <pareceres>/decisoes/ até o
// humano responder na conversa da sessão. deps.decisoesVivas() (do balcao.js) resolve a fila antes: respondido →
// decisoes/respondidas/, órfão (sem transcript legível: sessão morta, pedido antigo ou ilegível) → decisoes/orfas/;
// nenhum dos dois barra. Sobram os pendentes: barra o de sessão com commit nesta entrega e o de outro canal (plano
// escalado, escalada da revisão: global, regra antiga). Pedido de outra sessão não barra. Pasta ausente = nenhum
// pedido; outro erro ao ler a fila recusa (não dá para provar que não há pedido).
function conferirDecisoes(deps, commits) {
  if (typeof deps.decisoesVivas !== 'function') recusa('erro_interno', 'fila de decisões não informada');
  let vivas;
  try { vivas = deps.decisoesVivas(); } catch (e) {
    recusa('decisao_pendente', 'pasta de decisões ilegível (' + (e && e.code) + '): ' + deps.decisoes);
  }
  if (!Array.isArray(vivas)) recusa('erro_interno', 'fila de decisões sem resultado');
  const sessoes = new Set(sessoesDe(commits));
  const barram = vivas.filter(d => !d || typeof d !== 'object' || d.global !== false || sessoes.has(d.sessao));
  if (barram.length) recusa('decisao_pendente', barram.length + ' pedido(s) de decisão em aberto em ' + deps.decisoes + ' (' +
    barram.slice(0, 5).map(d => (d && d.nome) || '?').join(', ') + '); o humano responde na conversa da sessão que pediu e a entrega libera sozinha');
}

// Condição 9 (A4.3): resultado FRESCO. deps.fresco(head) (do balcao.js) roda, numa árvore descartável feita só de
// `head`, o comando de teste da config em cada teste visível, na jaula do teste. Devolve { comando, rc, detalhe };
// rc ≠ 0 → recusa com o rc.
async function conferirFresco(deps, head) {
  if (typeof deps.fresco !== 'function') recusa('erro_interno', 'teste fresco não informado');
  const f = await deps.fresco(head);
  if (!f || typeof f.comando !== 'string' || !Number.isInteger(f.rc)) recusa('erro_interno', 'teste fresco sem resultado');
  if (f.rc !== 0) recusa('teste_fresco_falhou', String(f.detalhe).slice(0, 200) + ' rc=' + f.rc);
  return { comando: f.comando, rc: f.rc };
}

// A4.3 condição 10: revisão final da branch. Só 'aprovado' segue; reprovado (com os motivos) ou indisponível → recusa.
async function conferirRevisaoFinal(deps, base, head) {
  if (typeof deps.revisaoFinal !== 'function') recusa('erro_interno', 'revisão final não informada');
  let p;
  try { p = await deps.revisaoFinal(base, head); } catch (e) { recusa('revisao_final_reprovada', 'revisor indisponível: ' + String(e && e.message).slice(0, 200)); }
  if (!p || p.resultado !== 'aprovado') {
    recusa('revisao_final_reprovada', p && p.resultado === 'recusado' && Array.isArray(p.motivos)
      ? 'reprovada: ' + p.motivos.map(String).join(' | ').slice(0, 600)
      : 'revisor indisponível: ' + String(p && p.causa).slice(0, 200));
  }
  if (typeof p.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256)) recusa('erro_interno', 'revisão final sem sha256 do parecer');
  return p.sha256;
}

// v10 D3: a sessão de cada commit do intervalo concluiu a verification-before-completion DEPOIS do último trabalho dela aqui.
// Recalculado na hora, da conversa que o despacho (root) aponta: outra sessão limpa não cobre a que não verificou.
async function conferirStop(deps, commits, protege, faltas) {
  const { lerDespacho } = require('./despacho');
  const usados = path.join(deps.despachos, 'usados');
  // I4: ausente é só o que não existe (ENOENT). Registro que está aqui e não dá para ler é material: recusa, a prova não o supre.
  const conversaDe = (id, ilegivel) => {
    try { const r = lerDespacho(path.join(usados, id + '.json'), id); if (r) return r; } catch (e) { if (e.code === 'ENOENT') return null; }
    ilegivel.push(id + '.json'); return null;
  };
  for (const sessao of sessoesDe(commits)) {
    const dela = commits.filter(c => c.sessao === sessao);
    const texto = porque => 'sessão ' + sessao + ' ' + porque + '. Próximo passo: nessa sessão, invoque a Skill superpowers:verification-before-completion e chame mcp__balcao__enviar de novo';
    const recusaStop = porque => recusa('sem_verificacao', texto(porque));
    // A prova que suprir a conversa ausente tem de cobrir TODOS os commits da sessão: é o Stop depois do último deles.
    const falta = porque => ausente(faltas, dela.map(c => c.sha), 'sem_verificacao', texto(porque));
    // O commit JUNTAR não traz o despacho dele: sem outro commit da sessão aqui, procura nos despachos usados.
    const ilegivel = [];
    let reg = dela.filter(c => c.despacho).map(c => conversaDe(c.despacho, ilegivel)).pop();
    if (!reg && !naoExiste(usados)) {
      let nomes; try { nomes = fs.readdirSync(usados); } catch (e) { recusaStop('não pôde ser procurada: ' + usados + ' ilegível (' + e.code + ')'); }
      reg = nomes.filter(a => a.endsWith('.json')).map(a => conversaDe(a.slice(0, -5), ilegivel)).find(r => r && r.session_id === sessao);
      if (!reg && ilegivel.length) recusaStop('pode ter o registro num despacho ilegível em ' + usados + ' (' + ilegivel.slice(0, 3).join(', ') + '); peça ao coordenador para conferir esse arquivo');
    }
    if (!reg) { falta('não tem a conversa registrada no despacho'); continue; }
    const transcript = reg.transcript_path;
    if (typeof transcript !== 'string') recusaStop('não tem a conversa registrada no despacho');
    if (!protege(transcript)) recusa('invariante_negacoes', 'a conversa da sessão não está protegida (denyWrite e Edit negado): ' + transcript);
    if (naoExiste(transcript)) { falta('não tem a conversa legível: ' + transcript); continue; }
    // Fim do segundo do último commit dela: na dúvida, a verificação não conta como posterior.
    const aposMs = Math.max(...dela.map(c => Number(deps.git('log', '-1', '--format=%ct', c.sha)) * 1000 + 999));
    const r = (await deps.stopLimpo())({ transcript, aposMs });
    if (!r || r.ok !== true) recusaStop({ sem_transcript: 'não tem a conversa legível: ' + transcript, ambiguo: 'tem horário ilegível na conversa' }[r && r.motivo] ||
      'não concluiu a verificação depois do último trabalho dela');
  }
}
const ancestral = (deps, a, b) => { try { deps.git('merge-base', '--is-ancestor', a, b); return true; } catch (e) { return false; } };
// v10 D7/P1b: `desde` (config do root) = um ponto revisado pelo coordenador, ou a lista deles (o último commit anterior à trava, uma ponta conferida do
// alvo...). O mais novo da lista que está na história do head vira a base quando é mais novo que ela.
// ponta: a do alvo, recém-buscada. Ponto que está no alvo mas não no ramo (aberto antes do marco) não muda a base: o merge-base confere mais, não menos.
const pontosDesde = cfg => (cfg.desde === undefined ? [] : [].concat(cfg.desde));
function baseComDesde(deps, cfg, base, head, ponta) {
  const pontos = pontosDesde(cfg);
  if (!pontos.length) return base;
  const noRamo = pontos.filter(d => ancestral(deps, d, head));
  if (!noRamo.length && ponta && pontos.some(d => ancestral(deps, d, ponta))) return base;
  if (!noRamo.length) recusa('desde_invalido', 'nenhum commit do "desde" da config está na história de ' + head + ': ' + pontos.join(', ') + '. Ou este ramo nasceu antes desse ponto, ou o "desde" está errado. Próximo passo: avise o coordenador; ele confere o "desde" e, se estiver certo, precisa refazer o ramo a partir do ' + cfg.alvo + ' atual (juntar o ' + cfg.alvo + ' neste ramo não resolve: a entrega recusa esse merge)');
  // Em ordem topológica nenhum pai sai antes do filho: o primeiro é o mais novo.
  const desde = deps.git('rev-list', '--topo-order', '-n', '1', ...noRamo).trim();
  if (ancestral(deps, desde, base)) return base;
  if (!ancestral(deps, base, desde)) recusa('desde_invalido', 'o commit "desde" da config não parte da base ' + base + ': ' + desde + '. Próximo passo: avise o coordenador para corrigir o "desde" da config');
  return desde;
}
// O que os trailers de base..sha dizem: as sessões e os pareceres. É o que a prova grava e o que ela tem de repetir ao ser lida.
const cobertura = (deps, base, sha) => {
  const texto = deps.git('log', '--format=%B', base + '..' + sha), de = re => [...new Set([...texto.matchAll(re)].map(m => m[1]))].sort();
  return { sessoes: de(/^Sessao: (.*)$/gm), pareceres: de(/^Revisao: aprovado sha256=([0-9a-f]{64})$/gm) };
};
// v10 P2: a prova íntegra mais nova do ramo (provaEm(sha), lida do GitHub) cobre TODOS os commits sem material local?
// Ela tem de começar na nossa base ou antes: senão sobraria commit sem conferência. Uma mais antiga cobriria menos.
async function provaCobre(deps, faltas, { base, head, provaEm }) {
  for (const sha of deps.git('rev-list', '--first-parent', base + '..' + head).split('\n').filter(Boolean)) {
    let provas; try { provas = await provaEm(sha); } catch (e) { recusa(faltas[0].token, faltas[0].detalhe + ' (e as provas no GitHub não puderam ser lidas: ' + String(e && e.message).slice(0, 200) + ')'); }
    if (!provas.some(p => ancestral(deps, p.base, base))) continue; // M2: basta uma das provas do commit
    const cobertos = new Set(deps.git('rev-list', base + '..' + sha).split('\n'));
    return faltas.every(f => f.commits.every(c => cobertos.has(c)));
  }
  return false;
}
// v10 D3/P2: commits, pareceres e Stop de BASE..HEAD, sempre conferidos aqui por inteiro. Material presente que diz não é
// recusa final, com ou sem prova. Só o que NÃO EXISTE nesta máquina (ramo feito em outra) pode vir da prova do GitHub.
async function conferirTrabalho(deps, { projeto, config, base, head, provaEm }) {
  conferirServidor(deps, projeto);
  const protege = conferirProtecao(deps, config.cfg), faltas = [];
  const commits = conferirCommits(deps, base, head, config.cfg, faltas);
  const verificadorSha = conferirRevisoes(deps, projeto, commits, faltas);
  await conferirStop(deps, commits, protege, faltas);
  if (faltas.length && !(provaEm && await provaCobre(deps, faltas, { base, head, provaEm }))) throw faltas[0];
  return { commits, verificadorSha, sessoes: sessoesDe(commits) };
}
// v10 D3: a decisão comum de incorporar BASE..HEAD, usada pelo --entregar e pelo juntar_principal. Quem chama já tem a trava do
// projeto e já resolveu config, base e head. Recusa lançando Recusa. `arvore`: o que o teste fresco roda (padrão: o head).
async function decidir(deps, { projeto, config, base, head, provaEm, arvore = head, travaCopias = () => {} }) {
  const r = await conferirTrabalho(deps, { projeto, config, base, head, provaEm });
  conferirDecisoes(deps, r.sessoes.map(sessao => ({ sessao })));
  travaCopias([...new Set(r.commits.filter(c => c.tipo === 'JUNTAR').map(c => c.agente))].sort());
  return { ...r, testeFresco: await conferirFresco(deps, arvore) };
}
// Devolve { rc, linha }; nunca lança. deps (do balcao.js): { motivoConfig, caminhoConfig, managedMcp, managedSettings,
// balcaoJs, git, testeSeguro, codigoSeguro, verificador, entregas, flock, esperaTravaMs, env, despachos, decisoes, decisoesVivas, fresco, revisaoFinal }.
async function entregar(argv, deps) {
  let trava = null;
  const travasCopias = [];
  let livresFeito = null;
  // Recusa depois do commit LIVRES: volta o HEAD ao que o operador pediu, com os livres pendentes como estavam.
  const desfazLivres = () => {
    try { if (livresFeito && deps.git('rev-parse', 'HEAD').trim() === livresFeito.depois) deps.git('reset', '-q', livresFeito.antes); }
    catch (e) { /* a recusa original é o que importa */ }
  };
  try {
    // A4.1.12: quem entrega é o root direto; SUDO_USER definida (mesmo vazia) = um operador via sudo → recusa antes de tudo.
    if (!deps.env || typeof deps.env !== 'object') recusa('erro_interno', 'ambiente não informado');
    if (Object.prototype.hasOwnProperty.call(deps.env, 'SUDO_USER')) recusa('sudo_operador', 'SUDO_USER definida: rode como root, sem sudo');
    const { projeto } = lerArgv(argv);
    let { head } = lerArgv(argv);
    trava = tomarTrava({ entregas: deps.entregas, nome: projeto, flock: deps.flock, esperaMs: deps.esperaTravaMs });
    conferirConfig(deps);
    const config = lerConfig(deps, projeto);
    const livres = Array.isArray(config.cfg.livres) ? config.cfg.livres : null;
    conferirHead(deps, head, !!livres);
    // LIVRES item 2: com livres, as mudanças fora de HEAD (todas livres, senão recusa) viram um commit LIVRES e a
    // entrega segue com ele como HEAD; recusa depois disso desfaz o commit (catch abaixo).
    if (livres) {
      const h = livresParaCommit(deps, config.cfg, livres);
      if (h !== head) { livresFeito = { antes: head, depois: h }; head = h; }
    }
    const base = baseComDesde(deps, config.cfg, conferirBase(deps, config.cfg.alvo, head), head);
    const { commits, verificadorSha, testeFresco } = await decidir(deps, { projeto, config, base, head,
      // AJ4B.4: e a trava de cada cópia juntada no intervalo (depois da do projeto; cópias em ordem alfabética).
      travaCopias: agentes => { for (const ag of agentes) travasCopias.push(tomarTrava({ entregas: deps.entregas, nome: projeto, copia: ag, flock: deps.flock, esperaMs: deps.esperaTravaMs })); } });
    const parecerFinalSha = parecerJaRegistrado(deps, projeto, config, base, head) || await conferirRevisaoFinal(deps, base, head);
    const { id, registroSha } = gravarRegistro(deps, projeto, config, base, head, commits, verificadorSha, testeFresco, parecerFinalSha);
    // A4.1.13: linha exata, nessa ordem.
    return { rc: 0, linha: 'ENTREGA_OK id=' + id + ' head=' + head + ' base=' + base + ' alvo=' + config.cfg.alvo + ' registro_sha256=' + registroSha };
  } catch (e) {
    desfazLivres();
    if (e instanceof Recusa) return { rc: 1, linha: 'ENTREGA_RECUSADA: ' + e.token + ' — ' + e.detalhe };
    return { rc: 2, linha: 'ENTREGA_RECUSADA: erro_interno — ' + String(e && e.message).slice(0, 300) };
  } finally {
    for (const t of travasCopias.reverse()) t.solta();
    if (trava) trava.solta();
  }
}

// LIVRES item 2: caminhos livres da config (`livres`, já validados pelo config_projeto.mjs: `pasta/**` ou nome na
// raiz com `*`). Compartilhado pelo juntar (balcao.js) e pelo entregar. Puro: recebe as mudanças fora de HEAD
// [{ caminho, tipo }] (tipo do lstat: 'arquivo' | 'removido' | 'outro') e as pastas reservadas (código e testes);
// devolve as ruins como texto. Uma mudança só é livre se (1) casa um livre, (2) é arquivo regular ou a remoção de um
// rastreado (symlink, pasta e o resto → recusa) e (3) não cai em código, testes, docs/planos nem componente
// reservado, nem tem extensão executável. Nome com caractere de controle também é ruim (o corpo do commit LIVRES
// lista um caminho por linha).
const LIVRES_RESERVADOS = new Set(['.git', '.claude', 'node_modules', '.github', '.mcp.json', 'CLAUDE.md', 'package.json',
  'package-lock.json', '.npmrc']); // os PROIBIDOS do validador
// Nomes que o balcão não grava em nenhuma pasta (GREEN e apoio do RED) e que o entregar recusa nos commits: a família acima (configuração que o npm,
// o git, o Claude ou o GitHub executam) e os que mudam o que o git mostra ou versiona e o que a sessão lê. Fonte única, sem diferenciar maiúsculas.
// Não entram em LIVRES_RESERVADOS: o .gitignore pode ser `livre` (quem muda é o operador).
const PROIBIDOS = [...LIVRES_RESERVADOS, '.gitattributes', '.gitignore', '.gitmodules', 'AGENTS.md', 'CLAUDE.local.md'];
const nomeProibido = caminho => caminho.split('/').some(parte => PROIBIDOS.some(n => n.toLowerCase() === parte.toLowerCase()));
const LIVRES_EXEC = /\.(sh|js|mjs|cjs|ts|py)$/i;
function casaLivre(padroes, caminho) {
  return padroes.some(p => {
    if (p.endsWith('/**')) return caminho.startsWith(p.slice(0, -2));
    if (caminho.includes('/')) return false;
    return new RegExp('^' + p.split('*').map(t => t.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$').test(caminho);
  });
}
// Mudanças fora de HEAD (com não rastreados, sem detecção de renomeação), com o tipo pelo lstat.
function mudancasForaDeHead(git, raiz) {
  return git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames').split('\0').filter(Boolean).map(e => {
    const caminho = e.slice(3);
    let tipo;
    try { tipo = fs.lstatSync(path.join(raiz, caminho)).isFile() ? 'arquivo' : 'outro'; }
    catch (er) { tipo = er.code === 'ENOENT' ? 'removido' : 'outro'; }
    return { caminho, tipo };
  });
}
// Um commit "LIVRES" do balcão só com esses caminhos (pathspec literal), um por linha no corpo, sem trailers (o
// mesmo no juntar e no entregar, que não tem sessão).
function commitLivres(git, mudancas) {
  const caminhos = mudancas.map(m => m.caminho);
  git('--literal-pathspecs', 'add', '-A', '--', ...caminhos);
  git('commit', '-q', '-m', 'LIVRES\n\n' + caminhos.join('\n'));
}
const pastaNormal = e => path.posix.normalize(e).split('/').filter(p => p !== '' && p !== '.').join('/');
// Pastas reservadas da config (código e testes) para o conferirLivres.
const reservadasDe = cfg => [...cfg.codigo, cfg.testes.pasta].map(pastaNormal);
// No entregar: confere as mudanças fora de HEAD contra os livres; commita se houver. Devolve o HEAD resultante.
function livresParaCommit(deps, cfg, livres) {
  const raiz = deps.git('rev-parse', '--show-toplevel').trim();
  const mud = mudancasForaDeHead(deps.git, raiz);
  const ruins = conferirLivres(livres, mud, reservadasDe(cfg));
  if (ruins.length) recusa('fora_dos_livres', 'mudanças fora de commit que não são livres: ' + ruins.slice(0, 20).join(', ') +
    (ruins.length > 20 ? ' e mais ' + (ruins.length - 20) : '') + '. Nada commitado.');
  if (mud.length) commitLivres(deps.git, mud);
  return deps.git('rev-parse', 'HEAD').trim();
}
function conferirLivres(padroes, mudancas, reservadas) {
  const ruins = [];
  for (const { caminho, tipo } of mudancas) {
    const partes = caminho.split('/');
    const dentroDe = d => caminho === d || caminho.startsWith(d + '/');
    let motivo = null;
    if (/[\x00-\x1f\x7f]/.test(caminho)) motivo = 'nome com caractere de controle';
    else if (!casaLivre(padroes, caminho)) motivo = 'não casa nenhum livre';
    else if (tipo !== 'arquivo' && tipo !== 'removido') motivo = 'não é arquivo regular';
    else if (partes.some(c => LIVRES_RESERVADOS.has(c)) || dentroDe('docs/planos') || reservadas.some(dentroDe)) motivo = 'reservado';
    else if (LIVRES_EXEC.test(caminho)) motivo = 'executável';
    if (motivo) ruins.push(JSON.stringify(caminho) + ' (' + motivo + ')');
  }
  return ruins;
}

module.exports = { decidir, conferirTrabalho, conferirProtecao, baseComDesde, pontosDesde, cobertura, lerConfig, livresParaCommit, LIVRES_RESERVADOS, PROIBIDOS, nomeProibido, emPastaDeApoio, pastaDeApoio, motivoApoio, motivoPastasDeApoio, motivoArvoreDeApoio, soAcrescenta, casaLivre, conferirLivres, mudancasForaDeHead, commitLivres, reservadasDe, entregar, lerArgv, tomarTrava, tomarTravaAssincrona, Recusa, ESPERA_TRAVA_PADRAO_MS, RE_AGENTE };
