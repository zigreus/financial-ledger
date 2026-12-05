import React, { useEffect, useRef } from 'react';
import {
  canPickEvent, isSpokenPaymentWarning, isSuggestionComplete, normalizeName, samePaymentPhrase, suggestionName,
} from '../../services/receiptAssistant';
import { isCarriedSubjectWarning } from '../../services/textEntry';
import { formatAmount } from '../../services/formulaEvaluator';
import './AIEntry.css';

/**
 * 말로 입력의 되묻기·덧붙여 말하기 (I-017).
 * 정리한 건마다 빠진 정보를 알려 주고, 덧붙인 말을 처음 말과 합쳐 다시 정리하게 한다.
 * 목록에서 직접 고른 값·체크를 끈 건은 다시 정리해도 남긴다(carryChoices).
 */

export const GAP_LABEL = {
  detail: '무엇에 썼는지',
  amount: '금액',
  krw_amount: '원화 금액',
  payment_method: '결제수단',
  budget_category: '카테고리',
  sub_category: '세부카테고리',
};

// 덧붙여 말할 때 예시 — 빠진 정보 순서대로 두 개까지
const GAP_EXAMPLE = {
  detail: '점심 김치찌개였어요',
  amount: '9천원이었어요',
  krw_amount: '원화로 2만7천원이었어요',
  payment_method: '현금으로 냈어요',
  budget_category: '식비예요',
  sub_category: '식비 중 점심이에요',
};

/**
 * 추천 한 건에서 빠진 정보 — 저장에 꼭 필요한 것(금액·결제수단·카테고리)과, 무엇에 썼는지.
 * 세부내역은 꼭 채우지 않는다 — 카테고리를 알면(예: 식비 > 저녁) 무엇에 썼는지 묻지 않는다 (I-056).
 * 외화 금액은 읽었는데 환율·여행 일정이 없어 원화를 못 구했으면 '원화 금액'을 묻는다 (외화를 다시 말해도 소용없다).
 */
export function suggestionGaps(s) {
  const gaps = [];
  if (!s.detail && !s.merchant && !s.budget_category) gaps.push('detail');
  if (s.amount === null || s.amount === undefined) {
    gaps.push(s.foreignAmount !== null && s.foreignAmount !== undefined ? 'krw_amount' : 'amount');
  }
  if (!s.payment_method) gaps.push('payment_method');
  if (!s.budget_category) gaps.push('budget_category');
  else if (!s.sub_category) gaps.push('sub_category');
  return gaps;
}

const itemName = (s, index) => suggestionName(s) || `${index + 1}번째 건`;

const hasAmount = s => s.amount !== null && s.amount !== undefined;

/**
 * 빠진 정보가 있는 건 목록 — [{ index, name, gaps }].
 * 이름이 같은 건이 여럿이면('아버지' 세 건, B-101) 금액을 붙여 어느 건을 묻는지 알게 한다 ('아버지 7,000원').
 * 금액을 모르거나 금액까지 같으면 목록에서 몇 번째인지
 */
export function describeGaps(items) {
  const names = items.map((it, index) => itemName(it.s, index));
  const withAmount = items.map((it, index) => (hasAmount(it.s) ? `${names[index]} ${formatAmount(it.s.amount)}원` : ''));
  const count = (list, v) => list.filter(x => x === v).length;
  return items
    .map((it, index) => {
      let name = names[index];
      if (count(names, name) > 1) {
        name = withAmount[index] && count(withAmount, withAmount[index]) === 1 ? withAmount[index] : `${name}(목록의 ${index + 1}번째)`;
      }
      return { index, name, gaps: suggestionGaps(it.s) };
    })
    .filter(g => g.gaps.length);
}

const gapWords = gaps => gaps.map(g => GAP_LABEL[g]).join('·');

/** 앱이 물은 것 — 다시 정리할 때 AI에게 덧붙인 말과 함께 보낸다 */
export function gapQuestion(list, total) {
  if (!list.length) return '';
  if (total === 1) return `${gapWords(list[0].gaps)}을(를) 몰라요. 알려 주세요.`;
  return `빠진 정보를 알려 주세요 — ${list.map(g => `${g.name}: ${gapWords(g.gaps)}`).join(', ')}`;
}

