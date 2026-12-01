/**
 * AI 명령 — 계좌 (I-068): 계좌 만들기·고치기(이름·지금 잔액·위험 금액·기본 계좌·월 수지의 수입 계좌), 입출금 기록,
 * 고정 입출금(월급·월세 등) 만들기·고치기·지우기. 할 일 모양은 aiCommandShared 머리말.
 *
 * AI에게는 계좌·고정 입출금의 번호와 이름(고정 입출금은 날짜·입출금 구분)만 보낸다 — 잔액·금액·계좌번호는 보내지 않는다.
 * 잔액은 계좌 화면과 같은 규칙이다: 기준 잔액(current_balance)은 기준일(balance_date)이 시작될 때의 잔액이고, 그날부터의 내역을 더한다.
 * "지금 잔액 300만원"이면 기준일을 오늘로, 기준 잔액은 300만원에서 오늘 내역을 뺀 값으로 둔다.
 */
import { s, n, fail, won, sameFields } from './aiCommandShared';
import {
  getAllAccounts, getAccount, getDefaultAccount, getAccountsActualBalances, addAccount, updateAccount, setDefaultAccount, deleteNewAccount,
  getRecurringItems, addRecurringItem, updateRecurringItem, deleteRecurringItem, registerRecurringItemNow, removeNewRecurringItem,
  reactivateRecurringItem, getAccountTransactions, addAccountTransaction, deleteAccountTransaction, setAccountCountsIncome,
  isMonthlyBalanceEnabled,
} from './dbManager';
import { parseOptionalAmount } from './formulaEvaluator';
import { isValidDateStr, todayStr } from './dateUtils';

const NAME_MAX = 30;
const flowWord = type => (type === 'income' ? '입금' : '출금');
/** 입금·출금 말 → income | expense, 모르면 '' */
const flowOf = (v) => {
  const t = s(v).toLowerCase();
  if (['income', '입금', '수입', 'in'].includes(t)) return 'income';
  if (['expense', '출금', '지출', 'out'].includes(t)) return 'expense';
  return '';
};

/** 지시문 앞부분 — 계좌와 그 고정 입출금 (이름·날짜·입출금만) */
export function accountPromptLines(db) {
  const accounts = getAllAccounts(db);
  if (!accounts.length) return ['[계좌 — 번호: 이름] (없음)'];
  const lines = ['[계좌 — 번호: 이름 / 그 아래는 고정 입출금 번호: 이름 (매월 날짜, 입출금)]'];
  accounts.forEach((acc) => {
    lines.push(`${acc.id}: ${acc.name}${acc.is_default ? ' (기본 계좌)' : ''}`);
    getRecurringItems(db, acc.id).forEach(item => lines.push(`  ${item.id}: ${item.name} (매월 ${item.day_of_month}일, ${flowWord(item.type)})`));
  });
  return lines;
}

const accountOf = (db, a) => {
  const id = Math.round(n(a.target?.account_id));
  return getAllAccounts(db).find(x => x.id === id) || null;
};
const NO_ACCOUNT = '어느 계좌인지 찾지 못했어요 — 계좌 이름을 함께 말해 주세요';

/** 오늘 날짜 내역이 잔액에 더하는 값 */
const todayEffect = (db, id, today) => getAccountTransactions(db, id, { dateFrom: today, dateTo: today })
  .reduce((sum, t) => sum + (t.type === 'income' ? t.amount : -t.amount), 0);
/** 계좌 화면이 보이는 지금 잔액 */
const balanceNow = (db, acc) => (acc.current_balance || 0) + (getAccountsActualBalances(db)[acc.id] || 0);

/** 잔액 글('3000000', '-50000') → 원화 정수 | null(말하지 않음) | NaN(잘못됨) */
function balanceOf(text) {
  const t = s(String(text ?? '')).replace(/원$/, '');
  if (!t) return null;
  const v = parseOptionalAmount(t, { allowNegative: true });
  return Number.isFinite(v) ? Math.round(v) : NaN;
}

const ACCOUNT_FIELDS = ['name', 'bank', 'account_number', 'current_balance', 'balance_date', 'danger_threshold', 'is_default', 'note'];
const accountData = acc => Object.fromEntries(ACCOUNT_FIELDS.map(k => [k, acc[k] ?? (k === 'is_default' ? 0 : '')]));

