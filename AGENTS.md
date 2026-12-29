# AGENTS.md — 오냥(가계부) 코드 작성 규칙

이 파일은 이 저장소에서 작업하는 모든 AI 코딩 도구와 사람이 **작업을 시작하기 전에 읽는 기준**입니다.
- Claude Code는 `CLAUDE.md`가 이 파일을 불러옵니다.
- Codex·Cursor·Copilot 등 다른 도구는 이 파일을 직접 읽습니다.

규칙마다 괄호 안에 근거가 된 버그 번호(docs/BUGS.md)를 적었습니다. 규칙을 어기면 그 버그가 다시 생깁니다.

## 1. 프로젝트 한눈에

- 가족이 함께 쓰는 가계부 웹앱입니다. 서버가 없습니다.
- **운영자에게 가는 데이터가 없습니다.** 사용 지표·오류도 자동으로 보내지 않습니다(익명이라도, 외부 분석 도구도). 오류 보고가 필요하면 사용자가 내용을 보고 직접 보내는 방식만 씁니다. (사용자 결정, ROADMAP F-4)
  - 오류는 `services/errorLog.js`가 이 기기에만 남기고(가린 메시지·위치·시각), 설정 › 앱의 '문제 알리기'에서 사용자가 보고 직접 복사·메일로 보냅니다. (I-038)
  - **앱이 기기 밖으로 보내는 것(새 외부 서비스, AI로 보내는 범위)이나 기기에 두는 것을 바꾸면 `public/privacy.html`(개인정보처리방침)도 함께 고칩니다.** 운영자 이름·문의 메일은 `src/config.js`와 두 정적 페이지(`privacy.html`·`terms.html`)가 같아야 합니다. (I-038)
- 기술: React 18, Vite 6(개발 서버·빌드), Vitest(테스트), sql.js(브라우저 SQLite), Microsoft Graph(MSAL), OneDrive 파일 하나(`Apps/financial-ledger/ledger.db`). 선택으로 Google 로그인 + Google Drive(`financial-ledger/ledger.db`, M-1·I-031)
- 모바일 우선, UI 문구는 한국어입니다.

