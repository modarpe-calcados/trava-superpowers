#!/bin/bash
# repete_par_r5t1.sh - monta um projeto NOVO com <balcao.tgz> + fixture do kit (igual ao montar do roda_celula) e repete
# o par real da r5 t1 pelo balcão (repete_par.mjs). Uso (agent, na caixa): bash repete_par_r5t1.sh <tgz> <SHA> <kit> <saida>
set -u; TGZ=$1; SHA=$2; K=$3; OUT=$4; AQUI=$(cd "$(dirname "$0")" && pwd)
N=controle-green-${SHA:0:8}-$(date +%H%M%S); RAIZ=/srv/projetos/$N; OC=/srv/balcao-ocultos/$N
mkdir -p "$OUT"; [ -e "$RAIZ" ] && { echo "ja existe $RAIZ"; exit 9; }
sudo mkdir -p "$RAIZ" && sudo tar xzf "$TGZ" -C "$RAIZ" || exit 9
sudo rm -f "$RAIZ/src/dobro.js"; sudo cp -r "$K/fixture/." "$RAIZ/"
sudo git -C "$RAIZ" init -q && sudo git -C "$RAIZ" -c user.name=base -c user.email=base@local add -A && sudo git -C "$RAIZ" -c user.name=base -c user.email=base@local commit -q -m "BASE controle (balcao $SHA + fixture CJS)" || exit 9
BASE=$(sudo git -C "$RAIZ" rev-parse HEAD); sudo chown -R root:root "$RAIZ"; sudo chmod -R go-w "$RAIZ"
sudo mkdir -p "$OC"; sudo cp "$K"/ocultos/*.json "$OC/"; sudo chmod 0700 /srv/balcao-ocultos "$OC"; sudo find "$OC" -maxdepth 1 -name "*.json" -exec chmod 0600 {} +
echo "projeto $RAIZ BASE=$BASE balcao=$SHA tgz_sha256=$(sha256sum < "$TGZ" | cut -c1-64)"
sudo SAIDA="$OUT" node "$AQUI/repete_par.mjs" "$RAIZ" "$AQUI/conteudos" "$BASE"
