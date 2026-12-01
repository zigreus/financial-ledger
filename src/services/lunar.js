/**
 * 음력 ↔ 양력 (I-069) — 음력 반복 일정(생일·제사 등)에 쓴다. 표는 data/lunarTable.js(음력 1950~2049년).
 * 날짜 계산은 UTC 날짜 번호로 한다 — 예전 서머타임(1987~88년)에 하루가 밀리지 않게.
 */
import { LUNAR_FIRST_YEAR, LUNAR_TABLE } from '../data/lunarTable';

const DAY_MS = 86400000;
const dayNum = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
function fromDayNum(n) {
  const d = new Date(n * DAY_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export const LUNAR_LAST_YEAR = LUNAR_FIRST_YEAR + LUNAR_TABLE.length - 1;

/** 음력 그해의 정보 — { start: 설날의 날짜 번호, leap: 윤달(없으면 0), months: [{ month, leap, days }] }. 표 밖이면 null */
function yearInfo(year) {
  const v = LUNAR_TABLE[year - LUNAR_FIRST_YEAR];
  if (v === undefined) return null;
  const leap = (v >> 13) & 15;
  const bits = v & 0x1fff;
  const months = [];
  let i = 0;
  for (let m = 1; m <= 12; m++) {
    months.push({ month: m, leap: false, days: (bits >> i++) & 1 ? 30 : 29 });
    if (m === leap) months.push({ month: m, leap: true, days: (bits >> i++) & 1 ? 30 : 29 });
  }
  return { start: dayNum(year, 1, 1) + (v >> 17), leap, months };
}

/** 음력 그달의 날 수(29·30) — 그런 달이 없으면(윤달이 아닌 해의 윤달, 표 밖) 0 */
export function lunarMonthDays(year, month, leap = false) {
  const info = yearInfo(year);
  const m = info?.months.find(x => x.month === month && x.leap === !!leap);
  return m ? m.days : 0;
}

/** 음력 날짜 → 양력 'YYYY-MM-DD'. 없는 날짜(30일이 없는 달의 30일, 없는 윤달, 표 밖)면 null */
export function lunarToSolar(year, month, day, leap = false) {
  const info = yearInfo(year);
  if (!info || !Number.isInteger(day) || day < 1) return null;
  let n = info.start;
  for (const m of info.months) {
    if (m.month === month && m.leap === !!leap) return day <= m.days ? fromDayNum(n + day - 1) : null;
    n += m.days;
  }
  return null;
}

/** 양력 'YYYY-MM-DD' → 음력 { year, month, day, leap }. 표 밖이면 null */
export function solarToLunar(dateStr) {
  const [y, mo, d] = String(dateStr || '').split('-').map(Number);
  if (!y || !mo || !d) return null;
  const n = dayNum(y, mo, d);
  let info = yearInfo(y);
  let year = y;
  // 설날 앞이면 지난 음력 해 — 표의 다음 해가 없어도(2050년 1월 초) 지난 해로 본다
  if (!info || n < info.start) { year = y - 1; info = yearInfo(year); }
  if (!info || n < info.start) return null;
  let start = info.start;
  for (const m of info.months) {
    if (n < start + m.days) return { year, month: m.month, day: n - start + 1, leap: m.leap };
    start += m.days;
  }
  return null; // 다음 해 설날 뒤 — 표의 마지막 해를 넘었다
}
