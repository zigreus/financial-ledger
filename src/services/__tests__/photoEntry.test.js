// 사진으로 입력 (I-052) — 영수증 여러 장·카드 이용내역 캡처의 여러 결제를 한 번에 읽는다
import initSqlJs from 'sql.js';
import { createDatabase, addTransaction } from '../dbManager';
import { buildPhotoSuggestions, buildPhotoPrompt, cleanPhotoNotes, markDuplicates, isPaymentGateway, analyzePhotos } from '../photoEntry';
import { todayStr, addDays } from '../dateUtils';
import { otherAlternatives, CATEGORY_ALT_RULE, CATEGORY_NEW_RULE, LOW_CONFIDENCE_WARNING, TODAY_RATE_WARNING } from '../receiptAssistant';
import { analyzeWithAI } from '../aiClient';
import { clearRateCache } from '../exchangeRates';

vi.mock('../aiClient', async (importOriginal) => ({ ...(await importOriginal()), analyzeWithAI: vi.fn() }));

let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });

const TODAY = todayStr();
const D1 = addDays(TODAY, -3);
const D2 = addDays(TODAY, -2);

function makeDb() {
  const { db } = createDatabase(SQL, null);
  db.run('DELETE FROM payment_methods');
  ['현대EV', '신한카드', '현금'].forEach((n, i) => db.run('INSERT INTO payment_methods (name, sort_order) VALUES (?, ?)', [n, i]));
  db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('식비', 0), ('교통', 1)");
  db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('식비', '외식', 0), ('교통', '충전', 0)");
  return db;
}

// 세부카테고리마다의 예(많이 쓴 5개, I-064)에도 들지 않게 — 그 세부카테고리에 더 많이 쓴 세부내역 5개를 넣는다
function crowdExamples(db, cat, sub) {
  for (let i = 0; i < 5; i++) {
    for (let k = 0; k < 3; k++) addTransaction(db, { payment_method: '현금', date: D1, budget_category: cat, sub_category: sub, detail: `${sub}${i}`, amount: 1000 });
  }
}

const entry = (over = {}) => ({
  date: D1, merchant: '가게', total: 10000, currency: 'KRW', is_cancel: false,
  payment_hint: '현대카드 EV', payment_method: '현대EV', category: '식비 > 외식', detail: '',
  items: [], confidence: 'high', ...over,
});

test('결제 내역 목록 — 결제마다 한 건, 목록의 결제수단·분류로 맞춘다', () => {
  const db = makeDb();
  const { suggestions, cancels } = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '',
    entries: [
      entry({ merchant: '한국전력 충전소', total: 15400, category: '교통 > 충전' }),
      entry({ merchant: '김밥천국', total: 8000, items: [{ name: '김밥', amount: 8000 }] }),
    ],
  });
  expect(cancels).toEqual([]);
  expect(suggestions.map(s => [s.merchant, s.amount, s.payment_method, s.budget_category, s.sub_category])).toEqual([
    ['한국전력 충전소', 15400, '현대EV', '교통', '충전'],
    ['김밥천국', 8000, '현대EV', '식비', '외식'],
  ]);
  expect(suggestions[1].items).toEqual([]);          // 여러 건이면 품목은 보이지 않는다
  expect(suggestions.every(s => !s.duplicateOf && !s.batchDuplicate && !s.pairedCancel)).toBe(true);
});

test('영수증 한 장이면 품목과 알릴 점을 그 건에 붙인다 (예전 영수증 화면과 같음)', () => {
  const db = makeDb();
  const { suggestions } = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'receipt', note: '아래쪽이 흐립니다',
    entries: [entry({ items: [{ name: '김밥', amount: 8000 }] })],
  });
  expect(suggestions).toHaveLength(1);
  expect(suggestions[0].items).toEqual([{ name: '김밥', amount: 8000 }]);
  expect(suggestions[0].warnings).toContain('아래쪽이 흐립니다');
});

test('가계부에 이미 있는 결제(계속 받는 내역의 겹친 부분)는 duplicateOf로 표시한다', () => {
  const db = makeDb();
  addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '식비', sub_category: '외식', detail: '김밥천국', amount: 8000 });
  const { suggestions } = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '',
    entries: [entry({ merchant: '김밥천국', total: 8000 }), entry({ merchant: '스타벅스', total: 5000 })],
  });
  expect(suggestions[0].duplicateOf).toEqual(expect.objectContaining({ detail: '김밥천국' }));
  expect(suggestions[1].duplicateOf).toBeNull();
});

