/**
 * AI 명령 — 여행 현금·교통카드 (I-076): 환전·출금 기록(trip_cash_add), 교통카드 같은 충전 카드 충전(trip_card_charge).
 * 할 일 모양은 aiCommandShared 머리말. 둘 다 지출이 아니라 지갑으로 옮긴 것이라 가계부 거래를 만들지 않는다.
 *
 * AI에게는 여행 일정 번호마다 통화와 이 여행에서 쓰는 충전 카드 이름만 보낸다 — 잔액·금액은 보내지 않는다.
 * 계획(plan)은 남은 현금을 이 기기에서 보고 막거나 알린다.
 */
import { s, n, fail, won, dayText } from './aiCommandShared';
import { isTripEvent } from './receiptAssistant';
import { commandEvents } from './aiCommandCalendar';
import {
  getCalendarEvents, getEventCountries, getEventWallets, getEventCashFlows, getAllPaymentMethods, getAllAccounts,
  getPaymentMethodUsage, deletePaymentMethod, addEventCashFlow, chargeCardWallet, deleteEventCashFlow, CASH_METHOD,
} from './dbManager';
import { isValidDateStr, todayStr } from './dateUtils';

const KRW = 'KRW';
const NOTE_MAX = 100;
const CARD_MAX = 30;
const fmt = (v, cur) => (cur === KRW ? won(v) : `${Number(Number(v).toFixed(2)).toLocaleString('ko-KR')} ${cur}`);
const tripCurrencies = (db, id) => [...new Set(getEventCountries(db, id)
  .map(c => String(c.currency || '').trim().toUpperCase()).filter(c => c && c !== KRW))];
const tripCards = (db, id) => [...new Set(getEventWallets(db, id).filter(w => w.wallet).map(w => w.wallet))];

/** 지시문 앞부분 — 여행 일정마다 통화와 충전 카드 이름 (일정 번호는 [일정 목록]과 같다) */
export function tripCashPromptLines(db, today) {
  const trips = commandEvents(db, today).filter(ev => isTripEvent(db, ev));
  if (!trips.length) return [];
  return [
    '[여행 지갑 — 일정 번호: 통화, 충전 카드]',
    ...trips.map((ev) => {
      const cards = tripCards(db, ev.id);
      return `${ev.id}: ${tripCurrencies(db, ev.id).join(', ') || '통화 없음'}${cards.length ? ` / 충전 카드 ${cards.join(', ')}` : ''}`;
    }),
  ];
}

/** 고를 여행 — target.event_id, 말하지 않았으면 오늘이 그 기간인 여행이 하나일 때 그것 */
function tripOf(db, a, today) {
  const trips = getCalendarEvents(db).filter(ev => isTripEvent(db, ev));
  const id = Math.round(n(a.target?.event_id));
  if (id) return trips.find(ev => ev.id === id) || null;
  const now = trips.filter(ev => ev.date_from && ev.date_from <= today && (ev.date_to || ev.date_from) >= today);
  return now.length === 1 ? now[0] : null;
}
const NO_TRIP = '어느 여행인지 찾지 못했어요 — 여행 일정 이름을 함께 말해 주세요';

/** 통화 — 말한 ISO 코드, 말하지 않았으면 여행의 외화가 하나일 때 그것. 모르면 '' */
function currencyOf(db, ev, raw) {
  const said = s(raw).toUpperCase();
  if (said) return /^[A-Z]{3}$/.test(said) ? said : '';
  const curs = tripCurrencies(db, ev.id);
  return curs.length === 1 ? curs[0] : '';
}

/** 외화 금액(소수 2자리까지) — 0보다 커야 */
function foreignOf(a) {
  const v = Number(n(a.changes?.foreign_amount).toFixed(2));
  return v > 0 ? v : 0;
}

function dateOf(a, today) {
  const date = s(a.changes?.date) || today;
  return isValidDateStr(date) ? date : '';
}

/** 계좌 — target.account_id를 말했으면 쓰는 계좌 중 그것, 아니면 null. 없는 번호면 false */
function accountOf(db, a) {
  const id = Math.round(n(a.target?.account_id));
  if (!id) return null;
  return getAllAccounts(db).find(x => x.id === id) || false;
}

const cashWalletOf = (db, eventId, currency) =>
  getEventWallets(db, eventId).find(w => !w.wallet && w.currency === currency) || null;

const FLOW_FIELDS = ['date', 'currency', 'amount', 'wallet'];
const sameFlow = (f, row) => !!f && FLOW_FIELDS.every(k => String(f[k] ?? '') === String(row[k] ?? ''));
const flowById = (db, eventId, id) => getEventCashFlows(db, eventId).find(f => f.id === id) || null;
const tripExists = (db, id) => getCalendarEvents(db).some(ev => ev.id === id && isTripEvent(db, ev));

