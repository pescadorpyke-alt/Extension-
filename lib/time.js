// lib/time.js — utilidades de data/hora. Script clássico: expõe globalThis.FocoTime.
(function (g) {
  const pad = (n) => String(n).padStart(2, '0');

  // Data LOCAL no formato YYYY-MM-DD. Não usar toISOString(): ele converte
  // para UTC, e no Brasil (UTC-3) o "dia" viraria às 21:00.
  function localDate(d = new Date()) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // "HH:MM" -> minutos desde a meia-noite. Retorna null se inválido.
  function parseHHMM(s) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s).trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }

  // Timestamp (ms) -> "HH:MM" local.
  function formatHHMM(ts) {
    const d = new Date(ts);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  g.FocoTime = { localDate, parseHHMM, formatHHMM };
})(globalThis);
