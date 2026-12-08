// lib/usage.js — contagem de tempo de uso. Funções puras (sem chrome.*).
// Script clássico: expõe globalThis.FocoUsage. Depende de FocoTime e FocoMatch.
//
// COMO A CONTAGEM FUNCIONA
// O SW não fica rodando: ele acorda em eventos (tick de 30s, troca de aba,
// mudança de URL, foco de janela, ocioso/ativo, popup aberto). A cada evento:
//   1. credit(): o intervalo desde tracking.lastTickAt é somado às regras que
//      estavam ativas DURANTE esse intervalo (tracking.activeRuleIds, gravado no
//      evento anterior);
//   2. o SW olha o estado ATUAL (ocioso? janela em foco? URL da aba ativa?) e
//      grava o novo activeRuleIds + lastTickAt = agora.
// Ou seja, cada intervalo é atribuído ao estado que valia no início dele. Como
// todo evento que muda o estado também fecha o intervalo, o erro fica limitado
// ao atraso de entrega dos eventos.
(function (g) {
  // Intervalo maior que isto não é uso real: o tick é de 30s, então um buraco
  // assim indica computador suspenso ou navegador travado. Nesse caso nada é
  // somado (preferimos perder alguns segundos a cobrar minutos indevidos).
  const MAX_GAP_MS = 90 * 1000;

  // Retorna { usage, reset, from }. Não modifica o objeto recebido.
  function rollDay(usage, now) {
    const today = FocoTime.localDate(new Date(now));
    if (usage?.date === today) return { usage: structuredClone(usage), reset: false };
    return { usage: { date: today, seconds: {} }, reset: true, from: usage?.date ?? null };
  }

  // Soma o intervalo [lastTickAt, now] às regras ativas. MODIFICA `usage`.
  // Retorna { seconds, skipped } para log.
  function credit(usage, tracking, ruleIds, now) {
    if (!tracking?.lastTickAt || !tracking.activeRuleIds?.length) return { seconds: 0, skipped: false };
    const elapsed = now - tracking.lastTickAt;
    if (elapsed <= 0) return { seconds: 0, skipped: false };
    if (elapsed > MAX_GAP_MS) return { seconds: 0, skipped: true, gap: elapsed / 1000 };

    const sec = elapsed / 1000;
    for (const id of tracking.activeRuleIds) {
      if (!ruleIds.has(id)) continue; // regra removida no meio do intervalo
      usage.seconds[id] = (usage.seconds[id] || 0) + sec;
    }
    return { seconds: sec, skipped: false };
  }

  // Regras cujo tempo deve contar para esta URL: ativas, não bloqueadas e que
  // batem com a URL. Uma URL pode contar para várias regras ao mesmo tempo
  // (ex.: "youtube.com" e "youtube.com/shorts").
  function activeRuleIdsFor(url, rules, status) {
    if (!url) return [];
    return rules
      .filter((r) => r.enabled && !status[r.id]?.blocked && FocoMatch.matchesUrl(r.pattern, url))
      .map((r) => r.id);
  }

  // Segundos usados hoje, incluindo o intervalo em andamento (para o popup
  // mostrar um contador "ao vivo" entre um tick e outro).
  function liveSeconds(ruleId, usage, tracking, now) {
    const today = FocoTime.localDate(new Date(now));
    let sec = usage?.date === today ? usage.seconds[ruleId] || 0 : 0;
    if (tracking?.lastTickAt && tracking.activeRuleIds?.includes(ruleId)) {
      const elapsed = now - tracking.lastTickAt;
      if (elapsed > 0 && elapsed <= MAX_GAP_MS) sec += elapsed / 1000;
    }
    return sec;
  }

  // "45 s", "12 min 05 s", "1 h 05 min"
  function formatDuration(totalSec) {
    const s = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const p = (n) => String(n).padStart(2, '0');
    if (h) return `${h} h ${p(m)} min`;
    if (m) return `${m} min ${p(r)} s`;
    return `${r} s`;
  }

  g.FocoUsage = { MAX_GAP_MS, rollDay, credit, activeRuleIdsFor, liveSeconds, formatDuration };
})(globalThis);
