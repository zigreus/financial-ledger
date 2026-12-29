---
name: ai-command
description: 오냥(가계부 앱)에 새 기능을 만들거나, 기능에 새로 만들고·고치고·지울 수 있는 값·목록·데이터·설정을 더할 때 그 일을 AI 명령(✨ AI 창에 말로 하기)으로도 할 수 있게 하는 절차. 새 기능·선택 기능·새 DB 테이블·새 설정을 다루는 작업이면 구현을 시작할 때 함께 쓴다. AI 명령 할 일(aiCommand*.js)을 더하거나 고칠 때도 쓴다.
---

# 새 기능을 AI 명령으로도 쓰게 만들기

사용자 결정(2026-12-01): **새 기능은 AI 명령으로도 쓸 수 있어야 한다.** 화면을 다 만든 뒤 덧붙이지 말고, 기능을 설계할 때부터 "말로 하면 무엇을 할 수 있나"를 함께 정한다.
AI 명령의 구조는 I-051(처음), I-068(할 일 모듈), I-070(반복 일정 — 이 절차를 처음 따른 예)에 있다.

## 0. 체크리스트

- [ ] 말로 할 일과 예문을 정했다 (§1)
- [ ] DB 함수가 화면과 AI 명령이 함께 쓸 수 있는 모양이다 — 검증은 DB 함수에, 지우기는 되살릴 수 있게 (§2)
- [ ] 할 일 모듈에 `{ auto, help, plan, run, undo }` 항목을 더했다 (§3, §4)
- [ ] AI에게 보내는 목록 줄을 더했고, 보내는 범위가 늘었으면 `public/privacy.html`을 고쳤다 (§5)
- [ ] `COMMAND_RE`·[규칙] 줄·`unsupported` 안내를 손봤다 (§6)
- [ ] 물어볼 만한 새 표·칸이면 `askData`의 `TABLES`에도 더했다 (§5)
- [ ] 테스트: 명령으로 읽히는지, 지시문, 계획→실행→되돌리기, 막는 경우 (§7)
- [ ] AGENTS.md의 aiCommand 줄, BUGS.md 항목(해결·파일에 AI 명령도) (§8)

## 1. 말로 할 일 정하기

- 기능마다 만들기·고치기·지우기·켜고 끄기·찾아보기 중 무엇을 말로 하게 할지 고르고, 사용자가 실제로 할 말 3~5개를 적는다.
  예(반복 일정): "매주 화요일 수영 넣어 줘", "다음 주 수영은 쉬어", "수영은 이번 달까지만", "수영 목요일로 바꿔 줘".
- **선택 기능**은 `services/optionalFeatures.js`의 `OPTIONAL_FEATURES`에 한 줄 더하면 켜고 끄기(`feature` 할 일)는 저절로 된다.
  꺼진 기능의 값을 말로 바꾸면 기능을 함께 켜고, 되돌리면 함께 끈다(예: `aiCommandLists`의 연말정산 분류, `aiCommandSettings`의 구독 표시).
- 말로 하면 위험하거나 뜻이 없는 것(파일 가져오기·내보내기, 백업, 공유 초대, AI 키, 로그아웃, 순서 바꾸기 등)은 만들지 않고 §6의 `unsupported` 안내에 적는다.

## 2. DB 함수를 함께 쓸 수 있게

- 쓰기는 `src/services/db/*`의 함수로만(AGENTS.md §2). **검증은 DB 함수 안에** 두어 화면과 AI 명령이 같은 규칙으로 막히게 한다(예: `addCalendarEvent`가 반복 규칙을 검사하고 시작일을 맞춘다).
- 값을 다듬어 저장하는 함수(예: 일정 시작일을 첫 반복 날로)는 AI 명령의 `run`이 **저장된 모습을 다시 읽어** 되돌리기 기록에 남긴다 — 그래야 `undo`의 "그대로인지" 비교가 맞는다.
- 지우는 기능은 되살릴 수 있게 만든다: `deleteXxxForUndo`(지운 행과 함께 사라지는 연결 기록까지 돌려줌) + `restoreXxx`, 목록은 `db/listUndo.js`. 되살릴 수 없으면 AI 명령으로 지우게 하지 않는다(막고 화면으로 안내).

## 3. 어디에 두나

