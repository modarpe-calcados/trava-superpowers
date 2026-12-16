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
