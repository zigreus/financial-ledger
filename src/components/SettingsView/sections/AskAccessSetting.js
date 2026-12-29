import React, { useEffect, useState } from 'react';
import { activeAI } from '../../../services/aiClient';
import { onAISettingsPulled } from '../../../services/aiSettingsSync';
import { allowAsk, askAccess, denyAsk } from '../../../services/askAccess';
import AskAccessInfo from '../../AIEntry/AskAccessInfo';
import { FeatureSwitch } from '../optionalFeatures';

const LABEL = '가계부 질문에 답하기';

/**
 * AI가 가계부 기록을 찾아보고 답하게 할지 (I-082) — 이 기기에서만. 처음 물을 때의 '허용하고 답 듣기'와 같은 값이다.
 * AI나 예비 AI를 다른 회사로 바꾸면 허용하지 않은 것이 되므로, 위의 AI 설정이 저장되면(savedKey) 다시 읽는다.
 */
export default function AskAccessSetting({ savedKey }) {
  const [state, setState] = useState(() => ({ ai: activeAI(), access: askAccess() }));
  const refresh = () => setState({ ai: activeAI(), access: askAccess() });
  useEffect(() => { refresh(); }, [savedKey]);
  useEffect(() => onAISettingsPulled(refresh), []);

  const { ai, access } = state;
  const on = access === 'allowed';
  const toggle = () => {
    if (on) denyAsk(); else allowAsk(activeAI());
    refresh();
  };
  return (
    <div className="ask-setting">
      <div className="cb-settings-head">
        <div>
          <div style={{ fontSize: 'calc(14px * var(--fs))', fontWeight: '600' }}>{LABEL}</div>
          <div style={{ fontSize: 'calc(11px * var(--fs))', color: 'var(--text-muted)' }}>
            ✨ AI에 무엇이든 물으면 AI가 기록을 찾아보고 답합니다. 이 기기에만 적용됩니다.
          </div>
        </div>
        {ai && <FeatureSwitch label={LABEL} on={on} onToggle={toggle} />}
      </div>
      {ai ? <AskAccessInfo ai={ai} /> : <div className="cb-settings-note">AI 키를 먼저 저장하면 켤 수 있어요.</div>}
      {ai && access === 'off' && (
        <div className="cb-settings-note">꺼 두면 &quot;얼마 썼어?&quot;·&quot;몇 번 갔어?&quot; 같은 간단한 질문만 이 기기에서 찾아 답해요.</div>
      )}
    </div>
  );
}
