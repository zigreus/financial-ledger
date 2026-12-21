// 말로 입력 — 되묻기·덧붙여 말하기 (I-017)
import initSqlJs from 'sql.js';
import { createDatabase, addCalendarEvent, addEventCountry, deleteCalendarEvent } from '../dbManager';
import { analyzeWithAI, AIError } from '../aiClient';
import { parseTextEntry, buildTextPrompt, cleanFollowUps, isCarriedSubjectWarning, UNCLEAR } from '../textEntry';
import {
  applyAlternative, eventPatch, isSpokenPaymentWarning, otherAlternatives, paymentMatch, suggestionToTransaction,
  CATEGORY_ALT_RULE, CATEGORY_NEW_DESCRIPTION, CATEGORY_NEW_RULE, DETAIL_SAID_DESCRIPTION, PAYMENT_SAID_RULE, SOURCE_LABEL, TODAY_RATE_WARNING,
} from '../receiptAssistant';
import { splitFamiliar, EVENT_REASON } from '../quickEntry';
import { addDays } from '../dateUtils';

vi.mock('../aiClient', async (importOriginal) => ({ ...(await importOriginal()), analyzeWithAI: vi.fn() }));

const TODAY = '2026-11-08';
const AI = { provider: 'gemini', apiKey: 'k', model: 'gemini-flash-latest' };
let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });
beforeEach(() => { analyzeWithAI.mockReset(); });

function makeDb() {
  const { db } = createDatabase(SQL, null);
  db.run("INSERT INTO payment_methods (name) VALUES ('현금'),('신한카드')");
  db.run("INSERT INTO budget_categories (name) VALUES ('식비')");
  db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('식비','점심'),('식비','커피')");
  return db;
}
const entry = o => ({
  date: '', merchant: '', detail: '', amount: 0, currency: 'KRW', krw_amount: 0,
  payment_method: '모름', payment_mentioned: false, category: '모름', ...o,
});
const parse = (db, text, followUps) => parseTextEntry({ db, ai: AI, text, followUps, today: TODAY });
const sentPrompt = () => analyzeWithAI.mock.calls[0][0].prompt;

describe('지시문', () => {
  test('덧붙인 말이 없으면 이어서 나눈 말 칸이 없다', () => {
    const p = buildTextPrompt(makeDb(), '점심 김치찌개', TODAY);
    expect(p).toContain('[사용자가 말한 내용]\n점심 김치찌개');
    expect(p).not.toContain('[이어서 나눈 말');
    expect(p).toContain('금액을 말하지 않은 건도 빼지 말고 amount=0');
  });

  test('덧붙인 말은 앱이 물은 것과 함께 순서대로 붙고, 합치는 규칙이 들어간다', () => {
    const p = buildTextPrompt(makeDb(), '점심 김치찌개', TODAY, [
      { asked: '금액·결제수단을 몰라요. 알려 주세요.', said: '9천원' },
      { asked: '결제수단을 몰라요. 알려 주세요.', said: '현금이었어' },
    ]);
    const tail = p.slice(p.indexOf('[사용자가 말한 내용]'));
    expect(tail).toBe([
      '[사용자가 말한 내용]',
      '점심 김치찌개',
      '',
      '[이어서 나눈 말 — 앱이 물은 것과 사용자가 덧붙인 말]',
      '앱: 금액·결제수단을 몰라요. 알려 주세요.',
      '사용자: 9천원',
      '앱: 결제수단을 몰라요. 알려 주세요.',
      '사용자: 현금이었어',
    ].join('\n'));
    expect(p).toContain('같은 건을 따로 또 만들지 말고 하나로 합친다');
    expect(p).toContain('나중에 한 말을 따른다');
  });

  test('빈 덧붙임은 버리고, 많으면 첫 것(되묻기의 답)과 최근 5개만, 한 마디는 500자까지', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ asked: '', said: `말${i}` }));
    expect(cleanFollowUps([...many, { asked: 'x', said: '  ' }, null]).map(f => f.said))
      .toEqual(['말0', '말3', '말4', '말5', '말6', '말7']);
    expect(cleanFollowUps(many.slice(0, 6)).map(f => f.said)).toEqual(['말0', '말1', '말2', '말3', '말4', '말5']);
    expect(cleanFollowUps([{ said: 'a'.repeat(900) }])[0].said).toHaveLength(500);
    expect(cleanFollowUps('nope')).toEqual([]);
  });
});

