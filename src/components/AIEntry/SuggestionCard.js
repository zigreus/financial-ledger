import React, { useState } from 'react';
import {
  SOURCE_LABEL, ALTERNATIVE_LABEL, alternativePatch, canPickEvent, categoryPaths, eventPatch, normalizeName, otherAlternatives,
  pendingNewSub,
} from '../../services/receiptAssistant';
import { getCalendarEvents } from '../../services/dbManager';
import { formatAmount } from '../../services/formulaEvaluator';
import { eventOptionLabel, sortEventsByDate } from '../common/eventLabel';
import './AIEntry.css';

/** AI 입력 결과에서 고를 수 있는 일정 — 입력 창과 같은 목록·순서(숨긴 일정 빼고, 늦은 날짜 먼저) (I-067) */
export const pickableEvents = db => sortEventsByDate(getCalendarEvents(db));

/** 일정을 고르는 칸을 보일지 — 원화 결제이고 고를 일정이 있거나 이미 일정이 붙었다 */
export const showsEventPicker = (s, events) => !!events && canPickEvent(s) && (events.length > 0 || !!s.event_id);

/**
 * 일정 고르기 (I-067) — 고르면 onPatch(eventPatch(...)). 붙은 일정이 목록에 없으면(그사이 숨김) 그것도 보여
 * '일정 없음'으로 잘못 보이지 않게
 */
export function EventSelect({ db, s, events, onPatch, className }) {
  const value = s.event_id ? String(s.event_id) : '';
  const listed = events.some(ev => String(ev.id) === value);
  return (
    <select className={className} aria-label="일정" value={value} onChange={e => onPatch(eventPatch(db, s, e.target.value))}>
      <option value="">일정 없음</option>
      {value && !listed && <option value={value}>{s.eventTitle || '고른 일정'} (숨김)</option>}
      {events.map(ev => <option key={ev.id} value={String(ev.id)}>{eventOptionLabel(ev)}</option>)}
    </select>
  );
}

export function fmtForeign(n) {
  return (Math.round(n * 100) / 100).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
}

export function SourceBadge({ source }) {
  if (!source || !SOURCE_LABEL[source]) return null;
  return <span className={`rs-src rs-src-${source}`}>{SOURCE_LABEL[source]}</span>;
}

/** 항목 한 줄 — control이 있으면(고를 수 있는 칸) 값 대신 그것을 보인다 */
function Row({ label, value, source, hint, missing, control }) {
  return (
    <div className="rs-row">
      <span className="rs-row-label">{label}</span>
      <span className={`rs-row-value${missing && !control ? ' missing' : ''}`}>
        {control || value}
        {hint && <small>{hint}</small>}
      </span>
      <SourceBadge source={source} />
    </div>
  );
}

/** 금액 한 줄 표기 — 외화면 "1,200 JPY ≈ 10,536원" */
export function amountText(s) {
  if (s.foreignAmount !== null && s.foreignAmount !== undefined) {
    return `${fmtForeign(s.foreignAmount)} ${s.currency}` + (s.amount !== null ? ` ≈ ${formatAmount(s.amount)}원` : '');
  }
  return s.amount !== null ? `${formatAmount(s.amount)}원` : '읽지 못함';
}

/** 고른 세부카테고리가 아직 없으면(새로 만들기 후보를 골랐다, I-073) — 넣을 때 만든다고 알린다 */
export function newSubHint(db, s) {
  const pending = db ? pendingNewSub(db, s) : null;
  return pending ? `넣을 때 세부카테고리 '${pending.sub}'을(를) 새로 만들어요` : '';
}

/** 말로 입력에서 말한 결제수단 표현이 고른 이름과 다를 때 보인다 — '현대카드'라고 했는데 목록 표기가 '현대카드M'이거나 못 맞췄을 때 */
function saidPaymentHint(s) {
  const said = String(s.paymentSaid || '').trim();
  return said && normalizeName(said) !== normalizeName(s.payment_method) ? `말한 것: ${said}` : '';
}

export function categoryText(s) {
  return s.budget_category ? `${s.budget_category}${s.sub_category ? ` > ${s.sub_category}` : ''}` : '';
}

// '이걸로'가 세부내역도 바꾸는지 — 직접 고친 세부내역은 바꾸지 않으므로(alternativePatch) 그때는 보이지 않는다
const detailChanges = (s, o) => 'detail' in alternativePatch(s, o) && (o.detail || '') !== (s.detail || '');

/**
 * 다른 후보(예전 기록·AI 추천·2순위·처음 추천) — 덮지 않고 보여 주고, onUse가 있으면 '이걸로'로 고른다 (I-062).
 * 지금 분류와 같은 후보는 보이지 않는다(목록에서 직접 같은 것을 골랐을 때 포함). 세부내역은 고르면 바뀔 때만 함께 보인다.
 * AI가 권한 새 세부카테고리(new)도 '이걸로' — 고르기만 하고, 그 거래를 넣을 때 만든다(pendingNewSub, I-073)
 */
export function Alternatives({ s, onUse }) {
  const list = otherAlternatives(s);
  if (!list.length) return null;
  return (
    <div className="rs-alts">
      {list.map(o => (
        <div key={o.kind} className="rs-alt">
          <span>
            <span className="rs-alt-label">{ALTERNATIVE_LABEL[o.kind]}</span>
            <b>{[detailChanges(s, o) ? o.detail : '', categoryText(o)].filter(Boolean).join(' · ')}</b>
            {o.kind === 'past' && o.cnt ? ` (${o.cnt}번)` : ''}
          </span>
          {onUse && <button type="button" className="rs-btn-link" onClick={() => onUse(o)}>이걸로</button>}
        </div>
      ))}
    </div>
  );
}