export function gapPlaceholder(list) {
  const seen = [];
  list.forEach(g => g.gaps.forEach((k) => { if (!seen.includes(k)) seen.push(k); }));
  const examples = seen.slice(0, 2).map(k => GAP_EXAMPLE[k]);
  return examples.length ? `예) ${examples.join(', ')}` : '예) 스타벅스는 카드로 냈어요';
}

// ── 목록에서 고른 값 남기기 ─────────────────────────────────────

/** 결제수단을 말했는지 — 표현을 못 짚었어도 말했다고 하면(paymentMentioned) */
const mentionedPayment = s => !!s.paymentMentioned || !!normalizeName(s.paymentSaid);

const categoryOf = s => (s.budget_category ? `${s.budget_category} > ${s.sub_category || ''}` : '');

/**
 * 목록에서 고친 값을 기억한다 → { payment_method: { from, to, said }, category: { from, to } }.
 * from은 처음 고치기 전 값(같은 칸을 여러 번 바꿔도 처음 값), to는 마지막으로 고른 값이다.
 * said·mentioned는 처음 고칠 때 사용자가 말한 결제수단 표현과 말했는지 — 덧붙인 말로 결제수단을 새로 말했는지 본다 (B-096)
 */
export function recordPick(item, patch) {
  const picks = { ...(item.picks || {}) };
  if ('payment_method' in patch) {
    picks.payment_method = {
      from: picks.payment_method ? picks.payment_method.from : item.s.payment_method,
      to: patch.payment_method,
      said: picks.payment_method ? picks.payment_method.said : (item.s.paymentSaid || ''),
      mentioned: picks.payment_method ? picks.payment_method.mentioned : mentionedPayment(item.s),
    };
  }
  if ('budget_category' in patch) {
    picks.category = {
      from: picks.category ? picks.category.from : categoryOf(item.s),
      to: categoryOf({ budget_category: patch.budget_category, sub_category: patch.sub_category }),
    };
  }
  // 세부내역 — 다른 후보 중 '예전 기록'을 고르면 그 표기로 바뀐다 (I-062). 처음 값으로 돌아왔으면 고른 것이 아니다
  if ('detail' in patch) {
    const from = picks.detail ? picks.detail.from : (item.s.detail || '');
    if ((patch.detail || '') === from) delete picks.detail;
    else picks.detail = { from, to: patch.detail || '' };
  }
  // 일정 (I-067) — 처음 일정으로 돌아왔으면 고른 것이 아니다
  if ('event_id' in patch) {
    const from = picks.event ? picks.event.from : (item.s.event_id || null);
    const to = patch.event_id || null;
    if (to === from) delete picks.event;
    else picks.event = { from, to, title: to ? patch.eventTitle || '' : '' };
  }
  return picks;
}

/**
 * 고른 값을 새로 정리한 건에 다시 얹는다.
 * 새 값이 비었거나 고치기 전 값과 같으면(새로 알게 된 것이 없으면) 고른 값을 쓰고,
 * 덧붙인 말로 다른 값이 나왔으면 그 말을 따른다. 결제수단을 새로 말했으면(말한 표현이 바뀜) 비었어도 고른 값을 다시 얹지 않는다
 * — '신한이었어'라고 했는데 신한카드·신한체크 중 몰라 비운 것을 앞서 고른 하나카드로 채우지 않게 (B-096).
 * 한계: 말한 표현이 같은 채로(AI가 짚지 못함) 덧붙인 말이 마침 고치기 전 값과 같으면 고른 값이 남는다 — 드물고, 목록에서 다시 고르면 된다.
 */
