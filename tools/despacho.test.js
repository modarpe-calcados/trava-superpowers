'use strict';
// Unidade de tools/despacho.js (item A2: vínculo sessão → despacho → commit). Roda como root.
// A busca do claude ancestral depende de QUEM chamou a suíte (node --test, bash do sabotar.sh...), então toda
// conta que envolve ancestral roda em processos FILHOS deste teste: o ancestral "claude" deles é este processo
// (pino de teste = o binário do node que roda este arquivo).
const { spawn } = require('child_process');
const { spawnSync } = require('./prazo_teste'); // AJ-SAB: prazo estourado imprime FALHA-PRAZO
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { canonico } = require('./verificar_revisao');

const DESPACHO_JS = path.join(__dirname, 'despacho.js');
let falhas = 0;
const confere = (nome, ok, extra) => {
  if (ok) return;
  falhas++;
  console.log('FALHOU: ' + nome + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra)));
};
const sha256Arq = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const sha256 = t => crypto.createHash('sha256').update(t).digest('hex');
// starttime (campo 22) lido do jeito certo: o comm pode ter espaços e ')', então parte depois do ÚLTIMO ') '.
const starttimeDe = pid => {
  const s = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
  return s.slice(s.lastIndexOf(') ') + 2).split(' ')[19];
};

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'despacho-test-'));
fs.chmodSync(base, 0o755);
const NODE = fs.realpathSync(process.execPath);
const SHA_NODE = sha256Arq(NODE);
const gravaPino = (nome, obj, modo = 0o644) => {
  const f = path.join(base, nome);
  fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj)); fs.chmodSync(f, modo);
  return f;
};
const PINO_OK = gravaPino('pino-ok.json', { exe: NODE, sha256: SHA_NODE });

// Roda `codigo` num node filho (ou com `prefixo` de comando no meio da cadeia) e devolve o JSON que ele imprime.
// O filho recebe `A` (objeto) e `d` (o módulo).
const filho = (codigo, A = {}, prefixo = null) => {
  const js = 'const d = require(' + JSON.stringify(DESPACHO_JS) + '); const A = ' + JSON.stringify(A) + ';\n' +
    'let r; try { r = (() => {' + codigo + '})(); } catch (e) { r = { lancou: String(e && e.message) }; }\n' +
    'process.stdout.write(JSON.stringify(r === undefined ? null : r));';
  const cmd = prefixo ? [...prefixo, process.execPath, '-e', js] : [process.execPath, '-e', js];
  const r = spawnSync(cmd[0], cmd.slice(1), { encoding: 'utf8', timeout: 60000 });
  try { return JSON.parse(r.stdout); } catch (e) { return { saida: r.stdout, erro: r.stderr, status: r.status }; }
};
// Intermediário bash: o `; true` impede o bash de dar exec no último comando (ele tem de ficar na cadeia).
const viaBash = (bin) => [bin, '-c', '"$0" "$@"; true'];