| 위치 | 역할 |
|---|---|
| `src/services/dbManager.js` | DB 함수의 단일 진입점(재내보내기만). 컴포넌트는 여기서 import |
| `src/services/db/*.js` | 실제 구현: schema(스키마·마이그레이션), transactions, masterData, members(가족 구성원), calendar, tripCash, summary, settings, recurring, favorites, patterns, accounts(잔액 예측·위험 알림 포함), discounts, categoryBudgets(카테고리별 예산, 선택 기능), monthlyBalance(수입·월 수지, 선택 기능 — 수입은 고른 계좌의 입금, 지출은 가계부 순지출), subscriptions(구독 모아보기, 선택 기능 — 정기지출 중 구독 표시한 것, 결제 예정), monthlyReport(월간 리포트, 선택 기능 — 규칙으로 계산, 문장 다듬기는 services/monthlyReportAI), taxSummary(연말정산 참고 합계, 선택 기능 — 결제수단 유형·카테고리 항목, 공제액은 계산하지 않음), tripSplit(여행 일행 정산, 선택 기능 — 사람은 이름으로 참조). 내부 도우미는 common·recurringDates |
| `src/services/changeLog.js` | 쓰기 기록, 충돌 시 재실행(병합) |
| `src/hooks/useLedgerSync.js` | 불러오기·자동 저장·충돌 병합·미저장 변경 보관 |
| `src/services/storage/provider.js` | 저장소 계약: `read→{bytes,version}`, `write(bytes,version)`(버전이 다르면 `ConflictError`), 백업 폴더·설정 파일. 오류 클래스 |
| `src/services/storage/oneDrive.js` + memory | OneDrive 구현(Graph, eTag 조건부 저장) / 테스트용 메모리 가짜(같은 버전 규칙) |
| `src/services/storage/stall.js` + `src/auth/msalNetwork.js` | 멈춘 요청 끊기: 가계부 받기·저장은 걸린 시간이 아니라 멈춤(25초 동안 아무것도 안 옴)으로 끊어 `StalledError`(= OfflineError)로 / MSAL 토큰 통신은 30초 제한(멈춘 요청에 다음 시도가 묶이지 않게). 처음 열 때 이 기기에 사본이 있으면 useLedgerSync가 기다리지 않고 사본으로 먼저 열고 이어 받는다(I-059)(`catchingUp`, 뒤에서 불러오는 중은 `syncing` — 머리글 🔄이 돈다). 연결 실패의 실제 원인은 `OfflineError.detail`(`offlineFrom`)로 문제 알리기 기록에, 인터넷은 되는데 저장소만 실패하면(`services/connectivity.js`가 이 앱 사이트에 HEAD로 확인) `serviceDown` — 머리글 'OneDrive 문제' (B-094, B-095, I-057, I-058) |
| `src/services/storage/googleDrive.js` + `src/auth/googleAuth.js` | Google Drive 구현(Drive v3, 버전은 headRevisionId — 원자적 조건부 저장이 없어 저장 직전 확인 + 저장 뒤 리비전 확인·되돌리기로 대신) / Google 로그인(서버 없는 토큰 방식, 약 1시간마다 만료 → `ReconnectRequiredError`, 앱의 '다시 연결'). 테스트는 `__tests__/fakeDrive.js` |
| `src/services/backups.js` | 백업 이름 규칙·목록·정리(저장소와 무관). 실제 파일은 저장소의 백업 폴더(OneDrive는 `backups/`) |
| `src/services/ledgers.js` + `App/LedgerDialogs.js` + `SettingsView/sections/LedgerShareBlock.js` | 다른 계정과 함께 쓰기(M-2 1단계 Microsoft 개인 계정): 참여 링크(`?join=ms&drive&item`, index.js가 받아 둠)·공유받은 가계부 목록(기기 + 내 앱 폴더 `ledgers.json`, 항목마다 나중 것)·지금 보는 가계부. 초대·구성원은 `createOneDriveStorage(...).sharing`, 공유받은 가계부는 `createOneDriveStorage(…, { ledger })`(`ledgerKey`·`isShared`, 백업 없음) (I-050) |
| `src/services/ledgerFile.js` | 가계부 파일로 바꾸기 전 살피기(이 앱의 가계부인지·더 새 버전인지, 거래 수·기간 등). 바꾸기는 useLedgerSync의 `replaceWithFile` (I-035) |
| `src/services/offlineCache.js` + `public/sw.js` | 연결 없이 열기: 저장소와 맞춘 가계부 사본(IndexedDB, 가계부별 — `ledgerKey || accountKey`) / 서비스 워커(앱 화면 보관, 안드로이드 공유 받기 → `shareInbox.js`). 바로가기·공유 대상은 `public/manifest.json` |
| `src/services/formulaEvaluator.js` + `components/common/AmountInput.js` | 금액 수식 입력 |
| `src/services/aiClient.js` + receiptAssistant·photoEntry·textEntry·cardStatement | AI 호출(Gemini·Claude·GPT·Grok·DeepSeek·OpenRouter — 뒤의 넷은 OpenAI 호환 하나로, 혼잡·Gemini 모델별 한도 시 재시도·모델 전환, 사용자가 정한 예비 AI — I-074, B-103), 영수증 추천 공통·사진 입력(여러 장, 카드 이용내역 캡처의 여러 결제 — I-052, 사진 설명 덧붙여 다시 읽기 — I-063, 간편결제 주문 화면은 상품으로 — B-099, 이미 넣은 같은 결제를 금액·날짜만 다르게 적었으면 넣지 않고 그 기록을 사진대로 고치게 권함 '수정 권장' — I-065)·말로 입력(말한 일정에 넣기 — AI에 가까운 일정 목록을 보내고 고른 번호는 그 안에서만, 원화만, 결과 화면에서도 일정을 고른다 `eventPatch` — I-067)·카드 대조. 가게 이름 비교·묶음(나눠·합쳐 적음) 판정은 `paymentMatch.js`를 카드 대조와 사진 목록이 함께 쓴다 |
| `src/services/importHelpers.js` + csv·txValidator | 가져오기 공통(날짜·금액 정규화, 중복 표시, 여행 연결), CSV 파서·작성기, 미등록 카테고리 검사 |
| `src/services/sheetFile.js` + sheetImport·importAI + `components/ImportModal/SheetMapper.js` | 아무 양식의 표 가져오기(I-034): 파일 읽기(CSV 인코딩·구분 문자, xlsx는 내장 압축 풀기, HTML 표 .xls) / 열·분류 맞추기(규칙 짐작·입력 습관·기기에 기억한 양식) → ImportModal의 기존 검사·가져오기 / AI는 맞추기 추천만(앞줄·이름 목록만 보냄) |
| `src/services/cardSms.js` | 카드 승인 문자 → 거래 추천(AI 없이 규칙으로), 카드→결제수단 기억(기기별) |
| `src/services/quickEntry.js` + `components/AIEntry` | 'AI 입력' 하나로 사진·카드 문자·말을 갈래 지어 읽고, 늘 넣던 거래만 바로 넣기(`familiarity`). 바로 넣은 것은 App 알림·확인 화면의 되돌리기(`removeAddedTransactions`, 그 순간의 DB에서 넣은 그대로인 행만) |
| `src/services/db/tripCash.js` + `components/TripCash` | 여행 지갑: (지갑, 통화)마다 잔액 = 흐름(`event_cash_flows` — 환전·출금·충전·정산·이월·종료) − 그 지갑 결제수단으로 낸 여행 거래. 지갑(`wallet`)이 빈 값이면 현금, 그 밖은 교통카드 같은 충전 카드의 결제수단 이름(I-076). 충전·출금은 지출이 아니라 이동이라 가계부 거래를 만들지 않는다(현금→카드는 `transfer_out ↔ transfer_in` 짝, 일정 환율에는 세지 않음). **흐름이 하나도 없는 (지갑, 통화)는 지갑으로 세지 않는다** — 그 사용은 `getEventUntrackedCash`로 따로 알린다(마이너스 지갑을 만들지 않게, B-104) |
| `src/services/exchangeRates.js` | 오늘 환율(I-072): AI 입력(사진·말로 입력)에서 외화 결제의 원화를 구할 환율(여행 일정의 환율·말한 원화)이 없을 때만 공개 환율 자료(currency-api)에서 원화 기준 표 하나를 받아 `resolveAmount`의 `fxRates`로 센다(`withTodayRates` — 근거 '오늘 환율', 못 받으면 예전처럼 원화를 묻는다). 정해진 주소에서 받기만 하고 가계부 내용·통화는 보내지 않는다. 테스트는 `src/setupTests.js`가 이 주소를 막는다 |
| `src/services/aiConnect.js` + `AIEntry/AISettingsForm.js` | AI 쉽게 연결하기(I-075): 회사마다 키 만들기 페이지(`KEY_PAGES`), 붙여넣은 글에서 키만 꺼내고(`cleanKey`) 모양으로 회사를 짐작해(`detectProvider`) 연결을 확인하고 되면 바로 저장. OpenRouter는 로그인만으로 키를 받는다(PKCE, 서버 없음 — `startOpenRouterConnect` → 돌아온 `?ai_connect=openrouter&code=`는 index.js가 MSAL보다 먼저 받아 두고(`captureOpenRouterReturn`, 이 기기에서 시작한 연결만) 로그인 뒤 App이 키로 바꿈 `completeOpenRouterConnect` — code는 한 번만 쓸 수 있어 db가 바뀌어도 끊지 않고, OpenRouter가 답한 뒤에만 지운다). 다른 회사는 다른 앱에 로그인으로 키를 주지 않아 붙여넣기로만 |
| `src/services/aiCommand.js` + `AIEntry/CommandPanel.js`·`AIAssistant.js` | AI 명령(I-051): 어느 화면에서나 ✨ AI 버튼으로 연 AI 창(또는 입력 창의 AI 입력)에 말한 글 중 명령처럼 보이는 것(`looksLikeCommand`)을 AI가 정해진 할 일(`ACTION_TYPES`)로 돌려주면, `buildPlan`이 목록과 대조해 검증하고(거래는 AI에 보내지 않고 조건으로 이 기기에서 찾음, DB에 쓰지 않음) App의 `handleCommand`가 `runPlan`(한 트랜잭션)·`undoPlan`(알림의 되돌리기)으로 실행한다. 되돌리기 쉬운 것(`AUTO_KINDS` — 목록 추가·일정 만들기 `event_add`(I-067) 등)만이면 바로, 거래·정기지출을 바꾸면 한 번 확인. 새 거래만 말했으면 말로 입력으로 넘긴다. 할 일은 aiCommand.js(거래·정기지출·목표·예산·선택 기능·이 기기 화면·목록 더하기)와 할 일 모듈(`aiCommandLists` 목록 이름 바꾸기·숨기기·지우기·연말정산 분류·즐겨찾기·할인 규칙, `aiCommandCalendar` 일정, `aiCommandAccounts` 계좌·고정 입출금, `aiCommandSettings` 가계부 설정·구독 표시 — I-068, `aiCommandTripCash` 여행 환전·교통카드 충전 — I-076)에 있다. 새 할 일은 모듈에 `{ auto, help, plan, run, undo }` 한 항목을 더하면 목록·지시문·실행·되돌리기에 들어간다(모양은 `aiCommandShared` 머리말 — 그사이 바뀐 것은 실행·되돌리기에서 건드리지 않고, DB 밖의 것은 `afterCommit`). 지우는 할 일은 되살릴 수 있을 때만(`db/listUndo`·`*ForUndo`), AI에게 잔액·금액·거래 내역은 보내지 않는다(기록을 보내 답하는 것은 아래 줄의 가계부에 물어보기만). 말로 입력의 AI가 지출이 아니라 질문·부탁으로 본 글(`not_expense`)은 되묻기 전에 명령으로 한 번 더 읽는다(`TextPanel`의 `onNotEntry`, 명령에서 넘어온 글은 제외). 질문은 `canAsk`면 할 일 `ask`로 돌려받아 물어보기로 넘기고, 다른 할 일과 함께 물었거나 기록 보내기를 허용하지 않은 기기에서는 조회(`tx_query`)로 답한다. 조회의 답은 AI가 자리표시(`{count}` 등)로 쓴 문장을 이 기기 거래로 채운다 — 자리표시가 없거나 말하지 않은 숫자·수 낱말·견주는 말이 있으면 앱의 문장으로(`fillQueryAnswer`, I-077) |
| `src/services/askAI.js` + askData·askCopy·askRunner·askWorker·askNumbers·askAccess + `AIEntry/AskPanel.js` | 가계부에 물어보기(I-082): AI 입력에 쓴 질문(`looksLikeQuestion`)에 AI가 필요한 기록을 스스로 찾아보고(SELECT) 답한다. `askData`가 질문마다 앱의 셈으로 미리 풀어 둔 표(`TABLES`)를 뽑고, `askCopy`가 그 표로 조회용 사본(메모리의 다른 SQLite, `query_only`)을 만들어 조회문을 검사하고(읽기 하나) 거기서만 실행한다 — 진짜 가계부에는 닿지 않는다. 실행은 `askRunner`가 화면과 따로 도는 일꾼(`askWorker`, Web Worker)에서 하고 오래 걸리면(조회 하나 8초·질문 하나 30초) 일꾼째 멈춘다. 일꾼을 쓸 수 없으면 조용히 화면과 같은 자리에서 돌며 재귀·훑을 줄이 많은 조회를 미리 막는다 — 테스트(Node·jsdom)는 늘 이 길이므로 일꾼 쪽을 고치면 실제 브라우저에서도 확인한다. `askWorker`·`askCopy`에는 화면·dbManager 코드를 import하지 않는다. 계좌번호·계좌 메모·로그인 정보·AI 키는 사본에 넣지 않는다. 답의 숫자는 찾은 결과와 견주어(`askNumbers`의 `unknownNumbers`) 없으면 한 번 고쳐 쓰게 하고 그래도 없으면 알린다. 바꾸는 부탁이면 AI 명령으로 넘긴다(거기서 다시 물어보기로는 보내지 않음). 이어 묻다가 한 부탁("그거 지워 줘")은 AI가 풀어 쓴 글로 넘기되(`rewritten`) 사용자가 한 말 그대로가 아니므로 되돌리기 쉬운 것도 꼭 확인받고, 나눈 말은 숨겨 두어 돌아올 수 있게 한다(`keepAsk`). **기록을 보내는 것은 `askAccess`가 'allowed'일 때만** — 처음 물을 때 허용을 받고(로그인 계정마다, AI 회사마다 — 예비 AI 포함) 이 기기에 기억하며, 설정 › AI의 '가계부 질문에 답하기'로 켜고 끄고 로그아웃하면 지운다 |
| `src/services/txFilters.js` + txSummary | 거래내역 필터(기간·여러 개 선택·순지출 금액 범위·저장한 필터)와 걸러진 결과의 집계·AI 요약(집계만 보냄) |
| `src/services/exportData.js` + `components/common/download.js` | 거래 CSV 내보내기(가져오기와 같은 칸), 파일 내려받기 |
| `src/services/errorLog.js` + problemReport + `components/common/ProblemReport.js` | 문제 알리기: 처리 못 한 오류·화면 오류(`common/ErrorBoundary`)·화면에 알린 오류를 이 기기에만 남김(최근 20건, 가림, 늘 있는 상태 안내는 뺌) / 보낼 글 / 미리 보기와 복사·메일. 설정 › 앱(`SettingsView/sections/AboutSection.js`), 가계부를 불러오지 못한 화면, 화면 오류 화면에서 쓴다(뒤의 둘은 `common/lazyProblemReport`). 앱 버전은 빌드가 적는다(`__APP_VERSION__`, vite.config.mjs) (I-038) |
| `src/services/displayPrefs.js` + `SettingsView/sections/DisplaySettings.js` | 이 기기 화면: 글씨 크기(`--fs`)·화면 테마(`data-theme`, 기본 밝게)·처음 여는 화면·열 때 가리기(`App/PrivacyCurtain`) — 설정 › 앱. 머리글의 고양이 표정(`HEADER_CATS`)은 왼쪽 위 오냥을 눌러 바꾼다(공유받은 가계부가 있어 이름이 가계부 바꾸기일 때는 고양이만, I-081). 글씨 크기·테마는 앱을 열 때 `index.html`의 스크립트가 먼저 적용 (U-1·U-2·U-7·U-8, I-039·I-040·I-045·I-046) |
| `public/privacy.html` + `terms.html` + `src/config.js` | 개인정보처리방침·이용약관(로그인 없이 열리는 정적 페이지, 서비스 워커는 앱 화면으로 대신하지 않음) / 설정값: Azure 클라이언트 ID(`VITE_AZURE_CLIENT_ID`로 덮어씀), 운영자 이름·문의 메일(정하기 전: 앱 이름·빈 값) (I-038) |
| 앱 이름·아이콘 (I-078) | 이름 '오냥'은 `src/config.js`의 `APP_NAME`(화면은 모두 이 값을 쓴다)과 `index.html`·`public/manifest.json`·두 정적 페이지에, 아이콘은 `public/`의 `icon.svg`(모서리 둥근 원본 — 로그인·탭, 머리글은 `CatFace`)·`favicon.ico`·`icon-192/512.png`·`icon-maskable-192/512.png`(안드로이드가 모양대로 자름 — 모서리까지 채우고, 얼굴은 가운데 80% 원 안에)·`apple-touch-icon.png`(아이폰 — 투명 없이)에 있다. 아이콘 그림을 바꾸면 모두 함께 바꾸고 `sw.js`의 `SHELL_CACHE`를 올린다(`appIcons.test.js`가 파일·이름이 맞는지 본다). 아이콘 바탕 하늘색(`#A8D5FF`)은 시작 화면(manifest의 `background_color`·`theme_color`)·위쪽 막대(`index.html`의 theme-color)·로그인 화면(`--c-sky-300`)이 함께 쓴다 (I-080) |
| `src/components/common/CatFace.js` | 상황별 고양이 표정(I-079): `oh` 놀란 오!(앱 아이콘과 같음 — 첫 거래 안내)·`smile` 활짝(가계부 불러오는 중·가계부 시작하기·카드 대조가 모두 맞음)·`calm` 일자 눈에 다문 ㅅ 입술(카드 내역을 읽는 동안·계좌 없음·화면 가리개)·`tilt` 갸웃(찾은 거래 없음)·`worry` 동그란 눈에 꾹 다문 입(불러오지 못함·화면 오류). 눈동자는 고양이처럼 평온할 때만 일자로 가늘고 놀라거나 걱정할 때는 동그랗다(사용자 결정). 머리글의 고양이는 상황과 상관없이 사용자가 고른 표정이다(I-081). 꾸밈이라 낭독기는 읽지 않으므로 뜻은 옆의 글로 전한다. `oh`는 `icon.svg`와 같아야 하고 `CatFace.test.js`가 본다 |
| `src/data/holidays.js` | 한국 공휴일(연도별) |
| `src/services/eventRepeat.js` + lunar(`data/lunarTable.js`)·icsExport + `CalendarView/RepeatField.js` | 반복 일정(I-069): 규칙은 일정의 `repeat_rule`(JSON — 기준인 요일·날·몇째 주·달·음력 날짜도 규칙에 적는다. 시작일에서 읽기만 하면 반복의 한 날에서 고친 규칙을 시작일로 저장할 때 뜻이 바뀐다), 일정의 시작일은 첫 반복 날로 맞춰 저장(.ics의 DTSTART가 첫 반복이 되게), 이 날만 지운 것은 `calendar_event_skips`(일정을 지우면 함께, 반복 자리가 바뀌면 비움 — 날짜를 계산해 옮기지 않는다). 달력은 `getCalendarEventsInRange`가 반복마다 한 항목(`occurrence_date`·`series_from`)으로 펼치고, `getCalendarEvents`는 반복 일정을 한 번만. 이 일정만/이후/모두는 db/calendar의 `detach…`·`split…`·`skip…`·`endCalendarEventSeriesBefore`, 고를 수 있는 범위는 `getOccurrenceScopes`(보이는 반복이 하나도 남지 않는 범위는 빼서 지운 날만 남은 일정이 생기지 않게). 음력은 한국 기준 표(음력 1950~2049). 휴대폰 캘린더로 보내기는 이 기기에서 만든 .ics 내려받기(RRULE·EXDATE, 음력은 날마다) |
| `src/components/common/eventColor.js` + `data/eventKinds.js` | 일정 색(I-069): 고른 색 > 유형 색(일상은 제목 낱말로 짐작한 종류의 색) + 제목마다 정해진 밝기 차이. 새 일정은 제목으로 유형을 골라 둔다. 종류의 기본 유형은 버전 9로 처음 열 때 한 번만 더한다(지운 것은 되살리지 않음) |
| `src/data/starterTemplates.js` + `components/Onboarding` | 첫 실행 기본값(가구 유형별 카테고리·결제수단)과 안내. 빈 가계부(`isBlankLedger`)에만, 확정할 때 `applyStarterSetup`으로 한 번에 넣음 |
| `src/components/*` | 화면 |
| `src/components/TransactionList/OpenNotices.js` | 확인할 것: 앱을 열면 거래내역 맨 위에 보이는 알림 카드 하나(잔액 위험·예산·구독 결제 예정·지난달 리포트, 닫은 기록은 기기별). 거래내역은 이 카드가 있으면 이번 달 대신 이 카드로 열린다 (I-036, B-093). 무엇을 알릴지는 `collectOpenNotices`, 닫은 것을 뺀 결과는 `hasVisibleNotices` — 처음 여는 화면(U-8)도 같은 계산을 쓴다 |
| `src/components/App/screens.js` + `common/lazyScreen.js` | 열 때 불러오는 화면(요약·캘린더·계좌·설정·창들, 입력 창의 AI 입력은 `AIEntry/lazyAIEntry.js`)과 미리 불러오기(`preloadScreens`), 못 불러왔을 때의 다시 시도 (I-033) |
| `docs/BUGS.md` | 버그·개선 목록과 수정 기록 |

