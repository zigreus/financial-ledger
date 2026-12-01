// 반복 일정·일정 종류 (I-069) — 저장·펼치기·이 일정만/이후/모두 바꾸기, 버전 9로 처음 열 때의 정리, 병합
import initSqlJs from 'sql.js';
import {
  createDatabase, SCHEMA_VERSION, addCalendarEvent, updateCalendarEvent, deleteCalendarEvent, getCalendarEvent,
  getCalendarEventsInRange, getCalendarEventSkips, skipCalendarEventOccurrence, endCalendarEventSeriesBefore,
  detachCalendarEventOccurrence, splitCalendarEventSeries, getOccurrenceScopes, getCalendarEventTypes,
  deleteCalendarEventType,
} from '../dbManager';
import { attachChangeLog, getChangeLog, replayChanges } from '../changeLog';
import { EVENT_KINDS } from '../../data/eventKinds';

let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });

const newDb = () => createDatabase(SQL, null).db;
const weekly = (weekdays, extra = {}) => JSON.stringify({ freq: 'weekly', weekdays, ...extra });
const datesIn = (db, from, to, id) => getCalendarEventsInRange(db, from, to)
  .filter(e => id === undefined || e.id === id).map(e => e.date_from);
const ruleOf = (db, id) => JSON.parse(getCalendarEvent(db, id).repeat_rule || 'null');

describe('일정 종류 기본값과 버전 9로 처음 열 때', () => {
  test('새 가계부 — 종류가 유형으로 들어가고 일상은 맨 끝', () => {
    const db = newDb();
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(9);
    const types = getCalendarEventTypes(db);
    EVENT_KINDS.forEach(k => expect(types.some(t => t.value === k.value)).toBe(true));
    expect(types[types.length - 1].value).toBe('general');
    expect(types.find(t => t.value === 'trip').is_trip_type).toBe(1);
  });

  /** 버전 8 가계부처럼 — 기본 유형 셋만, 일상은 sort_order 2, 종류를 더한 표시 없음 */
  function oldTypesOnly(db) {
    db.run("DELETE FROM calendar_event_types WHERE value NOT IN ('trip', 'occasion', 'general')");
    db.run("UPDATE calendar_event_types SET sort_order = 2 WHERE value = 'general'");
    db.run("DELETE FROM settings WHERE key = 'calendar_kinds_v9'");
  }

  test('예전 가계부 — 종류를 한 번 더하고, 유형과 같은 일정 색은 자동으로', () => {
    const db = newDb();
    oldTypesOnly(db);
    db.run("INSERT INTO calendar_event_types (value, label, color, sort_order) VALUES ('my', '내 유형', '#123456', 1)");
    // 예전 입력 창은 유형을 고르면 유형 색을 일정에 복사했다(대소문자도 섞여 있을 수 있다)
    const copied = addCalendarEvent(db, { title: '제주', date_from: '2026-10-01', event_type: 'trip', color: '#f0a500' });
    const picked = addCalendarEvent(db, { title: '빨강', date_from: '2026-10-02', event_type: 'trip', color: '#FF0000' });
    db.run('PRAGMA user_version = 8');
    const opened = createDatabase(SQL, db.export());
    expect(opened.didMigrate).toBe(true);
    const types = getCalendarEventTypes(opened.db);
    expect(types.map(t => t.value)).toEqual(['trip', 'occasion', 'my', ...EVENT_KINDS.slice(2).map(k => k.value), 'general']);
    expect(getCalendarEvent(opened.db, copied).color).toBe('');
    expect(getCalendarEvent(opened.db, picked).color).toBe('#FF0000');
  });

  test('지운 종류는 다시 열어도 되살리지 않고, 바뀐 것이 없으면 저장하지 않는다', () => {
    const db = newDb();
    const work = getCalendarEventTypes(db).find(t => t.value === 'work');
    deleteCalendarEventType(db, work.id);
    const reopened = createDatabase(SQL, db.export());
    expect(reopened.didMigrate).toBe(false);
    expect(getCalendarEventTypes(reopened.db).some(t => t.value === 'work')).toBe(false);
  });

  test('다른 마이그레이션이 실패해 버전이 8에 머물러도, 한 번 더한 뒤 지운 종류는 되살리지 않는다', () => {
    const db = newDb();
    oldTypesOnly(db);
    db.run('PRAGMA user_version = 8');
    const first = createDatabase(SQL, db.export()).db;
    const health = getCalendarEventTypes(first).find(t => t.value === 'health');
    deleteCalendarEventType(first, health.id);
    first.run('PRAGMA user_version = 8');
    const again = createDatabase(SQL, first.export());
    expect(getCalendarEventTypes(again.db).some(t => t.value === 'health')).toBe(false);
  });

  test('같은 이름의 유형을 먼저 만들어 두었으면 더하지 않는다', () => {
    const db = newDb();
    oldTypesOnly(db);
    db.run("INSERT INTO calendar_event_types (value, label, color, sort_order) VALUES ('type_1', '업무', '#000000', 3)");
    db.run('PRAGMA user_version = 8');
    const types = getCalendarEventTypes(createDatabase(SQL, db.export()).db);
    expect(types.filter(t => t.label === '업무').map(t => t.value)).toEqual(['type_1']);
  });
});

