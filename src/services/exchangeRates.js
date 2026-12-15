// 오늘 환율 (I-072) — AI 입력에서 외화 결제의 원화를 구할 환율이 없을 때만 쓴다
// (여행 일정에 환율이 없거나 붙일 여행 일정이 없고 — 말하지 않았고 날짜도 그 통화의 여행 기간이 아님 —, 원화 금액도
// 말하지 않았을 때 — receiptAssistant.resolveAmount·findTrip).
//
// 공개 환율 자료(currency-api, 하루 한 번 갱신)에서 원화 기준 환율표 하나를 받는다. 보내는 것은 'krw'라는 주소뿐이고
// 가계부 내용·쓴 통화는 보내지 않는다(어느 통화든 한 표로 셈). 받은 표는 이 기기 메모리에만 잠시 둔다.
// 못 받으면(연결 없음·멈춤·이상한 값) 빈 결과 — 원화는 예전처럼 사용자가 넣는다. 바깥으로 보내는 곳이 바뀌면
// public/privacy.html도 함께 고친다(AGENTS §1).

export const RATE_SOURCES = [
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/krw.min.json',
  'https://latest.currency-api.pages.dev/v1/currencies/krw.min.json',
];
const TIMEOUT_MS = 8000;
const CACHE_MS = 3 * 60 * 60 * 1000; // 3시간 — 자료는 하루 한 번 바뀐다
const STALE_DAYS = 7; // 표의 날짜가 이보다 오래됐으면(자료 갱신이 멈춤·오래된 사본) '오늘 환율'로 쓰지 않는다
const DAY_MS = 24 * 60 * 60 * 1000;

/** 표의 날짜('YYYY-MM-DD')가 오늘(now의 날짜)에서 STALE_DAYS일 안인지 — 날짜가 없으면 믿는다 */
function fresh(date, now) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return !date;
  const d = new Date(now);
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((today - new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()) / DAY_MS);
  return days <= STALE_DAYS;
}

/** 환율을 받으러 갈 때 보이는 진행 안내 (말로 입력·사진의 onProgress) */
export const RATE_PROGRESS = '오늘 환율을 받는 중…';

let cache = null; // { at, table: { jpy: 0.1223, ... } } — 1원이 그 통화로 얼마인지

/** 제한 시간과 바깥 취소를 함께 거는 신호 — 끝나면 clear() */
function timedSignal(outer, ms) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, ms);
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener('abort', stop, { once: true });
  }
  return {
    signal: controller.signal,
    clear: () => { clearTimeout(timer); if (outer) outer.removeEventListener('abort', stop); },
  };
}

async function loadTable({ signal, fetchImpl, now }) {
  for (const url of RATE_SOURCES) {
    if (signal?.aborted) return null;
    const t = timedSignal(signal, TIMEOUT_MS);
    try {
      // @latest는 브라우저가 오래(7일) 보관하라고 온다 — 늘 새로 확인한다
      const res = await fetchImpl(url, { signal: t.signal, cache: 'no-cache' });
      if (res.ok) {
        const body = await res.json();
        const table = body && typeof body.krw === 'object' ? body.krw : null;
        if (table && fresh(body.date, now)) return table;
      }
    } catch {
      // 다음 자료로 — 모두 못 받으면 null
    } finally {
      t.clear();
    }
  }
  return null;
}

/** 원화 기준 표 → 그 통화 1단위가 몇 원인지 (모르면 0) */
function krwPerUnit(table, currency) {
  const perKrw = Number(table?.[String(currency).toLowerCase()]);
  if (!(perKrw > 0) || !Number.isFinite(perKrw)) return 0;
  const rate = 1 / perKrw;
  return Number.isFinite(rate) ? Math.round(rate * 1e6) / 1e6 : 0;
}

/**
 * 통화들의 오늘 환율 — { JPY: 8.1756, ... } (1단위가 몇 원). 못 받은 통화는 빠진다(오류를 던지지 않는다).
 * signal: 취소하면 기다리지 않고 빈 결과. onFetch: 받으러 갈 때(받아 둔 표가 없을 때) 한 번 — 진행 안내. fetchImpl: 테스트용
 */
export async function fetchKrwRates(currencies, { signal, fetchImpl, now = Date.now(), onFetch } = {}) {
  const wanted = [...new Set((currencies || []).map(c => String(c || '').trim().toUpperCase()))]
    .filter(c => /^[A-Z]{3}$/.test(c) && c !== 'KRW');
  if (!wanted.length) return {};
  let table = cache && now - cache.at < CACHE_MS ? cache.table : null;
  if (!table) {
    const doFetch = fetchImpl || (typeof fetch === 'function' ? (...a) => fetch(...a) : null);
    if (!doFetch) return {};
    if (onFetch) onFetch();
    table = await loadTable({ signal, fetchImpl: doFetch, now });
    if (!table) return {};
    cache = { at: now, table };
  }
  if (signal?.aborted) return {};
  const out = {};
  wanted.forEach(c => {
    const rate = krwPerUnit(table, c);
    if (rate > 0) out[c] = rate;
  });
  return out;
}

/** 원화를 못 구한 외화 추천의 통화들 — 이 통화들만 오늘 환율을 받는다 */
export function currenciesNeedingRate(suggestions) {
  return [...new Set((suggestions || [])
    .filter(s => s && (s.amount === null || s.amount === undefined) && Number(s.foreignAmount) > 0 && s.currency && s.currency !== 'KRW')
    .map(s => s.currency))];
}

/**
 * 추천을 만들고, 원화를 못 구한 외화 건이 있으면 오늘 환율을 받아 한 번 더 만든다.
 * build(fxRates) → 추천 배열, listOf(결과) → 추천 배열(기본은 결과 그대로). 환율을 못 받으면 처음 결과
 */
export async function withTodayRates(build, { signal, fetchImpl, onFetch, listOf = r => r } = {}) {
  const first = build({});
  const need = currenciesNeedingRate(listOf(first));
  if (!need.length) return first;
  const fxRates = await fetchKrwRates(need, { signal, fetchImpl, onFetch });
  return Object.keys(fxRates).length ? build(fxRates) : first;
}

/** 테스트용 — 받아 둔 표를 비운다 */
export function clearRateCache() {
  cache = null;
}
