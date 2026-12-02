/**
 * 반복 일정 (I-069) — 규칙의 모양·검사·설명·날짜 펼치기·iCalendar(RRULE) 바꾸기. DB를 모르는 순수 함수.
 *
 * 규칙(calendar_events.repeat_rule, JSON — 빈 문자열이면 반복 없음):
 *   { freq: 'daily'|'weekly'|'monthly'|'yearly', interval: 1~99,
 *     weekdays: [0~6]                (weekly, 0=일요일)
 *     by: 'date'|'nth'|'last_week'|'last_day'|'lunar'   (monthly: date·nth·last_week·last_day, yearly: date·nth·last_week·lunar)
 *     month: 1~12                    (yearly — date·nth·last_week)
 *     day: 1~31                      (by date)
 *     nth: 1~5, weekday: 0~6         (by nth — '셋째 주 수요일', last_week는 weekday만)
 *     lmonth: 1~12, lday: 1~30       (by lunar — 음력 날짜)
 *     until: 'YYYY-MM-DD'|'', count: 0|1~999 }   — until·count 중 하나만, 둘 다 비면 끝없이
 *  - 기준(요일·날·몇째 주·달·음력 날짜)은 규칙에 적는다. 비어 있으면 그때의 시작일로 채운다(normalizeRepeatRule).
 *    시작일에서 읽기만 하면, 반복 일정의 한 날에서 고친 규칙을 시작일로 저장할 때 뜻이 바뀐다.
 *  - 반복은 시작일이 든 주·달·해(음력 해)부터 interval마다, 시작일과 그 뒤의 맞는 날이다.
 *    일정의 시작일은 첫 반복 날로 맞춰 저장한다(db/calendar) — 휴대폰 캘린더(.ics)는 시작일을 첫 반복으로 센다.
 *  - 건너뛴 날(calendar_event_skips)도 횟수에는 센다 — iCalendar의 EXDATE와 같게, 하루를 지워도 끝나는 날이 밀리지 않는다.
 *  - 달에 없는 날(31일·2월 29일)과 없는 다섯째 주는 그달을 건너뛴다(캘린더 앱들과 같게). 음력은 그달에 30일이 없으면 29일,
 *    윤달은 평달로 반복한다.
 */
import { isValidDateStr } from './dateUtils';
import { lunarMonthDays, lunarToSolar, solarToLunar, LUNAR_LAST_YEAR } from './lunar';
import { LUNAR_FIRST_YEAR } from '../data/lunarTable';

export const REPEAT_FREQS = ['daily', 'weekly', 'monthly', 'yearly'];
const MONTHLY_BY = ['date', 'nth', 'last_week', 'last_day'];
const YEARLY_BY = ['date', 'nth', 'last_week', 'lunar'];
export const MAX_INTERVAL = 99;
export const MAX_COUNT = 999;
// 한 번 펼칠 때 살피는 날짜 수의 상한 — 잘못된 규칙이 화면을 멈추지 않게
const MAX_STEPS = 200000;
/** 규칙의 기준 칸 */
export const ANCHOR_KEYS = ['month', 'day', 'nth', 'weekday', 'lmonth', 'lday'];

export const WEEKDAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const ORDINALS = ['', '첫째', '둘째', '셋째', '넷째', '다섯째'];

