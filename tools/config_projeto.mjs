// config_projeto.mjs - validador unico da config do projeto (esquema 1), usado pelo instalador do PC,
// pelo da nuvem e pelo balcao a cada RED/GREEN (SP 7565204151 + E1-E3 da REA 7565220108).
// uso: node config_projeto.mjs <arquivo.json>
// saida: "OK" e rc 0, ou "RECUSA: <token>" e rc 3. Tokens: config_ausente, config_dono, config_invalida,
// caminho_proibido, teste_proibido. Nenhum efeito colateral.
// esquema: {"esquema":1,"raiz":abs,"claude":abs,"alvo":branch,"testes":{"pasta":rel,"padrao":"*.ext"},"codigo":[rel,...],"teste":[argv]}
// opcional (A5.1): "extensoes" — aceita por compatibilidade e ignorada (item 6: qualquer extensao nas pastas de codigo).
// opcional (A5.4): "ocultos":{"modo":"funcao"} (ausente = este) ou
// {"modo":"suite_congelada","pasta":abs,"verificador_sha256":"<64 hex minusculo>"}.
// opcional (PUBLICAR): "deploy" — argv do comando de publicacao: lista nao vazia de strings nao vazias, sem NUL.
// opcional (AJPLANO D): "exige_plano": booleano (ausente = true; so false desliga a porta do RED) e
// "plano_mestre": caminho relativo (sem ..) de um arquivo que o balcao le da branch alvo.
import fs from 'node:fs'
import path from 'node:path'

const CAMPOS = ['esquema', 'raiz', 'claude', 'alvo', 'testes', 'codigo', 'teste']
const OPCIONAIS = ['desde', 'extensoes', 'ocultos', 'livres', 'exige_plano', 'plano_mestre', 'deploy']
// alvo = branch de destino da entrega (A1, REA 7565671507), pelas regras do `git check-ref-format --branch`
function branchValida (b) {
  if (typeof b !== 'string' || b === '' || b === '@' || b.startsWith('-') || b.startsWith('/')) return false
  if (b.endsWith('/') || b.endsWith('.') || b.includes('..') || b.includes('//') || b.includes('@{')) return false
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(b)) return false
  return b.split('/').every(p => p !== '' && !p.startsWith('.') && !p.endsWith('.lock'))
}
// componentes que nunca podem estar numa pasta onde o agente grava (em qualquer profundidade)
const PROIBIDOS = new Set(['.git', '.claude', 'node_modules', '.github',
  '.mcp.json', 'CLAUDE.md', 'package.json', 'package-lock.json', '.npmrc'])
// lancadores que leem configuracao do projeto ou abrem shell
const LANCADORES = new Set(['npm', 'npx', 'yarn', 'pnpm', 'sh', 'bash', 'dash', 'zsh', 'ksh', 'env'])
// opcoes do node que carregam codigo antes do teste (E3): proibidas em qualquer forma
const PRE_CARGA = ['--import', '--require', '-r', '--loader', '--experimental-loader']

function recusa (token) { process.stdout.write(`RECUSA: ${token}\n`); process.exit(3) }
const deRootSemEscritaAlheia = st => st.uid === 0 && (st.mode & 0o022) === 0
const ehObjeto = x => !!x && typeof x === 'object' && !Array.isArray(x)
const mesmasChaves = (o, ks) => { const c = Object.keys(o); return c.length === ks.length && ks.every(k => c.includes(k)) }

// pasta relativa onde o agente pode gravar; devolve os componentes normalizados
function pastaDeEscrita (e) {
  if (typeof e !== 'string') recusa('config_invalida')
  if (e === '' || path.posix.isAbsolute(e) || e.split('/').includes('..')) recusa('caminho_proibido')
  const partes = path.posix.normalize(e).split('/').filter(p => p !== '' && p !== '.')
  if (partes.length === 0 || partes.some(p => PROIBIDOS.has(p))) recusa('caminho_proibido')
  return partes
}
// plano aprovado (do balcao): nenhum livre vale dentro dele
const PLANOS = ['docs', 'planos']
const dentro = (a, b) => a.length <= b.length && a.every((p, i) => p === b[i]) // a e prefixo (por componente) de b

const arq = process.argv[2]
if (!arq) recusa('config_ausente')
let st
try { st = fs.lstatSync(arq) } catch { recusa('config_ausente') }
if (!st.isFile() || !deRootSemEscritaAlheia(st)) recusa('config_dono')
if (!deRootSemEscritaAlheia(fs.lstatSync(path.dirname(path.resolve(arq))))) recusa('config_dono')

let c
try { c = JSON.parse(fs.readFileSync(arq, 'utf8')) } catch { recusa('config_invalida') }
if (!ehObjeto(c) || !mesmasChaves(c, CAMPOS.concat(OPCIONAIS.filter(k => Object.hasOwn(c, k)))) || c.esquema !== 1) recusa('config_invalida')
if (Object.hasOwn(c, 'ocultos') && !(ehObjeto(c.ocultos) && (
  (c.ocultos.modo === 'funcao' && mesmasChaves(c.ocultos, ['modo'])) ||
  (c.ocultos.modo === 'suite_congelada' && mesmasChaves(c.ocultos, ['modo', 'pasta', 'verificador_sha256']) &&
    typeof c.ocultos.pasta === 'string' && path.posix.isAbsolute(c.ocultos.pasta) &&
    typeof c.ocultos.verificador_sha256 === 'string' && /^[0-9a-f]{64}$/.test(c.ocultos.verificador_sha256))))) recusa('config_invalida')
