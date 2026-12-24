'use strict';
// Passo 9 do desenho, com o AJUSTE DE DECISÃO: o revisor real chama o CLI já instalado (sem chave de API, sem HTTPS).
//   claude-comprimido -p --model claude-opus-5-5 --effort high --tools "" --strict-mcp-config
//     --mcp-config '{"mcpServers":{}}' --setting-sources "" --system-prompt <prompt fixo> --json-schema <schema>
//     --output-format json --no-session-persistence
// - Caminho absoluto fixo: nada vem do PATH nem de variável de ambiente (não existe jeito de trocar o revisor).
// - O pedido (dados do autor entre delimitadores com nonce) vai por stdin; o prompt de sistema fixo vai em --system-prompt.
// - cwd = diretório temporário vazio (mktemp), apagado sempre ao final: o filho não vê o projeto.
// - HOME é mantido (o env do balcão é herdado): o CLI autentica pelo HOME/ambiente do dono, e sem isso não responde.
//   O isolamento do projeto vem do cwd vazio, de --setting-sources "" (nenhum settings de usuário/projeto/local),
//   --strict-mcp-config + MCP vazio e --tools "" (nenhuma ferramenta). Sem --bare: ele exigiria chave de API.
// - Prazo: timeout do spawnSync = prazo do balcão, morte por SIGKILL.
// - Qualquer falha (erro de spawn, prazo, sinal, status != 0, saída não-JSON) LANÇA; o balcão trata como "indisponível".
// - Item 2: se a config gerenciada (/etc/claude-code) existe, o CLI roda sob `unshare --mount`, com um tmpfs vazio e
//   somente-leitura montado sobre ela DENTRO do namespace do revisor (o balcão e o agente continuam vendo a pasta).
//   unshare/mount/sh vêm de pastas fixas do sistema. Faltando algum, ou se o unshare/mount falhar: LANÇA
//   (→ REVISOR INDISPONÍVEL); o CLI nunca roda sem o isolamento. Sem a pasta: roda direto, como antes.
// - Ao subir, a produção confere cada flag em `<CLI> --help` (conferirCli): faltando alguma, o posto recusa subir.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const CLI_REVISOR = '/usr/local/bin/claude-comprimido';
const MODELO_REVISOR = 'claude-opus-5-5';
const SCHEMA_REVISOR = {
  type: 'object',
  properties: {
    aprovado: { type: 'boolean' },
    motivos: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 300 } },
    // R1 (AJDR): pontos numerados pela ordem; o autor vê só o texto dos bloqueantes.
    pontos: {
      type: 'array', maxItems: 10,
      items: {
        type: 'object',
        // R3 (AJDR): mantem = número do ponto discordado (recusa anterior) que o revisor mantém.
        properties: { tipo: { type: 'string', enum: ['bloqueante', 'nit'] }, texto: { type: 'string', minLength: 1, maxLength: 200 }, mantem: { type: 'integer', minimum: 1, maximum: 10 } },
        required: ['tipo', 'texto'],
        additionalProperties: false,
      },
    },
  },
  required: ['aprovado', 'motivos', 'pontos'],
  additionalProperties: false,
};
// AJPLANO (B): schema do revisor do PLANO (pedido.tipo === 'plano').
const SCHEMA_PLANO = {
  type: 'object',
  properties: {
    veredito: { type: 'string', enum: ['aprova', 'reprova', 'fora_do_plano_mestre'] },
    motivos: { type: 'array', items: { type: 'string', maxLength: 300 }, maxItems: 10 },
  },
  required: ['veredito', 'motivos'], additionalProperties: false };
const FLAGS_USADAS = ['--print', '--model', '--effort', '--tools', '--strict-mcp-config', '--mcp-config',
  '--setting-sources', '--system-prompt', '--json-schema', '--output-format', '--no-session-persistence'];
const MAX_SAIDA = 1024 * 1024;
const DIR_GERENCIADA = '/etc/claude-code';
const PASTAS_SISTEMA = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
// Monta o tmpfs sobre a pasta e só então executa o CLI; se a montagem falhar, sai com 97 sem executar nada.
const SCRIPT_ISOLAR = 'm="$1"; d="$2"; shift 2; "$m" -t tmpfs -o ro,mode=0555,size=4k balcao-vazio "$d" || exit 97; exec "$@"';

function binarioDoSistema(nome) {
  for (const d of PASTAS_SISTEMA) {
    const c = path.join(d, nome);
    try { const st = fs.statSync(c); if (st.isFile() && (st.mode & 0o111)) return c; } catch (e) { /* tenta a próxima */ }
  }
  return undefined;
}

