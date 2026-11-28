import { api, locale, localize, rupees } from '/shared/ui.js';

const $ = id => document.getElementById(id);
const limitsForm = $('limits-form');
const payeeForm = $('payee-form');
const limitFields = {
  perPaymentCapRupees: 'perPaymentCapPaise', dailyLimitRupees: 'dailyLimitPaise',
  tier1MaxRupees: 'tier1MaxPaise', tier2MaxRupees: 'tier2MaxPaise',
};
let lang = 'en';
let t;
let wallet;
let events;
let editId;

function notice(text, error = false) {
  $('notice').textContent = text;
  $('notice').dataset.error = String(error);
}

function showLogin() {
  events?.close();
  events = undefined;
  $('login').hidden = false;
  $('dashboard').hidden = true;
}

function request(path, data, method = 'POST') {
  return api(path, { data, method, lang });
}

function renderWallet(next) {
  wallet = next;
  $('balance').textContent = rupees(wallet.balancePaise, lang);
  $('wallet-status').textContent = t(wallet.frozen ? 'frozen' : 'active');
  $('wallet-status').dataset.frozen = String(wallet.frozen);
  $('freeze').textContent = t(wallet.frozen ? 'unfreeze_wallet' : 'freeze_wallet');
  for (const [field, property] of Object.entries(limitFields)) limitsForm.elements[field].value = wallet[property] / 100;
  limitsForm.elements.preferredLanguage.value = wallet.preferredLanguage;
}

function button(key, action, itemName = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'quiet';
  b.textContent = t(key);
  if (itemName) b.setAttribute('aria-label', t(key) + ' ' + itemName);
  b.addEventListener('click', () => perform(b, action));
  return b;
}

function row(text, time) {
  const item = document.createElement('li');
  item.textContent = text;
  if (time) {
    const stamp = document.createElement('time');
    stamp.dateTime = new Date(time).toISOString();
    stamp.textContent = new Intl.DateTimeFormat(locale[lang], { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(time);
    item.append(stamp);
  }
  return item;
}

function editPayee(payee) {
  editId = payee?.id;
  payeeForm.reset();
  $('save-payee').textContent = t(editId ? 'save_payee' : 'add_payee');
  $('cancel-edit').hidden = !editId;
  if (!payee) return;
  for (const field of ['name', 'mock_id', 'nicknames']) {
    const value = { name: payee.display_name, mock_id: payee.mock_id, nicknames: payee.nicknames.join(', ') };
    payeeForm.elements[field].value = value[field];
  }
  payeeForm.elements.trusted.checked = payee.trusted;
  payeeForm.elements.name.focus();
}

async function refreshPayees() {
  const list = await request('/guardian/payees', undefined, 'GET');
  $('payees').replaceChildren(...(list.length ? list.map(payee => {
    const detail = document.createElement('div');
    const name = document.createElement('strong');
    const secondary = document.createElement('small');
    name.textContent = payee.display_name;
    secondary.textContent = [t(payee.trusted ? 'trusted' : 'untrusted'), payee.mock_id, ...payee.nicknames].join(' · ');
    detail.append(name, secondary);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(button('edit', () => editPayee(payee), payee.display_name), button('remove', async () => {
      await request('/guardian/payees/' + payee.id, undefined, 'DELETE');
      if (editId === payee.id) editPayee(null);
      await Promise.all([refreshPayees(), refreshActivity()]);
      notice(t('saved'));
    }, payee.display_name));
    const item = row('');
    item.className = 'payee-row';
    item.append(detail, actions);
    return item;
  }) : [row(t('no_payees'))]));
}

async function refreshActivity() {
  const { audit, alerts } = await request('/guardian/activity', undefined, 'GET');
  $('activity').replaceChildren(...(audit.length ? audit.slice(0, 10).map(item => {
    const { amountPaise } = JSON.parse(item.details_json);
    const description = t('audit_' + item.action) || t('activity');
    return row(amountPaise ? description + ' · ' + rupees(amountPaise, lang) : description, item.ts);
  }) : [row(t('no_activity'))]));
  $('alerts').replaceChildren(...(alerts.length ? alerts.slice(0, 10).map(item => row(t(item.message), item.created_at)) : [row(t('no_alerts'))]));
}

async function refreshApprovals() {
  const list = await request('/guardian/approvals', undefined, 'GET');
  $('approvals').replaceChildren(...(list.length ? list.map(approval => {
    const label = t('approval_item', { amount: rupees(approval.amountPaise, lang), payee: approval.payeeName });
    const item = row(label, approval.requestedAt);
    const actions = document.createElement('div');
    actions.className = 'actions';
    for (const decision of ['approve', 'deny']) {
      actions.append(button(decision, async () => {
        try {
          await request('/guardian/approvals/' + approval.id, { decision });
          notice(t('saved'));
        } finally {
          await Promise.all([refreshApprovals(), refreshActivity()]);
        }
      }, label));
    }
    item.append(actions);
    return item;
  }) : [row(t('no_approvals'))]));
}

async function loadDashboard() {
  renderWallet(await request('/wallet', undefined, 'GET'));
  $('login').hidden = true;
  $('dashboard').hidden = false;
  await Promise.all([refreshPayees(), refreshActivity(), refreshApprovals()]);
  if (events) return;
  events = new EventSource('/api/guardian/events');
  for (const event of ['open', 'approval_needed', 'approval_changed']) {
    events.addEventListener(event, () => refreshApprovals().catch(error => notice(error.speakText || t('unexpected'), true)));
  }
  for (const event of ['wallet_frozen', 'payment_executed', 'alert']) {
    events.addEventListener(event, () => {
      Promise.all([request('/wallet', undefined, 'GET').then(renderWallet), refreshActivity()]).catch(error => notice(error.speakText || t('unexpected'), true));
    });
  }
}

async function perform(control, work) {
  control.disabled = true;
  try {
    await work();
  } catch (error) {
    if (error.status === 401 && error.error !== 'guardian_wrong_pin') showLogin();
    notice(error.speakText || t('unexpected'), true);
  } finally {
    control.disabled = false;
  }
}

function onSubmit(id, callback) {
  $(id).addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    perform(event.submitter ?? form.querySelector('button'), () => callback(form));
  });
}

