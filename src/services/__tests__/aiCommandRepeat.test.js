/**
 * @vitest-environment jsdom
 */
// AI 명령으로 반복 일정 만들기·반복 바꾸기·끝내기·없애기·한 날 빼기 (I-070 — I-069 반복 일정의 AI 명령)
import initSqlJs from 'sql.js/dist/sql-asm.js';
import * as M from '../dbManager';
import { looksLikeCommand, buildCommandPrompt, planAction, runPlan, undoPlan } from '../aiCommand';

const TODAY = '2026-12-02'; // 수요일
let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });

const act = (type, { target = {}, changes = {}, setting = {} } = {}) => ({
  type, summary: '',
  target: { date_from: '', date_to: '', keyword: '', amount: 0, category: '', sub_category: '', payment_method: '', member: '', which: 'all', recurring_id: 0, ...target },
  changes: { date: '', date_to: '', amount: 0, detail: '', category: '', payment_method: '', member: '', day_of_month: 0, month_of_year: 0, ...changes },
  setting: { key: '', value: '', month: '', name: '', parent: '', ...setting },
});
const plan = (db, a) => planAction(db, a, TODAY);
const runOne = (db, a) => {
  const step = plan(db, a);
  expect(step.error).toBe('');
  return { step, ...runPlan(db, [step]) };
};
const newDb = () => M.createDatabase(SQL, null).db;
const rule = (db, id) => JSON.parse(M.getCalendarEvent(db, id).repeat_rule || 'null');
const dates = (db, id, from, to) => M.getCalendarEventsInRange(db, from, to).filter(e => e.id === id).map(e => e.date_from);
const swim = db => M.addCalendarEvent(db, { title: '수영', date_from: '2026-12-02', event_type: 'exercise', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3] }) });

describe('명령으로 읽는 말과 지시문', () => {
  test.each([
    '매주 화요일 수영 넣어 줘', '매월 셋째 주 토요일 모임 일정 잡아 줘', '다음 주 수영은 쉬어', '음력 3월 5일 아빠 생신 등록', '수영 반복 그만',
    '수영은 이번 달까지만', '이번 달 모임은 취소', '매주 화요일 수영', '매달 15일 독서 모임 넣어 줘', '토요일마다 축구 넣어 줘',
    '2주마다 청소 등록해 줘', '매일 영양제 먹기 넣어 줘', '해마다 아빠 생신 등록', '다음 주 수영 빠질게', '다음 주 수영 안 가',
  ])('%s → 명령', t => expect(looksLikeCommand(t)).toBe(true));
  test.each(['스타벅스 4500 추가해 줘', '마트 3만원', '매주 커피 4500원', '매월 학원 등록비 30만원', '매주 화요일 PT 등록비 30만원', '회사 안 가서 점심 12000'])(
    '%s → 새 거래(말로 입력)', t => expect(looksLikeCommand(t)).toBe(false));

  test('반복 일정은 규칙(RRULE)과 다음 날을 함께 보낸다 — 반복을 바꾸거나 끝낼 때 이어 쓰게', () => {
    const db = newDb();
    const id = swim(db);
    M.skipCalendarEventOccurrence(db, id, '2026-12-02');
    const p = buildCommandPrompt(db, '수영 목요일로 바꿔 줘', TODAY);
    expect(p).toContain(`${id}: 매주 수요일 (FREQ=WEEKLY;BYDAY=WE), 다음 2026-12-09`);
    expect(p).toContain('event_skip');
    // 음력은 음력 달·날까지, 간격도 그대로 — AI가 이어 쓸 수 있게
    const lunar = M.addCalendarEvent(db, { title: '할머니 제사', date_from: '2026-09-25', repeat_rule: JSON.stringify({ freq: 'yearly', by: 'lunar', interval: 2 }) });
    expect(buildCommandPrompt(db, '제사', TODAY)).toContain(`${lunar}: 2년마다 음력 8월 15일 (FREQ=YEARLY;RSCALE=KOREAN;INTERVAL=2;BYMONTH=8;BYMONTHDAY=15)`);
  });
});

