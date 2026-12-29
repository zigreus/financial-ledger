/**
 * 가계부 질문의 자료 (I-082) — 조회용 사본의 값이 앱의 셈과 같은지, 넣지 않을 것이 없는지, AI의 조회문이 읽기만 하는지
 */
import initSqlJs from 'sql.js/dist/sql-asm.js';
import * as M from '../dbManager';
import { buildAskData } from '../askData';
import { LookupError, MAX_ROWS, checkSql, createCopy, runLookup } from '../askCopy';

const TODAY = '2026-06-15';
let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });

const tx = (over = {}) => ({
  date: '2026-06-03', payment_method: '카드', budget_category: '식비', sub_category: '외식', detail: '김밥', amount: 10000, ...over,
});

function ledger() {
  const { db } = M.createDatabase(SQL, null);
  M.addTransaction(db, tx({ amount: 10000, discount_amount: 1000 }));
  M.addTransaction(db, tx({ date: '2026-05-10', detail: '스시', amount: 40000, member: '엄마' }));
  M.addTransaction(db, tx({ date: '2026-06-20', budget_category: '교통', sub_category: '대중교통', detail: '버스', amount: 1500 }));
  return { db };
}
const ask = (db, sql, options) => {
  const copy = createCopy(db.constructor, buildAskData(db, TODAY).tables);
  try { return runLookup(copy, sql, options); } finally { copy.close(); }
};
const rows = (db, sql) => ask(db, sql).rows;
const fails = (db, sql, options) => {
  try { ask(db, sql, options); } catch (e) { return e; }
  throw new Error('막히지 않았습니다');
};

