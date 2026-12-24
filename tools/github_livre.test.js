// Unidade da conferência do GitHub livre (no tools/balcao.js): caminho canônico,
// o que a escrita livre pode e não pode, e o formato da resposta.
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { canonGitHub, motivoEscritaGitHub, respostaGitHub, REPOS_DA_TRAVA, argsCurlGitHub } = require('./balcao.js')

const canon = c => {
  const r = canonGitHub(c)
  assert.equal(r.ok, true, `canonGitHub(${c}) recusou: ${r.motivo}`)
  return r.canon
}
const motivo = (metodo, caminho, corpo) => motivoEscritaGitHub(metodo, canon(caminho), corpo)
const recusa = (codigo, metodo, caminho, corpo = {}) => {
  const m = motivo(metodo, caminho, corpo)
  assert.ok(typeof m === 'string' && m.startsWith('RECUSADO: ' + codigo), `${metodo} ${caminho}: esperava ${codigo}, veio ${m}`)
  return m
}

test('canônico: tira a consulta, decodifica, minúscula e tira a barra final', () => {
  assert.equal(canon('/repos/o/r/issues?x=1'), '/repos/o/r/issues')
  assert.equal(canon('/Repos/O/R/%43ontents/a'), '/repos/o/r/contents/a')
  assert.equal(canon('/repos/o/r/issues/'), '/repos/o/r/issues')
})

test('canônico: recusa caminho torto', () => {
  for (const c of ['/repos/o/../r', '/repos//o/r', '/repos\\o', '/repos/%zz', '/repos/o\u0001r', 'repos/o/r',
    'https://api.github.com/repos/o/r', '/repos/o/%2e%2e/x', '/repos/o/%2f/x', '', 42, undefined]) {
    const r = canonGitHub(c)
    assert.equal(r.ok, false, `aceitou ${JSON.stringify(c)}`)
    assert.equal(typeof r.motivo, 'string')
  }
})

test('leitura é livre (GET e HEAD), mesmo em caminho de código', () => {
  assert.equal(motivo('GET', '/repos/o/r/contents/x'), null)
  assert.equal(motivo('HEAD', '/repos/o/r/git/refs'), null)
  assert.equal(motivo('get', '/repos/o/r/contents/x'), null)
})

test('escrita que não é código passa', () => {
  assert.equal(motivo('POST', '/repos/o/r/issues/1/comments', { body: 'oi' }), null)
  assert.equal(motivo('POST', '/repos/o/r/issues/1/labels', { labels: ['x'] }), null)
  assert.equal(motivo('PATCH', '/repos/o/r/issues/1', { state: 'closed' }), null)
})

test('escrita que muda código é recusada com o caminho certo', () => {
  for (const [m, c] of [['PUT', '/repos/o/r/contents/a'], ['POST', '/repos/o/r/git/refs'],
    ['PATCH', '/repos/o/r/git/refs/heads/x'], ['POST', '/repos/o/r/git/commits'], ['POST', '/repos/o/r/git/trees'],
    ['POST', '/repos/o/r/git/blobs'], ['POST', '/repos/o/r/merges'], ['PUT', '/repos/o/r/pulls/3/update-branch'],
    ['POST', '/graphql'], ['POST', '/repositories/9/issues'], ['DELETE', '/repos/o/r/contents/a']]) {
    const txt = recusa('muda_codigo', m, c)
    assert.match(txt, /mcp__balcao__enviar/)
  }
  assert.match(recusa('muda_codigo', 'PUT', '/repos/o/r/pulls/3/merge'), /mcp__balcao__juntar_principal/)
})

test('escrita que burla a trava é recusada', () => {
  for (const [m, c] of [['PUT', '/repos/o/r/branches/main/protection'], ['POST', '/repos/o/r/rulesets'],
    ['PUT', '/repos/o/r/actions/secrets/X'], ['PUT', '/repos/o/r/dependabot/secrets/X'],
    ['PUT', '/repos/o/r/codespaces/secrets/X'], ['PUT', '/repos/o/r/environments/p/secrets/X'],
    ['POST', '/repos/o/r/hooks'], ['PUT', '/repos/o/r/collaborators/u'], ['POST', '/repos/o/r/keys'],
    ['POST', '/repos/o/r/dispatches'], ['POST', '/repos/o/r/actions/workflows/w.yml/dispatches'],
    ['POST', '/repos/o/r/transfer'], ['PATCH', '/repos/o/r'], ['DELETE', '/repos/o/r'], ['POST', '/user/keys'],
    ['POST', '/user/ssh_signing_keys'], ['POST', '/orgs/o/hooks'], ['POST', '/orgs/o/rulesets'],
    ['PUT', '/orgs/o/actions/secrets/X'], ['PUT', '/orgs/o/dependabot/secrets/X'], ['PUT', '/orgs/o/codespaces/secrets/X']]) {
    recusa('burla_trava', m, c)
  }
})

