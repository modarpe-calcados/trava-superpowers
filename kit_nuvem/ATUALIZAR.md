# Como atualizar o kit da nuvem (rito E10)

O setup script do ambiente "Código (trava)" baixa o kit do repositório **público** `modarpe-calcados/trava-superpowers`
(tar.gz do codeload do GitHub, sem credencial) num commit fixo e instala **só** se o **conteúdo** bate com a
impressão escrita nele. Um agente que empurre um ramo não muda o que a próxima sessão instala. Trocar o kit = trocar
o ambiente, e quem decide é o Ewerton. Numa atualização mudam só estas duas linhas no topo de `bootstrap_ambiente.sh`:

```
KIT_COMMIT=<40 hex: commit do repositório público com o candidato>
KIT_SHA256=<64 hex: impressão de kit_nuvem/ + tools/ do candidato>
```

O commit diz **de onde** baixar; a impressão diz **o que** pode rodar. O tar.gz do codeload pode mudar de bytes
(versão do git, compressão), então ele não é conferido: confere-se a impressão do que foi extraído.

## A impressão

Para cada arquivo de `kit_nuvem/` e `tools/`, em ordem de caminho (`LC_ALL=C sort`), uma linha:

```
<modo> <sha256 do conteúdo> <caminho>
```

- `<modo>` é `100755` se o dono pode executar e `100644` se não pode (os 2 modos que o git guarda).
- Symlink: `120000 <sha256 do texto do alvo> <caminho>`.
- `<caminho>` é relativo à raiz do repositório, por exemplo `kit_nuvem/instalar_nuvem.sh`.
- Pastas não entram. Qualquer outro tipo de entrada, ou caminho com quebra de linha, BLOQUEIA.

`KIT_SHA256` é o sha256 dessa lista. Mudar 1 byte, só o modo (`chmod +x`), o alvo de um symlink, ou pôr/tirar um
arquivo muda a impressão. Commits que não mexem em `kit_nuvem/` nem em `tools/` não mudam nada.

Comando, rodado na raiz de um clone do repositório público com o candidato em HEAD (o teste `atualizar_md` de
`kit_nuvem/testes/t2_fixacao.sh` confere que ele dá o mesmo valor que o bootstrap aceita):

<!-- comando-impressao -->
```sh
d="$(mktemp -d)"; git archive --format=tar HEAD kit_nuvem tools | tar -xf - -C "$d"
(cd "$d" && find kit_nuvem tools \( -type f -o -type l \) -print0 | LC_ALL=C sort -z | while IFS= read -r -d '' f; do
  if [ -L "$f" ]; then printf '120000 %s %s\n' "$(readlink -n "$f" | sha256sum | cut -c1-64)" "$f"
  else printf '%s %s %s\n' "$(( 0$(stat -c %a "$f") & 0100 ? 100755 : 100644 ))" "$(sha256sum < "$f" | cut -c1-64)" "$f"; fi
done | sha256sum | cut -c1-64); rm -rf "$d"
```

Para ver a lista em vez do sha256 final, tire o último `| sha256sum | cut -c1-64`.

## Passos

1. **Publicar.** Copie `kit_nuvem/` e `tools/` de `ponte-code-chatgpt` (o candidato) para a **raiz** do repositório
   público `modarpe-calcados/trava-superpowers`, sem mais nada que rode, e empurre. `KIT_COMMIT` é
   `git rev-parse HEAD` desse commit público (40 hex).
2. **Impressão**: rode o comando acima num clone do repositório público com esse commit em HEAD. Qualquer máquina
   com git serve, porque a versão do git não muda o valor.
3. **Provas, numa sessão sobre o candidato:**
   - `bash tools/sabotar.sh` inteiro: todas as sabotagens têm de morder;
   - `bash kit_nuvem/sabotar/t12.sh` e as outras sabotagens de `kit_nuvem/sabotar/` (inclusive
     `t14_projeto_novo.sh`, a do projeto novo);
   - `bateria_versao.sh` (está hoje em `evidencias/SP-SBX-OPTION-C-COMPLETE/kit_pc/`, no ramo
     `superpowers/recuperacao-probatoria`).
4. **Relatório.** Cole a saída inteira dos 3 itens acima, o SHA de referência e a impressão num relatório de
   `relatorios/`. Qualquer `NAO_MORDEU`, `FALHOU` ou `BASE_VERMELHA` encerra o rito: o candidato não sobe.
5. **Ewerton cola as linhas `KIT_COMMIT=` e `KIT_SHA256=`** no setup script do ambiente. A próxima sessão instala
   o candidato.

## O que o bootstrap faz com a linha

- Primeiro grava o bloqueio. Depois disso, todo erro grava o motivo e sai com rc=0: a sessão abre só com
  Read/Grep/Glob e o motivo aparece em `TRAVA AUSENTE: …`. Só uma falha antes do bloqueio sai com rc≠0.
- `KIT_SHA256` precisa ter 64 hex, `KIT_COMMIT` 40 hex e `KIT_REPO` a forma `dono/nome`, conferidos antes de
  qualquer acesso à rede. Fora disso BLOQUEIA (`kit: KIT_… inválido`).
- Baixa `https://codeload.github.com/$KIT_REPO/tar.gz/$KIT_COMMIT` com `curl -f` e tempo-limite, em até 3
  tentativas. Se não conseguir, BLOQUEIA (`kit: download falhou após 3 tentativas`).
- Do tar.gz extrai só `<prefixo>/kit_nuvem` e `<prefixo>/tools`, sem o prefixo, para uma pasta nova
  (`/var/lib/balcao/kit`). Tar ilegível ou sem essas pastas BLOQUEIA. Calcula a impressão dessa pasta e só roda o
  que está nela, passando `KIT_SHA=$KIT_COMMIT` ao instalar.
- Se a impressão não bater, BLOQUEIA (`kit: conteúdo diferente do fixado (obtido <impressão>)`).
- Só em teste (`TRAVA_TESTE=1`): `KIT_BASE_TESTE` troca a base do download (ex.: `file://…`); sem `TRAVA_TESTE=1`
  ela BLOQUEIA. `KIT_FORNECEDOR=clone` (uso local) usa o HEAD de um clone de `ponte-code-chatgpt` em vez do download.

## Riscos

- GitHub fora do ar, ou o commit público apagado (force-push), deixam a sessão em BLOQUEIO até o rito ser
  refeito. A falha é fechada: nunca deixa a sessão sem trava.
- O repositório público é a fonte: quem pode empurrar nele pode mudar o que é baixado, mas não o que roda, porque
  sem a impressão colada pelo Ewerton o conteúdo novo BLOQUEIA.
- A lista de modelos comprimidos (`PXPIPE_MODELS`) só vale quando o Pxpipe inicia: se já havia um Pxpipe aberto na
  máquina, reinicie-o depois da atualização, senão ele segue com a lista antiga.

## Projeto novo e lista livre

- Repositório anexado sem config em `kit_nuvem/projetos/` ganha config gerada do próprio repositório
  (`kit_nuvem/gerar_config.mjs`) e a trava. A config vai para `/etc/balcao/projetos/<nome>.json`, o
  `bootstrap.log` e o aviso de início (CLAUDE.md gerenciado) da sessão.
- Exceção: `kit_nuvem/projetos_livres.txt` (dono/nome, um por linha). Esses nunca ganham a trava. Mudar essa
  lista muda o kit: é um candidato novo e passa por este rito inteiro.
- Para um projeto que precisa de config diferente da gerada, cadastre `kit_nuvem/projetos/<nome>.json`. Config do
  kit sempre vence a gerada.
