/**
 * @vitest-environment jsdom
 */
// 가계부에 무엇이든 물어보기 (I-082) — 질문 가리기, AI에게 보내는 것, 찾아보기를 오가는 흐름, 답의 숫자 살피기, 허용 기억
import initSqlJs from 'sql.js';
import * as M from '../dbManager';
import { analyzeWithAI, AIError } from '../aiClient';
import { askLedger, buildAskPrompt, looksLikeQuestion } from '../askAI';
import { buildAskData } from '../askData';
import { unknownNumbers } from '../askNumbers';
import { allowAsk, askAccess, clearAskAccess, denyAsk, setAskAccount } from '../askAccess';

vi.mock('../aiClient', async (importOriginal) => ({ ...(await importOriginal()), analyzeWithAI: vi.fn() }));

const TODAY = '2026-06-15';
const AI = { provider: 'gemini', apiKey: 'k', model: 'm' };

let SQL;
let db;
beforeAll(async () => { SQL = await initSqlJs(); });
beforeEach(() => {
  window.localStorage.clear();
  analyzeWithAI.mockReset();
  ({ db } = M.createDatabase(SQL, null));
  db.run("INSERT INTO payment_methods (name, sort_order) VALUES ('신한카드', 1)");
  db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('식비', 1), ('교통', 2)");
  db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('식비', '외식', 1), ('교통', '대중교통', 1)");
  const add = (date, sub, detail, amount) => M.addTransaction(db, {
    payment_method: '신한카드', date, budget_category: sub === '외식' ? '식비' : '교통', sub_category: sub, detail, amount,
  });
  add('2026-06-01', '외식', '김밥천국', 9000);
  add('2026-06-10', '외식', '초밥집', 41000);
  add('2026-06-11', '대중교통', '버스', 1500);
});

const lookup = (...sqls) => ({ next: 'lookup', lookups: sqls.map(sql => ({ purpose: '이번 달 외식 합계', sql })), answer: '' });
const answer = text => ({ next: 'answer', lookups: [], answer: text });
const ask = (question, more = {}) => askLedger({ db, ai: AI, question, today: TODAY, ...more });
const EATING = "SELECT SUM(amount) AS 합계, COUNT(*) AS 건수 FROM tx WHERE sub_category = '외식' AND date LIKE '2026-06%'";
const promptOf = i => analyzeWithAI.mock.calls[i][0].prompt;

describe('질문인지', () => {
  test.each([
    '이번달 대중교통 몇번탔어?', '식비 얼마 썼어', '지난달이랑 비교해 줘', '이번 달 돈 어디에 제일 많이 썼어', '예산 얼마 남았어',
    '다음 달 카드값 얼마나 나올까', '스타벅스 마지막으로 언제 갔지', '우리 집 지출 분석해 줘', '아낄 수 있는 곳 추천해 줘',
    '통장 잔액 부족하지 않을까', '작년보다 외식 늘었어', '오사카 여행 때 뭐 샀지', '다음 일정 알려 줘', '왜 이번 달 지출이 많아',
    '10만원 넘는 지출 뭐 있어?', '이번 달 몇 만원 썼어?', '이번 달 30만원 넘었어?', '만원 이하로 산 거 알려 줘', '2025년 지출 합계 얼마야', '2025 여행비 얼마 들었어',
    '이번 달 요약해 줘', '천원샵 얼마나 자주 갔지',
  ])('%s — 질문', (t) => { expect(looksLikeQuestion(t)).toBe(true); });

  test.each([
    '점심 김밥 3000원', '어제 스타벅스 지워 줘', '식비 예산 50만원으로 해 줘', '며칠 전에 산 우유 4500원', '얼마 전 병원비 카드로',
    '이번 달 외식 얼마 썼는지 보고 목표 바꿔 줘', '화면 어둡게 해 줘', '월간 리포트 켜 줘', '그거 넣어 줘', '점심 김밥',
    '어머니 용돈 20만원', '그동안 다녀온 곳 정리', '넷플릭스 얼마로 바꿔 줘', '커피 4,500원 맞나?',
  ])('%s — 질문으로 보지 않는다', (t) => { expect(looksLikeQuestion(t)).toBe(false); });

  test.each([
    '캘린더 보여 줘', '요약 보여 줘', '설정 화면 보여줘', '구독 목록 보여 줘', '거래내역 보여줘', '숨긴 일정 다시 보여 줘', '숨긴 카테고리 다시 보여 줘',
    '글씨 제일 크게', '글씨 가장 큰 걸로', '엄마 생신 언제인지 일정에 적어 줘', '스타벅스 어디서 샀는지 메모해 줘', '추천 카테고리 적용해 줘',
  ])('%s — 화면을 열거나 적으라는 부탁이다', (t) => { expect(looksLikeQuestion(t)).toBe(false); });

  test.each([
    '친구 추천 맛집 삼만원', '누가 산 치킨 이만원', '어제 어디서 산 커피 오천원', '가장 큰 수박 이만원', '초과근무 식대 만원', '통계학 교재 이만원',
    '무슨 과자 천원', '추천받은 책 $12', '어디야 커피', '제일 비싼 라멘 20달러에', '누가크래커 만원',
  ])('%s — 새 지출이다', (t) => { expect(looksLikeQuestion(t)).toBe(false); });
});

