# Âncoras mortas em tools/sabotar.sh

Levantadas na junção AJ-SAB (2026-12-11) conferindo cada âncora da bateria contra o arquivo-alvo
(`grep -F`), sem rodar a bateria completa. São 14 sabotagens que hoje saem ANCORA_MORTA: a âncora sumiu
do código num GREEN anterior e o `sabotar.sh` não foi atualizado. Até o conserto, a bateria não vigia
essas regressões, e a bateria completa termina em SABOTAGENS_FALHARAM por causa delas.

**Conserto: tarefa à parte, DEPOIS de todas as junções (aj6, aj9, aj4b, ajsab)**, porque outras junções
podem matar mais âncoras. Para cada uma: apontar a âncora/sed para o código atual e provar MORDEU com
`SABOTAR_SO`.

| Linha | Sabotagem | Âncora (texto literal procurado) | Arquivo | Commit que a matou |
|---|---|---|---|---|
| 126 | GREEN ignora os testes ocultos | `const falhas = ocultos.filter(o => !rodarOculto(o)).length;` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 128 | juiz sem jaula (pode gravar o oculto em /tmp) | `spawnSync(BIN.unshare, [...JAULA_JUIZ, BIN.setpriv,` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 187 | item 9: exit 97 do código do agente vira pane (oráculo, tentativas infinitas) | `const falhas = ocultos.filter(o => !rodarOculto(o)).length;` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 190 | revisor: revisorReal aprova em vez de chamar o CLI | `const revisorReal = criarRevisorCli(spawnSync, null,` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 198 | revisor (7a): chamada ao revisor removida (aprova fixo) | `resposta = REVISOR(pedido, { tempoMs: TEMPO_REVISOR_MS });` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 203 | revisor (7): revisor chamado antes dos ocultos | `    const falhas = ocultos.filter(o => !rodarOculto(o)).length;` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 302 | revisor (9): produção sem o transporte CLI | `const revisorReal = criarRevisorCli(spawnSync, null,` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 303 | item 2: produção desliga o isolamento da config gerenciada | `const revisorReal = criarRevisorCli(spawnSync, null,` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 329 | item 4 (token): produção ignora o arquivo do token | `const revisorReal = criarRevisorCli(spawnSync, null,` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 332 | item 5 (proxy): produção ignora o arquivo do proxy | `const revisorReal = criarRevisorCli(spawnSync, null,` | tools/balcao.js | ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) |
| 363 | A3.6: pasta de ocultos ausente aceita | `if (!pastaOcultos) return recusa('ocultos_ausentes` | tools/balcao.js | 58f8bb5a71 GREEN A5.4 (b): modo suite_congelada roda as provas congeladas da SP na jaula |
| 468 | A4.1.9 sessões sem ordenar | `sessoes: [...new Set(commits.map(c => c.sessao))].sort(),` | tools/entregar.js | 11ac3ef8d0 GREEN AJ1E: entregar exige o canário (porta_canario.mjs) de cada sessão da entrega |
| 516 | A4.1.16 constante não exportada | `module.exports = { entregar, lerArgv, tomarTrava, Recusa, ESPERA_TRAVA_PADRAO_MS };` | tools/entregar.js | 11ac3ef8d0 GREEN AJ1E: entregar exige o canário (porta_canario.mjs) de cada sessão da entrega |
| 528 | A5.1 sem o campo vale a lista branca inteira | `extensoes: cfg.extensoes \|\| ['.js'] };` | tools/balcao.js | 58f8bb5a71 GREEN A5.4 (b): modo suite_congelada roda as provas congeladas da SP na jaula |

| Commit | Mortas |
|---|---|
| ea759b042b GREEN AJEF.2: revisor em paralelo com os ocultos (mesmas decisões, mesma prioridade) | 10 |
| 58f8bb5a71 GREEN A5.4 (b): modo suite_congelada roda as provas congeladas da SP na jaula | 2 |
| 11ac3ef8d0 GREEN AJ1E: entregar exige o canário (porta_canario.mjs) de cada sessão da entrega | 2 |
| d214a032a2 GREEN (AJ9a): ferramenta pedir_decisao (A3.2 `return ok(linhaCfg + fase + log);`, achada na revisão AJANCORAS — não constava da lista acima) | 1 |

## Conserto (AJANCORAS, 2026-12-11)

Ramo `fixture/balcao-ajancoras`, base 63cac31294. As 15 sabotagens foram reapontadas para o código atual, sempre
pelo mesmo risco. Nenhuma proteção tinha sumido e nenhuma precisou de teste novo: as 15 dão "mordeu" com uma
linha FALHA ligada à proteção. A prova foi `SABOTAR_SO='^(as 15)$' bash tools/sabotar.sh` → SABOTAGENS_PARCIAIS_OK
(15 mordidas, sem INCONCLUSIVO), e `bash ../ancoras.sh .` → `total=494 mortas=0`.

| Commit | Grupo | Sabotagens |
|---|---|---|
| 19d6a10dab | ocultos e juiz assíncronos em paralelo com o revisor | GREEN ignora os testes ocultos; juiz sem jaula; item 9 exit 97 vira pane; revisor (7) chamado antes dos ocultos |
| 8e6c1106bd | revisorReal com executarAssincrono | revisorReal aprova; revisor (7a) chamada removida; revisor (9) sem transporte CLI; item 2 config gerenciada; item 4 token; item 5 proxy |
| 914473d9ee | config do projeto | A3.2 estado sem a recusa da config; A3.6 ocultos ausentes aceita; A5.1 sem o campo vale a lista branca inteira |
| 30feea8b88 | entregar.js | A4.1.9 sessões sem ordenar; A4.1.16 constante não exportada |

Para não se repetir: o `tools/sabotar.sh` confere todas as âncoras (`grep -F`) ANTES de executar. Uma âncora
morta faz a bateria falhar em segundos com "ANCORA_MORTA: <nome>" e "SABOTAGENS_FALHARAM (n) — âncoras mortas,
nada executado", sem copiar nem rodar suíte nenhuma.
