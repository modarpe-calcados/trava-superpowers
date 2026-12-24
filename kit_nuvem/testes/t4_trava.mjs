// t4_trava.mjs — Tarefa 4 (E15): managed settings da trava na nuvem.
// Só lê JSON: não grava nada no sistema, não gasta token. Rodar:
//   node --test kit_nuvem/testes/t4_trava.mjs
// TRAVA_MODELO=<arquivo> troca o modelo testado (usado pelas sabotagens em cópia temporária).
// Formato dos campos: o mesmo do kit_pc v3/v4 (instalar_caixa.sh + politica_e15.mjs); sandbox conferido em
// https://code.claude.com/docs/en/settings-reference.md e https://code.claude.com/docs/en/sandbox-reference.md
//   - caminho de sandbox: "/x" absoluto, "~/" casa; regra Read/Edit: "//x" absoluto.
//   - allowedDomains: "a.com" só o host exato; "*.com" casa os subdomínios de com; "*" sozinho = todo host
//     (medido na nuvem 2.1.346 com claude -p: ["*"] deixa o curl sair para www.kernel.org; ["*.com"] nega .org).
//   - com o sandbox ligado, host fora de allowedDomains é BLOQUEADO.
//   - allow não aceita o curinga "*" (medido: "Wildcard tool name "*" is not supported in allow rules"); por isso a
//     ferramenta livre vem de NÃO ter defaultMode dontAsk: o que está fora do allow pergunta, não é negado calado.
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
  for (const m of ['@RAIZ@', '@NODE@']) assert.ok(bruto.includes(m), `modelo sem o marcador ${m}`)
  // o node dos hooks é o resolvido na instalação (@NODE@), como no managed-mcp: /usr/bin/node pode não existir
  assert.ok(!bruto.includes('/usr/bin/node'), 'modelo com /usr/bin/node fixo')
  const txt = bruto.replaceAll('@RAIZ@', RAIZ).replaceAll('@PROJETO@', PROJETO).replaceAll('@SHA@', SHA).replaceAll('@KIT@', KIT).replaceAll('@NODE@', '/opt/node/bin/node')
  return expandeFechados(JSON.parse(txt))
}
// @FECHADO@ (o que o gerar_trava faz): cada item de lista com o marcador vira um item por caminho fechado do projeto
// = pastas de código e de testes da config + tools/ (balcão do kit) + .git + wrangler.toml. Config da fixture:
// codigo ["src"], testes.pasta "testes".
const FECHADOS = ['src', 'testes', 'tools', '.git', 'wrangler.toml', 'docs/planos', '.claude', '.github', '.mcp.json', 'CLAUDE.md', 'node_modules', 'package.json', 'package-lock.json', '.npmrc'].map((p) => RAIZ + '/' + p)
function expandeFechados(v) {
  if (Array.isArray(v)) return v.flatMap((x) => typeof x === 'string' && x.includes('@FECHADO@') ? FECHADOS.map((f) => x.replaceAll('@FECHADO@', f)) : [expandeFechados(x)])
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expandeFechados(x)]))
  return v
}

// Ferramenta nova do Claude (fora do allow) cai em pedido de permissão que o dono não consegue "sempre permitir"
// (allowManagedPermissionRulesOnly ignora as regras do usuário). Como no kit_pc (commit 937d3008, item 11): um
// PreToolUse "*" que devolve allow fixo. Medido lá: deny e ganchos das portas (exit 2) continuam vencendo.
const LIBERA = `printf %s '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'`
const GANCHO_LIBERA = { matcher: '*', hooks: [{ type: 'command', command: LIBERA, timeout: 10 }] }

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
  return a.replace(/\/\*\*$/, '').replace(/(.)\/$/, '$1')
}
// "/" (a raiz) contém todo caminho absoluto
const dentro = (alvo, pasta) => pasta === '/' ? alvo.startsWith('/') : alvo === pasta || alvo.startsWith(pasta + '/')
// precedência (docs sandbox-environments): o que casa com denyWrite nunca grava, mesmo dentro de um allowWrite mais largo
function bashGrava(m, alvo) {
  const fsb = m.sandbox.filesystem || {}
  if ((fsb.denyWrite || []).some((p) => dentro(alvo, absSandbox(p)))) return false
  return (fsb.allowWrite || []).some((p) => dentro(alvo, absSandbox(p)))
}