## 2. 데이터와 저장 — 가장 중요

1. **DB 쓰기는 dbManager 함수로만 합니다.** 새 함수는 `src/services/db/`의 해당 모듈에 추가하고, 모듈 사이 순환 import는 만들지 않습니다(공용 도우미는 `db/common.js`).
   - 컴포넌트에서 쓰기 SQL을 직접 실행하지 않습니다. 읽기도 가능하면 dbManager 함수를 씁니다.
   - 쓰기는 `db.run`으로 합니다. `db.prepare`로 쓰면 변경 기록에 잡히지 않아 저장·병합에서 빠집니다. (B-001)
2. **저장은 자동입니다.**
   - useLedgerSync가 모든 쓰기를 기록하고 잠시 뒤 저장소(OneDrive 또는 Google Drive)에 저장합니다. 다른 기기와 충돌하면 최신 파일에 내 변경을 다시 실행해 합칩니다.
   - 컴포넌트는 OneDrive·Google Drive(저장소)를 직접 부르지 않습니다. App이 로그인한 계정에 맞춰 `createOneDriveStorage`·`createGoogleDriveStorage`로 만든 저장소를 useLedgerSync·aiSettingsSync에 넘깁니다. 화면 문구의 드라이브 이름은 `storage/driveName.js`를 씁니다.
   - 동기화 코드는 어느 저장소인지 모릅니다. 저장소별 코드는 `services/storage/`에만 두고, 새 저장소는 `storage.test.js`의 계약 테스트를 함께 통과해야 합니다. (I-018)
   - 이 기기에 두는 것(미저장 변경·연결 없이 열 사본·백업 표식)은 `storage.ledgerKey || storage.accountKey`로 가계부마다 따로 둡니다. AI 설정·온보딩처럼 계정에 묶이는 것은 `accountKey`. 공유받은 가계부(M-2)는 열쇠가 달라 바꾸면 useLedgerSync가 지금 DB를 버리고 새로 엽니다. (I-050)
   - **다른 계정에는 가계부 파일(`ledger.db`) 하나만 공유합니다.** 앱 폴더(AI 키가 든 `ai-settings.json`)·백업 폴더는 공유하지 않고, 파일 번호가 바뀌지 않게 가계부 파일을 지우고 다시 만들지 않습니다. (M-2)
   - `onChanged()`는 "지금 저장하고 토스트를 보여 줘"라는 뜻입니다. 부르지 않아도 저장은 됩니다. (B-001, B-003, B-037)
   - 저장소에 연결이 없으면 `OfflineError`를 던집니다(그때는 로그인 화면으로 넘기지 않음). useLedgerSync는 이 기기의 사본(`offlineCache`)으로 열고, 연결되면 사본 버전으로 저장해 기존 병합 경로로 합칩니다. 저장소와 맞춘 순간(불러오기·저장·병합·되돌리기)마다 사본을 새로 남기고, 로그아웃하면 지웁니다. 사본으로 연 동안에는 자동등록을 하지 않습니다. (I-024, B-004)
   - 가계부를 다른 파일로 통째로 바꾸면(`replaceWithFile`) SQLite 머리의 `application_id`에 새 **세대**를 찍습니다. 저장 안 된 변경(병합·다시 열기·바꾸는 동안 입력)은 바탕 가계부와 세대가 같을 때만 다시 실행하고, 다르면 넣지 않고 알립니다 — 바뀐 가계부의 같은 번호 행은 다른 거래입니다. 세대는 파일 바이트에서 읽습니다(`generationOfBytes`, 쓰기 경로에서 DB에 질의하지 않게). `application_id`는 세대 전용, `user_version`은 스키마 버전입니다. (I-035)