| 영역 | 파일 | 지시문 목록 줄 |
|---|---|---|
| 목록 이름·숨기기·지우기, 연말정산 분류, 즐겨찾기, 할인 규칙 | `src/services/aiCommandLists.js` | `listPromptLines` |
| 일정·반복·나라와 환율 | `src/services/aiCommandCalendar.js` | `calendarPromptLines` |
| 계좌·고정 입출금·입출금 기록 | `src/services/aiCommandAccounts.js` | `accountPromptLines` |
| 가계부 설정·구독 표시 | `src/services/aiCommandSettings.js` | `settingsPromptLines` |
| 여행 현금 환전·출금 기록, 교통카드 충전 | `src/services/aiCommandTripCash.js` | `tripCashPromptLines` |
| 거래·정기지출·목표·예산·선택 기능·화면·목록 더하기 | `src/services/aiCommand.js` 본체(옛 방식 — 새 할 일은 모듈에) | `buildCommandPrompt` |

맞는 곳이 없으면 `aiCommand<영역>.js`를 새로 만들고 `aiCommand.js`의 `MORE_ACTIONS`에 펼쳐 넣고 `buildCommandPrompt`에 `...xxxPromptLines(db)`를 더한다.
공통 도우미(`s`·`n`·`fail`·`won`·`onOff`·`eventWhen`·`dayText`·`sameFields`·`resolveCategoryPath`)는 `aiCommandShared.js`.

## 4. 할 일 한 항목 — `{ auto, help, plan, run, undo }`

모양의 기준은 `aiCommandShared.js` 머리말이다. 키(`event_skip`처럼 소문자_밑줄)를 모듈의 `XXX_ACTIONS`에 더하면 `ACTION_TYPES`·지시문·`AUTO_KINDS`·`planAction`·`runPlan`·`undoPlan`에 저절로 들어간다.

- **help**: `'- key: 무엇을 (어느 칸에 무엇을 — target.xxx, changes.xxx, setting.xxx)'` — AI가 칸을 채우는 유일한 안내다. 예문을 괄호에 넣으면 잘 고른다.
- **AI가 채울 칸**: 기존 칸(`target`·`changes`·`setting`)을 먼저 쓴다. 새 칸이 필요하면 `aiCommand.js`의 `SCHEMA`에 더하되 **`required`에는 넣지 않고**(다른 할 일의 답이 길어지지 않게), 설명에 "말하지 않았으면 빈 문자열/0"을 적는다. 바꾸지 않은 칸과 "없애기"를 구별할 값(예: `NONE`, `-1`, `해제`)을 정한다 — 빈 값을 "없애기"로 읽지 않는다.
- **plan(db, action, step, today)**: DB에 쓰지 않는다.
  - 대상은 목록의 번호(`target.event_id`·`account_id`·`item_id` 등)로 고른다 — 없는 번호·숨긴 것은 `fail`. 이름으로 찾을 때는 목록 표기와 대조한다.
  - 값은 화면과 같은 함수로 검사한다(금액은 `formulaEvaluator`, 날짜는 `dateUtils`, 이름은 목록과 대조).
  - 막히면 `fail(step, '사용자에게 보일 이유 — 어떻게 하면 되는지')`. 이미 그 값이면 "이미 그렇게 되어 있어요"로 막는다.
  - 보일 글: `title`(무엇을 하는지 한 줄), `lines`(지금 → 바꾼 뒤, 함께 바뀌는 것), `warnings`.
  - `data`: `run`에 넘길 것 — **바꾸기 전 모습(before)** 을 담는다.
- **run(db, data)**: `runPlan`이 한 트랜잭션으로 감싼다.
  - 먼저 지금 모습이 `before`와 같은지 본다 — 그사이 화면에서 바뀌었으면 `null`(건너뜀, 덮어쓰지 않음).
  - DB 함수가 막을(throw) 상태가 그사이 생겼을 수 있으면 먼저 보고 `null` — 한 단계의 오류가 `runPlan` 전체(다른 단계까지)를 되돌린다.
  - 되돌리기 기록을 돌려준다. DB 밖(이 기기 localStorage 등)은 기록의 `afterCommit`으로 DB가 다 된 뒤에.
- **undo(db, record)**: 지금 모습이 `run` 뒤 모습과 같을 때만 되돌리고 `true`, 그사이 바뀌었으면 그대로 두고 `false`. 함께 지워진 것(연결 기록·지운 날 등)도 기록에서 되살린다. `run`처럼 던지지 말고 `false` — 던지면 `undoPlan` 전체가 실패한다.
- **auto** — 바로 할지(알림의 되돌리기만) 확인받을지:
  - 바로(`auto: true`): 되돌리기 쉽고 거래·돈을 바꾸지 않는 것 — 만들기, 켜고 끄기, 숨기기, 반복의 한 날 빼기.
  - 확인(`auto: false`, 또는 계획에서 `step.auto && …`로 낮춤): 지우기, 이름 바꾸기(참조가 함께 바뀜), 거래·잔액·금액을 바꾸는 것, 이름만 같은 것이 있어 다른 뜻일 수 있을 때, 잃거나 넓게 바뀌는 것이 있을 때(기간이 줆, 따로 뺀 날이 다시 보임, 반복 자리를 바꿔 지난 날도 바뀜, 반복을 없애 하루만 남음).
  - 예: `aiCommandCalendar.planEventUpdate`의 `auto: step.auto && !txCount && !shortened && !movesSeries && !clearSkips && !collapses`.
