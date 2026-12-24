// porta_skill_aceita.mjs - aceitaSkill(nomeUsado, nomeCanonico, { raiz, bases }): o nome que a Skill recebeu no
// transcript vale pela Skill canônica "superpowers:<x>" das portas (porta, porta_agent, porta_stop)?
//  - "superpowers:<x>" igual ao canônico: aceita (como sempre; não olha raiz nem bases).
//  - "<x>" (curto): é como a skill aparece quando o Superpowers vem como skill GERENCIADA (Enterprise, no
//    diretório do managed settings; prioridade "Enterprise over personal, and personal over project"), por
//    exemplo na sessão do Claude Desktop por SSH. Aceita SÓ se:
//     (a) o Claude Code anunciou, para ESTE tool_use da Skill, o diretório base da gerenciada: "bases" são os
//         caminhos das mensagens "Base directory for this skill: <dir>" com sourceToolUseID = id do tool_use
//         (basesDeSkill); tem de haver ao menos uma e todas iguais a <raiz>/.claude/skills/<x>, comparação
//         exata. Prova que foi a gerenciada que carregou, e não uma pessoal/de projeto de mesmo nome;
//     (b) <raiz>/.claude/skills/<x>/SKILL.md e <raiz>/superpowers-skills.sha256 forem arquivos comuns (sem link
//         simbólico no último componente), de dono root, sem escrita para grupo/outros, e o sha256 do SKILL.md
//         bater com a linha "<sha256>  <x>/SKILL.md" (formato do sha256sum, rodado de dentro de
//         <raiz>/.claude/skills);
//     (c) a raiz, <raiz>/.claude, <raiz>/.claude/skills e <raiz>/.claude/skills/<x> forem diretórios de verdade
//         (lstat: sem link simbólico), de root, sem escrita para grupo/outros.
//    O que isso garante: CONTEÚDO GERENCIADO ATUAL E ÍNTEGRO. (b) e (c) olham o disco quando a porta roda, não
//    quando a Skill foi invocada; quem não é root não consegue trocar esses arquivos no meio, então para o
//    operador sem root dá no mesmo. Não é prova do byte exato que o Claude Code leu na hora da invocação.
//  - Qualquer outra coisa: recusa.
// raiz: /etc/claude-code; em teste, injetada por argv (--raiz-gerenciada <abs>, ver raizDoArgv). Argv e não env
// de propósito: o comando do hook gerenciado fixa o argv, e o "env" de um settings.json pessoal chega ao hook.
// Falha fechado: qualquer erro de leitura/stat recusa o curto; o prefixado não depende da raiz.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const RAIZ_GERENCIADA = '/etc/claude-code'
const PREFIXO = 'superpowers:'
const NOME = /^[a-z0-9][a-z0-9-]{0,99}$/
const ARQ_HASHES = 'superpowers-skills.sha256'
const MAX = 1024 * 1024

// conteúdo de <arq> se for arquivo comum de root sem escrita de grupo/outros; null se não (ou se der erro)
function lerDeRoot(arq) {
  let fd
  try {
    fd = fs.openSync(arq, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const st = fs.fstatSync(fd)
    if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022) !== 0 || st.size > MAX) return null
    return fs.readFileSync(fd)
  } catch { return null } finally { if (fd !== undefined) try { fs.closeSync(fd) } catch {} }
}

// <dir> é diretório de verdade (lstat: link simbólico não vale), de root, sem escrita de grupo/outros?
function dirDeRoot(dir) {
  try {
    const st = fs.lstatSync(dir)
    return st.isDirectory() && st.uid === 0 && (st.mode & 0o022) === 0
  } catch { return false }
}

function gerenciadaConfere(x, raiz) {
  // a raiz e cada diretório até <x>: senão quem escreve num deles troca SKILL.md/hashes por baixo da conferência
  const cadeia = [raiz, path.join(raiz, '.claude'), path.join(raiz, '.claude', 'skills'), path.join(raiz, '.claude', 'skills', x)]
  if (!cadeia.every(dirDeRoot)) return false
  const md = lerDeRoot(path.join(raiz, '.claude', 'skills', x, 'SKILL.md'))
  const lista = md && lerDeRoot(path.join(raiz, ARQ_HASHES))
  if (!lista) return false
  const alvo = x + '/SKILL.md'
  const linha = lista.toString('utf8').split('\n').map(l => /^([0-9a-f]{64}) {2}(.+)$/.exec(l)).find(m => m && m[2] === alvo)
  return !!linha && linha[1] === crypto.createHash('sha256').update(md).digest('hex')
}