describe('정리 결과', () => {
  test('결제 건을 못 찾으면 실패가 아니라 AI의 질문을 담은 되묻기(unclear)', async () => {
    analyzeWithAI.mockResolvedValue({ entries: [], question: '무엇을 얼마에 사셨나요?' });
    const err = await parse(makeDb(), '오늘 좀 썼어').catch(e => e);
    expect(err).toBeInstanceOf(AIError);
    expect(err.kind).toBe(UNCLEAR);
    expect(err.message).toBe('무엇을 얼마에 사셨나요?');
    expect(err.notExpense).toBe(false);
  });

  test('AI가 지출이 아니라 질문·부탁으로 본 말은 되묻기에 표시를 붙인다 — AI 입력이 AI 명령으로 다시 읽는다 (I-077)', async () => {
    analyzeWithAI.mockResolvedValue({ entries: [], question: '', not_expense: true });
    const err = await parse(makeDb(), '대중교통 탄 횟수 알려 줘').catch(e => e);
    expect(err.kind).toBe(UNCLEAR);
    expect(err.notExpense).toBe(true);
    // 지시문에 지출이 아닌 말을 알리라는 규칙이 있다 — 금액만 빠진 지출은 지출이다
    expect(buildTextPrompt(makeDb(), '대중교통 탄 횟수 알려 줘')).toMatch(/not_expense=true.*금액을 말하지 않은 지출은 지출이다/);
  });

  test('질문도 없으면 기본 되묻기, 아무것도 없는 건만 있어도 되묻기', async () => {
    analyzeWithAI.mockResolvedValueOnce({ entries: [], question: '' });
    const e1 = await parse(makeDb(), '음').catch(e => e);
    expect(e1.kind).toBe(UNCLEAR);
    expect(e1.message).toContain('무엇을 얼마에 샀는지');

    analyzeWithAI.mockResolvedValueOnce({ entries: [entry({}), entry({ payment_method: '현금' })], question: '' });
    const e2 = await parse(makeDb(), '현금').catch(e => e);
    expect(e2.kind).toBe(UNCLEAR);
  });

  test('금액을 몰라도 무엇을 샀는지 알면 정리한다 — 금액은 비워 둔다', async () => {
    analyzeWithAI.mockResolvedValue({
      entries: [entry({ detail: '김치찌개', category: '식비 > 점심' }), entry({})],
      question: '',
    });
    const list = await parse(makeDb(), '점심 김치찌개');
    expect(list).toHaveLength(1);                    // 빈 건은 버린다
    expect(list[0]).toMatchObject({ detail: '김치찌개', amount: null, budget_category: '식비', sub_category: '점심', payment_method: '' });
  });

  test('덧붙인 말을 지시문에 넣어 보낸다', async () => {
    analyzeWithAI.mockResolvedValue({ entries: [entry({ detail: '김치찌개', amount: 9000 })], question: '' });
    await parse(makeDb(), '점심 김치찌개', [{ asked: '금액을 몰라요. 알려 주세요.', said: '9천원' }]);
    expect(sentPrompt()).toContain('앱: 금액을 몰라요. 알려 주세요.\n사용자: 9천원');
  });

  test('AI가 형식 없이 글로만 되물으면(Claude) 그 글을 되묻기로 쓴다. JSON 값 한 개·글 없는 내용 오류는 그대로', async () => {
    const spoken = (reply) => {
      const e = new AIError(`AI가 결과를 기록하지 않고 이렇게 답했습니다 — "${reply}"`, 'content');
      if (reply !== undefined) e.reply = reply;
      return e;
    };
    analyzeWithAI.mockRejectedValueOnce(spoken('김치찌개는 얼마였나요?'));
    const e1 = await parse(makeDb(), '점심 김치찌개').catch(e => e);
    expect(e1.kind).toBe(UNCLEAR);
    expect(e1.message).toBe('김치찌개는 얼마였나요?');

    analyzeWithAI.mockRejectedValueOnce(spoken(`${'가'.repeat(400)}?`));
    expect((await parse(makeDb(), '음').catch(e => e)).message).toBe(`${'가'.repeat(300)}…`);

    // 묻는 글이 아니면(정리 결과를 글로만 쓴 것) 되묻기가 아니다
    analyzeWithAI.mockRejectedValueOnce(spoken('김치찌개 9000원 현금으로 정리했습니다.'));
    expect((await parse(makeDb(), '김치찌개 9천원 현금').catch(e => e)).kind).toBe('content');
    analyzeWithAI.mockRejectedValueOnce(spoken('결제수단을 알려 주세요'));
    expect((await parse(makeDb(), '김치찌개').catch(e => e)).kind).toBe(UNCLEAR);

    analyzeWithAI.mockRejectedValueOnce(spoken('null'));
    expect((await parse(makeDb(), '음').catch(e => e)).kind).toBe('content');
    analyzeWithAI.mockRejectedValueOnce(spoken(undefined));     // 안전 기준 차단 등 — reply 없음
    expect((await parse(makeDb(), '음').catch(e => e)).kind).toBe('content');
  });

  test('외화인데 환율이 없을 때 원화 금액을 덧붙이면 외화·여행 연결은 그대로 두고 원화를 채운다', async () => {
    const db = makeDb();
    const trip = addCalendarEvent(db, { title: '하와이', date_from: '2026-11-05', date_to: '2026-11-10', event_type: 'trip' });
    addEventCountry(db, trip, '미국', 'USD', 0);               // 환율을 아직 안 넣었다
    analyzeWithAI.mockResolvedValueOnce({ entries: [entry({ detail: '호텔 조식', amount: 20, currency: 'USD' })], question: '' });
    const [before] = await parse(db, '호텔 조식 20달러');
    expect(before).toMatchObject({ amount: null, foreignAmount: 20, event_id: trip });

    analyzeWithAI.mockResolvedValueOnce({ entries: [entry({ detail: '호텔 조식', amount: 20, currency: 'USD', krw_amount: 27000 })], question: '' });
    const [after] = await parse(db, '호텔 조식 20달러', [{ asked: '원화 금액을(를) 몰라요. 알려 주세요.', said: '원화로 2만7천원' }]);
    expect(after).toMatchObject({ amount: 27000, currency: 'USD', foreignAmount: 20, rate: 1350, event_id: trip, warnings: [] });
    expect(sentPrompt()).toContain('krw_amount');

    // 여행 일정이 없으면 원화만 기록된다고 알린다
    analyzeWithAI.mockResolvedValueOnce({ entries: [entry({ detail: '아마존', amount: 10, currency: 'EUR', krw_amount: 15000 })], question: '' });
    const [eur] = await parse(db, '아마존 10유로, 원화로 만오천원');
    expect(eur).toMatchObject({ amount: 15000, event_id: null, warnings: ['이 날짜에 EUR 여행 일정이 없어 원화 금액만 기록됩니다'] });
  });

  describe('외화인데 원화를 구할 환율이 없으면 오늘 환율로 센다 (I-072)', () => {
    // 1원 = 0.12231523엔 → 1엔 = 8.175597원
    const rateFetch = () => vi.fn(async () => ({ ok: true, json: async () => ({ krw: { jpy: 0.12231523, usd: 0.00072464 } }) }));
    afterEach(() => { vi.unstubAllGlobals(); });

    test('여행 일정에 환율이 없으면 — 일정·외화는 그대로, 원화는 오늘 환율로 채우고 알린다', async () => {
      const db = makeDb();
      const trip = addCalendarEvent(db, { title: '히로시마', date_from: '2026-12-20', date_to: '2026-12-24', event_type: 'trip' });
      addEventCountry(db, trip, '일본', 'JPY', 0);
      const fetch = rateFetch();
      vi.stubGlobal('fetch', fetch);
      analyzeWithAI.mockResolvedValueOnce({
        entries: [entry({ merchant: '미라이 메디컬센터', detail: '진료예약금', amount: 3000, currency: 'JPY', event_id: trip })], question: '',
      });
      const [s] = await parse(db, '히로시마 일정, 진료예약 미라이 메디컬센터 3000엔 예약금');
      expect(s).toMatchObject({
        amount: 24527, currency: 'JPY', foreignAmount: 3000, rate: 8.175597, event_id: trip, warnings: [TODAY_RATE_WARNING],
      });
      expect(s.sources.amount).toBe('fx');
      expect(SOURCE_LABEL.fx).toBe('오늘 환율');
      expect(fetch).toHaveBeenCalledTimes(1);
      // 저장할 때 외화 금액도 그 일정에 남는다
      expect(suggestionToTransaction(db, { ...s, payment_method: '현금', budget_category: '식비', sub_category: '점심' }))
        .toMatchObject({ amount: 24527, event_id: trip, foreign_amounts: { JPY: 3000 } });
    });

    test('일정에 정해 둔 환율이 먼저 — 환율을 받지 않는다', async () => {
      const db = makeDb();
      const trip = addCalendarEvent(db, { title: '오사카', date_from: '2026-11-05', date_to: '2026-11-10', event_type: 'trip' });
      addEventCountry(db, trip, '일본', 'JPY', 9.5);
      const fetch = rateFetch();
      vi.stubGlobal('fetch', fetch);
      analyzeWithAI.mockResolvedValueOnce({ entries: [entry({ detail: '라멘', amount: 1000, currency: 'JPY' })], question: '' });
      const [s] = await parse(db, '라멘 1000엔');
      expect(s).toMatchObject({ amount: 9500, rate: 9.5, event_id: trip, warnings: [] });
      expect(s.sources.amount).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
    });

    test('그 통화의 여행 일정이 없으면 원화만 기록된다고 함께 알린다 / 말한 원화 금액이 오늘 환율보다 먼저', async () => {
      const db = makeDb();
      vi.stubGlobal('fetch', rateFetch());
      analyzeWithAI.mockResolvedValueOnce({
        entries: [entry({ detail: '아마존', amount: 20, currency: 'USD' }), entry({ detail: '호텔', amount: 100, currency: 'USD', krw_amount: 140000 })],
        question: '',
      });
      const [amazon, hotel] = await parse(db, '아마존 20달러, 호텔 100달러 원화로 14만원');
      expect(amazon).toMatchObject({
        amount: 27600, foreignAmount: 20, event_id: null, warnings: [TODAY_RATE_WARNING, '이 날짜에 USD 여행 일정이 없어 원화 금액만 기록됩니다'],
      });
      expect(hotel).toMatchObject({ amount: 140000, rate: 1400, warnings: ['이 날짜에 USD 여행 일정이 없어 원화 금액만 기록됩니다'] });
      expect(hotel.sources.amount).toBeUndefined();
    });

    test('말하지 않았고 날짜도 그 통화의 여행 기간이 아니면 여행에 붙이지 않고 오늘 환율로 원화만 — 기간 안이면 붙인다 (B-105)', async () => {
      const db = makeDb();
      db.run("INSERT INTO budget_categories (name) VALUES ('여행'),('구독')");
      db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('여행','기타'),('구독','AI')");
      // 달러도 적어 둔 지난 여행(환율 없음)과 다음 달 여행 — 해외 구독 결제와 상관없다
      const taichung = addCalendarEvent(db, { title: '타이중', date_from: '2026-10-01', date_to: '2026-10-05', event_type: 'trip' });
      addEventCountry(db, taichung, '대만', 'USD', 0);
      const later = addCalendarEvent(db, { title: '하와이', date_from: '2026-12-20', date_to: '2026-12-24', event_type: 'trip' });
      addEventCountry(db, later, '미국', 'USD', 1400);
      const fetch = rateFetch();
      vi.stubGlobal('fetch', fetch);
      analyzeWithAI.mockResolvedValueOnce({
        entries: [entry({ date: '2026-11-07', merchant: '엔트로픽', detail: '엔트로픽', amount: 220, currency: 'USD', category: '구독 > AI' })],
        question: '',
      });
      const [s] = await parse(db, '어제 엔트로픽 220달러를 원화로 바꿔서 입력. 정기결제');
      expect(s).toMatchObject({
        amount: 303599, currency: 'USD', foreignAmount: 220, event_id: null, eventTitle: '',
        budget_category: '구독', sub_category: 'AI',
        warnings: [TODAY_RATE_WARNING, '이 날짜에 USD 여행 일정이 없어 원화 금액만 기록됩니다'],
      });
      expect(s.sources).toMatchObject({ amount: 'fx', category: 'ai' });
      expect(s.sources.event).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);

      // 날짜가 여행 기간이면 그 여행에 붙이고(일정의 환율로) 한 번 확인받는다
      analyzeWithAI.mockResolvedValueOnce({
        entries: [entry({ date: '2026-10-03', detail: '야시장', amount: 10, currency: 'USD', category: '식비 > 점심' })], question: '',
      });
      const [inTrip] = await parse(db, '10월 3일 야시장 10달러');
      expect(inTrip).toMatchObject({ event_id: taichung, budget_category: '여행', sources: { event: 'trip' } });
    });

    test('환율을 못 받으면(연결 없음) 예전처럼 원화 금액을 묻는다', async () => {
      const db = makeDb();
      const trip = addCalendarEvent(db, { title: '히로시마', date_from: '2026-12-20', date_to: '2026-12-24', event_type: 'trip' });
      addEventCountry(db, trip, '일본', 'JPY', 0);
      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
      analyzeWithAI.mockResolvedValueOnce({ entries: [entry({ detail: '예약금', amount: 3000, currency: 'JPY', event_id: trip })], question: '' });
      const [s] = await parse(db, '히로시마 예약금 3000엔');
      expect(s).toMatchObject({ amount: null, foreignAmount: 3000, event_id: trip, warnings: ["'히로시마' 일정에 JPY 환율이 없어 원화 금액은 직접 입력해야 합니다"] });
    });
  });

  test('말한 앞날짜(예정·예약)는 1년 안이면 그 날짜로 넣는다 — 없는 날짜·1년 넘는 앞날만 오늘로 넣고 알린다 (B-102, I-022)', async () => {
    analyzeWithAI.mockResolvedValueOnce({
      entries: [
        entry({ detail: '미용실', amount: 30000, date: '2026-11-20' }),
        entry({ detail: '김밥', amount: 4000, date: '2026-02-30' }),
        entry({ detail: '점심', amount: 9000, date: '2026-11-07' }),
        entry({ detail: '커피', amount: 2000 }),
        entry({ detail: '보험', amount: 50000, date: addDays(TODAY, 366) }),
        entry({ detail: '적금', amount: 100000, date: addDays(TODAY, 367) }),
      ],
      question: '',
    });
    const list = await parse(makeDb(), '다음 주 미용실 3만원 예정, 김밥 4천원, 어제 점심 9천원, 커피 2천원, 내년 보험, 적금');
    const far = addDays(TODAY, 367);
    expect(list.map(s => [s.date, s.sources.date, s.warnings])).toEqual([
      ['2026-11-20', 'text', []],
      [TODAY, 'today', ['말한 날짜(2026-02-30)를 쓸 수 없어 오늘로 넣었습니다']],
      ['2026-11-07', 'text', []],
      [TODAY, 'today', []],
      [addDays(TODAY, 366), 'text', []],
      [TODAY, 'today', [`말한 날짜(${far})를 쓸 수 없어 오늘로 넣었습니다`]],
    ]);
    // 앞날·해를 말하지 않은 월/일을 어떻게 셀지 지시문에 적는다
    expect(sentPrompt()).toContain('앞날(예정·예약)을 말했으면 그 날짜 그대로 넣는다');
    expect(sentPrompt()).toContain('해를 말하지 않은 월/일은 그 날 중 오늘과 가장 가까운 날로 본다');
  });

  test('네트워크·키 오류는 되묻기로 바꾸지 않고 그대로 전한다', async () => {
    analyzeWithAI.mockRejectedValue(new AIError('네트워크 오류 — 인터넷 연결을 확인하세요', 'network'));
    const err = await parse(makeDb(), '김치찌개 9천원').catch(e => e);
    expect(err.kind).toBe('network');
  });
});