function isolamentoPadrao() {
  return { gerenciada: DIR_GERENCIADA, unshare: binarioDoSistema('unshare'), mount: binarioDoSistema('mount'), sh: binarioDoSistema('sh') };
}

// Devolve [arquivo, args] da chamada: direta sem a pasta gerenciada; sob unshare com ela. Lança se não dá para isolar.
function comandoRevisor(iso, args) {
  if (!fs.existsSync(iso.gerenciada)) return [CLI_REVISOR, args];
  for (const b of ['unshare', 'mount', 'sh'])
    if (typeof iso[b] !== 'string' || !path.isAbsolute(iso[b]))
      throw new Error('config gerenciada presente e sem ' + b + ' para isolar o revisor');
  return [iso.unshare, ['--mount', iso.sh, '-c', SCRIPT_ISOLAR, 'balcao-revisor', iso.mount, iso.gerenciada, CLI_REVISOR, ...args]];
}

function argsRevisor(sistema, schema = SCHEMA_REVISOR) {
  return ['-p', '--model', MODELO_REVISOR, '--effort', 'high', '--tools', '', '--strict-mcp-config',
    '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--system-prompt', sistema,
    '--json-schema', JSON.stringify(schema), '--output-format', 'json', '--no-session-persistence'];
}

// Flags que não aparecem como opção no texto do --help (início de linha de opção, não menção dentro de outra).
function flagsAusentes(help) {
  const texto = String(help || '');
  return FLAGS_USADAS.filter(f => !new RegExp('^\\s*(?:-\\w, )?' + f.replace(/-/g, '\\-') + '(?=[\\s<=]|$)', 'm').test(texto));
}

function conferirCli(executar) {
  const r = executar(CLI_REVISOR, ['--help'], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: MAX_SAIDA });
  if (r.error) throw new Error('CLI do revisor não roda: ' + String(r.error.message).slice(0, 200));
  if (r.status !== 0) throw new Error('CLI do revisor: --help saiu com ' + r.status + ' ' + String(r.signal || ''));
  return flagsAusentes(r.stdout);
}

