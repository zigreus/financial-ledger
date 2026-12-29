// AI 명령 (I-051) — 말한 요청을 할 일로 검증하고, 실행하고, 되돌린다
import initSqlJs from 'sql.js';
import {
  createDatabase, addTransaction, getTransactions, addRecurringTransaction, getRecurringTransactions,
  getRegistrationLog, getSetting, getMonthlyGoal, isCategoryBudgetEnabled,
  isMonthlyReportEnabled, getBudgetCategories, getSubCategories, getPaymentMethods, getMemberNames, addMember,
  getCalendarEvents, addCalendarEvent, updateCalendarEvent,
} from '../dbManager';
import { analyzeWithAI } from '../aiClient';
import {
  looksLikeCommand, parseCommand, buildCommandPrompt, buildPlan, planAction, findTargetTransactions,
  runPlan, undoPlan, isRunnable, describeRun,
} from '../aiCommand';
import { getHeaderCat, getTheme, nextHeaderCat, setHeaderCat } from '../displayPrefs';

vi.mock('../aiClient', async (importOriginal) => ({ ...(await importOriginal()), analyzeWithAI: vi.fn() }));

const TODAY = '2026-11-10';
const AI = { provider: 'gemini', apiKey: 'k', model: 'gemini-flash-latest' };
let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });
beforeEach(() => { analyzeWithAI.mockReset(); });

function makeDb() {
  const { db } = createDatabase(SQL, null);
  db.run("INSERT INTO payment_methods (name, sort_order) VALUES ('현금', 1),('신한카드', 2)");
  db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('식비', 1),('생활', 2)");
  db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('식비','점심',1),('식비','커피',2),('생활','구독',1)");
  addMember(db, '엄마');
  return db;
}
const tx = (db, o) => addTransaction(db, {
  payment_method: '신한카드', date: '2026-11-09', budget_category: '식비', sub_category: '커피', detail: '스타벅스', amount: 4500, ...o,
});
const T = o => ({ date_from: '', date_to: '', keyword: '', amount: 0, category: '', sub_category: '', payment_method: '', member: '', which: 'all', recurring_id: 0, ...o });
const C = o => ({ date: '', amount: 0, detail: '', category: '', payment_method: '', member: '', day_of_month: 0, month_of_year: 0, ...o });
const S = o => ({ key: '', value: '', month: '', name: '', parent: '', ...o });
const act = (type, { target, changes, setting, summary = '' } = {}) => ({ type, summary, target: T(target), changes: C(changes), setting: S(setting) });
const all = db => getTransactions(db);

describe('명령처럼 보이는 글', () => {
  test.each([
    '방금 넣은 거 지워 줘', '어제 스타벅스 수정', '넷플릭스 정기지출 17000원으로', '식비 예산 50만원',
    '이번 달 외식 얼마 썼어?', '화면 어둡게', '월간 리포트 켜 줘', '카테고리 하나 만들어 줘',
    '오냥 표정 웃는 걸로', '고양이 갸웃하게 해 줘', '오냥 아이콘 느긋한 걸로',
  ])('%s → 명령', (t) => expect(looksLikeCommand(t)).toBe(true));
  test.each(['어제 점심 김치찌개 9천원 현금', '스타벅스 4500 카카오페이', '고양이 사료 32000원 신한카드', '고양이 병원 5만원'])('%s → 새 거래', (t) => expect(looksLikeCommand(t)).toBe(false));
});

describe('지시문 — 목록만 보내고 거래 내역은 보내지 않는다', () => {
  test('정기지출 이름·구성원·선택 기능이 들어가고, 거래 내용은 없다', () => {
    const db = makeDb();
    tx(db, { detail: '비밀가게' });
    addRecurringTransaction(db, { payment_method: '신한카드', budget_category: '생활', sub_category: '구독', detail: '넷플릭스', amount: 13500, day_of_month: 5 });
    const p = buildCommandPrompt(db, '넷플릭스 17000원으로', TODAY);
    expect(p).toContain('넷플릭스 13,500원 매월 5일 · 신한카드');
    expect(p).toContain('[구성원] 엄마');
    expect(p).toContain('monthlyReport: 월간 리포트 (꺼짐)');
    expect(p).toContain('[사용자가 말한 내용]\n넷플릭스 17000원으로');
    // 입력 습관(세부내역 이름)은 말로 입력과 같은 범위로 들어가지만, 날짜·금액이 붙은 거래 목록은 없다
    expect(p).not.toContain('2026-11-09');
  });

  test('응답 모양을 바로잡고, 아무것도 없으면 되묻는다', async () => {
    analyzeWithAI.mockResolvedValueOnce({ actions: 'x', entries: [null], reply: '' });
    const r = await parseCommand({ db: makeDb(), ai: AI, text: '음', today: TODAY });
    expect(r.actions).toEqual([]);
    expect(r.entries).toEqual([]);
    expect(r.reply).toMatch(/알아듣지 못했어요/);
  });
});