describe('세부내역은 꼭 채우지 않는다 (I-056)', () => {
  const withDinner = () => {
    const db = makeDb();
    db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('식비','저녁')");
    return db;
  };
  const addTx = (db, detail, n, sub = '저녁') => {
    for (let i = 0; i < n; i++) {
      db.run(
        "INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount) VALUES (?, '현금', '식비', ?, ?, 10000)",
        [TODAY, sub, detail],
      );
    }
  };

  test('세부카테고리 이름을 되풀이한 세부내역은 비운다', async () => {
    const db = withDinner();
    analyzeWithAI.mockResolvedValue({ entries: [entry({ detail: '저녁', amount: 20000, category: '식비 > 저녁' })], question: '' });
    const [s] = await parse(db, '저녁 2만원');
    expect(s).toMatchObject({ detail: '', budget_category: '식비', sub_category: '저녁', amount: 20000 });
    expect(s.sources.detail).toBeUndefined();
  });

  test('더 알려 주는 말(가게·음식)은 남긴다', async () => {
    const db = withDinner();
    analyzeWithAI.mockResolvedValue({ entries: [entry({ detail: '김치찌개', amount: 9000, category: '식비 > 저녁' })], question: '' });
    const [s] = await parse(db, '저녁 김치찌개 9천원');
    expect(s.detail).toBe('김치찌개');
  });

  test('카테고리 이름은 예전 세부내역 찾기에 쓰지 않는다', async () => {
    const db = withDinner();
    addTx(db, '저녁회식', 5);
    analyzeWithAI.mockResolvedValue({ entries: [entry({ detail: '저녁', amount: 20000, category: '식비 > 저녁' })], question: '' });
    const [s] = await parse(db, '저녁 2만원');
    expect(s.detail).toBe('');
    expect(s.historyDetail).toBe('');
  });

  test('예전에 똑같이 적은 이름이면 습관(카테고리·결제수단)은 쓰고, 세부내역은 비운다', async () => {
    const db = withDinner();
    db.run("INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount) VALUES (?, '신한카드', '식비', '저녁', '저녁', 10000)", [TODAY]);
    analyzeWithAI.mockResolvedValue({ entries: [entry({ detail: '저녁', amount: 20000, category: '식비 > 저녁' })], question: '' });
    const [s] = await parse(db, '저녁 2만원');
    expect(s).toMatchObject({ detail: '', historyDetail: '저녁', payment_method: '신한카드', sub_category: '저녁' });
    expect(s.sources.category).toBe('history');
  });

  test('가나·한자 세부내역은 비운 것으로 세지 않는다', () => {
    const db = withDinner();
    addTx(db, 'ラーメン', 3);
    addTx(db, '一蘭', 2);
    expect(buildTextPrompt(db, '저녁', TODAY)).not.toContain('식비 > 저녁 (');
  });

  test('세부내역을 비워 두는 습관을 지시문에 알려 준다', () => {
    const db = withDinner();
    addTx(db, '', 4);
    addTx(db, '저녁', 1);
    addTx(db, '스타벅스', 3, '커피');
    const p = buildTextPrompt(db, '저녁 2만원', TODAY);
    expect(p).toContain('[세부내역 — 꼭 채우지 않아도 됩니다]');
    expect(p).toContain('식비 > 저녁 (5/5)');
    expect(p).not.toContain('식비 > 커피 (');
  });
});

describe('예전 세부내역은 낱말 첫머리부터 맞을 때만 찾는다 (B-097)', () => {
  const withShops = () => {
    const db = makeDb();
    db.run("INSERT INTO budget_categories (name) VALUES ('건강'),('생활')");
    db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('건강','영양제'),('생활','장보기'),('생활','가전')");
    const add = (detail, cat, sub, n) => {
      for (let i = 0; i < n; i++) {
        db.run("INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount) VALUES (?, '현금', ?, ?, ?, 10000)", [TODAY, cat, sub, detail]);
      }
    };
    add('메가', '식비', '커피', 3);
    add('이마트', '생활', '장보기', 2);
    return db;
  };
  const one = async (db, o) => {
    analyzeWithAI.mockResolvedValue({ entries: [entry({ amount: 33800, ...o })], question: '' });
    return (await parse(db, '말한 내용'))[0];
  };

  test("'오메가3'은 예전의 '메가'(커피)가 아니다 — 말한 이름과 AI가 고른 카테고리 그대로", async () => {
    const s = await one(withShops(), { detail: '오메가3', category: '건강 > 영양제' });
    expect(s).toMatchObject({ detail: '오메가3', budget_category: '건강', sub_category: '영양제', historyDetail: '' });
    expect(s.sources).toMatchObject({ detail: 'text', category: 'ai' });
  });

  test("'하이마트'는 '이마트'가 아니고, 낱말 첫머리부터 맞으면('이마트 성수점', '(주)이마트', '메가커피') 예전 습관", async () => {
    const db = withShops();
    expect((await one(db, { merchant: '하이마트', detail: '청소기', category: '생활 > 가전' })).historyDetail).toBe('');
    for (const merchant of ['이마트 성수점', '(주)이마트']) {
      expect(await one(db, { merchant, category: '모름' })).toMatchObject({ detail: '이마트', historyDetail: '이마트', sub_category: '장보기' });
    }
    expect(await one(db, { merchant: '메가커피', category: '모름' })).toMatchObject({ historyDetail: '메가', sub_category: '커피' });
  });
});

