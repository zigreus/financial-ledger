import React, { useState, useMemo, useRef, useEffect } from 'react';
import './CalendarView.css';
import {
  getCalendarEventsInRange,
  getUndatedCalendarEvents,
  getDailyTotals,
  getTransactions,
  addCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
  addEventCountry,
  updateEventCountry,
  deleteEventCountry,
  deleteTransaction,
  getSplitGroupTransactions,
  getCalendarEventTypes,
  getSetting,
  getCalendarEventLinkCounts,
  withTransaction,
  isTripSplitEnabled,
  getCalendarEventSkips,
  getOccurrenceScopes,
  skipCalendarEventOccurrence,
  endCalendarEventSeriesBefore,
  detachCalendarEventOccurrence,
  splitCalendarEventSeries,
} from '../../services/dbManager';
import { parseRate, parseForeignAmount, formatAmount } from '../../services/formulaEvaluator';
import { getEventWallets } from '../../services/dbManager';
import { useHorizontalSwipe } from '../common/useHorizontalSwipe';
import TripCashModal from '../TripCash/TripCashModal';
import TripSplitModal from '../TripSplit/TripSplitModal';
import ModalOverlay from '../common/ModalOverlay';
import AmountInput from '../common/AmountInput';
import { categoryColor, categoryColorAlpha } from '../common/categoryColor';
import { makeEventColorer, guessEventType, isHexColor } from '../common/eventColor';
import { downloadBlob } from '../common/download';
import { EVENT_COLOR_PRESETS } from '../../data/eventKinds';
import { todayStr, addMonths, ymd, isValidDateStr } from '../../services/dateUtils';
import {
  describeRepeat, repeatRuleError, serializeRepeatRule, sameRepeatPositions, periodStart, parseRepeatRule, daysBetween, shiftDate,
} from '../../services/eventRepeat';
import { buildCalendarICS, icsFileName } from '../../services/icsExport';
import { useDbSnapshot } from '../../hooks/useDbSnapshot';
import RepeatField, { RepeatScopeDialog, repeatStateFromRule, ruleFromRepeatState, followStartDate } from './RepeatField';

// ── 상수 ───────────────────────────────────────────────────
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];


function formatDateKo(dateStr) {
  if (!dateStr) return '';
  const [, m, d] = dateStr.split('-');
  return `${Number(m)}월 ${Number(d)}일`;
}

function eventDateRange(ev) {
  if (!ev.date_from) return '날짜 미정';
  if (!ev.date_to || ev.date_to === ev.date_from) return formatDateKo(ev.date_from);
  return `${formatDateKo(ev.date_from)} ~ ${formatDateKo(ev.date_to)}`;
}

/** 일정 기간(일수) — 둘 다 맞는 날짜이고 끝이 시작보다 앞이 아닐 때만, 아니면 null */
export function eventSpanDays(from, to) {
  return isValidDateStr(from) && isValidDateStr(to) && to >= from ? daysBetween(from, to) : null;
}

/**
 * 시작일을 바꿀 때의 종료일 (I-071) — 비어 있으면 시작일과 같은 날로, 있으면 기간(span 일수)을 지켜 옮긴다.
 * 기간을 모르면(종료일만 먼저 골랐거나 예전에 뒤바뀌어 저장됨) 종료일 그대로, 새 시작일보다 앞이면 시작일로.
 * 시작일이 아직 맞는 날짜가 아니면(지웠거나 연도를 치는 중) 종료일은 그대로 — 다만 지웠는데 하루짜리였으면 함께 비운다.
 * span은 입력 창이 마지막으로 맞았던 기간을 들고 있다 — 연도를 한 자씩 치는 동안(0002 → 0020 → 0202 → 2027) 기간이 사라지지 않게
 */
export function endDateForStart(newFrom, oldFrom, oldTo, span) {
  if (!isValidDateStr(newFrom)) return !newFrom && oldTo === oldFrom ? '' : oldTo;
  if (!oldTo) return newFrom;
  if (span !== null && span !== undefined) return shiftDate(newFrom, span);
  return oldTo >= newFrom ? oldTo : newFrom;
}

/** 반복 일정의 설명 — 반복이 아니면 '' (반복 일정 자체의 시작일로 읽는다) */
const repeatText = ev => (ev?.repeat_rule ? describeRepeat(ev.repeat_rule, ev.series_from || ev.date_from) : '');

/** 일정 하나(반복 일정이면 전체)를 휴대폰 캘린더에 넣을 .ics 파일로 내려받는다 (I-069) */
export function downloadEventICS(db, ev, eventTypes) {
  const series = ev.occurrence_date ? { ...ev, date_from: ev.series_from, date_to: ev.series_to } : ev;
  const labels = new Map((eventTypes || []).map(t => [t.value, t.label]));
  const { text, count } = buildCalendarICS([series], {
    skipsOf: id => getCalendarEventSkips(db, id),
    typeLabel: v => labels.get(v) || '',
  });
  if (!count) return false;
  const safe = String(ev.title || '일정').replace(/[\\/:*?"<>|]/g, '').slice(0, 30) || '일정';
  downloadBlob(new Blob([text], { type: 'text/calendar;charset=utf-8' }), icsFileName(safe));
  return true;
}

// 일정이 걸친 기간 [시작, 끝]. 종료일이 없으면 하루짜리,
// 예전에 시작·종료가 뒤바뀌어 저장된 일정도 달력에 보이도록 앞·뒤를 맞춘다.
function eventSpan(ev) {
  const from = ev.date_from || '';
  const to = ev.date_to || from;
  return to < from ? [to, from] : [from, to];
}

function eventCoversDate(ev, dateStr) {
  const [from, to] = eventSpan(ev);
  return !!from && dateStr >= from && dateStr <= to;
}

// ── 주 행 레이아웃 계산 ────────────────────────────────────
function buildWeekRows(year, mon, days, firstDow) {
  const cells = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= days; d++) {
    cells.push(ymd(year, mon, d));
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const rows = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i+7));
  return rows;
}

function assignEventBars(weekDates, events) {
  const bars = [];
  events.forEach(ev => {
    const [eFrom, eTo] = eventSpan(ev);
    if (!eFrom) return;
    let startCol = -1, endCol = -1;
    weekDates.forEach((date, col) => {
      if (!date) return;
      if (date >= eFrom && date <= eTo) {
        if (startCol === -1) startCol = col;
        endCol = col;
      }
    });
    if (startCol === -1) return;
    bars.push({ ev, startCol, endCol, lane: -1 });
  });
  bars.sort((a, b) => a.startCol - b.startCol || (b.endCol - b.startCol) - (a.endCol - a.startCol));
  const laneEnds = [];
  bars.forEach(bar => {
    let lane = 0;
    while (laneEnds[lane] !== undefined && laneEnds[lane] >= bar.startCol) lane++;
    bar.lane = lane;
    laneEnds[lane] = bar.endCol;
  });
  return bars;
}

