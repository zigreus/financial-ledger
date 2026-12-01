/**
 * @vitest-environment jsdom
 */
// AI 입력 결과에서 일정 고르기 (I-067) — 원화 결제만, 입력 창과 같은 순서·표기, 숨긴 일정도 붙어 있으면 보인다
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import initSqlJs from 'sql.js/dist/sql-asm.js';
import { createDatabase, addCalendarEvent } from '../../../services/dbManager';
import SuggestionDetails, { pickableEvents } from '../SuggestionCard';
import SuggestionItem from '../SuggestionItem';

global.IS_REACT_ACT_ENVIRONMENT = true;

let SQL;
let container;
let root;
beforeAll(async () => { SQL = await initSqlJs(); });
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function makeDb() {
  const { db } = createDatabase(SQL, null);
  db.run("INSERT INTO budget_categories (name) VALUES ('식비'),('여행')");
  db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('식비','점심')");
  return db;
}
const sug = o => ({
  date: '2026-11-08', merchant: '', detail: '케이크', amount: 30000, currency: 'KRW', foreignAmount: null, rate: 0,
  event_id: null, eventTitle: '', payment_method: '현금', budget_category: '식비', sub_category: '점심',
  items: [], alternatives: [], warnings: [], sources: {}, ...o,
});
const picker = () => container.querySelector('select[aria-label="일정"]');
const options = () => [...picker().options].map(o => o.textContent);
const choose = value => act(() => {
  const el = picker();
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('change', { bubbles: true }));
});

test('한 건 화면: 늦은 날짜 먼저·날짜 미정은 끝으로 보이고, 고르면 일정을 붙인다(여행이면 빈 카테고리도)', () => {
  const db = makeDb();
  const undated = addCalendarEvent(db, { title: '이사', event_type: 'general' });
  const jeju = addCalendarEvent(db, { title: '제주 여행', date_from: '2026-11-06', date_to: '2026-11-09', event_type: 'trip' });
  const bday = addCalendarEvent(db, { title: '엄마 생신', date_from: '2026-11-20', event_type: 'occasion' });
  const onPatch = vi.fn();
  const render = s => act(() => root.render(
    <SuggestionDetails suggestion={s} db={db} methods={['현금']} events={pickableEvents(db)} onPatch={onPatch} />,
  ));
  render(sug());
  expect(options()).toEqual(['일정 없음', '엄마 생신 (2026, 11-20)', '제주 여행 (2026, 11-06 ~ 11-09)', '이사']);
  choose(String(bday));
  expect(onPatch).toHaveBeenLastCalledWith({ event_id: bday, eventTitle: '엄마 생신', eventPicked: true });
  render(sug({ budget_category: '', sub_category: '' }));
  choose(String(jeju));
  expect(onPatch).toHaveBeenLastCalledWith({ event_id: jeju, eventTitle: '제주 여행', eventPicked: true, budget_category: '여행', sub_category: '' });
  render(sug({ event_id: undated, eventTitle: '이사' }));
  expect(picker().value).toBe(String(undated));
  choose('');
  expect(onPatch).toHaveBeenLastCalledWith({ event_id: null, eventTitle: '', eventPicked: true });
});

test('외화 결제는 고르지 않고 그 통화의 여행 일정을 글로만 보인다', () => {
  const db = makeDb();
  const tokyo = addCalendarEvent(db, { title: '도쿄 여행', date_from: '2026-11-01', date_to: '2026-11-04', event_type: 'trip' });
  act(() => root.render(
    <SuggestionDetails
      suggestion={sug({ currency: 'JPY', foreignAmount: 1200, amount: 11400, rate: 9.5, event_id: tokyo, eventTitle: '도쿄 여행', sources: { event: 'trip' } })}
      db={db} methods={['현금']} events={pickableEvents(db)} onPatch={() => {}}
    />,
  ));
  expect(picker()).toBeNull();
  expect(container.textContent).toContain('도쿄 여행');
});

test('목록 한 줄: 일정이 없으면 칸이 없고, 붙은 일정이 숨겨졌으면 (숨김)으로 보인다', () => {
  const db = makeDb();
  const item = s => ({ s, checked: true });
  const render = (s, events) => act(() => root.render(
    <SuggestionItem db={db} item={item(s)} methods={['현금']} events={events} onToggle={() => {}} onPatch={() => {}} onFillForm={() => {}} />,
  ));
  render(sug(), pickableEvents(db));
  expect(picker()).toBeNull();
  const hidden = addCalendarEvent(db, { title: '숨긴 모임', date_from: '2026-11-10', event_type: 'general' });
  db.run('UPDATE calendar_events SET is_hidden = 1 WHERE id = ?', [hidden]);
  render(sug({ event_id: hidden, eventTitle: '숨긴 모임' }), pickableEvents(db));
  expect(options()).toEqual(['일정 없음', '숨긴 모임 (숨김)']);
  expect(picker().value).toBe(String(hidden));
});
