/**
 * 캘린더 일정 색 (I-069) — 달력 막대·날짜 목록·일정 입력 창이 이 한 곳의 규칙을 쓴다.
 *
 *  1. 일정에 색을 골라 두었으면 그 색 그대로.
 *  2. 아니면 유형의 색. 일상(general) 일정은 제목으로 종류를 짐작해(data/eventKinds.js의 낱말, 사용자가 만든 유형의 이름)
 *     그 유형의 색으로 보인다 — 저장된 유형은 바꾸지 않는다.
 *  3. 같은 유형끼리도 나란히 있을 때 구별되게, 제목마다 정해진 밝기 차이(세 가지)를 둔다. 같은 제목은 늘 같은 색이라
 *     반복 일정은 날마다 같은 색이다.
 */
import { EVENT_KINDS, GENERAL_KIND } from '../../data/eventKinds';

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
export const isHexColor = c => HEX_RE.test(String(c || ''));

// 제목마다의 밝기 차이 — 흰 글씨가 읽히는 범위로 묶는다
const TONES = [0, -0.09, 0.07];
const L_MIN = 0.28;
const L_MAX = 0.6;

const compact = s => String(s || '').replace(/\s+/g, '').toLowerCase();

function titleHash(title) {
  const s = compact(title);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function hexToHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToHex(h, s, l) {
  const hue = (p, q, t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  let r = l;
  let g = l;
  let b = l;
  if (s) {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue(p, q, h + 1 / 3);
    g = hue(p, q, h);
    b = hue(p, q, h - 1 / 3);
  }
  const to = v => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
}

/** 색의 밝기를 amount(-1~1)만큼 옮긴다 — 흰 글씨가 읽히는 범위 안으로 */
export function shiftLightness(hex, amount) {
  if (!isHexColor(hex) || !amount) return hex;
  const [h, s, l] = hexToHsl(hex);
  const next = Math.min(Math.max(l + amount, Math.min(l, L_MIN)), Math.max(l, L_MAX));
  return hslToHex(h, s, next);
}

/** 유형 이름에서 제목과 견줄 낱말 — '생일·기념일' → ['생일', '기념일'] */
const labelWords = label => String(label || '').split(/[·/,\s]+/).map(compact).filter(w => w.length >= 2);

/**
 * 제목으로 짐작한 일정 유형의 값 — 없으면 ''. types: 가계부의 일정 유형 목록(getCalendarEventTypes)
 * 가장 긴 낱말이 맞은 것, 같으면 사용자가 만든 유형 → 기본 종류 순서. 일상·없는 유형은 고르지 않는다.
 */
export function guessEventType(title, types) {
  const t = compact(title);
  if (!t || !types?.length) return '';
  const have = new Set(types.map(x => x.value));
  let best = { value: '', len: 0, rank: Infinity };
  const consider = (value, word, rank) => {
    if (!word || !t.includes(word) || value === GENERAL_KIND.value || !have.has(value)) return;
    if (word.length > best.len || (word.length === best.len && rank < best.rank)) best = { value, len: word.length, rank };
  };
  const kindValues = new Set(EVENT_KINDS.map(k => k.value));
  types.forEach((ty, i) => {
    if (!kindValues.has(ty.value)) labelWords(ty.label).forEach(w => consider(ty.value, w, i));
  });
  EVENT_KINDS.forEach((k, i) => {
    const words = [...k.words, ...labelWords(types.find(x => x.value === k.value)?.label)];
    words.forEach(w => consider(k.value, compact(w), types.length + i));
  });
  return best.value;
}

/** 유형 목록으로 일정 색을 정하는 함수 — 화면마다 한 번 만들어 쓴다 */
export function makeEventColorer(types) {
  const list = types || [];
  const byValue = Object.fromEntries(list.map(t => [t.value, t]));
  const fallback = byValue[GENERAL_KIND.value]?.color || GENERAL_KIND.color;
  const cache = new Map();
  return function colorOf(ev) {
    if (!ev) return fallback;
    if (isHexColor(ev.color)) return ev.color;
    const key = `${ev.event_type}\u0000${ev.title}`;
    if (cache.has(key)) return cache.get(key);
    let type = byValue[ev.event_type];
    if (!type || type.value === GENERAL_KIND.value) {
      const guessed = guessEventType(ev.title, list);
      if (guessed) type = byValue[guessed];
    }
    const base = isHexColor(type?.color) ? type.color : fallback;
    const color = shiftLightness(base, TONES[titleHash(ev.title) % TONES.length]);
    cache.set(key, color);
    return color;
  };
}
