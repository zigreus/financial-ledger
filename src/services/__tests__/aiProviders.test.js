/**
 * @vitest-environment jsdom
 */
// GPT·Grok·DeepSeek·OpenRouter(OpenAI 호환), 예비 AI, Gemini 생각 폭주·내린 기본 모델·실패 기록 (I-074, B-103)
import {
  analyzeWithAI, listModels, activeAI, updateAIConfig, getAIConfig, unreadableFiles, PROVIDERS, AIError, RETRY,
} from '../aiClient';
import { getErrorLog, clearErrorLog } from '../errorLog';

const BASE = { system: 's', prompt: 'p', schema: { type: 'object', properties: { total: { type: 'number' } }, required: ['total'] }, toolName: 'record_receipt' };
const GPT = { provider: 'openai', apiKey: 'sk-1', model: 'gpt-6.1-terra' };
const GROK = { provider: 'grok', apiKey: 'xai-1', model: 'grok-4.3' };
const DEEPSEEK = { provider: 'deepseek', apiKey: 'sk-d', model: 'deepseek-flash' };
const OPENROUTER = { provider: 'openrouter', apiKey: 'sk-or-1', model: 'google/gemini-3.8-flash' };
const GEMINI = { provider: 'gemini', apiKey: 'k', model: 'gemini-flash-latest' };
const PHOTO = { base64: 'AAAA', mediaType: 'image/jpeg' };
const PDF = { base64: 'JVBE', mediaType: 'application/pdf' };

const reply = (status, body, headers = {}) => Promise.resolve({
  ok: status < 400, status, statusText: '', json: async () => body,
  headers: { get: name => headers[name.toLowerCase()] ?? null },
});
const chat = (content, finish = 'stop', extra = {}) => reply(200, { choices: [{ finish_reason: finish, message: { role: 'assistant', content, ...extra } }] });
const geminiOk = obj => reply(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] });
const sent = (fetch, i = 0) => JSON.parse(fetch.mock.calls[i][1].body);

const saved = { ...RETRY };
beforeEach(() => { RETRY.first = [1, 1]; RETRY.alternate = [1]; RETRY.server = [1]; window.localStorage.clear(); clearErrorLog(); });
afterEach(() => { Object.assign(RETRY, saved); });

