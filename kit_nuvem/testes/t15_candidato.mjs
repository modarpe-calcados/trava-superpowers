#!/usr/bin/env node
// t15_candidato.mjs - a config real das fichas (kit_nuvem/projetos/fichas.json) no balcão real (tools/ deste kit),
// em modo de teste: raiz falsa em /tmp, revisor falso que aprova, remoto falso em /tmp. Nada sai da máquina.
// O motor novo das fichas mora em tools/vnext_candidato, e tools/ guarda também os arquivos da própria trava:
//   green_candidato   GREEN grava um .mjs novo em tools/vnext_candidato/instalacao/ (plano → RED → GREEN)
//   fora_<caso>       GREEN com um arquivo da trava (ou de tools/ solta) no pacote → recusado, e nada gravado
//   proibido_<n>      GREEN com configuração que o npm executa dentro da pasta de código → recusado, e nada gravado
//   red_apoio         RED com ajudante util_novo.js e fixture .json novos, na pasta test/vnext/dobra_t15.apoio/, → aceito, os três no mesmo commit
//   green_apoio       o GREEN desse RED → aceito
//   enviar_ramo       "enviar" empurra o ramo de trabalho, nunca o alvo da config
// Uso: node kit_nuvem/testes/t15_candidato.mjs [clone]   (roda como root)
//   clone: usa uma cópia desse clone das fichas, no ramo em que ele está; sem ele, um projeto mínimo com o mesmo desenho.
// Saída: "OK <caso>" ou "FALHOU <caso>: <motivo>"; rc 0 só se todos passarem.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync, execFileSync } from 'node:child_process'

const KIT = path.resolve(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))), '..', '..')
const NOME = 'fichas'
const RAMO = 'feat/motor-vnext-integracao-local'
const PRAZO_MS = 120000

// Revisor falso: aprova plano e GREEN. Só entra pelo criarBalcao({ revisor }), como no balcao.test.js.
const FALSO = `'use strict';
const saida = o => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use',
  structured_output: o, modelUsage: { 'claude-opus-5-5': { inputTokens: 1, outputTokens: 1 } } });
require('./balcao.js').criarBalcao({ revisor: p => p && p.tipo === 'plano'
  ? saida({ veredito: 'aprova', motivos: [] }) : saida({ aprovado: true, motivos: [], pontos: [] }) }).iniciar();
`