export function aceitaSkill(nomeUsado, nomeCanonico, opts = {}) {
  if (typeof nomeUsado !== 'string' || typeof nomeCanonico !== 'string' || !nomeCanonico.startsWith(PREFIXO)) return false
  if (nomeUsado === nomeCanonico) return true
  const x = nomeCanonico.slice(PREFIXO.length)
  if (nomeUsado !== x || !NOME.test(x)) return false
  const raiz = opts.raiz === undefined ? RAIZ_GERENCIADA : opts.raiz
  if (typeof raiz !== 'string' || !path.isAbsolute(raiz)) return false
  const base = path.join(raiz, '.claude', 'skills', x)
  if (!Array.isArray(opts.bases) || !opts.bases.length || !opts.bases.every(b => b === base)) return false
  return gerenciadaConfere(x, raiz)
}

const FRASE_BASE = 'Base directory for this skill: '

// Map sourceToolUseID -> [diretórios base anunciados], das mensagens que o Claude Code grava ao carregar uma
// skill (formato do trace real: type "user", sourceToolUseID, content = lista de blocos text, e o bloco começa
// por "Base directory for this skill: <dir>\n\n..."). O <dir> vai até o fim da linha. <objs>: linhas já lidas
// do transcript, só as de quem chama (a porta filtra).
export function basesDeSkill(objs) {
  const m = new Map()
  for (const o of objs) {
    if (!o || typeof o !== 'object' || o.type !== 'user' || typeof o.sourceToolUseID !== 'string') continue
    const c = o.message && o.message.content
    if (!Array.isArray(c)) continue
    for (const b of c) {
      if (!b || b.type !== 'text' || typeof b.text !== 'string' || !b.text.startsWith(FRASE_BASE)) continue
      const dir = b.text.slice(FRASE_BASE.length).split('\n')[0]
      if (!m.has(o.sourceToolUseID)) m.set(o.sourceToolUseID, [])
      m.get(o.sourceToolUseID).push(dir)
    }
  }
  return m
}

// argv do hook (process.argv.slice(2)): vazio = produção (/etc/claude-code); "--raiz-gerenciada <abs>" = teste;
// qualquer outra coisa = null (o curto não vale; o prefixado segue valendo)
export function raizDoArgv(args) {
  if (!args.length) return RAIZ_GERENCIADA
  if (args.length === 2 && args[0] === '--raiz-gerenciada' && path.isAbsolute(args[1])) return args[1]
  return null
}

// TRANSCRIPT GRANDE (19/12): leitura do transcript em blocos, sem teto de tamanho (sessão de dias passa de 64 MB;
// acima de ~512 MB o readFileSync em texto nem cabe numa string). linhasDoArquivo(arq, op) abre já (erro de abertura
// sobe na hora) e devolve um iterável das linhas, em ordem, até o tamanho visto na abertura (o que for gravado depois
// fica para a próxima chamada). A linha que atravessa a borda de um bloco é juntada em bytes antes de virar texto
// (caractere de vários bytes partido ao meio chega inteiro). O fim sem "\n" sai como está: quem chama faz o
// JSON.parse, e a linha parcial (gravação em andamento) continua ignorada lá. op.desde: começa nesse byte (além do
// fim, arquivo que encolheu: nada). op.quer(buffer): só as linhas que ele aceita viram texto (o buffer é emprestado:
// não guardar). op.flags: somados ao O_RDONLY. op.exigeArquivo: o que não é arquivo comum dá erro ENAOARQUIVO.
const BLOCO = 1024 * 1024
export function linhasDoArquivo(arq, op = {}) {
  const fd = fs.openSync(arq, fs.constants.O_RDONLY | (op.flags || 0))
  let fim
  try {
    const st = fs.fstatSync(fd)
    if (op.exigeArquivo && !st.isFile()) throw Object.assign(new Error('não é arquivo comum: ' + arq), { code: 'ENAOARQUIVO' })
    fim = st.size
  } catch (e) { fs.closeSync(fd); throw e }
  const desde = Number.isSafeInteger(op.desde) && op.desde > 0 ? Math.min(op.desde, fim) : 0
  return gerarLinhas(fd, desde, fim, op.quer || null)
}
function* gerarLinhas(fd, pos, fim, quer) {
  const buf = Buffer.allocUnsafe(BLOCO)
  let resto = []
  try {
    while (pos < fim) {
      const n = fs.readSync(fd, buf, 0, Math.min(BLOCO, fim - pos), pos)
      if (n <= 0) break
      pos += n
      const b = buf.subarray(0, n)
      let ini = 0, f
      while ((f = b.indexOf(10, ini)) !== -1) {
        const linha = resto.length ? Buffer.concat([...resto, b.subarray(ini, f)]) : b.subarray(ini, f)
        resto = []
        ini = f + 1
        if (!quer || quer(linha)) yield linha.toString('utf8')
      }
      if (ini < n) resto.push(Buffer.from(b.subarray(ini)))
    }
    if (resto.length) { const linha = Buffer.concat(resto); if (!quer || quer(linha)) yield linha.toString('utf8') }
  } finally { fs.closeSync(fd) }
}

