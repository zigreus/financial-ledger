/**
 * AI 명령 — 캘린더 일정 (I-067 만들기, I-068 고치기·지우기·나라와 환율, I-070 반복 만들기·바꾸기·한 날 빼기).
 * 할 일 모양은 aiCommandShared 머리말.
 */
import { s, n, fail, eventWhen, sameFields, dayText } from './aiCommandShared';
import { normalizeName, isTripEvent } from './receiptAssistant';
import { eventChoices, eventLines } from './textEntry';
import {
  getCalendarEvents, getCalendarEventTypes, addCalendarEvent, updateCalendarEvent, deleteCalendarEvent,
  getCalendarEventLinkCounts, deleteCalendarEventForUndo, restoreDeletedCalendarEvent,
  getEventCountries, addEventCountry, updateEventCountry, deleteEventCountry,
  getCalendarEventSkips, skipCalendarEventOccurrence, unskipCalendarEventOccurrence, restoreCalendarEventSkips,
} from './dbManager';
import {
  fromRRule, toRRuleWithLunar, serializeRepeatRule, repeatRuleError, describeRepeat, firstOccurrence, sameRepeatPositions,
  isOccurrence, hasVisibleOther, expandOccurrences, normalizeRepeatRule, parseRepeatRule, periodStart,
} from './eventRepeat';
import { addDays, isValidDateStr, parseDateStr, todayStr } from './dateUtils';

const EVENT_TITLE_MAX = 40;
const EVENT_FIELDS = ['title', 'date_from', 'date_to', 'event_type', 'color', 'note'];
/** 일정 행이 기록한 모습 그대로인지 — 하루짜리의 끝나는 날은 비운 것과 같게 본다 */
const endOf = ev => (ev.date_to && ev.date_to !== ev.date_from ? ev.date_to : '');
export const sameEvent = (ev, row) => !!ev && !!row
  && sameFields({ ...ev, date_to: endOf(ev) }, { ...row, date_to: endOf(row) }, EVENT_FIELDS);
/**
 * 일정 행 전체가 그대로인지 — 고치기·지우기는 행을 통째로 쓰므로 숨김·반복도 본다(그사이 캘린더에서 숨기거나 반복으로 바꿨으면 덮지 않게)
 */
const sameEventRow = (ev, row) => sameEvent(ev, row)
  && Number(ev.is_hidden || 0) === Number(row.is_hidden || 0)
  && String(ev.repeat_rule || '') === String(row.repeat_rule || '');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysBetween = (a, b) => Math.round((parseDateStr(b) - parseDateStr(a)) / DAY_MS);

const eventById = (db, id, opts) => getCalendarEvents(db, opts).find(ev => ev.id === id) || null;

/** AI 명령 지시문에 보이는 일정 — 앞뒤 1년과 날짜 미정, 오늘과 가까운 30개 */
export const commandEvents = (db, today) => eventChoices(db, today, { pastDays: 365, aheadDays: 365, limit: 30 });

/** 반복 일정의 오늘이나 그 뒤 첫 반복 날 — 없으면 '' (지운 날은 뺀다) */
function nextOccurrence(db, ev, today) {
  const skips = new Set(getCalendarEventSkips(db, ev.id));
  const next = expandOccurrences({ ...ev, date_to: '' }, today, addDays(today, 3660), skips)[0];
  return next ? next.date_from : '';
}

/** 지시문 앞부분 — 일정 목록과 유형 키, 목록 중 반복 일정의 규칙(RRULE — 반복을 바꾸거나 끝낼 때 AI가 이어 쓴다) */
export function calendarPromptLines(db, today) {
  const events = commandEvents(db, today);
  // 읽을 수 있는 반복만 — 더 새 앱이 쓴 규칙을 잘못 이어 쓰지 않게
  const repeating = events.filter(ev => ev.date_from && toRRuleWithLunar(ev.repeat_rule, ev.date_from));
  return [
    `[일정 유형 키] ${getCalendarEventTypes(db).map(t => `${t.value}(${t.label})`).join(', ')}`,
    '[일정 목록 — 번호: 이름 (날짜, 유형)]',
    ...(events.length ? eventLines(db, events) : ['(없음)']),
    ...(repeating.length ? [
      '[반복 일정 — 번호: 반복 (RRULE), 다음 날]',
      ...repeating.map((ev) => {
        const next = nextOccurrence(db, ev, today);
        return `${ev.id}: ${describeRepeat(ev.repeat_rule, ev.date_from)} (${toRRuleWithLunar(ev.repeat_rule, ev.date_from)}), ${next ? `다음 ${next}` : '끝남'}`;
      }),
    ] : []),
  ];
}

