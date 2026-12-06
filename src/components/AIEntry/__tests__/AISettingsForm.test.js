/**
 * @vitest-environment jsdom
 */
/* eslint-disable */
// AI 설정 화면 — 다른 기기에서 받아 온 키를 보여 주고, 손댄 칸만 저장한다 (I-015, B-071)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import AISettingsForm from '../AISettingsForm';
import { getAIConfig, updateAIConfig, PROVIDERS } from '../../../services/aiClient';
import { syncAISettings, setAISyncAccount } from '../../../services/aiSettingsSync';
import { ConflictError } from '../../../services/storage/provider';
// 공급자마다 키 칸이 있다 — 넣지 않은 공급자는 빈 값
const allKeys = k => ({ ...Object.fromEntries(Object.keys(PROVIDERS).map(p => [p, ''])), ...k });

global.IS_REACT_ACT_ENVIRONMENT = true;

/** OneDrive의 ai-settings.json 대신 쓰는 메모리 파일. gate()로 읽기를 잠시 붙잡을 수 있다 */
let cloud;
let rev;
let hold = null;
function setCloud(data) { cloud = data ? JSON.parse(JSON.stringify(data)) : null; rev += 1; }
function gate() {
  let release;
  hold = new Promise(r => { release = r; });
  return () => { hold = null; release(); };
}

beforeEach(() => {
  window.localStorage.clear();
  cloud = null;
  rev = 0;
  hold = null;
  // 로그인한 계정의 저장소 — AI 설정 파일만 흉내 낸다 (storage/provider.js의 readSettings·writeSettings)
  setAISyncAccount({
    accountKey: 'me',
    readSettings: async () => {
      if (hold) await hold;
      return { data: cloud ? JSON.parse(JSON.stringify(cloud)) : null, version: cloud ? `e${rev}` : null };
    },
    writeSettings: async (_name, data, version) => {
      if (version !== (cloud ? `e${rev}` : null)) throw new ConflictError();
      setCloud(data);
    },
  });
});
afterEach(() => { document.body.innerHTML = ''; setAISyncAccount(null); });

