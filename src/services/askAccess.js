/**
 * 가계부 질문에 답할 때 AI가 기록을 찾아보게 할지 (I-082) — 처음 물을 때 한 번 허용을 받고 이 기기에 기억한다.
 *
 *  - 허용은 AI 회사마다 따로다. 고른 AI나 예비 AI를 다른 회사로 바꾸면 다시 묻는다 — 기록을 받는 곳이 달라지므로.
 *  - 끄면(설정 › AI, 또는 물을 때 '허용하지 않기') 질문은 예전처럼 조건으로 이 기기에서만 찾아 답한다(aiCommand의 tx_query).
 *  - 허용한 사람(로그인 계정)의 것이다. 다른 계정으로 로그인하면 없는 것으로 보고 다시 묻고, 로그아웃하면 지운다.
 *  - 가계부 DB에는 두지 않는다 — 가족마다, 기기마다 자기 키로 AI를 쓴다.
 */
import { activeAI } from './aiClient';

const KEY = 'ai_ask_access';

let account = '';
let unsaved = null;   // 이 기기에 저장하지 못하면(저장 공간 막힘 등) 앱을 연 동안만 기억한다 — 허용해도 계속 묻지 않게

/** 지금 로그인한 계정 (storage.accountKey, 로그인하지 않았으면 빈 값) — App이 알려 준다 */
export function setAskAccount(key) {
  account = key || '';
}

function load() {
  let d = unsaved;
  if (!d) {
    try { d = JSON.parse(window.localStorage.getItem(KEY) || 'null'); } catch (e) { d = null; }
  }
  if (!d || (d.account || '') !== account) return { allowed: [], off: false };
  return { allowed: Array.isArray(d.allowed) ? d.allowed.filter(p => typeof p === 'string') : [], off: d.off === true };
}

function save(value) {
  unsaved = { ...value, account };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(unsaved));
    unsaved = null;
  } catch (e) { /* 앱을 연 동안만 기억한다 */ }
}

/** 질문할 때 기록을 받을 수 있는 회사들 — 고른 AI와 예비 AI */
export const askProviders = ai => [...new Set([ai?.provider, ai?.backup?.provider].filter(Boolean))];

/** 'allowed' 바로 답함 · 'off' 쓰지 않기로 함 · 'ask' 아직 묻지 않음(또는 허용한 회사가 아님) */
export function askAccess(ai = activeAI()) {
  const { allowed, off } = load();
  if (off) return 'off';
  const providers = askProviders(ai);
  return providers.length > 0 && providers.every(p => allowed.includes(p)) ? 'allowed' : 'ask';
}

export function allowAsk(ai = activeAI()) {
  save({ allowed: [...new Set([...load().allowed, ...askProviders(ai)])], off: false });
}

/** 끄면 회사별 허용도 지운다 — 다시 켤 때 새로 허용한 것이 되게 */
export function denyAsk() {
  save({ allowed: [], off: true });
}

export function clearAskAccess() {
  unsaved = null;
  try { window.localStorage.removeItem(KEY); } catch (e) { /* 무시 */ }
}
