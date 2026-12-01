/**
 * 일정 입력 창의 '반복' 칸과 반복 일정을 고치거나 지울 때 묻는 창 (I-069).
 * 캘린더 앱처럼: 빠른 선택(매일·주중·매주·매월·매년·음력 매년) + 직접 설정(간격·요일·몇째 주·마지막 날) + 끝(계속·날짜·횟수).
 * 규칙 계산은 services/eventRepeat.js.
 */
import React from 'react';
import ModalOverlay from '../common/ModalOverlay';
import {
  normalizeRepeatRule, parseRepeatRule, repeatPresets, presetKeyOf, repeatByChoices, describeRepeat, followStart, firstOccurrence,
  startInfo, WEEKDAY_NAMES, MAX_COUNT, MAX_INTERVAL, ANCHOR_KEYS,
} from '../../services/eventRepeat';
import { isValidDateStr } from '../../services/dateUtils';

const UNITS = [
  { freq: 'daily', label: '일' },
  { freq: 'weekly', label: '주' },
  { freq: 'monthly', label: '개월' },
  { freq: 'yearly', label: '년' },
];
const INTERVALS = Array.from({ length: MAX_INTERVAL }, (_, i) => i + 1);
const NO_ANCHORS = Object.fromEntries(ANCHOR_KEYS.map(k => [k, undefined]));
/** 고른 '어느 날'의 기준만 남긴다 */
const anchorsOf = rule => ({ ...NO_ANCHORS, ...Object.fromEntries(ANCHOR_KEYS.filter(k => rule?.[k] !== undefined).map(k => [k, rule[k]])) });

/** 저장된 규칙 → 입력 칸 상태 (반복이 아니면 null) — 기준(날·몇째 주·음력 날짜 등)도 그대로 담는다 */
export function repeatStateFromRule(raw, start) {
  const r = normalizeRepeatRule(parseRepeatRule(raw), start);
  if (!r) return null;
  return {
    ...r,
    end: r.count ? 'count' : r.until ? 'until' : 'never',
    until: r.until || '', countText: r.count ? String(r.count) : '',
    custom: presetKeyOf(r, start) === 'custom',
  };
}

/** 입력 칸 상태 → { rule(정해진 모양, 반복이 아니면 null), error } — 저장하기 전에 */
export function ruleFromRepeatState(state, start) {
  if (!state) return { rule: null, error: '' };
  let count = 0;
  let until = '';
  if (state.end === 'count') {
    const t = String(state.countText ?? '').trim();
    count = /^\d+$/.test(t) ? Number(t) : NaN;
    if (!(count >= 1 && count <= MAX_COUNT)) return { rule: null, error: `반복 횟수를 1~${MAX_COUNT} 사이 숫자로 입력하세요` };
  } else if (state.end === 'until') {
    if (!isValidDateStr(state.until)) return { rule: null, error: '반복 종료일을 입력하세요' };
    until = state.until;
  }
  const { end, countText, custom, ...core } = state; // eslint-disable-line no-unused-vars
  const rule = normalizeRepeatRule({ ...core, until, count }, start);
  return { rule, error: '' };
}

/** 시작일을 옮기면 옛 날짜에서 읽은 기준(요일·날·몇째 주·음력 날짜)이 새 날짜로 따라간다 */
export function followStartDate(state, oldStart, newStart) {
  if (!state) return state;
  return followStart(state, oldStart, newStart);
}