// ── 계좌 만들기·고치기 ────────────────────────────────────────────

function planAccountAdd(db, a, step, today = todayStr()) {
  const name = s(a.setting?.name).slice(0, NAME_MAX);
  if (!name) return fail(step, '계좌 이름을 알 수 없어요');
  const title = `계좌 만들기 — ${name}`;
  if (getAllAccounts(db).some(x => x.name === name)) return fail({ ...step, title }, '같은 이름의 계좌가 이미 있어요');
  const balance = balanceOf(a.changes?.balance);
  if (Number.isNaN(balance)) return fail({ ...step, title }, `잔액(${a.changes?.balance})을 확인해 주세요`);
  const threshold = Math.round(n(a.changes?.threshold));
  const isDefault = s(a.setting?.value) === 'default' || !getAllAccounts(db).length;
  const row = {
    name, bank: '', account_number: '', current_balance: balance || 0, balance_date: today,
    danger_threshold: threshold > 0 ? threshold : 0, is_default: isDefault ? 1 : 0, note: '',
  };
  const lines = [`지금 잔액 ${won(row.current_balance)}${balance === null ? ' (말하지 않아 0원 — 계좌 화면에서 고칠 수 있어요)' : ''}`];
  if (row.danger_threshold) lines.push(`잔액이 ${won(row.danger_threshold)} 아래로 내려가면 알려요`);
  if (isDefault) lines.push('기본 계좌로 둬요');
  return { ...step, title, lines, data: { row } };
}

function runAccountAdd(db, d) {
  const prevDefaultId = getDefaultAccount(db)?.id || null;
  return { id: addAccount(db, d.row), row: d.row, prevDefaultId };
}

/** 만든 계좌 되돌리기 — 만든 그대로일 때만(그사이 이름·잔액·기본 계좌를 고쳤으면 그대로) */
function undoAccountAdd(db, r) {
  const acc = getAccount(db, r.id);
  if (!acc || !acc.is_active || !sameFields(accountData(acc), r.row, ACCOUNT_FIELDS)) return false;
  return deleteNewAccount(db, r.id, r.prevDefaultId);
}

/**
 * 계좌 고치기 — 바꿀 것만: setting.name 새 이름, changes.balance 지금 잔액, changes.threshold 위험 금액(-1이면 없앰),
 * setting.value default(기본 계좌로) | income_on | income_off | income_auto (월 수지에서 수입으로 셀지)
 */
function planAccountUpdate(db, a, step, today = todayStr()) {
  const acc = accountOf(db, a);
  if (!acc) return fail(step, NO_ACCOUNT);
  const before = accountData(acc);
  const after = { ...before };
  const labels = [];
  const lines = [];
  const name = s(a.setting?.name).slice(0, NAME_MAX);
  if (name && name !== acc.name) {
    if (getAllAccounts(db).some(x => x.name === name)) return fail(step, `'${name}' 계좌가 이미 있어요`);
    after.name = name;
    labels.push(`이름 '${name}'`);
  }
  const balance = balanceOf(a.changes?.balance);
  if (Number.isNaN(balance)) return fail(step, `잔액(${a.changes?.balance})을 확인해 주세요`);
  if (balance !== null) {
    const now = balanceNow(db, acc);
    if (balance !== now) {
      after.balance_date = today;
      after.current_balance = balance - todayEffect(db, acc.id, today);
      labels.push(`잔액 ${won(balance)}`);
      lines.push(`지금 잔액 ${won(now)} → ${won(balance)} (오늘 기준, 앞으로의 예정 내역은 그대로)`);
    }
  }
  const threshold = Math.round(n(a.changes?.threshold));
  if (threshold > 0 && threshold !== before.danger_threshold) { after.danger_threshold = threshold; labels.push(`위험 금액 ${won(threshold)}`); }
  if (threshold < 0 && before.danger_threshold) { after.danger_threshold = 0; labels.push('위험 금액 없애기'); }
  const flag = s(a.setting?.value);
  if (flag === 'default' && !before.is_default) { after.is_default = 1; labels.push('기본 계좌로'); }
  const income = { income_on: 1, income_off: 0, income_auto: null }[flag];
  const incomeBefore = acc.count_income ?? null;
  const incomeChange = income !== undefined && income !== incomeBefore;
  if (incomeChange) {
    labels.push(income === 1 ? '월 수지에서 수입으로 세기' : income === 0 ? '월 수지에서 수입으로 세지 않기' : '월 수지 수입은 저절로');
    if (!isMonthlyBalanceEnabled(db)) lines.push("'수입·월 수지' 선택 기능이 꺼져 있어 켜야 보여요");
  }
  if (!labels.length) return fail({ ...step, title: `계좌 고치기 — ${acc.name}` }, '무엇을 바꿀지 알 수 없어요 (이미 그 값일 수 있어요)');
  return {
    ...step, title: `계좌 고치기 — ${acc.name}: ${labels.join(', ')}`, lines,
    // 잔액은 한 번 보고 맞춘다 — AI가 말하지 않은 잔액 칸을 0으로 채웠어도 바로 덮지 않게
    auto: step.auto && after.current_balance === before.current_balance && after.balance_date === before.balance_date,
    data: { id: acc.id, before, after, incomeBefore, incomeAfter: incomeChange ? income : incomeBefore, prevDefaultId: getDefaultAccount(db)?.id || null },
  };
}

