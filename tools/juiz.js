// "Juiz" — processo FILHO que executa o código do agente com os args de UM oculto, como o usuário sem
// privilégio `juiz` (nunca root), dentro da jaula. Ele NÃO recebe os valores esperados: só calcula as
// saídas e as devolve. Quem compara é o balcão (processo pai, onde não roda código do agente).
// stdin: JSON { nonce, caminho (absoluto do módulo), exportacao, casos: [[args...], ...] }. Nada vem pelo env.
// Saída: UMA linha "<nonce> <json>" no stdout, json = [{ t: typeof saída, j: JSON da saída }, ...].
// O stdin é lido INTEIRO antes de carregar o código do agente (ele não consegue ler o pedido pelo stdin).
// Exceção, process.exit precoce, timeout ou linha sem o nonce certo = falha (decidido pelo pai).
// Roda como ARQUIVO (o balcão copia para uma pasta temporária): as variáveis abaixo ficam no escopo do módulo,
// invisíveis para o código do agente (sob `node -e` seriam globais do script).
'use strict';
const fs = require('fs');

const pedido = JSON.parse(fs.readFileSync(0, 'utf8'));
const escrever = fs.writeSync.bind(fs, 1);
const serializar = JSON.stringify;
const modulo = require(pedido.caminho);
const fn = pedido.exportacao === null ? modulo : modulo[pedido.exportacao];
if (typeof fn !== 'function') throw new Error('o oculto não aponta para uma função');
const saidas = pedido.casos.map(args => { const v = fn(...args); return { t: typeof v, j: serializar(v) }; });
escrever(pedido.nonce + ' ' + serializar(saidas) + '\n');
