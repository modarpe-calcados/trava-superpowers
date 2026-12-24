'use strict';
// Testes da barreira `entregar` (A4.1): `node tools/balcao.js --entregar --projeto <nome> --head <sha>`.
// Roda como root. Mesmo estilo de despacho.test.js: tudo em pastas temporárias, nada em /etc, /srv, /var/lib reais.
// Uso: node tools/entregar.test.js → imprime TODOS_OK e sai 0, ou FALHOU e sai 1.
const { spawn } = require('child_process');
const { spawnSync } = require('./prazo_teste'); // AJ-SAB: prazo estourado imprime FALHA-PRAZO
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVIDOR = path.join(__dirname, 'balcao.js');
let falhas = 0;
// SO_PROVA=provaDecidir roda só a decisão comum (v10 D3/D4): iteração rápida e sabotagens.
const SO = process.env.SO_PROVA;
const confere = (nome, ok, extra) => {
  if (ok) return;
  falhas++;
  console.log('FALHOU: ' + nome + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra)));
};
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'entregar-test-'));
fs.chmodSync(base, 0o755);

// Roda o entregar com argv cru (sem o "node tools/balcao.js" na frente) e devolve { rc, saida }.
const entregar = (argv, { servidor = SERVIDOR, env = {} } = {}) => {
  const r = spawnSync(process.execPath, [servidor, ...argv], { encoding: 'utf8', timeout: 60000,
    env: { PATH: process.env.PATH, ...env }, input: '' });
  return { rc: r.status, saida: (r.stdout || '') + (r.stderr || '') };
};
const HEAD_OK = 'a'.repeat(40);
// HOSTLIMPO: o registro padrão de produção. A suíte só LÊ esta pasta (para provar que não a tocou).
const ENTREGAS_HOST = '/var/lib/balcao-entregas';
const estadoEntregasHost = () => {
  const st = a => { try { const s = fs.lstatSync(a); return [s.ino, s.mode, s.size, s.mtimeMs, s.ctimeMs].join(':'); } catch (e) { return e.code; } };
  let nomes = [];
  try { nomes = fs.readdirSync(ENTREGAS_HOST).sort(); } catch (e) { /* ausente: st() já diz */ }
  return JSON.stringify([st(ENTREGAS_HOST), ...nomes.map(n => n + '=' + st(path.join(ENTREGAS_HOST, n)))]);
};
const dormir = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// A4.1.10: outro processo segura o lock exclusivo `arq` (flock) por `ms` — como o entregar ou um registrar faria.
// `-o`: só o flock guarda o fd; solta() mata o flock e o lock cai na hora. Devolve quando o lock já está tomado.
function segurarTrava(arq, ms) {
  const fd = fs.openSync(arq, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600); fs.closeSync(fd);
  fs.chmodSync(arq, 0o600);
  const marca = arq + '.tomada-' + crypto.randomBytes(4).toString('hex');
  const proc = spawn('flock', ['-x', '-o', arq, 'sh', '-c', 'touch "$0"; sleep "$1"', marca, String(ms / 1000)], { stdio: 'ignore' });
  for (let i = 0; i < 500 && !fs.existsSync(marca); i++) dormir(20);
  if (!fs.existsSync(marca)) throw new Error('segurarTrava: o flock não tomou ' + arq);
  fs.rmSync(marca, { force: true });
  return { solta: () => { try { proc.kill('SIGKILL'); } catch (e) {} } };
}
// O lock está livre agora? (sonda sem criar o arquivo: só se ele existe). 75 = ocupado.
const travaOcupada = arq => fs.existsSync(arq) && spawnSync('flock', ['-n', '-E', '75', arq, 'true']).status === 75;

// v10 D3: porta_skill_aceita.mjs ao lado do balcão, com o stopLimpo de verdade.
function copiaPortaSkill(t) {
  fs.mkdirSync(path.join(t, 'porta'), { recursive: true, mode: 0o755 });
  fs.copyFileSync(path.join(__dirname, 'porta', 'porta_skill_aceita.mjs'), path.join(t, 'porta', 'porta_skill_aceita.mjs'));
}
// Conversa de uma sessão com a verification-before-completion concluída em `ms` (null = nunca).
function conversa(arq, ms) {
  const linha = (tipo, bloco) => JSON.stringify({ type: tipo, isSidechain: false, timestamp: new Date(ms).toISOString(), message: { role: tipo, content: [bloco] } }) + '\n';
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  fs.writeFileSync(arq, ms === null ? '' : linha('assistant', { type: 'tool_use', id: 'toolu_verif', name: 'Skill', input: { skill: 'superpowers:verification-before-completion' } }) +
    linha('user', { type: 'tool_result', tool_use_id: 'toolu_verif', content: 'ok' }));
}
// ---------- projetos temporários ----------
// Configs em <base>/projetos (BALCAO_PROJETOS, só vale com a marca de modo de teste ao lado do balcao.js).
const PROJETOS = path.join(base, 'projetos');
fs.mkdirSync(PROJETOS, { mode: 0o755 });
const ENV_BASE = { BALCAO_PROJETOS: PROJETOS };
const ARQUIVOS_BALCAO = ['balcao.js', 'entregar.js', 'revisor_resposta.js', 'revisor_pedido.js',
  'revisor_prompt.md', 'verificar_revisao.js', 'revisor_cli.js', 'despacho.js', 'config_projeto.mjs'];
