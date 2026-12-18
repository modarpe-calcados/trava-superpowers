#!/bin/bash
# Trava do transporte do revisor real via CLI (passo 9 + AJUSTE DE DECISÃO). Cada sabotagem tem de deixar
# tools/revisor_cli.test.js vermelho.
source "$(dirname "$0")/sabotar_comum.sh"
inicia revisor_cli.js revisor_cli.test.js

sabota "CLI vem do PATH" "const CLI_REVISOR = '/usr/local/bin/claude-comprimido';" "const CLI_REVISOR = 'claude-comprimido';"
sabota "CLI trocável por env" "const CLI_REVISOR = '/usr/local/bin/claude-comprimido';" "const CLI_REVISOR = process.env.BALCAO_CLI || '/usr/local/bin/claude-comprimido';"
sabota "revisor com ferramentas" "'--tools', '', '--strict-mcp-config'," "'--strict-mcp-config',"
sabota "MCP do projeto carregado" "'--tools', '', '--strict-mcp-config'," "'--tools', '',"
sabota "settings do projeto/usuário lidos" "'--setting-sources', '', '--system-prompt'" "'--system-prompt'"
sabota "sessão persistida" "'--output-format', 'json', '--no-session-persistence']" "'--output-format', 'json']"
sabota "sem schema" "'--json-schema', JSON.stringify(schema), " ""
sabota "--bare (exige chave de API)" "return ['-p', '--model'" "return ['-p', '--bare', '--model'"
sabota "schema aceita campo extra" $'\n  additionalProperties: false,\n};' $'\n  additionalProperties: true,\n};'
sabota "schema sem limite de motivos" "maxItems: 10, " ""
sabota "pedido do autor como argumento (não stdin)" "argsRevisor(pedido.sistema, pedido.tipo === 'plano' ? SCHEMA_PLANO : SCHEMA_REVISOR));" "argsRevisor(pedido.sistema, pedido.tipo === 'plano' ? SCHEMA_PLANO : SCHEMA_REVISOR).concat([pedido.usuario]));"
sabota "prazo ignorado" "encoding: 'utf8', timeout: tempoMs," "encoding: 'utf8', timeout: 0,"
sabota "morte por SIGTERM (ignorável)" "timeout: tempoMs, killSignal: 'SIGKILL'" "timeout: tempoMs, killSignal: 'SIGTERM'"
sabota "roda no diretório do projeto" "cwd, input: pedido.usuario" "cwd: process.cwd(), input: pedido.usuario"
sabota "cwd temporário não apagado" "      fs.rmSync(cwd, { recursive: true, force: true });" ""
sabota "HOME trocado (o CLI não autentica)" "const env = Object.assign({}, process.env, token" "const env = Object.assign({}, process.env, { HOME: '/nao-existe' }, token"
sabota "erro de spawn ignorado" "if (r.error) throw new Error('CLI do revisor falhou: '" "if (false) throw new Error('CLI do revisor falhou: '"
sabota "status != 0 aceito" "if (r.status !== 0) throw new Error('CLI do revisor saiu com '" "if (r.status === null) throw new Error('CLI do revisor saiu com '"
sabota "saída não-JSON vira nulo" "return JSON.parse(r.stdout);" "try { return JSON.parse(r.stdout); } catch (e) { return null; }"
sabota "pedido sem prompt de sistema aceito" "typeof pedido.sistema !== 'string' || pedido.sistema === '' ||" ""
sabota "prazo inválido aceito" "if (!Number.isInteger(tempoMs) || tempoMs <= 0) throw" "if (false) throw"
sabota "flagsAusentes aceita menção solta" "new RegExp('^\\\\s*(?:-\\\\w, )?' + f" "new RegExp(f"
sabota "flagsAusentes nunca acusa" "return FLAGS_USADAS.filter(" "return [].filter("
sabota "--help que falha aceito" "if (r.status !== 0) throw new Error('CLI do revisor: --help saiu com '" "if (false) throw new Error('CLI do revisor: --help saiu com '"
sabota "--help com erro aceito" "if (r.error) throw new Error('CLI do revisor não roda: '" "if (false) throw new Error('CLI do revisor não roda: '"
sabota "CLI trocável por env (process['env'])" "const CLI_REVISOR = '/usr/local/bin/claude-comprimido';" "const CLI_REVISOR = process['env'].BALCAO_CLI || '/usr/local/bin/claude-comprimido';"
# Item 2: revisor isolado da config gerenciada
sabota "item 2: revisor não isola /etc/claude-code (roda direto)" "if (!fs.existsSync(iso.gerenciada)) return [CLI_REVISOR, args];" "return [CLI_REVISOR, args];"
sabota "item 2: isola a pasta errada" "const DIR_GERENCIADA = '/etc/claude-code';" "const DIR_GERENCIADA = '/etc/claude-codex';"
sabota "item 2: montagem falha e o CLI roda mesmo assim" '|| exit 97; exec' '|| true; exec'
sabota "item 2: sem binário de isolamento roda direto" "if (typeof iso[b] !== 'string' || !path.isAbsolute(iso[b]))" "if (false)"
sabota "item 2: unshare sem --mount" "return [iso.unshare, ['--mount', iso.sh," "return [iso.unshare, [iso.sh,"
# Item 4: token do revisor (/etc/balcao/revisor.token só no env do filho)
sabota "item 4: token no process.env do balcão" "const token = lerToken(arqTok);" "const token = lerToken(arqTok); if (token !== null) Object.assign(globalThis.process.env, { CLAUDE_CODE_OAUTH_TOKEN: token });"
sabota "item 4: token vazio passa" "if (token === '') throw new Error(" "if (token === '') return null; if (false) throw new Error("
sabota "item 5: proxy no process.env do balcão" "const proxy = lerProxy(arqProx);" "const proxy = lerProxy(arqProx); if (proxy !== null) Object.assign(globalThis.process.env, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy });"
sabota "item 5: proxy sem validação" 'if (!/^http:\/\/[a-z0-9.-]+:\d{1,5}$/.test(proxy))' 'if (false)'
sabota "schema do plano aceita campo extra" "required: ['veredito', 'motivos'], additionalProperties: false };" "required: ['veredito', 'motivos'], additionalProperties: true };"
sabota "schema do plano sem limite de motivos" "maxLength: 300 }, maxItems: 10 }" "maxLength: 300 } }"
sabota "schema do plano sem fora_do_plano_mestre" "enum: ['aprova', 'reprova', 'fora_do_plano_mestre']" "enum: ['aprova', 'reprova']"
sabota "pedido de plano com o schema do código" "pedido.tipo === 'plano' ? SCHEMA_PLANO : SCHEMA_REVISOR));" "SCHEMA_REVISOR));"

