import {
  normalizeRepeatRule, serializeRepeatRule, repeatRuleError, expandOccurrences, describeRepeat, repeatPresets,
  presetKeyOf, repeatByChoices, firstOccurrence, isOccurrence, countOccurrencesBefore, lastOccurrenceBefore,
  lastOccurrence, toRRule, fromRRule, followStart, hasVisibleBefore, hasVisibleOther, periodStart, sameRepeatPositions,
} from '../eventRepeat';
import { lunarToSolar, solarToLunar, lunarMonthDays, LUNAR_LAST_YEAR } from '../lunar';
import { LUNAR_FIRST_YEAR, LUNAR_TABLE } from '../../data/lunarTable';
import HOLIDAYS_BY_YEAR from '../../data/holidays';

// 공휴일 데이터(우주항공청 월력요항)의 설날·추석·부처님오신날 — 음력 표와 따로 만든 자료라 견주기 좋다
const HOLIDAY_LUNAR = Object.entries(HOLIDAYS_BY_YEAR).map(([year, list]) => ({
  year: Number(year),
  seollal: list.find(h => h.name === '설날')?.date,
  chuseok: list.find(h => h.name === '추석')?.date,
  buddha: list.find(h => h.name === '부처님오신날')?.date,
}));

const starts = (ev, from, to, skips) => expandOccurrences(ev, from, to, skips).map(o => o.date_from);
const ev = (date_from, rule, date_to = '') => ({ date_from, date_to, repeat_rule: JSON.stringify(rule) });

describe('음력 (I-069)', () => {
  test('설날·추석·부처님오신날이 공휴일 데이터와 같다', () => {
    expect(HOLIDAY_LUNAR.length).toBeGreaterThanOrEqual(2);
    HOLIDAY_LUNAR.forEach(({ year, seollal, chuseok, buddha }) => {
      expect(lunarToSolar(year, 1, 1)).toBe(seollal);
      expect(lunarToSolar(year, 8, 15)).toBe(chuseok);
      expect(lunarToSolar(year, 4, 8)).toBe(buddha);
    });
  });

  test('알려진 날 — 윤달과 한국·중국 음력이 다른 해', () => {
    expect(lunarToSolar(2024, 1, 1)).toBe('2024-02-10');
    expect(lunarToSolar(2025, 1, 1)).toBe('2025-01-29');
    expect(lunarToSolar(2028, 1, 1)).toBe('2028-01-27'); // 중국 음력은 1월 26일
    expect(lunarToSolar(2020, 4, 1, true)).toBe('2020-05-23'); // 윤4월
    expect(lunarToSolar(2023, 2, 1, true)).toBe('2023-03-22'); // 윤2월
    expect(lunarToSolar(2025, 6, 1, true)).toBe('2025-07-25'); // 윤6월
    expect(solarToLunar('2017-06-24')).toEqual({ year: 2017, month: 5, day: 1, leap: true });
    expect(lunarToSolar(2024, 4, 1, true)).toBeNull(); // 2024년엔 윤4월이 없다
  });

  test('표가 이어진다 — 해마다 섣달 그믐 다음 날이 설날', () => {
    for (let y = LUNAR_FIRST_YEAR; y < LUNAR_FIRST_YEAR + LUNAR_TABLE.length - 1; y++) {
      const lastDay = lunarMonthDays(y, 12, false);
      expect([29, 30]).toContain(lastDay);
      const last = lunarToSolar(y, 12, lastDay);
      const [a, b] = [last, lunarToSolar(y + 1, 1, 1)].map(s => Date.UTC(...s.split('-').map((v, i) => (i === 1 ? v - 1 : +v))));
      expect(b - a).toBe(86400000);
    }
  });

  test('양력 → 음력 → 양력이 제자리 (표 전체를 띄엄띄엄)', () => {
    for (let t = Date.UTC(1950, 2, 1); t <= Date.UTC(2049, 11, 31); t += 86400000 * 13) {
      const d = new Date(t);
      const s = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      const l = solarToLunar(s);
      expect(lunarToSolar(l.year, l.month, l.day, l.leap)).toBe(s);
    }
  });

  test('표 밖은 null — 표의 마지막 음력 해가 걸친 2050년 1월 초는 읽는다', () => {
    expect(solarToLunar('2050-01-10')).toMatchObject({ year: 2049, month: 12 });
    expect(lunarToSolar(LUNAR_LAST_YEAR + 1, 1, 1)).toBeNull();
    expect(solarToLunar('1949-06-01')).toBeNull();
    expect(lunarToSolar(2026, 1, 31)).toBeNull();
  });
});