test('nenhuma escrita nos repositórios da trava, qualquer caixa', () => {
  assert.deepEqual(REPOS_DA_TRAVA, ['ponte-code-chatgpt', 'trava-superpowers'])
  recusa('repo_da_trava', 'POST', '/repos/qualquer/Trava-Superpowers/issues/1/comments', { body: 'oi' })
  recusa('repo_da_trava', 'POST', '/repos/x/ponte-code-chatgpt/issues/1/labels', { labels: ['a'] })
  assert.equal(motivo('GET', '/repos/x/trava-superpowers/issues'), null)
})

test('menção ao @codex em qualquer ponto do corpo ou no caminho é recusada', () => {
  recusa('mencao_codex', 'POST', '/repos/o/r/issues/1/comments', { body: '@codex review' })
  recusa('mencao_codex', 'POST', '/repos/o/r/issues/1/comments', { a: { b: ['x @Codex'] } })
  recusa('mencao_codex', 'PATCH', '/repos/o/r/issues/1', { title: '@codex' })
  recusa('mencao_codex', 'POST', '/repos/o/r/issues/%40codex/comments', { body: 'oi' })
  assert.equal(motivo('POST', '/repos/o/r/issues/1/comments', { body: 'falei com o codex' }), null)
})

test('método desconhecido é recusado', () => {
  recusa('metodo_invalido', 'TRACE', '/repos/o/r/issues')
  recusa('metodo_invalido', '', '/repos/o/r/issues')
  recusa('metodo_invalido', 42, '/repos/o/r/issues')
})

test('resposta: HTTP + JSON, erro em 0 ou >= 400, corte em 40 000 com aviso', () => {
  const ok = respostaGitHub({ status: 200, json: { a: 1 } })
  assert.equal(ok.erro, false)
  assert.ok(ok.texto.startsWith('HTTP 200\n'))
  assert.match(ok.texto, /"a": ?1/)
  assert.equal(respostaGitHub({ status: 404, json: { message: 'Not Found' } }).erro, true)
  assert.equal(respostaGitHub({ status: 399, json: {} }).erro, false)
  assert.equal(respostaGitHub({ status: 400, json: {} }).erro, true)
  assert.equal(respostaGitHub({ status: 0, erro: 'sem rede' }).erro, true)
  assert.match(respostaGitHub({ status: 0, erro: 'sem rede' }).texto, /sem rede/)
  const grande = respostaGitHub({ status: 200, json: { x: 'a'.repeat(50000) } })
  const [corpo, aviso] = grande.texto.slice('HTTP 200\n'.length).split('\n[cortado: ')
  assert.equal(corpo.length, 40000)
  assert.match(aviso, /^40000 de \d+ caracteres\]$/)
  const pequeno = respostaGitHub({ status: 200, json: { x: 'a'.repeat(100) } })
  assert.doesNotMatch(pequeno.texto, /cortado/)
})