const isNone = raw => /^(NONE|없음)$/i.test(s(raw));

/**
 * 말한 반복(changes.repeat) — 말하지 않았으면 null, 반복을 없애면 { rule: '' }, 아니면 { rule: 저장할 글 } | { error }.
 * RRULE로 받고(fromRRule — 이 앱이 나타낼 수 없는 반복이면 막는다), 비어 있는 기준은 start에서 읽는다
 */
function spokenRepeat(raw, start, end = '') {
  if (!s(raw)) return null;
  if (isNone(raw)) return { rule: '' };
  if (!start) return { error: '반복 일정은 시작일이 필요해요 — 언제부터인지 함께 말해 주세요' };
  const rule = fromRRule(s(raw), start);
  if (!rule) return { error: `이 반복(${s(raw)})은 말로 정할 수 없어요 — 캘린더에서 정해 주세요` };
  const err = repeatRuleError(rule, start, end);
  return err ? { error: err } : { rule: serializeRepeatRule(rule, start) };
}

/** 음력 반복인데 음력 달·날(BYMONTH·BYMONTHDAY)을 말하지 않았는지 — 그때는 시작일의 음력 날짜를 쓰므로 시작일이 꼭 있어야 한다 */
const lunarWithoutDay = raw => /RSCALE=(KOREAN|CHINESE|LUNAR|DANGI)/i.test(s(raw)) && !/BYMONTHDAY=/i.test(s(raw));

/** 반복이면 시작일을 첫 반복 날로(기간은 그대로) — 저장할 때와 같게(db/calendar), 화면에 보일 날짜·같은 일정 찾기가 맞게 */
function toFirstOccurrence(row) {
  if (!row.repeat_rule || !row.date_from) return row;
  const first = firstOccurrence(row.repeat_rule, row.date_from);
  if (!first || first === row.date_from) return row;
  const span = row.date_to ? daysBetween(row.date_from, row.date_to) : 0;
  return { ...row, date_from: first, date_to: row.date_to ? addDays(first, span) : '' };
}

/** 저장된 일정 행 그대로 — 되돌리기가 견줄 모습(저장하며 시작일을 맞췄을 수 있다) */
function storedRow(db, id) {
  const ev = eventById(db, id, { includeHidden: true });
  if (!ev) return null;
  const { countries, ...row } = ev; // eslint-disable-line no-unused-vars
  return row;
}

const typeOf = (db, key) => {
  const types = getCalendarEventTypes(db);
  return types.find(t => t.value === key) || types.find(t => t.label === key) || null;
};

/** 고를 일정 — target.event_id, 숨기지 않은 일정만 */
function targetEvent(db, a) {
  const id = Math.round(n(a.target?.event_id));
  return id > 0 ? eventById(db, id) : null;
}
const NO_EVENT = '어느 일정인지 찾지 못했어요 — 일정 이름을 함께 말해 주세요';

/** 이름·날짜 검사 → { title, from, to } | { error } */
function eventDates(from, to) {
  if (from && !isValidDateStr(from)) return { error: `날짜(${from})를 알 수 없어요` };
  if (to && !isValidDateStr(to)) return { error: `날짜(${to})를 알 수 없어요` };
  if (to && !from) return { error: '시작일을 알 수 없어요 — 시작하는 날을 함께 말해 주세요' };
  if (to && to < from) return { error: '끝나는 날이 시작일보다 앞이에요' };
  return { from, to: to === from ? '' : to };
}

const sameNameEvents = (db, title, exceptId = null) => getCalendarEvents(db, { includeHidden: true })
  .filter(ev => ev.id !== exceptId && normalizeName(ev.title) === normalizeName(title));

// ── 일정 만들기 (I-067) ───────────────────────────────────────────

/**
 * 이름·시작일·끝나는 날·유형. 날짜는 캘린더 화면과 같은 규칙으로 검사하고(끝나는 날만 있거나 시작일보다 앞이면 막음),
 * 모르는 유형은 '일상'(general)으로. 같은 이름·날짜의 일정이 이미 있으면 막고, 이름만 같은 것이 있으면 확인받는다.
 * 나라·환율은 event_country로 — 여행 유형이면 함께 말하라고 알린다
 */
