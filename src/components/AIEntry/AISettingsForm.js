import React, { useState, useRef, useEffect, useCallback } from 'react';
import { PROVIDERS, providerName, getAIConfig, updateAIConfig, activeAI, listModels } from '../../services/aiClient';
import { syncAISettings, onAISettingsPulled } from '../../services/aiSettingsSync';
import { KEY_PAGES, cleanKey, detectProvider, startOpenRouterConnect } from '../../services/aiConnect';
import { allowNextUnload } from '../../hooks/useLedgerSync';
import { currentDriveName } from '../../services/storage/driveName';
import './AIEntry.css';

// 이미 열려 있는 다른 기기의 앱은 앱으로 돌아오거나 다시 열 때 드라이브(OneDrive·Google Drive)를 확인한다 (App)
const LATER = '앱으로 돌아오거나 다시 열면';
const saveFail = () => `이 기기에는 저장했지만 ${currentDriveName()}에 올리지 못했습니다 — 앱으로 돌아오거나 다시 열 때 다시 올립니다`;
const deleteFail = () => `이 기기에서는 지웠지만 ${currentDriveName()}에 알리지 못했습니다 — 앱으로 돌아오거나 다시 열 때 다시 시도합니다`;
const NO_KEY_HINT = '다른 기기에 키를 넣어 두었다면, 그 기기에서 가계부 앱을 한 번 연 뒤 이 화면을 다시 열면 자동으로 채워집니다';

const hasAnyKey = c => Object.values(c.keys).some(k => k.trim());
// provider: 이 공급자 칸을 보고 있음(받아 온 값이 화면을 돌리지 않게), picked: 공급자 버튼을 직접 누름, backup: 예비 AI를 고침
const noEdits = () => ({ provider: false, picked: false, backup: false, keys: {}, models: {} });
// 공급자 버튼의 회사 이름 — 'Gemini (Google)'의 'Google'
const companyOf = p => (PROVIDERS[p].label.match(/\((.+)\)/) || [])[1] || '';

/**
 * AI 설정 — 공급자 선택, API 키, 모델.
 * 설정 화면과 AI 입력(처음 사용할 때) 양쪽에서 쓴다.
 * 저장·삭제는 같은 Microsoft 계정의 다른 기기에도 반영된다 (OneDrive의 별도 설정 파일, aiSettingsSync).
 *
 * 사용자가 손댄 칸만 기억한다(edited). 다른 기기 설정을 받아 오면 손대지 않은 칸만 새 값으로 바꾸고,
 * 저장할 때도 손댄 칸만 저장한다 — 화면에 남아 있던 옛 값으로 다른 기기의 변경(키 삭제 등)을 되돌리지 않게.
 *
 * 쉽게 연결하기 (I-075): '키 만들기 페이지 열기' → 키 복사 → '붙여넣기'(또는 칸에 붙여넣기)면, 붙여넣은 키 모양으로
 * 어느 회사 키인지 골라 주고 연결을 확인해 되면 바로 저장한다. OpenRouter는 로그인만으로 연결한다(aiConnect).
 */