// ── 이벤트 폼 ─────────────────────────────────────────────
const EMPTY_FORM = {
  title: '', date_from: '', date_to: '',
  event_type: 'general', color: '', note: '',
  countries: [], // [{id, country, currency}]
};

export function EventForm({ db, editingEvent, initialDateFrom, onSave, onDelete, onCancel, onOpenCash, onOpenSplit, eventTypes = [], eventTypeMap = {} }) {
  // 반복 일정의 한 날을 열었으면 그날의 날짜가 칸에 보인다 — 어디까지 고칠지는 저장할 때 묻는다 (I-069)
  const occurrenceDate = editingEvent?.repeat_rule && editingEvent.occurrence_date ? editingEvent.occurrence_date : '';
  const seriesFrom = occurrenceDate ? editingEvent.series_from : editingEvent?.date_from || '';
  const [form, setForm] = useState(() => {
    if (editingEvent) {
      return {
        title:      editingEvent.title || '',
        date_from:  editingEvent.date_from || '',
        date_to:    editingEvent.date_to || '',
        event_type: editingEvent.event_type || 'general',
        color:      editingEvent.color || '',
        note:       editingEvent.note || '',
        countries:  (editingEvent.countries || []).map(c => ({
          ...c,
          exchange_rate: c.exchange_rate ? String(c.exchange_rate) : '',
        })),
        repeat:     repeatStateFromRule(editingEvent.repeat_rule, editingEvent.date_from || ''),
        span:       eventSpanDays(editingEvent.date_from || '', editingEvent.date_to || ''), // 저장하지 않는 칸 — 시작일을 옮길 때 지킬 기간(I-071)
      };
    }
    return {
      ...EMPTY_FORM,
      date_from: initialDateFrom || '',
      date_to: initialDateFrom || '', // 날짜를 눌러 열었으면 하루짜리로 (I-071)
      countries: [],
      repeat: null,
      span: initialDateFrom ? 0 : null,
    };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // 유형을 직접 골랐는지 — 새 일정은 고르기 전까지 제목을 보고 유형을 골라 둔다
  const [typeTouched, setTypeTouched] = useState(!!editingEvent);
  // 반복 칸을 직접 바꿨는지 — 바꿨으면 '이 일정만'은 고를 수 없다
  const [repeatTouched, setRepeatTouched] = useState(false);
  const [scopeAsk, setScopeAsk] = useState(null); // { mode: 'save' | 'delete', options }
  const pendingSave = useRef(null);
  const colorRef = useRef(null);

  const colorOf = useMemo(() => makeEventColorer(eventTypes), [eventTypes]);
  const autoColor = colorOf({ ...form, color: '' });
  const displayColor = isHexColor(form.color) ? form.color : autoColor;
  const customColor = isHexColor(form.color) && !EVENT_COLOR_PRESETS.includes(form.color.toUpperCase());

  function setField(key, val) {
    setForm(f => ({ ...f, [key]: val }));
  }

  function handleTypeChange(t) {
    setTypeTouched(true);
    setForm(f => ({ ...f, event_type: t }));
  }

  function handleTitleChange(title) {
    setForm((f) => {
      if (typeTouched) return { ...f, title };
      return { ...f, title, event_type: guessEventType(title, eventTypes) || 'general' };
    });
  }

  // 시작일을 고르면 종료일이 따라온다 (I-071) — span: 마지막으로 맞았던 기간(일수), 저장하지 않는 칸
  function handleDateFromChange(value) {
    setForm((f) => {
      const date_to = endDateForStart(value, f.date_from, f.date_to, f.span);
      return {
        ...f,
        date_from: value,
        date_to,
        span: eventSpanDays(value, date_to) ?? f.span,
        repeat: followStartDate(f.repeat, f.date_from, value),
      };
    });
  }

  function handleDateToChange(value) {
    setForm(f => ({ ...f, date_to: value, span: eventSpanDays(f.date_from, value) ?? (value ? f.span : null) }));
  }

  function handleRepeatChange(repeat) {
    setRepeatTouched(true);
    setForm(f => ({ ...f, repeat }));
  }

  function addCountry() {
    setForm(f => ({ ...f, countries: [...f.countries, { id: null, country: '', currency: '', exchange_rate: '' }] }));
  }
  function updateCountryField(idx, key, val) {
    setForm(f => {
      const c = f.countries.map((r, i) => i === idx ? { ...r, [key]: val } : r);
      return { ...f, countries: c };
    });
  }
  function removeCountry(idx) {
    setForm(f => ({ ...f, countries: f.countries.filter((_, i) => i !== idx) }));
  }

  function handleSave() {
    if (!form.title.trim()) { setError('제목을 입력하세요'); return; }
    // 종료일이 시작일보다 빠르거나 시작일 없이 종료일만 있으면 달력 어디에도 나타나지 않는다
    if (form.date_to && !form.date_from) { setError('종료일이 있으면 시작일도 입력하세요'); return; }
    if (form.date_from && form.date_to && form.date_to < form.date_from) {
      setError('종료일이 시작일보다 빠릅니다');
      return;
    }
    // 환율 — 빈 칸·0은 '환율 없음'이지만, 잘못된 값("약950")을 조용히 '없음'으로 저장하지 않는다 (B-068)
    // 환율 칸은 여행 유형에서만 보이므로, 칸이 보일 때만 검사한다 (안 보이는 칸 때문에 저장이 막히지 않게)
    const isTrip = eventTypeMap[form.event_type]?.is_trip_type === 1;
    const badRate = isTrip && form.countries.find(c => c.country.trim()
      && String(c.exchange_rate ?? '').trim() !== '' && parseForeignAmount(c.exchange_rate) === null);
    if (badRate) { setError(`${badRate.country.trim()} 환율을 올바르게 입력하세요`); return; }
    // 반복 — 칸의 값이 맞는지, 규칙이 그 날짜로 되는지 (I-069)
    const { rule, error: repeatErr } = ruleFromRepeatState(form.repeat, form.date_from);
    if (repeatErr) { setError(repeatErr); return; }
    // 반복 일정의 한 날은 고를 범위에 따라 검사가 다르다 — '이 일정만'은 반복을 보지 않고(마지막 날을 종료일 뒤로 옮겨도 된다),
    // 이후·모두는 저장할 때 db/calendar가 그 범위의 시작일로 검사한다
    const ruleErr = occurrenceDate ? '' : repeatRuleError(rule, form.date_from, form.date_to);
    if (ruleErr) { setError(ruleErr); return; }
    const payload = {
      title: form.title.trim(),
      date_from: form.date_from,
      date_to: form.date_to,
      event_type: form.event_type,
      color: isHexColor(form.color) ? form.color : '',
      note: form.note,
      is_hidden: editingEvent?.is_hidden || 0,
      repeat_rule: serializeRepeatRule(rule, form.date_from),
    };
    setError('');
    if (!occurrenceDate) { commitSave(payload, 'all'); return; }
    // 반복 일정의 한 날 — 어디까지 고칠지 묻는다. 반복 칸을 바꿨으면 '이 일정만'은 없고, 남는 반복이 보이지 않게 되는 범위도 없다
    const options = getOccurrenceScopes(db, editingEvent.id, occurrenceDate).filter(k => !(k === 'this' && repeatTouched));
    // 반복 자리가 바뀌면 따로 지운 날은 새 자리와 맞지 않아 다시 보인다 — 고르기 전에 알린다
    const skips = getCalendarEventSkips(db, editingEvent.id);
    const notes = {};
    const allPlan = seriesEditPlan(payload);
    if (allPlan.clearSkips && skips.length) notes.all = `따로 지운 날 ${skips.length}개는 다시 보입니다`;
    // 반복 날이 그대로인 날짜 옮김(2주마다를 다음 주로, 마지막 날을 하루 앞으로 등)은 모든 반복에 옮길 수 없다 — 조용히 버리지 않고 알린다
    if (payload.repeat_rule && !allPlan.clearSkips && payload.date_from !== occurrenceDate) {
      notes.all = '옮긴 날짜는 반복하는 날이 그대로라 모든 반복에는 적용되지 않습니다';
    }
    const laterSkips = skips.filter(d => d >= occurrenceDate).length;
    const followingKeeps = payload.date_from === occurrenceDate
      && sameRepeatPositions(editingEvent.repeat_rule, payload.repeat_rule, seriesFrom, payload.date_from);
    if (laterSkips && !followingKeeps && payload.repeat_rule) notes.following = `이후에 따로 지운 날 ${laterSkips}개는 다시 보입니다`;
    // 고를 것이 '모두'뿐이면 묻지 않는다 — 알릴 것이 있을 때만 보인다
    if (options.length === 1 && !notes.all) { commitSave(payload, 'all'); return; }
    pendingSave.current = payload;
    setScopeAsk({ mode: 'save', options, notes });
  }

  /**
   * '모든 반복 일정'으로 고칠 때의 반복 일정 자체 — 반복 자리(규칙·기준)가 그대로면 반복 일정의 시작일 그대로 두고
   * (이름·기간·끝만 바뀜), 자리가 바뀌면 원래 시작일이 든 주·달·해부터 새 규칙으로 센다(매일은 옮긴 날 수만큼).
   * 자리가 바뀌면 따로 지운 날은 맞지 않아 비운다(clearSkips). 반복을 없앴으면 고친 날짜의 일정 하나로.
   */
  function seriesEditPlan(payload) {
    const next = payload.repeat_rule;
    if (!next || !payload.date_from) return { payload, clearSkips: false };
    const span = payload.date_to && payload.date_to > payload.date_from ? daysBetween(payload.date_from, payload.date_to) : 0;
    const withStart = from => ({ ...payload, date_from: from, date_to: payload.date_to ? shiftDate(from, span) : '' });
    const moved = payload.date_from !== occurrenceDate;
    const daily = parseRepeatRule(next)?.freq === 'daily';
    if (sameRepeatPositions(editingEvent.repeat_rule, next, seriesFrom, payload.date_from) && !(daily && moved)) {
      return { payload: withStart(seriesFrom), clearSkips: false };
    }
    const from = daily ? shiftDate(seriesFrom, daysBetween(occurrenceDate, payload.date_from)) : periodStart(next, seriesFrom);
    return { payload: withStart(from), clearSkips: true };
  }

  /** 새 일정(나눠 만든 것 포함)에 칸의 나라·환율을 넣는다 */
  function addFormCountries(eventId) {
    form.countries.forEach(c => {
      if (c.country.trim()) addEventCountry(db, eventId, c.country, c.currency, parseRate(c.exchange_rate));
    });
  }

  /**
   * 저장 — scope: 'this'(그날만 따로) | 'following'(그날부터 새 반복) | 'all'(일정 전체, 반복 일정의 한 날이면 seriesEditPlan)
   */
  function commitSave(payload, scope) {
    setSaving(true);
    try {
      // 일정과 국가·환율을 한 단위로 저장 — 중간에 실패하면 전부 되돌린다
      withTransaction(db, () => {
        if (!editingEvent) {
          addFormCountries(addCalendarEvent(db, payload));
        } else if (scope === 'this') {
          addFormCountries(detachCalendarEventOccurrence(db, editingEvent.id, occurrenceDate, payload));
        } else if (scope === 'following') {
          addFormCountries(splitCalendarEventSeries(db, editingEvent.id, occurrenceDate, payload));
        } else {
          const plan = occurrenceDate ? seriesEditPlan(payload) : { payload, clearSkips: false };
          updateCalendarEvent(db, editingEvent.id, plan.payload, { clearSkips: plan.clearSkips });
          // sync countries
          const oldCountries = editingEvent.countries || [];
          // 국가 이름을 지운 줄은 ✕로 지운 것과 같이 삭제한다 — 저장 루프가 건너뛰어 옛 값이 남지 않게 (B-070)
          const keepIds = new Set(form.countries.filter(c => c.id && c.country.trim()).map(c => c.id));
          oldCountries.forEach(oc => { if (!keepIds.has(oc.id)) deleteEventCountry(db, oc.id); });
          form.countries.forEach(c => {
            if (!c.country.trim()) return;
            const rate = parseRate(c.exchange_rate);
            if (c.id) updateEventCountry(db, c.id, c.country, c.currency, rate);
            else addEventCountry(db, editingEvent.id, c.country, c.currency, rate);
          });
        }
      });
      onSave();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  function handleScopePick(scope) {
    const ask = scopeAsk;
    setScopeAsk(null);
    if (ask?.mode === 'save') {
      const payload = pendingSave.current;
      pendingSave.current = null;
      if (payload) commitSave(payload, scope);
      return;
    }
    if (scope === 'all') { deleteWholeEvent(); return; }
    try {
      if (scope === 'this') skipCalendarEventOccurrence(db, editingEvent.id, occurrenceDate);
      else endCalendarEventSeriesBefore(db, editingEvent.id, occurrenceDate);
    } catch (e) {
      setError(e.message);
      return;
    }
    onDelete();
  }

  function handleDelete() {
    if (!editingEvent) return;
    if (occurrenceDate) {
      // 남는 반복이 보이지 않게 되는 범위는 없다 — 남은 반복이 이것뿐이면 일정 전체를 지운다
      const options = getOccurrenceScopes(db, editingEvent.id, occurrenceDate);
      if (options.length > 1) { setScopeAsk({ mode: 'delete', options }); return; }
    }
    deleteWholeEvent();
  }

  function handleExport() {
    if (!downloadEventICS(db, editingEvent, eventTypes)) setError('날짜가 있는 일정만 휴대폰 캘린더로 보낼 수 있습니다');
  }

  function deleteWholeEvent() {
    // 지우면 함께 바뀌는 범위를 확인 문구에 그대로 보여준다 (deleteCalendarEvent 동작과 일치)
    const { txCount, flowCount, accountFlowCount, splitPeople, splitPayments, splitTxSettings } = getCalendarEventLinkCounts(db, editingEvent.id);
    const lines = [editingEvent.repeat_rule
      ? `"${editingEvent.title}" 반복 일정을 모두 삭제할까요? (${repeatText(editingEvent)})`
      : `"${editingEvent.title}" 일정을 삭제할까요?`];
    if (txCount > 0) lines.push(`· 연결된 거래 ${txCount}건은 지워지지 않고, 일정 연결만 해제됩니다.`);
    if (flowCount > 0) {
      lines.push(`· 이 일정의 환전·정산 기록 ${flowCount}건이 함께 삭제됩니다.`);
      if (accountFlowCount > 0) lines.push(`  (그중 계좌 입출금으로 기록된 ${accountFlowCount}건은 계좌 내역에 그대로 남습니다.)`);
    }
    if (splitPeople > 0 || splitPayments > 0 || splitTxSettings > 0) {
      lines.push(`· 일행 정산 기록(일행 ${splitPeople}명, 일행이 낸 돈 ${splitPayments}건, 거래별 나눔 설정 ${splitTxSettings}건)이 함께 삭제됩니다.`);
    }
    if (!window.confirm(lines.join('\n'))) return;
    try {
      deleteCalendarEvent(db, editingEvent.id);
    } catch (e) {
      setError(e.message);
      return;
    }
    onDelete();
  }

  return (
    <ModalOverlay className="cv-form-overlay" panelClassName="cv-form">
        <div className="cv-form-header">
          <span className="cv-form-title">{editingEvent ? '일정 수정' : '일정 추가'}</span>
          <button className="cv-bs-close" onClick={onCancel}>✕</button>
        </div>
        <div className="cv-form-body">
          {error && <div style={{ color: 'var(--danger)', fontSize: 'calc(13px * var(--fs))' }}>{error}</div>}

          {occurrenceDate && (
            <div className="cv-rp-banner">🔁 반복 일정 · {repeatText(editingEvent)}</div>
          )}

          <div className="cv-form-field">
            <label className="cv-form-label">제목 *</label>
            <input className="cv-form-input" value={form.title} onChange={e => handleTitleChange(e.target.value)} placeholder="일정 제목" />
          </div>

          <div className="cv-form-field">
            <label className="cv-form-label">유형</label>
            <div className="cv-form-type-chips">
              {eventTypes.map(t => (
                <button
                  key={t.value}
                  className={`cv-form-type-chip${form.event_type === t.value ? ' active' : ''}`}
                  style={form.event_type === t.value ? { background: t.color } : {}}
                  onClick={() => handleTypeChange(t.value)}
                >{t.label}</button>
              ))}
            </div>
            {!typeTouched && form.event_type !== 'general' && (
              <div className="cv-rp-hint">제목을 보고 골랐습니다 — 다른 유형을 눌러 바꿀 수 있습니다.</div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 10 }}>
            <div className="cv-form-field" style={{ flex: 1 }}>
              <label className="cv-form-label">시작일</label>
              <input type="date" className="cv-form-input" value={form.date_from} onChange={e => handleDateFromChange(e.target.value)} />
            </div>
            <div className="cv-form-field" style={{ flex: 1 }}>
              <label className="cv-form-label">종료일</label>
              <input type="date" className="cv-form-input" value={form.date_to} min={form.date_from || undefined} onChange={e => handleDateToChange(e.target.value)} />
            </div>
          </div>

          <RepeatField start={form.date_from} value={form.repeat} onChange={handleRepeatChange} />

          <div className="cv-form-field">
            <label className="cv-form-label">색상</label>
            <div className="cv-color-row" role="group" aria-label="일정 색">
              <button
                type="button"
                className={`cv-color-auto${!isHexColor(form.color) ? ' active' : ''}`}
                onClick={() => setField('color', '')}
                aria-pressed={!isHexColor(form.color)}
              >
                <span className="cv-color-auto-dot" style={{ background: autoColor }} />
                자동
              </button>
              {EVENT_COLOR_PRESETS.map(c => (
                <button
                  key={c}
                  type="button"
                  className={`cv-color-swatch${isHexColor(form.color) && form.color.toUpperCase() === c ? ' active' : ''}`}
                  style={{ background: c }}
                  aria-label={`색 ${c}`}
                  aria-pressed={isHexColor(form.color) && form.color.toUpperCase() === c}
                  onClick={() => setField('color', c)}
                />
              ))}
              <label
                className={`cv-color-swatch cv-color-custom${customColor ? ' active' : ''}`}
                style={customColor ? { background: form.color } : undefined}
                title="다른 색"
              >
                {!customColor && <span aria-hidden="true">＋</span>}
                <input
                  ref={colorRef}
                  type="color"
                  aria-label="다른 색 고르기"
                  value={displayColor}
                  onChange={e => setField('color', e.target.value)}
                />
              </label>
            </div>
            <div className="cv-rp-hint">
              {isHexColor(form.color) ? '고른 색으로 보입니다.' : '자동: 유형에 맞는 색으로, 같은 유형끼리도 제목마다 조금씩 다르게 보입니다.'}
            </div>
          </div>

          {eventTypeMap[form.event_type]?.is_trip_type === 1 && editingEvent && onOpenCash && (
            <button className="cv-form-cash-btn" onClick={() => onOpenCash(editingEvent)}>
              <span className="cv-form-cash-btn-icon">💰</span>
              <span className="cv-form-cash-btn-text">현금 관리 — 환전·잔여 현금·정산</span>
              <span className="cv-form-cash-btn-arrow">›</span>
            </button>
          )}
          {eventTypeMap[form.event_type]?.is_trip_type === 1 && editingEvent && onOpenSplit && (
            <button className="cv-form-cash-btn" onClick={() => onOpenSplit(editingEvent)}>
              <span className="cv-form-cash-btn-icon">👥</span>
              <span className="cv-form-cash-btn-text">일행 정산 — 누가 냈나·나눠 내기</span>
              <span className="cv-form-cash-btn-arrow">›</span>
            </button>
          )}

          {eventTypeMap[form.event_type]?.is_trip_type === 1 && (
            <div className="cv-form-field">
              <label className="cv-form-label">여행 국가/화폐</label>
              {form.countries.map((c, i) => {
                const rate = parseRate(c.exchange_rate);
                const unit = c.currency.trim().toUpperCase() || '통화';
                return (
                  <div className="cv-form-country-block" key={i}>
                    <div className="cv-form-country-row">
                      <input
                        className="cv-form-input" placeholder="국가 (예: 일본)"
                        value={c.country} onChange={e => updateCountryField(i, 'country', e.target.value)}
                      />
                      <input
                        className="cv-form-input" placeholder="통화 (예: JPY)"
                        value={c.currency} onChange={e => updateCountryField(i, 'currency', e.target.value)}
                        style={{ width: 80, flex: 'none' }}
                      />
                      <button className="cv-form-country-remove" onClick={() => removeCountry(i)}>✕</button>
                    </div>
                    <div className="cv-form-rate-row">
                      <span className="cv-form-rate-prefix">1 {unit} =</span>
                      <AmountInput
                        decimal
                        preview={false}
                        className="cv-form-input"
                        containerClassName="cv-form-rate-input"
                        placeholder="환율 (예: 950/100)"
                        value={c.exchange_rate || ''}
                        onChange={v => updateCountryField(i, 'exchange_rate', v)}
                      />
                      <span className="cv-form-rate-suffix">원</span>
                    </div>
                    {rate > 0 && (
                      <div className="cv-form-rate-hint">
                        1 {unit} = {Math.round(rate * 10000) / 10000}원 · 예) 1,000 {unit} = {formatAmount(Math.round(1000 * rate))}원
                      </div>
                    )}
                  </div>
                );
              })}
              <button className="cv-form-add-country-btn" onClick={addCountry}>+ 국가 추가</button>
              <div className="cv-form-rate-note">
                환율을 입력하면 거래 추가 시 현지 금액에서 원화가 자동 계산됩니다.
              </div>
            </div>
          )}

          <div className="cv-form-field">
            <label className="cv-form-label">메모</label>
            <textarea
              className="cv-form-textarea"
              value={form.note}
              onChange={e => setField('note', e.target.value)}
              placeholder="메모 (선택)"
              rows={3}
            />
          </div>

          {editingEvent && editingEvent.date_from && (
            <button type="button" className="cv-form-export-btn" onClick={handleExport}>
              📲 휴대폰 캘린더에 넣기 (.ics 파일)
            </button>
          )}
        </div>

        <div className="cv-form-footer">
          {editingEvent && (
            <button className="cv-form-delete-btn" onClick={handleDelete}>삭제</button>
          )}
          <button className="cv-form-cancel-btn" onClick={onCancel}>취소</button>
          <button className="cv-form-save-btn" onClick={handleSave} disabled={saving}>
            {saving ? '저장 중…' : '저장'}
          </button>
        </div>
        {scopeAsk && (
          <RepeatScopeDialog
            mode={scopeAsk.mode}
            options={scopeAsk.options}
            notes={scopeAsk.notes}
            onPick={handleScopePick}
            onCancel={() => { setScopeAsk(null); pendingSave.current = null; }}
          />
        )}
    </ModalOverlay>
  );
}

// ── 메인 컴포넌트 ──────────────────────────────────────────
export default function CalendarView({ db, dataVersion = 0, goTodayKey, onChanged, showEventForm, onCloseEventForm, onAddTransaction, onEditTransaction, onDeleteTransaction }) {
  const today = todayStr();
  const [currentMonth, setCurrentMonth] = useState(() => today.slice(0, 7));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(null);
  const [editingEvent, setEditingEvent] = useState(null);
  const [internalEventForm, setInternalEventForm] = useState(false);
  const [formInitialDate, setFormInitialDate] = useState('');
  const [selectedTx, setSelectedTx] = useState(null);
  const [cashEvent, setCashEvent] = useState(null);
  const [splitEvent, setSplitEvent] = useState(null);   // 여행 정산(I-030)

  useEffect(() => {
    if (goTodayKey > 0) {
      setCurrentMonth(today.slice(0, 7));
      setSelectedDate(null);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTodayKey]);

  const { year, mon, days, firstDow } = useMemo(() => {
    const [y, m] = currentMonth.split('-').map(Number);
    const firstDay = new Date(y, m - 1, 1);
    const lastDay  = new Date(y, m, 0);
    return { year: y, mon: m, days: lastDay.getDate(), firstDow: firstDay.getDay() };
  }, [currentMonth]);

  const monthStart = currentMonth + '-01';
  const monthEnd   = `${currentMonth}-${String(days).padStart(2,'0')}`;

  // dataVersion: DB에 쓰기가 있을 때마다 App이 올리는 숫자. sql.js는 같은 db 객체를 제자리에서 바꾸므로
  // db를 읽는 memo는 [db]만으로는 다시 계산되지 않는다 — dataVersion을 함께 의존성에 둔다.
  // db 내용이 바뀔 때마다(dataVersion) 새 참조가 되는 스냅샷 — db를 읽는 memo·effect는 live에 의존한다 (B-014, I-010)
  const live = useDbSnapshot(db, dataVersion);
  // 여행 정산(일행 N빵, I-030) — 켰을 때만 여행 일정에 '일행 정산'이 보인다
  const splitEnabled = useMemo(() => isTripSplitEnabled(live.db), [live]);
  const eventTypes = useMemo(() => getCalendarEventTypes(live.db), [live]);
  const eventTypeMap = useMemo(
    () => Object.fromEntries(eventTypes.map(t => [t.value, t])),
    [eventTypes]
  );
  // 일정 색 — 고른 색, 아니면 유형(일상은 제목으로 짐작한 종류)의 색에 제목마다 밝기 차이 (I-069)
  const colorOf = useMemo(() => makeEventColorer(eventTypes), [eventTypes]);

  const events = useMemo(() => live.db ? getCalendarEventsInRange(live.db, monthStart, monthEnd) : [], [live, monthStart, monthEnd]);
  const undatedEvents = useMemo(() => live.db ? getUndatedCalendarEvents(live.db) : [], [live]);
  const dailyTotals   = useMemo(() => live.db ? getDailyTotals(live.db, currentMonth) : {}, [live, currentMonth]);

  const weekRows = useMemo(() => buildWeekRows(year, mon, days, firstDow), [year, mon, days, firstDow]);
  const emptyDateAction = useMemo(() => getSetting(live.db, 'calendar_empty_date_action', 'event'), [live]);

  // max total for heatmap intensity
  const maxTotal = useMemo(() => {
    const vals = Object.values(dailyTotals).map(d => d.total - d.discount);
    return vals.length ? Math.max(...vals) : 0;
  }, [dailyTotals]);

  // per-week event bar layout
  const weekBarData = useMemo(() =>
    weekRows.map(row => assignEventBars(row, events)),
  [weekRows, events]);

  // bottom sheet transactions
  const bottomSheetTx = useMemo(() => {
    if (!selectedDate || !live.db) return [];
    return getTransactions(live.db, { dateFrom: selectedDate, dateTo: selectedDate });
  }, [live, selectedDate]);

  const bottomSheetEvents = useMemo(() => {
    if (!selectedDate) return [];
    return events.filter(ev => eventCoversDate(ev, selectedDate));
  }, [selectedDate, events]);

  function prevMonth() {
    setCurrentMonth(addMonths(currentMonth, -1));
  }
  function nextMonth() {
    setCurrentMonth(addMonths(currentMonth, 1));
  }
  function pickYearMonth(y, m) {
    setCurrentMonth(`${y}-${String(m).padStart(2,'0')}`);
  }

  function handleDateClick(dateStr) {
    const hasTx = !!dailyTotals[dateStr];
    const hasEv = events.some(ev => eventCoversDate(ev, dateStr));
    if (!hasTx && !hasEv) {
      if (emptyDateAction === 'transaction') {
        if (onAddTransaction) onAddTransaction(dateStr);
      } else {
        openAddEventFromSheet(dateStr);
      }
      return;
    }
    setSelectedDate(dateStr);
  }

  function handleEventBarClick(ev, e) {
    e.stopPropagation();
    setEditingEvent(ev);
    setInternalEventForm(true);
  }

  function handleUndatedClick(ev) {
    setEditingEvent(ev);
    setInternalEventForm(true);
  }

  function openAddFromSheet() {
    const date = selectedDate;
    setSelectedDate(null);
    if (onAddTransaction) onAddTransaction(date);
  }

  function openAddEventFromSheet(date) {
    setSelectedDate(null);
    setFormInitialDate(date || '');
    setEditingEvent(null);
    setInternalEventForm(true);
  }

  // 거래내역과 같게 — 분할 결제는 묶인 몫을 함께 지우고, App의 삭제(화면 위 '되돌리기', U-3)를 쓴다
  async function handleTxDelete(tx) {
    const group = tx.split_group_id ? getSplitGroupTransactions(db, tx.split_group_id) : [];
    const ids = group.length > 1 ? group.map(t => t.id) : [tx.id];
    const msg = ids.length > 1
      ? `이 거래는 분할 결제로 묶여 있습니다. 묶인 ${ids.length}건을 모두 삭제하시겠습니까?\n`
        + group.map(t => `· ${t.payment_method} ${formatAmount(t.amount)}원`).join('\n')
      : '이 거래를 삭제할까요?';
    if (!window.confirm(msg)) return;
    setSelectedTx(null);
    if (onDeleteTransaction) {
      onDeleteTransaction(ids.length === 1 ? ids[0] : ids);
      return;
    }
    withTransaction(db, () => ids.forEach(id => deleteTransaction(db, id)));
    await onChanged();
  }

  const showForm = showEventForm || internalEventForm;

  async function handleFormSave() {
    setInternalEventForm(false);
    setEditingEvent(null);
    if (showEventForm && onCloseEventForm) onCloseEventForm();
    await onChanged();
  }

  function handleFormCancel() {
    setInternalEventForm(false);
    setEditingEvent(null);
    if (showEventForm && onCloseEventForm) onCloseEventForm();
  }

  async function handleFormDelete() {
    setInternalEventForm(false);
    setEditingEvent(null);
    await onChanged();
  }

  // when App.js sets showEventForm=true, treat as adding new event
  useEffect(() => {
    if (showEventForm && !internalEventForm) {
      setEditingEvent(null);
      setFormInitialDate('');
    }
  }, [showEventForm, internalEventForm]);

  // 달력 넘기기 스와이프 — 달력 격자(.cv-grid)에서만 받는다.
  // 바텀시트·일정 폼·현금 관리 같은 모달은 cv-wrap 안에 그려지므로, cv-wrap에서 받으면
  // 모달 안의 가로 드래그까지 뒤의 달을 바꿔 버린다. 세로로 더 많이 움직였으면 스크롤로 본다(common/useHorizontalSwipe).
  const swipe = useHorizontalSwipe({ onNext: nextMonth, onPrev: prevMonth });

  const [pickerYear, setPickerYear] = useState(year);
  const [yearRangeBase, setYearRangeBase] = useState(year);
  useEffect(() => {
    setPickerYear(year);
    setYearRangeBase(year);
  }, [year, pickerOpen]);

  // picker years: yearRangeBase 중심 ±4 (9개)
  const pickerYears = useMemo(() => {
    const arr = [];
    for (let y = yearRangeBase - 4; y <= yearRangeBase + 4; y++) arr.push(y);
    return arr;
  }, [yearRangeBase]);

  function handlePickerYear(y) {
    setPickerYear(y);
    setYearRangeBase(y);
    setCurrentMonth(`${y}-${String(mon).padStart(2,'0')}`);
  }

  return (
    <div className="cv-wrap">
      {/* ── 헤더 ── */}
      <div className="cv-header">
        <button className="cv-header-btn" onClick={prevMonth}>‹</button>
        <span className="cv-header-title" onClick={() => setPickerOpen(p => !p)}>
          {year}년 {mon}월 {pickerOpen ? '▴' : '▾'}
        </span>
        <button className="cv-header-btn" onClick={nextMonth}>›</button>
      </div>

      {/* ── 연·월 피커 ── */}
      {pickerOpen && (
        <div className="cv-picker">
          <div className="cv-picker-year-row">
            <span className="cv-picker-year-label">연도</span>
            <button className="cv-picker-year-nav" onClick={() => setYearRangeBase(b => b - 9)}>‹</button>
            <div className="cv-picker-years">
              {pickerYears.map(y => (
                <button
                  key={y}
                  className={`cv-picker-year-btn${pickerYear === y ? ' active' : ''}`}
                  onClick={() => handlePickerYear(y)}
                >{y}</button>
              ))}
            </div>
            <button className="cv-picker-year-nav" onClick={() => setYearRangeBase(b => b + 9)}>›</button>
          </div>
          <div className="cv-picker-months">
            {[1,2,3,4,5,6,7,8,9,10,11,12].map(m => (
              <button
                key={m}
                className={`cv-picker-month-btn${pickerYear === year && m === mon ? ' active' : ''}`}
                onClick={() => pickYearMonth(pickerYear, m)}
              >{m}월</button>
            ))}
          </div>
        </div>
      )}

      {/* ── 달력 그리드 ── */}
      <div
        className="cv-grid"
        {...swipe}
      >
        <div className="cv-weekdays">
          {WEEKDAYS.map((wd, i) => (
            <div key={wd} className={`cv-wd${i===0?' cv-sun':i===6?' cv-sat':''}`}>{wd}</div>
          ))}
        </div>

        {weekRows.map((row, wi) => {
          const bars = weekBarData[wi];
          const maxLane = bars.length ? Math.max(...bars.map(b => b.lane)) : -1;
          const barsHeight = Math.max((maxLane + 1) * 16 + 4, 20);

          return (
            <div className="cv-week-row" key={wi}>
              {/* 날짜 셀 */}
              <div className="cv-dates">
                {row.map((dateStr, ci) => {
                  if (!dateStr) return <div key={`e-${wi}-${ci}`} className="cv-cell cv-cell-empty" />;
                  const dow = (firstDow + parseInt(dateStr.slice(8)) - 1) % 7;
                  const isToday    = dateStr === today;
                  const isSelected = dateStr === selectedDate;
                  const info = dailyTotals[dateStr];
                  const net  = info ? info.total - info.discount : 0;
                  const ratio = maxTotal > 0 && net > 0 ? net / maxTotal : 0;
                  const cls = [
                    'cv-cell',
                    dow === 0 ? 'cv-sun' : dow === 6 ? 'cv-sat' : '',
                    isToday    ? 'cv-cell-today'    : '',
                    isSelected ? 'cv-cell-selected' : '',
                  ].filter(Boolean).join(' ');

                  return (
                    <div key={dateStr} className={cls} onClick={() => handleDateClick(dateStr)}>
                      <span className="cv-cell-day-num">
                        {parseInt(dateStr.slice(8))}
                        {info && <div className="cv-cell-heat" style={{ '--heat': ratio }} />}
                      </span>
                    </div>
                  );
                })}
              </div>
              {/* 이벤트 바 */}
              <div className="cv-event-bars" style={{ height: barsHeight }}>
                  {bars.map(({ ev, startCol, endCol, lane }, bi) => {
                    const colW = 100 / 7;
                    const left = `${startCol * colW}%`;
                    const width = `${(endCol - startCol + 1) * colW}%`;
                    const top = lane * 16 + 2;
                    const color = colorOf(ev);
                    return (
                      <div
                        key={bi}
                        className="cv-event-bar"
                        style={{ left, width, top, background: color }}
                        onClick={e => handleEventBarClick(ev, e)}
                      >
                        <span className="cv-event-bar-label">{ev.title}</span>
                      </div>
                    );
                  })}
              </div>
            </div>
          );
        })}
      </div>

      {/* ── 날짜 미정 이벤트 ── */}
      {undatedEvents.length > 0 && (
        <div className="cv-undated">
          <div className="cv-undated-title">날짜 미정</div>
          {undatedEvents.map(ev => (
            <div key={ev.id} className="cv-undated-item" onClick={() => handleUndatedClick(ev)}>
              <div className="cv-event-dot" style={{ background: colorOf(ev) }} />
              <span className="cv-undated-item-title">{ev.title}</span>
              <span className="cv-undated-item-type">{eventTypeMap[ev.event_type]?.label || ''}</span>
            </div>
          ))}
        </div>
      )}

      {/* ── 바텀 시트 ── */}
      {selectedDate && (
        <ModalOverlay className="cv-bs-overlay" panelClassName="cv-bs" onDismiss={() => setSelectedDate(null)}>
            <div className="cv-bs-header">
              <div className="cv-bs-header-left">
                <span className="cv-bs-title">
                  {formatDateKo(selectedDate)} ({WEEKDAYS[new Date(selectedDate + 'T00:00:00').getDay()]})
                </span>
                {bottomSheetTx.length > 0 && (
                  <span className="cv-bs-header-total">
                    {bottomSheetTx.reduce((s, t) => s + t.amount - (t.discount_amount||0), 0).toLocaleString()}원
                  </span>
                )}
              </div>
              <button className="cv-bs-close" onClick={() => setSelectedDate(null)}>✕</button>
            </div>
            <div className="cv-bs-body">
              {/* 이벤트 */}
              {bottomSheetEvents.length > 0 && (
                <>
                  <div className="cv-bs-section-title">일정</div>
                  {bottomSheetEvents.map(ev => {
                    const isTrip = eventTypeMap[ev.event_type]?.is_trip_type === 1;
                    const wallets = isTrip ? getEventWallets(db, ev.id).filter(w => Math.abs(w.balance) >= 0.005) : [];
                    return (
                      <div key={`${ev.id}-${ev.occurrence_date || ''}`} className="cv-bs-event-item" onClick={() => { setSelectedDate(null); setEditingEvent(ev); setInternalEventForm(true); }}>
                        <div className="cv-bs-event-bar" style={{ background: colorOf(ev) }} />
                        <div className="cv-bs-event-info">
                          <div className="cv-bs-event-title">{ev.title}</div>
                          <div className="cv-bs-event-dates">{eventDateRange(ev)}</div>
                          {ev.repeat_rule && <div className="cv-bs-event-repeat">🔁 {repeatText(ev)}</div>}
                          {wallets.length > 0 && (
                            <div className="cv-bs-event-cash">
                              💰 {wallets.some(w => w.wallet) ? '남은 현금·카드' : '남은 현금'} {wallets.map(w =>
                                `${w.wallet ? `${w.wallet} ` : ''}${w.currency === 'KRW' ? formatAmount(Math.round(w.balance)) : Math.round(w.balance * 100) / 100} ${w.currency}`
                              ).join(' · ')}
                            </div>
                          )}
                        </div>
                        {isTrip && (
                          <button
                            className="cv-bs-event-cash-btn"
                            onClick={e => { e.stopPropagation(); setSelectedDate(null); setCashEvent(ev); }}
                            title="현금 관리"
                          >💰</button>
                        )}
                        {isTrip && splitEnabled && (
                          <button
                            className="cv-bs-event-cash-btn"
                            onClick={e => { e.stopPropagation(); setSelectedDate(null); setSplitEvent(ev); }}
                            title="일행 정산"
                            aria-label={`${ev.title} 일행 정산`}
                          >👥</button>
                        )}
                        <span className="cv-bs-event-arrow">›</span>
                      </div>
                    );
                  })}
                </>
              )}

              {/* 거래 */}
              {bottomSheetTx.length > 0 ? (
                <>
                  <div className="cv-bs-section-title">거래 {bottomSheetTx.length}건</div>
                  {bottomSheetTx.map(tx => (
                    <div key={tx.id} className="cv-bs-tx-item" onClick={() => setSelectedTx(tx)}>
                      <div className="cv-bs-tx-dot" style={{ background: categoryColor(tx.budget_category) }} />
                      <div className="cv-bs-tx-info">
                        <div className="cv-bs-tx-top">
                          <span className="cv-bs-tx-cat">{tx.budget_category}</span>
                          {tx.payment_method && <span className="cv-bs-tx-pay">{tx.payment_method}</span>}
                        </div>
                        {tx.detail && <div className="cv-bs-tx-detail">{tx.detail}</div>}
                      </div>
                      <div className="cv-bs-tx-right">
                        <div className="cv-bs-tx-amount">{tx.amount.toLocaleString()}</div>
                        {tx.discount_amount > 0 && (
                          <div className="cv-bs-tx-discount">-{tx.discount_amount.toLocaleString()}</div>
                        )}
                      </div>
                    </div>
                  ))}
                </>
              ) : (
                <div className="cv-bs-empty">거래 내역 없음</div>
              )}
            </div>
            <div className="cv-bs-footer">
              <button className="cv-bs-add-btn cv-bs-add-btn-secondary" onClick={() => openAddEventFromSheet(selectedDate)}>+ 일정</button>
              <button className="cv-bs-add-btn" onClick={openAddFromSheet}>+ 거래 추가</button>
            </div>
        </ModalOverlay>
      )}

      {/* ── 거래 세부 모달 ── */}
      {selectedTx && (
        <ModalOverlay className="cv-tx-modal-overlay" panelClassName="cv-tx-modal" onDismiss={() => setSelectedTx(null)}>
            <div className="cv-tx-modal-header">
              <div className="cv-tx-modal-cat-badge" style={{ background: categoryColorAlpha(selectedTx.budget_category, 0.13), color: categoryColor(selectedTx.budget_category) }}>
                <span className="cv-tx-modal-cat-dot" style={{ background: categoryColor(selectedTx.budget_category) }} />
                {selectedTx.budget_category}
                {selectedTx.sub_category && ` / ${selectedTx.sub_category}`}
              </div>
              <button className="cv-bs-close" onClick={() => setSelectedTx(null)}>✕</button>
            </div>
            <div className="cv-tx-modal-body">
              <div className="cv-tx-modal-amount">
                {selectedTx.amount.toLocaleString()}<span className="cv-tx-modal-unit">원</span>
              </div>
              {selectedTx.discount_amount > 0 && (
                <div className="cv-tx-modal-discount">
                  할인 -{selectedTx.discount_amount.toLocaleString()}원
                  {selectedTx.discount_note && ` (${selectedTx.discount_note})`}
                </div>
              )}
              {selectedTx.detail && (
                <div className="cv-tx-modal-row">
                  <span className="cv-tx-modal-label">내용</span>
                  <span className="cv-tx-modal-value">{selectedTx.detail}</span>
                </div>
              )}
              {selectedTx.payment_method && (
                <div className="cv-tx-modal-row">
                  <span className="cv-tx-modal-label">결제수단</span>
                  <span className="cv-tx-modal-value">{selectedTx.payment_method}</span>
                </div>
              )}
            </div>
            <div className="cv-tx-modal-footer">
              <button className="cv-form-delete-btn" onClick={() => handleTxDelete(selectedTx)}>삭제</button>
              <button className="cv-form-cancel-btn" onClick={() => setSelectedTx(null)}>닫기</button>
              {onEditTransaction && (
                <button className="cv-form-save-btn" onClick={() => { setSelectedTx(null); setSelectedDate(null); onEditTransaction(selectedTx); }}>수정</button>
              )}
            </div>
        </ModalOverlay>
      )}

      {/* ── 이벤트 폼 ── */}
      {showForm && (
        <EventForm
          db={db}
          editingEvent={editingEvent}
          initialDateFrom={formInitialDate}
          onSave={handleFormSave}
          onDelete={handleFormDelete}
          onCancel={handleFormCancel}
          onOpenCash={ev => { setInternalEventForm(false); setEditingEvent(null); if (showEventForm && onCloseEventForm) onCloseEventForm(); setCashEvent(ev); }}
          onOpenSplit={splitEnabled
            ? ev => { setInternalEventForm(false); setEditingEvent(null); if (showEventForm && onCloseEventForm) onCloseEventForm(); setSplitEvent(ev); }
            : null}
          eventTypes={eventTypes}
          eventTypeMap={eventTypeMap}
        />
      )}

      {/* ── 여행 정산 — 일행 N빵 (I-030) ── */}
      {splitEvent && splitEnabled && (
        <TripSplitModal
          db={db}
          dataVersion={dataVersion}
          event={splitEvent}
          onClose={() => setSplitEvent(null)}
          onChanged={onChanged}
        />
      )}

      {/* ── 여행 현금 관리 ── */}
      {cashEvent && (
        <TripCashModal
          db={db}
          dataVersion={dataVersion}
          event={cashEvent}
          onClose={() => setCashEvent(null)}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}
