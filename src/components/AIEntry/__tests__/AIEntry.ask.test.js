/**
 * @vitest-environment jsdom
 */
// 가계부에 물어보기 (I-082) — AI 입력에 물으면 허용을 받고, AI가 기록을 찾아보고 답한다
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import initSqlJs from 'sql.js';
import { createDatabase, addTransaction, getTransactions } from '../../../services/dbManager';
import { analyzeWithAI, AIError } from '../../../services/aiClient';
import { runPlan } from '../../../services/aiCommand';
import { askAccess } from '../../../services/askAccess';
import { addDays, todayStr } from '../../../services/dateUtils';
import AIEntry from '../AIEntry';
import AISection from '../../SettingsView/sections/AISection';

vi.mock('../../../services/aiClient', async (importOriginal) => ({ ...(await importOriginal()), analyzeWithAI: vi.fn() }));

global.IS_REACT_ACT_ENVIRONMENT = true;

let SQL;
let db;
let container;
let root;
let onCommand;
const setAI = (config = {}) => window.localStorage.setItem('ai_receipt_config', JSON.stringify({ provider: 'gemini', keys: { gemini: 'k', claude: 'c' }, models: {}, ...config }));
const allow = (...providers) => window.localStorage.setItem('ai_ask_access', JSON.stringify({ allowed: providers }));
beforeAll(async () => { SQL = await initSqlJs(); });
beforeEach(() => {
  window.localStorage.clear();
  setAI();
  analyzeWithAI.mockReset();
  ({ db } = createDatabase(SQL, null));
  db.run("INSERT INTO payment_methods (name, sort_order) VALUES ('신한카드', 1)");
  db.run("INSERT INTO budget_categories (name, sort_order) VALUES ('식비', 1)");
  addTransaction(db, { payment_method: '신한카드', date: '2026-11-09', budget_category: '식비', detail: '스타벅스', amount: 4500 });
  onCommand = vi.fn(steps => runPlan(db, steps));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const LOOK = { next: 'lookup', lookups: [{ purpose: '식비 합계', sql: "SELECT sum(amount) AS 합계 FROM tx WHERE category = '식비'" }], answer: '' };
const answer = text => ({ next: 'answer', lookups: [], answer: text });
const T = o => ({ date_from: '', date_to: '', keyword: '', amount: 0, category: '', sub_category: '', payment_method: '', member: '', which: 'all', recurring_id: 0, ...o });
const C = { date: '', amount: 0, detail: '', category: '', payment_method: '', member: '', day_of_month: 0, month_of_year: 0 };
const S = { key: '', value: '', month: '', name: '', parent: '' };

const render = (props = {}) => act(async () => {
  root.render(<AIEntry db={db} onApply={() => {}} onBulkAdd={() => {}} onQuickAdd={() => null} onCommand={onCommand} resetKey={0} {...props} />);
});
const visible = el => !!el && !el.closest('[hidden]');
const button = text => [...container.querySelectorAll('button')].find(b => b.textContent.trim() === text && visible(b));
// 화면을 넘기는 것과 사본 만들기·조회마다 한 번씩 쉬므로 여러 번 넘긴다
async function flush() {
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise(r => setTimeout(r, 0)); });
}
const click = async (el) => { act(() => el.click()); await flush(); };
const setValue = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
async function submit(text) {
  await click(container.querySelector('.ai-entry-main'));
  setValue(container.querySelector('.quick-box textarea'), text);
  await click(button('정리하기'));
}

test('처음 물으면 무엇을 보내는지 알리고, 허용해야 AI를 부른다', async () => {
  analyzeWithAI.mockResolvedValueOnce(LOOK).mockResolvedValueOnce(answer('식비는 모두 4,500원 썼어요.'));
  await render();
  await submit('식비 얼마 썼어?');
  expect(container.textContent).toContain('AI가 가계부 기록을 찾아보고 답하게 할까요?');
  expect(container.textContent).toContain('Gemini');
  expect(container.textContent).toContain('계좌번호와 계좌 메모는 보내지 않아요');
  expect(analyzeWithAI).not.toHaveBeenCalled();
  await click(button('허용하고 답 듣기'));
  expect(askAccess()).toBe('allowed');
  expect(analyzeWithAI).toHaveBeenCalledTimes(2);
  expect(container.querySelector('.ask-answer').textContent).toBe('식비는 모두 4,500원 썼어요.');
  expect(container.querySelector('.ask-basis summary').textContent).toBe('찾아본 기록 1가지');
  expect(container.querySelector('.ask-basis').textContent).toContain('합계 4,500');
  expect(onCommand).not.toHaveBeenCalled();
  expect(getTransactions(db)).toHaveLength(1);
});