function planEventAdd(db, a, step, today = todayStr()) {
  const title = s(a.setting?.name).slice(0, EVENT_TITLE_MAX).trim();
  if (!title) return fail(step, '일정 이름을 알 수 없어요 — 무슨 일정인지 함께 말해 주세요');
  const named = { ...step, title: `일정 '${title}' 만들기` };
  const dates = eventDates(s(a.changes?.date), s(a.changes?.date_to));
  if (dates.error) return fail(named, dates.error);
  const types = getCalendarEventTypes(db);
  const type = typeOf(db, s(a.setting?.key)) || types.find(t => t.value === 'general') || types[0];
  if (!type) return fail(named, '일정 유형을 찾지 못했어요');
  // 반복(I-070) — 날짜 없이 '매주 화요일'만 말했으면 오늘부터 센다. 음력 달·날(BYMONTH·BYMONTHDAY)을 말했으면 그것이 기준이라
  // AI가 센 양력 날짜가 하루 틀려도 오늘부터 세어 맞는 날에 둔다(지난 날짜를 말했으면 그날부터)
  const raw = s(a.changes?.repeat);
  const repeats = !!raw && !isNone(raw);
  if (repeats && lunarWithoutDay(raw) && !dates.from) return fail(named, '음력 몇 월 며칠인지 함께 말해 주세요');
  const lunarDay = repeats && /RSCALE=/i.test(raw) && !lunarWithoutDay(raw);
  const start = !repeats ? dates.from
    : lunarDay ? (dates.from && dates.from < today ? dates.from : today)
      : dates.from || today;
  const span = dates.to ? daysBetween(dates.from, dates.to) : 0;
  const end = span ? addDays(start, span) : '';
  const repeat = repeats ? spokenRepeat(raw, start, end) : null;
  if (repeat?.error) return fail(named, repeat.error);
  const row = repeat?.rule
    ? toFirstOccurrence({ title, date_from: start, date_to: end, event_type: type.value, repeat_rule: repeat.rule })
    : { title, date_from: dates.from, date_to: dates.to, event_type: type.value };
  const sameName = sameNameEvents(db, title);
  // 같은 일정 — 반복이면 같은 반복 자리에서 그 날이 이미 반복하는 것, 아니면 같은 날짜의 반복 없는 것
  const duplicate = sameName.find(ev => (row.repeat_rule
    ? !!s(ev.repeat_rule) && sameRepeatPositions(ev.repeat_rule, row.repeat_rule, ev.date_from, row.date_from)
      && isOccurrence(ev.repeat_rule, ev.date_from, row.date_from)
    : !s(ev.repeat_rule) && (ev.date_from || '') === row.date_from && endOf(ev) === endOf(row)));
  if (duplicate) return fail(named, row.repeat_rule ? '같은 이름·반복의 일정이 이미 있어요' : '같은 이름·날짜의 일정이 이미 있어요');
  const when = eventWhen(row, today);
  const lines = [`${when} · ${type.label}`];
  if (row.repeat_rule) lines.push(`🔁 ${describeRepeat(row.repeat_rule, row.date_from)}`);
  const warnings = [];
  // 여행이면 함께 말한 나라·통화·환율도 (setting.parent 나라, setting.value 통화, changes.rate 환율)
  const currency = s(a.setting?.value).toUpperCase();
  let country = null;
  if (/^[A-Z]{3}$/.test(currency) && currency !== 'KRW') {
    const rate = Math.max(0, Math.round(n(a.changes?.rate) * 10000) / 10000);
    if (type.is_trip_type) {
      country = { country: s(a.setting?.parent).slice(0, 20) || currency, currency, exchange_rate: rate };
      lines.push(`${country.country}(${currency}) ${rate > 0 ? `1 ${currency} = ${rate}원` : '환율 없음 — 그 통화 결제의 원화 금액은 직접 넣어야 해요'}`);
    } else {
      warnings.push(`여행 유형이 아니라 ${currency} 통화는 넣지 않아요`);
    }
  } else if (type.is_trip_type) {
    lines.push('나라·환율은 함께 말하거나 캘린더에서 이 일정을 열어 더할 수 있어요');
  }
  const out = { ...step, title: `일정 만들기 — ${title} ${when}${row.repeat_rule ? '부터 반복' : ''}`, lines, warnings, data: { row, country } };
  // 이름만 같은 일정이 있으면 바로 만들지 않고 보여 준다 — 그 일정에서 쓴 돈을 말한 것을 일정 만들기로 읽었을 수 있다
  if (sameName.length) {
    const other = sameName[0];
    out.warnings = [...warnings, `같은 이름의 일정이 이미 있어요 — ${eventWhen({ date_from: other.date_from || '', date_to: endOf(other) }, today)}`];
    out.auto = false;
  }
  return out;
}

