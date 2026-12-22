// hooks.test.mjs - os hook_porta*.json do PC só chamam os ganchos que ficaram (porta, porta_agent, porta_stop,
// porta_versao), cada comando aponta para um arquivo que existe em tools/porta, e o matcher do balcão cobre
// registrar_red/green, registrar_plano e avisar_coordenador. porta_despacho, porta_canario, ferramentas_despacho
// e o registro /var/lib/balcao-portas/despachos saíram.
// Uso: node --test tools/porta/hooks.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const FICAM = ['porta.mjs', 'porta_agent.mjs', 'porta_stop.mjs', 'porta_versao.mjs']
const SAIRAM = ['porta_despacho.mjs', 'porta_canario.mjs', 'ferramentas_despacho.mjs']
const ler = f => JSON.parse(fs.readFileSync(path.join(AQUI, f), 'utf8'))
const comandos = cfg => Object.entries(cfg.hooks).flatMap(([ev, gs]) => gs.flatMap(g => g.hooks.map(h => ({ ev, matcher: g.matcher, cmd: h.command }))))
const todos = () => [...comandos(ler('hook_porta.json')), ...comandos(ler('hook_porta_stop.json'))]

test('os ganchos que ficaram existem em tools/porta e os que saíram não', () => {
  for (const f of FICAM) assert.ok(fs.existsSync(path.join(AQUI, f)), f)
  for (const f of SAIRAM) assert.ok(!fs.existsSync(path.join(AQUI, f)), f + ' devia ter saído')
})

test('todo /etc/claude-code/*.mjs chamado pelos hooks existe em tools/porta e é um dos que ficaram', () => {
  const chamados = new Set()
  for (const { cmd } of todos()) for (const m of cmd.matchAll(/\/etc\/claude-code\/([A-Za-z0-9_.-]+\.mjs)/g)) chamados.add(m[1])
  for (const f of chamados) { assert.ok(FICAM.includes(f), f + ' não é um gancho que ficou'); assert.ok(fs.existsSync(path.join(AQUI, f)), f) }
  for (const f of FICAM) assert.ok(chamados.has(f), f + ' não é chamado por nenhum hook')
})

test('nenhum hook usa o registro de despachos da porta nem o SubagentStart', () => {
  for (const { ev, cmd } of todos()) {
    assert.ok(!cmd.includes('/var/lib/balcao-portas/despachos'), cmd)
    assert.notEqual(ev, 'SubagentStart')
  }
})

test('o matcher da porta do balcão cobre registrar_red/green, registrar_plano e avisar_coordenador', () => {
  const g = ler('hook_porta.json').hooks.PreToolUse.find(x => x.hooks.some(h => h.command.includes('/porta.mjs')))
  assert.ok(g, 'hook da porta.mjs ausente')
  const nomes = g.matcher.split('|')
  for (const t of ['registrar_red', 'registrar_green', 'registrar_plano', 'avisar_coordenador']) assert.ok(nomes.includes('mcp__balcao__' + t), t)
})

test('os PreToolUse das portas mantêm onFailure block e "|| exit 2"', () => {
  for (const g of ler('hook_porta.json').hooks.PreToolUse) for (const h of g.hooks) {
    assert.equal(h.onFailure, 'block', h.command); assert.match(h.command, /\|\| exit 2$/)
  }
})

test('a porta do Stop não usa estado em disco (sem PORTA_STOP_ESTADO nem /var/lib/balcao-portas)', () => {
  for (const { cmd } of todos()) { assert.ok(!cmd.includes('PORTA_STOP_ESTADO'), cmd); assert.ok(!cmd.includes('/var/lib/balcao-portas'), cmd) }
})

test('porta_versao só no SessionStart "startup" (aviso do Claude) e no UserPromptSubmit (árvore), nunca no PreToolUse', () => {
  const versao = todos().filter(x => x.cmd.includes('/porta_versao.mjs'))
  const ss = versao.filter(x => x.ev === 'SessionStart')
  assert.equal(ss.length, 1, 'porta_versao no SessionStart'); assert.equal(ss[0].matcher, 'startup')
  assert.equal(versao.filter(x => x.ev === 'UserPromptSubmit').length, 1, 'porta_versao no UserPromptSubmit')
  assert.deepEqual(versao.filter(x => !['SessionStart', 'UserPromptSubmit'].includes(x.ev)), [], 'porta_versao fora do SessionStart/UserPromptSubmit')
  for (const x of versao) assert.match(x.cmd, /^VERSAO_JSON=\/etc\/claude-code\/versao\.json /)
})

// JUNTAR PRINCIPAL (18/12): abrir_pr e juntar_principal são só do principal (o balcão exige o despacho da porta); o
// matcher do PC é exatamente FERRAMENTAS_DESPACHO de tools/despacho.js (nem a mais, nem a menos).
test('o matcher da porta do balcão é FERRAMENTAS_DESPACHO (com abrir_pr e juntar_principal)', () => {
  const g = ler('hook_porta.json').hooks.PreToolUse.find(x => x.hooks.some(h => h.command.includes('/porta.mjs')))
  const fd = fs.readFileSync(path.join(AQUI, '..', 'despacho.js'), 'utf8')
  const lista = ((fd.match(/\nconst FERRAMENTAS_DESPACHO = new Set\(\[([^\]]*)\]\)/) || [])[1] || '').match(/mcp__balcao__[a-z_]+/g) || []
  for (const t of ['abrir_pr', 'juntar_principal']) assert.ok(lista.includes('mcp__balcao__' + t), 'FERRAMENTAS_DESPACHO sem ' + t)
  assert.deepEqual([...g.matcher.split('|')].sort(), [...lista].sort())
})

