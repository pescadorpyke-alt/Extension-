// lib/match.js — normalização de padrões e teste de URL.
// Script clássico: expõe globalThis.FocoMatch.
//
// Um padrão normalizado é "host" ou "host/caminho":
//   - minúsculo, sem esquema (https://), sem "www.", sem porta, sem ?query/#hash,
//     sem barra final.
//   - "instagram.com"      -> o domínio e todos os subdomínios (m.instagram.com).
//   - "youtube.com/shorts" -> o domínio/subdomínios E o caminho começando em
//     /shorts, respeitando o limite de segmento: casa /shorts e /shorts/abc,
//     mas não /shortsfoo. A regra do DNR (passo 3) segue a mesma semântica.
(function (g) {
  const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

  // Retorna { ok: true, value } ou { ok: false, error }.
  function normalizePattern(input) {
    let s = String(input ?? '').trim().toLowerCase();
    if (!s) return { ok: false, error: 'Informe um domínio ou caminho.' };

    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // esquema
    s = s.split(/[?#]/)[0];                        // query e hash

    const slash = s.indexOf('/');
    let host = slash === -1 ? s : s.slice(0, slash);
    let path = slash === -1 ? '' : s.slice(slash);

    host = host.replace(/:\d+$/, '').replace(/^www\./, '');
    path = path.replace(/\/{2,}/g, '/').replace(/\/+$/, '');

    if (!HOST_RE.test(host)) return { ok: false, error: `Domínio inválido: "${host || s}".` };
    if (/[*\s]/.test(path)) return { ok: false, error: 'Curingas (*) e espaços não são suportados.' };

    return { ok: true, value: host + path };
  }

  function splitPattern(pattern) {
    const i = pattern.indexOf('/');
    return i === -1 ? { host: pattern, path: '' } : { host: pattern.slice(0, i), path: pattern.slice(i) };
  }

  // O padrão (já normalizado) casa com esta URL?
  function matchesUrl(pattern, url) {
    let u;
    try { u = new URL(url); } catch { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;

    const { host, path } = splitPattern(pattern);
    const h = u.hostname.toLowerCase();
    if (h !== host && !h.endsWith('.' + host)) return false;
    if (!path) return true;

    const p = u.pathname.toLowerCase();
    return p === path || p.startsWith(path + '/');
  }

  g.FocoMatch = { normalizePattern, splitPattern, matchesUrl };
})(globalThis);