export default function RepeatField({ start, value, onChange }) {
  const hasStart = isValidDateStr(start);
  const presets = hasStart ? repeatPresets(start) : [];
  const key = !value ? '' : (value.custom ? 'custom' : presetKeyOf(ruleFromRepeatState({ ...value, end: 'never' }, start).rule, start));
  const info = hasStart ? startInfo(start) : null;

  const set = patch => onChange({ ...value, ...patch });

  function pick(k) {
    if (!k) { onChange(null); return; }
    const keep = { end: value?.end || 'never', until: value?.until || '', countText: value?.countText || '' };
    if (k === 'custom') {
      onChange({ freq: 'weekly', interval: 1, weekdays: [info.weekday], ...value, ...keep, custom: true });
      return;
    }
    const p = presets.find(x => x.key === k);
    if (p) onChange({ ...NO_ANCHORS, ...p.rule, ...keep, custom: false });
  }

  function setFreq(freq) {
    const next = { freq, ...NO_ANCHORS, by: undefined };
    if (freq === 'weekly') next.weekdays = value.weekdays?.length ? value.weekdays : [info.weekday];
    if (freq === 'monthly' || freq === 'yearly') {
      const choices = repeatByChoices(freq, start);
      const choice = choices.find(c => c.by === value.by) || choices[0];
      Object.assign(next, { by: choice.by, ...anchorsOf(choice.rule) });
    }
    set(next);
  }

  function toggleWeekday(d) {
    const cur = value.weekdays || [];
    const has = cur.includes(d);
    if (has && cur.length === 1) return; // 하나는 남긴다
    set({ weekdays: has ? cur.filter(x => x !== d) : [...cur, d].sort((a, b) => a - b) });
  }

  const { rule } = value && hasStart ? ruleFromRepeatState(value, start) : { rule: null };
  const summary = rule ? describeRepeat(rule, start) : '';
  const byChoices = value && hasStart && (value.freq === 'monthly' || value.freq === 'yearly') ? repeatByChoices(value.freq, start) : [];
  let hint = '';
  if (rule?.freq === 'monthly' && rule.by === 'date' && rule.day > 28) hint = `${rule.day}일이 없는 달은 건너뜁니다 — 달마다 끝날에 하려면 '마지막 날'을 고르세요`;
  if (rule?.freq === 'yearly' && rule.by === 'date' && rule.month === 2 && rule.day === 29) hint = '2월 29일은 윤년에만 있습니다';
  if (rule?.by === 'lunar') hint = '음력 그달에 그날이 없으면(30일) 29일에 보입니다. 2049년(음력)까지 보입니다';
  if (rule?.by === 'nth' && rule.nth === 5) hint = '다섯째 주가 없는 달은 건너뜁니다';
  // 시작일이 규칙에 맞지 않으면(토요일에 '주중 매일' 등) 첫 반복 날부터 — 저장할 때 시작일도 그날로 맞춘다
  const first = rule ? firstOccurrence(rule, start) : null;
  if (first && first !== start) {
    const [, m, d] = first.split('-').map(Number);
    hint = [hint, `시작일이 반복하는 날이 아니어서 ${m}월 ${d}일부터 반복합니다`].filter(Boolean).join(' · ');
  }

  return (
    <div className="cv-form-field cv-rp">
      <label className="cv-form-label" htmlFor="cv-rp-select">반복</label>
      <select
        id="cv-rp-select"
        className="cv-form-input"
        value={key}
        disabled={!hasStart}
        onChange={e => pick(e.target.value)}
      >
        <option value="">반복 안 함</option>
        {presets.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
        <option value="custom">직접 설정…</option>
      </select>
      {!hasStart && <div className="cv-rp-hint">시작일을 고르면 반복을 정할 수 있습니다.</div>}

      {value && hasStart && key === 'custom' && (
        <div className="cv-rp-custom">
          <div className="cv-rp-row">
            <select
              className="cv-form-input cv-rp-interval"
              aria-label="반복 간격"
              value={value.interval || 1}
              onChange={e => set({ interval: Number(e.target.value) })}
            >
              {INTERVALS.map(n => <option key={n} value={n}>{n}</option>)}
            </select>
            <select
              className="cv-form-input cv-rp-unit"
              aria-label="반복 단위"
              value={value.freq}
              onChange={e => setFreq(e.target.value)}
            >
              {UNITS.map(u => <option key={u.freq} value={u.freq}>{u.label}</option>)}
            </select>
            <span className="cv-rp-text">마다</span>
          </div>
          {value.freq === 'weekly' && (
            <div className="cv-rp-weekdays" role="group" aria-label="반복 요일">
              {WEEKDAY_NAMES.map((name, d) => (
                <button
                  key={name}
                  type="button"
                  className={`cv-rp-wd${(value.weekdays || []).includes(d) ? ' active' : ''}${d === 0 ? ' sun' : d === 6 ? ' sat' : ''}`}
                  aria-pressed={(value.weekdays || []).includes(d)}
                  onClick={() => toggleWeekday(d)}
                >{name}</button>
              ))}
            </div>
          )}
          {byChoices.length > 0 && (
            <div className="cv-rp-chips" role="group" aria-label="반복할 날">
              {byChoices.map(c => (
                <button
                  key={c.by}
                  type="button"
                  className={`cv-rp-chip${value.by === c.by ? ' active' : ''}`}
                  aria-pressed={value.by === c.by}
                  onClick={() => set({ by: c.by, ...anchorsOf(c.rule) })}
                >{c.label}</button>
              ))}
            </div>
          )}
        </div>
      )}

      {value && hasStart && (
        <div className="cv-rp-end">
          <div className="cv-rp-chips" role="group" aria-label="반복 끝">
            {[['never', '계속'], ['until', '날짜까지'], ['count', '횟수']].map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`cv-rp-chip${value.end === k ? ' active' : ''}`}
                aria-pressed={value.end === k}
                onClick={() => set({ end: k })}
              >{label}</button>
            ))}
          </div>
          {value.end === 'until' && (
            <input
              type="date"
              className="cv-form-input"
              aria-label="반복 종료일"
              value={value.until || ''}
              min={start}
              onChange={e => set({ until: e.target.value })}
            />
          )}
          {value.end === 'count' && (
            <div className="cv-rp-row">
              <input
                className="cv-form-input cv-rp-count"
                inputMode="numeric"
                aria-label="반복 횟수"
                placeholder="10"
                value={value.countText || ''}
                onChange={e => set({ countText: e.target.value })}
              />
              <span className="cv-rp-text">회 반복</span>
            </div>
          )}
        </div>
      )}

      {summary && <div className="cv-rp-summary">🔁 {summary}</div>}
      {hint && <div className="cv-rp-hint">{hint}</div>}
    </div>
  );
}

