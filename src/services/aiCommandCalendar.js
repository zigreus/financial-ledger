/**
 * AI 명령 — 캘린더 일정 (I-067 만들기, I-068 고치기·지우기·나라와 환율). 할 일 모양은 aiCommandShared 머리말.
 */
import { s, n, fail, eventWhen, sameFields } from './aiCommandShared';
import { normalizeName, isTripEvent } from './receiptAssistant';
import { eventChoices, eventLines } from './textEntry';
import {
  getCalendarEvents, getCalendarEventTypes, addCalendarEvent, updateCalendarEvent, deleteCalendarEvent,
  getCalendarEventLinkCounts, deleteCalendarEventForUndo, restoreDeletedCalendarEvent,
  getEventCountries, addEventCountry, updateEventCountry, deleteEventCountry,
} from './dbManager';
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

/** 지시문 앞부분 — 일정 목록과 유형 키 */
export function calendarPromptLines(db, today) {
  const events = commandEvents(db, today);
  return [
    `[일정 유형 키] ${getCalendarEventTypes(db).map(t => `${t.value}(${t.label})`).join(', ')}`,
    '[일정 목록 — 번호: 이름 (날짜, 유형)]',
    ...(events.length ? eventLines(db, events) : ['(없음)']),
  ];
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
  const row = { title, date_from: dates.from, date_to: dates.to, event_type: type.value };
  const sameName = sameNameEvents(db, title);
  if (sameName.some(ev => (ev.date_from || '') === dates.from && endOf(ev) === dates.to)) return fail(named, '같은 이름·날짜의 일정이 이미 있어요');
  const when = eventWhen(row, today);
  const lines = [`${when} · ${type.label}`];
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
  const out = { ...step, title: `일정 만들기 — ${title} ${when}`, lines, warnings, data: { row, country } };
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
  const from = s(a.changes?.date);
  const to = s(a.changes?.date_to);
  // 반복 일정은 '이 일정만·이후·모두' 중에서 골라 옮겨야 한다 — 캘린더에서
  if ((from || to) && s(ev.repeat_rule)) return fail(step, '반복 일정의 날짜는 캘린더에서 바꿔 주세요 (이 일정만·이후·모두 중에서 고를 수 있어요)');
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
  if (!labels.length) return fail({ ...step, title: `일정 '${ev.title}' 고치기` }, '무엇을 바꿀지 알 수 없어요 (이미 그 값일 수 있어요)');
  if (sameNameEvents(db, after.title, ev.id).some(x => (x.date_from || '') === after.date_from && endOf(x) === after.date_to)) {
    return fail(step, '같은 이름·날짜의 일정이 이미 있어요');
  }
  const { txCount } = getCalendarEventLinkCounts(db, ev.id);
  const typeLabel = typeOf(db, after.event_type)?.label || '';
  const lines = [`지금: ${ev.title} ${eventWhen(before, today)}`, `바꾼 뒤: ${after.title} ${eventWhen(after, today)}${typeLabel ? ` · ${typeLabel}` : ''}`];
  if (txCount) lines.push(`이 일정에 넣은 거래 ${txCount}건은 그대로 이 일정에 있어요`);
  if (shortened) lines.push('일정 기간이 짧아져요');
  return {
    ...step, title: `일정 고치기 — ${ev.title}: ${labels.join(', ')}`, lines, auto: step.auto && !txCount && !shortened,
    data: { id: ev.id, before, after },
  };
}

function runEventUpdate(db, d) {
  if (!sameEventRow(eventById(db, d.id, { includeHidden: true }), d.before)) return null;
  updateCalendarEvent(db, d.id, d.after);
  return { id: d.id, before: d.before, after: d.after };
}

function undoEventUpdate(db, r) {
  if (!sameEventRow(eventById(db, r.id, { includeHidden: true }), r.after)) return false;
  updateCalendarEvent(db, r.id, r.before);
  return true;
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
    help: '- event_add: 캘린더에 일정 만들기 (setting.name 일정 이름 — 말한 대로 짧게, changes.date 시작일, changes.date_to 끝나는 날(하루짜리면 빈 문자열), setting.key 일정 유형 키 — 맞는 유형이 없으면 general. 해외여행이면 setting.parent 나라, setting.value 통화 ISO 코드, changes.rate 환율도)',
    plan: planEventAdd,
    run: (db, d) => {
      const id = addCalendarEvent(db, d.row);
      if (d.country) addEventCountry(db, id, d.country.country, d.country.currency, d.country.exchange_rate);
      return { id, row: d.row, country: d.country || null };
    },
    // 만든 그대로이고 아직 아무것도 붙지 않았을 때만 지운다 — 그사이 고쳤거나(이름·날짜·유형·숨김·나라) 거래·환전·정산을 붙였으면 그대로
    undo: (db, r) => {
      const ev = eventById(db, r.id, { includeHidden: true });
      const links = ev ? getCalendarEventLinkCounts(db, r.id) : null;
      const countries = ev ? ev.countries || [] : [];
      const sameCountries = r.country
        ? countries.length === 1 && sameFields(countries[0], r.country, COUNTRY_FIELDS)
        : countries.length === 0;
      const ok = !!ev && sameEvent(ev, r.row) && !ev.is_hidden && sameCountries
        && links.txCount === 0 && links.flowCount === 0 && links.splitPeople === 0 && links.splitPayments === 0;
      if (ok) deleteCalendarEvent(db, r.id);
      return ok;
    },
  },
  event_update: {
    auto: true,
    help: '- event_update: 일정 고치기 (target.event_id 일정 목록의 번호, 바꿀 것만: setting.name 새 이름, changes.date·changes.date_to 새 날짜 — 날짜를 바꾸면 둘 다 적는다, setting.key 새 유형 키)',
    plan: planEventUpdate,
    run: runEventUpdate,
    undo: undoEventUpdate,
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
