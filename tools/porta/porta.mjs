// porta.mjs - hook PreToolUse "porta do balcão" (matcher: as ferramentas do balcão).
// Regra: cada ferramenta do balcão só passa se as Skills do Superpowers da sua etapa foram invocadas NA SESSÃO de
// quem chama, antes da chamada (tabela REGRAS abaixo; cada exigência é um grupo onde UMA Skill basta):
//   registrar_red/green/cobertura  principal: test-driven-development E (executing-plans OU subagent-driven-development)
//                                   ajudante: test-driven-development
//   registrar_plano                brainstorming E writing-plans          ramo     using-git-worktrees
//   juntar                         requesting-code-review                 enviar   requesting-code-review E finishing-a-development-branch
//   abrir_pr, juntar_principal     finishing-a-development-branch
//   fora da tabela (consultar, estado, estado_pr, pedir_decisao, avisar_coordenador, ...): passam.
// Conta só tool_use estruturado da Skill com tool_result sem erro; menção em texto não conta; Skill na mesma resposta
// da chamada não conta. A recusa cita só as Skills que faltam. Sem estado: invocou depois, a mesma chamada passa.
//  - principal (sem agent_id): linhas do principal em transcript_path;
//  - ajudante (agent_id): linhas dele em <dir da sessão>/<session_id>/subagents/agent-<agent_id>.jsonl ou, ajudante de
//    workflow, subagents/workflows/<wf>/agent-<agent_id>.jsonl (um acerto só; dois = nega).
// Falha fechado: exceção, entrada estranha ou transcript ilegível = nega (exit 2).
// Corte por tempo por fora: /usr/bin/timeout -s KILL 20 ... || exit 2 (ver hook_porta.json).
// Nome da Skill: o prefixado ou o curto da skill gerenciada (porta_skill_aceita.mjs; raiz por argv só em teste);
// o curto precisa da mensagem de diretório base desse tool_use, nas linhas de quem chama (que vem depois dele).
import fs from 'node:fs'
import path from 'node:path'
import { aceitaSkill, basesDeSkill, raizDoArgv, linhasDoArquivo, filtroDeLinhas } from './porta_skill_aceita.mjs'

const SP = 'superpowers:'
const TDD = SP + 'test-driven-development'
const PLANO_EXEC = [SP + 'executing-plans', SP + 'subagent-driven-development']
const RAIZ = raizDoArgv(process.argv.slice(2))
const PORTAS = new Set(['mcp__balcao__registrar_red', 'mcp__balcao__registrar_green', 'mcp__balcao__registrar_cobertura'])

// SKILLS TODAS: ferramenta -> exigências de quem chama. Cada exigência é uma lista de skills (basta UMA delas);
// todas as exigências têm de estar cumpridas. Ferramenta fora da tabela passa sem conferência.
const REGRAS = new Map()
for (const p of PORTAS) REGRAS.set(p, { principal: [[TDD], PLANO_EXEC], ajudante: [[TDD]] })
// Ferramenta sem distinção de quem chama: a mesma lista para principal e ajudante.
const paraTodos = (nome, exigidas) => REGRAS.set('mcp__balcao__' + nome, { principal: exigidas, ajudante: exigidas })
paraTodos('registrar_plano', [[SP + 'brainstorming'], [SP + 'writing-plans']])
paraTodos('ramo', [[SP + 'using-git-worktrees']])
paraTodos('juntar', [[SP + 'requesting-code-review']])
paraTodos('enviar', [[SP + 'requesting-code-review'], [SP + 'finishing-a-development-branch']])
for (const f of ['abrir_pr', 'juntar_principal']) paraTodos(f, [[SP + 'finishing-a-development-branch']])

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
  process.stderr.write('porta do balcão: ' + motivo + '\n')
  process.exit(2)
}

const temErroNoTexto = c => typeof c === 'string' ? c.includes('<tool_use_error>')
  : Array.isArray(c) ? c.some(x => x && typeof x.text === 'string' && x.text.includes('<tool_use_error>')) : false

