/**
 * @vitest-environment jsdom
 */
// 거래 입력의 '남은 현금' — 환전 기록 없는 통화는 보이지 않고(B-104), 교통카드 잔액은 고른 결제수단일 때 이번 거래를 뺀다(I-076)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import initSqlJs from 'sql.js/dist/sql-asm.js';
import TransactionForm from '../TransactionForm';
import * as M from '../../../services/dbManager';
import AIEntry from '../../AIEntry/lazyAIEntry';

vi.mock('../../AIEntry/AIEntry', () => ({ default: () => null }));

global.IS_REACT_ACT_ENVIRONMENT = true;
let SQL;
beforeAll(async () => {
  SQL = await initSqlJs();
  expect(await AIEntry.preload()).toBe(true);
});
beforeEach(() => { try { window.localStorage.clear(); } catch (e) { /* 없음 */ } });

function makeDb() {
  const { db } = M.createDatabase(SQL);
  db.run('DELETE FROM payment_methods');
  ['카드', '현금', 'ICOCA'].forEach((n, i) => db.run('INSERT INTO payment_methods (name, sort_order) VALUES (?, ?)', [n, i]));
  db.run('DELETE FROM budget_categories'); db.run('DELETE FROM sub_categories');
  db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('여행', 0)");
  db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('여행','교통',0), ('여행','쇼핑',1)");
  const trip = M.addCalendarEvent(db, { title: '히로시마', date_from: '2026-12-13', date_to: '2026-12-15', event_type: 'trip' });
  M.addEventCountry(db, trip, '일본', 'JPY', 8.23);
  return { db, trip };
}
async function render(props) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(<TransactionForm onCancel={() => {}} onSave={() => {}} {...props} />); });
  return container;
}
function setValue(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  act(() => { setter.call(el, value); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
}
const selectByLabel = (c, label) => [...c.querySelectorAll('.form-group')]
  .find(g => g.querySelector('label')?.textContent.startsWith(label))?.querySelector('select');
const jpyInput = c => c.querySelector('input[placeholder="JPY 금액 (예: 1200+800)"]');

test('엔화 환전 기록이 없으면 현금으로 적은 엔화가 있어도 남은 현금(-2,506 JPY)을 보이지 않는다', async () => {
  const { db, trip } = makeDb();
  M.addTransaction(db, { payment_method: '현금', date: '2026-12-14', budget_category: '여행', sub_category: '교통',
    detail: '전철', amount: 20625, event_id: trip, foreign_amounts: { JPY: 2506 } });
  const c = await render({ db, editingTx: null });
  setValue(selectByLabel(c, '일정'), String(trip));
  expect(jpyInput(c)).not.toBeNull();
  expect(c.querySelector('.wallet-badge')).toBeNull();
});

test('교통카드로 고르면 카드 잔액에서 이번 거래를 빼서 보이고, 현금은 그대로', async () => {
  const { db, trip } = makeDb();
  M.addEventCashFlow(db, { event_id: trip, date: '2026-12-13', type: 'exchange', currency: 'JPY', amount: 10000, krw_cost: 90000 });
  M.chargeCardWallet(db, { event_id: trip, date: '2026-12-13', currency: 'JPY', amount: 2000, card: 'ICOCA', source: 'cash' });
  const c = await render({ db, editingTx: null });
  setValue(selectByLabel(c, '일정'), String(trip));

  const badge = () => c.querySelector('.wallet-badge');
  expect(badge().querySelector('.wallet-badge-title').textContent).toBe('남은 현금·카드 잔액');
  expect(badge().classList.contains('active')).toBe(false);

  setValue(selectByLabel(c, '결제수단'), 'ICOCA');
  setValue(jpyInput(c), '230');
  const items = [...badge().querySelectorAll('.wallet-badge-item')].map(el => el.textContent);
  expect(badge().classList.contains('active')).toBe(true);
  expect(items).toEqual(['현금 8,000 JPY', 'ICOCA 2,000 JPY → 1,770']);

  setValue(selectByLabel(c, '결제수단'), '현금');
  expect([...badge().querySelectorAll('.wallet-badge-item')].map(el => el.textContent))
    .toEqual(['현금 8,000 JPY → 7,770', 'ICOCA 2,000 JPY']);
});