describe('조회용 사본의 값', () => {
  test('거래는 순지출로, 오늘 뒤는 표시해서', () => {
    const { db } = ledger();
    expect(rows(db, 'SELECT date, month, weekday, amount, gross, discount, is_future FROM tx ORDER BY date')).toEqual([
      ['2026-05-10', '2026-05', '일', '40000', '40000', '0', '0'],
      ['2026-06-03', '2026-06', '수', '9000', '10000', '1000', '0'],
      ['2026-06-20', '2026-06', '토', '1500', '1500', '0', '1'],
    ]);
    expect(rows(db, "SELECT member FROM tx WHERE detail='스시'")).toEqual([['엄마']]);
  });

  test('나눠 낸 결제는 pay_id로 한 번', () => {
    const { db } = ledger();
    db.run("INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount, split_group_id) VALUES ('2026-06-05','카드','식비','외식','회식',10000,77),('2026-06-05','현금','식비','외식','회식',5000,77)");
    expect(rows(db, "SELECT COUNT(*), COUNT(DISTINCT pay_id), SUM(amount) FROM tx WHERE detail='회식'")).toEqual([['2', '1', '15000']]);
  });

  test('외화는 통화와 금액, 통화가 여럿이면 금액을 비운다', () => {
    const { db } = ledger();
    M.addTransaction(db, tx({ detail: '라멘', foreign_amounts: { JPY: 1200 } }));
    db.run("INSERT INTO transactions (date, payment_method, budget_category, detail, amount, foreign_amounts) VALUES ('2026-06-05','카드','식비','섞임',10000,'{\"JPY\":100,\"USD\":2}')");
    expect(rows(db, "SELECT detail, currency, foreign_amount FROM tx WHERE currency <> '' ORDER BY detail")).toEqual([
      ['라멘', 'JPY', '1200'], ['섞임', 'JPY, USD', ''],
    ]);
  });

  test('목표는 앱의 목표와 그 달 지출', () => {
    const { db } = ledger();
    M.setMonthlyGoal(db, '2026-06', 500000);
    expect(rows(db, "SELECT goal, spent, left_amount FROM goal WHERE month='2026-06'")).toEqual([['500000', '10500', '489500']]);
  });

  test('계좌 잔액은 앱의 잔액, 계좌번호·메모는 어디에도 없다', () => {
    const { db } = ledger();
    const id = M.addAccount(db, { name: '생활비', bank: '하나', account_number: '123-456-789', current_balance: 1000000, balance_date: '2026-06-01', danger_threshold: 100000, note: '비밀메모' })
      ?? M.getAllAccounts(db)[0].id;
    M.addAccountTransaction(db, { account_id: id, date: '2026-06-02', type: 'expense', description: '이체', amount: 200000 });
    const data = buildAskData(db, TODAY);
    const sums = M.getAccountsActualBalances(db);
    const real = Number(M.getAllAccounts(db)[0].current_balance) + (sums[id] || 0);
    expect(rows(db, 'SELECT name, balance FROM account')).toEqual([['생활비', String(real)]]);
    expect(rows(db, "SELECT description, amount, type, is_future FROM account_flow WHERE description='이체'")).toEqual([['이체', '200000', '출금', '0']]);
    const all = JSON.stringify(data);
    expect(all).toContain('생활비');
    expect(all).not.toContain('123-456-789');
    expect(all).not.toContain('비밀메모');
  });

  test('정기지출의 다음 날과 한 달 금액', () => {
    const { db } = ledger();
    M.addRecurringTransaction(db, { payment_method: '카드', budget_category: '구독', sub_category: '', detail: '넷플릭스', amount: 17000, frequency: 'monthly', day_of_month: 10 });
    M.addRecurringTransaction(db, { payment_method: '카드', budget_category: '보험', sub_category: '', detail: '자동차보험', amount: 600000, frequency: 'annual', day_of_month: 0, month_of_year: 2 });
    expect(rows(db, 'SELECT name, frequency, day, next_date, monthly_amount FROM recurring ORDER BY name')).toEqual([
      ['넷플릭스', '매월', '10일', '2026-07-10', '17000'],
      ['자동차보험', '매년', '2월 말일', '2027-02-28', '50000'],
    ]);
  });

  test('일정: 쓴 돈·나라, 반복은 날마다 한 줄에 쓴 돈은 비움', () => {
    const { db } = ledger();
    const trip = M.addCalendarEvent(db, { title: '도쿄', date_from: '2026-04-01', date_to: '2026-04-03', event_type: 'trip' });
    M.addEventCountry(db, trip, '일본', 'JPY', 9);
    M.addTransaction(db, tx({ date: '2026-04-02', amount: 30000, event_id: trip }));
    M.addCalendarEvent(db, { title: '수영', date_from: '2026-06-02', date_to: '2026-06-02', event_type: 'daily', repeat_rule: JSON.stringify({ freq: 'weekly', interval: 1, weekdays: [2] }) });
    expect(rows(db, "SELECT days, countries, spent FROM event WHERE title='도쿄'")).toEqual([['3', '일본', '30000']]);
    const swim = rows(db, "SELECT date_from, spent, repeat FROM event WHERE title='수영' AND date_from <= '2026-06-16' ORDER BY date_from");
    expect(swim.map(r => r[0])).toEqual(['2026-06-02', '2026-06-09', '2026-06-16']);
    expect(swim[0][1]).toBe('');
    expect(swim[0][2]).toContain('매주');
    expect(rows(db, "SELECT event, SUM(amount) FROM tx WHERE event_id IS NOT NULL GROUP BY event")).toEqual([['도쿄', '30000']]);
  });

  test('할인율은 %로', () => {
    const { db } = ledger();
    M.addDiscountRule(db, { payment_method_name: '카드', rule_type: 'percent', value: 0.015, min_amount: 0 });
    M.addPaymentMethod(db, '카드');
    expect(rows(db, 'SELECT method, value, unit FROM discount_rule')).toEqual([['카드', '1.5', '%']]);
  });

  test('선택 기능의 표는 켜 둔 때만', () => {
    const { db } = ledger();
    const names = () => buildAskData(db, TODAY).tables.map(t => t.name);
    expect(names()).not.toContain('budget');
    expect(buildAskData(db, TODAY).features).toContain('카테고리별 예산 꺼짐');
    M.setCategoryBudgetEnabled(db, true);
    M.addBudgetCategory(db, '식비');
    M.setDefaultCategoryBudget(db, '식비', 300000, '2026-06');
    expect(names()).toContain('budget');
    expect(buildAskData(db, TODAY).features).toContain('카테고리별 예산 켜짐');
    expect(rows(db, "SELECT budget, spent, left_amount FROM budget WHERE month='2026-06' AND category='식비'")).toEqual([['300000', '9000', '291000']]);
  });

  test('빈 가계부도 물어볼 수 있다', () => {
    const { db } = M.createDatabase(SQL, null);
    expect(rows(db, 'SELECT COUNT(*) FROM tx')).toEqual([['0']]);
  });
});

