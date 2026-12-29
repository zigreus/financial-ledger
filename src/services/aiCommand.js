/**
 * AI 명령 (I-051) — AI 입력 상자에 무엇이든 말하면 상황에 맞게 처리한다.
 * "어제 스타벅스 지워줘", "넷플릭스 정기지출 17000원으로", "식비 예산 50만원", "이번 달 외식 얼마 썼어?", "어둡게 해 줘",
 * "다음 주 토요일 민수 결혼식 일정 추가해 줘"(I-067)
 *
 * 흐름
 *  1) AI에게 이 가계부의 목록(결제수단·카테고리·입력 습관·정기지출 이름·구성원·선택 기능)과 말한 글을 보내
 *     '할 일' 목록(actions)과 새로 넣을 거래(entries)를 받는다. 거래 내역 자체는 보내지 않는다 —
 *     AI는 "어느 거래인지"를 조건(날짜·가게·금액 등)으로만 말하고, 맞는 거래는 앱이 이 기기에서 찾는다.
 *  2) buildPlan이 할 일마다 목록과 대조해 검증하고, 실제로 무엇이 바뀌는지 화면에 보일 글을 만든다(DB에 쓰지 않는다).
 *     목록에 없는 카테고리·결제수단, 없는 날짜, 잘못된 금액은 그 단계를 막고 이유를 보인다.
 *  3) runPlan이 사용자가 고른 단계를 한 트랜잭션으로 실행하고 되돌리기 기록을 돌려준다. undoPlan이 되돌린다.
 *
 * 바로 하기와 확인받기: 조회·화면 이동·화면 설정·선택 기능·목표·예산·목록 추가·일정 만들기처럼 되돌리기 쉬운 것만 있으면 바로 하고
 * (알림의 '되돌리기'), 거래·정기지출을 고치거나 지우는 것은 맞는 거래를 보여 주고 한 번 누르면 한다 (AGENTS §2.3).
 * 새 거래만 말했으면 이 모듈은 아무것도 하지 않고 기존 말로 입력(textEntry·quickEntry)에 넘긴다.
 *
 * 묻는 말(I-077): "대중교통 몇 번 탔어?"는 tx_query로 읽고, AI가 자리표시({count} 등)로 쓴 답 문장을 이 기기의 거래로 채워 보인다.
 * AI는 거래 내역을 모르므로 숫자를 직접 쓴 답은 받지 않는다(fillQueryAnswer) — 그때는 앱이 만든 문장으로 답한다.
 *
 * 무엇이든 묻기(I-082): 기록을 찾아보고 답하는 것은 askAI가 한다. canAsk면 질문은 할 일 'ask'로 돌려받아 buildPlan이 { ask: true }로 알리고
 * 화면이 넘긴다. tx_query는 다른 할 일과 함께 물었을 때와, 기록을 AI에 보내지 않기로 한 기기에서 쓴다.
 */
import { analyzeWithAI, AIError } from './aiClient';
import {
  buildDataContext, isSuggestionComplete, normalizeName, suggestionToTransaction, DETAIL_SAID_DESCRIPTION, PAYMENT_SAID_DESCRIPTION, PAYMENT_SAID_RULE,
} from './receiptAssistant';
import { buildTextSuggestion } from './textEntry';
import { OPTIONAL_FEATURES } from './optionalFeatures';
import {
  getTransactions, updateTransaction, addTransaction, addedSnapshot, removeAddedTransactions,
  deleteTransactionsForUndo, restoreDeletedTransactions, getSplitGroupTransactions,
  getPaymentMethods, getBudgetCategories, getMemberNames,
  getRecurringTransactions, getRecurringDateMoves, updateRecurringTransaction, addRecurringTransaction,
  deleteRecurringForUndo, restoreDeletedRecurring, deleteRecurringTransaction,
  snapshotMonthlyGoals, restoreMonthlyGoals, changeDefaultMonthlyGoal, setMonthlyGoal, deleteMonthlyGoal,
  getEffectiveMonthlyGoal,
  snapshotCategoryBudgets, restoreCategoryBudgets, setDefaultCategoryBudget, setMonthCategoryBudget,
  isCategoryBudgetEnabled, setCategoryBudgetEnabled,
  addBudgetCategory, addSubCategory, addPaymentMethod, addMember,
  getAllBudgetCategories, getAllSubCategories, getAllPaymentMethods,
  getBudgetCategoryUsage, deleteBudgetCategory, getSubCategoryUsage, deleteSubCategory,
  getPaymentMethodUsage, deletePaymentMethod, getMemberUsage, deleteMember,
  STARTER_NAME_MAX, withTransaction, hasForeignAmount, getDiscountRules, evaluateDiscountRule,
  setRecurringAmountCheckedOn, countCategoryBudgets, getCalendarEvents,
} from './dbManager';
import {
  FONT_SCALES, THEMES, START_TABS, getFontScale, setFontScale, getTheme, setTheme, getStartTab, setStartTab,
  getHideOnOpen, setHideOnOpen, HEADER_CATS, getHeaderCat, setHeaderCat,
} from './displayPrefs';
import { getDeviceMember, setDeviceMember } from './deviceMember';
import { isValidDateStr, todayStr, currentYearMonth, addMonths, ymd } from './dateUtils';
import { s, n, fail, won, onOff, resolveCategoryPath, pathText } from './aiCommandShared';
import { CALENDAR_ACTIONS, calendarPromptLines, sameEvent } from './aiCommandCalendar';
import { LIST_ACTIONS, listPromptLines } from './aiCommandLists';
import { ACCOUNT_ACTIONS, accountPromptLines } from './aiCommandAccounts';
import { SETTING_ACTIONS, settingsPromptLines } from './aiCommandSettings';
import { TRIP_CASH_ACTIONS, tripCashPromptLines } from './aiCommandTripCash';

// ── 말한 글이 '명령'처럼 보이는지 ─────────────────────────────────

// 여행에서 충전해 쓰는 교통카드 이름 (I-076)
const TRANSIT_CARD = '교통\\s*카드|IC\\s*카드|ICOCA|icoca|Suica|SUICA|suica|PASMO|pasmo|이코카|스이카|파스모|티머니|옥토퍼스|이지\\s*카드';

// 새 거래 말고 다른 일을 시키는 말 — 이런 말이 있으면 명령으로 읽는다(새 거래만 있으면 말로 입력에 넘긴다).
// 넓게 잡는다: 거래 추가를 명령으로 잘못 보내도 AI가 새 거래로 돌려주어 말로 입력으로 넘어가지만, 명령을 말로 입력에 보내면 못 알아듣는다.
// 다만 거래를 말할 때 흔히 쓰는 말('추가해 줘', '할인')은 넣지 않는다 — 거래마다 AI를 두 번 부르게 된다
const COMMAND_RE = new RegExp([
  '지워|지우|지운|삭제|없애|빼\\s*줘|수정|고쳐|고치|바꿔|바꾸|변경|옮겨',
  '정기\\s*지출|정기\\s*결제|구독|자동\\s*이체|설정|켜\\s*(줘|기|주)|꺼\\s*(줘|주)|끄기|끄고|목표|예산',
  // 묻는 말(I-077) — "대중교통 몇 번 탔어?", "스타벅스 마지막으로 언제 갔어", "제일 비싼 거 뭐야". 거래를 말할 때 흔한 '얼마 전'·'며칠 전'·'언제나'는 뺀다.
  // '몇 개'처럼 거래에도 쓰는 말이 명령 쪽으로 가도 AI가 새 거래로 돌려주어 말로 입력으로 넘어간다(AI를 한 번 더 부른다)
  '얼마(?!\\s*(전|후|뒤|만에|동안))|합계|평균|몇\\s*(건|번|회|개|곳|군데|차례)|(며칠|몇\\s*일)(?!\\s*(전|후|뒤|만에|동안|째))|언제(?!\\s*(나|든))',
  '(가장|제일)\\s*(많이|자주|비싼|큰|적게|싼)|보여\\s*줘|찾아|[?？]',
  '카테고리|결제\\s*수단|구성원|테마|다크|어둡게|밝게|글씨|화면|열어\\s*줘|가\\s*줘',
  '일정|캘린더|달력|환율',
  // 머리글의 고양이 표정(I-081) — "오냥 표정 웃는 걸로", "고양이 갸웃하게 해 줘". '고양이'만으로는 잡지 않는다 — 사료·병원비는 흔한 거래다
  '표정|(고양이|오냥)\\s*(얼굴|아이콘|웃|활짝|느긋|갸웃|걱정|놀란)',
  // 여행 현금·교통카드(I-076) — "엔화 3만엔 환전 27만원", "ICOCA 2000엔 충전", "현금 인출 2만엔".
  // '충전'만으로는 잡지 않는다 — "전기차 충전 12000원"은 흔한 거래다. 교통카드 이름이나 외화 금액과 함께일 때만
  '환전|인출',
  `(${TRANSIT_CARD}).{0,20}충전|충전.{0,20}(${TRANSIT_CARD})|\\d\\s*(엔|달러|유로|위안|바트|동)(?![가-힣]).{0,20}충전|충전.{0,20}\\d\\s*(엔|달러|유로|위안|바트)(?![가-힣])`,
  // 반복 일정(I-070) — "매주 화요일 수영 넣어 줘", "토요일마다 축구 등록해 줘", "다음 주 수영은 쉬어", "수영은 이번 달까지만".
  // 매주·마다는 일정 만드는 말과 함께일 때만(사이에 금액이 있어도 — "매월 넷플릭스 13500원 추가"는 정기지출로 읽힌다),
  // 또는 숫자 없이 "매주 화요일 수영"만 말했을 때. '등록비'·'등록금'은 거래다
  '반복|(매\\s*(일|주|달|월|년)|마다|격주).*?(일정|등록(?!비|금)|넣어|만들어|잡아|추가)|^\\s*(매\\s*(일|주|달|월|년)|격주)[^\\d]*$',
  '음력|휴강|쉬어|빠질|빠져|안\\s*가(요|$|\\s)|까지만|취소',
  // '계좌이체'는 흔한 결제수단 이름이다(첫 실행 기본값) — 그 말로는 명령으로 보지 않는다
  '계좌(?!\\s*이체)|잔액|입금|출금|월급|급여|즐겨\\s*찾기|할인\\s*(율|률|규칙)|숨겨|숨기|다시\\s*보이|보이게|연말\\s*정산|기본\\s*계좌|이\\s*기기|가려\\s*줘|가리기',
].join('|'));