- **모듈 밖의 특별한 처리**(새 할 일이 비슷하면 함께 손본다): `runPlan`은 이름 바꾸기(`list_rename`)를 맨 뒤에 한다 — 같은 요청의 다른 단계가 옛 이름으로 가리키므로. `buildPlan`은 같은 요청 안에서 같은 일정을 두 번 만드는 `event_add`를 거른다.

## 5. AI에게 보내는 것

- 할 일이 고를 대상의 **번호·이름과 고르는 데 필요한 값만** 보낸다(`xxxPromptLines`). 잔액·금액·거래 내역은 보내지 않는다 — 거래는 AI가 말한 조건으로 이 기기에서 찾는다(`findTargetTransactions`).
- 고치거나 끝낼 때 AI가 지금 값을 이어 써야 하면 지금 값을 함께 보낸다(예: 반복 일정의 RRULE과 다음 날). 이 앱이 읽을 수 없는 값(더 새 앱이 쓴 것)은 보내지 않는다 — AI가 틀린 값을 이어 쓴다.
- AI가 계산하기 어려운 값(음력→양력 날짜 등)은 AI에게 맡기지 말고 말한 그대로(음력 달·날)를 받아 앱이 계산한다.
- 보내는 범위가 늘면 **`public/privacy.html`의 'AI 명령' 줄**을 고친다(AGENTS.md §1).
- 찾아보기·묻기는 할 일을 새로 만들지 않는다 — 질문은 가계부에 물어보기(`askAI`, I-082)가 답한다. 새 기능의 값을 물을 만하면 `askData.js`의 `TABLES`에 표나 칸을 더한다(선택 기능이면 `on`으로 켰을 때만, 금액은 앱의 셈으로 풀어서). 계좌번호처럼 보내면 안 되는 것은 넣지 않고, 보내는 종류가 늘면 `AskAccessInfo`와 `privacy.html`의 '가계부에 물어보기' 줄을 고친다.

## 6. 명령으로 읽히게

- `aiCommand.js`의 `COMMAND_RE`에 이 기능을 말할 때 쓰는 낱말을 더한다. 넓게 잡되 거래를 말할 때 흔한 말('추가해 줘'·'할인' 혼자)은 넣지 않는다 — 거래마다 AI를 두 번 부르게 된다. 필요하면 다른 말과 묶거나(예: `(매\s*(일|주|달|월|년)|마다).*?(일정|등록(?!비|금)|넣어|…)`) 거래에 흔한 낱말을 빼낸다('등록비').
- §1에 적은 예문을 **모두** `looksLikeCommand` 테스트에 넣는다 — 예문이 말로 입력으로 가면 기능을 만들어도 쓸 수 없다. 비슷한 거래 문장(금액 있음)이 말로 입력에 남는 것도 함께.
- 헷갈리기 쉬운 것은 `buildCommandPrompt`의 [규칙]에 한 줄(예: "일정에서 쓴 돈은 entries"). 지시문에 '입력 습관을 우선'하라고 쓰지 않는다(AGENTS.md §7).
- 아직 말로 못 하는 일은 `unsupported` 설명 줄의 예에 더한다.

## 7. 테스트

`src/services/__tests__/aiCommand<영역>.test.js`(맨 위 `@vitest-environment jsdom`). `aiCommandRepeat.test.js`·`aiCommandMore.test.js`의 `act()`·`planAction(db, a, TODAY)`·`runPlan`·`undoPlan` 꼴을 따른다. 실제 AI는 부르지 않는다.

꼭 넣을 것:
- `looksLikeCommand` — 이 기능의 예문은 명령, 비슷한 새 거래 문장은 말로 입력
- `buildCommandPrompt` — 보내는 것이 들어가고, 보내지 않을 것(금액 등)은 없음
- 계획 → 실행 → 되돌리기 왕복과 `step.auto`
- 막는 경우의 오류 글(없는 대상, 이미 그 값, 나타낼 수 없는 값)
- 그사이 화면에서 바뀐 것은 `run`이 건너뛰고 `undo`가 그대로 둠

## 8. 마무리

- AGENTS.md 표의 `aiCommand.js` 줄에 할 일 모듈 목록이 맞는지 확인한다(새 모듈이면 더한다).
- BUGS.md 항목의 해결·파일에 AI 명령으로 할 수 있게 한 것도 적는다.
- `npm test`·`npm run lint`·`npm run build`.