/**
 * 추천 한 건의 항목별 내용과 근거.
 * amountSource: 금액 근거 (영수증/입력한 말/카드 내역) — 원화를 오늘 환율로 셌으면(sources.amount) 그것 (I-072)
 * onUseAlternative(후보): 다른 후보로 바꾸기 — 주면 '이걸로' 버튼이 보인다
 * onPatch(고친 값)·db·methods(결제수단 목록)를 주면 결제수단·카테고리를 그 자리에서 고른다 —
 * 한 건 화면의 '이대로 넣기'가 입력 창 없이 넣을 수 있게 (I-066).
 * events(pickableEvents)도 주면 원화 결제의 일정도 고른다 (I-067)
 */
export default function SuggestionDetails({ suggestion: s, amountSource = 'receipt', onUseAlternative, onPatch, db, methods, events }) {
  const [showItems, setShowItems] = useState(false);
  const sources = s.sources || {};
  const editable = !!onPatch && !!db;
  // 목록에 없는 결제수단이 들어 있으면(그사이 이름을 바꿈 등) 그것도 보여 '결제수단 선택'으로 잘못 보이지 않게
  const methodList = methods || [];
  const methodOptions = s.payment_method && !methodList.includes(s.payment_method) ? [s.payment_method, ...methodList] : methodList;
  const paymentSelect = editable && (
    <select
      className={`rs-row-select${s.payment_method ? '' : ' empty'}`}
      aria-label="결제수단"
      value={s.payment_method || ''}
      onChange={e => onPatch({ payment_method: e.target.value })}
    >
      <option value="">결제수단 선택</option>
      {methodOptions.map(m => <option key={m} value={m}>{m}</option>)}
    </select>
  );
  const categorySelect = editable && (
    <CategoryPathSelect
      db={db}
      className={`rs-row-select${s.budget_category ? '' : ' empty'}`}
      ariaLabel="카테고리"
      value={categoryText(s)}
      onChange={v => onPatch(splitCategoryPath(v))}
    />
  );
  return (
    <>
      <div className="rs-rows">
        <Row label="날짜" value={s.date} source={sources.date} />
        <Row
          label="세부내역"
          value={s.detail || '비워 둠'}
          source={sources.detail}
          hint={sources.detail === 'history' && s.historyDetail && s.detail
            ? `예전에 ${s.historyCount}번 이렇게 적었어요${s.merchant && s.merchant !== s.detail ? ` · 원문: ${s.merchant}` : ''}`
            : ''}
        />
        <Row
          label="금액"
          value={amountText(s)}
          missing={s.amount === null}
          source={sources.amount || (s.amount !== null || s.foreignAmount !== null ? amountSource : null)}
          hint={s.foreignAmount !== null && s.rate > 0 ? `1 ${s.currency} = ${Math.round(s.rate * 100) / 100}원` : ''}
        />
        {editable && showsEventPicker(s, events) ? (
          <Row
            label="일정"
            control={<EventSelect db={db} s={s} events={events} onPatch={onPatch} className="rs-row-select" />}
            source={s.event_id ? sources.event : null}
          />
        ) : (
          s.event_id && <Row label="일정" value={s.eventTitle} source={sources.event} />
        )}
        <Row
          label="결제수단"
          value={s.payment_method || '직접 선택'}
          missing={!s.payment_method}
          control={paymentSelect}
          source={sources.payment_method}
          hint={s.paymentHint ? `영수증: ${s.paymentHint}` : saidPaymentHint(s)}
        />
        <Row
          label="카테고리"
          value={categoryText(s) || '직접 선택'}
          missing={!s.budget_category}
          control={categorySelect}
          source={sources.category}
          hint={newSubHint(db, s)}
        />
      </div>

      <Alternatives s={s} onUse={onUseAlternative} />

      {s.warnings && s.warnings.length > 0 && (
        <ul className="rs-warnings">
          {s.warnings.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
      )}

      {s.items && s.items.length > 0 && (
        <div className="rs-items">
          <button type="button" className="rs-btn-link" onClick={() => setShowItems(v => !v)}>
            품목 {s.items.length}개 {showItems ? '접기' : '보기'}
          </button>
          {showItems && (
            <ul>
              {s.items.map((it, i) => (
                <li key={i}>
                  <span>{it.name}</span>
                  <b>{s.currency === 'KRW' ? `${formatAmount(it.amount)}원` : `${fmtForeign(it.amount)} ${s.currency}`}</b>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}

/** "카테고리 > 세부카테고리" 하나로 고르는 선택 상자 (목록에서 빠르게 바꿀 때) */
export function CategoryPathSelect({ db, value, onChange, className, ariaLabel }) {
  // 목록에 없는 분류가 들어 있으면(숨긴 여행 기본 카테고리 등) 그것도 보여 '카테고리 선택'으로 잘못 보이지 않게
  const listed = categoryPaths(db);
  const paths = value && !listed.includes(value) ? [value, ...listed] : listed;
  return (
    <select className={className} aria-label={ariaLabel} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">카테고리 선택</option>
      {paths.map(p => <option key={p} value={p}>{p}</option>)}
    </select>
  );
}

/** 선택 상자 값 → { budget_category, sub_category } */
export function splitCategoryPath(path) {
  const [cat = '', sub = ''] = String(path || '').split('>').map(x => x.trim());
  return { budget_category: cat, sub_category: sub };
}
