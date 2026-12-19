// porta_skill_aceita.test.mjs - aceitaSkill(nomeUsado, nomeCanonico, { raiz }): o nome prefixado de sempre e o
// nome CURTO da skill gerenciada (Enterprise, em <raiz>/.claude/skills), este só com SKILL.md e arquivo de hashes
// de root, sem escrita de grupo/outros, e o sha256 batendo.
// Uso: node --test tools/porta/porta_skill_aceita.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpd } from './tmp_teste.mjs'
import { fileURLToPath } from 'node:url'
import { raizGerenciada, gravaRoot, skillMd, arqHashes, sudo, baseGerenciada, baseSkill } from './gerenciada_teste.mjs'
import { aceitaSkill, basesDeSkill, raizDoArgv, RAIZ_GERENCIADA } from './porta_skill_aceita.mjs'

const X = 'test-driven-development'
const CANON = 'superpowers:' + X
// nos testes de disco abaixo, o Claude Code anunciou para o tool_use o diretório base da gerenciada (o caso bom)
const aceita = (nome, raiz) => aceitaSkill(nome, CANON, { raiz, bases: typeof raiz === 'string' ? [baseGerenciada(raiz, X)] : undefined })

test('a raiz gerenciada de produção é /etc/claude-code', () => {
  assert.equal(RAIZ_GERENCIADA, '/etc/claude-code')
})

test('prefixado igual ao canônico aceita, como hoje (nem olha a raiz)', () => {
  assert.equal(aceita(CANON, '/nao/existe'), true)
  assert.equal(aceitaSkill(CANON, CANON), true)
})

test('curto com skill gerenciada e hash certos aceita', () => {
  assert.equal(aceita(X, raizGerenciada([X, 'brainstorming'])), true)
})

test('curto sem o arquivo de hashes recusa', () => {
  const r = raizGerenciada([X]); assert.equal(aceita(X, r), true) // controle
  sudo('rm', '-f', arqHashes(r))
  assert.equal(aceita(X, r), false)
})

test('curto sem a linha da skill no arquivo de hashes recusa', () => {
  const r = raizGerenciada([X, 'brainstorming']); assert.equal(aceita(X, r), true) // controle
  const h = fs.readFileSync(arqHashes(r), 'utf8')
  gravaRoot(arqHashes(r), h.split('\n').filter(l => !l.includes(X)).join('\n') + '\n')
  assert.equal(aceita(X, r), false)
})

test('curto com hash diferente recusa', () => {
  const r = raizGerenciada([X]); assert.equal(aceita(X, r), true) // controle
  gravaRoot(skillMd(r, X), 'trocado depois do hash\n')
  assert.equal(aceita(X, r), false)
})

test('SKILL.md gravável por outros ou por grupo recusa', () => {
  const r = raizGerenciada([X])
  sudo('chmod', '0646', skillMd(r, X)); assert.equal(aceita(X, r), false)
  sudo('chmod', '0664', skillMd(r, X)); assert.equal(aceita(X, r), false)
  sudo('chmod', '0644', skillMd(r, X)); assert.equal(aceita(X, r), true) // controle: só o modo mudou
})

test('SKILL.md de dono não root recusa', () => {
  const r = raizGerenciada([X]); assert.equal(aceita(X, r), true) // controle
  sudo('chown', '65534:65534', skillMd(r, X))
  assert.equal(aceita(X, r), false)
})

test('arquivo de hashes gravável por outros ou de dono não root recusa', () => {
  const r = raizGerenciada([X]); assert.equal(aceita(X, r), true) // controle
  sudo('chmod', '0646', arqHashes(r)); assert.equal(aceita(X, r), false)
  const r2 = raizGerenciada([X]); assert.equal(aceita(X, r2), true) // controle
  sudo('chown', '65534:65534', arqHashes(r2)); assert.equal(aceita(X, r2), false)
})

test('SKILL.md que é link simbólico (mesmo para arquivo de root com o hash certo) recusa', () => {
  const r = raizGerenciada([X]); const alvo = raizGerenciada([X]); assert.equal(aceita(X, alvo), true) // controle: o alvo vale
  sudo('rm', '-f', skillMd(r, X)); fs.symlinkSync(skillMd(alvo, X), skillMd(r, X))
  assert.equal(aceita(X, r), false)
})