// Filtro em bytes para as portas: deixa passar só a linha que pode contar — a que tem um dos <trechos> (ex. '"Skill"',
// o nome de uma ferramenta entre aspas, o tool_use_id do próprio chamado), a frase de base da Skill (basesDeSkill) ou
// o tool_result de um tool_use já anotado (anota(o) guarda o id de todo tool_use das linhas que passaram; o
// tool_result vem depois do tool_use no arquivo). O Claude Code grava o JSONL com JSON.stringify (nomes e ids sem
// escape); id com "\" no meio passa (sobra, nunca falta). As linhas que passam são julgadas pela regra de sempre.
const CHAVE_RESULTADO = Buffer.from('"tool_use_id":"')
export function filtroDeLinhas(trechos) {
  const pads = [...trechos, FRASE_BASE].filter(t => typeof t === 'string' && t).map(t => Buffer.from(t))
  const ids = new Set()
  return {
    quer(l) {
      for (const p of pads) if (l.indexOf(p) !== -1) return true
      if (!ids.size) return false
      let i = 0
      while ((i = l.indexOf(CHAVE_RESULTADO, i)) !== -1) {
        i += CHAVE_RESULTADO.length
        const f = l.indexOf(34, i)
        if (f === -1) return true
        const id = l.toString('utf8', i, f)
        if (id.includes('\\') || ids.has(id)) return true
        i = f
      }
      return false
    },
    anota(o) {
      const c = o && o.message && o.message.content
      if (!Array.isArray(c)) return
      for (const b of c) if (b && typeof b === 'object' && b.type === 'tool_use' && typeof b.id === 'string') ids.add(b.id)
    },
  }
}

// LEITORES DO TRANSCRIPT (v10 B): usados pela porta do Stop e pelo stopLimpo (entrega). Recusa = erro com code:
// ENAOARQUIVO (não é arquivo comum) ou ESEMHORA (linha que conta sem timestamp válido).
// Só arquivo comum (FIFO, /dev/zero bloqueiam na hora), de qualquer tamanho, em streaming até o tamanho da abertura.
// Guarda só as linhas que o filtro deixa passar: ferramenta do balcão (cobre o TRABALHO do Stop), Skill, a frase de base e os
// tool_result deles. Poucos trechos = poucas varreduras por linha (a porta tem 20 s para ler principal e ajudantes).
const TRECHOS = ['"Skill"', '"mcp__balcao__']
export function lerLinhas(arq) {
  const filtro = filtroDeLinhas(TRECHOS)
  let fonte
  try { fonte = linhasDoArquivo(arq, { flags: fs.constants.O_NONBLOCK || 0, exigeArquivo: true, quer: filtro.quer }) }
  catch (e) { if (e.code === 'ENAOARQUIVO') e.message = 'transcript ' + e.message; throw e }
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
  if (!Number.isFinite(t)) throw Object.assign(new Error('linha sem timestamp válido no transcript'), { code: 'ESEMHORA' })
  return t
}

// instantes dos tool_result sem erro de tool_use que casam com "casa(b)", nas linhas de "dono"
export function resultados(linhas, dono, casa) {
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

// linhas do principal (as de ajudante têm isSidechain true ou agentId)
export const doPrincipal = o => o.isSidechain === false && o.agentId === undefined

// v10 B: a sessão deste transcript invocou verification-before-completion, com sucesso e no principal, DEPOIS de aposMs
// (horário do último trabalho dela no intervalo)? bases: Map tool_use_id -> [diretórios] (sem ele, lidas do próprio
// transcript); raiz: a gerenciada (sem ela, a de produção). Mesma regra do Stop: mesmo instante não vale.
const VERIFICACAO = PREFIXO + 'verification-before-completion'
export function stopLimpo({ transcript, aposMs, bases, raiz }) {
  if (!Number.isFinite(aposMs)) return { ok: false, motivo: 'ambiguo' }
  if (typeof transcript !== 'string' || !path.isAbsolute(transcript)) return { ok: false, motivo: 'sem_transcript' }
  let linhas
  try { linhas = lerLinhas(transcript) } catch { return { ok: false, motivo: 'sem_transcript' } }
  const daSkill = bases || basesDeSkill(linhas.filter(doPrincipal))
  let verif
  try { verif = resultados(linhas, doPrincipal, b => b.name === 'Skill' && b.input && aceitaSkill(b.input.skill, VERIFICACAO, { raiz, bases: daSkill.get(b.id) })) }
  catch (e) { if (e.code === 'ESEMHORA') return { ok: false, motivo: 'ambiguo' }; throw e }
  const em = Math.max(...verif)
  return em > aposMs ? { ok: true, em } : { ok: false, motivo: 'sem_verificacao' }
}
