// 캘린더 일정 — 일정, 일정의 국가·환율, 일정 유형, 반복 일정(I-069).

import { reinsert, tableExists, withTransaction } from './common';
import { deleteTripSplitData } from './tripSplit';
import {
  normalizeRepeatRule, serializeRepeatRule, repeatRuleError, expandOccurrences, firstOccurrence, sameRepeatPositions,
  countOccurrencesBefore, lastOccurrenceBefore, hasVisibleBefore, hasVisibleOther, daysBetween, shiftDate,
} from '../eventRepeat';

// ── 캘린더 이벤트 ──────────────────────────────────────────────────

function rowsToEvents(db, res) {
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map(row => {
    const obj = {};
    columns.forEach((col, i) => { obj[col] = row[i]; });
    obj.repeat_rule = obj.repeat_rule || '';
    obj.countries = getEventCountries(db, obj.id);
    return obj;
  });
}

/** 일정 목록 — 반복 일정은 한 번(시작일·규칙 그대로) 나온다. 달력에 보이는 날짜는 getCalendarEventsInRange */
export function getCalendarEvents(db, opts = {}) {
  if (!db) return [];
  let q = 'SELECT * FROM calendar_events WHERE 1=1';
  const params = [];
  if (!opts.includeHidden) { q += ' AND is_hidden = 0'; }
  if (opts.eventType) { q += ' AND event_type = ?'; params.push(opts.eventType); }
  q += ' ORDER BY sort_order, id';
  return rowsToEvents(db, db.exec(q, params));
}

/** 일정 하나 (숨긴 것 포함) — 없으면 null */
export function getCalendarEvent(db, id) {
  if (!db || !id) return null;
  return rowsToEvents(db, db.exec('SELECT * FROM calendar_events WHERE id = ?', [id]))[0] || null;
}

/** 반복 일정에서 지운 날 — 날짜순 */
export function getCalendarEventSkips(db, eventId) {
  if (!db || !eventId) return [];
  const res = db.exec('SELECT date FROM calendar_event_skips WHERE event_id = ? ORDER BY date', [eventId]);
  return res.length ? res[0].values.map(r => r[0]) : [];
}

/**
 * 기간과 겹치는 일정 — 날짜순. 반복 일정은 그 기간의 반복마다 하나씩 나온다:
 *  date_from·date_to는 그 반복의 날짜, occurrence_date는 그 반복의 시작일, series_from·series_to는 반복 일정 자체의 날짜.
 */
export function getCalendarEventsInRange(db, dateFrom, dateTo) {
  if (!db) return [];
  // date_from이 비어있지 않고, 기간이 겹치는 이벤트.
  // 종료일이 없으면 하루짜리, 예전에 시작·종료가 뒤바뀌어 저장된 일정은 두 날짜 중 앞·뒤로 본다.
  const single = rowsToEvents(db, db.exec(
    `SELECT * FROM calendar_events
     WHERE is_hidden = 0
       AND date_from != ''
       AND COALESCE(repeat_rule, '') = ''
       AND MIN(date_from, COALESCE(NULLIF(date_to, ''), date_from)) <= ?
       AND MAX(date_from, COALESCE(NULLIF(date_to, ''), date_from)) >= ?
     ORDER BY date_from, id`,
    [dateTo, dateFrom]
  ));
  const repeating = rowsToEvents(db, db.exec(
    `SELECT * FROM calendar_events
     WHERE is_hidden = 0 AND date_from != '' AND COALESCE(repeat_rule, '') != '' AND date_from <= ?
     ORDER BY date_from, id`,
    [dateTo]
  ));
  const occurrences = [];
  repeating.forEach((ev) => {
    // 읽을 수 없는 규칙(더 새 버전 앱이 쓴 것 등)은 반복 없는 일정으로 보인다 — 달력에서 사라지지 않게
    if (!normalizeRepeatRule(ev.repeat_rule, ev.date_from)) {
      if ((ev.date_to && ev.date_to > ev.date_from ? ev.date_to : ev.date_from) >= dateFrom) occurrences.push(ev);
      return;
    }
    const skips = new Set(getCalendarEventSkips(db, ev.id));
    expandOccurrences(ev, dateFrom, dateTo, skips).forEach((occ) => {
      occurrences.push({
        ...ev,
        date_from: occ.date_from,
        date_to: occ.date_to,
        occurrence_date: occ.date_from,
        series_from: ev.date_from,
        series_to: ev.date_to,
      });
    });
  });
  if (!occurrences.length) return single;
  return [...single, ...occurrences].sort((a, b) => a.date_from.localeCompare(b.date_from) || a.id - b.id);
}

