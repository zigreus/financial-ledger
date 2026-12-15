/**
 * @vitest-environment jsdom
 */
// AI 명령 — 여행 환전·출금 기록과 교통카드 충전 (I-076)
import initSqlJs from 'sql.js/dist/sql-asm.js';
import * as M from '../dbManager';
import { looksLikeCommand, buildCommandPrompt, planAction, runPlan, undoPlan, ACTION_TYPES } from '../aiCommand';
import { todayStr, addDays } from '../dateUtils';

const TODAY = todayStr();
let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });
beforeEach(() => { window.localStorage.clear(); });

function makeDb() {
  const { db } = M.createDatabase(SQL, null);
  db.run('DELETE FROM payment_methods');
  db.run("INSERT INTO payment_methods (name, sort_order) VALUES ('현금', 1),('신한카드', 2)");
  // 지금 여행 중인 일정 — 일정을 말하지 않아도 이 여행으로 고른다
  const trip = M.addCalendarEvent(db, { title: '히로시마', date_from: addDays(TODAY, -2), date_to: TODAY, event_type: 'trip' });
  M.addEventCountry(db, trip, '일본', 'JPY', 8.23);
  return { db, trip };
}
const act = (type, { target = {}, changes = {}, setting = {} } = {}) => ({
  type, summary: '',
  target: { date_from: '', date_to: '', keyword: '', amount: 0, category: '', sub_category: '', payment_method: '', member: '', which: 'all', recurring_id: 0, ...target },
  changes: { date: '', amount: 0, detail: '', category: '', payment_method: '', member: '', day_of_month: 0, month_of_year: 0, ...changes },
  setting: { key: '', value: '', month: '', name: '', parent: '', ...setting },
});
const plan = (db, a) => planAction(db, a, TODAY);
const one = (db, a) => {
  const step = plan(db, a);
  expect(step.error).toBe('');
  return { step, ...runPlan(db, [step]) };
};
const view = ws => ws.map(w => [w.method, w.currency, Math.round(w.balance * 100) / 100]);

describe('명령으로 읽는 말과 지시문', () => {
  test.each([
    '엔화 3만엔 환전했어 27만원', 'ICOCA 2000엔 현금으로 충전', '교통카드 3000엔 충전', '현금 인출 2만엔 18만원',
    '스이카에 1000엔 충전했어', '2000엔 충전 이코카', '3000엔 충전했어',
  ])('%s → 명령', t => expect(looksLikeCommand(t)).toBe(true));
  test.each([
    '전철 230엔 ICOCA', '스타벅스 4500 추가해 줘', '전기차 충전 12000원 현대카드', '현대카드 전기차 충전 15000', '폰 충전기 2만원',
  ])('%s → 새 거래(말로 입력)', t => expect(looksLikeCommand(t)).toBe(false));

  test('할 일 종류에 있고, 여행 지갑 줄에는 통화와 충전 카드 이름만 — 잔액·금액은 보내지 않는다', () => {
    const { db, trip } = makeDb();
    expect(ACTION_TYPES).toEqual(expect.arrayContaining(['trip_cash_add', 'trip_card_charge']));
    M.addEventCashFlow(db, { event_id: trip, date: TODAY, type: 'exchange', currency: 'JPY', amount: 12345, krw_cost: 111111 });
    M.chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 2000, card: 'ICOCA', create_card: true, source: 'cash' });
    const p = buildCommandPrompt(db, 'ICOCA 1000엔 충전', TODAY);
    expect(p).toContain(`${trip}: JPY / 충전 카드 ICOCA`);
    expect(p).toContain('trip_card_charge');
    expect(p).not.toMatch(/12,?345|10,?345|111,?111/);
    expect(p).not.toContain('여행 정산·환전 기록');
  });
});

describe('환전·출금 기록 (trip_cash_add)', () => {
  test('지금 여행에 받은 엔화와 낸 원화를 적고, 되돌리면 지운다 — 늘 확인받는다', () => {
    const { db, trip } = makeDb();
    const { step, records } = one(db, act('trip_cash_add', { setting: { value: 'JPY' }, changes: { foreign_amount: 30000, amount: 270000 } }));
    expect(step.auto).toBe(false);
    expect(step.title).toBe('히로시마 환전·출금 기록 — 30,000 JPY');
    expect(step.lines[0]).toContain('1 JPY = 9.00원');
    expect(view(M.getEventWallets(db, trip))).toEqual([['현금', 'JPY', 30000]]);
    expect(M.getEventCountries(db, trip)[0].exchange_rate).toBe(9);

    expect(undoPlan(db, records).undone).toBe(1);
    expect(M.getEventWallets(db, trip)).toEqual([]);
  });

  test('통화를 말하지 않아도 여행의 외화가 하나면 그것, 계좌를 말하면 출금도 적는다', () => {
    const { db, trip } = makeDb();
    const acc = M.addAccount(db, { name: '생활비', current_balance: 0, balance_date: TODAY });
    one(db, act('trip_cash_add', { target: { event_id: trip, account_id: acc }, changes: { foreign_amount: 10000, amount: 90000 } }));
    expect(M.getAccountTransactions(db, acc).map(t => [t.type, t.amount])).toEqual([['expense', 90000]]);
  });

  test('막는 경우 — 여행을 모름, 원화, 받은 금액·낸 원화 없음', () => {
    const { db } = makeDb();
    M.addCalendarEvent(db, { title: '도쿄', date_from: addDays(TODAY, -1), date_to: addDays(TODAY, 1), event_type: 'trip' });
    expect(plan(db, act('trip_cash_add', { setting: { value: 'JPY' }, changes: { foreign_amount: 100, amount: 900 } })).error).toContain('어느 여행인지');
    const { db: d2, trip } = makeDb();
    const at = changes => plan(d2, act('trip_cash_add', { target: { event_id: trip }, setting: { value: 'JPY' }, changes })).error;
    expect(plan(d2, act('trip_cash_add', { target: { event_id: trip }, setting: { value: 'KRW' }, changes: { foreign_amount: 1, amount: 1 } })).error).toContain('원화는');
    expect(at({ foreign_amount: 0, amount: 90000 })).toContain('받은 JPY');
    expect(at({ foreign_amount: 10000, amount: 0 })).toContain('낸 원화');
  });

  test('그사이 화면에서 그 기록을 지우거나 고쳤으면 되돌리기가 건드리지 않는다', () => {
    const { db, trip } = makeDb();
    const { records } = one(db, act('trip_cash_add', { setting: { value: 'JPY' }, changes: { foreign_amount: 30000, amount: 270000 } }));
    const id = M.getEventCashFlows(db, trip)[0].id;
    M.deleteEventCashFlow(db, id);
    M.addEventCashFlow(db, { event_id: trip, date: TODAY, type: 'exchange', currency: 'JPY', amount: 20000, krw_cost: 180000 });
    expect(undoPlan(db, records).undone).toBe(0);
    expect(view(M.getEventWallets(db, trip))).toEqual([['현금', 'JPY', 20000]]);
  });
});

