/**
 * 조회를 돌리는 자리 (I-082) — 보통은 일꾼(askWorker)에서 돌리고 오래 걸리면 멈춘다. 일꾼을 쓸 수 없으면 화면과 같은 자리에서(askCopy가 미리 막는다).
 *
 *  - 조회 하나는 LOOKUP_MS, 한 질문의 조회를 모두 더해 BUDGET_MS까지 — 넘으면 일꾼을 멈추고 AI에게 좁히라고 알린다. 다음 조회 때 새로 연다.
 *  - 일꾼이 한 번 열리지 않으면 앱을 연 동안에는 다시 해 보지 않는다(질문마다 기다리지 않게).
 */
import { LookupError, createCopy, runLookup } from './askCopy';

const LOOKUP_MS = 8000;
const BUDGET_MS = 30000;
const START_MS = 10000;

let workerBroken = false;

/** 테스트에서 일꾼을 다시 쓰게 */
export const resetLookupWorker = () => { workerBroken = false; };

export function abortError() {
  const e = new Error('요청을 취소했습니다');
  e.name = 'AbortError';
  return e;
}

class SlowError extends Error {}

/** 일꾼에게 하나를 보내고 답을 기다린다 — 늦으면 SlowError, 취소하면 AbortError, 일꾼이 죽으면 Error */
const talk = (worker, msg, ms, signal) => new Promise((resolve, reject) => {
  let timer = null;
  let onAbort = null;
  const done = settle => (value) => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    worker.onmessage = null;
    worker.onerror = null;
    settle(value);
  };
  const fail = done(reject);
  onAbort = () => fail(abortError());
  timer = setTimeout(() => fail(new SlowError('늦음')), ms);
  signal?.addEventListener('abort', onAbort);
  worker.onmessage = e => done(resolve)(e.data);
  worker.onerror = (e) => { e?.preventDefault?.(); fail(new Error(e?.message || '일꾼이 멈췄습니다')); };
  worker.postMessage(msg);
});

/**
 * 질문 하나의 조회들. tables는 askData의 표, Database는 일꾼을 못 쓸 때 사본을 만들 sql.js의 Database.
 * run(sql, signal) → { columns, rows, rowCount, more } — 틀리거나 너무 큰 조회는 LookupError. 다 쓰면 close().
 */
export function openLookups(tables, Database) {
  let worker = null;
  let local = null;
  let spent = 0;

  const stop = () => { if (worker) worker.terminate(); worker = null; };

  async function start(signal) {
    try {
      worker = new Worker(new URL('./askWorker.js', import.meta.url), { type: 'module' });
      const answer = await talk(worker, { tables: tables.map(({ name, cols, rows }) => ({ name, cols, rows })) }, START_MS, signal);
      if (!answer.ready) throw new Error(answer.failed);
    } catch (e) {
      stop();
      if (e?.name === 'AbortError') throw e;
      workerBroken = true;
    }
  }

  async function run(sql, signal) {
    if (signal?.aborted) throw abortError();
    if (spent >= BUDGET_MS) throw new LookupError('찾아볼 수 있는 시간을 다 썼습니다 — 지금까지 찾은 것으로 답하세요');
    if (!worker && !workerBroken && typeof Worker !== 'undefined') await start(signal);
    if (!worker) {
      if (!local) local = createCopy(Database, tables);
      return runLookup(local, sql);
    }
    const from = Date.now();
    let answer;
    try {
      answer = await talk(worker, { sql }, Math.min(LOOKUP_MS, BUDGET_MS - spent), signal);
    } catch (e) {
      stop();
      if (e?.name === 'AbortError') throw e;
      throw new LookupError(e instanceof SlowError
        ? '너무 오래 걸려 멈췄습니다 — 먼저 WITH로 모은 뒤 잇거나 조건을 좁히세요'
        : '조회하다 멈췄습니다 — 더 간단하게 나눠 찾으세요');
    } finally {
      spent += Date.now() - from;
    }
    if (answer.error) throw new LookupError(answer.error);
    return answer.result;
  }

  return {
    run,
    close() {
      stop();
      if (local) local.close();
      local = null;
    },
  };
}