// Régua nova, item 4 (PR #4 7547171162): token do revisor. Lido NA HORA de cada chamada (uma linha, trim).
// Não existe → null: roda como antes, com o login do próprio CLI (na nuvem não há /etc/balcao). Existe mas
// vazio/ilegível/com mais de uma linha → lança REVISOR INDISPONÍVEL (falha fechado), com o motivo e nunca o valor.
const TOKEN_REVISOR = '/etc/balcao/revisor.token';
// Tarefa 7 (nuvem): o arquivo com EXATAMENTE "REDE_AUTENTICA" (uma linha) não é segredo, é um marcador público.
// Medido na nuvem: a rede do contêiner autentica sozinha, mas só se o filho NÃO tiver CLAUDE_CODE_OAUTH_TOKEN
// (valor falso → 401). Com o marcador o filho roda sem a variável, nem a herdada. No PC isso não abre nada:
// sem token e sem rede que autentique, a chamada falha → revisor indisponível → GREEN recusado (fail-closed).
const MARCADOR_REDE = 'REDE_AUTENTICA';
function lerToken(arq) {
  let bruto;
  try { bruto = fs.readFileSync(arq, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error('REVISOR INDISPONÍVEL: token do revisor ilegível (' + arq + ': ' + e.code + ')');
  }
  if (bruto === MARCADOR_REDE || bruto === MARCADOR_REDE + '\n') return MARCADOR_REDE;
  const token = bruto.trim();
  if (token === MARCADOR_REDE) throw new Error('REVISOR INDISPONÍVEL: marcador ' + MARCADOR_REDE + ' malformado, só ele numa linha (' + arq + ')');
  if (token === '') throw new Error('REVISOR INDISPONÍVEL: token do revisor vazio (' + arq + ')');
  if (/[\r\n]/.test(token)) throw new Error('REVISOR INDISPONÍVEL: token do revisor com mais de uma linha (' + arq + ')');
  return token;
}
// Tira o valor de qualquer texto que vá para mensagem de erro (e daí para log ou registro).
const semToken = (texto, token) => (token && token !== MARCADOR_REDE ? String(texto).split(token).join('[token]') : String(texto));

// TAG_DET: o que o CLI disse quando falhou — fim do stdout e do stderr, numa linha só, sem o token. Do stderr sai
// toda linha que começa com "[pxpipe] warp" (ela repete o prompt inteiro do sistema). Cada parte: últimos 300 chars.
const FIM_SAIDA = 300;
function fimSaida(texto, token, tirarWarp) {
  let linhas = semToken(texto == null ? '' : texto, token).split(/\r\n|\r|\n/);
  linhas = linhas.filter(l => l.trim() !== '' && !(tirarWarp && l.startsWith('[pxpipe] warp')));
  const s = linhas.join(' | ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(-FIM_SAIDA);
  return s.trim() === '' ? '(vazio)' : s;
}
const detalheCli = (r, token) => ' — saída: ' + fimSaida(r.stdout, token, false) + ' — erro: ' + fimSaida(r.stderr, token, true);

// Régua nova, item 5 (PR #4 7556088790): proxy do revisor. Na célula o balcão sobe via sudo (env_reset) e o CLI
// sem HTTPS_PROXY não passa pelo proxy do sbx (tls_untrusted_ca). Lido NA HORA de cada chamada (uma linha, trim).
// Não existe → null: roda como antes (nuvem). Existe → tem de casar EXATAMENTE http://host:porta (sem usuário/senha,
// sem caminho); senão lança REVISOR INDISPONÍVEL (falha fechado), com o motivo e sem o valor.
const PROXY_REVISOR = '/etc/balcao/revisor.proxy';
function lerProxy(arq) {
  let bruto;
  try { bruto = fs.readFileSync(arq, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error('REVISOR INDISPONÍVEL: proxy do revisor ilegível (' + arq + ': ' + e.code + ')');
  }
  const proxy = bruto.trim();
  if (!/^http:\/\/[a-z0-9.-]+:\d{1,5}$/.test(proxy))
    throw new Error('REVISOR INDISPONÍVEL: proxy do revisor fora do formato http://host:porta (' + arq + ')');
  return proxy;
}

// TAG_CA: CA do proxy da nuvem. Medido (fichas, nuvem): /usr/local/bin/claude-comprimido ANTIGO, sem a linha que exporta
// NODE_EXTRA_CA_CERTS; o balcão (servidor MCP) não traz a variável, o Pxpipe que o revisor sobe nasce sem ela e devolve
// 502 em tudo ("CLI do revisor saiu com 1"). Não controlamos o lançador, então o kit se basta: env do filho sem a variável
// (ou vazia) + este arquivo legível → a variável entra SÓ na cópia do filho. Já dada → mantém. Ausente → como antes.
const CA_REVISOR = '/root/.ccr/ca-bundle.crt';
function caLegivel(arq) {
  try { return fs.statSync(arq).isFile() && (fs.accessSync(arq, fs.constants.R_OK), true); } catch (e) { return false; }
}

function criarRevisorCli(executar, iso, arqToken, arqProxy, arqCa) {
  const isolamento = iso || isolamentoPadrao();
  const arqTok = arqToken || TOKEN_REVISOR;
  const arqProx = arqProxy || PROXY_REVISOR;
  const arqCaR = arqCa || CA_REVISOR;
  return function revisorReal(pedido, opcoes) {
    if (!pedido || typeof pedido.sistema !== 'string' || pedido.sistema === '' || typeof pedido.usuario !== 'string' || pedido.usuario === '')
      throw new Error('pedido ao revisor inválido');
    const tempoMs = opcoes && opcoes.tempoMs;
    if (!Number.isInteger(tempoMs) || tempoMs <= 0) throw new Error('prazo do revisor inválido');
    const [arq, args] = comandoRevisor(isolamento, argsRevisor(pedido.sistema, pedido.tipo === 'plano' ? SCHEMA_PLANO : SCHEMA_REVISOR));
    const token = lerToken(arqTok);
    // Único uso de process.env: base do env do filho (HOME para autenticar). O token entra SÓ nesta cópia;
    // o process.env do balcão não é tocado.
    const env = Object.assign({}, process.env, token === null || token === MARCADOR_REDE ? {} : { CLAUDE_CODE_OAUTH_TOKEN: token });
    if (token === MARCADOR_REDE) delete env.CLAUDE_CODE_OAUTH_TOKEN; // marcador: nem a variável herdada vai ao filho
    // Item 5: o proxy também entra SÓ nesta cópia (nunca no process.env nem no env do agente).
    const proxy = lerProxy(arqProx);
    if (proxy !== null) Object.assign(env, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy });
    if (!env.NODE_EXTRA_CA_CERTS && caLegivel(arqCaR)) env.NODE_EXTRA_CA_CERTS = arqCaR; // TAG_CA: só nesta cópia
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-revisor-'));
    const apaga = () => {
      fs.rmSync(cwd, { recursive: true, force: true });
    };
    const trata = r => {
      if (r.error) throw new Error('CLI do revisor falhou: ' + semToken(r.error.message, token).slice(0, 200) + detalheCli(r, token));
      if (r.status !== 0) throw new Error('CLI do revisor saiu com ' + r.status + ' ' + String(r.signal || '') + detalheCli(r, token));
      // Resposta que ecoa o token não vira resposta bruta (o balcão grava a resposta em resposta_bruta): falha fechado.
      const segredo = token === MARCADOR_REDE ? null : token; // o marcador é público, não segredo
      if (segredo !== null && String(r.stdout).includes(segredo)) throw new Error('CLI do revisor devolveu o token na saída; resposta descartada');
      try { return JSON.parse(r.stdout); } catch (e) { throw new Error(semToken(e.message, token).slice(0, 200)); }
    };
    let r;
    try {
      r = executar(arq, args, {
        cwd, input: pedido.usuario, encoding: 'utf8', timeout: tempoMs, killSignal: 'SIGKILL', maxBuffer: MAX_SAIDA, env,
      });
    } catch (e) { apaga(); throw e; }
    // AJEF 2: executor assíncrono (produção) → a resposta vem numa promessa e o cwd só sai depois dela.
    // As regras da resposta são as mesmas.
    if (r && typeof r.then === 'function') return r.then(x => { try { return trata(x); } finally { apaga(); } }, e => { apaga(); throw e; });
    try { return trata(r); } finally { apaga(); }
  };
}

// AJEF 2: o contrato do spawnSync (status, signal, stdout, stderr, error; timeout com killSignal; maxBuffer; input
// pelo stdin), mas numa promessa: o filho roda fora do laço do balcão.
// Nunca rejeita: falha de spawn vira `error`, como no spawnSync.
function executarAssincrono(arq, args, op) {
  return new Promise(resolve => {
    let filho, erro = null, feito = false, tam = 0, prazo = null, fatal = null;
    const saida = [], erros = [], extra = [];
    const texto = b => (op.encoding ? Buffer.concat(b).toString(op.encoding) : Buffer.concat(b));
    const fim = (status, signal) => {
      if (feito) return; feito = true;
      clearTimeout(prazo); clearTimeout(fatal);
      resolve({ status, signal, stdout: texto(saida), stderr: texto(erros), fd3: op.fd3 === 'pipe' ? texto(extra) : undefined, error: erro || undefined });
    };
    const mata = e => { if (!erro) erro = e; try { filho.kill(op.killSignal || 'SIGTERM'); } catch (x) {}
      if (op.matarApos && !fatal) fatal = setTimeout(() => { try { filho.kill('SIGKILL'); } catch (x) {} }, op.matarApos); };
    // AJ4B.4: op.fd3 = 'pipe' (lido como fd3 no resultado) ou um fd herdado pelo filho como 3.
    const stdio = op.fd3 === undefined ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', op.fd3];
    try { filho = spawn(arq, args, { cwd: op.cwd, env: op.env, stdio }); }
    catch (e) { erro = e; return fim(null, null); }
    filho.on('error', e => { if (!erro) erro = e; if (filho.pid === undefined) fim(null, null); });
    // Morto por prazo/maxBuffer: responde na saída do processo, sem esperar neto que segure o pipe.
    filho.on('exit', (status, signal) => { if (erro) fim(status, signal); });
    filho.on('close', fim);
    const junta = lista => d => {
      tam += d.length;
      if (op.maxBuffer && tam > op.maxBuffer) mata(Object.assign(new Error('spawn ' + arq + ' ENOBUFS'), { code: 'ENOBUFS' }));
      else lista.push(d);
    };
    filho.stdout.on('data', junta(saida)); filho.stderr.on('data', junta(erros));
    if (op.fd3 === 'pipe') filho.stdio[3].on('data', junta(extra));
    if (op.timeout) prazo = setTimeout(() => mata(Object.assign(new Error('spawn ' + arq + ' ETIMEDOUT'), { code: 'ETIMEDOUT' })), op.timeout);
    filho.stdin.on('error', () => {}); // o filho pode sair sem ler tudo (EPIPE): o resultado vem do status
    filho.stdin.end(op.input === undefined ? '' : op.input);
  });
}

module.exports = { executarAssincrono, CLI_REVISOR, DIR_GERENCIADA, TOKEN_REVISOR, MARCADOR_REDE, lerToken, PROXY_REVISOR, lerProxy, CA_REVISOR, semToken, MODELO_REVISOR, SCHEMA_REVISOR, SCHEMA_PLANO, FLAGS_USADAS, argsRevisor, flagsAusentes, conferirCli, criarRevisorCli };