describe('거래 찾기', () => {
  test('조건 없이 모두를 고르지 않는다 (방금 넣은 것은 된다)', () => {
    const db = makeDb();
    tx(db, {});
    expect(findTargetTransactions(db, T({})).error).toMatch(/어떤 거래인지/);
    const id = tx(db, { detail: '이디야' });
    expect(findTargetTransactions(db, T({ which: 'last_added' })).rows.map(r => r.id)).toEqual([id]);
  });

  test('가게 이름은 띄어쓰기·대소문자 없이, 금액은 할인 전·후 모두', () => {
    const db = makeDb();
    const a = tx(db, { detail: '스타 벅스', amount: 5000, discount_amount: 500 });
    tx(db, { detail: '이디야', amount: 4500 });
    expect(findTargetTransactions(db, T({ keyword: '스타벅스' })).rows.map(r => r.id)).toEqual([a]);
    expect(findTargetTransactions(db, T({ keyword: '스타벅스', amount: 4500 })).rows.map(r => r.id)).toEqual([a]);
  });

  test('목록에 없는 카테고리·결제수단·없는 날짜는 막는다', () => {
    const db = makeDb();
    expect(findTargetTransactions(db, T({ category: '외식' })).error).toMatch(/'외식' 카테고리가 없어요/);
    expect(findTargetTransactions(db, T({ payment_method: '국민카드' })).error).toMatch(/결제수단이 없어요/);
    expect(findTargetTransactions(db, T({ date_from: '2026-02-30' })).error).toMatch(/날짜/);
  });
});

describe('거래 고치기·지우기', () => {
  test('고칠 거래를 보여 주고(쓰지 않음), 실행하면 고치고, 되돌리면 그대로', () => {
    const db = makeDb();
    const id = tx(db, {});
    const step = planAction(db, act('tx_update', { target: { keyword: '스타벅스', date_from: '2026-11-09' }, changes: { category: '식비 > 점심', amount: 5000 } }));
    expect(step.ok).toBe(true);
    expect(step.auto).toBe(false);
    expect(step.title).toContain('금액 5,000원');
    expect(all(db)[0].amount).toBe(4500); // 계획만으로는 쓰지 않는다
    const { records } = runPlan(db, [step]);
    expect(all(db)[0]).toMatchObject({ id, amount: 5000, sub_category: '점심' });
    expect(undoPlan(db, records)).toEqual({ undone: 1, kept: 0 });
    expect(all(db)[0]).toMatchObject({ id, amount: 4500, sub_category: '커피' });
  });

  test('되돌리기 전에 사용자가 다시 고친 거래는 건드리지 않는다', () => {
    const db = makeDb();
    const id = tx(db, {});
    const step = planAction(db, act('tx_update', { target: { keyword: '스타벅스' }, changes: { amount: 5000 } }));
    const { records } = runPlan(db, [step]);
    db.run('UPDATE transactions SET amount = 6000 WHERE id = ?', [id]);
    expect(undoPlan(db, records)).toEqual({ undone: 0, kept: 1 });
    expect(all(db)[0].amount).toBe(6000);
  });

  test('목록에 없는 분류로는 고치지 않는다', () => {
    const db = makeDb();
    tx(db, {});
    const step = planAction(db, act('tx_update', { target: { keyword: '스타벅스' }, changes: { category: '외식 > 카페' } }));
    expect(step.ok).toBe(false);
    expect(step.error).toMatch(/목록에 없어요/);
    expect(isRunnable(step)).toBe(false);
  });

  test('분할 결제의 금액은 고치지 않고, 지울 때는 묶음을 함께 지운다', () => {
    const db = makeDb();
    tx(db, { amount: 3000, split_group_id: 'g1' });
    tx(db, { amount: 1500, split_group_id: 'g1', payment_method: '현금' });
    const upd = planAction(db, act('tx_update', { target: { keyword: '스타벅스', payment_method: '신한카드' }, changes: { amount: 5000 } }));
    expect(upd.ok).toBe(false);
    expect(upd.lines.join()).toMatch(/분할 결제/);
    const del = planAction(db, act('tx_delete', { target: { keyword: '스타벅스', payment_method: '신한카드' } }));
    expect(del.title).toBe('거래 2건 지우기');
    const { records } = runPlan(db, [del]);
    expect(all(db)).toHaveLength(0);
    undoPlan(db, records);
    expect(all(db).map(r => r.split_group_id)).toEqual(['g1', 'g1']);
  });

  test('조회는 합계만 보여 주고 아무것도 쓰지 않는다', () => {
    const db = makeDb();
    tx(db, { amount: 4500 });
    tx(db, { amount: 10000, discount_amount: 1000, detail: '김밥', sub_category: '점심', date: '2026-11-02' });
    tx(db, { amount: 7000, date: '2026-10-30' });
    const step = planAction(db, act('tx_query', { target: { date_from: '2026-11-01', date_to: TODAY, category: '식비' } }), TODAY);
    expect(step.title).toBe('이번 달 · 식비 — 2건 · 순지출 13,500원');
    // AI가 답을 주지 않았으면 앱이 만든 문장으로 답한다
    expect(step.answer).toBe('이번 달 식비 거래는 2건, 모두 13,500원이에요.');
    expect(step.auto).toBe(true);
    expect(isRunnable(step)).toBe(false);
  });
});

