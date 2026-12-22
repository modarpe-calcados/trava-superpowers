'use strict';
// Vínculo sessão → despacho → commit (item A2). Sem dependências externas; usado pela porta
// (`node tools/balcao.js --despacho`, chamada pelo hook PreToolUse) e pelo balcão (tools/call).
// O agente não controla nada daqui: o id da chamada vem do claude (hook e _meta do MCP), o ancestral é
// achado pelo /proc/<pid>/exe (o comm é forjável) e o binário do claude é fixado por um "pino" de root.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonico } = require('./verificar_revisao');

const sha256 = t => crypto.createHash('sha256').update(t).digest('hex');

// /proc/<p>/stat: "pid (comm) estado ppid ...". O comm pode ter espaços e ')', então parte depois do ÚLTIMO ') '.
// Depois dele, o campo 3 (estado) é o índice 0: ppid (campo 4) = [1], starttime (campo 22) = [19].
function lerStat(pid) {
  const s = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
  const i = s.lastIndexOf(') ');
  if (i < 0) return null;
  const c = s.slice(i + 2).split(' ');
  return { ppid: Number(c[1]), starttime: c[19] };
}

// Primeiro ANCESTRAL de pid (sem contar o próprio pid) cujo realpath(/proc/<p>/exe) é o binário do pino OU um
// binário cuja pasta é EXATAMENTE pino.ccd_dir (o ccd-cli que o Claude Desktop sobe por SSH; REA 16/12).
function claudeAncestral(pid, pino) {
  if (!pino || typeof pino.exe !== 'string') return null;
  let st;
  try { st = lerStat(pid); } catch (e) { return null; }
  const vistos = new Set();
  while (st && st.ppid > 0 && !vistos.has(st.ppid)) {
    const p = st.ppid; vistos.add(p);
    let exe = null;
    try { exe = fs.realpathSync('/proc/' + p + '/exe'); } catch (e) { exe = null; }
    try { st = lerStat(p); } catch (e) { return null; }
    if (exe !== null && st && (exe === pino.exe || (pino.ccd_dir && path.dirname(exe) === pino.ccd_dir))) return { pid: p, starttime: st.starttime };
  }
  return null;
}

