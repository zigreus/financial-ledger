import React, { useState, useMemo } from 'react';
import {
  getSetting, setSetting, getBudgetCategories, getTripDefaultCategory,
  getCalendarEventTypes, addCalendarEventType, updateCalendarEventType,
  deleteCalendarEventType, moveCalendarEventType,
  getCalendarEventTypeUsageCount, setCalendarEventTypeTripFlag,
  isTripSplitEnabled, setTripSplitEnabled,
} from '../../../services/dbManager';
import { useDbSnapshot } from '../../../hooks/useDbSnapshot';
import { buildLedgerICS, icsFileName } from '../../../services/icsExport';
import { downloadBlob } from '../../common/download';
import { dropTargetIndex } from '../settingsUtils';
import { OptionalFeatureHead } from '../optionalFeatures';
import { IconGrip, IconEdit, IconTrash, IconCheck, IconClose } from '../icons';

/**
 * 캘린더 — 일정 유형(추가·수정·삭제·드래그 정렬·여행 유형)과 표시 설정
 * subTab('types' | 'display' | 'phone')은 다른 탭에 다녀와도 유지되도록 SettingsView가 가진다. phone: 휴대폰 캘린더로 보내기(I-069)
 */
export default function CalendarSection({ db, dataVersion, onChanged, subTab, onSubTabChange }) {
  const live = useDbSnapshot(db, dataVersion);
  const [editingTypeId, setEditingTypeId] = useState(null);
  const [editingTypeLabel, setEditingTypeLabel] = useState('');
  const [editingTypeColor, setEditingTypeColor] = useState('');
  const [deletingTypeId, setDeletingTypeId] = useState(null);
  const [newTypeLabel, setNewTypeLabel] = useState('');
  const [newTypeColor, setNewTypeColor] = useState('#4ECDC4');
  const [typeError, setTypeError] = useState('');
  const [typeDragId, setTypeDragId] = useState(null);
  const [typeDragOver, setTypeDragOver] = useState(null);
  // 휴대폰 캘린더로 보내기 (I-069)
  const [icsUpcomingOnly, setIcsUpcomingOnly] = useState(true);
  const [icsResult, setIcsResult] = useState('');

  const handleExportICS = () => {
    const { text, count, skipped } = buildLedgerICS(db, { upcomingOnly: icsUpcomingOnly });
    if (!count) {
      setIcsResult(icsUpcomingOnly ? '앞으로 있는 일정이 없습니다.' : '날짜가 있는 일정이 없습니다.');
      return;
    }
    downloadBlob(new Blob([text], { type: 'text/calendar;charset=utf-8' }), icsFileName());
    setIcsResult(`일정 ${count}개를 파일에 담았습니다.${skipped ? ` (날짜 미정 ${skipped}개는 뺐습니다)` : ''}`);
  };

  const eventTypes = useMemo(() => getCalendarEventTypes(live.db) || [], [live]);
  const ruleCategories = useMemo(() => getBudgetCategories(live.db), [live]);
  const tripCategory = useMemo(() => getTripDefaultCategory(live.db), [live]);
  const tripSplitOn = useMemo(() => isTripSplitEnabled(live.db), [live]);
  const showCalBtnPc = useMemo(() => getSetting(live.db, 'show_calendar_btn_pc', '1') !== '0', [live]);
  const showCalBtnMobile = useMemo(() => getSetting(live.db, 'show_calendar_btn_mobile', '1') !== '0', [live]);
  const calAmountUnit = useMemo(() => getSetting(live.db, 'calendar_mini_amount_unit', '만'), [live]);
  const calEmptyDateAction = useMemo(() => getSetting(live.db, 'calendar_empty_date_action', 'event'), [live]);

  // 일정 유형 드래그 정렬 (B-026)
  const handleTypeDrop = () => {
    if (typeDragId !== null && typeDragOver !== null) {
      const from = eventTypes.findIndex(t => t.id === typeDragId);
      const target = dropTargetIndex(eventTypes, typeDragId, typeDragOver);
      if (from !== -1 && target !== from) {
        try {
          moveCalendarEventType(db, typeDragId, target);
          onChanged();
          setTypeError('');
        } catch (e) { setTypeError(e.message); }
      }
    }
    setTypeDragId(null);
    setTypeDragOver(null);
  };

  const handleSaveType = (t) => {
    try {
      updateCalendarEventType(db, t.id, { label: editingTypeLabel, color: editingTypeColor });
      onChanged();
      setEditingTypeId(null);
      setTypeError('');
    } catch (err) { setTypeError(err.message); }
  };

  const handleAddType = () => {
    try {
      addCalendarEventType(db, { label: newTypeLabel, color: newTypeColor });
      onChanged();
      setNewTypeLabel('');
      setNewTypeColor('#4ECDC4');
      setTypeError('');
    } catch (err) { setTypeError(err.message); }
  };

  return (
    <div>
      {/* 서브탭 */}
      <div className="settings-subtabs">
        <button
          className={`settings-subtab${subTab === 'types' ? ' active' : ''}`}
          onClick={() => { onSubTabChange('types'); setTypeError(''); }}
        >일정 유형</button>
        <button
          className={`settings-subtab${subTab === 'display' ? ' active' : ''}`}
          onClick={() => onSubTabChange('display')}
        >표시 설정</button>
        <button
          className={`settings-subtab${subTab === 'phone' ? ' active' : ''}`}
          onClick={() => { onSubTabChange('phone'); setIcsResult(''); }}
        >휴대폰 캘린더</button>
      </div>

      {/* 휴대폰 캘린더로 보내기 (I-069) — 이 기기에서 .ics 파일을 만들어 내려받는다 */}
      {subTab === 'phone' && (
        <div className="cal-ics">
          <div className="cal-ics-title">휴대폰 캘린더로 보내기</div>
          <p className="cal-ics-text">
            일정을 파일(.ics)로 내려받아 삼성 캘린더 같은 휴대폰 캘린더에 넣을 수 있습니다.
            넣은 일정은 휴대폰 캘린더의 홈 화면 위젯에도 보입니다. 반복 일정은 반복 그대로 들어갑니다.
          </p>
          <ol className="cal-ics-steps">
            <li>아래 버튼으로 파일을 내려받습니다.</li>
            <li>내려받기 알림이나 &lsquo;내 파일 › 다운로드&rsquo;에서 파일을 누르고 캘린더 앱을 고릅니다.</li>
            <li>넣을 캘린더를 고르고 저장합니다.</li>
          </ol>
          <div className="cal-ics-chips" role="group" aria-label="보낼 일정">
            <button
              type="button"
              className={`cal-ics-chip${icsUpcomingOnly ? ' active' : ''}`}
              aria-pressed={icsUpcomingOnly}
              onClick={() => { setIcsUpcomingOnly(true); setIcsResult(''); }}
            >앞으로 있는 일정</button>
            <button
              type="button"
              className={`cal-ics-chip${!icsUpcomingOnly ? ' active' : ''}`}
              aria-pressed={!icsUpcomingOnly}
              onClick={() => { setIcsUpcomingOnly(false); setIcsResult(''); }}
            >지난 일정도</button>
          </div>
          <button className="btn-primary" style={{ width: '100%' }} onClick={handleExportICS}>📲 일정 파일 내려받기</button>
          {icsResult && <div className="cal-ics-result" role="status">{icsResult}</div>}
          <ul className="cal-ics-notes">
            <li>한 번 옮겨 넣는 것입니다 — 여기서 고친 일정은 휴대폰 캘린더에 따라가지 않습니다. 고친 뒤에는 다시 내려받아 넣으세요(앱에 따라 같은 일정이 하나 더 생길 수 있습니다).</li>
            <li>음력 반복은 휴대폰 캘린더가 알아듣는 방법이 없어, 앞으로 몇 해치를 날짜마다 넣습니다.</li>
            <li>구글 캘린더 앱은 파일을 바로 열지 못합니다 — 컴퓨터에서 구글 캘린더 웹의 설정 › 가져오기로 넣으세요.</li>
            <li>파일은 이 기기에서 만들어지고, 어디로도 보내지 않습니다. 일정 하나만 보내려면 캘린더에서 그 일정을 열어 &lsquo;휴대폰 캘린더에 넣기&rsquo;를 누르세요.</li>
          </ul>
        </div>
      )}

      {/* 일정 유형 서브탭 */}
      {subTab === 'types' && (
        <div>
          {typeError && <div className="error-msg" style={{ marginBottom: '10px' }}>{typeError}</div>}

          {/* 유형 목록 */}
          <div
            style={{ marginBottom: '16px' }}
            onDragOver={e => { e.preventDefault(); if (e.currentTarget === e.target) setTypeDragOver(eventTypes.length); }}
            onDrop={e => { e.preventDefault(); handleTypeDrop(); }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setTypeDragOver(null); }}
          >
            {eventTypes.map((t, idx) => {
              const usageCount = deletingTypeId === t.id ? getCalendarEventTypeUsageCount(db, t.value) : 0;
              return (
                <div key={t.id}>
                  {editingTypeId === t.id ? (
                    /* 편집 행 */
                    <div className="settings-item" style={{ gap: '8px' }}>
                      <div style={{ position: 'relative', flexShrink: 0 }}>
                        <div style={{ width: 28, height: 28, borderRadius: '50%', background: editingTypeColor, cursor: 'pointer', border: '2px solid var(--border)' }} />
                        <input
                          type="color"
                          value={editingTypeColor}
                          onChange={e => setEditingTypeColor(e.target.value)}
                          style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer', width: '100%', height: '100%' }}
                        />
                      </div>
                      <input
                        className="settings-inline-input"
                        style={{ width: 80, flexShrink: 0, fontFamily: 'monospace', fontSize: 'calc(13px * var(--fs))' }}
                        value={editingTypeColor}
                        onChange={e => setEditingTypeColor(e.target.value)}
                        onBlur={e => {
                          const v = e.target.value.trim();
                          const hex = v.startsWith('#') ? v : '#' + v;
                          if (/^#[0-9a-fA-F]{6}$/.test(hex)) setEditingTypeColor(hex);
                        }}
                        maxLength={7}
                        placeholder="#000000"
                      />
                      <input
                        className="settings-inline-input"
                        style={{ flex: 1 }}
                        value={editingTypeLabel}
                        onChange={e => setEditingTypeLabel(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') handleSaveType(t);
                          if (e.key === 'Escape') setEditingTypeId(null);
                        }}
                        autoFocus
                      />
                      <button className="btn-icon btn-icon--success" onClick={() => handleSaveType(t)} title="저장"><IconCheck /></button>
                      <button className="btn-icon" onClick={() => setEditingTypeId(null)} title="취소"><IconClose /></button>
                    </div>
                  ) : deletingTypeId === t.id ? (
                    /* 삭제 확인 행 */
                    <div className="settings-item" style={{ gap: '8px' }}>
                      <span style={{ flex: 1, fontSize: 'calc(13px * var(--fs))' }}>
                        {usageCount > 0
                          ? `${usageCount}개 일정에서 사용 중 — 삭제 불가`
                          : `"${t.label}" 유형을 삭제할까요?`
                        }
                      </span>
                      {usageCount === 0 && (
                        <button className="btn-icon btn-icon--danger" onClick={() => {
                          try { deleteCalendarEventType(db, t.id); onChanged(); setDeletingTypeId(null); setTypeError(''); }
                          catch(err) { setTypeError(err.message); setDeletingTypeId(null); }
                        }} title="삭제 확인"><IconTrash /></button>
                      )}
                      <button className="btn-icon" onClick={() => setDeletingTypeId(null)} title="취소"><IconClose /></button>
                    </div>
                  ) : (
                    /* 기본 행 */
                    <React.Fragment>
                      {typeDragOver === idx && typeDragId !== null && typeDragId !== t.id && (
                        <div className="drop-indicator" />
                      )}
                      <div
                        className={`settings-item${typeDragId === t.id ? ' settings-item-dragging' : ''}`}
                        draggable
                        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; setTypeDragId(t.id); setTypeDragOver(null); }}
                        onDragOver={e => {
                          e.preventDefault();
                          const rect = e.currentTarget.getBoundingClientRect();
                          setTypeDragOver(e.clientY < rect.top + rect.height / 2 ? idx : idx + 1);
                        }}
                        onDragEnd={() => { setTypeDragId(null); setTypeDragOver(null); }}
                      >
                        <span className="drag-handle" style={{ cursor: 'grab', color: 'var(--text-muted)', marginRight: '4px' }}><IconGrip /></span>
                        <span style={{ width: 14, height: 14, borderRadius: '50%', background: t.color, flexShrink: 0, display: 'inline-block' }} />
                        <span style={{ flex: 1, fontSize: 'calc(14px * var(--fs))' }}>{t.label}</span>
                        {t.value !== 'general' && (
                          <button
                            className={`goal-display-toggle${t.is_trip_type ? ' goal-display-toggle--on' : ''}`}
                            style={{ fontSize: 'calc(10px * var(--fs))', padding: '0 6px', height: '24px', minWidth: '44px' }}
                            onClick={() => { setCalendarEventTypeTripFlag(db, t.id, !t.is_trip_type); onChanged(); }}
                            title="국가/통화 입력 활성화"
                          >
                            <span className="goal-display-toggle-knob" />
                          </button>
                        )}
                        <button className="btn-icon" onClick={() => { setEditingTypeId(t.id); setEditingTypeLabel(t.label); setEditingTypeColor(t.color); }} title="수정"><IconEdit /></button>
                        {!t.is_system && (
                          <button className="btn-icon btn-icon--danger" onClick={() => setDeletingTypeId(t.id)} title="삭제"><IconTrash /></button>
                        )}
                      </div>
                    </React.Fragment>
                  )}
                </div>
              );
            })}
            {typeDragOver === eventTypes.length && typeDragId !== null && (
              <div className="drop-indicator" />
            )}
          </div>

          {/* 추가 폼 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '12px', borderTop: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <div style={{ position: 'relative', flexShrink: 0 }}>
                <div style={{ width: 28, height: 28, borderRadius: '50%', background: newTypeColor, cursor: 'pointer', border: '2px solid var(--border)' }} />
                <input type="color" value={newTypeColor} onChange={e => setNewTypeColor(e.target.value)}
                  style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer', width: '100%', height: '100%' }} />
              </div>
              <input
                className="settings-inline-input"
                style={{ width: 80, flexShrink: 0, flexGrow: 0, fontFamily: 'monospace', fontSize: 'calc(13px * var(--fs))' }}
                value={newTypeColor}
                onChange={e => {
                  const v = e.target.value;
                  setNewTypeColor(v);
                }}
                onBlur={e => {
                  const v = e.target.value.trim();
                  const hex = v.startsWith('#') ? v : '#' + v;
                  if (/^#[0-9a-fA-F]{6}$/.test(hex)) setNewTypeColor(hex);
                }}
                maxLength={7}
                placeholder="#000000"
              />
              <input
                className="settings-inline-input"
                style={{ flex: 1, minWidth: 0 }}
                value={newTypeLabel}
                onChange={e => setNewTypeLabel(e.target.value)}
                placeholder="새 유형 이름"
                onKeyDown={e => { if (e.key === 'Enter') handleAddType(); }}
              />
            </div>
            <button className="btn-primary" style={{ width: '100%' }} onClick={handleAddType}>+ 추가</button>
          </div>
          <div style={{ fontSize: 'calc(11px * var(--fs))', color: 'var(--text-muted)', marginTop: '6px' }}>
            슬라이더 ON = 해당 유형 일정 선택 시 국가/통화 입력 활성화
          </div>

          {/* 여행 일정 자동 카테고리 */}
          <div style={{ marginTop: '20px', paddingTop: '12px', borderTop: '1px solid var(--border)' }}>
            <div style={{ fontSize: 'calc(14px * var(--fs))', fontWeight: '600', marginBottom: '8px' }}>여행 일정 자동 카테고리</div>
            <select
              className="settings-inline-input"
              style={{ width: '100%' }}
              value={tripCategory}
              onChange={e => {
                setSetting(db, 'trip_default_category', e.target.value);
                onChanged();
              }}
            >
              <option value="">사용 안 함</option>
              {ruleCategories.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <div style={{ fontSize: 'calc(11px * var(--fs))', color: 'var(--text-muted)', marginTop: '6px' }}>
              거래 추가 시 여행 유형 일정을 선택하면 이 카테고리가 자동 선택됩니다.
            </div>
          </div>

          {/* 여행 정산 — 일행 N빵 (I-030) — 선택 기능 */}
          <div className="cb-settings">
            <OptionalFeatureHead
              featureKey="tripSplit"
              enabled={tripSplitOn}
              onToggle={() => { setTripSplitEnabled(db, !tripSplitOn); onChanged(); }}
            />
          </div>
        </div>
      )}

      {/* 표시 설정 서브탭 */}
      {subTab === 'display' && (
        <div>
          <div style={{ marginBottom: '20px' }}>
            <div style={{ fontSize: 'calc(14px * var(--fs))', fontWeight: '600', marginBottom: '12px' }}>달력 버튼 표시 (거래내역)</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ fontSize: 'calc(13px * var(--fs))' }}>PC</div>
                <button
                  className={`goal-display-toggle${showCalBtnPc ? ' goal-display-toggle--on' : ''}`}
                  onClick={() => { setSetting(db, 'show_calendar_btn_pc', showCalBtnPc ? '0' : '1'); onChanged(); }}
                ><span className="goal-display-toggle-knob" /></button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ fontSize: 'calc(13px * var(--fs))' }}>모바일</div>
                <button
                  className={`goal-display-toggle${showCalBtnMobile ? ' goal-display-toggle--on' : ''}`}
                  onClick={() => { setSetting(db, 'show_calendar_btn_mobile', showCalBtnMobile ? '0' : '1'); onChanged(); }}
                ><span className="goal-display-toggle-knob" /></button>
              </div>
            </div>
          </div>

          <div style={{ padding: '16px 0', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ fontSize: 'calc(14px * var(--fs))', fontWeight: '600' }}>달력 금액 단위</div>
            <select
              className="rule-form-select"
              style={{ flex: 'none', width: 'auto', minWidth: '100px' }}
              value={calAmountUnit}
              onChange={e => { setSetting(db, 'calendar_mini_amount_unit', e.target.value); onChanged(); }}
            >
              <option value="만">만원</option>
              <option value="k">k (천)</option>
              <option value="hidden">숨김</option>
            </select>
          </div>

          <div style={{ padding: '16px 0', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ fontSize: 'calc(14px * var(--fs))', fontWeight: '600' }}>빈 날짜 클릭 시</div>
            <select
              className="rule-form-select"
              style={{ flex: 'none', width: 'auto', minWidth: '120px' }}
              value={calEmptyDateAction}
              onChange={e => { setSetting(db, 'calendar_empty_date_action', e.target.value); onChanged(); }}
            >
              <option value="event">일정 추가</option>
              <option value="transaction">거래내역 추가</option>
            </select>
          </div>
        </div>
      )}
    </div>
  );
}
