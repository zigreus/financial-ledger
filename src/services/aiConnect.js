/**
 * AI 쉽게 연결하기 (I-075) — API 키를 찾아 붙여넣는 수고를 줄인다.
 *
 * - 키 만들기 페이지(KEY_PAGES): 설정의 '키 만들기 페이지 열기' 버튼이 연다
 * - cleanKey·detectProvider: 붙여넣은 글에서 키만 꺼내고(따옴표·"GEMINI_API_KEY=" 같은 앞머리 지움) 모양으로 어느 회사 키인지 짐작한다
 *   — 다른 회사 칸에 붙여넣어도 맞는 회사로 바꿔 준다. 모양으로 알 수 없으면 짐작하지 않는다
 * - OpenRouter 로그인 연결(PKCE, 서버 없음): 키를 복사하지 않고 OpenRouter에 로그인해 허용하면 이 앱용 키를 받는다.
 *     startOpenRouterConnect — 확인용 값(verifier)을 이 기기에 두고 OpenRouter로 간다
 *     captureOpenRouterReturn — 돌아온 주소의 code를 받아 두고 주소에서 지운다(index.js, MSAL보다 먼저 — MSAL이 남의 code를 건드리지 않게)
 *     completeOpenRouterConnect — 로그인한 뒤 App이 code를 키로 바꿔 AI 설정에 저장한다(다른 키처럼 같은 계정 기기끼리 맞춘다)
 *   다른 회사(Google·OpenAI·Anthropic·xAI·DeepSeek)는 다른 앱이 로그인으로 키를 받아 가는 방법을 열어 두지 않아 붙여넣기로만 한다.
 */
import {
  exchangeOpenRouterCode, openRouterKeyInfo, openRouterFreeModel, updateAIConfig, getAIConfig, AIError,
} from './aiClient';

/** 공급자마다 API 키를 만드는 페이지 */
export const KEY_PAGES = {
  gemini: 'https://aistudio.google.com/app/apikey',
  claude: 'https://console.anthropic.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  grok: 'https://console.x.ai/',
  deepseek: 'https://platform.deepseek.com/api_keys',
  openrouter: 'https://openrouter.ai/settings/keys',
};

// 키 모양 → 공급자. 앞의 것부터 본다 (sk-ant-·sk-or-를 OpenAI의 sk-보다 먼저)
const KEY_SHAPES = [
  ['gemini', 'AIza[0-9A-Za-z_-]{30,}'],
  ['claude', 'sk-ant-[0-9A-Za-z_-]{20,}'],
  ['openrouter', 'sk-or-[0-9A-Za-z_-]{20,}'],
  ['grok', 'xai-[0-9A-Za-z_-]{20,}'],
  ['openai', 'sk-(?:proj|svcacct|admin)-[0-9A-Za-z_-]{20,}'],
  ['deepseek', 'sk-[0-9a-f]{32}'],          // DeepSeek: sk- + 소문자 16진수 32자
  ['openai', 'sk-[0-9A-Za-z]{40,}'],       // OpenAI 옛 형식
];
const KEY_PATTERNS = KEY_SHAPES.map(([p, s]) => [p, new RegExp(`^${s}$`)]);
// 글 속에서 키를 찾을 때 — 앞뒤가 키 글자가 아닌 곳에서 시작·끝나는 것만
const KEY_IN_TEXT = new RegExp(`(?<![0-9A-Za-z_-])(${KEY_SHAPES.map(([, s]) => s).join('|')})(?![0-9A-Za-z_-])`);

/**
 * 붙여넣은 글에서 키만 — 앞뒤 공백·줄바꿈, 감싼 따옴표·백틱, 'export GEMINI_API_KEY=' 'Authorization: Bearer ' 같은 앞머리를 지운다.
 * 키에는 공백이 없어 중간의 공백·줄바꿈도 지운다(여러 줄로 복사된 경우). 그래도 키 모양이 아니면 글 속에서 키 모양을 찾는다
 * ('x-api-key: sk-ant-…', 'API Key: AIza…'처럼 앞머리가 다른 경우)
 */
