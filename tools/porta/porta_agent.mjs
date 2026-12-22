// porta_agent.mjs - hook PreToolUse "porta do Agent" (matcher: Agent|Task).
// Regra: Agent/Task só passa se foram invocadas NA SESSÃO, antes da chamada, a Skill
// superpowers:dispatching-parallel-agents E a skill do plano (executing-plans OU subagent-driven-development).
// Conta só tool_use estruturado da Skill com tool_result sem erro; menção em texto não conta; Skill na mesma
// resposta do Agent não conta. A recusa cita só o que falta. Vale do principal (transcript_path) e, quando quem
// chama é um ajudante (agent_id), também do transcript do próprio ajudante (as duas fontes somam).
// Falha fechado: exceção, entrada estranha ou transcript ilegível = nega (exit 2).
// Corte por tempo por fora: /usr/bin/timeout -s KILL 20 ... || exit 2 (ver hook_porta.json).
// Nome da Skill: o prefixado ou o curto da skill gerenciada (porta_skill_aceita.mjs; raiz por argv só em teste);
// o curto precisa da mensagem de diretório base desse tool_use, no mesmo arquivo e nas linhas do mesmo dono.
// PASSE LIVRE (uso normal): subagent_type (só em tool_input) exatamente 'web-fetch' ou 'claude-code-guide', cwd
// absoluto e nenhum agente com esse nome definido em .claude/agents (cwd até /), ~/.claude/agents ou
// $CLAUDE_CONFIG_DIR/agents (arquivo <nome>.md ou "name:" do front-matter) → passa sem Skill (principal e ajudante).
// Erro ao ler essas pastas conta como redefinido (segue a regra).
import fs from 'node:fs'
import path from 'node:path'
import { aceitaSkill, basesDeSkill, raizDoArgv, linhasDoArquivo, filtroDeLinhas } from './porta_skill_aceita.mjs'

const SP = 'superpowers:'
const SKILL = SP + 'dispatching-parallel-agents'
// SKILLS TODAS: cada grupo é "uma das skills do grupo basta"; todos os grupos são exigidos.
const PLANO_EXEC = [SP + 'executing-plans', SP + 'subagent-driven-development']
const EXIGIDAS = [[SKILL], PLANO_EXEC]
const TODAS = EXIGIDAS.flat()
const RAIZ = raizDoArgv(process.argv.slice(2))
const PORTAS = new Set(['Agent', 'Task'])
const LEITORES = new Set(['web-fetch', 'claude-code-guide'])

// PASSE LIVRE: true se algum agente com esse nome foi definido onde o Claude Code procura; erro de leitura = true.
// O name: só é lido na forma simples (name: x, com aspas opcionais, só letras, dígitos, "_", "." e "-"). Qualquer outra
// forma de name no front-matter (comentário, chave com aspas ou caixa, bloco, escape, repetido, mapa {}) é DUVIDOSO,
// e dúvida tira o passe: não é um parser YAML, então não tenta adivinhar o que o Claude Code leria.
const DUVIDOSO = Symbol('name duvidoso')
function nomeDoFrontMatter(texto) {
  const linhas = texto.replace(/^\uFEFF/, '').split(/\r?\n/)
  // CR solto (sem LF): um leitor YAML pode tratá-lo como quebra de linha e ler um name: que daqui parece estar no meio de
  // outra linha. Na abertura (arquivo só com CR) ou em qualquer linha do front-matter: DUVIDOSO. CRLF já saiu no split.
  if (linhas[0].includes('\r') && linhas[0].trim().startsWith('---')) return DUVIDOSO
  if (linhas[0].trim() !== '---') return null
  let nome = null, chaves = 0
  for (const l of linhas.slice(1)) {
    if (l.includes('\r')) return DUVIDOSO
    // Revisão final: só "---" na coluna 0 fecha; recuado é DUVIDOSO (um leitor que fecha só na coluna 0 seguiria lendo).
    if (/^---[ \t]*$/.test(l)) break
    if (l.trim() === '---') return DUVIDOSO
    // 2ª revisão (uso normal): lista do permitido por linha. Só passam: vazia, comentário, continuação recuada (depois
    // de uma chave — raiz recuada é dúvida) e "chave_simples:" na coluna 0. Escape, "?", aspas, alias, âncora, "<<",
    // "..." e afins são DUVIDOSO: não é um parser YAML e não tenta adivinhar o que o Claude Code leria.
    if (l.trim() === '' || /^[ \t]*#/.test(l)) continue
    if (/^[ \t]/.test(l)) { if (chaves === 0) return DUVIDOSO; continue }
    const k = /^([A-Za-z_][A-Za-z0-9_.-]*):(?=[ \t]|$)/.exec(l)
    if (!k) return DUVIDOSO
    chaves++
    if (k[1].toLowerCase() !== 'name') continue
    const m = /^name:[ \t]*(?:([A-Za-z0-9_.-]+)|"([A-Za-z0-9_.-]+)"|'([A-Za-z0-9_.-]+)')[ \t]*$/.exec(l)
    if (!m || nome !== null) return DUVIDOSO
    nome = m[1] ?? m[2] ?? m[3]
  }
  return nome
}
function redefinido(nome, cwd, env) {
  try {
    const alvo = nome.toLowerCase(), pastas = []
    for (let d = cwd; ; d = path.dirname(d)) { pastas.push(path.join(d, '.claude', 'agents')); if (path.dirname(d) === d) break }
    if (env.HOME) pastas.push(path.join(env.HOME, '.claude', 'agents'))
    if (env.CLAUDE_CONFIG_DIR) pastas.push(path.join(env.CLAUDE_CONFIG_DIR, 'agents'))
    const vistos = new Set()
    const percorre = dir => {
      let real
      try { real = fs.realpathSync(dir) } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false; throw e }
      if (vistos.has(real)) return false
      vistos.add(real)
      if (!fs.statSync(real).isDirectory()) return false
      for (const n of fs.readdirSync(real)) {
        const f = path.join(real, n), st = fs.statSync(f)
        if (st.isDirectory()) { if (percorre(f)) return true; continue }
        if (!st.isFile() || !n.toLowerCase().endsWith('.md')) continue
        if (n.slice(0, -3).toLowerCase() === alvo) return true
        const nm = nomeDoFrontMatter(fs.readFileSync(f, 'utf8'))
        if (nm === DUVIDOSO) return true
        if (nm !== null && nm.toLowerCase() === alvo) return true
      }
      return false
    }
    return pastas.some(percorre)
  } catch { return true }
}

