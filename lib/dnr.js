// lib/dnr.js — traduz o status das regras em regras dinâmicas do
// declarativeNetRequest e redireciona abas já abertas.
// Script clássico: expõe globalThis.FocoDnr. Só usado pelo service worker.
//
// IDS DAS REGRAS DINÂMICAS
// - Cada regra nossa tem um `dnrId` inteiro fixo (ver options.js). A regra
//   dinâmica correspondente usa exatamente esse ID, então dá para saber qual
//   regra do usuário gerou qual regra do DNR sem tabela extra.
// - Regras dinâmicas sobrevivem a reinícios do navegador e do SW. Por isso o
//   storage é a fonte da verdade e o DNR é só um reflexo: a cada sync,
//   comparamos o que DEVERIA existir com getDynamicRules() e corrigimos.
//
// POR QUE regexFilter E NÃO urlFilter/requestDomains
// - "||youtube.com/shorts" em urlFilter também casaria /shortsfoo. Com regex
//   exigimos limite de segmento depois do caminho, igual a FocoMatch.matchesUrl,
//   e o content script (passo 6) concorda com o DNR sobre o que está bloqueado.
// - O Chrome permite até 1000 regras regex dinâmicas; folgado para este uso.
(function (g) {
  const BLOCKED_PAGE = '/pages/blocked.html';

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // "youtube.com/shorts" -> ^https?://([^/?#]*\.)?youtube\.com(:[0-9]+)?/shorts([/?#]|$)
  // O DNR compara sem diferenciar maiúsculas (isUrlFilterCaseSensitive = false
  // por padrão), e o padrão já está em minúsculas.
  function regexFor(pattern) {
    const { host, path } = FocoMatch.splitPattern(pattern);
    return `^https?://([^/?#]*\\.)?${escapeRe(host)}(:[0-9]+)?${escapeRe(path)}([/?#]|$)`;
  }

  function blockedPath(ruleId) {
    return `${BLOCKED_PAGE}?rule=${encodeURIComponent(ruleId)}`;
  }

  function toDnrRule(rule) {
    return {
      id: rule.dnrId,
      priority: 1,
      action: { type: 'redirect', redirect: { extensionPath: blockedPath(rule.id) } },
      // Só navegação de página inteira. Bloquear sub_frame redirecionaria
      // vídeos/posts embutidos em outros sites para a página de bloqueio.
      condition: { regexFilter: regexFor(rule.pattern), resourceTypes: ['main_frame'] },
    };
  }

  // Faz o DNR refletir exatamente as regras bloqueadas.
  // Retorna true se algo mudou.
  async function sync(rules, status) {
    const desired = rules.filter((r) => status[r.id]?.blocked).map(toDnrRule);
    const existing = await chrome.declarativeNetRequest.getDynamicRules();

    // Evita reescrever a cada tick quando nada mudou.
    const key = (list) => JSON.stringify(
      list.map((r) => [r.id, r.action.redirect?.extensionPath, r.condition.regexFilter]).sort((a, b) => a[0] - b[0]),
    );
    if (key(desired) === key(existing)) return false;

    // Uma única chamada é atômica: remove tudo o que existe e adiciona o
    // desejado. Remover e adicionar o mesmo ID na mesma chamada é permitido
    // (remoções são aplicadas antes), o que cobre regras editadas.
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: existing.map((r) => r.id),
      addRules: desired,
    });
    return true;
  }

  // O DNR só age em requisições NOVAS. Uma aba já aberta no site continua lá
  // até recarregar; por isso redirecionamos manualmente as que batem.
  async function redirectOpenTabs(rules, status) {
    const blocked = rules.filter((r) => status[r.id]?.blocked);
    if (!blocked.length) return 0;

    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    let count = 0;
    for (const tab of tabs) {
      const rule = blocked.find((r) => FocoMatch.matchesUrl(r.pattern, tab.url));
      if (!rule) continue;
      const url = chrome.runtime.getURL(blockedPath(rule.id)) + '&from=' + encodeURIComponent(tab.url);
      try {
        await chrome.tabs.update(tab.id, { url });
        count++;
      } catch (e) {
        // A aba pode ter sido fechada entre o query e o update.
        console.warn('[foco] não consegui redirecionar a aba', tab.id, e);
      }
    }
    return count;
  }

  g.FocoDnr = { regexFor, toDnrRule, sync, redirectOpenTabs };
})(globalThis);