// 할 일 모듈의 것 — { auto, help, plan, run, undo } (aiCommandShared 머리말, I-068)
const MORE_ACTIONS = { ...CALENDAR_ACTIONS, ...LIST_ACTIONS, ...ACCOUNT_ACTIONS, ...SETTING_ACTIONS, ...TRIP_CASH_ACTIONS };

/** 거래 추가 말고 다른 일을 시키는 글인지 (카드 문자는 먼저 걸러진다) */
export function looksLikeCommand(text) {
  return COMMAND_RE.test(String(text || ''));
}

// ── AI에게 보내는 것 ───────────────────────────────────────────────

export const ACTION_TYPES = [
  'tx_update', 'tx_delete', 'tx_query',
  'recurring_add', 'recurring_update', 'recurring_delete',
  'goal', 'budget', 'feature', 'display',
  'add_category', 'add_sub_category', 'add_payment_method', 'add_member',
  ...Object.keys(MORE_ACTIONS), 'open', 'unsupported',
];

/** 질문만 한 글 — 이 모듈이 하지 않고 가계부에 물어보기(askAI)로 넘긴다 (I-082) */
const ASK = 'ask';

export const SCREENS = [
  { key: 'list', label: '거래내역' },
  { key: 'summary', label: '요약' },
  { key: 'calendar', label: '캘린더' },
  { key: 'account', label: '계좌' },
  { key: 'settings', label: '설정' },
  { key: 'recurring', label: '정기지출 설정' },
  { key: 'budget', label: '예산 설정' },
  { key: 'features', label: '선택 기능 설정' },
];

const str = d => ({ type: 'string', description: d });
const num = d => ({ type: 'number', description: d });

// 조회의 답에 쓰는 자리표시 (I-077) — 이름: AI에게 보이는 뜻. 값은 queryValues가 이 기기의 거래로 채운다
const ANSWER_FIELDS = {
  count: '건수(숫자만, 예: 7)',
  total: '순지출 합계(원까지)',
  avg: '한 건 평균(원까지)',
  max: '가장 큰 한 건(이름과 금액)',
  first: '처음 날짜(○월 ○일)',
  last: '가장 최근 날짜(○월 ○일)',
  days: '거래가 있는 날 수(숫자만)',
  top_category: '가장 많이 쓴 카테고리(이름과 금액)',
  top_place: '가장 자주 적은 곳(이름과 횟수)',
};
const ANSWER_HELP = Object.entries(ANSWER_FIELDS).map(([k, v]) => `{${k}} ${v}`).join(', ');

const ENTRY_SCHEMA = {
  type: 'object',
  properties: {
    date: str('YYYY-MM-DD. 날짜 말이 없으면 빈 문자열'),
    merchant: str('가게·장소 이름. 없으면 빈 문자열'),
    detail: str(DETAIL_SAID_DESCRIPTION),
    amount: num('금액 숫자, 모르면 0'),
    currency: str('ISO 통화 코드, 원화면 KRW'),
    krw_amount: num('외화 결제의 원화 금액을 말했으면 그 값, 아니면 0'),
    payment_method: str('결제수단 목록 중 하나, 모르면 "모름"'),
    payment_mentioned: { type: 'boolean', description: '사용자가 결제수단을 직접 말했으면 true' },
    payment_said: str(PAYMENT_SAID_DESCRIPTION),
    category: str('"카테고리 > 세부카테고리" 목록 중 하나, 모르면 "모름"'),
  },
  required: ['date', 'merchant', 'detail', 'amount', 'currency', 'krw_amount', 'payment_method', 'payment_mentioned', 'payment_said', 'category'],
};

const commandSchema = types => ({
  type: 'object',
  properties: {
    actions: {
      type: 'array',
      description: '새 거래 추가가 아닌 할 일들 (말한 순서대로). 없으면 빈 배열',
      items: {
        type: 'object',
        properties: {
          type: str(`할 일 종류: ${types.join(' | ')}`),
          summary: str('이 할 일을 한국어 한 문장으로 (예: "어제 스타벅스 거래를 지웁니다")'),
          target: {
            type: 'object',
            description: '어느 거래·정기지출인지 — 거래는 조건으로 찾는다(앱이 맞는 거래를 찾는다). 쓰지 않는 칸은 빈 문자열·0',
            properties: {
              date_from: str('YYYY-MM-DD, 하루면 date_to와 같게. 없으면 빈 문자열'),
              date_to: str('YYYY-MM-DD. 없으면 빈 문자열'),
              keyword: str('세부내역·가게 이름에 들어간 말. 없으면 빈 문자열'),
              amount: num('그 거래의 금액(바꾸기 전), 모르면 0'),
              category: str('카테고리 이름(세부카테고리 말고). 없으면 빈 문자열'),
              sub_category: str('세부카테고리 이름. 없으면 빈 문자열'),
              payment_method: str('결제수단 이름. 없으면 빈 문자열'),
              member: str('구성원 이름. 없으면 빈 문자열'),
              which: str('all(맞는 것 모두) | latest(날짜가 가장 최근인 하나) | last_added(가장 최근에 입력한 하나 — "방금 넣은 것")'),
              recurring_id: num('정기지출이면 정기지출 목록의 번호, 아니면 0'),
              // 아래는 쓰는 할 일에서만 채운다(I-068) — 필수로 두지 않아 다른 할 일의 답이 길어지지 않게
              event_id: num('일정 목록의 번호 — 일정을 고치는 할 일, 또는 그 일정의 거래를 찾을 때. 아니면 0'),
              account_id: num('계좌를 고르는 할 일이면 계좌 번호, 아니면 0'),
              item_id: num('고정 입출금·즐겨찾기를 고르는 할 일이면 그 번호, 아니면 0'),
            },
            required: ['date_from', 'date_to', 'keyword', 'amount', 'category', 'sub_category', 'payment_method', 'member', 'which', 'recurring_id'],
          },
          changes: {
            type: 'object',
            description: '바꿀 값·새로 만들 값. 바꾸지 않는 칸은 빈 문자열·0',
            properties: {
              date: str('새 날짜 YYYY-MM-DD (일정은 시작일)'),
              date_to: str('일정의 끝나는 날 YYYY-MM-DD — 하루짜리면 빈 문자열'),
              amount: num('새 금액(원). 목표·예산·정기지출·고정 입출금·계좌 입출금 금액도 여기'),
              detail: str('새 세부내역 (계좌 입출금은 내용)'),
              category: str('새 "카테고리 > 세부카테고리" (목록 표기 그대로)'),
              payment_method: str('새 결제수단 (목록 표기 그대로)'),
              member: str('새 구성원 이름, 비우려면 "없음"'),
              day_of_month: num('정기지출·고정 입출금의 날 1~31, 말일이면 31, 모르면 0'),
              month_of_year: num('매년 결제하는 정기지출이면 그 달 1~12, 매월이면 0'),
              event_id: num('tx_update로 거래를 넣을 일정 번호, 일정에서 빼려면 -1, 그대로면 0'),
              discount: num('tx_update의 새 할인 금액(원), 할인을 없애려면 -1, 그대로면 0'),
              rate: num('여행 일정의 환율 — 외화 1단위의 원화 (엔화 100엔=950원이면 9.5), 모르면 0'),
              foreign_amount: num('환전해 받은 외화·교통카드에 충전한 금액 (3만엔이면 30000), 아니면 0'),
              percent: num('할인 규칙의 할인율(%) — 1% 할인이면 1'),
              min_amount: num('할인 규칙의 최소 결제 금액(원) — "1만원 이상"이면 10000, 없으면 0'),
              balance: str('계좌의 지금 잔액(원, 숫자만) — 잔액을 말하지 않았으면 반드시 빈 문자열(0이 아니다)'),
              threshold: num('계좌 위험 금액(원) — 없애려면 -1, 그대로면 0'),
              repeat: str('일정의 반복 — RRULE 값(FREQ=DAILY|WEEKLY|MONTHLY|YEARLY;INTERVAL=n;BYDAY=MO,WE 또는 3WE·-1FR;BYMONTHDAY=15 또는 -1;BYMONTH=5;UNTIL=YYYYMMDD 또는 COUNT=n, 음력 매년은 FREQ=YEARLY;RSCALE=KOREAN), 반복을 없애려면 NONE, 반복을 말하지 않았으면 빈 문자열'),
            },
            required: ['date', 'date_to', 'amount', 'detail', 'category', 'payment_method', 'member', 'day_of_month', 'month_of_year'],
          },
          setting: {
            type: 'object',
            description: '설정·목록·화면에 쓰는 값. 쓰지 않는 칸은 빈 문자열',
            properties: {
              key: str('할 일마다 정한 키 (선택 기능 키, 화면 설정 키, 화면 키, 일정 유형 키, 목록 종류, 가계부 설정 키 등 — 할 일 종류 설명 참고)'),
              value: str('할 일마다 정한 값 (on | off, 고를 값의 키, 새 이름, 통화, income | expense 등), goal·budget을 없애려면 "해제"'),
              month: str('goal·budget을 그 달만 바꾸면 YYYY-MM, 늘 쓰는 값이면 빈 문자열'),
              name: str('새로 만들 이름, 또는 고칠 목록 항목의 지금 이름 (할인 규칙은 세부내역 조건 — 조건이 없으면 빈 문자열)'),
              parent: str('세부카테고리의 카테고리 이름 (event_add는 나라 이름)'),
            },
            required: ['key', 'value', 'month', 'name', 'parent'],
          },
          // 조회의 답(I-077) — AI는 거래 내역을 모르므로 숫자 자리는 앱이 이 기기에서 채운다. 필수로 두지 않아 다른 할 일의 답이 길어지지 않게
          answer: str(`tx_query일 때만: 질문에 답하는 자연스러운 한두 문장(존댓말). 숫자·금액·날짜는 직접 쓰지 말고 자리표시로 — ${ANSWER_HELP}. 다른 할 일이면 빈 문자열`),
        },
        required: ['type', 'summary', 'target', 'changes', 'setting'],
      },
    },
    entries: {
      type: 'array',
      description: '새로 넣을 거래(지출) — 없으면 빈 배열',
      items: ENTRY_SCHEMA,
    },
    reply: str('할 일을 하나도 정할 수 없을 때 되묻거나 안내하는 한 문장, 정했으면 빈 문자열'),
  },
  required: ['actions', 'entries', 'reply'],
});

const SYSTEM = [
  '당신은 한국 가계부 앱의 비서입니다.',
  '사용자가 말한 요청을 앱이 실행할 수 있는 할 일 목록으로 바꿉니다.',
  '앱은 할 일을 사용자에게 보여 주고 실행합니다. 말에 없는 사실은 지어내지 않고, 이름은 주어진 목록의 표기 그대로 씁니다.',
].join(' ');