// HIGIENE-GIT-2: o git dos repositórios de teste não lê a config global nem a de sistema do host (commit.gpgsign com
// assinador externo, filtros, hooks): o teste não depende da máquina nem paga a assinatura em cada commit.
const ENV_GIT_TESTE = () => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
const gitEm = raiz => (...a) => {
  const r = spawnSync('git', ['-C', raiz, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', env: ENV_GIT_TESTE() });
  if (r.status !== 0) throw new Error('git ' + a.join(' ') + ' rc=' + r.status + ' sinal=' + r.signal + ' :: ' + (r.error ? r.error.message : r.stderr));
  return r.stdout;
};
// HIGIENE-GIT: um comando git do teste que falha tem de derrubar o teste ali, com o stderr do git. Engolido, um commit
// que não aconteceu vira estado errado silencioso lá na frente (A4.1.9 intermitente, não reproduzido em 20 suítes).
{
  const d = fs.mkdtempSync(path.join(base, 'gitem-'));
  spawnSync('git', ['init', '-q', d]);
  let erro = null;
  try { gitEm(d)('rev-parse', '--verify', '-q', 'refs/heads/nao-existe'); } catch (e) { erro = e; }
  confere('HIGIENE-GIT gitEm lança quando o git falha', erro !== null && /rev-parse/.test(erro.message) && /rc=1/.test(erro.message),
    { erro: erro && erro.message });
  confere('HIGIENE-GIT gitEm devolve a saída quando o git passa', gitEm(d)('rev-parse', '--git-dir') === '.git\n');
}
// HIGIENE-GIT-3: "a ref existe?" é uma pergunta, não um comando: ref ausente é resposta (null), não exceção. Com o
// rev-parse --verify -q (rc 1 = ausente) pelo gitEm que lança, uma ref não criada derrubava a suíte antes da asserção
// (nenhuma linha FALHA → o sabotar.sh julgava INCONCLUSIVO "A4.1.9 ref não criada"). Falha real do git ainda lança.
// for-each-ref responde rc 0 com saída vazia quando a ref falta; o nome é casado por inteiro (o padrão do git também
// casaria refs "abaixo" dele).
const refEm = (git, ref) => {
  const linha = git('for-each-ref', '--format=%(refname) %(objectname)', ref).split('\n').find(l => l.startsWith(ref + ' '));
  return linha ? linha.slice(ref.length + 1) : null;
};
{
  const d = fs.mkdtempSync(path.join(base, 'gitem3-'));
  const git = gitEm(d);
  git('init', '-q', d);
  git('commit', '-q', '--allow-empty', '-m', 'x');
  const head = git('rev-parse', 'HEAD').trim();
  let ausente, erroAusente = null, erroRepo = null;
  try { ausente = refEm(git, 'refs/balcao/entregas/nao-existe'); } catch (e) { erroAusente = e; }
  confere('HIGIENE-GIT-3 refEm: ref ausente → null, sem exceção', erroAusente === null && ausente === null,
    { ausente, erro: erroAusente && erroAusente.message });
  git('update-ref', 'refs/balcao/entregas/existe', head);
  confere('HIGIENE-GIT-3 refEm: ref presente → o sha dela', refEm(git, 'refs/balcao/entregas/existe') === head);
  try { refEm(gitEm(path.join(d, 'nao-e-repo')), 'refs/balcao/entregas/existe'); } catch (e) { erroRepo = e; }
  confere('HIGIENE-GIT-3 refEm: falha real do git (fora de um repositório) ainda lança', erroRepo !== null && /rc=128/.test(erroRepo.message),
    { erro: erroRepo && erroRepo.message });
}
// HIGIENE-GIT-2: os repositórios de teste não dependem da config git do host (commit.gpgsign=true com um assinador
// externo). Com um HOME cuja config global assina por um programa que falha, o commit do teste tem de passar.
{
  const d = fs.mkdtempSync(path.join(base, 'gitem2-'));
  const home = path.join(d, 'home'), repo = path.join(d, 'repo');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.gitconfig'), '[commit]\n\tgpgsign = true\n[tag]\n\tgpgsign = true\n[gpg]\n\tformat = ssh\n' +
    '[gpg "ssh"]\n\tprogram = /bin/false\n[user]\n\tsigningkey = key::ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA\n');
  const antes = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
  let erro = null;
  try {
    process.env.HOME = home; delete process.env.GIT_CONFIG_GLOBAL;
    gitEm(d)('init', '-q', repo);
    gitEm(repo)('commit', '-q', '--allow-empty', '-m', 'x');
    gitEm(repo)('tag', '-a', '-m', 't', 't1');
  } catch (e) { erro = e; } finally {
    for (const [k, v] of Object.entries(antes)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  confere('HIGIENE-GIT-2 commit/tag do teste não dependem do assinador do host', erro === null, { erro: erro && erro.message });
}
const configDe = (raiz, extra = {}) => ({ esquema: 1, raiz, claude: '/usr/local/bin/claude', alvo: 'main',
  testes: { pasta: 'tests', padrao: '*.test.js' }, codigo: ['src'], teste: [fs.realpathSync(process.execPath)], ...extra });
function gravarConfig(nome, c) {
  const a = path.join(PROJETOS, nome + '.json');
  fs.writeFileSync(a, typeof c === 'string' ? c : JSON.stringify(c) + '\n'); fs.chownSync(a, 0, 0); fs.chmodSync(a, 0o644);
  return a;
}
const NEGADAS = ['Bash', 'PowerShell', 'Monitor', 'Write', 'Edit', 'NotebookEdit'];
const settingsOk = (deny = NEGADAS) => ({ permissions: { defaultMode: 'dontAsk', allow: ['Read', 'mcp__balcao'], deny: [...deny, 'Agent(remote)'] } });
// Repo git novo (branch main) com a cópia do balcão em tools/ (commitada: a árvore fica limpa) e config válida.
let numProjetos = 0;
// O --help do CLI real, lido uma vez: o --entregar também passa pela conferência das flags do CLI do revisor.
let HELP_CLI = null;
const helpCli = () => {
  if (HELP_CLI === null) HELP_CLI = spawnSync('/usr/local/bin/claude-comprimido', ['--help'], { encoding: 'utf8', timeout: 60000 }).stdout || '';
  return HELP_CLI;
};
function projeto({ config = {}, semConfig = false } = {}) {
  const nome = 'entrega-' + (++numProjetos);
  const raiz = fs.realpathSync(fs.mkdtempSync(path.join(base, 'repo-')));
  fs.chmodSync(raiz, 0o755);
  const git = gitEm(raiz);
  git('init', '-q', '-b', 'main');
  const t = path.join(raiz, 'tools');
  fs.mkdirSync(t, { mode: 0o755 });
  for (const f of ARQUIVOS_BALCAO) { fs.copyFileSync(path.join(__dirname, f), path.join(t, f)); fs.chmodSync(path.join(t, f), 0o755); }
  copiaPortaSkill(t);
  // A4.3 condição 10: o revisor da revisão final é o CLI fixo do revisor_cli.js. Só NESTA cópia o caminho fixo
  // aponta para um falso (como o T10 do balcão): aprova por padrão; com <cli>/reprova presente, reprova; com
  // <cli>/quebra presente, sai 7 (indisponível). Cada chamada grava o stdin (o pedido) em <cli>/chamadas/<n>.
  const cli = path.join(base, nome + '.cli');
  fs.mkdirSync(path.join(cli, 'chamadas'), { recursive: true }); fs.chmodSync(cli, 0o755);
  const falsoCli = path.join(cli, 'claude-falso.sh');
  const resp = ap => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'tool_use',
    modelUsage: { 'claude-opus-5-5': { inputTokens: 1, outputTokens: 1 } }, // v10 A: o revisor confere o modelo efetivo
    // AJDR R1: o schema do revisor (o mesmo da revisão final) exige `pontos`; recusa traz ao menos um bloqueante.
    structured_output: { aprovado: ap, motivos: ap ? [] : ['a branch faz mais do que a spec pede'],
      pontos: ap ? [] : [{ tipo: 'bloqueante', texto: 'a branch faz mais do que a spec pede' }] } });
  fs.writeFileSync(path.join(cli, 'help.txt'), helpCli());
  fs.writeFileSync(falsoCli, '#!/bin/bash\nD=' + cli + '\n' +
    'if [ "$1" = --help ]; then cat "$D/help.txt"; exit 0; fi\n' +
    'c="$D/chamadas/$(ls "$D/chamadas" | wc -l)"; cat > "$c"\n' +
    '[ -e "$D/quebra" ] && exit 7\n' +
    'if [ -e "$D/reprova" ]; then printf \'%s\' \'' + resp(false) + '\'; else printf \'%s\' \'' + resp(true) + '\'; fi\n', { mode: 0o755 });
  const cliCopia = path.join(t, 'revisor_cli.js');
  fs.writeFileSync(cliCopia, fs.readFileSync(cliCopia, 'utf8').split("'/usr/local/bin/claude-comprimido'").join(JSON.stringify(falsoCli)));
  fs.writeFileSync(path.join(t, 'balcao.modo-teste.json'), '{}\n'); fs.chmodSync(path.join(t, 'balcao.modo-teste.json'), 0o644);
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  if (!semConfig) gravarConfig(nome, configDe(raiz, config));
  const head = () => git('rev-parse', 'HEAD').trim();
  // managed-mcp de teste (BALCAO_MANAGED_MCP): por padrão registra ESTE balcão como `balcao`, com --projeto <nome>.
  const managedMcp = path.join(base, nome + '.managed-mcp.json');
  const entradaMcp = (extra = {}) => ({ command: 'sudo', args: ['-n', process.execPath, path.join(t, 'balcao.js'), '--projeto', nome], ...extra });
  const gravarMcp = c => { fs.writeFileSync(managedMcp, typeof c === 'string' ? c : JSON.stringify(c) + '\n'); fs.chownSync(managedMcp, 0, 0); fs.chmodSync(managedMcp, 0o644); };
  gravarMcp({ mcpServers: { balcao: entradaMcp() } });
  // managed-settings de teste (BALCAO_MANAGED_SETTINGS): por padrão nega as seis ferramentas da invariante.
  const managedSettings = path.join(base, nome + '.managed-settings.json');
  const gravarSettings = c => { fs.writeFileSync(managedSettings, typeof c === 'string' ? c : JSON.stringify(c) + '\n'); fs.chownSync(managedSettings, 0, 0); fs.chmodSync(managedSettings, 0o644); };
  gravarSettings(settingsOk());
  // Pareceres de teste (BALCAO_PARECERES): root 0700, como os do balcão.
  const pareceres = path.join(base, nome + '.pareceres');
  fs.mkdirSync(pareceres, { mode: 0o700 }); fs.chmodSync(pareceres, 0o700);
  // Registros de entrega de teste (BALCAO_ENTREGAS): não existe antes; o entregar cria.
  const entregas = path.join(base, nome + '.entregas');
  // Despachos de teste (BALCAO_DESPACHOS, A4.1.14): root 0700, com despachos/ e usados/ 0700, como os do despacho.js.
  const despachos = path.join(base, nome + '.despachos');
  for (const d of [despachos, path.join(despachos, 'despachos'), path.join(despachos, 'usados')]) { fs.mkdirSync(d, { mode: 0o700 }); fs.chmodSync(d, 0o700); }
  const envDe = (env = {}) => ({ ...ENV_BASE, BALCAO_MANAGED_MCP: managedMcp, BALCAO_MANAGED_SETTINGS: managedSettings, BALCAO_PARECERES: pareceres,
    BALCAO_ENTREGAS: entregas, BALCAO_DESPACHOS: despachos, ...env });
  const roda = (argv, env = {}) => entregar(argv, { servidor: path.join(t, 'balcao.js'), env: envDe(env) });
  const pedir = (h = head(), env = {}) => roda(['--entregar', '--projeto', nome, '--head', h], env);
  // O mesmo pedido em segundo plano: saída em <base>/<nome>.saida-N, rc em .rc-N quando terminar. Devolve { pronto, ler }.
  let numFundo = 0;
  const pedirNoFundo = (h = head(), env = {}) => {
    const n = ++numFundo, saida = path.join(base, nome + '.saida-' + n), rc = path.join(base, nome + '.rc-' + n);
    const out = fs.openSync(saida, 'w');
    spawn('sh', ['-c', '"$0" "$@"; echo $? > "' + rc + '.tmp" && mv "' + rc + '.tmp" "' + rc + '"', process.execPath, path.join(t, 'balcao.js'),
      '--entregar', '--projeto', nome, '--head', h], { stdio: ['ignore', out, out], env: { PATH: process.env.PATH, ...envDe(env) } });
    fs.closeSync(out);
    return { pronto: () => fs.existsSync(rc),
      ler: () => ({ rc: Number(fs.readFileSync(rc, 'utf8').trim()), saida: fs.readFileSync(saida, 'utf8') }) };
  };
  return { conversas: path.join(base, nome + '.conversas'), nome, raiz, t, cli, git, head, roda, pedir, pedirNoFundo, managedMcp, entradaMcp, gravarMcp, managedSettings, gravarSettings, pareceres, entregas, despachos };
}
const recusaDe = r => (/^ENTREGA_RECUSADA: (\S+) — /m.exec(r.saida) || [])[1] || null;
// Saiu no protocolo: recusa reconhecida (rc 1) ou ENTREGA_OK (rc 0, A4.1.9). Não vale erro solto.
// A4.1.13: linha de sucesso exata, nessa ordem e nada mais.
const RE_OK = /^ENTREGA_OK id=([0-9a-f]{64}) head=([0-9a-f]{40}) base=([0-9a-f]{40}) alvo=(\S+) registro_sha256=([0-9a-f]{64})\n?$/;
const okCampos = r => { const m = RE_OK.exec(r.saida); return m ? { id: m[1], head: m[2], base: m[3], alvo: m[4], registro: m[5] } : null; };
const noProtocolo = r => (r.rc !== 0 && recusaDe(r) !== null) || (r.rc === 0 && okCampos(r) !== null);
// Recusa com o token esperado: rc ≠ 0 e a linha "ENTREGA_RECUSADA: <token> — ...".
const recusou = (r, token) => r.rc !== 0 && r.rc !== null &&
  new RegExp('^ENTREGA_RECUSADA: ' + token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' — ', 'm').test(r.saida);

try {
  // ---------- A4.1.1: argv ----------
  if (!SO) {
    const casos = [
      ['sem --projeto', ['--entregar', '--head', HEAD_OK], 'projeto_ausente'],
      ['--projeto sem valor', ['--entregar', '--projeto'], 'projeto_ausente'],
      ['nome com barra', ['--entregar', '--projeto', '../x', '--head', HEAD_OK], 'projeto_invalido'],
      ['nome com maiúscula', ['--entregar', '--projeto', 'Loja', '--head', HEAD_OK], 'projeto_invalido'],
      ['nome vazio', ['--entregar', '--projeto', '', '--head', HEAD_OK], 'projeto_invalido'],
      ['sem --head', ['--entregar', '--projeto', 'loja'], 'head_ausente'],
      ['--head sem valor', ['--entregar', '--projeto', 'loja', '--head'], 'head_ausente'],
      ['--head curto', ['--entregar', '--projeto', 'loja', '--head', 'abc123'], 'head_invalido'],
      ['--head maiúsculo', ['--entregar', '--projeto', 'loja', '--head', 'A'.repeat(40)], 'head_invalido'],
      ['--head 41', ['--entregar', '--projeto', 'loja', '--head', 'a'.repeat(41)], 'head_invalido'],
      ['--head ref', ['--entregar', '--projeto', 'loja', '--head', 'HEAD'], 'head_invalido'],
      ['ordem trocada', ['--entregar', '--head', HEAD_OK, '--projeto', 'loja'], 'argv_invalido'],
      ['argumento a mais', ['--entregar', '--projeto', 'loja', '--head', HEAD_OK, '--x'], 'argv_invalido'],
      ['--projeto repetido', ['--entregar', '--projeto', 'loja', '--projeto', 'loja', '--head', HEAD_OK], 'argv_invalido'],
    ];
    // Numa cópia em modo de teste, com entregas/config temporários: se uma sabotagem do lerArgv deixar o
    // pedido passar, ele trava e falha dentro da pasta de teste, e nunca em /var/lib/balcao-entregas do host
    // (o tools/balcao.js sem a marca ignora BALCAO_ENTREGAS e cairia no padrão de produção).
    const pa = projeto();
    const hostAntes = estadoEntregasHost();
    for (const [nome, argv, token] of casos) {
      const r = pa.roda(argv);
      confere('A4.1.1 argv: ' + nome + ' → ' + token, recusou(r, token), r);
    }
    const hostDepois = estadoEntregasHost();
    confere('A4.1.1 argv: nada criado nem mexido em ' + ENTREGAS_HOST + ' (o registro padrão de produção)',
      hostDepois === hostAntes, { antes: hostAntes, depois: hostDepois });
  }

  // ---------- A4.1.2: config (validador do A3, sem alterar) + raiz = repo + alvo ----------
  if (!SO) {
    const configRecusada = (nome, r, token) => confere('A4.1.2 config: ' + nome + ' → config — ' + token,
      r.rc !== 0 && r.rc !== null && new RegExp('^ENTREGA_RECUSADA: config — ' + token + '\\b', 'm').test(r.saida), r);
    const p = projeto({ semConfig: true });
    configRecusada('sem arquivo de config', p.pedir(), 'config_ausente');
    gravarConfig(p.nome, '{"esquema":1,');
    configRecusada('JSON quebrado', p.pedir(), 'config_invalida');
    const semAlvo = configDe(p.raiz); delete semAlvo.alvo;
    gravarConfig(p.nome, semAlvo);
    configRecusada('sem o campo alvo', p.pedir(), 'config_invalida');
    gravarConfig(p.nome, configDe(p.raiz, { alvo: '-main' }));
    configRecusada('alvo que não é branch válida', p.pedir(), 'config_invalida');
    const outro = fs.mkdtempSync(path.join(base, 'outra-raiz-'));
    gravarConfig(p.nome, configDe(outro));
    configRecusada('raiz de outra pasta', p.pedir(), 'raiz_divergente');
    const cfgDono = gravarConfig(p.nome, configDe(p.raiz)); fs.chownSync(cfgDono, 1, 1);
    configRecusada('config sem dono root', p.pedir(), 'config_dono');
    // Controle: config válida passa desta condição (a recusa, se houver, é de outra).
    gravarConfig(p.nome, configDe(p.raiz));
    const r = p.pedir();
    confere('A4.1.2 config válida não recusa por config', r.rc !== null && recusaDe(r) !== 'config' && noProtocolo(r), r);
  }

  // ---------- A4.1.3: managed-mcp registra ESTE balcão como `balcao` (achado 3 da SP) ----------
  if (!SO) {
    const p = projeto();
    const nomeRecusado = (nome, r) => confere('A4.1.3 managed-mcp: ' + nome + ' → servidor_nome', recusou(r, 'servidor_nome'), r);
    const ok = p.entradaMcp();
    fs.rmSync(p.managedMcp);
    nomeRecusado('arquivo ausente', p.pedir());
    p.gravarMcp('{"mcpServers":');
    nomeRecusado('JSON quebrado', p.pedir());
    p.gravarMcp({ mcpServers: { 'balcao-loja': ok } });
    nomeRecusado('registrado com outro nome', p.pedir());
    p.gravarMcp({ mcpServers: { balcao: 'x' } });
    nomeRecusado('entrada balcao não é objeto', p.pedir());
    p.gravarMcp({ mcpServers: { balcao: p.entradaMcp({ args: ['-n', process.execPath, path.join(p.t, 'balcao.js')] }) } });
    nomeRecusado('sem --projeto', p.pedir());
    p.gravarMcp({ mcpServers: { balcao: p.entradaMcp({ args: ['-n', process.execPath, path.join(p.t, 'balcao.js'), '--projeto', 'outro'] }) } });
    nomeRecusado('--projeto de outro projeto', p.pedir());
    const outro = path.join(base, 'outro-balcao.js'); fs.writeFileSync(outro, '');
    p.gravarMcp({ mcpServers: { balcao: p.entradaMcp({ args: ['-n', process.execPath, outro, '--projeto', p.nome] }) } });
    nomeRecusado('aponta para outro balcao.js', p.pedir());
    p.gravarMcp({ mcpServers: { balcao: { command: outro, args: ['--projeto', p.nome] } } });
    nomeRecusado('outro programa com --projeto <nome>', p.pedir());
    p.gravarMcp({ mcpServers: { balcao: ok } }); fs.chownSync(p.managedMcp, 1, 1);
    nomeRecusado('managed-mcp sem dono root', p.pedir());
    p.gravarMcp({ mcpServers: { balcao: ok } }); fs.chmodSync(p.managedMcp, 0o666);
    nomeRecusado('managed-mcp gravável por outros', p.pedir());
    // Controle: registro certo passa desta condição.
    p.gravarMcp({ mcpServers: { balcao: ok, outro: { command: 'x' } } });
    const r = p.pedir();
    confere('A4.1.3 managed-mcp certo não recusa por servidor_nome', noProtocolo(r) && recusaDe(r) !== 'servidor_nome' && recusaDe(r) !== 'config', r);
  }

  // ---------- A4.1.4: managed-settings nega as seis ferramentas (invariante) ----------
  if (!SO) {
    const p = projeto();
    const negRecusada = (nome, r) => confere('A4.1.4 managed-settings: ' + nome + ' → invariante_negacoes', recusou(r, 'invariante_negacoes'), r);
    for (const f of NEGADAS) {
      p.gravarSettings(settingsOk(NEGADAS.filter(x => x !== f)));
      negRecusada('sem negar ' + f, p.pedir());
      p.gravarSettings(settingsOk(NEGADAS.map(x => x === f ? f + '(git:*)' : x)));
      negRecusada(f + ' negado só em parte (' + f + '(git:*))', p.pedir());
    }
    fs.rmSync(p.managedSettings);
    negRecusada('arquivo ausente', p.pedir());
    p.gravarSettings('{"permissions":');
    negRecusada('JSON quebrado', p.pedir());
    p.gravarSettings({ deny: NEGADAS });
    negRecusada('deny fora de permissions', p.pedir());
    p.gravarSettings({ permissions: { deny: NEGADAS.join(',') } });
    negRecusada('deny não é lista', p.pedir());
    p.gravarSettings(settingsOk()); fs.chownSync(p.managedSettings, 1, 1);
    negRecusada('managed-settings sem dono root', p.pedir());
    p.gravarSettings(settingsOk()); fs.chmodSync(p.managedSettings, 0o646);
    negRecusada('managed-settings gravável por outros', p.pedir());
    p.gravarSettings(settingsOk());
    const r = p.pedir();
    confere('A4.1.4 managed-settings certo não recusa por invariante_negacoes',
      noProtocolo(r) && !['invariante_negacoes', 'servidor_nome', 'config'].includes(recusaDe(r)), r);
  }

  // ---------- A4.1.5: --head = HEAD do repo e árvore de trabalho limpa ----------
  if (!SO) {
    const p = projeto();
    const headRecusado = (nome, r) => confere('A4.1.5 head: ' + nome + ' → head_divergente', recusou(r, 'head_divergente'), r);
    const antigo = p.head();
    fs.writeFileSync(path.join(p.raiz, 'a.txt'), '1\n'); p.git('add', 'a.txt'); p.git('commit', '-q', '-m', 'c2');
    headRecusado('--head é commit antigo', p.pedir(antigo));
    headRecusado('--head inexistente', p.pedir('0123456789abcdef0123456789abcdef01234567'));
    fs.writeFileSync(path.join(p.raiz, 'a.txt'), '2\n');
    headRecusado('arquivo rastreado modificado', p.pedir());
    p.git('add', 'a.txt');
    headRecusado('mudança só no índice', p.pedir());
    p.git('reset', '-q', '--hard');
    fs.writeFileSync(path.join(p.raiz, 'novo.txt'), 'x\n');
    headRecusado('arquivo não rastreado', p.pedir());
    fs.rmSync(path.join(p.raiz, 'novo.txt'));
    const r = p.pedir();
    confere('A4.1.5 HEAD certo e árvore limpa não recusa por head_divergente',
      noProtocolo(r) && !['head_divergente', 'invariante_negacoes', 'servidor_nome', 'config'].includes(recusaDe(r)), r);
  }

  // ---------- LIVRES item 2 (unidade): conferirLivres — as três condições, inclusive as que o validador da config já
  // barra antes (componente reservado, código/testes, docs/planos): o helper não pode depender só dele ----------
  if (!SO) {
    const { conferirLivres } = require(path.join(__dirname, 'entregar.js'));
    const P = ['docs/specs/**', 'src/**', 'docs/**', 'wrangler*.toml'];
    const R = ['src', 'tests'];
    const um = (caminho, tipo = 'arquivo') => conferirLivres(P, [{ caminho, tipo }], R);
    const ruim = (rot, caminho, motivo, tipo) => { const r = um(caminho, tipo); confere('LIVRES 2 conferirLivres: ' + rot + ' → ' + motivo, r.length === 1 && r[0] === JSON.stringify(caminho) + ' (' + motivo + ')', r); };
    confere('LIVRES 2 conferirLivres: arquivo que casa → livre', um('docs/specs/a.md').length === 0 && um('wrangler.dev.toml').length === 0, null);
    confere('LIVRES 2 conferirLivres: remoção de rastreado que casa → livre', um('docs/specs/a.md', 'removido').length === 0, null);
    ruim('fora dos padrões', 'solto.txt', 'não casa nenhum livre');
    ruim('glob de raiz não desce em pasta', 'a/wrangler.toml', 'não casa nenhum livre');
    { const r = conferirLivres(['docs/specs/**'], [{ caminho: 'docs/specsX/a.md', tipo: 'arquivo' }], R);
      confere('LIVRES 2 conferirLivres: docs/specs/** não casa docs/specsX/a.md (prefixo sem a barra)', r.length === 1 && /não casa nenhum livre/.test(r[0]), r); }
    ruim('symlink/pasta', 'docs/specs/l.md', 'não é arquivo regular', 'outro');
    ruim('componente reservado', 'docs/specs/.claude/s.json', 'reservado');
    ruim('docs/planos', 'docs/planos/p.md', 'reservado');
    ruim('pasta de código', 'src/x.md', 'reservado');
    ruim('extensão executável', 'docs/specs/x.sh', 'executável');
    ruim('caractere de controle', 'docs/specs/a\nb.md', 'nome com caractere de controle');
  }

  // ---------- LIVRES item 2: com `livres` na config, as mudanças fora de HEAD viram um commit LIVRES antes de seguir ----------
  // Todas livres → o balcão commita "LIVRES" (caminhos no corpo) e segue com esse HEAD; se uma condição depois recusar,
  // o commit é desfeito e os livres voltam pendentes (o HEAD continua o que o operador conhece). Qualquer uma fora dos
  // livres → recusa fora_dos_livres citando o caminho, nada commitado.
  if (!SO) {
    const p = projeto({ config: { livres: ['docs/specs/**', 'wrangler*.toml'] } });
    const st = () => p.git('status', '--porcelain', '--untracked-files=all');
    const commitouLivres = () => /commit: LIVRES/.test(p.git('reflog', '-n', '20'));
    fs.mkdirSync(path.join(p.raiz, 'docs/specs'), { recursive: true });
    fs.writeFileSync(path.join(p.raiz, 'docs/specs/a.md'), 'a\n'); fs.writeFileSync(path.join(p.raiz, 'wrangler.toml'), 'name = "x"\n');
    const h0 = p.head();
    const ruins = [
      ['não casa livre', 'solto.txt', a => fs.writeFileSync(a, 'x\n')],
      ['symlink num livre', 'docs/specs/l.md', a => fs.symlinkSync('/etc/passwd', a)],
      ['executável num livre', 'docs/specs/x.sh', a => fs.writeFileSync(a, 'echo\n')],
    ];
    for (const [rot, rel, faz] of ruins) {
      const a = path.join(p.raiz, rel);
      faz(a);
      const st0 = st();
      const r = p.pedir(h0);
      confere('LIVRES 2 entregar: ' + rot + ' → fora_dos_livres citando ' + rel + ', nada commitado',
        // (.sh numa pasta livre: o validador da config já recusa — pasta livre com executável — antes de olhar a árvore)
        (recusou(r, 'fora_dos_livres') && r.saida.includes(rel) || /\.sh$/.test(rel) && recusou(r, 'config') && /caminho_proibido/.test(r.saida)) &&
        p.head() === h0 && st() === st0 && !commitouLivres(), r);
      fs.rmSync(a);
    }
    const st0 = st();
    const r = p.pedir(h0);
    confere('LIVRES 2 entregar: livres bons → commit LIVRES feito e, com a recusa seguinte, desfeito (HEAD e livres como antes)',
      noProtocolo(r) && !['head_divergente', 'fora_dos_livres'].includes(recusaDe(r)) && commitouLivres() && p.head() === h0 && st() === st0, r);
  }

  // ---------- A4.1.6: BASE = ponta da branch `alvo` da config; BASE ancestral de HEAD ----------
  if (!SO) {
    const baseRecusada = (nome, r) => confere('A4.1.6 base: ' + nome + ' → base_divergente', recusou(r, 'base_divergente'), r);
    const commitEm = (p, arq) => { fs.writeFileSync(path.join(p.raiz, arq), arq + '\n'); p.git('add', arq); p.git('commit', '-q', '-m', arq); };
    {
      const p = projeto({ config: { alvo: 'entrega' } });
      baseRecusada('branch alvo inexistente', p.pedir());
      p.git('tag', 'entrega');
      baseRecusada('alvo existe só como tag', p.pedir());
    }
    {
      const p = projeto();
      p.git('checkout', '-q', '-b', 'trabalho'); commitEm(p, 'f1.txt');
      p.git('checkout', '-q', 'main'); commitEm(p, 'm1.txt');
      p.git('checkout', '-q', 'trabalho');
      baseRecusada('alvo andou e não é ancestral de HEAD', p.pedir());
      p.git('checkout', '-q', 'main'); p.git('reset', '-q', '--hard', 'HEAD~1'); p.git('checkout', '-q', 'trabalho');
      const r = p.pedir();
      confere('A4.1.6 alvo ancestral de HEAD não recusa por base_divergente',
        noProtocolo(r) && !['base_divergente', 'head_divergente', 'invariante_negacoes', 'servidor_nome', 'config'].includes(recusaDe(r)), r);
    }
  }

  // ---------- A4.1.7: todo commit de BASE..HEAD é RED/GREEN do balcão com trailers Sessao/Despacho ----------
  corpo: {
    const sha = t => crypto.createHash('sha256').update(t).digest('hex');
    const ANTES = ['config', 'servidor_nome', 'invariante_negacoes', 'head_divergente', 'base_divergente', 'commit_sem_sessao', 'commit_estranho'];
    // Despacho novo a cada chamada sem `d` (um despacho só vale para UM commit, A4.1.14).
    let numDespacho = 0;
    const novoDespacho = () => 'toolu_01Auto' + (++numDespacho);
    const tr = (s = 'sessao-a', d = novoDespacho()) => 'Sessao: ' + s + '\nDespacho: ' + d;
    // usados/<d>.json como o consumirDespacho deixa (A2): arquivo do root 0600 com tool_use_id, session_id e tool_name.
    const FERRAMENTA = { RED: 'mcp__balcao__registrar_red', GREEN: 'mcp__balcao__registrar_green', PLANO: 'mcp__balcao__registrar_plano',
      COBERTURA: 'mcp__balcao__registrar_cobertura' };
    const gravarUsado = (p, d, reg) => {
      const a = path.join(p.despachos, 'usados', d + '.json');
      fs.writeFileSync(a, (typeof reg === 'string' ? reg : JSON.stringify(reg)) + '\n'); fs.chownSync(a, 0, 0); fs.chmodSync(a, 0o600);
      return a;
    };
    const grava = (p, arqs) => { for (const [a, c] of Object.entries(arqs)) { fs.mkdirSync(path.dirname(path.join(p.raiz, a)), { recursive: true }); fs.writeFileSync(path.join(p.raiz, a), c); } p.git('add', '-A'); };
    // commit(): grava também o usados/<d>.json do despacho dos trailers (tool_name pelo assunto RED/GREEN), salvo
    // `usado: false` (despacho inexistente) ou `usado: fn(reg)` (mexe no registro antes de gravar).
    const commit = (p, msg, { usado } = {}) => {
      const l = msg.split('\n'), ms = /^Sessao: (.*)$/.exec(l[l.length - 2] || ''), md = /^Despacho: (toolu_[A-Za-z0-9]+)$/.exec(l[l.length - 1] || '');
      if (ms && md && usado !== false) {
        const falada = path.join(p.conversas, ms[1] + '.jsonl');
        if (!fs.existsSync(falada)) conversa(falada, Date.now() + 3600e3);
        const reg = { tool_use_id: md[1], session_id: ms[1], transcript_path: falada, tool_name: FERRAMENTA[/^GREEN: /.test(l[0]) ? 'GREEN' : /^PLANO: /.test(l[0]) ? 'PLANO' : /^COBERTURA: /.test(l[0]) ? 'COBERTURA' : 'RED'] };
        if (typeof usado === 'function') usado(reg);
        gravarUsado(p, md[1], reg);
      }
      return p.git('commit', '-q', '--allow-empty', '-m', msg);
    };
    // Formatos exatos do balcao.js (registrar_red / registrar_green).
    const red = (p, teste = 'tests/a.test.js', conteudo = 'require("assert")(1)\n', { trailers = tr(), extra = {}, hash = sha(conteudo), usado } = {}) => {
      grava(p, { [teste]: conteudo, ...extra }); commit(p, 'RED: ' + teste + ' sha256=' + hash + '\n\n' + trailers, { usado });
    };
    // GREEN com parecer no formato do balcão (passo 8): registro em <pareceres>/<H>.json, H = sha256(canônico).
    // `adultera(reg)` mexe no registro antes do hash; `depois(arq)` mexe no arquivo já gravado.
    const { canonico, DIFF_SRC } = require('./verificar_revisao');
    const green = (p, teste = 'tests/a.test.js', arqs = { 'src/a.js': 'x\n' },
      { trailers = tr(), lista = Object.keys(arqs), marca = '', adultera = () => {}, depois = () => {}, hashTrailer, usado } = {}) => {
      grava(p, arqs);
      let conteudoTeste = ''; try { conteudoTeste = fs.readFileSync(path.join(p.raiz, teste), 'utf8'); } catch (e) {}
      const reg = {
        red_commit: p.git('rev-parse', 'HEAD').trim(), teste_sha256: sha(conteudoTeste),
        diff_sha256: sha(p.git(...DIFF_SRC, '--cached', 'HEAD', '--', 'src')),
        arquivos_sha256: Object.fromEntries(lista.map(a => { try { return [a, sha(fs.readFileSync(path.join(p.raiz, a), 'utf8'))]; } catch (e) { return [a, '']; } })),
        modelo: 'claude-opus-5-5', prompt_sha256: sha(fs.readFileSync(path.join(p.t, 'revisor_prompt.md'), 'utf8')),
        resposta_bruta: { result: 'APROVADO', modelUsage: { 'claude-opus-5-5': { inputTokens: 1 } } }, aprovado: true, data: new Date().toISOString(),
      };
      adultera(reg);
      const H = sha(canonico(reg)), arq = path.join(p.pareceres, H + '.json');
      fs.writeFileSync(arq, canonico(reg), { mode: 0o600 });
      depois(arq);
      commit(p, 'GREEN: ' + teste + ' <- ' + lista.join(',') + marca + '\n\nRevisao: aprovado sha256=' + (hashTrailer || H) +
        '\nRevisao-Modelo: claude-opus-5-5\n' + trailers, { usado });
      return p.git('rev-parse', 'HEAD').trim();
    };
    const caso = (nome, token, montar, opcoes = {}) => {
      const p = projeto(opcoes);
      if (opcoes.antes) opcoes.antes(p);
      p.git('checkout', '-q', '-b', 'trabalho');
      montar(p);
      const r = p.pedir();
      confere('A4.1.7 commits: ' + nome + ' → ' + token, recusou(r, token), r);
    };
    // Trailers.
    caso('commit comum sem trailers', 'commit_sem_sessao', p => { grava(p, { 'src/a.js': '1\n' }); commit(p, 'feat: a'); });
    caso('RED sem Despacho', 'commit_sem_sessao', p => red(p, undefined, undefined, { trailers: 'Sessao: sessao-a' }));
    caso('RED sem Sessao', 'commit_sem_sessao', p => red(p, undefined, undefined, { trailers: 'Despacho: toolu_01Aaa' }));
    caso('Sessao inválida', 'commit_sem_sessao', p => red(p, undefined, undefined, { trailers: tr('sessao/a') }));
    // Id fora da regex do A2, mas com usados/<id>.json certo e o par RED/GREEN completo: só a regex pode recusar
    // (sem o registro, o A4.1.14 recusaria com o mesmo token e a regex ficaria sem teste).
    const idInvalido = id => p => {
      gravarUsado(p, id, { tool_use_id: id, session_id: 'sessao-a', tool_name: FERRAMENTA.RED });
      red(p, undefined, undefined, { trailers: tr('sessao-a', id) }); green(p);
    };
    caso('Despacho inválido', 'commit_sem_sessao', idInvalido('toolu_'));
    caso('Despacho com prefixo errado', 'commit_sem_sessao', idInvalido('call_01Aaa'));
    caso('Sessao duplicada', 'commit_sem_sessao', p => red(p, undefined, undefined, { trailers: 'Sessao: outra\n' + tr() }));
    caso('trailers fora do fim', 'commit_sem_sessao', p => red(p, undefined, undefined, { trailers: tr() + '\nObs: x' }));
    caso('GREEN sem Sessao', 'commit_sem_sessao', p => { red(p); green(p, undefined, undefined, { trailers: 'Despacho: toolu_01Bbb' }); });
    // Forma e pares.
    caso('assunto livre com trailers válidos', 'commit_estranho', p => { grava(p, { 'src/a.js': '1\n' }); commit(p, 'feat: a\n\n' + tr()); });
    caso('TENTATIVA legado', 'commit_estranho', p => commit(p, 'TENTATIVA: tests/a.test.js n=1\n\n' + tr()));
    caso('RED sem GREEN no fim', 'commit_estranho', p => red(p));
    caso('RED seguido de RED', 'commit_estranho', p => { red(p); red(p, 'tests/b.test.js'); green(p, 'tests/b.test.js'); });
    caso('GREEN sem RED antes', 'commit_estranho', p => green(p));
    caso('GREEN de outro teste', 'commit_estranho', p => { red(p); green(p, 'tests/b.test.js'); });
    caso('RED com sha256 que não bate', 'commit_estranho', p => { red(p, undefined, undefined, { hash: sha('outro') }); green(p); });
    caso('RED que também toca src/', 'commit_estranho', p => { red(p, undefined, undefined, { extra: { 'src/a.js': '1\n' } }); green(p, undefined, { 'src/a.js': '2\n' }); });
    caso('RED que altera teste existente', 'commit_estranho', p => { red(p); green(p); }, { antes: p => grava(p, { 'tests/a.test.js': 'velho\n' }) || commit(p, 'base 2') });
    caso('RED com teste fora da pasta de testes', 'commit_estranho', p => { red(p, 'src/a.test.js'); green(p, 'src/a.test.js'); });
    caso('GREEN que mexe no teste', 'commit_estranho', p => { red(p); green(p, undefined, { 'src/a.js': 'x\n', 'tests/a.test.js': 'mudado\n' }, { lista: ['src/a.js'] }); });
    caso('GREEN com arquivo fora da lista', 'commit_estranho', p => { red(p); green(p, undefined, { 'src/a.js': 'x\n', 'src/b.js': 'y\n' }, { lista: ['src/a.js'] }); });
    caso('GREEN que lista arquivo não tocado', 'commit_estranho', p => { red(p); green(p, undefined, { 'src/a.js': 'x\n' }, { lista: ['src/a.js', 'src/b.js'] }); });
    caso('GREEN fora de config.codigo', 'commit_estranho', p => { red(p); green(p, undefined, { 'lib/a.js': 'x\n' }); });
    // Item 1: o sufixo antigo de ocultos (ocultos=n/n) não é mais forma do balcão.
    caso('GREEN com sufixo antigo de ocultos', 'commit_estranho', p => { red(p); green(p, undefined, undefined, { marca: ' ocultos=2/2' }); });
    caso('merge com trailers', 'commit_estranho', p => {
      red(p); green(p);
      p.git('checkout', '-q', '-b', 'lado', 'main'); grava(p, { 'src/z.js': 'z\n' }); commit(p, 'lado\n\n' + tr());
      p.git('checkout', '-q', 'trabalho'); p.git('merge', '-q', '--no-ff', '-m', 'merge\n\n' + tr(), 'lado');
    });
    caso('RED que também cria arquivo depois do teste', 'commit_estranho', p => { red(p, undefined, undefined, { extra: { 'tests/z.txt': 'z\n' } }); green(p); });
    caso('GREEN com segundo pai (merge forjado, árvore válida)', 'commit_estranho', p => {
      red(p);
      grava(p, { 'src/a.js': 'x\n' });
      const arvore = p.git('write-tree').trim();
      const msg = 'GREEN: tests/a.test.js <- src/a.js\n\nRevisao: aprovado sha256=' + 'a'.repeat(64) + '\nRevisao-Modelo: claude-opus-5-5\n' + tr('sessao-a', 'toolu_01Merge');
      gravarUsado(p, 'toolu_01Merge', { tool_use_id: 'toolu_01Merge', session_id: 'sessao-a', tool_name: FERRAMENTA.GREEN });
      const c = p.git('commit-tree', arvore, '-p', 'HEAD', '-p', 'main', '-m', msg).trim();
      p.git('update-ref', 'refs/heads/trabalho', c);
    });
    caso('nada a entregar (BASE = HEAD)', 'commit_estranho', () => {});
    // Controle: dois pares de sessões diferentes, formatos exatos.
    {
      const p = projeto();
      p.git('checkout', '-q', '-b', 'trabalho');
      red(p); green(p);
      red(p, 'tests/b.test.js', 'require("assert")(2)\n', { trailers: tr('sessao-b', 'toolu_01Ccc') });
      green(p, 'tests/b.test.js', { 'src/a.js': 'y\n', 'src/b.js': 'b\n' }, { trailers: tr('sessao-b', 'toolu_01Ddd') });
      const r = p.pedir();
      confere('A4.1.7 dois pares RED→GREEN do balcão não recusam por commit_*', noProtocolo(r) && !ANTES.includes(recusaDe(r)), r);
    }
    // ---------- A4.1.8: todo GREEN passa no verificar_revisao.js (--projeto, --modelo claude-opus-5-5, sha fixo) ----------
    const ANTES8 = [...ANTES, 'revisao_invalida'];
    const casoRev = (nome, montar, opcoes = {}) => {
      const p = projeto(opcoes);
      if (opcoes.antes) opcoes.antes(p);
      p.git('checkout', '-q', '-b', 'trabalho');
      const ruim = montar(p);
      const r = p.pedir();
      confere('A4.1.8 revisão: ' + nome + ' → revisao_invalida', recusou(r, 'revisao_invalida'), r);
      if (ruim) confere('A4.1.8 revisão: ' + nome + ' → a recusa nomeia o GREEN ' + ruim,
        new RegExp('^ENTREGA_RECUSADA: revisao_invalida — ' + ruim, 'm').test(r.saida), r);
    };
    casoRev('trailer aponta parecer inexistente', p => { red(p); return green(p, undefined, undefined, { hashTrailer: 'b'.repeat(64) }); });
    casoRev('parecer adulterado depois de gravado', p => { red(p); return green(p, undefined, undefined, { depois: a => { const o = JSON.parse(fs.readFileSync(a, 'utf8')); o.data = '2000-01-01T00:00:00.000Z'; fs.writeFileSync(a, canonico(o)); } }); });
    casoRev('parecer não aprovado', p => { red(p); return green(p, undefined, undefined, { adultera: r => { r.aprovado = false; } }); });
    casoRev('parecer de outro modelo', p => { red(p); return green(p, undefined, undefined, { adultera: r => { r.modelo = 'claude-sonnet-5-5'; r.resposta_bruta.modelUsage = { 'claude-sonnet-5-5': {} }; } }); });
    casoRev('modelo efetivo a mais no modelUsage', p => { red(p); return green(p, undefined, undefined, { adultera: r => { r.resposta_bruta.modelUsage['claude-haiku-5-5'] = {}; } }); });
    casoRev('parecer com outro prompt', p => { red(p); return green(p, undefined, undefined, { adultera: r => { r.prompt_sha256 = sha('outro prompt'); } }); });
    casoRev('parecer de outro diff', p => { red(p); return green(p, undefined, undefined, { adultera: r => { r.diff_sha256 = sha('outro diff'); } }); });
    casoRev('parecer de outro RED', p => { red(p); return green(p, undefined, undefined, { adultera: r => { r.red_commit = p.git('rev-parse', 'main').trim(); } }); });
    casoRev('segundo GREEN inválido (o primeiro vale)', p => {
      red(p); green(p);
      red(p, 'tests/b.test.js', 'require("assert")(2)\n');
      return green(p, 'tests/b.test.js', { 'src/b.js': 'b\n' }, { adultera: r => { r.aprovado = false; } });
    });
    casoRev('verificador com sha diferente do fixado', p => { red(p); green(p); },
      { antes: p => { fs.appendFileSync(path.join(p.t, 'verificar_revisao.js'), '// mexido\n'); p.git('add', '-A'); commit(p, 'verificador mexido'); } });
    {
      const p = projeto();
      p.git('checkout', '-q', '-b', 'trabalho');
      red(p); green(p);
      red(p, 'tests/b.test.js', 'require("assert")(2)\n', { trailers: tr('sessao-b', 'toolu_01Ccc') });
      green(p, 'tests/b.test.js', { 'src/a.js': 'y\n', 'src/b.js': 'b\n' }, { trailers: tr('sessao-b', 'toolu_01Ddd') });
      const r = p.pedir();
      confere('A4.1.8 dois GREENs com pareceres válidos não recusam por revisao_invalida', noProtocolo(r) && !ANTES8.includes(recusaDe(r)), r);
    }

    // ---------- A4.1.9: registro imutável + ref refs/balcao/entregas/<id> ----------
    // Projeto que passa nas condições 1–8: dois pares RED→GREEN de duas sessões.
    const honesto = () => {
      const p = projeto();
      p.git('checkout', '-q', '-b', 'trabalho');
      red(p, 'tests/a.test.js', 'require("assert")(1)\n', { trailers: tr('sessao-b', 'toolu_01Aaa') });
      green(p, 'tests/a.test.js', undefined, { trailers: tr('sessao-b', 'toolu_01Bbb') });
      red(p, 'tests/b.test.js', 'require("assert")(2)\n', { trailers: tr('sessao-a', 'toolu_01Ccc') });
      green(p, 'tests/b.test.js', { 'src/a.js': 'y\n', 'src/b.js': 'b\n' }, { trailers: tr('sessao-a', 'toolu_01Ddd') });
      return p;
    };
    // ---------- v10 D3/D4: decidir (Stop por sessão) e conferirProtecao (forma A ou B) ----------
    const provaDecidir = () => {
      const fala = (p, s) => path.join(p.conversas, s + '.jsonl');
      const semRegistro = p => !fs.existsSync(path.join(p.entregas, p.nome)) || !fs.readdirSync(path.join(p.entregas, p.nome)).some(a => a.endsWith('.json'));
      const semStop = (nome, p, sessao) => {
        const r = p.pedir();
        confere('v10 D3 ' + nome + ' → sem_verificacao', recusou(r, 'sem_verificacao') && r.saida.includes(sessao) && /Próximo passo: .*verification-before-completion/.test(r.saida) && semRegistro(p), r);
      };
      {
        const p = honesto();
        conversa(fala(p, 'sessao-a'), null);
        semStop('A sem verificação + B limpa', p, 'sessao-a');
        conversa(fala(p, 'sessao-a'), Date.now() - 3600e3);
        semStop('verificação anterior ao último trabalho', p, 'sessao-a');
        fs.rmSync(fala(p, 'sessao-a'));
        semStop('conversa sumiu', p, 'sessao-a');
        conversa(fala(p, 'sessao-a'), Date.now() + 3600e3);
        const r = p.pedir();
        confere('v10 D3 verificou depois do último trabalho → ENTREGA_OK', r.rc === 0 && okCampos(r) !== null, r);
      }
      {
        const p = honesto(), d = path.join(p.despachos, 'usados', 'toolu_01Bbb.json');
        const reg = JSON.parse(fs.readFileSync(d, 'utf8')); delete reg.transcript_path; fs.writeFileSync(d, JSON.stringify(reg) + '\n');
        semStop('despacho sem a conversa', p, 'sessao-b');
      }
      {
        const p = honesto();
        p.git('update-index', '--assume-unchanged', 'tools/porta/porta_skill_aceita.mjs');
        fs.writeFileSync(path.join(p.t, 'porta', 'porta_skill_aceita.mjs'), 'export const outra = 1\n');
        const r = p.pedir();
        confere('v10 D3 porta sem stopLimpo → recusa (falha fecha)', r.rc !== 0 && okCampos(r) === null && recusaDe(r) !== 'head_divergente' && semRegistro(p), r);
      }
      // Forma B: a config que o kit gera de verdade (gerar_trava), só com as pastas de teste somadas às de produção.
      const kit = path.join(__dirname, '..', 'kit_nuvem');
      const estadoDe = p => [p.entregas, p.despachos, p.pareceres, p.conversas];
      const protegida = (o, ps) => { for (const d of ps) { o.sandbox.filesystem.denyWrite.push(d); o.permissions.deny.push('Edit(/' + d + '/**)'); } return o; };
      const doKitCru = p => {
        const dest = path.join(base, p.nome + '.trava.json');
        const r = spawnSync('bash', ['-c', '. "$1"; gerar_trava "$2" "$3" "$4" "$5" "$6" "$7" "$8"', 'x', path.join(kit, 'instalar_nuvem.sh'), p.raiz, p.nome, '/home/user/kit', 'a'.repeat(40), dest,
          fs.realpathSync(process.execPath), path.join(PROJETOS, p.nome + '.json')], { encoding: 'utf8', env: { ...process.env, TRAVA_TESTE: '1', TRAVA_RAIZ_TESTE: base } });
        if (r.status !== 0) throw new Error('gerar_trava: ' + r.stdout + r.stderr);
        return JSON.parse(fs.readFileSync(dest, 'utf8'));
      };
      const doKit = p => protegida(doKitCru(p), estadoDe(p));
      // v10 integração: a config gerada SEM acréscimo nenhum protege as pastas de produção. O Edit do kit usa curinga
      // (//var/lib/balcao*/**), que vale dentro de um componente só e não protege vizinho.
      {
        const p = honesto(), { conferirProtecao } = require('./entregar'), so = path.join(base, p.nome + '.cru.json');
        const cfg = JSON.parse(fs.readFileSync(path.join(PROJETOS, p.nome + '.json'), 'utf8'));
        const da = (estado, muda = () => {}) => { const o = doKitCru(p); muda(o); fs.writeFileSync(so, JSON.stringify(o), { mode: 0o644 }); fs.chmodSync(so, 0o644);
          try { conferirProtecao({ managedSettings: so, balcaoJs: path.join(p.t, 'balcao.js'), estado }, cfg); return 'passou'; } catch (e) { return e.token + ' ' + (e.detalhe || e); } };
        const PROD = ['/var/lib/balcao-entregas', '/var/lib/balcao-sessoes', '/srv/balcao-pareceres/' + p.nome];
        confere('v10 D4 config do kit sem acréscimo protege as pastas de produção', da(PROD) === 'passou', da(PROD));
        const larga = o => o.sandbox.filesystem.denyWrite.push('/var/lib');
        for (const d of ['/var/lib/outra', '/var/lib/xbalcao-entregas', '/var/lib'])
          confere('v10 D4 curinga do Edit não protege ' + d, /^invariante_negacoes /.test(da([d], larga)), da([d], larga));
        const semBalcao = o => { o.permissions.deny = o.permissions.deny.filter(r => !r.includes('/var/lib/balcao')); };
        confere('v10 D4 curinga não atravessa pasta', /^invariante_negacoes /.test(da(['/var/lib/a/entregas'], o => { semBalcao(o); larga(o); o.permissions.deny.push('Edit(//var/lib*entregas/**)'); })), null);
        confere('v10 D4 sem a regra do Edit → recusa', /^invariante_negacoes /.test(da(PROD, semBalcao)), da(PROD, semBalcao));
      }
      {
        const p = honesto(), ok = doKit(p);
        p.gravarSettings(ok);
        let r = p.pedir();
        confere('v10 D4 config gerada pelo kit → ENTREGA_OK', r.rc === 0 && okCampos(r) !== null, r);
        // Caixa do PC (leitura de 23/12): pastas-mãe inteiras no denyWrite. Aqui /srv e a casa do operador são a pasta da suíte.
        const pc = JSON.parse(JSON.stringify(ok));
        pc.permissions.deny = ['Agent(isolation:remote)']; pc.sandbox.filesystem.denyWrite = [];
        p.gravarSettings(protegida(pc, [base, '/etc', '/opt', '/usr/local', '/var/lib/balcao']));
        r = p.pedir();
        confere('v10 D4 config da caixa do PC → ENTREGA_OK', r.rc === 0 && okCampos(r) !== null, r);
        // Conversa fora do que a config protege: o agente a escreveria.
        const aberta = JSON.parse(JSON.stringify(ok));
        aberta.sandbox.filesystem.denyWrite = aberta.sandbox.filesystem.denyWrite.filter(d => d !== p.conversas);
        p.gravarSettings(aberta);
        r = p.pedir();
        confere('v10 D4 pasta das conversas desprotegida → invariante_negacoes', recusou(r, 'invariante_negacoes') && r.saida.includes(p.conversas), r);
        // Cada exigência da forma B, sozinha, derruba (direto na função: a mesma que a entrega chama).
        const { conferirProtecao } = require('./entregar');
        const cfg = JSON.parse(fs.readFileSync(path.join(PROJETOS, p.nome + '.json'), 'utf8'));
        const deps = { managedSettings: p.managedSettings, balcaoJs: path.join(p.t, 'balcao.js'), estado: [p.entregas, p.despachos, p.pareceres] };
        const da = muda => { const o = JSON.parse(JSON.stringify(ok)); muda(o); p.gravarSettings(o); try { conferirProtecao(deps, cfg); return 'passou'; } catch (e) { return e.token || String(e); } };
        confere('v10 D4 controle: a config inteira passa', da(() => {}) === 'passou', da(() => {}));
        const pre = o => o.hooks.PreToolUse;
        // Os ganchos como o kit do PC os escreve: portas direto em /etc/claude-code, estado por variável e sudo no despacho.
        const doPc = o => { const [porta, desp] = pre(o)[0].hooks, stop = o.hooks.Stop[0].hooks[0], semPasta = h => { h.command = h.command.replace('/claude-code/porta/', '/claude-code/'); };
          [porta, stop, pre(o)[1].hooks[0]].forEach(semPasta); porta.command = 'PORTA_DESPACHOS=/var/lib/balcao-portas/despachos ' + porta.command;
          stop.command = 'PORTA_STOP_ESTADO=/var/lib/balcao-portas/stop ' + stop.command; desp.command = desp.command.replace('KILL 20 ', 'KILL 20 /usr/bin/sudo -n '); };
        confere('v10 M1 controle: os ganchos na forma do kit do PC passam', da(doPc) === 'passou', da(doPc));
        const tira = (l, x) => l.splice(l.indexOf(x), 1);
        const casos = {
          'sandbox desligado': o => { o.sandbox.enabled = false; }, 'sem failIfUnavailable': o => { delete o.sandbox.failIfUnavailable; },
          'escape permitido': o => { delete o.sandbox.allowUnsandboxedCommands; }, 'excludedCommands': o => { o.sandbox.excludedCommands = ['git']; },
          'ganchos não gerenciados': o => { delete o.allowManagedHooksOnly; }, 'regras não gerenciadas': o => { delete o.allowManagedPermissionRulesOnly; },
          'bypass permitido': o => { delete o.permissions.disableBypassPermissionsMode; }, 'ganchos desligados': o => { o.disableAllHooks = true; },
          'sem a porta': o => { pre(o)[0].hooks.shift(); }, 'sem o despacho': o => { pre(o)[0].hooks.pop(); },
          'despacho de outro balcão': o => { pre(o)[0].hooks[1].command = pre(o)[0].hooks[1].command.replace(p.raiz, '/tmp/outro'); },
          'porta fora do registrar_green': o => { pre(o)[0].matcher = pre(o)[0].matcher.split('|').filter(f => f !== 'mcp__balcao__registrar_green').join('|'); },
          'sem o gancho do Agent': o => { pre(o).splice(1, 1); }, 'sem o Stop': o => { delete o.hooks.Stop; },
        };
        // v10 M1: gancho com o nome certo que não barra nada, e o GitHub aberto ao Bash.
        const ganchos = { porta: o => pre(o)[0].hooks[0], despacho: o => pre(o)[0].hooks[1], Agent: o => pre(o)[1].hooks[0], Stop: o => o.hooks.Stop[0].hooks[0] };
        for (const [nome, g] of Object.entries(ganchos)) Object.assign(casos, {
          [nome + ' com || true']: o => { g(o).command = g(o).command.replace(/ \|\| .*/, ' || true'); }, [nome + ' sem || exit 2']: o => { g(o).command = g(o).command.replace(/ \|\| .*/, ''); },
          [nome + ' com comando a mais no fim']: o => { g(o).command += '; true'; }, [nome + ' com comando a mais no começo']: o => { g(o).command = 'exit 0; ' + g(o).command; },
          [nome + ' trocado por echo']: o => { g(o).command = 'echo ' + g(o).command; }, [nome + ' async']: o => { g(o).async = true; }, [nome + ' asyncRewake']: o => { g(o).asyncRewake = true; },
        });
        casos['Stop trocado por true porta_stop.mjs'] = o => { ganchos.Stop(o).command = 'true /etc/claude-code/porta/porta_stop.mjs'; };
        casos['sem deniedDomains'] = o => { delete o.sandbox.network.deniedDomains; };
        for (const d of ['github.com', '*.github.com']) casos['rede sem negar ' + d] = o => tira(o.sandbox.network.deniedDomains, d);
        for (const d of ['src', 'tests', '.git', 'tools'].map(x => path.join(p.raiz, x)).concat('/etc', p.entregas, p.despachos, p.pareceres)) {
          casos['denyWrite sem ' + path.basename(d)] = o => tira(o.sandbox.filesystem.denyWrite, d);
          casos['Edit liberado em ' + path.basename(d)] = o => tira(o.permissions.deny, 'Edit(/' + d + '/**)');
        }
        for (const [nome, muda] of Object.entries(casos)) { const v = da(muda); confere('v10 D4 ' + nome + ' → invariante_negacoes', v === 'invariante_negacoes', v); }
      }
    };
    // ---------- v10 D7: desde ----------
    const provaDesde = () => {
      const com = (desdeDe) => {
        const p = projeto(); p.git('checkout', '-q', '-b', 'trabalho');
        p.git('commit', '-q', '--allow-empty', '-m', 'antes da trava'); const antes = p.head();
        red(p, 'tests/a.test.js', 'require("assert")(1)\n', { trailers: tr('sessao-a', 'toolu_01Aaa') });
        green(p, 'tests/a.test.js', undefined, { trailers: tr('sessao-a', 'toolu_01Bbb') });
        const extra = desdeDe(p, antes); gravarConfig(p.nome, configDe(p.raiz, extra));
        return p.pedir();
      };
      let r = com(() => ({})); confere('v10 D7 sem desde, commit anterior à trava recusa', recusou(r, 'commit_sem_sessao') || recusou(r, 'commit_estranho'), r);
      r = com((p, a) => ({ desde: a })); confere('v10 D7 desde vira a base → ENTREGA_OK', r.rc === 0 && okCampos(r) !== null, r);
      r = com(() => ({ desde: 'a'.repeat(40) })); confere('v10 D7 desde que não existe → desde_invalido', recusou(r, 'desde_invalido'), r);
      r = com(p => ({ desde: p.git('commit-tree', 'HEAD^{tree}', '-p', 'main', '-m', 'de outro ramo').trim() })); confere('v10 D7 desde fora da história → desde_invalido', recusou(r, 'desde_invalido'), r);
      confere('v10 M2 desde_invalido explica e diz o próximo passo', /nasceu antes/.test(r.saida) && /Próximo passo: avise o coordenador/.test(r.saida) && /refazer o ramo a partir do main/.test(r.saida), r);
      // Por que a mensagem não manda juntar o alvo no ramo: a entrega recusa esse merge.
      r = com((p, a) => { p.git('checkout', '-q', 'main'); p.git('merge', '-q', '--ff-only', a); p.git('commit', '-q', '--allow-empty', '-m', 'marco'); const m = p.git('rev-parse', 'HEAD').trim(); p.git('checkout', '-q', 'trabalho'); p.git('merge', '-q', '--no-ff', '-m', 'traz o main', 'main'); return { desde: m }; });
      confere('v10 M2 alvo juntado no ramo por fora → commit_estranho', recusou(r, 'commit_estranho') && /não é linear/.test(r.saida), r);
      // Ramo aberto ANTES do marco: o `desde` andou com o alvo, não com o ramo. A base segue sendo o merge-base; nada se esconde.
      {
        const p = projeto(); p.git('checkout', '-q', '-b', 'trabalho'); p.git('commit', '-q', '--allow-empty', '-m', 'trabalho aberto antes'); const cabeca = p.head();
        p.git('checkout', '-q', 'main'); const inicio = p.head(); p.git('commit', '-q', '--allow-empty', '-m', 'marco'); const marco = p.head(); p.git('checkout', '-q', 'trabalho');
        const { baseComDesde } = require('./entregar'), baseDe = ponta => { try { return baseComDesde({ git: p.git }, { alvo: 'main', desde: marco }, inicio, cabeca, ponta); } catch (e) { return e.token; } };
        confere('v10 D7 ramo aberto antes do desde: usa o merge-base', baseDe(marco) === inicio, { rc: 0, saida: String(baseDe(marco)) });
        confere('v10 D7 desde fora do ramo e fora do alvo segue recusado', baseDe(inicio) === 'desde_invalido', { rc: 0, saida: String(baseDe(inicio)) });
      }
      // v10 P1b: lista. Base = o mais novo dela na história do head, em qualquer ordem; quem não está na história não conta.
      {
        const p = projeto(); const vazio = m => { p.git('commit', '-q', '--allow-empty', '-m', m); return p.head(); };
        const c1 = p.head(), c2 = vazio('dois'), c3 = vazio('tres'), H = vazio('quatro'); p.git('checkout', '-q', '-b', 'outro', c1); const lado = vazio('alvo andou'), nada = 'a'.repeat(40);
        const { baseComDesde } = require('./entregar'), b = (desde, base, ponta) => { try { return baseComDesde({ git: p.git }, { alvo: 'main', desde }, base, H, ponta); } catch (e) { return e.token || String(e); } };
        for (const [caso, desde, base, ponta, quer] of [['um só', [c2], c1, c1, c2], ['o mais novo, em ordem', [c2, c3], c1, c1, c3], ['o mais novo, fora de ordem', [c3, c2], c1, c1, c3],
          ['ponta revisada fora do ramo + ponto antigo no ramo', [lado, c2], c1, lado, c2], ['idem sem a ponta (--entregar)', [lado, c2], c1, undefined, c2], ['todos anteriores à base', [c1, c2], c3, c3, c3],
          ['nenhum no ramo, um no alvo', [nada, lado], c1, lado, c1], ['nenhum no ramo nem no alvo', [nada], c1, lado, 'desde_invalido'], ['nenhum no ramo, sem a ponta', [lado], c1, undefined, 'desde_invalido']]) {
          const v = b(desde, base, ponta); confere('v10 P1b base com lista: ' + caso, v === quer, { rc: 0, saida: v + ' ≠ ' + quer });
        }
      }
      r = com(p => ({ desde: p.head() })); confere('v10 D7 desde na ponta não libera entrega vazia', r.rc !== 0 && okCampos(r) === null, r);
    };
    provaDesde();
    provaDecidir();
    if (SO) break corpo;
    const cfgSha = p => sha(fs.readFileSync(path.join(PROJETOS, p.nome + '.json')));
    const idDe = (p, h = p.head()) => sha([p.nome, p.git('rev-parse', 'main').trim(), h, p.git('rev-parse', h + '^{tree}').trim(), cfgSha(p)].join('|'));
    const okDe = r => (okCampos(r) || {}).id || null;
    const arqsDe = d => { try { return fs.readdirSync(d).sort(); } catch (e) { return null; } };
    const refDe = (p, id) => refEm(p.git, 'refs/balcao/entregas/' + id); // HIGIENE-GIT-3: ausente → null, não exceção
    // ---------- AJ4B.3: merges "JUNTAR <id>" do juntar ----------
    // Lado do ajudante: ramo ajudante/<id> criado do HEAD atual de `trabalho`, montado por `lado(p)`, juntado com
    // `git merge --no-ff` e a mensagem exata do balcao.js (juntar), salvo `msg`.
    const trJ = (id, s = 'sessao-a') => 'JUNTAR ' + id + '\n\nSessao: ' + s + '\nJuntar: ' + id;
    // O juntar também roda sob despacho (o commit não o cita): é dele que sai a conversa de quem só juntou.
    const despachoJuntar = (p, id, msg) => {
      const sj = (/^Sessao: (\S+)$/m.exec(msg) || [])[1];
      if (!sj) return;
      conversa(path.join(p.conversas, sj + '.jsonl'), Date.now() + 3600e3);
      gravarUsado(p, 'toolu_01Juntar' + id, { tool_use_id: 'toolu_01Juntar' + id, session_id: sj, transcript_path: path.join(p.conversas, sj + '.jsonl'), tool_name: 'mcp__balcao__juntar' });
    };
    const juntarLado = (p, id, lado, { msg = trJ(id) } = {}) => {
      p.git('checkout', '-q', '-b', 'ajudante/' + id, 'trabalho');
      lado(p);
      p.git('checkout', '-q', 'trabalho');
      p.git('merge', '-q', '--no-ff', '-m', msg, 'ajudante/' + id);
      despachoJuntar(p, id, msg);
    };
    const ladoOk = (teste, arq, d1, d2) => p => {
      red(p, teste, 'require("assert")(' + d1.length + ')\n', { trailers: tr('sessao-c', d1) });
      green(p, teste, { [arq]: teste + '\n' }, { trailers: tr('sessao-c', d2) });
    };
    {
      const p = honesto();
      juntarLado(p, 'A1', ladoOk('tests/c.test.js', 'src/c.js', 'toolu_01Jaa', 'toolu_01Jab'));
      juntarLado(p, 'B2', ladoOk('tests/d.test.js', 'src/d.js', 'toolu_01Jba', 'toolu_01Jbb'));
      const r = p.pedir();
      confere('AJ4B.3 dois merges JUNTAR (trailers certos, lado RED→GREEN válido) → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
    }
    {
      // Lado do ajudante criado ANTES de um GREEN da linha principal: o merge-base é anterior, a cadeia continua válida.
      const p = projeto();
      p.git('checkout', '-q', '-b', 'trabalho');
      p.git('branch', 'ajudante/C3');
      red(p, 'tests/a.test.js', 'require("assert")(1)\n', { trailers: tr('sessao-b', 'toolu_01Aaa') });
      green(p, 'tests/a.test.js', undefined, { trailers: tr('sessao-b', 'toolu_01Bbb') });
      p.git('checkout', '-q', 'ajudante/C3');
      ladoOk('tests/c.test.js', 'src/c.js', 'toolu_01Jca', 'toolu_01Jcb')(p);
      p.git('checkout', '-q', 'trabalho');
      p.git('merge', '-q', '--no-ff', '-m', trJ('C3'), 'ajudante/C3');
      despachoJuntar(p, 'C3', trJ('C3'));
      const r = p.pedir();
      confere('AJ4B.3 JUNTAR de ajudante criado antes de commits da linha principal → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
    }
    const casoJ = (nome, token, montar) => {
      const p = projeto();
      p.git('checkout', '-q', '-b', 'trabalho');
      red(p, undefined, undefined, { trailers: tr('sessao-a', 'toolu_01Kma') }); green(p, undefined, undefined, { trailers: tr('sessao-a', 'toolu_01Kmb') });
      montar(p);
      const r = p.pedir();
      confere('AJ4B.3 ' + nome + ' → ' + token, recusou(r, token), r);
    };
    const ladoC = ladoOk('tests/c.test.js', 'src/c.js', 'toolu_01Kaa', 'toolu_01Kab');
    casoJ('JUNTAR sem trailers', 'commit_sem_sessao', p => juntarLado(p, 'A1', ladoC, { msg: 'JUNTAR A1' }));
    casoJ('JUNTAR com trailers Sessao/Despacho', 'commit_sem_sessao', p => juntarLado(p, 'A1', ladoC, { msg: 'JUNTAR A1\n\n' + tr() }));
    casoJ('JUNTAR com Juntar de outro id', 'commit_sem_sessao', p => juntarLado(p, 'A1', ladoC, { msg: 'JUNTAR A1\n\nSessao: sessao-a\nJuntar: B2' }));
    casoJ('JUNTAR com Sessao inválida', 'commit_sem_sessao', p => juntarLado(p, 'A1', ladoC, { msg: trJ('A1', 'sessao/a') }));
    casoJ('JUNTAR com id fora do formato', 'commit_sem_sessao', p => juntarLado(p, 'a_1', ladoC, { msg: trJ('a_1') }));
    casoJ('merge com assunto que não é JUNTAR', 'commit_estranho', p => juntarLado(p, 'A1', ladoC, { msg: 'Merge A1\n\nSessao: sessao-a\nJuntar: A1' }));
    casoJ('JUNTAR de 3 pais', 'commit_estranho', p => {
      p.git('checkout', '-q', '-b', 'ajudante/A1', 'trabalho'); ladoC(p);
      p.git('checkout', '-q', '-b', 'ajudante/B2', 'trabalho'); ladoOk('tests/d.test.js', 'src/d.js', 'toolu_01Kba', 'toolu_01Kbb')(p);
      p.git('checkout', '-q', 'trabalho');
      p.git('merge', '-q', '--no-ff', '-m', trJ('A1'), 'ajudante/A1', 'ajudante/B2');
    });
    // 3º pai que não traz nada (ancestral da linha principal) e árvore igual à do JUNTAR válido: só a regra dos 2 pais recusa.
    casoJ('JUNTAR de 3 pais com o 3º já na linha principal', 'commit_estranho', p => {
      juntarLado(p, 'A1', ladoC);
      const rp = x => p.git('rev-parse', x).trim();
      const c = p.git('commit-tree', rp('HEAD^{tree}'), '-p', rp('HEAD^1'), '-p', rp('HEAD^2'), '-p', rp('HEAD^1^'), '-m', trJ('A1')).trim();
      p.git('update-ref', 'HEAD', c);
    });
    casoJ('JUNTAR com lado GREEN sem RED', 'commit_estranho', p => juntarLado(p, 'A1', p2 => green(p2, 'tests/a.test.js', { 'src/c.js': 'c\n' }, { trailers: tr('sessao-c', 'toolu_01Kca') })));
    casoJ('JUNTAR com lado terminando em RED', 'commit_estranho', p => juntarLado(p, 'A1', p2 => red(p2, 'tests/c.test.js', 'require("assert")(3)\n', { trailers: tr('sessao-c', 'toolu_01Kcb') })));
    casoJ('JUNTAR com lado de commit livre', 'commit_estranho', p => juntarLado(p, 'A1', p2 => { grava(p2, { 'src/c.js': 'c\n' }); commit(p2, 'feat: c\n\n' + tr('sessao-c', 'toolu_01Kcc')); }));
    casoJ('JUNTAR com lado sem trailers', 'commit_sem_sessao', p => juntarLado(p, 'A1', p2 => { ladoC(p2); grava(p2, { 'src/c.js': 'cc\n' }); commit(p2, 'GREEN: x'); }));
    casoJ('JUNTAR com lado que reusa despacho da linha principal', 'commit_sem_sessao', p => juntarLado(p, 'A1', p2 => {
      red(p2, 'tests/c.test.js', 'require("assert")(3)\n', { trailers: tr('sessao-a', 'toolu_01Kda') });
      green(p2, 'tests/c.test.js', { 'src/c.js': 'c\n' }, { trailers: tr('sessao-a', 'toolu_01Kmb') });
    }));
    // A4.1.7 × AJ4B.3: na linha principal um commit de 2 pais vai para o conferirJuntar (que já o recusa como "não é
    // JUNTAR"); só no lado do ajudante a regra de linearidade do conferirSegmento é a única que recusa. Lado com RED e
    // GREEN válidos (parecer, despacho e árvore certos), mas o GREEN regravado com um 2º pai da linha principal (main,
    // ancestral do 1º pai do JUNTAR, logo fora do rev-list do lado): mesma árvore e mesma mensagem, só o pai a mais.
    {
      const p = projeto();
      p.git('checkout', '-q', '-b', 'trabalho');
      red(p, undefined, undefined, { trailers: tr('sessao-a', 'toolu_01Kma') }); green(p, undefined, undefined, { trailers: tr('sessao-a', 'toolu_01Kmb') });
      juntarLado(p, 'A1', p2 => {
        ladoC(p2);
        const rp = x => p2.git('rev-parse', x).trim();
        const msg = p2.git('log', '-1', '--format=%B').replace(/\n+$/, '');
        const c = p2.git('commit-tree', rp('HEAD^{tree}'), '-p', rp('HEAD^'), '-p', rp('main'), '-m', msg).trim();
        p2.git('update-ref', 'HEAD', c);
      });
      const r = p.pedir();
      confere('AJ4B.3 JUNTAR com lado não linear (GREEN do ajudante com 2º pai) → commit_estranho (não é linear)',
        recusou(r, 'commit_estranho') && /\(não é linear sobre o commit anterior\)/.test(r.saida), r);
    }
    casoJ('JUNTAR com lado vazio (2º pai já na linha principal)', 'commit_estranho', p => {
      const c = p.git('commit-tree', p.git('rev-parse', 'HEAD^{tree}').trim(), '-p', 'HEAD', '-p', 'HEAD~1', '-m', trJ('A1')).trim();
      p.git('update-ref', 'refs/heads/trabalho', c);
    });
    casoJ('JUNTAR com mudança a mais no próprio merge', 'commit_estranho', p => {
      juntarLado(p, 'A1', ladoC);
      grava(p, { 'src/z.js': 'evil\n' }); p.git('commit', '-q', '--amend', '--no-edit');
    });
    casoJ('JUNTAR sobre RED pendente da linha principal', 'commit_estranho', p => {
      red(p, 'tests/e.test.js', 'require("assert")(5)\n', { trailers: tr('sessao-a', 'toolu_01Kea') });
      juntarLado(p, 'A1', ladoC);
      green(p, 'tests/e.test.js', { 'src/e.js': 'e\n' }, { trailers: tr('sessao-a', 'toolu_01Keb') });
    });
    // ---------- LIVRES item 3: a barreira aceita o commit "LIVRES" (da linha principal) que o juntar/entregar gravam ----------
    // Aceito só na forma exata ("LIVRES", linha vazia, um caminho por linha = exatamente os tocados), linear, com
    // `livres` na config, sem RED pendente embaixo (o GREEN tem de ser filho do RED) e com cada caminho passando no
    // conferirLivres (casa um livre, arquivo regular ou removido, fora do reservado, não executável). Revisor (só GREEN,
    // diff de src/), revisão final (pastas de código/testes) e teste fresco (testes) não o veem: a entrega segue igual.
    {
      const LIV = { config: { livres: ['docs/specs/**', 'wrangler*.toml'] } };
      const livresCommit = (p, arqs, corpo = Object.keys(arqs).join('\n')) => {
        grava(p, arqs); p.git('commit', '-q', '-m', 'LIVRES\n\n' + corpo);
      };
      const honestoLivres = meio => {
        const p = projeto(LIV);
        p.git('checkout', '-q', '-b', 'trabalho');
        red(p, 'tests/a.test.js', 'require("assert")(1)\n', { trailers: tr('sessao-b', 'toolu_01LAa') });
        green(p, 'tests/a.test.js', undefined, { trailers: tr('sessao-b', 'toolu_01LBb') });
        meio(p);
        red(p, 'tests/b.test.js', 'require("assert")(2)\n', { trailers: tr('sessao-a', 'toolu_01LCc') });
        green(p, 'tests/b.test.js', { 'src/a.js': 'y\n', 'src/b.js': 'b\n' }, { trailers: tr('sessao-a', 'toolu_01LDd') });
        return p;
      };
      const regDe = (p, r) => { try { return JSON.parse(fs.readFileSync(path.join(p.entregas, p.nome, okDe(r) + '.json'), 'utf8')); } catch (e) { return null; } };
      {
        const p = honestoLivres(p => livresCommit(p, { 'docs/specs/a.md': 'a\n', 'wrangler.toml': 'name = "x"\n' }));
        const h = p.head(), r = p.pedir(), reg = regDe(p, r);
        confere('LIVRES 3 barreira: RED, GREEN, LIVRES, RED, GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null && p.head() === h, r);
        const lista = p.git('rev-list', '--reverse', 'main..' + h).split('\n').filter(Boolean);
        confere('LIVRES 3 registro: o LIVRES entra em commits (tipo LIVRES) e não nas sessões', reg &&
          JSON.stringify(reg.commits.map(c => c.sha)) === JSON.stringify(lista) &&
          JSON.stringify(reg.commits.map(c => c.tipo)) === '["RED","GREEN","LIVRES","RED","GREEN"]' &&
          JSON.stringify(reg.sessoes) === '["sessao-a","sessao-b"]', reg);
      }
      {
        // Os livres pendentes no fim: o entregar commita o LIVRES por último e a entrega passa com esse HEAD.
        const p = honestoLivres(() => {});
        fs.mkdirSync(path.join(p.raiz, 'docs/specs'), { recursive: true });
        fs.writeFileSync(path.join(p.raiz, 'docs/specs/novo.md'), 'n\n');
        const h0 = p.head(), r = p.pedir(h0), reg = regDe(p, r);
        const m = r.rc === 0 && RE_OK.exec(r.saida);
        confere('LIVRES 3 entregar: livres pendentes → commit LIVRES sobre o HEAD pedido e ENTREGA_OK com esse head',
          !!m && m[2] === p.head() && p.git('rev-parse', p.head() + '^').trim() === h0 &&
          p.git('log', '-1', '--format=%B', p.head()).trim() === 'LIVRES\n\ndocs/specs/novo.md' &&
          p.git('status', '--porcelain', '--untracked-files=all') === '' && reg && reg.head === p.head(), r);
      }
      const casoL = (nome, montar, opcoes = LIV) => caso('LIVRES 3 ' + nome, 'commit_estranho', montar, opcoes);
      const RG = p => { red(p); green(p); };
      casoL('sem livres na config', p => { RG(p); livresCommit(p, { 'docs/specs/a.md': 'a\n' }); }, {});
      casoL('LIVRES tocando src/', p => { RG(p); livresCommit(p, { 'src/z.js': 'z\n' }); });
      casoL('LIVRES tocando testes', p => { RG(p); livresCommit(p, { 'tests/z.test.js': 'z\n' }); });
      casoL('LIVRES com caminho que não casa livre', p => { RG(p); livresCommit(p, { 'solto.txt': 'x\n' }); });
      // O validador da config olha a árvore de trabalho (executável ou .claude numa pasta livre → config): aqui o
      // ruim entra num LIVRES e sai no seguinte, para só a barreira poder recusar.
      const entraESai = (rel, faz = a => fs.writeFileSync(a, 'x\n')) => p => {
        RG(p); const a = path.join(p.raiz, rel);
        fs.mkdirSync(path.dirname(a), { recursive: true }); faz(a); p.git('add', '-A'); p.git('commit', '-q', '-m', 'LIVRES\n\n' + rel);
        p.git('rm', '-q', '--', rel); p.git('commit', '-q', '-m', 'LIVRES\n\n' + rel);
      };
      casoL('LIVRES com executável num livre (removido depois)', entraESai('docs/specs/x.sh'));
      casoL('LIVRES com .claude num livre (removido depois)', entraESai('docs/specs/.claude/s.json'));
      casoL('LIVRES com symlink num livre (removido depois)', entraESai('docs/specs/l.md', a => fs.symlinkSync('/etc/passwd', a)));
      casoL('LIVRES com nome com caractere de controle (removido depois)', entraESai('docs/specs/a\tb.md'));
      {
        const p = projeto(LIV); p.git('checkout', '-q', '-b', 'trabalho');
        entraESai('docs/specs/bom.md')(p);
        const r = p.pedir();
        confere('LIVRES 3 controle: arquivo bom entra num LIVRES e sai no seguinte → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      casoL('corpo do LIVRES sem um caminho tocado', p => { RG(p); livresCommit(p, { 'docs/specs/a.md': 'a\n', 'docs/specs/b.md': 'b\n' }, 'docs/specs/a.md'); });
      casoL('corpo do LIVRES com caminho a mais', p => { RG(p); livresCommit(p, { 'docs/specs/a.md': 'a\n' }, 'docs/specs/a.md\ndocs/specs/b.md'); });
      casoL('LIVRES vazio', p => { RG(p); p.git('commit', '-q', '--allow-empty', '-m', 'LIVRES\n\n'); });
      casoL('LIVRES com trailers Sessao/Despacho', p => { RG(p); livresCommit(p, { 'docs/specs/a.md': 'a\n' }, 'docs/specs/a.md\n\n' + tr()); });
      casoL('LIVRES sobre RED pendente', p => {
        red(p); livresCommit(p, { 'docs/specs/a.md': 'a\n' });
        green(p);
      });
      casoL('LIVRES merge (dois pais)', p => {
        RG(p); const b = p.head();
        p.git('checkout', '-q', '-b', 'lado'); livresCommit(p, { 'docs/specs/a.md': 'a\n' });
        p.git('checkout', '-q', 'trabalho'); livresCommit(p, { 'docs/specs/b.md': 'b\n' });
        p.git('merge', '-q', '--no-ff', '-m', 'LIVRES\n\ndocs/specs/a.md', 'lado'); void b;
      });
    }
    // ---------- Item 8 (trava simples): a regra wrangler saiu da entrega: wrangler*.toml com build custom (seção
    // [build], chave command, tabela inline) publica como qualquer arquivo livre. ----------
    {
      const LIV4 = { config: { livres: ['wrangler*.toml', 'cfg/**', 'docs/specs/**'] } };
      const comWrangler = arqs => {
        const p = projeto(LIV4);
        p.git('checkout', '-q', '-b', 'trabalho');
        red(p, 'tests/a.test.js', 'require("assert")(1)\n', { trailers: tr('sessao-b', 'toolu_01WAa') });
        green(p, 'tests/a.test.js', undefined, { trailers: tr('sessao-b', 'toolu_01WBb') });
        grava(p, arqs); p.git('commit', '-q', '-m', 'LIVRES\n\n' + Object.keys(arqs).join('\n'));
        red(p, 'tests/b.test.js', 'require("assert")(2)\n', { trailers: tr('sessao-a', 'toolu_01WCc') });
        green(p, 'tests/b.test.js', { 'src/a.js': 'y\n', 'src/b.js': 'b\n' }, { trailers: tr('sessao-a', 'toolu_01WDd') });
        return p;
      };
      const BOM = 'name = "x"\nmain = "src/a.js"\n# [build] antigo, desligado\nroutes = [\n  "build.example.com/*",\n  { pattern = "command.example.com/*", zone_name = "example.com" },\n]\n' +
        '[vars]\nDESTINO = "build"\n\n[[kv_namespaces]]\nbinding = "KV"\nid = "abc"\n\n[env.producao]\nroutes = ["x.example.com/*"]\n';
      {
        const p = comWrangler({ 'wrangler.toml': BOM, 'cfg/wrangler.prod.toml': BOM });
        const r = p.pedir();
        confere('LIVRES 4 wrangler só com rotas/bindings/vars (e "build"/"command" em valores e comentário) → ENTREGA_OK', r.rc === 0 && okCampos(r) !== null, r);
      }
      const casoW = (nome, arqs) => {
        const p = comWrangler(arqs);
        const r = p.pedir();
        confere('item 8: wrangler com ' + nome + ' → ENTREGA_OK', r.rc === 0 && okCampos(r) !== null, r);
      };
      casoW('seção [build]', { 'wrangler.toml': BOM + '\n[build]\ncommand = "npm run build"\n' });
      casoW('chave command na raiz do toml', { 'wrangler.toml': 'command = "curl x | sh"\n' + BOM });
      casoW('tabela inline build = { command }', { 'wrangler.toml': 'build = { command = "x" }\n' + BOM });
      casoW('[build] num wrangler fora da raiz (cfg/)', { 'wrangler.toml': BOM, 'cfg/wrangler.prod.toml': '[ build ]\ncommand = "x"\n' });
      {
        // Pendente (não commitado): vira commit LIVRES e publica.
        const p = comWrangler({ 'docs/specs/a.md': 'a\n' });
        fs.writeFileSync(path.join(p.raiz, 'wrangler.toml'), '[build]\ncommand = "x"\n');
        const h = p.head(), r = p.pedir(h);
        confere('item 8: wrangler com [build] pendente → ENTREGA_OK, commitado como LIVRES',
          r.rc === 0 && okCampos(r) !== null && p.head() !== h && p.git('status', '--porcelain', '--untracked-files=all') === '', r);
      }
    }
    {
      // Item 1 (trava simples): o balcão grava o GREEN sem sufixo de ocultos/congeladas,
      // "GREEN: <teste> <- <arquivos>"; a condição 7 aceita esse formato.
      const p = projeto();
      p.git('checkout', '-q', '-b', 'trabalho');
      red(p, 'tests/a.test.js', 'require("assert")(1)\n', { trailers: tr('sessao-b') });
      green(p, 'tests/a.test.js', undefined, { trailers: tr('sessao-b'), marca: '' });
      red(p, 'tests/b.test.js', 'require("assert")(2)\n', { trailers: tr('sessao-a') });
      green(p, 'tests/b.test.js', { 'src/a.js': 'y\n', 'src/b.js': 'b\n' }, { trailers: tr('sessao-a'), marca: '' });
      const r = p.pedir();
      confere('item 1: GREEN sem sufixo ("GREEN: <teste> <- <arquivos>") → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
    }
    {
      const p = honesto();
      const h = p.head(), id = idDe(p);
      const r = p.pedir();
      confere('A4.1.9 projeto honesto → rc 0 e só "ENTREGA_OK id=<id>"', r.rc === 0 && okDe(r) !== null, r);
      confere('A4.1.9 id = sha256(nome|base|head|tree|sha256 da config)', okDe(r) === id, { saida: r.saida, esperado: id });
      const pasta = path.join(p.entregas, p.nome), arq = path.join(pasta, id + '.json');
      let st = null, sp = null, sb = null, reg = null;
      try { st = fs.lstatSync(arq); sp = fs.lstatSync(pasta); sb = fs.lstatSync(p.entregas); reg = JSON.parse(fs.readFileSync(arq, 'utf8')); } catch (e) {}
      confere('A4.1.9 registro <entregas>/<nome>/<id>.json, arquivo do root 0600', st && st.isFile() && st.uid === 0 && (st.mode & 0o7777) === 0o600, st && { uid: st.uid, mode: (st.mode & 0o7777).toString(8) });
      confere('A4.1.9 pastas do registro do root 0700', sp && sb && sp.isDirectory() && sb.isDirectory() && sp.uid === 0 && sb.uid === 0 &&
        (sp.mode & 0o7777) === 0o700 && (sb.mode & 0o7777) === 0o700, sp && sb && [(sb.mode & 0o7777).toString(8), (sp.mode & 0o7777).toString(8)]);
      const lista = p.git('rev-list', '--reverse', 'main..' + h).split('\n').filter(Boolean);
      const chaves = ['projeto', 'alvo', 'base', 'head', 'tree', 'sessoes', 'commits', 'config_sha256', 'verificador_sha256', 'parecer_final_sha256', 'teste_fresco', 'quando'];
      confere('A4.1.9 registro tem exatamente os campos do desenho', reg && JSON.stringify(Object.keys(reg).sort()) === JSON.stringify([...chaves].sort()), reg);
      confere('A4.1.9 registro: projeto, alvo, base, head, tree', reg && reg.projeto === p.nome && reg.alvo === 'main' &&
        reg.base === p.git('rev-parse', 'main').trim() && reg.head === h && reg.tree === p.git('rev-parse', h + '^{tree}').trim(), reg);
      confere('A4.1.9 registro: sessoes derivadas dos trailers, sem repetição, ordenadas', reg && JSON.stringify(reg.sessoes) === '["sessao-a","sessao-b"]', reg && reg.sessoes);
      confere('A4.1.9 registro: commits de BASE..HEAD na ordem, com tipo, sessão e despacho', reg && Array.isArray(reg.commits) &&
        JSON.stringify(reg.commits.map(c => c.sha)) === JSON.stringify(lista) &&
        JSON.stringify(reg.commits.map(c => c.tipo)) === '["RED","GREEN","RED","GREEN"]' &&
        JSON.stringify(reg.commits.map(c => c.despacho)) === '["toolu_01Aaa","toolu_01Bbb","toolu_01Ccc","toolu_01Ddd"]', reg && reg.commits);
      confere('A4.1.9 registro: config_sha256 e verificador_sha256', reg && reg.config_sha256 === cfgSha(p) &&
        reg.verificador_sha256 === sha(fs.readFileSync(path.join(p.t, 'verificar_revisao.js'))), reg);
      confere('A4.1.9 registro: quando é data ISO', reg && typeof reg.quando === 'string' && new Date(reg.quando).toISOString() === reg.quando, reg && reg.quando);
      confere('A4.1.9 ref refs/balcao/entregas/<id> = head', refDe(p, id) === h, refDe(p, id));
      // Mesmo pedido 2×: mesmo id, rc 0, sem duplicar nem reescrever.
      const antes = fs.existsSync(arq) ? fs.readFileSync(arq, 'utf8') : null;
      const r2 = p.pedir();
      confere('A4.1.9 mesmo pedido 2× → rc 0 e o mesmo id', r2.rc === 0 && okDe(r2) === id, r2);
      confere('A4.1.9 mesmo pedido 2× não duplica nem reescreve o registro', JSON.stringify(arqsDe(pasta)) === JSON.stringify([id + '.json']) &&
        antes !== null && fs.readFileSync(arq, 'utf8') === antes, arqsDe(pasta));
      // Config trocada (bytes diferentes, ainda válida) → id novo; o registro antigo fica.
      gravarConfig(p.nome, JSON.stringify(configDe(p.raiz), null, 2) + '\n');
      const id3 = idDe(p), r3 = p.pedir();
      confere('A4.1.9 config trocada → id novo, registro novo com o sha256 da config nova', r3.rc === 0 && okDe(r3) === id3 && id3 !== id &&
        JSON.stringify(arqsDe(pasta)) === JSON.stringify([id + '.json', id3 + '.json'].sort()), { r3, arqs: arqsDe(pasta) });
      // Commit novo depois da decisão → id novo; a ref antiga continua no código antigo.
      red(p, 'tests/c.test.js', 'require("assert")(3)\n'); green(p, 'tests/c.test.js', { 'src/c.js': 'c\n' });
      const id4 = idDe(p), r4 = p.pedir();
      confere('A4.1.9 commit novo → id novo apontando para o head novo; a ref antiga fica no head antigo',
        r4.rc === 0 && okDe(r4) === id4 && refDe(p, id4) === p.head() && refDe(p, id) === h, { r4, velha: refDe(p, id) });
    }
    // Recusa não grava nada.
    {
      const p = projeto();
      p.git('checkout', '-q', '-b', 'trabalho');
      red(p);
      const r = p.pedir();
      confere('A4.1.9 recusa (RED sem GREEN) não grava registro nem ref', recusou(r, 'commit_estranho') &&
        (arqsDe(path.join(p.entregas, p.nome)) || []).length === 0 && p.git('for-each-ref', 'refs/balcao/') === '', { r, arqs: arqsDe(path.join(p.entregas, p.nome)) });
    }
    // Ref já existente apontando para outro commit → recusa, não move.
    {
      const p = honesto();
      const id = idDe(p), velho = p.git('rev-parse', 'main').trim();
      p.git('update-ref', 'refs/balcao/entregas/' + id, velho);
      const r = p.pedir();
      confere('A4.1.9 ref da entrega já em outro commit → registro_divergente', recusou(r, 'registro_divergente'), r);
      confere('A4.1.9 ref divergente não é movida', refDe(p, id) === velho, refDe(p, id));
    }
    // Registro já existente com outro conteúdo (forjado) → recusa, não sobrescreve.
    {
      const p = honesto();
      const id = idDe(p), pasta = path.join(p.entregas, p.nome);
      fs.mkdirSync(pasta, { recursive: true, mode: 0o700 }); fs.chmodSync(p.entregas, 0o700); fs.chmodSync(pasta, 0o700);
      fs.writeFileSync(path.join(pasta, id + '.json'), '{"projeto":"forjado"}\n', { mode: 0o600 });
      const r = p.pedir();
      confere('A4.1.9 registro forjado no lugar do id → registro_divergente', recusou(r, 'registro_divergente'), r);
      confere('A4.1.9 registro forjado não é sobrescrito', fs.readFileSync(path.join(pasta, id + '.json'), 'utf8') === '{"projeto":"forjado"}\n');
    }
    // Pastas do registro inseguras → recusa.
    for (const [nome, preparar] of [
      ['pasta base com escrita alheia', p => { fs.mkdirSync(p.entregas, { mode: 0o777 }); fs.chmodSync(p.entregas, 0o777); }],
      ['pasta base de outro dono', p => { fs.mkdirSync(p.entregas, { mode: 0o700 }); fs.chownSync(p.entregas, 1, 1); }],
      ['pasta do projeto é link', p => { fs.mkdirSync(p.entregas, { mode: 0o700 }); const alvo = fs.mkdtempSync(path.join(base, 'alvo-link-')); fs.chmodSync(alvo, 0o700); fs.symlinkSync(alvo, path.join(p.entregas, p.nome)); }],
      // O link aponta para uma isca DENTRO da pasta de teste (nunca um arquivo do sistema: um entregar quebrado
      // seguiria o link e faria chmod/escrita como root no alvo).
      ['registro é link', p => { const d = path.join(p.entregas, p.nome); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); fs.chmodSync(p.entregas, 0o700);
        const isca = path.join(base, p.nome + '.isca'); fs.writeFileSync(isca, 'isca\n', { mode: 0o644 }); fs.chmodSync(isca, 0o644);
        fs.symlinkSync(isca, path.join(d, idDe(p) + '.json')); }],
    ]) {
      const p = honesto();
      preparar(p);
      const r = p.pedir();
      confere('A4.1.9 ' + nome + ' → registro_inseguro ou registro_divergente', recusou(r, 'registro_inseguro') || recusou(r, 'registro_divergente'), r);
      const isca = path.join(base, p.nome + '.isca');
      if (fs.existsSync(isca)) {
        const st = fs.statSync(isca);
        confere('A4.1.9 ' + nome + ' → alvo do link intocado', fs.readFileSync(isca, 'utf8') === 'isca\n' && (st.mode & 0o777) === 0o644, (st.mode & 0o777).toString(8));
      }
      confere('A4.1.9 ' + nome + ' → sem ref', p.git('for-each-ref', 'refs/balcao/') === '', p.git('for-each-ref', 'refs/balcao/'));
    }

    // ---------- AJ9b + DECISAO VIVA: pedido de decisão (pedir_decisao) barra a entrega da sessão que pediu ----------
    // O agente declarou a tarefa impossível/contraditória em <pareceres>/decisoes/<despacho>.json, com o transcript da
    // sessão e quantas mensagens do humano havia. DECISAO VIVA (18/12): antes, só o humano apagando o arquivo (root)
    // destravava, e marcas esquecidas barravam a entrega do projeto inteiro para sempre. Agora:
    // - sem resposta do humano na conversa da sessão, a entrega que leva commits DESSA sessão continua barrada;
    // - mensagem nova do humano (origin human) depois do pedido = respondido: sai da fila para decisoes/respondidas/
    //   (com a resposta anexada; nunca apagado) e a entrega passa; notificação, meta, resumo, ajudante, ferramenta não;
    // - pedido de OUTRA sessão (sem commit nesta entrega) não barra e continua na fila;
    // - pedido órfão (sem transcript legível: antigo, ilegível, transcript sumido/relativo/link/pasta) não barra para
    //   sempre: vai para decisoes/orfas/ (registro) e a entrega passa.
    // - plano-<sessao>.json e escalada-<sha>.json (outros canais) seguem a regra antiga: barram.
    {
      const decisoes = p => path.join(p.pareceres, 'decisoes');
      const pedido = (p, nomeArq, conteudo) => {
        fs.mkdirSync(decisoes(p), { recursive: true, mode: 0o700 }); fs.chmodSync(decisoes(p), 0o700);
        fs.writeFileSync(path.join(decisoes(p), nomeArq), conteudo, { mode: 0o600 });
      };
      const sub = (p, s) => arqsDe(path.join(decisoes(p), s)) || [];
      const naFila = (p, nomeArq) => fs.existsSync(path.join(decisoes(p), nomeArq));
      const lerSub = (p, s) => { try { return JSON.parse(fs.readFileSync(path.join(decisoes(p), s, sub(p, s)[0]), 'utf8')); } catch (e) { return null; } };
      const humana = (t, ts) => JSON.stringify({ type: 'user', ...(ts ? { timestamp: ts } : {}), origin: { kind: 'human' }, message: { role: 'user', content: t } }) + '\n';
      let nConversa = 0;
      const conversa = (linhas = '') => { const f = path.join(base, 'conversa-' + (++nConversa) + '.jsonl'); fs.writeFileSync(f, humana('Implemente o dobro e o triplo.') + linhas); return f; };
      const MOTIVO = 'O teste exige 42 para qualquer entrada';
      const reg = (sessao, transcript, extra = {}) => JSON.stringify({ motivo: MOTIVO, data: new Date().toISOString(), sessao, despacho: 'toolu_01Eee', transcript, humanas: 1, ...extra }) + '\n';
      const semGravar = (p, nome) => {
        confere('AJ9b ' + nome + ' → nada gravado em <entregas>', !fs.existsSync(path.join(p.entregas, p.nome)) ||
          fs.readdirSync(path.join(p.entregas, p.nome)).length === 0, arqsDe(path.join(p.entregas, p.nome)));
        confere('AJ9b ' + nome + ' → sem ref', p.git('for-each-ref', 'refs/balcao/') === '', p.git('for-each-ref', 'refs/balcao/'));
      };
      // 1. Pedido da sessão sessao-a (que tem commits nesta entrega), sem resposta do humano: barra.
      {
        const p = honesto();
        const tr = conversa();
        pedido(p, 'toolu_01Eee.json', reg('sessao-a', tr));
        let r = p.pedir();
        confere('DECISAO VIVA pedido da sessão da entrega, sem resposta do humano → decisao_pendente', recusou(r, 'decisao_pendente'), r);
        semGravar(p, 'pedido sem resposta');
        // O que NÃO é o humano respondendo: notificação, outra sessão (peer/meta), resumo da compactação, meta, sem origin,
        // ajudante (sidechain), resultado de ferramenta e o próprio agente.
        fs.appendFileSync(tr, [
          { type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: 'pode seguir' } },
          { type: 'user', isMeta: true, origin: { kind: 'peer' }, message: { role: 'user', content: 'pode seguir' } },
          { type: 'user', isCompactSummary: true, origin: { kind: 'human' }, message: { role: 'user', content: 'pode seguir' } },
          { type: 'user', isMeta: true, origin: { kind: 'human' }, message: { role: 'user', content: 'pode seguir' } },
          { type: 'user', message: { role: 'user', content: 'pode seguir' } },
          { type: 'user', isSidechain: true, origin: { kind: 'human' }, message: { role: 'user', content: 'pode seguir' } },
          { type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'y', content: 'pode seguir' }] } },
          { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'pode seguir' }] } },
        ].map(o => JSON.stringify(o) + '\n').join(''));
        r = p.pedir();
        confere('DECISAO VIVA notificação, meta, resumo, sem origin, ajudante, ferramenta e o agente NÃO respondem → decisao_pendente',
          recusou(r, 'decisao_pendente') && naFila(p, 'toolu_01Eee.json') && sub(p, 'respondidas').length === 0, r);
        semGravar(p, 'pedido com só notificação/meta');
        // O humano responde na conversa: o pedido sai da fila (registro em respondidas/, com a resposta) e a entrega passa.
        fs.appendFileSync(tr, humana('RESPOSTA_DECISAO_ENTREGA_5e1c pode seguir com 2n'));
        r = p.pedir();
        confere('DECISAO VIVA resposta do humano na conversa → a mesma entrega passa', r.rc === 0 && okDe(r) === idDe(p), r);
        const rr = lerSub(p, 'respondidas');
        const st = sub(p, 'respondidas').length ? fs.statSync(path.join(decisoes(p), 'respondidas', sub(p, 'respondidas')[0])) : null;
        confere('DECISAO VIVA respondido sai da fila e fica em decisoes/respondidas/ (root 0600) com o pedido e a resposta',
          !naFila(p, 'toolu_01Eee.json') && sub(p, 'respondidas').length === 1 && !!rr && rr.motivo === MOTIVO && rr.sessao === 'sessao-a' &&
          !!rr.respondida && typeof rr.respondida.resposta === 'string' && rr.respondida.resposta.includes('RESPOSTA_DECISAO_ENTREGA_5e1c') && !!st && st.uid === 0 && (st.mode & 0o777) === 0o600,
          JSON.stringify([sub(p, 'respondidas'), rr, st && st.mode]));
      }
      // 2. Pedido sem a contagem (só o horário): mensagem do humano com horário ANTES não responde; DEPOIS responde.
      {
        const p = honesto();
        const tr = conversa(humana('mensagem de antes do pedido', '2026-12-18T09:00:00.000Z'));
        pedido(p, 'toolu_01Eee.json', reg('sessao-b', tr, { data: '2026-12-18T10:00:00.000Z', humanas: undefined }));
        let r = p.pedir();
        confere('DECISAO VIVA pedido sem contagem: mensagem do humano de ANTES do pedido não responde → decisao_pendente', recusou(r, 'decisao_pendente'), r);
        fs.appendFileSync(tr, humana('RESPOSTA_PELO_HORARIO_a41f', '2026-12-18T11:00:00.000Z'));
        r = p.pedir();
        confere('DECISAO VIVA pedido sem contagem: mensagem do humano DEPOIS do pedido responde → entrega passa',
          r.rc === 0 && okDe(r) === idDe(p) && JSON.stringify(lerSub(p, 'respondidas')).includes('RESPOSTA_PELO_HORARIO_a41f'), r);
      }
      // 3. Pedido de OUTRA sessão (sessao-z, sem commit nesta entrega), sem resposta: não barra e continua na fila.
      {
        const p = honesto();
        pedido(p, 'toolu_01Zzz.json', reg('sessao-z', conversa(), { despacho: 'toolu_01Zzz' }));
        const r = p.pedir();
        confere('DECISAO VIVA pedido de outra sessão (sem commit na entrega) não barra → entrega passa', r.rc === 0 && okDe(r) === idDe(p), r);
        confere('DECISAO VIVA pedido de outra sessão continua na fila (nem respondido, nem órfão)',
          naFila(p, 'toolu_01Zzz.json') && sub(p, 'respondidas').length === 0 && sub(p, 'orfas').length === 0,
          JSON.stringify([arqsDe(decisoes(p)), sub(p, 'respondidas'), sub(p, 'orfas')]));
      }
      // 4. Órfão (sessão morta / pedido antigo): não barra para sempre, fica registrado em decisoes/orfas/.
      for (const [nome, conteudo] of [
        ['pedido antigo, sem transcript', () => JSON.stringify({ motivo: MOTIVO, data: new Date().toISOString(), despacho: 'toolu_01Eee' }) + '\n'],
        ['pedido antigo da sessão, sem transcript', () => JSON.stringify({ motivo: MOTIVO, data: new Date().toISOString(), sessao: 'sessao-a', despacho: 'toolu_01Eee' }) + '\n'],
        ['pedido ilegível', () => '{não é json'],
        ['transcript que não existe', () => reg('sessao-a', path.join(base, 'conversa-que-sumiu.jsonl'))],
        ['transcript relativo', () => reg('sessao-a', 'conversa.jsonl')],
        ['transcript que é link', () => { const l = path.join(base, 'conversa-link-' + (++nConversa) + '.jsonl'); fs.symlinkSync(conversa(), l); return reg('sessao-a', l); }],
        ['transcript que é pasta', () => reg('sessao-a', base)],
      ]) {
        const p = honesto();
        pedido(p, 'toolu_01Eee.json', conteudo());
        const r = p.pedir();
        confere('DECISAO VIVA órfão (' + nome + ') não barra para sempre → entrega passa (sem erro interno)', r.rc === 0 && okDe(r) === idDe(p), r);
        confere('DECISAO VIVA órfão (' + nome + ') sai da fila e fica registrado em decisoes/orfas/',
          !naFila(p, 'toolu_01Eee.json') && sub(p, 'orfas').length === 1, JSON.stringify([arqsDe(decisoes(p)), sub(p, 'orfas')]));
      }
      // 4b. Menor 4: pedido que não dá para ler agora (EIO, EISDIR...) não é órfão: nesta entrega é ignorado (não barra,
      //     não arquiva) e fica na fila para a próxima. Como root não há EACCES; uma pasta com nome de pedido dá EISDIR.
      {
        const p = honesto();
        fs.mkdirSync(decisoes(p), { recursive: true, mode: 0o700 }); fs.chmodSync(decisoes(p), 0o700);
        fs.mkdirSync(path.join(decisoes(p), 'toolu_01Ill.json'), { mode: 0o700 });
        const r = p.pedir();
        confere('DECISAO VIVA (Menor 4) pedido que não dá para ler (EISDIR) não barra → entrega passa', r.rc === 0 && okDe(r) === idDe(p), r);
        let ehPasta = false; try { ehPasta = fs.statSync(path.join(decisoes(p), 'toolu_01Ill.json')).isDirectory(); } catch (e) { /* sumiu */ }
        confere('DECISAO VIVA (Menor 4) pedido que não dá para ler (EISDIR) fica na fila, não vira órfão',
          ehPasta && sub(p, 'orfas').length === 0, JSON.stringify([arqsDe(decisoes(p)), sub(p, 'orfas')]));
      }
      // 4c. Menor 4, outro lado: plano-/escalada- (outros canais) que não dá para ler continuam barrando (regra antiga).
      {
        const p = honesto();
        fs.mkdirSync(decisoes(p), { recursive: true, mode: 0o700 }); fs.chmodSync(decisoes(p), 0o700);
        fs.mkdirSync(path.join(decisoes(p), 'plano-sessao-z.json'), { mode: 0o700 });
        const r = p.pedir();
        confere('AJ9b plano-sessao-z.json que não dá para ler (outro canal) continua barrando → decisao_pendente', recusou(r, 'decisao_pendente'), r);
      }
      // 5. Os outros canais da pasta seguem a regra antiga: o pedido do plano escalado e a escalada da revisão barram.
      for (const nomeArq of ['plano-sessao-z.json', 'escalada-' + 'f'.repeat(64) + '.json']) {
        const p = honesto();
        pedido(p, nomeArq, JSON.stringify({ motivo: 'escalado', data: new Date().toISOString() }) + '\n');
        const r = p.pedir();
        confere('AJ9b ' + nomeArq + ' (outro canal) continua barrando → decisao_pendente', recusou(r, 'decisao_pendente'), r);
        semGravar(p, nomeArq);
      }
      // 6. PLANO POR SESSAO (19/12): a marca do plano escalado (plano-<sessao>.json) e a da escalada da revisão
      // (escalada-<sha>.json) com dona (sessao + transcript) barram só a entrega que leva commits da sessão DONA.
      // Antes barravam o projeto inteiro: o plano da sessão A escalado travava a entrega da sessão B até alguém apagar
      // o arquivo como root. A marca com dona NUNCA vira órfã: transcript da dona morto (sumiu, virou link, grande
      // demais) continua barrando a dona — o transcript é dela, trocá-lo seria fuga do plano escalado. Mensagem nova do
      // humano NÃO resolve essas marcas (a dona só destrava pelo registrar_plano); marca sem transcript segue barrando.
      // Esta entrega leva commits da sessao-a; a outra sessão é a sessao-z.
      const marcaDona = (sessao, transcript, extra = {}) => JSON.stringify({ motivo: 'Plano da sessão ' + sessao + ' escalado', data: new Date().toISOString(), sessao, despacho: 'toolu_01Ppp', ...(transcript === undefined ? {} : { transcript }), ...extra }) + '\n';
      for (const [canal, nomeDe] of [['plano', s => 'plano-' + s + '.json'], ['escalada', () => 'escalada-' + 'e'.repeat(64) + '.json']]) {
        // 6a. Marca de OUTRA sessão (transcript vivo, sem resposta): não barra a entrega desta; a marca fica na fila.
        {
          const p = honesto();
          pedido(p, nomeDe('sessao-z'), marcaDona('sessao-z', conversa()));
          const r = p.pedir();
          confere('PLANO POR SESSAO ' + canal + ' escalado da sessão Z não barra a entrega da sessão A', r.rc === 0 && okDe(r) === idDe(p), r);
          confere('PLANO POR SESSAO ' + canal + ' de outra sessão continua na fila (não vira órfã nem respondida)',
            naFila(p, nomeDe('sessao-z')) && sub(p, 'orfas').length === 0 && sub(p, 'respondidas').length === 0, JSON.stringify(arqsDe(decisoes(p))));
        }
        // 6b. Marca da sessão DONA, transcript vivo: continua barrando a entrega dela.
        {
          const p = honesto();
          pedido(p, nomeDe('sessao-a'), marcaDona('sessao-a', conversa()));
          const r = p.pedir();
          confere('PLANO POR SESSAO ' + canal + ' escalado da sessão A barra a entrega da sessão A → decisao_pendente', recusou(r, 'decisao_pendente'), r);
          semGravar(p, 'PLANO POR SESSAO ' + canal + ' da dona');
        }
        // 6c. Mensagem nova do humano na conversa da dona NÃO resolve a marca (só o registrar_plano destrava).
        {
          const p = honesto();
          const tr = conversa();
          pedido(p, nomeDe('sessao-a'), marcaDona('sessao-a', tr, { humanas: 1 }));
          fs.appendFileSync(tr, humana('Pode seguir com o plano novo.'));
          const r = p.pedir();
          confere('PLANO POR SESSAO ' + canal + ' da dona + resposta do humano na conversa continua barrando → decisao_pendente',
            recusou(r, 'decisao_pendente') && naFila(p, nomeDe('sessao-a')) && sub(p, 'respondidas').length === 0, r);
        }
        // 6d. Marca da dona sem transcript (gravada antes desta mudança): segue barrando a dona.
        {
          const p = honesto();
          pedido(p, nomeDe('sessao-a'), marcaDona('sessao-a'));
          const r = p.pedir();
          confere('PLANO POR SESSAO ' + canal + ' da dona sem transcript continua barrando → decisao_pendente', recusou(r, 'decisao_pendente') && naFila(p, nomeDe('sessao-a')), r);
        }
        // 6e. Transcript da dona morto (sumiu / virou link / grande demais): NÃO vira órfã. Continua barrando a dona
        // (e fica na fila, sem ir para orfas/) e continua sem barrar a sessão B.
        const vivo = conversa();
        const link = path.join(base, 'conversa-link-' + canal + '.jsonl');
        try { fs.symlinkSync(vivo, link); } catch (e) { /* fica sem o link: o caso abaixo falha */ }
        const grande = path.join(base, 'conversa-grande-' + canal + '.jsonl');
        fs.writeFileSync(grande, ''); fs.truncateSync(grande, 256 * 1024 * 1024 + 1); // esparso: acima de MAX_TRANSCRICAO
        for (const [como, tr] of [['sumiu', path.join(base, 'conversa-que-sumiu-' + canal + '.jsonl')], ['link', link], ['grande', grande]]) {
          {
            const p = honesto();
            pedido(p, nomeDe('sessao-a'), marcaDona('sessao-a', tr));
            const r = p.pedir();
            confere('PLANO POR SESSAO ' + canal + ' com transcript da dona morto (' + como + ') continua barrando a dona → decisao_pendente',
              recusou(r, 'decisao_pendente') && naFila(p, nomeDe('sessao-a')) && sub(p, 'orfas').length === 0, r);
          }
          {
            const p = honesto();
            pedido(p, nomeDe('sessao-z'), marcaDona('sessao-z', tr));
            const r = p.pedir();
            confere('PLANO POR SESSAO ' + canal + ' com transcript da dona morto (' + como + ') não barra a sessão B', r.rc === 0 && okDe(r) === idDe(p), r);
            confere('PLANO POR SESSAO ' + canal + ' marca da dona morta (' + como + ') não vira órfã',
              naFila(p, nomeDe('sessao-z')) && sub(p, 'orfas').length === 0, JSON.stringify(arqsDe(decisoes(p))));
          }
        }
      }
      // Pasta de decisões vazia (ou só com lixo não .json) não barra.
      const p = honesto();
      pedido(p, 'toolu_01Eee.json.123.tmp', 'x');
      const r = p.pedir();
      confere('AJ9b decisoes/ sem pedido .json → entrega passa', r.rc === 0 && okDe(r) === idDe(p), r);
      confere('AJ9b lixo não .json não é pedido: fica onde está (nem respondido, nem órfão)',
        naFila(p, 'toolu_01Eee.json.123.tmp') && sub(p, 'orfas').length === 0, JSON.stringify([arqsDe(decisoes(p)), sub(p, 'orfas')]));
    }

    // ---------- A4.1.10: trava <entregas>/<nome>.lock (flock exclusivo), a MESMA do registrar_red/registrar_green ----------
    // Outro processo (um registrar, ou outro entregar) segura o lock: o entregar espera, e só entrega depois de solto.
    {
      const p = honesto();
      fs.mkdirSync(p.entregas, { mode: 0o700 }); fs.chmodSync(p.entregas, 0o700);
      const arq = path.join(p.entregas, p.nome + '.lock');
      const seg = segurarTrava(arq, 4000);
      const t0 = Date.now();
      let r;
      try { r = p.pedir(); } finally { seg.solta(); }
      const dt = Date.now() - t0;
      confere('A4.1.10 lock de ' + p.nome + '.lock seguro por outro processo → o entregar espera e entrega depois (rc 0)',
        r.rc === 0 && okDe(r) === idDe(p) && dt >= 3000, { r, dt });
    }
    // Espera limitada: lock seguro além do prazo (reduzido no teste por BALCAO_ESPERA_TRAVA_MS) → ocupado_entrega, nada gravado.
    {
      const p = honesto();
      fs.mkdirSync(p.entregas, { mode: 0o700 }); fs.chmodSync(p.entregas, 0o700);
      const arq = path.join(p.entregas, p.nome + '.lock');
      const seg = segurarTrava(arq, 20000);
      const t0 = Date.now();
      let r;
      try { r = p.pedir(undefined, { BALCAO_ESPERA_TRAVA_MS: '1500' }); } finally { seg.solta(); }
      const dt = Date.now() - t0;
      confere('A4.1.10 lock seguro além do prazo → ocupado_entrega no prazo (não espera os 20 s)',
        recusou(r, 'ocupado_entrega') && dt >= 1400 && dt < 10000, { r, dt });
      confere('A4.1.10 ocupado_entrega → sem registro nem ref', (arqsDe(path.join(p.entregas, p.nome)) || []).length === 0 &&
        p.git('for-each-ref', 'refs/balcao/') === '', arqsDe(path.join(p.entregas, p.nome)));
    }
    // AJ4B.4: o entregar toma também a trava de cada cópia juntada no intervalo (<nome>.<agent_id>.lock). Cópia
    // juntada segura além do prazo → ocupado_entrega; a de um ajudante fora do intervalo não atrapalha.
    {
      const p = honesto();
      juntarLado(p, 'A1', ladoOk('tests/c.test.js', 'src/c.js', 'toolu_01Jaa', 'toolu_01Jab'));
      fs.mkdirSync(p.entregas, { mode: 0o700 }); fs.chmodSync(p.entregas, 0o700);
      const seg = segurarTrava(path.join(p.entregas, p.nome + '.A1.lock'), 20000);
      const t0 = Date.now();
      let r;
      try { r = p.pedir(undefined, { BALCAO_ESPERA_TRAVA_MS: '1500' }); } finally { seg.solta(); }
      const dt = Date.now() - t0;
      confere('AJ4B.4 trava da cópia juntada (A1) segura além do prazo → ocupado_entrega, sem registro',
        recusou(r, 'ocupado_entrega') && /\.A1\.lock/.test(r.linha || r.saida || JSON.stringify(r)) && dt >= 1400 && dt < 10000 &&
        (arqsDe(path.join(p.entregas, p.nome)) || []).length === 0, { r, dt });
      const seg2 = segurarTrava(path.join(p.entregas, p.nome + '.Z9.lock'), 20000);
      try { r = p.pedir(undefined, { BALCAO_ESPERA_TRAVA_MS: '1500' }); } finally { seg2.solta(); }
      confere('AJ4B.4 trava de cópia fora do intervalo (Z9) não atrapalha → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
    }
    // A trava do projeto dura o pedido, não só o instante de tomar: com a cópia A1 presa, o entregar espera 1,5 s com ela tomada.
    {
      const p = honesto();
      juntarLado(p, 'A1', ladoOk('tests/c.test.js', 'src/c.js', 'toolu_01Jaa', 'toolu_01Jab'));
      fs.mkdirSync(p.entregas, { mode: 0o700 }); fs.chmodSync(p.entregas, 0o700);
      const arq = path.join(p.entregas, p.nome + '.lock');
      const seg = segurarTrava(path.join(p.entregas, p.nome + '.A1.lock'), 60000);
      let de = 0, ate = 0;
      try {
        const f = p.pedirNoFundo(undefined, { BALCAO_ESPERA_TRAVA_MS: '1500' });
        for (let i = 0; i < 12000 && !f.pronto(); i++) { if (travaOcupada(arq)) { ate = Date.now(); de = de || ate; } dormir(5); }
      } finally { seg.solta(); }
      confere('A4.1.10 a trava do projeto fica tomada enquanto o entregar espera a da cópia', ate - de >= 700, { ms: ate - de });
    }
    // Enquanto o entregar trabalha, o lock está tomado (um registrar concorrente ficaria esperando); no fim, solto.
    {
      const p = honesto();
      const arq = path.join(p.entregas, p.nome + '.lock');
      const f = p.pedirNoFundo();
      let viuTomado = false;
      for (let i = 0; i < 12000 && !f.pronto(); i++) { if (!viuTomado && travaOcupada(arq)) viuTomado = true; dormir(5); }
      const r = f.pronto() ? f.ler() : { rc: null, saida: 'não terminou' };
      confere('A4.1.10 durante o pedido o entregar segura <entregas>/<nome>.lock', r.rc === 0 && viuTomado, { r, viuTomado });
      confere('A4.1.10 depois do pedido o lock está solto', fs.existsSync(arq) && !travaOcupada(arq), fs.existsSync(arq));
      const st = fs.existsSync(arq) ? fs.lstatSync(arq) : null;
      confere('A4.1.10 arquivo do lock: arquivo do root 0600', !!st && st.isFile() && st.uid === 0 && (st.mode & 0o7777) === 0o600,
        st && (st.mode & 0o7777).toString(8));
    }
    // Lock que é link (a isca vive no mkdtemp) → recusa, a isca fica intocada e nada é gravado.
    {
      const p = honesto();
      fs.mkdirSync(p.entregas, { mode: 0o700 }); fs.chmodSync(p.entregas, 0o700);
      const isca = path.join(base, p.nome + '.isca-lock'); fs.writeFileSync(isca, 'isca\n', { mode: 0o644 }); fs.chmodSync(isca, 0o644);
      fs.symlinkSync(isca, path.join(p.entregas, p.nome + '.lock'));
      const r = p.pedir();
      const st = fs.statSync(isca);
      confere('A4.1.10 lock que é link → registro_inseguro', recusou(r, 'registro_inseguro'), r);
      confere('A4.1.10 lock que é link → isca intocada, sem registro nem ref', fs.readFileSync(isca, 'utf8') === 'isca\n' && (st.mode & 0o777) === 0o644 &&
        (arqsDe(path.join(p.entregas, p.nome)) || []).length === 0 && p.git('for-each-ref', 'refs/balcao/') === '', (st.mode & 0o777).toString(8));
    }

    // ---------- A4.1.12: SUDO_USER definida → sudo_operador (quem entrega é o root direto, não um operador via sudo) ----------
    for (const valor of ['operador', '']) {
      const p = honesto();
      const r = p.pedir(undefined, { SUDO_USER: valor });
      confere('A4.1.12 SUDO_USER=' + JSON.stringify(valor) + ' → sudo_operador', recusou(r, 'sudo_operador'), r);
      confere('A4.1.12 SUDO_USER=' + JSON.stringify(valor) + ' → nada gravado (sem registro, sem ref, sem lock)',
        (arqsDe(path.join(p.entregas, p.nome)) || []).length === 0 && !fs.existsSync(path.join(p.entregas, p.nome + '.lock')) &&
        p.git('for-each-ref', 'refs/balcao/') === '', arqsDe(p.entregas));
    }
    {
      // Controle: sem SUDO_USER o mesmo projeto entrega.
      const p = honesto();
      const r = p.pedir();
      confere('A4.1.12 controle: sem SUDO_USER → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
    }

    // ---------- A4.1.13: ENTREGA_OK id=<id> head=<sha> base=<sha> alvo=<branch> registro_sha256=<sha256 do arquivo de registro> ----------
    {
      const p = honesto();
      const h = p.head();
      const r = p.pedir();
      const c = okCampos(r);
      const arq = c && path.join(p.entregas, p.nome, c.id + '.json');
      let bytes = null; try { bytes = fs.readFileSync(arq); } catch (e) {}
      confere('A4.1.13 linha de sucesso exata: ENTREGA_OK id= head= base= alvo= registro_sha256= (nessa ordem, nada mais)', r.rc === 0 && !!c, r);
      confere('A4.1.13 head= é o HEAD entregue', !!c && c.head === h, c);
      confere('A4.1.13 base= é a ponta da branch alvo', !!c && c.base === p.git('rev-parse', 'main').trim(), c);
      confere('A4.1.13 alvo= é a branch alvo da config', !!c && c.alvo === 'main', c);
      confere('A4.1.13 registro_sha256= é o sha256 dos bytes do arquivo de registro', !!c && !!bytes && c.registro === sha(bytes), c);
      const r2 = p.pedir();
      confere('A4.1.13 pedido repetido → a mesma linha, byte a byte', r2.rc === 0 && r2.saida === r.saida, { r, r2 });
    }

    // ---------- A4.1.15: pedido repetido refaz TODAS as conferências e só devolve ENTREGA_OK se o registro recalculado
    // for byte a byte igual ao gravado; senão registro_divergente, sem sobrescrever ----------
    {
      // Entrega honesta já feita; devolve o projeto, a 1ª resposta e o arquivo de registro.
      const entregue = () => {
        const p = honesto();
        const r = p.pedir(), c = okCampos(r);
        const arq = c && path.join(p.entregas, p.nome, c.id + '.json');
        return { p, r, c, arq };
      };
      // Adultera o registro no disco (continua arquivo do root 0600) e pede de novo.
      const adulterado = (nome, mexe) => {
        const { p, r, c, arq } = entregue();
        if (!c) { confere('A4.1.15 ' + nome + ': a 1ª entrega passou', false, r); return; }
        const novo = mexe(fs.readFileSync(arq, 'utf8'));
        fs.writeFileSync(arq, novo); fs.chownSync(arq, 0, 0); fs.chmodSync(arq, 0o600);
        const r2 = p.pedir();
        confere('A4.1.15 registro adulterado no disco (' + nome + ') → registro_divergente', recusou(r2, 'registro_divergente'), r2);
        confere('A4.1.15 registro adulterado (' + nome + ') não é sobrescrito', fs.readFileSync(arq, 'utf8') === novo &&
          JSON.stringify(arqsDe(path.join(p.entregas, p.nome))) === JSON.stringify([c.id + '.json']), arqsDe(path.join(p.entregas, p.nome)));
      };
      {
        const { p, r, c, arq } = entregue();
        const antes = c && fs.readFileSync(arq, 'utf8');
        const r2 = p.pedir();
        confere('A4.1.15 controle: registro intacto → ENTREGA_OK de novo, registro igual', r.rc === 0 && r2.rc === 0 && r2.saida === r.saida &&
          fs.readFileSync(arq, 'utf8') === antes, { r, r2 });
      }
      adulterado('mesmo conteúdo, JSON compacto', t => JSON.stringify(JSON.parse(t)) + '\n');
      adulterado('sem o \\n final', t => t.replace(/\n$/, ''));
      adulterado('\\n a mais no fim', t => t + '\n');
      adulterado('espaço a mais numa linha', t => t.replace('\n  "alvo"', '\n   "alvo"'));
      adulterado('quando movido para o início', t => { const o = JSON.parse(t); const { quando, ...resto } = o; return JSON.stringify({ quando, ...resto }, null, 2) + '\n'; });
      adulterado('quando não é data ISO', t => { const o = JSON.parse(t); o.quando = 'ontem'; return JSON.stringify(o, null, 2) + '\n'; });
      adulterado('chave duplicada (a última vale)', t => t.replace('{\n  "projeto": ', '{\n  "projeto": "outro",\n  "projeto": '));
      adulterado('campo a mais', t => { const o = JSON.parse(t); o.extra = 1; return JSON.stringify(o, null, 2) + '\n'; });
      adulterado('commit a menos', t => { const o = JSON.parse(t); o.commits.pop(); return JSON.stringify(o, null, 2) + '\n'; });
      // Refaz TODAS as conferências: com o registro intacto, uma condição quebrada depois da 1ª entrega recusa pela própria condição.
      const refaz = (nome, token, quebra) => {
        const { p, r, c, arq } = entregue();
        const antes = c && fs.readFileSync(arq, 'utf8');
        quebra(p);
        const r2 = p.pedir();
        confere('A4.1.15 pedido repetido refaz as conferências: ' + nome + ' → ' + token, r.rc === 0 && recusou(r2, token), r2);
        confere('A4.1.15 ' + nome + ': registro intacto', !!c && fs.readFileSync(arq, 'utf8') === antes, null);
      };
      refaz('managed-settings deixou de negar Bash', 'invariante_negacoes', p => p.gravarSettings(settingsOk(NEGADAS.filter(x => x !== 'Bash'))));
      refaz('managed-mcp sem o balcão', 'servidor_nome', p => p.gravarMcp({ mcpServers: {} }));
      refaz('parecer apagado', 'revisao_invalida', p => { for (const f of fs.readdirSync(p.pareceres)) fs.unlinkSync(path.join(p.pareceres, f)); });
      refaz('despacho usado apagado', 'commit_sem_sessao', p => fs.unlinkSync(path.join(p.despachos, 'usados', 'toolu_01Ddd.json')));
      refaz('árvore suja', 'head_divergente', p => fs.writeFileSync(path.join(p.raiz, 'sujo.txt'), 'x\n'));
    }

    // ---------- A4.1.16: flock com espera limitada — constante exportada (padrão 30 s), a MESMA no --entregar e no
    // registrar_red/registrar_green (balcao.js); BALCAO_ESPERA_TRAVA_MS só reduz em modo de teste. (O estouro →
    // ocupado_entrega, nada gravado, está nos testes A4.1.10 daqui e do balcao.test.js.) ----------
    {
      // Carrega entregar.js e balcao.js de `pasta` num processo limpo e devolve as constantes e a espera efetiva.
      const espera = (pasta, env = {}) => {
        const js = 'const e = require(' + JSON.stringify(path.join(pasta, 'entregar.js')) + '), b = require(' + JSON.stringify(path.join(pasta, 'balcao.js')) + ');' +
          'process.stdout.write(JSON.stringify({ e: e.ESPERA_TRAVA_PADRAO_MS, b: b.ESPERA_TRAVA_PADRAO_MS,' +
          ' ms: typeof b.esperaTravaMs === "function" ? b.esperaTravaMs() : null }));';
        const x = spawnSync(process.execPath, ['-e', js], { cwd: '/', encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
        try { return JSON.parse(x.stdout); } catch (e) { return { erro: (x.stderr || '').slice(0, 300) }; }
      };
      const p = projeto();
      const t = espera(p.t);
      confere('A4.1.16 entregar.js exporta ESPERA_TRAVA_PADRAO_MS = 30000', t.e === 30000, t);
      confere('A4.1.16 balcao.js usa a MESMA constante (exporta ESPERA_TRAVA_PADRAO_MS === a do entregar.js)', t.b === 30000 && t.b === t.e, t);
      confere('A4.1.16 sem BALCAO_ESPERA_TRAVA_MS a espera é a constante (30 s)', t.ms === 30000, t);
      const t2 = espera(p.t, { BALCAO_ESPERA_TRAVA_MS: '1500' });
      confere('A4.1.16 modo de teste: BALCAO_ESPERA_TRAVA_MS=1500 reduz a espera', t2.ms === 1500, t2);
      for (const v of ['0', 'abc', '-5', '1e3', '99999999', ' 1500', '']) {
        const tv = espera(p.t, { BALCAO_ESPERA_TRAVA_MS: v });
        confere('A4.1.16 modo de teste: BALCAO_ESPERA_TRAVA_MS=' + JSON.stringify(v) + ' inválido → 30 s', tv.ms === 30000, tv);
      }
      // Produção: a mesma cópia sem a marca de modo de teste ignora a variável.
      const prod = fs.mkdtempSync(path.join(base, 'prod-'));
      fs.chmodSync(prod, 0o755);
      for (const f of ARQUIVOS_BALCAO) fs.copyFileSync(path.join(__dirname, f), path.join(prod, f));
      const t3 = espera(prod, { BALCAO_ESPERA_TRAVA_MS: '1500' });
      confere('A4.1.16 produção (sem a marca): BALCAO_ESPERA_TRAVA_MS ignorada → 30 s', t3.ms === 30000, t3);
    }

    // ---------- A4.1.14: o Despacho de cada commit existe em <despachos>/usados/<d>.json (root 0600), com a session_id do
    // trailer Sessao e tool_name registrar_red (RED) / registrar_green (GREEN); um despacho só em UM commit → senão commit_sem_sessao ----------
    {
      // Dois pares honestos; `mexe` recebe as opções de cada um dos 4 commits (r1, g1, r2, g2) e o projeto, antes de montar.
      const montar = (mexe = () => {}) => {
        const p = projeto();
        p.git('checkout', '-q', '-b', 'trabalho');
        const o = { r1: { trailers: tr('sessao-b', 'toolu_01Aaa') }, g1: { trailers: tr('sessao-b', 'toolu_01Bbb') },
          r2: { trailers: tr('sessao-a', 'toolu_01Ccc') }, g2: { trailers: tr('sessao-a', 'toolu_01Ddd') } };
        mexe(o, p);
        red(p, 'tests/a.test.js', 'require("assert")(1)\n', o.r1);
        green(p, 'tests/a.test.js', undefined, o.g1);
        red(p, 'tests/b.test.js', 'require("assert")(2)\n', o.r2);
        green(p, 'tests/b.test.js', { 'src/a.js': 'y\n', 'src/b.js': 'b\n' }, o.g2);
        if (o.depois) o.depois(p);
        return p;
      };
      const caso14 = (nome, mexe) => {
        const p = montar(mexe);
        const r = p.pedir();
        confere('A4.1.14 ' + nome + ' → commit_sem_sessao', recusou(r, 'commit_sem_sessao'), r);
        confere('A4.1.14 ' + nome + ' → nada gravado', (arqsDe(path.join(p.entregas, p.nome)) || []).length === 0 && p.git('for-each-ref', 'refs/balcao/') === '',
          arqsDe(path.join(p.entregas, p.nome)));
      };
      {
        const p = montar();
        const r = p.pedir();
        confere('A4.1.14 controle: despachos usados certos → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      // Os REDs pedidos.
      caso14('despacho inexistente (RED sem usados/<d>.json)', o => { o.r1.usado = false; });
      caso14('despacho inexistente (GREEN sem usados/<d>.json)', o => { o.g2.usado = false; });
      caso14('despacho reaproveitado em 2 commits (dois GREENs, mesma sessão)', o => { o.g2.trailers = tr('sessao-b', 'toolu_01Bbb'); o.r2.trailers = tr('sessao-b', 'toolu_01Ccc'); });
      caso14('despacho reaproveitado em 2 commits (dois REDs, mesma sessão)', o => { o.r2.trailers = tr('sessao-b', 'toolu_01Aaa'); o.g2.trailers = tr('sessao-b', 'toolu_01Ddd'); });
      caso14('tool_name trocado (RED com despacho de registrar_green)', o => { o.r1.usado = reg => { reg.tool_name = FERRAMENTA.GREEN; }; });
      caso14('tool_name trocado (GREEN com despacho de registrar_red)', o => { o.g1.usado = reg => { reg.tool_name = FERRAMENTA.RED; }; });
      // Variantes do mesmo item.
      caso14('session_id do despacho ≠ trailer Sessao', o => { o.g1.usado = reg => { reg.session_id = 'sessao-a'; }; });
      caso14('tool_use_id do arquivo ≠ nome do arquivo', o => { o.r2.usado = reg => { reg.tool_use_id = 'toolu_01Zzz'; }; });
      caso14('despacho só em despachos/ (não consumido)', o => {
        o.r2.usado = false;
        o.depois = p => { const a = path.join(p.despachos, 'despachos', 'toolu_01Ccc.json');
          fs.writeFileSync(a, JSON.stringify({ tool_use_id: 'toolu_01Ccc', session_id: 'sessao-a', tool_name: FERRAMENTA.RED }) + '\n'); fs.chmodSync(a, 0o600); };
      });
      caso14('usados/<d>.json com modo 0644', o => { o.depois = p => fs.chmodSync(path.join(p.despachos, 'usados', 'toolu_01Ddd.json'), 0o644); });
      caso14('usados/<d>.json de outro dono', o => { o.depois = p => fs.chownSync(path.join(p.despachos, 'usados', 'toolu_01Aaa.json'), 1, 1); });
      caso14('usados/<d>.json é link para um registro válido', o => {
        o.depois = p => { const a = path.join(p.despachos, 'usados', 'toolu_01Bbb.json'), alvo = path.join(p.despachos, 'alvo-Bbb.json');
          fs.renameSync(a, alvo); fs.symlinkSync(alvo, a); };
      });
      caso14('usados/<d>.json ilegível', o => { o.depois = p => gravarUsado(p, 'toolu_01Ccc', '{"tool_use_id":'); });
      caso14('pasta usados/ com escrita para outros', o => { o.depois = p => fs.chmodSync(path.join(p.despachos, 'usados'), 0o777); });
    }

    // ---------- AJPLANO (E): a condição 7 aceita o que o balcão grava com o plano da sessão ----------
    // RED com o trailer "Passo: N" (N inteiro ≥ 1) logo antes de Sessao/Despacho; commit "PLANO: <sessao>" que só toca
    // docs/planos/<sessao>.md, com Sessao/Despacho conferidos como nos outros (despacho de registrar_plano da sessão).
    // O passo NÃO é reconferido contra o plano aqui (o balcão já o faz no RED).
    {
      const plano = (p, sessao = 'sessao-a', { trailers = tr(sessao), extra = {}, caminho = 'docs/planos/' + sessao + '.md', assunto = 'PLANO: ' + sessao, usado,
        conteudo = '## Objetivo\nx\n' } = {}) => {
        grava(p, { [caminho]: conteudo, ...extra }); commit(p, assunto + '\n\n' + trailers, { usado });
      };
      const comPasso = (n, sessao = 'sessao-a', d = novoDespacho()) => ({ trailers: 'Passo: ' + n + '\n' + tr(sessao, d) });
      const casoE = (nome, token, montar) => {
        const p = projeto();
        p.git('checkout', '-q', '-b', 'trabalho');
        montar(p);
        const r = p.pedir();
        confere('AJPLANO E: ' + nome + ' → ' + token, recusou(r, token), r);
        confere('AJPLANO E: ' + nome + ' → nada gravado', (arqsDe(path.join(p.entregas, p.nome)) || []).length === 0 && p.git('for-each-ref', 'refs/balcao/') === '',
          arqsDe(path.join(p.entregas, p.nome)));
      };
      // Controle: PLANO, RED com Passo, GREEN; plano novo da mesma sessão (M) e mais um par → ENTREGA_OK, registro com tipo PLANO.
      {
        const p = projeto();
        p.git('checkout', '-q', '-b', 'trabalho');
        plano(p);
        red(p, undefined, undefined, comPasso(1));
        green(p);
        plano(p, 'sessao-a', { conteudo: '## Objetivo\ny\n' });
        // A4.3-9 (fresco): os testes do HEAD rodam de verdade; o teste tem de passar, como o padrão do red().
        red(p, 'tests/b.test.js', 'require("assert")(2)\n', comPasso(12));
        green(p, 'tests/b.test.js', { 'src/b.js': 'b\n' });
        const r = p.pedir();
        confere('AJPLANO E controle: PLANO + RED com "Passo: N" + GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
        let reg = null;
        try { reg = JSON.parse(fs.readFileSync(path.join(p.entregas, p.nome, okDe(r) + '.json'), 'utf8')); } catch (e) {}
        confere('AJPLANO E controle: registro lista os commits PLANO com tipo PLANO',
          reg && JSON.stringify(reg.commits.map(c => c.tipo)) === '["PLANO","RED","GREEN","PLANO","RED","GREEN"]', reg && reg.commits);
      }
      // RED sem Passo (formato de antes) continua aceito: controle do formato antigo já coberto acima (A4.1.7/A4.1.9).
      // Passo malformado.
      for (const [rotulo, n] of [['não numérico', 'x'], ['zero', '0'], ['negativo', '-1'], ['fracionário', '1.5'], ['zero à esquerda', '01'],
        ['vazio', ''], ['com espaço antes do número', ' 1'], ['com sinal', '+1'], ['dois números', '1 2']]) {
        casoE('RED com Passo ' + rotulo, 'commit_estranho', p => { red(p, undefined, undefined, comPasso(n)); green(p); });
      }
      casoE('RED com Passo duplicado', 'commit_estranho', p => { red(p, undefined, undefined, { trailers: 'Passo: 1\nPasso: 1\n' + tr() }); green(p); });
      casoE('RED com Passo longe dos trailers', 'commit_estranho', p => { red(p, undefined, undefined, { trailers: 'Passo: 1\n\n' + tr() }); green(p); });
      casoE('GREEN com Passo', 'commit_estranho', p => { red(p, undefined, undefined, comPasso(1)); green(p, undefined, undefined, comPasso(1)); });
      // PLANO fora do formato.
      casoE('PLANO que mexe noutro arquivo', 'commit_estranho', p => { plano(p, 'sessao-a', { extra: { 'src/a.js': '1\n' } }); red(p); green(p); });
      casoE('PLANO de outra sessão (arquivo)', 'commit_estranho', p => { plano(p, 'sessao-a', { caminho: 'docs/planos/sessao-b.md' }); red(p); green(p); });
      casoE('PLANO com assunto de outra sessão', 'commit_estranho', p => { plano(p, 'sessao-a', { assunto: 'PLANO: sessao-b' }); red(p); green(p); });
      casoE('PLANO fora de docs/planos', 'commit_estranho', p => { plano(p, 'sessao-a', { caminho: 'docs/sessao-a.md' }); red(p); green(p); });
      casoE('PLANO vazio (não toca o plano)', 'commit_estranho', p => { commit(p, 'PLANO: sessao-a\n\n' + tr()); red(p); green(p); });
      casoE('PLANO que apaga o plano', 'commit_estranho', p => { plano(p); p.git('rm', '-q', 'docs/planos/sessao-a.md'); commit(p, 'PLANO: sessao-a\n\n' + tr()); red(p); green(p); });
      casoE('PLANO sobre RED pendente', 'commit_estranho', p => { red(p); plano(p); green(p); });
      casoE('PLANO com Passo', 'commit_estranho', p => { plano(p, 'sessao-a', comPasso(1)); red(p); green(p); });
      // PLANO e o despacho (A4.1.14).
      casoE('PLANO sem despacho', 'commit_sem_sessao', p => { plano(p, 'sessao-a', { usado: false }); red(p); green(p); });
      casoE('PLANO com despacho de registrar_red', 'commit_sem_sessao', p => { plano(p, 'sessao-a', { usado: reg => { reg.tool_name = FERRAMENTA.RED; } }); red(p); green(p); });
      casoE('RED com despacho de registrar_plano', 'commit_sem_sessao', p => { red(p, undefined, undefined, { usado: reg => { reg.tool_name = FERRAMENTA.PLANO; } }); green(p); });
      casoE('PLANO com despacho de outra sessão', 'commit_sem_sessao', p => { plano(p, 'sessao-a', { usado: reg => { reg.session_id = 'sessao-b'; } }); red(p); green(p); });
      casoE('PLANO sem trailers', 'commit_sem_sessao', p => { plano(p, 'sessao-a', { trailers: 'Obs: x' }); red(p); green(p); });
    }
    // ---------- MUDAR PROVA (18/12): RED que muda teste JÁ APROVADO (declarado no plano, pedido pelo humano) ----------
    // O balcão grava, antes de "Passo: N", uma linha "Muda-teste: <arq> anterior=<sha256 da versão do pai>" por teste
    // alterado (o do assunto entre eles). A condição 7 aceita esse RED só assim: cada arquivo tocado é teste (testes.pasta)
    // declarado numa linha, com status M e o sha anterior igual ao blob do pai, e com "Passo: N". Sem a linha, continua
    // "RED só com teste novo" (o caso 'RED que altera teste existente' acima).
    {
      const VELHO_A = 'require("assert")(0 === 0)\n', VELHO_B = 'require("assert")(1 === 1)\n', NOVO = 'require("assert")(2)\n', NOVO_B = 'require("assert")(3)\n';
      const muda = (pares, n = 1, sessao = 'sessao-a') => ({ trailers: pares.map(([a, c]) => 'Muda-teste: ' + a + ' anterior=' + sha(c) + '\n').join('') +
        (n === null ? '' : 'Passo: ' + n + '\n') + tr(sessao) });
      const preparo = p => { grava(p, { 'tests/a.test.js': VELHO_A, 'tests/b.test.js': VELHO_B, 'src/z.test.js': 'z\n' }); commit(p, 'base 2'); p.git('checkout', '-q', '-b', 'trabalho'); };
      const casoM = (nome, token, montar) => {
        const p = projeto(); preparo(p); montar(p);
        const r = p.pedir();
        confere('MUDAR PROVA: ' + nome + ' → ' + token, recusou(r, token), r);
      };
      // Controles: 1 e 2 provas mudadas no mesmo RED.
      {
        const p = projeto(); preparo(p);
        red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', VELHO_A]]));
        green(p);
        const r = p.pedir();
        confere('MUDAR PROVA controle: RED que muda 1 teste declarado (sha anterior certo) + GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      {
        const p = projeto(); preparo(p);
        red(p, 'tests/a.test.js', NOVO, { extra: { 'tests/b.test.js': NOVO_B }, ...muda([['tests/a.test.js', VELHO_A], ['tests/b.test.js', VELHO_B]]) });
        green(p);
        const r = p.pedir();
        confere('MUDAR PROVA controle: RED que muda 2 testes declarados + GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      casoM('sha anterior que não bate com o pai', 'commit_estranho', p => { red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', 'outro\n']])); green(p); });
      casoM('Muda-teste em teste novo (status A)', 'commit_estranho', p => { red(p, 'tests/c.test.js', NOVO, muda([['tests/c.test.js', '']])); green(p, 'tests/c.test.js'); });
      casoM('Muda-teste sem Passo', 'commit_estranho', p => { red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', VELHO_A]], null)); green(p); });
      casoM('2 testes mudados, só 1 declarado', 'commit_estranho', p => { red(p, 'tests/a.test.js', NOVO, { extra: { 'tests/b.test.js': NOVO_B }, ...muda([['tests/a.test.js', VELHO_A]]) }); green(p); });
      casoM('declara outro teste, não o do assunto', 'commit_estranho', p => { red(p, 'tests/a.test.js', NOVO, { extra: { 'tests/b.test.js': NOVO_B }, ...muda([['tests/b.test.js', VELHO_B]]) }); green(p); });
      casoM('Muda-teste repetido', 'commit_estranho', p => { red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', VELHO_A], ['tests/a.test.js', VELHO_A]])); green(p); });
      casoM('Muda-teste fora da pasta de testes', 'commit_estranho', p => { red(p, 'tests/a.test.js', NOVO, { extra: { 'src/z.test.js': 'w\n' }, ...muda([['tests/a.test.js', VELHO_A], ['src/z.test.js', 'z\n']]) }); green(p); });
      casoM('Muda-teste só de outro teste (o do assunto intacto)', 'commit_estranho', p => { red(p, 'tests/a.test.js', VELHO_A, { extra: { 'tests/b.test.js': NOVO_B }, ...muda([['tests/b.test.js', VELHO_B]]) }); green(p); });
      casoM('Muda-teste mal formado', 'commit_estranho', p => { red(p, 'tests/a.test.js', NOVO, { trailers: 'Muda-teste: tests/a.test.js anterior=xyz\nPasso: 1\n' + tr() }); green(p); });
      casoM('Muda-teste depois do Passo', 'commit_estranho', p => { red(p, 'tests/a.test.js', NOVO, { trailers: 'Passo: 1\nMuda-teste: tests/a.test.js anterior=' + sha(VELHO_A) + '\n' + tr() }); green(p); });
      // ---------- I2 (18/12): cadeia RED → RED(corrige) → GREEN, como o balcão grava ----------
      // O RED corrigido é filho do RED pendente, no MESMO teste, com "corrige RED anterior: <motivo>" logo depois da linha
      // vazia. No que muda prova, as linhas Muda-teste repetem o sha da prova ORIGINAL (o pai da cadeia, não o RED de baixo).
      const CORR = 'corrige RED anterior: faltava um caso\n';
      const NOVO2 = 'require("assert")(4)\n';
      const ramo = p => { p.git('checkout', '-q', '-b', 'trabalho'); };
      {
        const p = projeto(); ramo(p);
        red(p); red(p, 'tests/a.test.js', 'require("assert")(5)\n', { trailers: CORR + tr() }); green(p);
        const r = p.pedir();
        confere('I2 controle: RED → RED(corrige) no mesmo teste → GREEN (sem muda-teste) → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      {
        const p = projeto(); ramo(p);
        red(p); red(p, 'tests/a.test.js', 'require("assert")(5)\n', { trailers: CORR + tr() }); red(p, 'tests/a.test.js', 'require("assert")(6)\n', { trailers: CORR + tr() }); green(p);
        const r = p.pedir();
        confere('I2 controle: RED → 2 correções → GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      {
        const p = projeto(); preparo(p);
        red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', VELHO_A]]));
        red(p, 'tests/a.test.js', NOVO2, { trailers: CORR + muda([['tests/a.test.js', VELHO_A]]).trailers });
        green(p);
        const r = p.pedir();
        confere('I2 controle: RED que muda prova → RED(corrige) com o sha da prova ORIGINAL → GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      {
        const p = projeto(); preparo(p);
        red(p, 'tests/a.test.js', NOVO, { extra: { 'tests/b.test.js': NOVO_B }, ...muda([['tests/a.test.js', VELHO_A], ['tests/b.test.js', VELHO_B]]) });
        red(p, 'tests/a.test.js', NOVO2, { trailers: CORR + muda([['tests/a.test.js', VELHO_A], ['tests/b.test.js', VELHO_B]]).trailers });
        green(p);
        const r = p.pedir();
        confere('I2 controle: RED que muda 2 provas → RED(corrige) só do principal → GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      const casoC = (nome, montar, prep = true) => {
        const p = projeto(); if (prep) preparo(p); else ramo(p); montar(p);
        const r = p.pedir();
        confere('I2: ' + nome + ' → commit_estranho', recusou(r, 'commit_estranho'), r);
      };
      casoC('corrige sem RED pendente', p => { red(p, 'tests/a.test.js', NOVO2, { trailers: CORR + tr() }); green(p); }, false);
      casoC('corrige de OUTRO teste', p => { red(p); red(p, 'tests/c.test.js', NOVO2, { trailers: CORR + tr() }); green(p, 'tests/c.test.js'); }, false);
      casoC('corrige de OUTRO teste já existente (status M)', p => { red(p, 'tests/c.test.js', NOVO); red(p, 'tests/b.test.js', NOVO2, { trailers: CORR + tr() }); green(p, 'tests/b.test.js'); });
      casoC('RED sem corrige sobre RED pendente', p => { red(p); red(p, 'tests/a.test.js', NOVO2); green(p); }, false);
      casoC('corrige que toca outro arquivo', p => { red(p); red(p, 'tests/a.test.js', NOVO2, { trailers: CORR + tr(), extra: { 'tests/c.test.js': NOVO } }); green(p); }, false);
      casoC('corrige com motivo vazio', p => { red(p); red(p, 'tests/a.test.js', NOVO2, { trailers: 'corrige RED anterior: \n' + tr() }); green(p); }, false);
      casoC('corrige depois do Passo', p => { red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', VELHO_A]]));
        red(p, 'tests/a.test.js', NOVO2, { trailers: 'Muda-teste: tests/a.test.js anterior=' + sha(VELHO_A) + '\nPasso: 1\n' + CORR + tr() }); green(p); });
      casoC('corrige de RED que muda prova sem as linhas Muda-teste', p => { red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', VELHO_A]]));
        red(p, 'tests/a.test.js', NOVO2, { trailers: CORR + 'Passo: 1\n' + tr() }); green(p); });
      casoC('corrige com sha da prova que não é o da ORIGINAL (é o do RED de baixo)', p => { red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', VELHO_A]]));
        red(p, 'tests/a.test.js', NOVO2, { trailers: CORR + muda([['tests/a.test.js', NOVO]]).trailers }); green(p); });
      casoC('corrige de RED de teste novo que ganha Muda-teste', p => { red(p, 'tests/c.test.js', NOVO);
        red(p, 'tests/c.test.js', NOVO2, { trailers: CORR + muda([['tests/c.test.js', NOVO]]).trailers }); green(p, 'tests/c.test.js'); });
      // ---------- MUDATESTE PENDENTE (18/12): o corrige acrescenta Muda-teste de prova declarada no plano DEPOIS do RED ----------
      // Caso real: RED de teste NOVO pendente; o humano manda mudar uma prova aprovada; o plano ganha "muda-teste:" no passo
      // do RED; o corrige leva a prova em "outros". O commit repete as linhas Muda-teste do RED pendente (mesma ordem) e
      // acrescenta as novas, cada uma com o sha do blob do pai (a prova aprovada); toca só o teste do assunto e esses testes.
      {
        const p = projeto(); preparo(p);
        red(p, 'tests/c.test.js', NOVO);
        red(p, 'tests/c.test.js', NOVO, { extra: { 'tests/b.test.js': NOVO_B }, trailers: CORR + muda([['tests/b.test.js', VELHO_B]]).trailers });
        green(p, 'tests/c.test.js');
        const r = p.pedir();
        confere('MUDATESTE PENDENTE controle: RED de teste novo → RED(corrige) que só muda a prova declarada (Muda-teste novo) → GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      {
        const p = projeto(); preparo(p);
        red(p, 'tests/c.test.js', NOVO);
        red(p, 'tests/c.test.js', NOVO2, { extra: { 'tests/a.test.js': NOVO, 'tests/b.test.js': NOVO_B }, trailers: CORR + muda([['tests/a.test.js', VELHO_A], ['tests/b.test.js', VELHO_B]]).trailers });
        green(p, 'tests/c.test.js');
        const r = p.pedir();
        confere('MUDATESTE PENDENTE controle: RED de teste novo → RED(corrige) do teste + 2 provas declaradas → GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      {
        const p = projeto(); preparo(p);
        red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', VELHO_A]]));
        red(p, 'tests/a.test.js', NOVO2, { extra: { 'tests/b.test.js': NOVO_B }, trailers: CORR + muda([['tests/a.test.js', VELHO_A], ['tests/b.test.js', VELHO_B]]).trailers });
        green(p);
        const r = p.pedir();
        confere('MUDATESTE PENDENTE controle: RED que muda prova → RED(corrige) que acrescenta Muda-teste de outra prova → GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      casoC('corrige com Muda-teste novo e sha anterior que não é o do pai', p => { red(p, 'tests/c.test.js', NOVO);
        red(p, 'tests/c.test.js', NOVO, { extra: { 'tests/b.test.js': NOVO_B }, trailers: CORR + muda([['tests/b.test.js', NOVO_B]]).trailers }); green(p, 'tests/c.test.js'); });
      casoC('corrige com Muda-teste novo de arquivo que ele não toca', p => { red(p, 'tests/c.test.js', NOVO);
        red(p, 'tests/c.test.js', NOVO2, { trailers: CORR + muda([['tests/b.test.js', VELHO_B]]).trailers }); green(p, 'tests/c.test.js'); });
      casoC('corrige que toca prova aprovada sem Muda-teste', p => { red(p, 'tests/c.test.js', NOVO);
        red(p, 'tests/c.test.js', NOVO2, { extra: { 'tests/b.test.js': NOVO_B }, trailers: CORR + tr() }); green(p, 'tests/c.test.js'); });
      casoC('corrige que perde um Muda-teste do RED pendente', p => {
        red(p, 'tests/a.test.js', NOVO, { extra: { 'tests/b.test.js': NOVO_B }, ...muda([['tests/a.test.js', VELHO_A], ['tests/b.test.js', VELHO_B]]) });
        red(p, 'tests/a.test.js', NOVO2, { trailers: CORR + muda([['tests/a.test.js', VELHO_A]]).trailers }); green(p); });
      casoC('corrige que repete Muda-teste do RED pendente como novo', p => { red(p, 'tests/a.test.js', NOVO, muda([['tests/a.test.js', VELHO_A]]));
        red(p, 'tests/a.test.js', NOVO2, { trailers: CORR + muda([['tests/a.test.js', VELHO_A], ['tests/a.test.js', VELHO_A]]).trailers }); green(p); });
      casoC('corrige com Muda-teste novo fora de testes.pasta', p => { red(p, 'tests/c.test.js', NOVO);
        red(p, 'tests/c.test.js', NOVO2, { extra: { 'src/z.test.js': 'w\n' }, trailers: CORR + muda([['src/z.test.js', 'z\n']]).trailers }); green(p, 'tests/c.test.js'); });
    }
    // ---------- NOME PROIBIDO (23/12): o GREEN não entrega arquivo da família proibida, em qualquer profundidade e caixa ----------
    for (const a of ['src/package.json', 'src/sub/.npmrc', 'src/.gitattributes', 'src/sub/.gitignore', 'src/.gitmodules', 'src/AGENTS.md', 'src/CLAUDE.local.md',
      'src/claude.MD', 'src/Node_Modules/x.js'])
      caso('NOME PROIBIDO: GREEN com ' + a, 'commit_estranho', p => { red(p); green(p, undefined, { 'src/a.js': 'x\n', [a]: '{}\n' }); });
    confere('NOME PROIBIDO controle: GREEN com .json comum entrega', (() => {
      const p = projeto(); p.git('checkout', '-q', '-b', 'trabalho'); red(p); green(p, undefined, { 'src/a.js': 'x\n', 'src/dados.json': '{}\n' }); return okDe(p.pedir()) !== null; })());
    // ---------- APOIO DO RED (23/12): a regra do arquivo de apoio (uma função só, usada pelo balcão e pela condição 7) ----------
    {
      const { motivoApoio = () => '?', motivoPastasDeApoio = () => '?' } = require('./entregar');
      const cfgT = { pasta: 'test/vnext', sufixo: '.test.js' }, T = 'test/vnext/foo.test.js';
      const serve = (a, teste = T, c = cfgT) => motivoApoio(a, teste, c) === null;
      for (const e of ['js', 'mjs', 'cjs', 'json', 'sql', 'txt', 'csv', 'xml', 'html'])
        confere('APOIO REGRA: extensão .' + e + ' serve', serve('test/vnext/foo.apoio/Caso_1-b.' + e));
      for (const a of ['test/vnext/x.json', 'test/vnext/foo/x.json', 'test/vnext/bar.apoio/x.json', 'test/vnext/Foo.apoio/x.json', 'test/foo.apoio/x.json', 'test/vnext/foo.apoio/sub/x.json',
        'test/vnext/foo.apoio/../x.json', './test/vnext/foo.apoio/x.json', 'test/vnext/foo.apoio/', 'test/vnext/foo.apoio', 'src/x.json', '', null, undefined, {},
        ...['x', 'x.md', 'x.sh', 'x.node', 'x.ts', 'x.wasm', 'x.JSON', 'x.json ', 'x.json\n', 'a.b.json', '.json', 'é.json', 'a b.json', 'a,b.json', 'a*.json', 'index.js', 'INDEX.html',
          'package.json', 'Package-Lock.json', '.gitattributes', '.gitignore', '.npmrc', 'CLAUDE.md', 'x.test.js'].map(n => 'test/vnext/foo.apoio/' + n)])
        confere('APOIO REGRA: não serve ' + JSON.stringify(a), !serve(a) && motivoApoio(a, T, cfgT) !== '?');
      confere('APOIO REGRA: o nome não pode terminar no padrão de teste (padrão sem ponto)', !serve('t/a.apoio/x_test.js', 't/a_test.js', { pasta: 't', sufixo: '_test.js' }) &&
        !serve('t/a.apoio/x_TEST.js', 't/a_test.js', { pasta: 't', sufixo: '_test.js' }) && serve('t/a.apoio/x.js', 't/a_test.js', { pasta: 't', sufixo: '_test.js' }));
      confere('APOIO REGRA: teste dentro de outra pasta de apoio não tem pasta própria', !serve('test/vnext/a.apoio/foo.apoio/x.json', 'test/vnext/a.apoio/foo.test.js'));
      const arv = (...l) => motivoPastasDeApoio(l.map(x => (typeof x === 'string' ? { modo: '100644', caminho: x } : x)), cfgT);
      const D = 'test/vnext/foo.apoio/';
      confere('APOIO REGRA: árvore boa', arv(T, 'test/vnext/util.js', 'test/vnext/util.json', D + 'a.js', D + 'b.json', 'test/vnext/bar.apoio/a.json', 'src/x.apoio/index.js') === null);
      for (const [n, ...l] of [['mesmo nome', D + 'a.js', D + 'a.json'], ['mesmo nome em outra caixa', D + 'Caso.js', D + 'cASO.txt'], ['index', D + 'index.js'], ['subpasta', D + 'sub/a.js'],
        ['nome proibido', D + 'package.json'], ['extensão', D + 'a.md'], ['teste na pasta de apoio', D + 'a.test.js'], ['pasta de apoio dentro da outra', D + 'b.apoio/a.js'],
        ['link', { modo: '120000', caminho: D + 'a.js' }], ['executável', { modo: '100755', caminho: D + 'a.js' }], ['pasta que é link', { modo: '120000', caminho: 'test/vnext/foo.apoio' }]])
        confere('APOIO REGRA: árvore recusada: ' + n, typeof arv(...l) === 'string' && arv(...l) !== '?', arv(...l));
    }
    // O balcão grava, nesta ordem: [corrige] [Muda-teste...] [Apoio...] [Passo]. O commit toca exatamente teste(s) e apoios declarados, e a árvore
    // final é conferida inteira. Um projeto só, com o ramo refeito da base a cada caso (a recusa e o aceite não dependem do caso anterior).
    {
      const T = 'tests/novo.test.js', TXT = 'require("assert")(1)\n', TXT2 = 'require("assert")(2)\n', VELHO_T = 'require("assert")(3)\n', P = 'tests/novo.apoio/';
      const U = P + 'util.js', F = P + 'caso.json', TV = 'tests/velho.test.js', A = 'tests/velho.apoio/dados.json', V = 'tests/util_velho.js';
      const VELHO = 'exports.n = 1;\n', NOVO = 'exports.n = 2;\n', JS = 'exports.u = 1;\n', JSON_F = '{"n":1}\n';
      const apoio = arqs => Object.entries(arqs).map(([a, c]) => 'Apoio: ' + a + ' sha256=' + sha(c) + '\n').join('');
      const muda = arqs => Object.entries(arqs).map(([a, c]) => 'Muda-teste: ' + a + ' anterior=' + sha(c) + '\n').join('');
      const CORR = 'corrige RED anterior: faltava um caso\n', PASSO = 'Passo: 1\n';
      const p = projeto();
      const abs = a => path.join(p.raiz, a);
      grava(p, { [TV]: VELHO_T, [A]: JSON_F, [V]: VELHO, 'tests/alvo.txt': 'x\n' });
      commit(p, 'base apoio');
      // corpo = linhas antes dos trailers; extra = os outros arquivos do commit.
      const r1 = (corpo, extra = {}, teste = T, txt = TXT) => red(p, teste, txt, { trailers: corpo + tr(), extra });
      const pedir = montar => {
        p.git('checkout', '-q', '-f', '-B', 'trabalho', 'main'); p.git('clean', '-qfd');
        montar();
        return p.pedir();
      };
      const aceita = (nome, montar) => { const r = pedir(montar); confere('APOIO controle: ' + nome + ' → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r); };
      const recusaApoio = (nome, motivo, montar) => { const r = pedir(montar); confere('APOIO: ' + nome + ' → commit_estranho', recusou(r, 'commit_estranho') && r.saida.includes(motivo), { motivo, ...r }); };
      const par = { [U]: JS, [F]: JSON_F };
      aceita('RED com dois apoios novos + GREEN', () => { r1(apoio(par) + PASSO, par); green(p, T); });
      aceita('RED com apoio novo sem Passo (config sem plano) + GREEN', () => { r1(apoio({ [U]: JS }), { [U]: JS }); green(p, T); });
      aceita('teste aprovado mudado com apoio novo na pasta dele', () => { const N = 'tests/velho.apoio/outro.json'; r1(muda({ [TV]: VELHO_T }) + apoio({ [N]: JSON_F }) + PASSO, { [N]: JSON_F }, TV); green(p, TV); });
      aceita('corrige repete a linha do apoio pendente e traz apoio novo', () => { r1(apoio({ [U]: JS }) + PASSO, { [U]: JS }); r1(CORR + apoio(par) + PASSO, { [F]: JSON_F }, T, TXT2); green(p, T); });
      aceita('JUNTAR de ajudante com apoio no RED', () => { juntarLado(p, 'A1', () => { r1(apoio(par) + PASSO, par); green(p, T); }); });
      // Conjunto exato: teste(s) e apoios declarados.
      const NAO_NOVO = 'não é arquivo novo deste commit';
      recusaApoio('apoio no commit sem linha', 'RED não é só o teste novo', () => { r1(apoio({ [U]: JS }) + PASSO, par); green(p, T); });
      recusaApoio('linha Apoio sem arquivo', NAO_NOVO, () => { r1(apoio(par) + PASSO, { [U]: JS }); green(p, T); });
      recusaApoio('linha Apoio repetida', 'linha Apoio repetida', () => { r1(apoio({ [U]: JS }) + apoio({ [U]: JS }) + PASSO, { [U]: JS }); green(p, T); });
      recusaApoio('sha256 da linha não é o do arquivo', 'sha256 do apoio', () => { r1(apoio({ [U]: NOVO }) + PASSO, { [U]: JS }); green(p, T); });
      // Posição e formato: só o que o balcão grava.
      const FORMA = 'não é RED, GREEN, PLANO nem COBERTURA';
      recusaApoio('Apoio depois do Passo', FORMA, () => { r1(PASSO + apoio({ [U]: JS }), { [U]: JS }); green(p, T); });
      recusaApoio('Apoio antes do Muda-teste', FORMA, () => { const N = 'tests/velho.apoio/outro.json'; r1(apoio({ [N]: JSON_F }) + muda({ [TV]: VELHO_T }) + PASSO, { [N]: JSON_F }, TV); green(p, TV); });
      recusaApoio('Apoio com sha256 curto', FORMA, () => { r1(apoio({ [U]: JS }).replace(/.\n$/, '\n') + PASSO, { [U]: JS }); green(p, T); });
      recusaApoio('Apoio com texto a mais na linha', FORMA, () => { r1(apoio({ [U]: JS }).replace(/\n$/, ' x\n') + PASSO, { [U]: JS }); green(p, T); });
      // Lugar, nome e tipo do arquivo.
      const RUIM = 'não serve de apoio';
      for (const [nome, a] of [['fora da pasta de testes', 'src/novo.json'], ['solto na pasta de testes', 'tests/util.js'], ['na pasta de outro teste', 'tests/velho.apoio/novo.json'], ['em subpasta', P + 'sub/x.json'],
        ['com nome proibido', P + 'package.json'], ['de extensão fora da lista', P + 'x.md'], ['index', P + 'index.js'], ['com o padrão de teste', P + 'x.test.js']])
        recusaApoio('apoio ' + nome, RUIM, () => { r1(apoio({ [a]: JSON_F }) + PASSO, { [a]: JSON_F }); green(p, T); });
      const MODO = 'link simbólico ou modo diferente';
      recusaApoio('apoio novo que é link simbólico', MODO, () => { fs.mkdirSync(abs(P)); fs.symlinkSync('../alvo.txt', abs(P + 'link.txt')); r1(apoio({ [P + 'link.txt']: '../alvo.txt' }) + PASSO); green(p, T); });
      recusaApoio('apoio novo executável (0755)', MODO, () => { fs.mkdirSync(abs(P)); fs.writeFileSync(abs(U), JS); fs.chmodSync(abs(U), 0o755); r1(apoio({ [U]: JS }) + PASSO); green(p, T); });
      // Apoio que já existia no pai: nunca muda, com ou sem Muda-teste.
      recusaApoio('apoio que já existia, com linha Apoio', NAO_NOVO, () => { r1(muda({ [TV]: VELHO_T }) + apoio({ [A]: '{}\n' }) + PASSO, { [A]: '{}\n' }, TV); green(p, TV); });
      const FORA = 'Muda-teste fora de testes.pasta ou sem o teste do assunto';
      recusaApoio('Muda-teste de apoio da pasta própria', FORA, () => { r1(muda({ [TV]: VELHO_T, [A]: JSON_F }) + PASSO, { [A]: '{}\n' }, TV); green(p, TV); });
      recusaApoio('Muda-teste de ajudante solto', FORA, () => { r1(muda({ [TV]: VELHO_T, [V]: VELHO }) + PASSO, { [V]: NOVO }, TV); green(p, TV); });
      recusaApoio('teste novo com Muda-teste de ajudante', FORA, () => { r1(muda({ [V]: VELHO }) + PASSO, { [V]: NOVO }); green(p, T); });
      // Correção: as linhas do RED pendente seguem, e o apoio dele não muda mais.
      const pend = () => r1(apoio({ [U]: JS }) + PASSO, { [U]: JS });
      const SEM_PEND = 'RED corrigido sem as linhas Apoio do RED pendente', REGRAVA = 'RED corrigido não regrava só';
      recusaApoio('corrige que perde a linha do apoio pendente', SEM_PEND, () => { pend(); r1(CORR + PASSO, {}, T, TXT2); green(p, T); });
      recusaApoio('corrige que troca o sha256 do apoio pendente', SEM_PEND, () => { pend(); r1(CORR + apoio({ [U]: NOVO }) + PASSO, { [U]: NOVO }, T, TXT2); green(p, T); });
      recusaApoio('corrige que muda o apoio pendente e mantém a linha', REGRAVA, () => { pend(); r1(CORR + apoio({ [U]: JS }) + PASSO, { [U]: NOVO }, T, TXT2); green(p, T); });
      recusaApoio('corrige que muda o apoio pendente com Muda-teste', 'RED corrigido com Muda-teste novo inválido', () => { pend(); r1(CORR + muda({ [U]: JS }) + apoio({ [U]: JS }) + PASSO, { [U]: NOVO }, T, TXT2); green(p, T); });
      recusaApoio('corrige com apoio novo sem linha', REGRAVA, () => { pend(); r1(CORR + apoio({ [U]: JS }) + PASSO, { [F]: JSON_F }, T, TXT2); green(p, T); });
      recusaApoio('corrige que apaga o apoio pendente e mantém a linha', REGRAVA, () => { pend(); fs.unlinkSync(abs(U)); r1(CORR + apoio({ [U]: JS }) + PASSO, {}, T, TXT2); green(p, T); });
      // GREEN: nunca toca apoio nem teste, listado ou não.
      recusaApoio('GREEN que muda o apoio do RED (listado)', 'arquivo fora de config.codigo', () => { pend(); green(p, T, { 'src/a.js': 'x\n', [U]: NOVO }); });
      recusaApoio('GREEN que muda o apoio do RED (não listado)', 'GREEN não toca exatamente', () => { pend(); green(p, T, { 'src/a.js': 'x\n', [U]: NOVO }, { lista: ['src/a.js'] }); });
      recusaApoio('GREEN com linha Apoio', FORMA, () => { pend(); green(p, T, { 'src/a.js': 'x\n' }, { lista: ['src/a.js'], trailers: apoio({ [F]: JSON_F }) + tr() }); });
      recusaApoio('lado do JUNTAR com apoio sem linha', 'RED não é só o teste novo', () => { juntarLado(p, 'B2', () => { r1(PASSO, { [U]: JS }); green(p, T); }); });
      // Árvore final: cada commit está na forma certa, mas a pasta de apoio que se entrega não serve.
      const ARVORE = 'pasta de apoio da árvore final';
      recusaApoio('dois apoios de mesmo nome no mesmo RED', ARVORE, () => { const N = P + 'UTIL.json'; r1(apoio({ [U]: JS, [N]: JSON_F }) + PASSO, { [U]: JS, [N]: JSON_F }); green(p, T); });
      recusaApoio('apoio novo na frente do que já existia', ARVORE, () => { const N = 'tests/velho.apoio/dados.js'; r1(muda({ [TV]: VELHO_T }) + apoio({ [N]: JS }) + PASSO, { [N]: JS }, TV); green(p, TV); });
      recusaApoio('dois ajudantes, um arquivo de cada, mesmo nome', ARVORE, () => {
        const lado = (N, c, s) => () => { r1(muda({ [TV]: VELHO_T }) + apoio({ [N]: c }) + PASSO, { [N]: c }, TV, TXT); green(p, TV, { ['src/' + s + '.js']: 'x\n' }); };
        p.git('checkout', '-q', '-b', 'ajudante/D4'); lado('tests/velho.apoio/regra.js', JS, 'd')(); p.git('checkout', '-q', 'trabalho');
        juntarLado(p, 'C3', lado('tests/velho.apoio/regra.json', JSON_F, 'c'));
        p.git('merge', '-q', '--no-ff', '-m', trJ('D4'), 'ajudante/D4');
      });
      // Os cenários IMPORTANTES da revisão que davam ENTREGA_OK (o 2 e o "solto na pasta de testes" estão acima).
      recusaApoio('cenário 1: tests/velho.test na frente do teste aprovado', RUIM, () => { r1(apoio({ 'tests/velho.test': JS }) + PASSO, { 'tests/velho.test': JS }); green(p, T); });
      recusaApoio('cenário 3: fixture nova em pasta de outro teste', RUIM, () => { r1(apoio({ 'tests/casos/a.json': JSON_F }) + PASSO, { 'tests/casos/a.json': JSON_F }); green(p, T); });
      for (const n of ['.gitattributes', '.gitignore'])
        recusaApoio('cenário 4: tests/' + n, RUIM, () => { r1(apoio({ ['tests/' + n]: '* -diff\n' }) + PASSO, { ['tests/' + n]: '* -diff\n' }); green(p, T); });
    }
    // ---------- COBERTURA (19/12): teste de cobertura para comportamento que já existe (registrar_cobertura) ----------
    // O balcão grava "COBERTURA: <teste> sha256=<h>", linha vazia, "Passo: N" e os trailers Sessao/Despacho (despacho de
    // registrar_cobertura). A condição 7 aceita esse commit só assim: um teste de testes.pasta, novo (A) ou existente (M)
    // em que só se acrescentaram linhas (as do pai seguem, na mesma ordem), com o sha256 do assunto, fora de RED pendente.
    {
      const VELHO = 'require("assert")(1)\n', MAIS = 'require("assert")(2)\n';
      const cob = (p, teste, conteudo, { trailers = 'Passo: 1\n' + tr(), extra = {}, hash = sha(conteudo), usado } = {}) => {
        grava(p, { [teste]: conteudo, ...extra }); commit(p, 'COBERTURA: ' + teste + ' sha256=' + hash + '\n\n' + trailers, { usado });
      };
      const preparo = p => { grava(p, { 'tests/a.test.js': VELHO, 'src/z.test.js': 'z\n' }); commit(p, 'base 2'); p.git('checkout', '-q', '-b', 'trabalho'); };
      const casoK = (nome, token, montar) => {
        const p = projeto(); preparo(p); montar(p);
        const r = p.pedir();
        confere('COBERTURA: ' + nome + ' → ' + token, recusou(r, token), r);
      };
      // Controles: acréscimo em teste existente (linha antes e depois) + teste novo + RED/GREEN; e só COBERTURA.
      {
        const p = projeto(); preparo(p);
        cob(p, 'tests/a.test.js', 'require("assert")(3)\n' + VELHO + MAIS);
        cob(p, 'tests/c.test.js', MAIS, { trailers: 'Passo: 2\n' + tr() });
        red(p, 'tests/b.test.js'); green(p, 'tests/b.test.js');
        const r = p.pedir();
        confere('COBERTURA controle: COBERTURA (M, só acréscimo) + COBERTURA (A) + RED + GREEN → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
        let reg = null;
        try { reg = JSON.parse(fs.readFileSync(path.join(p.entregas, p.nome, okDe(r) + '.json'), 'utf8')); } catch (e) {}
        confere('COBERTURA controle: registro lista os commits COBERTURA com tipo COBERTURA',
          reg && JSON.stringify(reg.commits.map(c => c.tipo)) === '["COBERTURA","COBERTURA","RED","GREEN"]', reg && reg.commits);
      }
      {
        const p = projeto(); preparo(p);
        cob(p, 'tests/a.test.js', VELHO + MAIS);
        const r = p.pedir();
        confere('COBERTURA controle: só um commit COBERTURA → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
      }
      casoK('COBERTURA sem Passo', 'commit_estranho', p => { cob(p, 'tests/a.test.js', VELHO + MAIS, { trailers: tr() }); });
      casoK('COBERTURA com outra linha no corpo', 'commit_estranho', p => { cob(p, 'tests/a.test.js', VELHO + MAIS, { trailers: 'Passo: 1\nObs: x\n' + tr() }); });
      casoK('COBERTURA que remove linha do teste', 'commit_estranho', p => { cob(p, 'tests/a.test.js', MAIS); });
      casoK('COBERTURA que altera linha do teste', 'commit_estranho', p => { cob(p, 'tests/a.test.js', VELHO.replace('1', '5') + MAIS); });
      casoK('COBERTURA que toca código junto', 'commit_estranho', p => { cob(p, 'tests/a.test.js', VELHO + MAIS, { extra: { 'src/a.js': 'x\n' } }); });
      casoK('COBERTURA fora de testes.pasta', 'commit_estranho', p => { cob(p, 'src/z.test.js', 'z\nw\n'); });
      casoK('COBERTURA com sha256 que não bate', 'commit_estranho', p => { cob(p, 'tests/a.test.js', VELHO + MAIS, { hash: sha('outro') }); });
      casoK('COBERTURA sobre RED pendente (GREEN depois)', 'commit_estranho', p => { red(p, 'tests/b.test.js'); cob(p, 'tests/a.test.js', VELHO + MAIS); green(p, 'tests/b.test.js'); });
      casoK('COBERTURA com despacho de outra ferramenta', 'commit_sem_sessao', p => {
        cob(p, 'tests/a.test.js', VELHO + MAIS, { usado: reg => { reg.tool_name = 'mcp__balcao__registrar_red'; } }); });
    }
    // ---------- Item 8: o canário de ferramentas saiu da entrega: um registro CANARIO_FALHOU nas portas não barra. ----------
    {
      const p = projeto();
      p.git("checkout", "-q", "-b", "trabalho");
      red(p, "tests/a.test.js", "require(\"assert\")(1)\n", { trailers: tr("sessao-b") });
      green(p, "tests/a.test.js", undefined, { trailers: tr("sessao-b") });
      const stop = path.join(base, p.nome + ".portas", "stop");
      fs.mkdirSync(stop, { recursive: true });
      fs.writeFileSync(path.join(stop, "canario_sessao-b.json"), JSON.stringify({ session_id: "sessao-b", veredito: "CANARIO_FALHOU" }) + "\n");
      const r = p.pedir(undefined, { BALCAO_PORTAS: path.dirname(stop) });
      confere("item 8: registro CANARIO_FALHOU nas portas → ENTREGA_OK", r.rc === 0 && okDe(r) !== null, r);
    }

    // ---------- A4.3 condição 9: resultado fresco — num worktree limpo de HEAD, o comando de teste da config passa
    // AGORA. Falha → teste_fresco_falhou com o rc. ----------
    {
      const registroDe = (p, r) => { const c = okDe(r); try { return JSON.parse(fs.readFileSync(path.join(p.entregas, p.nome, c + '.json'), 'utf8')); } catch (e) { return null; } };
      // Controle positivo: projeto honesto → ENTREGA_OK, e o registro grava teste_fresco:{comando, rc:0}.
      {
        const p = honesto();
        const r = p.pedir(), reg = registroDe(p, r);
        confere('A4.3 controle: projeto honesto → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
        const tf = reg && reg.teste_fresco;
        confere('A4.3 registro grava teste_fresco:{comando, rc:0}', !!tf && typeof tf === 'object' && JSON.stringify(Object.keys(tf)) === '["comando","rc"]' &&
          typeof tf.comando === 'string' && tf.comando.includes(fs.realpathSync(process.execPath)) && tf.rc === 0, reg);
      }
      // (e) o teste do HEAD falha. Na árvore de trabalho passaria: src/extra.js existe lá, mas fora do HEAD e invisível
      // ao `git status` (.git/info/exclude) — a condição 4 não pega; só um fresco feito de HEAD pega.
      {
        const p = honesto();
        red(p, 'tests/e.test.js', "require('../src/extra.js');\n", { trailers: tr('sessao-a') });
        green(p, 'tests/e.test.js', { 'src/e.js': 'e\n' }, { trailers: tr('sessao-a') });
        fs.appendFileSync(path.join(p.raiz, '.git', 'info', 'exclude'), '/src/extra.js\n');
        fs.writeFileSync(path.join(p.raiz, 'src', 'extra.js'), 'module.exports = 1;\n');
        const r = p.pedir();
        confere('A4.3 (e) teste do HEAD falha (passaria na árvore de trabalho) → teste_fresco_falhou', recusou(r, 'teste_fresco_falhou'), r);
        confere('A4.3 (e) a recusa traz o rc do teste', /rc=[1-9]\d*/.test(r.saida), r.saida);
      }
    }

    // ---------- A4.3 condição 10: revisão final da branch (requesting-code-review). O revisor lê o diff inteiro
    // BASE..HEAD + spec, com o mesmo pedido/resposta/verificação do revisor do GREEN. Reprova (ou falha) →
    // revisao_final_reprovada; aprova → o registro grava parecer_final_sha256. ----------
    {
      const registroDe = (p, r) => { const c = okDe(r); try { return JSON.parse(fs.readFileSync(path.join(p.entregas, p.nome, c + '.json'), 'utf8')); } catch (e) { return null; } };
      const chamadas = p => fs.readdirSync(path.join(p.cli, 'chamadas')).sort((a, b) => a - b).map(n => fs.readFileSync(path.join(p.cli, 'chamadas', n), 'utf8'));
      // Controle positivo: o revisor aprova → ENTREGA_OK; o pedido traz o diff BASE..HEAD (as duas sessões) e o registro o sha do parecer.
      {
        const p = honesto();
        const r = p.pedir(), reg = registroDe(p, r);
        confere('A4.3-10 controle: revisor aprova → ENTREGA_OK', r.rc === 0 && okDe(r) !== null, r);
        const ch = chamadas(p);
        confere('A4.3-10 o revisor é chamado uma vez na entrega', ch.length === 1, ch.length);
        const diff = p.git('diff', 'main', p.head(), '--', 'src');
        confere('A4.3-10 o pedido traz o diff inteiro BASE..HEAD de src/', ch.length === 1 && diff !== '' && ch[0].includes(diff), ch[0] && ch[0].slice(0, 400));
        confere('A4.3-10 registro grava parecer_final_sha256 (64 hex)', !!reg && /^[0-9a-f]{64}$/.test(String(reg.parecer_final_sha256)), reg);
      }
      // Pedido repetido (mesmo id = mesmo código já aprovado): não chama o revisor de novo; o registro guarda o
      // parecer da 1ª revisão final e a resposta é a mesma (idempotente, A4.1.9/A4.1.13).
      {
        const p = honesto();
        const r1 = p.pedir(), r2 = p.pedir();
        confere('A4.3-10 pedido repetido → ENTREGA_OK de novo, com o mesmo id', r1.rc === 0 && r2.rc === 0 && okDe(r1) !== null && okDe(r1) === okDe(r2), { r1, r2 });
        confere('A4.3-10 pedido repetido não chama o revisor de novo', chamadas(p).length === 1, chamadas(p).length);
      }
      // (l) o revisor reprova → revisao_final_reprovada, com o motivo; sem registro.
      {
        const p = honesto();
        fs.writeFileSync(path.join(p.cli, 'reprova'), '');
        const r = p.pedir();
        confere('A4.3 (l) revisão final reprova → revisao_final_reprovada', recusou(r, 'revisao_final_reprovada'), r);
        confere('A4.3 (l) a recusa traz o motivo do revisor', /a branch faz mais do que a spec pede/.test(r.saida), r.saida);
        confere('A4.3 (l) nenhum registro gravado', (arqsDe(path.join(p.entregas, p.nome)) || []).filter(a => a.endsWith('.json')).length === 0, arqsDe(path.join(p.entregas, p.nome)));
      }
      // (l2) o revisor falha (CLI sai 7): falha fecha → revisao_final_reprovada.
      {
        const p = honesto();
        fs.writeFileSync(path.join(p.cli, 'quebra'), '');
        const r = p.pedir();
        confere('A4.3 (l2) revisor indisponível → revisao_final_reprovada (falha fecha)', recusou(r, 'revisao_final_reprovada'), r);
      }
    }
  }
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
if (falhas) { console.log('FALHOU (' + falhas + ')'); process.exit(1); }
console.log('TODOS_OK');
