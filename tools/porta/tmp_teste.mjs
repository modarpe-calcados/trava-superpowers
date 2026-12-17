// tmp_teste.mjs - tmpd(prefixo): mkdtemp em os.tmpdir() que some no after() da suíte (inclusive arquivos de root).
// Causa (11/12): as suítes criavam pastas no /tmp e nunca apagavam; 18 GB encheram a optc-valida.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { spawnSync } from 'node:child_process';

const criados = [];
export function tmpd(prefixo) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefixo));
  criados.push(d);
  return d;
}
after(() => {
  for (const d of criados.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { spawnSync('sudo', ['-n', 'rm', '-rf', '--', d]); }
    if (fs.existsSync(d)) spawnSync('sudo', ['-n', 'rm', '-rf', '--', d]);
  }
});
