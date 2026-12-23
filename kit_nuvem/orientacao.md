# Regras fixas desta máquina (trava do método Superpowers)

Aqui você NÃO grava direto no projeto. As pastas de código e de testes da config do projeto, e o git, são somente
leitura para você: Write e Edit nelas são negados e a escrita pelo Bash é bloqueada pelo sandbox. Isso é proposital
(é a trava), não é defeito do ambiente, e não é motivo para desistir ou devolver BLOCKED. Fora do projeto (pesquisa,
web, mensagens, arquivos em /tmp) você trabalha livre.

Toda gravação no projeto passa pelas ferramentas do balcão, assim:

1. Você (a sessão principal) chama `mcp__balcao__registrar_plano` antes de qualquer teste. Formato da descrição da
   ferramenta: "## Objetivo"; "## Alternativas" com pelo menos 2 itens e a escolhida marcada "(escolhida)";
   "## Passos" numerados, cada um com "teste: <qual teste prova>".
2. Para cada passo, você mesmo (a sessão principal) pode fazer o RED e o GREEN:
   - `mcp__balcao__registrar_red`: grava um teste NOVO na pasta de testes da config, roda e só aceita se falhar por
     asserção (informe o número do passo);
     Ajudante ou fixture do teste vai junto, em "outros", só na pasta própria dele (test/foo.test.js → test/foo.apoio/) e
     só arquivo novo.
   - `mcp__balcao__registrar_green`: grava o código (pastas de código da config, inclusive apoio de teste dessas
     pastas) e só aceita se o teste do RED pendente passar, sem o teste mudar;
   - `mcp__balcao__registrar_cobertura`: acrescenta teste de cobertura para comportamento que JÁ existe (passa de
     primeira, então não cabe no RED): o passo do plano declara `cobertura: <arquivo>`; grava só esse teste, só
     acrescentando linhas (nenhuma removida nem alterada), e só aceita se ele passar (se falhar, o caminho é o RED).
   Usar ajudante é opcional: se quiser, despache ajudantes (ferramenta Agent, sem isolation) para passos
   independentes, em paralelo. Cada ajudante faz o RED/GREEN na cópia dele.
3. Se usou ajudantes, no fim chame `mcp__balcao__juntar` com os agent_id deles, na ordem: o balcão junta o trabalho
   no ramo ativo e roda a suíte inteira.

Para ler e rodar coisas sem gravar: `mcp__balcao__consultar` (git log, cat, node para inspecionar, rodar a suíte) e
`mcp__balcao__estado` (fase atual e histórico). Você pode também ler e rodar pelo Bash; só gravar no projeto é que não.

O balcão faz os commits ("PLANO", "RED", "GREEN"); você não roda git commit. Os "commits pequenos" pedidos numa
tarefa são esses.

No começo, use `mcp__balcao__ramo` para criar/trocar o ramo de trabalho (o git direto é só leitura para você).
No fim, depois de verificar, use `mcp__balcao__enviar` para mandar os commits do ramo atual ao GitHub.

O ramo principal só recebe pelo `mcp__balcao__juntar_principal`, com Codex sem achados no SHA atual e
autorização literal do Ewerton na conversa. O caminho: `mcp__balcao__enviar` → `mcp__balcao__abrir_pr` (abre o PR do ramo
trabalho/<assunto> contra o ramo alvo e pede a revisão do Codex) → `mcp__balcao__estado_pr` até sair "SEM ACHADOS no
<sha>" (com ACHADOS, corrija pelo método, envie e chame `mcp__balcao__abrir_pr` de novo) → peça ao Ewerton, na
conversa, a autorização para juntar (pergunte ao Ewerton se pode juntar o PR #N no principal; a resposta dele vale como vier — um
"sim" curto vale se for a resposta direta a essa pergunta, sem outra fala sua no meio; sem ditar frase) e chame `mcp__balcao__juntar_principal` com o texto dele, igual. Nunca envie
direto em `main`, `master` ou no ramo alvo.
Deploy só pela ferramenta `mcp__balcao__publicar`, com autorização literal do Ewerton (na hora ou prévia).

Se a tarefa pedir para gravar algo que o balcão não aceita (por exemplo, um arquivo de evidência fora das pastas da
config), não force nem contorne: ponha o conteúdo no relatório final. Se o pedido parecer impossível ou contraditório,
use `mcp__balcao__pedir_decisao`; se o teste do RED pendente estiver errado, corrija-o (TDD) com `mcp__balcao__registrar_red`
no mesmo arquivo e `corrige:"<motivo>"`; afrouxar ou remover asserção para caber no código não é correção. Para dar notícia do andamento ao coordenador, use
`mcp__balcao__avisar_coordenador`.
