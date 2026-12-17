// teste_ajuste10.mjs - ajuste 10 (protocolo de versão; desenho no PR #4 comentário 7614039764,
// aprovado pela REA com reforços). Porta porta_versao.mjs (hook UserPromptSubmit e PreToolUse "*"):
//  - lê o fixado de VERSAO_JSON (caminho absoluto posto pelo managed settings; arquivo de root, sem escrita de grupo/outros);
//  - acha, entre os ancestrais, o processo cujo /proc/<pid>/exe é o exe fixado e confere dev/ino/tamanho/ctime;
//  - se só dev/ino/ctime divergem e o sha ainda bate: bloqueia dizendo "rode o instalador";
//  - no UserPromptSubmit confere também a árvore do Superpowers.
// Qualquer falha = exit 2 com "VERSAO:" no stderr. Roda com: node --test testes/teste_ajuste10.mjs (precisa de sudo sem senha).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmpd } from './tmp_teste.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const PORTA = path.join(process.env.PORTA_DIR || AQUI, 'porta_versao.mjs'); // PORTA_DIR: sabotagens
const EXE = fs.realpathSync(process.execPath); // o "claude" do teste é o node que roda o teste (ancestral da porta)

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const SHA_EXE = sha(EXE);

// árvore canônica: linhas "<sha256>  ./<caminho>" ordenadas por bytes do caminho, sha256 do texto
function arvoreSha(dir) {
  const lista = [];
  const andar = (rel) => {
    for (const n of fs.readdirSync(path.join(dir, rel))) {
      const r = rel ? rel + '/' + n : n;
      const st = fs.lstatSync(path.join(dir, r));
      if (st.isDirectory()) andar(r); else lista.push(r);
    }
  };
  andar('');
  lista.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const texto = lista.map((r) => sha(path.join(dir, r)) + '  ./' + r).join('\n') + '\n';
  return crypto.createHash('sha256').update(texto).digest('hex');
}

function mundo() {
  const tmp = tmpd('aj10-');
  const sp = path.join(tmp, 'sp');
  fs.mkdirSync(path.join(sp, 'skills', 'tdd'), { recursive: true });
  fs.writeFileSync(path.join(sp, 'skills', 'tdd', 'SKILL.md'), 'tdd\n');
  fs.writeFileSync(path.join(sp, 'plugin.json'), '{"version":"7.0.1"}\n');
  const st = fs.statSync(EXE, { bigint: true });
  const fixado = {
    claude: { versao: '2.1.337 (Claude Code)', exe: EXE, sha256: SHA_EXE, dev: String(st.dev), ino: String(st.ino), tamanho: String(st.size), ctime_ns: String(st.ctimeNs) },
    superpowers: { versao: '7.0.1', dir: sp, arvore_sha256: arvoreSha(sp) },
  };
  return { tmp, sp, fixado };
}

// grava o versao.json como root 0644 (como o instalador)
function gravarRoot(m, obj, nome = 'versao.json') {
  const f = path.join(m.tmp, nome);
  const t = path.join(m.tmp, nome + '.t');
  fs.writeFileSync(t, JSON.stringify(obj));
  execFileSync('sudo', ['install', '-o', 'root', '-g', 'root', '-m', '0644', t, f]);
  fs.rmSync(t);
  return f;
}

function roda(env, entrada) {
  const r = spawnSync(process.execPath, [PORTA], {
    input: typeof entrada === 'string' ? entrada : JSON.stringify(entrada),
    encoding: 'utf8', timeout: 20000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
  });
  return { rc: r.status, err: r.stderr || '', out: r.stdout || '' };
}

// SessionStart "startup": a conferência do Claude roda uma vez por sessão e só avisa (REA 16/12).
const SS = { session_id: 's1', hook_event_name: 'SessionStart', source: 'startup' };
const PRE = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'mcp__balcao__consultar', tool_input: {} };
const UPS = { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'oi' };

