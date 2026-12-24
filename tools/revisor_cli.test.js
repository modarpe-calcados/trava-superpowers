'use strict';
// Passo 9 do desenho (com o AJUSTE DE DECISÃO: CLI, sem HTTPS): unidade do revisorReal com transporte injetado.
// Nada aqui chama o CLI de verdade: `executar` é um falso com a assinatura de child_process.spawnSync.
const fs = require('fs');
const os = require('os');
const path = require('path');
const cli = require('./revisor_cli');

let falhas = 0;
function confere(nome, condicao, detalhe) {
  if (condicao) console.log('ok   - ' + nome);
  else { falhas++; console.log('FALHOU: ' + nome + (detalhe !== undefined ? '  :: ' + String(JSON.stringify(detalhe)).slice(0, 300) : '')); }
}
const lanca = (f) => { try { f(); return null; } catch (e) { return e; } };

const SISTEMA = 'prompt fixo do revisor';
const PEDIDO = { sistema: SISTEMA, usuario: 'pedido <dados_nao_confiaveis id="N">diff</dados_nao_confiaveis id="N">', nonce: 'N' };
// Item 2: os testes de transporte abaixo são do caminho SEM config gerenciada (pasta inexistente injetada);
// o isolamento sob unshare tem bloco próprio mais abaixo.
const SEM_GER = { gerenciada: path.join(os.tmpdir(), 'balcao-sem-gerenciada-' + process.pid + '-nao-existe') };
const OK = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use', structured_output: { aprovado: true, motivos: [] } };