describe('반복 규칙 다듬기·검사', () => {
  test('반복 아님·모르는 값은 null, 범위 밖은 기본값', () => {
    expect(normalizeRepeatRule('', '2026-12-01')).toBeNull();
    expect(normalizeRepeatRule('{bad', '2026-12-01')).toBeNull();
    expect(normalizeRepeatRule({ freq: 'hourly' }, '2026-12-01')).toBeNull();
    expect(normalizeRepeatRule({ freq: 'weekly', interval: 500, weekdays: [9, 'x'] }, '2026-12-02'))
      .toEqual({ freq: 'weekly', interval: 1, weekdays: [3], until: '', count: 0 });
    expect(normalizeRepeatRule({ freq: 'monthly', by: 'lunar', count: 5, until: '2027-01-01' }, '2026-12-01'))
      .toEqual({ freq: 'monthly', interval: 1, by: 'date', day: 1, until: '', count: 5 });
    // 기준은 적힌 것이 먼저, 비었거나 범위 밖이면 시작일로
    expect(normalizeRepeatRule({ freq: 'monthly', by: 'date', day: 15 }, '2026-12-01').day).toBe(15);
    expect(normalizeRepeatRule({ freq: 'monthly', by: 'date', day: 40 }, '2026-12-01').day).toBe(1);
    expect(normalizeRepeatRule({ freq: 'yearly', by: 'nth' }, '2026-11-26')).toMatchObject({ month: 11, nth: 4, weekday: 4 });
    expect(normalizeRepeatRule({ freq: 'yearly', by: 'lunar' }, '2026-09-25')).toMatchObject({ lmonth: 8, lday: 15 });
    expect(normalizeRepeatRule({ freq: 'yearly', by: 'lunar' }, '2026-09-25').month).toBeUndefined();
    expect(serializeRepeatRule({ freq: 'daily' }, '2026-12-01')).toBe('{"freq":"daily","interval":1,"until":"","count":0}');
  });

  test('막는 것 — 시작일 없음, 종료일이 앞, 기간이 간격보다 김, 반복 날이 없음', () => {
    expect(repeatRuleError({ freq: 'daily' }, '')).toMatch('시작일');
    expect(repeatRuleError({ freq: 'daily', until: '2026-11-30' }, '2026-12-01')).toMatch('종료일');
    expect(repeatRuleError({ freq: 'weekly' }, '2026-12-01', '2026-12-08')).toMatch('간격');
    expect(repeatRuleError({ freq: 'weekly' }, '2026-12-01', '2026-12-07')).toBe('');
    expect(repeatRuleError({ freq: 'daily' }, '2026-12-01', '2026-12-02')).toMatch('간격');
    expect(repeatRuleError({ freq: 'weekly', weekdays: [1], until: '2026-12-02' }, '2026-12-01')).toMatch('해당하는 날');
    expect(repeatRuleError({ freq: 'yearly', by: 'lunar' }, '1949-03-01')).toMatch('음력');
    expect(repeatRuleError('', '')).toBe('');
  });
});

