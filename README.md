# Foco

Extensão de navegador (Chrome/Edge, Manifest V3) para autocontrole: bloqueia
sites e caminhos de URL com limite diário de tempo e janelas de horário
permitido. JavaScript puro, sem build.

## Instalar (modo desenvolvedor)

1. Abra `chrome://extensions` (ou `edge://extensions`).
2. Ative o **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e escolha esta pasta.
4. Depois de editar arquivos, clique no ícone de recarregar no card da extensão.

## Estrutura

```
manifest.json
background.js     service worker (clássico, importScripts de lib/)
lib/              código compartilhado entre SW, páginas e content script
  time.js         data local, "HH:MM"
  match.js        normalização do padrão e teste de URL
  rules.js        modos, validação, descrição, evaluate (status por relógio/cota)
  usage.js        contagem de uso (reset diário, crédito de intervalos)
  store.js        storage com valores padrão
pages/            popup, opções e página de bloqueio
content/          content script de navegação SPA (passo 6)
```

## Modelo de dados (`chrome.storage.local`)

| chave | conteúdo |
|---|---|
| `schemaVersion` | versão do formato, para migrações futuras |
| `rules` | lista de regras (`id`, `dnrId`, `pattern`, `label`, `enabled`, `alwaysBlock`, `dailyLimitMin`, `windows`) |
| `nextDnrId` | próximo inteiro para regra dinâmica do DNR; nunca reaproveitado |
| `usage` | `{ date: "YYYY-MM-DD" (local), seconds: { [ruleId]: n } }` — a data também marca o último reset |
| `tracking` | `{ lastTickAt, activeRuleIds }` — permite retomar a contagem após o SW ser encerrado |
| `status` | cache `{ [ruleId]: { blocked, reason, until, changesAt } }` calculado pelo SW |

## Regras de horário

- Janela `12:00-13:00` libera de 12:00:00 a 12:59:59; às 13:00 bloqueia.
- Janelas não podem cruzar a meia-noite: para 22:00-02:00, cadastre 22:00-23:59 e 00:00-02:00.
- Limite + horários: bloqueia se estiver fora da janela **ou** se a cota acabou.
  Cota esgotada libera no início da primeira janela do dia seguinte.
- O reset diário não depende de alarme à meia-noite: todo refresh compara
  `usage.date` com a data local e zera se mudou.

## Contagem de tempo

Só conta quando a aba que bate com a regra é a aba ativa da janela em foco e
o usuário não está ocioso (`chrome.idle`, 60s). A cada evento (tick de 30s,
troca de aba, mudança de URL, foco, ocioso/ativo, popup aberto) o SW soma o
intervalo desde o último evento às regras que estavam ativas e grava o novo
estado em `tracking`. Intervalos acima de 90s são descartados (suspensão).

## Navegação SPA e Shorts

O DNR só vê requisições de rede; trocas de URL por `pushState` (YouTube) não
passam por ele. `content/spa-guard.js` cobre isso: intercepta cliques em links
bloqueados, escuta `yt-navigate-finish`, `popstate` e `navigatesuccess`, e faz
polling de `location.href` a cada 1s. O SW também redireciona quando
`tabs.onUpdated` informa uma URL nova.

Com uma regra `youtube.com/shorts` **bloqueada**, a prateleira e os links de
Shorts somem da home, busca e barra lateral (CSS com `:has()`). Os seletores
ficam em `SHORTS_SELECTORS`; o YouTube muda o HTML com frequência, então pode
ser preciso atualizá-los.

## Depuração (console do service worker)

- `await debugUsage()`: uso de hoje por regra e se está contando agora.

- `await debugDnr()`: regras dinâmicas ativas.
- `await debugAlarms()`: alarmes `tick` (30s) e `boundary` (próxima transição de horário).
