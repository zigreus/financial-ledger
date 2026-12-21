/**
 * @vitest-environment jsdom
 */
// AI 명령으로 앱의 설정·목록·일정·계좌를 바꾸고 되돌린다 (I-068)
import initSqlJs from 'sql.js/dist/sql-asm.js';
import * as M from '../dbManager';
import { looksLikeCommand, buildCommandPrompt, buildPlan, planAction, runPlan, undoPlan, ACTION_TYPES } from '../aiCommand';
import { getDeviceMember, setDeviceMember } from '../deviceMember';
import { getHideOnOpen } from '../displayPrefs';
import { todayStr, addDays } from '../dateUtils';

const TODAY = todayStr(); // 계좌 잔액은 실제 오늘을 기준으로 센다
let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });
beforeEach(() => { window.localStorage.clear(); });

function makeDb() {
  const { db } = M.createDatabase(SQL, null);
  db.run('DELETE FROM payment_methods');
  db.run("INSERT INTO payment_methods (name, sort_order) VALUES ('현금', 1),('신한카드', 2)");
  db.run('DELETE FROM budget_categories'); db.run('DELETE FROM sub_categories');
  db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('식비', 1),('생활', 2),('여행', 3)");
  db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('식비','점심',1),('식비','커피',2),('생활','구독',1),('여행','식사',1)");
  M.addMember(db, '엄마');
  return db;
}
const tx = (db, o) => M.addTransaction(db, {
  payment_method: '신한카드', date: TODAY, budget_category: '식비', sub_category: '커피', detail: '스타벅스', amount: 4500, ...o,
});
const act = (type, { target = {}, changes = {}, setting = {} } = {}) => ({
  type, summary: '',
  target: { date_from: '', date_to: '', keyword: '', amount: 0, category: '', sub_category: '', payment_method: '', member: '', which: 'all', recurring_id: 0, ...target },
  changes: { date: '', amount: 0, detail: '', category: '', payment_method: '', member: '', day_of_month: 0, month_of_year: 0, ...changes },
  setting: { key: '', value: '', month: '', name: '', parent: '', ...setting },
});
const plan = (db, a) => planAction(db, a, TODAY);
const run = (db, ...steps) => runPlan(db, steps);
const one = (db, a) => {
  const step = plan(db, a);
  expect(step.error).toBe('');
  return { step, ...run(db, step) };
};

describe('명령으로 읽는 말과 지시문', () => {
  test.each([
    '국민은행 잔액 300만원으로 해 줘', '식비 카테고리 숨겨 줘', '스타벅스 즐겨찾기로 만들어 줘', '오사카 여행 엔화 환율 9.5',
    '월급 25일 300만원 국민은행에 입금', '신한카드 할인율 1%', '이 기기 사용자 엄마로', '연말정산에 병원은 의료비로',
  ])('%s → 명령', t => expect(looksLikeCommand(t)).toBe(true));
  test.each(['스타벅스 4500 추가해 줘', '이디야 4000 할인 500 현대카드', '관리비 20만원 계좌이체', '월세 50만원 계좌 이체로 냄'])('%s → 새 거래(말로 입력)', t => expect(looksLikeCommand(t)).toBe(false));

  test('계좌·고정 입출금은 이름·날짜만, 잔액·금액은 보내지 않는다', () => {
    const db = makeDb();
    const acc = M.addAccount(db, { name: '국민 월급통장', current_balance: 7654321, balance_date: TODAY, is_default: 1 });
    M.addRecurringItem(db, { account_id: acc, name: '월급', type: 'income', day_of_month: 25, fixed_amount: 3456789 });
    M.addFavorite(db, { name: '아아', payment_method: '현금', budget_category: '식비', sub_category: '커피', amount: 2000 });
    const ev = M.addCalendarEvent(db, { title: '제주 여행', date_from: TODAY, event_type: 'trip' });
    const p = buildCommandPrompt(db, '잔액 알려 줘', TODAY);
    expect(p).toContain(`${acc}: 국민 월급통장 (기본 계좌)`);
    expect(p).toMatch(/\d+: 월급 \(매월 25일, 입금\)/);
    expect(p).toMatch(/\d+: 아아/);
    expect(p).toContain(`${ev}: 제주 여행 (${TODAY}, 여행)`);
    expect(p).toContain('calendar_unit: 달력 금액 단위 (만원)');
    expect(p).not.toMatch(/7,?654,?321|3,?456,?789/);
    ['list_rename', 'event_delete', 'account_item_add', 'app_setting', 'discount_rule_add'].forEach(k => expect(ACTION_TYPES).toContain(k));
  });
});

