/**
 * @vitest-environment jsdom
 */
// 일정 입력 창 — 시작일을 고르면 종료일이 따라온다 (I-071): 비었으면 같은 날, 있으면 기간을 지켜 옮김
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import initSqlJs from 'sql.js/dist/sql-asm.js';
import { EventForm, endDateForStart, eventSpanDays } from '../CalendarView';
import * as M from '../../../services/dbManager';

global.IS_REACT_ACT_ENVIRONMENT = true;
let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });

const roots = [];
afterEach(() => {
  roots.splice(0).forEach(({ root, container }) => { act(() => root.unmount()); container.remove(); });
});

async function render(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => { root.render(element); });
  return container;
}
async function type(el, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const dateInputs = c => [...c.querySelectorAll('.cv-form-body input[type="date"]')].slice(0, 2);

function form(db, props) {
  const types = M.getCalendarEventTypes(db);
  return <EventForm db={db} eventTypes={types} eventTypeMap={Object.fromEntries(types.map(t => [t.value, t]))}
    onSave={() => {}} onDelete={() => {}} onCancel={() => {}} {...props} />;
}

describe('종료일 계산', () => {
  // [설명, 옛 시작일, 옛 종료일, 새 시작일, 기억한 기간(일수, 모르면 null), 새 종료일]
  test.each([
    ['비었으면 같은 날', '', '', '2026-12-10', null, '2026-12-10'],
    ['하루짜리는 같이 옮김', '2026-12-10', '2026-12-10', '2026-12-15', 0, '2026-12-15'],
    ['기간을 지켜 옮김', '2026-12-10', '2026-12-12', '2026-12-20', 2, '2026-12-22'],
    ['달·해를 넘어도', '2026-12-30', '2027-01-02', '2027-02-27', 3, '2027-03-02'],
    ['앞으로 옮겨도', '2026-12-20', '2026-12-22', '2026-12-01', 2, '2026-12-03'],
    ['시작일을 지우면 하루짜리 종료일도 비움', '2026-12-10', '2026-12-10', '', 0, ''],
    ['시작일을 지워도 여러 날이면 종료일은 그대로', '2026-12-10', '2026-12-12', '', 2, '2026-12-12'],
    ['기간을 모르는데(종료일만 먼저) 종료일이 뒤면 그대로', '', '2026-12-12', '2026-12-10', null, '2026-12-12'],
    ['기간을 모르는데 종료일이 앞이면 시작일로', '', '2026-12-05', '2026-12-10', null, '2026-12-10'],
    ['뒤바뀌어 저장된 예전 일정은 하루짜리로', '2026-12-10', '2026-12-08', '2026-12-20', null, '2026-12-20'],
    ['연도를 치는 중(맞지 않는 날짜)에는 그대로', '2026-12-10', '2026-12-12', '0002-12-10', 2, '2026-12-12'],
  ])('%s', (_, from, to, next, span, expected) => {
    expect(endDateForStart(next, from, to, span)).toBe(expected);
  });

  test('연도를 한 자씩 치는 동안 값이 여러 번 바뀌어도 기간이 지켜진다', () => {
    let from = '2026-12-10';
    let to = '2026-12-12';
    let span = eventSpanDays(from, to);
    ['0002-12-10', '0020-12-10', '0202-12-10', '2027-12-10'].forEach((next) => {
      to = endDateForStart(next, from, to, span);
      span = eventSpanDays(next, to) ?? span;
      from = next;
    });
    expect([from, to]).toEqual(['2027-12-10', '2027-12-12']);
  });
});

describe('입력 창', () => {
  test('새 일정 — 시작일을 고르면 빈 종료일이 같은 날로, 시작일을 옮기면 기간만큼 따라온다', async () => {
    const { db } = M.createDatabase(SQL);
    const c = await render(form(db, { editingEvent: null }));
    const [start, end] = dateInputs(c);
    expect([start.value, end.value]).toEqual(['', '']);
    await type(start, '2026-12-10');
    expect(end.value).toBe('2026-12-10');
    await type(end, '2026-12-12');
    await type(start, '2026-12-24');
    expect([start.value, end.value]).toEqual(['2026-12-24', '2026-12-26']);
  });

  test('날짜를 눌러 열면 종료일도 그날로 채워 둔다', async () => {
    const { db } = M.createDatabase(SQL);
    const c = await render(form(db, { editingEvent: null, initialDateFrom: '2026-12-05' }));
    expect(dateInputs(c).map(i => i.value)).toEqual(['2026-12-05', '2026-12-05']);
  });

  test('여러 날 일정을 고칠 때 시작일을 옮기면 종료일도 같은 만큼', async () => {
    const { db } = M.createDatabase(SQL);
    const id = M.addCalendarEvent(db, { title: '제주', date_from: '2026-12-24', date_to: '2026-12-27', event_type: 'trip' });
    const c = await render(form(db, { editingEvent: M.getCalendarEvent(db, id) }));
    const [start, end] = dateInputs(c);
    await type(start, '2027-01-07');
    expect(end.value).toBe('2027-01-10');
    // 컴퓨터에서 연도를 한 자씩 쳐도
    for (const y of ['0002-01-07', '0020-01-07', '0202-01-07', '2028-01-07']) await type(start, y);
    expect(end.value).toBe('2028-01-10');
  });
});