describe('원문(사진·쓴 글)이 말한 것이 예전 기록보다 먼저 (I-062)', () => {
  const habitDb = () => {
    const db = makeDb();
    db.run("INSERT INTO budget_categories (name) VALUES ('쇼핑'),('경조사')");
    db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('쇼핑','생활용품'),('경조사','선물')");
    return db;
  };
  const add = (db, detail, n, cat = '식비', sub = '커피') => {
    for (let i = 0; i < n; i++) {
      db.run("INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount) VALUES (?, '신한카드', ?, ?, ?, 4500)", [TODAY, cat, sub, detail]);
    }
  };
  const one = async (db, o, text = '말한 내용') => {
    analyzeWithAI.mockResolvedValue({ entries: [entry({ amount: 30000, ...o })], question: '' });
    return (await parse(db, text))[0];
  };

  test("'스타벅스 텀블러' — 가게는 예전 '스타벅스'(커피)지만 산 것을 말했으면 세부내역·카테고리는 말한 대로, 예전 기록은 쓰지 않는다", async () => {
    const db = habitDb();
    add(db, '스타벅스', 5);
    const said = '스타벅스 텀블러 3만원 신한카드';
    const s = await one(db, {
      merchant: '스타벅스', detail: '스타벅스 텀블러', category: '쇼핑 > 생활용품', payment_method: '신한카드', payment_mentioned: true, payment_said: '신한카드',
    }, said);
    expect(s).toMatchObject({ detail: '스타벅스 텀블러', budget_category: '쇼핑', sub_category: '생활용품', historyDetail: '', historyCount: 0 });
    expect(s.sources).toMatchObject({ detail: 'text', category: 'ai' });
    expect(splitFamiliar(db, [s], 'text', { said }).review[0].reason).toBe('예전 기록과 분류가 달라요');
    // 예전 기록은 덮지 않고 후보로 보인다
    expect(otherAlternatives(s).map(o => [o.kind, o.detail, o.sub_category, o.cnt])).toEqual([['past', '스타벅스', '커피', 5]]);
  });

  test('AI가 습관을 보고도 다른 카테고리를 골랐으면 말한 것 때문이다 — AI가 고른 것, 예전 기록을 고르면 처음 추천으로 되돌릴 수 있다', async () => {
    const db = habitDb();
    add(db, '스타벅스', 5);
    const s = await one(db, { merchant: '스타벅스', detail: '스타벅스', category: '경조사 > 선물' }, '스타벅스 3만원 선물');
    expect(s).toMatchObject({ detail: '스타벅스', budget_category: '경조사', sub_category: '선물', historyDetail: '스타벅스' });
    expect(s.sources.category).toBe('ai');
    expect(splitFamiliar(db, [s], 'text', { said: '스타벅스 3만원 선물' }).familiar).toEqual([]);

    const [past] = otherAlternatives(s);
    const usedPast = applyAlternative(s, past);
    expect(usedPast).toMatchObject({ sub_category: '커피', historyDetail: '스타벅스', historyCount: 5 });
    expect(usedPast.sources).toMatchObject({ detail: 'history', category: 'history' });
    const [back] = otherAlternatives(usedPast);
    expect(back.kind).toBe('first');
    expect(applyAlternative(usedPast, back)).toMatchObject({ budget_category: '경조사', sub_category: '선물', sources: { category: 'ai' } });
  });

  test("글에 나온 이름의 예전 기록은 많이 쓴 40개 밖이어도 AI에게 보낸다 — 낱말 가운데('오메가3'의 '메가')는 아니다", async () => {
    const db = habitDb();
    for (let i = 0; i < 40; i++) add(db, `가게${i}`, 3, '식비', '점심');
    add(db, '스타벅스', 2);
    add(db, '메가', 2);
    expect(buildTextPrompt(db, '가게0 5천원', TODAY)).not.toContain('스타벅스 →');
    const p = buildTextPrompt(db, '메가 커피 2잔, 스타벅스에서 4500', TODAY);
    expect(p).toContain('[사용자가 쓴 글에 나온 이름의 예전 기록');
    expect(p).toContain('스타벅스 → 식비 > 커피 / 신한카드 (2)');
    expect(p).toContain('메가 → 식비 > 커피 / 신한카드 (2)');
    expect(buildTextPrompt(db, '오메가3 33800', TODAY)).not.toContain('메가 →');
    // AI가 보고도 달리 골랐으면 AI가 고른 것, 예전 기록은 후보로
    const s = await one(db, { merchant: '스타벅스', detail: '스타벅스', category: '식비 > 점심' }, '스타벅스 4500');
    expect(s).toMatchObject({ sub_category: '점심', historyDetail: '스타벅스', categoryGuess: false });
    expect(otherAlternatives(s).map(o => o.kind)).toEqual(['past']);
  });

  test('AI가 카테고리를 못 고르면 예전 기록이 채운다 — 산 것을 말했으면 세부내역은 말한 대로, 바로 넣지는 않는다', async () => {
    const db = habitDb();
    add(db, '스타벅스', 5);
    const s = await one(db, { merchant: '스타벅스', detail: '텀블러', category: '모름' });
    expect(s).toMatchObject({ detail: '텀블러', budget_category: '식비', sub_category: '커피', historyDetail: '', categoryGuess: true });
    expect(s.sources).toMatchObject({ detail: 'text', category: 'history' });

    const same = await one(db, { merchant: '스타벅스', detail: '스타벅스', category: '모름', payment_method: '신한카드', payment_mentioned: true, payment_said: '신한카드' }, '스타벅스 4500 신한카드');
    expect(same).toMatchObject({ sub_category: '커피', historyDetail: '스타벅스', historyCount: 5, categoryGuess: true });
    expect(splitFamiliar(db, [same], 'text', { said: '스타벅스 4500 신한카드' }).review[0].reason).toBe('분류를 예전 기록으로 채웠어요 — 맞는지 확인해 주세요');
  });

  test('AI가 헷갈려 준 2순위는 후보로 — 같은 분류는 한 번만, 목록에 없거나 1순위와 같으면 버린다', async () => {
    const db = habitDb();
    const s = await one(db, { detail: '케이크', category: '식비 > 점심', category_alt: '경조사 > 선물' });
    expect(s).toMatchObject({ detail: '케이크', sub_category: '점심' });
    expect(otherAlternatives(s).map(o => [o.kind, o.budget_category, o.sub_category, o.detail])).toEqual([['second', '경조사', '선물', '케이크']]);
    expect(applyAlternative(s, otherAlternatives(s)[0])).toMatchObject({ budget_category: '경조사', sub_category: '선물', detail: '케이크' });
    for (const category_alt of ['', '모름', '식비 > 점심', '없는 > 분류']) {
      expect((await one(db, { detail: '케이크', category: '식비 > 점심', category_alt })).alternatives).toEqual([]);
    }
  });

  test('지시문이 헷갈릴 때만 2순위를 달라고 하고, 입력 습관은 판단 근거라고 한다 — 습관을 우선하라고 하지 않는다', async () => {
    expect(buildTextPrompt(makeDb(), '케이크 3만원', TODAY)).toContain(CATEGORY_ALT_RULE);
    await one(makeDb(), { detail: '케이크', category: '식비 > 점심' });
    const { system, schema } = analyzeWithAI.mock.calls[0][0];
    expect(system).toContain('입력 습관은 판단 근거');
    expect(system).not.toContain('습관을 우선');
    expect(schema.properties.entries.items.properties.detail.description).toBe(DETAIL_SAID_DESCRIPTION);
  });

  test('AI가 습관과 같은 분류를 골랐어도 헷갈려 2순위를 줬으면 바로 넣지 않고 고르게 한다', async () => {
    const db = habitDb();
    add(db, '스타벅스', 5);
    const said = '스타벅스 3만원 선물 신한카드';
    const s = await one(db, {
      merchant: '스타벅스', detail: '스타벅스', category: '식비 > 커피', category_alt: '경조사 > 선물',
      payment_method: '신한카드', payment_mentioned: true, payment_said: '신한카드',
    }, said);
    expect(s.sources.category).toBe('history');
    expect(otherAlternatives(s).map(o => o.kind)).toEqual(['second']);
    expect(splitFamiliar(db, [s], 'text', { said }).review[0].reason).toBe('AI가 분류를 헷갈렸어요 — 골라 주세요');
  });

  describe('꼭 맞는 세부카테고리가 없으면 가장 비슷한 것을 고르고 새로 만들 것을 권한다 (I-073)', () => {
    const tripDb = () => {
      const db = habitDb();
      db.run("INSERT INTO budget_categories (name) VALUES ('여행'),('의료')");
      db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('여행','숙박'),('여행','기타'),('의료','병원')");
      return db;
    };

    test('지시문 — 가장 비슷한 것을 고르고 새 이름은 category_new에, 여행 일정의 결제는 여행 카테고리 안에서', async () => {
      const db = tripDb();
      expect(buildTextPrompt(db, '병원 3000엔', TODAY)).not.toContain('[여행 카테고리]'); // 여행 일정이 아직 없다
      addCalendarEvent(db, { title: '히로시마', date_from: '2026-12-20', event_type: 'trip' }); // 나라를 아직 안 넣은 여행도
      const p = buildTextPrompt(db, '병원 3000엔', TODAY);
      expect(p).toContain(CATEGORY_NEW_RULE);
      expect(p).toContain("여행 일정에서 쓴 결제(여행 일정의 통화로 낸 외화 결제, 사용자가 여행 일정을 말한 건)는 '여행' 카테고리 안에서 가장 비슷한 세부카테고리를 고른다.");
      const plain = makeDb(); // 여행 카테고리가 없는 가계부
      addCalendarEvent(plain, { title: '히로시마', date_from: '2026-12-20', event_type: 'trip' });
      expect(buildTextPrompt(plain, '점심 9천원', TODAY)).not.toContain('[여행 카테고리]');
      await one(tripDb(), { detail: '병원', category: '의료 > 병원' });
      const { schema } = analyzeWithAI.mock.calls[0][0];
      expect(schema.properties.entries.items.properties.category_new.description).toBe(CATEGORY_NEW_DESCRIPTION);
      expect(schema.properties.entries.items.required).toContain('category_new');
    });

    test('여행 일정의 결제 — AI가 여행 안에서 가장 비슷한 것을 고르고 권한 새 세부카테고리는 \'새로 만들기\' 후보로, 바로 넣지 않는다', async () => {
      const db = tripDb();
      const trip = addCalendarEvent(db, { title: '히로시마', date_from: '2026-12-20', date_to: '2026-12-24', event_type: 'trip' });
      addEventCountry(db, trip, '일본', 'JPY', 9);
      const s = await one(db, { merchant: '미라이 메디컬센터', detail: '진료예약금', amount: 3000, currency: 'JPY', category: '여행 > 기타', category_new: '여행 > 의료비', event_id: trip });
      expect(s).toMatchObject({ event_id: trip, budget_category: '여행', sub_category: '기타' });
      expect(otherAlternatives(s).map(o => [o.kind, o.budget_category, o.sub_category, o.detail])).toEqual([['new', '여행', '의료비', '진료예약금']]);
      expect(applyAlternative(s, otherAlternatives(s)[0])).toMatchObject({ budget_category: '여행', sub_category: '의료비', detail: '진료예약금' });

      // 여행 일정의 결제인데 여행 밖에 만들자고 하면 버린다 — 앱이 여행 카테고리에 넣는다
      const outside = await one(db, { detail: '진료예약금', amount: 3000, currency: 'JPY', category: '여행 > 기타', category_new: '의료 > 예약금', event_id: trip });
      expect(outside.alternatives).toEqual([]);
    });

    test('이미 있는 이름(띄어쓰기·숨긴 것 포함)·목록에 없는 카테고리·너무 긴 이름은 권하지 않는다', async () => {
      const db = tripDb();
      db.run("INSERT INTO sub_categories (budget_category, name, is_hidden) VALUES ('쇼핑','옷', 1)");
      for (const category_new of ['', '모름', '쇼핑 > 생활 용품', '쇼핑 > 옷', '없는 > 분류', '쇼핑', '쇼핑 > 모름', '쇼핑 > 주방 > 컵', `쇼핑 > ${'가'.repeat(21)}`]) {
        expect((await one(db, { detail: '텀블러', category: '쇼핑 > 생활용품', category_new })).alternatives).toEqual([]);
      }
      const ok = await one(db, { detail: '텀블러', category: '쇼핑 > 생활용품', category_new: ' 쇼핑 >  주방  용품 ' });
      expect(otherAlternatives(ok).map(o => [o.kind, o.budget_category, o.sub_category])).toEqual([['new', '쇼핑', '주방 용품']]);
    });

    test('예전 기록대로 늘 넣던 것이라도 AI가 새 세부카테고리를 권했으면 바로 넣지 않고 고르게 한다', async () => {
      const db = tripDb();
      add(db, '스타벅스', 5);
      const said = '스타벅스 원두 3만원 신한카드';
      const s = await one(db, {
        merchant: '스타벅스', detail: '스타벅스', category: '식비 > 커피', category_new: '식비 > 원두',
        payment_method: '신한카드', payment_mentioned: true, payment_said: '신한카드',
      }, said);
      expect(s.sources.category).toBe('history');
      expect(splitFamiliar(db, [s], 'text', { said }).review[0].reason).toBe('맞는 세부카테고리가 없어 새로 만들기를 권해요 — 골라 주세요');
    });
  });

  test("가게와 메뉴를 말했고('스타벅스 아메리카노') AI 분류가 그 가게의 예전 기록과 같으면 늘 가던 가게로 바로 넣는다 — 세부내역은 말한 대로", async () => {
    const db = habitDb();
    add(db, '스타벅스', 5);
    const said = '스타벅스 아메리카노 4500 신한카드';
    const s = await one(db, {
      merchant: '스타벅스', detail: '스타벅스 아메리카노', category: '식비 > 커피', payment_method: '신한카드', payment_mentioned: true, payment_said: '신한카드',
    }, said);
    expect(s).toMatchObject({ detail: '스타벅스 아메리카노', sub_category: '커피', historyDetail: '스타벅스', historyCount: 5 });
    expect(s.sources).toMatchObject({ detail: 'text', category: 'history' });
    expect(splitFamiliar(db, [s], 'text', { said }).familiar).toHaveLength(1);
  });

  test('세부내역 칸 설명은 산 것도 말했으면 가게와 함께 적게 한다 — 가계부에는 세부내역만 남는다', () => {
    expect(DETAIL_SAID_DESCRIPTION).toContain('가게와 함께');
  });

  test('같은 이름이고 AI도 같은 카테고리면 예전 기록 그대로 — 바로 넣기도 된다', async () => {
    const db = habitDb();
    add(db, '스타벅스', 5);
    const s = await one(db, { merchant: '스타벅스', detail: '스타벅스', category: '식비 > 커피', payment_method: '신한카드', payment_mentioned: true, payment_said: '신한카드' }, '스타벅스 4500 신한카드');
    expect(s).toMatchObject({ detail: '스타벅스', sub_category: '커피', historyDetail: '스타벅스', historyCount: 5, categoryGuess: false });
    expect(s.sources.category).toBe('history');
    expect(s.alternatives).toEqual([]);
    expect(splitFamiliar(db, [s], 'text', { said: '스타벅스 4500 신한카드' }).familiar).toHaveLength(1);
  });
});