test('허용하지 않으면 예전처럼 조건으로 이 기기에서 찾고, 다시 켤 길을 둔다', async () => {
  analyzeWithAI.mockResolvedValueOnce({ actions: [{ type: 'tx_query', summary: '', target: T({ category: '식비' }), changes: C, setting: S }], entries: [], reply: '' });
  await render();
  await submit('식비 얼마 썼어?');
  await click(button('허용하지 않기'));
  expect(askAccess()).toBe('off');
  expect(analyzeWithAI).toHaveBeenCalledTimes(1);
  expect(analyzeWithAI.mock.calls[0][0].prompt).not.toContain('4500');
  expect(analyzeWithAI.mock.calls[0][0].prompt).not.toContain('- ask:');
  expect(container.querySelector('.cmd-answer').textContent).toContain('4,500원');
  await click(button('AI가 기록을 찾아보고 답하게 하기'));
  expect(container.textContent).toContain('답하게 할까요?');
});

test('허용했으면 바로 답하고, 이어서 물으면 앞의 말을 함께 보낸다', async () => {
  allow('gemini');
  analyzeWithAI.mockResolvedValueOnce(LOOK).mockResolvedValueOnce(answer('4,500원이에요.')).mockResolvedValueOnce(answer('스타벅스였어요.'));
  await render();
  await submit('식비 얼마 썼어?');
  expect(container.textContent).not.toContain('답하게 할까요?');
  setValue(container.querySelector('[aria-label="이어서 물어보기"]'), '그건 어디였어?');
  await click(button('묻기'));
  const prompt = analyzeWithAI.mock.calls[2][0].prompt;
  expect(prompt).toContain('그건 어디였어?');
  expect(prompt).toContain('식비 얼마 썼어?');
  expect(prompt).toContain('4,500원이에요.');
  expect([...container.querySelectorAll('.ask-answer')].map(el => el.textContent)).toEqual(['4,500원이에요.', '스타벅스였어요.']);
});

test('허용한 회사가 아닌 예비 AI를 더하면 다시 묻는다', async () => {
  allow('gemini');
  setAI({ backup: 'claude' });
  await render();
  await submit('식비 얼마 썼어?');
  expect(container.textContent).toContain('답하게 할까요?');
  expect(container.querySelector('.ask-info b').textContent).toBe('Gemini·Claude');
  expect(analyzeWithAI).not.toHaveBeenCalled();
});

test('바꾸는 부탁이면 AI 명령으로 넘기고, 거기서 다시 물어보기로 보내지 않는다', async () => {
  allow('gemini');
  analyzeWithAI
    .mockResolvedValueOnce({ next: 'command', lookups: [], answer: '' })
    .mockResolvedValueOnce({ actions: [{ type: 'ask', summary: '', target: T(), changes: C, setting: S }], entries: [], reply: '' });
  await render();
  await submit('식비 어떻게 좀 해봐?');
  expect(analyzeWithAI).toHaveBeenCalledTimes(2);
  expect(analyzeWithAI.mock.calls[1][0].prompt).not.toContain('- ask:');
  expect(container.textContent).toContain('다르게 물어봐 주세요');
});

test('명령으로 읽은 글이 질문이면 물어보기로 넘긴다', async () => {
  allow('gemini');
  analyzeWithAI
    .mockResolvedValueOnce({ actions: [{ type: 'ask', summary: '', target: T(), changes: C, setting: S }], entries: [], reply: '' })
    .mockResolvedValueOnce(answer('한 번 갔어요.'));
  await render();
  await submit('정기지출 이대로 괜찮으려나');
  expect(analyzeWithAI.mock.calls[0][0].prompt).toContain('- ask:');
  expect(container.querySelector('.ask-answer').textContent).toBe('한 번 갔어요.');
  expect(container.textContent).toContain('기록을 찾아보지 않고 답했어요');
});

test('실패하면 이유를 보이고 다시 물을 수 있다', async () => {
  allow('gemini');
  analyzeWithAI.mockRejectedValueOnce(new AIError('AI가 붐벼요', 'busy')).mockResolvedValueOnce(answer('답이에요.'));
  await render();
  await submit('식비 얼마 썼어?');
  expect(container.textContent).toContain('AI가 붐벼요');
  await click(button('다시 묻기'));
  expect(container.querySelector('.ask-answer').textContent).toBe('답이에요.');
});

test('답을 기다리다 취소하면 쓰던 글로 돌아가고 요청을 끊는다', async () => {
  allow('gemini');
  analyzeWithAI.mockImplementationOnce(() => new Promise(() => {}));
  await render();
  await submit('식비 얼마 썼어?');
  expect(container.textContent).toContain('답을 찾는 중');
  await click(button('취소'));
  expect(analyzeWithAI.mock.calls[0][0].signal.aborted).toBe(true);
  expect(container.querySelector('.quick-box textarea').value).toBe('식비 얼마 썼어?');
});