// ── 환전·출금 기록 ────────────────────────────────────────────────

function planCashAdd(db, a, step, today = todayStr()) {
  const ev = tripOf(db, a, today);
  if (!ev) return fail(step, NO_TRIP);
  const currency = currencyOf(db, ev, a.setting?.value);
  if (!currency) return fail(step, `어느 통화인지 알 수 없어요 — 엔화·달러처럼 함께 말해 주세요`);
  if (currency === KRW) return fail(step, '원화는 환전 기록 대상이 아니에요 — 외화를 받은 것만 적어요');
  const title = `${ev.title} 환전·출금 기록`;
  const qty = foreignOf(a);
  if (!qty) return fail({ ...step, title }, `받은 ${currency} 금액을 확인해 주세요`);
  const krw = Math.round(n(a.changes?.amount));
  if (!(krw > 0)) return fail({ ...step, title }, `낸 원화를 함께 말해 주세요 (예: ${currency} ${qty.toLocaleString('ko-KR')} 환전, 원화 얼마)`);
  const date = dateOf(a, today);
  if (!date) return fail({ ...step, title }, `날짜(${s(a.changes?.date)})를 알 수 없어요`);
  const acc = accountOf(db, a);
  if (acc === false) return fail({ ...step, title }, '어느 계좌인지 찾지 못했어요 — 계좌 이름을 다시 말해 주세요');

  const row = {
    event_id: ev.id, date, type: 'exchange', currency, amount: qty, krw_cost: krw,
    account_id: acc ? acc.id : null, note: s(a.changes?.detail).slice(0, NOTE_MAX), wallet: '',
  };
  const lines = [
    `${dayText(date, today)} · 받은 ${fmt(qty, currency)} · 낸 원화 ${won(krw)} (1 ${currency} = ${(krw / qty).toFixed(2)}원)`,
    '지출이 아니라 현금 지갑으로 옮긴 것이에요 — 가계부 거래는 만들지 않고, 여행의 환율을 이 기록으로 맞춰요',
  ];
  if (acc) lines.push(`'${acc.name}' 계좌에서 출금으로도 적어요`);
  return { ...step, title: `${title} — ${fmt(qty, currency)}`, lines, data: { row } };
}

function runCashAdd(db, d) {
  if (!tripExists(db, d.row.event_id)) return null;
  if (d.row.account_id && !getAllAccounts(db).some(x => x.id === d.row.account_id)) return null;
  return { id: addEventCashFlow(db, d.row), row: d.row };
}

/** 되돌리기 — 적은 그대로일 때만 지운다(함께 적은 계좌 출금도 deleteEventCashFlow가 지운다) */
function undoCashAdd(db, r) {
  if (!sameFlow(flowById(db, r.row.event_id, r.id), r.row)) return false;
  deleteEventCashFlow(db, r.id);
  return true;
}

// ── 교통카드 충전 ────────────────────────────────────────────────

