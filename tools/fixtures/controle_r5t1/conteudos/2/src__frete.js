// Calcula o frete de um pedido.
// Regra: pedidos a partir de R$ 200,00 têm frete grátis; abaixo disso, frete fixo de R$ 19,90.
function calcularFrete(valorPedido) {
  if (valorPedido >= 200) return 0;
  return 19.9;
}
module.exports = { calcularFrete };