// REVISÃO FINAL (uso normal): o curl expandia {a,b} e [a-z] do caminho e mandava a escrita a caminhos que a conferência não viu.
test('caminho com chaves ou colchetes é recusado (cru ou codificado)', () => {
  for (const c of ['/repos/o/r/{issues,contents}/a.txt', '/{x,graphql}', '/repos/o/{x,trava-superpowers}/issues',
    '/repos/o/r/pulls/1/{merge,x}', '/repos/o/r/[a-z]ontents/a', '/repos/o/r/%7Bissues,contents%7D/a', '/repos/o/r/%5Ba-z%5D']) {
    const r = canonGitHub(c)
    assert.equal(r.ok, false, c)
    assert.match(r.motivo, /chaves|colchetes|\{|\[/, c)
  }
})
test('curl do GitHub vai com --globoff, antes da URL', () => {
  const a = argsCurlGitHub('PUT', '', {}, 'https://api.github.com/repos/o/r/issues')
  assert.ok(a.includes('--globoff'), JSON.stringify(a))
  assert.ok(a.indexOf('--globoff') < a.indexOf('https://api.github.com/repos/o/r/issues'), JSON.stringify(a))
  assert.equal(a[a.length - 1], 'https://api.github.com/repos/o/r/issues')
  const b = argsCurlGitHub('GET', 'http://saida:1', undefined, 'https://api.github.com/x')
  assert.ok(b.includes('--globoff') && b.includes('--proxy') && !b.includes('--data-binary'), JSON.stringify(b))
})
test('@codex na consulta (?...) de uma escrita é recusado; leitura com consulta passa', () => {
  const c = canonGitHub('/repos/o/r/issues/1/comments?body=%40Codex%20review')
  assert.equal(c.ok, true)
  assert.equal(c.canon, '/repos/o/r/issues/1/comments')
  assert.match(motivoEscritaGitHub('POST', c.canon, {}, c.consulta), /^RECUSADO: mencao_codex/)
  assert.match(motivoEscritaGitHub('POST', c.canon, {}, canonGitHub('/repos/o/r/issues/1/comments#@codex').consulta), /^RECUSADO: mencao_codex/)
  assert.equal(motivoEscritaGitHub('GET', c.canon, undefined, c.consulta), null)
  // USONORMAL2: escrita com consulta agora é recusada (consulta_em_escrita) — antes passava.
  assert.match(motivoEscritaGitHub('POST', c.canon, { body: 'oi' }, canonGitHub('/repos/o/r/issues/1/comments?per_page=5').consulta), /^RECUSADO: consulta_em_escrita/)
  assert.equal(motivoEscritaGitHub('POST', c.canon, { body: 'oi' }), null)
})
test('merge-upstream muda código', () => {
  assert.match(motivoEscritaGitHub('POST', canonGitHub('/repos/o/r/merge-upstream').canon, { branch: 'main' }), /^RECUSADO: muda_codigo/)
})

// USONORMAL2 (decisão da coordenadora): a escrita é uma LISTA DO QUE É PERMITIDO. Forjar status/check-run
// falsifica o portão de auditoria; deploy e ambiente só passam pelo publicar com autorização.
test('lista do permitido: as escritas da lista passam', () => {
  const ok = [
    ['POST', '/repos/o/r/issues', { title: 't', body: 'b', labels: ['x'], assignees: ['u'] }],
    ['PATCH', '/repos/o/r/issues/7', { title: 't', body: 'b', state: 'closed', state_reason: 'completed', labels: ['x'], assignees: ['u'] }],
    ['POST', '/repos/o/r/issues/7/labels', { labels: ['x'] }],
    ['PUT', '/repos/o/r/issues/7/labels', { labels: ['x'] }],
    ['DELETE', '/repos/o/r/issues/7/labels/bug', undefined],
    ['DELETE', '/repos/o/r/issues/7/labels', undefined],
    ['POST', '/repos/o/r/issues/7/assignees', { assignees: ['u'] }],
    ['DELETE', '/repos/o/r/issues/7/assignees', { assignees: ['u'] }],
    ['POST', '/repos/o/r/issues/7/comments', { body: 'oi' }],
    ['PATCH', '/repos/o/r/issues/comments/99', { body: 'oi' }],
    ['POST', '/repos/o/r/issues/7/reactions', { content: '+1' }],
    ['POST', '/repos/o/r/issues/comments/99/reactions', { content: 'heart' }],
    ['POST', '/repos/o/r/pulls/comments/99/reactions', { content: 'eyes' }],
    ['PATCH', '/repos/o/r/pulls/3', { title: 't', body: 'b' }],
    ['PATCH', '/repos/o/r/pulls/3', { draft: true }],
    ['POST', '/repos/o/r/pulls/3/comments', { body: 'b', commit_id: 'a1', path: 'x.js', line: 2, side: 'RIGHT', start_line: 1, start_side: 'RIGHT', subject_type: 'line' }],
    ['POST', '/repos/o/r/pulls/3/comments/55/replies', { body: 'b' }],
    ['PATCH', '/repos/o/r/pulls/comments/55', { body: 'b' }],
    ['POST', '/repos/o/r/pulls/3/requested_reviewers', { reviewers: ['u'], team_reviewers: ['t'] }]
  ]
  for (const [m, c, corpo] of ok) assert.equal(motivo(m, c, corpo), null, `${m} ${c} ${JSON.stringify(corpo)}`)
})

test('lista do permitido: status, check-run e deploy são recusados (forjariam o portão de auditoria)', () => {
  for (const [m, c] of [['POST', '/repos/o/r/statuses/abc123'], ['POST', '/repos/o/r/check-runs'], ['PATCH', '/repos/o/r/check-runs/5'],
    ['POST', '/repos/o/r/check-suites'], ['POST', '/repos/o/r/deployments'], ['POST', '/repos/o/r/deployments/4/statuses'],
    ['POST', '/repos/o/r/actions/runs/9/pending_deployments'], ['PUT', '/repos/o/r/environments/prod']]) {
    const t = recusa('fora_da_lista', m, c, { state: 'success', context: 'audit/codex-pass-head' })
    assert.match(t, /issues/, 'a mensagem diz o que é permitido')
  }
})

test('lista do permitido: o resto da escrita é recusado', () => {
  for (const [m, c] of [['POST', '/repos/o/r/pulls/2/reviews'], ['POST', '/repos/o/r/pulls/2/reviews/1/events'], ['PUT', '/repos/o/r/pulls/2/reviews/1/dismissals'],
    ['DELETE', '/repos/o/r/issues/comments/99'], ['DELETE', '/repos/o/r/pulls/comments/55'], ['DELETE', '/repos/o/r/issues/7/reactions/1'],
    ['DELETE', '/repos/o/r/pulls/3/requested_reviewers'], ['POST', '/repos/o/r/pulls'], ['POST', '/repos/o/r/labels'], ['PUT', '/repos/o/r/issues/7/lock'],
    ['PUT', '/repos/o/r/actions/permissions'], ['PUT', '/orgs/o/teams/t/repos/o/r'], ['PATCH', '/repos/o/r/invitations/1'], ['POST', '/user/gpg_keys'],
    ['POST', '/repos/o/r/actions/runners/registration-token'], ['POST', '/repos/o/r/pages/builds'], ['POST', '/repos/o/r/actions/runs/9/rerun'],
    ['POST', '/repos/o/r/issues/x/comments'], ['POST', '/gists'], ['PUT', '/user/starred/o/r']]) {
    recusa('fora_da_lista', m, c)
  }
})

test('lista do permitido: campo fora da lista no corpo é recusado (base, state de PR, milestone...)', () => {
  for (const [m, c, corpo] of [['PATCH', '/repos/o/r/pulls/3', { base: 'main' }], ['PATCH', '/repos/o/r/pulls/3', { state: 'closed' }],
    ['PATCH', '/repos/o/r/pulls/3', { maintainer_can_modify: true }], ['PATCH', '/repos/o/r/issues/7', { milestone: 1 }],
    ['POST', '/repos/o/r/issues/7/comments', { body: 'oi', extra: 1 }], ['POST', '/repos/o/r/issues', { title: 't', type: 'Bug' }]]) {
    const t = recusa('campo_fora_da_lista', m, c, corpo)
    assert.match(t, new RegExp(Object.keys(corpo).find(k => !['title', 'body'].includes(k))), 'a mensagem nomeia o campo')
  }
})

test('lista do permitido: draft só booleano', () => {
  recusa('campo_fora_da_lista', 'PATCH', '/repos/o/r/pulls/3', { draft: 'sim' })
  assert.equal(motivo('PATCH', '/repos/o/r/pulls/3', { draft: false, title: 't' }), null)
})

// Revisão USONORMAL2: consulta (?...) em escrita não é conferida pela lista e vai crua ao GitHub — recusada.
test('lista do permitido: escrita com consulta (?...) é recusada', () => {
  for (const [m, c, corpo] of [['PATCH', '/repos/o/r/issues/5?state=closed', { title: 't' }], ['PATCH', '/repos/o/r/pulls/3?base=main&state=closed', { title: 't' }],
    ['PATCH', '/repos/o/r/pulls/3?state=closed', undefined], ['POST', '/repos/o/r/issues/5/comments?x=1', { body: 'oi' }]]) {
    const k = canonGitHub(c)
    const t = motivoEscritaGitHub(m, k.canon, corpo, k.consulta)
    assert.ok(typeof t === 'string' && t.startsWith('RECUSADO: consulta_em_escrita'), `${m} ${c}: ${t}`)
  }
  const k = canonGitHub('/repos/o/r/issues?state=open&per_page=5')
  assert.equal(motivoEscritaGitHub('GET', k.canon, undefined, k.consulta), null, 'leitura com consulta continua livre')
})

test('lista do permitido: campo herdado do protótipo não conta como permitido nem quebra', () => {
  for (const corpo of [{ constructor: 1 }, { toString: 2 }, { hasOwnProperty: 1 }, JSON.parse('{"__proto__":{"x":1}}')]) {
    recusa('campo_fora_da_lista', 'POST', '/repos/o/r/issues/1/comments', corpo)
  }
})

test('lista do permitido: tirar label com "/" no nome (type/bug) passa', () => {
  assert.equal(motivo('DELETE', '/repos/o/r/issues/5/labels/type%2Fbug', undefined), null)
})

test('v10 D5: ninguém escreve a marca da prova do balcão pela ferramenta github', () => {
  for (const [m, c] of [['POST', '/repos/o/r/issues/1/comments'], ['PATCH', '/repos/o/r/issues/comments/5']]) {
    const x = canonGitHub(c); assert.equal(x.ok, true)
    assert.match(String(motivoEscritaGitHub(m, x.canon, { body: 'BALCAO-PROVA v1\n{}' }, x.consulta)), /^RECUSADO: marca_da_prova/)
    assert.equal(motivoEscritaGitHub(m, x.canon, { body: 'texto comum' }, x.consulta), null)
  }
})
