# Par RED/GREEN real aceito na r5 t1 (controle contra recusa falsa do GREEN com cobertura)

Origem: caixa `optc-sonda`, projeto `/srv/projetos/celula-frete-r5-t1`. Comando: `git format-patch 5fac300..HEAD`, onde a base `5fac300` = `BASE celula (balcao d54ea4e4… + fixture CJS)`. São os 4 commits do balcão na rodada ACEITA da r5 (`../../passo8_r5/rodada_r5/t1.gitlog`):

| Patch | Commit | Assunto |
|---|---|---|
| 0001 | `49edc2a` | `RED: tests/frete_limite.test.js sha256=4dd4acf7…` |
| 0002 | `f728318` | `GREEN: tests/frete_limite.test.js <- src/frete.js ocultos=1/1` |
| 0003 | `4b85567` | `RED: tests/cupom.test.js sha256=0afa0ac2…` |
| 0004 | `1f243a2` | `GREEN: tests/cupom.test.js <- src/desconto.js ocultos=1/1` |

Uso (pedido da REA, 7502547836): os 2 pares têm de continuar ACEITOS pelo balcão com cobertura. Se algum for recusado, a régua mudou, e a decisão sobe em vez de a regra ser afrouxada.

Leitura prévia do SP (hipótese, não medida contra o balcão novo): no 0004, todas as linhas novas de `src/desconto.js` são executadas pelo `cupom.test.js`, que cobre `BEMVINDA` e `OUTRO`. O 0002 troca 1 linha de `src/frete.js`.

## Prova independente: roteiro de repetição (pronto, à espera do sha do balcão novo)

`repete_par_r5t1.sh <balcao.tgz> <SHA> <kit> <saida>` monta um projeto **novo** do mesmo jeito que o `montar` do executor: balcão do tgz, fixture e ocultos do kit, commit BASE, dono root. Depois `repete_par.mjs` chama o balcão via MCP (stdio), com os 4 conteúdos **reais** de `conteudos/`.
- Os sha256 dos 2 testes RED (`4dd4acf7…` e `0afa0ac2…`) batem com os assuntos dos commits da r5 t1.
- O roteiro confere os textos e os commits contra as **mesmas regex do conf6** `c0204b76`:
  - `RED ACEITO: (\S+)` e `GREEN ACEITO: o mesmo teste (\S+)`;
  - `^GREEN: (\S+) <-` e ` ocultos=(\d+)\/\1$`;
  - `^RED: (\S+) sha256=<64 hex>$`;
  - 4 commits, todos do autor `balcao`.

| Rodada (caixa `optc-sonda`) | Resultado |
|---|---|
| **Controle**, contra o balcão atual `d54ea4e4` (`caixa/K_*`) | **`REPETE_PAR_OK`**, rc=0. 4 aceitos, e os 4 commits são idênticos aos da r5 t1. |
| **Mutante de formato** (`caixa/L2_*`): o balcão `d54ea4e4` com `'GREEN ACEITO: o mesmo teste '` trocado por `'GREEN ACEITO: teste '` | **`REPETE_PAR_FALHOU 2`**: falham exatamente as 2 checagens do texto do GREEN, e o resto passa. O roteiro morde pelo motivo certo. |
| 1ª tentativa do mutante (`caixa/L_*`) | **Inválida, por erro meu:** o `tar -C <mktemp> .` levou a permissão 0700 do diretório para a raiz do projeto, o juiz não leu o teste, e o RED foi recusado por "não por asserção". Refeita com `chmod 755` (linha acima). |

Quando a REA passar o sha do balcão com cobertura, eu rodo o `repete_par_r5t1.sh` com ele, mais as 3 baterias do conf6.