// DESPACHO LEVE (19/12): sha256 de um arquivo lido em blocos de 1 MiB, nunca inteiro na memória (o binário do claude
// tem ~428 MB; o readFileSync inteiro fazia 8 portas juntas passarem de 20 s). Síncrona; lança se a leitura falhar.
const BLOCO_HASH = 1024 * 1024;
function sha256Arquivo(caminho) {
  const h = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(BLOCO_HASH);
  const fd = fs.openSync(caminho, 'r');
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, BLOCO_HASH, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

// Pino: {"exe": "/caminho/real/do/binario", "sha256": "<hex>", "ccd_dir"?: "/pasta/absoluta"} num arquivo comum (não link) de root, sem escrita
// para grupo/outros. O sha do binário é conferido ao carregar, UMA vez por processo (cache por caminho).
// Qualquer defeito → null (e quem usa recusa tudo: fechado).
const PINOS = new Map();
function carregarPino(caminho) {
  if (PINOS.has(caminho)) return PINOS.get(caminho);
  let pino = null;
  try {
    const st = fs.lstatSync(caminho);
    if (st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0) {
      const o = JSON.parse(fs.readFileSync(caminho, 'utf8'));
      if (o && typeof o.exe === 'string' && o.exe.startsWith('/') && typeof o.sha256 === 'string' && /^[0-9a-f]{64}$/.test(o.sha256) &&
          fs.realpathSync(o.exe) === o.exe && sha256Arquivo(o.exe) === o.sha256) {
        const c = o.ccd_dir;
        const ccdOk = c === undefined || (typeof c === 'string' && path.isAbsolute(c) && path.normalize(c) === c && !c.endsWith('/'));
        if (ccdOk) pino = Object.freeze(c === undefined ? { exe: o.exe, sha256: o.sha256 } : { exe: o.exe, sha256: o.sha256, ccd_dir: c });
      }
    }
  } catch (e) { pino = null; }
  PINOS.set(caminho, pino);
  return pino;
}

const hashChamada = (toolName, input) => sha256(toolName + '\n' + canonico(input));

// ---------------- despacho: gravado pela porta (hook PreToolUse), consumido UMA vez pelo balcão ----------------
const RE_ID = /^toolu_[A-Za-z0-9]{1,128}$/;
const RE_SESSAO = /^[A-Za-z0-9-]{1,128}$/;
// AJ4B.1: consultar/estado também passam pela porta, para o balcão saber se quem chama é um ajudante (agent_id)
// e operar na cópia dele. Para essas duas o despacho é opcional no balcão (sem ele, a RAIZ).
const FERRAMENTAS_DESPACHO = new Set(['mcp__balcao__registrar_red', 'mcp__balcao__registrar_green', 'mcp__balcao__registrar_cobertura', 'mcp__balcao__consultar', 'mcp__balcao__estado', 'mcp__balcao__juntar', 'mcp__balcao__pedir_decisao', 'mcp__balcao__avisar_coordenador', 'mcp__balcao__registrar_plano', 'mcp__balcao__ramo', 'mcp__balcao__enviar', 'mcp__balcao__abrir_pr', 'mcp__balcao__juntar_principal', 'mcp__balcao__publicar']);
const TETO_MS = 600000;
const ESPERA_MS = 2000;
const PASSO_MS = 50;
const dorme = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const erro = motivo => ({ ok: false, motivo });

// <dir>/despachos e <dir>/usados: pastas reais de root, 0700 (cria se faltar; se existem com outro dono/modo, recusa).
function pastas(dir) {
  if (typeof dir !== 'string' || !dir.startsWith('/')) throw new Error('pasta de despachos inválida');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const r = {};
  for (const sub of ['despachos', 'usados']) {
    const p = dir.replace(/\/+$/, '') + '/' + sub;
    try { fs.mkdirSync(p, { mode: 0o700 }); fs.chmodSync(p, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const st = fs.lstatSync(p);
    if (!st.isDirectory() || st.uid !== 0 || (st.mode & 0o777) !== 0o700) throw new Error('pasta ' + sub + '/ não é de root 0700');
    r[sub] = p;
  }
  return r;
}

// AJ4B item 4: chamadas negadas por outro hook do mesmo matcher (correm em paralelo com a porta) deixam despacho
// que nunca é consumido. A porta apaga de despachos/ os órfãos com mais de 24 h: só arquivo regular com nome
// <tool_use_id>.json, idade pela mtime do lstat (sem seguir link) contra `agora`. usados/ nunca é tocada (é a
// prova do --entregar, A4.1.14). Falha ao limpar não derruba o despacho.
const ORFAO_MS = 24 * 3600 * 1000;
const RE_ARQ_DESPACHO = /^toolu_[A-Za-z0-9]{1,128}\.json$/;
function limparOrfaos(pasta, agora) {
  let nomes, n = 0;
  try { nomes = fs.readdirSync(pasta); } catch (e) { return 0; }
  for (const nome of nomes) {
    if (!RE_ARQ_DESPACHO.test(nome)) continue;
    try {
      const st = fs.lstatSync(pasta + '/' + nome);
      if (!st.isFile() || !(agora - st.mtimeMs > ORFAO_MS)) continue;
      fs.unlinkSync(pasta + '/' + nome); n++;
    } catch (e) { /* sumiu no meio, ou não deu: fica */ }
  }
  return n;
}

// DESPACHO LEVE (19/12): a validação barata da entrada do hook (sem pino, sem disco). null = válida; senão o erro.
// A porta (balcao.js --despacho) a chama ANTES de carregar o pino; gravarDespacho a repete (mesmos motivos).
function validarEntrada(entrada) {
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) return erro('entrada do hook inválida');
  const { tool_use_id: id, session_id: sessao, transcript_path: transcript, agent_id: agente, tool_name: nome, tool_input: input } = entrada;
  if (typeof id !== 'string' || !RE_ID.test(id)) return erro('tool_use_id inválido');
  if (typeof sessao !== 'string' || !RE_SESSAO.test(sessao)) return erro('session_id inválido');
  if (typeof nome !== 'string' || !FERRAMENTAS_DESPACHO.has(nome)) return erro('tool_name fora do despacho: ' + JSON.stringify(nome));
  // SKILL AJUDANTE (c): o balcão monta caminhos a partir dele (o do ajudante é <dir>/<session_id>/subagents/...):
  // só absoluto, normalizado e com nome <session_id>.jsonl, como as portas (porta.mjs).
  if (typeof transcript !== 'string' || !path.isAbsolute(transcript) || path.normalize(transcript) !== transcript ||
    path.basename(transcript) !== sessao + '.jsonl') return erro('transcript_path inválido');
  if (agente !== undefined && (typeof agente !== 'string' || !RE_SESSAO.test(agente))) return erro('agent_id inválido');
  if (input === undefined) return erro('tool_input ausente');
  return null;
}

function gravarDespacho(entrada, { dir, agora = Date.now(), pino } = {}) {
  try {
    const invalida = validarEntrada(entrada);
    if (invalida) return invalida;
    const { tool_use_id: id, session_id: sessao, transcript_path: transcript, agent_id: agente, tool_name: nome, tool_input: input } = entrada;
    if (!pino) return erro('pino do claude inválido ou ausente');
    const claude = claudeAncestral(process.pid, pino);
    if (!claude) return erro('a porta não roda sob o claude do pino');
    const p = pastas(dir);
    if (fs.existsSync(p.usados + '/' + id + '.json')) return erro('despacho já usado: ' + id);
    const reg = { tool_use_id: id, session_id: sessao, transcript_path: transcript };
    if (agente !== undefined) reg.agent_id = agente;
    Object.assign(reg, { tool_name: nome, hash: hashChamada(nome, input), claude_pid: claude.pid,
      claude_starttime: claude.starttime, criado_em: new Date(agora).toISOString() });
    const fd = fs.openSync(p.despachos + '/' + id + '.json', 'wx', 0o600);
    try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, JSON.stringify(reg) + '\n'); } finally { fs.closeSync(fd); }
    limparOrfaos(p.despachos, agora);
    return { ok: true, despacho: reg };
  } catch (e) {
    return erro(e && e.code === 'EEXIST' ? 'despacho já existe' : 'falha ao gravar despacho: ' + (e && e.message));
  }
}