/**
 * 반복 일정의 한 날을 고치거나 지울 때 어디까지인지 묻는 창
 * options: ['this' | 'following' | 'all'] 중 보일 것, mode: 'save' | 'delete'
 */
export function RepeatScopeDialog({ mode, options, notes = {}, onPick, onCancel }) {
  const labels = mode === 'delete'
    ? { this: '이 일정만 삭제', following: '이 일정과 이후 일정 삭제', all: '모든 반복 일정 삭제' }
    : { this: '이 일정만', following: '이 일정과 이후 일정', all: '모든 반복 일정' };
  return (
    <ModalOverlay className="cv-rp-scope-overlay" panelClassName="cv-rp-scope" onDismiss={onCancel}>
      <div className="cv-rp-scope-title">{mode === 'delete' ? '반복 일정 삭제' : '반복 일정 수정'}</div>
      <div className="cv-rp-scope-desc">
        {mode === 'delete' ? '어떤 일정을 지울까요?' : '바꾼 내용을 어디까지 적용할까요?'}
      </div>
      <div className="cv-rp-scope-list">
        {options.map(k => (
          <button
            key={k}
            type="button"
            className={`cv-rp-scope-btn${mode === 'delete' ? ' danger' : ''}`}
            onClick={() => onPick(k)}
          >
            {labels[k]}
            {notes[k] && <span className="cv-rp-scope-note">{notes[k]}</span>}
          </button>
        ))}
      </div>
      <button type="button" className="cv-form-cancel-btn cv-rp-scope-cancel" onClick={onCancel}>취소</button>
    </ModalOverlay>
  );
}