// ── 일정 고치기 ──────────────────────────────────────────────────

/**
 * 이름(setting.name)·날짜(changes.date·date_to — 날짜를 말하면 둘 다)·유형(setting.key). 말하지 않은 것은 그대로.
 * 그 일정에 넣은 거래가 있으면 바로 하지 않고 확인받는다(날짜를 옮기면 거래 날짜와 어긋날 수 있다)
 */
function planEventUpdate(db, a, step, today = todayStr()) {
  const ev = targetEvent(db, a);
  if (!ev) return fail(step, NO_EVENT);
  // 일정 행 전체를 바탕으로 — 말로 바꾸지 않는 칸(색·메모·숨김, 앞으로 늘어날 칸)은 그대로 넘긴다
  const before = { ...ev };
  delete before.countries;
  const after = { ...before, date_from: before.date_from || '', date_to: endOf(before) };
  const labels = [];
  const name = s(a.setting?.name).slice(0, EVENT_TITLE_MAX).trim();
  if (name && name !== ev.title) { after.title = name; labels.push(`이름 '${name}'`); }
  let from = s(a.changes?.date);
  let to = s(a.changes?.date_to);
  let repeatRaw = s(a.changes?.repeat);
  const removing = isNone(repeatRaw);
  const wasRepeating = !!s(ev.repeat_rule);
  if (wasRepeating && !removing && (from || to)) {
    // 반복 일정의 날짜는 '이 일정만·이후·모두' 중에서 골라 옮겨야 한다 — 캘린더에서. 다만 AI가 채워 보낸 날짜는 알아듣는다:
    // 끝나는 날만 말했으면 '그날까지'(수영은 이번 달까지만), 새·지금 반복의 날을 말했으면 첫 반복 날을 적은 것
    const nextRule = repeatRaw ? fromRRule(repeatRaw, ev.date_from) : ev.repeat_rule;
    if (!from && to && !repeatRaw && isValidDateStr(to)) {
      repeatRaw = toRRuleWithLunar({ ...normalizeRepeatRule(ev.repeat_rule, ev.date_from), until: to, count: 0 }, ev.date_from);
    } else if (!(from && (!to || to === from) && nextRule && (from === ev.date_from || isOccurrence(nextRule, ev.date_from, from)))) {
      return fail(step, '반복 일정의 날짜는 캘린더에서 바꿔 주세요 (이 일정만·이후·모두 중에서 고를 수 있어요)');
    }
    from = '';
    to = '';
  }
  let shortened = false;
  if (from || to) {
    // 시작일만 말했으면 기간을 그대로 두고 옮긴다 — 4일짜리 여행을 하루로 줄이지 않게
    const length = after.date_from && after.date_to ? daysBetween(after.date_from, after.date_to) : 0;
    const end = from ? to || (length > 0 && isValidDateStr(from) ? addDays(from, length) : '') : to || after.date_to;
    const dates = eventDates(from || after.date_from, end);
    if (dates.error) return fail(step, dates.error);
    if (dates.from !== after.date_from || dates.to !== after.date_to) {
      shortened = (dates.to ? daysBetween(dates.from, dates.to) : 0) < length;
      after.date_from = dates.from;
      after.date_to = dates.to;
      labels.push(`날짜 ${eventWhen(after, today)}`);
    }
  }
  const key = s(a.setting?.key);
  if (key) {
    const type = typeOf(db, key);
    if (!type) return fail(step, `'${key}' 일정 유형이 없어요`);
    if (type.value !== after.event_type) { after.event_type = type.value; labels.push(`유형 ${type.label}`); }
  }
  // 반복(I-070) — 반복 일정 전체의 규칙을 바꾸거나 끝내거나 없앤다, 반복 없는 일정을 반복으로
  const repeat = spokenRepeat(repeatRaw, after.date_from, after.date_to);
  if (repeat?.error) return fail(step, repeat.error);
  const skips = getCalendarEventSkips(db, ev.id);
  let clearSkips = false;
  let movesSeries = false;
  let collapses = false;
  if (repeat && repeat.rule !== s(before.repeat_rule) && (repeat.rule || wasRepeating)) {
    after.repeat_rule = repeat.rule;
    if (!repeat.rule) {
      // 반복 없애기 — 하루 일정으로. 날짜를 말하지 않았으면 처음 보이는 반복 날에(따로 뺀 날에 남기지 않게)
      if (!(s(a.changes?.date) || s(a.changes?.date_to))) {
        const first = expandOccurrences(before, before.date_from, '2200-01-01', new Set(skips))[0];
        if (first) { after.date_from = first.date_from; after.date_to = first.date_to; }
      }
      collapses = hasVisibleOther(before.repeat_rule, before.date_from, after.date_from, skips);
      labels.push('반복 없애기');
    } else {
      labels.push(`반복 ${describeRepeat(repeat.rule, after.date_from)}`);
      movesSeries = wasRepeating && !sameRepeatPositions(before.repeat_rule, repeat.rule, before.date_from, after.date_from);
      if (movesSeries) {
        // 캘린더의 '모든 반복 일정'과 같게 — 원래 시작일이 든 주·달·해부터 새 규칙으로 센다(매일은 시작일 그대로).
        // 따로 지운 날은 새 자리와 맞지 않아 비운다(되돌리면 다시 적는다)
        const span = after.date_to ? daysBetween(after.date_from, after.date_to) : 0;
        const fromDate = parseRepeatRule(repeat.rule)?.freq === 'daily' ? before.date_from : periodStart(repeat.rule, before.date_from);
        after.date_from = fromDate;
        after.date_to = after.date_to ? addDays(fromDate, span) : '';
        clearSkips = skips.length > 0;
      } else if (!hasVisibleOther(repeat.rule, after.date_from, '', skips)) {
        return fail(step, '남는 반복이 모두 따로 지운 날이에요 — 횟수나 종료일을 늘려 주세요');
      }
      Object.assign(after, toFirstOccurrence(after));
      if (!wasRepeating && after.date_from !== before.date_from) labels.push(`날짜 ${eventWhen(after, today)}`);
    }
  }
  if (!labels.length) return fail({ ...step, title: `일정 '${ev.title}' 고치기` }, '무엇을 바꿀지 알 수 없어요 (이미 그 값일 수 있어요)');
  if (sameNameEvents(db, after.title, ev.id).some(x => (x.date_from || '') === after.date_from && endOf(x) === after.date_to)) {
    return fail(step, '같은 이름·날짜의 일정이 이미 있어요');
  }
  const { txCount } = getCalendarEventLinkCounts(db, ev.id);
  const typeLabel = typeOf(db, after.event_type)?.label || '';
  const repeatText = r => (s(r.repeat_rule) ? ` · 🔁 ${describeRepeat(r.repeat_rule, r.date_from)}` : '');
  const lines = [
    `지금: ${ev.title} ${eventWhen(before, today)}${repeatText(before)}`,
    `바꾼 뒤: ${after.title} ${eventWhen(after, today)}${typeLabel ? ` · ${typeLabel}` : ''}${repeatText(after)}`,
  ];
  if (txCount) lines.push(`이 일정에 넣은 거래 ${txCount}건은 그대로 이 일정에 있어요`);
  if (shortened) lines.push('일정 기간이 짧아져요');
  if (movesSeries) lines.push('지난 반복 날도 새 반복대로 바뀌어요');
  if (clearSkips) lines.push(`따로 뺀 날 ${skips.length}개는 다시 보여요`);
  if (collapses) lines.push(`하루 일정이 되어 ${eventWhen(after, today)}만 남고, 다른 반복 날은 달력에서 사라져요`);
  // 잃는 것이 있으면 확인받는다 — 거래가 걸린 일정, 기간이 주는 것, 반복 자리를 바꾸는 것(지난 날도 바뀜), 반복을 없애는 것
  return {
    ...step, title: `일정 고치기 — ${ev.title}: ${labels.join(', ')}`, lines,
    auto: step.auto && !txCount && !shortened && !movesSeries && !clearSkips && !collapses,
    data: { id: ev.id, before, after, clearSkips },
  };
}

