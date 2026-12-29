import React from 'react';
import { providerName } from '../../services/aiClient';
import { askProviders } from '../../services/askAccess';

/** 기록을 받을 AI의 이름 — 고른 AI와 예비 AI ("Gemini", "Gemini·Claude") */
export const askProviderNames = ai => askProviders(ai).map(providerName).join('·');

/** 무엇을 어디로 보내는지 — 허용을 받는 화면(AskPanel)과 설정의 스위치가 같은 말을 쓴다 (I-082) */
export default function AskAccessInfo({ ai }) {
  return (
    <ul className="ask-info">
      <li>
        질문에 답하는 데 필요한 기록만 AI가 찾아봐요 — 지출(날짜·가게·금액·결제수단·누가), 목표·예산, 정기지출,
        계좌(이름·은행·잔액·위험 기준)와 입출금·고정 입출금, 일정(숨긴 일정과 메모도), 여행 지갑·환전 기록,
        여행 일행의 이름과 정산, 할인 규칙, 즐겨찾기, 연말정산 합계예요.
        질문과 함께 분류·결제수단·구성원 이름도 보내요.
      </li>
      <li>찾아본 기록은 {ai ? <b>{askProviderNames(ai)}</b> : '고른 AI'}{ai?.backup ? '(예비 AI 포함)' : ''}에 보내요. 이 앱의 운영자에게는 가지 않아요.</li>
      <li>계좌번호와 계좌 메모는 보내지 않아요. AI는 찾아보기만 하고 가계부를 바꾸지 못해요.</li>
    </ul>
  );
}