export default function AISettingsForm({ onSaved, onCancel, compact = false }) {
  const [config, setConfigState] = useState(getAIConfig);
  // 화면 값의 최신본 — 붙여넣은 키를 확인한 뒤 바로 저장할 때, 아직 다시 그리기 전의 값을 읽지 않게
  const configRef = useRef(config);
  const setConfig = useCallback((next) => {
    const value = typeof next === 'function' ? next(configRef.current) : next;
    configRef.current = value;
    setConfigState(value);
  }, []);
  const [models, setModels] = useState([]);
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState(null); // { ok, text }
  const [leaving, setLeaving] = useState(false); // OpenRouter 로그인으로 가는 중 — 두 번 누르지 않게
  // 진행 중인 '연결 확인' — 공급자나 키를 바꾸면 취소해, 이전 공급자의 모델 목록이 새 공급자에 섞이지 않게 한다
  const checkRef = useRef(null);
  const checkProviderRef = useRef('');   // 진행 중인 '연결 확인'이 어느 공급자 것인지
  const inputRef = useRef(null);
  const editedRef = useRef(noEdits());
  const mountedRef = useRef(false);
  const shareSeqRef = useRef(0);       // 마지막으로 시작한 공유 — 앞선 공유의 결과가 상태를 덮지 않게

  const isEdited = () => {
    const e = editedRef.current;
    return e.provider || e.backup || Object.keys(e.keys).length > 0 || Object.keys(e.models).length > 0;
  };

  /** 저장된 최신 값으로 화면을 바꾸되, 사용자가 손댄 칸은 그대로 둔다 */
  const refresh = useCallback(() => {
    const fresh = getAIConfig();
    const e = editedRef.current;
    setConfig(c => {
      const pick = (field, edited) => Object.fromEntries(
        Object.keys(fresh[field]).map(p => [p, edited[p] ? c[field][p] : fresh[field][p]]),
      );
      return {
        ...fresh,
        provider: e.provider ? c.provider : fresh.provider,
        backup: e.backup ? c.backup : fresh.backup,
        keys: pick('keys', e.keys),
        models: pick('models', e.models),
      };
    });
  }, [setConfig]);

  // 열 때 OneDrive의 최신 설정을 확인하고, 열려 있는 동안 다른 동기화(앱 시작·앱으로 돌아옴)가 받아 온 값도 보인다.
  // 앱을 열자마자 AI 입력을 눌러 시작 동기화보다 먼저 이 화면이 열려도 다른 기기에서 넣은 키를 다시 입력하지 않게.
  useEffect(() => {
    mountedRef.current = true;
    const hadKey = hasAnyKey(getAIConfig());
    const unsubscribe = onAISettingsPulled(() => { if (mountedRef.current) refresh(); });
    syncAISettings()
      .catch(() => { /* 오프라인 등 — 직접 입력하면 된다 */ })
      .then(() => {
        if (!mountedRef.current) return;
        refresh();
        if (isEdited()) return;
        const now = getAIConfig();
        if (!hadKey && activeAI(now)) {
          setStatus({
            ok: true,
            text: `다른 기기에서 저장한 AI 설정을 불러왔습니다${compact ? ' — 저장하고 계속을 누르세요' : ''}`,
          });
        } else if (!hasAnyKey(now)) {
          setStatus({ ok: true, text: NO_KEY_HINT });
        }
      });
    return () => { mountedRef.current = false; unsubscribe(); };
  }, [compact, refresh]);

  const cancelCheck = () => {
    if (checkRef.current) checkRef.current.abort();
    checkRef.current = null;
    setChecking(false);
  };
  useEffect(() => () => { if (checkRef.current) checkRef.current.abort(); }, []);

  const provider = config.provider;
  // 공급자가 바뀌면(직접 고르거나 받아 온 값으로) 이전 공급자의 모델 목록을 비운다
  // (받아 온 값으로 바뀐 경우에도 진행 중인 '연결 확인'을 취소해, 이전 공급자의 모델 목록이 섞이지 않게 한다)
  useEffect(() => {
    // 붙여넣은 키로 공급자를 바꾸며 시작한 그 공급자의 '연결 확인'은 그대로 둔다
    if (checkRef.current && checkProviderRef.current !== provider) {
      checkRef.current.abort();
      checkRef.current = null;
      setChecking(false);
    }
    setModels([]);
  }, [provider]);
  const info = PROVIDERS[provider];
  const apiKey = config.keys[provider] || '';
  const model = config.models[provider] || info.defaultModel;

  const update = (patch) => {
    const e = editedRef.current;
    // (setConfig가 configRef를 바로 바꾼다 — 이어서 부르는 저장이 이 값을 읽는다)
    // 키·모델을 고치는 중이면 그 공급자를 고른 것으로 본다 — 받아 온 값이 다른 공급자로 화면을 돌리지 않게
    if (patch.provider || patch.keys || patch.models) e.provider = true;
    if (patch.provider) e.picked = true;
    if (typeof patch.backup === 'string') e.backup = true;
    Object.keys(patch.keys || {}).forEach(p => { e.keys[p] = true; });
    Object.keys(patch.models || {}).forEach(p => { e.models[p] = true; });
    setConfig(c => ({
      ...c,
      provider: patch.provider ?? c.provider,
      backup: typeof patch.backup === 'string' ? patch.backup : c.backup,
      keys: { ...c.keys, ...(patch.keys || {}) },
      models: { ...c.models, ...(patch.models || {}) },
    }));
  };

  const switchProvider = (p) => {
    if (p === provider) return;
    cancelCheck();
    // 예비 AI로 정해 둔 공급자를 고른 AI로 바꾸면 예비 AI는 비운다 (같은 AI로 한 번 더 할 뜻은 없다)
    update(config.backup === p ? { provider: p, backup: '' } : { provider: p });
    setStatus(null);
  };

  /**
   * 키로 모델 목록을 받아 연결을 확인한다. checkedProvider·key: 붙여넣자마자 확인할 때는 아직 화면에 그려지지 않은 값을 넘긴다.
   * autoSave: 붙여넣은 키 — 연결되면 바로 저장한다(되지 않으면 저장하지 않고 이유를 보인다). lead: 상태 문구 앞에 붙일 말
   */
  const checkConnection = async (checkedProvider = provider, key = apiKey, { autoSave = false, lead = '' } = {}) => {
    cancelCheck();
    const controller = new AbortController();
    checkRef.current = controller;
    checkProviderRef.current = checkedProvider;
    setChecking(true);
    setStatus(lead ? { ok: true, text: `${lead} — 연결을 확인하는 중…` } : null);
    try {
      const list = await listModels(checkedProvider, key.trim(), { signal: controller.signal });
      if (controller.signal.aborted) return;
      setModels(list);
      if (list.length && !list.includes(configRef.current.models[checkedProvider] || PROVIDERS[checkedProvider].defaultModel)) {
        update({ models: { [checkedProvider]: list[0] } });
      }
      if (autoSave) {
        checkRef.current = null;
        setChecking(false);
        save(`${lead ? `${lead} · ` : ''}연결됨`);
        return;
      }
      setStatus({ ok: true, text: `연결됨 · 사용 가능한 모델 ${list.length}개` });
    } catch (e) {
      if (controller.signal.aborted || e.name === 'AbortError') return;
      setStatus({ ok: false, text: `${lead ? `${lead} — ` : ''}${e.message}` });
    } finally {
      if (checkRef.current === controller) {
        checkRef.current = null;
        setChecking(false);
      }
    }
  };

  /** 이 기기에 저장한 뒤 OneDrive와 맞춘다. 실패해도 이 기기는 바로 쓸 수 있고, 올릴 것은 남아 다음에 다시 올린다 */
  const share = (doneText, failText) => {
    const seq = ++shareSeqRef.current;
    syncAISettings()
      .then(result => {
        if (!mountedRef.current) return;
        refresh();
        if (seq !== shareSeqRef.current) return;   // 그 사이 또 저장했으면 마지막 저장의 결과만 보인다
        const left = Object.keys(getAIConfig().pending).length > 0;
        setStatus(result === 'offline' || result === 'cancelled' || left
          ? { ok: false, text: failText }
          : { ok: true, text: doneText });
      })
      .catch(() => { if (mountedRef.current && seq === shareSeqRef.current) setStatus({ ok: false, text: failText }); });
  };

  /** lead: 상태 문구 앞에 붙일 말 (붙여넣은 키를 확인하고 바로 저장할 때 '연결됨') */
  const save = (lead = '') => {
    cancelCheck();
    // 손댄 칸만 저장한다 — 고른 공급자, 그리고 키·모델을 고친 공급자마다 (다른 공급자 칸에 넣던 키도 버리지 않는다)
    const cfg = configRef.current;
    const e = editedRef.current;
    const patch = { keys: {}, models: {} };
    if (e.provider) patch.provider = cfg.provider;
    if (e.backup) patch.backup = cfg.backup || '';
    // 빈 칸은 저장하지 않는다 — 키 삭제는 확인을 받는 '키 삭제'로만 (보이는 칸은 비어 있으면 저장 버튼이 꺼진다)
    Object.keys(e.keys).forEach(p => { if ((cfg.keys[p] || '').trim()) patch.keys[p] = cfg.keys[p]; });
    Object.keys(e.models).forEach(p => { patch.models[p] = cfg.models[p] || ''; });
    const stored = updateAIConfig(patch, { pickProvider: e.picked });
    editedRef.current = noEdits();
    refresh();
    const head = typeof lead === 'string' && lead ? `${lead} · 저장했습니다` : '저장했습니다';
    setStatus({ ok: true, text: head });
    if (Object.keys(stored.pending).length) {
      // 고른 공급자도 함께 맞추는 설정이라, 공급자를 바꿨으면 모든 기기가 그 공급자를 쓴다고 알린다
      const shared = stored.pending.provider
        ? `같은 계정으로 로그인한 모든 기기가 이제 ${providerName(stored.provider)}을(를) 씁니다`
        : '같은 계정으로 로그인한 휴대폰·PC에서도 쓸 수 있습니다';
      share(`${head} — ${shared} (이미 열려 있는 앱은 ${LATER} 반영)`, saveFail());
    }
    if (onSaved) onSaved(stored);
  };

  /**
   * 붙여넣은 글을 키로 받는다 — 키만 꺼내고, 모양으로 다른 회사 키면 그 회사로 바꾸고, 연결을 확인해 되면 바로 저장한다.
   * 모양을 알 수 없는 짧은 글이면 칸에 넣기만 한다(직접 확인·저장)
   */
  const acceptKey = (raw) => {
    const key = cleanKey(raw);
    if (!key) return;
    const cur = configRef.current;
    const detected = detectProvider(key);
    const p = detected || cur.provider;
    const switching = !!detected && detected !== cur.provider;
    cancelCheck();
    update(switching
      ? { provider: p, keys: { [p]: key }, ...(cur.backup === p ? { backup: '' } : {}) }
      : { keys: { [p]: key } });
    if (!detected && key.length < 20) {
      setStatus({ ok: false, text: '키가 짧습니다 — 키 전체를 복사했는지 확인해 주세요' });
      return;
    }
    const lead = switching ? `${providerName(p)} 키로 보여 ${providerName(p)}(으)로 바꿨습니다` : '';
    checkConnection(p, key, { autoSave: true, lead });
  };

  const canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;
  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!mountedRef.current) return;   // 붙여넣기 허락을 묻는 사이 창을 닫았다
      if (!cleanKey(text)) {
        setStatus({ ok: false, text: '복사해 둔 글이 없습니다 — 키 만들기 페이지에서 키를 복사한 뒤 다시 눌러 주세요' });
        return;
      }
      acceptKey(text);
    } catch (e) {
      if (!mountedRef.current) return;
      // 붙여넣기 권한을 거절했거나 막힌 브라우저 — 칸에 직접 붙여넣게 한다(붙여넣으면 똑같이 확인·저장)
      inputRef.current?.focus();
      setStatus({ ok: false, text: '이 브라우저가 붙여넣기 버튼을 막았습니다 — 키 칸을 길게 눌러 붙여넣어 주세요' });
    }
  };

  const connectOpenRouter = () => {
    if (leaving) return;
    setLeaving(true);
    setStatus({ ok: true, text: 'OpenRouter로 가는 중… 로그인하고 허용을 누르면 이 앱으로 돌아와 연결됩니다' });
    // 저장하지 못한 가계부 변경은 이 기기에 남아 돌아오면 저장된다 — 떠날 때 '이 사이트를 나갈까요?'를 묻지 않게
    allowNextUnload();
    startOpenRouterConnect().catch((e) => {
      if (!mountedRef.current) return;
      setLeaving(false);
      setStatus({ ok: false, text: e.message });
    });
  };

  /** 칸에 바뀐 글 — 키보드의 클립보드 칩처럼 paste 이벤트 없이 붙여넣은 키도 붙여넣기처럼 받는다 */
  const onKeyChange = (e) => {
    const value = e.target.value;
    const inserted = value.length - apiKey.length;
    const pasted = e.nativeEvent?.inputType === 'insertFromPaste' || inserted >= 20;
    if (pasted && detectProvider(value)) { acceptKey(value); return; }
    cancelCheck();
    update({ keys: { [provider]: value } });
    setStatus(null);
  };

  const removeKey = () => {
    const name = providerName(provider);
    if (!window.confirm(
      `${name} API 키를 이 기기와 ${currentDriveName()}에서 지웁니다.\n`
      + '같은 계정으로 로그인한 다른 기기(가족 휴대폰 포함)에서도 앱으로 돌아오거나 다시 열면 지워집니다.\n지울까요?',
    )) return;
    cancelCheck();
    updateAIConfig({ keys: { [provider]: '' } });
    editedRef.current = noEdits();
    refresh();
    setModels([]);
    setStatus({ ok: true, text: `${name} 키를 이 기기에서 지웠습니다` });
    share(`${name} 키를 이 기기와 ${currentDriveName()}에서 지웠습니다 — 다른 기기는 ${LATER} 지워집니다`, deleteFail());
  };

  const modelOptions = models.length ? models : [model];
  const stored = getAIConfig();
  const storedKey = stored.keys[provider]; // 삭제는 저장된 키가 있을 때만
  const firstTime = !hasAnyKey(stored) && !hasAnyKey(config);
  // 예비 AI 후보 — 고른 AI 말고 키를 저장해 둔 공급자 (키가 없는 공급자는 먼저 그 AI를 골라 키를 저장해야 고를 수 있다)
  const backupChoices = Object.keys(PROVIDERS).filter(p => p !== provider);
  const backupValue = config.backup && config.backup !== provider ? config.backup : '';

  return (
    <div className={`ai-settings${compact ? ' ai-settings--compact' : ''}`}>
      {firstTime && (
        <div className="ai-first-hint">
          처음이면 <b>Gemini</b>를 추천합니다 — Google 계정만 있으면 무료로 쓸 수 있어요. 아래 순서대로 하면 1분이면 됩니다.
        </div>
      )}
      <div className="ai-field">
        <label>사용할 AI</label>
        <div className="ai-provider-row">
          {Object.keys(PROVIDERS).map(key => (
            <button
              key={key}
              type="button"
              className={`ai-provider${provider === key ? ' active' : ''}`}
              aria-pressed={provider === key}
              onClick={() => switchProvider(key)}
            >
              <span className="ai-provider-name">{providerName(key)}</span>
              {companyOf(key) && <span className="ai-provider-by">{companyOf(key)}</span>}
            </button>
          ))}
        </div>
      </div>

      <div className="ai-field">
        <label>API 키</label>
        {provider === 'openrouter' && !compact && (
          <>
            <button type="button" className="ai-btn-primary ai-connect-btn" disabled={leaving} onClick={connectOpenRouter}>
              OpenRouter로 로그인해 연결 (키 복사 없이)
            </button>
            <span className="ai-help">OpenRouter 사이트에 다녀옵니다. 또는 아래처럼 키를 만들어 붙여넣어도 됩니다</span>
          </>
        )}
        {provider === 'openrouter' && compact && (
          <span className="ai-help">키 복사 없이 로그인으로 연결하려면 설정 › AI에서 하세요 (지금 하던 입력은 그대로 두려고 여기서는 다녀오지 않습니다)</span>
        )}
        <ol className="ai-key-steps">
          <li>
            <a className="ai-key-link" href={KEY_PAGES[provider]} target="_blank" rel="noopener noreferrer">
              {providerName(provider)} 키 만들기 페이지 열기 ↗
            </a>
          </li>
          <li>{info.keyHelp}</li>
          <li>
            {canPaste
              ? <>이 앱으로 돌아와 <b>붙여넣기</b>를 누르면 연결을 확인하고 저장까지 합니다</>
              : '이 앱으로 돌아와 아래 칸에 붙여넣으면 연결을 확인하고 저장까지 합니다'}
          </li>
        </ol>
        <div className="ai-key-row">
          <input
            ref={inputRef}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            onChange={onKeyChange}
            onPaste={(e) => {
              const text = e.clipboardData?.getData('text') || '';
              if (!cleanKey(text)) return;
              e.preventDefault();
              acceptKey(text);
            }}
            placeholder={info.keyPlaceholder}
          />
          {canPaste && (
            <button type="button" className="ai-btn-secondary" disabled={checking} onClick={pasteFromClipboard}>붙여넣기</button>
          )}
        </div>
        {info.note && <span className="ai-help ai-help-note">{info.note}</span>}
      </div>

      <div className="ai-field">
        <label>모델</label>
        <div className="ai-model-row">
          <select value={model} onChange={e => update({ models: { [provider]: e.target.value } })}>
            {modelOptions.map(m => (
              <option key={m} value={m}>{m}{m === info.defaultModel ? ' (추천)' : ''}</option>
            ))}
          </select>
          <button type="button" className="ai-btn-secondary" disabled={!apiKey.trim() || checking} onClick={() => checkConnection()}>
            {checking ? '확인 중…' : '연결 확인'}
          </button>
        </div>
        {status && <span className={`ai-status${status.ok ? ' ok' : ' err'}`}>{status.text}</span>}
      </div>

      {!compact && (
        <div className="ai-field">
          <label htmlFor="ai-backup">예비 AI (선택)</label>
          <select
            id="ai-backup"
            value={backupValue}
            onChange={e => { update({ backup: e.target.value }); setStatus(null); }}
          >
            <option value="">쓰지 않음</option>
            {backupChoices.map(p => (
              <option key={p} value={p} disabled={!stored.keys[p] && backupValue !== p}>
                {providerName(p)}{stored.keys[p] ? '' : ' (키를 먼저 저장하세요)'}
              </option>
            ))}
          </select>
          <span className="ai-help">
            고른 AI가 붐비거나 한도·오류로 안 될 때, 또는 사진·PDF를 읽지 못할 때 이 AI로 한 번 더 시도합니다(사용량만큼 과금될 수 있음).
            예비 AI의 키는 위에서 그 AI를 골라 먼저 저장하세요.
          </span>
        </div>
      )}

      <div className="ai-privacy">
        영수증 사진과 함께 <b>결제수단·카테고리 목록</b>과 <b>최근 세부내역 입력 습관</b>(가게 이름·분류·횟수)이
        선택한 AI(예비 AI를 정했으면 고른 AI가 안 될 때 그 AI에도)로 전송됩니다. API 키는 가계부 파일과 따로, 로그인한 계정의 {currentDriveName()} 설정 파일에 저장되어
        <b> 같은 계정으로 로그인한 휴대폰·PC에서는 다시 입력하지 않아도 됩니다.</b>
        {' '}가계부에 대해 물을 때는 처음에 허락을 받은 뒤에만 질문에 필요한 기록을 보냅니다.
      </div>

      <div className="ai-actions">
        {storedKey && !compact && (
          <button type="button" className="ai-btn-danger" onClick={removeKey}>키 삭제 (모든 기기)</button>
        )}
        {onCancel && <button type="button" className="ai-btn-secondary" onClick={onCancel}>취소</button>}
        <button type="button" className="ai-btn-primary" disabled={!apiKey.trim()} onClick={() => save()}>
          {compact ? '저장하고 계속' : '저장'}
        </button>
      </div>
    </div>
  );
}