describe('OpenAI 호환 요청 (GPT·Grok·DeepSeek·OpenRouter)', () => {
  test('GPT — 사진은 data URL, JSON은 json_schema(strict false), 출력 상한은 max_completion_tokens, temperature·생각 수준은 보내지 않는다', async () => {
    global.fetch = vi.fn(() => chat('{"total": 6300}'));
    const out = await analyzeWithAI({ ...BASE, ai: GPT, files: [PHOTO] });
    expect(out).toEqual({ total: 6300 });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.headers.authorization).toBe('Bearer sk-1');
    const body = sent(fetch);
    expect(body.model).toBe('gpt-6.1-terra');
    expect(body.messages[0]).toEqual({ role: 'system', content: expect.stringContaining('s\n\n결과는 record_receipt 형식') });
    expect(body.messages[1].content).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
      { type: 'text', text: 'p' },
    ]);
    expect(body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'record_receipt', schema: BASE.schema, strict: false } });
    expect(body.max_completion_tokens).toBe(16000);
    ['temperature', 'top_p', 'reasoning_effort', 'max_tokens'].forEach(k => expect(body).not.toHaveProperty(k));
  });

  test('파일이 없으면 글만 보내고, PDF는 file 칸(file_data)으로 보낸다', async () => {
    global.fetch = vi.fn(() => chat('{"total": 1}'));
    await analyzeWithAI({ ...BASE, ai: GPT });
    expect(sent(fetch).messages[1].content).toBe('p');
    await analyzeWithAI({ ...BASE, ai: GPT, files: [PDF] });
    expect(sent(fetch, 1).messages[1].content[0]).toEqual({
      type: 'file', file: { filename: 'document-1.pdf', file_data: 'data:application/pdf;base64,JVBE' },
    });
  });

  test('DeepSeek — json_object만 받아 스키마를 지시문에 넣고(json이라는 말과 함께), 출력 상한은 max_tokens', async () => {
    global.fetch = vi.fn(() => chat('{"total": 2}'));
    await analyzeWithAI({ ...BASE, ai: DEEPSEEK });
    expect(fetch.mock.calls[0][0]).toBe('https://api.deepseek.com/chat/completions');
    const body = sent(fetch);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.max_tokens).toBe(16000);
    expect(body.messages[0].content).toContain('json 객체');
    expect(body.messages[0].content).toContain(JSON.stringify(BASE.schema));
  });

  test('Grok·OpenRouter 주소', async () => {
    global.fetch = vi.fn(() => chat('{"total": 3}'));
    await analyzeWithAI({ ...BASE, ai: GROK });
    await analyzeWithAI({ ...BASE, ai: OPENROUTER });
    expect(fetch.mock.calls.map(([u]) => u)).toEqual([
      'https://api.x.ai/v1/chat/completions', 'https://openrouter.ai/api/v1/chat/completions',
    ]);
    expect(sent(fetch, 1).max_tokens).toBe(16000);
  });

  test('코드 블록·설명이 섞인 답에서도 결과를 읽고, 생각한 글(reasoning_content)은 답으로 보지 않는다', async () => {
    global.fetch = vi.fn(() => chat('결과입니다\n```json\n{"total": 9}\n```', 'stop', { reasoning_content: '{"total": 1}' }));
    expect(await analyzeWithAI({ ...BASE, ai: DEEPSEEK })).toEqual({ total: 9 });
  });

  test('모델이 모르는 칸이라고(400) 하면 그 칸만 빼고 한 번 더 보내고, 그 모델에는 다음부터 처음부터 빼고 보낸다', async () => {
    let n = 0;
    const gpt = { ...GPT, model: 'gpt-odd-1' };
    global.fetch = vi.fn(() => (n++ === 0
      ? reply(400, { error: { message: "Unsupported parameter: 'max_completion_tokens' is not supported with this model.", type: 'invalid_request_error' } })
      : chat('{"total": 5}')));
    expect(await analyzeWithAI({ ...BASE, ai: gpt })).toEqual({ total: 5 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sent(fetch, 1)).not.toHaveProperty('max_completion_tokens');
    expect(sent(fetch, 1).response_format.type).toBe('json_schema');   // JSON 형식은 그대로
    await analyzeWithAI({ ...BASE, ai: gpt });
    expect(fetch).toHaveBeenCalledTimes(3);                              // 기억해 둬서 한 번에
    expect(sent(fetch, 2)).not.toHaveProperty('max_completion_tokens');
  });

  test('DeepSeek 출력 상한 범위 오류 — 상한만 빼고 json_object는 남긴다', async () => {
    let n = 0;
    global.fetch = vi.fn(() => (n++ === 0
      ? reply(400, { error: { message: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]', type: 'invalid_request_error' } })
      : chat('{"total": 6}')));
    expect(await analyzeWithAI({ ...BASE, ai: { ...DEEPSEEK, model: 'deepseek-odd' } })).toEqual({ total: 6 });
    expect(sent(fetch, 1)).not.toHaveProperty('max_tokens');
    expect(sent(fetch, 1).response_format).toEqual({ type: 'json_object' });
  });

  test('어느 칸인지 모르는 400이면 옵션을 모두 빼고 한 번 더', async () => {
    let n = 0;
    global.fetch = vi.fn(() => (n++ === 0 ? reply(400, { error: { message: 'Bad request' } }) : chat('{"total": 2}')));
    expect(await analyzeWithAI({ ...BASE, ai: { ...GROK, model: 'grok-odd' } })).toEqual({ total: 2 });
    expect(sent(fetch, 1)).not.toHaveProperty('response_format');
    expect(sent(fetch, 1)).not.toHaveProperty('max_completion_tokens');
  });

  test('OpenRouter가 크레딧이 적어 출력 상한만큼 못 낸다고(402) 하면 상한 없이 한 번 더', async () => {
    let n = 0;
    global.fetch = vi.fn(() => (n++ === 0
      ? reply(402, { error: { code: 402, message: 'This request requires more credits, or fewer max_tokens. You requested up to 16000 tokens, but can only afford 3120.' } })
      : chat('{"total": 3}')));
    expect(await analyzeWithAI({ ...BASE, ai: { ...OPENROUTER, model: 'x/afford' } })).toEqual({ total: 3 });
    expect(sent(fetch, 1)).not.toHaveProperty('max_tokens');
    expect(sent(fetch, 1).response_format.type).toBe('json_schema');
  });

  test('빈 답(DeepSeek JSON 모드)은 한 번 더 묻는다', async () => {
    let n = 0;
    global.fetch = vi.fn(() => (n++ === 0 ? chat('') : chat('{"total": 7}')));
    expect(await analyzeWithAI({ ...BASE, ai: DEEPSEEK })).toEqual({ total: 7 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('JSON 없이 글로만 답하면 그 글을 reply로 붙인다 (말로 입력의 되묻기) — 오류 기록에는 남기지 않는다', async () => {
    global.fetch = vi.fn(() => chat('얼마였나요?'));
    const err = await analyzeWithAI({ ...BASE, ai: GPT }).catch(e => e);
    expect(err.kind).toBe('content');
    expect(err.reply).toBe('얼마였나요?');
    expect(getErrorLog()).toEqual([]);
  });

  test('거절·안전 차단·길이 끊김', async () => {
    global.fetch = vi.fn(() => chat(null, 'stop', { refusal: 'I cannot help' }));
    expect((await analyzeWithAI({ ...BASE, ai: GPT }).catch(e => e)).kind).toBe('content');
    global.fetch = vi.fn(() => chat('', 'content_filter'));
    const blocked = await analyzeWithAI({ ...BASE, ai: GPT }).catch(e => e);
    expect(blocked).toMatchObject({ kind: 'content', blocked: true });
    global.fetch = vi.fn(() => chat('{"total": 1, "items": [', 'length'));
    expect((await analyzeWithAI({ ...BASE, ai: GPT }).catch(e => e)).message).toContain('내용이 너무 많아');
  });
});

describe('OpenAI 호환 오류 해석', () => {
  test.each([
    ['키 오류(401)', 'openai', () => reply(401, { error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }), 'auth'],
    ['xAI 키 오류 — 400, error가 글', 'grok', () => reply(400, { code: 'invalid-argument', error: 'Incorrect API key provided. You can obtain an API key from https://console.x.ai.' }), 'auth'],
    ['DeepSeek 잔액 부족(402)', 'deepseek', () => reply(402, { error: { message: 'Insufficient Balance' } }), 'billing'],
    ['OpenAI 크레딧 없음(429)', 'openai', () => reply(429, { error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'credit_balance_exhausted' } }), 'billing'],
    ['xAI 크레딧·지출 한도(429)', 'grok', () => reply(429, { code: 'x', error: 'Your team has either used all available credits or reached its monthly spending limit.' }), 'billing'],
    ['DeepSeek 없는 모델(400)', 'deepseek', () => reply(400, { error: { message: 'Model Not Exist' } }), 'model'],
    ['OpenRouter 사진 못 읽는 모델(404)', 'openrouter', () => reply(404, { error: { message: 'No endpoints found that support image input' } }), 'unsupported'],
    ['OpenRouter 검열(403)', 'openrouter', () => reply(403, { error: { message: 'Input was flagged by moderation' } }), 'content'],
    ['xAI 크레딧 없는 팀(403)', 'grok', () => reply(403, { code: 'x', error: "Your newly created team doesn't have any credits yet." }), 'billing'],
    ['OpenRouter 없는 모델(400)', 'openrouter', () => reply(400, { error: { message: 'nope/nope is not a valid model ID' } }), 'model'],
    ['보낸 내용이 너무 많음(400)', 'openai', () => reply(400, { error: { message: "This model's maximum context length is 128000 tokens.", code: 'context_length_exceeded' } }), 'content'],
  ])('%s', async (_, provider, failure, kind) => {
    global.fetch = vi.fn(failure);
    const ai = { provider, apiKey: 'k', model: 'custom-model' };
    const err = await analyzeWithAI({ ...BASE, ai, files: provider === 'openrouter' ? [PHOTO] : [] }).catch(e => e);
    expect(err).toBeInstanceOf(AIError);
    expect(err.kind).toBe(kind);
  });

  test('분당 한도(429)는 결제 문구로 오인하지 않는다 — OpenAI 안내에 결제 페이지 주소가 들어 있어도', async () => {
    global.fetch = vi.fn(() => reply(429, { error: {
      message: 'Rate limit reached for requests. You can increase your rate limit by adding a payment method at https://platform.openai.com/account/billing.',
      type: 'requests',
    } }));
    const err = await analyzeWithAI({ ...BASE, ai: GPT }).catch(e => e);
    expect(err.kind).toBe('quota');
    expect(err.message).toContain('GPT 사용 속도 한도');
  });

  test('붐빔(503)은 같은 모델로 다시 하고 다른 모델로 바꾸지 않는다 (모델 이름으로 값을 가늠할 수 없다)', async () => {
    global.fetch = vi.fn(() => reply(503, { error: { message: 'Server Overloaded' } }));
    const err = await analyzeWithAI({ ...BASE, ai: DEEPSEEK }).catch(e => e);
    expect(err.kind).toBe('overloaded');
    expect(err.message).toContain('DeepSeek 서버가 지금 붐빕니다');
    expect(fetch.mock.calls.every(([u]) => u.endsWith('/chat/completions'))).toBe(true);
  });
});

describe('읽을 수 있는 파일', () => {
  test('DeepSeek은 flash 모델만 사진을 읽고 PDF는 못 읽는다, Grok은 PDF를 못 읽는다', () => {
    expect(unreadableFiles(DEEPSEEK, [PHOTO])).toBe('');
    expect(unreadableFiles({ ...DEEPSEEK, model: 'deepseek-v4-pro' }, [PHOTO])).toBe('image');
    expect(unreadableFiles(DEEPSEEK, [PDF])).toBe('pdf');
    expect(unreadableFiles(GROK, [PHOTO])).toBe('');
    expect(unreadableFiles(GROK, [PHOTO, PDF])).toBe('pdf');
    expect(unreadableFiles(GPT, [PDF])).toBe('');
    expect(unreadableFiles(GROK, [])).toBe('');
  });

  test('못 읽는 파일은 보내지 않고 이유와 방법을 알린다', async () => {
    global.fetch = vi.fn();
    const err = await analyzeWithAI({ ...BASE, ai: GROK, files: [PDF] }).catch(e => e);
    expect(err.kind).toBe('unsupported');
    expect(err.message).toContain('Grok(grok-4.3)은(는) PDF를 읽지 못합니다');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('예비 AI', () => {
  const MAIN = { ...GEMINI, backup: GPT };
  const geminiBusy = () => reply(503, { error: { code: 503, message: 'overloaded', status: 'UNAVAILABLE' } });

  test('고른 AI가 계속 붐비고 대신 쓸 모델도 없으면 예비 AI로 읽고, 무엇이 왜 대신 답했는지 알려 준다', async () => {
    global.fetch = vi.fn((url) => {
      if (url.includes('generativelanguage') && url.includes('/models?')) return reply(200, { models: [] });
      if (url.includes('generativelanguage')) return geminiBusy();
      return chat('{"total": 8}');
    });
    const infos = [];
    const out = await analyzeWithAI({ ...BASE, ai: MAIN, files: [PHOTO], onProgress: (m, info) => { if (info) infos.push(info); } });
    expect(out).toEqual({ total: 8 });
    expect(infos).toEqual([{
      modelUsed: 'gpt-6.1-terra', requestedModel: 'gemini-flash-latest', provider: 'openai', reason: 'backup',
      note: 'Gemini이(가) 붐벼서 예비 AI GPT(gpt-6.1-terra)(으)로',
    }]);
  });

  test('고른 AI가 사진을 못 읽으면 보내지 않고 바로 예비 AI로 읽는다', async () => {
    global.fetch = vi.fn(() => chat('{"total": 4}'));
    const ai = { ...DEEPSEEK, model: 'deepseek-v4-pro', backup: GPT };
    expect(await analyzeWithAI({ ...BASE, ai, files: [PHOTO] })).toEqual({ total: 4 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toContain('api.openai.com');
  });

  test('키 오류·인터넷 문제·되묻는 말은 예비 AI로 넘기지 않는다', async () => {
    global.fetch = vi.fn(() => reply(403, { error: { message: 'API key not valid' } }));
    expect((await analyzeWithAI({ ...BASE, ai: MAIN }).catch(e => e)).kind).toBe('auth');
    expect(fetch).toHaveBeenCalledTimes(1);

    global.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    expect((await analyzeWithAI({ ...BASE, ai: MAIN }).catch(e => e)).kind).toBe('network');
    expect(fetch).toHaveBeenCalledTimes(1);

    global.fetch = vi.fn(() => chat('몇 시였나요?'));
    const asked = await analyzeWithAI({ ...BASE, ai: { ...GPT, backup: { ...GEMINI } } }).catch(e => e);
    expect(asked.reply).toBe('몇 시였나요?');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('예비 AI도 안 되면 처음 오류에 예비 AI의 오류를 덧붙여 알린다', async () => {
    global.fetch = vi.fn(url => (url.includes('openai')
      ? reply(429, { error: { message: 'quota', code: 'credit_balance_exhausted' } })
      : reply(402, { error: { message: 'Insufficient Balance' } })));
    const err = await analyzeWithAI({ ...BASE, ai: { ...DEEPSEEK, backup: GPT } }).catch(e => e);
    expect(err.kind).toBe('billing');
    expect(err.message).toContain('DeepSeek 잔액이 부족합니다');
    expect(err.message).toContain('예비 AI GPT(으)로도 되지 않았습니다 — OpenAI 크레딧이 없거나');
  });

  test('activeAI — 예비 AI는 키가 있고 고른 AI와 다를 때만 붙는다', () => {
    updateAIConfig({ provider: 'gemini', backup: 'openai', keys: { gemini: 'G' } });
    expect(activeAI()).toEqual({ provider: 'gemini', apiKey: 'G', model: 'gemini-flash-latest' });
    updateAIConfig({ keys: { openai: 'O' } });
    expect(activeAI().backup).toEqual({ provider: 'openai', apiKey: 'O', model: PROVIDERS.openai.defaultModel });
    updateAIConfig({ provider: 'openai' });
    expect(activeAI().backup).toBeUndefined();
    expect(getAIConfig().pending).toMatchObject({ backup: true, provider: true, openai: true, gemini: true });
  });
});

describe('Gemini 생각 폭주 — 생각 토큰이 출력 상한을 다 써 답을 못 씀', () => {
  const runaway = () => reply(200, {
    candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '', thought: true }] } }],
    usageMetadata: { thoughtsTokenCount: 15800, candidatesTokenCount: 0 },
  });

  test('생각을 줄여(thinkingLevel low) 한 번 더 묻고, 그 사실을 보여 준다', async () => {
    let n = 0;
    global.fetch = vi.fn(() => (n++ === 0 ? runaway() : geminiOk({ total: 11 })));
    const progress = [];
    expect(await analyzeWithAI({ ...BASE, ai: GEMINI, onProgress: m => progress.push(m) })).toEqual({ total: 11 });
    expect(sent(fetch, 0).generationConfig).not.toHaveProperty('thinkingConfig');
    expect(sent(fetch, 1).generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' });
    expect(progress).toEqual(['AI가 생각하느라 답을 끝내지 못해, 생각을 줄여 다시 요청하는 중…']);
  });

  test('그 칸을 모르는 모델(400)이면 칸 없이 한 번 더, 그래도 폭주하면 "내용이 많다"가 아니라 생각 폭주라고 알린다', async () => {
    let n = 0;
    global.fetch = vi.fn(() => (n++ === 1
      ? reply(400, { error: { message: 'Invalid JSON payload received. Unknown name "thinkingLevel"', status: 'INVALID_ARGUMENT' } })
      : runaway()));
    const err = await analyzeWithAI({ ...BASE, ai: { ...GEMINI, model: 'gemini-3.8-flash' } }).catch(e => e);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sent(fetch, 2).generationConfig).not.toHaveProperty('thinkingConfig');
    expect(err.kind).toBe('parse');
    expect(err.message).toContain('생각하는 데 응답 길이를 다 써서');
  });

  test('생각이 적은데 끊긴 것은 지금처럼 내용이 많다고 알린다', async () => {
    global.fetch = vi.fn(() => reply(200, { candidates: [{ finishReason: 'MAX_TOKENS' }], usageMetadata: { thoughtsTokenCount: 300 } }));
    const err = await analyzeWithAI({ ...BASE, ai: { ...GEMINI, model: 'gemini-3.8-flash' } }).catch(e => e);
    expect(err.message).toContain('내용이 너무 많아');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('기본(추천) 모델을 회사가 내리면 그 키로 쓸 수 있는 추천 모델로', () => {
  test('GPT 기본 모델이 없으면(404) 목록의 추천 순 첫 모델로 읽고 알린다 — 직접 고른 모델은 바꾸지 않는다', async () => {
    global.fetch = vi.fn((url, init) => {
      if (url.endsWith('/models')) {
        return reply(200, { data: [{ id: 'gpt-7-astra' }, { id: 'gpt-7-luna' }, { id: 'gpt-7-terra' }, { id: 'gpt-image-2' }, { id: 'text-embedding-4' }] });
      }
      return JSON.parse(init.body).model === 'gpt-7-terra'
        ? chat('{"total": 12}')
        : reply(404, { error: { message: 'The model `gpt-6.1-terra` does not exist', code: 'model_not_found' } });
    });
    const infos = [];
    expect(await analyzeWithAI({ ...BASE, ai: GPT, onProgress: (m, i) => { if (i) infos.push(i); } })).toEqual({ total: 12 });
    expect(infos[0]).toMatchObject({ modelUsed: 'gpt-7-terra', reason: 'model', note: 'gpt-6.1-terra을(를) 더 쓸 수 없어 gpt-7-terra(으)로' });

    const err = await analyzeWithAI({ ...BASE, ai: { ...GPT, model: 'gpt-old' } }).catch(e => e);
    expect(err.kind).toBe('model');
  });
});

describe('모델 목록 (연결 확인)', () => {
  test('OpenAI — 대화 모델만, 추천(기본) → 값과 정확도가 맞는 계열 → 싼 계열 → 비싼 계열 순', async () => {
    global.fetch = vi.fn(() => reply(200, { data: [
      'gpt-6.2-astra', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-realtime-2', 'gpt-image-2', 'tts-2', 'text-embedding-4',
      'gpt-6.1-terra-2026-10-26', 'gpt-6.2-sol-pro',
    ].map(id => ({ id })) }));
    const list = await listModels('openai', 'sk');
    expect(fetch.mock.calls[0][0]).toBe('https://api.openai.com/v1/models');
    expect(list).toEqual(['gpt-6.1-terra', 'gpt-6.1-terra-2026-10-26', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-sol-pro', 'gpt-6.2-astra']);
  });

  test('OpenRouter — JSON 형식을 지키는 글 모델만, 변형은 무료판만', async () => {
    global.fetch = vi.fn(() => reply(200, { data: [
      { id: 'google/gemini-3.8-flash', supported_parameters: ['response_format'], architecture: { output_modalities: ['text'] } },
      { id: 'google/gemini-3.8-flash:batch', supported_parameters: ['response_format'] },
      { id: 'meta/llama-9:free', supported_parameters: ['structured_outputs'] },
      { id: 'some/no-json', supported_parameters: ['tools'] },
      { id: 'google/gemini-3.1-flash-image', supported_parameters: ['response_format'], architecture: { output_modalities: ['image', 'text'] } },
    ] }));
    expect(await listModels('openrouter', 'k')).toEqual(['google/gemini-3.8-flash', 'meta/llama-9:free']);
  });

  test('DeepSeek — 사진을 읽는 flash 먼저', async () => {
    global.fetch = vi.fn(() => reply(200, { data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }] }));
    expect(await listModels('deepseek', 'k')).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    expect(fetch.mock.calls[0][0]).toBe('https://api.deepseek.com/models');
  });
});

describe('실패 기록 (문제 알리기)', () => {
  test('어느 AI·모델·상태 코드였는지 남기고 키는 남기지 않는다, 취소는 남기지 않는다', async () => {
    global.fetch = vi.fn(() => reply(500, { error: { message: 'internal' } }));
    await analyzeWithAI({ ...BASE, ai: { ...GEMINI, apiKey: 'AIzaSyD-very-secret-key-value-1234567890' } }).catch(e => e);
    const [entry] = getErrorLog();
    expect(entry.kind).toBe('AI');
    expect(entry.message).toContain('AI 실패 — Gemini gemini-flash-latest (500 · server)');
    expect(JSON.stringify(getErrorLog())).not.toContain('secret');

    clearErrorLog();
    const controller = new AbortController();
    global.fetch = vi.fn(() => { controller.abort(); const e = new Error('aborted'); e.name = 'AbortError'; return Promise.reject(e); });
    await analyzeWithAI({ ...BASE, ai: GEMINI, signal: controller.signal }).catch(e => e);
    expect(getErrorLog()).toEqual([]);
  });
});

describe('리뷰 반영', () => {
  test('보낸 내용이 모델이 읽을 양보다 많으면 예비 AI로 넘기지 않고, 옵션을 빼고 다시 보내지도 않는다', async () => {
    global.fetch = vi.fn(() => reply(400, { error: { message: 'prompt is too long: 210000 tokens > 200000 maximum' } }));
    const err = await analyzeWithAI({ ...BASE, ai: { ...GPT, backup: GROK } }).catch(e => e);
    expect(err.kind).toBe('content');
    expect(err.message).toContain('한 번에 읽을 수 있는 양보다 많습니다');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('OpenRouter 연결 확인은 키부터 확인한다 — 모델 목록은 키 없이도 받아진다', async () => {
    global.fetch = vi.fn(url => (url.endsWith('/key')
      ? reply(401, { error: { message: 'User not found.', code: 401 } })
      : reply(200, { data: [{ id: 'a/b', supported_parameters: ['response_format'] }] })));
    const err = await listModels('openrouter', 'bad').catch(e => e);
    expect(err.kind).toBe('auth');
    expect(fetch.mock.calls.map(([u]) => u)).toEqual(['https://openrouter.ai/api/v1/key']);
  });

  test('OpenRouter 기본 모델이 없어져도 다른 회사 모델로 몰래 바꾸지 않는다', async () => {
    global.fetch = vi.fn(url => (url.endsWith('/models') || url.endsWith('/key')
      ? reply(200, { data: [{ id: 'z-ai/glm-9', supported_parameters: ['response_format'] }] })
      : reply(404, { error: { message: 'No endpoints found for google/gemini-3.8-flash.' } })));
    const err = await analyzeWithAI({ ...BASE, ai: OPENROUTER }).catch(e => e);
    expect(err.kind).toBe('model');
    expect(fetch.mock.calls.every(([u]) => u.endsWith('/chat/completions'))).toBe(true);
  });

  test('Gemini 생각을 줄여 다시 물었는데 빈 답이면 또 묻지 않는다 (한 분석에 요청 둘)', async () => {
    let n = 0;
    global.fetch = vi.fn(() => (n++ === 0
      ? reply(200, { candidates: [{ finishReason: 'MAX_TOKENS' }], usageMetadata: { thoughtsTokenCount: 16000 } })
      : reply(200, { candidates: [{ finishReason: 'STOP', content: { parts: [] } }] })));
    const err = await analyzeWithAI({ ...BASE, ai: { ...GEMINI, model: 'gemini-3.8-flash' } }).catch(e => e);
    expect(err.kind).toBe('parse');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('예비 AI·다른 모델이 살려도 고른 AI가 왜 안 됐는지 오류 기록에 남기고, 바뀌는 대기 시간은 한 줄로 센다', async () => {
    global.fetch = vi.fn(url => (url.includes('generativelanguage')
      ? reply(400, { error: { message: 'Bad' } })
      : chat('{"total": 1}')));
    await analyzeWithAI({ ...BASE, ai: { ...GEMINI, backup: GPT } });
    expect(getErrorLog()[0].message).toContain('AI 실패(예비 AI GPT이(가) 대신 답함) — Gemini gemini-flash-latest (400 · unknown)');

    clearErrorLog();
    for (const wait of ['41.2s', '55s']) {
      global.fetch = vi.fn(url => (url.includes('/models?')
        ? reply(200, { models: [] })
        : reply(429, { error: { message: 'x', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: wait }] } })));
      await analyzeWithAI({ ...BASE, ai: GEMINI }).catch(e => e);
    }
    const log = getErrorLog();
    expect(log).toHaveLength(1);
    expect(log[0].count).toBe(2);
    expect(log[0].message).toContain('N초쯤');
  });
});
