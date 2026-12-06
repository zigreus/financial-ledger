/**
 * AI 분석 클라이언트 — Gemini·Claude·GPT·Grok·DeepSeek·OpenRouter API를 브라우저에서 직접 호출한다.
 *
 * 앱에 서버가 없으므로 사용자가 발급받은 API 키로 호출한다.
 * (claude.ai·Gemini 앱 구독 로그인으로 다른 웹앱이 호출하는 방법은 제공되지 않는다)
 * 키는 이 기기의 localStorage에 두고, 같은 계정의 다른 기기와는 aiSettingsSync가
 * OneDrive의 별도 설정 파일로 맞춘다. 가계부 DB(ledger.db)에는 절대 넣지 않는다.
 *
 * GPT·Grok·DeepSeek·OpenRouter는 모두 OpenAI 호환 Chat Completions 한 가지 방식으로 부른다 (I-074).
 * 고른 AI가 안 되면(붐빔·한도·오류, 사진·PDF를 못 읽음) 사용자가 정해 둔 예비 AI로 한 번 더 한다 — 정하지 않았으면 하지 않는다.
 *
 * 휴대폰에서 분석하는 동안 화면이 꺼지거나 다른 앱으로 가서 요청이 끊기면, 돌아온 뒤 같은 요청을 다시 보낸다.
 * 분석하는 동안에는 화면이 저절로 꺼지지 않게 한다 (I-023).
 */
import { waitForOnline, waitUntilVisible, watchHidden } from './pageVisibility';
import { keepScreenOn } from './wakeLock';
import { recordError } from './errorLog';

const CONFIG_KEY = 'ai_receipt_config';

/**
 * 공급자. reads: 읽을 수 있는 파일 — true/false 또는 모델 id를 받아 정하는 함수.
 * api: OpenAI 호환 공급자의 주소와 방식 — json: 'schema'(response_format json_schema) | 'object'(json_object, 스키마는 지시문에),
 *   maxTokens: 출력 상한 칸 이름. billing: 크레딧·잔액이 없을 때의 안내.
 * defaultModel은 지금 추천하는 모델이다. 회사가 그 모델을 내리면(404) 그 키로 쓸 수 있는 목록에서 추천 순으로 대신 고른다.
 */
export const PROVIDERS = {
  gemini: {
    label: 'Gemini (Google)',
    keyHelp: 'Google 계정으로 로그인한 뒤 "API 키 만들기(Create API key)"를 누르고 키를 복사하세요 — 무료',
    keyPlaceholder: 'AIza…',
    // 추천(기본) 모델. 공식 별칭이라 항상 최신 Flash를 가리켜 모델 지원 종료에 영향받지 않는다
    // (가리키는 모델이 바뀌기 2주 전 Google이 이메일로 알림)
    defaultModel: 'gemini-flash-latest',
    reads: { image: true, pdf: true },
  },
  claude: {
    label: 'Claude (Anthropic)',
    keyHelp: 'Anthropic 계정으로 로그인해 "Create Key"를 누르고 키를 복사하세요 (먼저 충전, 사용량만큼 과금)',
    keyPlaceholder: 'sk-ant-…',
    defaultModel: 'claude-sonnet-5-5', // 추천(기본) 모델
    reads: { image: true, pdf: true },
    billing: 'Anthropic 크레딧이 부족합니다 — Console(console.anthropic.com)의 Billing에서 충전하세요',
  },
  openai: {
    label: 'GPT (OpenAI)',
    keyHelp: 'OpenAI 계정으로 로그인해 "Create new secret key"를 누르고 키를 복사하세요 (먼저 충전, 사용량만큼 과금)',
    keyPlaceholder: 'sk-…',
    defaultModel: 'gpt-6.1-terra', // 사진 읽기에 맞춘 빠르고 싼 모델 (가장 싼 것은 gpt-6-luna)
    reads: { image: true, pdf: true },
    api: { base: 'https://api.openai.com/v1', json: 'schema', maxTokens: 'max_completion_tokens' },
    billing: 'OpenAI 크레딧이 없거나 지출 한도에 닿았습니다 — platform.openai.com의 Billing에서 확인하세요',
  },
  grok: {
    label: 'Grok (xAI)',
    keyHelp: 'xAI 콘솔에 로그인해 API Keys에서 "Create API Key"를 누르고 키를 복사하세요 (사용량만큼 과금)',
    keyPlaceholder: 'xai-…',
    defaultModel: 'grok-4.3',
    reads: { image: true, pdf: false },
    api: { base: 'https://api.x.ai/v1', json: 'schema', maxTokens: 'max_completion_tokens' },
    billing: 'xAI 크레딧이 없거나 지출 한도에 닿았습니다 — console.x.ai에서 확인하세요',
    note: 'PDF는 읽지 못합니다 — 카드 명세서는 화면을 캡처한 사진으로 올려 주세요',
  },
  deepseek: {
    label: 'DeepSeek',
    keyHelp: 'DeepSeek에 로그인해 "Create new API key"를 누르고 키를 복사하세요 (충전한 만큼 사용)',
    keyPlaceholder: 'sk-…',
    defaultModel: 'deepseek-flash',
    // 사진은 flash 모델만 읽는다. PDF는 파일을 따로 올려야 해서(서버 없이 쓰기 어렵다) 보내지 않는다
    reads: { image: model => /flash/i.test(model), pdf: false },
    api: { base: 'https://api.deepseek.com', json: 'object', maxTokens: 'max_tokens' },
    billing: 'DeepSeek 잔액이 부족합니다 — platform.deepseek.com에서 충전하세요',
    note: '사진은 deepseek-flash 모델만 읽고 PDF는 읽지 못합니다. 보낸 내용은 중국에 있는 서버(DeepSeek)에서 처리됩니다',
  },
  openrouter: {
    label: 'OpenRouter (여러 AI)',
    keyHelp: 'OpenRouter에 로그인해 "Create API Key"를 누르고 키를 복사하세요 — 키 하나로 여러 회사 AI를 씁니다 (모델마다 값이 다르고 무료 모델도 있음)',
    keyPlaceholder: 'sk-or-…',
    defaultModel: 'google/gemini-3.8-flash',
    reads: { image: true, pdf: true },
    api: { base: 'https://openrouter.ai/api/v1', json: 'schema', maxTokens: 'max_tokens' },
    billing: 'OpenRouter 크레딧이 부족합니다 — openrouter.ai의 Credits에서 충전하세요',
    note: '사진·PDF를 읽는지는 고른 모델에 따라 다릅니다. 보낸 내용은 OpenRouter를 거쳐 그 모델의 회사로 갑니다',
  },
};

/** 화면에 쓰는 짧은 이름 — 'Gemini', 'GPT', 'OpenRouter' */
export const providerName = p => (PROVIDERS[p] ? PROVIDERS[p].label.split(' ')[0] : String(p || 'AI'));

// ── 설정 (이 기기 + 같은 계정 기기끼리 공유) ─────────────────────────

/**
 * 기기끼리 맞추는 단위 — 고른 공급자('provider'), 예비 AI('backup'), 그리고 공급자마다 키·모델 한 묶음
 */
export const AI_FIELDS = ['provider', 'backup', ...Object.keys(PROVIDERS)];

const pickProviders = obj => Object.fromEntries(Object.keys(PROVIDERS).map(p => (
  [p, obj && typeof obj[p] === 'string' ? obj[p] : '']
)));

/** 저장된 설정 모양을 바로잡는다 — 모르는 공급자·문자열이 아닌 값은 버린다 */
export function normalizeAIConfig(saved) {
  const src = saved && typeof saved === 'object' ? saved : {};
  const pending = src.pending && typeof src.pending === 'object' ? src.pending : {};
  return {
    provider: PROVIDERS[src.provider] ? src.provider : 'gemini',
    // 예비 AI — 고른 AI가 안 될 때 한 번 더 시도할 공급자. '' = 쓰지 않음 (고른 공급자와 같으면 activeAI가 쓰지 않는다)
    backup: PROVIDERS[src.backup] ? src.backup : '',
    keys: pickProviders(src.keys),
    models: pickProviders(src.models),
    // 이 설정을 마지막으로 맞춘 Microsoft 계정(homeAccountId). '' = 아직 맞춘 적 없음(예전 버전에서 넣은 키 등)
    owner: typeof src.owner === 'string' ? src.owner : '',
    // 이 기기에서 사용자가 바꿨지만 아직 OneDrive에 올리지 못한 항목 (AI_FIELDS 중)
    pending: Object.fromEntries(AI_FIELDS.filter(f => pending[f] === true).map(f => [f, true])),
    // 이 기기에서만 키를 지울 때(로그아웃·계정 바꿈)마다 1씩 오른다 — 그 전에 시작한 동기화가 키를 되살리지 않게
    epoch: Number.isInteger(src.epoch) && src.epoch > 0 ? src.epoch : 0,
  };
}

export function getAIConfig() {
  let saved = {};
  try { saved = JSON.parse(window.localStorage.getItem(CONFIG_KEY) || '{}') || {}; } catch (e) { saved = {}; }
  return normalizeAIConfig(saved);
}

/** 그대로 저장한다 (동기화 모듈용). 사용자가 바꾼 설정은 updateAIConfig로 저장한다. */
export function storeAIConfig(config) {
  const next = normalizeAIConfig(config);
  try { window.localStorage.setItem(CONFIG_KEY, JSON.stringify(next)); } catch (e) { /* 저장 불가 환경 */ }
  return next;
}

const effectiveModel = (p, m) => m || PROVIDERS[p].defaultModel;

/**
 * 사용자가 바꾼 설정을 저장한다. patch: { provider?, backup?: 공급자 | '', keys?: { [공급자]: 키 }, models?: { [공급자]: 모델 } }
 * 실제로 달라진 항목만 '올릴 것'(pending)으로 표시한다 — 다음 동기화가 OneDrive 파일 위에 그 항목만 덮어써,
 * 다른 기기에서 넣은 다른 공급자의 키는 건드리지 않는다. 키를 ''로 바꾸면 모든 기기에서 지우는 것이다.
 * pickProvider: 사용자가 공급자를 직접 골랐으면 이 기기 값과 같아도 모든 기기의 선택으로 올린다
 * (이 기기만 따로 쓰던 공급자를 함께 쓰는 선택으로 정하는 경우).
 */
export function updateAIConfig(patch = {}, { pickProvider = false } = {}) {
  const cur = getAIConfig();
  const next = { ...cur, keys: { ...cur.keys }, models: { ...cur.models }, pending: { ...cur.pending } };
  if (PROVIDERS[patch.provider] && (patch.provider !== cur.provider || pickProvider)) {
    next.provider = patch.provider;
    next.pending.provider = true;
  }
  if (typeof patch.backup === 'string') {
    const backup = PROVIDERS[patch.backup] ? patch.backup : '';
    if (backup !== cur.backup) {
      next.backup = backup;
      next.pending.backup = true;
    }
  }
  for (const p of Object.keys(PROVIDERS)) {
    const key = patch.keys && typeof patch.keys[p] === 'string' ? patch.keys[p].trim() : cur.keys[p];
    const model = patch.models && typeof patch.models[p] === 'string' ? patch.models[p] : cur.models[p];
    if (key !== cur.keys[p] || effectiveModel(p, model) !== effectiveModel(p, cur.models[p])) {
      next.keys[p] = key;
      next.models[p] = model;
      next.pending[p] = true;
    }
  }
  return storeAIConfig(next);
}

