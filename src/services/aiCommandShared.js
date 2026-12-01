/**
 * AI 명령 공통 도우미 (I-051, I-068) — aiCommand와 할 일 모듈(aiCommandLists·aiCommandCalendar·aiCommandAccounts·aiCommandSettings)이 함께 쓴다.
 *
 * 할 일 모듈은 할 일마다 { auto, help, plan, run, undo }를 내보낸다 (aiCommand가 모아 쓴다):
 *  - auto: 되돌리기 쉬워 바로 해도 되는지(계획이 step.auto = false로 낮출 수 있다)
 *  - help: 지시문의 '할 일 종류' 줄
 *  - plan(db, action, step, today): 검증하고 화면에 보일 글을 만든다 — DB에 쓰지 않는다. 막히면 fail(step, 이유)
 *  - run(db, step.data): 한 트랜잭션 안에서 실행 → 되돌리기 기록(객체), 그사이 바뀌어 하지 않았으면 null.
 *    기록의 afterCommit(함수)은 DB가 모두 된 뒤에 부른다(이 기기 설정 등 DB 밖의 것)
 *  - undo(db, record): 되돌렸으면 true, 그사이 바뀌어 그대로 두었으면 false. afterCommit(함수)을 돌려주면 DB를 되돌린 뒤 부른다
 */
import { getBudgetCategories, getSubCategories } from './dbManager';
import { parseDateStr } from './dateUtils';

export const s = v => (typeof v === 'string' ? v.trim() : '');
export const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
export const fail = (step, error) => ({ ...step, ok: false, error });
export const won = v => `${Math.round(Number(v) || 0).toLocaleString()}원`;

const ON = new Set(['on', '켜기', '켜', '켬', '보이기', '표시', '예', 'yes', 'true', '1']);
const OFF = new Set(['off', '끄기', '꺼', '끔', '숨기기', '숨김', '아니오', 'no', 'false', '0']);
/** 켜기·끄기 말 → true | false, 모르면 null */
export function onOff(value) {
  const v = s(String(value ?? '')).toLowerCase();
  if (ON.has(v)) return true;
  if (OFF.has(v)) return false;
  return null;
}

/** "카테고리 > 세부" → { category, sub } — 목록에 있을 때만. 세부카테고리 없이 카테고리만 말해도 된다. 없으면 null */
export function resolveCategoryPath(db, path) {
  const text = s(path);
  if (!text || text === '모름') return null;
  const [catRaw, subRaw = ''] = text.split('>').map(x => x.trim());
  const category = getBudgetCategories(db).find(c => c === catRaw);
  if (!category) return null;
  if (!subRaw) return { category, sub: '' };
  const sub = getSubCategories(db, category).find(x => x === subRaw);
  return sub ? { category, sub } : null;
}

export const pathText = (cat, sub) => (sub ? `${cat} > ${sub}` : cat);

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
/** '2026-12-19' → '12/19(토)', 해가 오늘과 다르면 '2027-01-02(토)' */
export const dayText = (date, today) => {
  const label = date.slice(0, 4) === today.slice(0, 4) ? date.slice(5).replace('-', '/') : date;
  return `${label}(${WEEKDAYS[parseDateStr(date).getDay()]})`;
};
/** 일정 날짜 글 — '12/19(토)', '12/24(목) ~ 12/27(일)', 날짜 미정 */
export const eventWhen = (row, today) => {
  if (!row.date_from) return '날짜 미정';
  return row.date_to && row.date_to !== row.date_from
    ? `${dayText(row.date_from, today)} ~ ${dayText(row.date_to, today)}`
    : dayText(row.date_from, today);
};

/** 두 객체가 주어진 칸에서 같은지 (null·undefined·''는 같게, 숫자는 글로 비교) */
export const sameFields = (a, b, fields) => !!a && !!b && fields.every(k => String(a[k] ?? '') === String(b[k] ?? ''));
