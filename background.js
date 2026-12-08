// background.js — service worker da extensão (script clássico, não módulo).
//
// CICLO DE VIDA DO SERVICE WORKER (MV3)
// - O Chrome encerra o SW após ~30s sem eventos e o recria quando chega um
//   evento novo (alarme, troca de aba, mensagem...). Toda variável global some
//   nesse momento. Por isso:
//     * nenhum estado importante vive em memória: tudo vai para storage.local;
//     * nada de setInterval como relógio: quem acorda o SW é o chrome.alarms.
// - Os listeners precisam ser registrados de forma SÍNCRONA no topo do arquivo.
//   Se forem registrados depois de um await, o evento que acordou o SW pode
//   chegar antes do listener existir e ser perdido.
// - importScripts só funciona no topo e de forma síncrona (SW clássico). Os
//   mesmos arquivos de lib/ são usados pelas páginas e pelo content script.

importScripts('lib/time.js', 'lib/match.js', 'lib/rules.js', 'lib/usage.js', 'lib/store.js', 'lib/dnr.js');

const TICK_ALARM = 'tick';
// 0.5 min = 30s, o mínimo permitido para chrome.alarms desde o Chrome 120.
const TICK_PERIOD_MIN = 0.5;
// Alarme avulso no próximo instante em que alguma regra muda de status:
// início/fim de janela, meia-noite, ou o momento em que a cota da regra em uso
// vai acabar. Sem ele, o bloqueio chegaria até 30s atrasado. O tick continua
// como rede de segurança.
const BOUNDARY_ALARM = 'boundary';
// Sem teclado/mouse por este tempo = ocioso, e o tempo para de contar.
const IDLE_SECONDS = 60;

const log = (...args) => console.log('[foco]', new Date().toLocaleTimeString(), ...args);

// O intervalo de detecção não persiste entre reinícios do SW; definir de novo
// a cada início é barato.
chrome.idle.setDetectionInterval(IDLE_SECONDS);

// ---------- Eventos (todos registrados no topo, de forma síncrona) ----------

// Instalação, atualização da extensão ou recarga em chrome://extensions.
chrome.runtime.onInstalled.addListener(async (details) => {
  log('onInstalled', details.reason);
  await init();
});

// Navegador aberto (perfil iniciado).
chrome.runtime.onStartup.addListener(async () => {
  log('onStartup');
  await init();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === TICK_ALARM) await refresh('tick');
  else if (alarm.name === BOUNDARY_ALARM) await refresh('transição');
});

// A página de opções só grava `rules`; o SW reage aqui. Ignoramos as outras
// chaves, inclusive `status`/`usage`, que o próprio refresh grava (evita laço).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.rules) refresh('regras alteradas');
});

// Cada mudança do "que o usuário está vendo" fecha o intervalo de contagem
// atual e abre outro com o novo estado.
chrome.tabs.onActivated.addListener(() => refresh('aba ativada'));
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  // onUpdated dispara para título, favicon, carregamento... Só interessa a URL,
  // e só na aba ativa. Isto também pega pushState de SPAs.
  if (changeInfo.url && tab.active) refresh('URL mudou');
});
// WINDOW_ID_NONE = o navegador perdeu o foco para outro programa.
chrome.windows.onFocusChanged.addListener(() => refresh('foco de janela'));
// 'active' | 'idle' | 'locked'
chrome.idle.onStateChanged.addListener((state) => refresh(`idle: ${state}`));

// O popup pede um refresh ao abrir, para mostrar números atualizados.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'refresh') return;
  refresh('popup').then(() => sendResponse(true));
  return true; // resposta assíncrona
});

// ---------- Lógica ----------

async function init() {
  const created = await Store.ensureDefaults();
  if (created.length) log('chaves criadas no storage:', created.join(', '));
  await ensureTickAlarm();
  await refresh('init');
}

// Chamadas são enfileiradas: dois refresh simultâneos (ex.: tick e troca de aba
// ao mesmo tempo) poderiam ler o mesmo `tracking`, contar o mesmo intervalo
// duas vezes e intercalar getDynamicRules/updateDynamicRules.
let refreshChain = Promise.resolve();
function refresh(reason) {
  refreshChain = refreshChain.then(() => doRefresh(reason)).catch((e) => console.error('[foco] refresh falhou', e));
  return refreshChain;
}

