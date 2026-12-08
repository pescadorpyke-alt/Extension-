// lib/rules.js — modos, validação e descrição de regras.
// Script clássico: expõe globalThis.FocoRules. Depende de FocoTime e FocoMatch.
//
// O modo NÃO é guardado na regra: ele é derivado dos campos.
//   always   -> alwaysBlock = true
//   limit    -> dailyLimitMin = n,    windows = []
//   schedule -> dailyLimitMin = null, windows = [...]
//   both     -> dailyLimitMin = n,    windows = [...]
// Assim "limite + horários" não precisa de código próprio: fica bloqueado se
// estiver fora das janelas OU se a cota tiver acabado.
(function (g) {
  const MODES = {
    always: 'Sempre bloquear',
    limit: 'Limite diário',
    schedule: 'Horários permitidos',
    both: 'Limite + horários',
  };

  function modeOf(rule) {
    if (rule.alwaysBlock) return 'always';
    const hasLimit = rule.dailyLimitMin != null;
    const hasWindows = rule.windows.length > 0;
    if (hasLimit && hasWindows) return 'both';
    if (hasLimit) return 'limit';
    if (hasWindows) return 'schedule';
    return null; // não deveria acontecer: validate() impede
  }

  const newRuleId = () => 'r_' + crypto.randomUUID().replaceAll('-', '').slice(0, 10);

  // input: { label, pattern, mode, dailyLimitMin, windows: [{start, end}] }
  // Retorna { ok: true, fields } com os campos prontos para gravar,
  // ou { ok: false, errors: [...] }.
  function validate(input, existingRules, editingId = null) {
    const errors = [];
    const mode = input.mode;
    if (!MODES[mode]) errors.push('Escolha um modo.');

    const norm = FocoMatch.normalizePattern(input.pattern);
    if (!norm.ok) errors.push(norm.error);
    else if (existingRules.some((r) => r.id !== editingId && r.pattern === norm.value)) {
      errors.push(`Já existe uma regra para "${norm.value}".`);
    }

    const usesLimit = mode === 'limit' || mode === 'both';
    const usesWindows = mode === 'schedule' || mode === 'both';

    let dailyLimitMin = null;
    if (usesLimit) {
      const n = Number(input.dailyLimitMin);
      if (!Number.isInteger(n) || n < 1 || n > 1440) errors.push('O limite diário deve ser um número inteiro de 1 a 1440 minutos.');
      else dailyLimitMin = n;
    }

    let windows = [];
    if (usesWindows) {
      const parsed = [];
      if (!(input.windows || []).length) errors.push('Adicione pelo menos uma janela de horário.');
      for (const w of input.windows || []) {
        const s = FocoTime.parseHHMM(w.start);
        const e = FocoTime.parseHHMM(w.end);
        if (s == null || e == null) { errors.push('Preencha início e fim de todas as janelas.'); break; }
        // MVP: janelas que cruzam a meia-noite não são aceitas. Para 22:00-02:00,
        // cadastre 22:00-23:59 e 00:00-02:00.
        if (s >= e) { errors.push(`Janela ${w.start}-${w.end}: o início deve ser antes do fim.`); break; }
        parsed.push({ s, e, start: w.start, end: w.end });
      }
      parsed.sort((a, b) => a.s - b.s);
      for (let i = 1; i < parsed.length; i++) {
        if (parsed[i].s < parsed[i - 1].e) {
          errors.push(`As janelas ${parsed[i - 1].start}-${parsed[i - 1].end} e ${parsed[i].start}-${parsed[i].end} se sobrepõem.`);
          break;
        }
      }
      windows = parsed.map(({ start, end }) => ({ start, end }));
    }

    if (errors.length) return { ok: false, errors };
    return {
      ok: true,
      fields: {
        label: String(input.label ?? '').trim(),
        pattern: norm.value,
        alwaysBlock: mode === 'always',
        dailyLimitMin,
        windows,
      },
    };
  }

  // Texto curto para listas: "15 min/dia em 12:00–13:00, 20:00–22:00".
  function describe(rule) {
    const win = rule.windows.map((w) => `${w.start}–${w.end}`).join(', ');
    switch (modeOf(rule)) {
      case 'always': return 'Sempre bloqueado';
      case 'limit': return `${rule.dailyLimitMin} min/dia`;
      case 'schedule': return `Liberado em ${win}`;
      case 'both': return `${rule.dailyLimitMin} min/dia em ${win}`;
      default: return '?';
    }
  }

  // Timestamp de "dia de hoje + dayOffset, às `minutes` minutos", em hora local.
  // new Date(a, m, d + k, 0, min) normaliza estouros (31+1 -> dia 1 do mês
  // seguinte) e respeita horário de verão, ao contrário de somar 86400000.
  function at(now, dayOffset, minutes) {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayOffset, 0, minutes).getTime();
  }

  // Próximo início de janela a partir de (dia + dayOffset, minuto fromMin).
  // As janelas valem todos os dias, então no pior caso está no dia seguinte.
  function nextWindowStart(now, wins, dayOffset, fromMin) {
    const today = wins.find((w) => w.s >= fromMin);
    return today ? at(now, dayOffset, today.s) : at(now, dayOffset + 1, wins[0].s);
  }

  // Segundos usados hoje. Se `usage` é de outro dia (reset ainda não rodou),
  // conta como zero: evaluate não depende da ordem das chamadas no SW.
  function usedSecondsToday(rule, usage, now) {
    if (!usage || usage.date !== FocoTime.localDate(new Date(now))) return 0;
    return usage.seconds?.[rule.id] || 0;
  }

  // Decide se a regra está bloqueada agora.
  // Retorna {
  //   blocked,
  //   reason: 'always' | 'quota' | 'schedule' | 'disabled' | null,
  //   until:     ms | null  -> quando libera (só se blocked),
  //   changesAt: ms | null  -> próximo instante em que o status pode mudar por
  //                            causa do RELÓGIO (fim/início de janela, meia-noite).
  //                            O SW agenda um alarme nesse instante para não
  //                            depender só do tick de 30s.
  // }
  // Função pura: recebe `now`, não lê storage nem relógio. Fácil de testar.
  //
  // Semântica das janelas: "12:00-13:00" libera de 12:00:00 até 12:59:59;
  // às 13:00 já bloqueia.
  // Combinado (limite + horários): bloqueia se fora da janela OU sem cota.
  // Se a cota acabou, ela tem prioridade no motivo, porque libera mais tarde.
  function evaluate(rule, usage, now = Date.now()) {
    if (!rule.enabled) return { blocked: false, reason: 'disabled', until: null, changesAt: null };
    if (rule.alwaysBlock) return { blocked: true, reason: 'always', until: null, changesAt: null };

    const d = new Date(now);
    const cur = d.getHours() * 60 + d.getMinutes();
    const wins = rule.windows
      .map((w) => ({ s: FocoTime.parseHHMM(w.start), e: FocoTime.parseHHMM(w.end) }))
      .filter((w) => w.s != null && w.e != null)
      .sort((a, b) => a.s - b.s);
    const hasWindows = wins.length > 0;
    const current = wins.find((w) => w.s <= cur && cur < w.e);

    const hasLimit = rule.dailyLimitMin != null;
    const quotaOut = hasLimit && usedSecondsToday(rule, usage, now) >= rule.dailyLimitMin * 60;

    if (quotaOut) {
      // A cota volta à meia-noite; com janelas, só no início da 1ª janela de amanhã.
      const until = hasWindows ? nextWindowStart(now, wins, 1, 0) : at(now, 1, 0);
      return { blocked: true, reason: 'quota', until, changesAt: until };
    }
    if (hasWindows && !current) {
      const until = nextWindowStart(now, wins, 0, cur);
      return { blocked: true, reason: 'schedule', until, changesAt: until };
    }
    // Liberado. Muda de novo no fim da janela atual (se houver janelas).
    // O esgotamento da cota depende do uso, não do relógio: quem detecta é o tick.
    return { blocked: false, reason: null, until: null, changesAt: current ? at(now, 0, current.e) : null };
  }

  const REASONS = {
    always: 'Esta regra bloqueia sempre.',
    quota: 'O limite de tempo de hoje acabou.',
    schedule: 'Fora do horário permitido.',
  };

  g.FocoRules = { MODES, REASONS, modeOf, newRuleId, validate, describe, evaluate };
})(globalThis);
