#!/usr/bin/env node
// kit_nuvem/verificar_ganchos.mjs <trava.json> [<raiz falsa>] — passo 7b do verificar_instalacao.sh.
// Para cada hook do trava.json (o managed que vai valer):
//  1. todo caminho absoluto do comando existe (os scripts .mjs/.js, sob a raiz; node, timeout, versao.json...);
//  2. cada gancho da porta (/etc/claude-code/porta/*.mjs) roda UMA vez, como o Claude Code o roda (bash -c do
//     comando), com uma entrada mínima válida do seu evento: PreToolUse de Read, SessionStart startup,
//     UserPromptSubmit, Stop sem trabalho.
//     Tem de liberar: rc 0 e sem decisão de bloqueio/negação no stdout (erro, rc≠0 ou nega ⇒ falha).
//  3. o porta_versao.mjs: o versao.json é conferido como o gancho o confere (stat e sha256 do binário do Claude,
//     árvore do Superpowers pelo próprio porta_versao.mjs --arvore). No SessionStart (só aviso, REA 16/12) o gancho
//     tem de liberar; sem o Claude fixado acima deste processo (aqui não há sessão do Claude) tem de AVISAR
//     exatamente "claude em execução não é o fixado"; com ele acima, libera sem aviso. No UserPromptSubmit (árvore do
//     Superpowers, bloqueia) tem de liberar, porque a árvore instalada bate com o versao.json.
// O balcão (<clone>/tools/balcao.js --despacho) não é gancho da porta: só a existência é conferida aqui (a sonda do
// passo 9 o roda). Raiz falsa: um caminho que existe sob ela é trocado pelo de dentro dela antes de rodar.
// Saída: uma linha por gancho; rc 1 com os motivos no stderr se algo falhou.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const [arqTrava, R = ''] = process.argv.slice(2);
const PORTA = '/etc/claude-code/porta/';
const erros = [];
const linhas = [];
const existe = (p) => { try { fs.statSync(p); return true; } catch { return false; } };
const naRaiz = (p) => (R && existe(R + p) ? R + p : p);
const CAMINHO = /(?<=^|[\s=])\/[^\s'"|;&(){}<>]+/g;

function decisaoNega(stdout) {
  const t = stdout.trim();
  if (!t) return null;
  let j;
  try { j = JSON.parse(t); } catch { return null; } // texto livre (contexto) não decide nada
  if (!j || typeof j !== 'object') return null;
  if (j.decision === 'block') return 'decision block';
  if (j.continue === false) return 'continue false';
  const h = j.hookSpecificOutput;
  if (h && (h.permissionDecision === 'deny' || h.permissionDecision === 'ask')) return 'permissionDecision ' + h.permissionDecision;
  return null;
}

function claudeAcima(exe) {
  let pid = process.pid;
  for (let i = 0; i < 64 && pid > 1; i++) {
    try { if (fs.readlinkSync('/proc/' + pid + '/exe') === exe) return true; } catch {}
    try {
      const st = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
      pid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]);
    } catch { return false; }
  }
  return false;
}

const conferidos = new Map();
function conferirVersaoJson(arq, script) { // como o porta_versao.mjs confere; devolve o versao.json ou lança
  if (conferidos.has(arq)) return conferidos.get(arq);
  const v = JSON.parse(fs.readFileSync(arq, 'utf8'));
  const c = v && v.claude, s = v && v.superpowers;
  if (!c || !s || typeof c.exe !== 'string' || !path.isAbsolute(c.exe) || typeof s.dir !== 'string')
    throw new Error('versao.json malformado (' + arq + ')');
  const st = fs.statSync(c.exe, { bigint: true });
  const atual = { dev: String(st.dev), ino: String(st.ino), tamanho: String(st.size), ctime_ns: String(st.ctimeNs) };
  const dif = Object.keys(atual).filter((k) => atual[k] !== c[k]);
  if (dif.length) throw new Error('versao.json não bate com o binário do Claude ' + c.exe + ' (' + dif.join(',') + ')');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(c.exe)).digest('hex');
  if (sha !== c.sha256) throw new Error('versao.json não bate com o sha256 do binário do Claude ' + c.exe);
  const r = spawnSync(process.execPath, [script, '--arvore', s.dir], { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0 || r.stdout.trim() !== s.arvore_sha256)
    throw new Error('versao.json não bate com a árvore do Superpowers em ' + s.dir + ' (' + (r.stdout.trim().slice(0, 12) || r.stderr.trim().slice(0, 120)) + ')');
  conferidos.set(arq, v);
  return v;
}

