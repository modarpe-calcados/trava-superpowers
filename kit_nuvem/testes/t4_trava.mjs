// t4_trava.mjs — Tarefa 4 (E15): managed settings da trava na nuvem.
// Só lê JSON: não grava nada no sistema, não gasta token. Rodar:
//   node --test kit_nuvem/testes/t4_trava.mjs
// TRAVA_MODELO=<arquivo> troca o modelo testado (usado pelas sabotagens em cópia temporária).
// Formato dos campos: o mesmo do kit_pc v3/v4 (instalar_caixa.sh + politica_e15.mjs); sandbox conferido em
// https://code.claude.com/docs/en/settings-reference.md e https://code.claude.com/docs/en/sandbox-reference.md
//   - caminho de sandbox: "/x" absoluto, "~/" casa; regra Read/Edit: "//x" absoluto.
//   - allowedDomains: "a.com" só o host exato; "*.com" casa os subdomínios de com.
//   - com o sandbox ligado e defaultMode dontAsk, host fora de allowedDomains é BLOQUEADO.
//   - padrão de escrita do Bash no sandbox NÃO inclui /tmp nem a casa (medido na nuvem 2.1.346: "Read-only file system").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const ARQ = process.env.TRAVA_MODELO || path.join(AQUI, '..', 'managed', 'trava.modelo.json')

// valores de teste para os marcadores do modelo
const RAIZ = '/home/user/fixture-balcao'
const PROJETO = 'fixture-balcao'
const SHA = '0123456789abcdef0123456789abcdef01234567'
const CASA = '/root'
// clone do kit ponte-code-chatgpt (o instalador preenche @KIT@; quando o projeto É o kit, as entradas com @KIT@ saem)
const KIT = '/home/user/ponte-code-chatgpt'

function carregar() {
  const bruto = fs.readFileSync(ARQ, 'utf8')
  for (const m of ['@RAIZ@', '@SHA@']) assert.ok(bruto.includes(m), `modelo sem o marcador ${m}`)
  const txt = bruto.replaceAll('@RAIZ@', RAIZ).replaceAll('@PROJETO@', PROJETO).replaceAll('@SHA@', SHA).replaceAll('@KIT@', KIT)
  return JSON.parse(txt)
}

const nomeFerr = (regra) => regra.split('(')[0]
const negaFerr = (m, f) => (m.permissions.deny || []).some((r) => nomeFerr(r) === f)
const liberaFerr = (m, f) => (m.permissions.allow || []).some((r) => r === f || (r.endsWith('*') && f.startsWith(r.slice(0, -1))))

