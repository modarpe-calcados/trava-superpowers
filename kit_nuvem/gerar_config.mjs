// gerar_config.mjs — config de projeto (esquema 1, molde de kit_nuvem/projetos/*.json) gerada a partir do próprio
// repositório, para o projeto anexado que não tem config no kit (projeto novo já nasce com a trava, 20/12).
// uso: node gerar_config.mjs <clone> <dono/nome> <alvo>
// saída: o JSON (com "repo", como as configs do kit; o instalar_nuvem.sh tira o repo e acerta raiz/claude/node) no
// stdout; um aviso por linha ("AVISO: ...") no stderr. rc 0; rc 2 = uso errado ou clone ilegível.
// Roda como root no clone do agente: só lstat/readdir/leitura de package.json, NUNCA segue link simbólico e não
// executa nada do projeto (o alvo vem do instalador, que já conferiu o .git antes de rodar git ali).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// A MESMA lista branca do tools/balcao.js (OPCOES_TESTE, A3.5): o balcão só roda [node, ...estas opções, arquivo].
// O t14 confere que as duas listas são iguais; mude as duas juntas.
export const OPCOES_TESTE = [
  /^--(no-warnings|no-deprecation|throw-deprecation|trace-deprecation|trace-warnings|trace-uncaught|pending-deprecation|enable-source-maps|expose-gc|zero-fill-buffers)$/,
  /^--(stack-trace-limit|stack-size|max-old-space-size)=[0-9]{1,6}$/,
  /^--unhandled-rejections=(strict|warn|none|throw|warn-with-error-code)$/,
  /^--disable-warning=[A-Za-z0-9_-]{1,64}$/,
]
const PASTAS_TESTE = ['test', 'tests', '__tests__', 'spec']
const PASTAS_CODIGO = ['src', 'lib', 'app', 'source']
// nunca entram (nem como pasta-mãe dos testes, nem na contagem): as do validador e as de dependência/saída
const PULADAS = new Set(['.git', '.claude', '.github', 'node_modules', 'docs', 'planos', 'dist', 'build', 'coverage', 'vendor'])
// nunca são pasta-mãe dos testes: os nomes que o validador (tools/config_projeto.mjs, PROIBIDOS) recusa em qualquer
// componente, e tools/ (o balcão do kit fica em <clone>/tools: testes ali iriam para dentro dele)
const NAO_MAE = new Set(['.mcp.json', 'CLAUDE.md', 'package.json', 'package-lock.json', '.npmrc', 'tools'])
const JS = /\.(m|c)?js$/
const MAX_ARQ = 20000 // teto de entradas lidas por pasta contada (repositório gigante não trava a instalação)

const ehPasta = p => { try { return fs.lstatSync(p).isDirectory() } catch { return false } }

// arquivos .js/.mjs/.cjs da pasta, em qualquer nível (sem seguir links; pula ocultas e PULADAS)
function arquivosJs (dir) {
  const achados = []; const pilha = [dir]; let lidos = 0
  while (pilha.length && lidos < MAX_ARQ) {
    const d = pilha.pop()
    let itens; try { itens = fs.readdirSync(d, { withFileTypes: true }) } catch { continue }
    for (const i of itens) {
      if (++lidos > MAX_ARQ) break
      if (i.name.startsWith('.') || PULADAS.has(i.name)) continue
      if (i.isDirectory()) pilha.push(path.join(d, i.name))
      else if (i.isFile() && JS.test(i.name)) achados.push(i.name)
    }
  }
  return achados
}

// pastas de teste candidatas, relativas: <T> na raiz e <X>/<T> um nível abaixo (X não é pasta de código nem oculta)
function candidatasTeste (raiz) {
  const c = PASTAS_TESTE.filter(t => ehPasta(path.join(raiz, t)))
  let itens = []; try { itens = fs.readdirSync(raiz, { withFileTypes: true }) } catch {}
  for (const x of itens.map(i => i.name).sort()) {
    if (x.startsWith('.') || PULADAS.has(x) || NAO_MAE.has(x) || PASTAS_CODIGO.includes(x) || PASTAS_TESTE.includes(x)) continue
    if (!ehPasta(path.join(raiz, x))) continue
    for (const t of PASTAS_TESTE) if (ehPasta(path.join(raiz, x, t))) c.push(x + '/' + t)
  }
  return c
}