function runEventUpdate(db, d) {
  if (!sameEventRow(eventById(db, d.id, { includeHidden: true }), d.before)) return null;
  // 그사이 캘린더에서 더 뺀 날 때문에 남는 반복이 없게 되면 하지 않는다 (updateCalendarEvent가 막는 것 — 실행 전체를 깨지 않게)
  if (d.after.repeat_rule && !d.clearSkips && !hasVisibleOther(d.after.repeat_rule, d.after.date_from, '', getCalendarEventSkips(db, d.id))) return null;
  // 비우는 지운 날은 되돌리기에 남긴다 — 반복을 없애도 지운 날은 지워진다(updateCalendarEvent)
  const dropsSkips = d.clearSkips || (!!s(d.before.repeat_rule) && !s(d.after.repeat_rule));
  const skips = dropsSkips ? getCalendarEventSkips(db, d.id) : [];
  updateCalendarEvent(db, d.id, d.after, { clearSkips: !!d.clearSkips });
  // 저장하며 시작일을 첫 반복 날로 맞췄을 수 있다 — 되돌리기는 저장된 모습과 견준다
  return { id: d.id, before: d.before, after: storedRow(db, d.id), skips };
}

function undoEventUpdate(db, r) {
  if (!sameEventRow(eventById(db, r.id, { includeHidden: true }), r.after)) return false;
  // 되돌린 뒤 남는 반복이 모두 뺀 날이 되면(그사이 캘린더에서 더 뺐으면) 그대로 둔다 — 되돌리기 전체를 깨지 않게
  const skipsAfter = [...getCalendarEventSkips(db, r.id), ...(r.skips || [])];
  if (s(r.before.repeat_rule) && !hasVisibleOther(r.before.repeat_rule, r.before.date_from, '', skipsAfter)) return false;
  updateCalendarEvent(db, r.id, r.before);
  if (r.skips?.length) restoreCalendarEventSkips(db, r.id, r.skips);
  return true;
}