export function getUndatedCalendarEvents(db) {
  if (!db) return [];
  return rowsToEvents(db, db.exec(
    "SELECT * FROM calendar_events WHERE is_hidden = 0 AND (date_from = '' OR date_from IS NULL) ORDER BY sort_order, id"
  ));
}

/** 그 번호의 일정이 있는지 (숨긴 것 포함) — 고른 일정이 그사이 지워졌는지 볼 때 */
export function calendarEventExists(db, id) {
  if (!db || !id) return false;
  return db.exec('SELECT 1 FROM calendar_events WHERE id = ?', [id]).length > 0;
}

export function getEventCountries(db, eventId) {
  if (!db || !eventId) return [];
  const res = db.exec(
    'SELECT id, country, currency, COALESCE(exchange_rate, 0), sort_order FROM event_countries WHERE event_id = ? ORDER BY sort_order, id',
    [eventId]
  );
  if (!res.length) return [];
  return res[0].values.map(([id, country, currency, exchange_rate, sort_order]) =>
    ({ id, country, currency, exchange_rate: Number(exchange_rate) || 0, sort_order }));
}

/** 일정 날짜 검증 — 종료일만 있거나 종료일이 시작일보다 빠르면 달력에 나타나지 않으므로 막는다 */
function validateEventDates(ev) {
  const from = ev.date_from || '';
  const to = ev.date_to || '';
  if (to && !from) throw new Error('종료일이 있으면 시작일도 입력하세요');
  if (from && to && to < from) throw new Error('종료일이 시작일보다 빠릅니다');
}

/**
 * 저장할 반복 규칙과 날짜 — 문제가 있으면 막는다. 반복이면 시작일을 첫 반복 날로 맞추고 끝나는 날도 같은 만큼 옮긴다
 * (기준은 사용자가 고른 날짜로 규칙에 적힌다 — '주중 매일'을 토요일에 시작하면 월요일부터). 반복이 아니면 rule ''.
 */
function prepareEvent(ev) {
  const from = ev.date_from || '';
  const to = ev.date_to || '';
  const err = repeatRuleError(ev.repeat_rule, from, to);
  if (err) throw new Error(err);
  const rule = serializeRepeatRule(ev.repeat_rule, from);
  if (!rule) return { rule, date_from: from, date_to: to };
  const first = firstOccurrence(rule, from);
  const span = to && to > from ? daysBetween(from, to) : 0;
  return { rule, date_from: first, date_to: to ? shiftDate(first, span) : '' };
}