/**
 * 이 기기에 저장된 모든 공급자의 API 키를 지운다 (로그아웃). 공급자·모델 선택은 남긴다.
 * 이 기기에서만 지우는 것이라 OneDrive에 알리지 않는다(올릴 것도 비움) — 다시 로그인하면 OneDrive 값을 받아 온다.
 */
export function clearAIKeys() {
  const config = getAIConfig();
  storeAIConfig({ ...config, keys: pickProviders({}), pending: {}, epoch: config.epoch + 1 });
}

/**
 * 지금 선택된 공급자로 바로 호출할 수 있는 상태인지 — { provider, apiKey, model, backup? } 또는 null.
 * backup: 예비 AI를 정했고 그 키가 있으면 같은 모양({ provider, apiKey, model }) — 고른 AI가 안 될 때 analyzeWithAI가 쓴다
 */
export function activeAI(config = getAIConfig()) {
  const ready = (p) => {
    const apiKey = (config.keys[p] || '').trim();
    return apiKey ? { provider: p, apiKey, model: config.models[p] || PROVIDERS[p].defaultModel } : null;
  };
  const main = ready(config.provider);
  if (!main) return null;
  const backup = config.backup && config.backup !== config.provider ? ready(config.backup) : null;
  return backup ? { ...main, backup } : main;
}

// ── 오류 ────────────────────────────────────────────────────────

export class AIError extends Error {
  /** extra: { status, perModel, blocked, retried } 같은 덧붙임 — 오류에 그대로 붙인다 */
  constructor(message, kind = 'unknown', extra = {}) {
    super(message);
    // 'auth' | 'billing' | 'quota' | 'overloaded' | 'server' | 'network' | 'parse' | 'content' | 'model' | 'unsupported' | 'unknown'
    // (billing: 크레딧 부족 등 계정 결제 문제, content: 보낸 내용 때문에 난 오류 — 너무 길어 끊김·안전 차단·거절,
    //  unsupported: 고른 AI·모델이 보낸 파일(사진·PDF)을 읽지 못함)
    this.kind = kind;
    // status: HTTP 상태, perModel: 모델마다 따로 세는 한도(Gemini — 다른 모델로 바꾸면 된다),
    // blocked: 안전 기준 등으로 멈춤(다른 회사 AI로는 될 수 있다), retried: 이미 한 번 더 해 본 해석 실패
    Object.assign(this, extra);
  }
}

/** 사용자가 취소한 요청 — 호출부는 e.name === 'AbortError'로 구분한다 */
function abortError() {
  const e = new Error('요청을 취소했습니다');
  e.name = 'AbortError';
  return e;
}

/**
 * 다시 시도하는 간격(ms). 테스트에서 바꿀 수 있게 객체로 내보낸다.
 * first: 처음 고른 모델이 붐빌 때(503·529) — 2번 더
 * alternate: 대신 쓰는 모델이 붐빌 때 — 1번 더
 * server: 서버 오류(500·502·504) — 같은 모델로 1번만 더 (입력 탓일 수 있어 모델은 바꾸지 않는다)
 */
export const RETRY = { first: [2000, 5000], alternate: [2000], server: [3000] };

// 잠깐 붐비는 것이라 다시 하거나 다른 모델로 하면 대개 되는 응답 (Gemini 503 UNAVAILABLE, Claude 529 overloaded_error)
const OVERLOADED = new Set([503, 529]);
// 서버 오류 — 일시적일 수도, 보낸 내용(큰 PDF 등) 탓일 수도 있다. 다른 모델로 바꿔도 대개 같다
const SERVER_ERROR = new Set([500, 502, 504]);
// 사용 한도(429)에 서버가 이보다 오래 기다리라고 하면 기다리지 않고 바로 알린다
const MAX_QUOTA_WAIT_SECONDS = 30;
/**
 * 화면이 가려진 동안 끊긴 요청 다시 보내기 (I-023) — 테스트가 시간을 줄일 수 있게 내보낸다.
 *  tries: 다시 보내는 횟수, onlineWaitMs: 돌아온 뒤 망에 다시 붙기를 기다리는 시간,
 *  settleMs: 돌아와 다시 보낸 요청이 곧바로 또 끊겼을 때(화면을 켠 직후 망이 아직 안 붙음) 기다렸다 보내는 시간
 * 돌아온 뒤 오류 없이 오래 걸리는 요청은 끊지 않는다 — Claude·카드 명세서는 정상이어도 수십 초~수 분 걸려,
 * 끊고 다시 보내면 두 번 과금되고 더 늦어진다. 정말 멈췄으면 사용자가 화면의 취소로 끊는다.
 */
export const RESUME = { tries: 2, onlineWaitMs: 5000, settleMs: 1500 };

const overloadedText = server => `${server} 서버가 지금 붐빕니다 (사용량 문제는 아니에요)`;
const isCompatible = provider => !!PROVIDERS[provider]?.api;

/** 오류 응답의 설명 — Gemini·Claude·OpenAI는 error.message, xAI는 error가 글 자체다 */
function errorDetail(body) {
  const e = body?.error;
  if (typeof e === 'string') return e;
  if (e && typeof e.message === 'string') return e.message;
  return typeof body?.message === 'string' ? body.message : '';
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(abortError()); }, { once: true });
  });
}

/**
 * 429 응답 해석 — daily: 하루 한도(Gemini QuotaFailure의 quotaId에 PerDay),
 * noFreeTier: 무료 등급 한도가 0인 모델(Gemini 문구의 "limit: 0" — 기다려도 채워지지 않는다),
 * spendLimit: Claude 월 지출 한도에 닿음(error_code 'enforced_spend_limit_reached' — 다음 달 1일 UTC 0시까지 막힌다.
 *   코드가 오는 자리가 확실하지 않아 본문 어디에 있든 찾는다),
 * wait: 서버가 알려 준 대기 시간(초, 없으면 null). Gemini는 본문 RetryInfo, Claude는 retry-after 헤더로 알려 준다.
 */
function quotaInfo(res, body) {
  const details = Array.isArray(body?.error?.details) ? body.error.details : [];
  const ofType = suffix => details.filter(d => String(d?.['@type'] || '').endsWith(suffix));
  const daily = ofType('QuotaFailure')
    .flatMap(d => (Array.isArray(d.violations) ? d.violations : []))
    .some(v => /per_?day/i.test(`${v?.quotaId || ''} ${v?.quotaMetric || ''}`));
  const noFreeTier = /limit:\s*0(?![\d.])/.test(String(body?.error?.message || ''));
  const raw = JSON.stringify(body ?? null);
  const spendLimit = raw.includes('enforced_spend_limit_reached');
  // OpenAI 호환 공급자가 429로 알리는 크레딧·지출 한도 — 기다려도 소용없다 (OpenAI credit_balance_exhausted·
  // *_spend_limit_exceeded·insufficient_quota, xAI "used all available credits or reached its monthly spending limit").
  // 글 속 'billing'만으로는 정하지 않는다 — OpenAI의 분당 한도 안내에도 결제 페이지 주소가 들어 있다
  const billing = /insufficient_quota|credit_balance|spend_limit|usage_limit_exceeded|available credits|spending limit/i.test(raw);
  let wait = parseFloat(String(ofType('RetryInfo')[0]?.retryDelay || ''));
  if (!Number.isFinite(wait)) {
    let header = null;
    try { header = res.headers?.get?.('retry-after') ?? null; } catch (e) { header = null; }
    wait = parseFloat(String(header ?? ''));
  }
  return { daily, noFreeTier, spendLimit, billing, wait: Number.isFinite(wait) && wait >= 0 ? wait : null };
}

// Gemini 하루 한도는 미국 태평양 시간 자정(한국 시간 오후 4~5시)에 다시 채워지고, 모델마다 따로 센다
const GEMINI_DAILY_RESET = '한국 시간 오후 4~5시쯤 다시 채워집니다';

function quotaError(provider, { daily, noFreeTier, spendLimit, billing, wait }, status) {
  const after = wait !== null && wait > 0 ? `${Math.ceil(wait)}초쯤` : '1분쯤';
  const server = providerName(provider);
  if (provider === 'claude' && spendLimit) {
    return new AIError(
      '이번 달 Claude API 사용 한도에 도달했습니다 — Console(console.anthropic.com)에서 한도를 올리거나 다음 달 1일 오전 9시(한국 시간)부터 다시 쓸 수 있습니다',
      'quota', { status }
    );
  }
  if (provider === 'claude') {
    // Anthropic의 429는 분당 요청·토큰 한도다 (크레딧 부족은 402·400으로 따로 온다 — request에서 'billing'으로 안내)
    return new AIError(`Claude 사용 속도 한도(분당)를 넘었습니다 — ${after} 뒤 다시 시도해 주세요`, 'quota', { status });
  }
  if (provider !== 'gemini') {
    if (billing) return new AIError(PROVIDERS[provider]?.billing || `${server} 크레딧이 부족합니다`, 'billing', { status });
    return new AIError(`${server} 사용 속도 한도를 넘었습니다 — ${after} 뒤 다시 시도해 주세요`, 'quota', { status });
  }
  // Gemini 한도는 모델마다 따로 센다 — 같은 등급·더 싼 다른 모델로 바꾸면 된다 (analyze가 대신 쓸 모델로 넘어간다)
  const gemini = message => new AIError(message, 'quota', { status, perModel: true });
  if (noFreeTier) return gemini('이 모델은 무료로 쓸 수 없습니다 — AI 설정에서 다른 모델(flash 등)을 고르세요');
  if (daily) {
    return gemini(`이 모델의 오늘 Gemini 사용 한도를 다 썼습니다 — ${GEMINI_DAILY_RESET}. 급하면 AI 설정에서 다른 모델을 고르세요`);
  }
  if (wait !== null) return gemini(`Gemini 분당 사용 한도를 넘었습니다 — ${after} 뒤 다시 시도해 주세요`);
  return gemini(
    `Gemini 사용 한도를 넘었습니다 — 1분쯤 뒤 다시 시도해 주세요. 계속되면 오늘 한도를 다 쓴 것일 수 있습니다(${GEMINI_DAILY_RESET})`
  );
}

/**
 * fetch + 오류 해석 + 일시적인 문제면 다시 시도. 기본값은 다시 시도하지 않는 것(모델 목록·연결 확인).
 * overloadDelays: 붐빔(503·529) 때 기다릴 간격들, serverDelays: 서버 오류(500·502·504) 때 간격들 — 횟수는 따로 센다.
 * quotaWait: 분당 한도(429)에 서버가 짧게 기다리라고 하면 한 번 기다렸다 다시 한다 (처음 고른 모델의 분석에만).
 * onRetry({ reason: 'overloaded' | 'server' | 'quota' | 'resumed', attempt, max, status, waitSeconds }) — 화면에 진행 상황을 보여 줄 때.
 *
 * 요청하는 동안 화면이 가려졌다가(꺼짐·다른 앱) 연결이 끊겼으면 오류 대신 화면이 다시 보일 때까지 기다렸다
 * 같은 요청을 다시 보낸다(RESUME.tries번까지, 'resumed'). 계속 보이던 중에 끊긴 것은 지금처럼 네트워크 오류다.
 * 다만 돌아와 다시 보낸 요청이 곧바로 또 끊기면(화면을 켠 직후 망이 아직 안 붙음 — onLine은 true인 채) 잠깐 기다렸다 한 번 더.
 */