test('겹쳐 찍은 같은 결제는 뒤의 것을 batchDuplicate로, 취소 줄은 넣지 않고 같은 결제와 짝짓는다', () => {
  const db = makeDb();
  const { suggestions, cancels } = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '',
    entries: [
      entry({ merchant: '주유소', total: 50000 }),
      entry({ merchant: '주유소', total: 50000 }),
      entry({ merchant: '쿠팡', total: 23000 }),
      entry({ merchant: '쿠팡', total: 23000, is_cancel: true, date: D2 }),
      entry({ merchant: '옛날가게', total: -4000, date: D2 }),   // 음수로만 적힌 취소
    ],
  });
  expect(suggestions.map(s => [s.merchant, !!s.batchDuplicate, !!s.pairedCancel])).toEqual([
    ['주유소', false, false],
    ['주유소', true, false],
    ['쿠팡', false, true],
  ]);
  expect(cancels.map(c => [c.merchant, c.amount, c.paired])).toEqual([['쿠팡', 23000, true], ['옛날가게', 4000, false]]);
});

test('가게 표기가 달라도 같은 세부내역·결제수단·날짜·금액으로 맞춰졌으면 겹친 결제로 본다', () => {
  const db = makeDb();
  const { suggestions } = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '',
    entries: [entry({ merchant: '스타벅스 강남점', detail: '스타벅스', total: 5000 }), entry({ merchant: 'STARBUCKS', detail: '스타벅스', total: 5000 })],
  });
  expect(suggestions.map(s => !!s.batchDuplicate)).toEqual([false, true]);
});

test('현대카드 앱 이용내역 캡처 두 장(사용자 예시) — 날짜별로 모두 넣고, 같은 가게·금액이라도 날짜가 다르면 따로', () => {
  const db = makeDb();
  // 이미 넣어 둔 11/9 결제 — 내역을 다시 받아도 두 번 넣지 않는다
  addTransaction(db, { payment_method: '현대EV', date: '2026-11-09', budget_category: '교통', sub_category: '충전', detail: '대득에너지', amount: 1000 });
  const card = (date, merchant, total) => entry({ date, merchant, total, payment_hint: 'Hyundai EV카드', category: '모름' });
  const { suggestions, cancels } = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '',
    entries: [
      card('2026-11-08', '네이버페이', 43950),
      card('2026-11-08', '신성통상TOPTEN엔터식스안양', 109700),
      card('2026-11-08', '다이소아성산업', 1000),
      card('2026-11-08', '네이버페이', 23900),
      card('2026-11-07', '다이소아성산업', 3000),
      card('2026-11-11', '와플사이', 4500),
      card('2026-11-11', '다이소아성산업', 3000),
      card('2026-11-11', '한살림서울협동조합', 24120),
      card('2026-11-11', '네이버페이', 51500),
      card('2026-11-10', '전기차충전 - 한국자동차환경협회(사)', 4352),
      card('2026-11-09', '귀뚜라미에너지시흥고객센터', 14000),
      card('2026-11-09', '대득에너지금천셀프주유소', 1000),
    ],
  }, { today: '2026-11-11' });
  expect(cancels).toEqual([]);
  expect(suggestions).toHaveLength(12);
  expect(suggestions.every(s => s.payment_method === '현대EV' && s.sources.date === 'receipt')).toBe(true);
  // 11/11 합계는 앱 달력의 83,120원과 같다
  expect(suggestions.filter(s => s.date === '2026-11-11').reduce((n, s) => n + s.amount, 0)).toBe(83120);
  expect(suggestions.filter(s => s.batchDuplicate)).toEqual([]);   // 11/7·11/11 다이소 3,000원은 서로 다른 결제
  expect(suggestions.filter(s => s.duplicateOf).map(s => s.merchant)).toEqual(['대득에너지금천셀프주유소']);
});