test('skill pessoal falsa (~/.claude/skills/x) com nome curto recusa', () => {
  // o "usuário" monta no HOME dele a mesma estrutura, com o hash certo, mas não consegue gravar como root
  const home = raizGerenciada([X], 'home-falso-')
  assert.equal(aceita(X, home), true) // controle: com hash certo, só o dono vai mudar
  sudo('chown', '-R', '65534:65534', home)
  assert.equal(aceita(X, home), false)
  // e sem skill gerenciada nenhuma na raiz de verdade, a pessoal não vale
  assert.equal(aceita(X, tmpd('gerenciada-vazia-')), false)
})

test('nome de outra skill recusa (curto, prefixado ou torto)', () => {
  const r = raizGerenciada([X, 'brainstorming']); assert.equal(aceita(X, r), true) // controle
  for (const n of ['brainstorming', 'superpowers:brainstorming', 'outro:' + X, X + ' ', ' ' + X, 'Test-Driven-Development',
    '../' + X, X + '/..', 'superpowers:' + X + '\n', '', null, undefined, 7, { skill: X }])
    assert.equal(aceita(n, r), false, JSON.stringify(n))
})

test('raiz relativa ou nula: o curto recusa, o prefixado segue valendo', () => {
  assert.equal(aceita(X, 'etc/claude-code'), false)
  assert.equal(aceita(X, null), false)
  assert.equal(aceita(CANON, null), true)
})

test('raizDoArgv: sem argv é /etc/claude-code; --raiz-gerenciada <abs> injeta; o resto vira null', () => {
  assert.equal(raizDoArgv([]), '/etc/claude-code')
  assert.equal(raizDoArgv(['--raiz-gerenciada', '/tmp/x']), '/tmp/x')
  assert.equal(raizDoArgv(['--raiz-gerenciada', 'tmp/x']), null)
  assert.equal(raizDoArgv(['--raiz-gerenciada']), null)
  assert.equal(raizDoArgv(['--outra', '/tmp/x']), null)
})

// Diretório base: para o curto, a mensagem do Claude Code com sourceToolUseID = id do tool_use da Skill tem de
// dizer "Base directory for this skill: <raiz>/.claude/skills/<x>" (exato, até o fim da linha). Prova que foi a
// gerenciada que carregou NESTA chamada, e não uma pessoal/de projeto de mesmo nome.
const comBases = (r, bases) => aceitaSkill(X, CANON, { raiz: r, bases })

test('curto + base gerenciada + hash certo aceita', () => {
  const r = raizGerenciada([X])
  assert.equal(comBases(r, [baseGerenciada(r, X)]), true)
})

test('curto sem mensagem de base recusa (mesmo com a gerenciada íntegra)', () => {
  const r = raizGerenciada([X]); assert.equal(comBases(r, [baseGerenciada(r, X)]), true) // controle
  for (const b of [undefined, null, [], '', baseGerenciada(r, X), [null], [7]]) assert.equal(comBases(r, b), false, JSON.stringify(b))
})

test('curto + base pessoal (~/.claude/skills/x) recusa (mesmo com a gerenciada íntegra)', () => {
  const r = raizGerenciada([X]); assert.equal(comBases(r, [baseGerenciada(r, X)]), true) // controle
  assert.equal(comBases(r, ['/root/.claude/skills/' + X]), false)
  assert.equal(comBases(r, ['/home/u/.claude/skills/' + X]), false)
  // a pessoal anunciada junto com a gerenciada também não vale: toda base anunciada tem de ser a gerenciada
  assert.equal(comBases(r, [baseGerenciada(r, X), '/root/.claude/skills/' + X]), false)
})

test('curto + base de projeto (<proj>/.claude/skills/x) recusa', () => {
  const r = raizGerenciada([X]); assert.equal(comBases(r, [baseGerenciada(r, X)]), true) // controle
  assert.equal(comBases(r, ['/srv/projeto/.claude/skills/' + X]), false)
})