async function request(url, init, {
  provider = 'gemini', overloadDelays = [], serverDelays = [], quotaWait = false, onRetry,
} = {}) {
  const signal = init?.signal;
  const aborted = () => !!signal?.aborted;
  const notify = info => { if (onRetry) onRetry(info); };
  let overloadTries = 0;
  let serverTries = 0;
  let quotaWaited = false;
  let resumeTries = 0;
  let resent = false; // 이번 시도가 돌아와서 다시 보낸 것인지

  /** 가려진 동안 끊긴 것(또는 돌아와 다시 보낸 것이 또 끊긴 것)이면 기다렸다 true(다시 보낸다), 아니면 false */
  const resumeAfterHidden = async (watch) => {
    const hidden = watch.wasHidden();
    if ((!hidden && !resent) || resumeTries >= RESUME.tries) return false;
    resumeTries += 1;
    notify({ reason: 'resumed', attempt: resumeTries, max: RESUME.tries });
    await waitUntilVisible(signal);
    if (!hidden) await sleep(RESUME.settleMs, signal); // 보이는 채로 또 끊겼다 — 망이 붙기를 잠깐 기다린다
    await waitForOnline(RESUME.onlineWaitMs, signal);
    resent = true;
    return true;
  };

  for (;;) {
    const watch = watchHidden();
    let res;
    try {
      res = await fetch(url, init);
    } catch (e) {
      watch.stop();
      if (e.name === 'AbortError' || aborted()) throw abortError();
      if (await resumeAfterHidden(watch)) continue;
      throw new AIError('네트워크 오류 — 인터넷 연결을 확인하세요', 'network');
    }
    let body = null;
    let bodyFailed = false;
    try {
      body = await res.json();
    } catch (e) {
      // 응답 본문을 읽는 도중 취소되면 '해석 실패'가 아니라 취소로 돌려준다
      if (e.name === 'AbortError' || aborted()) { watch.stop(); throw abortError(); }
      body = null;
      bodyFailed = true;
    }
    watch.stop();
    if (aborted()) throw abortError();
    // 본문을 받는 도중 가려져 끊겼다 — 다시 보낸다
    if (bodyFailed && res.ok && await resumeAfterHidden(watch)) continue;
    resent = false;
    if (res.ok) return body;
    const { status } = res;

    if (OVERLOADED.has(status) && overloadTries < overloadDelays.length) {
      overloadTries += 1;
      notify({ reason: 'overloaded', status, attempt: overloadTries, max: overloadDelays.length });
      await sleep(overloadDelays[overloadTries - 1], signal);
      continue;
    }
    if (SERVER_ERROR.has(status) && serverTries < serverDelays.length) {
      serverTries += 1;
      notify({ reason: 'server', status, attempt: serverTries, max: serverDelays.length });
      await sleep(serverDelays[serverTries - 1], signal);
      continue;
    }
    if (status === 429) {
      const quota = quotaInfo(res, body);
      // 하루 한도·무료 등급 0·월 지출 한도는 기다려도 소용없다 — 분당 한도이고 서버가 짧게 기다리라고 할 때만 한 번 기다린다
      const waitable = !quota.daily && !quota.noFreeTier && !quota.spendLimit
        && quota.wait !== null && quota.wait <= MAX_QUOTA_WAIT_SECONDS;
      if (quotaWait && !quotaWaited && waitable && !quota.billing) {
        quotaWaited = true;
        const waitSeconds = Math.ceil(quota.wait);
        notify({ reason: 'quota', status, attempt: 1, max: 1, waitSeconds });
        await sleep(waitSeconds * 1000, signal);
        continue;
      }
      throw quotaError(provider, quota, status);
    }
    throw statusError(provider, status, errorDetail(body) || res.statusText || '');
  }
}

// 보낸 내용(사진·글)이 모델이 한 번에 읽을 수 있는 양을 넘음 — OpenAI "maximum context length", Claude "prompt is too long",
// Gemini "input token count … exceeds". 다른 AI로 보내도 대개 같아 예비 AI로 넘기지 않는다
const INPUT_TOO_LONG = /context[_ ]length|context window|maximum context|prompt is too long|input token count|too many input tokens/i;

/** 다시 시도하지 않는 실패 응답 → AIError (429는 quotaError). detail은 옵션을 빼고 다시 보낼지 정할 때 쓴다(sendWithOptions) */
function statusError(provider, status, detail) {
  const server = providerName(provider);
  const err = (message, kind) => new AIError(message, kind, { status, detail });
  // 크레딧 부족 — Anthropic은 402(billing_error)나 400("credit balance is too low"), DeepSeek·OpenRouter는 402로 알린다.
  // xAI는 크레딧이 없는 팀을 403으로 알린다. 계정 전체의 문제라 다른 모델로 바꿔도 같다 (대신 쓰는 모델로 넘어가지 않는다)
  if (status === 402 || (status === 400 && /credit balance/i.test(detail))
    || ((status === 401 || status === 403) && /credits|spending limit/i.test(detail))) {
    return err(PROVIDERS[provider]?.billing || `${server} 요금 결제에 문제가 있습니다 — 결제 설정을 확인하세요 (${detail})`, 'billing');
  }
  // OpenRouter는 보낸 내용이 그 모델의 기준에 걸리면 403으로 알린다 — 키 문제가 아니다
  if (status === 403 && /flagged|moderation/i.test(detail)) {
    return new AIError(`AI가 안전 기준 등으로 이 내용은 처리하지 않았습니다 — 다른 사진·내용으로 시도하세요 (${detail})`, 'content', { status, detail, blocked: true });
  }
  if (status === 401 || status === 403) return err(`API 키를 확인하세요 (${detail})`, 'auth');
  if (status === 400 && /api[ _-]?key/i.test(detail)) return err(`API 키를 확인하세요 (${detail})`, 'auth');
  if (status === 413 || ((status === 400 || status === 422) && INPUT_TOO_LONG.test(detail))) {
    return err('보낸 사진·글이 이 AI가 한 번에 읽을 수 있는 양보다 많습니다 — 사진을 줄이거나 나눠서 다시 시도하세요', 'content');
  }
  const noModel = /model[^\n]{0,80}?(not exist|not found)|model_not_found|no such model|invalid model|unknown model|not a valid model/i.test(detail);
  if (status === 404 || ((status === 400 || status === 422) && noModel)) {
    // OpenRouter는 고른 모델이 사진을 못 읽으면 404("No endpoints found that support image input")로 알린다
    if (/image|vision|pdf|file input/i.test(detail) && !noModel) {
      return err(`고른 모델(${server})이 보낸 사진·파일을 읽지 못합니다 — AI 설정에서 사진을 읽는 모델을 고르세요 (${detail})`, 'unsupported');
    }
    return err(`모델을 찾을 수 없습니다 — 설정에서 모델을 다시 고르세요 (${detail})`, 'model');
  }
  if (OVERLOADED.has(status)) return err(`${overloadedText(server)} — 1~2분 뒤 다시 시도해 주세요`, 'overloaded');
  if (status === 504) {
    return err(`${server} 응답이 너무 오래 걸려 끊겼습니다 (504) — 사진·파일이 크거나 많으면 줄이거나 나눠서 다시 시도해 주세요`, 'server');
  }
  if (SERVER_ERROR.has(status)) {
    return err(`${server} 서버 오류입니다 (${status}) — 잠시 뒤 다시 시도해 주세요. 계속되면 사진·파일을 줄이거나 나눠서 보내 보세요`, 'server');
  }
  return err(`AI 요청 실패 (${status}) ${detail}`.trim(), 'unknown');
}

// ── 모델 목록 (연결 확인 겸용) ────────────────────────────────────

const claudeHeaders = (apiKey) => ({
  'content-type': 'application/json',
  'x-api-key': apiKey,
  'anthropic-version': '2023-06-01',
  // 서버 없이 브라우저에서 직접 호출하기 위한 헤더 (키는 사용자 본인 것)
  'anthropic-dangerous-direct-browser-access': 'true',
});

const geminiHeaders = (apiKey) => ({
  'content-type': 'application/json',
  'x-goog-api-key': apiKey,
});

// OpenAI 호환 공급자 (GPT·Grok·DeepSeek·OpenRouter) — 키는 Authorization 헤더로
const bearerHeaders = apiKey => ({
  'content-type': 'application/json',
  authorization: `Bearer ${apiKey}`,
});

// 대화(글 답)에 쓰지 않는 모델 — 음성·실시간·그림 만들기·임베딩·검열·코딩 전용 등
// (OpenAI의 -instruct는 옛 글 잇기 전용이라 OpenAI에서만 뺀다 — OpenRouter의 Llama·Qwen instruct는 대화 모델이다)
const NOT_CHAT = /audio|realtime|transcribe|tts|whisper|dall-e|sora|imagine|[-/]image\b|embed|moderation|search|codex|computer-use|deep-research|multi-agent|video/i;
// 날짜·번호를 붙인 고정판 (gpt-x-2026-04-01, grok-4.20-0309, deepseek-v4.1-flash-1017) — 같은 이름의 고정판 없는 모델보다 뒤로
const PINNED = /-\d{4}(-\d{2}-\d{2})?$|-\d{8}$/;

/**
 * OpenAI 호환 공급자의 추천 순서 (작을수록 앞). 기본 모델 → 공급자마다 값과 정확도의 균형이 맞는 계열 → 비싼 계열.
 * 모델 이름이 자주 바뀌어 이름의 계열 낱말로만 정한다 (값이 비싼 pro·astra 등은 뒤로).
 */
function compatibleRank(provider, id) {
  if (id === PROVIDERS[provider].defaultModel) return -10;
  const pinned = PINNED.test(id) ? 1 : 0;
  if (provider === 'openai') {
    if (/-pro\b|astra|cyber/i.test(id)) return 8 + pinned;
    if (/terra/i.test(id)) return pinned;
    if (/luna|mini|nano/i.test(id)) return 2 + pinned;
    return 4 + pinned;
  }
  if (provider === 'deepseek') return (/flash/i.test(id) ? 0 : 2) + pinned;
  if (provider === 'grok') return (/(?<!non-)reasoning/i.test(id) ? 2 : 0) + pinned;
  return pinned;
}

/**
 * 이미지 분석에 쓸 수 있는 모델 목록. 추천 순서로 정렬해 돌려준다.
 * 연결 확인에도 쓰므로 다시 시도·대기 없이 한 번만 묻는다 (한도에 걸리면 바로 알린다).
 */