// Lê o despacho sem seguir link: tem de ser arquivo comum de root, 0600, JSON objeto com o próprio id.
function lerDespacho(caminho, id) {
  const fd = fs.openSync(caminho, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== 0 || (st.mode & 0o777) !== 0o600) return null;
    const o = JSON.parse(fs.readFileSync(fd, 'utf8'));
    return o && typeof o === 'object' && !Array.isArray(o) && o.tool_use_id === id ? o : null;
  } finally { fs.closeSync(fd); }
}

// O consumo em três partes, na mesma ordem nas duas versões: início (id → tool_name → pino → pastas), espera pelo
// arquivo (até esperaMs) e conclusão (lê, confere e renomeia para usados/). Cada parte devolve { fim } com o
// resultado quando a recusa já está decidida.
function inicioConsumo({ toolUseId: id, toolName, pino, dir, esperaMs }, recusa) {
  if (typeof id !== 'string' || !RE_ID.test(id)) return { fim: recusa('tool_use_id inválido') };
  if (typeof toolName !== 'string' || !FERRAMENTAS_DESPACHO.has(toolName)) return { fim: recusa('ferramenta fora do despacho') };
  if (!pino) return { fim: recusa('pino do claude inválido ou ausente') };
  const p = pastas(dir);
  return { p, arq: p.despachos + '/' + id + '.json', limite: Date.now() + Math.max(0, Number(esperaMs) || 0) };
}
const chegou = (c, id) => fs.existsSync(c.arq) || fs.existsSync(c.p.usados + '/' + id + '.json');
function conclusaoConsumo({ toolUseId: id, toolName, args, agora, pino, tetoMs }, c, recusa, esperou) {
  const { p, arq } = c;
  let reg;
  try { reg = lerDespacho(arq, id); } catch (e) { return recusa(e.code === 'ENOENT' ? 'despacho já usado: ' + id : 'despacho ilegível: ' + e.code); }
  if (!reg) return recusa('despacho inválido');
  if (reg.tool_name !== toolName) return recusa('despacho é de ' + reg.tool_name + ', não de ' + toolName);
  if (reg.hash !== hashChamada(toolName, args)) return recusa('argumentos diferentes dos despachados');
  const claude = claudeAncestral(process.pid, pino);
  if (!claude) return recusa('o balcão não roda sob o claude do pino');
  if (claude.pid !== reg.claude_pid || String(claude.starttime) !== String(reg.claude_starttime)) return recusa('despacho de outra sessão do claude');
  const criado = Date.parse(reg.criado_em);
  const idade = agora - criado;
  if (!Number.isFinite(idade) || idade < 0) return recusa('despacho com data inválida');
  if (idade > tetoMs) return recusa('despacho vencido (' + idade + ' ms > ' + tetoMs + ' ms)');
  if (typeof reg.session_id !== 'string' || !RE_SESSAO.test(reg.session_id)) return recusa('despacho sem session_id válido');
  try { fs.renameSync(arq, p.usados + '/' + id + '.json'); } catch (e) {
    return recusa(e.code === 'ENOENT' ? 'despacho já usado: ' + id : 'falha ao consumir despacho: ' + e.code);
  }
  return { ok: true, sessao: reg.session_id, despacho: reg, esperou };
}
const semDespacho = id => 'sem despacho para ' + id + ' (a chamada não passou pelo hook)';