function applyPicks(s, picks) {
  const out = { ...s, sources: { ...s.sources } };
  const pay = picks.payment_method;
  const saidAgain = !!pay && mentionedPayment(s) && (!pay.mentioned || !samePaymentPhrase(s.paymentSaid, pay.said || ''));
  if (pay && !saidAgain && (!s.payment_method || s.payment_method === pay.from)) {
    out.payment_method = pay.to;
    delete out.sources.payment_method;
    if (pay.to && out.warnings) out.warnings = out.warnings.filter(w => !isSpokenPaymentWarning(w));
  }
  const cat = picks.category;
  if (cat && (!s.budget_category || categoryOf(s) === cat.from)) {
    const [budget = '', sub = ''] = cat.to.split('>').map(x => x.trim());
    out.budget_category = budget;
    out.sub_category = sub;
    delete out.sources.category;
    if (out.warnings) out.warnings = out.warnings.filter(w => !isCarriedSubjectWarning(w));
  }
  const detail = picks.detail;
  if (detail && (s.detail || '') === detail.from) {
    out.detail = detail.to;
    delete out.sources.detail;
  }
  // 일정 — 새로 정리한 것이 고르기 전 그대로이거나 일정이 없으면 고른 일정(원화 결제만, I-067)
  const ev = picks.event;
  if (ev && canPickEvent(s) && (!s.event_id || s.event_id === ev.from)) {
    out.event_id = ev.to;
    out.eventTitle = ev.title;
    out.eventPicked = true;
    delete out.sources.event;
  }
  return out;
}

const nameOf = suggestionName;
// 예전 줄의 이름들 — 지금 이름과, 다른 후보를 골라 세부내역이 바뀌었으면 바꾸기 전 이름(AI가 다시 정리하면 그 이름으로 온다)
const oldNamesOf = it => [it.s, ...(it.picks && it.picks.detail ? [{ ...it.s, detail: it.picks.detail.from }] : [])]
  .map(s => normalizeName(nameOf(s)));

/**
 * 다시 정리한 결과를 목록으로 → { items, dropped }.
 * 예전 목록의 같은 건에서 고른 값(picks)과 체크를 끈 것(off)을 이어받는다.
 * - 이름(세부내역·가게)이 같은 건끼리 먼저, 다음으로 새 이름이 예전 이름을 품는 건끼리 맞춘다
 *   ("김치찌개" → "점심 김치찌개"). 반대 방향은 보지 않는다 — 짧은 새 이름("커피")이 다른 긴 이름("커피빈 케이크")에 걸리지 않게.
 *   AI가 순서를 바꿔도 엉뚱한 건에 얹지 않는다.
 * - 그래도 못 맞춘 건이 양쪽에 하나씩만 남고 금액이 같으면 이름을 고친 같은 건으로 본다 ("점심" → "김치찌개").
 *   이때는 확신이 약해 결제수단만 이어받는다 (다른 건에 카테고리까지 얹지 않게).
 * dropped: 예전 목록에 있었는데 새 목록에서 짝을 못 찾은 건 (AI가 덧붙인 말 얘기만 돌려주는 경우 등)
 */
export function carryChoices(oldItems, suggestions) {
  const match = new Array(suggestions.length).fill(-1);
  const weak = new Set(); // 금액만 같아 짝지은 새 건
  const used = new Set();
  const pair = (same) => {
    suggestions.forEach((s, i) => {
      const name = normalizeName(nameOf(s));
      if (match[i] >= 0 || !name) return;
      const fits = oldItems.map((_, j) => j).filter(j => !used.has(j) && oldNamesOf(oldItems[j]).some(oldName => same(oldName, name)));
      // 이름이 같은 줄이 여럿이면('아버지' 세 건, B-101) 금액도 같은 줄이 먼저 — 고른 값이 다른 줄로 옮겨 가지 않게
      const k = fits.find(j => s.amount !== null && s.amount !== undefined && oldItems[j].s.amount === s.amount) ?? fits[0];
      if (k !== undefined) { match[i] = k; used.add(k); }
    });
  };
  pair((a, b) => a === b);
  pair((oldName, newName) => oldName.length >= 2 && newName.includes(oldName));
  const freeNew = match.map((k, i) => (k < 0 ? i : -1)).filter(i => i >= 0);
  const freeOld = oldItems.map((_, j) => j).filter(j => !used.has(j));
  if (freeNew.length === 1 && freeOld.length === 1) {
    const a = suggestions[freeNew[0]].amount;
    const b = oldItems[freeOld[0]].s.amount;
    if (a !== null && a !== undefined && a === b) {
      match[freeNew[0]] = freeOld[0];
      used.add(freeOld[0]);
      weak.add(freeNew[0]);
    }
  }

  const items = suggestions.map((s, i) => {
    const old = match[i] >= 0 ? oldItems[match[i]] : null;
    let picks = old && old.picks ? old.picks : null;
    if (picks && weak.has(i)) picks = picks.payment_method ? { payment_method: picks.payment_method } : null;
    const next = picks ? applyPicks(s, picks) : s;
    const item = { s: next, checked: isSuggestionComplete(next) && !(old && old.off) };
    if (picks) item.picks = picks;
    if (old && old.off) item.off = true;
    return item;
  });
  // matched[i]: 새 건 i가 이어받은 예전 줄의 번호(-1이면 새로 나타난 건)
  return { items, dropped: oldItems.filter((_, j) => !used.has(j)), matched: match };
}