3. **확정 전에는 DB에 쓰지 않습니다.**
   - 미리보기, 마법사 중간 단계, 취소 가능한 화면에서 쓰면 바로 저장됩니다.
   - 사용자가 확정할 때 한 번에 씁니다. (B-029)
4. **db를 읽는 useMemo/useEffect는 `dataVersion`이 바뀌면 다시 계산되게 합니다.**
   - sql.js는 같은 객체를 제자리에서 바꾸므로 `[db]`만으로는 화면이 갱신되지 않습니다.
   - App이 모든 화면에 `dataVersion` prop을 넘깁니다. (B-014)
   - `useDbSnapshot`을 씁니다(I-010에서 통일). eslint 예외 주석이 필요 없습니다.
     ```js
     const live = useDbSnapshot(db, dataVersion);
     const items = useMemo(() => getItems(live.db), [live]);
     ```
5. **여러 문장으로 된 변경은 `withTransaction(db, () => { ... })`로 감쌉니다.**
   - 중간에 실패하면 전부 되돌립니다. SAVEPOINT 기반이라 중첩해도 안전합니다. (B-019)
6. **다른 테이블의 id를 담는 컬럼을 새로 만들면** `changeLog.js`의 `FK_COLUMNS`에 `컬럼: 테이블`을 추가합니다.
   - 충돌 병합 때 새로 추가한 행의 id가 바뀌면, 이 목록으로 참조를 고칩니다. (B-001)