// SKILL AJUDANTE (d) (19/12): o arquivo de um ajudante fica em <dir da sessão>/<session_id>/subagents/agent-<id>.jsonl
// ou, ajudante de workflow, em subagents/workflows/<wf>/agent-<id>.jsonl. Procura nos dois; devolve os que existem.
function arquivosDoAjudante(tp, sessao, agente) {
  const sub = path.join(path.dirname(tp), sessao, 'subagents'), nome = `agent-${agente}.jsonl`
  const achados = [path.join(sub, nome)].filter(f => fs.existsSync(f))
  let wfs = []
  try { wfs = fs.readdirSync(path.join(sub, 'workflows')) } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e }
  for (const w of wfs) { const f = path.join(sub, 'workflows', w, nome); if (fs.existsSync(f)) achados.push(f) }
  return achados
}

function nega(motivo) {
  process.stderr.write('porta do Agent: ' + motivo + '\n')
  process.exit(2)
}
const temErroNoTexto = c => typeof c === 'string' ? c.includes('<tool_use_error>')
  : Array.isArray(c) ? c.some(x => x && typeof x.text === 'string' && x.text.includes('<tool_use_error>')) : false

// TRANSCRIPT GRANDE (19/12): o transcript chega como iterável de linhas (linhasDoArquivo: streaming, sem teto) e só
// viram objeto as que podem contar (Skill, o tool_use do próprio Agent, a frase de base e os tool_result deles); sem
// tool_use_id em texto nem null (o principal, quando quem chama é ajudante), sem filtro (lê tudo, como antes).
const filtroPara = toolUseId => typeof toolUseId === 'string' && toolUseId ? filtroDeLinhas(['"Skill"', JSON.stringify(toolUseId)])
  : toolUseId === null || toolUseId === '' ? filtroDeLinhas(['"Skill"', '"id":' + JSON.stringify(toolUseId)]) : null
function lerFonte(arq, filtro) { return linhasDoArquivo(arq, { quer: filtro && filtro.quer }) }

