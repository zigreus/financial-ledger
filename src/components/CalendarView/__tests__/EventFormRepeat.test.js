/**
 * @vitest-environment jsdom
 */
// 일정 입력 창의 반복·자동 유형·색, 반복 일정의 한 날을 고치고 지울 때 묻는 창 (I-069)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import initSqlJs from 'sql.js/dist/sql-asm.js';
import { EventForm } from '../CalendarView';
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
async function choose(el, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
// 범위 단추는 아래에 알림 글이 붙을 수 있어 앞부분으로 찾는다
const button = (c, text) => [...c.querySelectorAll('button')].find(b => b.textContent.trim() === text)
  || [...c.querySelectorAll('.cv-rp-scope-btn')].find(b => b.firstChild?.textContent === text);
const click = async (el) => { await act(async () => { el.click(); }); };

function form(db, props) {
  const types = M.getCalendarEventTypes(db);
  const handlers = { onSave: vi.fn(), onDelete: vi.fn(), onCancel: vi.fn() };
  return {
    handlers,
    el: <EventForm db={db} eventTypes={types} eventTypeMap={Object.fromEntries(types.map(t => [t.value, t]))} {...handlers} {...props} />,
  };
}

test('새 일정 — 제목을 보고 유형을 고르고, 매주 반복으로 저장한다(색은 자동)', async () => {
  const { db } = M.createDatabase(SQL);
  const { el, handlers } = form(db, { editingEvent: null, initialDateFrom: '2026-12-02' });
  const c = await render(el);
  await type(c.querySelector('input[placeholder="일정 제목"]'), '치과 정기검진');
  expect(c.querySelector('.cv-form-type-chip.active').textContent).toBe('병원·건강');
  expect(c.textContent).toContain('제목을 보고 골랐습니다');
  const select = c.querySelector('#cv-rp-select');
  expect([...select.options].map(o => o.textContent)).toContain('매년 음력 10월 24일');
  await choose(select, 'weekly');
  expect(c.textContent).toContain('🔁 매주 수요일');
  await click(button(c, '횟수'));
  await type(c.querySelector('input[aria-label="반복 횟수"]'), '4');
  expect(c.textContent).toContain('🔁 매주 수요일, 4회');
  await click(c.querySelector('.cv-form-save-btn'));
  expect(handlers.onSave).toHaveBeenCalled();
  const saved = M.getCalendarEvents(db)[0];
  expect(saved).toMatchObject({ title: '치과 정기검진', event_type: 'health', color: '' });
  expect(JSON.parse(saved.repeat_rule)).toMatchObject({ freq: 'weekly', weekdays: [3], count: 4 });
});

test('직접 설정 — 2주마다 월·수, 잘못된 횟수는 저장하지 않는다', async () => {
  const { db } = M.createDatabase(SQL);
  const { el, handlers } = form(db, { editingEvent: null, initialDateFrom: '2026-12-02' });
  const c = await render(el);
  await type(c.querySelector('input[placeholder="일정 제목"]'), '영어');
  await choose(c.querySelector('#cv-rp-select'), 'custom');
  await choose(c.querySelector('select[aria-label="반복 간격"]'), '2');
  await click(button(c, '월'));
  expect(c.textContent).toContain('🔁 2주마다 월·수요일');
  await click(button(c, '횟수'));
  await type(c.querySelector('input[aria-label="반복 횟수"]'), '열번');
  await click(c.querySelector('.cv-form-save-btn'));
  expect(c.textContent).toContain('반복 횟수를 1~999 사이 숫자로 입력하세요');
  expect(handlers.onSave).not.toHaveBeenCalled();
  await click(button(c, '계속'));
  await click(c.querySelector('.cv-form-save-btn'));
  expect(handlers.onSave).toHaveBeenCalled();
  expect(JSON.parse(M.getCalendarEvents(db)[0].repeat_rule)).toMatchObject({ freq: 'weekly', interval: 2, weekdays: [1, 3], count: 0 });
});

describe('반복 일정의 한 날', () => {
  function setup() {
    const { db } = M.createDatabase(SQL);
    const id = M.addCalendarEvent(db, { title: '수영', date_from: '2026-12-02', event_type: 'exercise', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3] }) });
    const occ = M.getCalendarEventsInRange(db, '2026-12-16', '2026-12-16')[0];
    return { db, id, occ };
  }

  test('제목을 고쳐 \'이 일정만\'을 고르면 그날만 따로 바뀐다', async () => {
    const { db, id, occ } = setup();
    const { el, handlers } = form(db, { editingEvent: occ });
    const c = await render(el);
    expect(c.textContent).toContain('🔁 반복 일정 · 매주 수요일');
    expect(c.querySelector('input[type="date"]').value).toBe('2026-12-16');
    await type(c.querySelector('input[placeholder="일정 제목"]'), '수영 (휴강 보충)');
    await click(c.querySelector('.cv-form-save-btn'));
    expect(c.textContent).toContain('바꾼 내용을 어디까지 적용할까요?');
    expect([...c.querySelectorAll('.cv-rp-scope-btn')].map(b => b.textContent)).toEqual(['이 일정만', '이 일정과 이후 일정', '모든 반복 일정']);
    await click(button(c, '이 일정만'));
    expect(handlers.onSave).toHaveBeenCalled();
    expect(M.getCalendarEventsInRange(db, '2026-12-01', '2026-12-31').map(e => [e.title, e.date_from])).toEqual([
      ['수영', '2026-12-02'], ['수영', '2026-12-09'], ['수영 (휴강 보충)', '2026-12-16'], ['수영', '2026-12-23'], ['수영', '2026-12-30'],
    ]);
    expect(M.getCalendarEventSkips(db, id)).toEqual(['2026-12-16']);
  });

  test('날짜를 하루 옮겨 \'모든 반복 일정\'을 고르면 반복 전체가 그 요일로 — 따로 지운 날은 알리고 비운다', async () => {
    const { db, id, occ } = setup();
    M.skipCalendarEventOccurrence(db, id, '2026-12-09');
    const { el } = form(db, { editingEvent: occ });
    const c = await render(el);
    await type(c.querySelector('input[type="date"]'), '2026-12-17');
    expect(c.textContent).toContain('🔁 매주 목요일');
    await click(c.querySelector('.cv-form-save-btn'));
    expect(c.textContent).toContain('따로 지운 날 1개는 다시 보입니다');
    await click(button(c, '모든 반복 일정'));
    expect(M.getCalendarEvent(db, id).date_from).toBe('2026-12-03');
    expect(M.getCalendarEventSkips(db, id)).toEqual([]);
    expect(M.getCalendarEventsInRange(db, '2026-12-01', '2026-12-24').map(e => e.date_from)).toEqual(['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24']);
  });

  test('한 날에서 규칙을 바꿔 \'모든 반복 일정\'을 고르면, 그 날에서 본 규칙 그대로 반복 일정의 처음부터', async () => {
    const { db } = M.createDatabase(SQL);
    const id = M.addCalendarEvent(db, { title: '모임', date_from: '2026-01-06', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [2] }) });
    const occ = M.getCalendarEventsInRange(db, '2026-03-10', '2026-03-10')[0];
    const { el } = form(db, { editingEvent: occ });
    const c = await render(el);
    await choose(c.querySelector('#cv-rp-select'), 'monthly');
    expect(c.textContent).toContain('🔁 매월 10일');
    await click(c.querySelector('.cv-form-save-btn'));
    expect([...c.querySelectorAll('.cv-rp-scope-btn')].map(b => b.firstChild.textContent)).toEqual(['이 일정과 이후 일정', '모든 반복 일정']);
    await click(button(c, '모든 반복 일정'));
    expect(M.getCalendarEventsInRange(db, '2026-01-01', '2026-03-31').filter(e => e.id === id).map(e => e.date_from))
      .toEqual(['2026-01-10', '2026-02-10', '2026-03-10']);
  });

  test('이름만 고쳐 \'모든 반복 일정\'을 고르면 반복 일정의 날짜와 지운 날은 그대로', async () => {
    const { db, id, occ } = setup();
    M.skipCalendarEventOccurrence(db, id, '2026-12-09');
    const { el } = form(db, { editingEvent: occ });
    const c = await render(el);
    await type(c.querySelector('input[placeholder="일정 제목"]'), '아쿠아로빅');
    await click(c.querySelector('.cv-form-save-btn'));
    expect(c.textContent).not.toContain('다시 보입니다');
    await click(button(c, '모든 반복 일정'));
    expect(M.getCalendarEvent(db, id)).toMatchObject({ title: '아쿠아로빅', date_from: '2026-12-02' });
    expect(M.getCalendarEventSkips(db, id)).toEqual(['2026-12-09']);
  });

  test('마지막 반복을 종료일 뒤로 \'이 일정만\' 옮겨도 막히지 않는다', async () => {
    const { db } = M.createDatabase(SQL);
    const id = M.addCalendarEvent(db, { title: '수영', date_from: '2026-12-02', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3], until: '2026-12-30' }) });
    const last = M.getCalendarEventsInRange(db, '2026-12-30', '2026-12-30')[0];
    const { el, handlers } = form(db, { editingEvent: last });
    const c = await render(el);
    await type(c.querySelector('input[type="date"]'), '2027-01-02');
    await click(c.querySelector('.cv-form-save-btn'));
    await click(button(c, '이 일정만'));
    expect(handlers.onSave).toHaveBeenCalled();
    expect(M.getCalendarEventSkips(db, id)).toEqual(['2026-12-30']);
    expect(M.getCalendarEventsInRange(db, '2026-12-28', '2027-01-31').map(e => [e.id === id, e.date_from])).toEqual([[false, '2027-01-02']]);
  });

  test('반복을 바꾸면 \'이 일정만\'은 고를 수 없다', async () => {
    const { db, occ } = setup();
    const { el } = form(db, { editingEvent: occ });
    const c = await render(el);
    await choose(c.querySelector('#cv-rp-select'), 'daily');
    await click(c.querySelector('.cv-form-save-btn'));
    expect([...c.querySelectorAll('.cv-rp-scope-btn')].map(b => b.textContent)).toEqual(['이 일정과 이후 일정', '모든 반복 일정']);
  });

  test('삭제 — \'이 일정과 이후 일정 삭제\'는 반복을 그 앞에서 끝낸다', async () => {
    const { db, id, occ } = setup();
    const { el, handlers } = form(db, { editingEvent: occ });
    const c = await render(el);
    await click(c.querySelector('.cv-form-delete-btn'));
    expect(c.textContent).toContain('어떤 일정을 지울까요?');
    await click(button(c, '이 일정과 이후 일정 삭제'));
    expect(handlers.onDelete).toHaveBeenCalled();
    expect(JSON.parse(M.getCalendarEvent(db, id).repeat_rule).until).toBe('2026-12-09');
  });

  test('반복하는 날이 그대로인 날짜 옮김은 \'모든 반복 일정\'에 적용되지 않는다고 알린다', async () => {
    const { db } = M.createDatabase(SQL);
    const id = M.addCalendarEvent(db, { title: '격주 모임', date_from: '2026-01-05', repeat_rule: JSON.stringify({ freq: 'weekly', interval: 2, weekdays: [1] }) });
    const occ = M.getCalendarEventsInRange(db, '2026-01-19', '2026-01-19')[0];
    const { el } = form(db, { editingEvent: occ });
    const c = await render(el);
    await type(c.querySelector('input[type="date"]'), '2026-01-26');
    await click(c.querySelector('.cv-form-save-btn'));
    expect(c.textContent).toContain('옮긴 날짜는 반복하는 날이 그대로라 모든 반복에는 적용되지 않습니다');
    await click(button(c, '이 일정만'));
    expect(M.getCalendarEventsInRange(db, '2026-01-01', '2026-02-28').map(e => [e.id === id, e.date_from])).toEqual([
      [true, '2026-01-05'], [false, '2026-01-26'], [true, '2026-02-02'], [true, '2026-02-16'],
    ]);
  });

  test('남은 반복이 이것뿐이면 묻지 않고 일정 전체 삭제로', async () => {
    const { db } = M.createDatabase(SQL);
    const id = M.addCalendarEvent(db, { title: '보강', date_from: '2026-12-02', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3], count: 2 }) });
    M.skipCalendarEventOccurrence(db, id, '2026-12-02');
    const last = M.getCalendarEventsInRange(db, '2026-12-09', '2026-12-09')[0];
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { el, handlers } = form(db, { editingEvent: last });
    const c = await render(el);
    await click(c.querySelector('.cv-form-delete-btn'));
    expect(c.querySelector('.cv-rp-scope')).toBeNull();
    expect(confirm.mock.calls[0][0]).toContain('반복 일정을 모두 삭제할까요?');
    expect(handlers.onDelete).toHaveBeenCalled();
    expect(M.getCalendarEvent(db, id)).toBeNull();
    confirm.mockRestore();
  });

  test('첫 반복을 열면 \'이후\'는 없다 (모두와 같다)', async () => {
    const { db } = setup();
    const first = M.getCalendarEventsInRange(db, '2026-12-02', '2026-12-02')[0];
    const { el } = form(db, { editingEvent: first });
    const c = await render(el);
    await click(c.querySelector('.cv-form-delete-btn'));
    expect([...c.querySelectorAll('.cv-rp-scope-btn')].map(b => b.textContent)).toEqual(['이 일정만 삭제', '모든 반복 일정 삭제']);
  });
});