describe('목록 정리', () => {
  test('카테고리 이름 바꾸기 — 거래도 함께, 확인받고, 되돌린다', () => {
    const db = makeDb();
    tx(db, {});
    const step = plan(db, act('list_rename', { setting: { key: 'category', name: '식비', value: '먹거리' } }));
    expect(step).toMatchObject({ ok: true, auto: false, lines: ['거래 1건의 카테고리 이름도 함께 바뀌어요'] });
    const { records } = run(db, step);
    expect(M.getTransactions(db)[0].budget_category).toBe('먹거리');
    expect(undoPlan(db, records)).toEqual({ undone: 1, kept: 0 });
    expect(M.getBudgetCategories(db)).toContain('식비');
    expect(M.getTransactions(db)[0].budget_category).toBe('식비');
    expect(plan(db, act('list_rename', { setting: { key: 'category', name: '식비', value: '생활' } })).error).toContain('이미 있어요');
    expect(plan(db, act('list_rename', { setting: { key: 'payment_method', name: '현금', value: '캐시' } })).error).toContain('바꿀 수 없어요');
  });

  test('구성원 이름을 바꾸면 이 기기 사용자도 새 이름으로 — 되돌리면 다시', () => {
    const db = makeDb();
    setDeviceMember('엄마');
    const { records } = one(db, act('list_rename', { setting: { key: 'member', name: '엄마', value: '어머니' } }));
    expect(getDeviceMember()).toBe('어머니');
    undoPlan(db, records);
    expect([M.getMemberNames(db), getDeviceMember()]).toEqual([['엄마'], '엄마']);
  });

  test('숨기기는 바로 하고 되돌린다 — 이미 숨긴 것은 막는다', () => {
    const db = makeDb();
    const { step, records } = one(db, act('list_hide', { setting: { key: 'payment_method', name: '신한카드', value: 'on' } }));
    expect(step.auto).toBe(true);
    expect(M.getPaymentMethods(db)).not.toContain('신한카드');
    expect(plan(db, act('list_hide', { setting: { key: 'payment_method', name: '신한카드', value: 'on' } })).error).toContain('이미 숨겨져');
    undoPlan(db, records);
    expect(M.getPaymentMethods(db)).toContain('신한카드');
    // 세부카테고리는 카테고리를 말하지 않아도 이름이 하나뿐이면 찾는다
    one(db, act('list_hide', { setting: { key: 'sub_category', name: '구독', value: '숨기기' } }));
    expect(M.getSubCategories(db, '생활')).toEqual([]);
  });

  test('지우기는 쓰는 곳이 없을 때만 — 되살리면 순서·연말정산 분류·세부카테고리·여행 기본 카테고리까지', () => {
    const db = makeDb();
    tx(db, {});
    expect(plan(db, act('list_delete', { setting: { key: 'category', name: '식비' } })).error).toContain('쓰고 있어요');
    M.addPaymentMethod(db, '카카오페이');
    M.setPaymentMethodTaxType(db, '카카오페이', 'debit');
    const sortBefore = M.getAllPaymentMethods(db).find(m => m.name === '카카오페이').sort_order;
    M.setSetting(db, 'trip_default_category', '여행');
    const pay = plan(db, act('list_delete', { setting: { key: 'payment_method', name: '카카오페이' } }));
    const cat = plan(db, act('list_delete', { setting: { key: 'category', name: '여행' } }));
    expect([pay.auto, cat.lines]).toEqual([false, ['그 아래 세부카테고리 1개도 함께 지워요']]);
    const { records } = run(db, pay, cat);
    expect(M.getAllPaymentMethods(db).map(m => m.name)).not.toContain('카카오페이');
    expect([M.getBudgetCategories(db), M.getTripDefaultCategory(db)]).toEqual([['식비', '생활'], '']);
    expect(undoPlan(db, records)).toEqual({ undone: 2, kept: 0 });
    const back = M.getAllPaymentMethods(db).find(m => m.name === '카카오페이');
    expect(back.sort_order).toBe(sortBefore);
    expect(M.getTaxClassification(db).methods.find(m => m.name === '카카오페이').taxType).toBe('debit');
    expect([M.getSubCategories(db, '여행'), M.getTripDefaultCategory(db)]).toEqual([['식사'], '여행']);
  });

  test('일정 유형 만들기·연말정산 분류 — 기능이 꺼져 있으면 함께 켜고, 되돌리면 함께 끈다', () => {
    const db = makeDb();
    const { records: typeRec } = one(db, act('add_event_type', { setting: { name: '반려동물' } }));
    expect(M.getCalendarEventTypes(db).map(t => t.label)).toContain('반려동물');
    undoPlan(db, typeRec);
    expect(M.getCalendarEventTypes(db).map(t => t.label)).not.toContain('반려동물');
    const step = plan(db, act('tax_tag', { setting: { key: 'payment_method', name: '신한카드', value: '신용카드' } }));
    expect(step.lines).toEqual(["'연말정산 참고 합계' 선택 기능도 켜요"]);
    const { records } = run(db, step);
    expect([M.isTaxSummaryEnabled(db), M.getTaxClassification(db).methods.find(m => m.name === '신한카드').taxType]).toEqual([true, 'credit']);
    undoPlan(db, records);
    expect([M.isTaxSummaryEnabled(db), M.getTaxClassification(db).methods.find(m => m.name === '신한카드').taxType]).toEqual([false, '']);
    expect(plan(db, act('tax_tag', { setting: { key: 'category', name: '식비', value: '로또' } })).ok).toBe(false);
  });

  test('즐겨찾기 만들기·지우기 — 되살리면 쓴 횟수도', () => {
    const db = makeDb();
    const { records } = one(db, act('favorite_add', { setting: { name: '아아' }, changes: { detail: '아이스 아메리카노', amount: 2000, category: '식비 > 커피', payment_method: '현금' } }));
    const fav = M.getFavorites(db)[0];
    expect(fav).toMatchObject({ name: '아아', detail: '아이스 아메리카노', amount: 2000, sub_category: '커피' });
    undoPlan(db, records);
    expect(M.getFavorites(db)).toEqual([]);
    M.addFavorite(db, { name: '김밥', payment_method: '현금', budget_category: '식비', sub_category: '점심', amount: 3000 });
    const id = M.getFavorites(db)[0].id;
    M.recordFavoriteUse(db, id);
    const { records: del } = one(db, act('favorite_delete', { target: { item_id: id } }));
    expect(M.getFavorites(db)).toEqual([]);
    undoPlan(db, del);
    expect(M.getFavorites(db)[0]).toMatchObject({ name: '김밥', use_count: 1 });
  });

  test('할인 규칙 더하기는 앞으로의 거래에 쓰이고, 지우기는 맞는 규칙만 — 둘 다 되돌린다', () => {
    const db = makeDb();
    const { step, records } = one(db, act('discount_rule_add', { target: { payment_method: '신한카드' }, changes: { percent: 10, category: '식비 > 커피' }, setting: { name: '스타벅스' } }));
    expect(step.title).toBe("할인 규칙 더하기 — 신한카드: 식비 > 커피 · '스타벅스' 10% 할인");
    const rules = M.getDiscountRules(db, '신한카드');
    expect(M.evaluateDiscountRule(rules, '식비', '커피', 5000, '스타벅스 라떼')).toBe(500);
    expect(plan(db, act('discount_rule_add', { target: { payment_method: '신한카드' }, changes: { percent: 10, category: '식비 > 커피' }, setting: { name: '스타벅스' } })).error).toContain('이미 있어요');
    expect(undoPlan(db, records)).toEqual({ undone: 1, kept: 0 });
    expect(M.getDiscountRules(db, '신한카드')).toEqual([]);
    run(db, step);
    M.addDiscountRule(db, { payment_method_name: '신한카드', rule_type: 'fixed', value: 1000 });
    const del = plan(db, act('discount_rule_delete', { target: { payment_method: '신한카드' }, setting: { name: '스타벅스' } }));
    expect([del.auto, del.lines]).toEqual([false, ["신한카드: 식비 > 커피 · '스타벅스' 10% 할인"]]);
    const { records: delRec } = run(db, del);
    expect(M.getDiscountRules(db, '신한카드').map(r => r.rule_type)).toEqual(['fixed']);
    undoPlan(db, delRec);
    expect(M.getDiscountRules(db, '신한카드').map(r => r.rule_type).sort()).toEqual(['fixed', 'percent']);
  });
});