try {
  // ---------- claudeAncestral ----------
  {
    const r = filho('return d.claudeAncestral(process.pid, d.carregarPino(A.pino));', { pino: PINO_OK });
    confere('claudeAncestral: o ancestral mais próximo com exe do pino é este processo',
      r && r.pid === process.pid && String(r.starttime) === starttimeDe(process.pid), [r, process.pid, starttimeDe(process.pid)]);
  }
  {
    // Cadeia: este node → node com comm "x) (y z" (link com nome torto) → bash → node filho.
    // O mais próximo é o do meio (não este processo), e o starttime dele tem de vir do campo 22 certo.
    // O node 24 renomeia a thread principal para "MainThread" ao iniciar: o do meio regrava o próprio comm.
    const torto = path.join(base, 'x) (y z');
    fs.symlinkSync(NODE, torto);
    const js = 'const { spawnSync } = require("child_process"); const fs = require("fs");' +
      'fs.writeFileSync("/proc/self/comm", "x) (y z");' +
      'const s = fs.readFileSync("/proc/self/stat", "utf8"); const st = s.slice(s.lastIndexOf(") ") + 2).split(" ")[19];' +
      'const comm = fs.readFileSync("/proc/self/comm", "utf8").trim();' +
      'const c = spawnSync("/usr/bin/bash", ["-c", "\\"$0\\" \\"$@\\"; true", process.execPath, "-e", ' +
      JSON.stringify('const d = require(' + JSON.stringify(DESPACHO_JS) + '); process.stdout.write(JSON.stringify(d.claudeAncestral(process.pid, d.carregarPino(' + JSON.stringify(PINO_OK) + '))));') +
      '], { encoding: "utf8" });' +
      'process.stdout.write(JSON.stringify({ meio: process.pid, st, comm, achado: JSON.parse(c.stdout || "null") }));';
    const r = spawnSync(torto, ['-e', js], { encoding: 'utf8', timeout: 60000 });
    let o; try { o = JSON.parse(r.stdout); } catch (e) { o = { saida: r.stdout, erro: r.stderr }; }
    confere('claudeAncestral: comm com espaço e ")" (o teste montou a cadeia certa)', o.comm === 'x) (y z', o);
    confere('claudeAncestral: acha o MAIS PRÓXIMO (o node do meio, não o de fora)', o.achado && o.achado.pid === o.meio, o);
    confere('claudeAncestral: starttime do campo 22 mesmo com ") " no comm', o.achado && String(o.achado.starttime) === o.st, o);
  }
  // (g) "claude" falso: cópia do bash chamada claude (comm=claude) no meio da cadeia; o pino aponta para OUTRO
  // binário (o claude "real", que não está na cadeia). Achar pelo comm ou pelo nome aceitaria o falso.
  const dirReal = path.join(base, 'real'); fs.mkdirSync(dirReal);
  const claudeReal = path.join(dirReal, 'claude'); fs.copyFileSync('/usr/bin/sleep', claudeReal); fs.chmodSync(claudeReal, 0o755);
  const PINO_REAL = gravaPino('pino-real.json', { exe: claudeReal, sha256: sha256Arq(claudeReal) });
  const dirFalso = path.join(base, 'falso'); fs.mkdirSync(dirFalso);
  const claudeFalso = path.join(dirFalso, 'claude'); fs.copyFileSync('/usr/bin/bash', claudeFalso); fs.chmodSync(claudeFalso, 0o755);
  {
    const r = filho('return { comm: require("fs").readFileSync("/proc/" + process.ppid + "/comm", "utf8").trim(), achado: d.claudeAncestral(process.pid, d.carregarPino(A.pino)) };',
      { pino: PINO_REAL }, viaBash(claudeFalso));
    confere('(g) a cadeia tem o claude falso como pai (comm=claude)', r && r.comm === 'claude', r);
    confere('(g) claude falso (comm=claude, exe ≠ pino) → nenhum ancestral', r && r.achado === null, r);
  }
  {
    const r = filho('return d.claudeAncestral(process.pid, null);');
    confere('claudeAncestral sem pino → null', r === null, r);
  }

  // (h) Claude do Desktop (REA 16/12): o ccd-cli que o Claude Desktop sobe por SSH roda de uma pasta fixa
  // (ccd_dir no pino, gravado pelo root). Ancestral = exe do pino OU binário cujo diretório é EXATAMENTE ccd_dir.
  const DIR_NODE = path.dirname(NODE);
  {
    const p = gravaPino('pino-ccd.json', { exe: claudeReal, sha256: sha256Arq(claudeReal), ccd_dir: DIR_NODE });
    const r = filho('return d.claudeAncestral(process.pid, d.carregarPino(A.pino));', { pino: p });
    confere('(h) binário dentro do ccd_dir (exe ≠ pino.exe) é aceito como o claude',
      r && r.pid === process.pid && String(r.starttime) === starttimeDe(process.pid), [r, process.pid]);
    const c = filho('const p = d.carregarPino(A.pino); return p && p.ccd_dir;', { pino: p });
    confere('(h) pino com ccd_dir carrega o ccd_dir', c === DIR_NODE, c);
  }
  {
    const p = gravaPino('pino-ccd-real.json', { exe: claudeReal, sha256: sha256Arq(claudeReal), ccd_dir: dirReal });
    const r = filho('return d.claudeAncestral(process.pid, d.carregarPino(A.pino));', { pino: p }, viaBash(claudeFalso));
    confere('(h) claude falso fora do ccd_dir e do exe → nenhum ancestral', r === null, r);
  }
  {
    const p = gravaPino('pino-ccd-pai.json', { exe: claudeReal, sha256: sha256Arq(claudeReal), ccd_dir: path.dirname(DIR_NODE) });
    const r = filho('return d.claudeAncestral(process.pid, d.carregarPino(A.pino));', { pino: p });
    confere('(h) ccd_dir só vale para a pasta exata (a pasta-mãe não aceita subpastas)', r === null, r);
  }

  // ---------- pino ----------
  {
    const r = filho('const p = d.carregarPino(A.pino); return p && { exe: p.exe, sha256: p.sha256, mesmo: d.carregarPino(A.pino) === p };', { pino: PINO_OK });
    confere('pino válido carrega {exe, sha256}', r && r.exe === NODE && r.sha256 === SHA_NODE, r);
    confere('pino: calculado UMA vez por processo (a segunda leitura devolve o mesmo objeto)', r && r.mesmo === true, r);
  }
  const ruins = {
    'ausente': path.join(base, 'nao-existe.json'),
    'sha256 errado': gravaPino('pino-sha.json', { exe: NODE, sha256: 'a'.repeat(64) }),
    'sha256 de outro binário': gravaPino('pino-outro.json', { exe: NODE, sha256: sha256Arq(claudeReal) }),
    'JSON inválido': gravaPino('pino-json.json', '{"exe": '),
    'exe relativo': gravaPino('pino-rel.json', { exe: path.relative('/', NODE), sha256: SHA_NODE }),
    'exe por link (não é o caminho real)': gravaPino('pino-link.json', { exe: path.join(base, 'x) (y z'), sha256: SHA_NODE }),
    'exe ausente': gravaPino('pino-exe.json', { exe: path.join(base, 'sem-exe'), sha256: SHA_NODE }),
    'gravável por grupo': gravaPino('pino-g.json', { exe: NODE, sha256: SHA_NODE }, 0o664),
    'gravável por outros': gravaPino('pino-o.json', { exe: NODE, sha256: SHA_NODE }, 0o646),
  };
  const linkDir = path.join(base, 'dir-link'); fs.symlinkSync(DIR_NODE, linkDir);
  Object.assign(ruins, {
    'ccd_dir relativo': gravaPino('pino-ccd-rel.json', { exe: NODE, sha256: SHA_NODE, ccd_dir: path.relative('/', DIR_NODE) }),
    'ccd_dir que não é texto': gravaPino('pino-ccd-num.json', { exe: NODE, sha256: SHA_NODE, ccd_dir: 7 }),
    'ccd_dir com ".."': gravaPino('pino-ccd-pp.json', { exe: NODE, sha256: SHA_NODE, ccd_dir: DIR_NODE + '/../' + path.basename(DIR_NODE) }),
    'ccd_dir com barra no fim': gravaPino('pino-ccd-barra.json', { exe: NODE, sha256: SHA_NODE, ccd_dir: DIR_NODE + '/' }),
    'ccd_dir raiz': gravaPino('pino-ccd-raiz.json', { exe: NODE, sha256: SHA_NODE, ccd_dir: '/' }),
  });
  {
    // ~/.claude/remote é apagado no reinstall (limpa_operador) e só volta quando o Desktop conecta: pasta
    // ausente NÃO anula o pino (senão o balcão recusaria até o claude fixado).
    const p = gravaPino('pino-ccd-aus.json', { exe: NODE, sha256: SHA_NODE, ccd_dir: path.join(base, 'sem-dir') });
    const r = filho('return d.claudeAncestral(process.pid, d.carregarPino(A.pino));', { pino: p });
    confere('(h) ccd_dir ainda ausente: pino vale e o exe fixado segue aceito', r && r.pid === process.pid, r);
    // pasta que é link: o binário roda pelo caminho real, que não bate com o ccd_dir → não aceita
    const p2 = gravaPino('pino-ccd-link.json', { exe: claudeReal, sha256: sha256Arq(claudeReal), ccd_dir: linkDir });
    const r2 = filho('return d.claudeAncestral(process.pid, d.carregarPino(A.pino));', { pino: p2 });
    confere('(h) ccd_dir que é link não aceita o binário da pasta real', r2 === null, r2);
  }
  const dono = gravaPino('pino-dono.json', { exe: NODE, sha256: SHA_NODE });
  spawnSync('chown', ['balcao', dono]); ruins['dono não-root'] = dono;
  const link = path.join(base, 'pino-e-link.json'); fs.symlinkSync(PINO_OK, link); ruins['o pino é link simbólico'] = link;
  for (const [nome, arq] of Object.entries(ruins)) {
    const r = filho('return d.carregarPino(A.pino);', { pino: arq });
    confere('(+) pino ' + nome + ' → null', r === null, r);
  }
  {
    const r = filho('return d.claudeAncestral(process.pid, d.carregarPino(A.pino));', { pino: ruins['sha256 errado'] });
    confere('(+) pino com sha errado → claudeAncestral null', r === null, r);
  }

  // ---------- DESPACHO LEVE (19/12): o sha do binário do pino é lido em blocos, nunca inteiro na memória ----------
  // O binário real tem 428 MB; o readFileSync inteiro fazia 8 portas juntas passarem de 20 s (KILL do gancho).
  // Arquivo grande de teste: 50 MB + 12345 bytes (não é múltiplo de nenhum bloco de 1–4 MB), conteúdo variado.
  {
    const GRANDE = path.join(base, 'binario-grande');
    const TAM = 50 * 1024 * 1024 + 12345;
    fs.writeFileSync(GRANDE, crypto.randomBytes(TAM)); fs.chmodSync(GRANDE, 0o755);
    const SHA_GRANDE = sha256Arq(GRANDE);
    const PINO_GRANDE = gravaPino('pino-grande.json', { exe: GRANDE, sha256: SHA_GRANDE });
    // (L1) o hash por blocos é o sha256 de referência (inclusive o último bloco, parcial).
    const h = filho('return d.sha256Arquivo(A.arq);', { arq: GRANDE });
    confere('DESPACHO LEVE (L1) sha256Arquivo de 50 MB + 12345 bytes = sha256 de referência', h === SHA_GRANDE, h);
    const ok = filho('const p = d.carregarPino(A.pino); return p && p.exe;', { pino: PINO_GRANDE });
    confere('DESPACHO LEVE (L1) pino de binário grande com o sha certo carrega', ok === GRANDE, ok);
    // (L2) binário adulterado (1 byte no meio; 1 byte no ÚLTIMO) → pino recusado (null). Restaura entre os casos.
    const troca = pos => {
      const fd = fs.openSync(GRANDE, 'r+');
      try { const um = Buffer.alloc(1); fs.readSync(fd, um, 0, 1, pos); um[0] ^= 0x01; fs.writeSync(fd, um, 0, 1, pos); } finally { fs.closeSync(fd); }
    };
    for (const [nome, pos] of [['no meio', Math.floor(TAM / 2)], ['no último byte', TAM - 1]]) {
      troca(pos);
      const r = filho('return d.carregarPino(A.pino);', { pino: PINO_GRANDE });
      confere('DESPACHO LEVE (L2) binário adulterado ' + nome + ' → pino recusado (null)', r === null, r);
      const s = filho('return d.sha256Arquivo(A.arq);', { arq: GRANDE });
      confere('DESPACHO LEVE (L2) binário adulterado ' + nome + ' → sha256Arquivo muda', typeof s === 'string' && s !== SHA_GRANDE && s === sha256Arq(GRANDE), s);
      troca(pos);
    }
    confere('DESPACHO LEVE (L2) restaurado: sha de volta ao original', sha256Arq(GRANDE) === SHA_GRANDE);
    // (L3) o exe NÃO é lido inteiro. Espião no filho: nenhuma chamada a fs.readFileSync no caminho do exe (nem por fd),
    // e nenhum fs.readSync pedindo mais de 4 MiB de uma vez. (Medir RSS foi descartado: ruidoso com o GC.)
    const esp = filho(
      'const fs = require("fs"); const lidos = []; let maior = 0; const rfs = fs.readFileSync, rs = fs.readSync;' +
      'fs.readFileSync = function (p, ...x) { if (p !== A.pino) lidos.push(typeof p === "number" ? "fd" : String(p)); return rfs.call(this, p, ...x); };' +
      'fs.readSync = function (fd, buf, a, b, c) { const n = (typeof a === "number" && typeof b === "number") ? b : (a && typeof a === "object" && typeof a.length === "number") ? a.length : buf.length - ((a && a.offset) || 0); if (n > maior) maior = n; return rs.apply(this, arguments); };' +
      'const p = d.carregarPino(A.pino); return { ok: !!p, lidos, maior };', { pino: PINO_GRANDE });
    confere('DESPACHO LEVE (L3) carregarPino não lê o exe com readFileSync (lê em blocos)', esp && esp.ok === true && Array.isArray(esp.lidos) && esp.lidos.length === 0, esp);
    confere('DESPACHO LEVE (L3) nenhum bloco lido passa de 4 MiB', esp && esp.maior > 0 && esp.maior <= 4 * 1024 * 1024, esp);
    // (L4) leitura que falha → fechado: exe que é pasta (realpath bate, a leitura lança) → null.
    const PASTA = path.join(base, 'exe-pasta'); fs.mkdirSync(PASTA);
    const rp = filho('return d.carregarPino(A.pino);', { pino: gravaPino('pino-exe-pasta.json', { exe: PASTA, sha256: SHA_GRANDE }) });
    confere('DESPACHO LEVE (L4) exe ilegível (pasta) → pino null (fechado)', rp === null, rp);
    // (L5) validarEntrada: a validação barata da entrada do hook, sem pino (a porta a chama ANTES de pagar o hash).
    const ve = filho('return [d.validarEntrada({ tool_use_id: "nao-toolu" }), d.validarEntrada(null), ' +
      'd.validarEntrada({ tool_use_id: "toolu_a1", session_id: "s-1", transcript_path: "/t/s-1.jsonl", tool_name: "mcp__balcao__registrar_red", tool_input: {} })];');
    confere('DESPACHO LEVE (L5) validarEntrada recusa id inválido e entrada nula com o MESMO motivo do gravarDespacho; aceita a válida (null)',
      Array.isArray(ve) && ve[0] && ve[0].ok === false && ve[0].motivo === 'tool_use_id inválido' &&
      ve[1] && ve[1].motivo === 'entrada do hook inválida' && ve[2] === null, ve);
    // (L6) gravarDespacho continua validando sozinho (outros chamadores): entrada inválida com pino BOM → o motivo da
    // validação, não o da pasta (que viria depois, se a validação sumisse).
    const gv = filho('return [d.gravarDespacho({ tool_use_id: "nao-toolu" }, { dir: "relativa", pino: d.carregarPino(A.pino) }), ' +
      'd.gravarDespacho({ tool_use_id: "toolu_a1", session_id: "s-1", transcript_path: "/t", tool_name: "Bash", tool_input: {} }, { dir: "relativa", pino: d.carregarPino(A.pino) })];', { pino: PINO_OK });
    confere('DESPACHO LEVE (L6) gravarDespacho ainda recusa entrada inválida pelo motivo da validação',
      Array.isArray(gv) && gv[0] && gv[0].motivo === 'tool_use_id inválido' && gv[1] && gv[1].motivo === 'tool_name fora do despacho: "Bash"', gv);
  }

  // ---------- hashChamada ----------
  {
    const d = require(DESPACHO_JS);
    const casos = [{ b: 'ação ü 日本', a: [1, '', { z: 1, y: 'x\r\ny' }] }, { arquivo: 'src/a.js', conteudo: '' }, {}, { l: [] }];
    for (const c of casos) {
      confere('hashChamada = sha256(nome + "\\n" + canonico(input)) ' + JSON.stringify(c),
        d.hashChamada('mcp__balcao__registrar_red', c) === sha256('mcp__balcao__registrar_red\n' + canonico(c)), c);
    }
    confere('hashChamada ignora a ordem das chaves', d.hashChamada('t', { a: 1, b: 2 }) === d.hashChamada('t', { b: 2, a: 1 }));
    confere('hashChamada muda com o nome da ferramenta', d.hashChamada('t1', { a: 1 }) !== d.hashChamada('t2', { a: 1 }));
    confere('hashChamada: nome e input não se confundem', d.hashChamada('a', 'b') !== d.hashChamada('a\n"b"', ''));
  }

  // ---------- gravarDespacho / consumirDespacho ----------
  const d = require(DESPACHO_JS);
  const DIR = path.join(base, 'sessoes');
  const SESSAO = crypto.randomUUID();
  const RED = 'mcp__balcao__registrar_red', GREEN = 'mcp__balcao__registrar_green';
  const INPUT = { arquivo: 'tests/a.test.js', conteudo: "const assert = require('node:assert');\r\nassert.ok(false, 'ü');\n" };
  const novoId = () => 'toolu_01' + crypto.randomBytes(9).toString('base64').replace(/[^A-Za-z0-9]/g, 'x');
  const entrada = (id, extra = {}) => ({ session_id: SESSAO, transcript_path: '/root/.claude/projects/p/' + SESSAO + '.jsonl',
    cwd: '/p', hook_event_name: 'PreToolUse', tool_name: RED, tool_input: INPUT, tool_use_id: id, ...extra });
  const GRAVA = 'return d.gravarDespacho(A.entrada, { dir: A.dir, agora: A.agora, pino: d.carregarPino(A.pino) });';
  const CONSOME = 'return d.consumirDespacho({ ...A.c, dir: A.dir, agora: A.agora, pino: d.carregarPino(A.pino) });';
  const T0 = Date.parse('2026-02-03T04:05:06.789Z');
  const grava = (e, o = {}) => filho(GRAVA, { entrada: e, dir: DIR, agora: T0, pino: PINO_OK, ...o }, o.prefixo);
  // `c` (argumentos do consumo) é MESCLADO com o padrão; o resto de `o` sobrepõe dir/agora/pino.
  const consome = (id, o = {}) => filho(CONSOME, { dir: DIR, agora: T0 + 1000, pino: PINO_OK, ...o,
    c: { toolUseId: id, toolName: RED, args: INPUT, esperaMs: 0, ...o.c } }, o.prefixo);
  const arqDesp = id => path.join(DIR, 'despachos', id + '.json');
  const arqUsado = id => path.join(DIR, 'usados', id + '.json');
  // Intermediário node: o consumidor vira neto deste processo, com OUTRO node ("outra sessão claude") no meio.
  const MEIO = path.join(base, 'meio.js');
  fs.writeFileSync(MEIO, "const r = require('child_process').spawnSync(process.argv[2], process.argv.slice(3), { stdio: 'inherit' }); process.exit(r.status === null ? 1 : r.status);\n");

  // AJ4B item 4: a porta (gravar) apaga de <dir>/despachos/ os órfãos com mais de 24 h (chamadas negadas por outro
  // hook do mesmo matcher deixam despacho que nunca é consumido). Só arquivos regulares <tool_use_id>.json, pela
  // mtime do próprio arquivo (lstat, sem seguir link), contra `agora`. usados/ (prova do entregar) não é tocada.
  {
    const D2 = path.join(base, 'sessoes-limpeza');
    const g0 = grava(entrada(novoId()), { dir: D2 });
    const desp = n => path.join(D2, 'despachos', n), usad = n => path.join(D2, 'usados', n);
    const H = 3600 * 1000, velho = (T0 - 25 * H) / 1000, quase = (T0 - 23 * H) / 1000;
    const arq = (f, t) => { fs.writeFileSync(f, '{}\n', { mode: 0o600 }); fs.utimesSync(f, t, t); };
    arq(desp('toolu_01velho.json'), velho);
    arq(desp('toolu_01quase.json'), quase);
    const isca = path.join(base, 'isca-limpeza'); arq(isca, velho);
    fs.symlinkSync(isca, desp('toolu_01link.json')); fs.lutimesSync(desp('toolu_01link.json'), velho, velho);
    for (const n of ['outro.json', 'toolu_01x.json.tmp', 'toolu_01x-y.json', 'toolu_.json']) arq(desp(n), velho);
    fs.mkdirSync(desp('toolu_01dir.json')); fs.utimesSync(desp('toolu_01dir.json'), velho, velho);
    arq(usad('toolu_01usado.json'), velho);
    const g = grava(entrada(novoId()), { dir: D2, agora: T0 });
    const tem = f => { try { fs.lstatSync(f); return true; } catch (e) { return false; } };
    confere('limpeza: gravar segue ok (preparação e o despacho novo)', g0 && g0.ok === true && g && g.ok === true, [g0, g]);
    confere('limpeza: órfão regular <id>.json com mais de 24 h → apagado', !tem(desp('toolu_01velho.json')));
    confere('limpeza: com menos de 24 h → fica', tem(desp('toolu_01quase.json')));
    confere('limpeza: link simbólico velho → fica, e o alvo intocado', fs.lstatSync(desp('toolu_01link.json')).isSymbolicLink() && tem(isca));
    for (const n of ['outro.json', 'toolu_01x.json.tmp', 'toolu_01x-y.json', 'toolu_.json', 'toolu_01dir.json'])
      confere('limpeza: fora do formato/não regular (' + n + ') → fica', tem(desp(n)));
    confere('limpeza: usados/ não é tocada', tem(usad('toolu_01usado.json')));
    confere('limpeza: o despacho recém-gravado fica', g && g.ok === true && tem(desp(g.despacho.tool_use_id + '.json')));
  }
  {
    const id = novoId();
    const g = grava(entrada(id));
    confere('gravar: despacho legítimo → ok', g && g.ok === true, g);
    let reg = null, st = null;
    try { st = fs.lstatSync(arqDesp(id)); reg = JSON.parse(fs.readFileSync(arqDesp(id), 'utf8')); } catch (e) {}
    confere('gravar: arquivo <dir>/despachos/<id>.json comum, root, modo 0600', st && st.isFile() && st.uid === 0 && (st.mode & 0o777) === 0o600, st && (st.mode & 0o777).toString(8));
    for (const sub of ['despachos', 'usados']) {
      let s = null; try { s = fs.lstatSync(path.join(DIR, sub)); } catch (e) {}
      confere('gravar: pasta ' + sub + '/ criada root 0700', s && s.isDirectory() && s.uid === 0 && (s.mode & 0o777) === 0o700, s && (s.mode & 0o777).toString(8));
    }
    const esperado = { tool_use_id: id, session_id: SESSAO, transcript_path: '/root/.claude/projects/p/' + SESSAO + '.jsonl', tool_name: RED,
      hash: d.hashChamada(RED, INPUT), claude_pid: process.pid, claude_starttime: starttimeDe(process.pid), criado_em: new Date(T0).toISOString() };
    confere('gravar: conteúdo {tool_use_id, session_id, transcript_path, tool_name, hash, claude_pid, claude_starttime, criado_em}',
      reg && JSON.stringify(Object.keys(reg).sort()) === JSON.stringify(Object.keys(esperado).sort()) &&
      Object.keys(esperado).every(k => String(reg[k]) === String(esperado[k])), [reg, esperado]);
    let antes = null; try { antes = fs.readFileSync(arqDesp(id), 'utf8'); } catch (e) {}
    const g2 = grava(entrada(id, { tool_input: { arquivo: 'tests/b.test.js', conteudo: 'x' } }), { agora: T0 + 5 });
    confere('gravar: o mesmo id de novo → erro (O_EXCL) e o original fica', g2 && g2.ok === false && antes !== null && fs.readFileSync(arqDesp(id), 'utf8') === antes, g2);

    const c = consome(id);
    confere('consumir: legítimo → {ok, sessao, despacho, esperou:false}', c && c.ok === true && c.sessao === SESSAO && c.despacho && c.despacho.tool_use_id === id && c.esperou === false, c);
    confere('consumir: rename para usados/ (sai de despachos/)', !fs.existsSync(arqDesp(id)) && fs.existsSync(arqUsado(id)));
    const c2 = consome(id);
    confere('(c) despacho reusado (mesmo id de novo) → recusa', c2 && c2.ok === false && typeof c2.motivo === 'string', c2);
    const g3 = grava(entrada(id));
    confere('(c) gravar de novo um id já usado → erro', g3 && g3.ok === false && !fs.existsSync(arqDesp(id)), g3);
  }
  {
    const id = novoId();
    grava(entrada(id, { agent_id: 'agente-7' }));
    let reg = null; try { reg = JSON.parse(fs.readFileSync(arqDesp(id), 'utf8')); } catch (e) {}
    confere('gravar: agent_id vai junto quando o hook traz', reg && reg.agent_id === 'agente-7', reg);
  }
  // SKILL AJUDANTE (19/12): o agent_id vira caminho (subagents/agent-<id>.jsonl) no balcão; inválido = erro, nada gravado.
  for (const ag of ['../x', 'a/b', 'a b', '', 7]) {
    const id = novoId();
    const g = grava(entrada(id, { agent_id: ag }));
    confere('gravar: agent_id inválido ' + JSON.stringify(ag) + ' → erro, sem registro', g && g.ok === false && /agent_id/.test(String(g.erro || g.motivo || '')) && !fs.existsSync(arqDesp(id)), g);
  }
  // SKILL AJUDANTE (c) (19/12): o balcão monta caminhos a partir de transcript_path (o do ajudante é
  // <dir>/<session_id>/subagents/...): só absoluto, normalizado e com nome <session_id>.jsonl, como as portas.
  for (const tp of ['relativo/' + SESSAO + '.jsonl', '/root/.claude/projects/x/../p/' + SESSAO + '.jsonl', '/root/.claude/projects/p//' + SESSAO + '.jsonl',
    '/root/.claude/projects/p/./' + SESSAO + '.jsonl', '/root/.claude/projects/p/outra-sessao.jsonl', '/root/.claude/projects/p/' + SESSAO + '.json']) {
    const id = novoId();
    const g = grava(entrada(id, { transcript_path: tp }));
    confere('gravar: transcript_path ' + JSON.stringify(tp) + ' → erro, sem registro', g && g.ok === false && /transcript_path/.test(String(g.motivo || '')) && !fs.existsSync(arqDesp(id)), g);
  }
  {
    const id = novoId();
    const g = grava(entrada(id));
    confere('gravar: controle — transcript_path absoluto, normalizado, <session_id>.jsonl → gravado', g && g.ok === true && fs.existsSync(arqDesp(id)), g);
  }
  // Recusas que NÃO gastam o despacho: o controle seguinte (consumo certo) passa, provando que a recusa veio da regra.
  const recusaEDepoisPassa = (nome, id, o) => {
    const c = consome(id, o);
    confere(nome + ' → recusa', c && c.ok === false && typeof c.motivo === 'string', c);
    const k = consome(id);
    confere(nome + ': controle (consumo certo depois) passa', k && k.ok === true, k);
  };
  { const id = novoId(); grava(entrada(id)); recusaEDepoisPassa('(d) gravado para registrar_red, usado no registrar_green', id, { c: { toolName: GREEN } }); }
  { const id = novoId(); grava(entrada(id)); recusaEDepoisPassa('(h) despacho válido usado com outro tool_input', id, { c: { args: { ...INPUT, conteudo: INPUT.conteudo + ' ' } } }); }
  { const id = novoId(); grava(entrada(id)); recusaEDepoisPassa('(b) despacho de OUTRA sessão claude (outro ancestral)', id, { prefixo: [process.execPath, MEIO] }); }
  {
    // (b) pid reciclado: mesmo pid, starttime diferente.
    const id = novoId(); grava(entrada(id));
    let reg = null; try { reg = JSON.parse(fs.readFileSync(arqDesp(id), 'utf8')); } catch (e) {}
    if (reg) fs.writeFileSync(arqDesp(id), JSON.stringify({ ...reg, claude_starttime: String(Number(reg.claude_starttime) + 1) }));
    const c = consome(id);
    confere('(b) mesmo claude_pid com outro starttime (pid reciclado) → recusa', reg && c && c.ok === false, [reg, c]);
  }
  {
    const id = novoId(); grava(entrada(id));
    recusaEDepoisPassa('(j) despacho mais velho que o teto padrão (10 min)', id, { agora: T0 + 600001 });
    const id2 = novoId(); grava(entrada(id2));
    const c = consome(id2, { agora: T0 + 600000 });
    confere('(j) exatamente no teto ainda vale', c && c.ok === true, c);
    const id3 = novoId(); grava(entrada(id3));
    recusaEDepoisPassa('(j) teto injetado (tetoMs=500, idade 501)', id3, { agora: T0 + 501, c: { tetoMs: 500 } });
    const id4 = novoId(); grava(entrada(id4));
    recusaEDepoisPassa('(j) despacho "do futuro" (criado depois de agora)', id4, { agora: T0 - 1 });
  }
  { const id = novoId(); grava(entrada(id)); recusaEDepoisPassa('(+) consumir com pino ausente', id, { pino: path.join(base, 'nao-existe.json') }); }
  { const id = novoId(); grava(entrada(id)); recusaEDepoisPassa('(+) consumir com pino de sha errado', id, { pino: ruins['sha256 errado'] }); }
  {
    const id = novoId();
    const g = grava(entrada(id), { pino: path.join(base, 'nao-existe.json') });
    confere('(+) gravar com pino ausente → erro, nada gravado', g && g.ok === false && !fs.existsSync(arqDesp(id)), g);
    const g2 = grava(entrada(id), { pino: ruins['sha256 errado'] });
    confere('(+) gravar com pino de sha errado → erro, nada gravado', g2 && g2.ok === false && !fs.existsSync(arqDesp(id)), g2);
  }
  {
    // (g) a porta rodando sob o claude falso (comm=claude, exe ≠ pino real): não acha o claude → não grava.
    const id = novoId();
    const g = grava(entrada(id), { pino: PINO_REAL, prefixo: viaBash(claudeFalso) });
    confere('(g) gravarDespacho sob claude falso → erro, nada gravado', g && g.ok === false && !fs.existsSync(arqDesp(id)), g);
  }
  // (i) ids malformados e entradas inválidas.
  for (const [nome, id] of [['vazio', ''], ['sem prefixo toolu_', 'abc123'], ['com ../', 'toolu_../../x'], ['com /', 'toolu_a/b'],
    ['com espaço', 'toolu_a b'], ['com \\n', 'toolu_ab\n'], ['não-string', 123], ['ausente', undefined]]) {
    const g = grava(entrada(id));
    confere('(i) gravar com tool_use_id ' + nome + ' → erro', g && g.ok === false, g);
    const c = consome(id);
    confere('(i) consumir com toolUseId ' + nome + ' → recusa', c && c.ok === false, c);
  }
  // (l) Defesas do disco. Cada caso forja um despacho VÁLIDO em tudo, menos no ponto testado; assim só
  // aquela defesa separa a recusa do aceite (sem ela, o consumo passaria). Os controles usam a mesma forja
  // com id/dono/modo/pasta certos e PASSAM, provando que a forja em si é boa.
  {
    const fonte = novoId(); grava(entrada(fonte));
    const reg = JSON.parse(fs.readFileSync(arqDesp(fonte), 'utf8'));
    fs.rmSync(arqDesp(fonte));
    const forja = (dir, id, modo = 0o600) => {
      const f = path.join(dir, 'despachos', id + '.json');
      fs.writeFileSync(f, JSON.stringify({ ...reg, tool_use_id: id })); fs.chmodSync(f, modo); return f;
    };
    let id = novoId(); forja(DIR, id);
    let c = consome(id);
    confere('(l) controle: despacho forjado com id, dono, modo e pasta certos → passa', c && c.ok === true, c);
    // id malformado no consumo, com um despacho válido de mesmo nome no disco
    for (const mal of ['toolu_a b', 'toolu_a.b', 'toolu_' + 'a'.repeat(129)]) {
      forja(DIR, mal); c = consome(mal);
      confere('(l) consumir: id malformado ' + JSON.stringify(mal.slice(0, 16)) + ' com despacho válido no disco → recusa', c && c.ok === false, c);
      fs.rmSync(arqDesp(mal), { force: true });
    }
    // arquivo de despacho com modo ou dono errado
    for (const [nome, ajusta] of [['modo 0644', f => fs.chmodSync(f, 0o644)], ['modo 0400', f => fs.chmodSync(f, 0o400)],
      ['dono balcao', f => spawnSync('chown', ['balcao', f])]]) {
      id = novoId(); ajusta(forja(DIR, id)); c = consome(id);
      confere('(l) consumir: despacho com ' + nome + ' → recusa', c && c.ok === false, c);
      fs.rmSync(arqDesp(id), { force: true });
    }
    // pasta despachos/ ou usados/ fora de root 0700: gravar dá erro e consumir recusa; corrigida a pasta, o MESMO despacho passa
    for (const [nome, sub, ajusta] of [['despachos/ 0755', 'despachos', d => fs.chmodSync(d, 0o755)], ['usados/ 0750', 'usados', d => fs.chmodSync(d, 0o750)],
      ['despachos/ do balcao', 'despachos', d => spawnSync('chown', ['balcao', d])], ['usados/ do balcao', 'usados', d => spawnSync('chown', ['balcao', d])]]) {
      const dir = fs.mkdtempSync(path.join(base, 'pasta-'));
      for (const s of ['despachos', 'usados']) fs.mkdirSync(path.join(dir, s), { mode: 0o700 });
      id = novoId(); forja(dir, id);
      ajusta(path.join(dir, sub));
      const g = grava(entrada(novoId()), { dir });
      confere('(l) gravar com ' + nome + ' → erro', g && g.ok === false, g);
      c = consome(id, { dir });
      confere('(l) consumir com ' + nome + ' → recusa', c && c.ok === false, c);
      spawnSync('chown', ['root', path.join(dir, sub)]); fs.chmodSync(path.join(dir, sub), 0o700);
      c = consome(id, { dir });
      confere('(l) controle: ' + nome + ' corrigida → o mesmo despacho passa', c && c.ok === true, c);
    }
  }
  for (const [nome, extra] of [['tool_name fora da lista', { tool_name: 'mcp__balcao__inexistente' }], ['tool_name de outro servidor', { tool_name: 'mcp__outro__registrar_red' }],
    ['tool_name ausente', { tool_name: undefined }], ['session_id ausente', { session_id: undefined }], ['session_id com \\n', { session_id: 'a\nDespacho: x' }],
    ['session_id vazio', { session_id: '' }]]) {
    const id = novoId();
    const g = grava(entrada(id, extra));
    confere('gravar com ' + nome + ' → erro, nada gravado', g && g.ok === false && !fs.existsSync(arqDesp(id)), g);
  }
  // AJ4B.1: consultar/estado passam pela porta (despacho opcional no balcão, para achar a cópia do ajudante).
  // PUBLICAR (20/12): a ferramenta de deploy passa pela porta como as outras do balcão.
  {
    const id = novoId();
    const g = grava(entrada(id, { tool_name: 'mcp__balcao__publicar' }));
    confere('gravar mcp__balcao__publicar → ok, registro gravado', g && g.ok === true && fs.existsSync(arqDesp(id)), g);
  }
  for (const t of ['mcp__balcao__consultar', 'mcp__balcao__estado', 'mcp__balcao__juntar']) {
    const id = novoId();
    const g = grava(entrada(id, { tool_name: t, agent_id: 'abc123' }));
    confere('gravar ' + t + ' com agent_id → ok, registro com agent_id', g && g.ok === true && fs.existsSync(arqDesp(id)) && g.despacho.agent_id === 'abc123', g);
  }
  for (const [nome, e] of [['null', null], ['string', 'x'], ['array', []]]) {
    const g = grava(e);
    confere('gravar com entrada ' + nome + ' → erro', g && g.ok === false, g);
  }
  {
    // despachos/<id>.json que é link simbólico para um despacho válido → recusa.
    const id = novoId(), outro = novoId(); grava(entrada(outro));
    let montou = false;
    try {
      fs.renameSync(arqDesp(outro), path.join(DIR, 'fora.json'));
      const reg = JSON.parse(fs.readFileSync(path.join(DIR, 'fora.json'), 'utf8'));
      fs.writeFileSync(path.join(DIR, 'fora.json'), JSON.stringify({ ...reg, tool_use_id: id }));
      fs.symlinkSync(path.join(DIR, 'fora.json'), arqDesp(id));
      montou = true;
    } catch (e) {}
    const c = consome(id);
    confere('consumir: despacho que é link simbólico → recusa', montou && c && c.ok === false, [montou, c]);
  }
  {
    // Espera: despacho ausente → espera até esperaMs e recusa; chegando durante a espera → passa e marca esperou.
    const id = novoId();
    const t = Date.now();
    const c = consome(id, { c: { esperaMs: 400 } });
    confere('consumir: ausente → espera esperaMs e recusa (esperou)', c && c.ok === false && c.esperou === true && Date.now() - t >= 400, [c, Date.now() - t]);
  }
  const consomeAsync = (id, o = {}) => new Promise(res => {
    const A = { c: { toolUseId: id, toolName: RED, args: INPUT, esperaMs: 8000 }, dir: DIR, agora: T0 + 1000, pino: PINO_OK, ...o };
    // largada: instante absoluto (ms) em que o filho começa a consumir. Carrega o pino ANTES (o sha do binário é
    // lento e fica em cache), dorme até perto da largada e gira o último trecho: os filhos largam no mesmo milissegundo.
    const js = 'const d = require(' + JSON.stringify(DESPACHO_JS) + '); const A = ' + JSON.stringify(A) + ';' +
      'if (A.largada) { d.carregarPino(A.pino); const z = new Int32Array(new SharedArrayBuffer(4)); const r = A.largada - 20 - Date.now();' +
      ' if (r > 0) Atomics.wait(z, 0, 0, r); while (Date.now() < A.largada) {} }' +
      'process.stdout.write(JSON.stringify((() => {' + CONSOME + '})()));';
    const p = spawn(process.execPath, ['-e', js], { stdio: ['ignore', 'pipe', 'inherit'] });
    let s = ''; p.stdout.on('data', b => { s += b; });
    p.on('close', () => { try { res(JSON.parse(s)); } catch (e) { res({ saida: s }); } });
  });
  const dorme = ms => new Promise(r => setTimeout(r, ms));
  (async () => {
    {
      const id = novoId();
      const p = consomeAsync(id);
      await dorme(1500);
      grava(entrada(id));
      const c = await p;
      confere('consumir: despacho que chega durante a espera → passa e marca esperou', c && c.ok === true && c.esperou === true, c);
    }
    // (f) concorrência: vários consumidores esperando o MESMO id; o despacho aparece e todos correm para o rename.
    for (let rodada = 0; rodada < 6; rodada++) {
      const id = novoId();
      const ps = [0, 1, 2, 3, 4, 5].map(() => consomeAsync(id));
      await dorme(1500);
      grava(entrada(id));
      const rs = await Promise.all(ps);
      const oks = rs.filter(r => r && r.ok === true).length;
      confere('(f) rodada ' + rodada + ': 6 consumidores concorrentes do mesmo id → só UM passa', oks === 1 && rs.every(r => r && typeof r.ok === 'boolean'), rs);
    }
    // (f2) atomicidade: o despacho JÁ está no disco e 8 consumidores largam no mesmo milissegundo. Todos leem e
    // validam o mesmo arquivo; só o rename (atômico) decide quem gasta. Copiar e apagar deixaria vários passarem.
    for (let rodada = 0; rodada < 12; rodada++) {
      const id = novoId();
      const g = grava(entrada(id));
      const largada = Date.now() + 1000;
      const rs = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(() => consomeAsync(id, { largada })));
      const oks = rs.filter(r => r && r.ok === true).length;
      confere('(f2) rodada ' + rodada + ': 8 consumidores largando juntos sobre um despacho já gravado → só UM passa',
        g && g.ok === true && oks === 1 && rs.every(r => r && typeof r.ok === 'boolean'), [g && g.ok, oks, rs.map(r => r && (r.ok || r.motivo))]);
    }
  })().catch(e => { falhas++; console.log('FALHOU: exceção assíncrona: ' + (e && e.stack)); }).finally(fim);
} catch (e) {
  falhas++; console.log('FALHOU: exceção: ' + (e && e.stack));
  fim();
}

// Fim único (a parte assíncrona chama ao terminar; uma exceção síncrona chama direto).
function fim() {
  if (fim.feito) return; fim.feito = true;
  fs.rmSync(base, { recursive: true, force: true });
  if (falhas) { console.log('FALHOU (' + falhas + ')'); process.exit(1); }
  console.log('TODOS_OK');
}
