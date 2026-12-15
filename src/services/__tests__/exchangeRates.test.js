// 오늘 환율 (I-072) — AI 입력에서 외화 결제의 원화를 구할 환율이 없을 때만 공개 환율 자료에서 받는다
import { fetchKrwRates, currenciesNeedingRate, withTodayRates, RATE_SOURCES } from '../exchangeRates';

// 1원이 그 통화로 얼마인지 — 1 JPY = 8.1756원, 1 USD ≈ 1,380원
const TABLE = { krw: 1, jpy: 0.12231523, usd: 0.00072464, eur: 0 };
const ok = body => ({ ok: true, json: async () => body });

test('원화 기준 표 하나로 통화마다 1단위가 몇 원인지 — 원화·이상한 값·표에 없는 통화는 뺀다', async () => {
  const fetchImpl = vi.fn(async () => ok({ date: '2026-12-04', krw: TABLE }));
  // 표의 날짜가 7일 안이어야 쓴다 — 실제 오늘에 기대지 않게 그 다음 날로 고정
  const rates = await fetchKrwRates(['JPY', 'usd', 'KRW', 'EUR', 'XYZ', '엔', ''], { fetchImpl, now: Date.UTC(2026, 11, 5, 3) });
  expect(rates).toEqual({ JPY: 8.175597, USD: 1379.995584 });
  // 보내는 것은 정해진 주소뿐(쓴 통화를 보내지 않는다), 브라우저에 오래 보관된 표를 쓰지 않는다
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls[0][0]).toBe(RATE_SOURCES[0]);
  expect(fetchImpl.mock.calls[0][1]).toMatchObject({ cache: 'no-cache' });
});

test('받은 표는 잠시(3시간) 다시 쓴다 — 그 뒤에는 새로 받는다', async () => {
  const fetchImpl = vi.fn(async () => ok({ krw: TABLE }));
  const now = Date.UTC(2026, 11, 5, 3);
  await fetchKrwRates(['JPY'], { fetchImpl, now });
  expect(await fetchKrwRates(['USD'], { fetchImpl, now: now + 60 * 60 * 1000 })).toEqual({ USD: 1379.995584 });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  await fetchKrwRates(['USD'], { fetchImpl, now: now + 3 * 60 * 60 * 1000 });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

test('첫 자료를 못 받으면 다음 자료로, 모두 못 받으면 빈 결과 — 오류를 던지지 않는다', async () => {
  const second = vi.fn(async (url) => (url === RATE_SOURCES[0] ? { ok: false, json: async () => ({}) } : ok({ krw: TABLE })));
  expect(await fetchKrwRates(['JPY'], { fetchImpl: second })).toEqual({ JPY: 8.175597 });
  expect(second.mock.calls.map(c => c[0])).toEqual(RATE_SOURCES);

  const down = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
  const { clearRateCache } = await import('../exchangeRates');
  clearRateCache();
  expect(await fetchKrwRates(['JPY'], { fetchImpl: down })).toEqual({});
  expect(down).toHaveBeenCalledTimes(RATE_SOURCES.length);

  // 모양이 다른 응답
  clearRateCache();
  expect(await fetchKrwRates(['JPY'], { fetchImpl: async () => ok({ rates: {} }) })).toEqual({});
  // 외화가 없으면 받지 않는다
  const none = vi.fn();
  expect(await fetchKrwRates(['KRW', null], { fetchImpl: none })).toEqual({});
  expect(none).not.toHaveBeenCalled();
});

test('표의 날짜가 오래됐으면(7일 넘게) 오늘 환율로 쓰지 않고 다음 자료로 — 받으러 갈 때 한 번 알린다', async () => {
  const now = new Date(2026, 11, 5, 13).getTime();
  const old = vi.fn(async url => ok({ date: url === RATE_SOURCES[0] ? '2026-11-20' : '2026-12-04', krw: TABLE }));
  const onFetch = vi.fn();
  expect(await fetchKrwRates(['JPY'], { fetchImpl: old, now, onFetch })).toEqual({ JPY: 8.175597 });
  expect(old).toHaveBeenCalledTimes(2);
  expect(onFetch).toHaveBeenCalledTimes(1);
  await fetchKrwRates(['JPY'], { fetchImpl: old, now, onFetch }); // 받아 둔 표 — 다시 알리지 않는다
  expect(onFetch).toHaveBeenCalledTimes(1);

  const { clearRateCache } = await import('../exchangeRates');
  clearRateCache();
  const stale = vi.fn(async () => ok({ date: '2026-11-27', krw: TABLE }));
  expect(await fetchKrwRates(['JPY'], { fetchImpl: stale, now })).toEqual({});
  expect(await fetchKrwRates(['JPY'], { fetchImpl: async () => ok({ date: '2026-11-28', krw: TABLE }), now })).toEqual({ JPY: 8.175597 });
});

test('취소하면 기다리지 않고 빈 결과 — 받던 요청도 끊는다', async () => {
  const controller = new AbortController();
  let seen;
  const fetchImpl = vi.fn((url, { signal }) => new Promise((resolve, reject) => {
    seen = signal;
    signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }));
  const pending = fetchKrwRates(['JPY'], { fetchImpl, signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  expect(await pending).toEqual({});
  expect(seen.aborted).toBe(true);
  expect(fetchImpl).toHaveBeenCalledTimes(1); // 다음 자료로 넘어가지 않는다
});

test('원화를 못 구한 외화 건의 통화만 받는다 — 원화·이미 원화를 구한 건·금액 모르는 건은 빼고, 다시 만든다', async () => {
  const list = [
    { currency: 'JPY', foreignAmount: 3000, amount: null },
    { currency: 'JPY', foreignAmount: 500, amount: null },
    { currency: 'USD', foreignAmount: 20, amount: 27000 },  // 여행 일정의 환율로 구했다
    { currency: 'EUR', foreignAmount: null, amount: null }, // 금액을 못 읽었다
    { currency: 'KRW', foreignAmount: null, amount: null },
  ];
  expect(currenciesNeedingRate(list)).toEqual(['JPY']);

  const build = vi.fn(fx => (fx.JPY ? [{ currency: 'JPY', foreignAmount: 3000, amount: Math.round(3000 * fx.JPY) }] : list));
  const fetchImpl = vi.fn(async () => ok({ krw: TABLE }));
  expect(await withTodayRates(build, { fetchImpl })).toEqual([{ currency: 'JPY', foreignAmount: 3000, amount: 24527 }]);
  expect(build.mock.calls.map(c => c[0])).toEqual([{}, { JPY: 8.175597 }]);

  // 받을 것이 없으면 한 번만 만들고 받지 않는다
  const plain = vi.fn(() => [{ currency: 'KRW', foreignAmount: null, amount: 5000 }]);
  const unused = vi.fn();
  await withTodayRates(plain, { fetchImpl: unused });
  expect(plain).toHaveBeenCalledTimes(1);
  expect(unused).not.toHaveBeenCalled();
});
