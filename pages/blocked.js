// blocked.js — página de bloqueio: blocked.html?rule=<id>[&from=<url>].
// - Redirecionamento pelo DNR: só tem ?rule (o DNR não repassa a URL original
//   por extensionPath).
// - Redirecionamento de aba já aberta (FocoDnr.redirectOpenTabs): também tem
//   &from, então podemos oferecer "voltar" quando a regra liberar.
// A página escuta o storage e se atualiza sozinha quando o status muda.

const params = new URLSearchParams(location.search);
const ruleId = params.get('rule');
const from = params.get('from');
const $ = (id) => document.getElementById(id);

// "HH:MM" se for hoje, "amanhã às HH:MM" ou "dd/mm às HH:MM" se não.
function formatUntil(ts) {
  const d = new Date(ts);
  const hhmm = FocoTime.formatHHMM(ts);
  const today = FocoTime.localDate();
  const tomorrow = FocoTime.localDate(new Date(Date.now() + 864e5));
  const day = FocoTime.localDate(d);
  if (day === today) return `hoje às ${hhmm}`;
  if (day === tomorrow) return `amanhã às ${hhmm}`;
  return `${d.toLocaleDateString('pt-BR')} às ${hhmm}`;
}

async function render() {
  const { rules, status } = await Store.getAll();
  const rule = rules.find((r) => r.id === ruleId);
  const st = status[ruleId];

  $('rule-name').textContent = rule ? rule.label || rule.pattern : '(regra removida)';
  $('rule-pattern').textContent = rule && rule.label ? rule.pattern : '';

  if (rule && st?.blocked) {
    $('title').textContent = 'Bloqueado';
    $('reason').textContent = FocoRules.REASONS[st.reason] || '';
    $('until').textContent = st.until ? `Libera ${formatUntil(st.until)}.` : '';
    $('back').hidden = true;
  } else {
    // Regra removida, desativada ou fora do período de bloqueio.
    $('title').textContent = 'Liberado';
    $('reason').textContent = 'Esta regra não está bloqueando agora.';
    $('until').textContent = '';
    showBack();
  }
}

function showBack() {
  // Só aceitamos http(s) no "voltar" para não virar um redirecionador genérico.
  const back = $('back');
  if (from && /^https?:\/\//i.test(from)) {
    const a = Object.assign(document.createElement('a'), { href: from, textContent: 'Voltar para a página' });
    back.replaceChildren(a);
    back.hidden = false;
  } else {
    back.hidden = true;
  }
}

render();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.status || changes.rules)) render();
});
