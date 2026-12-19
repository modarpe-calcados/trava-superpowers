// porta_stop.mjs - hook Stop "porta do Stop".
// Única regra: se a sessão gravou trabalho pelo balcão (tool_use de mcp__balcao__registrar_green,
// mcp__balcao__registrar_cobertura ou mcp__balcao__juntar com tool_result sem erro, do principal OU de um ajudante da sessão), o principal só
// encerra depois de invocar a Skill superpowers:verification-before-completion (tool_use + tool_result sem
// erro, nas linhas do principal) DEPOIS do último trabalho. Sem trabalho, libera.
// Ordem: pelo timestamp das linhas (principal e ajudantes ficam em arquivos diferentes). Linha de trabalho
// ou de verificação sem timestamp válido = bloqueia (falha fechado).
// Sem estado em disco e sem depender de agent_id: cada chamada decide só pelos transcripts.
// Bloqueio: {"decision":"block","reason":"..."} no stdout, numa só escrita, com exit 0; se a escrita falhar,
// exit 2 (o Stop ignora onFailure). Libera: exit 0 sem saída.
// Nome da Skill: o prefixado ou o curto da skill gerenciada (porta_skill_aceita.mjs; raiz por argv só em teste);
// o curto precisa da mensagem de diretório base desse tool_use, nas linhas do principal.
// TRANSCRIPT GRANDE (19/12): transcript lido em streaming, sem teto de tamanho (sessão de dias passa de 64 MB); só
// as linhas que podem contar viram objeto (filtroDeLinhas). Só a recusa que a Skill resolve (a verificação não veio
// depois do último trabalho) manda invocar a Skill; as outras (entrada, arquivo, pasta, timestamp, erro) dizem o
// motivo real e nada mais: a Skill não as resolve.
import fs from 'node:fs'
import path from 'node:path'
import { aceitaSkill, basesDeSkill, raizDoArgv, linhasDoArquivo, filtroDeLinhas } from './porta_skill_aceita.mjs'

const SKILL = 'superpowers:verification-before-completion'
const RAIZ = raizDoArgv(process.argv.slice(2))
const TRABALHO = new Set(['mcp__balcao__registrar_green', 'mcp__balcao__registrar_cobertura', 'mcp__balcao__juntar'])
const INSTRUCAO = 'Invoque a Skill ' + SKILL + ' antes de encerrar.'

class Bloqueio extends Error {}
const bloqueia = (motivo, pedeSkill = false) => { throw Object.assign(new Bloqueio(motivo), { pedeSkill }) }

function sai(motivo, pedeSkill) {
  const texto = Buffer.from(JSON.stringify({ decision: 'block', reason: 'porta do Stop: ' + motivo + '.' + (pedeSkill ? ' ' + INSTRUCAO : '') }) + '\n', 'utf8')
  try {
    let feito = 0
    while (feito < texto.length) feito += fs.writeSync(1, texto, feito, texto.length - feito)
  } catch (e) {
    process.stderr.write('porta do Stop: escrita da decisão falhou: ' + (e && e.message) + '\n')
    process.exit(2)
  }
  process.exit(0)
}

// Só arquivo comum (FIFO, /dev/zero bloqueiam na hora), de qualquer tamanho, em streaming até o tamanho da abertura.
// Guarda só as linhas que o filtro deixa passar: ferramenta do balcão (cobre TRABALHO), Skill, a frase de base e os
// tool_result deles. Poucos trechos = poucas varreduras por linha (a porta tem 20 s para ler principal e ajudantes).
const TRECHOS = ['"Skill"', '"mcp__balcao__']
function lerLinhas(arq) {
  const filtro = filtroDeLinhas(TRECHOS)
  let fonte
  try { fonte = linhasDoArquivo(arq, { flags: fs.constants.O_NONBLOCK || 0, exigeArquivo: true, quer: filtro.quer }) }
  catch (e) { if (e.code === 'ENAOARQUIVO') bloqueia('transcript não é arquivo comum: ' + arq); throw e }
  const linhas = []
  for (const bruta of fonte) {
    if (!bruta.trim()) continue
    let o
    try { o = JSON.parse(bruta) } catch { continue } // linha parcial (gravação em andamento)
    if (o && typeof o === 'object' && o.message && Array.isArray(o.message.content)) { linhas.push(o); filtro.anota(o) }
  }
  return linhas
}

