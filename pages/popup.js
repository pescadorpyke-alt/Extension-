// popup.js — tempo usado/restante hoje e status de cada regra.
//
// Os números vêm do storage, que o SW atualiza a cada evento/tick. Entre um
// tick e outro, o popup soma o intervalo em andamento (FocoUsage.liveSeconds)
// e redesenha a cada segundo, então o contador anda "ao vivo" sem o popup
// escrever nada no storage (quem escreve é só o SW).

let data = null;
const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// "12:00" se for hoje, "amanhã 12:00" ou "dd/mm 12:00".
function when(ts) {
  const hhmm = FocoTime.formatHHMM(ts);
  const day = FocoTime.localDate(new Date(ts));
  if (day === FocoTime.localDate()) return hhmm;
  if (day === FocoTime.localDate(new Date(Date.now() + 864e5))) return `amanhã ${hhmm}`;
  return `${new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${hhmm}`;
}

function stateText(rule, st) {
  if (!rule.enabled) return { text: 'Desativada', cls: '' };
  if (!st) return { text: '…', cls: '' };
  if (st.blocked) return { text: st.until ? `Bloqueado até ${when(st.until)}` : 'Bloqueado', cls: 'blocked' };
  return { text: st.changesAt ? `Liberado até ${when(st.changesAt)}` : 'Liberado', cls: 'free' };
}

function render() {
  if (!data) return;
  const { rules, status, usage, tracking } = data;
  const now = Date.now();
  $('today').textContent = FocoTime.localDate();

  if (!rules.length) {
    $('rules').replaceChildren(el('div', {}, 'Nenhuma regra cadastrada.'));
    return;
  }

  $('rules').classList.remove('muted');
  $('rules').replaceChildren(...rules.map((rule) => {
    const st = stateText(rule, status[rule.id]);
    const used = FocoUsage.liveSeconds(rule.id, usage, tracking, now);
    const counting = tracking.activeRuleIds?.includes(rule.id);
    const box = el('div', { className: 'rule' + (counting ? ' counting' : '') },
      el('div', { className: 'top' },
        el('span', { className: 'name', title: rule.pattern }, rule.label || rule.pattern),
        el('span', { className: `state ${st.cls}` }, st.text),
      ),
    );

    if (rule.dailyLimitMin != null) {
      const limit = rule.dailyLimitMin * 60;
      const left = Math.max(0, limit - used);
      box.append(el('div', { className: 'usage muted' },
        `Usado ${FocoUsage.formatDuration(used)} de ${rule.dailyLimitMin} min · restam ${FocoUsage.formatDuration(left)}` +
        (counting ? ' · contando' : '')));
      const pct = Math.min(100, (used / limit) * 100);
      const bar = el('div', { className: 'bar' + (pct >= 100 ? ' full' : '') }, el('div'));
      bar.firstChild.style.width = pct + '%';
      box.append(bar);
    } else if (!rule.alwaysBlock) {
      box.append(el('div', { className: 'usage muted' },
        `Usado hoje: ${FocoUsage.formatDuration(used)}` + (counting ? ' · contando' : '')));
    }
    return box;
  }));
}

async function load() {
  data = await Store.getAll();
  render();
}

$('open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

chrome.storage.onChanged.addListener((_c, area) => { if (area === 'local') load(); });

load();
// Pede ao SW para fechar o intervalo atual; a resposta chega via onChanged.
// O catch cobre o caso raro de o SW não responder (ex.: recarregando).
chrome.runtime.sendMessage({ type: 'refresh' }).catch(() => {});
setInterval(render, 1000); // só redesenho na tela; não é fonte da verdade
