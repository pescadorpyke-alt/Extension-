// options.js — criar, editar, ativar/desativar e remover regras.
//
// Esta página só grava `rules`, `nextDnrId` e limpa `usage`/`status` da regra
// removida. Quem transforma regras em bloqueio é o service worker, que
// (a partir do passo 3) reage a chrome.storage.onChanged. Assim existe um único
// lugar que mexe no DNR.

const $ = (sel) => document.querySelector(sel);
const form = $('#rule-form');
let editingId = null; // null = criando regra nova

// ---------- Lista ----------

async function renderList() {
  const { rules } = await Store.getAll();
  const list = $('#list');
  list.replaceChildren();

  if (!rules.length) {
    list.append(el('p', { className: 'muted' }, 'Nenhuma regra ainda. Crie a primeira abaixo.'));
    return;
  }

  for (const rule of rules) {
    const toggle = el('input', { type: 'checkbox', checked: rule.enabled, title: 'Ativa' });
    toggle.addEventListener('change', () => setEnabled(rule.id, toggle.checked));

    const editBtn = el('button', { type: 'button' }, 'Editar');
    editBtn.addEventListener('click', () => startEdit(rule.id));

    const delBtn = el('button', { type: 'button', className: 'danger' }, 'Remover');
    delBtn.addEventListener('click', () => removeRule(rule.id));

    // textContent (via el) em vez de innerHTML: label e padrão vêm do usuário.
    const info = el('div', { className: 'info' },
      el('div', { className: 'name' }, rule.label || rule.pattern),
      rule.label ? el('div', { className: 'pattern muted' }, rule.pattern) : '',
      el('div', { className: 'muted' }, FocoRules.describe(rule)),
    );

    list.append(el('div', { className: 'rule' + (rule.enabled ? '' : ' disabled') }, toggle, info, editBtn, delBtn));
  }
}

async function setEnabled(id, enabled) {
  const { rules } = await Store.getAll();
  const rule = rules.find((r) => r.id === id);
  if (!rule) return;
  rule.enabled = enabled;
  await Store.set({ rules });
}

async function removeRule(id) {
  const { rules, usage, status } = await Store.getAll();
  const rule = rules.find((r) => r.id === id);
  if (!rule || !confirm(`Remover a regra "${rule.label || rule.pattern}"?`)) return;

  delete usage.seconds[id];
  delete status[id];
  await Store.set({ rules: rules.filter((r) => r.id !== id), usage, status });
  if (editingId === id) resetForm();
}

// ---------- Formulário ----------

function currentMode() {
  return form.elements.mode.value;
}

// Mostra só os campos que o modo escolhido usa.
function updateModeFields() {
  const mode = currentMode();
  $('#limit-field').hidden = !(mode === 'limit' || mode === 'both');
  $('#windows-field').hidden = !(mode === 'schedule' || mode === 'both');
  if (!$('#windows-field').hidden && !$('#windows').children.length) addWindowRow();
}

function addWindowRow(start = '', end = '') {
  const s = el('input', { type: 'time', value: start, className: 'w-start' });
  const e = el('input', { type: 'time', value: end, className: 'w-end' });
  const rm = el('button', { type: 'button', title: 'Remover janela' }, '×');
  const row = el('div', { className: 'window-row' }, 'das', s, 'às', e, rm);
  rm.addEventListener('click', () => row.remove());
  $('#windows').append(row);
}

function readForm() {
  return {
    label: form.elements.label.value,
    pattern: form.elements.pattern.value,
    mode: currentMode(),
    dailyLimitMin: form.elements.limit.value,
    // <input type="time"> já entrega "HH:MM" (ou "" se vazio).
    windows: [...document.querySelectorAll('.window-row')].map((row) => ({
      start: row.querySelector('.w-start').value,
      end: row.querySelector('.w-end').value,
    })),
  };
}

function showErrors(errors) {
  $('#errors').replaceChildren(...errors.map((msg) => el('li', {}, msg)));
}

function resetForm() {
  editingId = null;
  form.reset();
  $('#windows').replaceChildren();
  $('#form-title').textContent = 'Nova regra';
  $('#submit').textContent = 'Adicionar regra';
  $('#cancel').hidden = true;
  $('#pattern-preview').textContent = '';
  showErrors([]);
  updateModeFields();
}

async function startEdit(id) {
  const { rules } = await Store.getAll();
  const rule = rules.find((r) => r.id === id);
  if (!rule) return;

  resetForm();
  editingId = id;
  form.elements.label.value = rule.label;
  form.elements.pattern.value = rule.pattern;
  form.elements.mode.value = FocoRules.modeOf(rule) || 'always';
  if (rule.dailyLimitMin != null) form.elements.limit.value = rule.dailyLimitMin;
  for (const w of rule.windows) addWindowRow(w.start, w.end);
  updateModeFields();

  $('#form-title').textContent = 'Editar regra';
  $('#submit').textContent = 'Salvar alterações';
  $('#cancel').hidden = false;
  updatePreview();
  form.scrollIntoView({ behavior: 'smooth' });
}

async function onSubmit(ev) {
  ev.preventDefault();
  const { rules, nextDnrId } = await Store.getAll();
  const result = FocoRules.validate(readForm(), rules, editingId);
  if (!result.ok) return showErrors(result.errors);

  if (editingId) {
    // Editar mantém id e dnrId: o SW substitui a regra dinâmica de mesmo ID.
    const i = rules.findIndex((r) => r.id === editingId);
    if (i === -1) return showErrors(['A regra foi removida em outra aba.']);
    rules[i] = { ...rules[i], ...result.fields };
    await Store.set({ rules });
  } else {
    rules.push({
      id: FocoRules.newRuleId(),
      // IDS DAS REGRAS DINÂMICAS: o DNR exige um inteiro > 0 único por regra.
      // Usamos um contador que só cresce, então um ID removido nunca volta a
      // apontar para outra regra (evita confusão se uma remoção no DNR falhar).
      dnrId: nextDnrId,
      enabled: true,
      createdAt: Date.now(),
      ...result.fields,
    });
    await Store.set({ rules, nextDnrId: nextDnrId + 1 });
  }
  resetForm();
}

// Mostra como o padrão digitado será salvo (normalizado).
function updatePreview() {
  const raw = form.elements.pattern.value;
  const r = FocoMatch.normalizePattern(raw);
  $('#pattern-preview').textContent = !raw.trim() ? '' : r.ok ? `Será salvo como: ${r.value}` : r.error;
}

// ---------- Utilidades ----------

// Cria um elemento; filhos string viram nós de texto (nunca HTML).
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function renderDump() {
  $('#dump').textContent = JSON.stringify(await Store.getAll(), null, 2);
}

// ---------- Inicialização ----------

form.addEventListener('submit', onSubmit);
form.addEventListener('change', (ev) => { if (ev.target.name === 'mode') updateModeFields(); });
form.elements.pattern.addEventListener('input', updatePreview);
$('#add-window').addEventListener('click', () => addWindowRow());
$('#cancel').addEventListener('click', resetForm);

// Re-renderiza quando o storage muda (inclusive por outra aba de opções).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.rules) renderList();
  renderDump();
});

updateModeFields();
renderList();
renderDump();