export async function listModels(provider, apiKey, { signal } = {}) {
  if (provider === 'claude') {
    const body = await request('https://api.anthropic.com/v1/models?limit=100', {
      headers: claudeHeaders(apiKey), signal,
    }, { provider });
    const ids = (body?.data || []).map(m => m.id);
    // 목록은 최신순 — Sonnet을 기본으로 앞에 둔다 (정확도와 비용의 균형)
    return [...ids.filter(id => /sonnet/i.test(id)), ...ids.filter(id => !/sonnet/i.test(id))];
  }

  if (isCompatible(provider)) {
    const { api } = PROVIDERS[provider];
    // OpenRouter의 모델 목록은 키 없이도 받아진다 — 연결 확인이 잘못된 키를 '연결됨'으로 보이지 않게 키부터 확인한다
    if (provider === 'openrouter') await request(`${api.base}/key`, { headers: bearerHeaders(apiKey), signal }, { provider });
    const body = await request(`${api.base}/models`, { headers: bearerHeaders(apiKey), signal }, { provider });
    const ids = (Array.isArray(body?.data) ? body.data : [])
      .filter((m) => {
        if (!m || typeof m.id !== 'string') return false;
        if (provider !== 'openrouter') return true;
        // OpenRouter는 회사마다 수백 개 — 글로 답하고 JSON 형식을 지키는 모델만, 같은 모델의 변형(:batch 등)은 무료판만
        const out = m.architecture?.output_modalities;
        const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
        return (!Array.isArray(out) || out.includes('text'))
          && (params.includes('response_format') || params.includes('structured_outputs'))
          && (!m.id.includes(':') || m.id.endsWith(':free'));
      })
      .map(m => m.id)
      .filter(id => !NOT_CHAT.test(id) && (provider !== 'openai' || (/^(gpt|o\d|chatgpt)/i.test(id) && !/instruct/i.test(id))));
    return [...new Set(ids)].sort((a, b) => compatibleRank(provider, a) - compatibleRank(provider, b)
      || b.localeCompare(a, undefined, { numeric: true }));
  }

  const body = await request('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
    headers: geminiHeaders(apiKey), signal,
  }, { provider: 'gemini' });
  const ids = (body?.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => String(m.name).replace(/^models\//, ''))
    .filter(id => /^gemini/i.test(id) && !/embedding|tts|image|live|audio|native/i.test(id));
  // 추천 모델 → 안정판 → flash(lite 제외) → 높은 버전 순
  const rank = id => (id === PROVIDERS.gemini.defaultModel ? -10 : 0)
    + (/preview|exp/i.test(id) ? 2 : 0)
    + (/flash/i.test(id) && !/lite/i.test(id) ? 0 : 1);
  return ids.sort((a, b) => rank(a) - rank(b) || b.localeCompare(a, undefined, { numeric: true }));
}

/**
 * OpenRouter 로그인 연결(PKCE)의 마지막 단계 — 돌아올 때 받은 code와 처음에 만든 verifier로 이 앱용 키를 받는다 (I-075).
 * 서버 없이 브라우저에서 부른다(OpenRouter가 허용). 반환: 키 문자열. 코드가 틀리거나 지났으면 AIError
 */
export async function exchangeOpenRouterCode(code, verifier, { signal } = {}) {
  const body = await request('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal,
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
  }, { provider: 'openrouter' });
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  if (!key) throw new AIError('OpenRouter에서 키를 받지 못했습니다 — 다시 연결해 주세요', 'auth');
  return key;
}

/** OpenRouter 키의 정보 — 크레딧을 한 번도 충전하지 않은 무료 등급인지 (무료 모델만 쓸 수 있다). 모르면 null */
export async function openRouterKeyInfo(apiKey, { signal } = {}) {
  const body = await request('https://openrouter.ai/api/v1/key', { headers: bearerHeaders(apiKey), signal }, { provider: 'openrouter' });
  const data = body?.data;
  return data && typeof data === 'object' ? { freeTier: data.is_free_tier === true } : null;
}

// 무료 모델을 고를 때 먼저 볼 회사 — 사진 읽기·한국어가 비교적 나은 순서 (이름으로만 정한다)
const FREE_MODEL_VENDORS = ['google/', 'qwen/', 'meta-llama/', 'mistralai/'];

/**
 * OpenRouter의 무료(:free) 모델 중 사진을 읽고 JSON 형식을 지키는 것 하나 — 크레딧을 충전하지 않은 계정에 정해 준다. 없으면 ''
 * (OpenRouter 로그인 연결, I-075)
 */
export async function openRouterFreeModel(apiKey, { signal } = {}) {
  const body = await request('https://openrouter.ai/api/v1/models', { headers: bearerHeaders(apiKey), signal }, { provider: 'openrouter' });
  const usable = (Array.isArray(body?.data) ? body.data : []).filter((m) => {
    const params = Array.isArray(m?.supported_parameters) ? m.supported_parameters : [];
    const input = Array.isArray(m?.architecture?.input_modalities) ? m.architecture.input_modalities : [];
    return typeof m?.id === 'string' && m.id.endsWith(':free') && input.includes('image')
      && (params.includes('response_format') || params.includes('structured_outputs'));
  });
  const vendorRank = (id) => {
    const i = FREE_MODEL_VENDORS.findIndex(v => id.startsWith(v));
    return i < 0 ? FREE_MODEL_VENDORS.length : i;
  };
  usable.sort((a, b) => vendorRank(a.id) - vendorRank(b.id) || (Number(b.created) || 0) - (Number(a.created) || 0));
  return usable[0]?.id || '';
}

// ── 이미지 + 지시문 → JSON ───────────────────────────────────────

// Gemini 응답 스키마는 OpenAPI 형식의 대문자 타입을 쓴다
function toGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  Object.entries(schema).forEach(([k, v]) => {
    if (k === 'type') out.type = String(v).toUpperCase();
    else if (k === 'properties') {
      out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    } else if (k === 'items') out.items = toGeminiSchema(v);
    else out[k] = v;
  });
  return out;
}

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const unreadable = () => new AIError('AI 응답을 해석하지 못했습니다 — 다시 시도하세요', 'parse');

/**
 * 배열이어야 할 칸의 값을 배열로 맞춘다 — Claude 도구 입력은 배열을 JSON 문자열로 보내거나 원소 하나를 객체로 보내기도 한다.
 * 빈 문자열은 빈 배열, JSON 문자열은 풀어서, 객체 하나는 [객체]로. 맞출 수 없으면 undefined
 */
function asArray(value) {
  if (Array.isArray(value)) return value;
  let v = value;
  if (typeof v === 'string') {
    if (!v.trim()) return [];
    try { v = JSON.parse(v); } catch (e) { return undefined; }
    if (Array.isArray(v)) return v;
  }
  return isPlainObject(v) ? [v] : undefined;
}

/**
 * 결과의 핵심 배열 칸인지 — 이 칸이 망가졌으면 답 전체를 믿지 않는다 (명세서 rows가 망가져 "0건 · 모두 맞습니다"가 되지 않게).
 * 호출부(스키마)를 고치지 않고 정하는 규칙: 필수(required) 배열 칸이면서
 *   (1) 이름이 rows·entries이거나 (명세서 행·말로 입력 건), 또는
 *   (2) 스키마 최상위에 필수 숫자 칸이 없을 때 — 금액이 그 배열 안에만 있다는 뜻이다.
 * 영수증 items는 최상위에 total(숫자)이 있어 부가 칸으로 본다 — 품목을 못 읽어도 금액·날짜로 추천을 만든다.
 * (스키마에 x-로 시작하는 표시를 붙이는 방법은 Gemini가 모르는 칸을 400으로 거부해 쓰지 않는다)
 */
function isCriticalArray(key, schema) {
  const required = Array.isArray(schema?.required) ? schema.required : [];
  const props = isPlainObject(schema?.properties) ? schema.properties : {};
  if (!required.includes(key) || props[key]?.type !== 'array') return false;
  if (key === 'rows' || key === 'entries') return true;
  return !required.some(k => props[k]?.type === 'number' || props[k]?.type === 'integer');
}

/**
 * AI가 준 값이 schema 모양의 결과인지 확인한다 — 쓸 수 있으면 그 객체(배열 칸은 바로잡은 것), 아니면 null.
 * - 결과는 객체 하나다. 배열·null·숫자 등은 안 된다 (배열 속 행 하나만 꺼낸 것도 필수 키가 없어 걸러진다).
 * - 결과를 한 겹 감싼 래퍼는 푼다 — 도구 호출을 글로 흉내 낸 { name, input|parameters|arguments: {…} },
 *   그리고 키가 하나뿐인 { "record_receipt": {…} }·{ "result": {…} } (바깥에 schema 키가 없고 안쪽에 있을 때만).
 * - schema.required 키가 하나 이상 있어야 한다. 절반 이상을 요구하지 않는 것은 {"is_receipt": false}나
 *   {"question": "…"}처럼 키 몇 개만으로 정당한 답이 있어서다.
 * - 배열 칸은 asArray로 맞춘다. 그래도 안 되면 핵심 배열 칸(isCriticalArray — 명세서 rows·말로 입력 entries)이면
 *   답 전체를 믿지 않고, 나머지(영수증 items 같은 부가 칸)는 그 칸만 지운다. 비어 있는(null) 칸은 없는 것으로 보고 그대로 둔다.
 */
function usableResult(value, schema, toolName) {
  const required = Array.isArray(schema?.required) ? schema.required : [];
  const props = isPlainObject(schema?.properties) ? schema.properties : {};
  const keys = required.length ? required : Object.keys(props);
  const hits = o => keys.filter(k => Object.prototype.hasOwnProperty.call(o, k)).length;
  let out = value;
  const looksWrapped = o => (keys.length
    ? hits(o) === 0
    : o.name === toolName || Object.prototype.hasOwnProperty.call(o, toolName));
  if (isPlainObject(out) && looksWrapped(out)) {
    const own = Object.keys(out);
    const candidates = ['input', 'parameters', 'arguments'].map(k => out[k]);
    if (own.length === 1) candidates.push(out[own[0]]);
    const inner = candidates.find(v => isPlainObject(v) && (!keys.length || hits(v) > 0));
    if (inner) out = inner;
  }
  if (!isPlainObject(out)) return null;
  if (required.length && hits(out) === 0) return null;

  let fixed = out;
  const arrayKeys = Object.keys(props).filter(k => props[k]?.type === 'array' && out[k] != null && !Array.isArray(out[k]));
  for (const k of arrayKeys) {
    const arr = asArray(out[k]);
    if (!arr && isCriticalArray(k, schema)) return null;
    if (fixed === out) fixed = { ...out };
    if (arr) fixed[k] = arr;
    else delete fixed[k];
  }

  // 원소가 객체여야 하는 배열 칸 — 원소를 JSON 문자열로 보내기도 해서 풀어 넣고, 객체가 안 되는 원소는 버린다.
  // 핵심 배열이 원래 원소가 있었는데 다 버려져 비면 형식 오류로 본다 (처음부터 빈 배열은 정상 답이라 그대로 둔다)
  const objectArrayKeys = Object.keys(props)
    .filter(k => props[k]?.items?.type === 'object' && Array.isArray(fixed[k]) && fixed[k].some(x => !isPlainObject(x)));
  for (const k of objectArrayKeys) {
    const rows = fixed[k].map((x) => {
      if (isPlainObject(x)) return x;
      if (typeof x !== 'string') return null;
      try {
        const v = JSON.parse(x);
        return isPlainObject(v) ? v : null;
      } catch (e) { return null; }
    }).filter(Boolean);
    if (!rows.length && isCriticalArray(k, schema)) return null;
    if (fixed === out) fixed = { ...out };
    fixed[k] = rows;
  }
  return fixed;
}