describe('묻는 말에 답하기 (I-077)', () => {
  const transitDb = () => {
    const db = makeDb();
    db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('교통', 3)");
    db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('교통','대중교통',1)");
    const bus = o => tx(db, { budget_category: '교통', sub_category: '대중교통', detail: '버스', amount: 1500, ...o });
    bus({ date: '2026-11-03' });
    bus({ date: '2026-11-03', detail: '지하철', amount: 1400 });
    bus({ date: '2026-11-07' });
    bus({ date: '2026-10-28' }); // 지난달 — 이번 달에 세지 않는다
    tx(db, { date: '2026-11-08' }); // 다른 카테고리
    return db;
  };
  const MONTH = { date_from: '2026-11-01', date_to: TODAY, sub_category: '대중교통' };
  const ask = (db, answer, { target = MONTH, text = '' } = {}) => planAction(db, { ...act('tx_query', { target }), answer }, TODAY, { text });

  test.each([
    '이번달 대중교통 몇번탔어?', '이번 달 대중교통 몇 번 탔어', '스타벅스 마지막으로 언제 갔어', '이번 달 제일 비싼 거 뭐야',
    '외식 평균 얼마 정도야', '병원 며칠 갔지', '택시 몇 회 탔는지',
  ])('%s → 명령(조회)', t => expect(looksLikeCommand(t)).toBe(true));
  test.each([
    '얼마 전에 산 커피 4500원', '점심 김치찌개 9천원 현금', '며칠 전 주유 5만원', '몇일전 택시 12000원', '언제나 가던 국밥집 9000원',
  ])('%s → 새 거래', t => expect(looksLikeCommand(t)).toBe(false));

  test('AI가 자리표시로 쓴 답을 이 기기의 거래로 채운다 — 횟수·합계', () => {
    const step = ask(transitDb(), '이번 달 대중교통은 {count}번 탔어요. 모두 {total} 썼어요.');
    expect(step.answer).toBe('이번 달 대중교통은 3번 탔어요. 모두 4,400원 썼어요.');
    expect(step.title).toBe('이번 달 · 대중교통 — 3건 · 순지출 4,400원');
  });

  test('평균·가장 큰 것·처음과 최근 날짜·날 수·많이 쓴 카테고리·자주 적은 곳', () => {
    const db = transitDb();
    const all = { date_from: '2026-10-01', date_to: TODAY };
    expect(ask(db, '평균 {avg}, 가장 큰 건 {max}이에요', { target: MONTH }).answer).toBe('평균 1,467원, 가장 큰 건 버스 1,500원이에요');
    expect(ask(db, '처음은 {first}, 마지막은 {last}, {days}일 탔어요').answer).toBe('처음은 11월 3일, 마지막은 11월 7일, 2일 탔어요');
    expect(ask(db, '가장 많이 쓴 곳은 {top_category}, 가장 자주 적은 건 {top_place}예요', { target: all }).answer)
      .toBe('가장 많이 쓴 곳은 교통 5,900원, 가장 자주 적은 건 버스(3번)예요');
  });

  test('가장 최근 날짜는 오늘까지 중에서 — 미리 등록된 앞날짜 거래는 마지막으로 간 날이 아니다', () => {
    const db = transitDb();
    tx(db, { budget_category: '교통', sub_category: '대중교통', detail: '버스', amount: 1500, date: '2026-11-25' });
    expect(ask(db, '마지막은 {last}이에요', { target: { sub_category: '대중교통' } }).answer).toBe('마지막은 11월 7일이에요');
  });

  test('AI가 숫자를 직접 쓰거나 모르는 자리표시를 쓰면 앱이 만든 문장으로 답한다 — 지어낸 숫자를 보이지 않게', () => {
    const db = transitDb();
    const fallback = '이번 달 대중교통 거래는 3건, 모두 4,400원이에요.';
    expect(ask(db, '이번 달 대중교통은 7번 탔어요.').answer).toBe(fallback); // 자리표시 없음
    expect(ask(db, '{count}번, 모두 15,000원이에요.').answer).toBe(fallback); // 말하지 않은 금액
    expect(ask(db, '{count}번, 모두 {sum}이에요.').answer).toBe(fallback); // 모르는 자리표시
    expect(ask(db, '{count}번 {total').answer).toBe(fallback); // 깨진 자리표시
    // 수 낱말·견주는 말·하루 평균 — 앱이 채우지 않는 수다
    expect(ask(db, '{count}번 탔고, 지난달보다 두 번 많아요.').answer).toBe(fallback);
    expect(ask(db, '평균 만 원 정도, 모두 {total}이에요.').answer).toBe(fallback);
    expect(ask(db, '하루에 {avg}꼴이에요.').answer).toBe(fallback);
    expect(ask(db, '{count}번으로 늘었어요.').answer).toBe(fallback);
    // 기간에서 온 숫자는 그 단위(년·월·일)로만 — 이번 달의 '1일'을 '1번'으로 쓰지 않게
    expect(ask(db, '{count}번, 하루 평균 1번이에요.').answer).toBe(fallback);
    expect(ask(db, '{count}번 중 1번은 지하철이에요.').answer).toBe(fallback);
    // Object의 이름을 자리표시로 써도 채우지 않는다
    expect(ask(db, '{count}번 {constructor}').answer).toBe(fallback);
    expect(ask(db, '{__proto__}').answer).toBe(fallback);
    // 찾은 기간·말한 글에 같은 단위로 있는 숫자는 쓸 수 있다
    expect(ask(db, '11월에는 {count}번 탔어요.').answer).toBe('11월에는 3번 탔어요.');
    expect(ask(db, '2026년 11월 1일부터 {count}번이에요.').answer).toBe('2026년 11월 1일부터 3번이에요.');
    expect(ask(db, '지난 7일 동안 {count}번이에요.', { text: '지난 7일 동안 대중교통 몇 번?' }).answer).toBe('지난 7일 동안 3번이에요.');
    expect(ask(db, '7번 버스는 {count}번이에요.', { text: '지난 7일 동안 대중교통 몇 번?' }).answer).toBe(fallback);
  });

  test('한 건만 고른 조회(가장 최근)는 건수·평균 같은 자리표시를 쓰지 않고, 그 거래로 답한다', () => {
    const db = transitDb();
    const latest = { sub_category: '대중교통', which: 'latest' };
    expect(ask(db, '마지막은 {last}, {total}이었어요.', { target: latest }).answer).toBe('마지막은 11월 7일, 1,500원이었어요.');
    const step = ask(db, '{count}번 갔고 마지막은 {last}이에요.', { target: latest });
    expect(step.answer).toBe('가장 최근 대중교통 거래는 11월 7일 버스 1,500원이에요.');
    expect(step.title).toBe('전체 기간 · 대중교통 · 가장 최근 것 — 1건 · 순지출 1,500원');
  });

  test('기간을 말하지 않으면 오늘까지 센다 — 미리 등록된 앞날짜 거래는 세지 않는다', () => {
    const db = transitDb();
    tx(db, { budget_category: '교통', sub_category: '대중교통', detail: '버스', amount: 1500, date: '2026-11-25' });
    const step = ask(db, '대중교통은 {count}번 탔어요.', { target: { sub_category: '대중교통' } });
    expect(step.answer).toBe('대중교통은 4번 탔어요.');
    expect(step.title).toBe('오늘까지 · 대중교통 — 4건 · 순지출 5,900원');
  });

  test('끝 날짜만 말한 기간은 "○월 ○일까지"', () => {
    const step = ask(transitDb(), '', { target: { date_to: '2026-11-05', sub_category: '대중교통' } });
    expect(step.title).toBe('11월 5일까지 · 대중교통 — 3건 · 순지출 4,400원');
    expect(step.answer).toBe('11월 5일까지 대중교통 거래는 3건, 모두 4,400원이에요.');
  });

  test('맞는 거래가 없으면 — 건수·합계는 0으로 채우고, 날짜·평균처럼 없는 값을 쓴 답은 앱이 답한다', () => {
    const db = transitDb();
    const none = { date_from: '2026-09-01', date_to: '2026-09-30', sub_category: '대중교통' };
    expect(ask(db, '9월에는 대중교통을 {count}번 탔어요.', { target: none }).answer).toBe('9월에는 대중교통을 0번 탔어요.');
    const step = ask(db, '마지막은 {last}이에요', { target: none });
    expect(step.answer).toBe('9월 대중교통 거래는 없어요.');
    expect(step.title).toBe('9월 · 대중교통 — 맞는 거래가 없어요');
  });

  test('buildPlan이 말한 글을 넘겨 답의 숫자를 확인한다', () => {
    const db = transitDb();
    const a = { ...act('tx_query', { target: MONTH }), answer: '지난 7일 동안 {count}번이에요.' };
    expect(buildPlan(db, { actions: [a], entries: [], text: '지난 7일 동안 대중교통 몇 번?' }, TODAY).steps[0].answer).toBe('지난 7일 동안 3번이에요.');
    expect(buildPlan(db, { actions: [a], entries: [] }, TODAY).steps[0].answer).toBe('이번 달 대중교통 거래는 3건, 모두 4,400원이에요.');
  });

  test('지시문에 답을 자리표시로 쓰라는 안내가 있고, 거래 금액은 없다', () => {
    const db = transitDb();
    const p = buildCommandPrompt(db, '이번달 대중교통 몇번탔어?', TODAY);
    expect(p).toContain('{count}');
    expect(p).toMatch(/숫자·금액·날짜는 자리표시로만/);
    expect(p).not.toContain('4,400');
  });
});