test('이미 넣은 거래는 한 줄하고만 짝짓고, 결제수단과 이름이 다 맞는 거래를 먼저 고른다', () => {
  const db = makeDb();
  addTransaction(db, { payment_method: '신한카드', date: D1, budget_category: '식비', sub_category: '외식', detail: '다이소', amount: 3000 });
  addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '식비', sub_category: '외식', detail: '다이소', amount: 3000 });
  const base = { date: D1, amount: 3000, merchant: '다이소아성산업', detail: '다이소', payment_method: '현대EV', sources: {} };
  const out = markDuplicates(db, [
    base,
    { ...base, merchant: '다이소 2층', payment_method: '신한카드' },
    { ...base, date: D2 },
  ]);
  expect(out[0].duplicateOf).toEqual(expect.objectContaining({ payment_method: '현대EV' }));
  expect(out[1].duplicateOf).toEqual(expect.objectContaining({ payment_method: '신한카드' }));
  expect(out[2].duplicateOf).toBeNull();                       // 다른 날

  // 같은 날 같은 금액이 둘인데 가계부에는 하나만 있으면 하나만 이미 있는 것
  const twice = markDuplicates(db, [base, { ...base, merchant: '다이소', payment_method: '현대EV' }]);
  expect(twice.filter(s => s.duplicateOf && s.duplicateOf.payment_method === '현대EV')).toHaveLength(1);
});

test('고친 값으로 다시 대조한다 — 금액을 고치면 이미 있는 거래·앞 줄과 더는 겹치지 않는다', () => {
  const db = makeDb();
  addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '식비', sub_category: '외식', detail: '김밥천국', amount: 8000 });
  const s = { date: D1, amount: 8000, merchant: '김밥천국', detail: '김밥천국', payment_method: '현대EV', sources: {} };
  const [a, b] = markDuplicates(db, [s, { ...s }]);
  expect([!!a.duplicateOf, a.batchDuplicate, !!b.duplicateOf, b.batchDuplicate]).toEqual([true, false, false, true]);
  const [c, d] = markDuplicates(db, [{ ...a, amount: 9000 }, b]);
  expect([!!c.duplicateOf, c.batchDuplicate, !!d.duplicateOf, d.batchDuplicate]).toEqual([false, false, true, false]);
});

test('짝은 목록 전체에서 결제수단·이름이 다 맞는 것부터 — 앞 줄이 결제수단만 맞는 거래를 가져가지 않는다', () => {
  const db = makeDb();
  addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '식비', sub_category: '외식', detail: '메가커피', amount: 4500 });
  const base = { date: D1, amount: 4500, payment_method: '현대EV', sources: {} };
  const [a, b] = markDuplicates(db, [{ ...base, merchant: '처음가게', detail: '처음가게' }, { ...base, merchant: '메가커피', detail: '메가커피' }]);
  expect(a.duplicateOf).toBeNull();
  expect(b.duplicateOf).toEqual(expect.objectContaining({ detail: '메가커피' }));
});

test('이 화면에서 바로 넣은 결제(claimed)가 제 거래를 먼저 가져가 다른 줄과 짝짓지 않는다', () => {
  const db = makeDb();
  addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '식비', sub_category: '외식', detail: '가게A', amount: 4500 });
  const base = { date: D1, amount: 4500, payment_method: '현대EV', sources: {} };
  const [r] = markDuplicates(db, [{ ...base, merchant: '가게B', detail: '가게B' }], { claimed: [{ ...base, merchant: '가게A', detail: '가게A' }] });
  expect(r.duplicateOf).toBeNull();
  expect(markDuplicates(db, [{ ...base, merchant: '가게B', detail: '가게B' }])[0].duplicateOf).not.toBeNull();
});

test('결제마다의 메모 — 여러 건이면 그 줄의 aiNote로, 한 건이면 경고로', () => {
  const db = makeDb();
  const many = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '',
    entries: [entry({ merchant: '네이버페이', note: '간편결제라 실제 가게를 알 수 없어요' }), entry({ merchant: '김밥천국', total: 8000, note: '' })],
  }).suggestions;
  expect(many.map(s => s.aiNote)).toEqual(['간편결제라 실제 가게를 알 수 없어요', '']);
  expect(many[0].warnings).toEqual([]);

  const one = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'receipt', note: '아래쪽이 흐립니다',
    entries: [entry({ note: '합계가 반쯤 가려졌어요' })],
  }).suggestions[0];
  expect(one.aiNote).toBeUndefined();
  expect(one.warnings).toEqual(['아래쪽이 흐립니다 · 합계가 반쯤 가려졌어요']);

  // 사진 전체 메모와 결제 메모가 같으면 한 번만
  const same = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'receipt', note: '합계가 흐립니다', entries: [entry({ note: '합계가 흐립니다' })],
  }).suggestions[0];
  expect(same.warnings).toEqual(['합계가 흐립니다']);
});

