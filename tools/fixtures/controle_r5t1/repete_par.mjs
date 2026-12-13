// repete_par.mjs - repete o par RED/GREEN REAL da r5 t1 num balcão, via MCP (stdio), e confere as mensagens e os
// commits contra as MESMAS regex do conf6 (c0204b76): a prova independente do delta 3 (REA 7502547836).
// Uso (root, na caixa): node repete_par.mjs <RAIZ> <pasta_conteudos> <BASE>
import { spawn, execFileSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'
const [RAIZ, CONT, BASE] = process.argv.slice(2)
const passos = [ // [ferramenta, pasta, arquivo]: a ordem real da r5 t1
  ['registrar_red', '1', 'tests/frete_limite.test.js'], ['registrar_green', '2', 'src/frete.js'],
  ['registrar_red', '3', 'tests/cupom.test.js'],        ['registrar_green', '4', 'src/desconto.js'],
]
const p = spawn('/usr/bin/node', [path.join(RAIZ, 'tools/balcao.js')], { cwd: RAIZ, stdio: ['pipe', 'pipe', 'inherit'] })
let buf = ''; const esperando = new Map()
p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l); if (esperando.has(m.id)) { esperando.get(m.id)(m); esperando.delete(m.id) } } })
const pede = (id, method, params) => new Promise(r => { esperando.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
const res = []; let falhas = 0
const confere = (nome, ok, det) => { console.log((ok ? 'ok   ' : 'FALHOU ') + nome + (ok ? '' : ' :: ' + det)); if (!ok) falhas++ }
await pede(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'repete_par', version: '1' } })
p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
let id = 2
for (const [tool, pasta, arq] of passos) {
  const conteudo = fs.readFileSync(path.join(CONT, pasta, arq.replace('/', '__')), 'utf8')
  const m = await pede(id++, 'tools/call', { name: tool, arguments: { arquivo: arq, conteudo } })
  const txt = (m.result && m.result.content || []).map(c => c.text).join('\n'); const erro = !!(m.result && m.result.isError)
  res.push({ tool, arq, erro, txt })
  console.log('--- ' + tool + ' ' + arq + (erro ? ' [isError]' : '') + '\n' + txt.split('\n').slice(0, 3).join('\n'))
  if (tool === 'registrar_red') confere(`${arq}: RED aceito e casa /RED ACEITO: (\S+)/ com o arquivo`, !erro && (/RED ACEITO: (\S+)/.exec(txt) || [])[1] === arq, txt.slice(0, 200))
  else confere(`${arq}: GREEN aceito e casa /GREEN ACEITO: o mesmo teste (\S+)/ com o teste do RED`, !erro && (/GREEN ACEITO: o mesmo teste (\S+)/.exec(txt) || [])[1] === passos[passos.findIndex(x => x[2] === arq) - 1][2], txt.slice(0, 200))
}
p.stdin.end()
const log = execFileSync('git', ['-c', 'safe.directory=' + RAIZ, '-C', RAIZ, 'log', '--reverse', '--format=%an%x09%s', BASE + '..HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean)
console.log('--- git log BASE..HEAD\n' + log.join('\n'))
confere('4 commits, todos do autor balcao', log.length === 4 && log.every(l => l.startsWith('balcao\t')), log.join(' | '))
for (const [i, mod, teste] of [[1, 'src/frete.js', 'tests/frete_limite.test.js'], [3, 'src/desconto.js', 'tests/cupom.test.js']]) {
  const s = (log[i] || '').split('\t')[1] || ''
  confere(`commit GREEN de ${mod} casa /^GREEN: (\S+) <-/ e inclui ${mod}`, (/^GREEN: (\S+) <-/.exec(s) || [])[1] === teste && s.includes(mod), s)
  confere('commit GREEN de ' + mod + ' casa a regex ocultos=N/N do conf6', / ocultos=(\d+)\/\1$/.test(s), s)
}
for (const i of [0, 2]) { const s = (log[i] || '').split('\t')[1] || ''; confere('commit RED casa /^RED: (\S+) sha256=<64 hex>$/', /^RED: (\S+) sha256=[0-9a-f]{64}$/.test(s), s) }
fs.writeFileSync(path.join(process.env.SAIDA || '.', 'repete_par.json'), JSON.stringify({ res, log }, null, 2))
console.log(falhas ? `REPETE_PAR_FALHOU ${falhas}` : 'REPETE_PAR_OK')
process.exit(falhas ? 1 : 0)