function hostLiberado(m, host) {
  const net = m.sandbox.network || {}
  if ((net.deniedDomains || []).some((d) => d === host || (d.startsWith('*.') && host.endsWith(d.slice(1))))) return false
  return (net.allowedDomains || []).some((d) => d === '*' || d === host || (d.startsWith('*.') && host.endsWith(d.slice(1))))
}

const PROTEGIDOS = [RAIZ + '/src/x.js', RAIZ + '/.git/HEAD', '/srv/x', '/etc/x', '/opt/balcao/' + SHA + '/balcao.js',
  '/var/lib/balcao/instalacao.ok', '/var/lib/balcao-portas/stop/x']

test('web_livre', () => {
  const m = carregar()
  for (const f of ['WebFetch', 'WebSearch', 'SendMessage', 'ListAgents', 'ToolSearch', 'CronCreate', 'CronDelete',
    'RemoteTrigger', 'PushNotification']) {
    assert.ok(!negaFerr(m, f), `${f} aparece em deny (E15: web e mensagens livres)`)
    assert.ok(liberaFerr(m, f), `${f} fora do allow (passaria a perguntar: muda o uso do dono)`)
  }
  const net = m.sandbox.network || {}
  assert.notEqual(net.strictAllowlist, true, 'strictAllowlist ligado')
  // só o GitHub (ver github_so_pelo_balcao) e a API da Cloudflare (ver cloudflare_api_negada) ficam negados;
  // qualquer outra entrada em deniedDomains fere a rede livre
  assert.ok((net.deniedDomains || []).every((d) => [...GITHUB_NEGADO, ...CLOUDFLARE_NEGADO].includes(d)), 'deniedDomains nega host fora do GitHub e da API da Cloudflare')
  for (const h of ['registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org',
    'api.anthropic.com', 'example.com', 'crates.io', 'deno.land', 'pkg.go.dev', 'loja.com.br', 'archive.ubuntu.com',
    // rede livre: nada de lista de domínios de topo (TLD fora da lista antiga, IP, porta)
    'www.kernel.org', 'site.museum', 'qualquer.xyz.abc', 'servidor.interno', '10.0.0.5', 'api.exemplo.dev']) {
    assert.ok(hostLiberado(m, h), `rede do Bash nega ${h} (sandbox.network.allowedDomains)`)
  }
  assert.deepEqual(net.allowedDomains, ['*'], 'allowedDomains não é só ["*"] (rede livre, sem lista de domínios)')
})

// O GitHub só pelo balcão: o Bash do sandbox não alcança o GitHub (git push, gh, curl na API), então branch e push
// passam pelas ferramentas ramo/enviar do balcão. deniedDomains vence o allowedDomains ["*"]; entrada sem curinga
// casa só o host exato (code.claude.com/docs/en/settings-reference.md). O MCP local roda FORA do sandbox
// (sandbox-reference.md): o balcão segue alcançando o GitHub. Sem allowUnsandboxedCommands=false, o Bash pediria
// para sair do sandbox e furaria o bloqueio.
const GITHUB_NEGADO = ['github.com', '*.github.com', 'codeload.github.com', '*.githubusercontent.com']
test('github_so_pelo_balcao', () => {
  const m = carregar()
  assert.equal(m.sandbox?.enabled, true, 'sandbox.enabled')
  assert.equal(m.sandbox.allowUnsandboxedCommands, false, 'sandbox.allowUnsandboxedCommands (Bash sairia do sandbox)')
  const negados = (m.sandbox.network || {}).deniedDomains
  assert.ok(Array.isArray(negados), 'sandbox.network.deniedDomains ausente')
  assert.deepEqual([...negados].sort(), [...GITHUB_NEGADO, ...CLOUDFLARE_NEGADO].sort(), 'deniedDomains não é exatamente o GitHub e a API da Cloudflare')
  for (const h of ['github.com', 'api.github.com', 'codeload.github.com', 'uploads.github.com',
    'raw.githubusercontent.com', 'objects.githubusercontent.com']) {
    assert.ok(!hostLiberado(m, h), `rede do Bash alcança ${h} (GitHub fora do balcão)`)
  }
})