function runAccountUpdate(db, d) {
  const acc = getAccount(db, d.id);
  if (!acc || !acc.is_active || !sameFields(accountData(acc), d.before, ACCOUNT_FIELDS) || (acc.count_income ?? null) !== d.incomeBefore) return null;
  updateAccount(db, d.id, d.after);
  if (d.incomeAfter !== d.incomeBefore) setAccountCountsIncome(db, d.id, d.incomeAfter);
  return d;
}

function undoAccountUpdate(db, r) {
  const acc = getAccount(db, r.id);
  if (!acc || !sameFields(accountData(acc), r.after, ACCOUNT_FIELDS) || (acc.count_income ?? null) !== r.incomeAfter) return false;
  updateAccount(db, r.id, r.before);
  if (r.incomeAfter !== r.incomeBefore) setAccountCountsIncome(db, r.id, r.incomeBefore);
  // 기본 계좌로 바꿨으면 앞의 기본 계좌를 되살린다
  if (r.after.is_default && !r.before.is_default && r.prevDefaultId && getAccount(db, r.prevDefaultId)?.is_active) setDefaultAccount(db, r.prevDefaultId);
  return true;
}

// ── 입출금 기록 ──────────────────────────────────────────────────

const ACCOUNT_TX_FIELDS = ['account_id', 'date', 'type', 'description', 'amount'];

function planAccountTx(db, a, step, today = todayStr()) {
  const acc = accountOf(db, a);
  if (!acc) return fail(step, NO_ACCOUNT);
  const type = flowOf(a.setting?.value);
  if (!type) return fail(step, '입금인지 출금인지 알 수 없어요');
  const amount = n(a.changes?.amount);
  if (!(amount > 0) || !Number.isInteger(amount)) return fail(step, '금액을 확인해 주세요');
  const date = s(a.changes?.date) || today;
  if (!isValidDateStr(date)) return fail(step, `날짜(${date})를 알 수 없어요`);
  const description = s(a.changes?.detail).slice(0, 100);
  const row = { account_id: acc.id, date, type, category: '', description, amount };
  return {
    ...step,
    title: `계좌 ${flowWord(type)} 기록 — ${acc.name} ${won(amount)}`,
    lines: [`${date} · ${description || '(내용 없음)'} · ${flowWord(type)}`, '가계부 거래가 아니라 계좌 내역에 적어요(잔액에 반영)'],
    data: { row },
  };
}

function undoAccountTx(db, r) {
  const t = getAccountTransactions(db, r.row.account_id, { dateFrom: r.row.date, dateTo: r.row.date }).find(x => x.id === r.id);
  if (!sameFields(t, r.row, ACCOUNT_TX_FIELDS)) return false;
  deleteAccountTransaction(db, r.id);
  return true;
}

// ── 고정 입출금 ──────────────────────────────────────────────────