const semErro = b => b.is_error !== true && !(typeof b.content === 'string' ? b.content.includes('<tool_use_error>')
  : Array.isArray(b.content) && b.content.some(x => x && typeof x.text === 'string' && x.text.includes('<tool_use_error>')))
const quando = o => {
  const t = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
  if (!Number.isFinite(t)) bloqueia('linha sem timestamp válido no transcript')
  return t
}

// instantes dos tool_result sem erro de tool_use que casam com "casa(b)", nas linhas de "dono"
function resultados(linhas, dono, casa) {
  const ids = new Set()
  const ts = []
  for (const o of linhas) {
    if (!dono(o)) continue
    for (const b of o.message.content) {
      if (!b || typeof b !== 'object') continue
      if (o.type === 'assistant' && b.type === 'tool_use' && typeof b.id === 'string' && casa(b)) ids.add(b.id)
      if (o.type === 'user' && b.type === 'tool_result' && ids.has(b.tool_use_id) && semErro(b)) ts.push(quando(o))
    }
  }
  return ts
}

function principal() {
  let ent
  try { ent = JSON.parse(fs.readFileSync(0, 'utf8')) } catch { bloqueia('entrada ilegível') }
  if (!ent || typeof ent !== 'object' || Array.isArray(ent) || typeof ent.hook_event_name !== 'string') bloqueia('entrada inválida')
  if (ent.hook_event_name !== 'Stop') return
  const tp = ent.transcript_path
  if (typeof ent.session_id !== 'string' || !/^[A-Za-z0-9-]+$/.test(ent.session_id)) bloqueia('session_id inválido')
  if (typeof tp !== 'string' || !path.isAbsolute(tp) || path.normalize(tp) !== tp || path.basename(tp) !== ent.session_id + '.jsonl') bloqueia('transcript_path inválido')

  const doPrincipal = o => o.isSidechain === false && o.agentId === undefined
  const daSessao = () => true
  const ePrincipal = lerLinhas(tp)
  const trabalho = resultados(ePrincipal, doPrincipal, b => TRABALHO.has(b.name))
  const sub = path.join(path.dirname(tp), ent.session_id, 'subagents')
  let nomes = []
  try { nomes = fs.readdirSync(sub) } catch (e) { if (e.code !== 'ENOENT') bloqueia('pasta dos ajudantes ilegível') }
  for (const n of nomes) {
    if (!/^agent-[A-Za-z0-9_-]+\.jsonl$/.test(n)) continue
    trabalho.push(...resultados(lerLinhas(path.join(sub, n)), daSessao, b => TRABALHO.has(b.name)))
  }
  // SKILL AJUDANTE (d) (19/12): ajudantes de workflow gravam em subagents/workflows/<wf>/agent-<id>.jsonl.
  let wfs = []
  try { wfs = fs.readdirSync(path.join(sub, 'workflows')) } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') bloqueia('pasta dos workflows ilegível') }
  for (const w of wfs) {
    let ns = []
    try { ns = fs.readdirSync(path.join(sub, 'workflows', w)) } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') bloqueia('pasta de workflow ilegível') }
    for (const n of ns) {
      if (!/^agent-[A-Za-z0-9_-]+\.jsonl$/.test(n)) continue
      trabalho.push(...resultados(lerLinhas(path.join(sub, 'workflows', w, n)), daSessao, b => TRABALHO.has(b.name)))
    }
  }
  if (!trabalho.length) return
  const ultimo = Math.max(...trabalho)
  const bases = basesDeSkill(ePrincipal.filter(doPrincipal))
  const verif = resultados(ePrincipal, doPrincipal, b => b.name === 'Skill' && b.input && aceitaSkill(b.input.skill, SKILL, { raiz: RAIZ, bases: bases.get(b.id) }))
  if (!verif.some(t => t > ultimo)) bloqueia('a sessão gravou trabalho pelo balcão (registrar_green/registrar_cobertura/juntar) e a verificação não veio depois do último', true)
}

try {
  principal()
  process.exit(0)
} catch (e) {
  sai(e instanceof Bloqueio ? e.message : 'erro na conferência (falha fechado): ' + (e && e.message), e instanceof Bloqueio && e.pedeSkill)
}