test('base com prefixo solto ou caminho torto recusa (comparação exata)', () => {
  const r = raizGerenciada([X]); const g = baseGerenciada(r, X)
  for (const b of [g + '-falso', g + '/', g + '/sub', g + '\r', ' ' + g, r + '/.claude/skills/./' + X,
    r + '/.claude/skills/outra/../' + X, r + '//.claude/skills/' + X, path.dirname(g)])
    assert.equal(comBases(r, [b]), false, JSON.stringify(b))
})

test('prefixado não depende da base (nem da raiz)', () => {
  assert.equal(aceitaSkill(CANON, CANON, { raiz: null, bases: ['/root/.claude/skills/' + X] }), true)
  assert.equal(aceitaSkill(CANON, CANON, { raiz: null }), true)
})

test('basesDeSkill: lê do trace real o diretório base por sourceToolUseID (lá eram skills pessoais: o curto recusa)', () => {
  const AQUI = path.dirname(fileURLToPath(import.meta.url))
  const trace = path.join(AQUI, '..', '..', 'entregas', '2026-09-18-b1-w1-global-session-binding-1', 'evidencias', 'trace_sessao_4c6f67a3_verbatim.jsonl')
  const objs = fs.readFileSync(trace, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l))
  const m = basesDeSkill(objs)
  assert.deepEqual(m.get('toolu_01Q5GdjnsQs3cPjFQEJz6fpg'), ['C:\\Users\\ewert\\.claude\\skills\\test-driven-development'])
  assert.deepEqual(m.get('toolu_01VzVPfkyq84kJKDG2Hxkuun'), ['C:\\Users\\ewert\\.claude\\skills\\verification-before-completion'])
  assert.equal(m.has('toolu_01KTy488TcPLxVNNb4tUVMNN'), false) // code-review: sem mensagem de base no trace
  const r = raizGerenciada([X])
  assert.equal(comBases(r, m.get('toolu_01Q5GdjnsQs3cPjFQEJz6fpg')), false)
})