describe('반복 일정 만들기', () => {
  test('날짜 없이 "매주 화요일" — 오늘 뒤 첫 화요일부터, 바로 하고 되돌린다', () => {
    const db = newDb();
    const { step, records } = runOne(db, act('event_add', { setting: { name: '수영', key: 'exercise' }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=TU' } }));
    expect(step.auto).toBe(true);
    expect(step.title).toBe('일정 만들기 — 수영 12/08(화)부터 반복');
    expect(step.lines).toContain('🔁 매주 화요일');
    const id = records[0].rec.id;
    expect(dates(db, id, '2026-12-01', '2026-12-31')).toEqual(['2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29']);
    expect(undoPlan(db, records)).toEqual({ undone: 1, kept: 0 });
    expect(M.getCalendarEvent(db, id)).toBeNull();
  });

  test('매월 셋째 주 토요일·음력 매년 — 말한 기준 그대로, 시작일은 첫 반복 날', () => {
    const db = newDb();
    const { records } = runOne(db, act('event_add', { setting: { name: '동창 모임' }, changes: { date: '2026-12-02', repeat: 'FREQ=MONTHLY;BYDAY=3SA' } }));
    const id = records[0].rec.id;
    expect(M.getCalendarEvent(db, id).date_from).toBe('2026-12-19');
    expect(dates(db, id, '2026-12-01', '2027-02-28')).toEqual(['2026-12-19', '2027-01-16', '2027-02-20']);
    const lunar = runOne(db, act('event_add', { setting: { name: '아빠 생신', key: 'birthday' }, changes: { date: '2027-04-11', repeat: 'FREQ=YEARLY;RSCALE=KOREAN' } }));
    expect(lunar.step.lines).toContain('🔁 매년 음력 3월 5일');
  });

  test('음력 달·날을 말하면 날짜 없이도, AI가 센 양력 날짜가 틀려도 그 음력 날에 / 음력 날도 날짜도 없으면 막는다', () => {
    const db = newDb();
    const a = plan(db, act('event_add', { setting: { name: '엄마 생신' }, changes: { repeat: 'FREQ=YEARLY;RSCALE=KOREAN;BYMONTH=3;BYMONTHDAY=5' } }));
    expect([a.error, a.data.row.date_from]).toEqual(['', '2027-04-11']);
    const off = plan(db, act('event_add', { setting: { name: '엄마 생신 2' }, changes: { date: '2027-04-12', repeat: 'FREQ=YEARLY;RSCALE=KOREAN;BYMONTH=3;BYMONTHDAY=5' } }));
    expect(off.data.row.date_from).toBe('2027-04-11');
    expect(plan(db, act('event_add', { setting: { name: '제사' }, changes: { repeat: 'FREQ=YEARLY;RSCALE=KOREAN' } })).error).toMatch('음력 몇 월 며칠');
  });

  test('같은 일정 — 같은 이름의 하루 일정은 막지 않고(확인), 같은 반복이 이미 있으면 막는다', () => {
    const db = newDb();
    M.addCalendarEvent(db, { title: '수영', date_from: '2026-12-08' });
    const s1 = plan(db, act('event_add', { setting: { name: '수영' }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=TU' } }));
    expect([s1.error, s1.auto]).toEqual(['', false]);
    runPlan(db, [s1]);
    expect(plan(db, act('event_add', { setting: { name: '수영' }, changes: { date: '2026-12-22', repeat: 'FREQ=WEEKLY;BYDAY=TU' } })).error).toMatch('같은 이름·반복');
  });

  test('나타낼 수 없는 반복·날짜 미정은 막는다', () => {
    const db = newDb();
    expect(plan(db, act('event_add', { setting: { name: '요가' }, changes: { date: '2026-12-07', repeat: 'FREQ=MONTHLY;BYDAY=MO' } })).error).toMatch('말로 정할 수 없어요');
    expect(plan(db, act('event_add', { setting: { name: '요가' }, changes: { date: '2026-12-07', repeat: 'FREQ=WEEKLY;UNTIL=20261201' } })).error).toMatch('종료일');
  });

  test('만든 뒤 한 날을 뺐으면 되돌리기는 지우지 않는다', () => {
    const db = newDb();
    const { records } = runOne(db, act('event_add', { setting: { name: '수영' }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=TU' } }));
    M.skipCalendarEventOccurrence(db, records[0].rec.id, '2026-12-15');
    expect(undoPlan(db, records)).toEqual({ undone: 0, kept: 1 });
  });
});

describe('반복 바꾸기·끝내기·없애기', () => {
  test('요일을 바꾸면 따로 뺀 날은 다시 보인다고 알리고, 되돌리면 규칙과 뺀 날까지', () => {
    const db = newDb();
    const id = swim(db);
    M.skipCalendarEventOccurrence(db, id, '2026-12-09');
    const { step, records } = runOne(db, act('event_update', { target: { event_id: id }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=TH' } }));
    expect(step.auto).toBe(false); // 지난 날도 바뀌고 뺀 날이 다시 보인다 — 확인받는다
    expect(step.lines).toContain('따로 뺀 날 1개는 다시 보여요');
    expect(step.lines[1]).toContain('🔁 매주 목요일');
    expect(rule(db, id).weekdays).toEqual([4]);
    expect(M.getCalendarEvent(db, id).date_from).toBe('2026-12-03');
    expect(M.getCalendarEventSkips(db, id)).toEqual([]);
    expect(undoPlan(db, records)).toEqual({ undone: 1, kept: 0 });
    expect(rule(db, id).weekdays).toEqual([3]);
    expect(M.getCalendarEvent(db, id).date_from).toBe('2026-12-02');
    expect(M.getCalendarEventSkips(db, id)).toEqual(['2026-12-09']);
  });

  test('다음 주에 시작하는 반복을 다른 요일로 — 캘린더의 \'모든 반복 일정\'처럼 그 주부터', () => {
    const db = newDb();
    const id = M.addCalendarEvent(db, { title: '요가', date_from: '2026-12-09', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3] }) });
    runOne(db, act('event_update', { target: { event_id: id }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=TU' } }));
    expect(M.getCalendarEvent(db, id).date_from).toBe('2026-12-08');
  });

  test('AI가 채워 보낸 날짜 — 첫 반복 날은 넘어가고, 끝나는 날만이면 그날까지 / 횟수로 끝나던 반복에 UNTIL을 더하면 날짜로', () => {
    const db = newDb();
    const id = swim(db);
    const s1 = plan(db, act('event_update', { target: { event_id: id }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=TH', date: '2026-12-03' } }));
    expect(s1.error).toBe('');
    const s2 = plan(db, act('event_update', { target: { event_id: id }, changes: { date_to: '2026-12-31' } }));
    expect([s2.error, s2.data.after.repeat_rule && JSON.parse(s2.data.after.repeat_rule).until]).toEqual(['', '2026-12-31']);
    const counted = M.addCalendarEvent(db, { title: '보강', date_from: '2026-12-02', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3], count: 10 }) });
    const s3 = plan(db, act('event_update', { target: { event_id: counted }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=WE;COUNT=10;UNTIL=20261216' } }));
    expect(JSON.parse(s3.data.after.repeat_rule)).toMatchObject({ until: '2026-12-16', count: 0 });
  });

  test('끝내기(UNTIL)는 자리가 그대로라 뺀 날을 남긴다', () => {
    const db = newDb();
    const id = swim(db);
    M.skipCalendarEventOccurrence(db, id, '2026-12-09');
    const { step, records } = runOne(db, act('event_update', { target: { event_id: id }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=WE;UNTIL=20261231' } }));
    expect(step.lines.some(l => l.includes('다시 보여요'))).toBe(false);
    expect(dates(db, id, '2026-12-01', '2027-01-31')).toEqual(['2026-12-02', '2026-12-16', '2026-12-23', '2026-12-30']);
    undoPlan(db, records);
    expect(rule(db, id).until).toBe('');
  });

  test('반복 없애기(NONE) — 첫 날 하나만 남고, 되돌리면 반복과 뺀 날까지 / 반복 일정의 날짜는 캘린더에서', () => {
    const db = newDb();
    const id = swim(db);
    M.skipCalendarEventOccurrence(db, id, '2026-12-09');
    expect(plan(db, act('event_update', { target: { event_id: id }, changes: { date: '2026-12-10' } })).error).toMatch('캘린더에서');
    const { step, records } = runOne(db, act('event_update', { target: { event_id: id }, changes: { repeat: 'NONE' } }));
    expect(step.auto).toBe(false);
    expect(step.lines).toContain('하루 일정이 되어 12/02(수)만 남고, 다른 반복 날은 달력에서 사라져요');
    expect(M.getCalendarEvent(db, id).repeat_rule).toBe('');
    expect(dates(db, id, '2026-12-01', '2026-12-31')).toEqual(['2026-12-02']);
    undoPlan(db, records);
    expect(rule(db, id).weekdays).toEqual([3]);
    expect(M.getCalendarEventSkips(db, id)).toEqual(['2026-12-09']);
  });

  test('반복 없애기 — 첫 날을 뺐으면 처음 보이는 반복 날에 남긴다', () => {
    const db = newDb();
    const id = swim(db);
    M.skipCalendarEventOccurrence(db, id, '2026-12-02');
    runOne(db, act('event_update', { target: { event_id: id }, changes: { repeat: 'NONE' } }));
    expect(M.getCalendarEvent(db, id)).toMatchObject({ date_from: '2026-12-09', repeat_rule: '' });
  });

  test('그사이 캘린더에서 날을 더 빼 되돌리면 보이는 날이 없게 되면, 되돌리기는 깨지지 않고 그대로 둔다', () => {
    const db = newDb();
    const id = M.addCalendarEvent(db, { title: '보강', date_from: '2026-12-02', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3], count: 3 }) });
    const { records } = runOne(db, act('event_update', { target: { event_id: id }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=WE;COUNT=5' } }));
    ['2026-12-02', '2026-12-09', '2026-12-16'].forEach(d => M.skipCalendarEventOccurrence(db, id, d));
    const after = M.getCalendarEvent(db, id);
    expect(undoPlan(db, records)).toEqual({ undone: 0, kept: 1 });
    expect(M.getCalendarEvent(db, id).repeat_rule).toBe(after.repeat_rule);
  });

  test('반복 없는 일정을 매년 반복으로', () => {
    const db = newDb();
    const id = M.addCalendarEvent(db, { title: '결혼기념일', date_from: '2026-05-08' });
    runOne(db, act('event_update', { target: { event_id: id }, changes: { repeat: 'FREQ=YEARLY' } }));
    expect(dates(db, id, '2027-01-01', '2028-12-31')).toEqual(['2027-05-08', '2028-05-08']);
  });

  test('횟수를 줄여 남는 반복이 모두 뺀 날이면 막는다', () => {
    const db = newDb();
    const id = M.addCalendarEvent(db, { title: '보강', date_from: '2026-12-02', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3], count: 3 }) });
    M.skipCalendarEventOccurrence(db, id, '2026-12-02');
    expect(plan(db, act('event_update', { target: { event_id: id }, changes: { repeat: 'FREQ=WEEKLY;BYDAY=WE;COUNT=1' } })).error).toMatch('모두 따로 지운 날');
  });
});

describe('반복의 한 날 빼기', () => {
  test('바로 빼고 되돌린다 — 반복하는 날이 아니거나 이미 뺐거나 남은 날이 그것뿐이면 막는다', () => {
    const db = newDb();
    const id = swim(db);
    const { step, records } = runOne(db, act('event_skip', { target: { event_id: id }, changes: { date: '2026-12-09' } }));
    expect(step.auto).toBe(true);
    expect(step.title).toBe('수영 — 12/09(수)만 빼기');
    expect(dates(db, id, '2026-12-01', '2026-12-16')).toEqual(['2026-12-02', '2026-12-16']);
    expect(plan(db, act('event_skip', { target: { event_id: id }, changes: { date: '2026-12-09' } })).error).toMatch('이미 뺀 날');
    expect(plan(db, act('event_skip', { target: { event_id: id }, changes: { date: '2026-12-10' } })).error).toMatch('반복하는 날이 아니에요');
    expect(undoPlan(db, records)).toEqual({ undone: 1, kept: 0 });
    expect(M.getCalendarEventSkips(db, id)).toEqual([]);

    const once = M.addCalendarEvent(db, { title: '보강', date_from: '2026-12-02', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3], count: 2 }) });
    M.skipCalendarEventOccurrence(db, once, '2026-12-02');
    expect(plan(db, act('event_skip', { target: { event_id: once }, changes: { date: '2026-12-09' } })).error).toMatch('남은 반복이 이 날뿐');
    const single = M.addCalendarEvent(db, { title: '병원', date_from: '2026-12-09' });
    expect(plan(db, act('event_skip', { target: { event_id: single }, changes: { date: '2026-12-09' } })).error).toMatch('반복 일정이 아니에요');
  });

  test('여러 날 반복 일정은 그 기간의 아무 날을 말해도 그 반복을 뺀다', () => {
    const db = newDb();
    const camp = M.addCalendarEvent(db, { title: '캠핑', date_from: '2027-01-02', date_to: '2027-01-03', repeat_rule: JSON.stringify({ freq: 'monthly', by: 'nth' }) });
    const step = plan(db, act('event_skip', { target: { event_id: camp }, changes: { date: '2027-01-03' } }));
    expect([step.error, step.data.date]).toEqual(['', '2027-01-02']);
  });
});
