/**
 * @vitest-environment jsdom
 */
// 다른 후보 줄 — 보이는 글이 '이걸로'가 실제로 바꾸는 것과 같아야 한다 (I-062)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import initSqlJs from 'sql.js';
import SuggestionDetails, { Alternatives } from '../SuggestionCard';
import { patchListItem } from '../SuggestionItem';
import { applyAlternative, otherAlternatives, suggestionToTransaction, TODAY_RATE_WARNING } from '../../../services/receiptAssistant';
import { buildPhotoSuggestions } from '../../../services/photoEntry';
import {
  addTransactionRow, createDatabase, ensureSubCategory, getAllSubCategories, getSubCategories, getTransactions, withTransaction,
} from '../../../services/dbManager';

global.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const alt = (kind, sub, detail) => ({
  kind, budget_category: '식비', sub_category: sub, detail, historyDetail: '', historyCount: 0, detailSource: 'text', categorySource: 'ai',
});
const suggestion = detail => ({
  detail, budget_category: '식비', sub_category: '점심',
  alternatives: [alt('first', '점심', '케이크'), alt('second', '간식', '케이크'), alt('past', '커피', '메가')],
});

test('세부내역은 고르면 바뀔 때만 함께 보이고, 직접 고친 세부내역이면 분류만 보인다', () => {
  act(() => root.render(<Alternatives s={suggestion('케이크')} onUse={() => {}} />));
  expect([...container.querySelectorAll('.rs-alt b')].map(b => b.textContent)).toEqual(['식비 > 간식', '메가 · 식비 > 커피']);

  act(() => root.render(<Alternatives s={suggestion('케이크 엄마 생신')} onUse={() => {}} />));
  expect([...container.querySelectorAll('.rs-alt b')].map(b => b.textContent)).toEqual(['식비 > 간식', '식비 > 커피']);
});

async function ledger() {
  const SQL = await initSqlJs();
  const { db } = createDatabase(SQL, null);
  db.run("INSERT INTO payment_methods (name) VALUES ('토스카드')");
  db.run("INSERT INTO budget_categories (name) VALUES ('여행'),('식비')");
  db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('여행','기타'),('식비','점심')");
  return db;
}

const photo = over => ({
  date: '2026-12-01', merchant: '미라이 메디컬센터', total: 3000, currency: 'JPY', is_cancel: false,
  payment_hint: '', payment_method: '토스카드', category: '여행 > 기타', category_alt: '', category_new: '', detail: '',
  items: [], confidence: 'high', ...over,
});
const read = (db, entries, opts) => buildPhotoSuggestions(db, { is_payment: true, kind: 'list', note: '', entries }, opts).suggestions;

test("원화를 오늘 환율로 셌으면 금액 줄에 '오늘 환율' — 목록에서 원화를 직접 고치면 그 표시·알림을 지우고 환율도 맞춘다 (I-072)", async () => {
  const db = await ledger();
  const [s] = read(db, [photo()], { fxRates: { JPY: 8.175597 } });
  expect(s).toMatchObject({ amount: 24527, rate: 8.175597, warnings: [TODAY_RATE_WARNING, '이 날짜에 JPY 여행 일정이 없어 원화 금액만 기록됩니다'] });
  act(() => root.render(<SuggestionDetails suggestion={s} amountSource="receipt" />));
  const amountRow = [...container.querySelectorAll('.rs-row')].find(r => r.querySelector('.rs-row-label').textContent === '금액');
  expect(amountRow.querySelector('.rs-row-value').textContent).toBe('3,000 JPY ≈ 24,527원1 JPY = 8.18원');
  expect(amountRow.querySelector('.rs-src').textContent).toBe('오늘 환율');

  // 원화 말고 다른 것을 고치면 그대로
  expect(patchListItem({ s, checked: false }, { detail: '예약금' }).s.sources.amount).toBe('fx');
  const edited = patchListItem({ s, checked: false }, { amount: 25500 }).s;
  expect(edited).toMatchObject({ amount: 25500, rate: 8.5, warnings: ['이 날짜에 JPY 여행 일정이 없어 원화 금액만 기록됩니다'] });
  expect(edited.sources.amount).toBeUndefined();
  expect(s.sources.amount).toBe('fx'); // 처음 읽은 추천은 그대로(읽은 값으로 되돌리기)
});

test("AI가 권한 새 세부카테고리는 '새로 만들기' 후보 — 고르기만 하면 만들지 않고, 그 거래를 넣을 때 함께 만든다 (I-073)", async () => {
  const db = await ledger();
  const [s] = read(db, [photo({ currency: 'KRW', total: 30000, category_new: '여행 > 의료비' })]);
  const onUse = vi.fn();
  act(() => root.render(<Alternatives s={s} onUse={onUse} />));
  expect(container.querySelector('.rs-alt-label').textContent).toBe('새로 만들기');
  expect(container.querySelector('.rs-alt b').textContent).toBe('여행 > 의료비');
  act(() => container.querySelector('.rs-alt button').click());
  expect(onUse).toHaveBeenCalledWith(expect.objectContaining({ kind: 'new', sub_category: '의료비' }));
  expect(getSubCategories(db, '여행')).toEqual(['기타']); // 고르기만 했다

  const picked = applyAlternative(s, otherAlternatives(s)[0]);
  act(() => root.render(<SuggestionDetails suggestion={picked} db={db} onPatch={() => {}} methods={['토스카드']} />));
  expect(container.textContent).toContain("넣을 때 세부카테고리 '의료비'을(를) 새로 만들어요");

  // 넣을 때 같은 트랜잭션에서 만든다 — 이미 있는 세부카테고리는 표시하지 않는다
  const row = suggestionToTransaction(db, picked);
  expect(row).toMatchObject({ budget_category: '여행', sub_category: '의료비', new_sub_category: true });
  expect(suggestionToTransaction(db, s).new_sub_category).toBeUndefined();
  withTransaction(db, () => addTransactionRow(db, row));
  expect(getSubCategories(db, '여행')).toEqual(['기타', '의료비']);
  expect(getTransactions(db, {}).map(t => t.sub_category)).toEqual(['의료비']);
  expect(suggestionToTransaction(db, picked).new_sub_category).toBeUndefined();
});

test('세부카테고리 쓸 수 있게 하기 — 없으면 만들고, 숨긴 것이면 다시 보이게, 있으면 그대로 (I-073)', async () => {
  const db = await ledger();
  expect(ensureSubCategory(db, '여행', '의료비')).toBe(true);
  db.run("UPDATE sub_categories SET is_hidden = 1 WHERE name = '의료비'");
  expect(ensureSubCategory(db, '여행', '의료비')).toBe(true);
  expect(ensureSubCategory(db, '여행', '의료비')).toBe(false);
  expect(getAllSubCategories(db, '여행').map(x => [x.name, x.is_hidden])).toEqual([['기타', 0], ['의료비', 0]]);
});