// ── 반복 일정의 한 날 빼기 (I-070) ────────────────────────────────

/**
 * "다음 주 수영은 쉬어" — 반복 중 그날만 뺀다(캘린더의 '이 일정만 삭제'). 다른 날이 남을 때만.
 * 여러 날짜 일정은 그 반복 기간 안의 아무 날을 말해도 그 반복을 뺀다
 */
function planEventSkip(db, a, step, today = todayStr()) {
  const ev = targetEvent(db, a);
  if (!ev) return fail(step, NO_EVENT);
  const named = { ...step, title: `${ev.title} — 한 날 빼기` };
  if (!s(ev.repeat_rule)) return fail(named, `'${ev.title}'은(는) 반복 일정이 아니에요 — 일정을 지우려면 "지워 줘"라고 말해 주세요`);
  const said = s(a.changes?.date);
  if (!isValidDateStr(said)) return fail(named, '어느 날을 뺄지 알 수 없어요 — 날짜를 함께 말해 주세요');
  const occurrence = expandOccurrences(ev, said, said, new Set())[0];
  if (!occurrence) return fail(named, `${dayText(said, today)}은(는) 이 일정이 반복하는 날이 아니에요`);
  const date = occurrence.date_from;
  const skips = getCalendarEventSkips(db, ev.id);
  if (skips.includes(date)) return fail(named, `${dayText(date, today)}은(는) 이미 뺀 날이에요`);
  if (!hasVisibleOther(ev.repeat_rule, ev.date_from, date, skips)) return fail(named, '남은 반복이 이 날뿐이에요 — 일정을 지우려면 "지워 줘"라고 말해 주세요');
  return {
    ...step,
    title: `${ev.title} — ${eventWhen(occurrence, today)}만 빼기`,
    lines: [`🔁 ${describeRepeat(ev.repeat_rule, ev.date_from)} — 다른 날은 그대로예요`],
    data: { id: ev.id, date, before: storedRow(db, ev.id) },
  };
}

function runEventSkip(db, d) {
  const ev = eventById(db, d.id, { includeHidden: true });
  if (!sameEventRow(ev, d.before)) return null;
  const skips = getCalendarEventSkips(db, d.id);
  // 이미 뺐거나, 그사이 캘린더에서 다른 날을 다 빼 이것만 남았으면 하지 않는다
  if (skips.includes(d.date) || !hasVisibleOther(ev.repeat_rule, ev.date_from, d.date, skips)) return null;
  skipCalendarEventOccurrence(db, d.id, d.date);
  return { id: d.id, date: d.date };
}

// ── 일정 지우기 ──────────────────────────────────────────────────