test('공휴일은 어느 해까지 있는지 알린다', () => {
  const { db } = ledger();
  expect(buildAskData(db, TODAY).tables.find(t => t.name === 'holiday').about).toMatch(/\d{4}~\d{4}년만 있다/);
});

describe('조회는 읽기만', () => {
  test('가계부에는 변경 기록도, 바뀐 것도 없다', () => {
    const { db } = ledger();
    const run = vi.fn(db.run.bind(db));
    db.run = run;
    const before = db.exec('SELECT * FROM transactions');
    ask(db, 'SELECT * FROM tx');
    expect(run).not.toHaveBeenCalled();
    expect(db.exec('SELECT * FROM transactions')).toEqual(before);
  });

  test.each([
    'DELETE FROM tx', 'UPDATE tx SET amount=0', 'DROP TABLE tx', 'PRAGMA query_only=OFF', "ATTACH 'x' AS y", '',
    'SELECT 1; DELETE FROM tx', '/* x */ DELETE FROM tx', "SELECT load_extension('x')", 'SELECT randomblob(1000000000)',
    "SELECT printf('%999999999d', 1)", "SELECT format('%*d', 999999999, 1)", "SELECT printf('%' || '9999999d', 1)", 'SELECT printf(detail, 1) FROM tx',
    'SELECT "randomblob"(1000000000)', 'SELECT [zeroblob](1000000000)', "SELECT 1 /* ' */; DELETE FROM tx --'",
  ])('막는다: %s', (sql) => { expect(() => checkSql(sql)).toThrow(LookupError); });

  test('너무 긴 조회문은 막는다', () => {
    expect(() => checkSql(`SELECT '${'가'.repeat(5000)}'`)).toThrow('너무 깁니다');
  });

  test('WITH로 시작하는 쓰기도 막는다', () => {
    const { db } = ledger();
    expect(fails(db, 'WITH a AS (SELECT 1) DELETE FROM tx')).toBeInstanceOf(LookupError);
  });

  test('끝의 ;와 값 안의 ;는 괜찮다', () => {
    const { db } = ledger();
    expect(rows(db, "SELECT COUNT(*) FROM tx WHERE detail <> 'a;b';")).toEqual([['3']]);
  });

  test.each([
    ["SELECT '김밥'", '김밥'], ['SELECT 1 AS "합계";', '1'], ["SELECT 'a--b' -- 끝", 'a--b'], ['SELECT 7 /* ; */ ;; ', '7'],
    ["SELECT printf('%.1f', 2.25) WHERE '%2024%' <> ''", '2.3'], ["SELECT 'DELETE; it''s'", "DELETE; it's"], ['SELECT 3 AS [a;b]', '3'],
  ])('값·이름·끝의 주석은 그대로 둔다: %s', (sql, value) => {
    const { db } = ledger();
    expect(rows(db, sql)).toEqual([[value]]);
  });

  test('재귀와 표끼리 곱하는 큰 조회는 실행하기 전에 막는다', () => {
    const { db } = ledger();
    expect(fails(db, 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT COUNT(*) FROM c').message).toContain('재귀');
    db.run('BEGIN');
    for (let i = 0; i < 6000; i += 1) db.run("INSERT INTO transactions (date, payment_method, budget_category, detail, amount) VALUES ('2026-01-01','카드','식비','x',?)", [i]);
    db.run('COMMIT');
    const copy = createCopy(db.constructor, buildAskData(db, TODAY).tables);   // 큰 사본은 한 번만 만든다
    const blocked = (sql) => {
      try { runLookup(copy, sql); } catch (e) { return e.message; }
      throw new Error('막히지 않았습니다');
    };
    expect(blocked('SELECT COUNT(*) FROM tx a, tx b WHERE a.amount < b.amount')).toContain('너무 많습니다');
    expect(blocked('SELECT a.date, (SELECT COUNT(*) FROM tx b WHERE b.amount < a.amount) FROM tx a')).toContain('너무 많습니다');
    // 별칭을 감추거나 다르게 이어도 — JOIN을 별칭으로 읽거나, 이름을 따옴표로 감싸거나
    ['SELECT COUNT(*) FROM tx JOIN tx b ON tx.amount < b.amount', 'SELECT COUNT(*) FROM "tx" AS "a b", "tx" c WHERE "a b".amount < c.amount',
      'SELECT COUNT(*) FROM tx a, (SELECT * FROM tx b) c WHERE a.amount < c.amount',
    ].forEach(sql => expect(blocked(sql)).toContain('너무 많습니다'));
    expect(blocked('SELECT group_concat(detail) OVER (ORDER BY date) FROM tx')).toContain('OVER');
    expect(blocked("SELECT replace(replace(replace('a','a','aa'),'a','aa'),'a','aa')")).toContain('replace');
    // 두 칸을 견주어 잇는 것, 달마다 모은 뒤 잇는 것은 괜찮다
    expect(runLookup(copy, `WITH m AS (SELECT month, SUM(amount) AS s FROM tx GROUP BY month)
      SELECT a.month, a.s - b.s FROM m a JOIN m b ON b.month = '2026-05' WHERE a.month = '2026-06'`).rows).toEqual([['2026-06', '-29500']]);
    expect(runLookup(copy, 'SELECT COUNT(*) FROM tx a JOIN tx b ON b.amount = a.amount AND b.detail = a.detail').rows).toEqual([['6003']]);
    copy.close();
  });

  test('일꾼에서는 재귀·긴 조회를 막지 않는다 — 오래 걸리면 일꾼을 멈춘다', () => {
    const { db } = ledger();
    const days = "WITH RECURSIVE d(x) AS (SELECT '2026-06-01' UNION ALL SELECT date(x, '+1 day') FROM d WHERE x < '2026-06-05') SELECT COUNT(*) FROM d";
    expect(ask(db, days, { guarded: true }).rows).toEqual([['5']]);
    expect(fails(db, 'DELETE FROM tx', { guarded: true })).toBeInstanceOf(LookupError);
    expect(fails(db, 'WITH a AS (SELECT 1) DELETE FROM tx', { guarded: true })).toBeInstanceOf(LookupError);
  });

  test('줄이 많으면 앞부분만, 더 있다고 알린다', () => {
    const { db } = ledger();
    for (let i = 0; i < 100; i += 1) M.addTransaction(db, tx({ detail: `가게${i}` }));
    const r = ask(db, 'SELECT detail FROM tx');
    expect(r.rowCount).toBe(MAX_ROWS);
    expect(r.more).toBe(true);
    expect(ask(db, 'SELECT detail FROM tx LIMIT 5').more).toBe(false);
  });

  test('틀린 조회문은 AI가 고칠 수 있게 이유를 준다', () => {
    const { db } = ledger();
    expect(fails(db, 'SELECT nope FROM tx').message).toContain('nope');
  });
});