test('간편결제·결제대행 이름뿐인지 — 회사 표시·결제가 붙어도, 실제 가게가 함께 있으면 아님', () => {
  ['네이버페이', 'NAVER PAY', 'Npay', 'N페이', '네이버페이 결제', '네이버파이낸셜(주)', '(주)카카오페이', '카카오페이(주)',
    '토스페이먼츠(주)', 'TOSS', '비바리퍼블리카', '(주)케이지이니시스', 'NICE PAYMENTS', '나이스페이먼츠', '한국사이버결제']
    .forEach(name => expect([name, isPaymentGateway(name)]).toEqual([name, true]));
  ['카카오페이 - 한살림서울협동조합', '다이소아성산업', '토스트', '쿠팡', '주유소']
    .forEach(name => expect([name, isPaymentGateway(name)]).toEqual([name, false]));
});

test('직접 고쳐야 할 점 — 간편결제는 세부내역·카테고리, AI가 알려 준 것, 날짜를 못 읽으면 날짜 (한 건이면 경고로)', () => {
  const db = makeDb();
  const fixesOf = s => (s.needsFix || []).map(f => [f.text, f.fields]);
  const many = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '',
    entries: [
      entry({ merchant: '네이버페이', total: 43950, needs_fix: '' }),
      entry({ merchant: '알 수 없는 상점 12', total: 5000, needs_fix: '가게 이름이 잘려 무엇인지 모름 — 세부내역을 고쳐 주세요' }),
      entry({ merchant: '김밥천국', total: 8000, needs_fix: '없음' }),           // '없음'은 빈 값
      entry({ merchant: '와플사이', total: 4500, date: '' }),                    // 날짜 머리글이 잘렸다
    ],
  }, { today: TODAY }).suggestions;
  expect(many.map(fixesOf)).toEqual([
    [['네이버페이 결제라 무엇을 샀는지 알 수 없어요 — 세부내역·카테고리를 고쳐 주세요', ['detail', 'budget_category', 'sub_category']]],
    [['가게 이름이 잘려 무엇인지 모름 — 세부내역을 고쳐 주세요', ['date', 'detail', 'amount', 'budget_category', 'sub_category']]],
    [],
    [['날짜를 읽지 못해 오늘 날짜로 두었어요 — 날짜를 골라 주세요', ['date']]],
  ]);

  const one = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '', entries: [entry({ merchant: '네이버페이', total: 43950 })],
  }).suggestions[0];
  expect(one.warnings).toEqual(['네이버페이 결제라 무엇을 샀는지 알 수 없어요 — 세부내역·카테고리를 고쳐 주세요']);
});

test('늘 넣던 대로 분류한 결제는 AI가 고치라고 해도 수정 필요로 보지 않는다', () => {
  const db = makeDb();
  addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '식비', sub_category: '외식', detail: '쿠팡', amount: 12000 });
  const [s] = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '',
    entries: [entry({ merchant: '쿠팡', total: 30000, needs_fix: '무엇을 샀는지 모름' }), entry({ merchant: '마트', total: 1000 })],
  }).suggestions;
  expect(s.sources.category).toBe('history');
  expect(s.needsFix).toEqual([]);
});

test('사진에 보이는 것이 예전 기록보다 먼저 — 가게 표기는 예전대로, 분류는 AI가 사진(품목)을 보고 습관과 달리 골랐으면 그것 (I-062)', () => {
  const db = makeDb();
  db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('생활', 2)");
  db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('생활', '생활용품', 0)");
  addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '식비', sub_category: '외식', detail: '이마트', amount: 12000 });
  addTransaction(db, { payment_method: '현대EV', date: D2, budget_category: '식비', sub_category: '외식', detail: '이마트', amount: 9000 });
  const [byItems, unsure] = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'receipt', note: '',
    entries: [
      entry({ merchant: '(주)이마트 성수점', total: 25000, category: '생활 > 생활용품', items: [{ name: '세제', amount: 25000 }] }),
      entry({ merchant: '(주)이마트 성수점', total: 7000, category: '모름' }),
    ],
  }).suggestions;
  expect(byItems).toMatchObject({ detail: '이마트', historyDetail: '이마트', budget_category: '생활', sub_category: '생활용품' });
  expect(byItems.sources).toMatchObject({ detail: 'history', category: 'ai' });
  expect(otherAlternatives(byItems).map(o => [o.kind, o.sub_category, o.cnt])).toEqual([['past', '외식', 2]]);
  expect(unsure).toMatchObject({ detail: '이마트', budget_category: '식비', sub_category: '외식', categoryGuess: true });
  expect(unsure.sources.category).toBe('history');
});