describe('반복 일정 저장과 펼치기', () => {
  test('기간 안의 반복마다 하나씩 — 그날의 날짜와 반복 일정 자체의 날짜', () => {
    const db = newDb();
    const id = addCalendarEvent(db, { title: '수영', date_from: '2026-12-02', repeat_rule: weekly([1, 3]) });
    const single = addCalendarEvent(db, { title: '병원', date_from: '2026-12-08' });
    const list = getCalendarEventsInRange(db, '2026-12-01', '2026-12-10');
    expect(list.map(e => [e.id, e.date_from])).toEqual([[id, '2026-12-02'], [id, '2026-12-07'], [single, '2026-12-08'], [id, '2026-12-09']]);
    expect(list[1]).toMatchObject({ occurrence_date: '2026-12-07', series_from: '2026-12-02', title: '수영' });
    expect(list.find(e => e.id === single).occurrence_date).toBeUndefined();
    expect(datesIn(db, '2026-11-01', '2026-11-30', id)).toEqual([]);
  });

  test('시작일은 첫 반복 날로 맞춰 저장한다 — 끝나는 날도 같은 만큼', () => {
    const db = newDb();
    const id = addCalendarEvent(db, { title: '출근', date_from: '2026-01-03', repeat_rule: weekly([1, 2, 3, 4, 5]) });
    expect(getCalendarEvent(db, id).date_from).toBe('2026-01-05');
    const m = addCalendarEvent(db, { title: '모임', date_from: '2026-12-01', date_to: '2026-12-02', repeat_rule: JSON.stringify({ freq: 'monthly', by: 'date', day: 15 }) });
    expect(getCalendarEvent(db, m)).toMatchObject({ date_from: '2026-12-15', date_to: '2026-12-16' });
  });

  test('읽을 수 없는 규칙(더 새 앱이 쓴 것)은 반복 없는 일정으로 보인다', () => {
    const db = newDb();
    const id = addCalendarEvent(db, { title: '미래', date_from: '2026-12-02' });
    db.run('UPDATE calendar_events SET repeat_rule = ? WHERE id = ?', [JSON.stringify({ freq: 'hourly' }), id]);
    expect(datesIn(db, '2026-12-01', '2026-12-31', id)).toEqual(['2026-12-02']);
    expect(datesIn(db, '2026-12-03', '2026-12-31', id)).toEqual([]);
  });

  test('잘못된 반복은 저장하지 않는다', () => {
    const db = newDb();
    expect(() => addCalendarEvent(db, { title: 'x', date_from: '2026-12-02', repeat_rule: weekly([3], { until: '2026-12-01' }) })).toThrow('종료일');
    expect(() => addCalendarEvent(db, { title: 'x', date_from: '', repeat_rule: weekly([3]) })).toThrow('시작일');
    expect(() => addCalendarEvent(db, { title: 'x', date_from: '2026-12-01', date_to: '2026-12-09', repeat_rule: weekly([2]) })).toThrow('간격');
  });

  test('고칠 때 반복을 말하지 않으면 그대로, 없애면 지운 날도 지운다', () => {
    const db = newDb();
    const id = addCalendarEvent(db, { title: '수영', date_from: '2026-12-02', repeat_rule: weekly([3]) });
    skipCalendarEventOccurrence(db, id, '2026-12-09');
    updateCalendarEvent(db, id, { title: '수영 강습', date_from: '2026-12-02' });
    expect(ruleOf(db, id).freq).toBe('weekly');
    expect(getCalendarEventSkips(db, id)).toEqual(['2026-12-09']);
    updateCalendarEvent(db, id, { title: '수영 강습', date_from: '2026-12-02', repeat_rule: '' });
    expect(getCalendarEvent(db, id).repeat_rule).toBe('');
    expect(getCalendarEventSkips(db, id)).toEqual([]);
  });
});