describe('말한 결제수단이 예전 습관보다 먼저 (B-096)', () => {
  // 김밥천국은 늘 하나카드로 넣었다 — 바로 넣기 대상
  const withHabit = (methods = ['하나카드', '현대카드M']) => {
    const db = makeDb();
    methods.forEach(m => db.run('INSERT INTO payment_methods (name) VALUES (?)', [m]));
    for (let i = 1; i <= 3; i++) {
      db.run(
        "INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount) VALUES (?, '하나카드', '식비', '점심', '김밥천국', 8000)",
        [addDays(TODAY, -i)],
      );
    }
    return db;
  };
  const kimbap = o => entry({ merchant: '김밥천국', detail: '김밥천국', amount: 9000, category: '식비 > 점심', ...o });
  const said = o => kimbap({ payment_mentioned: true, ...o });
  const one = async (db, e, text = '현대카드 김밥천국 9000원') => {
    analyzeWithAI.mockResolvedValueOnce({ entries: [e], question: '' });
    return (await parse(db, text))[0];
  };
  const autoAdded = (db, list, text) => splitFamiliar(db, list, 'text', { said: text }).familiar.map(s => s.payment_method);

  test('지시문이 말한 표현을 payment_said로 돌려받고 습관으로 바꾸지 말라고 한다', () => {
    const p = buildTextPrompt(makeDb(), '현대카드 김밥 9000원', TODAY);
    expect(p).toContain(PAYMENT_SAID_RULE);
    expect(p).toContain('말한 결제수단을 입력 습관의 결제수단으로 바꾸지 않고');
  });

  test('말한 표현과 결제수단 이름이 맞는 정도 (paymentMatch)', () => {
    expect(paymentMatch('현대카드', '현대카드')).toBe(3);
    expect(paymentMatch('현대카드', '현대카드M')).toBe(2);
    expect(paymentMatch('신한', '신한카드')).toBe(2);
    expect(paymentMatch('아내 신한카드', '신한카드(아내)')).toBe(2.5); // 낱말이 다 맞으면 통째로 품는 것보다 낫다
    expect(paymentMatch('아내 신한카드', '신한카드')).toBe(2);
    // '카드' 같은 종류 말은 낱말로 세지 않는다 — 띄어 쓴 '신한 카드'가 '신한체크카드'를 이기지 않게
    expect(paymentMatch('신한 카드', '신한체크카드')).toBe(1);
    expect(paymentMatch('신한 카드', '신한')).toBe(2);
    expect(paymentMatch('국민 카드', '국민행복카드')).toBe(1);
    expect(paymentMatch('신한체크카드', '신한 카드')).toBe(1);
    expect(paymentMatch('신한체크카드', '신한체크')).toBe(2);
    expect(paymentMatch('국민카드', '국민행복카드')).toBe(1);
    expect(paymentMatch('현대카드', '현대M')).toBe(1);
    expect(paymentMatch('국민카드', 'KB카드')).toBe(0);
    // 간편결제는 그 카드사의 카드가 아니다, '카드'뿐인 이름은 어느 카드든 품지 않는다
    expect(paymentMatch('삼성페이', '삼성카드')).toBe(0);
    expect(paymentMatch('카카오페이', '카카오뱅크')).toBe(0);
    expect(paymentMatch('현대카드', '카드')).toBe(0);
  });

  test("목록 표기가 달라도('현대카드M') 말한 카드로 — 습관의 하나카드로 채우지 않고, 바로 넣어도 말한 카드로", async () => {
    const db = withHabit();
    const s = await one(db, said({ payment_said: '현대카드', payment_method: '현대카드' }));
    expect(s).toMatchObject({ payment_method: '현대카드M', paymentSaid: '현대카드', historyDetail: '김밥천국', warnings: [] });
    expect(s.sources.payment_method).toBe('text');
    expect(autoAdded(db, [s], '현대카드 김밥천국 9000원')).toEqual(['현대카드M']);
    // payment_said 없이 AI가 목록에 없는 이름만 돌려줘도 같다
    expect((await one(db, said({ payment_method: '현대카드' }))).payment_method).toBe('현대카드M');
  });

  test('AI가 늘 쓰던 카드를 골라도 말한 표현을 따른다', async () => {
    const s = await one(withHabit(), said({ payment_said: '현대카드', payment_method: '하나카드' }));
    expect(s.payment_method).toBe('현대카드M');
  });

  test("목록 이름이 상품명('제로카드')이라 못 맞추고 AI가 늘 쓰던 카드를 골랐으면 비우고 알린다", async () => {
    const s = await one(withHabit(['하나카드', '제로카드']), said({ payment_said: '현대카드', payment_method: '하나카드' }));
    expect(s.payment_method).toBe('');
    expect(s.warnings).toEqual(["말한 결제수단 '현대카드'에 맞는 것이 목록에 없어요 — 골라 주세요"]);
    expect(isSpokenPaymentWarning(s.warnings[0])).toBe(true);
  });

  test('말했다는데 무엇인지 모르거나, AI가 짚은 표현이 글에 없으면 비우고 알린다', async () => {
    const db = withHabit(['하나카드']);
    const unknown = await one(db, said({ payment_method: '모름' }));
    expect(unknown).toMatchObject({ payment_method: '', warnings: ['말한 결제수단을 알아듣지 못했어요 — 골라 주세요'] });
    // 사용자는 현대카드라고 했는데 AI가 말한 것을 하나카드라고 적었다
    const invented = await one(db, said({ payment_said: '하나카드', payment_method: '하나카드' }));
    expect(invented).toMatchObject({ payment_method: '', paymentSaid: '', paymentMentioned: true });
    // 글에 있으면 띄어 쓰거나 줄여 말해도 된다
    expect((await one(db, said({ payment_said: '하나카드', payment_method: '하나카드' }), '하나 카드 김밥천국 9000원')).payment_method).toBe('하나카드');
    expect((await one(db, said({ payment_said: '하나카드', payment_method: '하나카드' }), '하나로 김밥천국 9000원')).payment_method).toBe('');
  });

  test("줄인 이름만 겹치거나 이름이 달라 못 맞추면 AI가 고른 것을 '확인해 주세요'와 함께 — 바로 넣지 않는다", async () => {
    const db = withHabit(['KB카드', '국민행복카드', 'NH체크']);
    // '국민카드'는 국민행복카드와 줄인 이름만 겹친다 — AI는 KB카드를 골랐다
    const kb = await one(db, said({ payment_said: '국민카드', payment_method: 'KB카드' }), '국민카드 김밥천국 9000원');
    expect(kb).toMatchObject({ payment_method: 'KB카드', warnings: ["말한 결제수단 '국민카드'에 맞는지 확인해 주세요"] });
    expect(kb.sources.payment_method).toBe('ai');
    // 맞는 이름이 없다 — '농협'은 NH체크일 수 있다
    const nh = await one(db, said({ payment_said: '농협', payment_method: 'NH체크' }), '농협 김밥천국 9000원');
    expect(nh).toMatchObject({ payment_method: 'NH체크', warnings: ["말한 결제수단 '농협'에 맞는지 확인해 주세요"] });
    // AI가 모르면 줄인 이름이 겹치는 하나 — 고르되 바로 넣지는 않는다
    const loose = await one(db, said({ payment_said: '국민카드', payment_method: '모름' }), '국민카드 김밥천국 9000원');
    expect(loose).toMatchObject({ payment_method: '국민행복카드', warnings: ["말한 결제수단 '국민카드'에 맞는지 확인해 주세요"] });
    expect(autoAdded(db, [loose], '국민카드 김밥천국 9000원')).toEqual([]);
  });

  test("'아내 신한카드'는 낱말이 다 맞는 '신한카드(아내)' — AI가 늘 쓰던 신한카드를 골라도, '삼성페이'는 삼성카드·삼성으로 보지 않는다", async () => {
    const db = withHabit(['신한카드(아내)', '삼성카드', '삼성']); // 신한카드는 makeDb에 있다
    const text = '아내 신한카드 김밥천국 9000원';
    const wife = await one(db, said({ payment_said: '아내 신한카드', payment_method: '신한카드(아내)' }), text);
    expect(wife.payment_method).toBe('신한카드(아내)');
    db.run("UPDATE transactions SET payment_method = '신한카드'");
    const habitPick = await one(db, said({ payment_said: '아내 신한카드', payment_method: '신한카드' }), text);
    expect(habitPick.payment_method).toBe('신한카드(아내)');
    expect(autoAdded(db, [habitPick], text)).toEqual(['신한카드(아내)']);
    const pay = await one(db, said({ payment_said: '삼성페이', payment_method: '모름' }), '삼성페이 김밥천국 9000원');
    expect(pay.payment_method).toBe('');
    expect(pay.warnings[0]).toContain("'삼성페이'에 맞는 것이 목록에 없어요");
    expect(paymentMatch('삼성페이', '삼성')).toBe(0);
    expect(paymentMatch('네이버페이 포인트', '네이버페이')).toBe(2);
  });

  test("말한 것에 맞는 것이 여럿이면('신한' → 신한카드·신한체크) AI가 고른 것 > 늘 쓰던 것 > 비우고 묻기", async () => {
    const db = withHabit(['신한체크']);
    const sh = o => said({ payment_said: '신한', ...o });
    const text = '신한 김밥천국 9000원';
    expect((await one(db, sh({ payment_method: '신한체크' }), text)).payment_method).toBe('신한체크');
    const asked = await one(db, sh({ payment_method: '모름' }), text);
    expect(asked.payment_method).toBe('');
    expect(asked.warnings[0]).toContain("'신한'에 맞는 것이 여럿이에요");
    db.run("UPDATE transactions SET payment_method = '신한체크'");
    const habit = await one(db, sh({ payment_method: '모름' }), text);
    expect(habit.payment_method).toBe('신한체크');
    expect(habit.sources.payment_method).toBe('history');
  });

  test("'카드'처럼 어느 것인지 말하지 않았으면 AI가 고른 카드는 확인받는다", async () => {
    const s = await one(withHabit(), said({ payment_said: '카드', payment_method: '하나카드' }), '김밥천국 9000원 카드');
    expect(s.payment_method).toBe('하나카드');
    expect(s.sources.payment_method).toBe('ai');
  });

  test('한 건인데 AI가 말한 결제수단을 통째로 놓쳐도, 글에 결제수단 낱말이 또렷하면 앱이 찾는다 — 확인받고, 보통 말·가게 이름 속 글자는 아니다', async () => {
    const db = withHabit();
    const text = '현대카드 김밥천국 9000원';
    const s = await one(db, kimbap(), text);
    expect(s).toMatchObject({ payment_method: '현대카드M', paymentSaid: '현대카드' });
    expect(s.sources.payment_method).toBe('ai');
    expect(autoAdded(db, [s], text)).toEqual([]);
    // '우리 아이'·'하나'·'엄마'는 결제수단 이름과 겹쳐도 결제수단 낱말이 아니다 — '엄마 카드로'는 맞다
    const family = withHabit(['하나카드', '우리카드', '엄마카드']);
    for (const t of ['우리 아이 김밥천국 9000원', '김밥천국 김밥 하나 9000원', '엄마 김밥천국 9000원']) {
      expect((await one(family, kimbap(), t)).paymentSaid).toBe('');
    }
    expect((await one(family, kimbap(), '엄마 카드로 김밥천국 9000원')).payment_method).toBe('엄마카드');
    // '현대백화점'의 '현대'는 결제수단 '현대'가 아니다
    const store = await one(withHabit(['하나카드', '현대']), kimbap({ merchant: '현대백화점', detail: '현대백화점' }), '현대백화점 9000원');
    expect(store.paymentSaid).toBe('');
  });

  test('결제수단을 말하지 않았으면 예전처럼 습관으로 채운다', async () => {
    const s = await one(withHabit(), kimbap(), '김밥천국 9000원');
    expect(s).toMatchObject({ payment_method: '하나카드', paymentSaid: '' });
    expect(s.sources.payment_method).toBe('history');
  });

  test('바로 넣기: AI가 말한 카드를 못 짚어 습관 카드로 채웠으면 확인받는다 — 가게 이름 속 글자는 결제수단이 아니다', async () => {
    const db = withHabit(['하나카드', '롯데카드']);
    const text = '현대카드 김밥천국 9000원';
    const missed = await one(db, kimbap(), text);
    expect(missed.payment_method).toBe('하나카드');
    const { familiar, review } = splitFamiliar(db, [missed], 'text', { said: text });
    expect(familiar).toEqual([]);
    expect(review[0].reason).toBe('결제수단을 확인해 주세요');
    // 비워 둔 것도 바로 넣지 않는다
    expect(autoAdded(db, [await one(db, said({ payment_method: '모름' }), text)], text)).toEqual([]);
    // 늘 롯데카드로 넣던 롯데마트 — 가게 이름 속 '롯데'가 말한 현대카드를 덮지 못한다
    db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('식비','장보기')");
    for (let i = 1; i <= 3; i++) {
      db.run("INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount) VALUES (?, '롯데카드', '식비', '장보기', '롯데마트', 50000)", [addDays(TODAY, -i)]);
    }
    const martEntry = entry({ merchant: '롯데마트', detail: '롯데마트', amount: 30000, category: '식비 > 장보기' });
    const mart = await one(db, martEntry, '롯데마트 3만원 현대카드');
    expect(mart.payment_method).toBe('롯데카드');
    expect(autoAdded(db, [mart], '롯데마트 3만원 현대카드')).toEqual([]);
    // 결제수단 이야기가 없으면 습관대로 바로 넣는다 — 이름 속 '롯데'는 결제수단 이야기가 아니다
    expect(autoAdded(db, [mart], '롯데마트 3만원')).toEqual(['롯데카드']);
  });

  test('여러 건에서 한 번 말한 결제수단은 말하지 않은 건에도 추천한다 — 바로 넣지 않고 확인받는다', async () => {
    const db = withHabit();
    db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('식비','간식')");
    const text = '현대카드로 김밥천국 9000원, 붕어빵 3000원';
    // AI가 현대카드를 첫 건에만 붙였다 — 붕어빵은 늘 하나카드였지만 앞에서 말한 현대카드를 추천한다
    for (let i = 1; i <= 2; i++) {
      db.run("INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount) VALUES (?, '하나카드', '식비', '간식', '붕어빵', 3000)", [addDays(TODAY, -i)]);
    }
    analyzeWithAI.mockResolvedValueOnce({
      entries: [said({ payment_said: '현대카드', payment_method: '현대카드' }), entry({ detail: '붕어빵', amount: 3000, category: '식비 > 간식' })],
      question: '',
    });
    const list = await parse(db, text);
    expect(list.map(s => s.payment_method)).toEqual(['현대카드M', '현대카드M']);
    expect(list[1].sources.payment_method).toBe('carried');
    expect(list[1].warnings).toEqual(["말한 결제수단 '현대카드' 추천 — 이 건도 맞는지 확인해 주세요"]);
    expect(isSpokenPaymentWarning(list[1].warnings[0])).toBe(true);
    expect(autoAdded(db, list, text)).toEqual(['현대카드M']);

    // 말한 결제수단이 뒤에 있으면 앞 건에도 추천한다
    analyzeWithAI.mockResolvedValueOnce({
      entries: [entry({ detail: '붕어빵', amount: 3000, category: '식비 > 간식' }), said({ payment_said: '현대카드', payment_method: '현대카드' })],
      question: '',
    });
    const back = await parse(db, '붕어빵 3000원, 김밥천국 9000원 현대카드');
    expect(back.map(s => [s.payment_method, s.sources.payment_method])).toEqual([['현대카드M', 'carried'], ['현대카드M', 'text']]);

    // 각자 말했거나, 말한 것이 목록에 없으면 추천하지 않는다(습관대로, 바로 넣지 않음)
    analyzeWithAI.mockResolvedValueOnce({
      entries: [said({ payment_said: '삼성페이', payment_method: '모름' }), entry({ detail: '붕어빵', amount: 3000, category: '식비 > 간식' })],
      question: '',
    });
    const none = await parse(db, '삼성페이로 김밥천국 9000원, 붕어빵 3000원');
    expect(none.map(s => s.payment_method)).toEqual(['', '하나카드']);
    expect(none[1].sources.payment_method).toBe('history');
  });
});