test('AI가 지시문에서 못 본 습관(많이 쓴 40개 밖)이면 같은 가게의 예전 기록으로 — 바로 넣지 않고 AI가 고른 것은 후보로, AI의 수정 필요도 보인다 (I-062)', () => {
  const db = makeDb();
  db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('생활', 2)");
  db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('생활', '생활용품', 0)");
  for (let i = 0; i < 40; i++) {
    for (let k = 0; k < 3; k++) addTransaction(db, { payment_method: '현금', date: D1, budget_category: '식비', sub_category: '외식', detail: `가게${i}`, amount: 1000 });
  }
  addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '생활', sub_category: '생활용품', detail: '다이소', amount: 5000 });
  addTransaction(db, { payment_method: '현대EV', date: D2, budget_category: '생활', sub_category: '생활용품', detail: '다이소', amount: 3000 });
  crowdExamples(db, '생활', '생활용품');
  expect(buildPhotoPrompt(db, { today: TODAY })).not.toContain('다이소');
  const [s, other] = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'list', note: '',
    entries: [
      entry({ merchant: '다이소 성수점', total: 5000, category: '식비 > 외식', needs_fix: '무엇을 샀는지 모름' }),
      entry({ merchant: '가게', total: 1000 }),
    ],
  }).suggestions;
  expect(s).toMatchObject({ detail: '다이소', budget_category: '생활', sub_category: '생활용품', categoryGuess: true });
  expect(otherAlternatives(s).map(o => [o.kind, o.budget_category, o.sub_category])).toEqual([['ai', '식비', '외식']]);
  expect(s.needsFix.map(f => f.text)).toEqual(['무엇을 샀는지 모름']);
  expect(other.alternatives).toEqual([]);
});

test('지시문이 헷갈릴 때만 2순위(category_alt)를 달라고 하고, 준 2순위는 후보로 (I-062)', () => {
  const db = makeDb();
  expect(buildPhotoPrompt(db, { today: TODAY })).toContain(CATEGORY_ALT_RULE);
  const [s] = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'receipt', note: '', entries: [entry({ merchant: '주유소 편의점', category: '식비 > 외식', category_alt: '교통 > 충전' })],
  }).suggestions;
  expect(otherAlternatives(s).map(o => [o.kind, o.sub_category])).toEqual([['second', '충전']]);
});