const dayLabel = d => (Number(d) === 0 || Number(d) >= 31 ? '말일' : `${Number(d)}일`);
const recurringLabel = r => `${r.detail || r.sub_category || r.budget_category} ${won(r.amount)} ${r.frequency === 'annual' ? `매년 ${r.month_of_year}월 ` : '매월 '}${dayLabel(r.day_of_month)} · ${r.payment_method}`;

/**
 * AI에게 보낼 지시문 — 목록·입력 습관(말로 입력과 같은 범위)에 정기지출 이름·구성원·선택 기능, 일정·계좌(이름만)·즐겨찾기 이름·
 * 가계부 설정을 더한다. 거래 내역·잔액·금액은 보내지 않는다.
 * canAsk: 질문을 가계부에 물어보기로 넘길 수 있는지 (I-082)
 */
export function buildCommandPrompt(db, text, today = todayStr(), { canAsk = false } = {}) {
  const recurring = getRecurringTransactions(db);
  const members = getMemberNames(db);
  const lines = [
    buildDataContext(db, today, { text }).text,
    '',
    '[정기지출 목록 — 번호: 내용]',
    ...(recurring.length ? recurring.map(r => `${r.id}: ${recurringLabel(r)}`) : ['(없음)']),
    '',
    `[구성원] ${members.join(', ') || '(없음)'}`,
    '',
    '[선택 기능 — 키: 이름 (지금)]',
    ...OPTIONAL_FEATURES.map(f => `${f.key}: ${f.label} (${f.isOn(db) ? '켜짐' : '꺼짐'})`),
    '',
    `[이 기기 화면 설정] theme: ${THEMES.map(t => `${t.key}(${t.label})`).join(', ')} / font: ${FONT_SCALES.map(f => `${f.key}(${f.label})`).join(', ')} / start(처음 여는 화면): ${START_TABS.map(t => `${t.key}(${t.label})`).join(', ')} / member(이 기기 사용자): 구성원 이름 또는 없음 / hide(열 때 화면 가리기): on, off / cat(왼쪽 위 오냥 고양이 표정·아이콘): ${HEADER_CATS.map(c => `${c.key}(${c.label})`).join(', ')}`,
    `[화면 키] ${SCREENS.map(x => `${x.key}(${x.label})`).join(', ')}`,
    ...settingsPromptLines(db),
    '',
    ...calendarPromptLines(db, today),
    ...tripCashPromptLines(db, today),
    '',
    ...accountPromptLines(db),
    '',
    ...listPromptLines(db),
    '',
    '[할 일 종류]',
    '- tx_update: 거래 고치기 (target으로 찾고 changes에 바꿀 값 — 일정에 넣거나 빼기는 changes.event_id, 할인은 changes.discount)',
    '- tx_delete: 거래 지우기 (target으로 찾는다)',
    '- tx_query: 거래 찾아보기·묻기 ("이번 달 외식 얼마 썼어?", "대중교통 몇 번 탔어?", "스타벅스 마지막으로 언제 갔어?", "이번 달 제일 큰 지출 뭐야?") — target에 조건, answer에 자리표시로 쓴 답',
    ...(canAsk ? ['- ask: 질문·분석·조언만 부탁한 글 — 앱이 기록을 찾아보고 따로 답한다 (다른 칸은 비운다)'] : []),
    '- recurring_add: 정기지출 새로 만들기 (changes에 detail·amount·category·payment_method·day_of_month·month_of_year)',
    '- recurring_update / recurring_delete: 정기지출 고치기·지우기 (target.recurring_id는 정기지출 목록의 번호)',
    '- goal: 월 목표금액 (changes.amount, setting.month — 비우면 늘 쓰는 목표, 없애려면 setting.value "해제")',
    '- budget: 카테고리 예산 (target.category, changes.amount, setting.month, 없애려면 setting.value "해제")',
    '- feature: 선택 기능 켜고 끄기 (setting.key, setting.value on|off)',
    '- display: 이 기기 화면 설정 (setting.key theme | font | start | member | hide | cat, setting.value)',
    '- add_category / add_sub_category / add_payment_method / add_member: 목록에 새 이름 (setting.name, 세부카테고리는 setting.parent)',
    ...Object.values(MORE_ACTIONS).map(h => h.help),
    '- open: 화면 열기 (setting.key 화면 키)',
    '- unsupported: 앱이 할 수 없는 요청 — summary에 무엇을 못 하는지 (예: 순서 바꾸기, 여행 일행 정산, 가져오기·내보내기·백업, 공유, AI 키·AI 고르기(예비 AI 포함)·가계부 질문에 AI가 답하기 켜고 끄기, 로그아웃은 화면에서)',
    '',
    '[규칙]',
    '- 새 지출을 기록하라는 말은 actions가 아니라 entries에 넣는다 (금액·결제수단을 몰라도 넣는다 — 계좌이체로 낸 돈도 지출이다). 계좌 내역에 입금·출금을 적어 달라고 콕 집어 말할 때만 account_tx_add.',
    '- 바꾸지 않는 칸은 비워 둔다 — 특히 changes.balance는 잔액을 말하지 않았으면 0이 아니라 빈 문자열, setting.value는 고를 값을 말하지 않았으면 빈 문자열.',
    '- 여행 중 환전·현금 출금(trip_cash_add)과 교통카드 충전(trip_card_charge)은 지출이 아니라 지갑으로 옮긴 것이라 entries에 넣지 않는다. 그 카드로 낸 교통비는 entries(결제수단은 그 카드 이름). 여행과 상관없이 평소처럼 교통카드 충전을 지출로 적는 말은 entries.',
    '- event_add는 일정을 만들어(추가해·등록해·넣어) 달라고 할 때만 쓴다. 일정에서 쓴 돈("엄마 생신 케이크 3만원", "여행 일정에 숙소 20만원")은 entries에만 넣고 일정을 만들지 않는다.',
    '- 반복 일정 만들기(event_add): "매주 화요일 수영", "매월 셋째 주 토요일 모임"은 changes.repeat에 RRULE(BYDAY·BYMONTHDAY·BYMONTH를 말한 대로)을, changes.date에 오늘 이후 첫 반복 날을 적는다. 음력은 FREQ=YEARLY;RSCALE=KOREAN;BYMONTH=음력 달;BYMONTHDAY=음력 날 ("음력 3월 5일 아빠 생신").',
    '- 반복 일정 고치기: 한 날만 빼면 event_skip. 반복을 바꾸면 event_update의 changes.repeat에 [반복 일정]의 RRULE을 고친 전체를 적고 날짜 칸은 비운다. 끝내면("이번 달까지만", "그만") COUNT 대신 UNTIL=마지막 날. 반복을 아예 없애 하루 일정으로 할 때만 NONE.',
    '- 일정·계좌·고정 입출금·즐겨찾기·정기지출은 위 목록의 번호로 고른다. 목록에 없으면 지어내지 말고 reply에 되묻는다.',
    '- 한 요청에 여러 가지가 있으면 할 일을 여러 개로 나눈다 ("식비 숨기고 외식으로 이름 바꿔" → list_hide와 list_rename).',
    PAYMENT_SAID_RULE,
    '- 날짜는 오늘 기준으로 계산한다: 어제, 지난주 금요일, 이번 달(1일~오늘), 지난달(그 달 1일~말일).',
    '- 일정 날짜도 오늘 기준으로 계산한다: 다음 주 토요일, 12월 24일부터 27일까지, "20일부터 2박 3일"(끝나는 날 22일). 해를 말하지 않은 날짜는 오늘 이후 가장 가까운 그 날짜. 날짜를 말하지 않았으면 비운다(날짜 미정 일정).',
    '- "방금 넣은 것"은 which=last_added, "가장 최근 스타벅스"는 which=latest, 여러 건이면 all.',
    ...(canAsk ? ['- 묻기만 했으면(가계부에 대한 것이든 아니든) actions에 ask 하나만 넣는다. 다른 할 일과 함께 물었을 때만 아래의 tx_query를 쓰고, tx_query로 답할 수 없는 질문이면 그 할 일 옆에 ask를 따로 넣는다.'] : []),
    '- 가계부 기록에 대한 질문(얼마·몇 번·언제·며칠·평균·가장)은 tx_query로 답한다. 횟수는 가계부에 적힌 거래 건수로 센다. 얼마·몇 번처럼 모으는 질문에 기간이 없으면 이번 달, "마지막으로 언제"처럼 찾는 질문은 기간 없이.',
    '- tx_query의 answer는 사람에게 말하듯 자연스럽게, 질문에 바로 답하는 말로 쓴다. 거래 내역은 앱만 알므로 숫자·금액·날짜는 자리표시로만 쓴다 (예: "이번 달 대중교통은 {count}번 탔어요. 모두 {total} 썼어요.", "스타벅스는 {last}에 마지막으로 갔어요."). 자리표시에 없는 수(다른 기간과 견주기, 몇 배, 하루 평균)는 말하지 않는다.',
    '- 금액: 9천원=9000, 1만2천원=12000, 50만원=500000.',
    '- 무엇을 할지 정할 수 없으면 actions·entries를 비우고 reply에 되묻는다. 글로만 답하지 말고 정해진 형식으로 답한다.',
    '',
    '[사용자가 말한 내용]',
    String(text || '').trim(),
  ];
  return lines.join('\n');
}

/**
 * 말한 글을 AI로 읽는다 — { actions, entries, reply } (모양을 바로잡은 것).
 * 할 일·새 거래가 하나도 없고 되묻는 말도 없으면 기본 질문을 reply로 둔다.
 */
export async function parseCommand({ db, ai, text, signal, onProgress, today = todayStr(), canAsk = false }) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new AIError('할 일을 적어 주세요', 'parse');
  const raw = await analyzeWithAI({
    ai, system: SYSTEM, prompt: buildCommandPrompt(db, trimmed, today, { canAsk }),
    schema: commandSchema(canAsk ? [...ACTION_TYPES, ASK] : ACTION_TYPES),
    toolName: 'plan_actions', description: '사용자의 요청을 가계부 앱의 할 일 목록으로 정리한다', signal, onProgress,
  });
  const actions = (Array.isArray(raw?.actions) ? raw.actions : []).filter(a => a && typeof a === 'object').slice(0, 10);
  const entries = (Array.isArray(raw?.entries) ? raw.entries : []).filter(e => e && typeof e === 'object').slice(0, 20);
  let reply = typeof raw?.reply === 'string' ? raw.reply.trim().slice(0, 300) : '';
  if (!actions.length && !entries.length && !reply) reply = '무엇을 할지 알아듣지 못했어요 — 조금 더 자세히 말해 주세요';
  // text: 새 거래에 AI가 짚은 결제수단 표현이 정말 글에 있는지 볼 때 쓴다 (buildPlan, B-096)
  return { actions, entries, reply, text: trimmed };
}