describe('질문은 가계부에 물어보기로 넘긴다 (I-082)', () => {
  const ASK = { type: 'ask', summary: '지난달과 견주기' };
  const QUERY = { type: 'tx_query', summary: '', target: { category: '식비' } };

  test('넘길 수 있을 때만 할 일 목록과 지시문에 ask가 들어간다', async () => {
    const db = makeDb();
    analyzeWithAI.mockResolvedValue({ actions: [ASK], entries: [], reply: '' });
    await parseCommand({ db, ai: {}, text: '지난달이랑 견줘 봐', today: TODAY, canAsk: true });
    await parseCommand({ db, ai: {}, text: '지난달이랑 견줘 봐', today: TODAY });
    const [on, off] = analyzeWithAI.mock.calls.slice(-2).map(c => c[0]);
    const types = c => c.schema.properties.actions.items.properties.type.description;
    expect(on.prompt).toContain('- ask: ');
    expect(types(on).split(' | ')).toContain('ask');
    expect(off.prompt).not.toContain('- ask: ');
    expect(types(off).split(' | ')).not.toContain('ask');
  });

  test('질문만 했으면 ask로 알리고, 다른 할 일·새 거래와 섞였으면 그 줄만 막는다', () => {
    const db = makeDb();
    expect(buildPlan(db, { actions: [ASK, ASK], entries: [] }, TODAY)).toMatchObject({ ask: true, steps: [], auto: false });
    const mixed = buildPlan(db, { actions: [QUERY, ASK], entries: [] }, TODAY);
    expect(mixed.ask).toBeFalsy();
    expect(mixed.auto).toBe(false);
    expect(mixed.steps.map(st => st.ok)).toEqual([true, false]);
    expect(mixed.steps[1]).toMatchObject({ title: '지난달과 견주기', error: '이 질문은 따로 한 번 더 물어봐 주세요' });
    const withEntry = buildPlan(db, { actions: [ASK], entries: [{ detail: '김밥', amount: 3000 }] }, TODAY);
    expect(withEntry.ask).toBeFalsy();
    expect(withEntry.steps).toHaveLength(2);
  });
});

