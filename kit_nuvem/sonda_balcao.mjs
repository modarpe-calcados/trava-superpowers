#!/usr/bin/env node
// sonda_balcao.mjs <pasta tools do balcão instalado> — Tarefa 5 (canário por sessão, decisão do coordenador).
// Sonda FUNCIONAL do balcão instalado, por stdio MCP, num projeto-fixture descartável em /tmp (apagado no fim):
//   consultar responde; (1) registrar_red com um teste que PASSA ⇒ tem de ser RECUSADO ("o teste PASSOU sem código
//   novo"); (2) registrar_green sem RED pendente ⇒ tem de ser RECUSADO ("não há RED pendente").
// Recusa por OUTRO motivo (sem despacho, config etc.) também reprova: a sonda tem de chegar à regra que testa.
// O balcão é COPIADO (pasta tools inteira) para o fixture; a marca balcao.modo-teste.json só existe na cópia e
// desvia as pastas de sistema (/etc/balcao, /srv, /var/lib) para dentro do fixture — o projeto real e o /srv real
// não são tocados. O hook PreToolUse é imitado: `node <cópia>/balcao.js --despacho` grava o despacho (agent_id
// "sonda") e o pino do "claude" é o próprio node desta sonda (o ancestral que o balcão procura).
// O revisor recebe um token inexistente: se alguma das chamadas o acionasse, falharia por revisor indisponível.
// Saída: linhas "sonda: ..." com o tempo de cada chamada; rc 0 = as duas recusas certas, rc 1 = qualquer outra coisa.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawn, spawnSync, execFileSync } from 'node:child_process'

const ORIGEM = process.argv[2]
const PRAZO_MS = 60000
const NOME = 'fixture-sonda'
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex')
const falhar = (m) => { console.log('sonda: FALHOU: ' + m); process.exitCode = 1 }

// cria a pasta temporária e a entrega a montar(): se montar() lançar no meio, quem chamou ainda apaga T
function criarTemp () {
  if (!ORIGEM || !fs.existsSync(path.join(ORIGEM, 'balcao.js'))) throw new Error('balcao.js ausente em ' + ORIGEM)
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sonda-balcao-'))
}

function montar (T) {
  fs.chmodSync(T, 0o755)
  const P = path.join(T, NOME)
  fs.mkdirSync(path.join(P, 'testes'), { recursive: true })
  fs.mkdirSync(path.join(P, 'src'))
  fs.cpSync(ORIGEM, path.join(P, 'tools'), { recursive: true })
  if (sha256(fs.readFileSync(path.join(P, 'tools', 'balcao.js'))) !== sha256(fs.readFileSync(path.join(ORIGEM, 'balcao.js')))) {
    throw new Error('cópia do balcao.js difere do instalado')
  }
  fs.writeFileSync(path.join(P, 'testes', '.gitkeep'), '')
  fs.writeFileSync(path.join(P, 'src', '.gitkeep'), '')
  fs.writeFileSync(path.join(P, 'tools', 'balcao.modo-teste.json'), '{}\n', { mode: 0o644 })
  const git = (...a) => execFileSync('git', ['-C', P, '-c', 'user.name=sonda', '-c', 'user.email=sonda@localhost', '-c', 'commit.gpgsign=false', ...a], { stdio: 'pipe' })
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'base')
  // árvore do projeto como o instalador deixa: root, sem escrita de grupo/outros, legível por todos
  execFileSync('chmod', ['-R', 'go-w,o+rX', P])
  const d = (n, m) => { const c = path.join(T, n); fs.mkdirSync(c, { recursive: true }); fs.chmodSync(c, m); return c }
  const projetos = d('projetos', 0o755)
  fs.writeFileSync(path.join(projetos, NOME + '.json'), JSON.stringify({
    esquema: 1, raiz: P, claude: '/root/.claude', alvo: 'main', testes: { pasta: 'testes', padrao: '*.test.mjs' },
    codigo: ['src'], teste: [fs.realpathSync(process.execPath)], exige_plano: false }) + '\n', { mode: 0o644 })
  const exe = fs.realpathSync(process.execPath)
  const pino = path.join(T, 'pino.json')
  fs.writeFileSync(pino, JSON.stringify({ exe, sha256: sha256(fs.readFileSync(exe)) }) + '\n', { mode: 0o644 })
  const env = {
    PATH: process.env.PATH, HOME: '/root', LANG: 'C.UTF-8',
    BALCAO_PROJETOS: projetos, BALCAO_OCULTOS: d('ocultos', 0o700), BALCAO_PARECERES: d('pareceres', 0o700),
    BALCAO_LOG_SUBIDA: d('log', 0o700), BALCAO_DESPACHOS: d('sessoes', 0o700), BALCAO_ENTREGAS: d('entregas', 0o700),
    BALCAO_COPIAS: d('copias', 0o755), BALCAO_PINO_CLAUDE: pino,
    BALCAO_TOKEN_REVISOR: path.join(T, 'sem-token-revisor'), BALCAO_PROXY_REVISOR: 'http://127.0.0.1:9/'
  }
  return { T, P, env, balcao: path.join(P, 'tools', 'balcao.js') }
}