// Um ciclo completo:
//   reset diário -> soma o intervalo anterior -> avalia regras -> lê o estado
//   atual -> grava tudo -> DNR -> abas abertas -> alarme da próxima transição.
async function doRefresh(reason) {
  const now = Date.now();
  const data = await Store.getAll();
  const { rules } = data;

  // RESET DIÁRIO: não há alarme fixo à meia-noite (o PC pode estar desligado e
  // o SW morto). Todo refresh compara a data local; se mudou, zera.
  const rolled = FocoUsage.rollDay(data.usage, now);
  const usage = rolled.usage;
  if (rolled.reset) log(`reset diário: ${rolled.from ?? '(nunca)'} -> ${usage.date}`);

  // Se o reset aconteceu, o intervalo em andamento cai no dia novo (diferença
  // de no máximo um tick; aceitável).
  const credited = FocoUsage.credit(usage, data.tracking, new Set(rules.map((r) => r.id)), now);
  if (credited.skipped) log(`intervalo de ${Math.round(credited.gap)}s ignorado (suspensão?)`);

  const status = {};
  for (const rule of rules) status[rule.id] = FocoRules.evaluate(rule, usage, now);

  const url = await currentActiveUrl();
  const activeRuleIds = FocoUsage.activeRuleIdsFor(url, rules, status);

  const statusChanged = JSON.stringify(status) !== JSON.stringify(data.status);
  await Store.set({
    usage,
    tracking: { lastTickAt: now, activeRuleIds },
    ...(statusChanged ? { status } : {}),
  });

  const dnrChanged = await FocoDnr.sync(rules, status);
  const redirected = await FocoDnr.redirectOpenTabs(rules, status);
  const next = await scheduleBoundary(rules, status, usage, activeRuleIds, now);

  // No tick sem novidade não loga, para o console não virar ruído.
  if (reason !== 'tick' || statusChanged || dnrChanged || redirected) {
    const blockedCount = Object.values(status).filter((s) => s.blocked).length;
    log(`refresh (${reason}): ${blockedCount} bloqueada(s)` +
      (activeRuleIds.length ? `, contando [${activeRuleIds.join(', ')}]` : ', sem contagem') +
      (dnrChanged ? ', DNR atualizado' : '') +
      (redirected ? `, ${redirected} aba(s) redirecionada(s)` : '') +
      (next ? `, próxima transição ${new Date(next).toLocaleTimeString()}` : ''));
  }
}

// URL da aba que o usuário está realmente usando, ou null se:
//   - está ocioso ou com a tela bloqueada (chrome.idle);
//   - o navegador não está em foco (outro programa na frente);
//   - não há janela/aba.
async function currentActiveUrl() {
  if ((await chrome.idle.queryState(IDLE_SECONDS)) !== 'active') return null;
  let win;
  try {
    win = await chrome.windows.getLastFocused();
  } catch {
    return null; // nenhuma janela aberta
  }
  // getLastFocused devolve a última janela focada mesmo que o foco esteja em
  // outro programa; `focused` diz se ela tem o foco agora.
  if (!win?.focused) return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  return tab?.url ?? null;
}

// Agenda (ou substitui) o alarme avulso para a próxima mudança de status.
// chrome.alarms.create com um nome existente substitui o alarme anterior.
async function scheduleBoundary(rules, status, usage, activeRuleIds, now) {
  const times = Object.values(status).map((s) => s.changesAt).filter((t) => t && t > now);

  // Cota da regra em uso: se continuar ativo, ela acaba em now + restante.
  for (const id of activeRuleIds) {
    const rule = rules.find((r) => r.id === id);
    if (rule?.dailyLimitMin == null) continue;
    const remaining = rule.dailyLimitMin * 60 - (usage.seconds[id] || 0);
    if (remaining > 0) times.push(now + remaining * 1000);
  }

  if (!times.length) {
    await chrome.alarms.clear(BOUNDARY_ALARM);
    return null;
  }
  const next = Math.min(...times);
  // +1s de folga: o alarme pode disparar alguns ms antes do instante pedido, e
  // aí evaluate() ainda veria o minuto anterior / a cota com 0,1s sobrando.
  await chrome.alarms.create(BOUNDARY_ALARM, { when: next + 1000 });
  return next;
}

// Os alarmes costumam sobreviver ao SW e ao reinício do navegador, mas a
// documentação recomenda conferir se existem na inicialização. Criar de novo
// sem checar reiniciaria a contagem do período a cada reload.
async function ensureTickAlarm() {
  const existing = await chrome.alarms.get(TICK_ALARM);
  if (!existing) {
    await chrome.alarms.create(TICK_ALARM, { periodInMinutes: TICK_PERIOD_MIN });
    log('alarme criado');
  }
}

// Roda a cada vez que o SW é (re)criado. Útil para ver no console quando o
// Chrome encerrou e reviveu o worker.
log('service worker iniciado, hoje =', FocoTime.localDate());

// ---------- Depuração pelo console do SW ----------
// `await debugDnr()`    regras dinâmicas ativas
// `await debugAlarms()` alarmes com horário legível
// `await debugUsage()`  uso de hoje por regra
globalThis.debugDnr = () => chrome.declarativeNetRequest.getDynamicRules();
globalThis.debugAlarms = async () =>
  (await chrome.alarms.getAll()).map((a) => ({ name: a.name, at: new Date(a.scheduledTime).toLocaleString(), periodInMinutes: a.periodInMinutes }));
globalThis.debugUsage = async () => {
  const { rules, usage, tracking } = await Store.getAll();
  return rules.map((r) => ({
    regra: r.label || r.pattern,
    usado: FocoUsage.formatDuration(usage.seconds[r.id] || 0),
    contandoAgora: tracking.activeRuleIds.includes(r.id),
  }));
};
