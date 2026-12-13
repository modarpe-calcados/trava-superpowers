# Nota: managed-mcp.json e os servidores MCP que a plataforma injeta na sessão da nuvem

**Dúvida (item 6 da tarefa kit-mensagens):** quando existe `/etc/claude-code/managed-mcp.json`, servidores MCP que a
plataforma injeta na sessão da nuvem (como `claude-code-remote`, que fala com as outras sessões) continuam disponíveis?

Fonte: só a documentação oficial, página **Managed MCP**: <https://code.claude.com/docs/en/managed-mcp>
(lida em 13/12; as citações abaixo estão em inglês, como na página).

## O que a documentação diz

1. **O managed-mcp.json dá controle exclusivo.**
   Seção [Exclusive control with managed-mcp.json](https://code.claude.com/docs/en/managed-mcp#exclusive-control-with-managed-mcp-json):
   > "When you deploy a `managed-mcp.json` file, the MCP servers that can still load include:"

   A lista que vem depois é fechada: os servidores definidos no próprio arquivo, os servidores de `managedMcpServers`,
   os servidores em processo que o app hospedeiro registra (ex.: extensão do VS Code), o Claude in Chrome (com a
   configuração do dispositivo) e:
   > "On a self-hosted runner with Claude Code v2.1.301 or later, the `claude-code-remote` server" (carregado só com as ferramentas de repositório)

   A mesma seção diz que o arquivo também desliga os conectores do claude.ai que o próprio Claude Code busca
   ("The file also suppresses the claude.ai connectors Claude Code fetches itself unless you allow them alongside the managed set").

2. **Servidores que o host da nuvem entrega são pulados.**
   Seção [Servers passed with --mcp-config or --strict-mcp-config](https://code.claude.com/docs/en/managed-mcp#servers-passed-with---mcp-config-or---strict-mcp-config):
   > "Claude Code skips the claude.ai connectors and other servers the cloud host delivers through `--mcp-config`, apart from a few exceptions."

   As exceções são as da lista do item 1. Na seção sobre conectores, a página diz ainda:
   > "A `managed-mcp.json` on the host that runs a cloud session ... suppresses that session's connectors whether or not you set `allowAllClaudeAiMcps`."

3. **A lista de quem pula a allowlist só cita o `claude-code-remote` em runner auto-hospedado.**
   Seção [Servers that skip the allowlist check](https://code.claude.com/docs/en/managed-mcp#servers-that-skip-the-allowlist-check):
   > "On a self-hosted runner, the `claude-code-remote` server, which loads with only its repository tools when no entry matches it."

## O que a documentação NÃO diz

- Em nenhum lugar diz que o `claude-code-remote` continua numa sessão da nuvem **hospedada pela Anthropic** (que é o
  nosso caso, no ambiente "Código (trava)") quando existe `managed-mcp.json`. A única exceção documentada para ele é
  a do runner auto-hospedado (v2.1.301 ou mais nova).
- A página não descreve o `claude-code-remote` como o canal das mensagens entre sessões. Ela fala só nas
  "repository tools" dele.
- A página do Claude Code na web (<https://code.claude.com/docs/en/claude-code-on-the-web>) não fala em
  `managed-mcp.json` nem em `claude-code-remote`.

## Conclusão (lendo só a documentação, sem testar)

A documentação **não garante** que o `claude-code-remote` sobrevive ao nosso `managed-mcp.json` na nuvem da
Anthropic. Pela regra geral escrita (item 2: "skips ... other servers the cloud host delivers ... apart from a few
exceptions"), a leitura mais provável é que **some**. Nesse caso, o `allow` de `mcp__claude-code-remote__*` na trava
(item 1 desta tarefa) fica certo mas inútil. Só um teste numa sessão real da trava (Tarefa 9) confirma: conferir se as
ferramentas `mcp__claude-code-remote__*` aparecem na sessão.

## Correção mínima proposta (NÃO implementada: quem decide é a coordenadora)

Não gravar `/etc/claude-code/managed-mcp.json`. Entregar o servidor `balcao` pela chave `managedMcpServers` do
managed-settings da trava (seção [Provide servers through managed settings](https://code.claude.com/docs/en/managed-mcp#provide-servers-through-managed-settings)).
Assim o balcão continua imposto pela política sem ligar o modo exclusivo que derruba os servidores da plataforma.
Mudanças: o passo 10 do `instalar_nuvem.sh` deixa de gravar `managed-mcp.json`, o `trava.modelo.json` ganha
`managedMcpServers.balcao` e o `verificar_instalacao.sh` e os testes t3/t4/t5 acompanham. Antes de decidir, vale
ler a seção inteira para confirmar que `managedMcpServers` sozinho não liga o controle exclusivo e que nenhuma
allowlist de MCP da política (`allowedMcpServers`) deixa o `claude-code-remote` de fora.