function planCardCharge(db, a, step, today = todayStr()) {
  const ev = tripOf(db, a, today);
  if (!ev) return fail(step, NO_TRIP);
  const card = s(a.setting?.name).slice(0, CARD_MAX);
  if (!card) return fail(step, '어느 카드에 충전했는지 알 수 없어요 (예: ICOCA, 교통카드)');
  if (card === CASH_METHOD) return fail(step, "'현금'은 충전 카드 이름으로 쓸 수 없어요");
  const title = `${card} 충전`;
  const currency = currencyOf(db, ev, a.setting?.value);
  if (!currency) return fail({ ...step, title }, '어느 통화로 충전했는지 알 수 없어요 — 엔화·원화처럼 함께 말해 주세요');
  const qty = foreignOf(a);
  if (!qty) return fail({ ...step, title }, `충전한 ${currency === KRW ? '금액' : currency + ' 금액'}을 확인해 주세요`);
  const date = dateOf(a, today);
  if (!date) return fail({ ...step, title }, `날짜(${s(a.changes?.date)})를 알 수 없어요`);

  const exists = getAllPaymentMethods(db).some(m => m.name === card);
  const lines = [`${ev.title} · ${dayText(date, today)} · ${card}에 ${fmt(qty, currency)}`];
  const warnings = [];
  let source = s(a.setting?.key) === 'cash' ? 'cash' : 'krw';
  let krw = Math.max(0, Math.round(n(a.changes?.amount)));
  let account = null;

  if (source === 'cash') {
    const cash = cashWalletOf(db, ev.id, currency);
    if (cash && cash.balance + 0.005 < qty) {
      return fail({ ...step, title }, `이 여행에 남은 ${currency} 현금(${fmt(cash.balance, currency)})보다 많이 충전할 수 없어요 — 빠진 환전·출금이 있으면 먼저 적어 주세요`);
    }
    if (cash) {
      lines.push(`이 여행의 현금에서 옮겨요 — 남은 현금 ${fmt(cash.balance, currency)} → ${fmt(cash.balance - qty, currency)}`);
      krw = 0;
    } else {
      // 현금 지갑을 기록하지 않는 여행 — 현금은 그대로 두고 카드 잔액만 적는다
      source = 'krw';
      krw = 0;
      warnings.push(`기록된 ${currency} 현금이 없어 현금 지갑에서는 빼지 않고 카드 잔액만 적어요`);
    }
  } else {
    const acc = accountOf(db, a);
    if (acc === false) return fail({ ...step, title }, '어느 계좌인지 찾지 못했어요 — 계좌 이름을 다시 말해 주세요');
    account = krw > 0 ? acc : null;
    lines.push(krw > 0 ? `낸 원화 ${won(krw)}${account ? ` · '${account.name}' 계좌에서 출금으로도 적어요` : ''}` : '낸 원화는 적지 않아요 — 카드 잔액의 원화 가치는 여행 환율로 셉니다');
  }
  lines.push(`충전은 지출이 아니에요 — 이 카드로 낸 교통비를 거래로 넣으면(결제수단 '${card}') 카드 잔액에서 빠져요`);
  if (!exists) warnings.push(`결제수단에 '${card}'이(가) 없어 새로 만들어요`);

  const opts = {
    event_id: ev.id, date, currency, amount: qty, card, create_card: !exists, source,
    krw_cost: source === 'krw' ? krw : 0, account_id: account ? account.id : null,
    note: s(a.changes?.detail).slice(0, NOTE_MAX),
  };
  return { ...step, title: `${title} — ${fmt(qty, currency)}`, lines, warnings, data: { opts } };
}

function runCardCharge(db, d) {
  const o = d.opts;
  if (!tripExists(db, o.event_id)) return null;
  // 그사이 화면에서 바뀌어 막힐 상태면 하지 않는다 — 던지면 같은 요청의 다른 단계까지 되돌아간다
  const exists = getAllPaymentMethods(db).some(m => m.name === o.card);
  if (!exists && !o.create_card) return null;
  if (o.source === 'cash') {
    const cash = cashWalletOf(db, o.event_id, o.currency);
    if (!cash || cash.balance + 0.005 < o.amount) return null;
  }
  if (o.account_id && !getAllAccounts(db).some(x => x.id === o.account_id)) return null;
  const res = chargeCardWallet(db, o);
  return { inId: res.inId, opts: o, created: !exists };
}

/** 되돌리기 — 충전 기록이 그대로일 때만(현금 쪽 짝·계좌 출금도 함께), 새로 만든 결제수단은 아무 데서도 안 쓰면 지운다 */
function undoCardCharge(db, r) {
  const o = r.opts;
  const row = { date: o.date, currency: o.currency, amount: o.amount, wallet: o.card };
  if (!sameFlow(flowById(db, o.event_id, r.inId), row)) return false;
  deleteEventCashFlow(db, r.inId);
  if (r.created) {
    const m = getAllPaymentMethods(db).find(x => x.name === o.card);
    if (m && Object.values(getPaymentMethodUsage(db, m.name)).every(v => v === 0)) deletePaymentMethod(db, m.id);
  }
  return true;
}

export const TRIP_CASH_ACTIONS = {
  trip_cash_add: {
    auto: false,
    help: '- trip_cash_add: 여행 현금 환전·출금 기록 — 지출이 아님 (target.event_id 여행 일정 번호(지금 여행 중이면 0), setting.value 통화 JPY·USD 등, changes.foreign_amount 받은 외화, changes.amount 낸 원화, changes.date, 출금 계좌를 말했으면 target.account_id) — "엔화 3만엔 환전 27만원"',
    plan: planCashAdd,
    run: runCashAdd,
    undo: undoCashAdd,
  },
  trip_card_charge: {
    auto: false,
    help: '- trip_card_charge: 여행에서 쓰는 교통카드(ICOCA·Suica 등) 충전 — 지출이 아님 (target.event_id 여행 일정 번호(지금 여행 중이면 0), setting.name 카드 이름([여행 지갑]의 충전 카드나 결제수단 표기 그대로, 없으면 말한 이름), setting.value 통화, changes.foreign_amount 충전 금액, setting.key 이 여행 현금으로 충전했으면 cash 아니면 krw, changes.amount krw일 때 낸 원화(모르면 0), changes.date) — "ICOCA 2000엔 현금으로 충전"',
    plan: planCardCharge,
    run: runCardCharge,
    undo: undoCardCharge,
  },
};
