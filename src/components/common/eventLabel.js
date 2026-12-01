/**
 * 일정 고르기 칸 공통 (I-067) — 거래 입력 창과 AI 입력 결과 화면이 같은 순서·표기로 일정을 보인다.
 */

/** 시작일이 늦은 일정이 먼저, 날짜 미정은 끝 (같으면 원래 순서) — 새 배열 */
export function sortEventsByDate(events) {
  return [...(events || [])].sort((a, b) => {
    if (!a.date_from && !b.date_from) return 0;
    if (!a.date_from) return 1;
    if (!b.date_from) return -1;
    return b.date_from.localeCompare(a.date_from);
  });
}

/** 일정 이름 뒤에 붙는 날짜 — ' (2026, 11-05 ~ 11-09)', 하루면 ' (2026, 11-05)', 날짜 미정이면 '' */
export function eventDateLabel(ev) {
  if (!ev || !ev.date_from) return '';
  const year = ev.date_from.slice(0, 4);
  return ev.date_to && ev.date_to !== ev.date_from
    ? ` (${year}, ${ev.date_from.slice(5)} ~ ${ev.date_to.slice(5)})`
    : ` (${year}, ${ev.date_from.slice(5)})`;
}

/** 선택지 글 — 이름과 날짜 */
export const eventOptionLabel = ev => `${ev.title}${eventDateLabel(ev)}`;