describe('교통카드 충전 (trip_card_charge)', () => {
  test('현금으로 충전 — 현금이 줄고, 새 카드는 결제수단으로 만들며, 되돌리면 그 결제수단도 지운다', () => {
    const { db, trip } = makeDb();
    M.addEventCashFlow(db, { event_id: trip, date: TODAY, type: 'exchange', currency: 'JPY', amount: 10000, krw_cost: 90000 });
    const { step, records } = one(db, act('trip_card_charge', { setting: { name: 'ICOCA', key: 'cash' }, changes: { foreign_amount: 2000 } }));
    expect(step.auto).toBe(false);
    expect(step.lines.join('\n')).toContain('남은 현금 10,000 JPY → 8,000 JPY');
    expect(step.warnings).toEqual(["결제수단에 'ICOCA'이(가) 없어 새로 만들어요"]);
    expect(view(M.getEventWallets(db, trip))).toEqual([['현금', 'JPY', 8000], ['ICOCA', 'JPY', 2000]]);
    expect(M.getPaymentMethods(db)).toContain('ICOCA');

    expect(undoPlan(db, records).undone).toBe(1);
    expect(view(M.getEventWallets(db, trip))).toEqual([['현금', 'JPY', 10000]]);
    expect(M.getPaymentMethods(db)).not.toContain('ICOCA');
  });

  test('되돌려도 그사이 그 카드로 거래를 넣었으면 결제수단은 남긴다', () => {
    const { db, trip } = makeDb();
    const { records } = one(db, act('trip_card_charge', { setting: { name: 'ICOCA', value: 'JPY' }, changes: { foreign_amount: 2000 } }));
    M.addTransaction(db, { payment_method: 'ICOCA', date: TODAY, budget_category: '여행', detail: '전철', amount: 1900, event_id: trip, foreign_amounts: { JPY: 230 } });
    expect(undoPlan(db, records).undone).toBe(1);
    expect(M.getPaymentMethods(db)).toContain('ICOCA');
  });

  test('기록된 현금이 없으면 현금에서 빼지 않고 카드 잔액만 적는다고 알린다', () => {
    const { db, trip } = makeDb();
    M.addPaymentMethod(db, 'ICOCA');
    const { step } = one(db, act('trip_card_charge', { setting: { name: 'ICOCA', key: 'cash' }, changes: { foreign_amount: 2000 } }));
    expect(step.warnings).toEqual(['기록된 JPY 현금이 없어 현금 지갑에서는 빼지 않고 카드 잔액만 적어요']);
    expect(view(M.getEventWallets(db, trip))).toEqual([['ICOCA', 'JPY', 2000]]);
  });

  test('남은 현금보다 많으면 막는다, 카드 이름·금액이 없거나 현금이라는 이름도 막는다', () => {
    const { db, trip } = makeDb();
    M.addEventCashFlow(db, { event_id: trip, date: TODAY, type: 'exchange', currency: 'JPY', amount: 1000, krw_cost: 9000 });
    const err = (setting, changes) => plan(db, act('trip_card_charge', { setting, changes })).error;
    expect(err({ name: 'ICOCA', key: 'cash' }, { foreign_amount: 2000 })).toContain('남은 JPY 현금(1,000 JPY)보다');
    expect(err({ name: '' }, { foreign_amount: 2000 })).toContain('어느 카드');
    expect(err({ name: '현금' }, { foreign_amount: 2000 })).toContain("'현금'");
    expect(err({ name: 'ICOCA' }, { foreign_amount: 0 })).toContain('충전한 JPY 금액');
  });

  test('그사이 현금이 줄어 모자라게 되면 실행하지 않는다(건너뜀)', () => {
    const { db, trip } = makeDb();
    M.addEventCashFlow(db, { event_id: trip, date: TODAY, type: 'exchange', currency: 'JPY', amount: 3000, krw_cost: 27000 });
    const step = plan(db, act('trip_card_charge', { setting: { name: 'ICOCA', key: 'cash' }, changes: { foreign_amount: 2000 } }));
    M.addTransaction(db, { payment_method: '현금', date: TODAY, budget_category: '여행', detail: '라멘', amount: 9000, event_id: trip, foreign_amounts: { JPY: 1500 } });
    const res = runPlan(db, [step]);
    expect(res.skipped).toBe(1);
    expect(M.getPaymentMethods(db)).not.toContain('ICOCA');
  });
});