// ── 날짜 번호 (UTC 날 수 — 서머타임 영향 없음) ─────────────────────
const DAY_MS = 86400000;
// Date.UTC는 0~99년을 1900년대로 읽는다 — 날짜 칸에 연도를 한 자씩 치는 동안('0002-12-10') 날짜가 튀지 않게 setUTCFullYear로
const utcDate = (y, m, d) => { const t = new Date(0); t.setUTCFullYear(y, m - 1, d); return t; };
const dnOf = (y, m, d) => Math.round(utcDate(y, m, d).getTime() / DAY_MS);
const dn = (s) => { const [y, m, d] = String(s).split('-').map(Number); return dnOf(y, m, d); };
function strOf(n) {
  const d = new Date(n * DAY_MS);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
const dowOf = n => (((n + 4) % 7) + 7) % 7; // 1970-01-01은 목요일
const daysIn = (y, m) => utcDate(y, m + 1, 0).getUTCDate();
const partsOf = s => String(s).split('-').map(Number);

/** 두 날짜 사이 날 수 (b - a) */
export const daysBetween = (a, b) => dn(b) - dn(a);
/** 날짜를 n일 옮긴다 */
export const shiftDate = (s, n) => strOf(dn(s) + n);

/** 날짜에서 읽는 값 — 요일, 몇째 주, 마지막 주인지, 그달 마지막 날인지, 음력 */
export function startInfo(start) {
  const [y, m, d] = partsOf(start);
  const n = dnOf(y, m, d);
  const dim = daysIn(y, m);
  const lunar = solarToLunar(start);
  return {
    year: y, month: m, day: d, weekday: dowOf(n),
    nth: Math.ceil(d / 7), inLastWeek: d + 7 > dim, isLastDay: d === dim,
    lunar: lunar && lunar.year <= LUNAR_LAST_YEAR ? lunar : null,
  };
}

// ── 규칙 읽기·다듬기 ───────────────────────────────────────────────

/** 저장된 글(JSON)이나 객체 → 객체. 반복이 아니거나 읽을 수 없으면 null */
export function parseRepeatRule(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

const intIn = (v, lo, hi) => {
  const n = typeof v === 'number' ? v : (/^\s*-?\d+\s*$/.test(String(v ?? '')) ? Number(String(v).trim()) : NaN);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};

/**
 * 규칙을 정해진 모양으로 — 반복이 아니면(빈 값·모르는 freq) null. 범위 밖 간격·횟수는 쓰지 않고(1·0),
 * 비었거나 범위 밖인 기준(요일·날·몇째 주·달·음력 날짜)은 start로 채운다(start가 없으면 비워 둔다 — repeatRuleError가 막음).
 * 검사(끝나는 날이 시작일보다 앞 등)는 repeatRuleError가 한다.
 */
export function normalizeRepeatRule(raw, start) {
  const r = parseRepeatRule(raw);
  if (!r || !REPEAT_FREQS.includes(r.freq)) return null;
  const info = isValidDateStr(start) ? startInfo(start) : null;
  const pick = (key, lo, hi, fallback) => intIn(r[key], lo, hi) ?? fallback;
  const out = { freq: r.freq, interval: intIn(r.interval, 1, MAX_INTERVAL) || 1 };
  if (r.freq === 'weekly') {
    const days = [...new Set((Array.isArray(r.weekdays) ? r.weekdays : [])
      .map(d => intIn(d, 0, 6)).filter(d => d !== null))].sort((a, b) => a - b);
    out.weekdays = days.length ? days : (info ? [info.weekday] : []);
  }
  if (r.freq === 'monthly' || r.freq === 'yearly') {
    const by = (r.freq === 'monthly' ? MONTHLY_BY : YEARLY_BY).includes(r.by) ? r.by : 'date';
    out.by = by;
    if (r.freq === 'yearly' && by !== 'lunar') out.month = pick('month', 1, 12, info?.month);
    if (by === 'date') out.day = pick('day', 1, 31, info?.day);
    if (by === 'nth') out.nth = pick('nth', 1, 5, info?.nth);
    if (by === 'nth' || by === 'last_week') out.weekday = pick('weekday', 0, 6, info?.weekday);
    if (by === 'lunar') {
      out.lmonth = pick('lmonth', 1, 12, info?.lunar?.month);
      out.lday = pick('lday', 1, 30, info?.lunar?.day);
    }
  }
  const count = intIn(r.count, 0, MAX_COUNT) || 0;
  out.until = count ? '' : (isValidDateStr(r.until) ? r.until : '');
  out.count = count;
  return out;
}

/** 저장할 글 — 반복이 아니면 '' */
export function serializeRepeatRule(raw, start) {
  const r = normalizeRepeatRule(raw, start);
  return r ? JSON.stringify(r) : '';
}

/** 반복 날의 자리(끝 until·count는 빼고)가 같은 규칙인지 */
export function sameRepeatPositions(a, b, startA, startB = startA) {
  const core = (raw, s) => {
    const r = normalizeRepeatRule(raw, s);
    return r ? JSON.stringify({ ...r, until: '', count: 0 }) : '';
  };
  return core(a, startA) === core(b, startB);
}

/** 반복 사이의 가장 짧은 날 수 — 일정 기간이 이보다 길면 반복끼리 겹친다 */
function minGapDays(rule) {
  const i = rule.interval;
  if (rule.freq === 'daily') return i;
  if (rule.freq === 'weekly') {
    const w = rule.weekdays;
    if (w.length === 1) return 7 * i;
    let gap = 7 * i - w[w.length - 1] + w[0];
    for (let k = 1; k < w.length; k++) gap = Math.min(gap, w[k] - w[k - 1]);
    return gap;
  }
  if (rule.freq === 'monthly') return rule.by === 'date' || rule.by === 'last_day' ? 28 * i - 3 : 28 * i;
  return rule.by === 'lunar' ? 354 * i - 30 : 365 * i;
}

/**
 * 규칙의 문제 — 없으면 ''. start·end: 일정의 시작일·끝나는 날(하루짜리면 빈 값)
 */
export function repeatRuleError(raw, start, end = '') {
  const rule = normalizeRepeatRule(raw, start);
  if (!rule) return '';
  if (!isValidDateStr(start)) return '반복 일정은 시작일을 입력하세요';
  if (rule.until && rule.until < start) return '반복 종료일이 시작일보다 빠릅니다';
  if (rule.by === 'lunar' && !startInfo(start).lunar) {
    return `음력 반복은 음력 ${LUNAR_FIRST_YEAR}~${LUNAR_LAST_YEAR}년 날짜만 됩니다`;
  }
  const span = end && end > start ? daysBetween(start, end) : 0;
  if (span >= minGapDays(rule)) return '일정 기간이 반복 간격보다 깁니다 — 기간을 줄이거나 간격을 늘리세요';
  if (!firstOccurrence(rule, start)) return '반복 기간 안에 해당하는 날이 없습니다';
  return '';
}

// ── 날짜 펼치기 ──────────────────────────────────────────────────

/** 그달에서 규칙이 가리키는 날의 번호 — 없으면 null */
function dayInMonth(rule, y, m) {
  const dim = daysIn(y, m);
  if (rule.by === 'last_day') return dnOf(y, m, dim);
  if (rule.by === 'nth') {
    const first = dnOf(y, m, 1);
    const d = 1 + ((rule.weekday - dowOf(first) + 7) % 7) + 7 * (rule.nth - 1);
    return d <= dim ? dnOf(y, m, d) : null;
  }
  if (rule.by === 'last_week') {
    const last = dnOf(y, m, dim);
    return last - ((dowOf(last) - rule.weekday + 7) % 7);
  }
  return rule.day <= dim ? dnOf(y, m, rule.day) : null;
}

/**
 * 규칙에 맞는 날(번호)을 차례로 — 시작일 이후, maxN을 넘으면 멈춘다. 끝(until·count)은 보지 않는다.
 * minN: 그 앞 날짜는 건너뛰어도 되는 날(횟수를 세지 않을 때만 빠르게 건너뛴다)
 */
function* candidates(rule, start, maxN, minN = -Infinity) {
  const s = dn(start);
  const [sy, sm] = partsOf(start);
  const i = rule.interval;
  const skipAhead = !rule.count && minN > s;
  if (rule.freq === 'daily') {
    let k = skipAhead ? Math.floor((minN - s) / i) : 0;
    for (; s + k * i <= maxN; k++) yield s + k * i;
    return;
  }
  if (rule.freq === 'weekly') {
    if (!rule.weekdays.length) return;
    const anchor = s - dowOf(s); // 시작일이 든 주의 일요일
    let w = 0;
    if (skipAhead) { const weeks = Math.floor((minN - anchor) / 7); w = Math.max(0, weeks - (weeks % i)); }
    for (; anchor + 7 * w <= maxN; w += i) {
      for (const wd of rule.weekdays) {
        const n = anchor + 7 * w + wd;
        if (n > maxN) return;
        if (n >= s) yield n;
      }
    }
    return;
  }
  if (rule.freq === 'monthly') {
    for (let k = 0; ; k++) {
      const mm = sm - 1 + k * i;
      const y = sy + Math.floor(mm / 12);
      const m = (mm % 12) + 1;
      if (dnOf(y, m, 1) > maxN) return;
      const n = dayInMonth(rule, y, m);
      if (n !== null && n >= s && n <= maxN) yield n;
    }
  }
  if (rule.by === 'lunar') {
    const startLunar = solarToLunar(start);
    if (!startLunar || !rule.lmonth || !rule.lday) return;
    for (let ly = startLunar.year; ly <= LUNAR_LAST_YEAR; ly += i) {
      const days = lunarMonthDays(ly, rule.lmonth, false);
      const solar = days ? lunarToSolar(ly, rule.lmonth, Math.min(rule.lday, days), false) : null;
      if (!solar) continue;
      const n = dn(solar);
      if (n > maxN) return;
      if (n >= s) yield n;
    }
    return;
  }
  for (let y = sy; ; y += i) {
    if (dnOf(y, rule.month, 1) > maxN) return;
    const n = dayInMonth(rule, y, rule.month);
    if (n !== null && n >= s && n <= maxN) yield n;
  }
}

/** 기준이 빠지지 않았는지 — 빠진 규칙은 날을 만들지 않는다 */
function hasAnchors(rule) {
  if (rule.freq === 'weekly') return rule.weekdays.length > 0;
  if (rule.freq === 'daily') return true;
  if (rule.freq === 'yearly' && rule.by !== 'lunar' && !rule.month) return false;
  if (rule.by === 'date') return !!rule.day;
  if (rule.by === 'nth') return !!rule.nth && rule.weekday !== undefined;
  if (rule.by === 'last_week') return rule.weekday !== undefined;
  if (rule.by === 'lunar') return !!rule.lmonth && !!rule.lday;
  return true;
}

/** 끝(until·count)까지의 반복 날(번호)을 차례로 */
function* occurrenceNumbers(rule, start, maxN, minN) {
  if (!hasAnchors(rule)) return;
  const limit = Math.min(maxN, rule.until ? dn(rule.until) : Infinity);
  let index = 0;
  for (const n of candidates(rule, start, limit, minN)) {
    if (rule.count && index >= rule.count) return;
    if (index >= MAX_STEPS) return;
    yield n;
    index++;
  }
}

const FAR_FUTURE = dnOf(2200, 1, 1);
const ruleAt = (raw, start) => (isValidDateStr(start) ? normalizeRepeatRule(raw, start) : null);

/** 첫 반복 날 — 없으면 null */
export function firstOccurrence(raw, start) {
  const rule = ruleAt(raw, start);
  if (!rule) return null;
  for (const n of occurrenceNumbers(rule, start, FAR_FUTURE)) return strOf(n);
  return null;
}

/** 그날이 반복 날인지 */
export function isOccurrence(raw, start, date) {
  const rule = ruleAt(raw, start);
  if (!rule || !isValidDateStr(date)) return false;
  const target = dn(date);
  for (const n of occurrenceNumbers(rule, start, target, target)) if (n === target) return true;
  return false;
}

/** 그날보다 앞선 반복 날의 수 (건너뛴 날 포함 — 횟수를 셀 때) */
export function countOccurrencesBefore(raw, start, date) {
  const rule = ruleAt(raw, start);
  if (!rule) return 0;
  let c = 0;
  // eslint-disable-next-line no-unused-vars
  for (const _ of occurrenceNumbers(rule, start, dn(date) - 1)) c++;
  return c;
}

/** 그날보다 앞선 마지막 반복 날 — 없으면 null */
export function lastOccurrenceBefore(raw, start, date) {
  const rule = ruleAt(raw, start);
  if (!rule) return null;
  let last = null;
  for (const n of occurrenceNumbers(rule, start, dn(date) - 1)) last = n;
  return last === null ? null : strOf(last);
}

/** 마지막 반복 날 — 끝이 없으면 null */
export function lastOccurrence(raw, start) {
  const rule = ruleAt(raw, start);
  if (!rule || (!rule.until && !rule.count)) return null;
  let last = null;
  for (const n of occurrenceNumbers(rule, start, FAR_FUTURE)) last = n;
  return last === null ? null : strOf(last);
}

/** 그날 앞에 보이는(지우지 않은) 반복 날이 있는지 — skips: 지운 날 Set·배열 */
export function hasVisibleBefore(raw, start, date, skips = []) {
  const rule = ruleAt(raw, start);
  if (!rule) return false;
  const skip = new Set(skips);
  for (const n of occurrenceNumbers(rule, start, dn(date) - 1)) if (!skip.has(strOf(n))) return true;
  return false;
}

/** 그날 말고도 보이는 반복 날이 있는지 (끝없는 반복은 늘 있다) */
export function hasVisibleOther(raw, start, date, skips = []) {
  const rule = ruleAt(raw, start);
  if (!rule) return false;
  const skip = new Set(skips);
  for (const n of occurrenceNumbers(rule, start, FAR_FUTURE)) {
    const s = strOf(n);
    if (s !== date && !skip.has(s)) return true;
  }
  return false;
}

/**
 * 날짜가 든 반복 단위의 첫날 — 매주는 그 주 일요일, 매월은 1일, 매년은 1월 1일(음력은 그 음력 해의 설날), 매일은 그날.
 * 반복 일정 전체를 다른 규칙으로 바꿀 때, 원래 시작일이 든 단위부터 새 규칙을 세려고 쓴다
 */
export function periodStart(raw, date) {
  const rule = parseRepeatRule(raw);
  if (!rule || !isValidDateStr(date)) return date;
  const [y, m] = partsOf(date);
  if (rule.freq === 'weekly') return strOf(dn(date) - dowOf(dn(date)));
  if (rule.freq === 'monthly') return strOf(dnOf(y, m, 1));
  if (rule.freq === 'yearly') {
    if (rule.by === 'lunar') {
      const l = solarToLunar(date);
      return (l && lunarToSolar(l.year, 1, 1)) || date;
    }
    return strOf(dnOf(y, 1, 1));
  }
  return date;
}

/**
 * 일정의 반복 중 [from, to]와 겹치는 것 — [{ date_from, date_to }] (날짜순). skips: 건너뛴 시작일 Set
 * ev: { date_from, date_to, repeat_rule }. 반복이 아니면 [].
 */
export function expandOccurrences(ev, from, to, skips) {
  const start = ev?.date_from;
  const rule = ruleAt(ev?.repeat_rule, start);
  if (!rule || !from || !to || to < from) return [];
  const end = ev.date_to && ev.date_to > start ? ev.date_to : start;
  const span = daysBetween(start, end);
  const lo = dn(from);
  const out = [];
  for (const n of occurrenceNumbers(rule, start, dn(to), lo - span)) {
    if (n + span < lo) continue;
    const s = strOf(n);
    if (skips && skips.has(s)) continue;
    out.push({ date_from: s, date_to: span ? strOf(n + span) : '' });
  }
  return out;
}

/**
 * 시작일을 옮기면 규칙의 기준 중 옛 날짜에서 읽은 것을 새 날짜로 바꾼다 — 입력 창에서 날짜를 옮기면 반복도 따라가게.
 * 매주는 옛 요일을 새 요일로(다른 요일은 그대로), 날·달·몇째 주·요일·음력 날짜는 옛 날짜와 같았던 것만.
 */
export function followStart(raw, oldStart, newStart) {
  const r = parseRepeatRule(raw);
  if (!r || !isValidDateStr(oldStart) || !isValidDateStr(newStart) || oldStart === newStart) return raw;
  const a = startInfo(oldStart);
  const b = startInfo(newStart);
  const out = { ...r };
  if (r.freq === 'weekly' && Array.isArray(r.weekdays) && r.weekdays.includes(a.weekday)) {
    out.weekdays = [...new Set(r.weekdays.map(d => (d === a.weekday ? b.weekday : d)))].sort((x, y) => x - y);
  }
  if (out.day === a.day) out.day = b.day;
  if (out.month === a.month) out.month = b.month;
  if (r.by === 'nth') {
    if (out.nth === a.nth && out.weekday === a.weekday) { out.nth = b.nth; out.weekday = b.weekday; }
  } else if (out.weekday === a.weekday) out.weekday = b.weekday;
  if (a.lunar && b.lunar && out.lmonth === a.lunar.month && out.lday === a.lunar.day) {
    out.lmonth = b.lunar.month;
    out.lday = b.lunar.day;
  }
  return out;
}

// ── 화면에 보이는 글 ─────────────────────────────────────────────

const md = (m, d) => `${m}월 ${d}일`;
const wdName = w => `${WEEKDAY_NAMES[w]}요일`;

/** 월·년 반복의 '어느 날' 글 — 매월/매년을 뺀 부분 (규칙의 기준으로) */
function byLabel(rule) {
  const lastWeek = `마지막 주 ${wdName(rule.weekday)}`;
  const nth = `${ORDINALS[rule.nth] || ''} 주 ${wdName(rule.weekday)}`;
  if (rule.freq === 'monthly') {
    if (rule.by === 'nth') return nth;
    if (rule.by === 'last_week') return lastWeek;
    if (rule.by === 'last_day') return '마지막 날';
    return `${rule.day}일`;
  }
  if (rule.by === 'nth') return `${rule.month}월 ${nth}`;
  if (rule.by === 'last_week') return `${rule.month}월 ${lastWeek}`;
  if (rule.by === 'lunar') return `음력 ${md(rule.lmonth, rule.lday)}`;
  return md(rule.month, rule.day);
}

/** 시작일에 맞는 월·년 반복의 '어느 날' 고르기 — [{ by, label, rule }] (rule: 그 기준을 채운 간격 1 규칙) */
export function repeatByChoices(freq, start) {
  if (!isValidDateStr(start) || (freq !== 'monthly' && freq !== 'yearly')) return [];
  const info = startInfo(start);
  const list = freq === 'monthly'
    ? ['date', 'nth', ...(info.inLastWeek ? ['last_week'] : []), ...(info.day >= 28 ? ['last_day'] : [])]
    : ['date', 'nth', ...(info.inLastWeek ? ['last_week'] : []), ...(info.lunar ? ['lunar'] : [])];
  return list.map((by) => {
    const rule = normalizeRepeatRule({ freq, by }, start);
    return { by, label: byLabel(rule), rule };
  });
}

const weekdaysLabel = days => {
  if (days.length === 7) return '모든 요일';
  return `${days.map(d => WEEKDAY_NAMES[d]).join('·')}요일`;
};

const longDate = s => { const [y, m, d] = partsOf(s); return `${y}년 ${m}월 ${d}일`; };

/** 반복 설명 — '매주 월·수요일', '2개월마다 셋째 주 수요일, 10회', '매년 음력 8월 15일, 2030년 1월 1일까지' */
export function describeRepeat(raw, start) {
  const rule = ruleAt(raw, start);
  if (!rule || !hasAnchors(rule)) return '';
  const i = rule.interval;
  let text;
  if (rule.freq === 'daily') text = i === 1 ? '매일' : `${i}일마다`;
  else if (rule.freq === 'weekly') {
    const weekdaysOnly = rule.weekdays.join() === '1,2,3,4,5';
    if (i === 1 && weekdaysOnly) text = '주중 매일 (월~금)';
    else text = `${i === 1 ? '매주' : `${i}주마다`} ${weekdaysLabel(rule.weekdays)}`;
  } else if (rule.freq === 'monthly') text = `${i === 1 ? '매월' : `${i}개월마다`} ${byLabel(rule)}`;
  else text = `${i === 1 ? '매년' : `${i}년마다`} ${byLabel(rule)}`;
  if (rule.count) text += `, ${rule.count}회`;
  else if (rule.until) text += `, ${longDate(rule.until)}까지`;
  return text;
}

// ── 고르기 쉬운 반복 (캘린더 앱의 빠른 선택) ──────────────────────

/** 빠른 선택 목록 — [{ key, label, rule }]. 끝(until·count)은 비어 있다 */
export function repeatPresets(start) {
  if (!isValidDateStr(start)) return [];
  const info = startInfo(start);
  const list = [
    { key: 'daily', label: '매일', rule: { freq: 'daily', interval: 1 } },
    { key: 'weekdays', label: '주중 매일 (월~금)', rule: { freq: 'weekly', interval: 1, weekdays: [1, 2, 3, 4, 5] } },
    { key: 'weekly', label: `매주 ${wdName(info.weekday)}`, rule: { freq: 'weekly', interval: 1, weekdays: [info.weekday] } },
    { key: 'monthly', label: `매월 ${info.day}일`, rule: { freq: 'monthly', interval: 1, by: 'date' } },
    { key: 'yearly', label: `매년 ${md(info.month, info.day)}`, rule: { freq: 'yearly', interval: 1, by: 'date' } },
  ];
  if (info.lunar) {
    list.push({ key: 'lunar', label: `매년 음력 ${md(info.lunar.month, info.lunar.day)}`, rule: { freq: 'yearly', interval: 1, by: 'lunar' } });
  }
  return list.map(p => ({ ...p, rule: normalizeRepeatRule(p.rule, start) }));
}

/** 규칙이 빠른 선택 중 어느 것인지 (끝은 보지 않는다) — 없으면 'custom' */
export function presetKeyOf(raw, start) {
  const rule = normalizeRepeatRule(raw, start);
  if (!rule) return '';
  const hit = repeatPresets(start).find(p => sameRepeatPositions(p.rule, rule, start));
  return hit ? hit.key : 'custom';
}

// ── iCalendar RRULE (휴대폰 캘린더로 내보내기·AI 명령) ─────────────

const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const icsDate = s => s.replace(/-/g, '');

/** 규칙 → RRULE 값('FREQ=WEEKLY;BYDAY=MO,WE') — 음력처럼 RRULE로 쓸 수 없으면 null */
export function toRRule(raw, start) {
  const rule = ruleAt(raw, start);
  if (!rule || rule.by === 'lunar' || !hasAnchors(rule)) return null;
  const parts = [`FREQ=${rule.freq.toUpperCase()}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.freq === 'weekly') parts.push(`BYDAY=${rule.weekdays.map(d => ICS_DAYS[d]).join(',')}`);
  if (rule.freq === 'monthly' || rule.freq === 'yearly') {
    if (rule.freq === 'yearly') parts.push(`BYMONTH=${rule.month}`);
    if (rule.by === 'date') parts.push(`BYMONTHDAY=${rule.day}`);
    if (rule.by === 'last_day') parts.push('BYMONTHDAY=-1');
    if (rule.by === 'nth') parts.push(`BYDAY=${rule.nth}${ICS_DAYS[rule.weekday]}`);
    if (rule.by === 'last_week') parts.push(`BYDAY=-1${ICS_DAYS[rule.weekday]}`);
  }
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  else if (rule.until) parts.push(`UNTIL=${icsDate(rule.until)}`);
  return parts.join(';');
}

/**
 * RRULE 값 → 규칙 — 이 앱이 나타낼 수 없는 것(여러 날짜·여러 달·시간 단위·매월 모든 월요일 등)이면 null.
 * 비어 있는 기준은 start로 채운다. 'RSCALE=KOREAN'(또는 CHINESE·LUNAR·DANGI)이 붙은 매년은 start의 음력 날짜로 반복.
 * 시작일이 첫 반복 날이 아니어도 된다 — 저장할 때 첫 반복 날로 맞춘다(db/calendar).
 */
export function fromRRule(text, start) {
  if (!text || !isValidDateStr(start)) return null;
  const map = {};
  String(text).trim().replace(/^RRULE:/i, '').split(';').forEach((kv) => {
    const [k, v] = kv.split('=');
    if (k && v !== undefined) map[k.trim().toUpperCase()] = v.trim().toUpperCase();
  });
  const freq = (map.FREQ || '').toLowerCase();
  if (!REPEAT_FREQS.includes(freq)) return null;
  const known = ['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'COUNT', 'UNTIL', 'RSCALE', 'WKST', 'SKIP'];
  if (Object.keys(map).some(k => !known.includes(k))) return null;
  const rule = { freq, interval: map.INTERVAL ? intIn(map.INTERVAL, 1, MAX_INTERVAL) : 1 };
  if (!rule.interval) return null;
  const lunar = /^(KOREAN|CHINESE|LUNAR|DANGI)$/.test(map.RSCALE || '');
  if (map.RSCALE && !lunar && map.RSCALE !== 'GREGORIAN') return null;
  const byDay = (map.BYDAY || '').split(',').filter(Boolean);
  const monthDays = (map.BYMONTHDAY || '').split(',').filter(Boolean);
  const months = (map.BYMONTH || '').split(',').filter(Boolean);
  if (monthDays.length > 1 || months.length > 1) return null;
  if (freq === 'weekly') {
    if (monthDays.length || months.length || byDay.some(c => !/^(SU|MO|TU|WE|TH|FR|SA)$/.test(c))) return null;
    rule.weekdays = byDay.map(c => ICS_DAYS.indexOf(c));
  } else if (freq === 'daily') {
    if (byDay.length || monthDays.length || months.length) return null;
  } else {
    if (freq === 'monthly' && months.length) return null;
    if (lunar) {
      // RFC 7529처럼 BYMONTH·BYMONTHDAY는 음력의 달·날 — 없으면 start의 음력 날짜
      if (freq !== 'yearly' || byDay.length) return null;
      rule.by = 'lunar';
      if (months.length) {
        rule.lmonth = intIn(months[0], 1, 12);
        if (!rule.lmonth) return null;
      }
      if (monthDays.length) {
        rule.lday = intIn(monthDays[0], 1, 30);
        if (!rule.lday) return null;
      }
    } else {
      if (months.length) {
        rule.month = intIn(months[0], 1, 12);
        if (!rule.month) return null;
      }
      if (byDay.length && monthDays.length) return null;
      if (byDay.length) {
        const m = /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(byDay.length === 1 ? byDay[0] : '');
        if (!m || !m[1]) return null;
        const ord = Number(m[1]);
        rule.weekday = ICS_DAYS.indexOf(m[2]);
        if (ord === -1) rule.by = 'last_week';
        else if (ord >= 1 && ord <= 5) { rule.by = 'nth'; rule.nth = ord; } else return null;
      } else if (monthDays.length) {
        const d = intIn(monthDays[0], -1, 31);
        if (d === -1 && freq === 'monthly') rule.by = 'last_day';
        else if (d >= 1) { rule.by = 'date'; rule.day = d; } else return null;
      } else {
        rule.by = 'date';
      }
    }
  }
  // 둘 다 있으면(RFC는 하나만) 날짜로 끝내기를 따른다 — 횟수로 끝나던 반복에 '언제까지'를 더해 보내는 경우
  if (map.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(map.UNTIL);
    const until = m ? `${m[1]}-${m[2]}-${m[3]}` : '';
    if (!isValidDateStr(until)) return null;
    rule.until = until;
  } else if (map.COUNT) {
    rule.count = intIn(map.COUNT, 1, MAX_COUNT);
    if (!rule.count) return null;
  }
  return normalizeRepeatRule(rule, start);
}

/** 음력 반복도 쓰는 RRULE — AI 명령 지시문용('FREQ=YEARLY;RSCALE=KOREAN;BYMONTH=3;BYMONTHDAY=5'), 나타낼 수 없으면 null */
export function toRRuleWithLunar(raw, start) {
  const rule = ruleAt(raw, start);
  if (!rule || !hasAnchors(rule)) return null;
  if (rule.by !== 'lunar') return toRRule(rule, start);
  const parts = ['FREQ=YEARLY', 'RSCALE=KOREAN'];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  parts.push(`BYMONTH=${rule.lmonth}`, `BYMONTHDAY=${rule.lday}`);
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  else if (rule.until) parts.push(`UNTIL=${icsDate(rule.until)}`);
  return parts.join(';');
}