describe('일정', () => {
  test('고치기 — 이름·날짜·유형, 거래가 있으면 확인받고, 되돌린다', () => {
    const db = makeDb();
    const id = M.addCalendarEvent(db, { title: '모임', date_from: '2026-11-20', event_type: 'general', note: '메모' });
    const step = plan(db, act('event_update', { target: { event_id: id }, changes: { date: '2026-11-21' }, setting: { name: '동창 모임', key: 'occasion' } }));
    expect(step).toMatchObject({ ok: true, auto: true });
    const { records } = run(db, step);
    expect(M.getCalendarEvents(db)[0]).toMatchObject({ title: '동창 모임', date_from: '2026-11-21', event_type: 'occasion', note: '메모' });
    undoPlan(db, records);
    expect(M.getCalendarEvents(db)[0]).toMatchObject({ title: '모임', date_from: '2026-11-20', event_type: 'general' });
    tx(db, { event_id: id });
    expect(plan(db, act('event_update', { target: { event_id: id }, setting: { name: '송년회' } })).auto).toBe(false);
    expect(plan(db, act('event_update', { target: { event_id: id }, changes: { date: '2026-11-22', date_to: '2026-11-21' } })).error).toContain('앞이에요');
    expect(plan(db, act('event_update', { target: { event_id: 999 }, setting: { name: 'x' } })).error).toContain('찾지 못했어요');
  });

  test('지우기 — 거래는 남기고, 되돌리면 나라·환율과 거래 연결까지 / 환전 기록이 있으면 막는다', () => {
    const db = makeDb();
    const id = M.addCalendarEvent(db, { title: '오사카 여행', date_from: '2026-12-24', date_to: '2026-12-27', event_type: 'trip' });
    M.addEventCountry(db, id, '일본', 'JPY', 9.5);
    const txId = tx(db, { event_id: id });
    const step = plan(db, act('event_delete', { target: { event_id: id } }));
    expect(step.auto).toBe(false);
    expect(step.lines).toContain('이 일정에 넣은 거래 1건은 남기고 일정 연결만 풀어요');
    const { records } = run(db, step);
    expect([M.getCalendarEvents(db), M.getTransactions(db)[0].event_id]).toEqual([[], null]);
    undoPlan(db, records);
    const [back] = M.getCalendarEvents(db);
    expect(back).toMatchObject({ title: '오사카 여행', date_to: '2026-12-27' });
    expect(back.countries).toMatchObject([{ currency: 'JPY', exchange_rate: 9.5 }]);
    expect(M.getTransactions(db).find(t => t.id === txId).event_id).toBe(back.id);
    db.run("INSERT INTO event_cash_flows (event_id, date, currency, amount) VALUES (?, '2026-12-20', 'JPY', 10000)", [back.id]);
    expect(plan(db, act('event_delete', { target: { event_id: back.id } })).error).toContain('캘린더에서');
  });

  test('나라·환율 — 여행 일정에만, 더하고 바꾸고 되돌린다 / 일정을 만들며 함께', () => {
    const db = makeDb();
    const trip = M.addCalendarEvent(db, { title: '도쿄 여행', date_from: '2026-12-24', event_type: 'trip' });
    const party = M.addCalendarEvent(db, { title: '모임', date_from: '2026-12-20', event_type: 'general' });
    expect(plan(db, act('event_country', { target: { event_id: party }, setting: { value: 'JPY' } })).error).toContain('여행 유형');
    const { records } = one(db, act('event_country', { target: { event_id: trip }, setting: { name: '일본', value: 'jpy' }, changes: { rate: 9.5 } }));
    expect(M.getEventCountries(db, trip)).toMatchObject([{ country: '일본', currency: 'JPY', exchange_rate: 9.5 }]);
    const update = plan(db, act('event_country', { target: { event_id: trip }, setting: { value: 'JPY' }, changes: { rate: 9.1 } }));
    expect(update.lines[0]).toBe('지금: 일본 1 JPY = 9.5원');
    const { records: upd } = run(db, update);
    expect(M.getEventCountries(db, trip)[0].exchange_rate).toBe(9.1);
    undoPlan(db, upd);
    undoPlan(db, records);
    expect(M.getEventCountries(db, trip)).toEqual([]);
    const { records: made } = one(db, act('event_add', { changes: { date: '2027-01-02', date_to: '2027-01-05', rate: 1350 }, setting: { name: '뉴욕 여행', key: 'trip', parent: '미국', value: 'USD' } }));
    const ny = M.getCalendarEvents(db).find(e => e.title === '뉴욕 여행');
    expect(ny.countries).toMatchObject([{ country: '미국', currency: 'USD', exchange_rate: 1350 }]);
    expect(undoPlan(db, made)).toEqual({ undone: 1, kept: 0 });
  });
});