// --- constantes fixas ---
// Nenhum caminho/flag pode vir do ambiente: no fonte, process.env só aparece no repasse do env inteiro ao filho
// (HOME para autenticar). Uma variável de nome arbitrário (BALCAO_CLI, ...) não teria como ser pega por comportamento.
{
  const fonte = fs.readFileSync(path.join(__dirname, 'revisor_cli.js'), 'utf8').replace(/^\s*\/\/.*$/mg, '');
  const usos = fonte.match(/process\s*(?:\.\s*env|\[)/g) || [];
  confere('process.env só no repasse ao filho (nada configurável por variável)',
    usos.length === 1 && /\bconst env = Object\.assign\(\{\}, process\.env, /.test(fonte), usos); // item 4: cópia (o token entra só nela)
}
confere('CLI com caminho absoluto fixo (nada vem do PATH nem de variável de ambiente)', cli.CLI_REVISOR === '/usr/local/bin/claude-comprimido', cli.CLI_REVISOR);
confere('modelo fixo claude-opus-5-5', cli.MODELO_REVISOR === 'claude-opus-5-5', cli.MODELO_REVISOR);
const S = cli.SCHEMA_REVISOR;
confere('schema: objeto estrito com aprovado (boolean), motivos (lista de strings) e pontos (R1), sem campo extra',
  S && S.type === 'object' && S.additionalProperties === false && JSON.stringify(S.required) === '["aprovado","motivos","pontos"]' &&
  JSON.stringify(Object.keys(S.properties)) === '["aprovado","motivos","pontos"]' && S.properties.aprovado.type === 'boolean' &&
  S.properties.motivos.type === 'array' && S.properties.motivos.items.type === 'string' &&
  S.properties.motivos.maxItems === 10 && S.properties.motivos.items.maxLength === 300, S);
{
  // R1: cada ponto é { tipo: bloqueante|nit, texto: 1..200 }, sem campo extra; até 10 pontos.
  const P = S && S.properties && S.properties.pontos, I = P && P.items;
  confere('schema R1: pontos = lista de { tipo: bloqueante|nit, texto 1..200 }, estrita',
    P && P.type === 'array' && P.maxItems === 10 && I && I.type === 'object' && I.additionalProperties === false &&
    JSON.stringify(I.required) === '["tipo","texto"]' &&
    JSON.stringify(I.properties.tipo) === '{"type":"string","enum":["bloqueante","nit"]}' &&
    JSON.stringify(I.properties.texto) === '{"type":"string","minLength":1,"maxLength":200}', P);
}

{
  // R3 (AJDR): `mantem` opcional = número (1..10) do ponto discordado que o revisor mantém; nada mais no ponto.
  const I = S && S.properties && S.properties.pontos && S.properties.pontos.items;
  confere('schema R3: ponto só tem tipo, texto e mantem (opcional, inteiro 1..10)',
    I && JSON.stringify(Object.keys(I.properties)) === '["tipo","texto","mantem"]' && JSON.stringify(I.required) === '["tipo","texto"]' &&
    JSON.stringify(I.properties.mantem) === '{"type":"integer","minimum":1,"maximum":10}', I);
}

// --- argumentos exatos ---
const ESPERADOS = ['-p', '--model', 'claude-opus-5-5', '--effort', 'high', '--tools', '', '--strict-mcp-config',
  '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--system-prompt', SISTEMA,
  '--json-schema', JSON.stringify(S), '--output-format', 'json', '--no-session-persistence'];
confere('argumentos exatos (sem ferramentas, sem MCP, sem settings, prompt fixo, schema, json, sem sessão)',
  JSON.stringify(cli.argsRevisor(SISTEMA)) === JSON.stringify(ESPERADOS), cli.argsRevisor(SISTEMA));
confere('sem --bare (exigiria chave de API)', !cli.argsRevisor(SISTEMA).includes('--bare'));

// --- chamada com transporte injetado ---
function falso(resposta, extra) {
  const visto = { chamadas: 0 };
  const executar = (arq, args, opcoes) => {
    visto.chamadas++; visto.arq = arq; visto.args = args; visto.opcoes = opcoes;
    visto.cwdExistia = fs.existsSync(opcoes.cwd); visto.cwdVazio = visto.cwdExistia && fs.readdirSync(opcoes.cwd).length === 0;
    if (extra) extra(opcoes);
    return resposta;
  };
  return { visto, executar };
}
// AJPLANO (B): o pedido de plano (tipo 'plano') usa o schema do plano; o de código segue com o SCHEMA_REVISOR.
const SP = cli.SCHEMA_PLANO;
confere('schema do plano: objeto estrito com veredito (aprova|reprova|fora_do_plano_mestre) e motivos, sem campo extra',
  SP && SP.type === 'object' && SP.additionalProperties === false && JSON.stringify(SP.required) === '["veredito","motivos"]' &&
  JSON.stringify(Object.keys(SP.properties)) === '["veredito","motivos"]' && SP.properties.veredito.type === 'string' &&
  JSON.stringify(SP.properties.veredito.enum) === '["aprova","reprova","fora_do_plano_mestre"]' &&
  SP.properties.motivos.type === 'array' && SP.properties.motivos.items.type === 'string' &&
  SP.properties.motivos.maxItems === 10 && SP.properties.motivos.items.maxLength === 300, SP);
{
  const { visto, executar } = falso({ status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' });
  cli.criarRevisorCli(executar, SEM_GER)(Object.assign({}, PEDIDO, { tipo: 'plano' }), { tempoMs: 1234 });
  const i = (visto.args || []).indexOf('--json-schema');
  confere('pedido de plano vai com o schema do plano', i >= 0 && visto.args[i + 1] === JSON.stringify(SP), visto.args);
}
{
  const { visto, executar } = falso({ status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' });
  const r = cli.criarRevisorCli(executar, SEM_GER)(PEDIDO, { tempoMs: 1234 });
  confere('devolve o objeto do CLI (JSON do envelope)', JSON.stringify(r) === JSON.stringify(OK), r);
  confere('chama o CLI fixo uma vez com os argumentos exatos', visto.chamadas === 1 && visto.arq === cli.CLI_REVISOR &&
    JSON.stringify(visto.args) === JSON.stringify(ESPERADOS), visto);
  confere('pedido vai por stdin (input = usuario)', visto.opcoes.input === PEDIDO.usuario, visto.opcoes.input);
  confere('timeout = prazo recebido', visto.opcoes.timeout === 1234, visto.opcoes.timeout);
  confere('cwd: diretório temporário vazio, fora do projeto', visto.cwdVazio && path.isAbsolute(visto.opcoes.cwd) &&
    visto.opcoes.cwd.startsWith(os.tmpdir() + path.sep) && !visto.opcoes.cwd.startsWith(process.cwd() + path.sep) &&
    visto.opcoes.cwd !== process.cwd(), visto.opcoes.cwd);
  confere('cwd apagado ao final', !fs.existsSync(visto.opcoes.cwd), visto.opcoes.cwd);
  confere('HOME mantido (o CLI autentica por ele)', visto.opcoes.env && visto.opcoes.env.HOME === process.env.HOME, visto.opcoes.env && visto.opcoes.env.HOME);
  confere('morte por SIGKILL no prazo', visto.opcoes.killSignal === 'SIGKILL', visto.opcoes.killSignal);
}
{
  // O cwd some mesmo quando o CLI deixa arquivos lá ou o transporte lança.
  const { visto, executar } = falso(null, (o) => { fs.writeFileSync(path.join(o.cwd, 'lixo'), 'x'); throw new Error('spawn falhou'); });
  const e = lanca(() => cli.criarRevisorCli(executar, SEM_GER)(PEDIDO, { tempoMs: 1000 }));
  confere('transporte que lança: lança (→ indisponível) e apaga o cwd mesmo com arquivo dentro',
    e && !fs.existsSync(visto.opcoes.cwd), [e && e.message, visto.opcoes.cwd]);
}
// Cada falha do CLI lança (o balcão trata como "indisponível").
const FALHAS = [
  ['erro do spawn (ex.: prazo estourado)', { error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }), status: null, signal: 'SIGKILL', stdout: '', stderr: '' }],
  ['erro mesmo com status 0 e saída válida (ex.: ENOBUFS)', { error: Object.assign(new Error('spawnSync ENOBUFS'), { code: 'ENOBUFS' }), status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' }],
  ['status != 0', { status: 1, signal: null, stdout: JSON.stringify(OK), stderr: 'erro' }],
  ['morto por sinal', { status: null, signal: 'SIGTERM', stdout: JSON.stringify(OK), stderr: '' }],
  ['saída vazia', { status: 0, signal: null, stdout: '', stderr: '' }],
  ['saída não-JSON', { status: 0, signal: null, stdout: 'Aprovado!', stderr: '' }],
];
for (const [nome, resp] of FALHAS) {
  const { executar } = falso(resp);
  const e = lanca(() => cli.criarRevisorCli(executar, SEM_GER)(PEDIDO, { tempoMs: 1000 }));
  confere('falha do CLI lança: ' + nome, e instanceof Error, e);
}
for (const [nome, ped] of [['sem sistema', { usuario: 'u' }], ['sem usuario', { sistema: 's' }], ['pedido nulo', null]]) {
  const { visto, executar } = falso({ status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' });
  const e = lanca(() => cli.criarRevisorCli(executar, SEM_GER)(ped, { tempoMs: 1000 }));
  confere('pedido inválido lança sem chamar o CLI: ' + nome, e instanceof Error && visto.chamadas === 0, e);
}
for (const t of [0, -1, 1.5, undefined, 'x']) {
  const { visto, executar } = falso({ status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' });
  const e = lanca(() => cli.criarRevisorCli(executar, SEM_GER)(PEDIDO, { tempoMs: t }));
  confere('prazo inválido lança sem chamar o CLI: ' + String(t), e instanceof Error && visto.chamadas === 0, e);
}

// --- Item 2: revisor isolado da config gerenciada (/etc/claude-code) ---
// Se a pasta existe, o CLI roda sob `unshare --mount` com tmpfs vazio montado sobre ela (só no namespace do revisor).
// Sem a pasta, roda direto como antes. Se o isolamento falhar: lança (→ REVISOR INDISPONÍVEL), nunca roda sem ele.
confere('produção isola /etc/claude-code', cli.DIR_GERENCIADA === '/etc/claude-code', cli.DIR_GERENCIADA);
const acha = (n) => ['/usr/bin', '/bin', '/usr/sbin', '/sbin'].map(d => path.join(d, n)).find(c => fs.existsSync(c));
const BINS = { unshare: acha('unshare'), mount: acha('mount'), sh: acha('sh') };
const GER = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-ger-'));
fs.writeFileSync(path.join(GER, 'managed-settings.json'), '{"hooks":{}}');
const RESP_OK = { status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' };
{
  const { visto, executar } = falso(RESP_OK);
  const r = cli.criarRevisorCli(executar, Object.assign({ gerenciada: GER }, BINS))(PEDIDO, { tempoMs: 1234 });
  const a = visto.args || [];
  const iCli = a.indexOf(cli.CLI_REVISOR);
  confere('config gerenciada existe: roda sob unshare --mount (sh monta tmpfs sobre a pasta e só então executa o CLI)',
    r && visto.chamadas === 1 && visto.arq === BINS.unshare && a[0] === '--mount' && a.includes(BINS.sh) && a.includes(BINS.mount) &&
    a.includes(GER) && iCli > a.indexOf(GER) && JSON.stringify(a.slice(iCli + 1)) === JSON.stringify(ESPERADOS) &&
    /tmpfs/.test(a.join(' ')) && /exec "\$@"/.test(a.join(' ')), a);
  confere('isolado: stdin, prazo, SIGKILL e cwd vazio mantidos', visto.opcoes.input === PEDIDO.usuario && visto.opcoes.timeout === 1234 &&
    visto.opcoes.killSignal === 'SIGKILL' && visto.cwdVazio, visto.opcoes);
}
{
  const { visto, executar } = falso(RESP_OK);
  cli.criarRevisorCli(executar, Object.assign({}, SEM_GER, BINS))(PEDIDO, { tempoMs: 1234 });
  confere('sem a pasta gerenciada: roda o CLI direto, como antes', visto.arq === cli.CLI_REVISOR &&
    JSON.stringify(visto.args) === JSON.stringify(ESPERADOS), [visto.arq, visto.args]);
}
for (const falta of ['unshare', 'mount', 'sh']) {
  const { visto, executar } = falso(RESP_OK);
  const b = Object.assign({ gerenciada: GER }, BINS); delete b[falta];
  const e = lanca(() => cli.criarRevisorCli(executar, b)(PEDIDO, { tempoMs: 1000 }));
  confere('pasta gerenciada existe e falta o binário ' + falta + ': lança sem chamar nada', e instanceof Error && visto.chamadas === 0, e);
}
{
  const { visto, executar } = falso(RESP_OK);
  const e = lanca(() => cli.criarRevisorCli(executar, { gerenciada: GER })(PEDIDO, { tempoMs: 1000 }));
  confere('pasta gerenciada existe e nenhum binário injetado (padrão): lança sem chamar nada', e instanceof Error && visto.chamadas === 0, e);
}
for (const [nome, resp] of [['unshare sai com erro (EPERM)', { status: 1, signal: null, stdout: JSON.stringify(OK), stderr: 'unshare: unshare failed: Operation not permitted' }],
  ['unshare não roda (ENOENT)', { error: Object.assign(new Error('spawnSync ENOENT'), { code: 'ENOENT' }), status: null, stdout: '', stderr: '' }]]) {
  const e = lanca(() => cli.criarRevisorCli(falso(resp).executar, Object.assign({ gerenciada: GER }, BINS))(PEDIDO, { tempoMs: 1000 }));
  confere('isolamento falha → lança (REVISOR INDISPONÍVEL): ' + nome, e instanceof Error, e);
}
// De verdade (unshare/mount/sh reais; só o CLI é trocado por um falso que conta o que vê na pasta gerenciada).
if (process.getuid && process.getuid() === 0 && BINS.unshare && BINS.mount && BINS.sh) {
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-cli-falso-'));
  const marca = path.join(dir, 'rodou');
  const falsoCli = path.join(dir, 'cli.sh');
  fs.writeFileSync(falsoCli, '#!/bin/sh\ncat >/dev/null\n: > ' + JSON.stringify(marca) + '\nprintf \'{"itens":%s}\' "$(ls -A ' +
    JSON.stringify(GER) + ' | wc -l)"\n', { mode: 0o755 });
  const executar = (arq, args, o) => spawnSync(arq === cli.CLI_REVISOR ? falsoCli : arq, args.map(x => x === cli.CLI_REVISOR ? falsoCli : x), o);
  const r = lanca(() => { const v = cli.criarRevisorCli(executar, Object.assign({ gerenciada: GER }, BINS))(PEDIDO, { tempoMs: 20000 }); confere('real: o revisor vê a pasta gerenciada VAZIA', v && v.itens === 0, v); });
  confere('real: chamada isolada não lança', r === null, r && r.message);
  confere('real: fora do namespace do revisor a config gerenciada continua lá',
    fs.readFileSync(path.join(GER, 'managed-settings.json'), 'utf8') === '{"hooks":{}}');
  fs.rmSync(marca, { force: true });
  const e = lanca(() => cli.criarRevisorCli(executar, Object.assign({ gerenciada: GER }, BINS, { mount: '/bin/false' }))(PEDIDO, { tempoMs: 20000 }));
  confere('real: montagem falha → lança e o CLI NUNCA roda sem isolamento', e instanceof Error && !fs.existsSync(marca), [e && e.message, fs.existsSync(marca)]);
  fs.rmSync(dir, { recursive: true, force: true });
} else confere('real: precisa de root e unshare/mount/sh para provar o isolamento', false, BINS);
fs.rmSync(GER, { recursive: true, force: true });

// --- conferência das flags com --help ---
const HELP = [
  '  -p, --print                           Print response and exit',
  '  --model <model>                       Model', '  --effort <level>                      Effort',
  '  --tools <tools...>                    Built-in tools', '  --strict-mcp-config                   Only use MCP servers from --mcp-config',
  '  --mcp-config <configs...>             Load MCP servers', '  --setting-sources <sources>           Comma-separated',
  '  --system-prompt <prompt>              System prompt', '  --system-prompt-snapshot <on|off>     Record',
  '  --json-schema <schema>                JSON Schema', '  --output-format <format>              Output format',
  '  --no-session-persistence              Don\'t save sessions'].join('\n');
confere('flagsAusentes: help completo → nenhuma', JSON.stringify(cli.flagsAusentes(HELP)) === '[]', cli.flagsAusentes(HELP));
for (const [flag, linha] of [['--json-schema', '  --json-schema <schema>                JSON Schema'],
  ['--mcp-config', '  --mcp-config <configs...>             Load MCP servers'],
  ['--system-prompt', '  --system-prompt <prompt>              System prompt'],
  ['--print', '  -p, --print                           Print response and exit'],
  ['--no-session-persistence', '  --no-session-persistence              Don\'t save sessions']]) {
  const h = HELP.replace(linha + '\n', '').replace('\n' + linha, '');
  confere('flagsAusentes: sem a linha de ' + flag + ' → acusa ' + flag + ' (menção dentro de outra flag não vale)',
    h !== HELP && cli.flagsAusentes(h).includes(flag), cli.flagsAusentes(h));
}
confere('flagsAusentes: help vazio → acusa todas', cli.flagsAusentes('').length === cli.FLAGS_USADAS.length && cli.FLAGS_USADAS.length >= 11, cli.flagsAusentes(''));
{
  const { visto, executar } = falso({ status: 0, signal: null, stdout: HELP, stderr: '' });
  const r = cli.conferirCli(executar);
  confere('conferirCli roda "<CLI> --help" e devolve as ausentes', JSON.stringify(r) === '[]' && visto.arq === cli.CLI_REVISOR &&
    JSON.stringify(visto.args) === '["--help"]' && Number.isInteger(visto.opcoes.timeout) && visto.opcoes.timeout > 0, [r, visto.args]);
  const sem = falso({ status: 0, signal: null, stdout: HELP.replace('--json-schema <schema>', '--json-schemaX <schema>'), stderr: '' });
  confere('conferirCli acusa a flag que falta', JSON.stringify(cli.conferirCli(sem.executar)) === '["--json-schema"]', cli.conferirCli(sem.executar));
  for (const [nome, resp] of [['status != 0', { status: 2, signal: null, stdout: HELP, stderr: '' }], ['erro', { error: new Error('ENOENT'), status: null, stdout: '', stderr: '' }],
    ['erro com status 0 e help completo', { error: new Error('ENOBUFS'), status: 0, signal: null, stdout: HELP, stderr: '' }]]) {
    const e = lanca(() => cli.conferirCli(falso(resp).executar));
    confere('conferirCli lança quando o --help falha: ' + nome, e instanceof Error, e);
  }
}

// --- Régua nova, item 4: token do revisor (PR #4 7547171162) ---
// /etc/balcao/revisor.token (aqui, caminho injetado) é lido NA HORA de cada chamada: uma linha, trim. Existe → o
// valor vai em CLAUDE_CODE_OAUTH_TOKEN SÓ no env do filho. Não existe → roda como antes (login do próprio CLI).
// Existe mas vazio/ilegível → lança (REVISOR INDISPONÍVEL) sem chamar o CLI e sem dizer o valor.
{
  confere('item 4: caminho padrão do token é /etc/balcao/revisor.token', cli.TOKEN_REVISOR === '/etc/balcao/revisor.token', cli.TOKEN_REVISOR);
  const dirTok = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-token-'));
  const arqTok = path.join(dirTok, 'revisor.token');
  const TOK = 'tok-item4-' + require('crypto').randomBytes(12).toString('hex');
  const antesEnv = Object.prototype.hasOwnProperty.call(process.env, 'CLAUDE_CODE_OAUTH_TOKEN') ? process.env.CLAUDE_CODE_OAUTH_TOKEN : undefined;
  const okResp = () => ({ status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' });
  try {
    fs.writeFileSync(arqTok, '  ' + TOK + '  \n', { mode: 0o600 });
    {
      const { visto, executar } = falso(okResp());
      const r = lanca(() => cli.criarRevisorCli(executar, SEM_GER, arqTok)(PEDIDO, { tempoMs: 1000 }));
      confere('item 4: token existe → o filho recebe CLAUDE_CODE_OAUTH_TOKEN (uma linha, trim)', r === null && visto.chamadas === 1 &&
        visto.opcoes.env && visto.opcoes.env.CLAUDE_CODE_OAUTH_TOKEN === TOK, r && r.message);
      confere('item 4: o env do filho é uma cópia, não o process.env do balcão', visto.opcoes.env !== process.env &&
        visto.opcoes.env.HOME === process.env.HOME, null);
      confere('item 4: process.env do balcão continua sem o token', process.env.CLAUDE_CODE_OAUTH_TOKEN === antesEnv &&
        !Object.values(process.env).some(v => String(v).includes(TOK)), null);
    }
    {
      // Lido NA HORA: trocar o arquivo entre chamadas troca o token do filho, sem recriar o revisor.
      const vistos = [];
      const rev = cli.criarRevisorCli((a, b, o) => { vistos.push(o.env.CLAUDE_CODE_OAUTH_TOKEN); return okResp(); }, SEM_GER, arqTok);
      rev(PEDIDO, { tempoMs: 1000 });
      fs.writeFileSync(arqTok, TOK + '-novo\n');
      rev(PEDIDO, { tempoMs: 1000 });
      fs.writeFileSync(arqTok, TOK + '  \n');
      confere('item 4: o token é lido a cada chamada (troca no arquivo vale na próxima)', vistos[0] === TOK && vistos[1] === TOK + '-novo', vistos);
    }
    {
      // Sem o arquivo (nuvem: não há /etc/balcao) → roda como antes, sem a variável vinda do arquivo.
      const { visto, executar } = falso(okResp());
      const r = lanca(() => cli.criarRevisorCli(executar, SEM_GER, path.join(dirTok, 'nao-existe', 'revisor.token'))(PEDIDO, { tempoMs: 1000 }));
      confere('item 4: sem o arquivo do token → roda como antes (login do próprio CLI)', r === null && visto.chamadas === 1 &&
        visto.opcoes.env.CLAUDE_CODE_OAUTH_TOKEN === antesEnv, r && r.message);
    }
    // Existe mas vazio/ilegível → indisponível (lança), sem chamar o CLI, com o motivo e sem o valor.
    const casos = [
      ['vazio', () => fs.writeFileSync(arqTok, '')],
      ['só espaços e quebras', () => fs.writeFileSync(arqTok, '  \n \n')],
      ['mais de uma linha', () => fs.writeFileSync(arqTok, TOK + '\n' + TOK + '-2\n')],
      ['ilegível (é diretório)', () => { fs.rmSync(arqTok, { force: true }); fs.mkdirSync(arqTok); }],
    ];
    if (process.getuid && process.getuid() !== 0) casos.push(['ilegível (sem permissão)', () => fs.writeFileSync(arqTok, TOK + '\n', { mode: 0o000 })]);
    for (const [nome, preparar] of casos) {
      fs.rmSync(arqTok, { recursive: true, force: true });
      preparar();
      const { visto, executar } = falso(okResp());
      const e = lanca(() => cli.criarRevisorCli(executar, SEM_GER, arqTok)(PEDIDO, { tempoMs: 1000 }));
      confere('item 4: token ' + nome + ' → REVISOR INDISPONÍVEL sem chamar o CLI, motivo dito, sem o valor',
        e instanceof Error && visto.chamadas === 0 && /REVISOR INDISPONÍVEL/.test(e.message) && /token/.test(e.message) &&
        !e.message.includes(TOK), [e && e.message, visto.chamadas]);
    }
    fs.rmSync(arqTok, { recursive: true, force: true });
    fs.writeFileSync(arqTok, TOK + '\n', { mode: 0o600 });
    // O valor nunca sai pelas mensagens de erro nem pela resposta bruta (o que o balcão grava em resposta_bruta).
    for (const [nome, resp] of [
      ['erro de spawn que cita o token', { error: new Error('spawnSync falhou com ' + TOK), status: null, stdout: '', stderr: TOK }],
      ['saída não-JSON com o token', { status: 0, signal: null, stdout: 'Invalid API key ' + TOK, stderr: '' }],
      ['JSON válido que ecoa o token', { status: 0, signal: null, stdout: JSON.stringify({ ...OK, eco: TOK }), stderr: '' }],
    ]) {
      const { executar } = falso(resp);
      let e = null, r = null;
      try { r = cli.criarRevisorCli(executar, SEM_GER, arqTok)(PEDIDO, { tempoMs: 1000 }); } catch (x) { e = x; }
      confere('item 4: ' + nome + ' → falha sem o valor na mensagem e sem resposta bruta com ele',
        e instanceof Error && !String(e.message).includes(TOK) && !String(e.stack).includes(TOK) && !JSON.stringify(r || '').includes(TOK),
        [e && String(e.message).slice(0, 200), r]);
    }
    // TAG_DET: a recusa "revisor indisponível" diz O QUE o CLI disse (fim do stdout e do stderr), sem o token e sem a
    // linha "[pxpipe] warp" (ela repete o prompt inteiro do sistema). O começo da mensagem continua igual.
    {
      const resp = {
        status: 1, signal: null,
        stdout: JSON.stringify({ is_error: true, result: 'API Error: 401 x ' + TOK }),
        stderr: '[pxpipe] warp exec → claude -p --system-prompt SEGREDO-DO-PROMPT ' + TOK + '\nboom final ' + TOK + '\n',
      };
      const { executar } = falso(resp);
      const e = lanca(() => cli.criarRevisorCli(executar, SEM_GER, arqTok)(PEDIDO, { tempoMs: 1000 }));
      const m = e ? String(e.message) : '';
      confere('TAG_DET: status 1 → mensagem traz o stdout (API Error: 401) e o fim do stderr (boom final)',
        /^CLI do revisor saiu com 1/.test(m) && m.includes('API Error: 401') && m.includes('boom final'), m);
      confere('TAG_DET: status 1 → sem a linha [pxpipe] warp (SEGREDO-DO-PROMPT) e sem o token',
        e instanceof Error && !m.includes('SEGREDO-DO-PROMPT') && !m.includes(TOK) && !/\n/.test(m), m);
    }
    {
      const err = Object.assign(new Error('spawnSync /usr/bin/unshare ETIMEDOUT'), { code: 'ETIMEDOUT' });
      const { executar } = falso({ error: err, status: null, signal: 'SIGKILL', stdout: '', stderr: 'primeira\nultima linha' });
      const e = lanca(() => cli.criarRevisorCli(executar, SEM_GER, arqTok)(PEDIDO, { tempoMs: 1000 }));
      const m = e ? String(e.message) : '';
      confere('TAG_DET: erro ETIMEDOUT → mensagem traz ETIMEDOUT e o stderr parcial (ultima linha)',
        /^CLI do revisor falhou: /.test(m) && m.includes('ETIMEDOUT') && m.includes('ultima linha') && m.includes('(vazio)'), m);
    }
  } finally {
    fs.rmSync(dirTok, { recursive: true, force: true });
  }
}

// --- Tarefa 7 (nuvem): marcador público REDE_AUTENTICA no arquivo do token ---
// Medido na nuvem: a rede do contêiner autentica sozinha, mas SÓ se o filho NÃO tiver CLAUDE_CODE_OAUTH_TOKEN
// (um valor falso dá 401). Arquivo = exatamente "REDE_AUTENTICA" (uma linha) → o filho roda SEM a variável,
// nem a herdada. Marcador com espaço → REVISOR INDISPONÍVEL (fail-closed). Outro conteúdo: como o item 4.
{
  confere('t7: marcador público é REDE_AUTENTICA', cli.MARCADOR_REDE === 'REDE_AUTENTICA', cli.MARCADOR_REDE);
  const dirM = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-marcador-'));
  const arqM = path.join(dirM, 'revisor.token');
  const okResp = () => ({ status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' });
  const tinha = Object.prototype.hasOwnProperty.call(process.env, 'CLAUDE_CODE_OAUTH_TOKEN');
  const antes = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const HERDADO = 'herdado-t7-' + require('crypto').randomBytes(8).toString('hex');
  const chama = () => { const f = falso(okResp()); const e = lanca(() => cli.criarRevisorCli(f.executar, SEM_GER, arqM)(PEDIDO, { tempoMs: 1000 })); return [e, f.visto]; };
  try {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = HERDADO; // simula a variável herdada do ambiente do balcão
    for (const [nome, conteudo] of [['sem fim de linha', 'REDE_AUTENTICA'], ['com um fim de linha', 'REDE_AUTENTICA\n']]) {
      fs.writeFileSync(arqM, conteudo, { mode: 0o600 });
      const [e, visto] = chama();
      confere('t7: marcador (' + nome + ') → filho SEM CLAUDE_CODE_OAUTH_TOKEN, mesmo herdada', e === null && visto.chamadas === 1 &&
        !Object.prototype.hasOwnProperty.call(visto.opcoes.env, 'CLAUDE_CODE_OAUTH_TOKEN'), e ? e.message : Object.keys(visto.opcoes.env || {}).filter(k => /OAUTH/.test(k)));
      confere('t7: marcador → process.env do balcão intocado', process.env.CLAUDE_CODE_OAUTH_TOKEN === HERDADO, null);
    }
    for (const [nome, conteudo] of [['espaço antes', ' REDE_AUTENTICA'], ['espaço depois', 'REDE_AUTENTICA \n'], ['minúsculas', 'rede_autentica'], ['dois fins de linha', 'REDE_AUTENTICA\n\n']]) {
      fs.writeFileSync(arqM, conteudo, { mode: 0o600 });
      const [e, visto] = chama();
      const recebeu = visto.opcoes && visto.opcoes.env ? visto.opcoes.env.CLAUDE_CODE_OAUTH_TOKEN : undefined;
      // Fail-closed: nunca roda sem a variável; ou recusa sem chamar, ou passa o conteúdo como token (como hoje).
      confere('t7: quase-marcador (' + nome + ') → não vira "rede autentica" (recusa ou passa token)',
        (e !== null && /REVISOR INDISPONÍVEL/.test(e.message) && visto.chamadas === 0) || (e === null && typeof recebeu === 'string' && recebeu !== HERDADO),
        [e && e.message, recebeu === HERDADO ? 'herdado' : recebeu]);
    }
    {
      const OUTRO = 'tok-t7-' + require('crypto').randomBytes(8).toString('hex');
      fs.writeFileSync(arqM, OUTRO + '\n', { mode: 0o600 });
      const [e, visto] = chama();
      confere('t7: outro token → filho recebe ESSE token (não o herdado)', e === null && visto.chamadas === 1 &&
        visto.opcoes.env.CLAUDE_CODE_OAUTH_TOKEN === OUTRO, e && e.message);
    }
    {
      // O marcador é público, não segredo: resposta que o cita não é "eco do token" e o texto não é redigido.
      fs.writeFileSync(arqM, 'REDE_AUTENTICA\n', { mode: 0o600 });
      const CITA = { ...OK, structured_output: { aprovado: true, motivos: ['o arquivo tem REDE_AUTENTICA'] } };
      const f = falso({ status: 0, signal: null, stdout: JSON.stringify(CITA), stderr: '' });
      let r = null; const e = lanca(() => { r = cli.criarRevisorCli(f.executar, SEM_GER, arqM)(PEDIDO, { tempoMs: 1000 }); });
      confere('t7: marcador + resposta que cita REDE_AUTENTICA → aceita', e === null && r && JSON.stringify(r).includes('REDE_AUTENTICA'), e && e.message);
      confere('t7: semToken com o marcador não redige o texto', cli.semToken('x REDE_AUTENTICA y', cli.MARCADOR_REDE) === 'x REDE_AUTENTICA y', cli.semToken('x REDE_AUTENTICA y', cli.MARCADOR_REDE));
    }
    {
      fs.writeFileSync(arqM, '', { mode: 0o600 });
      const [e, visto] = chama();
      confere('t7: arquivo vazio → REVISOR INDISPONÍVEL sem chamar o CLI', e !== null && /REVISOR INDISPONÍVEL/.test(e.message) && visto.chamadas === 0, e && e.message);
    }
  } finally {
    if (tinha) process.env.CLAUDE_CODE_OAUTH_TOKEN = antes; else delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    fs.rmSync(dirM, { recursive: true, force: true });
  }
}

// --- Régua nova, item 5: proxy do revisor (PR #4 7556088790) ---
// /etc/balcao/revisor.proxy (aqui, caminho injetado) é lido NA HORA de cada chamada: uma linha, trim, casando
// EXATAMENTE http://host:porta. Válido → HTTPS_PROXY e HTTP_PROXY SÓ no env do filho. Ausente → roda como antes.
// Existe mas inválido/ilegível → lança (REVISOR INDISPONÍVEL) sem chamar o CLI.
{
  confere('item 5: caminho padrão do proxy é /etc/balcao/revisor.proxy', cli.PROXY_REVISOR === '/etc/balcao/revisor.proxy', cli.PROXY_REVISOR);
  const dirP = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-proxy-'));
  const arqProxy = path.join(dirP, 'revisor.proxy');
  const semTok = path.join(dirP, 'nao-existe', 'revisor.token');
  const HOST = 'proxy-item5-' + require('crypto').randomBytes(6).toString('hex') + '.internal';
  const PROXY = 'http://' + HOST + ':3128';
  const CHAVES = ['HTTPS_PROXY', 'HTTP_PROXY'];
  const antes = Object.fromEntries(CHAVES.map(k => [k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined]));
  const okResp = () => ({ status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' });
  const rodar = (executar, arq) => lanca(() => cli.criarRevisorCli(executar, SEM_GER, semTok, arq)(PEDIDO, { tempoMs: 1000 }));
  try {
    fs.writeFileSync(arqProxy, '  ' + PROXY + '  \n', { mode: 0o644 });
    {
      const { visto, executar } = falso(okResp());
      const r = rodar(executar, arqProxy);
      confere('item 5: proxy válido → o filho recebe HTTPS_PROXY e HTTP_PROXY (uma linha, trim)', r === null && visto.chamadas === 1 &&
        visto.opcoes.env && visto.opcoes.env.HTTPS_PROXY === PROXY && visto.opcoes.env.HTTP_PROXY === PROXY, r && r.message);
      confere('item 5: process.env do balcão continua sem o proxy', CHAVES.every(k => process.env[k] === antes[k]) &&
        !Object.values(process.env).some(v => String(v).includes(HOST)), CHAVES.map(k => process.env[k]));
    }
    {
      // Lido NA HORA: trocar o arquivo entre chamadas troca o proxy do filho, sem recriar o revisor.
      const vistos = [];
      const rev = cli.criarRevisorCli((a, b, o) => { vistos.push(o.env.HTTPS_PROXY); return okResp(); }, SEM_GER, semTok, arqProxy);
      rev(PEDIDO, { tempoMs: 1000 });
      fs.writeFileSync(arqProxy, 'http://outro.' + HOST + ':8080\n');
      rev(PEDIDO, { tempoMs: 1000 });
      confere('item 5: o proxy é lido a cada chamada (troca no arquivo vale na próxima)',
        vistos[0] === PROXY && vistos[1] === 'http://outro.' + HOST + ':8080', vistos);
    }
    {
      // Sem o arquivo (nuvem) → roda como antes: o env do filho é o herdado, sem nada vindo do arquivo.
      const { visto, executar } = falso(okResp());
      const r = rodar(executar, path.join(dirP, 'nao-existe', 'revisor.proxy'));
      confere('item 5: sem o arquivo do proxy → roda como antes', r === null && visto.chamadas === 1 &&
        CHAVES.every(k => visto.opcoes.env[k] === antes[k]), r && r.message);
    }
    // Existe mas fora do formato exato (ou ilegível) → indisponível, sem chamar o CLI, motivo dito, sem o valor.
    const casos = [
      ['com caminho', 'http://x:1/a'], ['socks5', 'socks5://' + HOST + ':1080'], ['com usuário e senha', 'http://u:p@' + HOST + ':1'],
      ['duas linhas', PROXY + '\n' + PROXY + '\n'], ['vazio', ''], ['só espaços', '  \n'], ['https', 'https://' + HOST + ':443'],
      ['sem porta', 'http://' + HOST], ['porta com 6 dígitos', 'http://' + HOST + ':123456'], ['maiúsculas', 'http://PROXY.local:3128'],
      ['barra final', 'http://' + HOST + ':3128/'], ['com espaço no meio', 'http://' + HOST + ' :3128'],
    ];
    for (const [nome, conteudo] of casos) {
      fs.rmSync(arqProxy, { recursive: true, force: true });
      fs.writeFileSync(arqProxy, conteudo);
      const { visto, executar } = falso(okResp());
      const e = rodar(executar, arqProxy);
      confere('item 5: proxy ' + nome + ' → REVISOR INDISPONÍVEL sem chamar o CLI, motivo dito',
        e instanceof Error && visto.chamadas === 0 && /REVISOR INDISPONÍVEL/.test(e.message) && /proxy/.test(e.message) &&
        !e.message.includes('u:p@'), [e && e.message, visto.chamadas]);
    }
    {
      fs.rmSync(arqProxy, { recursive: true, force: true }); fs.mkdirSync(arqProxy);
      const { visto, executar } = falso(okResp());
      const e = rodar(executar, arqProxy);
      confere('item 5: proxy ilegível (é diretório) → REVISOR INDISPONÍVEL sem chamar o CLI',
        e instanceof Error && visto.chamadas === 0 && /REVISOR INDISPONÍVEL/.test(e.message) && /proxy/.test(e.message), [e && e.message, visto.chamadas]);
    }
  } finally {
    fs.rmSync(dirP, { recursive: true, force: true });
  }
}

// --- TAG_CA: CA do proxy da nuvem no env do filho ---
// Medido (fichas, nuvem): /usr/local/bin/claude-comprimido ANTIGO, sem a linha que exporta NODE_EXTRA_CA_CERTS; o balcão
// não traz a variável, o Pxpipe que o revisor sobe nasce sem ela e devolve 502 em tudo ("CLI do revisor saiu com 1").
// O kit se basta: env do filho sem a variável (ou vazia) + bundle legível (aqui, caminho injetado) → a variável entra SÓ
// na cópia do filho. Já dada → mantém. Bundle ausente → não põe. process.env do balcão nunca é tocado.
{
  confere('CA: caminho padrão do bundle é /root/.ccr/ca-bundle.crt', cli.CA_REVISOR === '/root/.ccr/ca-bundle.crt', cli.CA_REVISOR);
  const K = 'NODE_EXTRA_CA_CERTS';
  const tem = () => Object.prototype.hasOwnProperty.call(process.env, K);
  const tinha = tem();
  const antes = process.env[K];
  const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-ca-'));
  const arqCa = path.join(dirC, 'ca-bundle.crt');
  const semTok = path.join(dirC, 'nao-existe', 'revisor.token');
  const semProxy = path.join(dirC, 'nao-existe', 'revisor.proxy');
  const okResp = () => ({ status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' });
  const rodar = (arq) => {
    const { visto, executar } = falso(okResp());
    const r = lanca(() => cli.criarRevisorCli(executar, SEM_GER, semTok, semProxy, arq)(PEDIDO, { tempoMs: 1000 }));
    return { r, visto, env: (visto.opcoes && visto.opcoes.env) || {} };
  };
  try {
    fs.writeFileSync(arqCa, '-----BEGIN CERTIFICATE-----\nfalso\n-----END CERTIFICATE-----\n', { mode: 0o644 });
    delete process.env[K];
    {
      const { r, visto, env } = rodar(arqCa);
      confere('CA (a): bundle legível e env sem a variável → filho recebe NODE_EXTRA_CA_CERTS = caminho',
        r === null && visto.chamadas === 1 && env[K] === arqCa, [r && r.message, env[K]]);
      confere('CA (d): process.env do balcão continua sem a variável', !tem(), process.env[K]);
    }
    process.env[K] = '';
    {
      const { r, env } = rodar(arqCa);
      confere('CA (a): variável vazia conta como ausente → filho recebe o caminho', r === null && env[K] === arqCa, [r && r.message, env[K]]);
      confere('CA (d): process.env do balcão continua com a variável vazia', process.env[K] === '', process.env[K]);
    }
    const DADO = path.join(dirC, 'outro-ca.pem');
    process.env[K] = DADO;
    {
      const { r, env } = rodar(arqCa);
      confere('CA (b): env já com a variável → o filho mantém o valor dado', r === null && env[K] === DADO, [r && r.message, env[K]]);
      confere('CA (d): process.env do balcão mantém o valor dado', process.env[K] === DADO, process.env[K]);
    }
    delete process.env[K];
    {
      const { r, visto, env } = rodar(path.join(dirC, 'nao-existe.crt'));
      confere('CA (c): bundle ausente → não põe a variável (roda como antes)',
        r === null && visto.chamadas === 1 && !Object.prototype.hasOwnProperty.call(env, K), [r && r.message, env[K]]);
    }
    {
      const { r, env } = rodar(dirC);
      confere('CA (c): bundle que é diretório → não põe a variável', r === null && !Object.prototype.hasOwnProperty.call(env, K), [r && r.message, env[K]]);
      confere('CA (d): process.env do balcão continua sem a variável', !tem(), process.env[K]);
    }
  } finally {
    if (tinha) process.env[K] = antes; else delete process.env[K];
    fs.rmSync(dirC, { recursive: true, force: true });
  }
}

// AJEF 2: o CLI do revisor roda fora do laço de eventos do balcão:
// executarAssincrono tem o contrato do spawnSync (status, signal, stdout, stderr, error; timeout com killSignal;
// maxBuffer; input pelo stdin) mas devolve uma promessa.
(async () => {
  const BASE = { encoding: 'utf8', killSignal: 'SIGKILL', maxBuffer: 1024, cwd: os.tmpdir(), env: { PATH: '/usr/bin:/bin' } };
  const ex = cli.executarAssincrono;
  confere('executarAssincrono existe', typeof ex === 'function');
  if (typeof ex === 'function') {
    let tique = false; setTimeout(() => { tique = true; }, 50);
    const r = await ex('/bin/sh', ['-c', 'sleep 0.3; cat; echo fim >&2; exit 3'], Object.assign({ input: 'olá', timeout: 5000 }, BASE));
    confere('assíncrono: stdin, stdout, stderr e status como no spawnSync', !r.error && r.status === 3 && r.signal === null &&
      r.stdout === 'olá' && r.stderr === 'fim\n', r);
    confere('assíncrono: não trava o laço de eventos', tique);
    let t = Date.now();
    const r2 = await ex('/bin/sh', ['-c', 'sleep 5'], Object.assign({ timeout: 200 }, BASE));
    confere('assíncrono: prazo mata com SIGKILL e devolve error (ETIMEDOUT)', r2.error && r2.error.code === 'ETIMEDOUT' &&
      r2.signal === 'SIGKILL' && Date.now() - t < 2000, { e: r2.error && r2.error.code, s: r2.signal, ms: Date.now() - t });
    const r4 = await ex('/bin/sh', ['-c', 'head -c 5000 /dev/zero; sleep 5'], Object.assign({ timeout: 5000 }, BASE));
    confere('assíncrono: saída acima do maxBuffer mata e devolve error', r4.error && r4.signal === 'SIGKILL', { e: r4.error && r4.error.message, s: r4.signal });
    const r5 = await ex('/caminho/que/nao/existe', [], Object.assign({ timeout: 5000 }, BASE));
    confere('assíncrono: erro de spawn vira error (não lança)', r5.error && r5.error.code === 'ENOENT', r5.error && r5.error.code);
  }
  // Quem ignora o SIGTERM recebe SIGKILL depois de matarApos.
  const t6 = Date.now(), r6 = await ex('/bin/sh', ['-c', 'trap "" TERM; sleep 4; sleep 4'], Object.assign({}, BASE, { timeout: 200, killSignal: 'SIGTERM', matarApos: 300 }));
  confere('assincrono: SIGTERM ignorado vira SIGKILL depois de matarApos', r6.signal === 'SIGKILL' && r6.error && r6.error.code === 'ETIMEDOUT' && Date.now() - t6 < 3000, { s: r6.signal, ms: Date.now() - t6 });
  // criarRevisorCli com um executor que devolve promessa: devolve promessa e só apaga o cwd depois da
  // resposta; as regras de resposta (status, JSON, token) são as mesmas.
  {
    const { visto, executar } = falso(Promise.resolve({ status: 0, signal: null, stdout: JSON.stringify(OK), stderr: '' }));
    let p; try { p = cli.criarRevisorCli(executar, SEM_GER)(PEDIDO, { tempoMs: 1234 }); } catch (e) { p = e; }
    confere('executor assíncrono → revisorReal devolve promessa', !!p && typeof p.then === 'function', typeof p);
    const v = await Promise.resolve(p).catch(e => e);
    confere('executor assíncrono → JSON do envelope', JSON.stringify(v) === JSON.stringify(OK), String(v));
    confere('executor assíncrono → cwd apagado depois da resposta', visto.cwdVazio && !fs.existsSync(visto.opcoes.cwd), visto.opcoes.cwd);
    let p2; try { p2 = cli.criarRevisorCli(falso(Promise.resolve({ status: 7, signal: null, stdout: '', stderr: '' })).executar, SEM_GER)(PEDIDO, { tempoMs: 1000 }); } catch (e) { p2 = Promise.reject(e); }
    const e2 = await Promise.resolve(p2).then(() => null, e => e);
    confere('executor assíncrono → status != 0 rejeita', e2 && /saiu com 7/.test(e2.message), e2 && e2.message);
  }
  if (falhas) { console.log('FALHOU (' + falhas + ')'); process.exit(1); }
  console.log('TODOS_OK');
})();