const ITEM_FIELDS = ['name', 'type', 'day_of_month', 'holiday_rule', 'amount_type', 'fixed_amount', 'auto_payment_method', 'auto_register', 'register_months_ahead', 'note'];
const itemData = item => Object.fromEntries(ITEM_FIELDS.map(k => [k, item[k]]));
const itemLine = (item, acc) => `${item.name} 매월 ${item.day_of_month}일 ${item.amount_type === 'auto' ? `${item.auto_payment_method} 결제액` : won(item.fixed_amount)} ${flowWord(item.type)}${acc ? ` · ${acc.name}` : ''}`;

/** 고를 고정 입출금 — target.item_id, 쓰는 계좌의 것만 → { item, acc } | null */
function itemOf(db, a) {
  const id = Math.round(n(a.target?.item_id));
  for (const acc of getAllAccounts(db)) {
    const item = getRecurringItems(db, acc.id).find(x => x.id === id);
    if (item) return { item, acc };
  }
  return null;
}
const NO_ITEM = '어느 고정 입출금인지 찾지 못했어요 — 항목 이름을 함께 말해 주세요';
const itemById = (db, id) => {
  for (const acc of getAllAccounts(db)) {
    const item = getRecurringItems(db, acc.id).find(x => x.id === id);
    if (item) return item;
  }
  return null;
};

function dayOf(v) {
  const day = Math.round(n(v));
  return day >= 1 && day <= 31 ? day : 0;
}

function planItemAdd(db, a, step) {
  const acc = accountOf(db, a);
  if (!acc) return fail(step, NO_ACCOUNT);
  const name = s(a.setting?.name).slice(0, NAME_MAX);
  if (!name) return fail(step, '무슨 입출금인지 이름을 알 수 없어요 (예: 월급)');
  const type = flowOf(a.setting?.value);
  if (!type) return fail(step, '입금인지 출금인지 알 수 없어요');
  const day = dayOf(a.changes?.day_of_month);
  if (!day) return fail(step, '매월 며칠인지 알 수 없어요');
  const amount = n(a.changes?.amount);
  if (!(amount > 0) || !Number.isInteger(amount)) return fail(step, '금액을 확인해 주세요');
  if (getRecurringItems(db, acc.id).some(x => x.name === name)) return fail(step, `'${acc.name}'에 '${name}' 항목이 이미 있어요 — 고치려면 그렇게 말해 주세요`);
  const row = {
    account_id: acc.id, name, type, day_of_month: day, holiday_rule: 'none', amount_type: 'fixed', fixed_amount: amount,
    auto_payment_method: '', auto_register: 1, register_months_ahead: 2, note: '',
  };
  return {
    ...step, title: `고정 입출금 만들기 — ${itemLine(row, acc)}`,
    lines: ['이번 달부터 3달치 예정 내역을 계좌에 만들어요 (휴일이어도 그날로 — 계좌 화면에서 바꿀 수 있어요)'],
    data: { row },
  };
}

function runItemAdd(db, d) {
  if (!getAccount(db, d.row.account_id)?.is_active) return null;
  const id = addRecurringItem(db, d.row);
  registerRecurringItemNow(db, id);
  return { id, row: d.row };
}

function undoItemAdd(db, r) {
  const item = itemById(db, r.id);
  if (!sameFields(item, r.row, ITEM_FIELDS)) return false;
  return removeNewRecurringItem(db, r.id);
}

/** 고치기 — 바꿀 것만: setting.name 새 이름, changes.day_of_month, changes.amount(카드 결제액을 따르는 항목은 안 됨), setting.value 입금|출금 */
function planItemUpdate(db, a, step) {
  const found = itemOf(db, a);
  if (!found) return fail(step, NO_ITEM);
  const { item, acc } = found;
  const before = itemData(item);
  const after = { ...before };
  const labels = [];
  const name = s(a.setting?.name).slice(0, NAME_MAX);
  if (name && name !== item.name) { after.name = name; labels.push(`이름 '${name}'`); }
  const day = dayOf(a.changes?.day_of_month);
  if (day && day !== item.day_of_month) { after.day_of_month = day; labels.push(`매월 ${day}일`); }
  const amount = n(a.changes?.amount);
  if (amount) {
    if (item.amount_type === 'auto') return fail(step, '카드 결제액을 따라가는 항목은 금액을 정할 수 없어요 — 계좌 화면에서 바꿔 주세요');
    if (!(amount > 0) || !Number.isInteger(amount)) return fail(step, '금액을 확인해 주세요');
    if (amount !== item.fixed_amount) { after.fixed_amount = amount; labels.push(`금액 ${won(amount)}`); }
  }
  const type = flowOf(a.setting?.value);
  if (type && type !== item.type) { after.type = type; labels.push(flowWord(type)); }
  if (!labels.length) return fail({ ...step, title: `고정 입출금 고치기 — ${item.name}` }, '무엇을 바꿀지 알 수 없어요 (이미 그 값일 수 있어요)');
  return {
    ...step, title: `고정 입출금 고치기 — ${item.name}: ${labels.join(', ')}`,
    lines: [`지금: ${itemLine(item, acc)}`, `바꾼 뒤: ${itemLine(after, acc)}`, '앞으로의 예정 내역(고치지 않은 것)도 새 조건으로 다시 만들어요'],
    data: { id: item.id, before, after },
  };
}