// o mais frequente; empate pela ordem de chegada
function maisFrequente (lista) {
  const n = new Map(); for (const x of lista) n.set(x, (n.get(x) || 0) + 1)
  let melhor = null; for (const [x, k] of n) if (melhor === null || k > n.get(melhor)) melhor = x
  return melhor
}

function lerPackage (raiz) {
  const p = path.join(raiz, 'package.json')
  try {
    const st = fs.lstatSync(p)
    if (!st.isFile() || st.size > 1024 * 1024) return null
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch { return null }
}

export function gerar (raiz, repo, alvo) {
  const avisos = []
  // testes: a candidata com mais arquivos js (empate: a primeira na ordem de PASTAS_TESTE, raiz antes de subpasta)
  let pasta = null; let arqs = []
  for (const c of candidatasTeste(raiz)) {
    const a = arquivosJs(path.join(raiz, c))
    if (a.length > arqs.length) { pasta = c; arqs = a }
  }
  let padrao
  if (pasta === null) {
    pasta = 'test'; padrao = '*.test.js'
    avisos.push('nenhum arquivo de teste .js/.mjs/.cjs em ' + PASTAS_TESTE.join(', ') + ' (na raiz ou um nível abaixo): ' +
      'testes em test/, padrão *.test.js (conservador)')
  } else {
    const compostos = arqs.map(a => (a.match(/\.(test|spec)\.(m|c)?js$/) || [])[0]).filter(Boolean)
    padrao = '*' + (compostos.length ? maisFrequente(compostos) : maisFrequente(arqs.map(a => path.extname(a))))
  }

  // código: src/lib/app/source da raiz e, com testes em X/<T>, as de X
  const codigo = []
  const pai = pasta.includes('/') ? pasta.split('/')[0] : null
  for (const base of pai ? ['', pai + '/'] : ['']) {
    for (const c of PASTAS_CODIGO) if (ehPasta(path.join(raiz, base + c))) codigo.push(base + c)
  }
  if (codigo.length === 0) {
    codigo.push('src')
    avisos.push('nenhuma pasta de código (' + PASTAS_CODIGO.join(', ') + '): código em src/')
  }
  const exts = [...new Set(codigo.flatMap(c => arquivosJs(path.join(raiz, c)).map(a => path.extname(a))))].sort()
  const extensoes = exts.length ? exts : [path.extname(padrao)]

  // comando: o balcão só roda node (A3.5). scripts.test com node ⇒ as opções dele que a lista branca aceita.
  const teste = ['node']
  const pkg = lerPackage(raiz)
  const script = pkg && pkg.scripts && typeof pkg.scripts.test === 'string' ? pkg.scripts.test.trim() : null
  const partes = script ? script.split(/\s+/) : []
  if (partes[0] === 'node') {
    const fora = []
    for (const o of partes.slice(1)) {
      if (!o.startsWith('-')) continue // arquivos/pastas: o balcão passa o arquivo do teste
      if (OPCOES_TESTE.some(re => re.test(o))) teste.push(o); else fora.push(o)
    }
    if (fora.length) avisos.push('opções do "npm test" que o balcão não aceita e não foram usadas: ' + fora.join(' '))
  } else if (script) {
    avisos.push('"npm test" do projeto não começa com node (' + JSON.stringify(script.slice(0, 120)) +
      '): o balcão roda cada teste com node <arquivo>')
  } else {
    avisos.push('package.json sem scripts.test: o balcão roda cada teste com node <arquivo>')
  }

  const config = {
    repo, esquema: 1, raiz, claude: '/root/.claude', alvo,
    testes: { pasta, padrao }, codigo, extensoes, teste,
  }
  return { config, avisos }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [raiz, repo, alvo] = process.argv.slice(2)
  if (!raiz || !path.isAbsolute(raiz) || !ehPasta(raiz) || !/^[a-z0-9._-]+\/[a-z0-9._-]+$/.test(repo || '') || !alvo) {
    process.stderr.write('uso: node gerar_config.mjs <clone absoluto> <dono/nome> <alvo>\n'); process.exit(2)
  }
  const { config, avisos } = gerar(raiz, repo, alvo)
  for (const a of avisos) process.stderr.write('AVISO: ' + a + '\n')
  process.stdout.write(JSON.stringify(config, null, 2) + '\n')
}
