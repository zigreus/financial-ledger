import React, { useEffect, useRef, useState } from 'react';
import { activeAI, fallbackNote, providerName } from '../../services/aiClient';
import { askLedger } from '../../services/askAI';
import { allowAsk, askAccess } from '../../services/askAccess';
import AskAccessInfo from './AskAccessInfo';
import './AIEntry.css';

// 설정 화면에서 고칠 수 있는 오류 (키·모델·한도·크레딧)
const SETTINGS_KINDS = new Set(['auth', 'model', 'quota', 'billing', 'unsupported']);
const BASIS_ROWS = 8;

/** 찾아본 값 — 네 자리 넘는 수는 쉼표를 넣는다(연도는 그대로) */
const cellText = v => (/^-?\d{4,}$/.test(v) && !/^(19|20)\d{2}$/.test(v) ? Number(v).toLocaleString('ko-KR') : v);

/** 답의 근거 — 접어 두고, 누르면 AI가 찾아본 것을 보인다 */
function Basis({ basis }) {
  if (!basis.length) return null;
  return (
    <details className="ask-basis">
      <summary>찾아본 기록 {basis.length}가지</summary>
      {basis.map((b, i) => (
        <div key={i} className="ask-basis-item">
          <div className="ask-basis-title">{b.purpose}{b.rowCount > 1 ? ` — ${b.rowCount}줄${b.more ? ' 넘게' : ''}` : ''}</div>
          {b.rows.length === 0 && <div className="ask-basis-row">없음</div>}
          {b.rows.slice(0, BASIS_ROWS).map((row, k) => (
            <div key={k} className="ask-basis-row">
              {row.map((v, c) => (v === '' ? '' : `${b.columns[c]} ${cellText(v)}`)).filter(Boolean).join(' · ')}
            </div>
          ))}
          {b.rows.length > BASIS_ROWS && <div className="ask-basis-row">…</div>}
        </div>
      ))}
    </details>
  );
}

/**
 * 가계부에 물어보기 (I-082) — AI가 기록을 찾아보고 답하고, 이어서 더 물을 수 있다.
 *  - 처음(또는 AI 회사를 바꾼 뒤)에는 무엇을 보내는지 알리고 허용을 받는다. 허용하지 않으면 onDecline(글) — 예전처럼 이 기기에서만 찾는다
 *  - 바꾸거나 넣어 달라는 부탁이면 onHandOver(글, { keep, rewritten }) — AI 명령으로 넘긴다. 이 화면은 가계부를 바꾸지 않는다.
 *    keep: 나눈 말이 있어 돌아올 자리로 살려 둘지, rewritten: "그거 지워 줘"를 AI가 풀어 쓴 글인지(사용자가 한 말 그대로가 아니라 꼭 확인받는다)
 *  - AI 설정·AI 명령에 다녀오는 동안 AIEntry가 숨겨 둔 채 살려 두어, 나눈 말을 잃지 않는다
 *  - 이어 물은 말이 막히면(허용 전·실패·취소) 앞의 답은 그대로 두고, 그 말을 이어 묻는 칸에 되돌려 고쳐 물을 수 있게 한다
 */