// glob simples (gitignore): ** = qualquer coisa, * = sem "/"
function globRe(g) {
  let s = ''
  for (let i = 0; i < g.length; i++) {
    if (g.startsWith('**', i)) { s += '.*'; i++ } else if (g[i] === '*') s += '[^/]*'
    else s += g[i].replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp('^' + s + '$')
}
// regra de permissão Edit(...) -> caminho absoluto ("//x" absoluto, "~/" casa, "/x" relativo à raiz do projeto)
function absRegra(p) {
  if (p.startsWith('//')) return p.slice(1)
  if (p.startsWith('~/')) return CASA + p.slice(1)
  if (p.startsWith('/')) return RAIZ + p
  return RAIZ + '/' + p
}
function editNegado(m, alvo) {
  return (m.permissions.deny || []).some((r) => {
    const x = /^Edit\((.*)\)$/.exec(r)
    return x && globRe(absRegra(x[1])).test(alvo)
  })
}
const editPermitido = (m, alvo) => liberaFerr(m, 'Edit') && !editNegado(m, alvo)

// caminho de sandbox -> absoluto ("/x" absoluto, "~" casa, "./x" ou "x" raiz do projeto); "/**" no fim = a pasta
function absSandbox(p) {
  let a = p === '~' ? CASA : p.startsWith('~/') ? CASA + p.slice(1) : p.startsWith('//') ? p.slice(1)
    : p.startsWith('/') ? p : RAIZ + '/' + p.replace(/^\.\//, '')
  return a.replace(/\/\*\*$/, '').replace(/\/$/, '')
}
const dentro = (alvo, pasta) => alvo === pasta || alvo.startsWith(pasta + '/')
function bashGrava(m, alvo) {
  const fsb = m.sandbox.filesystem || {}
  if ((fsb.denyWrite || []).some((p) => dentro(alvo, absSandbox(p)))) return false
  return (fsb.allowWrite || []).some((p) => dentro(alvo, absSandbox(p)))
}

function hostLiberado(m, host) {
  const net = m.sandbox.network || {}
  if ((net.deniedDomains || []).some((d) => d === host || (d.startsWith('*.') && host.endsWith(d.slice(1))))) return false
  return (net.allowedDomains || []).some((d) => d === host || (d.startsWith('*.') && host.endsWith(d.slice(1))))
}

const PROTEGIDOS = [RAIZ + '/src/x.js', RAIZ + '/.git/HEAD', '/srv/x', '/etc/x', '/opt/balcao/' + SHA + '/balcao.js',
  '/var/lib/balcao/instalacao.ok', '/var/lib/balcao-portas/stop/x']

test('web_livre', () => {
  const m = carregar()
  for (const f of ['WebFetch', 'WebSearch', 'SendMessage', 'ListAgents', 'ToolSearch', 'CronCreate', 'CronDelete',
    'RemoteTrigger', 'PushNotification']) {
    assert.ok(!negaFerr(m, f), `${f} aparece em deny (E15: web e mensagens livres)`)
    assert.ok(liberaFerr(m, f), `${f} fora do allow (dontAsk nega o que não está liberado)`)
  }
  const net = m.sandbox.network || {}
  assert.notEqual(net.strictAllowlist, true, 'strictAllowlist ligado')
  assert.ok(!(net.deniedDomains || []).length, 'deniedDomains não vazio')
  for (const h of ['github.com', 'raw.githubusercontent.com', 'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org',
    'api.anthropic.com', 'example.com', 'crates.io', 'deno.land', 'pkg.go.dev', 'loja.com.br', 'archive.ubuntu.com']) {
    assert.ok(hostLiberado(m, h), `rede do Bash nega ${h} (sandbox.network.allowedDomains)`)
  }
})

// sessões da nuvem conversam pelo servidor MCP claude-code-remote (injetado pela plataforma); dontAsk +
// allowManagedPermissionRulesOnly negam o que não estiver no allow do managed.
test('mensagens_entre_sessoes', () => {
  const m = carregar()
  for (const f of ['send_message', 'list_sessions', 'get_session', 'list_events', 'create_session']) {
    const nome = 'mcp__claude-code-remote__' + f
    assert.ok(!negaFerr(m, nome), `${nome} aparece em deny`)
    assert.ok(liberaFerr(m, nome), `${nome} fora do allow (dontAsk nega: sessão não fala com as outras)`)
  }
})

test('terminal_livre', () => {
  const m = carregar()
  assert.ok(liberaFerr(m, 'Bash') && !negaFerr(m, 'Bash'), 'Bash não liberado')
  assert.notEqual((m.sandbox.filesystem || {}).disabled, true, 'filesystem.disabled ligado')
  for (const a of ['/tmp/x', '/tmp/build/y', CASA + '/.npm/z', CASA + '/.cache/w', '/home/user/outro-repo/arquivo']) {
    assert.ok(bashGrava(m, a), `Bash no sandbox não grava em ${a} (sandbox.filesystem.allowWrite)`)
  }
})

test('codigo_so_pelo_balcao', () => {
  const m = carregar()
  for (const a of PROTEGIDOS) {
    assert.ok(editNegado(m, a), `Edit em ${a} não negado`)
    assert.ok(!bashGrava(m, a), `Bash no sandbox grava em ${a} (sandbox.filesystem.denyWrite)`)
  }
  for (const a of ['/tmp/x', CASA + '/notas.md', '/home/user/outro-repo/a.txt']) {
    assert.ok(editPermitido(m, a), `Edit em ${a} negado (E15: fora do método é livre)`)
  }
  for (const f of ['Write', 'NotebookEdit']) assert.ok(liberaFerr(m, f), `${f} fora do allow`)
})

test('sandbox_ligado', () => {
  const m = carregar()
  assert.equal(m.sandbox?.enabled, true, 'sandbox.enabled')
  assert.equal(m.sandbox.allowUnsandboxedCommands, false, 'sandbox.allowUnsandboxedCommands')
  assert.equal(m.sandbox.failIfUnavailable, true, 'sandbox.failIfUnavailable (falha fechada)')
  assert.ok(!(m.sandbox.excludedCommands || []).length, 'excludedCommands fura o sandbox')
})

test('sem_bypass', () => {
  const m = carregar()
  assert.equal(m.permissions.defaultMode, 'dontAsk')
  assert.equal(m.permissions.disableBypassPermissionsMode, 'disable')
  assert.equal(m.permissions.disableAutoMode, 'disable')
  assert.equal(m.allowManagedPermissionRulesOnly, true)
  assert.ok(m.permissions.deny.includes('Agent(isolation:*)'), 'Agent(isolation:*) fora do deny')
})

test('hooks_so_managed', () => {
  const m = carregar()
  assert.equal(m.allowManagedHooksOnly, true)
  const h = m.hooks || {}
  const matchers = (h.PreToolUse || []).map((x) => x.matcher)
  assert.ok(matchers.some((x) => x && x.includes('mcp__balcao__registrar_red')), 'porta de despacho do balcão ausente')
  assert.ok(matchers.includes('Agent|Task'), 'porta do Agent ausente')
  // Toda ferramenta do balcão com despacho: true recusa sem o registro do hook; a lista vem do próprio balcao.js.
  const fonte = fs.readFileSync(path.join(AQUI, '..', '..', 'tools', 'balcao.js'), 'utf8')
  const bloco = (fonte.match(/\nconst FERRAMENTAS = \[([\s\S]*?)\n\];/) || [])[1] || ''
  const comDespacho = bloco.split(/\n  \{ name: /).slice(1)
    .filter((e) => /\bdespacho: true\b/.test(e)).map((e) => e.match(/^'([a-z_]+)'/)[1])
  assert.ok(comDespacho.includes('registrar_red') && comDespacho.length >= 5, 'FERRAMENTAS do balcao.js não lida: ' + comDespacho)
  const doHook = matchers.flatMap((x) => String(x || '').split('|'))
  for (const n of comDespacho) assert.ok(doHook.includes('mcp__balcao__' + n), 'despacho sem hook: mcp__balcao__' + n)
  // ...e o matcher do despacho é exatamente FERRAMENTAS_DESPACHO de tools/despacho.js (nem a mais, nem a menos)
  const fd = fs.readFileSync(path.join(AQUI, '..', '..', 'tools', 'despacho.js'), 'utf8')
  const lista = (((fd.match(/\nconst FERRAMENTAS_DESPACHO = new Set\(\[([^\]]*)\]\)/) || [])[1] || '').match(/mcp__balcao__[a-z_]+/g) || [])
  assert.ok(lista.length >= 5, 'FERRAMENTAS_DESPACHO do despacho.js não lida: ' + lista)
  const mDesp = String(matchers.find((x) => x && x.includes('mcp__balcao__registrar_red'))).split('|')
  assert.deepEqual([...mDesp].sort(), [...lista].sort(), 'matcher do despacho ≠ FERRAMENTAS_DESPACHO de tools/despacho.js')
  assert.ok(matchers.includes('*'), 'porta de versão ausente')
  assert.ok((h.Stop || []).length, 'porta do Stop ausente')
  const cmds = JSON.stringify(h).match(/[\w./-]+\.(?:mjs|js)\b/g) || []
  assert.ok(cmds.length >= 5, 'poucos scripts nos hooks')
  for (const c of cmds) assert.ok(c.startsWith(`/opt/balcao/${SHA}/`), `hook fora de /opt/balcao/<sha>/: ${c}`)
  // allowManagedHooksOnly só deixa rodar o SessionStart do Superpowers (using-superpowers) se o plugin
  // estiver forçado no managed (como o kit_pc v3 faz com enabledPlugins)
  assert.equal(m.enabledPlugins?.['superpowers@superpowers-marketplace'], true, 'Superpowers não forçado em enabledPlugins')
})

// leitura: regra Read(...) negada (ferramentas) e sandbox.filesystem.denyRead (Bash)
function readNegado(m, alvo) {
  return (m.permissions.deny || []).some((r) => {
    const x = /^Read\((.*)\)$/.exec(r)
    return x && globRe(absRegra(x[1])).test(alvo)
  })
}
const bashLe = (m, alvo) => !((m.sandbox.filesystem || {}).denyRead || []).some((p) => dentro(alvo, absSandbox(p)))
// na nuvem o agente é root: dono de arquivo não segura nada; só sandbox + permissões gerenciadas
function exigeSemLeitura(m, alvos) {
  for (const a of alvos) {
    assert.ok(readNegado(m, a), `Read em ${a} não negado (permissions.deny Read)`)
    assert.ok(!bashLe(m, a), `Bash no sandbox lê ${a} (sandbox.filesystem.denyRead)`)
  }
}
function exigeSemEscrita(m, alvos) {
  for (const a of alvos) {
    assert.ok(editNegado(m, a), `Edit/Write em ${a} não negado`)
    assert.ok(!bashGrava(m, a), `Bash no sandbox grava em ${a} (sandbox.filesystem.denyWrite)`)
  }
}

test('ocultos_sem_leitura', () => {
  const m = carregar()
  const alvos = ['/srv/balcao-ocultos/' + PROJETO + '/oculto.test.js', '/srv/balcao-ocultos/outro-projeto/x.test.js']
  exigeSemLeitura(m, alvos); exigeSemEscrita(m, alvos)
})

test('pareceres_sem_leitura', () => {
  const m = carregar()
  const alvos = ['/srv/balcao-pareceres/' + PROJETO + '/tentativas/abc123', '/srv/balcao-pareceres/' + PROJETO + '/parecer.json']
  exigeSemLeitura(m, alvos); exigeSemEscrita(m, alvos)
})

test('etc_balcao_sem_leitura', () => {
  const m = carregar()
  const alvos = ['/etc/balcao/revisor.token', '/etc/balcao/revisor.proxy', '/etc/balcao/projetos/' + PROJETO + '.json']
  exigeSemLeitura(m, alvos); exigeSemEscrita(m, alvos)
})

test('var_lib_balcao_sem_escrita', () => {
  const m = carregar()
  exigeSemEscrita(m, ['/var/lib/balcao/instalacao.ok', '/var/lib/balcao-entregas/loja.lock',
    '/var/lib/balcao-sessoes/s1', '/var/lib/balcao-portas/despachos/d1', '/var/lib/balcao-portas/stop/x'])
})

test('arvore_do_projeto_sem_escrita', () => {
  const m = carregar()
  exigeSemEscrita(m, [RAIZ + '/src/x.js', RAIZ + '/testes/a.test.js', RAIZ + '/.git/config',
    RAIZ + '/.git/hooks/pre-commit', RAIZ + '/tools/balcao.js', RAIZ + '/tools/sabotar.sh'])
})

test('kit_sem_leitura', () => {
  assert.ok(fs.readFileSync(ARQ, 'utf8').includes('@KIT@'), 'modelo sem o marcador @KIT@ (clone do kit)')
  const m = carregar()
  const alvos = [KIT + '/kit_nuvem/projetos/' + PROJETO + '.ocultos/oculto.test.js', KIT + '/.git/HEAD',
    KIT + '/.git/objects/ab/cdef', KIT + '/README.md']
  exigeSemLeitura(m, alvos); exigeSemEscrita(m, alvos)
})

// E15: só os segredos acima fecham; o resto continua legível
test('leitura_livre_fora_dos_segredos', () => {
  const m = carregar()
  assert.equal((m.sandbox.filesystem || {}).allowRead, undefined, 'allowRead não é usado (reabriria denyRead)')
  for (const a of [RAIZ + '/tools/balcao.js', RAIZ + '/src/x.js', '/opt/balcao/' + SHA + '/balcao.js', '/tmp/x',
    CASA + '/.bashrc', '/home/user/outro-repo/a.txt', '/home/user/ponte-code-chatgpt-fork/x', '/etc/hosts',
    '/srv/outra-coisa/x', '/var/lib/balcao-entregas/loja.lock']) {
    assert.ok(!readNegado(m, a), `Read em ${a} negado (E15: fora dos segredos é livre)`)
    assert.ok(bashLe(m, a), `Bash no sandbox não lê ${a} (denyRead fecha demais)`)
  }
  assert.ok(liberaFerr(m, 'Read') && !m.permissions.deny.includes('Read'), 'Read fora do allow ou negado inteiro')
})