7. **자동 생성 로직(자동등록 등)은 멱등이어야 합니다.**
   - 여러 번 실행해도 결과가 같아야 하고, 사용자가 지운 것은 되살리지 않습니다.
   - "이미 만들었는지"는 실제 날짜가 아니라 고정된 키(항목 id + 대상 월 등)로 판단하고, 가능하면 UNIQUE 인덱스로 막습니다. (B-007, B-008)
   - 정기지출 자동등록(`runAutoRegister`)은 불러온 직후, 변경 기록을 붙이기 전에만 실행합니다.
8. **스키마는 이렇게 바꿉니다.** (B-002, B-015, I-009)
   - 새 컬럼은 `db/schema.js`의 `COLUMN_MIGRATIONS`에 한 줄 추가합니다.
   - 새 테이블은 `SCHEMA`에 `CREATE TABLE IF NOT EXISTS`로 추가합니다.
   - 데이터 변환은 `createDatabase`의 `step()`으로 작성하고, **실제로 바꿨을 때만 true를 돌려줍니다.**
   - `didMigrate = true`를 조건 없이 설정하지 않습니다. 매번 OneDrive 전체 업로드가 일어납니다.
   - 스키마를 바꾸면 `SCHEMA_VERSION`을 올립니다.
   - 쓰지 않게 된 테이블을 `SCHEMA`에 남겨 두지 않습니다.
9. **SQL 값은 항상 `?` 파라미터로 바인딩합니다.** 테이블·컬럼 이름을 보간해야 하면 허용 목록으로 검사합니다.

## 3. 이름 변경·삭제는 모든 참조와 함께

카테고리·세부카테고리·결제수단은 id가 아니라 **이름(문자열)으로 참조**됩니다.
이름을 바꾸거나 지우면 아래 참조를 모두 처리하고, 하나의 트랜잭션으로 묶습니다. (B-019, B-020, B-021)
- 이 규칙은 `db/masterData.js`의 `CATEGORY_REF_TABLES`, `rename*`, `get*Usage`, `delete*` 함수에 구현되어 있습니다.
- 카테고리를 참조하는 테이블을 새로 만들면 이 목록과 함수들에 추가합니다.

- `transactions`(budget_category, sub_category, payment_method)
- `recurring_transactions`, `favorite_transactions`
- `payment_method_discount_rules`(payment_method_name, budget_category, sub_category)
- `auto_pattern_settings`(sub_category)
- `settings`의 `trip_default_category`
- `account_recurring_items.auto_payment_method`(결제수단)
- `category_budgets`(budget_category) — 카테고리별 예산(I-025). 이름 변경은 따라가고, 카테고리를 지우면 함께 지운다

여행 지갑(`event_cash_flows.wallet`)은 결제수단 이름을 참조합니다. 결제수단은 이름을 바꾸지 않고, 충전 기록이 있으면 `getPaymentMethodUsage`(`cashWallets`)가 지우기를 막습니다. (I-076)

가족 구성원도 이름으로 참조합니다: `transactions.member` → `members.name`. `db/members.js`의 `renameMember`·`deleteMember`가 거래 참조를 함께 고칩니다(삭제하면 '누가'를 비우고 거래는 남깁니다). 기기별 '이 기기 사용자'(localStorage)와 카드 문자→결제수단 기억은 DB 밖에 있으므로, 쓸 때마다 DB 목록과 대조해 없는 이름은 버립니다. (I-012, I-013)

다음 규칙도 함께 지킵니다.
- **확인창 문구는 실제 동작과 정확히 일치해야 합니다.** 예: "거래가 비워집니다"라고 썼으면 실제로 비웁니다.
- **연결된 기록은 함께 정리합니다.** 예: 현금 흐름 ↔ 계좌 거래, 이월 짝, 분할 결제 짝, 일정 ↔ 현금 흐름. (B-038, B-044, B-053)
- **화면에서 거래를 지우는 것은 `deleteTransactionsForUndo`로 하고 알림에 되돌리기를 둡니다.** 거래를 가리키는 칸(`transaction_id`·`linked_tx_id` 등)을 새로 만들면 `restoreDeletedTransactions`가 되살릴 때 그 연결도 새 번호로 잇게 함께 고칩니다. (ROADMAP U-3, I-041)

## 4. 금액

- **모든 금액·환율 입력은 `AmountInput` + `formulaEvaluator`를 씁니다.** `parseInt`·`parseFloat`·`Number()`로 직접 읽지 않습니다. (B-025)
  - `evaluateFormula`: 원화(정수)
  - `parseOptionalAmount`: 비워 둘 수 있는 원화 칸(빈 칸만 0, 잘못된 값은 NaN, 음수는 `allowNegative`일 때만)
  - `parseForeignAmount`: 외화(소수)
  - `parseRate`: 환율