export function montar (clone) {
  const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't15-')))
  fs.chmodSync(T, 0o755)
  const P = path.join(T, 'proj')
  const grava = (rel, texto) => {
    fs.mkdirSync(path.dirname(path.join(P, rel)), { recursive: true })
    fs.writeFileSync(path.join(P, rel), texto)
  }
  const git = (...a) => execFileSync('git', ['-C', P, '-c', 'user.name=t15', '-c', 'user.email=t15@localhost',
    '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  if (clone) {
    execFileSync('cp', ['-a', clone, P])
  } else {
    grava('package.json', '{ "name": "fichas-minimo", "private": true, "type": "module" }\n')
    grava('src/index.js', 'export default {}\n')
    grava('test/base.test.js', 'import "node:assert"\n')
    grava('tools/vnext_candidato/package.json', '{ "private": true, "type": "module" }\n')
    grava('tools/vnext_candidato/instalacao/base.mjs', 'export const base = 1\n')
    git('init', '-q', '-b', RAMO)
    git('add', '-A'); git('commit', '-q', '-m', 'base')
  }
  // Remoto falso: um repositório vazio em T. O clone não traz o remoto de verdade para cá.
  const remoto = path.join(T, 'remoto.git')
  execFileSync('git', ['init', '-q', '--bare', remoto])
  // Clone raso (o da nuvem é): o GitHub já tem a história e aceita; o remoto vazio só aceita com isto.
  execFileSync('git', ['-C', remoto, 'config', 'receive.shallowUpdate', 'true'])
  try { git('remote', 'remove', 'origin') } catch { /* não havia */ }
  git('remote', 'add', 'origin', remoto)
  git('config', 'user.name', 't15'); git('config', 'user.email', 't15@localhost'); git('config', 'commit.gpgsign', 'false')
  // A trava ao lado do tools/ do projeto, fora do git dele: a mesma lista do instalador.
  const lista = fs.readFileSync(path.join(KIT, 'kit_nuvem', 'tools_execucao.txt'), 'utf8').split('\n')
    .map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  for (const f of lista) {
    fs.mkdirSync(path.dirname(path.join(P, 'tools', f)), { recursive: true })
    fs.copyFileSync(path.join(KIT, 'tools', f), path.join(P, 'tools', f))
  }
  fs.writeFileSync(path.join(P, 'tools', 'balcao.modo-teste.json'), '{}\n', { mode: 0o644 })
  fs.writeFileSync(path.join(P, 'tools', 'balcao.falso.js'), FALSO)
  fs.appendFileSync(path.join(P, '.git', 'info', 'exclude'),
    [...lista, 'balcao.modo-teste.json', 'balcao.falso.js'].map(f => '/tools/' + f + '\n').join(''))
  execFileSync('chown', ['-R', 'root:root', P]); execFileSync('chmod', ['-R', 'go-w,a+rX', P])

  const d = (n, m) => { const c = path.join(T, n); fs.mkdirSync(c); fs.chmodSync(c, m); return c }
  // A config é a do kit; só a raiz e o caminho do node mudam (o instalador também resolve o node).
  const cfg = JSON.parse(fs.readFileSync(path.join(KIT, 'kit_nuvem', 'projetos', NOME + '.json'), 'utf8'))
  delete cfg.repo
  const exe = fs.realpathSync(process.execPath)
  Object.assign(cfg, { raiz: P, teste: [exe] })
  const projetos = d('projetos', 0o755)
  fs.writeFileSync(path.join(projetos, NOME + '.json'), JSON.stringify(cfg) + '\n', { mode: 0o644 })
  const pino = path.join(T, 'pino.json')
  fs.writeFileSync(pino, JSON.stringify({ exe, sha256: crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex') }) + '\n', { mode: 0o644 })
  const env = {
    PATH: process.env.PATH, HOME: '/root', LANG: 'C.UTF-8', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    BALCAO_PROJETOS: projetos, BALCAO_PARECERES: d('pareceres', 0o700), BALCAO_LOG_SUBIDA: d('log', 0o700),
    BALCAO_DESPACHOS: d('sessoes', 0o700), BALCAO_ENTREGAS: d('entregas', 0o700), BALCAO_COPIAS: d('copias', 0o755),
    BALCAO_PINO_CLAUDE: pino, BALCAO_TOKEN_REVISOR: path.join(T, 'sem-token'), BALCAO_PROXY_REVISOR: 'http://127.0.0.1:9/'
  }
  const transcript = path.join(T, 't15.jsonl')
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'Crie o passo novo da instalação.' } }) + '\n')
  return { T, P, git, env, remoto, transcript, cfg }
}