describe('정기지출', () => {
  const netflix = db => addRecurringTransaction(db, { payment_method: '신한카드', budget_category: '생활', sub_category: '구독', detail: '넷플릭스', amount: 13500, day_of_month: 5 });

  test('금액·결제일 고치기와 되돌리기', () => {
    const db = makeDb();
    const id = netflix(db);
    const step = planAction(db, act('recurring_update', { target: { recurring_id: id }, changes: { amount: 17000, day_of_month: 31 } }));
    expect(step.ok).toBe(true);
    expect(step.lines[1]).toContain('17,000원 매월 말일');
    const { records } = runPlan(db, [step]);
    expect(getRecurringTransactions(db)[0]).toMatchObject({ amount: 17000, day_of_month: 0 });
    undoPlan(db, records);
    expect(getRecurringTransactions(db)[0]).toMatchObject({ amount: 13500, day_of_month: 5 });
  });

  test('없는 번호는 막는다', () => {
    const db = makeDb();
    expect(planAction(db, act('recurring_update', { target: { recurring_id: 99 }, changes: { amount: 1 } })).ok).toBe(false);
  });

  test('지우고 되돌리면 등록 기록도 돌아와 이번 달을 또 등록하지 않는다', () => {
    const db = makeDb();
    const id = netflix(db);
    const txId = tx(db, { detail: '넷플릭스', budget_category: '생활', sub_category: '구독', amount: 13500, date: '2026-11-05' });
    db.run('UPDATE transactions SET recurring_source_id = ? WHERE id = ?', [id, txId]);
    db.run("INSERT INTO recurring_registration_log (recurring_id, registered_for_month, transaction_id) VALUES (?, '2026-11', ?)", [id, txId]);
    const step = planAction(db, act('recurring_delete', { target: { recurring_id: id } }));
    const { records } = runPlan(db, [step]);
    expect(getRecurringTransactions(db)).toHaveLength(0);
    expect(all(db)).toHaveLength(1); // 이미 등록된 거래는 그대로
    undoPlan(db, records);
    const [back] = getRecurringTransactions(db);
    expect(back).toMatchObject({ detail: '넷플릭스', amount: 13500 });
    expect(getRegistrationLog(db)[back.id]).toBeTruthy();
    expect(all(db)[0].recurring_source_id).toBe(back.id);
  });

  test('새로 만들려면 금액·카테고리·결제수단·결제일이 모두 있어야 한다', () => {
    const db = makeDb();
    const bad = planAction(db, act('recurring_add', { changes: { detail: '유튜브', amount: 14900 } }));
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/카테고리·결제수단·결제일/);
    const good = planAction(db, act('recurring_add', { changes: { detail: '유튜브', amount: 14900, category: '생활 > 구독', payment_method: '신한카드', day_of_month: 15 } }));
    const { records } = runPlan(db, [good]);
    expect(getRecurringTransactions(db)[0]).toMatchObject({ detail: '유튜브', day_of_month: 15 });
    undoPlan(db, records);
    expect(getRecurringTransactions(db)).toHaveLength(0);
  });
});

describe('설정·목록 — 바로 하고 되돌린다', () => {
  test('월 목표: 늘 쓰는 값을 바꾸고 되돌리면 그때 남긴 달 값까지 지운다', () => {
    const db = makeDb();
    tx(db, { date: '2026-10-01' });
    db.run("INSERT INTO settings (key, value) VALUES ('default_monthly_goal', '1000000')");
    const step = planAction(db, act('goal', { changes: { amount: 1500000 } }));
    expect(step.auto).toBe(true);
    const { records } = runPlan(db, [step]);
    expect(getSetting(db, 'default_monthly_goal')).toBe('1500000');
    expect(getMonthlyGoal(db, '2026-10')).toBe(1000000);
    undoPlan(db, records);
    expect(getSetting(db, 'default_monthly_goal')).toBe('1000000');
    expect(getMonthlyGoal(db, '2026-10')).toBe(null);
  });

  test('카테고리 예산: 기능이 꺼져 있으면 함께 켜고, 되돌리면 함께 끈다', () => {
    const db = makeDb();
    const step = planAction(db, act('budget', { target: { category: '식비' }, changes: { amount: 500000 } }));
    expect(step.lines.join()).toMatch(/선택 기능도 켜요/);
    const { records } = runPlan(db, [step]);
    expect(isCategoryBudgetEnabled(db)).toBe(true);
    expect(db.exec("SELECT amount FROM category_budgets WHERE budget_category = '식비' AND year_month = ''")[0].values[0][0]).toBe(500000);
    undoPlan(db, records);
    expect(isCategoryBudgetEnabled(db)).toBe(false);
    expect(db.exec('SELECT COUNT(*) FROM category_budgets')[0].values[0][0]).toBe(0);
  });

  test('선택 기능: 이미 켜져 있으면 막고, 켜고 되돌린다', () => {
    const db = makeDb();
    const step = planAction(db, act('feature', { setting: { key: 'monthlyReport', value: 'on' } }));
    const { records } = runPlan(db, [step]);
    expect(isMonthlyReportEnabled(db)).toBe(true);
    expect(planAction(db, act('feature', { setting: { key: 'monthlyReport', value: 'on' } })).error).toMatch(/이미 켜져/);
    undoPlan(db, records);
    expect(isMonthlyReportEnabled(db)).toBe(false);
  });

  test('목록에 새 이름 — 있는 이름은 막고, 되돌리면 쓰지 않았을 때만 지운다', () => {
    const db = makeDb();
    expect(planAction(db, act('add_category', { setting: { name: '식비' } })).ok).toBe(false);
    const steps = [
      planAction(db, act('add_category', { setting: { name: '교통' } })),
      planAction(db, act('add_sub_category', { setting: { name: '간식', parent: '식비' } })),
      planAction(db, act('add_payment_method', { setting: { name: '카카오페이' } })),
      planAction(db, act('add_member', { setting: { name: '아빠' } })),
    ];
    expect(steps.every(st => st.ok && st.auto)).toBe(true);
    const { records } = runPlan(db, steps);
    expect(getBudgetCategories(db)).toContain('교통');
    tx(db, { payment_method: '카카오페이' }); // 그사이 쓰기 시작한 것
    expect(undoPlan(db, records)).toEqual({ undone: 3, kept: 1 });
    expect(getBudgetCategories(db)).not.toContain('교통');
    expect(getSubCategories(db, '식비')).not.toContain('간식');
    expect(getPaymentMethods(db)).toContain('카카오페이');
    expect(getMemberNames(db)).not.toContain('아빠');
  });

  test('화면 설정(이 기기)은 DB에 쓰지 않고 바로 바꾼다', () => {
    const db = makeDb();
    const step = planAction(db, act('display', { setting: { key: 'theme', value: 'dark' } }));
    const { records, dbChanged } = runPlan(db, [step]);
    expect(getTheme()).toBe('dark');
    expect(dbChanged).toBe(false);
    undoPlan(db, records);
    expect(getTheme()).toBe('light');
  });

  test('머리글의 고양이 표정(이 기기) — 바로 바꾸고 되돌린다, 그사이 눌러서 바꿨으면 그대로 (I-081)', () => {
    const db = makeDb();
    expect(buildCommandPrompt(db, '오냥 웃는 걸로', TODAY)).toMatch(/cat\(.*고양이 표정.*\): oh\(오!\), smile\(활짝\)/);
    const cat = value => planAction(db, act('display', { setting: { key: 'cat', value } }));
    expect(cat('oh').error).toMatch(/이미 그렇게/);
    expect(cat('강아지').ok).toBe(false);
    const step = cat('smile');
    expect([step.title, step.auto]).toEqual(['고양이 표정: 활짝 (이 기기)', true]);
    const first = runPlan(db, [step]);
    expect([getHeaderCat(), first.dbChanged]).toEqual(['smile', false]);
    undoPlan(db, first.records);
    expect(getHeaderCat()).toBe('oh');
    const second = runPlan(db, [cat('갸웃')]);
    nextHeaderCat();
    expect(undoPlan(db, second.records)).toEqual({ undone: 0, kept: 1 });
    expect(getHeaderCat()).toBe('worry');
    setHeaderCat('oh');
  });

  test('모르는 할 일·화면은 막는다', () => {
    const db = makeDb();
    expect(planAction(db, act('launch_rocket')).ok).toBe(false);
    expect(planAction(db, act('open', { setting: { key: 'nowhere' } })).ok).toBe(false);
    expect(runPlan(db, [planAction(db, act('open', { setting: { key: 'summary' } }))]).open).toBe('summary');
  });
});