- **잘못된 입력은 NaN으로 보고 오류를 보여 줍니다.**
  - `|| 0`으로 조용히 0을 만들지 않고, 잘못된 값을 저장에서 조용히 빼지도 않습니다. 저장을 막고 이유를 보여 줍니다. (B-036, B-041, B-065, B-067~B-069)
  - 입력 중인 수식("1000+")은 오류 대신 "수식을 마저 입력하세요"로 안내합니다(`isIncompleteFormula`). 화면에 보이지 않는 칸 때문에 저장을 막지 않습니다.
  - 허용 문자는 숫자, 사칙연산, 괄호, 쉼표, ×, ÷, 끝의 '원'입니다.
- **순지출은 `amount - discount_amount`입니다.** 화면 막대·합계·정렬이 같은 값을 써야 합니다. (B-051)
  - 예외로, 계좌의 카드 결제 자동 금액(`getCardPaymentTotal`)은 할인을 빼지 않은 `amount` 합계를 씁니다. (I-016)
  - 카드 할인은 대부분 캐시백이라 결제일에는 할인 전 금액이 빠져나갑니다. 할인을 빼면 출금이 적게 잡혀 잔액 부족을 늦게 알게 됩니다.
  - 같은 이유로 연말정산 참고 합계(`getTaxSummary`, I-029)도 할인 전 `amount`를 씁니다(카드사가 국세청에 알리는 금액). 할인 합계는 따로 보입니다.
- **분할 결제는 몫마다 한 행이고 `split_group_id`로 묶습니다.**
  - 할인은 몫의 금액 기준으로 계산합니다. (B-030)
  - 수정할 때는 저장된 몫·환율을 유지합니다. (B-033)
- **외화는 `foreign_amounts`(JSON `{통화: 금액}`)에 기록합니다.** 원화 `amount`는 별도로 저장합니다.

## 5. 날짜

- 날짜는 로컬 `'YYYY-MM-DD'` 문자열로 다루고, `src/services/dateUtils.js`의 함수를 씁니다(직접 포맷하지 않음, I-006).
- **금지:** `toISOString()`(UTC라 한국에서 하루 전 날짜가 나옴), `new Date('YYYY-MM-DD')`(UTC 자정으로 해석). (B-011)
- 문자열을 Date로 바꿀 때는 `new Date(y, m - 1, d)`를 씁니다.
- 날짜 입력은 실제 달력 기준으로 검증합니다. 2월 30일, 종료일 < 시작일은 막습니다. (B-029, B-050)
- **일정을 날짜로 찾을 때는 반복을 펼칩니다** — `getCalendarEventsInRange`(반복마다 한 항목)를 씁니다. `getCalendarEvents`의 `date_from`은 반복 일정의 첫날일 뿐이라 그 날짜로 '가까운 일정'을 고르면 반복 일정이 빠집니다. (I-069)
- **공휴일:** 매년 하반기에 `src/data/holidays.js`에 다음 해를 추가합니다(대체공휴일 포함). 데이터가 없는 연도는 앱이 경고합니다. (B-006)

## 6. 화면(React)

- 모바일 우선입니다. UI 문구는 한국어로 쓰고 존댓말 안내체를 씁니다.
- **모든 가족이 쓰지 않을 기능은 선택 기능으로 만듭니다.** 설정에서 켜고 끄고(기본은 꺼짐), 꺼 두면 그 기능의 화면이 보이지 않습니다. 끄면 화면만 감추고 정해 둔 값은 남깁니다. 가족 공통이면 가계부 DB의 `settings`, 기기별 취향이면 localStorage에 둡니다. (사용자 요청, I-025)
  - 새 선택 기능은 `services/optionalFeatures.js`의 `OPTIONAL_FEATURES`에 한 줄 더해(AI 명령도 이 목록으로 켜고 끈다) 설정 › 선택 기능에 나오게 하고, 원래 자리의 스위치는 `OptionalFeatureHead`를 씁니다(이름·설명이 두 곳에서 같게). (I-032)
- **알림은 앱을 열 때 거래내역의 '확인할 것' 카드 한 곳에만 보입니다.** 새 알림은 `TransactionList/OpenNotices.js`에 항목으로 더하고 띠를 따로 만들지 않습니다. 앱이 꺼져 있을 때의 푸시 알림은 쓰지 않습니다. (사용자 결정, I-036, B-093)
- 모달은 `common/ModalOverlay`를 쓰고, 뒤로가기는 App의 `navigate`/history 흐름을 따릅니다.
- 모달 안의 터치·스와이프가 뒤 화면으로 새지 않게 합니다. (B-048)
  - 가로로 밀어 넘기기는 `common/useHorizontalSwipe`를 씁니다(캘린더·요약 — 세로 스크롤·입력 칸·가로 스크롤 칸은 거름). Esc는 `ModalOverlay`가 맨 위 창의 `onDismiss`로 처리합니다(입력 창은 onDismiss를 넘기지 않아 닫히지 않음). (U-9, U-10)
- `dangerouslySetInnerHTML`은 쓰지 않습니다. AI 응답과 사용자 입력은 텍스트로만 렌더링합니다.
- 비동기 요청(AI·네트워크)은 `AbortController`로 취소할 수 있게 하고, 취소는 오류로 표시하지 않습니다.
- 늦게 도착한 응답이 현재 화면 상태와 맞는지 확인합니다. (B-049, B-052)
- 같은 로직을 복사하지 않습니다. 카테고리 색은 `common/categoryColor`, CSV는 공통 파서를 씁니다. (B-054, I-005)
- **첫 화면(거래내역)에 필요 없는 새 탭·창은 `App/screens.js`에 `lazyScreen`으로 추가합니다** — 열 때 불러오고 로그인 뒤 미리 불러 둡니다. App에서 그 화면 모듈을 직접 import하면 다시 첫 화면 코드에 섞입니다. (I-033)
  - 창은 `<Suspense fallback={<ModalLoading />}>`로 감쌉니다. 빌드는 나눈 파일을 index.html에 prefetch로 적어 서비스 워커가 함께 받아 둡니다(vite.config.mjs).
  - CSS는 한 파일입니다(`cssCodeSplit: false`). 순서는 첫 화면과 함께 불러오는 화면 → 나눈 화면이므로, 화면 CSS는 자기 접두어 클래스로 쓰고 다른 화면의 같은 선택자를 덮어쓰지 않습니다.
- **글씨 크기는 `calc(Npx * var(--fs))`로 씁니다** (CSS의 `font-size`, 인라인 `fontSize: 'calc(13px * var(--fs))'`). 설정 › 앱의 글씨 크기가 `--fs`(배율)를 바꿉니다. px를 그대로 쓰면 그 글씨만 커지지 않습니다. (ROADMAP U-1, I-039 — `displayPrefs.test.js`가 지킵니다)
  - 한 줄에 다 보여야 하는 곳(설정 탭, 머리글 제목)은 `calc(14px * min(var(--fs), 1))`처럼 배율에 상한을 둡니다 — 크게 고르면 탭이 밀려나 그 설정으로 돌아갈 수 없게 되지 않게.
