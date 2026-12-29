/**
 * 조회를 돌리는 자리 (I-082) — 일꾼에서 돌고, 오래 걸리면 멈추고, 일꾼을 못 쓰면 화면과 같은 자리에서 돈다
 */
import initSqlJs from 'sql.js/dist/sql-asm.js';
import { LookupError, serveLookups } from '../askCopy';
import { openLookups, resetLookupWorker } from '../askRunner';

let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });

const TABLES = [{ name: 'tx', about: '', cols: [['detail', 'TEXT', ''], ['amount', 'INTEGER', '']], rows: [['김밥', 4000], ['커피', undefined]], count: 2 }];

let workers;
/** 진짜 일꾼의 일(serveLookups)을 같은 자리에서 흉내 낸다 — '멈춤'이 든 조회는 답하지 않는다 */
class FakeWorker {
  constructor() {
    this.terminated = false;
    this.serve = serveLookups((data) => { if (!this.terminated) this.onmessage?.({ data: structuredClone(data) }); }, async () => SQL.Database);
    workers.push(this);
  }

  postMessage(msg) {
    if (String(msg.sql || '').includes('멈춤')) return;
    if (String(msg.sql || '').includes('죽음')) { Promise.resolve().then(() => this.onerror?.({ message: 'crash' })); return; }
    Promise.resolve().then(() => this.serve({ data: structuredClone(msg) }));
  }

  terminate() { this.terminated = true; }
}

beforeEach(() => {
  workers = [];
  resetLookupWorker();
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const NO_DB = class { constructor() { throw new Error('일꾼이 있으면 여기서 열지 않는다'); } };

test('일꾼 하나에서 돌고 다 쓰면 멈춘다', async () => {
  const lookups = openLookups(TABLES, NO_DB);
  expect(workers).toHaveLength(0);
  expect((await lookups.run("SELECT amount FROM tx WHERE detail='김밥'")).rows).toEqual([['4000']]);
  expect((await lookups.run("SELECT amount FROM tx WHERE detail='커피'")).rows).toEqual([['']]);
  expect(workers).toHaveLength(1);
  lookups.close();
  expect(workers[0].terminated).toBe(true);
});

test('틀린 조회문은 AI가 고칠 이유로, 일꾼은 그대로 쓴다', async () => {
  const lookups = openLookups(TABLES, NO_DB);
  const e = await lookups.run('SELECT nope FROM tx').catch(x => x);
  expect(e).toBeInstanceOf(LookupError);
  expect(e.message).toContain('nope');
  expect((await lookups.run('SELECT COUNT(*) FROM tx')).rows).toEqual([['2']]);
  expect(workers).toHaveLength(1);
});

test('오래 걸리면 일꾼을 멈추고 다음 조회 때 새로 연다', async () => {
  vi.useFakeTimers();
  const lookups = openLookups(TABLES, NO_DB);
  const slow = lookups.run("SELECT '멈춤'").catch(x => x);
  await vi.advanceTimersByTimeAsync(8100);
  const e = await slow;
  expect(e).toBeInstanceOf(LookupError);
  expect(e.message).toContain('오래 걸려');
  expect(workers[0].terminated).toBe(true);
  expect((await lookups.run('SELECT COUNT(*) FROM tx')).rows).toEqual([['2']]);
  expect(workers).toHaveLength(2);
});

test('한 질문의 조회 시간에는 끝이 있다', async () => {
  vi.useFakeTimers();
  const lookups = openLookups(TABLES, NO_DB);
  for (let i = 0; i < 4; i += 1) {
    const slow = lookups.run("SELECT '멈춤'").catch(x => x);
    await vi.advanceTimersByTimeAsync(8100);
    expect((await slow).message).toContain('오래 걸려');
  }
  expect((await lookups.run('SELECT 1').catch(x => x)).message).toContain('시간을 다 썼습니다');
  expect(workers).toHaveLength(4);
});

test('취소하면 바로 멈춘다', async () => {
  const lookups = openLookups(TABLES, NO_DB);
  const stop = new AbortController();
  const running = lookups.run("SELECT '멈춤'", stop.signal).catch(x => x);
  await new Promise(r => setTimeout(r, 20));
  stop.abort();
  expect((await running).name).toBe('AbortError');
  expect(workers[0].terminated).toBe(true);
  expect((await lookups.run('SELECT 1', stop.signal).catch(x => x)).name).toBe('AbortError');
});

test('일꾼이 도중에 죽어도 AI에게 알리고 이어 간다', async () => {
  const lookups = openLookups(TABLES, NO_DB);
  expect((await lookups.run("SELECT '죽음'").catch(x => x)).message).toContain('나눠 찾으세요');
  expect((await lookups.run('SELECT 1')).rows).toEqual([['1']]);
});

test('일꾼을 열지 못하면 이 자리에서 돌고, 다음 질문부터는 바로 이 자리에서', async () => {
  const made = vi.fn();
  vi.stubGlobal('Worker', class { constructor() { made(); throw new Error('막힘'); } });
  const lookups = openLookups(TABLES, SQL.Database);
  expect((await lookups.run('SELECT COUNT(*) FROM tx')).rows).toEqual([['2']]);
  lookups.close();
  const again = openLookups(TABLES, SQL.Database);
  expect((await again.run('SELECT COUNT(*) FROM tx')).rows).toEqual([['2']]);
  again.close();
  expect(made).toHaveBeenCalledTimes(1);
});

test('일꾼이 없는 곳에서도 돈다', async () => {
  vi.stubGlobal('Worker', undefined);
  const lookups = openLookups(TABLES, SQL.Database);
  expect((await lookups.run('SELECT COUNT(*) FROM tx')).rows).toEqual([['2']]);
  lookups.close();
});