describe('계획', () => {
  test('새 거래만 말했으면 말로 입력으로 넘긴다', () => {
    const plan = buildPlan(makeDb(), { actions: [], entries: [{ detail: '김밥', amount: 3000 }], reply: '' }, TODAY);
    expect(plan.addOnly).toBe(true);
  });

  test('할 일과 새 거래를 함께 말하면 둘 다 계획에 — 빈 칸 있는 거래는 막는다', () => {
    const db = makeDb();
    tx(db, {});
    const entry = { date: '', merchant: '이디야', detail: '이디야', amount: 4000, currency: 'KRW', krw_amount: 0, payment_method: '현금', payment_mentioned: true, category: '식비 > 커피' };
    const plan = buildPlan(db, {
      actions: [act('tx_delete', { target: { keyword: '스타벅스' } })],
      entries: [entry, { ...entry, amount: 0 }],
    }, TODAY);
    expect(plan.steps.map(st => [st.kind, st.ok])).toEqual([['tx_delete', true], ['tx_add', true], ['tx_add', false]]);
    expect(plan.auto).toBe(false);
    const { records } = runPlan(db, plan.steps);
    expect(all(db).map(r => r.detail)).toEqual(['이디야']);
    undoPlan(db, records);
    expect(all(db).map(r => r.detail)).toEqual(['스타벅스']);
  });

  test('B-096: 새 거래의 결제수단은 말한 것을 따르고, 글에 없는 표현(AI가 습관의 카드로 적음)은 믿지 않는다', () => {
    const db = makeDb();
    tx(db, {});
    tx(db, { date: '2026-11-02' });
    const entry = {
      date: '', merchant: '스타벅스', detail: '스타벅스', amount: 4000, currency: 'KRW', krw_amount: 0,
      payment_method: '신한카드', payment_mentioned: true, payment_said: '신한카드', category: '식비 > 커피',
    };
    const plan = (text, e = entry) => buildPlan(db, { actions: [act('tx_delete', { target: { keyword: '이디야' } })], entries: [e], reply: '', text }, TODAY);
    // 사용자는 현금이라고 했는데 AI가 말한 결제수단을 늘 쓰던 신한카드로 적었다 — 비워서 막는다
    const step = plan('이디야 지우고 스타벅스 4천원 현금').steps[1];
    expect(step.ok).toBe(false);
    expect(step.warnings[0]).toContain('말한 결제수단');
    // 글에 있으면 그대로
    expect(plan('이디야 지우고 스타벅스 4천원 신한카드').steps[1]).toMatchObject({ ok: true, data: { row: { payment_method: '신한카드' } } });
  });

  test('되돌리기 쉬운 것만 있으면 바로 한다', () => {
    const db = makeDb();
    const plan = buildPlan(db, { actions: [act('feature', { setting: { key: 'taxSummary', value: 'on' } }), act('goal', { changes: { amount: 2000000 } })], entries: [] });
    expect(plan.auto).toBe(true);
    expect(describeRun(plan.steps)).toMatch(/2가지를 했어요/);
  });

  test('중간에 실패하면 모두 되돌린다', () => {
    const db = makeDb();
    tx(db, {});
    const del = planAction(db, act('tx_delete', { target: { keyword: '스타벅스' } }));
    const bad = { ...planAction(db, act('add_member', { setting: { name: '아빠' } })) };
    addMember(db, '아빠'); // 계획 뒤에 다른 곳에서 같은 이름을 넣었다 → 실행 중 오류
    expect(() => runPlan(db, [del, bad])).toThrow();
    expect(all(db)).toHaveLength(1);
  });
});

