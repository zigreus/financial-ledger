/**
 * 가계부 질문 답하기의 자료 (I-082) — 질문할 때마다 가계부에서 답에 쓸 표를 새로 뽑는다. AI의 조회문은 이 표로 만든 '조회용 사본'에서만
 * 돈다(askCopy — 사본과 조회문 검사, askRunner·askWorker — 돌리는 자리).
 *
 *  - 진짜 가계부에는 AI의 조회문이 닿지 않는다. 사본에도 쓸 수 없다(query_only) — 답을 듣고 나면 버린다.
 *  - 표에는 답에 쓸 것만 둔다. 계좌번호·계좌 메모·로그인 정보·AI 키는 처음부터 넣지 않는다.
 *  - 금액은 이 앱의 셈으로 미리 풀어 둔다(순지출 = 금액 − 할인, 계좌 잔액 = 기준 잔액 + 그 뒤 입출금, 반복 일정은 날마다 한 줄) —
 *    AI가 앱의 규칙을 짐작하지 않게.
 *  - 선택 기능(예산·월 수지·구독·정산·연말정산)의 표는 켜 두었을 때만 만든다.
 */
import {
  getAccountTransactions, getAccountsActualBalances, getAllAccounts, getAllMonthlyGoals, getBalanceForecast, getBudgetCategories,
  getCalendarEventTypes, getCalendarEvents, getCalendarEventsInRange, getCategoryBudgetStatus, getDiscountRules,
  getEffectiveMonthlyGoal, getEventCashFlows, getEventCountries, getEventWallets, getFavorites, getMemberNames, getMonthlyBalance,
  getPaymentMethods, getRecurringItems, getRecurringTransactions, getSubCategories, getTaxSummary, getTaxYears, getTransactions,
  getTripParticipants, getTripSettlement, isCategoryBudgetEnabled, isMonthlyBalanceEnabled, isSubscriptionsEnabled,
  isTaxSummaryEnabled, isTripSplitEnabled, recurringDiscount,
} from './dbManager';
import { recurringTxDateFor } from './db/recurringDates';
import { addDays, addMonths, parseDateStr } from './dateUtils';
import { describeRepeat } from './eventRepeat';
import { OPTIONAL_FEATURES } from './optionalFeatures';
import HOLIDAYS_BY_YEAR from '../data/holidays';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
export const weekdayOf = d => (isDate(d) ? WEEKDAYS[parseDateStr(d).getDay()] : '');
const net = t => (Number(t.amount) || 0) - (Number(t.discount_amount) || 0);
const text = v => String(v ?? '').trim();
const FORECAST_DAYS = 90;
const BUDGET_MONTHS = 13;   // 예산·월 수지는 달마다 계산해야 해 최근 것만
const BALANCE_MONTHS = 24;

/** 외화 기록 → { currency, amount }. 통화가 여럿이면 이름만 잇고 금액은 비운다(더할 수 없는 수) */
function foreignOf(raw) {
  let map = {};
  try { map = raw ? JSON.parse(raw) || {} : {}; } catch (e) { map = {}; }
  const pairs = Object.entries(map).filter(([, v]) => Number(v));
  if (!pairs.length) return { currency: '', amount: null };
  if (pairs.length > 1) return { currency: pairs.map(([c]) => c).join(', '), amount: null };
  return { currency: pairs[0][0], amount: Number(pairs[0][1]) };
}

const FLOW_LABELS = {
  exchange: '환전/출금', adjust: '정산 조정', refund: '재환전/입금', carryover_out: '이월 나감', carryover_in: '이월 들어옴', close: '지갑 정리',
};
/** 여행 지갑의 흐름 이름 — 충전 카드 지갑은 카드에 맞게 (여행 지갑 화면과 같은 말) */
function flowText(f) {
  if (f.type === 'transfer_in') return f.wallet ? '충전' : '카드 환불';
  if (f.type === 'transfer_out') return f.wallet ? '카드 환불' : '카드 충전';
  if (f.wallet && f.type === 'exchange') return '충전';
  return FLOW_LABELS[f.type] || f.type;
}

const EVENT_COL = ['event', 'TEXT', '여행 이름'];
const EVENT_ID_COL = ['event_id', 'INTEGER', 'event.id'];
const HOLIDAY_YEARS = Object.keys(HOLIDAYS_BY_YEAR).sort();