// 글에서 JSON을 찾을 때 시도할 { · [ 위치 수 상한 (긴 글에서 너무 오래 걸리지 않게)
const MAX_JSON_STARTS = 50;

/** src[start]의 { 또는 [와 짝이 맞는 닫는 괄호 위치. 문자열 속 괄호·이스케이프는 건너뛴다. 없으면 -1 */
function closingIndex(src, start) {
  const stack = [];
  let inString = false;
  for (let j = start; j < src.length; j += 1) {
    const c = src[j];
    if (inString) {
      if (c === '\\') j += 1;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === '{' || c === '[') {
      stack.push(c === '{' ? '}' : ']');
    } else if (c === '}' || c === ']') {
      if (stack.pop() !== c) return -1;
      if (!stack.length) return j;
    }
  }
  return -1;
}

/**
 * 글로 온 답에서 schema 모양의 결과를 찾는다 → { out, sawJson }.
 * 코드 블록(```) 안쪽 → 글 전체 → 괄호 짝이 맞는 { … }·[ … ] 구간 순으로, usableResult를 통과하는 첫 후보를 쓴다
 * (대괄호 제목·뒤쪽 설명의 괄호·앞에 나온 예시 JSON에 걸리지 않게). 결과 하나만 담은 배열([{…}])이면 그 원소를 쓴다.
 * sawJson: 객체·배열 JSON은 읽었지만 모양이 맞지 않았는지 (안내 문구를 고를 때 쓴다)
 */
function findResult(text, schema, toolName) {
  const src = String(text || '');
  let sawJson = false;
  // 못 읽으면 undefined, 읽었지만 모양이 틀리면 null, 쓸 수 있으면 그 객체
  const attempt = (t) => {
    let v;
    try { v = JSON.parse(t); } catch (e) { return undefined; }
    if (v !== null && typeof v === 'object') sawJson = true;
    return usableResult(v, schema, toolName)
      || (Array.isArray(v) && v.length === 1 ? usableResult(v[0], schema, toolName) : null);
  };
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (let m = fence.exec(src); m; m = fence.exec(src)) {
    const out = attempt(m[1].trim());
    if (out) return { out, sawJson };
  }
  const whole = attempt(src.trim());
  if (whole) return { out: whole, sawJson };
  let starts = 0;
  for (let i = 0; i < src.length && starts < MAX_JSON_STARTS;) {
    if (src[i] !== '{' && src[i] !== '[') { i += 1; continue; }
    starts += 1;
    const end = closingIndex(src, i);
    const out = end > i ? attempt(src.slice(i, end + 1)) : undefined;
    if (out) return { out, sawJson };
    // 읽히는 JSON이었으면(예시 등) 그 구간을 건너뛰고, 아니면 다음 글자부터 다시 찾는다
    i = out === null ? end + 1 : i + 1;
  }
  return { out: null, sawJson };
}

/**
 * 도구 호출이 여러 번 오면(파일마다 따로 부른 경우 등) 하나로 합친다. inputs는 usableResult를 통과한 것들.
 * 배열 칸은 이어 붙이되 앞 호출에 이미 있는 원소(JSON이 같은 것)는 다시 넣지 않고(한 호출 안의 같은 원소는 그대로),
 * 참·거짓 칸(is_receipt 등)은 참을 우선하고, 나머지는 먼저 채워진 값을 쓴다.
 */
function mergeToolInputs(inputs) {
  const seen = {}; // 칸 → 앞 호출들에서 넣은 원소의 JSON
  return inputs.reduce((out, input) => {
    Object.entries(input).forEach(([k, v]) => {
      if (Array.isArray(v)) {
        if (!seen[k]) seen[k] = new Set((Array.isArray(out[k]) ? out[k] : []).map(x => JSON.stringify(x)));
        const fresh = v.filter(x => !seen[k].has(JSON.stringify(x)));
        v.forEach(x => seen[k].add(JSON.stringify(x)));
        out[k] = [...(Array.isArray(out[k]) ? out[k] : []), ...fresh];
      } else if (typeof v === 'boolean') {
        out[k] = out[k] === true || v;
      } else if (out[k] === undefined || out[k] === null || out[k] === '') {
        out[k] = v;
      }
    });
    return out;
  }, {});
}

