// 모든 테스트에 앞서 (vite.config.mjs test.setupFiles)
import { afterEach } from 'vitest';
import { clearRateCache, RATE_SOURCES } from './services/exchangeRates';

// 바깥 환율 자료(I-072)에 닿지 않는다 — AI 입력 테스트의 외화 결제가 실제 환율을 받아 결과가 날마다 달라지지 않게.
// 환율을 받는 경우를 시험하려면 그 테스트에서 fetch를 바꾼다(vi.stubGlobal) — 다른 주소는 그대로 둔다
const realFetch = global.fetch;
global.fetch = (url, ...rest) => {
  const href = String(url?.url || url);
  if (RATE_SOURCES.some(src => href === src)) return Promise.reject(new TypeError('테스트에서는 환율을 받지 않습니다'));
  return realFetch ? realFetch(url, ...rest) : Promise.reject(new TypeError('fetch 없음'));
};

// 받아 둔 환율이 다음 테스트로 넘어가지 않게
afterEach(() => { clearRateCache(); });