// Versão do Claude diferente da fixada (ex.: o ccd-cli que o Claude Desktop instala pelo SSH) NÃO bloqueia:
// a porta só avisa (stderr + uma linha em $HOME/.claude/avisos_versao.log) e libera. A árvore do Superpowers
// no UserPromptSubmit continua bloqueando.
const AVISO = /^AVISO VERSAO: /;
const logAvisos = (m) => path.join(m.tmp, '.claude', 'avisos_versao.log');
const lerLog = (m) => { try { return fs.readFileSync(logAvisos(m), 'utf8'); } catch { return ''; } };
function exeOutro(m) { // mesmo conteúdo, outro arquivo, nunca ancestral
  const fx = structuredClone(m.fixado);
  const outro = path.join(m.tmp, 'claude-outro'); fs.copyFileSync(EXE, outro);
  fx.claude.exe = outro;
  return fx;
}

test('v1 tudo igual: SessionStart passa sem aviso', () => {
  const m = mundo(); const f = gravarRoot(m, m.fixado);
  const r = roda({ VERSAO_JSON: f, HOME: m.tmp }, SS);
  assert.equal(r.rc, 0, r.err); assert.equal(r.err, ''); assert.equal(lerLog(m), '');
});

test('v1b tudo igual: UserPromptSubmit passa (com a árvore do Superpowers) sem aviso', () => {
  const m = mundo(); const f = gravarRoot(m, m.fixado);
  const r = roda({ VERSAO_JSON: f, HOME: m.tmp }, UPS);
  assert.equal(r.rc, 0, r.err); assert.equal(r.err, ''); assert.equal(lerLog(m), '');
});

test('v2 exe fixado diferente do claude em execução: SessionStart só avisa', () => {
  const m = mundo(); const f = gravarRoot(m, exeOutro(m));
  const r = roda({ VERSAO_JSON: f, HOME: m.tmp }, SS);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.err, AVISO); assert.match(r.err, /claude em execução não é o fixado/);
  assert.match(lerLog(m), /AVISO VERSAO: claude em execução não é o fixado/);
});

test('v2b exe diferente: UserPromptSubmit não confere o Claude (nem aviso) e libera o prompt', () => {
  const m = mundo(); const f = gravarRoot(m, exeOutro(m));
  const r = roda({ VERSAO_JSON: f, HOME: m.tmp }, UPS);
  assert.equal(r.rc, 0, r.err); assert.equal(r.err, ''); assert.equal(lerLog(m), '');
});

test('v1c PreToolUse não é mais evento da porta de versão: bloqueia como evento inesperado', () => {
  const m = mundo(); const f = gravarRoot(m, m.fixado);
  const r = roda({ VERSAO_JSON: f, HOME: m.tmp }, PRE);
  assert.equal(r.rc, 2); assert.match(r.err, /VERSAO: evento inesperado: PreToolUse/);
});

test('v1d SessionStart não confere a árvore do Superpowers (quem bloqueia é o UserPromptSubmit)', () => {
  const m = mundo(); const fx = structuredClone(m.fixado);
  fx.superpowers.arvore_sha256 = '0'.repeat(64);
  const r = roda({ VERSAO_JSON: gravarRoot(m, fx), HOME: m.tmp }, SS);
  assert.equal(r.rc, 0, r.err); assert.equal(r.err, '');
});

test('v2c exe diferente não salva a árvore do Superpowers divergente: bloqueia', () => {
  const m = mundo(); const fx = exeOutro(m);
  fx.superpowers.arvore_sha256 = '0'.repeat(64);
  const f = gravarRoot(m, fx);
  const r = roda({ VERSAO_JSON: f, HOME: m.tmp }, UPS);
  assert.equal(r.rc, 2); assert.match(r.err, /VERSAO: superpowers diverge/);
});

test('v2d log de avisos ingravável não bloqueia', () => {
  const m = mundo(); const f = gravarRoot(m, exeOutro(m));
  const r = roda({ VERSAO_JSON: f, HOME: path.join(m.tmp, 'nao', 'existe') }, SS);
  assert.equal(r.rc, 0, r.err); assert.match(r.err, AVISO);
});