/** 지우기 — 늘 확인받는다. 환전·정산 기록이 있으면 되살릴 수 없어 캘린더에서 지우라고 막는다 */
function planEventDelete(db, a, step, today = todayStr()) {
  const ev = targetEvent(db, a);
  if (!ev) return fail(step, NO_EVENT);
  const c = getCalendarEventLinkCounts(db, ev.id);
  const named = { ...step, title: `일정 지우기 — ${ev.title}` };
  if (c.flowCount || c.splitPeople || c.splitPayments || c.splitTxSettings) return fail(named, '환전·정산 기록이 있는 일정은 캘린더에서 지워 주세요');
  const lines = [`${ev.title} ${eventWhen(ev, today)}`];
  if (s(ev.repeat_rule)) lines.push('반복 일정 전체를 지워요 — 한 날만 지우려면 캘린더에서');
  if (c.txCount) lines.push(`이 일정에 넣은 거래 ${c.txCount}건은 남기고 일정 연결만 풀어요`);
  if ((ev.countries || []).length) lines.push(`나라·환율 ${ev.countries.length}개도 함께 지워요`);
  return { ...named, lines, data: { id: ev.id, before: ev } };
}

function runEventDelete(db, d) {
  if (!sameEventRow(eventById(db, d.id, { includeHidden: true }), d.before)) return null;
  const undo = deleteCalendarEventForUndo(db, d.id);
  return undo ? { undo } : null;
}

// ── 일정의 나라·환율 ─────────────────────────────────────────────

/**
 * 여행 유형 일정에 나라·통화·환율을 더하거나 그 통화의 환율을 바꾼다 — setting.name 나라, setting.value 통화(ISO), changes.rate 환율.
 * 이미 넣은 거래의 원화 금액은 바꾸지 않는다(입력 창과 같다)
 */
function planEventCountry(db, a, step) {
  const ev = targetEvent(db, a);
  if (!ev) return fail(step, NO_EVENT);
  if (!isTripEvent(db, ev)) return fail(step, `'${ev.title}'은(는) 여행 유형 일정이 아니에요 — 나라·환율은 여행 일정에만 넣을 수 있어요`);
  const currency = s(a.setting?.value).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || currency === 'KRW') return fail(step, '어느 통화인지 알 수 없어요 (예: JPY, USD)');
  const rawRate = n(a.changes?.rate);
  if (rawRate < 0) return fail(step, `환율(${a.changes?.rate})을 확인해 주세요`);
  const rate = Math.round(rawRate * 10000) / 10000;
  const existing = (ev.countries || []).find(c => String(c.currency).trim().toUpperCase() === currency);
  const country = s(a.setting?.name).slice(0, 20) || existing?.country || currency;
  const rateText = r => (r > 0 ? `1 ${currency} = ${r}원` : '환율 없음');
  if (existing) {
    const after = { country, currency, exchange_rate: rate > 0 ? rate : existing.exchange_rate };
    if (after.country === existing.country && after.exchange_rate === existing.exchange_rate) {
      return fail({ ...step, title: `${ev.title} — ${country}(${currency})` }, '이미 그렇게 되어 있어요');
    }
    return {
      ...step,
      title: `${ev.title} — ${country}(${currency}) ${rateText(after.exchange_rate)}`,
      lines: [`지금: ${existing.country} ${rateText(existing.exchange_rate)}`, '이미 넣은 거래의 원화 금액은 그대로예요'],
      data: { mode: 'update', eventId: ev.id, id: existing.id, before: { country: existing.country, currency: existing.currency, exchange_rate: existing.exchange_rate }, after },
    };
  }
  return {
    ...step,
    title: `${ev.title}에 ${country}(${currency}) 더하기 — ${rateText(rate)}`,
    lines: rate > 0 ? [] : ['환율이 없으면 그 통화 결제의 원화 금액은 직접 넣어야 해요'],
    data: { mode: 'add', eventId: ev.id, after: { country, currency, exchange_rate: rate } },
  };
}

const COUNTRY_FIELDS = ['country', 'currency', 'exchange_rate'];
const countryById = (db, eventId, id) => getEventCountries(db, eventId).find(c => c.id === id) || null;

function runEventCountry(db, d) {
  if (!eventById(db, d.eventId, { includeHidden: true })) return null;
  const { country, currency, exchange_rate: rate } = d.after;
  if (d.mode === 'add') {
    if (getEventCountries(db, d.eventId).some(c => String(c.currency).toUpperCase() === currency)) return null;
    return { mode: 'add', eventId: d.eventId, id: addEventCountry(db, d.eventId, country, currency, rate), after: d.after };
  }
  if (!sameFields(countryById(db, d.eventId, d.id), d.before, COUNTRY_FIELDS)) return null;
  updateEventCountry(db, d.id, country, currency, rate);
  return { mode: 'update', eventId: d.eventId, id: d.id, before: d.before, after: d.after };
}