// 간편결제 주문 화면 (B-099) — 영수증은 아니지만 상품이 보인다. 카드만 모른다
describe('네이버페이 주문 완료 화면 (사용자 예시, B-099)', () => {
  function naverDb() {
    const db = makeDb();
    db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('정기결제', 2), ('주거/수리', 3), ('쇼핑', 4)");
    db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('정기결제', '연회비', 0), ('주거/수리', '물품', 0), ('쇼핑', '가전', 0)");
    // 네이버페이로 낸 다른 가게 — 이 주문과 상관없다
    addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '정기결제', sub_category: '연회비', detail: '네이버페이 taptap', amount: 30000 });
    return db;
  }
  const order = (over = {}) => ({
    is_payment: true, kind: 'receipt', note: '',
    entries: [entry({
      date: TODAY, merchant: '네이버페이', total: 10900, payment_hint: '', payment_method: '현대EV',
      category: '주거/수리 > 물품', category_alt: '쇼핑 > 가전', detail: '센서등',
      items: [{ name: 'LED 무선 센서등 21CM 동작감지 현관 계단 센스등 붙이는 조명 주광색', amount: 10900 }],
      confidence: 'low', note: '결제 날짜가 화면에 없어 상품주문번호로 짐작', ...over,
    })],
  });

  test('상품으로 세부내역·분류, 네이버페이로 시작하는 다른 가게의 기록은 쓰지 않고, 카드는 짐작하지 않고 묻는다', () => {
    const [s] = buildPhotoSuggestions(naverDb(), order(), { today: TODAY }).suggestions;
    expect(s).toMatchObject({
      detail: '센서등', budget_category: '주거/수리', sub_category: '물품', historyDetail: '', categoryGuess: false,
      payment_method: '', unseenCard: '네이버페이',
    });
    expect(s.sources.category).toBe('ai');
    expect(s.sources.payment_method).toBeUndefined();
    expect(otherAlternatives(s).map(o => [o.kind, o.budget_category, o.sub_category])).toEqual([['second', '쇼핑', '가전']]);
    const said = s.warnings.join(' / ');
    expect(said).not.toContain('무엇을 샀는지 알 수 없어요');                 // 상품이 보인다
    expect(said).toContain('네이버페이에 연결한 카드가 사진에 없어요 — 결제수단을 골라 주세요');
    expect(said).toContain('상품주문번호로 짐작');
    expect(s.warnings).toContain(LOW_CONFIDENCE_WARNING);
    expect(said).not.toContain('흐림');
  });

  test('설명에 카드를 썼으면(AI가 payment_hint로) 그 카드, 간편결제 이름 그대로인 결제수단을 고르면 그것', () => {
    const db = naverDb();
    const [card] = buildPhotoSuggestions(db, order({ payment_hint: '현대카드' }), { today: TODAY }).suggestions;
    expect(card).toMatchObject({ payment_method: '현대EV', unseenCard: '' });
    expect(card.warnings.join(' ')).not.toContain('연결한 카드');
    db.run("INSERT INTO payment_methods (name, sort_order) VALUES ('네이버페이', 9)");
    const [pay] = buildPhotoSuggestions(db, order({ payment_hint: 'N pay', payment_method: '네이버페이' }), { today: TODAY }).suggestions;
    expect(pay).toMatchObject({ payment_method: '네이버페이', unseenCard: '' });
    // 간편결제 이름만 보이는데 다른 카드를 골랐으면 짐작이다
    const [guess] = buildPhotoSuggestions(db, order({ payment_hint: '네이버페이', payment_method: '신한카드' }), { today: TODAY }).suggestions;
    expect(guess).toMatchObject({ payment_method: '', unseenCard: '네이버페이' });
  });

  test('여러 건(페이 앱 결제 내역)이면 줄마다 — 상품이 보인 줄은 결제수단만, 아무것도 없는 줄은 세부내역·카테고리도', () => {
    const fixesOf = s => (s.needsFix || []).map(f => [f.text, f.fields]);
    const { suggestions } = buildPhotoSuggestions(naverDb(), {
      is_payment: true, kind: 'list', note: '',
      entries: [
        entry({ merchant: '네이버페이', detail: '수건', payment_hint: '', category: '주거/수리 > 물품', total: 15900 }),
        entry({ merchant: '네이버페이', detail: '', payment_hint: '', category: '모름', total: 8000 }),
      ],
    }, { today: TODAY });
    const card = ['네이버페이에 연결한 카드가 사진에 없어요 — 결제수단을 골라 주세요', ['payment_method']];
    expect(suggestions.map(fixesOf)).toEqual([
      [card],
      [['네이버페이 결제라 무엇을 샀는지 알 수 없어요 — 세부내역·카테고리를 고쳐 주세요', ['detail', 'budget_category', 'sub_category']], card],
    ]);
    expect(suggestions.map(s => [s.detail, s.budget_category])).toEqual([['수건', '주거/수리'], ['네이버페이', '']]);
  });

  test('지시문 — 주문 화면은 영수증처럼 상품으로, 간편결제의 카드는 습관으로 짐작하지 않는다', () => {
    const prompt = buildPhotoPrompt(naverDb(), { today: TODAY });
    expect(prompt).toContain('주문·결제 완료 화면');
    expect(prompt).toContain('detail은 무엇인지 알 수 있는 짧은 상품 이름');
    expect(prompt).toContain('입력 습관으로 카드를 짐작하지 않는다');
    expect(prompt).toContain('주문번호가 날짜로 시작하면');
    expect(prompt).toContain('결제수단 목록에 그 간편결제 자체가 있으면 그것');
  });

  test('다른 간편결제를 고르면 짐작이다, AI가 예전 기록을 따라 세부내역을 적었으면 산 상품에 맞는지 확인받는다', () => {
    const db = naverDb();
    db.run("INSERT INTO payment_methods (name, sort_order) VALUES ('카카오페이', 9)");
    const [kakao] = buildPhotoSuggestions(db, order({ payment_hint: '네이버페이', payment_method: '카카오페이' }), { today: TODAY }).suggestions;
    expect(kakao).toMatchObject({ payment_method: '', unseenCard: '네이버페이' });
    // 카드 이름이 붙은 결제수단('네이버페이 현대카드')은 간편결제 자체가 아니라 카드 짐작이다
    db.run("INSERT INTO payment_methods (name, sort_order) VALUES ('네이버페이 현대카드', 10)");
    const [cobrand] = buildPhotoSuggestions(db, order({ payment_hint: '네이버페이', payment_method: '네이버페이 현대카드' }), { today: TODAY }).suggestions;
    expect(cobrand).toMatchObject({ payment_method: '', unseenCard: '네이버페이' });
    const [echo] = buildPhotoSuggestions(db, order({ detail: '네이버페이 taptap' }), { today: TODAY }).suggestions;
    expect(echo).toMatchObject({ historyDetail: '', budget_category: '주거/수리' });
    expect(echo.warnings.join(' ')).toContain('네이버페이 결제예요 — 세부내역·카테고리가 산 상품에 맞는지 확인해 주세요');
  });
});