describe('리뷰 반영 — 그사이 바뀐 것·할인·되돌리기 조건', () => {
  test('계획한 뒤 바뀐 거래는 고치거나 지우지 않는다(다른 기기와 합쳐 다른 거래가 된 번호)', () => {
    const db = makeDb();
    const id = tx(db, {});
    const upd = planAction(db, act('tx_update', { target: { keyword: '스타벅스' }, changes: { detail: '스벅' } }));
    const del = planAction(db, act('tx_delete', { target: { keyword: '스타벅스' } }));
    db.run("UPDATE transactions SET detail = '다른 거래', amount = 9000 WHERE id = ?", [id]);
    const r = runPlan(db, [upd, del]);
    expect(r.skipped).toBe(2);
    expect(all(db)[0]).toMatchObject({ detail: '다른 거래', amount: 9000 });
  });

  test('할인이 있는 거래의 금액은 고치지 않고, 할인 없던 거래는 새 결제수단의 할인 규칙을 따른다', () => {
    const db = makeDb();
    tx(db, { amount: 10000, discount_amount: 1000 });
    expect(planAction(db, act('tx_update', { target: { keyword: '스타벅스' }, changes: { amount: 20000 } })).ok).toBe(false);
    const db2 = makeDb();
    tx(db2, { amount: 10000, payment_method: '현금' });
    db2.run("INSERT INTO payment_method_discount_rules (payment_method_name, budget_category, sub_category, rule_type, value) VALUES ('신한카드', '식비', '', 'percent', 0.1)");
    const step = planAction(db2, act('tx_update', { target: { keyword: '스타벅스' }, changes: { payment_method: '신한카드' } }));
    runPlan(db2, [step]);
    expect(all(db2)[0].discount_amount).toBe(1000);
  });

  test('가장 최근은 오늘까지 중에서 고른다(미리 등록된 앞날짜 거래 말고)', () => {
    const db = makeDb();
    const past = tx(db, { date: '2026-11-05' });
    tx(db, { date: '2026-12-05' });
    expect(findTargetTransactions(db, T({ keyword: '스타벅스', which: 'latest' }), TODAY).rows.map(r => r.id)).toEqual([past]);
  });

  test('선택 기능은 on·off가 아니면 막는다', () => {
    expect(planAction(makeDb(), act('feature', { setting: { key: 'monthlyReport', value: '꺼짐' } })).ok).toBe(false);
  });

  test('되돌리기 전에 직접 바꾼 예산·선택 기능은 그대로 둔다', () => {
    const db = makeDb();
    const steps = [
      planAction(db, act('budget', { target: { category: '식비' }, changes: { amount: 500000 } })),
      planAction(db, act('feature', { setting: { key: 'monthlyReport', value: 'on' } })),
    ];
    const { records } = runPlan(db, steps);
    db.run("UPDATE category_budgets SET amount = 600000 WHERE budget_category = '식비'");
    db.run("UPDATE settings SET value = '0' WHERE key = 'monthly_report_enabled'");
    expect(undoPlan(db, records)).toEqual({ undone: 0, kept: 2 });
    expect(db.exec("SELECT amount FROM category_budgets WHERE budget_category = '식비'")[0].values[0][0]).toBe(600000);
  });

  test('정기지출 고치기를 되돌리면 금액 확인한 날도 그때대로', () => {
    const db = makeDb();
    const id = addRecurringTransaction(db, { payment_method: '신한카드', budget_category: '생활', sub_category: '구독', detail: '넷플릭스', amount: 13500, day_of_month: 5 });
    db.run("UPDATE recurring_transactions SET amount_checked_on = '2026-01-01' WHERE id = ?", [id]);
    const { records } = runPlan(db, [planAction(db, act('recurring_update', { target: { recurring_id: id }, changes: { amount: 17000 } }))]);
    undoPlan(db, records);
    expect(getRecurringTransactions(db)[0]).toMatchObject({ amount: 13500, amount_checked_on: '2026-01-01' });
  });

  test('만든 카테고리 아래에 세부카테고리를 더했으면 되돌리지 않는다', () => {
    const db = makeDb();
    const { records } = runPlan(db, [planAction(db, act('add_category', { setting: { name: '교통' } }))]);
    db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('교통', '버스', 1)");
    expect(undoPlan(db, records)).toEqual({ undone: 0, kept: 1 });
    expect(getBudgetCategories(db)).toContain('교통');
  });

  test('한 문장에서 만든 이름을 바로 쓰면 먼저 만들라고 알린다', () => {
    const plan = buildPlan(makeDb(), { actions: [
      act('add_category', { setting: { name: '반려동물' } }),
      act('budget', { target: { category: '반려동물' }, changes: { amount: 100000 } }),
    ], entries: [] });
    expect(plan.steps[1].error).toMatch(/먼저 만든 뒤 다시 말해 주세요/);
  });
});

