// verificar_congelados.mjs - roda as provas CONGELADAS contra a arvore candidata (interface REA 7604733130).
// Uso: node verificar_congelados.mjs <arvore_candidata> <pasta_congelada>
// <pasta_congelada> traz test/ e MANIFESTO.sha256 (formato do sha256sum, caminhos test/... relativos a ela).
// Saida: sempre UMA linha no stdout.
//   OK <n>                         rc 0  (n provas test/*.mjs passaram)
//   RECUSA: <token> <detalhe>      rc 3  (root_proibido | snapshot_ausente | manifesto_divergente |
//                                         prova_falhou:<arquivo> | prova_incompleta:<arquivo> |
//                                         tempo_esgotado:<arquivo>)
//   ERRO: <detalhe>                rc 2  (uso errado ou falha interna; o balcao trata como recusa)
// A candidata original nunca e tocada: o trabalho e feito numa copia em diretorio temporario.
// Cada prova roda pelo involucro_prova.mjs (mesma pasta deste script, sha preso abaixo): so vale com rc 0
// E a linha "<nonce> FIM 0" do involucro; sem ela, prova_incompleta (saida precoce, REA 7606958459 ponto 1).
// Antes e depois de cada prova, a copia de test/ e do involucro e conferida de novo contra o manifesto.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SHA_INVOLUCRO = '0639cc2e0a31e1ec482f9a8a71ec0af98250b3b290b0a0df4c36802404736182';
const INVOLUCRO = path.join(path.dirname(fileURLToPath(import.meta.url)), 'involucro_prova.mjs');
const TEMPO_MAX_MS = 60000; // o mesmo limite do juiz no balcao (tools/balcao.js)
const PATH_LIMPO = [...new Set([path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'])].join(':');
const ENV_LIMPO = { PATH: PATH_LIMPO, HOME: '/tmp', LANG: 'C.UTF-8' };

class Saida extends Error { constructor(rc, linha) { super(linha); this.rc = rc; } }
const umaLinha = (s) => String(s).replace(/[\r\n]+/g, ' ').trim();
const recusa = (token, detalhe) => { throw new Saida(3, `RECUSA: ${token} ${umaLinha(detalhe)}`); };

// So pode DIMINUIR o limite (deixa o teste mais rapido; nunca afrouxa o juiz).
function tempoLimite() {
  const v = Number(process.env.VERIFICAR_CONGELADOS_TEMPO_MS);
  return Number.isInteger(v) && v > 0 && v < TEMPO_MAX_MS ? v : TEMPO_MAX_MS;
}

const sha256 = (arq) => createHash('sha256').update(fs.readFileSync(arq)).digest('hex');

function lerManifesto(congelada) {
  const linhas = fs.readFileSync(path.join(congelada, 'MANIFESTO.sha256'), 'utf8').split('\n').filter((l) => l !== '');
  const mapa = new Map();
  for (const l of linhas) {
    const m = /^([0-9a-f]{64}) [ *](test\/[^\0]+)$/.exec(l);
    if (!m) recusa('manifesto_divergente', `linha invalida: ${l.slice(0, 120)}`);
    const rel = path.posix.normalize(m[2]);
    if (rel !== m[2] || !rel.startsWith('test/') || rel.split('/').includes('..')) recusa('manifesto_divergente', `caminho invalido: ${m[2]}`);
    if (mapa.has(rel)) recusa('manifesto_divergente', `caminho repetido: ${rel}`);
    mapa.set(rel, m[1]);
  }
  return mapa;
}

// Lista os arquivos de test/ sem seguir links; qualquer coisa que nao seja arquivo comum ou pasta e recusada.
function arquivosCongelados(congelada) {
  const achados = [];
  const andar = (rel) => {
    for (const nome of fs.readdirSync(path.join(congelada, rel)).sort()) {
      const r = `${rel}/${nome}`;
      const st = fs.lstatSync(path.join(congelada, r));
      if (st.isDirectory()) andar(r);
      else if (st.isFile()) achados.push(r);
      else recusa('manifesto_divergente', `nao e arquivo comum: ${r}`);
    }
  };
  andar('test');
  return achados;
}

function conferirSnapshot(congelada) {
  const st = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
  const d = st(congelada), t = st(path.join(congelada, 'test')), m = st(path.join(congelada, 'MANIFESTO.sha256'));
  if (!d || !d.isDirectory()) recusa('snapshot_ausente', `pasta congelada inexistente: ${congelada}`);
  if (!t || !t.isDirectory()) recusa('snapshot_ausente', 'sem a pasta test/ (ou e link)');
  if (!m || !m.isFile()) recusa('snapshot_ausente', 'sem MANIFESTO.sha256 (ou e link)');
  const manifesto = lerManifesto(congelada);
  const presentes = conferirTest(congelada, manifesto, '');
  const provas = presentes.filter((r) => /^test\/[^/]+\.mjs$/.test(r));
  if (provas.length === 0) recusa('manifesto_divergente', 'nenhuma prova test/*.mjs');
  return provas;
}

// test/ sob <raiz> tem de ser EXATAMENTE o manifesto: mesmos arquivos, mesmos sha, nada a mais, sem link.
function conferirTest(raiz, manifesto, quando) {
  const presentes = arquivosCongelados(raiz);
  for (const rel of presentes) {
    if (!manifesto.has(rel)) recusa('manifesto_divergente', `fora do manifesto${quando}: ${rel}`);
    if (sha256(path.join(raiz, rel)) !== manifesto.get(rel)) recusa('manifesto_divergente', `sha256 diverge${quando}: ${rel}`);
  }
  for (const rel of manifesto.keys()) if (!presentes.includes(rel)) recusa('manifesto_divergente', `ausente na pasta${quando}: ${rel}`);
  return presentes;
}

// Roda UMA prova pelo involucro. O nonce vai pelo fd 3 (pipe fechado logo apos escrever), nunca por env.
function rodarProva(arvore, involucro, rel, limite) {
  return new Promise((resolve) => {
    let pronto = false; const acabar = (r) => { if (!pronto) { pronto = true; resolve(r); } };
    const nonce = randomBytes(32).toString('hex'), alvo = `${nonce} FIM `;
    const filho = spawn(process.execPath, ['--import', pathToFileURL(involucro).href, rel],
      { cwd: arvore, env: ENV_LIMPO, stdio: ['ignore', 'pipe', 'ignore', 'pipe'] });
    let esgotou = false, resto = ''; const fins = [];
    const relogio = setTimeout(() => { esgotou = true; filho.kill('SIGKILL'); }, limite);
    filho.on('error', (e) => { clearTimeout(relogio); acabar({ erro: e }); });
    if (!filho.stdout || !filho.stdio[3]) return;
    filho.stdio[3].on('error', () => {});
    filho.stdio[3].end(nonce + '\n');
    filho.stdout.setEncoding('utf8');
    filho.stdout.on('error', () => {});
    filho.stdout.on('data', (s) => {
      const partes = (resto + s).split('\n'); resto = partes.pop();
      if (resto.length > 4096) resto = resto.slice(-4096);
      for (const l of partes) if (l.startsWith(alvo)) fins.push(l.slice(alvo.length));
    });
    filho.on('exit', (status, signal) => {
      clearTimeout(relogio);
      const fim = () => acabar({ status, signal, esgotou, fins });
      if (filho.stdout.readableEnded) return fim();
      // Um neto pode segurar o stdout aberto: espera no maximo 2 s pelo resto da saida.
      const t = setTimeout(() => { filho.stdout.destroy(); fim(); }, 2000);
      filho.stdout.once('end', () => { clearTimeout(t); fim(); });
      filho.stdout.once('close', () => { clearTimeout(t); fim(); });
    });
  });
}

// Copia a candidata: clone local (historico, sem hardlink e sem tocar o .git original) e por cima a arvore como
// esta, inclusive o que ainda nao foi commitado. Sem .git, copia simples.
function copiarCandidata(candidata, destino) {
  const temGit = fs.existsSync(path.join(candidata, '.git'));
  if (temGit) {
    const r = spawnSync('git', ['clone', '--local', '--no-hardlinks', '--quiet', '--', candidata, destino], {
      env: { ...ENV_LIMPO, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: candidata },
      encoding: 'utf8', timeout: TEMPO_MAX_MS });
    if (r.status !== 0) throw new Saida(2, `ERRO: git clone falhou: ${umaLinha(r.stderr || r.error || r.status).slice(0, 200)}`);
    for (const nome of fs.readdirSync(destino)) if (nome !== '.git') fs.rmSync(path.join(destino, nome), { recursive: true, force: true });
  } else {
    fs.mkdirSync(destino);
  }
  for (const nome of fs.readdirSync(candidata)) {
    if (nome === '.git') continue;
    fs.cpSync(path.join(candidata, nome), path.join(destino, nome), { recursive: true, verbatimSymlinks: true });
  }
}

async function principal(args) {
  if (typeof process.getuid === 'function' && process.getuid() === 0) recusa('root_proibido', 'uid=0');
  if (args.length !== 2) throw new Saida(2, 'ERRO: uso: node verificar_congelados.mjs <arvore_candidata> <pasta_congelada>');
  if (typeof module.registerHooks !== 'function') throw new Saida(2, `ERRO: node ${process.version} sem module.registerHooks (o involucro precisa dele)`);
  let codigoInvolucro;
  try { codigoInvolucro = fs.readFileSync(INVOLUCRO); } catch { throw new Saida(2, `ERRO: involucro ausente: ${INVOLUCRO}`); }
  if (createHash('sha256').update(codigoInvolucro).digest('hex') !== SHA_INVOLUCRO) throw new Saida(2, 'ERRO: involucro com sha diferente do preso no verificador');
  const candidata = path.resolve(args[0]), congelada = path.resolve(args[1]);
  const provas = conferirSnapshot(congelada);
  if (!fs.existsSync(candidata) || !fs.statSync(candidata).isDirectory()) throw new Saida(2, `ERRO: arvore candidata inexistente: ${candidata}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'congelados-'));
  try {
    const arvore = path.join(tmp, 'arvore');
    copiarCandidata(candidata, arvore);
    fs.rmSync(path.join(arvore, 'test'), { recursive: true, force: true });
    fs.cpSync(path.join(congelada, 'test'), path.join(arvore, 'test'), { recursive: true });
    // O involucro roda da copia (bytes ja conferidos), fora da arvore.
    const involucro = path.join(tmp, 'involucro_prova.mjs');
    fs.writeFileSync(involucro, codigoInvolucro, { mode: 0o444 });
    const manifesto = lerManifesto(congelada);
    // Confere a copia antes e depois de CADA prova: codigo da candidata rodando numa prova nao muda a seguinte.
    const conferirCopia = (quando) => {
      if (sha256(involucro) !== SHA_INVOLUCRO) recusa('manifesto_divergente', `involucro alterado${quando}`);
      conferirTest(arvore, manifesto, quando);
    };
    const limite = tempoLimite();
    for (const rel of provas) {
      conferirCopia(` antes de ${rel}`);
      const r = await rodarProva(arvore, involucro, rel, limite);
      if (r.erro) throw new Saida(2, `ERRO: nao rodou ${rel}: ${umaLinha(r.erro.message)}`);
      if (r.esgotou) recusa(`tempo_esgotado:${rel}`, `limite ${limite} ms`);
      if (r.status !== 0) recusa(`prova_falhou:${rel}`, `rc=${r.status === null ? r.signal : r.status}`);
      if (r.fins.length !== 1 || r.fins[0] !== '0') {
        recusa(`prova_incompleta:${rel}`, r.fins.length ? `linha final do involucro: ${r.fins.join(',').slice(0, 60)}` : 'sem a linha final do involucro');
      }
      conferirCopia(` depois de ${rel}`);
    }
    return `OK ${provas.length}`;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  process.stdout.write(await principal(process.argv.slice(2)) + '\n');
  process.exitCode = 0;
} catch (e) {
  if (e instanceof Saida) { process.stdout.write(e.message + '\n'); process.exitCode = e.rc; }
  else { process.stdout.write(`ERRO: ${umaLinha(e && e.message ? e.message : e).slice(0, 300)}\n`); process.exitCode = 2; }
}