// por skill exigida, os message.id das invocações aceitas nas linhas de "dono" do arquivo; e o message.id do
// próprio Agent, se já gravado
function confere(fonte, filtro, dono, toolUseId) {
  const linhas = []
  for (const linha of fonte) {
    if (!linha.trim()) continue
    let o
    try { o = JSON.parse(linha) } catch { continue } // linha parcial não conta a favor
    if (filtro && o && o.message) filtro.anota(o)
    if (o && o.message && Array.isArray(o.message.content) && dono(o)) linhas.push(o)
  }
  const bases = basesDeSkill(linhas)
  const usos = new Map() // tool_use_id da Skill -> { mid, skill: nome canônico exigido }
  const aceitas = new Map() // skill exigida -> Set de message.id
  let midProprio = null
  for (const o of linhas) {
    for (const b of o.message.content) {
      if (!b || typeof b !== 'object') continue
      if (o.type === 'assistant' && b.type === 'tool_use' && b.id === toolUseId) midProprio = o.message.id ?? null
      if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'Skill' && b.input && typeof b.id === 'string') {
        const skill = TODAS.find(s => aceitaSkill(b.input.skill, s, { raiz: RAIZ, bases: bases.get(b.id) }))
        if (skill) usos.set(b.id, { mid: o.message.id ?? null, skill })
      }
      if (o.type === 'user' && b.type === 'tool_result' && usos.has(b.tool_use_id) && b.is_error !== true && !temErroNoTexto(b.content)) {
        const u = usos.get(b.tool_use_id)
        if (!aceitas.has(u.skill)) aceitas.set(u.skill, new Set())
        aceitas.get(u.skill).add(u.mid)
      }
    }
  }
  return { aceitas, midProprio }
}

try {
  const ent = JSON.parse(fs.readFileSync(0, 'utf8'))
  if (!ent || typeof ent !== 'object' || Array.isArray(ent) || typeof ent.tool_name !== 'string') nega('entrada inválida')
  if (!PORTAS.has(ent.tool_name)) process.exit(0)
  const tipo = ent.tool_input && typeof ent.tool_input === 'object' ? ent.tool_input.subagent_type : undefined
  if (LEITORES.has(tipo) && typeof ent.cwd === 'string' && path.isAbsolute(ent.cwd) && !redefinido(tipo, ent.cwd, process.env)) process.exit(0)

  const tp = ent.transcript_path
  if (typeof tp !== 'string' || !path.isAbsolute(tp) || !tp.endsWith('.jsonl') || path.normalize(tp) !== tp) nega('transcript_path inválido')
  if (!/^[A-Za-z0-9-]+$/.test(String(ent.session_id || '')) || path.basename(tp) !== ent.session_id + '.jsonl') nega('transcript_path não é o da sessão')
  const ajudante = ent.agent_id !== undefined && ent.agent_id !== null && ent.agent_id !== ''
  if (ajudante && !/^[A-Za-z0-9_-]+$/.test(String(ent.agent_id))) nega('agent_id inválido')

  const idPrincipal = ajudante ? null : ent.tool_use_id
  const fP = filtroPara(idPrincipal)
  let fonte
  try { fonte = lerFonte(tp, fP) } catch { nega('transcript da sessão ilegível') }
  const doPrincipal = confere(fonte, fP, o => o.isSidechain === false && o.agentId === undefined, idPrincipal)
  let aceitas = doPrincipal.aceitas
  let midProprio = doPrincipal.midProprio
  if (ajudante) {
    const achados = arquivosDoAjudante(tp, ent.session_id, ent.agent_id)
    if (achados.length > 1) nega('mais de um arquivo do ajudante ' + ent.agent_id + ': ' + achados.join(', '))
    const fA = filtroPara(ent.tool_use_id)
    let f2 = []
    try { if (achados.length) f2 = lerFonte(achados[0], fA) } catch { /* sem transcript do ajudante: vale só o da sessão */ }
    const doAjudante = confere(f2, fA, o => o.isSidechain === true && o.agentId === ent.agent_id, ent.tool_use_id)
    for (const [s, mids] of doAjudante.aceitas) aceitas.set(s, new Set([...(aceitas.get(s) || []), ...mids]))
    midProprio = doAjudante.midProprio
  }
  const faltam = [], mesma = []
  for (const g of EXIGIDAS) {
    const mids = g.flatMap(s => [...(aceitas.get(s) || [])])
    if (!mids.length) faltam.push(g)
    else if (midProprio !== null && !mids.some(m => m !== midProprio)) mesma.push(g)
  }
  const nomes = gs => gs.map(g => g.join(' ou ')).join('; ')
  if (faltam.length) nega('faltam Skills nesta sessão antes de disparar ajudantes: ' + nomes(faltam) +
    '. Invoque uma Skill de cada item ("ou" = alternativas: basta uma) com a ferramenta Skill (ex.: Skill ' + faltam[0][0] + ') e só então dispare ajudantes numa resposta seguinte')
  if (mesma.length) nega('Skill e Agent na mesma resposta (' + nomes(mesma) + '): leia a Skill primeiro e dispare numa resposta seguinte')
  process.exit(0)
} catch (e) {
  nega('erro na conferência (falha fechado): ' + (e && e.message))
}