- **색은 `src/index.css`의 토큰을 씁니다** (`var(--text)`·`var(--surface)`·`var(--c-amber-100)` 등). 어두운 테마(설정 › 앱 › 화면 테마)가 토큰 값만 바꾸므로, 배경에 밝은 색(`#fff`·`#FEF3C7` 등)을 그대로 쓰면 어두운 화면에 흰 판이 남습니다. 흰 글씨를 얹는 채움 색(버튼·배지 배경)과 그 위의 글씨는 그대로 써도 됩니다. 강조색을 글씨로 쓸 때는 `var(--primary-text)`(채움은 `var(--primary)`)를 씁니다 — 어두운 테마에서 글씨만 밝아집니다. 새 색은 `:root`와 두 어두운 블록에 함께 더합니다. (ROADMAP U-2, I-040 — 같은 테스트)
- 이 기기의 화면 설정(글씨 크기·테마)은 `services/displayPrefs.js`(localStorage)에 두고, 앱을 열 때 `index.html`의 짧은 스크립트가 그리기 전에 먼저 적용합니다(같은 열쇠·값 — 테스트가 봅니다).

## 7. AI 연동

- **새 기능은 AI 명령으로도 쓸 수 있게 만듭니다.** (사용자 결정, I-070)
  - 기능을 만들거나, 기능에 만들고·고치고·지울 수 있는 값·목록·데이터·설정을 더하면 그 할 일을 AI 명령의 할 일 모듈(`aiCommand*.js`의 `{ auto, help, plan, run, undo }`)에 함께 더합니다. 화면을 다 만든 뒤가 아니라 설계할 때부터 정합니다.
  - 절차·기준·테스트는 **`.claude/skills/ai-command/SKILL.md`** 에 있습니다(Claude Code는 스킬로, 다른 도구는 이 파일을 직접 읽고 따릅니다).
  - 말로 하면 위험하거나 뜻이 없는 것(파일 가져오기·내보내기, 백업, 공유, AI 키 등)은 만들지 않고 `unsupported` 안내에 적습니다.
- API 키는 **가계부 DB(ledger.db)에 절대 저장하지 않습니다.** DB는 변경 기록·병합·내보내기로 여기저기 복사됩니다.
  - 키는 기기의 localStorage에 두고, 같은 계정의 기기끼리는 드라이브의 별도 설정 파일(OneDrive `Apps/financial-ledger/ai-settings.json`, Google Drive `financial-ledger/ai-settings.json`)로만 맞춥니다(`aiSettingsSync`). (I-015)
  - 사용자가 바꾼 설정은 `updateAIConfig`로 저장합니다. 실제로 달라진 항목(고른 공급자, 공급자별 키·모델)만 '올릴 것'으로 표시됩니다. (B-071)
  - 동기화는 OneDrive 파일을 먼저 읽고 그 위에 올릴 것만 덮어써, 읽을 때의 eTag로 저장합니다. 기기 시계로 비교하지 않고, 설정 전체를 통째로 덮어쓰지 않습니다.
  - 이 기기 설정은 로그인 계정(저장소의 accountKey — Microsoft는 homeAccountId, Google은 `google:<sub>`)에 묶습니다. 다른 계정으로 로그인하면 올리지 않고 버립니다.
  - 로그아웃 때 이 기기에서만 지우는 것(`clearAIKeys`)은 올리지 않아, 다시 로그인하면 OneDrive 값이 돌아옵니다.
- AI가 고른 결제수단·카테고리는 DB 목록과 대조해 검증합니다. 목록에 없으면 버립니다.
- **AI 입력의 분류는 원문(사진·사용자가 쓴 글)을 읽은 AI의 판단이 먼저입니다. 예전 기록이 있다고 앱이 덮어쓰지 않습니다.** (사용자 결정, I-062)
  - 예전 기록(입력 습관)은 AI에게 판단 근거로 보냅니다 — 많이 쓴 것(`PATTERN_LIMIT`), 세부카테고리마다 자주 적은 것(`categoryExamples`, I-064), 말로 입력·AI 명령·사진 설명은 글에 나온 이름의 기록도(`relatedPatterns`, 분류할 때 `promptText`로 같은 글을 넘김). AI가 본 습관인지(`habitShownToAI`)는 이 셋을 모두 봅니다.
  - 사진에 사용자가 쓴 설명(AI 입력 상자의 글·덧붙인 설명, 공유받은 사진은 본문만 — 제목은 보내는 앱이 붙인 이름)은 사진과 같은 원문입니다. 설명은 금액·건수를 바꿀 수 있어(반반·일부만) 설명이 있으면 바로 넣지 않고, 사진 화면에서 다시 찍기·다른 사진·붙여넣기로 바꾼 사진은 설명을 이어받습니다. (I-063)
  - 앱이 예전 기록으로 정하는 것은 AI가 못 골랐거나 그 기록을 보지 못했을 때뿐이고(`categoryGuess` — 바로 넣지 않음), 고르지 않은 후보(예전 기록·AI 추천·AI가 헷갈릴 때 준 2순위)는 화면에 '이걸로'로 보입니다(`classify`의 `alternatives`). AI가 2순위를 줬으면 바로 넣지 않습니다.
  - 예외: 가게 이름만 주는 카드 문자·카드 명세서 대조는 산 것을 알 수 없어 같은 가게의 예전 기록이 판단입니다(`NAMES_ONLY_SOURCES`).
  - 간편결제 이름(네이버페이 등, `isPaymentGateway`)은 가게가 아닙니다 — 그 이름으로 예전 기록을 찾지 않고, 글에 나온 그 이름으로 예전 기록을 더 보내거나 세부카테고리 예로 보내지 않습니다('네이버페이 taptap'은 다른 가게, 그 이름뿐이면 그 간편결제로 적은 기록만 — 같은 표기 먼저). 간편결제로 냈는데 카드가 사진에 없으면 결제수단을 짐작하지 않고 비워 묻습니다(`unseenCard` — 입력 창에 채울 때도 앞의 카드·자동 결제수단으로 채우지 않음). (B-099)
  - AI 지시문(SYSTEM·칸 설명)에 '입력 습관을 우선'하라고 쓰지 않습니다 — AI가 습관을 따르면 앱도 막을 수 없습니다.
  - 세부내역은 원문이 가게 이름만 말했을 때만 예전 표기로 바꿉니다 — 사진에서 AI가 세부내역에 산 것을 적었으면(간편결제 주문 화면, 사용자 설명이 있고 품목 이름 안의 낱말) 그것이 원문입니다(B-099). 예전 세부내역 찾기는 낱말 첫머리부터 맞을 때만입니다('오메가3'의 '메가'는 아님, B-097).