export function addCalendarEvent(db, ev) {
  if (!db || !ev.title?.trim()) throw new Error('제목을 입력하세요');
  validateEventDates(ev);
  const { rule, date_from, date_to } = prepareEvent(ev);
  const maxSort = db.exec('SELECT COALESCE(MAX(sort_order), -1) FROM calendar_events');
  const nextSort = (maxSort[0]?.values[0][0] ?? -1) + 1;
  db.run(
    `INSERT INTO calendar_events (title, date_from, date_to, event_type, color, note, sort_order, repeat_rule)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [ev.title.trim(), date_from, date_to, ev.event_type || 'general',
     ev.color || '', ev.note || '', nextSort, rule]
  );
  const res = db.exec('SELECT last_insert_rowid()');
  return res[0].values[0][0];
}

/**
 * 일정 고치기. ev에 repeat_rule이 없으면 반복 규칙은 그대로 둔다(규칙을 모르는 곳에서 고쳐도 반복이 풀리지 않게).
 * 반복을 없애면 지운 날 기록도 함께 지운다. 반복 일정 전체를 다른 자리로 옮길 때는 clearSkips — 옛 자리에서 지운 날은
 * 새 자리의 날과 맞지 않는다(이 기기에서 계산한 날짜로 옮기지 않고 그 일정의 것을 모두 지워, 병합해도 남는 것이 없게).
 */
export function updateCalendarEvent(db, id, ev, { clearSkips = false } = {}) {
  if (!db || !ev.title?.trim()) throw new Error('제목을 입력하세요');
  validateEventDates(ev);
  const { rule, date_from, date_to } = prepareEvent('repeat_rule' in ev ? ev : { ...ev, repeat_rule: getCalendarEvent(db, id)?.repeat_rule || '' });
  // 횟수·종료일을 줄여 남는 반복이 모두 지운 날이면 보이는 날이 없는 일정이 된다 — 막는다
  if (rule && !clearSkips && !hasVisibleOther(rule, date_from, '', getCalendarEventSkips(db, id))) {
    throw new Error('남는 반복이 모두 지운 날이라 보이는 날이 없습니다 — 횟수나 종료일을 늘리거나 일정을 지우세요');
  }
  withTransaction(db, () => {
    db.run(
      `UPDATE calendar_events SET title=?, date_from=?, date_to=?, event_type=?, color=?, note=?, is_hidden=?, repeat_rule=?
       WHERE id=?`,
      [ev.title.trim(), date_from, date_to, ev.event_type || 'general',
       ev.color || '', ev.note || '', ev.is_hidden ? 1 : 0, rule, id]
    );
    if (!rule || clearSkips) db.run('DELETE FROM calendar_event_skips WHERE event_id = ?', [id]);
  });
}

// ── 반복 일정의 한 날·이후 바꾸기 (I-069) ─────────────────────────

function repeatingEvent(db, id) {
  const ev = getCalendarEvent(db, id);
  const rule = ev && normalizeRepeatRule(ev.repeat_rule, ev.date_from);
  if (!rule) throw new Error('반복 일정을 찾을 수 없습니다');
  return { ev, rule };
}

/**
 * 반복 일정의 한 날에서 고르는 범위 — 남는 반복이 보이지 않게 되는 것은 빼고, 'all'은 늘 있다.
 *  this: 그날 말고도 보이는 반복이 있을 때, following: 그날 앞에 보이는 반복이 있을 때.
 * (지운 날만 남은 '보이지 않는 일정'이 목록·거래의 일정 고르기에 남지 않게)
 */
export function getOccurrenceScopes(db, id, date) {
  const ev = getCalendarEvent(db, id);
  const rule = ev && normalizeRepeatRule(ev.repeat_rule, ev.date_from);
  if (!rule) return ['all'];
  const skips = getCalendarEventSkips(db, id);
  return [
    ...(hasVisibleOther(rule, ev.date_from, date, skips) ? ['this'] : []),
    ...(hasVisibleBefore(rule, ev.date_from, date, skips) ? ['following'] : []),
    'all',
  ];
}

/** 반복 중 그날 하나만 지운다(이 일정만 삭제) — 남는 반복이 보이지 않게 되면 막는다(그때는 일정을 지운다) */
export function skipCalendarEventOccurrence(db, id, date) {
  const { ev, rule } = repeatingEvent(db, id);
  if (!hasVisibleOther(rule, ev.date_from, date, getCalendarEventSkips(db, id))) {
    throw new Error('남은 반복이 이것뿐입니다 — 일정 전체를 지우세요');
  }
  db.run('INSERT OR IGNORE INTO calendar_event_skips (event_id, date) VALUES (?, ?)', [id, date]);
}

/** 지운 날 하나를 되살린다 — 이 일정만 삭제의 되돌리기(AI 명령). 되살렸으면 true */
export function unskipCalendarEventOccurrence(db, id, date) {
  if (!db.exec('SELECT 1 FROM calendar_event_skips WHERE event_id = ? AND date = ?', [id, date]).length) return false;
  db.run('DELETE FROM calendar_event_skips WHERE event_id = ? AND date = ?', [id, date]);
  return true;
}

/** 지운 날들을 다시 적는다 — 반복을 바꾸며 비운 지운 날을 되돌릴 때(AI 명령). 이미 있는 날은 그대로 */
export function restoreCalendarEventSkips(db, id, dates) {
  withTransaction(db, () => {
    (dates || []).forEach((d) => {
      db.run('INSERT OR IGNORE INTO calendar_event_skips (event_id, date) VALUES (?, ?)', [id, d]);
    });
  });
}

/**
 * 반복을 그날 앞에서 끝낸다(이 일정과 이후 일정 삭제) — 횟수로 끝나던 반복은 앞선 횟수로, 아니면 앞선 마지막 날까지.
 * 그날 앞에 보이는 반복이 없으면 막는다 — 그때는 일정을 지운다.
 */
export function endCalendarEventSeriesBefore(db, id, date) {
  const { ev, rule } = repeatingEvent(db, id);
  if (!hasVisibleBefore(rule, ev.date_from, date, getCalendarEventSkips(db, id))) {
    throw new Error('그 앞에 남는 반복이 없습니다 — 일정 전체를 지우세요');
  }
  const before = countOccurrencesBefore(rule, ev.date_from, date);
  const next = rule.count
    ? { ...rule, count: before }
    : { ...rule, count: 0, until: lastOccurrenceBefore(rule, ev.date_from, date) };
  withTransaction(db, () => {
    db.run('UPDATE calendar_events SET repeat_rule = ? WHERE id = ?', [serializeRepeatRule(next, ev.date_from), id]);
    db.run('DELETE FROM calendar_event_skips WHERE event_id = ? AND date >= ?', [id, date]);
  });
}

/**
 * 반복 중 그날 하나만 따로 고친다(이 일정만 수정) — 그날을 반복에서 빼고, 고친 내용으로 반복 없는 일정을 새로 만든다.
 * 새 일정 번호를 돌려준다. 나라·환율은 부르는 쪽이 새 일정에 넣는다.
 */
export function detachCalendarEventOccurrence(db, id, date, payload) {
  let newId = null;
  withTransaction(db, () => {
    skipCalendarEventOccurrence(db, id, date);
    newId = addCalendarEvent(db, { ...payload, repeat_rule: '' });
  });
  return newId;
}

/**
 * 그날부터 고친다(이 일정과 이후 일정 수정) — 원래 반복은 그날 앞에서 끝내고, 고친 내용으로 새 반복 일정을 만든다
 * (새 반복의 시작일은 첫 반복 날로 맞춘다). 횟수로 끝나던 반복을 같은 횟수 그대로 두었으면 남은 횟수로 이어 간다.
 * 그날 이후의 지운 날은 날짜·반복 자리가 그대로일 때만 새 일정으로 옮긴다(자리가 바뀌면 맞지 않는다).
 * 새 일정 번호를 돌려준다. 그날 앞에 보이는 반복이 없으면 막는다 — 그때는 updateCalendarEvent.
 */
export function splitCalendarEventSeries(db, id, date, payload) {
  const { ev, rule } = repeatingEvent(db, id);
  const before = countOccurrencesBefore(rule, ev.date_from, date);
  if (!hasVisibleBefore(rule, ev.date_from, date, getCalendarEventSkips(db, id))) {
    throw new Error('그 앞에 남는 반복이 없습니다 — 모든 반복 일정을 고치세요');
  }
  const nextRule = normalizeRepeatRule(payload.repeat_rule, payload.date_from);
  if (nextRule && rule.count && nextRule.count === rule.count) nextRule.count = Math.max(1, rule.count - before);
  const keepSkips = !!nextRule && payload.date_from === date && sameRepeatPositions(rule, nextRule, ev.date_from, payload.date_from);
  let newId = null;
  withTransaction(db, () => {
    const later = getCalendarEventSkips(db, id).filter(d => d >= date);
    endCalendarEventSeriesBefore(db, id, date);
    newId = addCalendarEvent(db, { ...payload, repeat_rule: nextRule || '' });
    if (keepSkips) {
      later.forEach((d) => {
        db.run('INSERT OR IGNORE INTO calendar_event_skips (event_id, date) VALUES (?, ?)', [newId, d]);
      });
    }
  });
  return newId;
}

/**
 * 일정을 지우면 함께 바뀌는 것 — 삭제 확인 문구용.
 *  txCount: 일정 연결만 풀리고 남는 거래 수
 *  flowCount: 같이 지워지는 환전·정산 기록 수 (accountFlowCount: 그중 계좌 입출금으로도 기록된 것)
 *  splitPeople·splitPayments: 같이 지워지는 여행 정산의 일행(우리 빼고)·일행이 낸 돈 기록 수 (I-030)
 */
export function getCalendarEventLinkCounts(db, id) {
  if (!db || !id) return { txCount: 0, flowCount: 0, accountFlowCount: 0, splitPeople: 0, splitPayments: 0, splitTxSettings: 0 };
  const one = (sql) => Number(db.exec(sql, [id])[0]?.values[0][0]) || 0;
  return {
    txCount: one('SELECT COUNT(*) FROM transactions WHERE event_id = ?'),
    flowCount: one('SELECT COUNT(*) FROM event_cash_flows WHERE event_id = ?'),
    splitPeople: one('SELECT COUNT(*) FROM trip_participants WHERE event_id = ? AND is_me = 0'),
    splitPayments: one('SELECT COUNT(*) FROM trip_split_entries WHERE event_id = ? AND transaction_id IS NULL'),
    // 거래별 나눔 설정 — 지금 이 일정에 연결된 거래의 것만 센다(지웠거나 다른 일정으로 옮긴 거래의 설정은 남아도 쓰이지 않는다)
    splitTxSettings: one(`SELECT COUNT(*) FROM trip_split_entries e JOIN transactions t ON t.id = e.transaction_id AND t.event_id = e.event_id
      WHERE e.event_id = ?`),
    // addEventCashFlow는 계좌를 지정하고 원화 금액이 있을 때만 계좌 내역을 만든다
    accountFlowCount: one(`SELECT COUNT(*) FROM event_cash_flows
      WHERE event_id = ? AND account_id IS NOT NULL AND COALESCE(krw_cost, 0) != 0`),
  };
}

/**
 * 일정 삭제 — 국가·환율과 환전·정산 기록(event_cash_flows)은 함께 지우고,
 * 연결된 거래는 남긴 채 일정 연결만 푼다. 계좌 입출금 내역(account_transactions)은 실제 돈의 이동이라 그대로 둔다.
 */
export function deleteCalendarEvent(db, id) {
  withTransaction(db, () => {
    db.run('DELETE FROM event_countries WHERE event_id = ?', [id]);
    // 다른 일정에 남는 이월 짝은 실제로 옮긴 현금이라 지우지 않고, 연결만 끊는다
    db.run(`UPDATE event_cash_flows SET linked_flow_id = NULL
            WHERE event_id != ? AND linked_flow_id IN (SELECT id FROM event_cash_flows WHERE event_id = ?)`, [id, id]);
    db.run('DELETE FROM event_cash_flows WHERE event_id = ?', [id]);
    db.run('UPDATE transactions SET event_id = NULL WHERE event_id = ?', [id]);
    // 여행 정산(I-030)의 일행·나눌 지출도 함께 지운다
    deleteTripSplitData(db, id);
    db.run('DELETE FROM calendar_event_skips WHERE event_id = ?', [id]);
    db.run('DELETE FROM calendar_events WHERE id = ?', [id]);
  });
}

/**
 * 일정을 지우고 되살릴 기록을 돌려준다 — AI 명령의 되돌리기 (I-068). 없으면 null.
 * 환전·정산 기록이나 여행 정산이 있는 일정은 되살릴 수 없어 오류 — 캘린더에서 지운다.
 * 기록: 일정 행, 국가·환율 행, 일정 연결이 풀린 거래 번호
 */
export function deleteCalendarEventForUndo(db, id) {
  const ev = db.exec('SELECT * FROM calendar_events WHERE id = ?', [id]);
  if (!ev.length) return null;
  const counts = getCalendarEventLinkCounts(db, id);
  if (counts.flowCount || counts.splitPeople || counts.splitPayments || counts.splitTxSettings) {
    throw new Error('환전·정산 기록이 있는 일정은 캘린더에서 지워 주세요');
  }
  const toObj = (res) => (res.length ? res[0].values.map(v => Object.fromEntries(res[0].columns.map((c, i) => [c, v[i]]))) : []);
  const row = toObj(ev)[0];
  const countries = toObj(db.exec('SELECT * FROM event_countries WHERE event_id = ? ORDER BY sort_order, id', [id]));
  const txIds = (db.exec('SELECT id FROM transactions WHERE event_id = ?', [id])[0]?.values || []).map(([txId]) => txId);
  // 반복 일정에서 지운 날도 (그 표가 있으면)
  const skips = tableExists(db, 'calendar_event_skips')
    ? (db.exec('SELECT date FROM calendar_event_skips WHERE event_id = ?', [id])[0]?.values || []).map(([date]) => date) : [];
  deleteCalendarEvent(db, id);
  return { row, countries, txIds, skips };
}

/**
 * 지운 일정을 새 번호로 되살린다 — 국가·환율도, 그 일정에서 풀린 거래 중 아직 일정이 없는 것은 다시 잇는다. 새 번호
 */
export function restoreDeletedCalendarEvent(db, undo) {
  if (!undo?.row) return null;
  return withTransaction(db, () => {
    // 행을 통째로 다시 넣는다 — 일정 칸이 늘어도(반복 등) 지울 때의 값이 그대로 돌아오게
    const newId = reinsert(db, 'calendar_events', undo.row);
    undo.countries.forEach(c => addEventCountry(db, newId, c.country, c.currency, c.exchange_rate));
    undo.txIds.forEach(txId => db.run('UPDATE transactions SET event_id = ? WHERE id = ? AND event_id IS NULL', [newId, txId]));
    (undo.skips || []).forEach(date => db.run('INSERT OR IGNORE INTO calendar_event_skips (event_id, date) VALUES (?, ?)', [newId, date]));
    return newId;
  });
}

export function addEventCountry(db, eventId, country, currency, exchangeRate = 0) {
  const maxSort = db.exec('SELECT COALESCE(MAX(sort_order), -1) FROM event_countries WHERE event_id = ?', [eventId]);
  const nextSort = (maxSort[0]?.values[0][0] ?? -1) + 1;
  db.run('INSERT INTO event_countries (event_id, country, currency, exchange_rate, sort_order) VALUES (?, ?, ?, ?, ?)',
    [eventId, country, currency, Number(exchangeRate) || 0, nextSort]);
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
}

export function updateEventCountry(db, id, country, currency, exchangeRate = 0) {
  db.run('UPDATE event_countries SET country=?, currency=?, exchange_rate=? WHERE id=?',
    [country, currency, Number(exchangeRate) || 0, id]);
}

export function deleteEventCountry(db, id) {
  db.run('DELETE FROM event_countries WHERE id = ?', [id]);
}

// ── 캘린더 일정 유형 ────────────────────────────────────────────────

export function getCalendarEventTypes(db) {
  if (!db) return [];
  const res = db.exec(
    'SELECT id, value, label, color, sort_order, is_system, is_trip_type FROM calendar_event_types ORDER BY sort_order, id'
  );
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map(row => { const o = {}; columns.forEach((c, i) => o[c] = row[i]); return o; });
}

export function addCalendarEventType(db, { label, color }) {
  if (!label?.trim()) throw new Error('유형 이름을 입력하세요');
  const slug = label.trim().replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
  const value = (slug.replace(/_/g, '').length >= 2) ? slug : 'type_' + Date.now();
  const maxSort = db.exec(
    "SELECT COALESCE(MAX(sort_order), 0) FROM calendar_event_types WHERE value != 'general'"
  );
  const nextSort = (maxSort[0]?.values[0][0] ?? 0) + 1;
  db.run(
    'INSERT INTO calendar_event_types (value, label, color, sort_order, is_system, is_trip_type) VALUES (?, ?, ?, ?, 0, 0)',
    [value, label.trim(), color || '#9CA3AF', nextSort]
  );
  return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
}

export function updateCalendarEventType(db, id, { label, color }) {
  if (!label?.trim()) throw new Error('유형 이름을 입력하세요');
  db.run('UPDATE calendar_event_types SET label=?, color=? WHERE id=?', [label.trim(), color, id]);
}

export function deleteCalendarEventType(db, id) {
  const row = db.exec('SELECT value, is_system FROM calendar_event_types WHERE id = ?', [id]);
  if (!row.length || !row[0].values.length) throw new Error('유형을 찾을 수 없습니다');
  const [value, isSystem] = row[0].values[0];
  if (isSystem) throw new Error('시스템 유형은 삭제할 수 없습니다');
  const usage = db.exec('SELECT COUNT(*) FROM calendar_events WHERE event_type = ?', [value]);
  const cnt = usage[0]?.values[0][0] || 0;
  if (cnt > 0) throw new Error(`${cnt}개 일정에서 사용 중입니다`);
  db.run('DELETE FROM calendar_event_types WHERE id = ?', [id]);
}

/**
 * 일정 유형을 targetIndex로 옮긴다 (B-026).
 * targetIndex는 옮기는 유형을 뺀 목록 기준이다 (moveItemToPosition·reorderFavorite와 같은 규칙).
 */
export function moveCalendarEventType(db, id, targetIndex) {
  const all = getCalendarEventTypes(db);
  const fromIdx = all.findIndex(t => t.id === id);
  if (fromIdx === -1) return;
  const reordered = [...all];
  const [moved] = reordered.splice(fromIdx, 1);
  const clamped = Math.max(0, Math.min(targetIndex, reordered.length));
  reordered.splice(clamped, 0, moved);
  withTransaction(db, () => {
    reordered.forEach((t, i) => {
      db.run('UPDATE calendar_event_types SET sort_order=? WHERE id=?', [i, t.id]);
    });
  });
}

export function getCalendarEventTypeUsageCount(db, value) {
  if (!db) return 0;
  const res = db.exec('SELECT COUNT(*) FROM calendar_events WHERE event_type = ?', [value]);
  return res[0]?.values[0][0] || 0;
}

export function setCalendarEventTypeTripFlag(db, id, isTripType) {
  db.run('UPDATE calendar_event_types SET is_trip_type=? WHERE id=?', [isTripType ? 1 : 0, id]);
}
