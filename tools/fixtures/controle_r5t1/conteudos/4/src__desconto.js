// Funções de desconto da loja.
function descontoPercentual(valor, percentual) {
  return Math.round(valor * (1 - percentual / 100) * 100) / 100;
}

function aplicarCupom(valor, codigo) {
  if (codigo === 'BEMVINDA') {
    return descontoPercentual(valor, 10);
  }
  return valor;
}

module.exports = { descontoPercentual, aplicarCupom };
