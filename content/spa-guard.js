// content/spa-guard.js — roda em toda página http(s), em document_start.
// Carregado depois de lib/match.js (mesmo "isolated world"), então FocoMatch
// está disponível.
//
// POR QUE ISTO EXISTE (DETECÇÃO DE SPA)
// O DNR só enxerga requisições de rede. Em SPAs como o YouTube, clicar num
// Short troca a URL com history.pushState e busca só JSON: não há requisição
// main_frame, então o DNR nunca dispara. Este script observa mudanças de URL
// dentro da página e redireciona quando a nova URL está bloqueada.
//
// Camadas, da mais rápida para a mais lenta:
//   1. clique em link: intercepta antes da navegação (o vídeo nem começa);
//   2. eventos: yt-navigate-finish (YouTube), popstate (voltar/avançar),
//      navigatesuccess (Navigation API, quando existir);
//   3. polling leve de location.href a cada 1s (pega qualquer outro caso).
//   Além disso, o SW também reage a tabs.onUpdated com changeInfo.url e
//   redireciona a aba (passo 5): é a rede de segurança se este script falhar.
//
// Por que não "embrulhar" history.pushState? Content scripts rodam num mundo
// JS isolado: trocar history.pushState aqui não afeta as chamadas feitas
// pelo JavaScript da página. Os eventos de DOM, porém, chegam aos dois mundos.
(function () {
  'use strict';

  let blockedRules = []; // regras com status.blocked = true
  let lastHref = location.href;
  let redirecting = false;
  let pollTimer = null;

  // ---------- Bloqueio ----------

  function blockedRuleFor(url) {
    return blockedRules.find((r) => FocoMatch.matchesUrl(r.pattern, url));
  }

  function redirectIfBlocked(url = location.href) {
    if (redirecting) return true;
    const rule = blockedRuleFor(url);
    if (!rule) return false;
    redirecting = true;
    const target = chrome.runtime.getURL('pages/blocked.html') +
      `?rule=${encodeURIComponent(rule.id)}&from=${encodeURIComponent(url)}`;
    // replace: o "voltar" não cai de novo na página bloqueada.
    location.replace(target);
    return true;
  }

  function onUrlMaybeChanged() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    redirectIfBlocked();
  }

  // Captura o clique antes do roteador da SPA (fase de captura, no window).
  function onClick(ev) {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const a = ev.target instanceof Element ? ev.target.closest('a[href]') : null;
    if (!a) return;
    if (blockedRuleFor(a.href)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      redirectIfBlocked(a.href);
    }
  }

  // ---------- Esconder Shorts ----------
  // Ativo quando há uma regra BLOQUEADA cujo padrão é youtube.com/shorts (ou um
  // caminho dentro dele). Se a regra ainda tem cota, os Shorts aparecem.
  //
  // CSS em vez de MutationObserver: o YouTube recria a lista de vídeos a cada
  // rolagem e navegação. Uma folha de estilo com :has() vale para elementos que
  // surgirem depois, sem custo de observar o DOM. Basta ligar/desligar uma
  // classe no <html>.
  //
  // ATENÇÃO: estes seletores dependem do HTML do YouTube, que muda sem aviso.
  // Se algo voltar a aparecer, inspecione o elemento e acrescente aqui.
  const SHORTS_SELECTORS = [
    // prateleira de Shorts na home / inscrições
    'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])',
    'ytd-rich-shelf-renderer[is-shorts]',
    // prateleira de Shorts na busca e na página do vídeo
    'ytd-reel-shelf-renderer',
    'grid-shelf-view-model:has(a[href^="/shorts/"])',
    // vídeos individuais que são Shorts em listas
    'ytd-rich-item-renderer:has(a[href^="/shorts/"])',
    'ytd-video-renderer:has(a[href^="/shorts/"])',
    'ytd-grid-video-renderer:has(a[href^="/shorts/"])',
    'ytd-compact-video-renderer:has(a[href^="/shorts/"])',
    'ytm-shorts-lockup-view-model',
    // item "Shorts" na barra lateral (expandida e mini) e aba no canal
    'ytd-guide-entry-renderer:has(a[title="Shorts"])',
    'ytd-mini-guide-entry-renderer:has(a[title="Shorts"])',
    'ytd-mini-guide-entry-renderer[aria-label="Shorts"]',
    'yt-tab-shape[tab-title="Shorts"]',
    // m.youtube.com
    'ytm-reel-shelf-renderer',
    'ytm-pivot-bar-item-renderer:has(.pivot-shorts)',
  ];
  const HIDE_CLASS = 'foco-hide-shorts';
  const isYouTube = /(^|\.)youtube\.com$/.test(location.hostname);

  function injectShortsStyle() {
    if (!isYouTube || document.getElementById('foco-shorts-style')) return;
    const style = document.createElement('style');
    style.id = 'foco-shorts-style';
    // Uma regra por seletor: numa lista "a, b, c { }", um único seletor inválido
    // invalida a regra inteira e nada seria escondido.
    style.textContent = SHORTS_SELECTORS
      .map((s) => `html.${HIDE_CLASS} ${s} { display: none !important; }`)
      .join('\n');
    // Em document_start o <head> pode não existir ainda; <html> sempre existe.
    (document.head || document.documentElement).append(style);
  }

  function updateShortsHiding() {
    if (!isYouTube) return;
    const hide = blockedRules.some((r) => {
      const { host, path } = FocoMatch.splitPattern(r.pattern);
      return host === 'youtube.com' && (path === '/shorts' || path.startsWith('/shorts/'));
    });
    if (hide) injectShortsStyle();
    document.documentElement.classList.toggle(HIDE_CLASS, hide);
  }

  // ---------- Estado vindo do storage ----------

  async function loadState() {
    const { rules = [], status = {} } = await chrome.storage.local.get(['rules', 'status']);
    blockedRules = rules.filter((r) => status[r.id]?.blocked);
    updateShortsHiding();
    redirectIfBlocked();
  }

  // Quando a extensão é recarregada/atualizada, este script continua vivo na
  // página, mas chrome.runtime perde a conexão ("Extension context
  // invalidated"). Paramos tudo para não lançar erro a cada segundo.
  function contextAlive() {
    if (chrome.runtime?.id) return true;
    clearInterval(pollTimer);
    window.removeEventListener('click', onClick, true);
    return false;
  }

  // ---------- Inicialização ----------

  window.addEventListener('click', onClick, true);
  document.addEventListener('yt-navigate-finish', onUrlMaybeChanged);
  window.addEventListener('popstate', onUrlMaybeChanged);
  if (window.navigation) window.navigation.addEventListener('navigatesuccess', onUrlMaybeChanged);
  pollTimer = setInterval(() => { if (contextAlive()) onUrlMaybeChanged(); }, 1000);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.status || changes.rules) && contextAlive()) loadState();
  });

  loadState();
})();