test('AI 설정에 다녀와도 나눈 말이 남는다', async () => {
  allow('gemini');
  analyzeWithAI.mockResolvedValueOnce(answer('첫 답이에요.')).mockRejectedValueOnce(new AIError('키가 맞지 않아요', 'auth'));
  await render();
  await submit('식비 얼마 썼어?');
  setValue(container.querySelector('[aria-label="이어서 물어보기"]'), '왜?');
  await click(button('묻기'));
  await click(button('AI 설정'));
  expect(visible(container.querySelector('.ask-answer'))).toBe(false);
  await click(button('취소'));
  expect(visible(container.querySelector('.ask-answer'))).toBe(true);
  expect(container.textContent).toContain('키가 맞지 않아요');
});

describe('이어 묻다가 막혔을 때 앞의 말이 남는다', () => {
  const followUpBox = () => container.querySelector('[aria-label="이어서 물어보기"]');
  const follow = async (text) => { setValue(followUpBox(), text); await click(button('묻기')); };
  const answers = () => [...container.querySelectorAll('.ask-answer')].filter(visible).map(el => el.textContent);
  const goal = () => ({ actions: [{ type: 'goal', summary: '', target: T(), changes: { ...C, amount: 500000 }, setting: { ...S, month: '2026-11' } }], entries: [], reply: '' });
  const first = async () => {
    allow('gemini');
    analyzeWithAI.mockResolvedValueOnce(answer('첫 답이에요.'));
    await render();
    await submit('식비 얼마 썼어?');
  };

  test('실패하면 물은 말이 칸에 남아 그대로 다시 묻거나 고쳐 물을 수 있다', async () => {
    await first();
    analyzeWithAI.mockRejectedValueOnce(new AIError('AI가 붐벼요', 'busy')).mockResolvedValueOnce(answer('둘째 답이에요.'));
    await follow('지난달은?');
    expect(answers()).toEqual(['첫 답이에요.']);
    expect(container.textContent).toContain('AI가 붐벼요');
    expect(followUpBox().value).toBe('지난달은?');
    expect(button('다시 묻기')).toBeTruthy();
    setValue(followUpBox(), '지난달 식비는?');
    expect(button('다시 묻기')).toBeFalsy();
    await click(button('묻기'));
    expect(analyzeWithAI.mock.calls[2][0].prompt).toContain('지난달 식비는?');
    expect(answers()).toEqual(['첫 답이에요.', '둘째 답이에요.']);
    expect(container.textContent).not.toContain('AI가 붐벼요');
    expect(followUpBox().value).toBe('');
  });

  test('취소하면 물은 말이 칸으로 돌아온다', async () => {
    await first();
    analyzeWithAI.mockImplementationOnce(() => new Promise(() => {}));
    await follow('지난달은?');
    await click(button('취소'));
    expect(answers()).toEqual(['첫 답이에요.']);
    expect(followUpBox().value).toBe('지난달은?');
  });

  test('이어 묻는 사이 예비 AI가 더해져 허용을 다시 받아도 앞의 답이 보이고 고쳐 쓸 수 있다', async () => {
    await first();
    setAI({ backup: 'claude' });
    await follow('지난달은?');
    expect(container.textContent).toContain('답하게 할까요?');
    expect(answers()).toEqual(['첫 답이에요.']);
    expect(analyzeWithAI).toHaveBeenCalledTimes(1);
    await click(button('고쳐 쓰기'));
    expect(followUpBox().value).toBe('지난달은?');
    expect(answers()).toEqual(['첫 답이에요.']);
    analyzeWithAI.mockResolvedValueOnce(answer('둘째 답이에요.'));
    await click(button('묻기'));
    await click(button('허용하고 답 듣기'));
    expect(answers()).toEqual(['첫 답이에요.', '둘째 답이에요.']);
  });

  test('앞의 말을 이어받은 부탁은 풀어 쓴 글로 넘기고, 되돌리기 쉬운 것도 확인받는다', async () => {
    await first();
    analyzeWithAI
      .mockResolvedValueOnce({ next: 'command', lookups: [], answer: '', request: '2026년 11월 목표를 50만원으로 바꾸기' })
      .mockResolvedValueOnce(goal());
    await follow('그럼 그걸로 목표 해 줘');
    expect(analyzeWithAI.mock.calls[2][0].prompt).toContain('2026년 11월 목표를 50만원으로 바꾸기');
    expect(onCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain('AI가 풀어 쓴 부탁이에요');
    expect(button('실행').disabled).toBe(false);
    expect(answers()).toEqual([]);   // 숨겨 둔다
    await click(button('고쳐 쓰기'));
    expect(answers()).toEqual(['첫 답이에요.']);
    expect(followUpBox().value).toBe('그럼 그걸로 목표 해 줘');
  });

  test('확인하면 실행한다', async () => {
    await first();
    analyzeWithAI
      .mockResolvedValueOnce({ next: 'command', lookups: [], answer: '', request: '2026년 11월 목표를 50만원으로 바꾸기' })
      .mockResolvedValueOnce(goal());
    await follow('그럼 그걸로 목표 해 줘');
    await click(button('실행'));
    expect(onCommand).toHaveBeenCalledTimes(1);
  });

  test('풀어 쓴 것이 아니라 사용자가 한 말 그대로면 예전처럼 바로 한다', async () => {
    await first();
    analyzeWithAI.mockResolvedValueOnce({ next: 'command', lookups: [], answer: '' }).mockResolvedValueOnce(goal());
    await follow('11월 목표 50만원으로 해 줘');
    expect(onCommand).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['사용자가 한 말 그대로면 바로 넣는다', '', 1],
    ['AI가 풀어 쓴 글이면 확인받는다', '오늘 스타벅스 4,500원 신한카드로 넣기', 0],
  ])('늘 넣던 지출 — %s', async (_, request, added) => {
    const onQuickAdd = vi.fn(() => null);
    db.run("INSERT INTO sub_categories (budget_category, name, sort_order) VALUES ('식비', '카페', 0)");
    [3, 10].forEach(n => addTransaction(db, { payment_method: '신한카드', date: addDays(todayStr(), -n), budget_category: '식비', sub_category: '카페', detail: '스타벅스', amount: 4500 }));
    allow('gemini');
    analyzeWithAI
      .mockResolvedValueOnce(answer('첫 답이에요.'))
      .mockResolvedValueOnce({ next: 'command', lookups: [], answer: '', request })
      .mockResolvedValueOnce({ actions: [], entries: [{ detail: '스타벅스', amount: 4500 }], reply: '' })
      .mockResolvedValueOnce({
        entries: [{ date: todayStr(), merchant: '스타벅스', detail: '스타벅스', amount: 4500, currency: 'KRW', krw_amount: 0, payment_method: '신한카드', payment_mentioned: true, payment_said: '신한카드', category: '식비 > 카페', category_alt: '', category_new: '', event_id: 0 }],
        question: '',
      });
    await render({ onQuickAdd });
    await submit('식비 얼마 썼어?');
    await follow('오늘 스타벅스 4,500원 신한카드로 넣어 줘');
    expect(analyzeWithAI).toHaveBeenCalledTimes(4);
    expect(onQuickAdd).toHaveBeenCalledTimes(added);
    if (!added) expect(container.textContent).toContain('스타벅스');
  });

  test('명령을 읽다 키가 틀려 AI 설정에 다녀와도 나눈 말로 돌아온다', async () => {
    await first();
    analyzeWithAI
      .mockResolvedValueOnce({ next: 'command', lookups: [], answer: '' })
      .mockRejectedValueOnce(new AIError('키가 맞지 않아요', 'auth'));
    await follow('목표 바꿔 줘');
    await click(button('AI 설정'));
    await click(button('취소'));
    expect(answers()).toEqual(['첫 답이에요.']);
  });

  test('처음 물은 말이 부탁이면 고쳐 쓰기는 쓰던 글로 돌아간다', async () => {
    allow('gemini');
    analyzeWithAI
      .mockResolvedValueOnce({ next: 'command', lookups: [], answer: '' })
      .mockRejectedValueOnce(new AIError('AI가 붐벼요', 'busy'));
    await render();
    await submit('식비 어떻게 좀 해봐?');
    await click(button('고쳐 쓰기'));
    expect(container.querySelector('.quick-box textarea').value).toBe('식비 어떻게 좀 해봐?');
  });
});

describe('설정의 스위치', () => {
  const renderSection = () => act(async () => { root.render(<AISection />); });
  const toggle = () => container.querySelector('.ask-setting button');

  test('켜고 끄면 물을 때의 허용과 같은 값이 바뀐다', async () => {
    await renderSection();
    expect(container.querySelector('.ask-setting').textContent).toContain('Gemini');
    await click(toggle());
    expect(askAccess()).toBe('allowed');
    await click(toggle());
    expect(askAccess()).toBe('off');
    expect(container.querySelector('.ask-setting').textContent).toContain('이 기기에서 찾아 답해요');
  });

  test('AI가 없으면 켤 수 없다', async () => {
    window.localStorage.removeItem('ai_receipt_config');
    await renderSection();
    expect(toggle()).toBeNull();
    expect(container.querySelector('.ask-setting').textContent).toContain('AI 키를 먼저 저장하면');
  });
});