describe('거래 — 일정·할인', () => {
  test('일정에 넣고 빼기, 할인 정하기 — 외화·분할 거래는 화면에서, 할인이 금액보다 크면 막는다', () => {
    const db = makeDb();
    const ev = M.addCalendarEvent(db, { title: '엄마 생신', date_from: TODAY, event_type: 'occasion' });
    tx(db, { detail: '케이크', amount: 30000 });
    tx(db, { detail: '케이크', amount: 1200, foreign_amounts: { JPY: 1200 } });
    const step = plan(db, act('tx_update', { target: { keyword: '케이크' }, changes: { event_id: ev, discount: 3000 } }));
    expect(step.title).toBe("거래 1건 고치기 — 일정 '엄마 생신', 할인 3,000원");
    expect(step.warnings).toHaveLength(1);
    const { records } = run(db, step);
    const cake = M.getTransactions(db).find(t => t.amount === 30000);
    expect([cake.event_id, cake.discount_amount]).toEqual([ev, 3000]);
    // 그 일정의 거래로 찾기 ("엄마 생신에 얼마 썼어?")
    const q = plan(db, act('tx_query', { target: { event_id: ev } }));
    expect(q.title).toBe("오늘까지 · 일정 '엄마 생신' — 1건 · 순지출 27,000원");
    expect(q.answer).toBe("'엄마 생신' 거래는 1건, 모두 27,000원이에요.");
    undoPlan(db, records);
    expect(M.getTransactions(db).find(t => t.amount === 30000)).toMatchObject({ event_id: null, discount_amount: 0 });
    expect(plan(db, act('tx_update', { target: { amount: 30000 }, changes: { discount: 40000 } })).error).toBe('고칠 수 있는 거래가 없어요');
    one(db, act('tx_update', { target: { amount: 30000 }, changes: { event_id: ev } }));
    one(db, act('tx_update', { target: { amount: 30000 }, changes: { event_id: -1 } }));
    expect(M.getTransactions(db).find(t => t.amount === 30000).event_id).toBeNull();
  });
});