// Síncrono (dorme com Atomics.wait): para quem não atende mais nada enquanto espera.
function consumirDespacho({ toolUseId, toolName, args, dir, agora = Date.now(), pino, tetoMs = TETO_MS, esperaMs = ESPERA_MS } = {}) {
  let esperou = false;
  const recusa = motivo => ({ ok: false, motivo, esperou });
  const o = { toolUseId, toolName, args, dir, agora, pino, tetoMs, esperaMs };
  try {
    const c = inicioConsumo(o, recusa);
    if (c.fim) return c.fim;
    while (!chegou(c, toolUseId)) {
      esperou = true;
      const falta = c.limite - Date.now();
      if (falta <= 0) return recusa(semDespacho(toolUseId));
      dorme(Math.min(PASSO_MS, falta));
    }
    return conclusaoConsumo(o, c, recusa, esperou);
  } catch (e) {
    return recusa('falha no despacho: ' + (e && e.message));
  }
}

// AJ4B.4: assíncrono, para o balcão (servidor com chamadas concorrentes): espera com setTimeout, sem parar o laço
// de eventos. Mesmo prazo total, mesmas conferências, mesma ordem.
async function consumirDespachoAssincrono({ toolUseId, toolName, args, dir, agora, pino, tetoMs = TETO_MS, esperaMs = ESPERA_MS } = {}) {
  let esperou = false;
  const recusa = motivo => ({ ok: false, motivo, esperou });
  const o = { toolUseId, toolName, args, dir, agora, pino, tetoMs, esperaMs };
  try {
    const c = inicioConsumo(o, recusa);
    if (c.fim) return c.fim;
    while (!chegou(c, toolUseId)) {
      esperou = true;
      const falta = c.limite - Date.now();
      if (falta <= 0) return recusa(semDespacho(toolUseId));
      await new Promise(r => setTimeout(r, Math.min(PASSO_MS, falta)));
    }
    // A idade conta a partir de agora (o despacho pode ter chegado durante a espera), salvo `agora` explícito.
    if (agora === undefined) o.agora = Date.now();
    return conclusaoConsumo(o, c, recusa, esperou);
  } catch (e) {
    return recusa('falha no despacho: ' + (e && e.message));
  }
}

module.exports = { claudeAncestral, carregarPino, sha256Arquivo, validarEntrada, hashChamada, gravarDespacho, consumirDespacho, consumirDespachoAssincrono, lerDespacho, limparOrfaos, ORFAO_MS, TETO_MS, ESPERA_MS, RE_ID, RE_SESSAO };
