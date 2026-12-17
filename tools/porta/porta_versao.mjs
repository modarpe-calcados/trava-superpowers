// porta_versao.mjs - hook UserPromptSubmit e PreToolUse "*" (ajuste 10, desenho no PR #4 comentário 7614039764,
// aprovado pela REA com reforços). A caixa trava sozinha quando o claude ou o Superpowers mudam de versão.
//
// Lê o fixado de VERSAO_JSON (caminho absoluto posto no comando do managed settings; arquivo de root, sem escrita
// de grupo/outros, gravado pelo instalador):
//   {"claude": {"versao","exe","sha256","dev","ino","tamanho","ctime_ns"},
//    "superpowers": {"versao","dir","arvore_sha256"}}
// Confere:
//   (a) algum ancestral desta porta roda o exe fixado (/proc/<pid>/exe) e esse arquivo tem o mesmo dev, ino,
//       tamanho e ctime gravados pelo root. Sem root não se forja ctime; o sha completo foi conferido pelo root.
//       Só no caminho da falha calculamos o sha (0,85 s no claude) para dar a mensagem certa: se o sha ainda
//       bate, a caixa foi recriada ou o arquivo foi tocado -> "rode o instalador".
//       Claude diferente do fixado (ex.: o ccd-cli que o Claude Desktop sobe por SSH) só AVISA e libera (REA 16/12:
//       versão não serve a obrigar skill nem a impedir desligar a trava): "AVISO VERSAO: ..." no stderr e uma linha
//       em $HOME/.claude/avisos_versao.log (log ingravável não bloqueia).
//   (b) no UserPromptSubmit, também a árvore do Superpowers.
// Fora o aviso do claude, qualquer falha ou dado estranho = bloqueio (exit 2, "VERSAO: ..." no stderr). Sem cache gravável.
// Uso extra: node porta_versao.mjs --arvore <dir>  -> imprime o sha canônico da árvore (o instalador usa este).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function sai(motivo) {
  try { fs.writeSync(2, 'VERSAO: ' + motivo + '\n'); } catch {}
  process.exit(2);
}

function avisa(motivo) {
  const linha = 'AVISO VERSAO: ' + motivo + '\n';
  try { fs.writeSync(2, linha); } catch {}
  const h = process.env.HOME;
  if (!h || !path.isAbsolute(h)) return;
  const d = path.join(h, '.claude');
  try { fs.mkdirSync(d, { mode: 0o700 }); } catch {} // só a pasta .claude; HOME inexistente não é criado
  try { fs.appendFileSync(path.join(d, 'avisos_versao.log'), new Date().toISOString() + ' ' + linha); } catch {}
}

const sha256Arquivo = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// árvore canônica: linhas "<sha256>  ./<caminho>" ordenadas pelos bytes do caminho; sha256 do texto.
// Só o diretório .in_use do topo fica de fora (o claude grava ali um marcador por processo). Diretório (lstat) é percorrido; qualquer outra entrada é lida (link para diretório falha -> bloqueio).
export function arvoreSha(dir) {
  const lista = [];
  const andar = (rel) => {
    for (const n of fs.readdirSync(path.join(dir, rel))) {
      if (!rel && n === '.in_use') continue; // marcador por processo do claude em execução; o instalador também ignora
      const r = rel ? rel + '/' + n : n;
      if (fs.lstatSync(path.join(dir, r)).isDirectory()) andar(r); else lista.push(r);
    }
  };
  andar('');
  lista.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const texto = lista.map((r) => sha256Arquivo(path.join(dir, r)) + '  ./' + r).join('\n') + '\n';
  return crypto.createHash('sha256').update(texto).digest('hex');
}

const HEX64 = /^[0-9a-f]{64}$/;
const NUM = /^[0-9]{1,40}$/;