describe('한 번 말한 대상은 뒤의 건에도 이어진다 (B-101)', () => {
  // '용돈 > 아버지'처럼 대상이 세부카테고리인 가계부
  const familyDb = () => {
    const db = makeDb();
    db.run("INSERT INTO budget_categories (name) VALUES ('용돈')");
    db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('용돈','아버지'),('용돈','어머니')");
    return db;
  };
  const TEXT = '아버지 3일 5000, 5일 7000, 8000 2건';
  const DAD = "앞에 말한 '아버지' 추천 — 이 건도 맞는지 확인해 주세요";

  test('지시문이 앞에서 말한 대상·날짜를 뒤의 건에도 잇고, "N건"을 늘어놓은 금액의 수로 읽게 한다', () => {
    const p = buildTextPrompt(familyDb(), TEXT, TODAY);
    expect(p).toContain('뒤에 금액만 말한 건에도 이어진다');
    expect(p).toContain('"아버지 23일 5000, 25일 7000, 8000" → 세 건 모두 아버지');
    // 금액만 늘어놓은 끝의 "N건"만 — '점심 9천원, 커피 4500 2건'의 커피 두 잔을 한 건으로 줄이지 않게
    expect(p).toContain('금액만 늘어놓은 끝에 "N건"이라고 했고');
    expect(p).toContain('"25일 7000, 8000 2건" → 7000 한 건과 8000 한 건');
    expect(p).toContain('금액 하나에 붙은 "5000원 2건"은 같은 금액 두 건이다');
  });

  test("AI가 '아버지'를 첫 건에만 붙였으면 뒤의 두 건에도 — 추천으로 채우고 바로 넣지 않는다", async () => {
    const db = familyDb();
    analyzeWithAI.mockResolvedValue({
      entries: [
        entry({ date: '2026-11-03', amount: 5000, category: '용돈 > 아버지', payment_method: '현금' }),
        entry({ date: '2026-11-05', amount: 7000, payment_method: '현금' }),
        entry({ date: '2026-11-05', amount: 8000, payment_method: '현금' }),
      ],
      question: '',
    });
    const list = await parse(db, TEXT);
    expect(list.map(s => [s.date, s.amount, s.budget_category, s.sub_category])).toEqual([
      ['2026-11-03', 5000, '용돈', '아버지'], ['2026-11-05', 7000, '용돈', '아버지'], ['2026-11-05', 8000, '용돈', '아버지'],
    ]);
    expect(list[0].warnings).toEqual([]);
    expect(list[0].sources.category).toBe('ai');
    expect(list.slice(1).map(s => [s.sources.category, s.warnings])).toEqual([['carried', [DAD]], ['carried', [DAD]]]);
    expect(isCarriedSubjectWarning(DAD)).toBe(true);
    expect(isSpokenPaymentWarning(DAD)).toBe(false);
    expect(splitFamiliar(db, list, 'text', { said: TEXT }).review.slice(1).map(r => r.reason)).toEqual([DAD, DAD]);
  });

  test('세부내역으로 말한 대상도 잇는다 — 예전 기록이 있으면 그 분류로', async () => {
    const db = familyDb();
    for (let i = 1; i <= 3; i++) {
      db.run("INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount) VALUES (?, '현금', '용돈', '아버지', '아버지 약값', 5000)", [addDays(TODAY, -i)]);
    }
    analyzeWithAI.mockResolvedValue({
      entries: [entry({ detail: '아버지 약값', amount: 5000 }), entry({ amount: 7000 })],
      question: '',
    });
    const list = await parse(db, '아버지 약값 5000, 7000');
    expect(list.map(s => [s.detail, s.sub_category])).toEqual([['아버지 약값', '아버지'], ['아버지 약값', '아버지']]);
    expect(list[1].sources).toMatchObject({ detail: 'carried', category: 'carried' });
    expect(list[1].warnings).toEqual(["앞에 말한 '아버지 약값' 추천 — 이 건도 맞는지 확인해 주세요"]);
  });

  test('이름은 같은데 분류만 못 한 건은 같은 이름의 건이 받은 분류를 잇는다', async () => {
    analyzeWithAI.mockResolvedValue({
      entries: [entry({ detail: '아빠 생신', amount: 50000, category: '용돈 > 아버지' }), entry({ detail: '아빠 생신', amount: 30000 })],
      question: '',
    });
    const list = await parse(familyDb(), '아빠 생신 5만원, 아빠 생신 3만원');
    expect(list.map(s => s.sub_category)).toEqual(['아버지', '아버지']);
    expect(list[1].warnings).toEqual(["앞에 말한 '아빠 생신' 추천 — 이 건도 맞는지 확인해 주세요"]);
  });

  test("이름이 다르면('편의점 커피' ↔ '편의점') 같은 가게라도 분류를 잇지 않는다", async () => {
    const db = familyDb();
    analyzeWithAI.mockResolvedValue({
      entries: [entry({ merchant: '편의점', detail: '편의점 커피', amount: 2000, category: '식비 > 커피' }), entry({ merchant: '편의점', amount: 3000 })],
      question: '',
    });
    const list = await parse(db, '편의점 커피 2000, 편의점 3000');
    expect(list.map(s => [s.sub_category, s.warnings])).toEqual([['커피', []], ['', []]]);
  });

  test('이어 준 건이 이은 분류도 함께 — 이름·분류가 형제 건과 같다', async () => {
    analyzeWithAI.mockResolvedValue({
      entries: [
        entry({ detail: '아빠 생신', amount: 50000, category: '용돈 > 아버지' }),
        entry({ detail: '아빠 생신', amount: 30000 }),
        entry({ amount: 20000 }),
      ],
      question: '',
    });
    const list = await parse(familyDb(), '아빠 생신 5만원, 아빠 생신 3만원, 2만원');
    expect(list.map(s => [s.detail, s.sub_category])).toEqual([['아빠 생신', '아버지'], ['아빠 생신', '아버지'], ['아빠 생신', '아버지']]);
    expect(list[2].warnings).toEqual(["앞에 말한 '아빠 생신' 추천 — 이 건도 맞는지 확인해 주세요"]);
  });

  test('이름에 줄바꿈이 있어도 알림은 한 줄이고, 이은 알림으로 알아본다', async () => {
    analyzeWithAI.mockResolvedValue({
      entries: [entry({ detail: '아버지\n약값', amount: 5000, category: '용돈 > 아버지' }), entry({ amount: 7000 })],
      question: '',
    });
    const [, s] = await parse(familyDb(), '아버지\n약값 5000, 7000');
    expect(s.warnings).toEqual(["앞에 말한 '아버지 약값' 추천 — 이 건도 맞는지 확인해 주세요"]);
    expect(isCarriedSubjectWarning("앞에 말한 '아버지\n약값' 추천 — 이 건도 맞는지 확인해 주세요")).toBe(true);
  });

  test("바로 넣기: 이은 건도 함께 세어 이름을 말한 늘 가던 곳도 확인받는다 ('스타벅스 4500, 3000' — AI가 둘 다 이름을 붙였을 때와 같게)", async () => {
    const db = familyDb();
    for (let i = 1; i <= 3; i++) {
      db.run("INSERT INTO transactions (date, payment_method, budget_category, sub_category, detail, amount) VALUES (?, '신한카드', '식비', '커피', '스타벅스', 4500)", [addDays(TODAY, -i)]);
    }
    const starbucks = { merchant: '스타벅스', detail: '스타벅스', category: '식비 > 커피', payment_method: '신한카드', payment_mentioned: true, payment_said: '신한카드' };
    for (const second of [3000, 4500]) {
      analyzeWithAI.mockResolvedValueOnce({ entries: [entry({ ...starbucks, amount: 4500 }), entry({ amount: second })], question: '' });
      const said = `스타벅스 4500 신한카드, ${second}`;
      const list = await parse(db, said);
      expect(list[1]).toMatchObject({ detail: '스타벅스', sub_category: '커피', historyDetail: '스타벅스' });
      const { familiar, review } = splitFamiliar(db, list, 'text', { said });
      expect(familiar).toEqual([]);
      // 이름을 말한 건은 같은 거래·같은 예전 기록이 여럿이라, 이은 건은 이었다는 알림으로(앞에 말한 결제수단도 이어 그 알림이 먼저)
      expect(review.map(r => r.reason)).toEqual([
        second === 4500 ? '같은 거래가 두 번 있어요 — 한 번만 넣을지 확인해 주세요' : "'스타벅스' 거래가 여럿이에요 — 각각 맞는지 확인해 주세요",
        "말한 결제수단 '신한카드' 추천 — 이 건도 맞는지 확인해 주세요",
      ]);
      expect(list[1].warnings).toEqual(["말한 결제수단 '신한카드' 추천 — 이 건도 맞는지 확인해 주세요", "앞에 말한 '스타벅스' 추천 — 이 건도 맞는지 확인해 주세요"]);
    }
  });

  test('대상을 뒤에 말했으면 앞의 건에도 — 뒤에 말한 것', async () => {
    analyzeWithAI.mockResolvedValue({
      entries: [entry({ amount: 5000 }), entry({ amount: 7000, category: '용돈 > 아버지' })],
      question: '',
    });
    const list = await parse(familyDb(), '5000, 7000 아버지');
    expect(list.map(s => s.sub_category)).toEqual(['아버지', '아버지']);
    expect(list[0].warnings).toEqual(["뒤에 말한 '아버지' 추천 — 이 건도 맞는지 확인해 주세요"]);
  });

  test('AI가 분류한 건, 다른 이름의 건, 한 건뿐인 것은 건드리지 않는다', async () => {
    const db = familyDb();
    analyzeWithAI.mockResolvedValueOnce({
      entries: [
        entry({ amount: 5000, category: '용돈 > 아버지' }),
        entry({ amount: 9000, category: '식비 > 점심' }),
        entry({ detail: '붕어빵', amount: 3000 }),
      ],
      question: '',
    });
    const list = await parse(db, '아버지 5000, 점심 9000, 붕어빵 3000');
    expect(list.map(s => [s.sub_category, s.warnings])).toEqual([['아버지', []], ['점심', []], ['', []]]);

    analyzeWithAI.mockResolvedValueOnce({ entries: [entry({ amount: 5000 })], question: '' });
    const [lone] = await parse(db, '5000');
    expect([lone.budget_category, lone.warnings]).toEqual(['', []]);
  });

  test('다른 건에 말한 결제수단도 함께 이어도 대상 알림은 남는다', async () => {
    const db = familyDb();
    analyzeWithAI.mockResolvedValue({
      entries: [
        entry({ amount: 5000, category: '용돈 > 아버지', payment_method: '현금', payment_mentioned: true, payment_said: '현금' }),
        entry({ amount: 7000 }),
      ],
      question: '',
    });
    const list = await parse(db, '아버지 현금 5000, 7000');
    expect(list[1]).toMatchObject({ payment_method: '현금', sub_category: '아버지' });
    expect(list[1].sources).toMatchObject({ payment_method: 'carried', category: 'carried' });
    expect(list[1].warnings).toEqual(["말한 결제수단 '현금' 추천 — 이 건도 맞는지 확인해 주세요", DAD]);
  });
});