let hooks;
try {
  const t = JSON.parse(fs.readFileSync(arqTrava, 'utf8'));
  hooks = t && t.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) throw new Error('sem "hooks"');
} catch (e) {
  process.stderr.write('trava.json ilegível ou sem hooks: ' + e.message + '\n');
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verificar-ganchos-'));
const sid = crypto.randomUUID();
const tp = path.join(tmp, sid + '.jsonl');
fs.writeFileSync(tp, '');
const ENTRADA = {
  PreToolUse: { tool_name: 'Read', tool_input: { file_path: '/etc/hostname' }, tool_use_id: 'toolu_verificar' },
  SessionStart: { source: 'startup' },
  UserPromptSubmit: { prompt: 'verificação da instalação' },
  Stop: { stop_hook_active: false },
};
const vistos = new Set();
let rodados = 0;
try {
  for (const [ev, blocos] of Object.entries(hooks)) {
    for (const b of Array.isArray(blocos) ? blocos : []) {
      for (const h of (b && Array.isArray(b.hooks)) ? b.hooks : []) {
        const cmd = h && h.command;
        if (!h || h.type !== 'command' || typeof cmd !== 'string') { erros.push(ev + ': hook sem comando'); continue; }
        if (vistos.has(ev + '\0' + cmd)) continue;
        vistos.add(ev + '\0' + cmd);
        const scripts = cmd.match(/\/[\w./@-]+\.(?:mjs|js)\b/g) || [];
        const nome = scripts.length ? scripts.map((s) => path.basename(s)).join(',') : cmd.slice(0, 60);
        let falta = false;
        for (const p of cmd.match(CAMINHO) || []) {
          const ok = scripts.includes(p) ? (existe(R + p) && fs.statSync(R + p).isFile()) : (existe(R + p) || existe(p));
          if (!ok) { erros.push(`${ev} ${nome}: aponta para arquivo inexistente: ${p}`); falta = true; }
        }
        if (falta) continue;
        if (!scripts.length || !scripts.every((s) => s.startsWith(PORTA))) { linhas.push(`gancho ${ev} ${nome}: existe (não é da porta; não rodado)`); continue; }
        if (!ENTRADA[ev]) { erros.push(`${ev} ${nome}: evento sem entrada mínima conhecida`); continue; }
        const cmdR = cmd.replace(CAMINHO, naRaiz);
        const ent = { session_id: sid, transcript_path: tp, cwd: tmp, permission_mode: 'default', hook_event_name: ev, ...ENTRADA[ev] };
        // o aviso do porta_versao vai para $HOME/.claude/avisos_versao.log: aqui HOME é a pasta temporária (não suja o log real)
        const env = nome === 'porta_versao.mjs' ? { ...process.env, HOME: tmp } : process.env;
        const r = spawnSync('/bin/bash', ['-c', cmdR], { input: JSON.stringify(ent), cwd: tmp, encoding: 'utf8', timeout: 60000, env });
        rodados++;
        const nega = decisaoNega(r.stdout || '');
        const liberou = r.status === 0 && !nega;
        const resumo = `rc=${r.status}${nega ? ', ' + nega : ''}${r.error ? ', ' + r.error.message : ''}; stderr: ${String(r.stderr || '').trim().slice(0, 200)}`;
        if (nome !== 'porta_versao.mjs') {
          if (liberou) linhas.push(`gancho ${ev} ${nome}: liberou`);
          else erros.push(`${ev} ${nome}: não liberou a entrada mínima (${resumo})`);
          continue;
        }
        const vj = (cmdR.match(/(?:^|\s)VERSAO_JSON=(\S+)/) || [])[1];
        let v;
        try {
          if (!vj) throw new Error('comando sem VERSAO_JSON=');
          // com raiz falsa, o versao.json (que o instalador grava) tem de estar DENTRO dela: nunca cair no do sistema
          if (R && !vj.startsWith(R + '/')) throw new Error('versao.json ausente na raiz: ' + vj);
          v = conferirVersaoJson(vj, R + scripts[0]);
        } catch (e) { erros.push(`${ev} ${nome}: ${e.message}`); continue; }
        if (ev !== 'SessionStart') {
          if (!liberou) { erros.push(`${ev} ${nome}: com a árvore do Superpowers batendo, não liberou (${resumo})`); continue; }
          // contraprova (gancho VIVO, não verde vazio): o mesmo comando com uma cópia do versao.json de árvore errada
          // tem de negar pela árvore do Superpowers
          const vjErrado = path.join(tmp, 'versao_arvore_errada.json');
          const vErrado = JSON.parse(fs.readFileSync(vj, 'utf8'));
          vErrado.superpowers.arvore_sha256 = '0'.repeat(64);
          fs.writeFileSync(vjErrado, JSON.stringify(vErrado));
          const cmdErrado = cmdR.split(vj).join(vjErrado);
          const r2 = spawnSync('/bin/bash', ['-c', cmdErrado], { input: JSON.stringify(ent), cwd: tmp, encoding: 'utf8', timeout: 60000, env });
          const err2 = String(r2.stderr || '').trim();
          if (r2.status === 2 && err2.startsWith('VERSAO: superpowers diverge do fixado ')) {
            linhas.push(`gancho ${ev} ${nome}: versao.json bate; árvore do Superpowers bate, liberou; com a árvore errada, negou`);
          } else erros.push(`${ev} ${nome}: com a árvore do Superpowers errada no versao.json devia negar (rc=${r2.status}; stderr: ${err2.slice(0, 200)})`);
          continue;
        }
        if (claudeAcima(v.claude.exe)) {
          if (liberou) linhas.push(`gancho ${ev} ${nome}: versao.json bate; liberou (Claude fixado acima)`);
          else erros.push(`${ev} ${nome}: com o Claude fixado acima, não liberou (${resumo})`);
          continue;
        }
        const esperado = `AVISO VERSAO: claude em execução não é o fixado ${v.claude.versao} (${v.claude.exe}); a trava das skills segue valendo`;
        if (liberou && String(r.stderr).trim() === esperado) linhas.push(`gancho ${ev} ${nome}: versao.json bate; sem Claude fixado acima, só avisou`);
        else erros.push(`${ev} ${nome}: sem Claude fixado acima devia só avisar (${resumo})`);
      }
    }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (!rodados && !erros.length) erros.push('nenhum gancho da porta (' + PORTA + ') no trava.json');
process.stdout.write(linhas.map((l) => l + '\n').join(''));
if (erros.length) { process.stderr.write(erros.map((l) => l + '\n').join('')); process.exit(1); }