- **AI 호출 규칙 (aiClient.js):**
  - Claude 요청에는 `tool_choice: {type:'auto', disable_parallel_tool_use:true}`만 씁니다. 강제 도구 호출(`tool`/`any`)과 temperature·top_p는 보내지 않습니다. Sonnet·Opus 5.5는 400을 냅니다. (B-072)
  - AI 결과는 `usableResult`로 스키마 모양을 검사한 뒤에만 씁니다. (B-077)
  - AI 요청은 `analyzeWithAI`(안의 `request`)로만 보냅니다. 휴대폰에서 화면이 가려진 사이 끊긴 요청은 돌아와서 다시 보내고, 분석하는 동안 화면 꺼짐을 막습니다(`pageVisibility`·`wakeLock`). 직접 `fetch`하면 이 처리가 빠집니다. (I-023)
  - 혼잡(503·529)과 Gemini의 모델별 한도(429 — 하루·분당·무료 0, `perModel`) 때만 다른 모델로 바꾸고, 더 비싼 모델로는 바꾸지 않습니다. OpenAI 호환 공급자는 모델을 바꾸지 않습니다. (B-073, B-075, B-076, B-103)
  - 공급자는 `PROVIDERS` 한 곳에 둡니다. GPT·Grok·DeepSeek·OpenRouter는 OpenAI 호환 Chat Completions 하나(`callCompatible`)로 부르고, 공급자마다 다른 것(주소·JSON 형식 `json`·출력 상한 칸 이름·읽는 파일 `reads`·결제 안내)은 `PROVIDERS`의 값으로만 나눕니다. 새 공급자도 여기에 한 항목을 더합니다(설정 동기화·설정 화면은 목록을 따라갑니다). (I-074)
  - 회사·모델마다 받는 칸이 다른 옵션(출력 상한 이름·범위, `response_format`, Gemini `thinkingConfig`)은 `sendWithOptions`로 보내, 400·422면 오류 글이 말한 칸(모르면 전부)을 빼고 한 번 더 보내고 그 모델에는 앱을 연 동안 처음부터 뺍니다. 보낸 내용이 모델이 읽을 양을 넘은 400(context length 등)은 내용 오류(`INPUT_TOO_LONG`)로 보고 다시 보내지 않습니다. temperature·reasoning_effort는 OpenAI 호환 공급자에 보내지 않습니다. (I-074)
  - 고른 AI가 읽지 못하는 파일(`unreadableFiles` — DeepSeek PDF·flash 아닌 모델의 사진, Grok PDF)은 보내지 않습니다. 예비 AI(`ai.backup`)는 사용자가 설정에서 정했을 때만 쓰고, 키 오류·인터넷 문제·보낸 내용 문제·AI가 되묻는 말은 넘기지 않습니다. (I-074)
  - 다른 모델·예비 AI가 대신 답했다는 안내는 `onProgress`의 info로 받아 `fallbackNote(info, '읽었습니다')`로 보여 줍니다(화면에서 문구를 따로 만들지 않음). 실패는 `analyzeWithAI`가 오류 기록(문제 알리기)에 AI·모델·상태 코드와 함께 남깁니다. (B-103)
- AI에게 보내는 가계부 정보는 결제수단·카테고리 목록과 입력 습관처럼 필요한 범위로 제한합니다.
  - 예외는 가계부에 물어보기(`askAI`)입니다 — 사용자가 허용한 기기에서만, 질문에 답하려고 AI가 찾은 기록(거래·잔액 포함)을 보냅니다. 다른 AI 기능에서 이 자료(`askData`)를 쓰지 않습니다. (사용자 결정, I-082)
  - 새 표·칸을 만들면 물어서 답할 만한 것은 `askData`의 `TABLES`에 더하고(앱의 셈으로 풀어서), 보내면 안 되는 것은 넣지 않습니다. 보내는 종류가 늘면 `AskAccessInfo`의 안내와 `privacy.html`도 고칩니다.

## 8. 버그 기록 — docs/BUGS.md

버그를 찾거나 고치면 `docs/BUGS.md`에 기록합니다.
- **번호:** 버그는 `B-xxx`, 개선은 `I-xxx`입니다. 파일 상단의 "다음 번호"를 쓰고, 번호는 재사용하지 않습니다.
- **항목 키:** `상태 / 심각도 / 영역 / 문제 / 원인 / 해결 / 파일`이고, 문제·원인·해결은 **각 1줄**입니다.
- **갱신:** 상태가 바뀌면 요약표와 상세 항목을 둘 다 고칩니다.

## 9. 테스트와 검증

- dbManager·changeLog·formulaEvaluator 같은 로직을 바꾸면 `src/services/__tests__/`에 테스트를 추가합니다.
  - 테스트는 Vitest입니다. `describe/test/expect/vi`는 전역으로 씁니다.
  - sql.js는 Node에서 바로 돌아갑니다(기본 환경 node).
  - 화면 테스트는 파일 맨 위에 `@vitest-environment jsdom`을 두고 `react`의 `act`를 씁니다. 예: `src/components/TransactionForm/__tests__/`
  - App을 그리는 테스트는 `beforeAll`에서 `await preloadScreens()`를, 입력 창의 AI 입력을 쓰는 테스트는 `await AIEntry.preload()`(`AIEntry/lazyAIEntry`)를 합니다 — 나눈 화면이 기다림 없이 그려지게. (I-033)
  - 카드 대조(cardStatement.js)를 고치면 무작위 테스트를 큰 표본으로도 돌려 봅니다. 예: `CARD_PROPERTY_N=1000`, `CARD_REFUND_N=1000`
    - 확인할 것: 조용한 오류(합계가 틀린데 화면에 확인거리 없음) 0, 해로운 권장 0, 평범한 달 "모두 맞습니다" 비율 유지
    - 본질적으로 모호한 경우는 테스트 머리말의 제외 목록에 이유를 적습니다. (B-079~B-087)
- 커밋 전에 아래를 확인합니다.
  - `npm test`: 전부 통과 (반복 실행은 `npm run test:watch`)
  - `npm run lint`: 경고 0
  - `npm run build`: 성공 (결과는 `build/`)
- **빌드 환경 (Vite)**
  - JSX는 `.js` 파일에 그대로 씁니다. vite.config.mjs가 처리합니다.
  - 환경값은 `import.meta.env`를 씁니다. `process.env`는 브라우저에 없습니다.
  - 개발 서버는 3000번 고정입니다. Azure 앱 등록의 리디렉션 주소와 맞추기 위해서입니다.
  - 배포 설정은 `vercel.json`에 있습니다.
- sql.js WASM은 `scripts/copy-sql-wasm.js`가 `npm start`·`npm run build` 전에 `public/`으로 복사합니다. CDN URL을 쓰지 않습니다. (B-013)

## 10. Git

- 사용자가 "커밋해줘"라고 하면 main에 직접 커밋하고 푸시까지 합니다.
- 여러 AI 세션이 같은 저장소에서 동시에 작업할 수 있습니다.
  - `git add -A`나 `git add .` 대신 내가 바꾼 파일만 지정합니다.
  - 작업을 시작할 때 `git status`로 다른 사람의 미커밋 변경이 있는지 확인합니다.
- 커밋 메시지는 한국어로, 무엇을 왜 바꿨는지 요약합니다.
