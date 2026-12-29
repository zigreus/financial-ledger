/**
 * 조회용 사본과 AI의 조회문 (I-082) — askData가 뽑은 표를 메모리의 다른 SQLite에 넣고, 조회문(SELECT 하나)을 거기서만 실행한다.
 *
 *  - 보통은 일꾼(askWorker — 화면과 따로 도는 자리)에서 돈다. 오래 걸리면 askRunner가 일꾼째 멈추므로 여기서는 읽기인지만 본다(guarded).
 *  - 일꾼을 쓸 수 없는 기기에서는 화면과 같은 자리에서 돌아 도중에 멈출 수 없다 — 실행 계획으로 훑을 줄을 어림해 미리 막는다.
 *  - 이 파일은 일꾼에도 들어간다. 화면·가계부(dbManager) 코드를 import하지 않는다.
 */

export const MAX_ROWS = 80;
const MAX_CHARS = 6000;
const MAX_CELL = 160;
const MAX_SQL = 4000;
const MAX_COST = 2e7;   // 일꾼 없이 돌 때 훑을 줄 수의 끝 — 넘으면 화면이 몇 초씩 멈춘다

/** 조회문이 틀렸거나 너무 큼 — 사람이 아니라 AI가 읽고 고칠 이유 */
export class LookupError extends Error {}

// 글 값 · 따옴표로 감싼 이름 · 주석
const PARTS_RE = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
const isComment = part => /^(--|\/\*)/.test(part);

/**
 * 글 값과 주석을 빈칸으로 덮은 같은 길이의 조회문 — 문장 구분·금지어·표 이름을 볼 때 값 안의 글을 세지 않게.
 * 따옴표로 감싼 이름은 이름만 남긴다("tx" → tx) — 감싸면 검사를 비켜 갈 수 있으므로.
 */
const bareSql = sql => sql.replace(PARTS_RE, m => (/^["`[]/.test(m)
  ? ` ${m.slice(1, -1).replace(/[\s;(),'"]/g, '_')} `
  : ' '.repeat(m.length)));

/** 끝의 ;·빈칸·주석을 뗀 조회문 */
const trimEnd = sql => sql.slice(0, sql.replace(PARTS_RE, m => (isComment(m) ? ' ' : 'x').repeat(m.length)).replace(/[\s;]+$/, '').length);

/** 읽기 하나인지 확인하고 다듬은 조회문을 돌려준다. 아니면 LookupError */
export function checkSql(raw) {
  const given = String(raw || '').trim();
  if (given.length > MAX_SQL) throw new LookupError(`조회문이 너무 깁니다 — ${MAX_SQL}자 안으로 나누세요`);
  const sql = trimEnd(given);
  const bare = bareSql(sql);
  if (!/^\s*(select|with)\b/i.test(bare)) throw new LookupError('SELECT(또는 WITH … SELECT) 하나만 쓸 수 있습니다');
  if (bare.includes(';')) throw new LookupError('한 번에 조회문 하나만 쓸 수 있습니다');
  if (/\b(randomblob|zeroblob|load_extension)\s*\(/i.test(bare)) throw new LookupError('쓸 수 없는 함수입니다');
  [...bare.matchAll(/\b(?:printf|format)\s*\(/gi)].forEach((m) => {
    const first = /^\s*'((?:[^']|'')*)'\s*[,)]/.exec(sql.slice(m.index + m[0].length));
    if (!first || /%[^%a-z]*(\d{4,}|\*)/i.test(first[1])) {
      throw new LookupError("printf·format의 첫 값은 너비가 작은 서식('%.1f' 등)을 그대로 쓰세요");
    }
  });
  return sql;
}

/** 표들 → 조회용 사본. tables: [{ name, cols: [[이름, 형식]], rows }] */
export function createCopy(Database, tables) {
  const q = new Database();
  try {
    q.run('BEGIN');
    tables.forEach(({ name, cols, rows }) => {
      q.run(`CREATE TABLE ${name} (${cols.map(([col, type]) => `${col} ${type}`).join(', ')})`);
      const stmt = q.prepare(`INSERT INTO ${name} VALUES (${cols.map(() => '?').join(', ')})`);
      try { rows.forEach(r => stmt.run(r.map(v => (v === undefined ? null : v)))); } finally { stmt.free(); }
    });
    q.run('COMMIT');
    q.run('PRAGMA query_only = ON');
  } catch (e) {
    q.close();
    throw e;
  }
  return { q, sizes: tables.map(t => [t.name, Math.max(1, t.rows.length)]), close: () => q.close() };
}

// 표 이름 바로 뒤에 와도 별칭이 아닌 낱말
const NOT_ALIAS = /^(on|using|where|group|order|having|limit|union|except|intersect|join|inner|left|right|full|cross|natural|outer|window|indexed|not|as|from|select)$/i;