test('v3 ino diferente com sha igual só avisa e manda rodar o instalador', () => {
  const m = mundo(); const fx = structuredClone(m.fixado);
  fx.claude.ino = String(BigInt(fx.claude.ino) + 1n);
  const f = gravarRoot(m, fx);
  const r = roda({ VERSAO_JSON: f, HOME: m.tmp }, SS);
  assert.equal(r.rc, 0, r.err); assert.match(r.err, AVISO); assert.match(r.err, /rode o instalador/);
});

test('v3b ctime diferente e sha diferente só avisa, sem mandar reinstalar', () => {
  const m = mundo(); const fx = structuredClone(m.fixado);
  fx.claude.ctime_ns = String(BigInt(fx.claude.ctime_ns) - 1n);
  fx.claude.sha256 = '0'.repeat(64);
  const f = gravarRoot(m, fx);
  const r = roda({ VERSAO_JSON: f, HOME: m.tmp }, SS);
  assert.equal(r.rc, 0, r.err); assert.match(r.err, AVISO); assert.doesNotMatch(r.err, /rode o instalador/);
});

test('v3c tamanho diferente só avisa', () => {
  const m = mundo(); const fx = structuredClone(m.fixado);
  fx.claude.tamanho = String(BigInt(fx.claude.tamanho) + 1n);
  const f = gravarRoot(m, fx);
  const r = roda({ VERSAO_JSON: f, HOME: m.tmp }, SS);
  assert.equal(r.rc, 0, r.err); assert.match(r.err, AVISO); assert.match(lerLog(m), /AVISO VERSAO: claude diverge/);
});

test('v3d versao.json ausente bloqueia', () => {
  const m = mundo();
  const r = roda({ VERSAO_JSON: path.join(m.tmp, 'nao-existe.json') }, SS);
  assert.equal(r.rc, 2); assert.match(r.err, /VERSAO:/);
});

test('v3e VERSAO_JSON ausente ou relativo bloqueia', () => {
  assert.equal(roda({}, SS).rc, 2);
  assert.equal(roda({ VERSAO_JSON: 'versao.json' }, SS).rc, 2);
});

test('v3f versao.json que não é de root (gravável pelo operador) bloqueia', () => {
  const m = mundo(); const f = path.join(m.tmp, 'meu.json');
  fs.writeFileSync(f, JSON.stringify(m.fixado));
  if (process.getuid() === 0) fs.chownSync(f, 65534, 65534); // na nuvem o teste roda como root: o "operador" é outro dono
  const r = roda({ VERSAO_JSON: f }, SS);
  assert.equal(r.rc, 2); assert.match(r.err, /VERSAO:/);
});

test('v3g versao.json de root mas com escrita de grupo bloqueia', () => {
  const m = mundo(); const f = gravarRoot(m, m.fixado);
  execFileSync('sudo', ['chmod', '0664', f]);
  assert.equal(roda({ VERSAO_JSON: f }, SS).rc, 2);
});

test('v3h versao.json com campo faltando ou JSON inválido bloqueia', () => {
  const m = mundo(); const fx = structuredClone(m.fixado); delete fx.claude.ctime_ns;
  assert.equal(roda({ VERSAO_JSON: gravarRoot(m, fx, 'a.json') }, SS).rc, 2);
  const t = path.join(m.tmp, 'b.t'); fs.writeFileSync(t, '{');
  execFileSync('sudo', ['install', '-o', 'root', '-g', 'root', '-m', '0644', t, path.join(m.tmp, 'b.json')]);
  assert.equal(roda({ VERSAO_JSON: path.join(m.tmp, 'b.json') }, SS).rc, 2);
});

test('v4 árvore do Superpowers diferente bloqueia o UserPromptSubmit', () => {
  const m = mundo(); const f = gravarRoot(m, m.fixado);
  fs.writeFileSync(path.join(m.sp, 'skills', 'tdd', 'SKILL.md'), 'tdd mudado\n');
  const r = roda({ VERSAO_JSON: f }, UPS);
  assert.equal(r.rc, 2); assert.match(r.err, /VERSAO: superpowers/);
});