onSubmit('login-form', async form => {
  await request('/guardian/login', { pin: form.elements.pin.value });
  form.reset();
  notice('');
  await loadDashboard();
});

onSubmit('topup-form', async form => {
  renderWallet(await request('/guardian/topup', { rupees: form.elements.rupees.valueAsNumber }));
  form.reset();
  await refreshActivity();
  notice(t('updated_balance'));
});

onSubmit('limits-form', async form => {
  const data = Object.fromEntries(Object.keys(limitFields).map(field => [field, form.elements[field].valueAsNumber]));
  data.preferredLanguage = form.elements.preferredLanguage.value;
  renderWallet(await request('/guardian/limits', data));
  await refreshActivity();
  notice(t('saved'));
});

onSubmit('payee-form', async form => {
  const { name, nicknames, mock_id, trusted } = form.elements;
  const data = {
    name: name.value, nicknames: nicknames.value.split(',').map(value => value.trim()).filter(Boolean),
    mock_id: mock_id.value, trusted: trusted.checked,
  };
  await request('/guardian/payees' + (editId ? '/' + editId : ''), data, editId ? 'PUT' : 'POST');
  editPayee(null);
  await Promise.all([refreshPayees(), refreshActivity()]);
  notice(t('saved'));
});

$('cancel-edit').addEventListener('click', () => editPayee(null));
$('freeze').addEventListener('click', event => perform(event.currentTarget, async () => {
  renderWallet(await request('/guardian/freeze', { frozen: !wallet.frozen }));
  await refreshActivity();
  notice(t('saved'));
}));
$('demo-reset').addEventListener('click', event => perform(event.currentTarget, async () => {
  renderWallet(await request('/guardian/demo-reset', {}));
  editPayee(null);
  await Promise.all([refreshPayees(), refreshActivity(), refreshApprovals()]);
  notice(t('wallet_reset'));
}));

const app = await api('/app');
lang = app.lang;
document.documentElement.lang = lang;
t = localize(await api('/i18n/' + lang));
document.title = t('guardian_title') + ' · ' + t('brand');
$('demo-reset').hidden = !app.demo;
document.body.hidden = false;
await perform($('login-form').querySelector('button'), loadDashboard);