/** 실행 계획으로 훑을 줄 수를 어림한다 — 표끼리 조건 없이 곱하는 조회와 끝없는 재귀를 실행 전에 막는다 */
function planCost(copy, sql) {
  const rows = copy.q.exec(`EXPLAIN QUERY PLAN ${sql}`)[0]?.values || [];
  if (rows.some(r => /RECURSIVE STEP/.test(r[3]))) throw new LookupError('재귀 조회(WITH RECURSIVE)는 이 기기에서 쓸 수 없습니다');
  const sizes = new Map(copy.sizes);
  const biggest = Math.max(1, ...sizes.values());
  // 계획에는 별칭만 나온다 — FROM·JOIN에서 별칭 → 표(들)를 읽는다. 같은 별칭을 여러 곳에서 쓰면 가장 큰 표로 본다
  const alias = new Map();
  const bare = bareSql(sql);
  const re = /(?:\bfrom|\bjoin|,)[\s(]*([^\s(),]+)(?:\s+(?:as\s+)?([^\s(),]+))?/gi;
  for (let m = re.exec(bare); m; m = re.exec(bare)) {
    if (m[2] && NOT_ALIAS.test(m[2])) {
      re.lastIndex = m.index + m[0].length - m[2].length;
    } else if (m[2]) {
      const key = m[2].toLowerCase();
      if (!alias.has(key)) alias.set(key, new Set());
      alias.get(key).add(m[1].toLowerCase());
    }
  }
  const sizeOf = (name) => {
    const key = name.toLowerCase();
    const known = [key, ...(alias.get(key) || [])].map(k => sizes.get(k)).filter(Boolean);
    return known.length ? Math.max(...known) : biggest;
  };
  /** 한 번 이을 때마다 읽을 줄 — 견주는 칸이 많을수록 적다 */
  const searched = (detail, size) => {
    if (/rowid=\?/.test(detail)) return 1;
    const keys = (detail.match(/=\?/g) || []).length;
    return Math.max(1, size / (keys > 1 ? 100 : 10));
  };
  const children = new Map();
  rows.forEach(([id, parent, , detail]) => {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push({ id, detail: String(detail) });
  });
  const visit = (id) => {
    let loops = 1;
    let each = 0;
    let once = 0;
    let grouped = false;
    (children.get(id) || []).forEach((node) => {
      const m = /^(SCAN|SEARCH) (\S+)/.exec(node.detail);
      if (m) {
        if (!/^SCAN (\d+ )?CONSTANT ROW/.test(node.detail)) loops *= m[1] === 'SCAN' ? sizeOf(m[2]) : searched(node.detail, sizeOf(m[2]));
        return;
      }
      if (/GROUP BY|DISTINCT/.test(node.detail)) grouped = true;
      const sub = visit(node.id);
      if (/^CORRELATED/.test(node.detail)) each += sub.cost; else once += sub.cost;
      const made = /^(?:CO-ROUTINE|MATERIALIZE) (\S+)/.exec(node.detail);
      if (made) sizes.set(made[1].toLowerCase(), Math.max(sub.out, sizes.get(made[1].toLowerCase()) || 1));
    });
    return { cost: once + loops * (1 + each), out: grouped ? Math.min(loops, 1000) : loops };
  };
  return visit(0).cost;
}

/** 일꾼 없이 화면과 같은 자리에서 돌 때만 보는 것 — 도중에 멈출 수 없는 조회 */
function checkCost(copy, sql) {
  const bare = bareSql(sql);
  if (/\b(group_concat|string_agg)\s*\([^;]*\)\s*(filter\s*\([^;]*\)\s*)?over\b/i.test(bare)) throw new LookupError('group_concat에 OVER를 붙일 수 없습니다 — GROUP BY로 모으세요');
  if ((bare.match(/\breplace\s*\(/gi) || []).length > 2) throw new LookupError('replace는 두 번까지만 쓸 수 있습니다');
  if (planCost(copy, sql) > MAX_COST) throw new LookupError('훑을 줄이 너무 많습니다 — 먼저 WITH로 모은 뒤 잇거나 조건을 좁히세요');
}

const cellText = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(Number.isInteger(v) ? v : Math.round(v * 100) / 100);
  if (typeof v !== 'string') return '(자료)';
  const t = v.slice(0, MAX_CELL * 4).replace(/\s+/g, ' ').trim();
  return t.length > MAX_CELL ? `${t.slice(0, MAX_CELL)}…` : t;
};

/**
 * 조회문 하나를 사본에서 실행한다 → { columns, rows(글), rowCount, more }.
 * more: 줄이 더 있어 앞부분만 읽음. 틀린 조회문은 LookupError.
 */
export function runLookup(copy, rawSql, { guarded = false } = {}) {
  const sql = checkSql(rawSql);
  let stmt = null;
  try {
    if (!guarded) checkCost(copy, sql);
    stmt = copy.q.prepare(sql);
    const rows = [];
    let chars = 0;
    let more = false;
    while (stmt.step()) {
      if (rows.length >= MAX_ROWS || chars > MAX_CHARS) { more = true; break; }
      const row = stmt.get().map(cellText);
      chars += row.reduce((sum, c) => sum + c.length + 3, 0);
      rows.push(row);
    }
    return { columns: stmt.getColumnNames(), rows, rowCount: rows.length, more };
  } catch (e) {
    if (e instanceof LookupError) throw e;
    const why = String(e?.message || e || '조회하지 못했습니다');
    throw new LookupError(/out of memory|too big/i.test(why) ? '한꺼번에 모으는 양이 너무 많습니다 — 조건을 좁히거나 나눠 찾으세요' : why);
  } finally {
    if (stmt) stmt.free();
  }
}

/**
 * 일꾼이 하는 일 — { tables }를 받으면 사본을 만들어 { ready }, { sql }을 받으면 { result } 또는 { error }(AI가 고칠 이유)로 답한다.
 * 사본을 만들지 못하면 { failed }. 부르는 쪽(askRunner)이 답을 받은 뒤에 다음 것을 보낸다.
 */
export function serveLookups(post, openDatabase) {
  let copy = null;
  return async ({ data: { tables, sql } }) => {
    if (tables) {
      try {
        copy = createCopy(await openDatabase(), tables);
        post({ ready: true });
      } catch (e) {
        post({ failed: String(e?.message || e) });
      }
      return;
    }
    try {
      post({ result: runLookup(copy, sql, { guarded: true }) });
    } catch (e) {
      post({ error: String(e?.message || e) });
    }
  };
}
