/**
 * 휴대폰 캘린더로 보내기 (I-069) — 일정을 iCalendar(.ics) 파일로 만든다. 삼성 캘린더 등에서 파일을 열면 일정이 들어간다.
 *
 *  - 앱이 어디로 보내지 않는다: 이 기기에서 파일을 만들어 내려받고, 사용자가 연다(거래 CSV 내보내기와 같다).
 *  - 한 번 옮기는 것이다 — 여기서 고친 내용은 휴대폰 캘린더에 따라가지 않는다. 같은 일정은 같은 UID라 다시 가져오면
 *    새로 고치는 앱도 있고(구글), 하나 더 넣는 앱도 있다.
 *  - 반복은 RRULE로, 지운 날은 EXDATE로 쓴다. RRULE로 쓸 수 없는 음력 반복은 날마다 따로 넣는다(가까운 것 몇 해치).
 *  - 하루 종일 일정(DATE)이라 시간대가 없다. 날짜 미정·숨긴 일정은 넣지 않는다.
 */
import { expandOccurrences, toRRule, normalizeRepeatRule, shiftDate, lastOccurrence, firstOccurrence, daysBetween } from './eventRepeat';
import { todayStr } from './dateUtils';
import { getCalendarEvents, getCalendarEventSkips, getCalendarEventTypes } from './dbManager';

const CRLF = '\r\n';
// 음력 반복을 따로 넣을 때 — 오늘 1년 전부터 이만큼까지
const LUNAR_EXPORT_LIMIT = 30;

const icsDate = s => s.replace(/-/g, '');

/** TEXT 값 이스케이프 — 백슬래시·세미콜론·쉼표·줄바꿈 */
export function escapeText(s) {
  return String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

const utf8Len = (ch) => {
  const c = ch.codePointAt(0);
  if (c < 0x80) return 1;
  if (c < 0x800) return 2;
  if (c < 0x10000) return 3;
  return 4;
};

/** 75바이트(UTF-8)마다 줄을 접는다 — 글자 가운데서 자르지 않는다 */
export function foldLine(line) {
  const out = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = utf8Len(ch);
    if (bytes + n > limit) {
      out.push(cur);
      cur = ' ';
      bytes = 1;
      limit = 75;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join(CRLF);
}

function stamp(now) {
  const p = n => String(n).padStart(2, '0');
  return `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}T${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}Z`;
}

function veventLines({ uid, from, to, ev, typeLabel, dtstamp, rrule, exdates }) {
  const end = to && to > from ? to : from;
  const lines = [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${icsDate(from)}`,
    `DTEND;VALUE=DATE:${icsDate(shiftDate(end, 1))}`, // 하루 종일 일정의 끝은 다음 날(포함하지 않음)
    `SUMMARY:${escapeText(ev.title)}`,
  ];
  if (ev.note) lines.push(`DESCRIPTION:${escapeText(ev.note)}`);
  if (typeLabel) lines.push(`CATEGORIES:${escapeText(typeLabel)}`);
  if (rrule) lines.push(`RRULE:${rrule}`);
  if (exdates?.length) lines.push(`EXDATE;VALUE=DATE:${exdates.map(icsDate).join(',')}`);
  lines.push('TRANSP:TRANSPARENT', 'END:VEVENT');
  return lines;
}

/**
 * 일정들을 .ics 글로 — events: 일정 목록(getCalendarEvents, 반복 일정은 한 번), skipsOf(id): 지운 날 목록,
 * typeLabel(value): 유형 이름. 반환 { text, count, skipped } — count: 넣은 일정 수, skipped: 날짜가 없어 뺀 수
 */
export function buildCalendarICS(events, { skipsOf = () => [], typeLabel = () => '', now = new Date(), today = todayStr() } = {}) {
  const dtstamp = stamp(now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//financial-ledger//calendar export//KO',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:가계부 일정',
  ];
  let count = 0;
  let skipped = 0;
  (events || []).forEach((ev) => {
    if (!ev || ev.is_hidden) return;
    if (!ev.date_from) { skipped++; return; }
    const uidBase = `ledger-event-${ev.id}@financial-ledger`;
    const label = typeLabel(ev.event_type);
    const rule = normalizeRepeatRule(ev.repeat_rule, ev.date_from);
    const skips = rule ? (skipsOf(ev.id) || []) : [];
    if (rule && rule.by === 'lunar') {
      // RRULE로 쓸 수 없다 — 반복마다 하나씩 (오늘 1년 전부터)
      const occ = expandOccurrences(ev, ev.date_from, '2050-12-31', new Set(skips))
        .filter(o => o.date_from >= shiftDate(today, -366))
        .slice(0, LUNAR_EXPORT_LIMIT);
      occ.forEach((o) => {
        lines.push(...veventLines({ uid: `ledger-event-${ev.id}-${icsDate(o.date_from)}@financial-ledger`, from: o.date_from, to: o.date_to, ev, typeLabel: label, dtstamp }));
      });
      if (occ.length) count++;
      return;
    }
    // 휴대폰 캘린더는 시작일을 첫 반복으로 센다 — 저장할 때 맞춰 두지만, 맞지 않는 일정이 있어도 첫 반복 날로 쓴다
    let from = ev.date_from;
    let to = ev.date_to;
    if (rule) {
      const first = firstOccurrence(rule, ev.date_from);
      if (!first) return;
      const span = to && to > from ? daysBetween(from, to) : 0;
      from = first;
      to = span ? shiftDate(first, span) : '';
    }
    lines.push(...veventLines({
      uid: uidBase, from, to, ev, typeLabel: label, dtstamp,
      rrule: rule ? toRRule(rule, ev.date_from) : null, exdates: skips,
    }));
    count++;
  });
  lines.push('END:VCALENDAR');
  return { text: lines.map(foldLine).join(CRLF) + CRLF, count, skipped };
}

/** 일정이 오늘이나 그 뒤에도 있는지 — 끝없는 반복은 늘 있다 */
function continuesFrom(ev, today) {
  const rule = normalizeRepeatRule(ev.repeat_rule, ev.date_from);
  if (!rule) return (ev.date_to && ev.date_to > ev.date_from ? ev.date_to : ev.date_from) >= today;
  const last = lastOccurrence(rule, ev.date_from);
  return !last || last >= today;
}

/**
 * 가계부의 일정을 .ics 글로 (설정 › 캘린더 › 휴대폰 캘린더) — upcomingOnly면 오늘이나 그 뒤에도 있는 일정만.
 * 반환은 buildCalendarICS와 같다
 */
export function buildLedgerICS(db, { upcomingOnly = true, today = todayStr(), now } = {}) {
  const labels = new Map(getCalendarEventTypes(db).map(t => [t.value, t.label]));
  const events = getCalendarEvents(db).filter(ev => !upcomingOnly || !ev.date_from || continuesFrom(ev, today));
  return buildCalendarICS(events, {
    skipsOf: id => getCalendarEventSkips(db, id),
    typeLabel: v => labels.get(v) || '',
    today,
    now,
  });
}

/** 파일 이름 — '가계부-일정-2026-12-01.ics' */
export const icsFileName = (prefix = '가계부-일정', today = todayStr()) => `${prefix}-${today}.ics`;