// ── 계획: 할 일마다 검증하고 화면에 보일 글을 만든다 (DB에 쓰지 않음) ─────────

// 바로 해도 되는 것 — 되돌리기 쉽고 거래를 바꾸지 않는다
const AUTO_KINDS = new Set([
  'tx_query', 'open', 'display', 'feature', 'goal', 'budget',
  'add_category', 'add_sub_category', 'add_payment_method', 'add_member',
  ...Object.keys(MORE_ACTIONS).filter(k => MORE_ACTIONS[k].auto),
]);
const MAX_TARGETS = 100;
const LIST_LIMIT = 8;

const txLine = t => `${t.date.slice(5).replace('-', '/')} ${t.detail || t.sub_category || t.budget_category} ${won(t.amount - (t.discount_amount || 0))} · ${t.payment_method}${t.member ? ` · ${t.member}` : ''}`;
const listLines = rows => [
  ...rows.slice(0, LIST_LIMIT).map(txLine),
  ...(rows.length > LIST_LIMIT ? [`… 외 ${rows.length - LIST_LIMIT}건`] : []),
];

/** 거래를 고를 조건 → { rows } | { error } (현금 정리 행은 빼고, 날짜 최신순) */
export function findTargetTransactions(db, target = {}, today = todayStr()) {
  const filters = {};
  const crit = [];
  const from = s(target.date_from);
  const to = s(target.date_to) || from;
  if (from || to) {
    if ((from && !isValidDateStr(from)) || (to && !isValidDateStr(to))) return { error: `날짜(${from || to})를 알 수 없어요` };
    if (from && to && to < from) return { error: '끝 날짜가 시작 날짜보다 앞이에요' };
    if (from) filters.dateFrom = from;
    if (to) filters.dateTo = to;
    crit.push('date');
  }
  const category = s(target.category);
  if (category) {
    if (!getBudgetCategories(db).includes(category)) return { error: `'${category}' 카테고리가 없어요` };
    filters.budget_category = category;
    crit.push('category');
  }
  const method = s(target.payment_method);
  if (method) {
    if (!getPaymentMethods(db).includes(method)) return { error: `'${method}' 결제수단이 없어요` };
    filters.payment_method = method;
    crit.push('payment');
  }
  const member = s(target.member);
  if (member) {
    if (!getMemberNames(db).includes(member)) return { error: `'${member}' 구성원이 없어요` };
    filters.member = member;
    crit.push('member');
  }
  const sub = s(target.sub_category);
  const keyword = normalizeName(target.keyword);
  const amount = Math.round(n(target.amount));
  // 그 일정의 거래 ("제주 여행에 얼마 썼어?", I-068) — 숨긴 일정도 (거래는 남아 있다)
  const eventId = Math.round(n(target.event_id));
  if (eventId > 0) {
    if (!getCalendarEvents(db, { includeHidden: true }).some(ev => ev.id === eventId)) return { error: '그 일정을 찾지 못했어요' };
    crit.push('event');
  }
  if (sub) crit.push('sub');
  if (keyword) crit.push('keyword');
  if (amount > 0) crit.push('amount');
  const which = ['latest', 'last_added'].includes(s(target.which)) ? s(target.which) : 'all';
  if (!crit.length && which !== 'last_added') return { error: '어떤 거래인지 알 수 없어요 — 날짜·가게·금액을 함께 말해 주세요' };

  let rows = getTransactions(db, filters).filter(t => !t.is_cash_adjustment);
  if (eventId > 0) rows = rows.filter(t => Number(t.event_id) === eventId);
  if (sub) rows = rows.filter(t => (t.sub_category || '') === sub);
  if (keyword) {
    rows = rows.filter(t => normalizeName(`${t.detail || ''}${t.sub_category || ''}`).includes(keyword)
      || normalizeName(t.detail).includes(keyword));
  }
  if (amount > 0) rows = rows.filter(t => Number(t.amount) === amount || Number(t.amount) - Number(t.discount_amount || 0) === amount);
  // 가장 최근 = 오늘까지 중 가장 최근 — 미리 등록된 다음 달 정기지출을 고르지 않게. 앞날짜만 있으면 그중 가장 가까운 것
  if (which === 'latest') {
    const past = rows.find(t => t.date <= today);
    rows = past ? [past] : rows.slice(-1);
  }
  if (which === 'last_added') rows = rows.length ? [rows.reduce((a, b) => (b.id > a.id ? b : a))] : [];
  return { rows };
}

/** 거래 행을 updateTransaction에 넘길 모양으로 (외화는 객체로) */
function txData(row) {
  let foreign = {};
  try { foreign = row.foreign_amounts ? JSON.parse(row.foreign_amounts) || {} : {}; } catch (e) { foreign = {}; }
  return {
    payment_method: row.payment_method, date: row.date, budget_category: row.budget_category,
    sub_category: row.sub_category || '', detail: row.detail || '', amount: Number(row.amount),
    discount_amount: Number(row.discount_amount || 0), event_id: row.event_id || null,
    foreign_amounts: foreign, split_group_id: row.split_group_id || '', member: row.member || '',
  };
}

const TX_FIELDS = ['payment_method', 'date', 'budget_category', 'sub_category', 'detail', 'amount', 'member'];
const sameTx = (row, data) => TX_FIELDS.every(k => (k === 'amount'
  ? Number(row[k]) === Number(data[k]) : String(row[k] ?? '') === String(data[k] ?? '')));
/** 행이 계획할 때(또는 실행한 뒤) 모습 그대로인지 — 할인·여행·외화·분할까지 본다 (다른 기기와 합쳐 바뀐 행을 옛 값으로 덮지 않게) */
const sameFull = (row, data) => !!row && sameTx(row, data)
  && Number(row.discount_amount || 0) === Number(data.discount_amount || 0)
  && String(row.event_id || '') === String(data.event_id || '')
  && String(row.split_group_id || '') === String(data.split_group_id || '')
  && JSON.stringify(txData(row).foreign_amounts) === JSON.stringify(data.foreign_amounts || {});
const rowById = (db, id, date) => getTransactions(db, { dateFrom: date, dateTo: date }).find(t => t.id === id) || null;
/** 그 번호의 행(날짜를 모르면 전체에서) */
const rowByIdAny = (db, id) => getTransactions(db).find(t => t.id === id) || null;

/** 거래 고칠 값 → { changes, labels } | { error } */
function txChanges(db, c = {}) {
  const changes = {};
  const labels = [];
  const date = s(c.date);
  if (date) {
    if (!isValidDateStr(date)) return { error: `날짜(${date})를 알 수 없어요` };
    changes.date = date;
    labels.push(`날짜 ${date}`);
  }
  const amount = n(c.amount);
  if (amount) {
    if (!(amount > 0) || !Number.isInteger(amount)) return { error: `금액(${c.amount})을 확인해 주세요` };
    changes.amount = amount;
    labels.push(`금액 ${won(amount)}`);
  }
  const detail = s(c.detail).slice(0, 100);
  if (detail) { changes.detail = detail; labels.push(`내용 '${detail}'`); }
  if (s(c.category) && s(c.category) !== '모름') {
    const path = resolveCategoryPath(db, c.category);
    if (!path) return { error: `'${s(c.category)}' 카테고리가 목록에 없어요` };
    changes.budget_category = path.category;
    changes.sub_category = path.sub;
    labels.push(`분류 ${pathText(path.category, path.sub)}`);
  }
  const method = s(c.payment_method);
  if (method && method !== '모름') {
    if (!getPaymentMethods(db).includes(method)) return { error: `'${method}' 결제수단이 목록에 없어요` };
    changes.payment_method = method;
    labels.push(`결제수단 ${method}`);
  }
  const member = s(c.member);
  if (member) {
    if (member === '없음') { changes.member = ''; labels.push('누가 비우기'); } else {
      if (!getMemberNames(db).includes(member)) return { error: `'${member}' 구성원이 없어요` };
      changes.member = member;
      labels.push(`누가 ${member}`);
    }
  }
  // 일정에 넣기·빼기 (I-068) — 숨긴 일정에는 넣지 않는다(입력 창의 목록과 같게)
  const eventId = Math.round(n(c.event_id));
  if (eventId > 0) {
    const ev = getCalendarEvents(db).find(x => x.id === eventId);
    if (!ev) return { error: '그 일정을 찾지 못했어요' };
    changes.event_id = ev.id;
    labels.push(`일정 '${ev.title}'`);
  } else if (eventId < 0) {
    changes.event_id = null;
    labels.push('일정에서 빼기');
  }
  // 할인을 직접 정하기 — 할인 규칙으로 다시 계산하지 않는다
  const discount = n(c.discount);
  if (discount > 0) {
    if (!Number.isInteger(discount)) return { error: `할인(${c.discount})을 확인해 주세요` };
    changes.discount_amount = discount;
    labels.push(`할인 ${won(discount)}`);
  } else if (discount < 0) {
    changes.discount_amount = 0;
    labels.push('할인 없애기');
  }
  if (!labels.length) return { error: '무엇을 바꿀지 알 수 없어요' };
  return { changes, labels };
}