describe('이 일정만·이후·모두', () => {
  const setup = (extra = {}) => {
    const db = newDb();
    const id = addCalendarEvent(db, { title: '수영', date_from: '2026-12-02', event_type: 'exercise', repeat_rule: weekly([3], extra) });
    return { db, id };
  };

  test('이 일정만 삭제 — 그날만 빠지고, 일정을 지우면 지운 날 기록도 함께', () => {
    const { db, id } = setup();
    skipCalendarEventOccurrence(db, id, '2026-12-09');
    skipCalendarEventOccurrence(db, id, '2026-12-09');
    expect(datesIn(db, '2026-12-01', '2026-12-31', id)).toEqual(['2026-12-02', '2026-12-16', '2026-12-23', '2026-12-30']);
    deleteCalendarEvent(db, id);
    expect(db.exec('SELECT COUNT(*) FROM calendar_event_skips')[0].values[0][0]).toBe(0);
  });

  test('이 일정과 이후 삭제 — 날짜로 끝나면 앞선 마지막 날까지, 횟수면 앞선 횟수로', () => {
    const a = setup();
    skipCalendarEventOccurrence(a.db, a.id, '2026-12-30');
    endCalendarEventSeriesBefore(a.db, a.id, '2026-12-23');
    expect(ruleOf(a.db, a.id)).toMatchObject({ until: '2026-12-16', count: 0 });
    expect(datesIn(a.db, '2026-12-01', '2027-03-31', a.id)).toEqual(['2026-12-02', '2026-12-09', '2026-12-16']);
    expect(getCalendarEventSkips(a.db, a.id)).toEqual([]);

    const b = setup({ count: 10 });
    endCalendarEventSeriesBefore(b.db, b.id, '2026-12-16');
    expect(ruleOf(b.db, b.id)).toMatchObject({ count: 2, until: '' });
    expect(() => endCalendarEventSeriesBefore(b.db, b.id, '2026-12-02')).toThrow('앞에 남는 반복');
  });

  test('보이는 반복이 하나도 남지 않게는 하지 않는다 — 지운 날만 남은 일정이 목록에 남지 않게', () => {
    const { db, id } = setup({ count: 3 }); // 12/2, 12/9, 12/16
    skipCalendarEventOccurrence(db, id, '2026-12-02');
    expect(getOccurrenceScopes(db, id, '2026-12-09')).toEqual(['this', 'all']); // 앞에 보이는 것이 없어 '이후'는 없다
    expect(() => endCalendarEventSeriesBefore(db, id, '2026-12-09')).toThrow('앞에 남는 반복');
    skipCalendarEventOccurrence(db, id, '2026-12-09');
    expect(getOccurrenceScopes(db, id, '2026-12-16')).toEqual(['all']);
    expect(() => skipCalendarEventOccurrence(db, id, '2026-12-16')).toThrow('남은 반복이 이것뿐');
    // 횟수를 줄여 남는 반복이 모두 지운 날이 되는 것도 막는다
    expect(() => updateCalendarEvent(db, id, { title: '수영', date_from: '2026-12-02', repeat_rule: weekly([3], { count: 2 }) }))
      .toThrow('보이는 날이 없습니다');
    expect(ruleOf(db, id).count).toBe(3);
  });

  test('이 일정만 수정 — 그날을 빼고 반복 없는 일정을 새로', () => {
    const { db, id } = setup();
    const one = detachCalendarEventOccurrence(db, id, '2026-12-09', {
      title: '수영 (보강)', date_from: '2026-12-10', event_type: 'exercise', repeat_rule: weekly([3]),
    });
    expect(getCalendarEvent(db, one)).toMatchObject({ title: '수영 (보강)', date_from: '2026-12-10', repeat_rule: '' });
    expect(getCalendarEventsInRange(db, '2026-12-07', '2026-12-13').map(e => [e.title, e.date_from])).toEqual([['수영 (보강)', '2026-12-10']]);
  });

  test('이 일정과 이후 수정 — 원래 반복은 앞에서 끝나고 남은 횟수로, 자리가 바뀌면 지운 날은 옮기지 않는다', () => {
    const { db, id } = setup({ count: 6 }); // 12/2 ~ 1/6
    skipCalendarEventOccurrence(db, id, '2026-12-30');
    const next = splitCalendarEventSeries(db, id, '2026-12-16', {
      title: '수영 (저녁반)', date_from: '2026-12-17', event_type: 'exercise', repeat_rule: weekly([4], { count: 6 }),
    });
    expect(ruleOf(db, id).count).toBe(2);
    expect(ruleOf(db, next)).toMatchObject({ weekdays: [4], count: 4 });
    expect(getCalendarEventSkips(db, next)).toEqual([]);
    expect(getCalendarEventsInRange(db, '2026-12-01', '2027-02-28').map(e => [e.title, e.date_from])).toEqual([
      ['수영', '2026-12-02'], ['수영', '2026-12-09'],
      ['수영 (저녁반)', '2026-12-17'], ['수영 (저녁반)', '2026-12-24'], ['수영 (저녁반)', '2026-12-31'], ['수영 (저녁반)', '2027-01-07'],
    ]);
    expect(() => splitCalendarEventSeries(db, id, '2026-12-02', { title: 'x', date_from: '2026-12-02' })).toThrow('앞에 남는 반복');
  });

  test('이 일정과 이후 수정 — 이름만 바꾸면 그 뒤의 지운 날은 새 반복으로 옮긴다', () => {
    const { db, id } = setup();
    skipCalendarEventOccurrence(db, id, '2026-12-30');
    skipCalendarEventOccurrence(db, id, '2026-12-09');
    const next = splitCalendarEventSeries(db, id, '2026-12-16', {
      title: '수영 (새 반)', date_from: '2026-12-16', event_type: 'exercise', repeat_rule: weekly([3]),
    });
    expect(getCalendarEventSkips(db, next)).toEqual(['2026-12-30']);
    expect(getCalendarEventSkips(db, id)).toEqual(['2026-12-09']);
  });

  test('모두 옮기기 — clearSkips면 지운 날을 비운다(병합해도 남지 않게 그 일정의 것을 모두)', () => {
    const { db, id } = setup();
    skipCalendarEventOccurrence(db, id, '2026-12-09');
    updateCalendarEvent(db, id, { title: '수영', date_from: '2026-12-03', repeat_rule: weekly([4]) }, { clearSkips: true });
    expect(getCalendarEventSkips(db, id)).toEqual([]);
    expect(datesIn(db, '2026-12-01', '2026-12-17', id)).toEqual(['2026-12-03', '2026-12-10', '2026-12-17']);
  });
});

