/**
 * 조회 일꾼 (I-082) — AI의 조회문을 화면과 따로 도는 자리(Web Worker)에서 실행한다. 부르는 쪽은 askRunner, 하는 일은 askCopy의 serveLookups.
 * 오래 걸리는 조회가 화면을 멈추지 않고, askRunner가 언제든 일꾼째 멈출 수 있다. 메모리도 이 자리에서만 끝을 정한다.
 */
/* eslint-env es2020, worker */
import initSqlJs from 'sql.js';
import { serveLookups } from './askCopy';

const MAX_MEMORY = 128 * 1024 * 1024;

async function openDatabase() {
  const SQL = await initSqlJs({ locateFile: () => `${import.meta.env.BASE_URL}sql-wasm.wasm` });
  const db = new SQL.Database();
  db.run(`PRAGMA hard_heap_limit = ${MAX_MEMORY}`);   // 이 자리의 SQLite 전체에 걸린다 — 넘으면 그 조회만 실패한다
  db.close();
  return SQL.Database;
}

globalThis.onmessage = serveLookups(msg => globalThis.postMessage(msg), openDatabase);