/** 글로 온 답의 앞부분 (오류 안내에 그대로 보여 준다 — 화면은 글자로만 그린다) */
const excerpt = (text) => {
  const s = String(text).replace(/```(?:json)?/gi, ' ').replace(/\s+/g, ' ').trim();
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
};
// 글로 온 답 원문을 오류에 붙일 때의 길이 상한 (말로 입력은 이 글을 되묻는 말로 보여 준다, I-017)
const MAX_REPLY = 2000;
const replyText = (text) => {
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length > MAX_REPLY ? `${s.slice(0, MAX_REPLY)}…` : s;
};

/** 보낸 내용 때문에 난 오류 — 너무 길어 끊김·안전 기준 차단·거절. 다른 모델로 해도 대개 같다 */
const contentError = message => new AIError(message, 'content');
const TOO_LONG = '내용이 너무 많아 끝까지 읽지 못했습니다 — 나눠서 다시 시도하세요';
// Gemini가 내용 때문에 응답을 멈춘 이유 (finishReason)
const GEMINI_BLOCKED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY']);
// 출력 토큰 상한의 최소값 (Claude max_tokens·Gemini maxOutputTokens) — 생각 토큰도 이 안에서 쓰여 넉넉히 준다.
// 실제로 쓴 만큼만 과금된다. 스트리밍 없이 보내는 요청의 권장 범위다
const MIN_OUTPUT_TOKENS = 16000;
// Gemini 2.5 이전 모델(1.5·2.0)의 출력 상한 — 이보다 크게 요청하면 거부될 수 있다
const OLD_GEMINI_MAX_OUTPUT = 8192;
/** 모델 id의 Gemini 버전 (gemini-2.5-flash → 2.5). 별칭(-latest) 등 알 수 없으면 null */
function geminiVersion(model) {
  const m = String(model).match(/^gemini-(\d+(?:\.\d+)?)/i);
  return m ? parseFloat(m[1]) : null;
}
/** Gemini에 보낼 temperature — 버전이 3 미만(예: gemini-2.5-flash)일 때만 0.1, 그 밖(3 이상·별칭)은 보내지 않음(undefined) */
function geminiTemperature(model) {
  const v = geminiVersion(model);
  return v !== null && v < 3 ? 0.1 : undefined;
}
/** Gemini maxOutputTokens — 최소 MIN_OUTPUT_TOKENS, 2.5 이전 모델은 그 모델의 상한까지만 */
function geminiMaxOutput(model, maxTokens) {
  const want = Math.max(maxTokens, MIN_OUTPUT_TOKENS);
  const v = geminiVersion(model);
  return v !== null && v < 2.5 ? Math.min(want, OLD_GEMINI_MAX_OUTPUT) : want;
}

// ── 붐빌 때 대신 쓸 모델 ─────────────────────────────────────────

// 같은 모델의 다른 이름을 하나로 본다 — 별칭(-latest), 고정판(Gemini -001), 날짜판(Claude -20250929)
const modelKey = id => String(id).toLowerCase().replace(/-latest$/, '').replace(/-(\d{3}|\d{8})$/, '');
// Gemini 등급 (값이 클수록 비싸다). 모르는 등급은 null
const geminiTier = (id) => {
  if (/flash-lite/i.test(id)) return 0;
  if (/flash/i.test(id)) return 1;
  if (/pro/i.test(id)) return 2;
  return null;
};
const claudeFamily = id => (String(id).match(/opus|sonnet|haiku|fable/i)?.[0] || '').toLowerCase() || null;
// Claude 버전 숫자 — claude-sonnet-4-5(-20250929) → [4, 5], 옛 이름 claude-3-5-sonnet → [3, 5]. 숫자가 없으면 null
const claudeVersion = (id) => {
  const nums = modelKey(id).match(/\d+/g);
  return nums ? nums.map(Number) : null;
};
const isNewerVersion = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
};

/**
 * 고른 모델(ai.model)이 계속 붐빌 때 대신 쓸 모델을 list(listModels 결과, 추천 순)에서 최대 max개 고른다.
 * - 미리보기·실험판·별칭은 빼고(대개 더 붐비거나 다른 모델과 같다), 같은 모델의 다른 이름은 한 번만 넣는다.
 * - 고른 모델보다 비싼 모델로는 바꾸지 않는다.
 *   Gemini는 같은 등급 → 더 싼 등급 순(flash면 flash·flash-lite, pro는 빼고).
 *   Claude는 같은 계열(Sonnet이면 Sonnet)이면서 고른 것보다 새 버전만 — 지금 Claude는 새 버전이 같거나 더 싸고
 *   (예: Haiku 4.5보다 5.5가, Sonnet 4.5보다 5.5가 싸다) 옛 버전은 값이 더 비싸다. 최신을 골랐으면 대신 쓸 모델이 없다.
 * - 고른 모델이 별칭(gemini-flash-latest 등)이면 같은 등급의 가장 새 안정판은 그 별칭이 가리키는 모델일 가능성이 커서
 *   맨 뒤로 보낸다(다른 후보가 모자랄 때만 시도). 별칭이 미리보기를 가리킬 때도 있어 아예 빼지는 않는다.
 */
export function pickAlternateModels(ai, list, max = 3) {
  const ownKey = modelKey(ai.model);
  const indexOf = new Map(); // 같은 모델 → unique 안의 위치
  const unique = [];
  (list || []).forEach((id) => {
    if (/preview|exp|-latest$/i.test(id)) return;
    const key = modelKey(id);
    if (key === ownKey) return;
    if (indexOf.has(key)) {
      // 같은 모델이면 짧은 이름(고정판 번호·날짜가 없는 쪽)으로 부른다 — 화면 안내에도 그 이름이 나온다
      const i = indexOf.get(key);
      if (id.length < unique[i].length) unique[i] = id;
      return;
    }
    indexOf.set(key, unique.length);
    unique.push(id);
  });

  if (ai.provider === 'claude') {
    const family = claudeFamily(ai.model);
    const version = claudeVersion(ai.model);
    if (!family || !version) return [];
    return unique
      .filter(id => claudeFamily(id) === family && claudeVersion(id) && isNewerVersion(claudeVersion(id), version))
      .slice(0, max);
  }
  // OpenAI 호환 공급자는 모델 이름으로 값을 가늠하기 어렵다 — 사용자 모르게 다른 모델로 바꾸지 않고 예비 AI에 맡긴다
  if (ai.provider !== 'gemini') return [];

  const tier = geminiTier(ai.model) ?? 1;
  const order = id => tier - geminiTier(id); // 0 = 같은 등급, 클수록 더 싼 등급
  const allowed = unique
    .filter(id => geminiTier(id) !== null && geminiTier(id) <= tier)
    .sort((a, b) => order(a) - order(b)); // 같은 등급 안에서는 list 순서(새 버전 먼저)를 지킨다
  if (/-latest$/i.test(ai.model)) {
    const same = allowed.findIndex(id => geminiTier(id) === tier);
    if (same >= 0) allowed.push(...allowed.splice(same, 1));
  }
  return allowed.slice(0, max);
}

/** 이 키로 실제 쓸 수 있는 목록에서 대신 쓸 모델을 고른다. 목록을 못 받으면 없음(취소만 그대로 알린다) */
async function alternateModels(ai, signal) {
  let list = [];
  try { list = await listModels(ai.provider, ai.apiKey, { signal }); } catch (e) {
    if (e.name === 'AbortError' || signal?.aborted) throw abortError();
    return [];
  }
  return pickAlternateModels(ai, list);
}

/**
 * 기본(추천) 모델을 회사가 내렸을 때(404) 대신 쓸 모델 — 그 키로 쓸 수 있는 목록의 추천 순 첫 모델, 없으면 ''.
 * 사용자가 직접 고른 모델은 바꾸지 않는다 (설정에서 다시 고르라고 알린다). 목록을 못 받으면 ''(취소만 그대로 알린다)
 */
async function replacementModel(ai, signal) {
  // OpenRouter는 여러 회사의 수백 모델이라 이름으로 값·사진 읽기를 가늠할 수 없다 — 대신 고르지 않고 설정에서 고르게 한다
  if (ai.model !== PROVIDERS[ai.provider].defaultModel || ai.provider === 'openrouter') return '';
  let list = [];
  try { list = await listModels(ai.provider, ai.apiKey, { signal }); } catch (e) {
    if (e.name === 'AbortError' || signal?.aborted) throw abortError();
    return '';
  }
  return list.find(id => modelKey(id) !== modelKey(ai.model) && !/preview|exp/i.test(id)) || '';
}

// ── 읽을 수 있는 파일 ────────────────────────────────────────────

const fileKind = f => (f?.mediaType === 'application/pdf' ? 'pdf' : 'image');

/** 이 공급자·모델(ai: { provider, model })이 읽지 못하는 파일 종류 — 'image' | 'pdf', 다 읽으면 '' */
export function unreadableFiles(ai, files = []) {
  const reads = PROVIDERS[ai?.provider]?.reads || {};
  for (const kind of ['image', 'pdf']) {
    if (!files.some(f => fileKind(f) === kind)) continue;
    const ok = typeof reads[kind] === 'function' ? reads[kind](ai.model) : reads[kind] !== false;
    if (!ok) return kind;
  }
  return '';
}

function unsupportedError(ai, kind) {
  const what = kind === 'pdf' ? 'PDF를' : '사진을';
  const hint = kind === 'pdf'
    ? '명세서 화면을 캡처한 사진으로 올리거나, AI 설정에서 PDF를 읽는 AI(Gemini·Claude·GPT)를 고르거나 예비 AI로 정해 두세요'
    : 'AI 설정에서 사진을 읽는 AI·모델을 고르거나 예비 AI로 정해 두세요';
  return new AIError(`${providerName(ai.provider)}(${ai.model})은(는) ${what} 읽지 못합니다 — ${hint}`, 'unsupported');
}

// ── 분석 ─────────────────────────────────────────────────────────

/**
 * 고른 모델 대신 다른 모델·예비 AI가 답했을 때 화면에 보일 한 줄 — onProgress의 두 번째 인자(info)를 넘긴다.
 * verb: '읽었습니다'·'정리했습니다'·'요약했습니다'. 대신 답한 것이 아니면 ''
 */
export function fallbackNote(info, verb) {
  return info?.note ? `${info.note} ${verb}` : '';
}

/**
 * 파일(이미지·PDF, 0개 이상)과 지시문을 보내 schema 모양의 객체를 받는다.
 * files: [{ base64, mediaType }] — 비어 있으면 글만 보낸다 (말로 입력).
 * description은 Claude 도구 설명, maxTokens는 응답 길이 상한 (명세서처럼 행이 많으면 크게).
 *
 * 고른 모델이 붐비면(503·529) 잠깐 기다렸다 다시 하고, 그래도 안 되면 다른 모델로 바꿔 시도한다.
 * Gemini는 한도(429)도 모델마다 따로 세어, 한도에 걸리면 같은 등급·더 싼 다른 모델로 바꾼다.
 * 대신 쓰는 모델이 내용 때문에(너무 김·차단·거절) 또는 인터넷 문제로 실패하면 더 바꾸지 않고 그 오류를 알린다.
 * 서버 오류(500·502·504)는 같은 모델로 한 번만 더 하고 모델은 바꾸지 않는다. 빈 답·알아볼 수 없는 답은 한 번만 더 묻는다.
 * 기본(추천) 모델을 회사가 내렸으면(404) 그 키로 쓸 수 있는 추천 모델로 한다.
 * 그래도 안 되면(또는 고른 AI가 사진·PDF를 못 읽으면) ai.backup(예비 AI)이 있을 때 그 AI로 한 번 더 한다.
 * onProgress(문구, 정보) — "다시 시도하는 중" 같은 진행 상황을 화면에 보여 줄 때 쓴다.
 *   다른 모델·예비 AI가 대신 답했으면 마지막에 정보 { modelUsed, requestedModel, reason, note, provider? }와 함께 한 번 더 불린다
 *   (화면은 fallbackNote(info, '읽었습니다')로 "붐벼서 ○○로 읽었습니다"를 보여 준다. 문구만 쓰는 호출부는 무시해도 된다).
 * 실패하면 이 기기의 오류 기록(문제 알리기)에 어느 AI·모델·상태였는지 남긴다.
 */
export async function analyzeWithAI(opts) {
  // 분석하는 동안에는 화면이 저절로 꺼지지 않게 한다 (I-023) — 끝나거나 실패·취소하면 놓는다
  const release = keepScreenOn();
  try {
    return await analyze(opts);
  } catch (e) {
    noteFailure(e, opts?.ai);
    throw e;
  } finally {
    release();
  }
}

/**
 * 실패한 AI 요청을 이 기기의 오류 기록에 남긴다 — 'Gemini가 자주 실패한다'의 원인(붐빔·한도·생각 폭주 등)을 문제 알리기로 알 수 있게.
 * 어느 AI·모델·상태 코드였는지만 더하고 가계부 내용은 넣지 않는다. 취소와 AI가 되묻는 말(말로 입력의 되묻기)은 남기지 않는다.
 */
function noteFailure(e, ai, rescuedBy = '') {
  if (!e || e.name === 'AbortError' || e.reply) return;
  const where = ai?.provider ? `${providerName(ai.provider)} ${ai.model || ''}`.trim() : 'AI';
  const how = [e.status ? `${e.status}` : '', e.kind || ''].filter(Boolean).join(' · ');
  // 대기 시간처럼 매번 달라지는 숫자는 지워 같은 실패를 한 줄(횟수)로 센다 — 20줄짜리 기록을 같은 실패가 채우지 않게
  const message = String(e.message || e).replace(/\d+(\.\d+)?초/g, 'N초');
  const head = rescuedBy ? `AI 실패(${rescuedBy}이(가) 대신 답함)` : 'AI 실패';
  recordError(`${head} — ${where}${how ? ` (${how})` : ''}: ${message}`, { kind: 'AI' });
}

/** 다시 시도할 때 화면에 보일 문구 (request의 onRetry) */
const retryNotice = (say, model) => ({ reason, attempt, max, status, waitSeconds }) => {
  if (reason === 'resumed') {
    say(`화면이 꺼지거나 다른 앱에 간 사이 끊긴 요청을 다시 보내는 중… (${attempt}/${max})`);
    // (돌아와 다시 보낸 요청이 또 끊긴 경우도 같은 문구 — 사용자에게는 같은 일이다)
  } else if (reason === 'quota') {
    const wait = waitSeconds != null && waitSeconds > 0 ? `${waitSeconds}초` : '잠깐';
    say(`분당 사용 한도에 걸려 ${wait} 기다렸다 다시 보냅니다…`);
  } else if (reason === 'server') {
    say(`서버 오류(${status})가 나서 한 번 더 보내는 중…`);
  } else if (reason === 'thinking') {
    say('AI가 생각하느라 답을 끝내지 못해, 생각을 줄여 다시 요청하는 중…');
  } else {
    say(`서버가 붐벼서 다시 시도하는 중… (${attempt}/${max}${model ? ` · ${model}` : ''})`);
  }
};

const sayer = onProgress => (msg, info) => { if (onProgress) onProgress(msg, info); };

/**
 * 예비 AI로 넘어갈 실패 — 고른 AI 쪽 문제(붐빔·한도·서버·결제·해석·모델·못 읽는 파일)와 안전 기준 차단.
 * 키 오류·인터넷 문제·보낸 내용이 너무 긺·AI가 되묻는 말은 다른 AI로 해도 같거나 사용자가 고칠 일이라 그대로 알린다.
 */
const BACKUP_KINDS = new Set(['overloaded', 'quota', 'server', 'billing', 'parse', 'model', 'unsupported', 'unknown']);
const backupWorthy = e => e instanceof AIError && !e.reply && (BACKUP_KINDS.has(e.kind) || (e.kind === 'content' && e.blocked));

async function analyze(opts) {
  const { ai, signal, files = [] } = opts;
  const backup = ai.backup && ai.backup.provider !== ai.provider ? ai.backup : null;
  const missing = unreadableFiles(ai, files);
  if (missing) {
    // 고른 AI가 읽지 못하는 파일은 보내지 않는다 (보내도 오류이고 과금될 수 있다)
    const err = unsupportedError(ai, missing);
    if (backup && !unreadableFiles(backup, files)) return tryBackup(opts, backup, err);
    throw err;
  }
  try {
    return await analyzeWith(opts);
  } catch (e) {
    if (!backup || signal?.aborted || !backupWorthy(e) || unreadableFiles(backup, files)) throw e;
    return tryBackup(opts, backup, e);
  }
}

const BACKUP_REASON = {
  overloaded: '붐벼서', quota: '사용 한도에 걸려', billing: '크레딧·결제 문제로', unsupported: '이 파일을 읽지 못해',
};

/** 예비 AI로 한 번 더 — 사용자가 고르지 않은 시도라 짧게만 다시 한다. 안 되면 처음 오류에 예비 AI의 오류를 덧붙여 알린다 */
async function tryBackup(opts, backup, first) {
  const { ai, signal } = opts;
  const say = sayer(opts.onProgress);
  const name = providerName(backup.provider);
  const note = `${providerName(ai.provider)}이(가) ${BACKUP_REASON[first.kind] || '오류가 나서'} 예비 AI ${name}(${backup.model})(으)로`;
  say(`${note} 시도하는 중…`);
  try {
    const out = await callModel({ ...opts, ai: backup }, backup.model, {
      overloadDelays: RETRY.alternate, serverDelays: RETRY.server, onRetry: retryNotice(say, backup.model),
    });
    say(`${note} 답을 받았습니다`, {
      modelUsed: backup.model, requestedModel: ai.model, provider: backup.provider, reason: 'backup', note,
    });
    // 예비 AI가 살려도 고른 AI가 왜 안 됐는지는 남긴다 (보내지도 않은 '못 읽는 파일'은 빼고)
    if (first.status) noteFailure(first, ai, `예비 AI ${name}`);
    return out;
  } catch (e2) {
    if (signal?.aborted) throw abortError();
    // 취소·예상 못 한 오류, 예비 AI가 되묻는 말(말로 입력이 보여 준다)은 그대로
    if (!(e2 instanceof AIError) || e2.reply) throw e2;
    noteFailure(e2, backup);
    throw new AIError(`${first.message} (예비 AI ${name}(으)로도 되지 않았습니다 — ${e2.message})`, first.kind, {
      status: first.status, blocked: first.blocked,
    });
  }
}

/** 공급자 하나로 — 처음 고른 모델, 빈 답이면 한 번 더, 내린 기본 모델이면 추천 모델로, 붐빔·모델별 한도면 다른 모델로 */
async function analyzeWith(opts) {
  const { ai, signal } = opts;
  const say = sayer(opts.onProgress);

  let first;
  try {
    return await callModel(opts, ai.model, {
      overloadDelays: RETRY.first, serverDelays: RETRY.server, quotaWait: true, onRetry: retryNotice(say, ''),
    });
  } catch (e) {
    first = e;
  }

  // 답이 비었거나 알아볼 수 없으면(Gemini·DeepSeek이 가끔 빈 답을 준다) 같은 모델로 한 번만 더 묻는다
  if (first instanceof AIError && first.kind === 'parse' && !first.retried && !signal?.aborted) {
    say('AI 답을 읽지 못해 한 번 더 요청하는 중…');
    try {
      return await callModel(opts, ai.model, { overloadDelays: RETRY.alternate, onRetry: retryNotice(say, '') });
    } catch (e) {
      first = e;
    }
  }

  // 기본(추천) 모델을 회사가 내렸으면 그 키로 쓸 수 있는 추천 모델로 (모델 이름이 자주 바뀌는 회사가 많다)
  if (first instanceof AIError && first.kind === 'model' && !signal?.aborted) {
    const model = await replacementModel(ai, signal);
    if (!model) throw first;
    const note = `${ai.model}을(를) 더 쓸 수 없어 ${model}(으)로`;
    say(`${note} 시도하는 중…`);
    const out = await callModel(opts, model, {
      overloadDelays: RETRY.first, serverDelays: RETRY.server, quotaWait: true, onRetry: retryNotice(say, model),
    });
    say(`${note} 답을 받았습니다`, { modelUsed: model, requestedModel: ai.model, reason: 'model', note });
    noteFailure(first, ai, model);
    return out;
  }

  // OpenAI 호환 공급자는 대신 쓸 모델을 고르지 않는다(pickAlternateModels) — 목록도 받지 않고 바로 알린다(예비 AI가 있으면 그쪽으로)
  const switchable = first instanceof AIError && !isCompatible(ai.provider)
    && (first.kind === 'overloaded' || (first.kind === 'quota' && first.perModel));
  if (!switchable || signal?.aborted) throw first;
  return tryAlternates(opts, first);
}

/** 고른 모델이 계속 붐비거나 그 모델의 한도를 다 썼을 때 — 그 키로 쓸 수 있는 다른 모델(같은 등급·더 싼 것)로 */
async function tryAlternates(opts, first) {
  const { ai, signal } = opts;
  const say = sayer(opts.onProgress);
  const limited = first.kind === 'quota';
  const because = limited ? `${ai.model}의 사용 한도에 걸려` : `${ai.model}이(가) 붐벼서`;

  say('다른 모델을 찾는 중…');
  const alternates = await alternateModels(ai, signal);
  const stillBusy = [];
  const failed = [];
  let unreadable = null; // 대신 쓴 모델이 답은 했지만 읽지 못한 마지막 오류
  for (const model of alternates) {
    say(`${because} ${model}(으)로 시도하는 중…`);
    try {
      // 대신 쓰는 모델은 사용자가 고르지 않았으므로 한도(429) 대기·서버 오류 재시도 없이 짧게만 시도한다
      const out = await callModel(opts, model, { overloadDelays: RETRY.alternate, onRetry: retryNotice(say, model) });
      const note = `${because} ${model}(으)로`;
      say(`${note} 답을 받았습니다`, {
        modelUsed: model, requestedModel: ai.model, reason: limited ? 'quota' : 'overloaded', note,
      });
      noteFailure(first, ai, model);
      return out;
    } catch (e2) {
      if (signal?.aborted) throw abortError();
      if (!(e2 instanceof AIError)) throw e2; // 취소(AbortError)·예상 못 한 오류는 그대로
      // 보낸 내용 때문에 난 오류(너무 김·차단·거절)·인터넷 오류·크레딧 부족은 다른 모델로 해도 같다 — 바로 알린다
      // (Claude는 시도할 때마다 과금된다)
      if (e2.kind === 'content' || e2.kind === 'network' || e2.kind === 'billing') throw e2;
      // 그 밖의 한도·권한·형식 오류 등은 사용자 키나 입력 문제가 아니다 — 다음 후보로 넘어간다
      if (e2.kind === 'parse') unreadable = e2;
      (e2.kind === 'overloaded' ? stillBusy : failed).push(model);
    }
  }
  if (!alternates.length) throw first;
  // 대신 쓴 모델이 답은 했는데 읽지 못했으면 '붐빔'보다 그 사실을 알리는 것이 정확하다
  if (unreadable) throw unreadable;

  if (limited) {
    throw new AIError(`${first.message} (다른 모델 ${[...stillBusy, ...failed].join(', ')}(으)로도 되지 않았습니다)`, 'quota', {
      status: first.status,
    });
  }
  let tried;
  if (!failed.length) tried = `다른 모델(${stillBusy.join(', ')})도 붐빕니다`;
  else if (!stillBusy.length) tried = `다른 모델(${failed.join(', ')})로도 되지 않았습니다`;
  else tried = `다른 모델 중 ${stillBusy.join(', ')}도 붐비고, ${failed.join(', ')}(으)로는 되지 않았습니다`;
  throw new AIError(
    `${overloadedText(providerName(ai.provider))} — ${tried}. 1~2분 뒤 다시 시도해 주세요`,
    'overloaded'
  );
}

/** 모델 하나로 요청 (붐빔·서버 오류·한도 때 다시 시도할지는 retry가 정한다 — request 참고) */
function callModel(opts, model, retry) {
  const r = { ...retry, provider: opts.ai.provider };
  if (opts.ai.provider === 'claude') return callClaude(opts, model, r);
  if (isCompatible(opts.ai.provider)) return callCompatible(opts, model, r);
  return callGemini(opts, model, r);
}

// 모델이 받지 않은 옵션 — '공급자:모델' → 칸 이름들. 앱을 연 동안 기억해 같은 모델에 매번 거절당하고 다시 보내지 않는다
const rejectedOptions = new Map();

/**
 * 거절 응답에서 뺄 옵션을 고른다 — 오류 글이 이름을 댄 칸, 출력 상한을 말하면 그 칸, 모르겠으면 전부. 뺄 것이 아니면 null.
 * OpenRouter는 크레딧이 적으면 출력 상한만큼 낼 수 없다고(402 "can only afford N") 알린다 — 상한을 빼면 될 수 있다
 */
function optionsToDrop(e, keys) {
  if (!(e instanceof AIError) || !keys.length) return null;
  const detail = String(e.detail || '');
  const tokenKeys = keys.filter(k => /token/i.test(k));
  if (e.status === 402) return tokenKeys.length && /afford|fewer max_tokens/i.test(detail) ? tokenKeys : null;
  if (e.kind !== 'unknown' || (e.status !== 400 && e.status !== 422)) return null;
  const named = keys.filter(k => detail.toLowerCase().includes(k.toLowerCase())
    || (k === 'response_format' && /json_schema|json_object|response.?format|structured/i.test(detail))
    || (k === 'thinkingConfig' && /thinking/i.test(detail)));
  if (named.length) return named;
  if (tokenKeys.length && /max.?(completion.?|output.?)?tokens/i.test(detail)) return tokenKeys;
  return keys;
}

/**
 * 고를 수 있는 옵션을 넣어 보내고, 그 모델이 어떤 옵션을 모른다고(400·422) 하면 그 옵션을 빼고 한 번 더 보낸다.
 * (회사·모델마다 받는 칸이 달라 — 출력 상한 이름·범위, JSON 형식, 생각 수준 — 모르는 칸 하나로 요청 전체가 실패하지 않게)
 * memo: 뺀 옵션을 기억할 열쇠('공급자:모델') — 다음 요청부터 처음부터 빼고 보낸다
 */
async function sendWithOptions(options, send, memo) {
  const skipped = (memo && rejectedOptions.get(memo)) || [];
  const first = Object.fromEntries(Object.entries(options).filter(([k]) => !skipped.includes(k)));
  try {
    return await send(first);
  } catch (e) {
    const drop = optionsToDrop(e, Object.keys(first));
    if (!drop) throw e;
    if (memo) rejectedOptions.set(memo, [...skipped, ...drop]);
    return send(Object.fromEntries(Object.entries(first).filter(([k]) => !drop.includes(k))));
  }
}

/** 글로 온 답에서 결과를 읽는다 — 없으면 JSON 모양이 틀렸는지, AI가 글로만 답했는지(그 글을 reply로) 알린다 */
function readTextResult(text, schema, toolName) {
  const { out, sawJson } = findResult(text, schema, toolName);
  if (out) return out;
  // JSON은 썼지만 모양이 틀렸으면 형식 문제로, JSON이 없으면 AI가 쓴 글(대개 기록하지 않은 이유)을 그대로 보여 준다
  if (sawJson) throw contentError('AI 답의 형식이 맞지 않아 읽지 못했습니다 — 다시 시도하세요');
  // JSON 없이 글로만 답했으면 그 글(대개 되묻는 말)을 reply로 붙인다 — 말로 입력이 되묻기로 보여 준다
  const err = contentError(`AI가 결과를 기록하지 않고 이렇게 답했습니다 — "${excerpt(text)}"`);
  err.reply = replyText(text);
  throw err;
}

// 생각(thinking) 토큰이 출력 상한을 다 써서 답을 쓰지 못한 경우 — 보낸 내용이 많아서가 아니다
const RUNAWAY = 'AI가 생각하는 데 응답 길이를 다 써서 답을 끝내지 못했습니다 — 잠시 뒤 다시 시도해 주세요';

async function callClaude({
  ai, system, prompt, schema, toolName, files = [], signal,
  description = '읽은 내용을 정해진 형식으로 기록한다', maxTokens = 2048,
}, model, retry) {
  const fileBlocks = files.map(f => (f.mediaType === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: f.mediaType, data: f.base64 } }
    : { type: 'image', source: { type: 'base64', media_type: f.mediaType, data: f.base64 } }));
  const body = await request('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: claudeHeaders(ai.apiKey),
    signal,
    // temperature·top_p·effort는 보내지 않는다 — 새 모델은 temperature·top_p를, 옛 모델은 effort를 400으로 거부한다
    body: JSON.stringify({
      model,
      // 새 모델은 생각(adaptive thinking)이 기본으로 켜져 있고 생각 토큰도 max_tokens에 들어가 넉넉히 준다
      // (실제로 쓴 만큼만 과금된다). 한계: 생각이 길면 명세서처럼 긴 출력의 몫이 그만큼 준다 — 스트리밍 없이
      // 이보다 키우면 응답을 너무 오래 기다리게 되어 그대로 둔다
      max_tokens: Math.max(maxTokens, MIN_OUTPUT_TOKENS),
      system: [system, `결과는 반드시 ${toolName} 도구를 한 번 호출해 기록하세요.`].filter(Boolean).join('\n\n'),
      tools: [{ name: toolName, description, input_schema: schema }],
      // 생각이 켜진 모델은 도구 강제(tool_choice tool·any)를 400으로 거부한다 — auto로 두고 지시문으로 호출을 요구한다.
      // 병렬 호출을 막아 도구를 많아야 한 번만 부르게 한다 (파일마다 따로 불러 결과가 쪼개지지 않게)
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
      messages: [{ role: 'user', content: [...fileBlocks, { type: 'text', text: prompt }] }],
    }),
  }, retry);
  const stop = body?.stop_reason;
  if (stop === 'max_tokens' || stop === 'model_context_window_exceeded') throw contentError(TOO_LONG);
  if (stop === 'refusal') {
    throw contentError('AI가 이 내용은 처리할 수 없다고 했습니다 — 다른 사진·내용으로 시도하세요');
  }
  // 응답에는 생각(thinking) 블록이 섞여 올 수 있다
  const blocks = Array.isArray(body?.content) ? body.content : [];
  const calls = blocks.filter(b => b.type === 'tool_use' && isPlainObject(b.input));
  const named = calls.filter(b => b.name === toolName);
  const picked = named.length ? named : calls;
  if (picked.length) {
    // 그래도 여러 번 불렀으면 하나를 버리지 않고 합친다 (모양이 맞는 호출만)
    const usable = picked.map(b => usableResult(b.input, schema, toolName)).filter(Boolean);
    if (!usable.length) throw unreadable();
    return usable.length === 1 ? usable[0] : mergeToolInputs(usable);
  }
  // auto는 도구 호출을 보장하지 않는다 — 글로 쓴 JSON을 읽는다. 다른 모델로 보내도 같은 답일 가능성이 커
  // 실패는 '내용' 오류로 다룬다 (시도마다 과금)
  const text = blocks.filter(b => b.type === 'text').map(b => b.text || '').join('\n').trim();
  if (!text) throw unreadable();
  return readTextResult(text, schema, toolName);
}

/** Gemini — 생각이 길어져 출력 상한을 다 써 답을 못 썼는지 (생각 토큰이 상한의 절반 이상) */
function geminiRunaway(body, limit) {
  const candidate = body?.candidates?.[0];
  const thoughts = Number(body?.usageMetadata?.thoughtsTokenCount) || 0;
  return candidate?.finishReason === 'MAX_TOKENS' && thoughts >= limit / 2;
}

async function callGemini({
  ai, system, prompt, schema, toolName, files = [], signal, maxTokens = 2048,
}, model, retry) {
  const limit = geminiMaxOutput(model, maxTokens);
  const send = (extra = {}) => request(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: geminiHeaders(ai.apiKey),
      signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{
          role: 'user',
          parts: [
            ...files.map(f => ({ inline_data: { mime_type: f.mediaType, data: f.base64 } })),
            { text: prompt },
          ],
        }],
        generationConfig: {
          // Gemini 3 이상은 temperature를 기본값(1.0)으로 두라고 권장한다 — 낮추면 같은 말을 되풀이하다 MAX_TOKENS로
          // 끊길 수 있다. 버전을 알 수 없는 별칭(-latest)도 최신 모델을 가리키므로 보내지 않는다. 2.x 이하에만 낮춘다
          ...(geminiTemperature(model) !== undefined ? { temperature: geminiTemperature(model) } : {}),
          // 생각 토큰도 이 상한에 들어갈 수 있어 Claude처럼 넉넉히 준다 (쓴 만큼만 과금)
          maxOutputTokens: limit,
          responseMimeType: 'application/json',
          responseSchema: toGeminiSchema(schema),
          ...extra,
        },
      }),
    },
    retry
  );
  let body = await send();
  // 생각을 줄여 한 번 더 물었는지 — 그랬으면 그 뒤의 해석 실패는 analyze가 또 묻지 않게 한다(한 분석에 요청 셋까지)
  let lowered = false;
  if (geminiRunaway(body, limit)) {
    // 생각이 폭주해(짧은 요청에도 가끔 수만 토큰) 답을 쓰기 전에 출력 상한을 다 썼다 — 보낸 내용이 많아서가 아니다.
    // 생각을 줄여(low — 지금 Flash·Flash-Lite가 모두 받는 값) 한 번 더 묻고, 그 칸을 모르는 모델이면(400) 그대로 한 번 더
    retry.onRetry?.({ reason: 'thinking' });
    lowered = true;
    body = await sendWithOptions({ thinkingConfig: { thinkingLevel: 'low' } }, send, `gemini:${model}`);
    if (geminiRunaway(body, limit)) throw new AIError(RUNAWAY, 'parse', { retried: true });
  }
  const candidate = body?.candidates?.[0];
  if (!candidate) {
    const reason = body?.promptFeedback?.blockReason;
    if (reason) {
      throw new AIError(`AI가 이 내용은 처리하지 않았습니다 (${reason}) — 다른 사진·내용으로 시도하세요`, 'content', { blocked: true });
    }
    throw new AIError('AI 응답이 비어 있습니다 — 다시 시도하세요', 'parse', { retried: lowered });
  }
  if (candidate.finishReason === 'MAX_TOKENS') throw contentError(TOO_LONG);
  if (GEMINI_BLOCKED.has(candidate.finishReason)) {
    throw new AIError(
      `AI가 안전 기준 등으로 응답을 멈췄습니다 (${candidate.finishReason}) — 다른 사진·내용으로 시도하세요`,
      'content', { blocked: true }
    );
  }
  const text = (candidate.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
  const { out } = findResult(text, schema, toolName);
  if (!out) throw Object.assign(unreadable(), { retried: lowered });
  return out;
}

const dataUrl = f => `data:${f.mediaType};base64,${f.base64}`;
/** OpenAI 호환 Chat Completions의 파일 칸 — 사진은 image_url(data URL), PDF는 file(file_data) */
const compatiblePart = (f, i) => (f.mediaType === 'application/pdf'
  ? { type: 'file', file: { filename: `document-${i + 1}.pdf`, file_data: dataUrl(f) } }
  : { type: 'image_url', image_url: { url: dataUrl(f) } });

/**
 * GPT·Grok·DeepSeek·OpenRouter — OpenAI 호환 Chat Completions (I-074).
 * JSON 형식: json_schema(strict: false — 앱의 스키마는 필수가 아닌 칸이 있어 strict를 쓸 수 없다)를 받는 곳은 그것으로,
 * DeepSeek처럼 json_object만 받는 곳은 스키마를 지시문에 넣는다. temperature·reasoning_effort는 보내지 않는다
 * (생각하는 모델은 temperature를 거부하고, 생각 수준 값이 회사·모델마다 다르다).
 * 출력 상한·JSON 형식 칸을 그 모델이 모른다고 하면(400·422) 그 칸 없이 한 번 더 보낸다 — 답은 지시문대로 쓴 JSON을 글에서 읽는다.
 */
async function callCompatible({
  ai, system, prompt, schema, toolName, files = [], signal, maxTokens = 2048,
}, model, retry) {
  const { api } = PROVIDERS[ai.provider];
  const name = String(toolName || 'result').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const jsonRule = api.json === 'object'
    // DeepSeek의 JSON 출력은 지시문에 'json'이라는 말과 모양이 있어야 한다
    ? `결과는 아래 JSON 스키마 모양의 json 객체 하나로만 답하세요 (다른 글·코드 블록 없이).\n[JSON 스키마 — ${name}]\n${JSON.stringify(schema)}`
    : `결과는 ${name} 형식(주어진 JSON 스키마)의 json 객체 하나로만 답하세요 (다른 글·코드 블록 없이).`;
  const base = {
    model,
    messages: [
      { role: 'system', content: [system, jsonRule].filter(Boolean).join('\n\n') },
      // 파일이 없으면 글만 보낸다 — 사진을 못 읽는 모델은 여러 칸으로 나눈 내용을 거부하기도 한다
      { role: 'user', content: files.length ? [...files.map(compatiblePart), { type: 'text', text: prompt }] : prompt },
    ],
  };
  const options = {
    response_format: api.json === 'object'
      ? { type: 'json_object' }
      : { type: 'json_schema', json_schema: { name, schema, strict: false } },
    // 생각 토큰도 이 상한에 들어간다 — 넉넉히 (쓴 만큼만 과금)
    [api.maxTokens]: Math.max(maxTokens, MIN_OUTPUT_TOKENS),
  };
  const send = extra => request(`${api.base}/chat/completions`, {
    method: 'POST',
    headers: bearerHeaders(ai.apiKey),
    signal,
    body: JSON.stringify({ ...base, ...extra }),
  }, retry);
  const body = await sendWithOptions(options, send, `${ai.provider}:${model}`);

  const choice = Array.isArray(body?.choices) ? body.choices[0] : null;
  if (!choice) throw new AIError('AI 응답이 비어 있습니다 — 다시 시도하세요', 'parse');
  const message = choice.message || {};
  if (typeof message.refusal === 'string' && message.refusal.trim()) {
    throw contentError('AI가 이 내용은 처리할 수 없다고 했습니다 — 다른 사진·내용으로 시도하세요');
  }
  // 생각한 글(reasoning_content·reasoning)은 답이 아니다 — content만 읽는다
  const text = typeof message.content === 'string' ? message.content
    : Array.isArray(message.content) ? message.content.map(p => (typeof p === 'string' ? p : p?.text || '')).join('') : '';
  if (choice.finish_reason === 'content_filter') {
    throw new AIError('AI가 안전 기준 등으로 응답을 멈췄습니다 — 다른 사진·내용으로 시도하세요', 'content', { blocked: true });
  }
  if (choice.finish_reason === 'length') {
    // 답을 한 글자도 못 썼으면 생각이 상한을 다 쓴 것이다 — 한 번 더 물어볼 만하다(analyze가 해석 실패로 한 번 더)
    if (!text.trim()) throw new AIError(RUNAWAY, 'parse');
    throw contentError(TOO_LONG);
  }
  // DeepSeek은 JSON 모드에서 가끔 빈 답을 준다 — 해석 실패로 한 번 더 묻는다
  if (!text.trim()) throw unreadable();
  return readTextResult(text, schema, toolName);
}