describe('병합 (B-001 규칙)', () => {
  test('다른 기기가 먼저 일정을 만들어 번호가 바뀌어도, 이 기기의 반복 일정과 지운 날이 새 번호로 들어간다', () => {
    const base = newDb().export();
    const mine = createDatabase(SQL, base).db;
    attachChangeLog(mine);
    const id = addCalendarEvent(mine, { title: '수영', date_from: '2026-12-02', repeat_rule: weekly([3]) });
    skipCalendarEventOccurrence(mine, id, '2026-12-09');
    const remote = createDatabase(SQL, base).db;
    const theirs = addCalendarEvent(remote, { title: '다른 기기', date_from: '2026-12-05' });
    replayChanges(remote, getChangeLog(mine).entries);
    const swim = remote.exec("SELECT id FROM calendar_events WHERE title = '수영'")[0].values[0][0];
    expect(swim).not.toBe(theirs);
    expect(getCalendarEventSkips(remote, swim)).toEqual(['2026-12-09']);
    expect(getCalendarEventSkips(remote, theirs)).toEqual([]);
    expect(datesIn(remote, '2026-12-01', '2026-12-16', swim)).toEqual(['2026-12-02', '2026-12-16']);
  });

  test('두 기기가 같은 반복에서 각자 다른 날을 지워도 둘 다 남는다', () => {
    const db = newDb();
    const id = addCalendarEvent(db, { title: '수영', date_from: '2026-12-02', repeat_rule: weekly([3]) });
    const base = db.export();
    const a = createDatabase(SQL, base).db;
    attachChangeLog(a);
    skipCalendarEventOccurrence(a, id, '2026-12-09');
    const b = createDatabase(SQL, base).db;
    skipCalendarEventOccurrence(b, id, '2026-12-16');
    skipCalendarEventOccurrence(b, id, '2026-12-09');
    replayChanges(b, getChangeLog(a).entries);
    expect(getCalendarEventSkips(b, id)).toEqual(['2026-12-09', '2026-12-16']);
  });
});