test('v4b arquivo novo no Superpowers bloqueia o UserPromptSubmit', () => {
  const m = mundo(); const f = gravarRoot(m, m.fixado);
  fs.writeFileSync(path.join(m.sp, 'skills', 'extra.md'), 'x\n');
  assert.equal(roda({ VERSAO_JSON: f }, UPS).rc, 2);
});

test('v4c pasta do Superpowers ausente bloqueia o UserPromptSubmit', () => {
  const m = mundo(); const f = gravarRoot(m, m.fixado);
  fs.rmSync(m.sp, { recursive: true, force: true });
  assert.equal(roda({ VERSAO_JSON: f }, UPS).rc, 2);
});

test('v5 entrada que não é JSON, ou evento desconhecido, bloqueia', () => {
  const m = mundo(); const f = gravarRoot(m, m.fixado);
  assert.equal(roda({ VERSAO_JSON: f }, 'isto nao e json').rc, 2);
  assert.equal(roda({ VERSAO_JSON: f }, { ...SS, hook_event_name: 'Outro' }).rc, 2);
});

test('v3i VERSAO_JSON relativo bloqueia mesmo quando aponta para um fixado válido no diretório atual', () => {
  const m = mundo(); gravarRoot(m, m.fixado);
  const r = spawnSync(process.execPath, [PORTA], { input: JSON.stringify(SS), encoding: 'utf8', cwd: m.tmp,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, VERSAO_JSON: 'versao.json' } });
  assert.equal(r.status, 2, r.stderr);
});

test('v3j fixado que é link simbólico (mesmo para um arquivo de root válido) bloqueia', () => {
  const m = mundo(); const f = gravarRoot(m, m.fixado);
  const link = path.join(m.tmp, 'link.json'); fs.symlinkSync(f, link);
  const r = roda({ VERSAO_JSON: link }, SS);
  assert.equal(r.rc, 2); assert.match(r.err, /VERSAO:/);
});

test('v3k fixado sem o bloco do Superpowers falha (rc 2) até no SessionStart', () => {
  const m = mundo(); const fx = structuredClone(m.fixado); delete fx.superpowers;
  assert.equal(roda({ VERSAO_JSON: gravarRoot(m, fx) }, SS).rc, 2);
  const fy = structuredClone(m.fixado); fy.superpowers.arvore_sha256 = 'abc';
  assert.equal(roda({ VERSAO_JSON: gravarRoot(m, fy, 'y.json') }, SS).rc, 2);
});

test('v6b --arvore de pasta inexistente falha (rc 2), nunca imprime sha', () => {
  const r = spawnSync(process.execPath, [PORTA, '--arvore', '/nao/existe/sp'], { encoding: 'utf8' });
  assert.equal(r.status, 2); assert.equal(r.stdout, '');
});

test('v6 a porta exporta a mesma árvore canônica que o instalador usa (--arvore)', () => {
  const m = mundo();
  const r = spawnSync(process.execPath, [PORTA, '--arvore', m.sp], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), arvoreSha(m.sp));
});

// Achado da prova real (nuvem, 16/12): o claude grava <plugin>/.in_use/<pid> enquanto roda. O instalador
// (instalar_versao.sh) já ignora esse diretório do topo; a porta não ignorava, a árvore divergia e todo
// prompt seria bloqueado. A porta tem de dar o MESMO sha do instalador, com ou sem marcadores em .in_use.
test('v6c .in_use do topo (marcador do claude em execução) não entra na árvore, igual ao instalador', () => {
  const m = mundo();
  const antes = arvoreSha(m.sp);
  fs.mkdirSync(path.join(m.sp, '.in_use'), { recursive: true });
  fs.writeFileSync(path.join(m.sp, '.in_use', '376'), '{"pid":376}\n');
  const r = spawnSync(process.execPath, [PORTA, '--arvore', m.sp], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const doInstalador = execFileSync('bash', ['-c',
    'cd "$1" && find . -path ./.in_use -prune -o ! -type d -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum | sha256sum | cut -c1-64', '_', m.sp],
    { encoding: 'utf8' }).trim();
  assert.equal(r.stdout.trim(), doInstalador);
  assert.equal(r.stdout.trim(), antes);
});