describe('일정 만들기 (I-067)', () => {
  const E = (name, date, dateTo = '', key = 'occasion') => act('event_add', { changes: { date, date_to: dateTo }, setting: { name, key } });
  const events = db => getCalendarEvents(db, { includeHidden: true });

  test('일정·캘린더·달력 말은 명령으로 읽고, 지시문에 일정 유형 키가 들어간다', () => {
    ['다음 주 토요일 민수 결혼식 일정 추가해 줘', '캘린더에 12월 24일 크리스마스 넣어 줘', '달력에 이사 날짜 적어 줘']
      .forEach(t => expect(looksLikeCommand(t)).toBe(true));
    const p = buildCommandPrompt(makeDb(), '일정 추가', TODAY);
    expect(p).toMatch(/\[일정 유형 키\] trip\(여행\), occasion\(경조사\).*general\(일상\)/);
  });

  test('바로 만들고(날짜에 요일을 보인다), 되돌리면 지운다', () => {
    const db = makeDb();
    const step = planAction(db, E('민수 결혼식', '2026-11-21'), TODAY);
    expect(step).toMatchObject({ ok: true, auto: true, title: '일정 만들기 — 민수 결혼식 11/21(토)', lines: ['11/21(토) · 경조사'] });
    expect(buildPlan(db, { actions: [E('민수 결혼식', '2026-11-21')], entries: [] }, TODAY).auto).toBe(true);
    const { records, dbChanged } = runPlan(db, [step]);
    expect(dbChanged).toBe(true);
    expect(events(db)).toMatchObject([{ title: '민수 결혼식', date_from: '2026-11-21', date_to: '', event_type: 'occasion' }]);
    expect(describeRun([step])).toBe('✓ 일정 만들기 — 민수 결혼식 11/21(토)');
    expect(undoPlan(db, records)).toEqual({ undone: 1, kept: 0 });
    expect(events(db)).toEqual([]);
  });

  test('여러 날·모르는 유형·유형 이름·날짜 미정', () => {
    const db = makeDb();
    const trip = planAction(db, E('오사카 여행', '2026-12-24', '2026-12-27', 'trip'), TODAY);
    expect(trip.title).toBe('일정 만들기 — 오사카 여행 12/24(목) ~ 12/27(일)');
    expect(trip.lines).toEqual(['12/24(목) ~ 12/27(일) · 여행', '나라·환율은 함께 말하거나 캘린더에서 이 일정을 열어 더할 수 있어요']);
    const odd = planAction(db, E('대청소', '2027-01-02', '2027-01-02', '청소'), TODAY);
    expect(odd.data.row).toEqual({ title: '대청소', date_from: '2027-01-02', date_to: '', event_type: 'general' });
    expect(odd.title).toBe('일정 만들기 — 대청소 2027-01-02(토)');
    expect(planAction(db, E('돌잔치', '2026-11-28', '', '경조사'), TODAY).data.row.event_type).toBe('occasion');
    const undated = planAction(db, E('이사', ''), TODAY);
    expect([undated.ok, undated.lines[0]]).toEqual([true, '날짜 미정 · 경조사']);
  });

  test('이름·날짜가 이상하면 막는다', () => {
    const db = makeDb();
    expect(planAction(db, E('', '2026-11-21'), TODAY).error).toContain('일정 이름');
    expect(planAction(db, E('여행', '2026-02-30'), TODAY).error).toContain('2026-02-30');
    expect(planAction(db, E('여행', '2026-11-21', '2026-11-20'), TODAY).error).toContain('시작일보다 앞');
    expect(planAction(db, E('여행', '', '2026-11-20'), TODAY).error).toContain('시작일을 알 수 없어요');
  });

  test('같은 이름·날짜의 일정은 또 만들지 않는다 — 한 문장에서 두 번 말해도', () => {
    const db = makeDb();
    addCalendarEvent(db, { title: '민수 결혼식', date_from: '2026-11-21', date_to: '2026-11-21', event_type: 'occasion' });
    expect(planAction(db, E('민수  결혼식', '2026-11-21'), TODAY).error).toContain('이미 있어요');
    const plan = buildPlan(db, { actions: [E('돌잔치', '2026-11-28'), E('돌잔치', '2026-11-28')], entries: [] }, TODAY);
    expect(plan.steps.map(st => st.ok)).toEqual([true, false]);
  });

  test('일정에서 쓴 돈은 일정을 만들지 않게 이르고, 이름만 같은 일정이 있으면 바로 만들지 않고 보여 준다', () => {
    const db = makeDb();
    expect(buildCommandPrompt(db, '엄마 생신 일정에 케이크 3만원', TODAY)).toContain('일정에서 쓴 돈("엄마 생신 케이크 3만원", "여행 일정에 숙소 20만원")은 entries에만 넣고');
    addCalendarEvent(db, { title: '엄마 생신', date_from: '2026-11-20', event_type: 'occasion' });
    const step = planAction(db, E('엄마 생신', ''), TODAY);
    expect(step).toMatchObject({ ok: true, auto: false, warnings: ['같은 이름의 일정이 이미 있어요 — 11/20(금)'] });
    expect(buildPlan(db, { actions: [E('엄마 생신', '')], entries: [] }, TODAY).auto).toBe(false);
  });

  test('긴 이름은 40자로 줄이고 끝 공백을 지워, 되돌리기가 만든 그대로를 알아본다', () => {
    const db = makeDb();
    const long = `${'가'.repeat(39)} 나`;
    const step = planAction(db, E(long, '2026-11-21'), TODAY);
    expect(step.data.row.title).toBe('가'.repeat(39));
    const { records } = runPlan(db, [step]);
    expect(undoPlan(db, records)).toEqual({ undone: 1, kept: 0 });
  });

  test('되돌리기 전에 거래를 붙였거나 고친 일정은 지우지 않는다', () => {
    const db = makeDb();
    const { records } = runPlan(db, [planAction(db, E('돌잔치', '2026-11-28'), TODAY), planAction(db, E('송년회', '2026-12-20'), TODAY)]);
    const [party, yearEnd] = records.map(r => r.rec);
    tx(db, { event_id: party.id });
    updateCalendarEvent(db, yearEnd.id, { title: '송년 모임', date_from: '2026-12-20', date_to: '', event_type: 'occasion' });
    expect(undoPlan(db, records)).toEqual({ undone: 0, kept: 2 });
    expect(events(db).map(e => e.title).sort()).toEqual(['돌잔치', '송년 모임'].sort());
  });
});