// PUBLICAR (20/12): a ferramenta de deploy passa pelo hook do PC e pelo da nuvem.
test('os matchers do PC e da nuvem contêm mcp__balcao__publicar', () => {
  const pc = ler('hook_porta.json').hooks.PreToolUse.find(x => x.hooks.some(h => h.command.includes('/porta.mjs')))
  const nuvem = JSON.parse(fs.readFileSync(path.join(AQUI, '..', '..', 'kit_nuvem', 'managed', 'trava.modelo.json'), 'utf8'))
    .hooks.PreToolUse.find(x => x.hooks.some(h => h.command.includes('/porta.mjs')))
  for (const [nome, g] of [['PC', pc], ['nuvem', nuvem]]) assert.ok(g.matcher.split('|').includes('mcp__balcao__publicar'), 'matcher da ' + nome + ' sem publicar')
})

// TRANSCRIPT GRANDE (19/12): se a porta do Stop travar, quebrar ou faltar, a Skill não resolve; o texto de queda do
// gancho diz o motivo real e nunca manda invocar a Skill (senão a sessão fica presa em todo fim de turno).
test('o texto de queda da porta do Stop não manda invocar a Skill', (t) => {
  const stop = todos().filter(x => x.cmd.includes('/porta_stop.mjs'))
  assert.ok(stop.length >= 1, 'gancho do Stop ausente')
  for (const { cmd } of stop) { assert.ok(!/Invoque a Skill/i.test(cmd), cmd); assert.match(cmd, /porta do Stop: /) }
  // o modelo da trava da nuvem (kit_nuvem/managed/trava.modelo.json) chama a mesma porta: mesma regra
  const arqModelo = path.join(AQUI, '..', '..', 'kit_nuvem', 'managed', 'trava.modelo.json')
  if (!fs.existsSync(arqModelo)) { t.diagnostic('kit_nuvem ausente (cópia só com tools/): modelo da nuvem não conferido aqui'); return }
  const modelo = JSON.parse(fs.readFileSync(arqModelo, 'utf8'))
  const nuvem = comandos(modelo).filter(x => x.cmd.includes('/porta_stop.mjs'))
  assert.ok(nuvem.length >= 1, 'gancho do Stop ausente no modelo da nuvem')
  for (const { cmd } of nuvem) { assert.ok(!/Invoque a Skill/i.test(cmd), cmd); assert.match(cmd, /porta do Stop: /) }
})

// USO NORMAL (Tarefa 4, fixação): a ferramenta github do balcão é livre - a settings da nuvem a permite (exata ou
// mcp__balcao__*) e não a nega, e ela fica FORA da porta de despacho (FERRAMENTAS_DESPACHO e todo matcher de hook).
test('mcp__balcao__github liberada na settings e fora da porta de despacho', (t) => {
  const G = 'mcp__balcao__github'
  const fd = fs.readFileSync(path.join(AQUI, '..', 'despacho.js'), 'utf8')
  const lista = ((fd.match(/\nconst FERRAMENTAS_DESPACHO = new Set\(\[([^\]]*)\]\)/) || [])[1] || '').match(/mcp__balcao__[a-z_]+/g) || []
  assert.ok(lista.length > 0, 'FERRAMENTAS_DESPACHO não encontrada em despacho.js')
  assert.ok(!lista.includes(G), G + ' não pode estar em FERRAMENTAS_DESPACHO')
  const noMatcher = cfg => Object.values(cfg.hooks || {}).flatMap(gs => gs.map(g => g.matcher || '')).filter(m => m.split('|').includes(G))
  for (const f of ['hook_porta.json', 'hook_porta_stop.json']) assert.deepEqual(noMatcher(ler(f)), [], G + ' num matcher de ' + f)
  const arqModelo = path.join(AQUI, '..', '..', 'kit_nuvem', 'managed', 'trava.modelo.json')
  if (!fs.existsSync(arqModelo)) { t.diagnostic('kit_nuvem ausente (cópia só com tools/): settings da nuvem não conferida aqui'); return }
  const modelo = JSON.parse(fs.readFileSync(arqModelo, 'utf8'))
  assert.deepEqual(noMatcher(modelo), [], G + ' num matcher de trava.modelo.json')
  const cobre = r => r === G || r === 'mcp__balcao__*' || r === 'mcp__balcao'
  assert.ok((modelo.permissions.allow || []).some(cobre), G + ' não está liberada em permissions.allow')
  assert.ok(!(modelo.permissions.deny || []).some(cobre), G + ' está negada em permissions.deny')
  assert.ok(!(modelo.permissions.ask || []).some(cobre), G + ' cai em permissions.ask')
})
