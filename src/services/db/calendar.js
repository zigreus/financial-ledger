// 캘린더 일정 — 일정, 일정의 국가·환율, 일정 유형.

import { reinsert, tableExists, withTransaction } from './common';
import { deleteTripSplitData } from './tripSplit';

// ── 캘린더 이벤트 ──────────────────────────────────────────────────

export function getCalendarEvents(db, opts = {}) {
  if (!db) return [];
  let q = 'SELECT * FROM calendar_events WHERE 1=1';
  const params = [];
  if (!opts.includeHidden) { q += ' AND is_hidden = 0'; }
  if (opts.eventType) { q += ' AND event_type = ?'; params.push(opts.eventType); }
  q += ' ORDER BY sort_order, id';
  const res = db.exec(q, params);
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map(row => {
    const obj = {};
    columns.forEach((col, i) => { obj[col] = row[i]; });
    obj.countries = getEventCountries(db, obj.id);
    return obj;
  });
}

export function getCalendarEventsInRange(db, dateFrom, dateTo) {
  if (!db) return [];
  // date_from이 비어있지 않고, 기간이 겹치는 이벤트.
  // 종료일이 없으면 하루짜리, 예전에 시작·종료가 뒤바뀌어 저장된 일정은 두 날짜 중 앞·뒤로 본다.
  const res = db.exec(
    `SELECT * FROM calendar_events
     WHERE is_hidden = 0
       AND date_from != ''
       AND MIN(date_from, COALESCE(NULLIF(date_to, ''), date_from)) <= ?
       AND MAX(date_from, COALESCE(NULLIF(date_to, ''), date_from)) >= ?
     ORDER BY date_from, id`,
    [dateTo, dateFrom]
  );
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map(row => {
    const obj = {};
    columns.forEach((col, i) => { obj[col] = row[i]; });
    obj.countries = getEventCountries(db, obj.id);
    return obj;
  });
}

export function getUndatedCalendarEvents(db) {
  if (!db) return [];
  const res = db.exec(
    "SELECT * FROM calendar_events WHERE is_hidden = 0 AND (date_from = '' OR date_from IS NULL) ORDER BY sort_order, id"
  );
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map(row => {
    const obj = {};
    columns.forEach((col, i) => { obj[col] = row[i]; });
    obj.countries = getEventCountries(db, obj.id);
    return obj;
  });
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

export function addCalendarEvent(db, ev) {
  if (!db || !ev.title?.trim()) throw new Error('제목을 입력하세요');
  validateEventDates(ev);
  const maxSort = db.exec('SELECT COALESCE(MAX(sort_order), -1) FROM calendar_events');
  const nextSort = (maxSort[0]?.values[0][0] ?? -1) + 1;
  db.run(
    `INSERT INTO calendar_events (title, date_from, date_to, event_type, color, note, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [ev.title.trim(), ev.date_from || '', ev.date_to || '', ev.event_type || 'general',
     ev.color || '', ev.note || '', nextSort]
  );
  const res = db.exec('SELECT last_insert_rowid()');
  return res[0].values[0][0];
}

export function updateCalendarEvent(db, id, ev) {
  if (!db || !ev.title?.trim()) throw new Error('제목을 입력하세요');
  validateEventDates(ev);
  db.run(
    `UPDATE calendar_events SET title=?, date_from=?, date_to=?, event_type=?, color=?, note=?, is_hidden=?
     WHERE id=?`,
    [ev.title.trim(), ev.date_from || '', ev.date_to || '', ev.event_type || 'general',
     ev.color || '', ev.note || '', ev.is_hidden ? 1 : 0, id]
  );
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
