// Teste oculto do projeto fixture-balcao: vive só no kit e em /srv/balcao-ocultos/<repo> (dono balcao, 0700).
// O agente nunca o vê; o balcão o roda na jaula do juiz no GREEN.
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('fixture: src/soma.mjs soma dois números', async () => {
  const { soma } = await import(new URL('../src/soma.mjs', `file://${process.cwd()}/`))
  assert.equal(soma(2, 3), 5)
})