export function cleanKey(text) {
  const raw = String(text ?? '');
  let s = raw.trim();
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim();
  s = s.replace(/^(authorization\s*:\s*)?bearer\s+/i, '');
  s = s.replace(/^(export\s+)?[A-Z][A-Z0-9_]*\s*[=:]\s*/, '');
  s = s.replace(/^["'`]+|["'`]+$/g, '');
  s = s.replace(/\s+/g, '');
  if (KEY_PATTERNS.some(([, re]) => re.test(s))) return s;
  const found = raw.match(KEY_IN_TEXT);
  return found ? found[1] : s;
}

/** 키 모양으로 짐작한 공급자, 모르면 '' */
export function detectProvider(key) {
  const k = cleanKey(key);
  const hit = KEY_PATTERNS.find(([, re]) => re.test(k));
  return hit ? hit[0] : '';
}

// ── OpenRouter 로그인 연결 (PKCE) ───────────────────────────────

const VERIFIER_KEY = 'ai_openrouter_pkce';
const CODE_KEY = 'ai_openrouter_code';
// 확인용 값을 두는 시간 — 처음 OpenRouter에 가입(메일 확인)하는 사람도 기다린다. 맞는 code 없이는 쓸모가 없다
export const VERIFIER_TTL_MS = 2 * 60 * 60 * 1000;
// 받아 둔 code를 두는 시간 — OpenRouter의 code는 10분쯤 지나면 쓸 수 없다
export const CODE_TTL_MS = 15 * 60 * 1000;
const RETURN_PARAM = 'ai_connect';

const store = {
  get(key) { try { return JSON.parse(window.localStorage.getItem(key) || 'null'); } catch (e) { return null; } },
  set(key, value) {
    try {
      if (value == null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* 저장 불가 환경 */ }
  },
};

const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** PKCE 확인용 값 — 무작위 32바이트(43자) */
export function makeVerifier(cryptoImpl = crypto) {
  const bytes = new Uint8Array(32);
  cryptoImpl.getRandomValues(bytes);
  return base64url(bytes);
}

/** PKCE challenge — verifier의 SHA-256을 base64url로 (S256) */
export async function challengeOf(verifier, cryptoImpl = crypto) {
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/** 돌아올 주소 — 이 앱의 첫 화면에 표시만 붙인다 (OpenRouter가 &code=…를 덧붙인다) */
export const openRouterCallback = (origin = window.location.origin) => `${origin}/?${RETURN_PARAM}=openrouter`;

const freshVerifier = (now = Date.now()) => {
  const pkce = store.get(VERIFIER_KEY);
  return pkce?.verifier && now - (pkce.at || 0) <= VERIFIER_TTL_MS ? pkce : null;
};

/**
 * OpenRouter 로그인으로 간다 — 확인용 값을 이 기기에 두고 주소를 바꾼다. go: 테스트에서 이동 대신 주소를 받는다
 * 반환: 이동할 주소
 */
export async function startOpenRouterConnect({ origin = window.location.origin, go = url => window.location.assign(url) } = {}) {
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new Error('이 브라우저에서는 로그인 연결을 쓸 수 없습니다 — 키를 붙여넣어 주세요');
  const verifier = makeVerifier();
  const challenge = await challengeOf(verifier);
  store.set(VERIFIER_KEY, { verifier, at: Date.now() });
  store.set(CODE_KEY, null);
  const url = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(openRouterCallback(origin))}`
    + `&code_challenge=${challenge}&code_challenge_method=S256`;
  go(url);
  return url;
}

/**
 * 앱을 열 때(index.js) — OpenRouter에서 돌아온 주소면 code를 이 기기에 받아 두고 주소에서 지운다.
 * OpenRouter가 code를 '?code='로 붙여도(돌아올 주소에 이미 '?'가 있는데) 받는다. code 없이 돌아왔으면(취소) 그 사실만 남긴다.
 * 이 기기에서 시작한 연결이 아니면(확인용 값이 없음 — 누가 보낸 주소, 다른 브라우저) 주소만 지우고 받아 두지 않는다.
 * 반환: 받아 두었으면 true
 */
export function captureOpenRouterReturn(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  const url = new URL(win.location.href);
  const marker = url.searchParams.get(RETURN_PARAM) || '';
  if (!marker.startsWith('openrouter')) return false;
  let code = url.searchParams.get('code') || '';
  if (!code) {
    const inMarker = marker.match(/[?&]code=([^&#]+)/);
    if (inMarker) { try { code = decodeURIComponent(inMarker[1]); } catch (e) { code = ''; } }
  }
  [RETURN_PARAM, 'code'].forEach(k => url.searchParams.delete(k));
  try { win.history.replaceState(win.history.state, '', `${url.pathname}${url.search}${url.hash}`); } catch (e) { /* 무시 */ }
  if (!freshVerifier()) return false;
  // 모양만 받는다 — 주소에 끼어 온 이상한 값을 그대로 보내지 않게
  store.set(CODE_KEY, /^[A-Za-z0-9._~-]{4,512}$/.test(code) ? { code, at: Date.now() } : { cancelled: true, at: Date.now() });
  return true;
}

/** OpenRouter에서 돌아와 마무리할 것이 있는지 (code든 취소든, 지났든 — 지난 것도 알리고 지운다) */
export function hasOpenRouterReturn() {
  return !!store.get(CODE_KEY);
}

const FAILED = 'OpenRouter 연결을 마치지 못했어요 — 설정 › AI에서 다시 연결해 주세요';

/**
 * 로그인한 뒤(App) — 받아 둔 code를 키로 바꿔 OpenRouter를 고른 AI로 저장한다(모든 기기의 선택으로 올린다).
 * 크레딧을 충전하지 않은 무료 등급이면 사진을 읽는 무료 모델로 정한다(기본 모델은 유료라 그대로면 AI 입력이 실패한다).
 * code는 OpenRouter가 답을 준 뒤에만 지운다 — 인터넷이 끊겨 못 물었으면 남겨 두고 { retry: true }(App이 연결되면 다시 한다).
 * 반환: { ok: true, freeTier, model } | { ok: false, message, retry? }. 취소(signal)는 AbortError
 */
export async function completeOpenRouterConnect({ signal, now = Date.now() } = {}) {
  const got = store.get(CODE_KEY);
  if (!got) return { ok: false, message: '' };
  const done = () => store.set(CODE_KEY, null);
  if (got.cancelled) { done(); return { ok: false, message: 'OpenRouter 연결을 마치지 않았어요 — 설정 › AI에서 다시 할 수 있어요' }; }
  if (now - (got.at || 0) > CODE_TTL_MS) { done(); return { ok: false, message: 'OpenRouter 연결 시간이 지났어요 — 설정 › AI에서 다시 연결해 주세요' }; }
  const pkce = freshVerifier(now);
  if (!pkce) { done(); return { ok: false, message: 'OpenRouter 연결 시간이 지났어요 — 설정 › AI에서 다시 연결해 주세요' }; }
  let key;
  try {
    key = await exchangeOpenRouterCode(got.code, pkce.verifier, { signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    if (e instanceof AIError && e.kind === 'network') return { ok: false, message: '', retry: true };
    done();
    store.set(VERIFIER_KEY, null);
    return { ok: false, message: e instanceof AIError && e.status ? `${FAILED} (${e.status})` : FAILED };
  }
  done();
  store.set(VERIFIER_KEY, null);
  // 예비 AI가 OpenRouter였으면 비운다 — 고른 AI와 같은 예비 AI는 쓸 뜻이 없다(설정 화면과 같게)
  const backup = getAIConfig().backup === 'openrouter' ? { backup: '' } : {};
  updateAIConfig({ provider: 'openrouter', keys: { openrouter: key }, ...backup }, { pickProvider: true });
  // 아래는 알아내지 못해도 연결은 된 것이다 — 모르면 묻지 않은 것으로
  const quiet = p => p.catch((e) => { if (e.name === 'AbortError') throw e; return null; });
  const info = await quiet(openRouterKeyInfo(key, { signal }));
  if (!info?.freeTier) return { ok: true, freeTier: false, model: '' };
  const model = await quiet(openRouterFreeModel(key, { signal }));
  if (model) updateAIConfig({ models: { openrouter: model } });
  return { ok: true, freeTier: true, model: model || '' };
}