describe('계좌', () => {
  test('계좌 만들기 — 잔액·기본 계좌, 되돌리면 지우고 앞의 기본 계좌로', () => {
    const db = makeDb();
    const first = M.addAccount(db, { name: '국민', is_default: 1 });
    const { records } = one(db, act('account_add', { setting: { name: '카카오뱅크', value: 'default' }, changes: { balance: '1500000' } }));
    expect(M.getDefaultAccount(db)).toMatchObject({ name: '카카오뱅크', current_balance: 1500000, balance_date: TODAY });
    undoPlan(db, records);
    expect([M.getAllAccounts(db).map(a => a.name), M.getDefaultAccount(db).id]).toEqual([['국민'], first]);
  });

  test('지금 잔액 맞추기 — 오늘 내역을 빼고 기준 잔액을 두어 화면에 그 금액이 보인다, 되돌린다', () => {
    const db = makeDb();
    const id = M.addAccount(db, { name: '국민', current_balance: 1000000, balance_date: addDays(TODAY, -10) });
    M.addAccountTransaction(db, { account_id: id, date: TODAY, type: 'expense', amount: 20000, description: '점심' });
    const shown = () => M.getAccount(db, id).current_balance + (M.getAccountsActualBalances(db)[id] || 0);
    expect(shown()).toBe(980000);
    const step = plan(db, act('account_update', { target: { account_id: id }, changes: { balance: '1,500,000', threshold: 300000 }, setting: { value: 'income_on' } }));
    expect(step.lines[0]).toBe('지금 잔액 980,000원 → 1,500,000원 (오늘 기준, 앞으로의 예정 내역은 그대로)');
    const { records } = run(db, step);
    expect([shown(), M.getAccount(db, id).danger_threshold, M.getAccount(db, id).count_income]).toEqual([1500000, 300000, 1]);
    undoPlan(db, records);
    expect([shown(), M.getAccount(db, id).danger_threshold, M.getAccount(db, id).count_income]).toEqual([980000, 0, null]);
    expect(plan(db, act('account_update', { target: { account_id: id }, changes: { balance: '약 백만' } })).error).toContain('잔액');
  });

  test('입출금 기록은 확인받고, 되돌리면 지운다', () => {
    const db = makeDb();
    const id = M.addAccount(db, { name: '국민' });
    const step = plan(db, act('account_tx_add', { target: { account_id: id }, setting: { value: 'income' }, changes: { amount: 100000, detail: '용돈' } }));
    expect(step).toMatchObject({ auto: false, title: '계좌 입금 기록 — 국민 100,000원' });
    const { records } = run(db, step);
    expect(M.getAccountTransactions(db, id)).toMatchObject([{ date: TODAY, type: 'income', amount: 100000, description: '용돈' }]);
    undoPlan(db, records);
    expect(M.getAccountTransactions(db, id)).toEqual([]);
    expect(plan(db, act('account_tx_add', { target: { account_id: id }, changes: { amount: 1000 } })).error).toContain('입금인지 출금인지');
  });

  test('고정 입출금 — 만들면 바로 예정 내역을, 되돌리면 그 내역까지 / 고치기·지우기와 되돌리기', () => {
    const db = makeDb();
    const id = M.addAccount(db, { name: '국민' });
    const { records } = one(db, act('account_item_add', { target: { account_id: id }, setting: { name: '월급', value: '입금' }, changes: { day_of_month: 25, amount: 3000000 } }));
    const itemId = M.getRecurringItems(db, id)[0].id;
    const auto = () => M.getAccountTransactions(db, id).filter(t => t.recurring_item_id === itemId);
    expect(auto()).toHaveLength(3);
    expect(auto().every(t => t.amount === 3000000 && t.type === 'income')).toBe(true);
    undoPlan(db, records);
    expect([M.getRecurringItems(db, id), M.getAccountTransactions(db, id)]).toEqual([[], []]);

    one(db, act('account_item_add', { target: { account_id: id }, setting: { name: '월세', value: 'expense' }, changes: { day_of_month: 5, amount: 500000 } }));
    const rent = M.getRecurringItems(db, id)[0];
    const upd = plan(db, act('account_item_update', { target: { item_id: rent.id }, changes: { amount: 550000 } }));
    expect(upd.auto).toBe(false);
    const { records: updRec } = run(db, upd);
    expect(M.getRecurringItems(db, id)[0].fixed_amount).toBe(550000);
    undoPlan(db, updRec);
    expect(M.getRecurringItems(db, id)[0].fixed_amount).toBe(500000);
    const { records: delRec } = one(db, act('account_item_delete', { target: { item_id: rent.id } }));
    expect(M.getRecurringItems(db, id)).toEqual([]);
    undoPlan(db, delRec);
    expect(M.getRecurringItems(db, id)).toMatchObject([{ name: '월세', fixed_amount: 500000 }]);
    M.updateRecurringItem(db, rent.id, { ...rent, amount_type: 'auto', auto_payment_method: '신한카드' });
    expect(plan(db, act('account_item_update', { target: { item_id: rent.id }, changes: { amount: 1000 } })).error).toContain('카드 결제액');
  });
});

