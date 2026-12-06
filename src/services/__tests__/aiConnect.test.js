/**
 * @vitest-environment jsdom
 */
// AI 쉽게 연결하기 (I-075) — 붙여넣은 키 다듬기·회사 짐작, OpenRouter 로그인 연결(PKCE)
import {
  cleanKey, detectProvider, challengeOf, startOpenRouterConnect, captureOpenRouterReturn, hasOpenRouterReturn,
  completeOpenRouterConnect, openRouterCallback, KEY_PAGES, CODE_TTL_MS,
} from '../aiConnect';
import { getAIConfig, updateAIConfig, PROVIDERS } from '../aiClient';

const reply = (status, body) => Promise.resolve({
  ok: status < 400, status, statusText: '', json: async () => body, headers: { get: () => null },
});

beforeEach(() => { window.localStorage.clear(); });

describe('붙여넣은 키', () => {
  test.each([
    ['  AIzaSyD0123456789abcdefghijklmnopqrstu  ', 'AIzaSyD0123456789abcdefghijklmnopqrstu'],
    ['"sk-ant-api03-abcdefghijklmnopqrstuvwxyz"', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz'],
    ['GEMINI_API_KEY=AIzaSyD0123456789abcdefghijklmnopqrstu', 'AIzaSyD0123456789abcdefghijklmnopqrstu'],
    ["OPENAI_API_KEY: 'sk-proj-abcdefghijklmnopqrstuvwxyz'", 'sk-proj-abcdefghijklmnopqrstuvwxyz'],
    ['Authorization: Bearer xai-abcdefghijklmnopqrstuvwxyz', 'xai-abcdefghijklmnopqrstuvwxyz'],
    ['sk-or-v1-abcdefghij\nklmnopqrstuvwxyz', 'sk-or-v1-abcdefghijklmnopqrstuvwxyz'],
    ['export GEMINI_API_KEY=AIzaSyD0123456789abcdefghijklmnopqrstu', 'AIzaSyD0123456789abcdefghijklmnopqrstu'],
    ['x-api-key: sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz'],
    ['API Key: AIzaSyD0123456789abcdefghijklmnopqrstu (프로젝트 1)', 'AIzaSyD0123456789abcdefghijklmnopqrstu'],
  ])('키만 꺼낸다: %j', (raw, key) => {
    expect(cleanKey(raw)).toBe(key);
  });

  test.each([
    ['AIzaSyD0123456789abcdefghijklmnopqrstu', 'gemini'],
    ['sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'claude'],
    ['sk-or-v1-0123456789abcdef0123456789abcdef', 'openrouter'],
    ['xai-abcdefghijklmnopqrstuvwxyz0123', 'grok'],
    ['sk-proj-abcdefghijklmnopqrstuvwxyz0123', 'openai'],
    ['sk-0123456789abcdef0123456789abcdef', 'deepseek'],
    ['sk-ABCdefGHIjklMNOpqrSTUvwxYZ0123456789abcdefGHIJKL', 'openai'],
    ['hello', ''],
    ['sk-short', ''],
  ])('%s → %s', (key, provider) => {
    expect(detectProvider(key)).toBe(provider);
  });

  test('모든 공급자에 키 만들기 페이지가 있다', () => {
    Object.keys(PROVIDERS).forEach(p => expect(KEY_PAGES[p]).toMatch(/^https:\/\//));
  });
});

describe('OpenRouter 로그인 연결 (PKCE)', () => {
  test('S256 challenge는 RFC 7636의 예와 같다', async () => {
    expect(await challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  test('확인용 값을 이 기기에 두고, 돌아올 주소와 challenge를 붙여 OpenRouter로 간다', async () => {
    const go = vi.fn();
    const url = await startOpenRouterConnect({ origin: 'https://ledger.example', go });
    expect(go).toHaveBeenCalledWith(url);
    const u = new URL(url);
    expect(`${u.origin}${u.pathname}`).toBe('https://openrouter.ai/auth');
    expect(u.searchParams.get('callback_url')).toBe('https://ledger.example/?ai_connect=openrouter');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    const { verifier } = JSON.parse(window.localStorage.getItem('ai_openrouter_pkce'));
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get('code_challenge')).toBe(await challengeOf(verifier));
    expect(openRouterCallback('https://a.b')).toBe('https://a.b/?ai_connect=openrouter');
  });

  /** 돌아온 주소를 흉내 낸 window */
  const returned = href => ({ location: { href }, history: { state: { s: 1 }, replaceState: vi.fn() } });
  const begin = () => startOpenRouterConnect({ origin: 'https://x', go: () => {} });

  test('이 기기에서 시작한 연결이면 돌아온 주소의 code를 받아 두고 주소에서 지운다 — 다른 값은 그대로', async () => {
    await begin();
    const win = returned('https://ledger.example/?ai_connect=openrouter&code=abc-123_X&keep=1#h');
    expect(captureOpenRouterReturn(win)).toBe(true);
    expect(win.history.replaceState).toHaveBeenCalledWith({ s: 1 }, '', '/?keep=1#h');
    expect(hasOpenRouterReturn()).toBe(true);
    expect(captureOpenRouterReturn(returned('https://ledger.example/?code=zzz'))).toBe(false);   // 남의 code(로그인 등)는 건드리지 않는다
  });

  test('OpenRouter가 code를 "?code="로 덧붙여도 받는다', async () => {
    await begin();
    expect(captureOpenRouterReturn(returned('https://x/?ai_connect=openrouter?code=abcd1234'))).toBe(true);
    expect(JSON.parse(window.localStorage.getItem('ai_openrouter_code')).code).toBe('abcd1234');
  });

  test('이 기기에서 시작하지 않은 연결(누가 보낸 주소·다른 브라우저)은 주소만 지우고 받아 두지 않는다', () => {
    const win = returned('https://x/?ai_connect=openrouter&code=abcd1234');
    expect(captureOpenRouterReturn(win)).toBe(false);
    expect(win.history.replaceState).toHaveBeenCalledWith({ s: 1 }, '', '/');
    expect(hasOpenRouterReturn()).toBe(false);
  });

  const okFetch = (keyInfo = { is_free_tier: false }, models = []) => vi.fn((url) => {
    if (url.endsWith('/auth/keys')) return reply(200, { key: 'sk-or-v1-NEWKEY', user_id: 'u' });
    if (url.endsWith('/key')) return reply(200, { data: keyInfo });
    return reply(200, { data: models });
  });

  test('로그인 뒤 code를 키로 바꿔 OpenRouter를 고른 AI로 저장한다 (모든 기기의 선택으로, 예비 AI가 OpenRouter였으면 비움)', async () => {
    updateAIConfig({ backup: 'openrouter', keys: { gemini: 'G' } });
    await begin();
    const { verifier } = JSON.parse(window.localStorage.getItem('ai_openrouter_pkce'));
    captureOpenRouterReturn(returned('https://x/?ai_connect=openrouter&code=thecode'));
    global.fetch = okFetch();
    expect(await completeOpenRouterConnect()).toEqual({ ok: true, freeTier: false, model: '' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/auth/keys');
    expect(JSON.parse(init.body)).toEqual({ code: 'thecode', code_verifier: verifier, code_challenge_method: 'S256' });
    expect(fetch.mock.calls[1][1].headers.authorization).toBe('Bearer sk-or-v1-NEWKEY');
    expect(getAIConfig()).toMatchObject({ provider: 'openrouter', backup: '', keys: { openrouter: 'sk-or-v1-NEWKEY', gemini: 'G' } });
    expect(getAIConfig().pending).toMatchObject({ provider: true, openrouter: true, backup: true });
    expect(hasOpenRouterReturn()).toBe(false);
    expect(window.localStorage.getItem('ai_openrouter_pkce')).toBeNull();
  });

  test('크레딧을 충전하지 않은 계정이면 사진을 읽고 JSON을 지키는 무료 모델로 정한다', async () => {
    await begin();
    captureOpenRouterReturn(returned('https://x/?ai_connect=openrouter&code=thecode'));
    global.fetch = okFetch({ is_free_tier: true }, [
      { id: 'google/gemini-x', architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['response_format'] },
      { id: 'meta-llama/llama-9:free', created: 5, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['structured_outputs'] },
      { id: 'google/gemma-9:free', created: 1, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['response_format'] },
      { id: 'google/text-only:free', architecture: { input_modalities: ['text'] }, supported_parameters: ['response_format'] },
      { id: 'x/no-json:free', architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools'] },
    ]);
    expect(await completeOpenRouterConnect()).toEqual({ ok: true, freeTier: true, model: 'google/gemma-9:free' });
    expect(getAIConfig().models.openrouter).toBe('google/gemma-9:free');
  });

  test('인터넷이 끊겨 못 물었으면 code를 남겨 두고 다시 할 수 있게 한다', async () => {
    await begin();
    captureOpenRouterReturn(returned('https://x/?ai_connect=openrouter&code=thecode'));
    global.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await completeOpenRouterConnect()).toEqual({ ok: false, message: '', retry: true });
    expect(hasOpenRouterReturn()).toBe(true);
    global.fetch = okFetch();
    expect((await completeOpenRouterConnect()).ok).toBe(true);
  });

  test('취소하고 돌아오면 알리고, 코드가 틀리면 저장하지 않고 다시 하라고 알린다', async () => {
    await begin();
    captureOpenRouterReturn(returned('https://x/?ai_connect=openrouter'));
    expect((await completeOpenRouterConnect()).message).toContain('마치지 않았어요');

    await begin();
    captureOpenRouterReturn(returned('https://x/?ai_connect=openrouter&code=badcode'));
    global.fetch = vi.fn(() => reply(400, { error: { message: 'Invalid code', code: 400 } }));
    const result = await completeOpenRouterConnect();
    expect(result).toEqual({ ok: false, message: 'OpenRouter 연결을 마치지 못했어요 — 설정 › AI에서 다시 연결해 주세요 (400)' });
    expect(getAIConfig().keys.openrouter).toBe('');
    expect(hasOpenRouterReturn()).toBe(false);
  });

  test('받아 둔 code가 오래됐거나 확인용 값이 사라졌으면 키를 받지 않고 시간이 지났다고 알린다', async () => {
    await begin();
    captureOpenRouterReturn(returned('https://x/?ai_connect=openrouter&code=thecode'));
    global.fetch = vi.fn();
    expect((await completeOpenRouterConnect({ now: Date.now() + CODE_TTL_MS + 1 })).message).toContain('시간이 지났어요');

    await begin();
    captureOpenRouterReturn(returned('https://x/?ai_connect=openrouter&code=thecode'));
    window.localStorage.removeItem('ai_openrouter_pkce');
    expect((await completeOpenRouterConnect()).message).toContain('시간이 지났어요');
    expect(fetch).not.toHaveBeenCalled();
  });
});
