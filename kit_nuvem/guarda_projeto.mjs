#!/usr/bin/env node
// guarda_projeto.mjs — Tarefa 8: guarda no projeto (hook PreToolUse do .claude/settings.json).
//
// Regra: em Edit|Write|NotebookEdit|Bash|Monitor|PowerShell (escrita ou shell), se /var/lib/balcao/instalacao.ok não existe, não tem
// managed_sha256=<hex>, ou esse hex não bate com o sha256 de /etc/claude-code/managed-settings.json
// ⇒ nega com 'abra esta sessão no ambiente "Código (trava)"'. Outras (Read, Grep, Glob, WebFetch…): livres.
// Com a trava ativa, allowManagedHooksOnly faz o Claude ignorar este hook (não pesa no caminho feliz).
//
// Formato de saída (https://code.claude.com/docs/en/hooks): exit 0 com JSON
//   {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny",
//    "permissionDecisionReason":"..."}}  — permitir = exit 0 sem saída.
// Falha fechada: qualquer erro (entrada quebrada, leitura, hash) ⇒ deny.
// TRAVA_RAIZ_TESTE=<pasta> prefixa todos os caminhos de sistema (só nos testes). Mesma regra de raiz_teste.sh: só vale
// com TRAVA_TESTE=1 e o caminho resolvido (sem links) sob /tmp/; senão nega (raiz falsa recusada).
import { readFileSync, appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';

// → [raiz, null] ou ['', motivo da recusa]
function raizFalsa() {
  const r = process.env.TRAVA_RAIZ_TESTE || '';
  if (!r) return ['', null];
  if (process.env.TRAVA_TESTE !== '1') return ['', `TRAVA_RAIZ_TESTE=${r} sem TRAVA_TESTE=1`];
  let real;
  try { real = realpathSync(r); } catch { return ['', `TRAVA_RAIZ_TESTE=${r} não existe`]; }
  if (!/^\/tmp\/./.test(real)) return ['', `TRAVA_RAIZ_TESTE=${r} resolve para ${real}, fora de /tmp/`];
  return [real, null];
}
const [RAIZ, RECUSA_RAIZ] = raizFalsa();
const MARCADOR = RAIZ + '/var/lib/balcao/instalacao.ok';
const MANAGED = RAIZ + '/etc/claude-code/managed-settings.json';
const LOG_DIR = RAIZ + '/var/log/balcao';
const GUARDADAS = new Set(['Edit', 'Write', 'NotebookEdit', 'Bash', 'Monitor', 'PowerShell']);
const MSG = 'abra esta sessão no ambiente "Código (trava)"';

function negar(motivo) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `guarda do projeto: ${motivo} — ${MSG}`,
    },
  }) + '\n');
  process.exit(0);
}

function registrar(linha) { // log da guarda: prova (na nuvem) de que o hook foi chamado
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(LOG_DIR + '/guarda.log', `${new Date().toISOString()} ${linha}\n`);
  } catch { /* log é melhor-esforço; a decisão não depende dele */ }
}

// → null se a trava está válida; senão o motivo da recusa
function motivoSemTrava() {
  if (RECUSA_RAIZ) return `BLOQUEIO: raiz falsa recusada: ${RECUSA_RAIZ}`;
  let texto;
  try { texto = readFileSync(MARCADOR, 'utf8'); } catch { return 'instalacao.ok ausente'; } // sem marcador
  const m = /^managed_sha256=([0-9a-f]{64})$/m.exec(texto);
  if (!m) return 'instalacao.ok sem managed_sha256 válido';
  let atual;
  try { atual = createHash('sha256').update(readFileSync(MANAGED)).digest('hex'); }
  catch { return 'managed-settings.json ausente'; }
  if (atual !== m[1]) return 'sha256 do managed-settings.json não bate com instalacao.ok';
  return null;
}

let entrada = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { entrada += d; });
process.stdin.on('end', () => {
  try {
    let ferramenta;
    try { ferramenta = JSON.parse(entrada).tool_name; } catch { ferramenta = undefined; }
    if (typeof ferramenta !== 'string') { registrar('entrada inválida'); negar('entrada do hook inválida'); }
    if (!GUARDADAS.has(ferramenta)) { registrar(`${ferramenta} livre`); process.exit(0); }
    const motivo = motivoSemTrava();
    registrar(`${ferramenta} ${motivo ? 'negado: ' + motivo : 'permitido'}`);
    if (motivo) negar(motivo);
    process.exit(0);
  } catch (e) {
    negar('erro interno da guarda');
  }
});