describe('설정', () => {
  test('가계부 설정 — 키·이름·켜기 말로, 이미 그 값이면 막고, 되돌린다', () => {
    const db = makeDb();
    const { records } = one(db, act('app_setting', { setting: { key: 'calendar_unit', value: 'k' } }));
    expect(M.getSetting(db, 'calendar_mini_amount_unit')).toBe('k');
    one(db, act('app_setting', { setting: { key: 'goal_mobile', value: '끄기' } }));
    expect(M.getSetting(db, 'show_goal_display_mobile')).toBe('0');
    expect(M.getTripDefaultCategory(db)).toBe('여행');
    one(db, act('app_setting', { setting: { key: 'trip_category', value: '없음' } }));
    expect(M.getTripDefaultCategory(db)).toBe('');
    expect(plan(db, act('app_setting', { setting: { key: 'calendar_unit', value: '만원' } })).ok).toBe(true);
    expect(plan(db, act('app_setting', { setting: { key: 'calendar_unit', value: 'k' } })).error).toContain('이미');
    undoPlan(db, records);
    expect(M.getSetting(db, 'calendar_mini_amount_unit')).toBe('만');
  });

  test('구독 표시 — 기능이 꺼져 있으면 함께 켜고 되돌리면 끈다', () => {
    const db = makeDb();
    const r = M.addRecurringTransaction(db, { payment_method: '신한카드', budget_category: '생활', sub_category: '구독', detail: '넷플릭스', amount: 13500, day_of_month: 5 });
    const { records } = one(db, act('recurring_subscription', { target: { recurring_id: r }, setting: { value: 'on' } }));
    expect([M.isSubscriptionsEnabled(db), !!M.getRecurringTransactions(db)[0].is_subscription]).toEqual([true, true]);
    undoPlan(db, records);
    expect([M.isSubscriptionsEnabled(db), !!M.getRecurringTransactions(db)[0].is_subscription]).toEqual([false, false]);
  });

  test('이 기기 사용자·열 때 가리기는 이 기기에만 — DB는 바꾸지 않는다', () => {
    const db = makeDb();
    const { records, dbChanged } = run(db,
      plan(db, act('display', { setting: { key: 'member', value: '엄마' } })),
      plan(db, act('display', { setting: { key: 'hide', value: '켜기' } })));
    expect([getDeviceMember(), getHideOnOpen(), dbChanged]).toEqual(['엄마', true, false]);
    undoPlan(db, records);
    expect([getDeviceMember(), getHideOnOpen()]).toEqual(['', false]);
    expect(plan(db, act('display', { setting: { key: 'member', value: '삼촌' } })).ok).toBe(false);
  });

  test('한 요청의 여러 가지 — 바로 해도 되는 것만이면 바로, 확인할 것이 섞이면 확인', () => {
    const db = makeDb();
    const auto = buildPlan(db, { actions: [
      act('list_hide', { setting: { key: 'category', name: '생활', value: 'on' } }),
      act('app_setting', { setting: { key: 'calendar_click', value: 'transaction' } }),
    ], entries: [] }, TODAY);
    expect(auto.auto).toBe(true);
    const mixed = buildPlan(db, { actions: [
      act('list_hide', { setting: { key: 'category', name: '생활', value: 'on' } }),
      act('list_rename', { setting: { key: 'category', name: '식비', value: '먹거리' } }),
    ], entries: [] }, TODAY);
    expect(mixed.auto).toBe(false);
  });
});