describe('AI에게 보내는 것', () => {
  test('표의 생김새와 이름은 보내고, 거래는 AI가 찾은 것만 보낸다', () => {
    const data = buildAskData(db, TODAY);
    const prompt = buildAskPrompt(data, { question: '외식 얼마?' });
    expect(prompt).toContain('[오늘] 2026-06-15 (월요일)');
    expect(prompt).toContain('식비(외식)');
    expect(prompt).toContain('신한카드');
    expect(prompt).toContain('- tx —');
    expect(prompt).toContain('카테고리별 예산 꺼짐');
    expect(prompt).not.toMatch(/김밥천국|초밥집|41000|9000/);
  });

  test('계좌번호와 계좌 메모는 어디에도 들어가지 않는다', async () => {
    M.addAccount(db, { name: '생활비통장', bank: '국민', account_number: '123-45-67890', note: '비밀메모', current_balance: 500000 });
    analyzeWithAI.mockResolvedValueOnce(lookup('SELECT * FROM account')).mockResolvedValueOnce(answer('생활비통장이 있어요.'));
    await ask('통장 뭐 있어?');
    expect(promptOf(1)).toContain('생활비통장');
    expect(promptOf(0) + promptOf(1)).not.toMatch(/67890|비밀메모/);
  });
});

describe('묻고 답하기', () => {
  test('AI가 기록을 찾아보고 답한다', async () => {
    const said = [];
    analyzeWithAI.mockResolvedValueOnce(lookup(EATING)).mockResolvedValueOnce(answer('이번 달 외식은 **2번**, 50,000원 썼어요.'));
    const r = await ask('이번 달 외식 얼마 썼어?', { onProgress: m => said.push(m) });
    expect(r.answer).toBe('이번 달 외식은 2번, 50,000원 썼어요.');
    expect(r.note).toBe('');
    expect(r.basis).toEqual([{ purpose: '이번 달 외식 합계', columns: ['합계', '건수'], rows: [['50000', '2']], rowCount: 1, more: false }]);
    expect(r.sqls).toEqual([EATING]);
    expect(promptOf(1)).toContain('50000 | 2');
    expect(said).toContain('이번 달 외식 합계 찾아보는 중…');
  });

  test('잘못 쓴 조회는 이유를 돌려주어 고쳐 쓰게 한다', async () => {
    analyzeWithAI
      .mockResolvedValueOnce(lookup('SELECT nope FROM tx'))
      .mockResolvedValueOnce(lookup(EATING))
      .mockResolvedValueOnce(answer('50,000원이에요.'));
    const r = await ask('이번 달 외식 얼마?');
    expect(promptOf(1)).toContain('조회하지 못했습니다');
    expect(r.answer).toBe('50,000원이에요.');
    expect(r.basis).toHaveLength(1);
  });

  test('바꾸는 조회는 돌지 않고 가계부도 그대로다', async () => {
    analyzeWithAI.mockResolvedValueOnce(lookup('DELETE FROM tx')).mockResolvedValueOnce(answer('지울 수 없어요.'));
    const r = await ask('다 어디 갔어?');
    expect(promptOf(1)).toContain('조회하지 못했습니다');
    expect(r.basis).toEqual([]);
    expect(M.getTransactions(db)).toHaveLength(3);
  });

  test('기록에 없는 숫자를 말하면 한 번 고쳐 쓰게 한다', async () => {
    analyzeWithAI
      .mockResolvedValueOnce(lookup(EATING))
      .mockResolvedValueOnce(answer('이번 달 외식은 73,000원이에요.'))
      .mockResolvedValueOnce(answer('이번 달 외식은 50,000원이에요.'));
    const r = await ask('이번 달 외식 얼마?');
    expect(promptOf(2)).toContain('이번 달 외식은 73,000원이에요.');
    expect(promptOf(2)).toContain('73,000원은(는) 찾은 결과에 없습니다');
    expect(r).toMatchObject({ answer: '이번 달 외식은 50,000원이에요.', note: '' });
  });

  test('고쳐 써도 없는 숫자면 알리고, 고쳐 쓰다 실패하면 앞의 답을 알림과 함께 보인다', async () => {
    analyzeWithAI
      .mockResolvedValueOnce(lookup(EATING))
      .mockResolvedValueOnce(answer('다음 달은 35,500원을 목표로 해 보세요.'))
      .mockResolvedValueOnce(answer('다음 달은 35,500원을 제안해요.'));
    const r = await ask('얼마나 줄이면 될까?');
    expect(r.answer).toBe('다음 달은 35,500원을 제안해요.');
    expect(r.note).toContain('35,500원');
    expect(analyzeWithAI).toHaveBeenCalledTimes(3);

    analyzeWithAI.mockReset()
      .mockResolvedValueOnce(lookup(EATING))
      .mockResolvedValueOnce(answer('다음 달은 35,500원을 목표로 해 보세요.'))
      .mockRejectedValueOnce(new AIError('붐빕니다', 'busy'));
    const again = await ask('얼마나 줄이면 될까?');
    expect(again.answer).toBe('다음 달은 35,500원을 목표로 해 보세요.');
    expect(again.note).toContain('35,500원');
  });

  test('찾아보지 않은 답은 그렇다고 알린다', async () => {
    analyzeWithAI.mockResolvedValueOnce(answer('가계부는 꾸준히 적는 게 가장 좋아요.'));
    expect((await ask('가계부 잘 쓰는 법 추천해 줘')).note).toBe('가계부 기록을 찾아보지 않고 답했어요.');
  });

  test('바꾸는 부탁이면 넘긴다', async () => {
    analyzeWithAI.mockResolvedValueOnce({ next: 'command', lookups: [], answer: '', request: '외식 목표를 50만원으로 바꾸기' });
    expect(await ask('외식 목표 어떻게 좀 해 봐')).toEqual({ handOver: true });
  });

  test('앞의 말을 이어받은 부탁은 AI가 풀어 쓴 말과 함께 넘긴다', async () => {
    const history = [{ question: '가장 비싼 외식 뭐야?', answer: '6월 10일 초밥집 41,000원이에요.', sqls: [] }];
    analyzeWithAI.mockResolvedValueOnce({ next: 'command', lookups: [], answer: '', request: '6월 10일 초밥집 41,000원 거래 지우기' });
    expect(await ask('그거 지워 줘', { history })).toEqual({ handOver: true, request: '6월 10일 초밥집 41,000원 거래 지우기' });
    analyzeWithAI.mockResolvedValueOnce({ next: 'command', lookups: [], answer: '' });
    expect(await ask('그거 지워 줘', { history })).toEqual({ handOver: true });
  });

  test('답하는 사이 가계부가 다시 열려도(병합) 물을 때의 기록으로 끝까지 답한다', async () => {
    analyzeWithAI
      .mockImplementationOnce(async () => { db.close(); return lookup(EATING); })
      .mockResolvedValueOnce(answer('50,000원이에요.'));
    expect((await ask('이번 달 외식 얼마?')).answer).toBe('50,000원이에요.');
  });

  test('빈 답이면 비었다고 알리고 한 번만 더 묻는다', async () => {
    analyzeWithAI.mockResolvedValueOnce(lookup(EATING)).mockResolvedValueOnce(answer('')).mockResolvedValueOnce(answer('50,000원이에요.'));
    expect((await ask('이번 달 외식 얼마?')).answer).toBe('50,000원이에요.');
    expect(promptOf(1)).not.toContain('[다시]');
    expect(promptOf(2)).toContain('[다시] 방금 보낸 답이 비어 있었습니다');

    analyzeWithAI.mockReset().mockResolvedValue(answer(''));
    await expect(ask('이번 달 외식 얼마?')).rejects.toThrow('답을 마치지 못했습니다');
    expect(analyzeWithAI).toHaveBeenCalledTimes(2);
  });

  test('찾은 결과가 너무 길면 먼저 찾은 것부터 줄여 보낸다', async () => {
    db.run('BEGIN');
    for (let i = 0; i < 90; i += 1) M.addTransaction(db, { payment_method: '신한카드', date: '2026-05-01', budget_category: '식비', sub_category: '외식', detail: `긴가게${i}${'가'.repeat(60)}`, amount: 1000 + i });
    db.run('COMMIT');
    const LONG = "SELECT detail, amount FROM tx WHERE detail LIKE '긴가게%' ORDER BY amount";
    analyzeWithAI
      .mockResolvedValueOnce(lookup(LONG, LONG, LONG, LONG))
      .mockResolvedValueOnce(lookup(LONG, LONG, LONG, LONG))
      .mockResolvedValueOnce(answer('다 봤어요.'));
    await ask('5월에 뭐 샀어?');
    const p = promptOf(2);
    expect(p.length).toBeLessThan(50000);
    expect(p.match(/줄임 —/g).length).toBeGreaterThan(0);
    expect(p.lastIndexOf('줄임 —')).toBeLessThan(p.lastIndexOf('긴가게70'));   // 마지막에 찾은 것은 그대로
  });

  test('이어 물으면 앞의 질문·답과 찾아본 것을 함께 보낸다', async () => {
    analyzeWithAI.mockResolvedValueOnce(answer('김밥천국과 초밥집이에요.'));
    await ask('어디어디야?', { history: [{ question: '이번 달 외식 얼마?', answer: '50,000원이에요.', sqls: [EATING] }] });
    expect(promptOf(0)).toContain('사용자: 이번 달 외식 얼마?');
    expect(promptOf(0)).toContain('도우미: 50,000원이에요.');
    expect(promptOf(0)).toContain(EATING);
  });

  test('끝없이 찾아보지 않는다 — 마지막에는 답하게 하고, 그래도 답이 없으면 오류', async () => {
    analyzeWithAI.mockResolvedValue(lookup(EATING));
    await expect(ask('이번 달 외식 얼마?')).rejects.toThrow('답을 마치지 못했습니다');
    expect(analyzeWithAI).toHaveBeenCalledTimes(6);
    expect(promptOf(4)).not.toContain('[마지막]');
    expect(promptOf(5)).toContain('[마지막]');
  });

  test('취소하면 AbortError로 끝나고 더 부르지 않는다', async () => {
    const c = new AbortController();
    analyzeWithAI.mockImplementationOnce(async () => { c.abort(); return lookup(EATING); });
    await expect(ask('이번 달 외식 얼마?', { signal: c.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(analyzeWithAI).toHaveBeenCalledTimes(1);
  });

  test('AI 오류는 그대로 알린다', async () => {
    analyzeWithAI.mockRejectedValueOnce(new AIError('키가 틀렸습니다', 'auth'));
    await expect(ask('이번 달 외식 얼마?')).rejects.toMatchObject({ kind: 'auth' });
  });
});

describe('답의 숫자 살피기', () => {
  const results = [{ rowCount: 2, rows: [['외식', '50000', '12'], ['교통', '30000', '20']] }];
  test.each([
    '외식 50,000원, 교통 30,000원이에요.', '모두 80,000원이에요.', '외식이 2만원 더 많아요.', '약 5만원 썼어요.', '12번 갔어요.',
    '교통은 외식의 60%예요.', '2026-06-15까지예요.', '6월 15일 기준 2건이에요.', '3가지를 찾았어요.',
    '외식은 4만 5천원에서 5만원대로 늘었어요.', '외식 비중은 62.5%, 교통은 37.5%예요.', '한 번에 평균 4,167원꼴이에요.', '모두 32번이에요.', '세 번째예요. 3번째요.',
    '5만원 넘게 썼어요.', '3만원 정도예요.', '2026.6.15까지예요.', '6/15 기준이에요.', '2026/6/15예요.',
  ])('%s — 괜찮다', (t) => { expect(unknownNumbers(t, { results, texts: ['4만 5천원'] })).toEqual([]); });
  test.each([
    ['외식은 57,000원이에요.', ['57,000원']], ['17번 갔어요.', ['17번']], ['9만원 썼어요.', ['9만원']], ['외식 비중은 91%예요.', ['91%']],
    ['교통은 6만원대예요.', ['6만원']], ['6만원 넘게 썼어요.', ['6만원']], ['8번 갔어요.', ['8번']], ['0원이에요.', ['0원']], ['모두 1천만원이에요.', ['1천만원']],
    ['외식은 5만 4천원이에요.', ['5만 4천원']], ['7만원 썼어요.', ['7만원']],
  ])('%s — 없는 숫자', (t, found) => { expect(unknownNumbers(t, { results })).toEqual(found); });

  test('다른 줄·다른 칸의 값끼리는 섞지 않는다', () => {
    const rows = [{ rowCount: 2, rows: [['외식', '50000', '7000'], ['교통', '30000', '900']] }];
    expect(unknownNumbers('외식이 49,100원 많아요.', { results: rows })).toEqual(['49,100원']);
    expect(unknownNumbers('할인을 빼면 43,000원이에요.', { results: rows })).toEqual([]);
  });

  test('한 줄짜리 결과끼리와 앞의 답은 서로 견준다', () => {
    const one = [{ rowCount: 1, rows: [['50000']] }, { rowCount: 1, rows: [['40000']] }];
    expect(unknownNumbers('지난달보다 10,000원, 25% 늘었어요.', { results: one })).toEqual([]);
    expect(unknownNumbers('앞의 30,000원보다 10,000원 많아요.', { results: [one[1]], texts: ['30,000원이에요.'] })).toEqual([]);
  });

  test('앞부분만 읽은 목록을 더한 값은 합계로 치지 않는다', () => {
    const rows = Array.from({ length: 20 }, (_, i) => [String(1000 + i * 7)]);
    const total = `${rows.reduce((sum, [v]) => sum + Number(v), 0).toLocaleString('en-US')}원`;
    expect(unknownNumbers(`${total}이에요.`, { results: [{ rowCount: 20, rows, more: false }] })).toEqual([]);
    expect(unknownNumbers(`${total}이에요.`, { results: [{ rowCount: 20, rows, more: true }] })).toEqual([total]);
  });

  test('0원은 결과가 비었거나 0이 있을 때만', () => {
    expect(unknownNumbers('0원이에요.', { results: [{ rowCount: 0, rows: [] }] })).toEqual([]);
    expect(unknownNumbers('0원이에요.', { results: [{ rowCount: 1, rows: [['']] }] })).toEqual([]);
    expect(unknownNumbers('0건이에요.', { results: [{ rowCount: 1, rows: [['0']] }] })).toEqual([]);
  });

  test('날짜 칸은 숫자로 세지 않는다', () => {
    expect(unknownNumbers('15번 갔어요.', { results: [{ rowCount: 1, rows: [['2026-06-15', '3']] }] })).toEqual(['15번']);
  });
});

describe('허용 기억', () => {
  test('처음에는 묻고, 허용한 회사만 기억한다 — 예비 AI가 다른 회사면 다시 묻는다', () => {
    expect(askAccess(AI)).toBe('ask');
    allowAsk(AI);
    expect(askAccess(AI)).toBe('allowed');
    expect(askAccess({ ...AI, provider: 'claude' })).toBe('ask');
    const withBackup = { ...AI, backup: { provider: 'claude', apiKey: 'k2', model: 'c' } };
    expect(askAccess(withBackup)).toBe('ask');
    allowAsk(withBackup);
    expect(askAccess(withBackup)).toBe('allowed');
  });

  test('끄면 허용도 지우고, 로그아웃하면 처음으로 돌아간다', () => {
    allowAsk(AI);
    denyAsk();
    expect(askAccess(AI)).toBe('off');
    clearAskAccess();
    expect(askAccess(AI)).toBe('ask');
    expect(askAccess(null)).toBe('ask');
  });

  test('다른 계정으로 로그인하면 앞사람이 허용한 것을 쓰지 않는다', () => {
    try {
      setAskAccount('ms:a');
      allowAsk(AI);
      expect(askAccess(AI)).toBe('allowed');
      setAskAccount('ms:b');
      expect(askAccess(AI)).toBe('ask');
      denyAsk();
      setAskAccount('ms:a');
      expect(askAccess(AI)).toBe('ask');   // 기록은 하나 — 나중 사람이 정하면 앞사람 것은 남지 않는다
    } finally {
      setAskAccount('');
    }
  });

  test('이 기기에 저장하지 못하면 앱을 연 동안만 기억한다', () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('막힘'); });
    try {
      allowAsk(AI);
      expect(askAccess(AI)).toBe('allowed');
      clearAskAccess();
      expect(askAccess(AI)).toBe('ask');
    } finally {
      blocked.mockRestore();
    }
  });

  test('망가진 기록은 허용으로 보지 않는다', () => {
    window.localStorage.setItem('ai_ask_access', '{"allowed":"gemini"}');
    expect(askAccess(AI)).toBe('ask');
    window.localStorage.setItem('ai_ask_access', '깨짐');
    expect(askAccess(AI)).toBe('ask');
  });
});
