/**
 * @vitest-environment jsdom
 */
// 현금 관리 창 — 기록 없이 쓴 현금 알림(B-104), 교통카드 충전·잔액(I-076)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import initSqlJs from 'sql.js/dist/sql-asm.js';
import TripCashModal from '../TripCashModal';
import * as M from '../../../services/dbManager';

global.IS_REACT_ACT_ENVIRONMENT = true;
let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });

function makeDb() {
  const { db } = M.createDatabase(SQL);
  db.run('DELETE FROM payment_methods');
  ['신한카드', '현금'].forEach((n, i) => db.run('INSERT INTO payment_methods (name, sort_order) VALUES (?, ?)', [n, i]));
  const trip = M.addCalendarEvent(db, { title: '히로시마', date_from: '2026-12-13', date_to: '2026-12-15', event_type: 'trip' });
  M.addEventCountry(db, trip, '일본', 'JPY', 8.23);
  const event = M.getCalendarEvents(db).find(e => e.id === trip);
  return { db, trip, event };
}

/** 창을 그린다 — 저장(onChanged)마다 dataVersion을 올려 다시 그린다(App과 같이) */
async function render(db, event) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  let version = 0;
  const draw = () => root.render(
    <TripCashModal db={db} dataVersion={version} event={event} onClose={() => {}} onChanged={() => { version += 1; draw(); }} />,
  );
  await act(async () => { draw(); });
  return container;
}
function setValue(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  act(() => { setter.call(el, value); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
}
const click = el => act(() => { el.click(); });
const button = (c, text) => [...c.querySelectorAll('button')].find(b => b.textContent.includes(text));
const field = (c, label) => [...c.querySelectorAll('.tc-field')]
  .find(f => f.querySelector('label')?.textContent.startsWith(label));

test('엔화 환전 기록 없이 현금으로 적은 거래는 마이너스 지갑 대신 따로 알린다', async () => {
  const { db, trip, event } = makeDb();
  M.addTransaction(db, { payment_method: '현금', date: '2026-12-14', budget_category: '여행', detail: '전철', amount: 20625, event_id: trip, foreign_amounts: { JPY: 2506 } });
  const c = await render(db, event);

  expect(c.querySelector('.tc-summary').textContent).toContain('아직 환전/출금·충전 기록이 없습니다');
  expect(c.querySelector('.tc-chip-neg')).toBeNull();
  const notice = c.querySelector('.tc-untracked');
  expect(notice.textContent).toContain('현금(으)로 적은 2,506 JPY');
  expect(notice.textContent).toContain('환전·출금 기록이 없어 남은 현금에서 빼지 않았습니다');
  expect(notice.querySelector('.tc-untracked-rows').textContent).toContain('12-14 전철');
});

test('교통카드 충전 — 새 카드를 결제수단으로 만들고 현금에서 옮겨 두 잔액을 보인다', async () => {
  const { db, trip, event } = makeDb();
  M.addEventCashFlow(db, { event_id: trip, date: '2026-12-13', type: 'exchange', currency: 'JPY', amount: 10000, krw_cost: 90000 });
  const c = await render(db, event);

  click(button(c, '환전·충전'));
  click(button(c, '교통카드 충전'));
  expect(field(c, '카드').querySelector('select').value).toBe('__new__');
  setValue(c.querySelector('input[aria-label="새 카드 이름"]'), 'ICOCA');
  setValue(field(c, '충전한 금액').querySelector('input'), '2000');
  expect(button(c, '이 여행의 현금으로').classList.contains('active')).toBe(true);
  expect(button(c, '이 여행의 현금으로').textContent).toContain('남은 현금 10,000 JPY');
  click(button(c, '충전 기록'));

  expect(c.querySelector('.tc-error')).toBeNull();
  expect(M.getPaymentMethods(db)).toContain('ICOCA');
  expect(c.querySelector('.tc-summary-label').textContent).toBe('남은 현금·카드 잔액');
  expect([...c.querySelectorAll('.tc-chip')].map(el => el.textContent)).toEqual(['현금8,000JPY', 'ICOCA2,000JPY']);
  expect(c.querySelector('.tc-wallet-tip').textContent).toContain("결제수단을 'ICOCA'(으)로");

  // 내역: 현금 쪽은 '카드 충전', 카드 쪽은 '충전'
  click(button(c, '내역'));
  const types = [...c.querySelectorAll('.tc-flow')].map(el => el.querySelector('.tc-flow-top').textContent.replace(/\d{4}-\d{2}-\d{2}/, ''));
  expect(types).toEqual(['ICOCA충전', '카드 충전', '환전/출금']);
});

test('현금 기록이 모자라면 현금 충전은 고를 수 없고, 그 밖의 돈으로 낸 원화를 비워도 된다', async () => {
  const { db, event } = makeDb();
  db.run("INSERT INTO payment_methods (name, sort_order) VALUES ('교통카드', 9)");
  const c = await render(db, event);
  click(button(c, '환전·충전'));
  click(button(c, '교통카드 충전'));
  setValue(field(c, '카드').querySelector('select'), '교통카드');
  setValue(field(c, '충전한 금액').querySelector('input'), '3000');
  expect(button(c, '이 여행의 현금으로').disabled).toBe(true);
  expect(button(c, '그 밖의 돈으로').classList.contains('active')).toBe(true);
  click(button(c, '충전 기록'));
  expect([...c.querySelectorAll('.tc-chip')].map(el => el.textContent)).toEqual(['교통카드3,000JPY']);
});