// ── 화면 ──────────────────────────────────────────────────────

/** 지금까지 말한 것 — 처음 말과 덧붙인 말 */
export function SaidSoFar({ text, followUps }) {
  return (
    <span className="tp-quote">
      “{String(text || '').trim()}”
      {followUps.map((f, i) => <span key={i} className="tp-quote-more">+ “{f.said}”</span>)}
    </span>
  );
}

// 설정 화면에서 고칠 수 있는 오류 (키·모델·한도·크레딧) — 덧붙여 다시 정리·읽기가 실패했을 때 'AI 설정' 버튼을 보인다
export const SETTINGS_KINDS = new Set(['auth', 'model', 'quota', 'billing', 'unsupported']);

/**
 * 덧붙여 말하기 상자.
 * question: 되묻는 말(결제 건을 못 찾았을 때), gaps: describeGaps 결과(정리한 건에 빠진 정보가 있을 때).
 * heading·example·submitLabel: 다른 화면(사진 설명 덧붙이기, I-063)의 제목·예시·버튼 글
 * onSetup을 주면 오류 아래에 AI 설정 버튼을 보여 준다 (키·모델 문제일 때).
 * autoFocus는 상자가 처음 나타날 때만 본다 — 사용자가 열었을 때 한 번만 키보드를 띄우고, 나중에 값이 바뀌어도 다시 띄우지 않는다.
 */
export function FollowUpBox({
  question, gaps = [], total = 0, value, onChange, onSubmit, error, onSetup, hint, pendingNote, autoFocus = false,
  heading = '', example = '', submitLabel = '덧붙여 정리하기',
}) {
  const ref = useRef(null);
  const focusOnOpen = useRef(autoFocus);
  useEffect(() => {
    if (focusOnOpen.current && ref.current) ref.current.focus();
  }, []);

  let title = null;
  if (question) title = <div className="tp-ask">{question}</div>;
  else if (gaps.length) title = <div className="tp-followup-title">빠진 정보가 있어요 — 덧붙여 말해 주세요</div>;
  else title = <div className="tp-followup-title">{heading || '덧붙이거나 고칠 것을 말해 주세요'}</div>;

  let placeholder = example || gapPlaceholder(gaps);
  if (question) placeholder = '예) 점심에 김치찌개 9천원, 현금으로 냈어요';

  return (
    <div className="tp-followup">
      {title}
      {!question && gaps.length > 0 && (
        <ul className="tp-gaps">
          {gaps.map(g => (
            <li key={g.index}>
              {total > 1 && <b>{g.name}</b>}
              <span>{gapWords(g.gaps)}</span>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={ref}
        className="tp-textarea"
        rows={2}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
      />
      {hint && <div className="tp-hint">{hint}</div>}
      {pendingNote && value.trim() && <div className="tp-pending">{pendingNote}</div>}
      {error && <div className="rs-error-text">{error}</div>}
      <div className="tp-followup-actions">
        {error && onSetup && <button type="button" className="rs-btn-secondary" onClick={onSetup}>AI 설정</button>}
        <button type="button" className="rs-btn-primary" disabled={!value.trim()} onClick={onSubmit}>
          {submitLabel}
        </button>
      </div>
    </div>
  );
}