function planTxUpdate(db, a, step) {
  const found = findTargetTransactions(db, a.target);
  if (found.error) return fail(step, found.error);
  if (!found.rows.length) return fail(step, '맞는 거래가 없어요');
  if (found.rows.length > MAX_TARGETS) return fail(step, `맞는 거래가 ${found.rows.length}건이에요 — 범위를 좁혀 주세요`);
  const ch = txChanges(db, a.changes);
  if (ch.error) return fail(step, ch.error);
  const edits = [];
  const skipped = [];
  found.rows.forEach(row => {
    // 이미 그 값인 일정·할인은 바꿀 것이 아니다 — 찾을 때 쓴 일정 번호를 AI가 changes에도 넣은 경우 등.
    // 바꿀 것으로 두면 외화·분할 거래가 '화면에서'로 빠진다
    const changes = { ...ch.changes };
    if ('event_id' in changes && String(row.event_id || '') === String(changes.event_id || '')) delete changes.event_id;
    if ('discount_amount' in changes && Number(row.discount_amount || 0) === changes.discount_amount) delete changes.discount_amount;
    if (row.split_group_id && (changes.amount || changes.date || changes.payment_method)) {
      skipped.push(`${txLine(row)} — 분할 결제는 거래 화면에서 고쳐 주세요`); return;
    }
    if (changes.amount && (hasForeignAmount(row.foreign_amounts) || row.event_id)) {
      skipped.push(`${txLine(row)} — 외화·여행 거래의 금액은 거래 화면에서 고쳐 주세요`); return;
    }
    // 일정·할인은 분할 결제 묶음이 함께 가져야 하고, 외화 거래의 일정은 그 일정의 통화·환율과 맞아야 해서 화면에서 (I-068)
    if (row.split_group_id && ('event_id' in changes || 'discount_amount' in changes)) {
      skipped.push(`${txLine(row)} — 분할 결제의 일정·할인은 거래 화면에서 고쳐 주세요`); return;
    }
    if ('event_id' in changes && hasForeignAmount(row.foreign_amounts)) {
      skipped.push(`${txLine(row)} — 외화 거래의 일정은 거래 화면에서 바꿔 주세요`); return;
    }
    const setsDiscount = 'discount_amount' in changes;
    const touchesDiscount = !setsDiscount && (changes.amount || changes.payment_method || changes.budget_category);
    // 할인이 있는 거래는 금액·결제수단·분류를 바꾸면 할인을 다시 정해야 한다 — 직접 적은 할인일 수 있어 화면에서 (AGENTS §4)
    if (touchesDiscount && Number(row.discount_amount || 0) > 0) {
      skipped.push(`${txLine(row)} — 할인이 있는 거래는 거래 화면에서 고쳐 주세요`); return;
    }
    const before = txData(row);
    const after = { ...before, ...changes };
    if (setsDiscount && after.discount_amount > after.amount) {
      skipped.push(`${txLine(row)} — 할인이 금액보다 커요`); return;
    }
    if (touchesDiscount) {
      // 할인 없던 거래 — 새 결제수단·분류·금액에 할인 규칙이 있으면 입력 창과 같게 할인을 넣는다
      const auto = evaluateDiscountRule(getDiscountRules(db, after.payment_method), after.budget_category, after.sub_category, after.amount, after.detail);
      if (auto > 0) after.discount_amount = Math.min(auto, after.amount);
    }
    if (sameTx(row, after) && !('event_id' in changes) && !setsDiscount) { skipped.push(`${txLine(row)} — 이미 그 값이에요`); return; }
    edits.push({ id: row.id, before, after });
  });
  if (!edits.length) return fail({ ...step, lines: skipped }, '고칠 수 있는 거래가 없어요');
  return {
    ...step,
    title: `거래 ${edits.length}건 고치기 — ${ch.labels.join(', ')}`,
    lines: listLines(found.rows.filter(r => edits.some(e => e.id === r.id))),
    warnings: skipped,
    data: { edits },
  };
}

function planTxDelete(db, a, step) {
  const found = findTargetTransactions(db, a.target);
  if (found.error) return fail(step, found.error);
  if (!found.rows.length) return fail(step, '맞는 거래가 없어요');
  if (found.rows.length > MAX_TARGETS) return fail(step, `맞는 거래가 ${found.rows.length}건이에요 — 범위를 좁혀 주세요`);
  // 분할 결제는 묶음을 함께 지운다 — 한 몫만 남지 않게
  const ids = new Set();
  const warnings = [];
  found.rows.forEach(row => {
    if (row.split_group_id) {
      const group = getSplitGroupTransactions(db, row.split_group_id);
      if (group.length > 1 && group.some(g => !ids.has(g.id) && g.id !== row.id)) warnings.push(`${txLine(row)} — 분할 결제라 나머지 몫도 함께 지워요`);
      group.forEach(g => ids.add(g.id));
    }
    ids.add(row.id);
  });
  return {
    ...step,
    title: `거래 ${ids.size}건 지우기`,
    lines: listLines(found.rows),
    warnings: [...new Set(warnings)],
    // 지울 때의 모습 — 실행할 때 그새 바뀐(다른 기기와 합쳐 번호가 다른 거래가 된) 행이면 지우지 않는다
    data: { rows: [...ids].map(id => ({ id, ...txData(rowByIdAny(db, id)) })) },
  };
}

// ── 조회의 답 (I-077) ─────────────────────────────────────────────
// AI는 거래 내역을 모른다 — 답 문장은 자리표시({count} 등)로만 받아 이 기기에서 채운다.
// 자리표시가 없거나, 모르는 자리표시·말하지 않은 숫자가 있으면(AI가 지어낸 값일 수 있다) 앱이 만든 문장으로 답한다

const ANSWER_MAX = 200;
const PLACEHOLDER_RE = /\{([a-z_]+)\}/g;
const netOf = t => Number(t.amount) - Number(t.discount_amount || 0);
const txName = t => t.detail || t.sub_category || t.budget_category;

/** '2026-12-03' → '12월 3일' (해가 다르면 '2025년 12월 3일') */
function dateWords(date, today) {
  const md = `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;
  return date.slice(0, 4) === today.slice(0, 4) ? md : `${date.slice(0, 4)}년 ${md}`;
}

/** 그 달의 말일 'YYYY-MM-DD' */
const monthEnd = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return ymd(y, m, new Date(y, m, 0).getDate());
};

/** 찾은 기간을 말로 — 이번 달·지난달·11월·12월 3일·12월 1일~12월 10일·12월 21일까지, 기간이 없으면 오늘까지(capped)·전체 기간 */
function periodWords(from, to, today, capped) {
  if (!from && !to) return capped ? '오늘까지' : '전체 기간';
  if (!from) return `${dateWords(to, today)}까지`;
  if (from === to) return from === today ? '오늘' : dateWords(from, today);
  const ym = from.slice(0, 7);
  if (from && to && from.endsWith('-01') && to.slice(0, 7) === ym && (to === monthEnd(ym) || to === today)) {
    if (ym === today.slice(0, 7)) return '이번 달';
    if (ym === addMonths(today.slice(0, 7), -1)) return '지난달';
    return ym.slice(0, 4) === today.slice(0, 4) ? `${Number(ym.slice(5))}월` : `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
  }
  return `${from ? dateWords(from, today) : ''}~${to ? dateWords(to, today) : ''}`;
}

/**
 * 무엇을 찾았는지 → { basis: '이번 달 · 차량교통비 > 대중교통'(답의 근거로 함께 보인다), words: '이번 달 대중교통'(문장에 넣는 말) }
 */
function queryScope(db, target = {}, today, capped) {
  const from = s(target.date_from);
  const to = s(target.date_to) || from;
  const basis = [periodWords(from, to, today, capped)];
  const words = [...basis];
  const add = (b, w = b) => { basis.push(b); words.push(w); };
  const eventId = Math.round(n(target.event_id));
  const ev = eventId > 0 ? getCalendarEvents(db, { includeHidden: true }).find(x => x.id === eventId) : null;
  if (ev) add(`일정 '${ev.title}'`, `'${ev.title}'`);
  const cat = s(target.category);
  const sub = s(target.sub_category);
  if (cat || sub) add(cat && sub ? pathText(cat, sub) : cat || sub, sub || cat);
  if (s(target.keyword)) add(`'${s(target.keyword)}'`);
  if (s(target.payment_method)) add(s(target.payment_method));
  if (s(target.member)) add(s(target.member));
  // 문장에서는 앞에 — "가장 최근 대중교통 거래는…"
  const pick = { latest: ['가장 최근 것', '가장 최근'], last_added: ['방금 넣은 것', '방금 넣은'] }[s(target.which)];
  if (pick) { basis.push(pick[0]); words.splice(1, 0, pick[1]); }
  // 문장에서는 다른 조건이 있으면 '오늘까지'·'전체 기간'을 빼고 말한다 — "'스타벅스' 거래는 12건…"
  if (words.length > 1 && !from && !to) words.shift();
  return { basis: basis.join(' · '), words: words.join(' ') };
}

/** 많은 순 첫째 — [키, 값] (같으면 먼저 나온 것 — 거래는 최신순이다) */
function topBy(rows, keyOf, valueOf) {
  const m = new Map();
  rows.forEach(t => m.set(keyOf(t), (m.get(keyOf(t)) || 0) + valueOf(t)));
  return [...m.entries()].reduce((a, b) => (b[1] > a[1] ? b : a));
}

/** 자리표시에 채울 값 — 거래가 없으면 건수·합계·날 수만(평균·최근 날짜 같은 것은 없다) */
function queryValues(rows, today) {
  const net = rows.reduce((sum, t) => sum + netOf(t), 0);
  const values = { count: String(rows.length), total: won(net), days: String(new Set(rows.map(t => t.date)).size) };
  if (!rows.length) return values;
  const biggest = rows.reduce((a, b) => (netOf(b) > netOf(a) ? b : a));
  const dates = rows.map(t => t.date).sort();
  // 가장 최근 = 오늘까지 중 — 미리 등록된 다음 달 정기지출을 '마지막으로 간 날'로 말하지 않게
  const past = dates.filter(d => d <= today);
  const [topCat, topCatSum] = topBy(rows, t => t.budget_category, netOf);
  const [topPlace, topPlaceCount] = topBy(rows, txName, () => 1);
  return {
    ...values,
    avg: won(net / rows.length),
    max: `${txName(biggest)} ${won(netOf(biggest))}`,
    first: dateWords(dates[0], today),
    last: dateWords(past.length ? past[past.length - 1] : dates[dates.length - 1], today),
    top_category: `${topCat} ${won(topCatSum)}`,
    top_place: `${topPlace}(${topPlaceCount}번)`,
  };
}

/** 숫자와 바로 뒤의 단위 한 글자 — '10,500원' → '10500원', '03월' → '3월', '7 일' → '7일' */
const numberTokens = text => [...String(text || '').replace(/(\d),(?=\d)/g, '$1').matchAll(/(\d+)\s*([가-힣a-zA-Z]?)/g)]
  .map(m => `${m[1].replace(/^0+(?=\d)/, '')}${m[2]}`);

/** 날짜 'YYYY-MM-DD' → 말할 수 있는 숫자 ['2026년', '11월', '3일'] */
const dateTokens = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s(d));
  return m ? [`${m[1]}년`, `${Number(m[2])}월`, `${Number(m[3])}일`] : [];
};

// 앱이 채우지 않는 수를 말로 쓴 답 — 수 낱말("두 번 더", "만 원 정도"), 하루 평균, 다른 기간과 견주기("지난달보다", "늘었어요").
// 거래 내역을 모르는 AI가 쓴 것이라 맞는지 알 수 없다
const UNCHECKABLE_RE = new RegExp([
  '(^|[^가-힣])(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|서른|마흔|쉰|백|천|만|억)\\s*(번|회|건|개|원|배|곳|군데|차례|명|달|주|해|날|시간)',
  '하루|이틀|사흘|나흘|절반|보다|늘었|줄었|많아졌|적어졌|증가|감소',
].join('|'));

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * AI가 쓴 답(자리표시) → 채운 문장, 쓸 수 없으면 ''.
 * AI가 직접 쓴 숫자는 사용자가 말한 글이나 찾은 조건(기간의 년·월·일, 이름)에 같은 단위로 있는 것만 받고,
 * 수 낱말·견주는 말은 받지 않는다 — 지어낸 수가 답에 섞이지 않게
 */