test('basesDeSkill: só mensagem user com sourceToolUseID e texto que COMEÇA pela frase; o caminho vai até o fim da linha', () => {
  const ok = baseSkill('t1', '/a/b')
  const semFim = { ...ok, message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /a/c' }] } }
  const meio = { ...baseSkill('t2', '/a/x'), message: { role: 'user', content: [{ type: 'text', text: 'oi\nBase directory for this skill: /a/x\n' }] } }
  const assist = { ...baseSkill('t3', '/a/y'), type: 'assistant' }
  const semId = baseSkill(undefined, '/a/z')
  const texto = { ...baseSkill('t5', '/a/w'), message: { role: 'user', content: 'Base directory for this skill: /a/w\n' } }
  const m = basesDeSkill([ok, { ...semFim, sourceToolUseID: 't1' }, meio, assist, semId, texto, null, 7, {}])
  assert.deepEqual(m.get('t1'), ['/a/b', '/a/c'])
  assert.equal(m.has('t2'), false)
  assert.equal(m.has('t3'), false)
  assert.equal(m.has('t5'), false) // formato real: content é lista de blocos text
  assert.equal(m.size, 1)
})

// MENOR 1: os diretórios do caminho (a raiz, .claude, skills e <x>) também têm de ser de root, sem escrita de
// grupo/outros e sem link simbólico; senão quem escreve num deles troca o SKILL.md/hashes por baixo da conferência.
const dirsDaCadeia = r => [r, path.join(r, '.claude'), path.join(r, '.claude', 'skills'), baseGerenciada(r, X)]

test('diretório da cadeia gravável por grupo ou por outros recusa (cada um: raiz, .claude, skills, <x>)', () => {
  for (const i of [0, 1, 2, 3]) for (const modo of ['0775', '0757']) {
    const r = raizGerenciada([X]); assert.equal(aceita(X, r), true) // controle
    sudo('chmod', modo, dirsDaCadeia(r)[i])
    assert.equal(aceita(X, r), false, dirsDaCadeia(r)[i] + ' ' + modo)
  }
})

test('diretório da cadeia de dono não root recusa (cada um: raiz, .claude, skills, <x>)', () => {
  for (const i of [0, 1, 2, 3]) {
    const r = raizGerenciada([X]); assert.equal(aceita(X, r), true) // controle
    sudo('chown', '65534:0', dirsDaCadeia(r)[i])
    assert.equal(aceita(X, r), false, dirsDaCadeia(r)[i])
  }
})

test('diretório da cadeia que é link simbólico (mesmo para diretório certo de root) recusa', () => {
  for (const i of [1, 2, 3]) {
    const r = raizGerenciada([X]); const alvo = raizGerenciada([X]); assert.equal(aceita(X, r), true) // controle
    const d = dirsDaCadeia(r)[i]
    sudo('rm', '-rf', d); sudo('ln', '-s', dirsDaCadeia(alvo)[i], d)
    assert.equal(fs.lstatSync(d).isSymbolicLink(), true)
    assert.equal(aceita(X, r), false, d)
  }
  // a própria raiz como link para uma raiz certa
  const alvo = raizGerenciada([X]); const r = path.join(tmpd('raiz-link-'), 'raiz')
  fs.symlinkSync(alvo, r)
  assert.equal(aceita(X, alvo), true) // controle
  assert.equal(aceitaSkill(X, CANON, { raiz: r, bases: [baseGerenciada(r, X)] }), false)
})

// TRANSCRIPT GRANDE (19/12): as portas leem o transcript em blocos (sem teto de tamanho). linhasDoArquivo(arq, op)
// devolve as linhas em ordem, até o tamanho visto na abertura; a linha que atravessa a borda de um bloco chega
// inteira (caractere de vários bytes partido ao meio inclusive); o fim sem "\n" chega como está (quem chama ignora a
// linha parcial no JSON.parse); "desde" além do fim (arquivo que encolheu) não devolve nada. filtroDeLinhas: só as
// linhas com um dos trechos, a frase de base da Skill ou o tool_result de um tool_use já anotado.
import { linhasDoArquivo, filtroDeLinhas } from './porta_skill_aceita.mjs'

test('linhasDoArquivo: linha de 3 MB com € partido nas bordas dos blocos chega inteira, e o fim sem \\n também', () => {
  const d = tmpd('linhas-grande-')
  try {
    const arq = path.join(d, 't.jsonl')
    const longa = JSON.stringify({ t: 'ação ' + '€'.repeat(1024 * 1024) })
    fs.writeFileSync(arq, 'x' + '\n' + longa + '\n' + 'fim-sem-quebra')
    const linhas = [...linhasDoArquivo(arq)]
    assert.equal(linhas.length, 3)
    assert.equal(linhas[0], 'x')
    assert.ok(linhas[1] === longa, 'a linha longa voltou diferente (tamanho ' + linhas[1].length + ' vs ' + longa.length + ')')
    assert.equal(linhas[2], 'fim-sem-quebra')
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('linhasDoArquivo: "desde" pula os bytes já vistos; além do fim (arquivo que encolheu) não devolve nada', () => {
  const d = tmpd('linhas-desde-')
  try {
    const arq = path.join(d, 't.jsonl')
    fs.writeFileSync(arq, 'a\nb\n')
    assert.deepEqual([...linhasDoArquivo(arq, { desde: 2 })], ['b'])
    assert.deepEqual([...linhasDoArquivo(arq, { desde: 99 })], [])
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('linhasDoArquivo: exigeArquivo recusa o que não é arquivo comum (código ENAOARQUIVO)', () => {
  const d = tmpd('linhas-dir-')
  try {
    assert.throws(() => linhasDoArquivo(d, { exigeArquivo: true }), e => e.code === 'ENAOARQUIVO')
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('filtroDeLinhas: passa trecho, frase de base e o resultado de tool_use anotado; o resto fica fora', () => {
  const f = filtroDeLinhas(['"Skill"'])
  const uso = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Skill', input: {} }] } }
  const B = o => Buffer.from(JSON.stringify(o))
  assert.equal(f.quer(B(uso)), true)
  const resultado = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] } }
  assert.equal(f.quer(B(resultado)), false, 'antes de anotar o tool_use, o resultado não passa')
  f.anota(uso)
  assert.equal(f.quer(B(resultado)), true)
  assert.equal(f.quer(B({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'ok' }] } })), false)
  assert.equal(f.quer(B({ type: 'user', message: { content: [{ type: 'text', text: 'Base directory for this skill: /x' }] } })), true)
  assert.equal(f.quer(B({ type: 'assistant', message: { content: [{ type: 'text', text: 'falei "Skill" no texto' }] } })), false)
})