function lerFixado() {
  const arq = process.env.VERSAO_JSON;
  if (typeof arq !== 'string' || !path.isAbsolute(arq)) sai('VERSAO_JSON ausente ou relativo (managed settings mal instalado)');
  let fd;
  try { fd = fs.openSync(arq, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
  catch (e) { sai('fixado de versão ilegível: ' + arq + ' (' + e.code + ')'); }
  let texto;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) sai('fixado de versão não é arquivo comum: ' + arq);
    if (st.uid !== 0) sai('fixado de versão não é de root: ' + arq);
    if ((st.mode & 0o022) !== 0) sai('fixado de versão com escrita de grupo/outros: ' + arq);
    texto = fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
  let v;
  try { v = JSON.parse(texto); } catch { sai('fixado de versão não é JSON: ' + arq); }
  const c = v && v.claude, s = v && v.superpowers;
  const ok = c && s && typeof c.exe === 'string' && path.isAbsolute(c.exe) && HEX64.test(String(c.sha256))
    && ['dev', 'ino', 'tamanho', 'ctime_ns'].every((k) => typeof c[k] === 'string' && NUM.test(c[k]))
    && typeof s.dir === 'string' && path.isAbsolute(s.dir) && HEX64.test(String(s.arvore_sha256));
  if (!ok) sai('fixado de versão incompleto ou malformado: ' + arq);
  return v;
}

function ppidDe(pid) {
  const st = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
  const resto = st.slice(st.lastIndexOf(')') + 2).split(' '); // depois do comm: estado, ppid, ...
  return Number(resto[1]);
}

// primeiro ancestral cujo /proc/<pid>/exe é exatamente o exe fixado
function claudeAncestral(exeFixado) {
  let pid = process.ppid;
  for (let i = 0; i < 64 && pid > 1; i++) {
    let exe = null;
    try { exe = fs.readlinkSync('/proc/' + pid + '/exe'); } catch {}
    if (exe === exeFixado) return pid;
    try { pid = ppidDe(pid); } catch { return null; }
  }
  return null;
}

function conferirClaude(c) {
  const pid = claudeAncestral(c.exe);
  if (pid === null) return avisa('claude em execução não é o fixado ' + c.versao + ' (' + c.exe + '); a trava das skills segue valendo');
  const st = fs.statSync('/proc/' + pid + '/exe', { bigint: true }); // o arquivo que o processo de fato roda
  const atual = { dev: String(st.dev), ino: String(st.ino), tamanho: String(st.size), ctime_ns: String(st.ctimeNs) };
  const dif = ['dev', 'ino', 'tamanho', 'ctime_ns'].filter((k) => atual[k] !== c[k]);
  if (dif.length === 0) return;
  let shaAtual = null;
  try { shaAtual = sha256Arquivo('/proc/' + pid + '/exe'); } catch {}
  if (shaAtual === c.sha256 && !dif.includes('tamanho'))
    return avisa('claude diverge do fixado em ' + dif.join(',') + ' mas o sha ainda bate (caixa recriada ou arquivo tocado): rode o instalador');
  avisa('claude diverge do fixado ' + c.versao + ' (' + dif.join(',') + '; sha ' + (shaAtual ? shaAtual.slice(0, 12) : 'ilegível') + ')');
}

function conferirSuperpowers(s) {
  let a;
  try { a = arvoreSha(s.dir); } catch (e) { sai('superpowers ilegível em ' + s.dir + ' (' + (e.code || e.message) + ')'); }
  if (a !== s.arvore_sha256) sai('superpowers diverge do fixado ' + s.versao + ' (árvore ' + a.slice(0, 12) + ')');
}

function principal() {
  if (process.argv[2] === '--arvore') {
    if (!process.argv[3]) { fs.writeSync(2, 'uso: porta_versao.mjs --arvore <dir>\n'); process.exit(2); }
    fs.writeSync(1, arvoreSha(process.argv[3]) + '\n');
    process.exit(0);
  }
  let ent;
  try { ent = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { sai('entrada do hook não é JSON'); }
  if (!ent || typeof ent !== 'object') sai('entrada do hook inválida');
  const ev = ent.hook_event_name;
  if (ev !== 'SessionStart' && ev !== 'UserPromptSubmit') sai('evento inesperado: ' + String(ev).slice(0, 40));
  const v = lerFixado();
  // SessionStart: só a conferência do Claude (aviso, nunca bloqueia).
  // UserPromptSubmit: só a árvore do Superpowers (bloqueia, regra A).
  if (ev === 'SessionStart') conferirClaude(v.claude);
  else conferirSuperpowers(v.superpowers);
  process.exit(0);
}

try { principal(); } catch (e) { sai('erro na conferência (falha fechado): ' + String(e && e.message).slice(0, 200)); }