# AJDR R1: schema dos pontos numerados.
sabota "R1 schema sem pontos obrigatórios" "required: ['aprovado', 'motivos', 'pontos']," "required: ['aprovado', 'motivos'],"
sabota "R1 ponto aceita campo extra" $'additionalProperties: false,\n      },' $'additionalProperties: true,\n      },'
sabota "R1 tipo de ponto livre" "enum: ['bloqueante', 'nit']" "minLength: 1"
sabota "R1 texto do ponto sem limite" "minLength: 1, maxLength: 200" "minLength: 1"
sabota "R1 sem limite de pontos" $'type: \'array\', maxItems: 10,\n' $'type: \'array\',\n'
# AJDR R3: `mantem` opcional (inteiro 1..10) no schema do ponto.
sabota "R3 schema sem mantem" ", mantem: { type: 'integer', minimum: 1, maximum: 10 }" ""
sabota "R3 mantem sem limite" "mantem: { type: 'integer', minimum: 1, maximum: 10 }" "mantem: { type: 'integer' }"
sabota "R3 mantem obrigatório" "required: ['tipo', 'texto']," "required: ['tipo', 'texto', 'mantem'],"
# Tarefa 7 (nuvem): marcador público REDE_AUTENTICA no arquivo do token → filho sem CLAUDE_CODE_OAUTH_TOKEN.
sabota "t7: marcador não reconhecido (vira malformado)" "  if (bruto === MARCADOR_REDE || bruto === MARCADOR_REDE + '\n') return MARCADOR_REDE;"$'\n' ""
sabota "t7: marcador sem fim de linha recusado" "if (bruto === MARCADOR_REDE || bruto === MARCADOR_REDE + '\n')" "if (bruto === MARCADOR_REDE + '\n')"
sabota "t7: marcador com fim de linha recusado" "if (bruto === MARCADOR_REDE || bruto === MARCADOR_REDE + '\n')" "if (bruto === MARCADOR_REDE)"
sabota "t7: quase-marcador vira token" "if (token === MARCADOR_REDE) throw" "if (false) throw"
sabota "t7: marcador com outra grafia" "const MARCADOR_REDE = 'REDE_AUTENTICA';" "const MARCADOR_REDE = 'rede_autentica';"
sabota "t7: variável herdada vai ao filho" "    if (token === MARCADOR_REDE) delete env.CLAUDE_CODE_OAUTH_TOKEN;" "    if (false) delete env.CLAUDE_CODE_OAUTH_TOKEN;"
sabota "t7: marcador vai ao filho como token" \
  "token === null || token === MARCADOR_REDE ? {}" "token === null ? {}" \
  "    if (token === MARCADOR_REDE) delete env.CLAUDE_CODE_OAUTH_TOKEN;" "    if (false) delete env.CLAUDE_CODE_OAUTH_TOKEN;"
sabota "t7: resposta que cita o marcador vira eco de token" "const segredo = token === MARCADOR_REDE ? null : token;" "const segredo = token;"
sabota "t7: semToken redige o marcador público" "(token && token !== MARCADOR_REDE ? String(texto)" "(token ? String(texto)"
sabota "TAG_CA: filho sem NODE_EXTRA_CA_CERTS (lançador antigo → 502)" \
  "    if (!env.NODE_EXTRA_CA_CERTS && caLegivel(arqCaR)) env.NODE_EXTRA_CA_CERTS = arqCaR; // TAG_CA: só nesta cópia"$'\n' ""
# TAG_DET: a falha do CLI diz o que ele disse (fim do stdout e do stderr, sem o token e sem a linha [pxpipe] warp).
sabota "TAG_DET: saída do CLI descartada de novo" "const detalheCli = (r, token) => ' — saída: '" "const detalheCli = (r, token) => '' && ' — saída: '"

termina
