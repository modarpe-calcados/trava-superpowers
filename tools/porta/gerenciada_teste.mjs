// gerenciada_teste.mjs - (só teste) monta numa pasta temporária uma "raiz gerenciada" como /etc/claude-code:
//   <raiz>, <raiz>/.claude, <raiz>/.claude/skills, <raiz>/.claude/skills/<x>   diretórios root:root 0755
//   <raiz>/.claude/skills/<x>/SKILL.md      root:root 0644
//   <raiz>/superpowers-skills.sha256        root:root 0644, gerado pelo sha256sum de verdade, de dentro de
//                                           <raiz>/.claude/skills (linhas "<sha256>  <x>/SKILL.md")
// Grava como root com sudo install (como o porta_versao.test.mjs), então vale rodando como root ou não.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { tmpd } from './tmp_teste.mjs'

export const ARQ_HASHES = 'superpowers-skills.sha256'
export const sudo = (...a) => execFileSync('sudo', ['-n', ...a])
export const skillMd = (raiz, x) => path.join(raiz, '.claude', 'skills', x, 'SKILL.md')
export const arqHashes = raiz => path.join(raiz, ARQ_HASHES)

export const baseGerenciada = (raiz, x) => path.join(raiz, '.claude', 'skills', x)

// a mensagem que o Claude Code grava logo depois de carregar a skill, no formato do trace real
// (entregas/2026-09-18-b1-w1-global-session-binding-1/evidencias/trace_sessao_4c6f67a3_verbatim.jsonl):
// type "user", isMeta, sourceToolUseID = id do tool_use da Skill, texto "Base directory for this skill: <dir>\n\n..."
export const baseSkill = (id, dir, extra = {}) => ({ type: 'user', isMeta: true, sourceToolUseID: id, uuid: 'b' + id, ...extra,
  message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: ' + dir + '\n\n# skill\n' }] } })

// grava <conteudo> em <f> como root:root <modo> (troca atômica pelo install)
export function gravaRoot(f, conteudo, modo = '0644') {
  const t = f + '.t'
  fs.writeFileSync(t, conteudo)
  sudo('install', '-o', 'root', '-g', 'root', '-m', modo, t, f)
  fs.rmSync(t, { force: true })
}

// raiz com as skills <nomes> e o arquivo de hashes delas (o que o instalador da SP grava)
export function raizGerenciada(nomes, prefixo = 'gerenciada-') {
  const raiz = tmpd(prefixo)
  const skills = path.join(raiz, '.claude', 'skills')
  sudo('install', '-d', '-o', 'root', '-g', 'root', '-m', '0755', raiz, path.join(raiz, '.claude'), skills)
  for (const x of nomes) {
    sudo('install', '-d', '-o', 'root', '-g', 'root', '-m', '0755', path.join(skills, x))
    gravaRoot(skillMd(raiz, x), '---\nname: ' + x + '\n---\n# ' + x + ' (gerenciada)\n')
  }
  const linhas = nomes.length ? execFileSync('sha256sum', nomes.map(x => x + '/SKILL.md'), { cwd: skills, encoding: 'utf8' }) : ''
  gravaRoot(arqHashes(raiz), linhas)
  return raiz
}