describe('리뷰 반영 — 조용히 틀리거나 빠지지 않게', () => {
  test('이름 바꾸기를 먼저 말해도 같은 이름을 쓰는 다른 단계가 빠지지 않는다 (이름은 맨 뒤에 바꾼다)', () => {
    const db = makeDb();
    const p = buildPlan(db, { actions: [
      act('list_rename', { setting: { key: 'category', name: '식비', value: '먹거리' } }),
      act('list_hide', { setting: { key: 'category', name: '식비', value: 'on' } }),
    ], entries: [] }, TODAY);
    const { records, skipped } = runPlan(db, p.steps);
    expect(skipped).toBe(0);
    expect(M.getAllBudgetCategories(db).find(c => c.name === '먹거리').is_hidden).toBe(1);
    expect(undoPlan(db, records)).toEqual({ undone: 2, kept: 0 });
    expect(M.getBudgetCategories(db)).toContain('식비');
  });

  test('빈 값은 "없애기"가 아니라 모름 — 연말정산 분류·여행 자동 카테고리·이 기기 사용자를 지우지 않는다', () => {
    const db = makeDb();
    M.setPaymentMethodTaxType(db, '신한카드', 'credit');
    setDeviceMember('엄마');
    expect(plan(db, act('tax_tag', { setting: { key: 'payment_method', name: '신한카드', value: '' } })).ok).toBe(false);
    expect(plan(db, act('app_setting', { setting: { key: 'trip_category', value: '' } })).ok).toBe(false);
    expect(plan(db, act('display', { setting: { key: 'member', value: '' } })).ok).toBe(false);
    expect(plan(db, act('tax_tag', { setting: { key: 'payment_method', name: '신한카드', value: '없음' } })).ok).toBe(true);
  });

  test('일정의 시작일만 말하면 기간을 지켜 옮기고, 기간이 줄면 확인받는다', () => {
    const db = makeDb();
    const id = M.addCalendarEvent(db, { title: '제주 여행', date_from: '2026-12-24', date_to: '2026-12-27', event_type: 'trip' });
    const moved = plan(db, act('event_update', { target: { event_id: id }, changes: { date: '2026-12-26' } }));
    expect([moved.auto, moved.data.after.date_from, moved.data.after.date_to]).toEqual([true, '2026-12-26', '2026-12-29']);
    const shorter = plan(db, act('event_update', { target: { event_id: id }, changes: { date: '2026-12-24', date_to: '2026-12-25' } }));
    expect([shorter.auto, shorter.lines.includes('일정 기간이 짧아져요')]).toEqual([false, true]);
  });

  test('고친 뒤 캘린더에서 숨긴 일정은 되돌리기가 숨김을 풀지 않는다', () => {
    const db = makeDb();
    const id = M.addCalendarEvent(db, { title: '모임', date_from: '2026-11-20', event_type: 'general' });
    const { records } = one(db, act('event_update', { target: { event_id: id }, setting: { name: '동창 모임' } }));
    const ev = M.getCalendarEvents(db)[0];
    M.updateCalendarEvent(db, id, { ...ev, is_hidden: 1 });
    expect(undoPlan(db, records)).toEqual({ undone: 0, kept: 1 });
    expect(M.getCalendarEvents(db, { includeHidden: true })[0]).toMatchObject({ title: '동창 모임', is_hidden: 1 });
  });

  test('잔액을 바꾸는 계좌 고치기는 확인받고, 만든 뒤 고친 계좌는 되돌리기가 지우지 않는다', () => {
    const db = makeDb();
    const id = M.addAccount(db, { name: '국민', current_balance: 500000, balance_date: TODAY });
    expect(plan(db, act('account_update', { target: { account_id: id }, changes: { balance: '0' } }))).toMatchObject({ ok: true, auto: false });
    expect(plan(db, act('account_update', { target: { account_id: id }, changes: { threshold: 100000 } })).auto).toBe(true);
    const { records } = one(db, act('account_add', { setting: { name: '토스' } }));
    const toss = M.getAllAccounts(db).find(a => a.name === '토스');
    M.updateAccount(db, toss.id, { ...toss, name: '토스뱅크' });
    expect(undoPlan(db, records)).toEqual({ undone: 0, kept: 1 });
    expect(M.getAllAccounts(db).map(a => a.name)).toContain('토스뱅크');
  });

  test('이미 그 일정인 거래는 일정을 바꿀 것으로 보지 않는다 — 외화 거래도 다른 칸은 고친다 / 즐겨찾기 지우기는 확인받는다', () => {
    const db = makeDb();
    const ev = M.addCalendarEvent(db, { title: '도쿄 여행', date_from: TODAY, event_type: 'trip' });
    tx(db, { detail: '라멘', amount: 9500, event_id: ev, foreign_amounts: { JPY: 1000 } });
    const step = plan(db, act('tx_update', { target: { event_id: ev }, changes: { event_id: ev, member: '엄마' } }));
    expect([step.ok, step.warnings]).toEqual([true, []]);
    run(db, step);
    expect(M.getTransactions(db)[0]).toMatchObject({ member: '엄마', event_id: ev });
    M.addFavorite(db, { name: '김밥', payment_method: '현금', budget_category: '식비', sub_category: '점심' });
    expect(plan(db, act('favorite_delete', { target: { item_id: M.getFavorites(db)[0].id } })).auto).toBe(false);
  });

  test('할인 규칙의 최소 결제 금액, 할인율과 금액을 함께 말하면 막는다', () => {
    const db = makeDb();
    const { step } = one(db, act('discount_rule_add', { target: { payment_method: '신한카드' }, changes: { percent: 5, min_amount: 10000 } }));
    expect(step.title).toBe('할인 규칙 더하기 — 신한카드: 모든 결제 5% 할인 (10,000원 이상)');
    expect(M.evaluateDiscountRule(M.getDiscountRules(db, '신한카드'), '식비', '점심', 9000)).toBe(0);
    expect(plan(db, act('discount_rule_add', { target: { payment_method: '현금' }, changes: { percent: 5, amount: 1000 } })).error).toContain('하나만');
  });
});