const RULE_TYPES = { percent: '%', fixed: '원', remainder: '원 단위로 나눈 나머지' };

// ── 뽑는 표 — cols: [이름, 형식, AI에게 보이는 뜻] ─────────────────────

const TABLES = [
  {
    name: 'tx',
    about: '가계부에 적은 지출. 할인·나눠 낸 몫마다 한 줄',
    cols: [
      ['date', 'TEXT', 'YYYY-MM-DD'], ['month', 'TEXT', 'YYYY-MM'], ['weekday', 'TEXT', '일~토'],
      ['category', 'TEXT', '카테고리'], ['sub_category', 'TEXT', '세부카테고리'], ['detail', 'TEXT', '가게·산 것'],
      ['amount', 'INTEGER', '순지출(원, 할인 뺀 값) — 지출 합계는 이것으로'], ['gross', 'INTEGER', '할인 전 금액'], ['discount', 'INTEGER', '할인'],
      ['method', 'TEXT', '결제수단'], ['member', 'TEXT', '누가(비었을 수 있음)'],
      ['event', 'TEXT', '이어진 일정·여행 이름'], ['event_id', 'INTEGER', 'event.id'],
      ['currency', 'TEXT', '외화로 냈으면 통화'], ['foreign_amount', 'REAL', '외화 금액'],
      ['pay_id', 'TEXT', '한 번의 결제 — 나눠 낸 몫끼리 같다. 횟수는 COUNT(DISTINCT pay_id)'],
      ['is_recurring', 'INTEGER', '1=정기지출'], ['is_future', 'INTEGER', '1=오늘 뒤 날짜(미리 적어 둔 것)'],
      ['is_adjustment', 'INTEGER', '1=여행 현금 정리 — 합계에는 넣고, 횟수·평균·가장 큰 것에서는 뺀다'],
    ],
    rows: ({ txs, eventTitle, today }) => txs.map((t) => {
      const f = foreignOf(t.foreign_amounts);
      return [
        t.date, text(t.date).slice(0, 7), weekdayOf(t.date), text(t.budget_category), text(t.sub_category), text(t.detail),
        net(t), Number(t.amount) || 0, Number(t.discount_amount) || 0, text(t.payment_method), text(t.member),
        eventTitle.get(t.event_id) || '', t.event_id ?? null, f.currency, f.amount,
        t.split_group_id ? `s${t.split_group_id}` : `t${t.id}`,
        t.is_recurring ? 1 : 0, t.date > today ? 1 : 0, t.is_cash_adjustment ? 1 : 0,
      ];
    }),
  },
  {
    name: 'goal',
    about: '월 목표금액과 그 달 지출',
    cols: [['month', 'TEXT', 'YYYY-MM'], ['goal', 'INTEGER', '목표(원)'], ['spent', 'INTEGER', '그 달 순지출'], ['left_amount', 'INTEGER', '목표에서 남은 돈(음수=넘음)']],
    rows: ({ db, months, spentByMonth }) => [...new Set([...months, ...Object.keys(getAllMonthlyGoals(db))])].sort()
      .map(m => [m, getEffectiveMonthlyGoal(db, m), spentByMonth.get(m) || 0])
      .filter(r => r[1] > 0).map(r => [...r, r[1] - r[2]]),
  },
  {
    name: 'budget',
    about: `카테고리별 월 예산(최근 ${BUDGET_MONTHS}개월)`,
    on: db => isCategoryBudgetEnabled(db),
    cols: [['month', 'TEXT', 'YYYY-MM'], ['category', 'TEXT', ''], ['budget', 'INTEGER', '예산(원)'], ['spent', 'INTEGER', '쓴 돈'], ['left_amount', 'INTEGER', '남은 돈(음수=넘음)']],
    rows: ({ db, thisMonth }) => recentMonths(thisMonth, BUDGET_MONTHS).flatMap(m => getCategoryBudgetStatus(db, m)
      .filter(b => b.budget > 0).map(b => [m, b.category, b.budget, b.spent, b.budget - b.spent])),
  },
  {
    name: 'balance_month',
    about: `월 수지(최근 ${BALANCE_MONTHS}개월) — 수입은 고른 계좌의 입금`,
    on: db => isMonthlyBalanceEnabled(db),
    cols: [['month', 'TEXT', 'YYYY-MM'], ['income', 'INTEGER', '수입'], ['spent', 'INTEGER', '순지출'], ['left_amount', 'INTEGER', '수입−지출']],
    rows: ({ db, thisMonth, today }) => recentMonths(thisMonth, BALANCE_MONTHS).map((m) => {
      const b = getMonthlyBalance(db, m, today);
      return [m, b.income, b.spend, b.left];
    }).filter(r => r[1] || r[2]),
  },
  {
    name: 'recurring',
    about: '정기지출(다달이·해마다 저절로 적히는 지출)',
    cols: [
      ['name', 'TEXT', '내용'], ['category', 'TEXT', ''], ['sub_category', 'TEXT', ''], ['method', 'TEXT', '결제수단'],
      ['amount', 'INTEGER', '한 번에 내는 순지출'], ['frequency', 'TEXT', '매월 | 매년'], ['day', 'TEXT', '내는 날'],
      ['next_date', 'TEXT', '다음에 내는 날'], ['monthly_amount', 'INTEGER', '한 달로 나눈 금액'], ['is_subscription', 'INTEGER', '1=구독(표시한 것만)'],
    ],
    rows: ({ db, today, thisMonth }) => {
      const subs = isSubscriptionsEnabled(db);
      return getRecurringTransactions(db).map((r) => {
        const amount = (Number(r.amount) || 0) - recurringDiscount(db, r);
        const annual = r.frequency === 'annual';
        const day = Number(r.day_of_month) === 0 ? '말일' : `${r.day_of_month}일`;
        return [
          text(r.detail) || text(r.sub_category) || text(r.budget_category), text(r.budget_category), text(r.sub_category), text(r.payment_method),
          amount, annual ? '매년' : '매월', annual ? `${r.month_of_year}월 ${day}` : day,
          nextRecurringDate(r, today, thisMonth), annual ? Math.round(amount / 12) : amount, subs && r.is_subscription ? 1 : 0,
        ];
      });
    },
  },
  {
    name: 'account',
    about: '계좌',
    cols: [
      ['name', 'TEXT', '계좌 이름'], ['bank', 'TEXT', '은행'], ['balance', 'INTEGER', '지금 잔액(원)'],
      ['danger_threshold', 'INTEGER', '이보다 적으면 위험(0=정하지 않음)'], ['is_default', 'INTEGER', '1=기본 계좌'],
    ],
    rows: ({ accounts }) => accounts.map(a => [text(a.name), text(a.bank), a.balance, Number(a.danger_threshold) || 0, a.is_default ? 1 : 0]),
  },
  {
    name: 'account_flow',
    about: `계좌 입출금 — 지난 기록과 앞으로 ${FORECAST_DAYS}일 예정. 가계부 지출(tx)과는 따로다(카드 대금은 tx의 지출과 겹치므로 더하지 않는다)`,
    cols: [
      ['account', 'TEXT', '계좌 이름'], ['date', 'TEXT', ''], ['month', 'TEXT', ''], ['type', 'TEXT', '입금 | 출금'], ['description', 'TEXT', '내용'],
      ['amount', 'INTEGER', '원'], ['balance_after', 'INTEGER', '예정만: 그 뒤 예상 잔액'], ['is_future', 'INTEGER', '1=예정'], ['is_estimated', 'INTEGER', '1=예상 금액'],
    ],
    rows: ({ db, accounts, today, now }) => accounts.flatMap((a) => {
      const name = text(a.name);
      const kind = t => (t.type === 'income' ? '입금' : '출금');
      const past = getAccountTransactions(db, a.id, { dateTo: today })
        .map(t => [name, t.date, t.date.slice(0, 7), kind(t), text(t.description) || text(t.category), Number(t.amount) || 0, null, 0, 0]);
      const future = (getBalanceForecast(db, a.id, FORECAST_DAYS, now).events || [])
        .map(t => [name, t.date, t.date.slice(0, 7), kind(t), text(t.description), Number(t.amount) || 0, t.balance, 1, t.isEstimated || t.isCardEstimate ? 1 : 0]);
      return [...past, ...future];
    }),
  },
  {
    name: 'account_fixed',
    about: '계좌의 고정 입출금(월급·카드 대금·관리비 등)',
    cols: [['account', 'TEXT', ''], ['name', 'TEXT', ''], ['type', 'TEXT', '입금 | 출금'], ['day', 'TEXT', '날'], ['amount', 'INTEGER', '원(카드 대금처럼 달마다 다르면 비어 있음)'], ['card', 'TEXT', '카드 대금이면 그 결제수단']],
    rows: ({ db, accounts }) => accounts.flatMap(a => getRecurringItems(db, a.id).map(i => [
      text(a.name), text(i.name), i.type === 'income' ? '입금' : '출금', Number(i.day_of_month) === 0 ? '말일' : `${i.day_of_month}일`,
      i.amount_type === 'auto' ? null : Number(i.fixed_amount) || 0, i.amount_type === 'auto' ? text(i.auto_payment_method) : '',
    ])),
  },
  {
    name: 'event',
    about: '일정·여행. 반복 일정은 날마다 한 줄이라(2년 전~1년 뒤) tx와 id로 잇지 말고 tx.event로 모은다',
    cols: [
      ['id', 'INTEGER', ''], ['title', 'TEXT', ''], ['type', 'TEXT', '유형'], ['date_from', 'TEXT', '첫날(비면 날짜 미정)'], ['date_to', 'TEXT', '끝나는 날'],
      ['weekday', 'TEXT', '첫날 요일'], ['days', 'INTEGER', '며칠짜리'], ['countries', 'TEXT', '여행 나라'], ['note', 'TEXT', '메모'], ['repeat', 'TEXT', '반복이면 그 규칙'],
      ['spent', 'INTEGER', '이 일정에 쓴 순지출(반복 일정은 비어 있음)'], ['is_hidden', 'INTEGER', '1=숨긴 일정'],
    ],
    rows: ({ db, events, spentByEvent, today }) => {
      const types = new Map(getCalendarEventTypes(db).map(t => [t.value, t.label]));
      const countries = new Map(events.map(e => [e.id, getEventCountries(db, e.id).map(c => c.country).filter(Boolean).join(', ')]));
      const row = (e, repeat, spent) => {
        const from = isDate(e.date_from) ? e.date_from : '';
        const to = isDate(e.date_to) && e.date_to > from ? e.date_to : from;
        return [
          e.id, text(e.title), types.get(e.event_type) || text(e.event_type), from, to, weekdayOf(from),
          from ? Math.round((parseDateStr(to) - parseDateStr(from)) / 86400000) + 1 : null,
          countries.get(e.id) || '', text(e.note), repeat, spent, e.is_hidden ? 1 : 0,
        ];
      };
      const repeating = new Map(events.filter(e => e.repeat_rule).map(e => [e.id, describeRepeat(e.repeat_rule, e.date_from) || '반복']));
      const single = events.filter(e => !repeating.has(e.id)).map(e => row(e, '', spentByEvent.get(e.id) || 0));
      const hiddenRepeats = events.filter(e => repeating.has(e.id) && e.is_hidden).map(e => row(e, repeating.get(e.id), null));
      const shown = repeating.size
        ? getCalendarEventsInRange(db, addDays(today, -730), addDays(today, 365)).filter(e => repeating.has(e.id)).map(e => row(e, repeating.get(e.id), null))
        : [];
      return [...single, ...hiddenRepeats, ...shown];
    },
  },
  {
    name: 'trip_wallet',
    about: '여행 현금·충전 교통카드의 잔액',
    cols: [EVENT_COL, EVENT_ID_COL, ['wallet', 'TEXT', '현금 또는 카드 이름'], ['currency', 'TEXT', ''], ['inflow', 'REAL', '들어온 돈'], ['spent', 'REAL', '쓴 돈'], ['balance', 'REAL', '남은 돈'], ['avg_rate', 'REAL', '1단위에 든 원화']],
    rows: ({ db, cashEvents }) => cashEvents.flatMap(e => getEventWallets(db, e.id).map(w => [text(e.title), e.id, w.wallet || '현금', w.currency, w.inflow, w.spent, w.balance, w.avgRate || null])),
  },
  {
    name: 'trip_flow',
    about: '여행 환전·충전·정산 기록(지출이 아니라 옮긴 돈)',
    cols: [EVENT_COL, EVENT_ID_COL, ['date', 'TEXT', ''], ['type', 'TEXT', ''], ['wallet', 'TEXT', ''], ['currency', 'TEXT', ''], ['amount', 'REAL', '그 통화로'], ['krw_cost', 'INTEGER', '든 원화'], ['note', 'TEXT', '']],
    rows: ({ db, cashEvents }) => cashEvents.flatMap(e => getEventCashFlows(db, e.id)
      .map(f => [text(e.title), e.id, f.date, flowText(f), f.wallet || '현금', f.currency, f.amount, f.krw_cost || null, text(f.note)])),
  },
  {
    name: 'trip_person',
    about: '여행 일행 정산 — 사람마다',
    on: db => isTripSplitEnabled(db),
    cols: [EVENT_COL, EVENT_ID_COL, ['person', 'TEXT', ''], ['paid', 'INTEGER', '낸 돈'], ['owed', 'INTEGER', '내야 할 몫'], ['balance', 'INTEGER', '양수=받을 돈, 음수=줄 돈']],
    rows: ({ settlements }) => settlements.flatMap(({ id, title, data }) => data.people.map(p => [title, id, p.name, p.paid, p.owed, p.balance])),
  },
  {
    name: 'trip_transfer',
    about: '여행 일행 정산 — 누가 누구에게 얼마',
    on: db => isTripSplitEnabled(db),
    cols: [EVENT_COL, EVENT_ID_COL, ['from_person', 'TEXT', '보내는 사람'], ['to_person', 'TEXT', '받는 사람'], ['amount', 'INTEGER', '원']],
    rows: ({ settlements }) => settlements.flatMap(({ id, title, data }) => data.transfers.map(t => [title, id, t.from, t.to, t.amount])),
  },
  {
    name: 'discount_rule',
    about: '결제수단 할인 규칙',
    cols: [['method', 'TEXT', ''], ['category', 'TEXT', ''], ['sub_category', 'TEXT', ''], ['keyword', 'TEXT', '내용에 든 말'], ['value', 'REAL', '할인 값'], ['unit', 'TEXT', '% | 원 | 원 단위로 나눈 나머지'], ['min_amount', 'INTEGER', '이 금액부터'], ['note', 'TEXT', '']],
    rows: ({ db }) => getPaymentMethods(db).flatMap(m => getDiscountRules(db, m).map(r => [
      m, text(r.budget_category), text(r.sub_category), text(r.detail_keyword),
      r.rule_type === 'percent' ? Math.round(r.value * 1e4) / 100 : r.value, RULE_TYPES[r.rule_type] || r.rule_type, r.min_amount || 0, text(r.note),
    ])),
  },
  {
    name: 'favorite',
    about: '즐겨찾기 거래',
    cols: [['name', 'TEXT', ''], ['category', 'TEXT', ''], ['sub_category', 'TEXT', ''], ['method', 'TEXT', ''], ['amount', 'INTEGER', ''], ['use_count', 'INTEGER', '쓴 횟수']],
    rows: ({ db }) => getFavorites(db).map(f => [text(f.name) || text(f.detail), text(f.budget_category), text(f.sub_category), text(f.payment_method), f.amount, f.use_count || 0]),
  },
  {
    name: 'tax',
    about: '연말정산 참고 합계(할인 전 금액, 외화 제외. 공제액이 아니다)',
    on: db => isTaxSummaryEnabled(db),
    cols: [['year', 'TEXT', 'YYYY'], ['kind', 'TEXT', '결제수단 유형 | 항목'], ['name', 'TEXT', ''], ['amount', 'INTEGER', '원'], ['count', 'INTEGER', '건수']],
    rows: ({ db, today }) => getTaxYears(db, today).flatMap((y) => {
      const t = getTaxSummary(db, y, today);
      return [
        ...t.types.filter(x => x.count).map(x => [String(y), '결제수단 유형', x.label, x.amount, x.count]),
        ...t.tags.map(x => [String(y), '항목', x.tag, x.amount, x.count]),
      ];
    }),
  },
  {
    name: 'holiday',
    about: `한국 공휴일(${HOLIDAY_YEARS[0]}~${HOLIDAY_YEARS[HOLIDAY_YEARS.length - 1]}년만 있다)`,
    cols: [['date', 'TEXT', ''], ['weekday', 'TEXT', ''], ['name', 'TEXT', '']],
    rows: () => Object.values(HOLIDAYS_BY_YEAR).flat().map(h => [h.date, weekdayOf(h.date), h.name]),
  },
];