function cliente (f) {
  const filho = spawn(process.execPath, [f.balcao, '--projeto', NOME], { cwd: '/', env: f.env, stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''; let stderr = ''
  const espera = new Map()
  filho.stdout.on('data', (b) => {
    buf += b
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const linha = buf.slice(0, i); buf = buf.slice(i + 1)
      let m; try { m = JSON.parse(linha) } catch { continue }
      if (m.id !== undefined && espera.has(m.id)) { espera.get(m.id)(m); espera.delete(m.id) }
    }
  })
  filho.stderr.on('data', (b) => { stderr += b })
  // balcão morreu (ex.: não subiu): responde já a quem espera, sem esperar o prazo
  filho.on('exit', (code, sinal) => {
    for (const [id, f] of espera) { espera.delete(id); f({ error: { message: 'balcão saiu (' + (sinal || code) + ')' } }) }
  })
  let n = 0
  const pedir = (method, params) => new Promise((resolve, reject) => {
    const id = ++n
    const t = setTimeout(() => { espera.delete(id); reject(new Error(method + ': sem resposta em ' + PRAZO_MS + ' ms')) }, PRAZO_MS)
    if (filho.exitCode !== null || filho.signalCode !== null) { clearTimeout(t); return reject(new Error(method + ': balcão já saiu')) }
    espera.set(id, (m) => { clearTimeout(t); m.error && !m.result && method === 'initialize' ? reject(new Error(method + ': ' + m.error.message)) : resolve(m) })
    filho.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const avisar = (method, params) => filho.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  // imita o hook PreToolUse (porta --despacho) e chama a ferramenta com o mesmo tool_use_id
  const ferramenta = async (nome, args) => {
    const id = 'toolu_sonda' + crypto.randomBytes(8).toString('hex')
    const h = spawnSync(process.execPath, [f.balcao, '--despacho'], { env: f.env, encoding: 'utf8', timeout: PRAZO_MS,
      input: JSON.stringify({ tool_use_id: id, session_id: 'sonda', transcript_path: path.join(f.T, 'transcript.jsonl'),
        agent_id: 'sonda', hook_event_name: 'PreToolUse', tool_name: 'mcp__balcao__' + nome, tool_input: args }) })
    if (h.status !== 0) throw new Error('despacho de ' + nome + ' recusado: ' + String(h.stderr || h.error).trim().slice(0, 300))
    const t0 = process.hrtime.bigint()
    const m = await pedir('tools/call', { name: nome, arguments: args, _meta: { 'claudecode/toolUseId': id } })
    const s = Number(process.hrtime.bigint() - t0) / 1e9
    const texto = ((m.result && m.result.content) || []).map((c) => c.text || '').join('\n')
    return { texto, erro: !!(m.result && m.result.isError) || !!m.error, s }
  }
  return { filho, pedir, avisar, ferramenta, stderr: () => stderr }
}

const curto = (t) => String(t).replace(/\s+/g, ' ').slice(0, 200)

async function principal () {
  const t0 = Date.now()
  let T, f, c
  try {
    T = criarTemp()
    f = montar(T)
    c = cliente(f)
    const ini = await c.pedir('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'sonda', version: '1' } })
    if (!ini.result) return falhar('initialize sem resultado')
    c.avisar('notifications/initialized', {})

    const q = await c.ferramenta('consultar', { comando: 'git log --oneline -1' })
    if (q.erro || !/base/.test(q.texto)) return falhar('consultar não respondeu no fixture: ' + curto(q.texto))
    console.log('sonda: consultar ok (' + q.s.toFixed(2) + ' s)')

    const red = await c.ferramenta('registrar_red', { arquivo: 'testes/sonda.test.mjs',
      conteudo: "import assert from 'node:assert'\nassert.strictEqual(1, 1)\n" })
    if (!(red.erro && /RECUSADO/.test(red.texto) && /PASSOU sem código novo/.test(red.texto))) {
      return falhar('red_sem_falha não recusado como devia (' + red.s.toFixed(2) + ' s): ' + curto(red.texto))
    }
    console.log('sonda: red_sem_falha recusado (' + red.s.toFixed(2) + ' s)')

    const green = await c.ferramenta('registrar_green', { arquivos: [{ arquivo: 'src/sonda.js', conteudo: 'module.exports = 1\n' }] })
    if (!(green.erro && /RECUSADO/.test(green.texto) && /não há RED pendente/.test(green.texto))) {
      return falhar('green_sem_red não recusado como devia (' + green.s.toFixed(2) + ' s): ' + curto(green.texto))
    }
    console.log('sonda: green_sem_red recusado (' + green.s.toFixed(2) + ' s)')

    const st = execFileSync('git', ['-C', f.P, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' })
    const log = execFileSync('git', ['-C', f.P, 'log', '--oneline'], { encoding: 'utf8' }).trim().split('\n')
    if (st.trim() !== '') {
      return falhar('as recusas deixaram mudança no fixture: ' + curto(st))
    }
    if (log.length !== 1) return falhar('as recusas criaram commit: ' + curto(log.join(' | ')))
    if (fs.readdirSync(f.env.BALCAO_PARECERES).length) return falhar('o revisor foi acionado (há parecer)')
    console.log('sonda: ok (' + ((Date.now() - t0) / 1000).toFixed(2) + ' s)')
  } catch (e) {
    falhar((e && e.message) + (c ? ' | stderr do balcão: ' + curto(c.stderr()) : ''))
  } finally {
    if (c) c.filho.kill('SIGKILL')
    if (T) fs.rmSync(T, { recursive: true, force: true })
  }
}

await principal()
