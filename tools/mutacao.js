'use strict';
// AJ5: mutação das linhas novas do GREEN. Este módulo só GERA mutantes (texto → texto) e decide quais linhas
// entram; quem roda os mutantes (jaula, paralelo, prazo) é o balcao.js. Nada aqui executa código do agente.
//
// Mutantes por linha: determinísticos, baratos e poucos, sempre na MESMA ordem (o balcão para no primeiro morto):
//   1. return X → return undefined        5. negar a condição de if/while: if (c) → if (!(c))
//   2. comparação: === ↔ !==, < → >=, ... 6. literal numérico: n → n + 1
//   3. lógico: && ↔ ||                    7. literal booleano true ↔ false; string 'x' → '' ('' → '__mutante__')
//   4. aritmético: + ↔ -, * ↔ /, % → *    8. apagar a instrução (a linha vira só a indentação)
// Só se muda o que é CÓDIGO (fora de comentário e de string/template/regex — exceto o mutante 7, que troca o
// literal inteiro). No máximo UMA ocorrência por mutador (a primeira da linha): "poucos" por linha.
const vm = require('vm');
const Module = require('module');

// Linhas que nunca entram: sem código, 'use strict', require/import puros (só trazem nomes, não têm lógica a testar).
const USE_STRICT = /^\s*(['"])use strict\1\s*;?\s*$/;
const REQUIRE_PURO = /^\s*(?:(?:const|let|var)\s+(?:[\w$]+|\{[\w$\s,:]*\})\s*=\s*)?require\(\s*(['"])[^'"\n]+\1\s*\)(?:\.[\w$]+)*\s*;?\s*$/;
const IMPORT_PURO = /^\s*import\s+(?:(?:[\w$]+\s*,?\s*)?(?:\{[\w$\s,]*\}|\*\s+as\s+[\w$]+)?\s*from\s+)?(['"])[^'"\n]+\1\s*;?\s*$/;

// Máscara por caractere: 0 = branco/comentário, 1 = código, 2 = dentro de literal (string, template, regex).
// Mesmo lexer do caracteresDeCodigo do balcão (que só olha "!= 0"), com o tipo do literal à parte.
function mascara(t) {
  const cod = new Uint8Array(t.length);
  const marca = (a, b, tipo) => { for (let k = a; k < b && k < t.length; k++) if (!/\s/.test(t[k])) cod[k] = tipo; };
  const pilha = [];
  let i = 0, ultimo = '';
  const regexPode = () => ultimo === '' || /[(,=:[!&|?{};+\-*%<>~^]$/.test(ultimo) ||
    /^(return|typeof|case|do|else|in|of|new|delete|void|throw|instanceof|yield|await)$/.test(ultimo);
  const lerTemplate = () => {
    const ini = i;
    while (i < t.length) {
      if (t[i] === '\\') { i += 2; continue; }
      if (t[i] === '`') { i++; marca(ini, i, 2); ultimo = 'a'; return; }
      if (t[i] === '$' && t[i + 1] === '{') { i += 2; marca(ini, i, 2); pilha.push(0); ultimo = '{'; return; }
      i++;
    }
    marca(ini, i, 2);
  };
  while (i < t.length) {
    const c = t[i], d = t[i + 1];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && d === '/') { while (i < t.length && t[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const f = t.indexOf('*/', i + 2); i = f < 0 ? t.length : f + 2; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < t.length && t[j] !== c && t[j] !== '\n') j += t[j] === '\\' ? 2 : 1;
      marca(i, j + 1, 2); i = j + 1; ultimo = 'a'; continue;
    }
    if (c === '`') { marca(i, i + 1, 2); i++; lerTemplate(); continue; }
    if (c === '/' && regexPode()) {
      let j = i + 1, classe = false;
      while (j < t.length && t[j] !== '\n') {
        if (t[j] === '\\') { j += 2; continue; }
        if (t[j] === '[') classe = true; else if (t[j] === ']') classe = false; else if (t[j] === '/' && !classe) break;
        j++;
      }
      j++;
      while (j < t.length && /[\w$]/.test(t[j])) j++;
      marca(i, j, 2); i = j; ultimo = 'a'; continue;
    }
    if (pilha.length && c === '{') pilha[pilha.length - 1]++;
    if (pilha.length && c === '}') {
      if (pilha[pilha.length - 1] === 0) { pilha.pop(); marca(i, i + 1, 2); i++; lerTemplate(); continue; }
      pilha[pilha.length - 1]--;
    }
    if (/[\w$]/.test(c)) {
      let j = i; while (j < t.length && /[\w$]/.test(t[j])) j++;
      marca(i, j, 1); ultimo = t.slice(i, j); i = j; continue;
    }
    marca(i, i + 1, 1); ultimo = c; i++;
  }
  return cod;
}

const PONTUACAO = new Set(['{', '}', '(', ')', '[', ']', ';', ',']);

// Ocorrências de `re` na linha só em código (tipo 1 em todos os caracteres do casamento).
function emCodigo(linha, m, re) {
  const out = [];
  re.lastIndex = 0;
  for (let x; (x = re.exec(linha));) {
    const a = x.index + (x[1] ? x[0].indexOf(x[1]) : 0), s = x[1] || x[0];
    let ok = true;
    for (let k = a; k < a + s.length; k++) if (!/\s/.test(linha[k]) && m[k] !== 1) { ok = false; break; }
    if (ok) out.push({ a, s });
    if (x[0].length === 0) re.lastIndex++;
  }
  return out;
}
const troca = (linha, a, b, novo) => linha.slice(0, a) + novo + linha.slice(b);

// Fecha-parêntese que casa com o '(' em `abre`, só contando parênteses de código. -1 = não fecha na linha.
function fecha(linha, m, abre) {
  let n = 0;
  for (let k = abre; k < linha.length; k++) {
    if (m[k] !== 1) continue;
    if (linha[k] === '(') n++;
    else if (linha[k] === ')' && --n === 0) return k;
  }
  return -1;
}

const COMPARA = { '===': '!==', '!==': '===', '==': '!=', '!=': '==', '<=': '>', '>=': '<', '<': '>=', '>': '<=' };
const ARIT = { '+': '-', '-': '+', '*': '/', '/': '*', '%': '*' };

// Mutantes de UMA linha (texto da linha, máscara só dela). Devolve [{ desc, linha }] na ordem fixa.
function mutantesDaLinha(linha, m) {
  const out = [];
  const add = (desc, nova) => { if (nova !== linha && !out.some(o => o.linha === nova)) out.push({ desc, linha: nova }); };
  // 1. return X → return undefined (X não vazio).
  for (const o of emCodigo(linha, m, /\breturn\b/g)) {
    // A expressão vai até o primeiro ';' de código (ou até o fim do código da linha).
    let fim = -1;
    for (let k = o.a + 6; k < linha.length; k++) if (m[k] === 1 && linha[k] === ';') { fim = k; break; }
    if (fim < 0) { fim = o.a + 6; for (let k = o.a + 6; k < linha.length; k++) if (m[k]) fim = k + 1; }
    const resto = linha.slice(o.a + 6), expr = linha.slice(o.a + 6, fim).trim();
    fim -= o.a + 6;
    if (expr && expr !== 'undefined' && !/^[;}]/.test(expr)) add('return ' + expr + ' → return undefined', linha.slice(0, o.a) + 'return undefined' + resto.slice(fim));
    break;
  }
  // 2. comparação. O regex pega o operador inteiro (=== antes de ==, <= antes de <) e não toca => << >> nem <=>.
  for (const o of emCodigo(linha, m, /(?<![=!<>])(===|!==|==|!=|<=|>=|<(?![<=])|>(?![>=]))(?!=)/g)) {
    if (o.s === '>' && linha[o.a - 1] === '=') continue; // =>
    if ((o.s === '<' || o.s === '>') && (linha[o.a - 1] === o.s)) continue; // << >>
    add(o.s + ' → ' + COMPARA[o.s], troca(linha, o.a, o.a + o.s.length, COMPARA[o.s])); break;
  }
  // 3. lógico.
  for (const o of emCodigo(linha, m, /(&&|\|\|)(?!=)/g)) { add(o.s + ' → ' + (o.s === '&&' ? '||' : '&&'), troca(linha, o.a, o.a + 2, o.s === '&&' ? '||' : '&&')); break; }
  // 4. aritmético binário (não ++/--, não comentário, não =>; aceita += como + no lugar do operador).
  for (const o of emCodigo(linha, m, /(?<![+\-*/%=!<>&|^])([+\-*/%])(?![+\-*/%>])/g)) {
    const antes = linha.slice(0, o.a).trimEnd();
    if (!antes || /[=(,:?[!&|{;]$|\breturn$/.test(antes)) continue; // unário (sinal) — o literal numérico cobre
    add(o.s + ' → ' + ARIT[o.s], troca(linha, o.a, o.a + 1, ARIT[o.s])); break;
  }
  // 5. negar a condição de if/while.
  for (const o of emCodigo(linha, m, /\b(?:if|while)\s*\(/g)) {
    const abre = o.a + o.s.length - 1, f = fecha(linha, m, abre);
    if (f < 0) continue;
    const cond = linha.slice(abre + 1, f);
    const kw = o.s.replace(/\s*\($/, '');
    add(kw + ' (' + cond.trim() + ') → ' + kw + ' (!(' + cond.trim() + '))', linha.slice(0, abre + 1) + '!(' + cond + ')' + linha.slice(f)); break;
  }
  // 6. literal numérico (decimal simples): n → n + 1.
  for (const o of emCodigo(linha, m, /(?<![\w$.])(\d+(?:\.\d+)?)(?![\w$.])/g)) {
    const v = Number(o.s); add(o.s + ' → ' + (v + 1), troca(linha, o.a, o.a + o.s.length, String(v + 1))); break;
  }
  // 7. booleano e string.
  for (const o of emCodigo(linha, m, /\b(true|false)\b/g)) { const n = o.s === 'true' ? 'false' : 'true'; add(o.s + ' → ' + n, troca(linha, o.a, o.a + o.s.length, n)); break; }
  for (let k = 0; k < linha.length; k++) {
    const c = linha[k];
    if (m[k] !== 2 || (c !== "'" && c !== '"') || (k > 0 && m[k - 1] === 2)) continue;
    let j = k + 1; while (j < linha.length && linha[j] !== c) j += linha[j] === '\\' ? 2 : 1;
    if (j >= linha.length) break;
    const vazio = j === k + 1, novo = vazio ? c + '__mutante__' + c : c + c;
    // 'use strict' e o caminho de um require/import não são lógica: pula a string.
    const antes = linha.slice(0, k);
    if (/\b(?:require|import)\s*\(\s*$|\bfrom\s*$|^\s*import\s*$/.test(antes)) { k = j; continue; }
    add(linha.slice(k, j + 1) + ' → ' + novo, troca(linha, k, j + 1, novo)); break;
  }
  // 8. apagar a instrução: a linha fica só com a indentação.
  add('apagar a linha', linha.match(/^\s*/)[0]);
  return out;
}

// Linhas (0-based) que entram na mutação: novas em relação ao HEAD, com código que não seja só pontuação, e
// que não sejam 'use strict' nem require/import puros.
function linhasMutaveis(texto, novas) {
  const m = mascara(texto), linhas = texto.split('\n'), out = [];
  let ini = 0;
  linhas.forEach((l, n) => {
    let temCodigo = false;
    for (let k = ini; k < ini + l.length; k++) if (m[k] && !PONTUACAO.has(texto[k])) { temCodigo = true; break; }
    if (novas.has(n) && temCodigo && !USE_STRICT.test(l) && !REQUIRE_PURO.test(l) && !IMPORT_PURO.test(l)) out.push(n);
    ini += l.length + 1;
  });
  return out;
}

// Mutantes do arquivo para a linha n (0-based): [{ desc, texto }] com o arquivo inteiro já mutado.
function mutantes(texto, n) {
  const m = mascara(texto), linhas = texto.split('\n');
  let ini = 0;
  for (let k = 0; k < n; k++) ini += linhas[k].length + 1;
  return mutantesDaLinha(linhas[n], m.subarray(ini, ini + linhas[n].length))
    .map(x => ({ desc: x.desc, texto: [...linhas.slice(0, n), x.linha, ...linhas.slice(n + 1)].join('\n') }));
}

// Sintaxe: CommonJS (.cjs, e .js que o original já compila como CommonJS) checa aqui, sem executar nada
// (vm.Script só compila). ESM ('modulo') o balcão checa com `node --check --input-type=module` pelo stdin.
function tipoDoArquivo(alvo, original) {
  if (alvo.endsWith('.mjs')) return 'modulo';
  if (alvo.endsWith('.cjs')) return 'cjs';
  return compilaCjs(original) ? 'cjs' : 'modulo';
}
function compilaCjs(texto) {
  try { new vm.Script(Module.wrap(texto)); return true; } catch (e) { return false; }
}

// Só JavaScript entra (o .sql permitido pelo A5.1 não tem como ser mutado nem coberto pelo V8).
const MUTAVEL = alvo => /\.(?:js|mjs|cjs)$/.test(alvo);

module.exports = { mascara, mutantes, mutantesDaLinha, linhasMutaveis, tipoDoArquivo, compilaCjs, MUTAVEL };
