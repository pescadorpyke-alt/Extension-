// lib/store.js — acesso ao chrome.storage.local. Script clássico: expõe globalThis.Store.
(function (g) {
  // Formato completo do storage (ver README). Toda chave tem um valor padrão,
  // então quem lê nunca precisa tratar "undefined".
  const DEFAULTS = {
    schemaVersion: 1,
    rules: [],
    nextDnrId: 1, // IDs de regra dinâmica do DNR: inteiros > 0, nunca reaproveitados
    usage: { date: null, seconds: {} },
    tracking: { lastTickAt: null, activeRuleIds: [] },
    status: {},
  };

  const clone = (v) => structuredClone(v);

  // Lê todas as chaves conhecidas, completando as que faltam com o padrão.
  async function getAll() {
    const data = await chrome.storage.local.get(Object.keys(DEFAULTS));
    const out = {};
    for (const k of Object.keys(DEFAULTS)) out[k] = k in data ? data[k] : clone(DEFAULTS[k]);
    return out;
  }

  // Grava os padrões só das chaves ausentes (não sobrescreve dados existentes).
  // Retorna a lista de chaves criadas.
  async function ensureDefaults() {
    const data = await chrome.storage.local.get(Object.keys(DEFAULTS));
    const missing = {};
    for (const k of Object.keys(DEFAULTS)) if (!(k in data)) missing[k] = clone(DEFAULTS[k]);
    if (Object.keys(missing).length) await chrome.storage.local.set(missing);
    return Object.keys(missing);
  }

  const set = (obj) => chrome.storage.local.set(obj);

  g.Store = { DEFAULTS, getAll, ensureDefaults, set };
})(globalThis);