async function render(props = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(<AISettingsForm {...props} />); });
  return container;
}
const keyInput = c => c.querySelector('input[type="password"]');
const buttons = c => [...c.querySelectorAll('button')];
const button = (c, text) => buttons(c).find(b => b.textContent.includes(text));
function type(el, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

test('앱 시작 동기화가 먼저 키를 받아 와도, 그보다 먼저 열린 설정 화면에 키가 채워진다', async () => {
  setCloud({ provider: 'gemini', keys: { gemini: 'AIza-PC' }, models: {} });
  const release = gate();
  const appSync = syncAISettings();                 // App이 앱을 열 때 시작한 동기화 (아직 읽는 중)
  const c = await render({ compact: true, onSaved: () => {} });
  expect(keyInput(c).value).toBe('');
  release();
  await act(async () => { await appSync; });
  await flush();
  expect(keyInput(c).value).toBe('AIza-PC');
  expect(button(c, '저장하고 계속').disabled).toBe(false);
  expect(c.textContent).toContain('다른 기기에서 저장한 AI 설정을 불러왔습니다');
});

test('설정 화면을 열어 둔 사이 다른 기기에서 지운 키는 화면에서도 사라진다 — 옛 키를 다시 올리지 않는다', async () => {
  updateAIConfig({ keys: { gemini: 'G' } });
  await syncAISettings();
  const c = await render();
  expect(keyInput(c).value).toBe('G');

  setCloud({ ...cloud, keys: { gemini: '', claude: '' }, changedAt: { gemini: 9 } });   // 다른 기기에서 삭제
  await act(async () => { await syncAISettings(); });                                  // 앱으로 돌아올 때의 동기화
  expect(keyInput(c).value).toBe('');
  expect(cloud.keys.gemini).toBe('');
});

test('입력하던 키는 받아 온 값으로 덮어쓰지 않고, 저장하면 그 칸만 올린다', async () => {
  setCloud({ provider: 'claude', keys: { gemini: '', claude: 'C' }, models: {} });
  const c = await render();
  await flush();
  expect(keyInput(c).value).toBe('C');
  await act(async () => { button(c, 'Gemini').click(); });
  await act(async () => { type(keyInput(c), 'TYPED'); });

  setCloud({ ...cloud, keys: { gemini: 'OTHER', claude: 'C2' }, changedAt: { gemini: 9, claude: 9 } });
  await act(async () => { await syncAISettings(); });
  expect(keyInput(c).value).toBe('TYPED');                           // 고른 공급자·입력하던 키는 그대로

  await act(async () => { button(c, '저장').click(); });
  await flush();
  expect(cloud.keys).toEqual(allKeys({ gemini: 'TYPED', claude: 'C2' }));     // 손대지 않은 Claude 키는 받아 온 그대로
  expect(cloud.provider).toBe('gemini');
  expect(getAIConfig().pending).toEqual({});
});

test('키 삭제는 확인을 받고, 취소하면 아무것도 바꾸지 않는다', async () => {
  updateAIConfig({ keys: { gemini: 'G' } });
  await syncAISettings();
  const c = await render();
  await flush();

  window.confirm = vi.fn(() => false);
  await act(async () => { button(c, '키 삭제').click(); });
  expect(window.confirm).toHaveBeenCalled();
  expect(getAIConfig().keys.gemini).toBe('G');

  window.confirm = vi.fn(() => true);
  await act(async () => { button(c, '키 삭제').click(); });
  await flush();
  expect(getAIConfig().keys.gemini).toBe('');
  expect(cloud.keys.gemini).toBe('');
  expect(c.textContent).toContain('이 기기와 OneDrive에서 지웠습니다');
});

test('다른 공급자 칸에 넣던 키도 저장할 때 버리지 않는다', async () => {
  const c = await render();
  await flush();
  await act(async () => { type(keyInput(c), 'G-NEW'); });               // Gemini 칸
  await act(async () => { button(c, 'Claude').click(); });
  await act(async () => { type(keyInput(c), 'C-NEW'); });               // Claude 칸
  await act(async () => { button(c, '저장').click(); });
  await flush();
  expect(getAIConfig().keys).toEqual(allKeys({ gemini: 'G-NEW', claude: 'C-NEW' }));
  expect(getAIConfig().provider).toBe('claude');
  expect(cloud.keys).toEqual(allKeys({ gemini: 'G-NEW', claude: 'C-NEW' }));
});

test('어디에도 키가 없으면 다른 기기에서 넣는 방법을 알려 준다', async () => {
  const c = await render();
  await flush();
  expect(c.textContent).toContain('그 기기에서 가계부 앱을 한 번 연 뒤');
});

test('다른 공급자 칸을 비워 둔 채 저장해도 그 키를 지우지 않는다 — 삭제는 확인을 받는 키 삭제로만', async () => {
  updateAIConfig({ keys: { gemini: 'G', claude: 'C' } });
  await syncAISettings();
  const c = await render();
  await flush();
  await act(async () => { type(keyInput(c), ''); });                    // Gemini 칸을 비움 (새 키를 붙여 넣으려다)
  await act(async () => { button(c, 'Claude').click(); });
  await act(async () => { type(keyInput(c), 'C-NEW'); });
  await act(async () => { button(c, '저장').click(); });
  await flush();
  expect(getAIConfig().keys).toEqual(allKeys({ gemini: 'G', claude: 'C-NEW' }));
  expect(cloud.keys).toEqual(allKeys({ gemini: 'G', claude: 'C-NEW' }));
});

describe('공급자 여섯·예비 AI (I-074)', () => {
  const backupSelect = c => c.querySelector('#ai-backup');
  function choose(select, value) {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  test('GPT·Grok·DeepSeek·OpenRouter를 고를 수 있고, 공급자마다 주의할 점을 보여 준다', async () => {
    const c = await render();
    await flush();
    ['Gemini', 'Claude', 'GPT', 'Grok', 'DeepSeek', 'OpenRouter'].forEach(n => expect(button(c, n)).toBeTruthy());
    await act(async () => { button(c, 'DeepSeek').click(); });
    expect(keyInput(c).placeholder).toBe('sk-…');
    expect(c.textContent).toContain('사진은 deepseek-flash 모델만 읽고 PDF는 읽지 못합니다');
    expect(c.textContent).toContain('중국에 있는 서버');
  });

  test('예비 AI는 키를 저장해 둔 다른 공급자만 고를 수 있고, 고르면 모든 기기에 올라간다', async () => {
    updateAIConfig({ keys: { gemini: 'G', openai: 'O' } });
    await syncAISettings();
    const c = await render();
    await flush();
    const select = backupSelect(c);
    const option = v => [...select.options].find(o => o.value === v);
    expect(option('gemini')).toBeUndefined();               // 고른 AI 자신은 없다
    expect(option('openai').disabled).toBe(false);
    expect(option('grok').disabled).toBe(true);             // 키가 없다
    expect(option('grok').textContent).toContain('키를 먼저 저장하세요');

    await act(async () => { choose(select, 'openai'); });
    await act(async () => { button(c, '저장').click(); });
    await flush();
    expect(getAIConfig().backup).toBe('openai');
    expect(cloud.backup).toBe('openai');
  });

  test('예비 AI로 정한 공급자를 고른 AI로 바꾸면 예비 AI는 비운다', async () => {
    updateAIConfig({ backup: 'openai', keys: { gemini: 'G', openai: 'O' } });
    await syncAISettings();
    const c = await render();
    await flush();
    expect(backupSelect(c).value).toBe('openai');
    await act(async () => { button(c, 'GPT').click(); });
    expect(backupSelect(c).value).toBe('');
    await act(async () => { button(c, '저장').click(); });
    await flush();
    expect(getAIConfig()).toMatchObject({ provider: 'openai', backup: '' });
    expect(cloud).toMatchObject({ provider: 'openai', backup: '' });
  });

  test('처음 쓸 때의 짧은 설정(compact)에는 예비 AI를 보이지 않는다', async () => {
    const c = await render({ compact: true, onSaved: () => {} });
    await flush();
    expect(backupSelect(c)).toBeNull();
  });
});

describe('쉽게 연결하기 (I-075)', () => {
  const GEMINI_KEY = 'AIzaSyD0123456789abcdefghijklmnopqrstu';
  const geminiModels = () => Promise.resolve({
    ok: true, status: 200, statusText: '', headers: { get: () => null },
    json: async () => ({ models: [{ name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] }] }),
  });
  function paste(el, text) {
    const ev = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: { getData: () => text } });
    el.dispatchEvent(ev);
  }
  afterEach(() => { delete navigator.clipboard; });

  test('처음이면 Gemini를 권하고, 고른 회사의 키 만들기 페이지를 연다', async () => {
    const c = await render();
    await flush();
    expect(c.textContent).toContain('처음이면 Gemini를 추천합니다');
    expect(c.querySelector('.ai-key-link').getAttribute('href')).toBe('https://aistudio.google.com/app/apikey');
    await act(async () => { button(c, 'GPT').click(); });
    expect(c.querySelector('.ai-key-link').getAttribute('href')).toBe('https://platform.openai.com/api-keys');
    expect(c.querySelector('.ai-key-link').getAttribute('target')).toBe('_blank');
  });

  test('다른 회사 칸에 Gemini 키를 붙여넣어도 Gemini로 바꾸고, 연결을 확인해 바로 저장한다', async () => {
    global.fetch = vi.fn(geminiModels);
    const c = await render();
    await flush();
    await act(async () => { button(c, 'Claude').click(); });
    await act(async () => { paste(keyInput(c), `  ${GEMINI_KEY}\n`); });
    await flush();
    await flush();
    expect(fetch.mock.calls[0][0]).toContain('generativelanguage.googleapis.com');
    expect(getAIConfig()).toMatchObject({ provider: 'gemini', keys: { gemini: GEMINI_KEY } });
    expect(cloud).toMatchObject({ provider: 'gemini', keys: { gemini: GEMINI_KEY } });
    expect(c.textContent).toContain('Gemini 키로 보여 Gemini(으)로 바꿨습니다 · 연결됨 · 저장했습니다');
  });

  test('붙여넣기 버튼은 복사해 둔 키를 읽어 같은 일을 한다 — 처음 쓰는 짧은 설정은 저장하면 바로 이어 간다', async () => {
    global.fetch = vi.fn(geminiModels);
    navigator.clipboard = { readText: vi.fn(async () => GEMINI_KEY) };
    const onSaved = vi.fn();
    const c = await render({ compact: true, onSaved });
    await flush();
    await act(async () => { button(c, '붙여넣기').click(); });
    await flush();
    await flush();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(getAIConfig().keys.gemini).toBe(GEMINI_KEY);
  });

  test('키가 틀리면 저장하지 않고 이유를 보인다', async () => {
    global.fetch = vi.fn(() => Promise.resolve({
      ok: false, status: 400, statusText: '', headers: { get: () => null },
      json: async () => ({ error: { message: 'API key not valid. Please pass a valid API key.' } }),
    }));
    const c = await render();
    await flush();
    await act(async () => { paste(keyInput(c), GEMINI_KEY); });
    await flush();
    expect(getAIConfig().keys.gemini).toBe('');
    expect(c.textContent).toContain('API 키를 확인하세요');
  });

  test('붙여넣기를 막은 브라우저면 칸에 직접 붙여넣으라고 알린다', async () => {
    navigator.clipboard = { readText: vi.fn(async () => { throw new Error('denied'); }) };
    const c = await render();
    await flush();
    await act(async () => { button(c, '붙여넣기').click(); });
    expect(c.textContent).toContain('키 칸을 길게 눌러 붙여넣어 주세요');
  });

  test('OpenRouter를 고르면 로그인만으로 연결하는 버튼이 보인다', async () => {
    const c = await render();
    await flush();
    expect(button(c, 'OpenRouter로 로그인해 연결')).toBeUndefined();
    await act(async () => { button(c, 'OpenRouter').click(); });
    expect(button(c, 'OpenRouter로 로그인해 연결')).toBeTruthy();
  });
});

describe('쉽게 연결하기 — 리뷰 반영', () => {
  test('키보드 클립보드 칩처럼 paste 이벤트 없이 들어온 키도 붙여넣기처럼 회사를 고르고 확인한다', async () => {
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true, status: 200, statusText: '', headers: { get: () => null },
      json: async () => ({ data: [{ id: 'claude-sonnet-5-5' }] }),
    }));
    const c = await render();
    await flush();
    await act(async () => { type(keyInput(c), 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123'); });
    await flush();
    await flush();
    expect(getAIConfig()).toMatchObject({ provider: 'claude', keys: { claude: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123' } });
  });

  test('처음 쓰는 짧은 설정(입력 중)에서는 OpenRouter로 다녀오지 않는다 — 하던 입력을 잃지 않게', async () => {
    const c = await render({ compact: true, onSaved: () => {} });
    await flush();
    await act(async () => { button(c, 'OpenRouter').click(); });
    expect(button(c, 'OpenRouter로 로그인해 연결')).toBeUndefined();
    expect(c.textContent).toContain('설정 › AI에서 하세요');
  });
});