describe('반복 날짜 펼치기', () => {
  test('매일·N일마다', () => {
    expect(starts(ev('2026-12-30', { freq: 'daily' }), '2026-12-29', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(starts(ev('2026-12-01', { freq: 'daily', interval: 3 }), '2026-12-05', '2026-12-12')).toEqual(['2026-12-07', '2026-12-10']);
  });

  test('매주 여러 요일·2주마다 — 시작일이 든 주부터', () => {
    // 2026-12-02 수요일, 월·수·금
    expect(starts(ev('2026-12-02', { freq: 'weekly', weekdays: [1, 3, 5] }), '2026-11-30', '2026-12-13'))
      .toEqual(['2026-12-02', '2026-12-04', '2026-12-07', '2026-12-09', '2026-12-11']);
    expect(starts(ev('2026-12-02', { freq: 'weekly', interval: 2, weekdays: [3] }), '2026-12-01', '2027-01-10'))
      .toEqual(['2026-12-02', '2026-12-16', '2026-12-30']);
    // 주중 매일
    expect(starts(ev('2026-12-04', { freq: 'weekly', weekdays: [1, 2, 3, 4, 5] }), '2026-12-04', '2026-12-08'))
      .toEqual(['2026-12-04', '2026-12-07', '2026-12-08']);
  });

  test('먼 달을 펼쳐도 같은 날 — 빨리 건너뛰기가 맞다', () => {
    const e = ev('2020-01-01', { freq: 'weekly', interval: 3, weekdays: [0, 4] });
    const all = starts(e, '2020-01-01', '2026-12-31');
    expect(starts(e, '2026-12-01', '2026-12-31')).toEqual(all.filter(d => d >= '2026-12-01'));
    const d = ev('2019-03-05', { freq: 'daily', interval: 7 });
    expect(starts(d, '2026-12-01', '2026-12-31')).toEqual(starts(d, '2019-01-01', '2026-12-31').filter(x => x >= '2026-12-01'));
  });

  test('매월 31일은 31일이 없는 달을 건너뛰고, 마지막 날은 달마다 끝날', () => {
    expect(starts(ev('2026-01-31', { freq: 'monthly' }), '2026-01-01', '2026-06-30'))
      .toEqual(['2026-01-31', '2026-03-31', '2026-05-31']);
    expect(starts(ev('2026-01-31', { freq: 'monthly', by: 'last_day' }), '2026-01-01', '2026-04-30'))
      .toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  });

  test('매월 몇째 주·마지막 주 요일', () => {
    // 2026-12-16은 셋째 주 수요일
    expect(starts(ev('2026-12-16', { freq: 'monthly', by: 'nth' }), '2026-12-01', '2027-03-31'))
      .toEqual(['2026-12-16', '2027-01-20', '2027-02-17', '2027-03-17']);
    // 2026-12-30은 마지막 주 수요일
    expect(starts(ev('2026-12-30', { freq: 'monthly', by: 'last_week' }), '2026-12-01', '2027-03-31'))
      .toEqual(['2026-12-30', '2027-01-27', '2027-02-24', '2027-03-31']);
    // 다섯째 주는 없는 달을 건너뛴다 (2026-12-30 = 다섯째 주 수요일)
    expect(starts(ev('2026-12-30', { freq: 'monthly', by: 'nth' }), '2026-12-01', '2027-04-30'))
      .toEqual(['2026-12-30', '2027-03-31']);
  });

  test('매년 — 날짜, 2월 29일은 윤년만, N째 요일, 음력', () => {
    expect(starts(ev('2024-02-29', { freq: 'yearly' }), '2024-01-01', '2032-12-31')).toEqual(['2024-02-29', '2028-02-29', '2032-02-29']);
    // 어버이날처럼 날짜 — 3년마다
    expect(starts(ev('2026-05-08', { freq: 'yearly', interval: 3 }), '2026-01-01', '2033-01-01')).toEqual(['2026-05-08', '2029-05-08', '2032-05-08']);
    // 2026-11-26 = 11월 넷째 주 목요일
    expect(starts(ev('2026-11-26', { freq: 'yearly', by: 'nth' }), '2026-01-01', '2028-12-31')).toEqual(['2026-11-26', '2027-11-25', '2028-11-23']);
    // 음력 8월 15일(추석) — 해마다 양력 날짜가 다르다
    expect(starts(ev('2026-09-25', { freq: 'yearly', by: 'lunar' }), '2026-01-01', '2028-12-31')).toEqual(['2026-09-25', '2027-09-15', '2028-10-03']);
  });

  test('음력 30일이 없는 해는 29일, 윤달에 시작했으면 평달로', () => {
    // 음력 2026년 1월은 30일까지 있는지 표에서 읽고, 없는 해는 29일
    const start = lunarToSolar(2026, 12, lunarMonthDays(2026, 12)); // 섣달 그믐
    const got = starts(ev(start, { freq: 'yearly', by: 'lunar' }), start, '2031-12-31');
    got.forEach((d) => {
      const l = solarToLunar(d);
      expect(l.month).toBe(12);
      expect(l.day).toBe(Math.min(lunarMonthDays(2026, 12), lunarMonthDays(l.year, 12)));
    });
    expect(got.length).toBe(5);
    // 2025 윤6월 10일에 시작 — 다음 해부터 평달 6월 10일
    const leapStart = lunarToSolar(2025, 6, 10, true);
    expect(starts(ev(leapStart, { freq: 'yearly', by: 'lunar' }), '2025-01-01', '2026-12-31')).toEqual([lunarToSolar(2026, 6, 10)]);
  });

  test('끝 — 날짜까지·횟수, 지운 날도 횟수에 센다', () => {
    expect(starts(ev('2026-12-01', { freq: 'daily', until: '2026-12-03' }), '2026-12-01', '2026-12-31')).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    const counted = ev('2026-12-01', { freq: 'weekly', weekdays: [2], count: 3 });
    expect(starts(counted, '2026-12-01', '2027-12-31')).toEqual(['2026-12-01', '2026-12-08', '2026-12-15']);
    expect(starts(counted, '2026-12-01', '2027-12-31', new Set(['2026-12-08']))).toEqual(['2026-12-01', '2026-12-15']);
    expect(lastOccurrence(counted.repeat_rule, '2026-12-01')).toBe('2026-12-15');
    expect(lastOccurrence({ freq: 'daily' }, '2026-12-01')).toBeNull();
  });

  test('여러 날짜 일정은 기간이 겹치면 보인다', () => {
    const trip = ev('2026-12-30', { freq: 'monthly' }, '2027-01-02');
    expect(expandOccurrences(trip, '2027-01-01', '2027-01-31')).toEqual([
      { date_from: '2026-12-30', date_to: '2027-01-02' },
      { date_from: '2027-01-30', date_to: '2027-02-02' },
    ]);
  });

  test('첫 날·그날인지·앞선 수·앞선 마지막 날', () => {
    const r = { freq: 'weekly', weekdays: [1, 3] };
    expect(firstOccurrence(r, '2026-12-01')).toBe('2026-12-02'); // 화요일 시작, 월·수 반복
    expect(isOccurrence(r, '2026-12-01', '2026-12-07')).toBe(true);
    expect(isOccurrence(r, '2026-12-01', '2026-12-08')).toBe(false);
    expect(countOccurrencesBefore(r, '2026-12-01', '2026-12-09')).toBe(2);
    expect(countOccurrencesBefore(r, '2026-12-01', '2026-12-02')).toBe(0);
    expect(lastOccurrenceBefore(r, '2026-12-01', '2026-12-09')).toBe('2026-12-07');
    expect(lastOccurrenceBefore(r, '2026-12-01', '2026-12-02')).toBeNull();
  });
});

describe('기준을 규칙에 적는다 — 반복 일정의 한 날에서 고친 규칙의 뜻이 바뀌지 않게', () => {
  test('시작일과 다른 기준 — 매월 10일을 1월 6일 시작으로', () => {
    const r = normalizeRepeatRule({ freq: 'monthly', by: 'date', day: 10 }, '2026-03-10');
    expect(firstOccurrence(r, '2026-01-06')).toBe('2026-01-10');
    expect(starts({ date_from: '2026-01-06', repeat_rule: r }, '2026-01-01', '2026-03-31')).toEqual(['2026-01-10', '2026-02-10', '2026-03-10']);
    expect(describeRepeat(r, '2026-01-06')).toBe('매월 10일');
    // 음력 30일 — 29일에 보이는 해에서 열어도 기준은 30일 그대로
    const lunar = normalizeRepeatRule({ freq: 'yearly', by: 'lunar', lmonth: 1, lday: 30 }, lunarToSolar(2027, 1, 29));
    expect(lunar.lday).toBe(30);
  });

  test('시작일이 반복하는 날이 아니면 첫 반복은 그 뒤 — 주중 매일을 토요일에', () => {
    expect(firstOccurrence({ freq: 'weekly', weekdays: [1, 2, 3, 4, 5] }, '2026-01-03')).toBe('2026-01-05');
  });

  test('날짜를 옮기면 옛 날짜에서 읽은 기준만 따라간다', () => {
    const weekly = { freq: 'weekly', interval: 1, weekdays: [1, 3] };
    expect(followStart(weekly, '2026-01-14', '2026-01-15').weekdays).toEqual([1, 4]); // 수 → 목
    expect(followStart(weekly, '2026-01-13', '2026-01-15').weekdays).toEqual([1, 3]); // 화는 기준이 아니었다
    const monthly = normalizeRepeatRule({ freq: 'monthly', by: 'date' }, '2026-03-10');
    expect(followStart(monthly, '2026-03-10', '2026-03-11').day).toBe(11);
    const nth = normalizeRepeatRule({ freq: 'monthly', by: 'nth' }, '2026-12-16');
    expect(followStart(nth, '2026-12-16', '2026-12-03')).toMatchObject({ nth: 1, weekday: 4 });
    const custom = { ...monthly, day: 20 };
    expect(followStart(custom, '2026-03-10', '2026-03-11').day).toBe(20);
    const lunar = normalizeRepeatRule({ freq: 'yearly', by: 'lunar' }, '2026-09-25');
    expect(followStart(lunar, '2026-09-25', '2026-09-26')).toMatchObject({ lmonth: 8, lday: 16 });
  });

  test('보이는 반복 — 지운 날을 빼고 앞에·그 밖에 남는지', () => {
    const r = { freq: 'weekly', weekdays: [1], count: 3 }; // 1/5, 1/12, 1/19
    expect(hasVisibleBefore(r, '2026-01-05', '2026-01-12', ['2026-01-05'])).toBe(false);
    expect(hasVisibleBefore(r, '2026-01-05', '2026-01-12', [])).toBe(true);
    expect(hasVisibleOther(r, '2026-01-05', '2026-01-19', ['2026-01-05', '2026-01-12'])).toBe(false);
    expect(hasVisibleOther({ freq: 'weekly', weekdays: [1] }, '2026-01-05', '2026-01-05', ['2026-01-12'])).toBe(true);
  });

  test('반복 단위의 첫날 — 원래 시작일이 든 주·달·해부터 새 규칙을 센다', () => {
    expect(periodStart({ freq: 'weekly' }, '2026-01-07')).toBe('2026-01-04');
    expect(periodStart({ freq: 'monthly' }, '2026-01-07')).toBe('2026-01-01');
    expect(periodStart({ freq: 'yearly' }, '2026-07-07')).toBe('2026-01-01');
    expect(periodStart({ freq: 'yearly', by: 'lunar' }, '2026-07-07')).toBe('2026-02-17');
    expect(periodStart({ freq: 'daily' }, '2026-07-07')).toBe('2026-07-07');
  });

  test('같은 자리인지 — 끝은 보지 않는다', () => {
    expect(sameRepeatPositions({ freq: 'weekly', weekdays: [3], count: 4 }, { freq: 'weekly', weekdays: [3] }, '2026-12-02')).toBe(true);
    expect(sameRepeatPositions({ freq: 'monthly' }, { freq: 'monthly' }, '2026-12-02', '2026-12-03')).toBe(false);
  });
});

describe('보이는 글·빠른 선택', () => {
  test('설명', () => {
    expect(describeRepeat({ freq: 'daily' }, '2026-12-01')).toBe('매일');
    expect(describeRepeat({ freq: 'weekly', weekdays: [1, 2, 3, 4, 5] }, '2026-12-01')).toBe('주중 매일 (월~금)');
    expect(describeRepeat({ freq: 'weekly', interval: 2, weekdays: [1, 3], count: 10 }, '2026-12-02')).toBe('2주마다 월·수요일, 10회');
    expect(describeRepeat({ freq: 'monthly', by: 'nth' }, '2026-12-16')).toBe('매월 셋째 주 수요일');
    expect(describeRepeat({ freq: 'monthly', by: 'last_day', until: '2027-06-30' }, '2026-12-31')).toBe('매월 마지막 날, 2027년 6월 30일까지');
    expect(describeRepeat({ freq: 'yearly', by: 'lunar' }, '2026-09-25')).toBe('매년 음력 8월 15일');
    expect(describeRepeat({ freq: 'yearly', interval: 2, by: 'last_week' }, '2026-12-30')).toBe('2년마다 12월 마지막 주 수요일');
    expect(describeRepeat('', '2026-12-01')).toBe('');
  });

  test('빠른 선택과 직접 설정 구분', () => {
    const presets = repeatPresets('2026-12-02');
    expect(presets.map(p => p.label)).toEqual(['매일', '주중 매일 (월~금)', '매주 수요일', '매월 2일', '매년 12월 2일', '매년 음력 10월 24일']);
    expect(presetKeyOf({ freq: 'weekly', weekdays: [3], count: 4 }, '2026-12-02')).toBe('weekly');
    expect(presetKeyOf({ freq: 'weekly', weekdays: [3, 5] }, '2026-12-02')).toBe('custom');
    expect(presetKeyOf('', '2026-12-02')).toBe('');
  });

  test('어느 날 고르기 — 마지막 주·마지막 날은 그럴 때만', () => {
    expect(repeatByChoices('monthly', '2026-12-16').map(c => c.by)).toEqual(['date', 'nth']);
    expect(repeatByChoices('monthly', '2026-12-31').map(c => c.label)).toEqual(['31일', '다섯째 주 목요일', '마지막 주 목요일', '마지막 날']);
    expect(repeatByChoices('yearly', '2026-12-02').map(c => c.by)).toEqual(['date', 'nth', 'lunar']);
  });
});

describe('iCalendar RRULE', () => {
  test('규칙 → RRULE', () => {
    expect(toRRule({ freq: 'weekly', interval: 2, weekdays: [1, 3], count: 10 }, '2026-12-02')).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10');
    expect(toRRule({ freq: 'monthly', by: 'nth' }, '2026-12-16')).toBe('FREQ=MONTHLY;BYDAY=3WE');
    expect(toRRule({ freq: 'monthly', by: 'last_day', until: '2027-06-30' }, '2026-12-31')).toBe('FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20270630');
    expect(toRRule({ freq: 'yearly' }, '2026-05-08')).toBe('FREQ=YEARLY;BYMONTH=5;BYMONTHDAY=8');
    expect(toRRule({ freq: 'yearly', by: 'lunar' }, '2026-09-25')).toBeNull();
  });

  test('RRULE → 규칙 (되돌리면 같다), 나타낼 수 없는 것은 null', () => {
    const cases = [
      [{ freq: 'weekly', interval: 2, weekdays: [1, 3], count: 10 }, '2026-12-02'],
      [{ freq: 'monthly', by: 'nth' }, '2026-12-16'],
      [{ freq: 'monthly', by: 'last_week' }, '2026-12-30'],
      [{ freq: 'monthly', by: 'last_day', until: '2027-06-30' }, '2026-12-31'],
      [{ freq: 'yearly' }, '2026-05-08'],
      [{ freq: 'daily', interval: 3 }, '2026-12-01'],
    ];
    cases.forEach(([rule, start]) => {
      expect(fromRRule(toRRule(rule, start), start)).toEqual(normalizeRepeatRule(rule, start));
    });
    expect(fromRRule('FREQ=YEARLY;RSCALE=KOREAN', '2026-09-25')).toEqual(normalizeRepeatRule({ freq: 'yearly', by: 'lunar' }, '2026-09-25'));
    // 시작일과 다른 날도 기준으로 적는다 — 저장할 때 시작일을 첫 반복 날로 맞춘다
    expect(fromRRule('FREQ=MONTHLY;BYMONTHDAY=15', '2026-12-01')).toMatchObject({ freq: 'monthly', by: 'date', day: 15 });
    expect(fromRRule('FREQ=YEARLY;BYMONTH=5;BYDAY=2SU', '2026-12-01')).toMatchObject({ month: 5, by: 'nth', nth: 2, weekday: 0 });
    expect(fromRRule('FREQ=MONTHLY;BYDAY=MO', '2026-12-01')).toBeNull(); // 매월 모든 월요일
    expect(fromRRule('FREQ=MONTHLY;BYMONTHDAY=1,15', '2026-12-01')).toBeNull();
    expect(fromRRule('FREQ=DAILY;BYHOUR=9', '2026-12-01')).toBeNull();
    expect(fromRRule('FREQ=HOURLY', '2026-12-01')).toBeNull();
    expect(fromRRule('FREQ=WEEKLY;BYDAY=XX', '2026-12-01')).toBeNull();
    expect(fromRRule('RRULE:FREQ=WEEKLY', '2026-12-01')).toEqual(normalizeRepeatRule({ freq: 'weekly', weekdays: [2] }, '2026-12-01'));
  });
});