/** 이번 달까지 최근 n개월 'YYYY-MM' (오래된 것부터) */
const recentMonths = (thisMonth, n) => Array.from({ length: n }, (_, i) => addMonths(thisMonth, i - n + 1));

/** 정기지출을 다음에 내는 날(오늘 포함) */
function nextRecurringDate(r, today, thisMonth) {
  for (let i = 0; i <= 12; i += 1) {
    const ym = addMonths(thisMonth, i);
    if (r.frequency !== 'annual' || Number(ym.slice(5)) === Number(r.month_of_year)) {
      const date = recurringTxDateFor(r, ym);
      if (date >= today) return date;
    }
  }
  return '';
}

/**
 * 가계부 → { tables: [{ name, about, cols, rows, count }], today, features, txCount, firstDate, lastDate, categories, methods, members }.
 * 가계부는 여기서만 읽는다 — 답하는 사이 가계부가 다시 열려도(병합) 이어서 답할 수 있게.
 * 표 하나를 만들지 못하면(예전 가계부 등) 그 표만 빼고 나머지로 답한다 — 거래(tx)를 못 만들면 던진다.
 */
export function buildAskData(db, today) {
  const txs = getTransactions(db, {});
  const events = getCalendarEvents(db, { includeHidden: true });
  const sums = getAccountsActualBalances(db);
  const spentByMonth = new Map();
  const spentByEvent = new Map();
  const add = (map, key, v) => map.set(key, (map.get(key) || 0) + v);
  txs.forEach((t) => {
    add(spentByMonth, text(t.date).slice(0, 7), net(t));
    if (t.event_id) add(spentByEvent, t.event_id, net(t));
  });
  const thisMonth = today.slice(0, 7);
  const ctx = {
    db, today, thisMonth, now: parseDateStr(today), txs, events, spentByMonth, spentByEvent,
    months: [...new Set([...spentByMonth.keys(), thisMonth])].sort(),
    cashEvents: events.filter(e => getEventCashFlows(db, e.id).length),
    eventTitle: new Map(events.map(e => [e.id, text(e.title)])),
    accounts: getAllAccounts(db).map(a => ({ ...a, balance: (Number(a.current_balance) || 0) + (sums[a.id] || 0) })),
    settlements: isTripSplitEnabled(db)
      ? events.filter(e => getTripParticipants(db, e.id).length).map(e => ({ id: e.id, title: text(e.title), data: getTripSettlement(db, e.id) }))
      : [],
  };

  const tables = TABLES.flatMap(({ name, about, cols, on, rows: read }) => {
    try {
      if (on && !on(db)) return [];
      const rows = read(ctx);
      return [{ name, about, cols, rows, count: rows.length }];
    } catch (e) {
      if (name === 'tx') throw e;
      return [];
    }
  });

  // 이름은 목록에 있는 것과 거래에 쓰인 것을 함께 — 숨기거나 지운 이름으로 적은 지난 거래도 찾을 수 있게
  const uniq = list => [...new Set(list.map(text).filter(Boolean))];
  const subs = new Map(getBudgetCategories(db).map(c => [c, new Set(getSubCategories(db, c))]));
  txs.forEach((t) => {
    const c = text(t.budget_category);
    if (!c) return;
    if (!subs.has(c)) subs.set(c, new Set());
    if (text(t.sub_category)) subs.get(c).add(text(t.sub_category));
  });
  const dates = txs.map(t => t.date).filter(isDate).sort();
  return {
    tables, today,
    features: OPTIONAL_FEATURES.map(f => `${f.label} ${f.isOn(db) ? '켜짐' : '꺼짐'}`).join(', '),
    txCount: txs.length, firstDate: dates[0] || '', lastDate: dates[dates.length - 1] || '',
    categories: [...subs].map(([name, set]) => ({ name, subs: [...set] })),
    methods: uniq([...getPaymentMethods(db), ...txs.map(t => t.payment_method)]),
    members: uniq([...getMemberNames(db), ...txs.map(t => t.member)]),
  };
}