export function fillQueryAnswer(template, values, { text = '', target = {} } = {}) {
  const t = s(template).slice(0, ANSWER_MAX);
  if (!t) return '';
  const used = [...t.matchAll(PLACEHOLDER_RE)].map(m => m[1]);
  if (!used.length || used.some(k => !hasOwn(values, k))) return '';
  const rest = t.replace(PLACEHOLDER_RE, ' ');
  if (/[{}]/.test(rest) || UNCHECKABLE_RE.test(rest)) return '';
  const allowed = new Set([
    ...numberTokens([text, target.keyword, target.category, target.sub_category, target.payment_method, target.member].join(' ')),
    ...dateTokens(target.date_from), ...dateTokens(target.date_to),
  ]);
  if (numberTokens(rest).some(x => !allowed.has(x))) return '';
  return t.replace(PLACEHOLDER_RE, (_, k) => values[k]);
}

// 한 건만 고른 조회(가장 최근·방금 넣은 것)에 쓸 수 있는 자리표시 — 건수·평균 같은 것은 늘 '1'이라 답이 틀리게 들린다
const SINGLE_FIELDS = ['total', 'max', 'last'];

function planTxQuery(db, a, step, today = todayStr(), ctx = {}) {
  const target = a.target || {};
  const found = findTargetTransactions(db, target, today);
  if (found.error) return fail(step, found.error);
  const single = ['latest', 'last_added'].includes(s(target.which));
  // 기간을 말하지 않은 질문은 오늘까지 — 미리 등록된 앞날짜 정기지출을 '몇 번 냈어'에 세지 않게
  const capped = !single && !s(target.date_from) && !s(target.date_to);
  const rows = capped ? found.rows.filter(t => t.date <= today) : found.rows;
  const all = queryValues(rows, today);
  const values = single ? Object.fromEntries(SINGLE_FIELDS.filter(k => hasOwn(all, k)).map(k => [k, all[k]])) : all;
  const scope = queryScope(db, target, today, capped);
  const top = [...rows.reduce((m, t) => m.set(t.budget_category, (m.get(t.budget_category) || 0) + netOf(t)), new Map()).entries()]
    .sort((x, y) => y[1] - x[1]).slice(0, 3);
  let fallback = `${scope.words} 거래는 없어요.`;
  if (rows.length && single) fallback = `${scope.words} 거래는 ${dateWords(rows[0].date, today)} ${txName(rows[0])} ${won(netOf(rows[0]))}이에요.`;
  else if (rows.length) fallback = `${scope.words} 거래는 ${all.count}건, 모두 ${all.total}이에요.`;
  const answer = fillQueryAnswer(a.answer, values, { text: ctx.text, target }) || fallback;
  return {
    ...step,
    answer,
    // 답의 근거 — 무엇을 찾아 몇 건을 셌는지 (AI가 고른 조건이 맞는지 사용자가 볼 수 있게)
    title: rows.length ? `${scope.basis} — ${all.count}건 · 순지출 ${all.total}` : `${scope.basis} — 맞는 거래가 없어요`,
    lines: [
      ...(top.length > 1 ? [`카테고리별: ${top.map(([c, v]) => `${c} ${won(v)}`).join(', ')}`] : []),
      ...listLines(rows),
    ],
    data: { count: rows.length, net: rows.reduce((sum, t) => sum + netOf(t), 0) },
  };
}

function findRecurring(db, a) {
  const id = Math.round(n(a.target?.recurring_id));
  return id > 0 ? getRecurringTransactions(db).find(r => r.id === id) || null : null;
}

/** 정기지출 값 검증 — 고칠 때는 old에 덮어쓴 모습, 만들 때는 빈 것에서. → { data, labels } | { error } */
function recurringData(db, c = {}, old = null) {
  const data = old ? { ...old } : { frequency: 'monthly', day_of_month: 1, month_of_year: null, detail: '', discount_amount: 0, discount_note: '', note: '' };
  const labels = [];
  const amount = n(c.amount);
  if (amount) {
    if (!(amount > 0) || !Number.isInteger(amount)) return { error: `금액(${c.amount})을 확인해 주세요` };
    data.amount = amount;
    labels.push(`금액 ${won(amount)}`);
  }
  const day = Math.round(n(c.day_of_month));
  if (day) {
    if (day < 1 || day > 31) return { error: `결제일(${c.day_of_month})을 확인해 주세요` };
    data.day_of_month = day >= 31 ? 0 : day;
    labels.push(`결제일 ${dayLabel(day)}`);
  }
  const month = Math.round(n(c.month_of_year));
  if (month) {
    if (month < 1 || month > 12) return { error: `결제 달(${c.month_of_year})을 확인해 주세요` };
    data.frequency = 'annual';
    data.month_of_year = month;
    labels.push(`매년 ${month}월`);
  }
  const detail = s(c.detail).slice(0, 100);
  if (detail) { data.detail = detail; labels.push(`내용 '${detail}'`); }
  if (s(c.category) && s(c.category) !== '모름') {
    const path = resolveCategoryPath(db, c.category);
    if (!path) return { error: `'${s(c.category)}' 카테고리가 목록에 없어요` };
    data.budget_category = path.category;
    data.sub_category = path.sub;
    labels.push(`분류 ${pathText(path.category, path.sub)}`);
  }
  const method = s(c.payment_method);
  if (method && method !== '모름') {
    if (!getPaymentMethods(db).includes(method)) return { error: `'${method}' 결제수단이 목록에 없어요` };
    data.payment_method = method;
    labels.push(`결제수단 ${method}`);
  }
  return { data, labels };
}

function planRecurringUpdate(db, a, step) {
  const old = findRecurring(db, a);
  if (!old) return fail(step, '어느 정기지출인지 찾지 못했어요 — 정기지출 이름을 함께 말해 주세요');
  // 주기(매월↔매년)를 바꾸는 것은 화면에서 — 날짜 옮기기 규칙이 주기가 같을 때만 맞다
  if (n(a.changes?.month_of_year) && old.frequency !== 'annual') return fail(step, '매월 정기지출을 매년으로 바꾸는 것은 설정 › 정기지출에서 해 주세요');
  const r = recurringData(db, a.changes, old);
  if (r.error) return fail(step, r.error);
  if (!r.labels.length) return fail(step, '무엇을 바꿀지 알 수 없어요');
  const moves = getRecurringDateMoves(db, old.id, r.data);
  const lines = [`지금: ${recurringLabel(old)}`, `바꾼 뒤: ${recurringLabel(r.data)}`];
  if (moves.moves.length) lines.push(`앞으로 등록된 거래 ${moves.moves.length}건도 새 결제일로 옮겨요`);
  else if (moves.amountFollows) lines.push('앞으로 등록된 거래의 금액도 함께 바꿔요');
  return { ...step, title: `정기지출 고치기 — ${r.labels.join(', ')}`, lines, data: { id: old.id, before: old, after: r.data } };
}

function planRecurringAdd(db, a, step) {
  const r = recurringData(db, a.changes);
  if (r.error) return fail(step, r.error);
  const d = r.data;
  const missing = [];
  if (!(d.amount > 0)) missing.push('금액');
  if (!d.budget_category) missing.push('카테고리');
  if (!d.payment_method) missing.push('결제수단');
  if (!n(a.changes?.day_of_month)) missing.push('결제일');
  if (missing.length) return fail({ ...step, title: '정기지출 만들기' }, `${missing.join('·')}을(를) 함께 말해 주세요`);
  return { ...step, title: '정기지출 만들기', lines: [recurringLabel(d), '다음에 가계부를 열 때 이번 달 몫부터 자동으로 등록돼요'], data: { row: d } };
}

function planRecurringDelete(db, a, step) {
  const old = findRecurring(db, a);
  if (!old) return fail(step, '어느 정기지출인지 찾지 못했어요 — 정기지출 이름을 함께 말해 주세요');
  return { ...step, title: '정기지출 지우기', lines: [recurringLabel(old), '이미 등록된 거래는 그대로 둬요'], data: { id: old.id } };
}

const clearWords = new Set(['해제', '없애기', '삭제', 'off', '없음']);

function amountOrClear(a) {
  if (clearWords.has(s(a.setting?.value))) return { amount: null };
  const amount = n(a.changes?.amount);
  if (!(amount > 0) || !Number.isInteger(amount)) return { error: '금액을 확인해 주세요' };
  return { amount };
}

function planGoal(db, a, step) {
  const month = s(a.setting?.month);
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail(step, `달(${month})을 알 수 없어요`);
  const v = amountOrClear(a);
  if (v.error) return fail(step, v.error);
  const now = getEffectiveMonthlyGoal(db, month || currentYearMonth());
  const what = month ? `${month} 목표` : '월 목표(늘)';
  return {
    ...step,
    title: v.amount === null ? `${what} 없애기` : `${what} ${won(v.amount)}`,
    lines: now !== null ? [`지금: ${won(now)}`] : [],
    data: { month, amount: v.amount },
  };
}

function planBudget(db, a, step) {
  const category = s(a.target?.category) || s(a.changes?.category).split('>')[0].trim();
  if (!getBudgetCategories(db).includes(category)) return fail(step, category ? `'${category}' 카테고리가 없어요` : '어느 카테고리 예산인지 알 수 없어요');
  const month = s(a.setting?.month);
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail(step, `달(${month})을 알 수 없어요`);
  const v = amountOrClear(a);
  if (v.error) return fail(step, v.error);
  const lines = [];
  const enable = !isCategoryBudgetEnabled(db) && v.amount !== null;
  if (enable) lines.push("'카테고리별 예산' 선택 기능도 켜요");
  return {
    ...step,
    title: `${category} 예산${month ? `(${month})` : ''} ${v.amount === null ? '없애기' : won(v.amount)}`,
    lines,
    data: { category, month, amount: v.amount, enable },
  };
}

function planFeature(db, a, step) {
  const f = OPTIONAL_FEATURES.find(x => x.key === s(a.setting?.key));
  if (!f) return fail(step, '어느 선택 기능인지 알 수 없어요');
  const value = s(a.setting?.value);
  if (value !== 'on' && value !== 'off') return fail(step, '켤지 끌지 알 수 없어요');
  const on = value === 'on';
  if (!!f.isOn(db) === on) return fail({ ...step, title: `${f.label} ${on ? '켜기' : '끄기'}` }, `이미 ${on ? '켜져' : '꺼져'} 있어요`);
  return { ...step, title: `${f.label} ${on ? '켜기' : '끄기'}`, lines: on ? [f.desc] : [], data: { key: f.key, on } };
}