function planItemDelete(db, a, step) {
  const found = itemOf(db, a);
  if (!found) return fail(step, NO_ITEM);
  const { item, acc } = found;
  return {
    ...step, title: `고정 입출금 지우기 — ${item.name}`,
    lines: [itemLine(item, acc), '지난 내역은 그대로 두고, 앞으로의 예정 내역(고치지 않은 것)은 지워요'],
    data: { id: item.id, before: itemData(item) },
  };
}

export const ACCOUNT_ACTIONS = {
  account_add: {
    auto: true,
    help: '- account_add: 계좌 만들기 (setting.name 계좌 이름, changes.balance 지금 잔액, changes.threshold 위험 금액, 기본 계좌로 하려면 setting.value default)',
    plan: planAccountAdd,
    run: runAccountAdd,
    undo: undoAccountAdd,
  },
  account_update: {
    auto: true,
    help: '- account_update: 계좌 고치기 (target.account_id, 바꿀 것만: setting.name 새 이름, changes.balance 지금 잔액, changes.threshold 위험 금액(없애려면 -1), setting.value default=기본 계좌로 | income_on·income_off·income_auto=월 수지에서 수입으로 셀지)',
    plan: planAccountUpdate,
    run: runAccountUpdate,
    undo: undoAccountUpdate,
  },
  account_tx_add: {
    auto: false,
    help: '- account_tx_add: 계좌에 입금·출금 기록 — 가계부 거래가 아니라 계좌 내역 (target.account_id, setting.value income | expense, changes.amount, changes.date, changes.detail 내용)',
    plan: planAccountTx,
    run: (db, d) => (getAccount(db, d.row.account_id)?.is_active ? { id: addAccountTransaction(db, d.row), row: d.row } : null),
    undo: undoAccountTx,
  },
  account_item_add: {
    auto: false,
    help: '- account_item_add: 계좌의 고정 입출금 만들기 — 월급·월세·용돈처럼 매달 (target.account_id, setting.name 이름, setting.value income | expense, changes.day_of_month, changes.amount)',
    plan: planItemAdd,
    run: runItemAdd,
    undo: undoItemAdd,
  },
  account_item_update: {
    auto: false,
    help: '- account_item_update: 고정 입출금 고치기 (target.item_id 고정 입출금 번호, 바꿀 것만: setting.name, changes.day_of_month, changes.amount, setting.value income | expense)',
    plan: planItemUpdate,
    run: (db, d) => {
      if (!sameFields(itemById(db, d.id), d.before, ITEM_FIELDS)) return null;
      updateRecurringItem(db, d.id, d.after);
      return d;
    },
    undo: (db, r) => {
      if (!sameFields(itemById(db, r.id), r.after, ITEM_FIELDS)) return false;
      updateRecurringItem(db, r.id, r.before);
      return true;
    },
  },
  account_item_delete: {
    auto: false,
    help: '- account_item_delete: 고정 입출금 지우기 (target.item_id)',
    plan: planItemDelete,
    run: (db, d) => {
      if (!sameFields(itemById(db, d.id), d.before, ITEM_FIELDS)) return null;
      deleteRecurringItem(db, d.id);
      return { id: d.id };
    },
    undo: (db, r) => {
      if (itemById(db, r.id)) return false;
      reactivateRecurringItem(db, r.id);
      return true;
    },
  },
};