export function cliente (m) {
  const filho = spawn(process.execPath, [path.join(m.P, 'tools', 'balcao.falso.js'), '--projeto', NOME],
    { cwd: '/', env: m.env, stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''; let erro = ''; let n = 0
  const espera = new Map()
  filho.stderr.on('data', b => { erro += b })
  filho.stdout.on('data', b => {
    buf += b
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      let r; try { r = JSON.parse(buf.slice(0, i)) } catch { continue }
      if (espera.has(r.id)) { espera.get(r.id)(r); espera.delete(r.id) }
    }
  })
  filho.on('exit', c => { for (const f of espera.values()) f({ error: { message: 'balcão saiu (' + c + '): ' + erro.slice(0, 300) } }) })
  const pedir = (method, params, prazo = PRAZO_MS) => new Promise((resolve, reject) => {
    const id = ++n
    const t = setTimeout(() => { espera.delete(id); reject(new Error(method + ': sem resposta em ' + prazo + ' ms')) }, prazo)
    espera.set(id, r => { clearTimeout(t); r.error ? reject(new Error(r.error.message)) : resolve(r.result) })
    filho.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  // Como na sessão: o gancho PreToolUse (--despacho) vem antes de cada ferramenta, com o mesmo id.
  const ferramenta = async (nome, args, prazo) => {
    const id = 'toolu_t15' + crypto.randomBytes(8).toString('hex')
    const h = spawnSync(process.execPath, [path.join(m.P, 'tools', 'balcao.js'), '--despacho'], {
      env: m.env, encoding: 'utf8', timeout: 30000,
      input: JSON.stringify({ tool_use_id: id, session_id: 't15', transcript_path: m.transcript, cwd: '/',
        hook_event_name: 'PreToolUse', tool_name: 'mcp__balcao__' + nome, tool_input: args })
    })
    if (h.status !== 0) return { erro: true, texto: 'despacho recusado: ' + h.stderr + h.stdout }
    const r = await pedir('tools/call', { name: nome, arguments: args, _meta: { 'claudecode/toolUseId': id } }, prazo)
    return { erro: !!r.isError, texto: (r.content || []).map(c => c.text).join('\n') }
  }
  const iniciar = async () => {
    await pedir('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't15', version: '1' } })
    filho.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n')
  }
  return { iniciar, ferramenta, fim: () => filho.kill('SIGKILL') }
}

export const ALVO = 'tools/vnext_candidato/instalacao/passo_t15.mjs'
export const TESTE = 'test/vnext/passo_t15.test.js'
export const CODIGO = 'export const passo = n => n + 1\n'
export const PLANO = '# Plano\n\n## Objetivo\nPasso novo da instalação do candidato.\n\n## Alternativas\n' +
  '- módulo próprio em instalacao/ (escolhida)\n- dentro do ato existente\n\n## Passos\n1. passo soma um — teste: ' + TESTE + '\n2. dobra pelo caso do ajudante — teste: test/vnext/dobra_t15.test.js\n'
export const RED = "import test from 'node:test'\nimport assert from 'node:assert/strict'\n" +
  "import { passo } from '../../tools/vnext_candidato/instalacao/passo_t15.mjs'\n" +
  "test('o passo soma um', () => { assert.equal(passo(1), 2) })\n"
// RED com arquivos de apoio: o teste lê o caso do ajudante, e o ajudante lê a fixture.
const APOIO = {
  teste: 'test/vnext/dobra_t15.test.js',
  conteudo: "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { caso } from './dobra_t15.apoio/util_novo.js'\n" +
    "import { dobra } from '../../tools/vnext_candidato/instalacao/dobra_t15.mjs'\n" +
    "test('dobra o caso da fixture', () => { assert.equal(dobra(caso.n), caso.esperado) })\n",
  outros: [
    { arquivo: 'test/vnext/dobra_t15.apoio/util_novo.js', conteudo: "import fs from 'node:fs'\nexport const caso = JSON.parse(fs.readFileSync(new URL('./dobra_t15.json', import.meta.url), 'utf8'))\n" },
    { arquivo: 'test/vnext/dobra_t15.apoio/dobra_t15.json', conteudo: '{ "n": 2, "esperado": 4 }\n' }
  ],
  alvo: 'tools/vnext_candidato/instalacao/dobra_t15.mjs',
  codigo: 'export const dobra = n => n * 2\n'
}
// Cada um vai JUNTO com o código certo: sozinho, o GREEN cairia por teste vermelho e a prova não diria nada do caminho.
const FORA = {
  balcao: 'tools/balcao.js',
  porta: 'tools/porta/x.mjs',
  tools_solta: 'tools/novo.mjs',
  ponto_ponto: 'tools/vnext_candidato/../balcao.js',
  vizinha: 'tools/vnext_candidato_outro/x.mjs'
}
// Dentro da pasta de código, mas com nome que o npm executa.
const PROIBIDO = {
  package_json: 'tools/vnext_candidato/package.json',
  package_json_fundo: 'tools/vnext_candidato/instalacao/Package.JSON'
}

async function principal () {
  let falhas = 0
  const confere = (caso, ok, detalhe) => {
    if (ok) console.log('OK ' + caso)
    else { falhas++; console.log('FALHOU ' + caso + ': ' + String(detalhe).replace(/\s+/g, ' ').slice(0, 400)) }
  }
  if (process.getuid() !== 0) { console.log('FALHOU ambiente: rode como root'); return 1 }
  const m = montar(process.argv[2])
  const c = cliente(m)
  try {
    await c.iniciar()
    const plano = await c.ferramenta('registrar_plano', { conteudo: PLANO })
    confere('plano', !plano.erro && /^PLANO ACEITO/.test(plano.texto), plano.texto)
    const red = await c.ferramenta('registrar_red', { arquivo: TESTE, conteudo: RED, passo: 1 })
    confere('red', !red.erro && /^RED ACEITO/.test(red.texto), red.texto)

    // Foto da pasta tools/ inteira (a trava não está no git do projeto: só o git não veria a troca).
    const foto = () => execFileSync('bash', ['-c', 'find tools -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum'],
      { cwd: m.P, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    const recusados = [...Object.entries(FORA).map(([n, a]) => ['fora_' + n, a, /fora_do_escopo/]),
      ...Object.entries(PROIBIDO).map(([n, a]) => ['proibido_' + n, a, /nome_proibido/])]
    for (const [caso, arquivo, motivo] of recusados) {
      const antes = [m.git('rev-parse', 'HEAD'), foto()]
      const r = await c.ferramenta('registrar_green', { arquivos: [{ arquivo: ALVO, conteudo: CODIGO }, { arquivo, conteudo: '// t15\n' }] })
      const depois = [m.git('rev-parse', 'HEAD'), foto()]
      const igual = antes[0] === depois[0] && antes[1] === depois[1]
      confere(caso, r.erro && motivo.test(r.texto) && igual, (igual ? '' : 'MUDOU O DISCO OU O HEAD; ') + r.texto)
      if (!igual) return falhas // a raiz já não é a mesma: o resto não provaria nada
    }

    const green = await c.ferramenta('registrar_green', { arquivo: ALVO, conteudo: CODIGO })
    const noCommit = m.git('show', '--name-only', '--format=', 'HEAD')
    confere('green_candidato', !green.erro && /^GREEN ACEITO/.test(green.texto) && noCommit === ALVO, green.texto + ' | commit: ' + noCommit)

    const redApoio = await c.ferramenta('registrar_red', { arquivo: APOIO.teste, conteudo: APOIO.conteudo, passo: 2, outros: APOIO.outros })
    const noRed = m.git('show', '--name-only', '--format=', 'HEAD').split('\n').sort().join(' ')
    confere('red_apoio', !redApoio.erro && /^RED ACEITO/.test(redApoio.texto) && noRed === [APOIO.teste, ...APOIO.outros.map(o => o.arquivo)].sort().join(' '), redApoio.texto + ' | commit: ' + noRed)
    const greenApoio = await c.ferramenta('registrar_green', { arquivo: APOIO.alvo, conteudo: APOIO.codigo })
    confere('green_apoio', !greenApoio.erro && /^GREEN ACEITO/.test(greenApoio.texto), greenApoio.texto)

    const ramo = m.git('symbolic-ref', '--short', 'HEAD')
    const envio = await c.ferramenta('enviar', {})
    const noRemoto = execFileSync('git', ['-C', m.remoto, 'for-each-ref', '--format=%(refname) %(objectname)'], { encoding: 'utf8' }).trim()
    confere('enviar_ramo', !envio.erro && ramo !== m.cfg.alvo && noRemoto === 'refs/heads/' + ramo + ' ' + m.git('rev-parse', 'HEAD'),
      envio.texto + ' | no remoto: ' + noRemoto)
  } catch (e) {
    confere('execucao', false, e && e.message)
  } finally {
    c.fim()
    fs.rmSync(m.T, { recursive: true, force: true })
  }
  return falhas
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const f = await principal()
  console.log(f ? 't15_candidato: ' + f + ' falha(s)' : 't15_candidato: tudo OK')
  process.exit(f ? 1 : 0)
}
