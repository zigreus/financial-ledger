// 휴대폰 캘린더로 보내기(.ics)와 일정 색 (I-069)
import initSqlJs from 'sql.js';
import { buildCalendarICS, buildLedgerICS, escapeText, foldLine } from '../icsExport';
import { createDatabase, addCalendarEvent, skipCalendarEventOccurrence, getCalendarEventTypes } from '../dbManager';
import { makeEventColorer, guessEventType, shiftLightness } from '../../components/common/eventColor';

let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });

const NOW = new Date(Date.UTC(2026, 11, 1, 3, 4, 5));
const unfold = text => text.replace(/\r\n /g, '');

describe('.ics 만들기', () => {
  test('하루 종일 일정 — 끝은 다음 날, 반복은 RRULE, 지운 날은 EXDATE, 날짜 미정은 뺀다', () => {
    const { text, count, skipped } = buildCalendarICS([
      { id: 1, title: '수영', date_from: '2026-12-02', date_to: '', note: '', event_type: 'exercise',
        repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [1, 3], count: 10 }) },
      { id: 2, title: '제주, 여행; 첫날', date_from: '2026-12-24', date_to: '2026-12-26', note: '1일차\n2일차', event_type: 'trip', repeat_rule: '' },
      { id: 3, title: '미정', date_from: '', date_to: '', event_type: 'general', repeat_rule: '' },
      { id: 4, title: '숨김', date_from: '2026-12-01', is_hidden: 1, repeat_rule: '' },
    ], { skipsOf: id => (id === 1 ? ['2026-12-09'] : []), typeLabel: v => ({ exercise: '운동·취미', trip: '여행' }[v] || ''), now: NOW });
    expect(count).toBe(2);
    expect(skipped).toBe(1);
    expect(text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
    const flat = unfold(text);
    expect(flat).toContain('UID:ledger-event-1@financial-ledger\r\nDTSTAMP:20261201T030405Z\r\nDTSTART;VALUE=DATE:20261202\r\nDTEND;VALUE=DATE:20261203');
    expect(flat).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10');
    expect(flat).toContain('EXDATE;VALUE=DATE:20261209');
    expect(flat).toContain('CATEGORIES:운동·취미');
    expect(flat).toContain('DTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227');
    expect(flat).toContain('SUMMARY:제주\\, 여행\\; 첫날');
    expect(flat).toContain('DESCRIPTION:1일차\\n2일차');
    expect(flat).not.toContain('미정');
    expect(flat).not.toContain('숨김');
  });

  test('시작일이 반복하는 날이 아닌 일정이 있어도 DTSTART는 첫 반복 날 — 휴대폰 캘린더는 DTSTART를 첫 반복으로 센다', () => {
    const { text } = buildCalendarICS([
      { id: 9, title: '출근', date_from: '2026-01-03', date_to: '', event_type: 'work',
        repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [1, 2, 3, 4, 5], count: 5 }) },
    ], { now: NOW });
    const flat = unfold(text);
    expect(flat).toContain('DTSTART;VALUE=DATE:20260105\r\nDTEND;VALUE=DATE:20260106');
    expect(flat).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=5');
  });

  test('음력 반복은 RRULE 대신 날마다 따로 (오늘 1년 전부터)', () => {
    const { text, count } = buildCalendarICS([
      { id: 7, title: '할머니 생신', date_from: '2010-09-22', date_to: '', event_type: 'birthday',
        repeat_rule: JSON.stringify({ freq: 'yearly', by: 'lunar' }) }, // 2010-09-22 = 음력 8월 15일
    ], { now: NOW, today: '2026-12-01' });
    expect(count).toBe(1);
    const flat = unfold(text);
    expect(flat).not.toContain('RRULE');
    expect(flat).toContain('UID:ledger-event-7-20260925@financial-ledger');
    expect(flat).toContain('DTSTART;VALUE=DATE:20270915');
    expect(flat).not.toContain('DTSTART;VALUE=DATE:2024');
    expect((flat.match(/BEGIN:VEVENT/g) || []).length).toBe(24); // 2026 ~ 2049
  });

  test('이스케이프와 75바이트 접기 — 한글 글자 가운데서 자르지 않는다', () => {
    expect(escapeText('a\\b;c,d\ne')).toBe('a\\\\b\\;c\\,d\\ne');
    const line = `SUMMARY:${'가'.repeat(60)}`;
    const folded = foldLine(line);
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(1);
    parts.forEach(p => expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(75));
    expect(unfold(folded)).toBe(line);
  });

  test('가계부에서 — 앞으로 있는 일정만 고를 수 있다', () => {
    const { db } = createDatabase(SQL, null);
    addCalendarEvent(db, { title: '지난 일', date_from: '2026-01-05' });
    addCalendarEvent(db, { title: '끝난 반복', date_from: '2026-01-05', repeat_rule: JSON.stringify({ freq: 'daily', until: '2026-01-10' }) });
    const swim = addCalendarEvent(db, { title: '수영', date_from: '2026-01-07', repeat_rule: JSON.stringify({ freq: 'weekly', weekdays: [3] }) });
    skipCalendarEventOccurrence(db, swim, '2026-12-02');
    addCalendarEvent(db, { title: '다음 주', date_from: '2026-12-08' });
    const upcoming = buildLedgerICS(db, { today: '2026-12-01', now: NOW });
    expect(upcoming.count).toBe(2);
    expect(unfold(upcoming.text)).toContain('EXDATE;VALUE=DATE:20261202');
    expect(buildLedgerICS(db, { upcomingOnly: false, today: '2026-12-01', now: NOW }).count).toBe(4);
  });
});