function undoEventCountry(db, r) {
  if (!sameFields(countryById(db, r.eventId, r.id), r.after, COUNTRY_FIELDS)) return false;
  if (r.mode === 'add') deleteEventCountry(db, r.id);
  else updateEventCountry(db, r.id, r.before.country, r.before.currency, r.before.exchange_rate);
  return true;
}

export const CALENDAR_ACTIONS = {
  event_add: {
    auto: true,
    help: '- event_add: 캘린더에 일정 만들기 (setting.name 일정 이름 — 말한 대로 짧게, changes.date 시작일, changes.date_to 끝나는 날(하루짜리면 빈 문자열), setting.key 일정 유형 키 — 맞는 유형이 없으면 general. 해외여행이면 setting.parent 나라, setting.value 통화 ISO 코드, changes.rate 환율도. 반복하면 changes.repeat에 RRULE, changes.date는 첫 반복 날)',
    plan: planEventAdd,
    run: (db, d) => {
      const id = addCalendarEvent(db, d.row);
      if (d.country) addEventCountry(db, id, d.country.country, d.country.currency, d.country.exchange_rate);
      return { id, row: storedRow(db, id), country: d.country || null };
    },
    // 만든 그대로이고 아직 아무것도 붙지 않았을 때만 지운다 — 그사이 고쳤거나(이름·날짜·유형·숨김·반복·뺀 날·나라) 거래·환전·정산을 붙였으면 그대로
    undo: (db, r) => {
      const ev = eventById(db, r.id, { includeHidden: true });
      const links = ev ? getCalendarEventLinkCounts(db, r.id) : null;
      const countries = ev ? ev.countries || [] : [];
      const sameCountries = r.country
        ? countries.length === 1 && sameFields(countries[0], r.country, COUNTRY_FIELDS)
        : countries.length === 0;
      const ok = !!ev && sameEvent(ev, r.row) && !ev.is_hidden && sameCountries
        && String(ev.repeat_rule || '') === String(r.row?.repeat_rule || '') && !getCalendarEventSkips(db, r.id).length
        && links.txCount === 0 && links.flowCount === 0 && links.splitPeople === 0 && links.splitPayments === 0;
      if (ok) deleteCalendarEvent(db, r.id);
      return ok;
    },
  },
  event_update: {
    auto: true,
    help: '- event_update: 일정 고치기 (target.event_id 일정 목록의 번호, 바꿀 것만: setting.name 새 이름, changes.date·changes.date_to 새 날짜 — 날짜를 바꾸면 둘 다 적는다(반복 일정의 날짜는 못 바꾼다), setting.key 새 유형 키, changes.repeat 반복 일정 전체의 새 반복 — [반복 일정]의 RRULE에서 고친 전체, 끝낼 때("이번 달까지만", "그만")는 COUNT 대신 UNTIL=마지막 날, NONE은 "반복 말고 하루 일정으로"라고 할 때만)',
    plan: planEventUpdate,
    run: runEventUpdate,
    undo: undoEventUpdate,
  },
  event_skip: {
    auto: true,
    help: '- event_skip: 반복 일정의 한 날만 빼기 — "다음 주 수영은 쉬어", "이번 달 모임은 취소" (target.event_id, changes.date 뺄 그 반복의 날짜 — 여러 날 일정이면 그 기간의 아무 날)',
    plan: planEventSkip,
    run: runEventSkip,
    undo: (db, r) => unskipCalendarEventOccurrence(db, r.id, r.date),
  },
  event_delete: {
    auto: false,
    help: '- event_delete: 일정 지우기 (target.event_id)',
    plan: planEventDelete,
    run: runEventDelete,
    undo: (db, r) => !!restoreDeletedCalendarEvent(db, r.undo),
  },
  event_country: {
    auto: true,
    help: '- event_country: 여행 일정의 나라·통화·환율 넣기·바꾸기 (target.event_id, setting.name 나라 이름, setting.value 통화 ISO 코드, changes.rate 외화 1단위의 원화 환율 — 모르면 0)',
    plan: planEventCountry,
    run: runEventCountry,
    undo: undoEventCountry,
  },
};