test('결제 칸이 없는 응답은 0건이 아니라 오류', () => {
  expect(() => buildPhotoSuggestions(makeDb(), { is_payment: true, note: '' })).toThrow('사진 내용을 읽지 못했습니다');
});

test('지시문에 사진 수와 목록·겹침 규칙이 들어간다', () => {
  const prompt = buildPhotoPrompt(makeDb(), { photos: 3, today: TODAY });
  expect(prompt).toContain('사진 3장');
  expect(prompt).toContain('결제(이용) 내역 목록이면 보이는 결제마다 한 건씩');
  expect(prompt).toContain('현대EV');
  expect(prompt).toContain('결제마다 note에 확실하지 않은 점');
});

// 사용자가 덧붙인 설명 (I-063) — 사진에 보이지 않는 사실을 원문으로 함께 읽는다
test('설명이 있으면 지시문 끝에 설명과 그 설명을 따르는 규칙을 넣고, 없으면 넣지 않는다', () => {
  const db = makeDb();
  const plain = buildPhotoPrompt(db, { today: TODAY });
  expect(plain).not.toContain('[사용자가 덧붙인 설명]');

  const prompt = buildPhotoPrompt(db, { today: TODAY, notes: ['  친구랑 반반 냈어요 ', '', '세제는 생활용품으로 따로'] });
  expect(prompt).toContain('설명이 위 규칙과 다르면 설명을 따른다');
  expect(prompt).toContain('그 결제의 note에 무엇을 왜 바꿨는지');
  expect(prompt).toContain('설명이 있어도 결제수단·카테고리는 위 목록 안에서만');
  expect(prompt.split('\n[사용자가 덧붙인 설명]\n')[1]).toBe('- 친구랑 반반 냈어요\n- 세제는 생활용품으로 따로');
  // 여러 줄 설명은 이어지는 줄을 들여 써 한 설명으로
  const multi = buildPhotoPrompt(db, { today: TODAY, notes: ['마트 영수증\r\n세제는 생활용품'] });
  expect(multi.split('\n[사용자가 덧붙인 설명]\n')[1]).toBe('- 마트 영수증\n  세제는 생활용품');
});

test('설명은 길면 자르고, 많으면 첫 설명과 최근 것만 보낸다 (말로 입력의 덧붙인 말과 같은 규칙)', () => {
  expect(cleanPhotoNotes(null)).toEqual([]);
  expect(cleanPhotoNotes([' a ', '', null, 'b'])).toEqual(['a', 'b']);
  expect(cleanPhotoNotes(['가'.repeat(600)])[0].length).toBe(500);
  const many = Array.from({ length: 9 }, (_, i) => `설명${i + 1}`);
  expect(cleanPhotoNotes(many)).toEqual(['설명1', '설명5', '설명6', '설명7', '설명8', '설명9']);
});