describe('일정 색', () => {
  const types = () => getCalendarEventTypes(createDatabase(SQL, null).db);

  test('제목으로 종류 짐작 — 긴 낱말이 먼저, 흔한 낱말(저녁)보다 앞 순서(생신)', () => {
    const t = types();
    expect(guessEventType('민준 돌잔치', t)).toBe('occasion');
    expect(guessEventType('엄마 생신 저녁', t)).toBe('birthday');
    expect(guessEventType('치과 정기검진', t)).toBe('health');
    expect(guessEventType('영어 학원', t)).toBe('school');
    expect(guessEventType('자동차세 납부', t)).toBe('bill');
    expect(guessEventType('그냥 메모', t)).toBe('');
    // 사용자가 만든 유형의 이름도 낱말이 된다
    expect(guessEventType('주말 텃밭', [...t, { value: 'farm', label: '텃밭', color: '#000000' }])).toBe('farm');
    // 가계부에 없는 유형은 고르지 않는다
    expect(guessEventType('치과', t.filter(x => x.value !== 'health'))).toBe('');
  });

  test('고른 색은 그대로, 아니면 유형(일상은 짐작한 종류)의 색에 제목마다 정해진 밝기 차이', () => {
    const t = types();
    const colorOf = makeEventColorer(t);
    expect(colorOf({ title: 'x', event_type: 'general', color: '#123456' })).toBe('#123456');
    const health = t.find(x => x.value === 'health').color;
    const tones = new Set(['치과', '내과 진료', '병원 예약', '건강검진', '안과', '소아과'].map(title => colorOf({ title, event_type: 'general', color: '' })));
    tones.forEach(c => expect([health, shiftLightness(health, -0.09), shiftLightness(health, 0.07)]).toContain(c));
    expect(tones.size).toBeGreaterThan(1);
    // 같은 제목은 늘 같은 색
    expect(colorOf({ title: '치과', event_type: 'general' })).toBe(colorOf({ title: ' 치과 ', event_type: 'general' }));
    // 일상이 아닌 유형은 제목을 보지 않는다
    const trip = t.find(x => x.value === 'trip').color;
    expect([trip, shiftLightness(trip, -0.09), shiftLightness(trip, 0.07)]).toContain(colorOf({ title: '치과', event_type: 'trip' }));
  });

  test('밝기 차이는 흰 글씨가 읽히는 범위 안에서', () => {
    expect(shiftLightness('#9CA3AF', 0.07)).toBe('#9CA3AF'); // 이미 밝은 회색은 더 밝히지 않는다
    expect(shiftLightness('#14B8A6', -0.09)).not.toBe('#14B8A6');
    expect(shiftLightness('not-a-color', 0.1)).toBe('not-a-color');
  });
});