try {
  const ent = JSON.parse(fs.readFileSync(0, 'utf8'))
  if (!ent || typeof ent !== 'object' || Array.isArray(ent) || typeof ent.tool_name !== 'string') nega('entrada inválida')
  const regra = REGRAS.get(ent.tool_name)
  if (!regra) process.exit(0)
  const curto = ent.tool_name.replace(/^mcp__balcao__/, '')

  const tp = ent.transcript_path
  if (typeof tp !== 'string' || !path.isAbsolute(tp) || !tp.endsWith('.jsonl') || path.normalize(tp) !== tp) nega('transcript_path inválido')
  if (!/^[A-Za-z0-9-]+$/.test(String(ent.session_id || '')) || path.basename(tp) !== ent.session_id + '.jsonl') nega('transcript_path não é o da sessão')

  const ajudante = ent.agent_id !== undefined && ent.agent_id !== null && ent.agent_id !== ''
  if (ajudante && !/^[A-Za-z0-9_-]+$/.test(String(ent.agent_id))) nega('agent_id inválido')
  let arq = tp
  if (ajudante) {
    const achados = arquivosDoAjudante(tp, ent.session_id, ent.agent_id)
    if (achados.length > 1) nega('mais de um arquivo do ajudante ' + ent.agent_id + ': ' + achados.join(', '))
    arq = achados[0] || path.join(path.dirname(tp), ent.session_id, 'subagents', `agent-${ent.agent_id}.jsonl`)
  }
  const exigidas = ajudante ? regra.ajudante : regra.principal
  const todas = [...new Set(exigidas.flat())]
  const deQuemChama = ajudante ? (o => o.isSidechain === true && o.agentId === ent.agent_id)
    : (o => o.isSidechain === false && o.agentId === undefined)

  // TRANSCRIPT GRANDE (19/12): streaming, sem teto (acima de ~512 MB o texto inteiro nem cabia numa string e a porta
  // negava para sempre). Só viram objeto as linhas que podem contar: Skill, o tool_use do próprio registro, a frase
  // de base e os tool_result deles. Sem tool_use_id em texto na entrada, sem filtro (lê tudo, como antes).
  const filtro = typeof ent.tool_use_id === 'string' && ent.tool_use_id ? filtroDeLinhas(['"Skill"', JSON.stringify(ent.tool_use_id)]) : null
  let fonte
  try { fonte = linhasDoArquivo(arq, { quer: filtro && filtro.quer }) } catch { nega('transcript ilegível (' + arq + ')') }

  const linhas = []
  for (const linha of fonte) {
    if (!linha.trim()) continue
    let o
    try { o = JSON.parse(linha) } catch { continue } // linha parcial (gravação em andamento) não conta a favor
    if (filtro && o && o.message) filtro.anota(o)
    if (o && o.message && Array.isArray(o.message.content) && deQuemChama(o)) linhas.push(o)
  }
  const bases = basesDeSkill(linhas)
  const usos = new Map() // tool_use_id da Skill -> { mid: message.id, skill: nome canônico exigido }
  const aceitas = new Map() // skill exigida -> message.id das invocações com resultado OK
  let midProprio = null
  for (const o of linhas) {
    for (const b of o.message.content) {
      if (!b || typeof b !== 'object') continue
      if (o.type === 'assistant' && b.type === 'tool_use' && b.id === ent.tool_use_id) midProprio = o.message.id ?? null
      if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'Skill' && b.input && typeof b.id === 'string') {
        const skill = todas.find(s => aceitaSkill(b.input.skill, s, { raiz: RAIZ, bases: bases.get(b.id) }))
        if (skill) usos.set(b.id, { mid: o.message.id ?? null, skill })
      }
      if (o.type === 'user' && b.type === 'tool_result' && usos.has(b.tool_use_id) && b.is_error !== true && !temErroNoTexto(b.content)) {
        const u = usos.get(b.tool_use_id)
        if (!aceitas.has(u.skill)) aceitas.set(u.skill, new Set())
        aceitas.get(u.skill).add(u.mid)
      }
    }
  }
  const faltam = [], mesma = []
  for (const g of exigidas) {
    const mids = g.flatMap(s => [...(aceitas.get(s) || [])])
    if (!mids.length) faltam.push(g)
    else if (midProprio !== null && !mids.some(m => m !== midProprio)) mesma.push(g)
  }
  const nomes = gs => gs.map(g => g.join(' ou ')).join('; ')
  if (faltam.length) nega('faltam Skills nesta sessão antes de ' + curto + ': ' + nomes(faltam) +
    '. Invoque uma Skill de cada item ("ou" = alternativas: basta uma) com a ferramenta Skill (ex.: Skill ' + faltam[0][0] + ') e chame ' + curto + ' numa resposta seguinte')
  if (mesma.length) nega('Skill e ' + curto + ' na mesma resposta (' + nomes(mesma) + '): leia a Skill primeiro e chame ' + curto + ' numa resposta seguinte')
  process.exit(0)
} catch (e) {
  nega('erro na conferência (falha fechado): ' + (e && e.message))
}