export default function AskPanel({ db, text, onHandOver, onDecline, onBack, onClose, onSetup }) {
  const [turns, setTurns] = useState([]);         // 나눈 말 [{ question, answer, note, basis, sqls, modelNote }]
  const [current, setCurrent] = useState(text);   // 지금 답하는(또는 허용·다시 묻기를 기다리는) 질문
  const [phase, setPhase] = useState('start');    // start | consent | asking | answered | error
  const [progress, setProgress] = useState('');
  const [error, setError] = useState(null);       // { message, settings }
  const [followUp, setFollowUp] = useState('');
  const dbRef = useRef(db);
  dbRef.current = db;
  const abortRef = useRef(null);
  const lastRef = useRef(null);

  const ask = async (question) => {
    setCurrent(question);
    setError(null);
    setFollowUp('');
    const fail = (message, settings) => {
      setError({ message, settings });
      setPhase('error');
      if (turns.length) setFollowUp(question);
    };
    const ai = activeAI();
    if (!ai) { fail('AI 설정이 필요해요', true); return; }
    if (askAccess(ai) !== 'allowed') { setPhase('consent'); return; }
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setProgress('');
    setPhase('asking');
    let modelNote = '';
    try {
      const result = await askLedger({
        db: dbRef.current, ai, question, history: turns, signal: controller.signal,
        onProgress: (msg, info) => {
          if (controller.signal.aborted) return;
          if (info?.modelUsed) { if (info.note) modelNote = fallbackNote(info, '답했습니다'); return; }
          setProgress(msg);
        },
      });
      if (controller.signal.aborted) return;
      if (result.handOver) {
        if (turns.length) { setFollowUp(question); setPhase('answered'); }   // 명령을 그만두고 돌아오면 이어서 묻게
        onHandOver(result.request || question, { keep: turns.length > 0, rewritten: !!result.request });
        return;
      }
      setTurns(list => [...list, { question, ...result, modelNote }]);
      setPhase('answered');
    } catch (e) {
      if (controller.signal.aborted || e.name === 'AbortError') return;
      fail(e.message || '답하지 못했어요', SETTINGS_KINDS.has(e.kind));
    }
  };

  useEffect(() => {
    ask(text);
    return () => { if (abortRef.current) abortRef.current.abort(); };
  // 질문 하나마다 새로 연다(AIEntry가 key를 바꾼다)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 이어 물은 답이 아래에 붙으면 그 질문이 보이게 (처음 답은 그대로)
  useEffect(() => {
    if (turns.length > 1 && lastRef.current?.scrollIntoView) lastRef.current.scrollIntoView({ block: 'nearest' });
  }, [turns.length]);

  /** 이 질문을 그만둔다 — 나눈 말이 있으면 이어 묻는 칸으로, 없으면 쓰던 글로 돌아간다 */
  const cancel = () => {
    if (abortRef.current) abortRef.current.abort();
    if (!turns.length) { onBack(); return; }
    setFollowUp(current);
    setPhase('answered');
  };

  const submitFollowUp = () => {
    const question = followUp.trim();
    if (question) ask(question);
  };

  const waiting = phase === 'start' || phase === 'asking';
  const ai = activeAI();
  const provider = ai?.provider;
  // 이어 묻는 칸 — 답한 뒤와, 이어 물은 말이 실패했을 때(그 말을 채워 둔다)
  const canFollowUp = phase === 'answered' || (phase === 'error' && turns.length > 0);
  return (
    <div className="rs-box">
      <div className="rs-setup-title">가계부에 물어보기</div>
      {turns.map((t, i) => (
        <div key={i} className="ask-turn" ref={i === turns.length - 1 ? lastRef : null}>
          <div className="cmd-said">“{t.question}”</div>
          <div className="ask-answer">{t.answer}</div>
          {t.note && <div className="quick-reason">{t.note}</div>}
          {t.modelNote && <div className="quick-reason">{t.modelNote}</div>}
          <Basis basis={t.basis} />
        </div>
      ))}
      {waiting && (
        <div className="ask-turn">
          <div className="cmd-said">“{current}”</div>
          <div className="rs-analyzing">
            <div className="rs-analyzing-text">
              <span className="rs-spinner" />
              <span className="rs-analyzing-label">
                <span>답을 찾는 중…{provider && <small> ({providerName(provider)})</small>}</span>
                {progress && <span className="rs-progress">{progress}</span>}
              </span>
            </div>
            <button type="button" className="rs-btn-link" onClick={cancel}>취소</button>
          </div>
        </div>
      )}
      {phase === 'error' && (
        <div className="ask-turn">
          <div className="cmd-said">“{current}”</div>
          <div className="rs-error-text">{error?.message}</div>
        </div>
      )}
      {phase === 'consent' && (
        <div className="ask-turn">
          <div className="ask-consent-title">AI가 가계부 기록을 찾아보고 답하게 할까요?</div>
          <div className="cmd-said">“{current}”</div>
          <AskAccessInfo ai={ai} />
          <div className="quick-reason">한 번 허용하면 다음부터는 바로 답해요. 설정 › AI에서 언제든 끌 수 있어요.</div>
        </div>
      )}
      {canFollowUp && (
        <div className="ask-followup">
          <textarea
            className="tp-textarea"
            rows={2}
            value={followUp}
            onChange={e => setFollowUp(e.target.value)}
            placeholder="이어서 물어보기 — 예) 지난달이랑 비교하면?"
            aria-label="이어서 물어보기"
          />
        </div>
      )}
      {phase === 'consent' && (
        <div className="rs-actions">
          <button type="button" className="rs-btn-secondary" onClick={cancel}>고쳐 쓰기</button>
          <button type="button" className="rs-btn-secondary" onClick={() => onDecline(current)}>허용하지 않기</button>
          <button type="button" className="rs-btn-primary" onClick={() => { allowAsk(ai); ask(current); }}>허용하고 답 듣기</button>
        </div>
      )}
      {!waiting && phase !== 'consent' && (
        <div className="rs-actions">
          <button type="button" className="rs-btn-secondary" onClick={onClose}>닫기</button>
          {phase === 'error' && error?.settings && <button type="button" className="rs-btn-secondary" onClick={onSetup}>AI 설정</button>}
          {phase === 'error' && !canFollowUp && <button type="button" className="rs-btn-secondary" onClick={onBack}>고쳐 쓰기</button>}
          {phase === 'error' && !canFollowUp && <button type="button" className="rs-btn-primary" onClick={() => ask(current)}>다시 묻기</button>}
          {canFollowUp && (
            <button type="button" className="rs-btn-primary" disabled={!followUp.trim()} onClick={submitFollowUp}>
              {phase === 'error' && followUp.trim() === current ? '다시 묻기' : '묻기'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