// 이 기기 설정(localStorage) — list(db): 고를 값 [{ key, label }]. 이 기기 사용자는 구성원 목록, 열 때 가리기는 켜기·끄기 (I-068)
const DISPLAY = {
  theme: { label: '화면 테마', list: () => THEMES, get: getTheme, set: setTheme },
  font: { label: '글씨 크기', list: () => FONT_SCALES, get: getFontScale, set: setFontScale },
  start: { label: '처음 여는 화면', list: () => START_TABS, get: getStartTab, set: setStartTab },
  member: {
    label: '이 기기 사용자',
    list: db => [{ key: '', label: '정하지 않음' }, ...getMemberNames(db).map(m => ({ key: m, label: m }))],
    get: getDeviceMember,
    set: setDeviceMember,
  },
  hide: {
    label: '열 때 화면 가리기',
    list: () => [{ key: 'on', label: '켜기' }, { key: 'off', label: '끄기' }],
    get: () => (getHideOnOpen() ? 'on' : 'off'),
    set: v => setHideOnOpen(v === 'on'),
  },
  cat: { label: '고양이 표정', list: () => HEADER_CATS, get: getHeaderCat, set: setHeaderCat },   // 머리글 (I-081)
};

const NO_DISPLAY_VALUE = new Set(['없음', '해제', '정하지 않음']);

function planDisplay(db, a, step) {
  const key = s(a.setting?.key);
  const d = DISPLAY[key];
  if (!d) return fail(step, '어떤 화면 설정인지 알 수 없어요');
  const v = s(a.setting?.value);
  const list = d.list(db);
  const word = key === 'hide' ? onOff(v) : null;
  // 빈 값은 '모름'이다 — '정하지 않음'(키 '')으로 읽어 지우지 않는다. 없애려면 '없음'처럼 말한다
  const opt = (v ? list.find(x => x.key === v || x.label === v) : null)
    || (key === 'member' && NO_DISPLAY_VALUE.has(v) ? list[0] : null)
    || (word !== null ? list.find(x => x.key === (word ? 'on' : 'off')) : null);
  if (!opt) return fail(step, `${d.label}을(를) 무엇으로 할지 알 수 없어요`);
  if (d.get() === opt.key) return fail({ ...step, title: `${d.label}: ${opt.label}` }, '이미 그렇게 되어 있어요');
  return { ...step, title: `${d.label}: ${opt.label} (이 기기)`, data: { key: s(a.setting.key), value: opt.key } };
}

function planAddName(db, a, step) {
  const name = s(a.setting?.name);
  if (!name) return fail(step, '새 이름을 알 수 없어요');
  if (name.length > STARTER_NAME_MAX) return fail(step, `이름은 ${STARTER_NAME_MAX}자까지예요`);
  const kind = a.type;
  if (kind === 'add_category') {
    if (getAllBudgetCategories(db).some(c => c.name === name)) return fail({ ...step, title: `카테고리 '${name}' 만들기` }, '이미 있어요(숨긴 것 포함)');
    return { ...step, title: `카테고리 '${name}' 만들기`, data: { name } };
  }
  if (kind === 'add_sub_category') {
    const parent = s(a.setting?.parent);
    if (!getBudgetCategories(db).includes(parent)) return fail(step, parent ? `'${parent}' 카테고리가 없어요` : '어느 카테고리 아래에 만들지 알 수 없어요');
    if (getAllSubCategories(db, parent).some(x => x.name === name)) return fail({ ...step, title: `세부카테고리 '${parent} > ${name}' 만들기` }, '이미 있어요(숨긴 것 포함)');
    return { ...step, title: `세부카테고리 '${parent} > ${name}' 만들기`, data: { name, parent } };
  }
  if (kind === 'add_payment_method') {
    if (getAllPaymentMethods(db).some(m => m.name === name)) return fail({ ...step, title: `결제수단 '${name}' 만들기` }, '이미 있어요(숨긴 것 포함)');
    return { ...step, title: `결제수단 '${name}' 만들기`, data: { name } };
  }
  if (getMemberNames(db).includes(name)) return fail({ ...step, title: `구성원 '${name}' 더하기` }, '이미 있어요');
  return { ...step, title: `구성원 '${name}' 더하기`, data: { name } };
}

function planOpen(db, a, step) {
  const screen = SCREENS.find(x => x.key === s(a.setting?.key));
  if (!screen) return fail(step, '어느 화면인지 알 수 없어요');
  return { ...step, title: `${screen.label} 열기`, data: { screen: screen.key } };
}

const PLANNERS = {
  tx_update: planTxUpdate,
  tx_delete: planTxDelete,
  tx_query: planTxQuery,
  recurring_add: planRecurringAdd,
  recurring_update: planRecurringUpdate,
  recurring_delete: planRecurringDelete,
  goal: planGoal,
  budget: planBudget,
  feature: planFeature,
  display: planDisplay,
  add_category: planAddName,
  add_sub_category: planAddName,
  add_payment_method: planAddName,
  add_member: planAddName,
  open: planOpen,
  ...Object.fromEntries(Object.entries(MORE_ACTIONS).map(([k, h]) => [k, h.plan])),
};

/**
 * AI의 할 일 하나 → 단계 { kind, title, summary, lines, warnings, ok, error, auto, data } (조회는 answer — 질문에 답하는 문장도).
 * ctx.text: 사용자가 말한 글 — 조회의 답에 AI가 쓴 숫자가 말한 것인지 볼 때 쓴다
 */
export function planAction(db, a, today = todayStr(), ctx = {}) {
  const kind = ACTION_TYPES.includes(s(a?.type)) ? s(a.type) : 'unsupported';
  const summary = s(a?.summary).slice(0, 200);
  const base = { kind, summary, title: summary || '할 일', lines: [], warnings: [], ok: true, error: '', auto: AUTO_KINDS.has(kind), data: null };
  if (s(a?.type) === ASK) return fail({ ...base, title: summary || '질문' }, '이 질문은 따로 한 번 더 물어봐 주세요');
  if (kind === 'unsupported') return fail({ ...base, title: summary || '할 수 없는 요청' }, '아직 말로는 할 수 없어요 — 해당 화면에서 직접 해 주세요');
  try {
    return PLANNERS[kind](db, a || {}, base, today, ctx);
  } catch (e) {
    return fail(base, e.message || '처리하지 못했어요');
  }
}

/** 새 거래(entries) 하나 → 추가 단계 — 빈 칸이 있으면 막는다(그런 건은 말로 입력에서 되묻는다) */
function planEntry(db, e, today, spokenText) {
  const sug = buildTextSuggestion(db, e, today, { spokenText });
  const step = {
    kind: 'tx_add', summary: '', title: `거래 넣기 — ${sug.detail || sug.merchant || '새 거래'} ${sug.amount ? won(sug.amount) : ''}`.trim(),
    lines: [`${sug.date} · ${pathText(sug.budget_category, sug.sub_category) || '분류 모름'} · ${sug.payment_method || '결제수단 모름'}`],
    warnings: sug.warnings || [], ok: true, error: '', auto: false, data: null,
  };
  if (!isSuggestionComplete(sug) || !(Number(sug.amount) > 0)) return fail(step, '빈 칸이 있어요 — 이 거래는 따로 말해 주세요');
  return { ...step, data: { row: suggestionToTransaction(db, sug) } };
}

/**
 * AI 결과 → 계획 { steps, reply, addOnly, ask }.
 *  - ask: 질문만 했다 — 화면은 가계부에 물어보기(askAI)로 넘긴다 (I-082)
 *  - addOnly: 새 거래만 말했다 — 화면은 말로 입력(바로 넣기·되묻기가 있는 기존 흐름)으로 넘긴다
 *  - steps에는 할 일 단계와(할 일이 있으면) 새 거래 단계가 함께 있다
 *  - auto(계획): 모든 단계가 바로 해도 되는 것이고 막힌 단계가 없다
 */
export function buildPlan(db, parsed, today = todayStr()) {
  const actions = parsed?.actions || [];
  const entries = parsed?.entries || [];
  if (!actions.length && entries.length) return { steps: [], reply: '', addOnly: true, auto: false };
  if (actions.length && !entries.length && actions.every(a => s(a?.type) === ASK)) {
    return { steps: [], reply: '이 질문에는 답하지 못했어요 — 다르게 물어봐 주세요', addOnly: false, ask: true, auto: false };
  }
  const steps = actions.map(a => planAction(db, a, today, { text: typeof parsed?.text === 'string' ? parsed.text : '' }));
  // 한 문장에서 만든 이름을 바로 쓰는 단계는 만든 뒤에야 검증할 수 있다 — 막힌 이유에 그렇게 알린다
  const newNames = steps.filter(st => st.ok && st.kind.startsWith('add_')).map(st => st.data.name);
  // 같은 문장에서 같은 일정을 두 번 만들지 않는다 (AI가 한 일정을 두 할 일로 돌려준 때)
  steps.forEach((st, i) => {
    if (st.ok && st.kind === 'event_add' && steps.slice(0, i).some(p => p.ok && p.kind === 'event_add' && sameEvent(p.data.row, st.data.row))) {
      steps[i] = fail(st, '앞에서 같은 일정을 만들어요');
    }
  });
  steps.forEach((st, i) => {
    if (!st.ok && newNames.some(nm => st.error.includes(`'${nm}'`))) {
      steps[i] = { ...st, error: `${st.error} — 먼저 만든 뒤 다시 말해 주세요` };
    }
  });
  entries.forEach(e => steps.push(planEntry(db, e, today, typeof parsed?.text === 'string' ? parsed.text : undefined)));
  const auto = steps.length > 0 && steps.every(x => x.ok && x.auto);
  return { steps, reply: parsed?.reply || '', addOnly: false, auto };
}

/** 실행할 수 있는 단계인지 (조회는 쓸 것이 없어 실행 대상이 아니다) */
export const isRunnable = step => step.ok && step.kind !== 'tx_query';

// ── 실행과 되돌리기 ───────────────────────────────────────────────