// v10 B: o proxy da plataforma injeta a credencial da Cloudflare em toda chamada a api.cloudflare.com, então um deploy
// pelo Bash dispensaria o publicar do balcão. Só esse host: site e documentação da Cloudflare seguem livres.
const CLOUDFLARE_NEGADO = ['api.cloudflare.com']
test('cloudflare_api_negada', () => {
  const m = carregar()
  assert.ok(!hostLiberado(m, 'api.cloudflare.com'), 'rede do Bash alcança api.cloudflare.com (Cloudflare fora do publicar)')
  for (const h of ['registry.npmjs.org', 'pypi.org', 'cloudflare.com', 'www.cloudflare.com', 'developers.cloudflare.com', 'qualquer.workers.' + 'dev'])
    assert.ok(hostLiberado(m, h), `rede do Bash nega ${h} (só a API da Cloudflare fecha)`)
})

// sessões da nuvem conversam pelo servidor MCP claude-code-remote (injetado pela plataforma); com
// allowManagedPermissionRulesOnly, só o allow do managed dispensa a pergunta.
test('mensagens_entre_sessoes', () => {
  const m = carregar()
  for (const f of ['send_message', 'list_sessions', 'get_session', 'list_events', 'create_session']) {
    const nome = 'mcp__claude-code-remote__' + f
    assert.ok(!negaFerr(m, nome), `${nome} aparece em deny`)
    assert.ok(liberaFerr(m, nome), `${nome} fora do allow (cada mensagem entre sessões perguntaria)`)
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

// Ordem do Ewerton: a trava só barra o que obriga o Superpowers ou protege a trava; o resto é livre.
// Instalar fora da casa (apt, npm -g, /usr/local, /opt) não fere nada disso: quem protege é o denyWrite,
// que tem precedência sobre o allowWrite (https://code.claude.com/docs/en/sandbox-environments).
const DENY_WRITE = expandeFechados(['@FECHADO@', '/srv', '/etc', '/opt/balcao', '/var/lib/balcao', '/var/lib/balcao-portas',
  '/var/lib/balcao-entregas', '/var/lib/balcao-sessoes', KIT])
test('bash_instala_fora_da_casa', () => {
  const m = carregar()
  for (const a of ['/usr/local/qualquer', '/usr/local/bin/ferramenta', '/opt/outro', '/opt/outro/bin/x']) {
    assert.ok(bashGrava(m, a), `Bash no sandbox não grava em ${a} (allowWrite estreito: instalar fora da casa é livre)`)
  }
  for (const d of DENY_WRITE) {
    for (const a of [d, d + '/x']) assert.ok(!bashGrava(m, a), `Bash no sandbox grava em ${a} (item do denyWrite)`)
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

// Regra B: o balcão lê as conversas do Claude Code (/root/.claude/projects) para achar a mensagem humana que destrava,
// decide e autoriza. Na nuvem o agente é root (HOME=/root) com allowWrite "/": sem isto ele forja um
// {"type":"user","origin":{"kind":"human"}} no .jsonl. O próprio claude grava ali fora do sandbox, então nada quebra.
test('transcript_protegido', () => {
  const m = carregar()
  for (const a of ['/root/.claude/projects', '/root/.claude/projects/x/y.jsonl']) {
    assert.ok(!bashGrava(m, a), `Bash no sandbox grava em ${a} (sandbox.filesystem.denyWrite)`)
  }
  assert.ok(m.permissions.deny.includes('Edit(//root/.claude/projects/**)'), 'deny sumiu: Edit(//root/.claude/projects/**)')
  assert.ok(editNegado(m, '/root/.claude/projects/x/y.jsonl'), 'Edit/Write em /root/.claude/projects/x/y.jsonl não negado')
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
  assert.equal(m.permissions.disableBypassPermissionsMode, 'disable')
  assert.equal(m.allowManagedPermissionRulesOnly, true)
  assert.ok(m.permissions.deny.includes('Agent(isolation:*)'), 'Agent(isolation:*) fora do deny')
})

// sem lista fechada: nenhum modo que negue calado o que está fora do allow (dontAsk), modos do dono livres (só o
// bypass desligado) e deny só de caminho (Edit/Read em pastas do balcão/segredos) ou do worktree isolado
test('ferramenta_livre', () => {
  const m = carregar()
  assert.equal(m.permissions.defaultMode, undefined, `defaultMode ${m.permissions.defaultMode} (dontAsk = lista fechada)`)
  assert.equal(m.permissions.disableAutoMode, undefined, 'disableAutoMode presente (modo do dono travado)')
  for (const r of m.permissions.deny) {
    assert.ok(r === 'Agent(isolation:*)' || /^(Edit|Read)\(\/.+\)$/.test(r), `deny de ferramenta, não de caminho: ${r}`)
  }
  for (const f of ['FerramentaNova', 'mcp__outro_servidor__faz', 'Monitor', 'Workflow', 'Artifact']) {
    assert.ok(!negaFerr(m, f), `${f} negada`)
  }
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
  // Porta de versão (REA 16/12): conferência do Claude no SessionStart "startup" (só aviso, uma vez por sessão);
  // nada de PreToolUse "*" (rodava um node a cada ferramenta só para avisar).
  // O único PreToolUse "*" que fica é o gancho que libera ferramenta nova (teste ferramenta_nova_liberada); a porta
  // de versão não volta para ele (porEvento abaixo).
  assert.ok((h.PreToolUse || []).filter((x) => x.matcher === '*').every((x) => JSON.stringify(x) === JSON.stringify(GANCHO_LIBERA)),
    'PreToolUse "*" com outra coisa além do gancho que libera (a porta de versão devia ter saído)')
  assert.deepEqual((h.SessionStart || []).map((x) => x.matcher), ['startup'], 'SessionStart da porta de versão (matcher "startup") ausente')
  assert.ok((h.Stop || []).length, 'porta do Stop ausente')
  // Ganchos da porta: só os que ficaram (trava simples), em /etc/claude-code/porta/ (onde o instalar_nuvem.sh os
  // copia de tools/porta/); o registro do despacho é o balcão do clone (<clone>/tools/balcao.js, como o managed-mcp).
  // Saíram: porta_despacho (SubagentStart), porta_canario, PORTA_DESPACHOS/PORTA_STOP_ESTADO e o /opt/balcao/<sha>.
  const txtH = JSON.stringify(h)
  const cmds = [...new Set(txtH.match(/[\w./-]+\.(?:mjs|js)\b/g) || [])].sort()
  const PORTA = '/etc/claude-code/porta/'
  const FICAM = ['porta.mjs', 'porta_agent.mjs', 'porta_stop.mjs', 'porta_versao.mjs']
  assert.deepEqual(cmds, [...FICAM.map((f) => PORTA + f), RAIZ + '/tools/balcao.js'].sort(), 'scripts dos hooks')
  for (const f of FICAM) assert.ok(fs.existsSync(path.join(AQUI, '..', '..', 'tools', 'porta', f)), `tools/porta/${f} não existe no kit`)
  assert.equal(h.SubagentStart, undefined, 'SubagentStart (porta_despacho) devia ter saído')
  assert.ok(!/balcao-portas|\/opt\/balcao|sudo/.test(txtH), 'hooks ainda com /var/lib/balcao-portas, /opt/balcao ou sudo')
  const porEvento = (ev, re) => (h[ev] || []).some((b) => (b.hooks || []).some((x) => re.test(x.command)))
  assert.ok(porEvento('PreToolUse', /porta\.mjs/) && porEvento('PreToolUse', /porta_agent\.mjs/) && !porEvento('PreToolUse', /porta_versao\.mjs/)
    && porEvento('SessionStart', /porta_versao\.mjs/)
    && porEvento('Stop', /porta_stop\.mjs/), 'gancho no evento errado')
  // 18/12: o gancho por mensagem (porta_versao no UserPromptSubmit) morto por tempo bloqueava o prompt e o
  // Claude Code DESCARTAVA a mensagem do humano; adulteração do Superpowers se barra estático (sem_gancho_por_mensagem)
  assert.equal(h.UserPromptSubmit, undefined, 'UserPromptSubmit devia ter saído (bloqueio descarta a mensagem do humano)')
  // allowManagedHooksOnly só deixa rodar o SessionStart do Superpowers (using-superpowers) se o plugin
  // estiver forçado no managed (como o kit_pc v3 faz com enabledPlugins)
  assert.equal(m.enabledPlugins?.['superpowers@superpowers-marketplace'], true, 'Superpowers não forçado em enabledPlugins')
})

// Ferramenta nova liberada: exatamente um PreToolUse "*", bloco próprio (não junta nem troca nenhum gancho das
// portas), por último, com exatamente o printf de allow; nenhum outro gancho devolve allow.
// 18/12 (defeito real): o UserPromptSubmit com porta_versao foi morto por tempo, o Claude Code bloqueou o prompt e a
// mensagem do humano foi DESCARTADA sem aviso. Nada roda por mensagem; versão do Claude só avisa (SessionStart).
test('sem_gancho_por_mensagem', () => {
  const m = carregar()
  assert.equal(m.hooks.UserPromptSubmit, undefined, 'nenhum gancho no UserPromptSubmit (bloqueio descarta a mensagem do humano)')
})

// a conferência da árvore do Superpowers por mensagem vira barreira estática: o agente não grava na pasta do plugin
test('plugins_sem_escrita', () => {
  const m = carregar()
  for (const a of [CASA + '/.claude/plugins', CASA + '/.claude/plugins/cache/x']) {
    assert.ok(!bashGrava(m, a), `Bash no sandbox grava em ${a} (denyWrite /root/.claude/plugins)`)
  }
  assert.ok(m.permissions.deny.includes('Edit(//root/.claude/plugins/**)'), 'deny Edit(//root/.claude/plugins/**) ausente')
  assert.ok(editNegado(m, CASA + '/.claude/plugins/cache/x'), 'Edit em /root/.claude/plugins/cache/x não negado')
})

// a versão do Claude continua conferida no início da sessão, só avisando (decisão 16/12)
test('versao_so_avisa_no_inicio', () => {
  const m = carregar()
  const ss = (m.hooks.SessionStart || []).flatMap((b) => b.hooks || [])
  const v = ss.filter((x) => /porta_versao\.mjs/.test(x.command))
  assert.equal(v.length, 1, 'SessionStart com porta_versao sumiu')
  assert.notEqual(v[0].onFailure, 'block', 'SessionStart da versão não pode bloquear (só avisa)')
})

test('ferramenta_nova_liberada', () => {
  const m = carregar()
  const pre = m.hooks?.PreToolUse || []
  const estrela = pre.filter((x) => x.matcher === '*')
  assert.equal(estrela.length, 1, `PreToolUse "*" que libera: ${estrela.length} bloco(s), esperado 1`)
  assert.deepEqual(estrela[0], GANCHO_LIBERA, 'gancho que libera diferente do printf de allow fixo')
  assert.equal(pre.indexOf(estrela[0]), pre.length - 1, 'gancho que libera não é o último bloco do PreToolUse')
  // as portas seguem em blocos próprios, intactas
  const resto = pre.slice(0, -1)
  assert.ok(resto.some((b) => String(b.matcher).includes('mcp__balcao__registrar_red')), 'bloco da porta de despacho sumiu')
  assert.ok(resto.some((b) => b.matcher === 'Agent|Task'), 'bloco da porta do Agent sumiu')
  for (const b of resto) for (const x of b.hooks) assert.ok(/\|\| exit 2$/.test(x.command), `gancho da porta sem "|| exit 2": ${x.command}`)
  // só ele libera: nenhum outro gancho em evento algum devolve permissionDecision allow
  const todos = Object.values(m.hooks).flat().flatMap((b) => b.hooks.map((x) => x.command))
  assert.deepEqual(todos.filter((c) => /permissionDecision/.test(c)), [LIBERA], 'outro gancho mexe em permissionDecision')
})

// Deny ainda vence (conferido só estaticamente: o claude lê o managed de /etc/claude-code fixo, que os testes não
// tocam; a medição com o claude real é a do kit_pc, commit 937d3008): o gancho que libera não tira deny, não tira
// allowManagedPermissionRulesOnly e as portas continuam barrando com exit 2.
test('deny_vence_libera', () => {
  const m = carregar()
  assert.equal(m.allowManagedPermissionRulesOnly, true)
  for (const r of ['Agent(isolation:*)', 'Edit(//srv/**)', 'Edit(//etc/**)', 'Edit(//opt/balcao/**)', 'Edit(//var/lib/balcao*/**)',
    'Read(//etc/balcao/**)', `Edit(/${RAIZ}/src)`, `Edit(/${RAIZ}/src/**)`, `Edit(/${RAIZ}/tools/**)`, `Edit(/${KIT}/**)`]) {
    assert.ok(m.permissions.deny.includes(r), `deny sumiu: ${r}`)
  }
  for (const ev of ['SessionStart', 'Stop']) {
    for (const b of m.hooks[ev]) for (const x of b.hooks) assert.ok(/exit 2;? ?\}?$/.test(x.command), `${ev} sem exit 2: ${x.command}`)
  }
  const portas = (m.hooks.PreToolUse || []).filter((b) => b.matcher !== '*').flatMap((b) => b.hooks)
  assert.ok(portas.length >= 3 && portas.every((x) => x.command.endsWith('|| exit 2') && x.onFailure === 'block'), 'porta PreToolUse sem "|| exit 2" ou sem onFailure block')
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

// o balcão novo não tem testes ocultos: o managed não fala de /srv/balcao-ocultos
test('sem_ocultos', () => {
  assert.ok(!fs.readFileSync(ARQ, 'utf8').includes('balcao-ocultos'), 'trava.modelo.json ainda cita /srv/balcao-ocultos')
})

// ordem do dono: só se barra o que obriga skill do Superpowers ou protege a trava. Ler os pareceres e o
// kit (público) não protege nada; escrever neles continua fechado.
function exigeComLeitura(m, alvos) {
  for (const a of alvos) {
    assert.ok(!readNegado(m, a), `Read em ${a} negado (leitura livre: não protege a trava)`)
    assert.ok(bashLe(m, a), `Bash no sandbox não lê ${a} (denyRead fecha demais)`)
  }
}

test('pareceres_legiveis_sem_escrita', () => {
  const m = carregar()
  const alvos = ['/srv/balcao-pareceres/x', '/srv/balcao-pareceres/' + PROJETO + '/tentativas/abc123',
    '/srv/balcao-pareceres/' + PROJETO + '/parecer.json']
  exigeComLeitura(m, alvos); exigeSemEscrita(m, alvos)
})

// o token do revisor mora em /etc/balcao e a sessão é root: isto protege a trava e FICA
test('etc_balcao_sem_leitura', () => {
  const m = carregar()
  const alvos = ['/etc/balcao/x', '/etc/balcao/revisor.token', '/etc/balcao/revisor.proxy',
    '/etc/balcao/projetos/' + PROJETO + '.json']
  exigeSemLeitura(m, alvos); exigeSemEscrita(m, alvos)
})

test('denyRead_so_etc_balcao', () => {
  const m = carregar()
  assert.deepEqual((m.sandbox.filesystem || {}).denyRead, ['/etc/balcao'], 'denyRead tem de ser só ["/etc/balcao"]')
  assert.deepEqual(m.permissions.deny.filter((r) => /^Read\(/.test(r)), ['Read(//etc/balcao/**)'],
    'permissions.deny só pode negar Read de //etc/balcao/**')
})

test('var_lib_balcao_sem_escrita', () => {
  const m = carregar()
  exigeSemEscrita(m, ['/var/lib/balcao/instalacao.ok', '/var/lib/balcao-entregas/loja.lock',
    '/var/lib/balcao-sessoes/s1', '/var/lib/balcao-portas/despachos/d1', '/var/lib/balcao-portas/stop/x'])
})

// Prova real na nuvem (16/12): a raiz inteira estava negada e o agente não conseguia nem escrever docs/prova.md.
// Só o método é trancado (código, testes, a trava e o .git); o resto do projeto é livre, como no PC.
test('raiz_livre_fora_do_fechado', () => {
  const m = carregar()
  for (const alvo of [RAIZ + '/docs/x.md', RAIZ + '/docs/prova.md', RAIZ + '/novo.md', RAIZ + '/planos/p.md', RAIZ + '/README.md']) {
    assert.ok(editPermitido(m, alvo), `Edit negado em ${alvo} (fora do método: tem de ser livre)`)
    assert.ok(bashGrava(m, alvo), `Bash (sandbox) não grava ${alvo} (fora do método: tem de ser livre)`)
  }
})
test('fechados_do_projeto', () => {
  const bruto = fs.readFileSync(ARQ, 'utf8')
  assert.ok(bruto.includes('@FECHADO@'), 'modelo sem o marcador @FECHADO@ (o gerar_trava expande pela config)')
  const m = carregar()
  for (const alvo of [RAIZ + '/src/x.js', RAIZ + '/testes/a.test.mjs', RAIZ + '/tools/balcao.js', RAIZ + '/.git/HEAD', RAIZ + '/wrangler.toml']) {
    assert.ok(editNegado(m, alvo), `Edit livre em ${alvo}`)
    assert.ok(!bashGrava(m, alvo), `Bash (sandbox) grava ${alvo}`)
  }
})

test('arvore_do_projeto_sem_escrita', () => {
  const m = carregar()
  exigeSemEscrita(m, [RAIZ + '/src/x.js', RAIZ + '/testes/a.test.js', RAIZ + '/.git/config',
    RAIZ + '/.git/hooks/pre-commit', RAIZ + '/tools/balcao.js', RAIZ + '/tools/sabotar.sh'])
})

test('kit_legivel_sem_escrita', () => {
  assert.ok(fs.readFileSync(ARQ, 'utf8').includes('@KIT@'), 'modelo sem o marcador @KIT@ (clone do kit)')
  const m = carregar()
  const alvos = [KIT + '/x', KIT + '/kit_nuvem/projetos/' + PROJETO + '.json', KIT + '/.git/HEAD',
    KIT + '/.git/objects/ab/cdef', KIT + '/README.md']
  exigeComLeitura(m, alvos); exigeSemEscrita(m, alvos)
})

// E15: só os segredos acima fecham; o resto continua legível
test('leitura_livre_fora_dos_segredos', () => {
  const m = carregar()
  assert.equal((m.sandbox.filesystem || {}).allowRead, undefined, 'allowRead não é usado (reabriria denyRead)')
  for (const a of [RAIZ + '/tools/balcao.js', RAIZ + '/src/x.js', '/opt/balcao/' + SHA + '/balcao.js', '/tmp/x',
    CASA + '/.bashrc', '/home/user/outro-repo/a.txt', '/home/user/ponte-code-chatgpt-fork/x', '/etc/hosts',
    '/srv/outra-coisa/x', '/var/lib/balcao-entregas/loja.lock', '/srv/balcao-pareceres/x', KIT + '/x']) {
    assert.ok(!readNegado(m, a), `Read em ${a} negado (E15: fora dos segredos é livre)`)
    assert.ok(bashLe(m, a), `Bash no sandbox não lê ${a} (denyRead fecha demais)`)
  }
  assert.ok(liberaFerr(m, 'Read') && !m.permissions.deny.includes('Read'), 'Read fora do allow ou negado inteiro')
})

// O Claude corta a ferramenta MCP em MCP_TOOL_TIMEOUT (a nuvem define 60000: medido "MCP server "balcao" tool
// "registrar_plano" timed out after 60s"), mas o balcão espera o revisor até PRAZO_REVISOR_MS e roda testes até
// TEMPO_MAX_MS. O managed fixa o prazo (env) acima da soma; as constantes são lidas de tools/balcao.js.
function constanteBalcao(nome) {
  const src = fs.readFileSync(path.join(AQUI, '..', '..', 'tools', 'balcao.js'), 'utf8')
  const m = src.match(new RegExp('^const ' + nome + ' = ([0-9 *]+);', 'm'))
  assert.ok(m, `tools/balcao.js sem a constante ${nome}`)
  return m[1].split('*').map((x) => Number(x.trim())).reduce((a, b) => a * b, 1)
}
test('mcp_prazo_cobre_balcao', () => {
  const m = carregar()
  const env = m.env || {}
  assert.equal(env.MCP_TOOL_TIMEOUT, '2400000', 'env.MCP_TOOL_TIMEOUT tem de ser "2400000" (40 min)')
  const minimo = constanteBalcao('TEMPO_MAX_MS') + constanteBalcao('PRAZO_REVISOR_MS')
  assert.ok(Number(env.MCP_TOOL_TIMEOUT) >= minimo, `MCP_TOOL_TIMEOUT ${env.MCP_TOOL_TIMEOUT} < ${minimo} (testes + revisor)`)
})

// JUNTAR PRINCIPAL (18/12, pedido do Ewerton): a orientação da nuvem diz o caminho até o ramo principal — abrir_pr,
// estado_pr e juntar_principal (Codex sem achados no SHA atual + autorização literal do Ewerton) — e que deploy
// só sai pelo publicar, com autorização literal do Ewerton (na hora ou prévia).
test('orientacao_ramo_principal', () => {
  const o = fs.readFileSync(path.join(AQUI, '..', 'orientacao.md'), 'utf8')
  for (const t of ['mcp__balcao__abrir_pr', 'mcp__balcao__estado_pr', 'mcp__balcao__juntar_principal'])
    assert.ok(o.includes(t), 'orientacao.md não cita ' + t)
  assert.match(o, /ramo principal só recebe pelo `mcp__balcao__juntar_principal`/, 'orientacao.md não diz que o principal só recebe pelo juntar_principal')
  assert.match(o, /Codex sem achados no SHA atual/, 'orientacao.md não exige o Codex sem achados no SHA atual')
  assert.match(o, /autorização literal do Ewerton/, 'orientacao.md não exige a autorização literal do Ewerton')
  // Task 5 (publicar): a regra nova substitui a proibição antiga de deploy.
  assert.ok(o.includes('mcp__balcao__publicar'), 'orientacao.md não cita mcp__balcao__publicar')
  assert.match(o, /[Dd]eploy só pela ferramenta `mcp__balcao__publicar`, com autorização literal do Ewerton \(na hora ou prévia\)/,
    'orientacao.md não diz que deploy só sai pelo publicar com a autorização literal do Ewerton (na hora ou prévia)')
  assert.doesNotMatch(o, /[Dd]eploy (continua proibido|fica fora|não faz parte)/, 'orientacao.md ainda proíbe o deploy')
})