describe('말한 일정 (I-067)', () => {
  const ev = (db, o) => addCalendarEvent(db, { title: '제주 여행', date_from: '2026-11-06', date_to: '2026-11-09', event_type: 'trip', ...o });
  const withTrip = (db) => {
    db.run("INSERT INTO budget_categories (name) VALUES ('여행')");
    db.run("INSERT INTO sub_categories (budget_category, name) VALUES ('여행','식사')");
    return db;
  };

  test('지시문에는 오늘 가까운 일정만 번호와 함께 — 숨긴 것·먼 것은 빼고 날짜 미정은 뒤에', () => {
    const db = makeDb();
    const undated = ev(db, { title: '이사', date_from: '', date_to: '', event_type: 'general' });
    const bday = ev(db, { title: '엄마 생신', date_from: '2026-11-20', date_to: '', event_type: 'occasion' });
    const jeju = ev(db, {});
    ev(db, { title: '여름 여행', date_from: '2026-07-01', date_to: '2026-07-03' }); // 90일보다 전
    ev(db, { title: '내년 여행', date_from: '2027-03-01', date_to: '' });            // 60일보다 뒤
    const hidden = ev(db, { title: '숨긴 일정', date_from: '2026-11-08', date_to: '' });
    db.run('UPDATE calendar_events SET is_hidden = 1 WHERE id = ?', [hidden]);
    const p = buildTextPrompt(db, '제주 여행 흑돼지 6만원', TODAY);
    expect(p.slice(p.indexOf('[일정 목록'), p.indexOf('[규칙]')).trim().split('\n')).toEqual([
      '[일정 목록 — 번호: 이름 (날짜, 유형)]',
      `${jeju}: 제주 여행 (2026-11-06~2026-11-09, 여행)`,
      `${bday}: 엄마 생신 (2026-11-20, 경조사)`,
      `${undated}: 이사 (날짜 미정, 일상)`,
    ]);
    expect(p).toContain('날짜가 일정 기간에 든다는 것만으로는 넣지 않는다');
    const none = buildTextPrompt(makeDb(), '점심 김치찌개', TODAY);
    expect(none).not.toContain('[일정 목록');
    expect(none).toContain('event_id는 0으로 둔다');
  });

  test('AI가 고른 일정을 붙인다(근거는 입력한 말) — 지시문에 없던 번호는 버리고, 바로 넣지 않는다', async () => {
    const db = makeDb();
    const bday = ev(db, { title: '엄마 생신', date_from: '2026-11-20', date_to: '', event_type: 'occasion' });
    const far = ev(db, { title: '내년 여행', date_from: '2027-03-01', date_to: '' });
    const paid = { payment_method: '현금', payment_mentioned: true, payment_said: '현금', category: '식비 > 커피' };
    analyzeWithAI.mockResolvedValue({
      entries: [
        entry({ detail: '케이크', amount: 30000, event_id: bday, ...paid }),
        entry({ detail: '꽃', amount: 20000, event_id: far, ...paid }),
        entry({ detail: '빵', amount: 5000, event_id: 999, ...paid }),
      ],
      question: '',
    });
    const [cake, flower, bread] = await parse(db, '엄마 생신 케이크 3만원, 꽃 2만원, 빵 5천원 현금');
    expect(sentPrompt()).toContain(`${bday}: 엄마 생신`);
    expect([cake.event_id, cake.eventTitle, cake.sources.event]).toEqual([bday, '엄마 생신', 'text']);
    expect(cake.budget_category).toBe('식비'); // 여행이 아니면 분류는 그대로
    expect([flower.event_id, bread.event_id]).toEqual([null, null]);
    expect(splitFamiliar(db, [cake], 'text', { said: '엄마 생신 케이크 3만원' }).review[0].reason).toBe(EVENT_REASON);
  });

  test('여행 유형 일정을 말하면 원화 결제도 여행 카테고리 안에서 — 외화는 말한 일정보다 그 통화의 여행 일정', async () => {
    const db = withTrip(makeDb());
    const jeju = ev(db, {});
    const tokyo = ev(db, { title: '도쿄 여행', date_from: '2026-11-01', date_to: '2026-11-04' });
    addEventCountry(db, tokyo, '일본', 'JPY', 9.5);
    analyzeWithAI.mockResolvedValue({
      entries: [
        entry({ detail: '흑돼지', amount: 60000, category: '식비 > 점심', event_id: jeju }),
        entry({ date: '2026-11-02', detail: '라멘', amount: 1200, currency: 'JPY', category: '식비 > 점심', event_id: jeju }),
      ],
      question: '',
    });
    const [pork, ramen] = await parse(db, '제주 여행 흑돼지 6만원, 2일 라멘 1200엔');
    expect([pork.event_id, pork.sources.event, pork.budget_category, pork.sources.category]).toEqual([jeju, 'text', '여행', 'trip']);
    expect([ramen.event_id, ramen.sources.event, ramen.amount]).toEqual([tokyo, 'trip', 11400]);
  });

  test('여러 건 중 무엇인지 말하지 않은 건은 앞 건의 일정도 잇는다', async () => {
    const db = makeDb();
    const bday = ev(db, { title: '엄마 생신', date_from: '2026-11-20', date_to: '', event_type: 'occasion' });
    analyzeWithAI.mockResolvedValue({
      entries: [entry({ detail: '케이크', amount: 30000, category: '식비 > 커피', event_id: bday }), entry({ amount: 20000 })],
      question: '',
    });
    const [, second] = await parse(db, '엄마 생신 케이크 3만원, 2만원');
    expect([second.detail, second.event_id]).toEqual(['케이크', bday]);
  });

  test('결과 화면에서 일정 고르기 — 여행이면 빈 카테고리를 여행으로, 외화 결제는 고르지 않는다', () => {
    const db = withTrip(makeDb());
    const jeju = ev(db, {});
    const bday = ev(db, { title: '엄마 생신', date_from: '2026-11-20', date_to: '', event_type: 'occasion' });
    const krw = { currency: 'KRW', foreignAmount: null, budget_category: '', sub_category: '' };
    const picked = { eventPicked: true };
    expect(eventPatch(db, krw, String(jeju))).toEqual({ event_id: jeju, eventTitle: '제주 여행', budget_category: '여행', sub_category: '', ...picked });
    expect(eventPatch(db, { ...krw, budget_category: '식비', sub_category: '점심' }, jeju)).toEqual({ event_id: jeju, eventTitle: '제주 여행', ...picked });
    expect(eventPatch(db, krw, bday)).toEqual({ event_id: bday, eventTitle: '엄마 생신', ...picked });
    expect(eventPatch(db, krw, '')).toEqual({ event_id: null, eventTitle: '', ...picked });
    expect(eventPatch(db, krw, 999)).toEqual({ event_id: null, eventTitle: '', ...picked });
    expect(eventPatch(db, { currency: 'JPY', foreignAmount: 1200 }, jeju)).toEqual({});
  });

  test('말한 여행 일정 때문에 여행 카테고리로 맞춘 건은 일정을 풀거나 여행 아닌 일정을 고르면 그 전 분류로 돌아간다', async () => {
    const db = withTrip(makeDb());
    const jeju = ev(db, {});
    const bday = ev(db, { title: '엄마 생신', date_from: '2026-11-20', date_to: '', event_type: 'occasion' });
    analyzeWithAI.mockResolvedValue({ entries: [entry({ detail: '감귤', amount: 30000, category: '식비 > 점심', event_id: jeju })], question: '' });
    const [s] = await parse(db, '제주 가서 감귤 3만원');
    expect([s.budget_category, s.sources.category, s.untripped]).toEqual(['여행', 'trip', { budget_category: '식비', sub_category: '점심' }]);
    expect(eventPatch(db, s, '')).toEqual({ event_id: null, eventTitle: '', eventPicked: true, budget_category: '식비', sub_category: '점심' });
    expect(eventPatch(db, s, bday)).toMatchObject({ event_id: bday, budget_category: '식비', sub_category: '점심' });
    // 다른 여행 일정이면 여행 카테고리 그대로, 사용자가 분류를 직접 골랐으면(근거가 여행이 아님) 그대로
    expect(eventPatch(db, s, jeju)).not.toHaveProperty('budget_category');
    expect(eventPatch(db, { ...s, sources: {} }, '')).not.toHaveProperty('budget_category');
  });

  test('외화는 말한 일정이 그 통화의 여행이면 그것으로 — 같은 통화의 여행이 여럿일 때', async () => {
    const db = withTrip(makeDb());
    const tokyo = ev(db, { title: '도쿄 여행', date_from: '2026-09-01', date_to: '2026-09-04' });
    const osaka = ev(db, { title: '오사카 여행', date_from: '2026-10-01', date_to: '2026-10-04' });
    addEventCountry(db, tokyo, '일본', 'JPY', 9);
    addEventCountry(db, osaka, '일본', 'JPY', 10);
    const ramen = o => entry({ detail: '라멘', amount: 1000, currency: 'JPY', category: '식비 > 점심', ...o });
    analyzeWithAI.mockResolvedValue({ entries: [ramen({ event_id: tokyo }), ramen({})], question: '' });
    const [told, guessed] = await parse(db, '도쿄 여행 때 라멘 1000엔, 라멘 1000엔');
    expect([told.event_id, told.amount]).toEqual([tokyo, 9000]);
    // 말하지 않았고 날짜(오늘)도 두 여행 기간이 아니면 어느 여행에도 붙이지 않는다 — 가장 최근 여행으로 짐작하지 않는다 (B-105)
    expect([guessed.event_id, guessed.amount, guessed.foreignAmount]).toEqual([null, null, 1000]);
  });

  test('앞 건에서 이은 일정은 근거를 추천으로 보이고, 그사이 지워진 일정은 넣지 않는다', async () => {
    const db = makeDb();
    const bday = ev(db, { title: '엄마 생신', date_from: '2026-11-20', date_to: '', event_type: 'occasion' });
    analyzeWithAI.mockResolvedValue({
      entries: [entry({ detail: '케이크', amount: 30000, category: '식비 > 커피', event_id: bday }), entry({ amount: 20000 })],
      question: '',
    });
    const [first, second] = await parse(db, '엄마 생신 케이크 3만원, 2만원');
    expect([first.sources.event, second.sources.event]).toEqual(['text', 'carried']);
    expect(suggestionToTransaction(db, first).event_id).toBe(bday);
    deleteCalendarEvent(db, bday);
    expect(suggestionToTransaction(db, first).event_id).toBeNull();
  });
});
