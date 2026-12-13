// involucro_prova.mjs - carregado pelo verificar_congelados.mjs antes de cada prova:
//   node --import file:///<kit>/involucro_prova.mjs test/<prova>.mjs   (cwd = copia da arvore)
// Objetivo (REA 7606958459 ponto 1): saida precoce nao pode virar verde. A prova so conta como
// terminada se este involucro imprimir "<nonce> FIM <codigo>" numa linha do stdout.
// - O nonce (64 hex) chega pelo descritor 3, que o verificador fecha do lado dele; aqui ele e lido
//   e o fd 3 e fechado antes de qualquer codigo da candidata rodar.
// - A linha sai em dois casos: (a) a propria prova chamou process.exit (no texto dos arquivos de
//   test/, que vem da pasta congelada); (b) saida natural sem nenhum exit. O codigo vai na linha.
// - Qualquer outro exit (candidata, timer, sinal tratado), process.reallyExit, abort ou kill
//   termina SEM a linha, e o verificador recusa (prova_incompleta).
// - Como "a prova chamou": um gancho de carga (module.registerHooks) troca, so nos arquivos sob
//   <cwd>/test/, o texto `process.exit` por uma funcao local que pede a saida com uma chave
//   aleatoria. A candidata nao ve essa chave nem o texto reescrito. Nao se usa a pilha de chamadas,
//   porque o nome de arquivo da pilha pode ser forjado (vm.runInThisContext com filename).
// Residual declarado (mesmo processo, nao fechado aqui): codigo hostil que emita 'exit' a mao e
// depois chame reallyExit, engula erros com uncaughtException, ou troque globais que a prova usa.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';

const escrever = fs.writeSync;
const exitOriginal = process.exit;
const EU = import.meta.url;
const CHAVE = randomBytes(32).toString('hex');
const pausa = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function lerNonce() {
  const buf = Buffer.alloc(256); let n = 0; const ate = Date.now() + 5000;
  for (;;) {
    let r;
    try { r = fs.readSync(3, buf, n, buf.length - n, null); }
    catch (e) { if (e && e.code === 'EAGAIN' && Date.now() < ate) { pausa(5); continue; } r = -1; }
    if (r <= 0) break;
    n += r; if (n >= buf.length) break;
  }
  try { fs.closeSync(3); } catch {}
  const s = buf.subarray(0, n).toString('utf8').trim();
  return /^[0-9a-f]{64}$/.test(s) ? s : null;
}
const NONCE = lerNonce();

let decidido = false; // no maximo UMA decisao por processo
function linhaFim(codigo) {
  if (decidido) return;
  decidido = true;
  if (!NONCE) return;
  const b = Buffer.from(`${NONCE} FIM ${codigo}\n`); let feito = 0; const ate = Date.now() + 5000;
  while (feito < b.length) {
    try { feito += escrever(1, b, feito, b.length - feito); }
    catch (e) { if (e && e.code === 'EAGAIN' && Date.now() < ate) { pausa(5); continue; } return; }
  }
}

function sairDaProva(codigo) {
  const c = codigo !== undefined ? codigo : process.exitCode;
  linhaFim(c === undefined || c === null ? 0 : c);
  return exitOriginal.call(process, codigo);
}
export function emitir(chave) {
  if (chave !== CHAVE) throw new Error('involucro: chave invalida');
  return sairDaProva;
}

// Saida pedida por qualquer outro codigo: decide SEM linha. (Sem trava na propriedade: trocar process.exit
// ou process.reallyExit nao alcanca linhaFim, e mudar o codigo depois da linha da "FIM 1" com rc 0, que o
// verificador recusa.)
process.exit = function exit(codigo) { decidido = true; return exitOriginal.call(process, codigo); };
// Saida natural (ou erro nao tratado): a linha leva o codigo do evento.
process.on('exit', (codigo) => linhaFim(codigo));

const RAIZ_TEST = pathToFileURL(path.join(fs.realpathSync(process.cwd()), 'test')).href + '/';
registerHooks({
  load(url, context, nextLoad) {
    const r = nextLoad(url, context);
    if (!url.startsWith(RAIZ_TEST) || r.format !== 'module' || r.source == null) return r;
    const src = typeof r.source === 'string' ? r.source : Buffer.from(r.source).toString('utf8');
    if (!/\bprocess\.exit\b/.test(src)) return r;
    // Troca no mesmo lugar e acrescenta no FIM (import e function sao elevados): linhas nao mudam.
    const novo = src.replace(/\bprocess\.exit\b/g, '__sairDaProva') +
      `\n;import { emitir as __emitirInvolucro } from ${JSON.stringify(EU)};` +
      `function __sairDaProva(c) { return __emitirInvolucro(${JSON.stringify(CHAVE)})(c); }\n`;
    return { ...r, source: novo };
  },
});
// Depois do gancho, ninguem mais registra gancho de carga neste processo (veria o texto reescrito).
const modulo = createRequire(EU)('node:module');
const bloqueado = () => { throw new Error('involucro: ganchos de carga bloqueados durante a prova'); };
for (const nome of ['registerHooks', 'register']) {
  Object.defineProperty(modulo, nome, { value: bloqueado, writable: false, configurable: false, enumerable: true });
}
modulo.syncBuiltinESMExports();