// deploy: comando (argv) da publicacao; lista nao vazia de strings nao vazias, sem NUL
if (Object.hasOwn(c, 'deploy') && (!Array.isArray(c.deploy) || c.deploy.length === 0 ||
  !c.deploy.every(x => typeof x === 'string' && x !== '' && !x.includes('\0')))) recusa('config_invalida')
// v10 D7/P1b: desde = ponto revisado (SHA inteiro) ou lista deles (1 a 10, sem repeticao); a decisao confere a historia
const ehSha = x => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x)
if (Object.hasOwn(c, 'desde') && !ehSha(c.desde) && !(Array.isArray(c.desde) && c.desde.length >= 1 && c.desde.length <= 10 &&
  c.desde.every(ehSha) && new Set(c.desde).size === c.desde.length)) recusa('config_invalida')
if (Object.hasOwn(c, 'exige_plano') && typeof c.exige_plano !== 'boolean') recusa('config_invalida')
if (Object.hasOwn(c, 'plano_mestre') && (typeof c.plano_mestre !== 'string' || c.plano_mestre === '' ||
  path.posix.isAbsolute(c.plano_mestre) || c.plano_mestre.split('/').includes('..'))) recusa('config_invalida')
for (const k of ['raiz', 'claude']) if (typeof c[k] !== 'string' || !path.posix.isAbsolute(c[k])) recusa('config_invalida')
if (!branchValida(c.alvo)) recusa('config_invalida')
if (!ehObjeto(c.testes) || !mesmasChaves(c.testes, ['pasta', 'padrao'])) recusa('config_invalida')
if (typeof c.testes.padrao !== 'string' || !/^\*\.[A-Za-z0-9][A-Za-z0-9.]*$/.test(c.testes.padrao)) recusa('config_invalida')
for (const k of ['codigo', 'teste']) {
  if (!Array.isArray(c[k]) || c[k].length === 0) recusa('config_invalida')
}
if (!c.teste.every(x => typeof x === 'string')) recusa('config_invalida')

const pt = pastaDeEscrita(c.testes.pasta)
for (const e of c.codigo) {
  const pc = pastaDeEscrita(e)
  if (dentro(pt, pc) || dentro(pc, pt)) recusa('caminho_proibido') // E1: testes e codigo nao se sobrepoem
}

// LIVRES: padroes `pasta/**` ou nome na raiz (glob so com `*`). Malformado → config_invalida; cruza codigo, testes,
// ocultos ou a propria config, fica dentro de docs/planos (plano do balcao) ou pode cobrir executavel → caminho_proibido.
// Um livre que CONTEM caminho protegido tambem (o dono da pasta-mae renomeia a subpasta e cria outra no lugar):
// docs/** e recusado sempre (docs/planos e o destino do registrar_plano), e tambem pasta com .git/.claude/... dentro.
if (Object.hasOwn(c, 'livres')) {
  if (!Array.isArray(c.livres) || c.livres.length === 0 || !c.livres.every(e => typeof e === 'string')) recusa('config_invalida')
  // caminhos (componentes, relativos a raiz) que nenhum livre pode cruzar; o que fica fora da raiz nao conta
  let raizReal = c.raiz
  try { raizReal = fs.realpathSync(c.raiz) } catch {}
  const naRaiz = abs => {
    let a = abs
    try { a = fs.realpathSync(abs) } catch {}
    const r = path.relative(raizReal, a)
    return r === '' ? [] : (r.startsWith('..') || path.isAbsolute(r)) ? null : r.split(path.sep)
  }
  const reservados = [pt, ...c.codigo.map(e => pastaDeEscrita(e)), naRaiz(path.resolve(arq))]
  if (c.ocultos && c.ocultos.pasta) reservados.push(naRaiz(c.ocultos.pasta))
  const EXEC = /\.(sh|js|mjs|cjs|ts|py)$/i
  // a pasta (se existe) contem executavel ou componente proibido (.git, .claude, ...) em qualquer nivel
  const temProtegido = d => {
    let itens
    try { itens = fs.readdirSync(d, { withFileTypes: true }) } catch { return false }
    return itens.some(i => PROIBIDOS.has(i.name) || (i.isDirectory() ? temProtegido(path.join(d, i.name)) : EXEC.test(i.name)))
  }
  for (const e of c.livres) {
    if (e.endsWith('/**')) {
      const d = e.slice(0, -3)
      if (/[*?[\]\\]/.test(d)) recusa('config_invalida')
      const pd = pastaDeEscrita(d)
      if (dentro(PLANOS, pd) || dentro(pd, PLANOS) || reservados.some(r => r && (dentro(pd, r) || dentro(r, pd)))) recusa('caminho_proibido')
      if (temProtegido(path.join(raizReal, ...pd))) recusa('caminho_proibido')
    } else {
      if (e === '' || e === '.' || e === '..' || e.includes('/') || /[?[\]\\]/.test(e)) recusa('config_invalida')
      if (e.endsWith('*') || EXEC.test(e)) recusa('caminho_proibido')
      const re = new RegExp('^' + e.split('*').map(s => s.replace(/[.+^${}()|]/g, '\\$&')).join('.*') + '$')
      if ([...PROIBIDOS].some(p => re.test(p)) || reservados.some(r => r && r.length > 0 && re.test(r[0]))) recusa('caminho_proibido')
    }
  }
}

const t0 = c.teste[0]
if (t0 === '' || (t0.includes('/') && !path.posix.isAbsolute(t0))) recusa('teste_proibido')
if (LANCADORES.has(path.posix.basename(t0))) recusa('teste_proibido')
if (c.teste.slice(1).some(a => PRE_CARGA.some(o => a === o || a.startsWith(o + '=')))) recusa('teste_proibido')

process.stdout.write('OK\n')