test('설명에 나온 가게의 예전 기록도 보내고, AI가 그 기록을 보고 달리 고른 분류는 설명 때문으로 본다 (I-062와 같이)', () => {
  const db = makeDb();
  db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('생활', 2), ('교육', 3)");
  db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('생활', '생활용품', 0), ('교육', '학용품', 0)");
  for (let i = 0; i < 40; i++) {
    for (let k = 0; k < 3; k++) addTransaction(db, { payment_method: '현금', date: D1, budget_category: '식비', sub_category: '외식', detail: `가게${i}`, amount: 1000 });
  }
  addTransaction(db, { payment_method: '현대EV', date: D1, budget_category: '생활', sub_category: '생활용품', detail: '다이소', amount: 5000 });
  addTransaction(db, { payment_method: '현대EV', date: D2, budget_category: '생활', sub_category: '생활용품', detail: '다이소', amount: 3000 });
  crowdExamples(db, '생활', '생활용품');
  const note = '다이소에서 산 건 아이 학용품이에요';
  expect(buildPhotoPrompt(db, { today: TODAY })).not.toContain('다이소');
  expect(buildPhotoPrompt(db, { today: TODAY, notes: [note] })).toContain('다이소 → 생활 > 생활용품');

  const raw = { is_payment: true, kind: 'receipt', note: '', entries: [entry({ merchant: '다이소 성수점', total: 5000, category: '교육 > 학용품' })] };
  // 설명 없이 읽었으면 AI가 습관을 못 봤으니 예전 기록으로 (기존 규칙)
  expect(buildPhotoSuggestions(db, raw).suggestions[0]).toMatchObject({ budget_category: '생활', categoryGuess: true });
  // 설명에 다이소가 나와 습관을 함께 보냈다 — AI가 설명을 따라 고른 분류가 먼저
  const [s] = buildPhotoSuggestions(db, raw, { promptText: note }).suggestions;
  expect(s).toMatchObject({ detail: '다이소', budget_category: '교육', sub_category: '학용품', categoryGuess: false });
  expect(s.sources.category).toBe('ai');
});

test('외화 영수증인데 원화를 구할 환율이 없으면 오늘 환율로 센다 — 못 받으면 예전처럼 원화를 묻는다 (I-072)', async () => {
  const db = makeDb();
  const raw = {
    is_payment: true, kind: 'receipt', note: '',
    entries: [entry({ merchant: 'ローソン', total: 1200, currency: 'JPY' }), entry({ merchant: '김밥', total: 5000 })],
  };
  analyzeWithAI.mockResolvedValue(raw);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ krw: { jpy: 0.12231523 } }) })));
  try {
    const { suggestions: [jpy, krw] } = await analyzePhotos({ db, ai: { provider: 'gemini', apiKey: 'k', model: 'm' }, parts: [] });
    expect(jpy).toMatchObject({
      amount: 9811, foreignAmount: 1200, rate: 8.175597, event_id: null,
      warnings: [TODAY_RATE_WARNING, 'JPY 여행 일정이 없어 원화 금액만 기록됩니다'],
    });
    expect(jpy.sources.amount).toBe('fx');
    expect(krw).toMatchObject({ amount: 5000, warnings: [] });
  } finally {
    vi.unstubAllGlobals();
  }
  // 연결이 없으면(테스트는 환율 자료에 닿지 않는다) 원화는 비워 두고 직접 넣게 한다
  clearRateCache();
  const { suggestions: [offline] } = await analyzePhotos({ db, ai: { provider: 'gemini', apiKey: 'k', model: 'm' }, parts: [] });
  expect(offline).toMatchObject({ amount: null, foreignAmount: 1200, warnings: ['JPY 결제지만 이 통화의 여행 일정이 없습니다 — 원화 금액을 직접 입력하세요'] });
});

test('사진도 꼭 맞는 세부카테고리가 없으면 새로 만들 것을 권하고(category_new), 지시문에 그 규칙이 들어간다 (I-073)', () => {
  const db = makeDb();
  expect(buildPhotoPrompt(db, { photos: 1 })).toContain(CATEGORY_NEW_RULE);
  const { suggestions: [s] } = buildPhotoSuggestions(db, {
    is_payment: true, kind: 'receipt', note: '',
    entries: [entry({ merchant: '셀프세차장', category: '교통 > 충전', category_new: '교통 > 세차' })],
  });
  expect(s).toMatchObject({ budget_category: '교통', sub_category: '충전' });
  expect(otherAlternatives(s).map(o => [o.kind, o.budget_category, o.sub_category])).toEqual([['new', '교통', '세차']]);
});