/**
 * 고른 단계를 실행한다 — DB 쓰기는 하나의 트랜잭션(중간에 실패하면 모두 되돌리고 오류를 던진다).
 * 계획한 뒤 그사이 바뀐 거래·정기지출(다른 기기와 합침·직접 고침)은 건드리지 않고 skipped로 센다 — 옛 값으로 덮거나 다른 거래를 지우지 않게.
 * 화면 설정(이 기기)은 DB가 아니라서 트랜잭션이 끝난 뒤에 적용하고, 화면 열기는 결과의 open으로 돌려준다(App이 연다).
 * 반환: { records: 되돌리기 기록(실행 순서), open: 화면 키 | null, done: 실행한 단계 수, skipped, dbChanged }
 */
export function runPlan(db, steps) {
  const records = [];
  const display = [];
  const deferred = [];
  let open = null;
  let dbChanged = false;
  let skipped = 0;
  // 목록 이름 바꾸기는 맨 뒤에 — 같은 요청의 다른 단계는 계획할 때의 이름으로 찾으므로, 먼저 바꾸면 '그사이 바뀜'으로 빠진다.
  // 되돌리기는 거꾸로라 이름부터 되돌린다
  const runnable = [
    ...steps.filter(st => isRunnable(st) && st.kind !== 'list_rename'),
    ...steps.filter(st => isRunnable(st) && st.kind === 'list_rename'),
  ];
  withTransaction(db, () => {
    runnable.forEach(step => {
      const d = step.data;
      switch (step.kind) {
        case 'tx_update': {
          const edits = d.edits.filter(e => sameFull(rowById(db, e.id, e.before.date), e.before));
          skipped += d.edits.length - edits.length;
          edits.forEach(e => updateTransaction(db, e.id, e.after));
          records.push({ kind: 'tx_update', edits });
          break;
        }
        case 'tx_delete': {
          const ids = d.rows.filter(r => sameFull(rowById(db, r.id, r.date), r)).map(r => r.id);
          skipped += d.rows.length - ids.length;
          if (ids.length) records.push({ kind: 'tx_delete', undo: deleteTransactionsForUndo(db, ids) });
          break;
        }
        case 'tx_add': {
          const id = addTransaction(db, d.row);
          records.push({ kind: 'tx_add', snapshot: addedSnapshot(id, d.row) });
          break;
        }
        case 'recurring_add':
          records.push({ kind: 'recurring_add', id: addRecurringTransaction(db, d.row) });
          break;
        case 'recurring_update': {
          const now = getRecurringTransactions(db).find(x => x.id === d.id);
          if (!sameRecurring(now, d.before)) { skipped += 1; return; }
          updateRecurringTransaction(db, d.id, d.after, { moveDates: true });
          records.push({ kind: 'recurring_update', id: d.id, before: now, after: d.after });
          break;
        }
        case 'recurring_delete': {
          const undo = deleteRecurringForUndo(db, d.id);
          if (!undo) { skipped += 1; return; }
          records.push({ kind: 'recurring_delete', undo });
          break;
        }
        case 'goal': {
          const snap = snapshotMonthlyGoals(db);
          if (!d.month) changeDefaultMonthlyGoal(db, d.amount);
          else if (d.amount === null) deleteMonthlyGoal(db, d.month);
          else setMonthlyGoal(db, d.month, d.amount);
          records.push({ kind: 'goal', snap, after: snapshotMonthlyGoals(db) });
          break;
        }
        case 'budget': {
          const snap = snapshotCategoryBudgets(db, d.category);
          if (d.enable) setCategoryBudgetEnabled(db, true);
          if (!d.month) setDefaultCategoryBudget(db, d.category, d.amount);
          else setMonthCategoryBudget(db, d.category, d.month, d.amount);
          records.push({ kind: 'budget', category: d.category, snap, after: snapshotCategoryBudgets(db, d.category), enabled: d.enable });
          break;
        }
        case 'feature': {
          const f = OPTIONAL_FEATURES.find(x => x.key === d.key);
          f.setOn(db, d.on);
          records.push({ kind: 'feature', key: d.key, on: d.on });
          break;
        }
        case 'add_category': addBudgetCategory(db, d.name); records.push({ kind: step.kind, name: d.name }); break;
        case 'add_sub_category': addSubCategory(db, d.parent, d.name); records.push({ kind: step.kind, name: d.name, parent: d.parent }); break;
        case 'add_payment_method': addPaymentMethod(db, d.name); records.push({ kind: step.kind, name: d.name }); break;
        case 'add_member': addMember(db, d.name); records.push({ kind: step.kind, name: d.name }); break;
        case 'display': display.push(d); return;
        case 'open': open = d.screen; return;
        default: {
          // 할 일 모듈 (I-068) — 그사이 바뀌어 하지 않았으면 null
          const h = MORE_ACTIONS[step.kind];
          if (!h) return;
          const { afterCommit, ...rec } = h.run(db, d) || { skip: true };
          if (rec.skip) { skipped += 1; return; }
          if (afterCommit) deferred.push(afterCommit);
          records.push({ kind: step.kind, rec });
          break;
        }
      }
      dbChanged = true;
    });
  });
  // DB 밖의 것(이 기기 설정) — DB가 모두 된 뒤에만 바꾼다(DB가 실패해 되돌렸는데 이 기기 설정만 바뀌어 남지 않게)
  deferred.forEach(f => f());
  display.forEach(d => {
    const prev = DISPLAY[d.key].get();
    DISPLAY[d.key].set(d.value);
    records.push({ kind: 'display', key: d.key, prev, value: d.value });
  });
  return { records, open, done: runnable.length - skipped, skipped, dbChanged };
}

const RECURRING_FIELDS = ['amount', 'day_of_month', 'payment_method', 'budget_category', 'sub_category', 'detail', 'frequency'];
function sameRecurring(now, data) {
  return !!now && RECURRING_FIELDS.every(k => String(now[k] ?? '') === String(data[k] ?? ''))
    && (data.frequency !== 'annual' || Number(now.month_of_year) === Number(data.month_of_year));
}

/**
 * 실행한 것을 거꾸로 되돌린다 — 하나의 트랜잭션. 그사이 사용자가 다시 바꾼 것(거래·정기지출·목표·예산·선택 기능·화면 설정·
 * 쓰기 시작한 목록 이름)은 건드리지 않는다.
 * 반환: { undone, kept } — 되돌린 것 / 그사이 바뀌어 그대로 둔 것의 수
 */
export function undoPlan(db, records) {
  let undone = 0;
  let kept = 0;
  const deferred = [];
  const tally = (ok) => { if (ok) undone += 1; else kept += 1; };
  withTransaction(db, () => {
    [...records].reverse().forEach(r => {
      switch (r.kind) {
        case 'tx_update':
          r.edits.forEach(e => {
            const ok = sameFull(rowById(db, e.id, e.after.date), e.after);
            if (ok) updateTransaction(db, e.id, e.before);
            tally(ok);
          });
          break;
        case 'tx_delete': undone += restoreDeletedTransactions(db, r.undo); break;
        case 'tx_add': tally(removeAddedTransactions(db, [r.snapshot]) === 1); break;
        case 'recurring_add': {
          const exists = getRecurringTransactions(db).some(x => x.id === r.id);
          if (exists) deleteRecurringTransaction(db, r.id);
          tally(exists);
          break;
        }
        case 'recurring_update': {
          const ok = sameRecurring(getRecurringTransactions(db).find(x => x.id === r.id), r.after);
          if (ok) {
            updateRecurringTransaction(db, r.id, r.before, { moveDates: true });
            // 금액을 확인한 날도 그때대로 — 되돌리면서 오늘로 찍혀 '금액이 바뀐 구독' 알림이 묻히지 않게 (I-027)
            setRecurringAmountCheckedOn(db, r.id, r.before.amount_checked_on || '');
          }
          tally(ok);
          break;
        }
        case 'recurring_delete': tally(!!restoreDeletedRecurring(db, r.undo)); break;
        case 'goal': {
          const ok = JSON.stringify(snapshotMonthlyGoals(db)) === JSON.stringify(r.after);
          if (ok) restoreMonthlyGoals(db, r.snap);
          tally(ok);
          break;
        }
        case 'budget': {
          const ok = JSON.stringify(snapshotCategoryBudgets(db, r.category)) === JSON.stringify(r.after);
          if (ok) {
            restoreCategoryBudgets(db, r.category, r.snap);
            if (r.enabled && isCategoryBudgetEnabled(db)) setCategoryBudgetEnabled(db, false);
          }
          tally(ok);
          break;
        }
        case 'feature': {
          const f = OPTIONAL_FEATURES.find(x => x.key === r.key);
          const ok = !!f.isOn(db) === r.on;
          if (ok) f.setOn(db, !r.on);
          tally(ok);
          break;
        }
        case 'add_category': {
          const ok = Object.values(getBudgetCategoryUsage(db, r.name)).every(x => x === 0)
            && getAllSubCategories(db, r.name).length === 0 && countCategoryBudgets(db, r.name) === 0;
          if (ok) deleteBudgetCategory(db, r.name);
          tally(ok);
          break;
        }
        case 'add_sub_category': {
          const ok = Object.values(getSubCategoryUsage(db, r.parent, r.name)).every(x => x === 0);
          if (ok) deleteSubCategory(db, r.parent, r.name);
          tally(ok);
          break;
        }
        case 'add_payment_method': {
          const m = getAllPaymentMethods(db).find(x => x.name === r.name);
          const ok = !!m && Object.values(getPaymentMethodUsage(db, r.name)).every(x => x === 0);
          if (ok) deletePaymentMethod(db, m.id);
          tally(ok);
          break;
        }
        case 'add_member': {
          const ok = getMemberNames(db).includes(r.name) && getMemberUsage(db, r.name) === 0;
          if (ok) deleteMember(db, r.name);
          tally(ok);
          break;
        }
        default: {
          const h = MORE_ACTIONS[r.kind];
          if (!h) break;
          const res = h.undo(db, r.rec);
          if (res && typeof res === 'object' && typeof res.afterCommit === 'function') deferred.push(res.afterCommit);
          tally(!!res);
          break;
        }
      }
    });
  });
  deferred.forEach(f => f());
  // 화면 설정은 DB를 되돌린 뒤에 — 그사이 사용자가 다시 바꿨으면 그대로
  records.filter(r => r.kind === 'display').forEach(r => {
    const ok = DISPLAY[r.key].get() === r.value;
    if (ok) DISPLAY[r.key].set(r.prev);
    tally(ok);
  });
  return { undone, kept };
}

/** 실행 결과 알림 글 */
export function describeRun(steps) {
  const runnable = steps.filter(isRunnable).filter(x => x.kind !== 'open');
  if (!runnable.length) return '';
  if (runnable.length === 1) return `✓ ${runnable[0].title}`;
  return `✓ ${runnable.length}가지를 했어요 — ${runnable.map(x => x.title).join(' · ').slice(0, 80)}`;
}
