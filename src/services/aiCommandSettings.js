/**
 * AI 명령 — 가계부 설정 (I-068): 설정 화면의 값(가족 공통, 가계부 DB의 settings)과 정기지출의 구독 표시.
 * 이 기기 화면 설정(테마·글씨·처음 화면·이 기기 사용자·열 때 가리기)은 aiCommand의 display가 맡는다.
 * 할 일 모양은 aiCommandShared 머리말.
 */
import { s, n, fail, onOff } from './aiCommandShared';
import {
  getSetting, setSetting, getTripDefaultCategory, getBudgetCategories,
  getRecurringTransactions, setRecurringSubscription, isSubscriptionsEnabled, setSubscriptionsEnabled,
} from './dbManager';

const ON_OFF = [{ key: '1', label: '켜기' }, { key: '0', label: '끄기' }];

/**
 * 말로 바꿀 수 있는 설정 — key: AI가 쓰는 키. setting: settings 표의 키, def: 저장된 값이 없을 때 화면이 쓰는 값.
 * options(db): 고를 값 [{ key, label }], get(db): 지금 값(화면이 보이는 것)
 */
export const APP_SETTINGS = {
  trip_category: {
    label: '여행 일정 자동 카테고리', setting: 'trip_default_category',
    options: db => [{ key: '', label: '사용 안 함' }, ...getBudgetCategories(db).map(c => ({ key: c, label: c }))],
    get: db => getTripDefaultCategory(db),
  },
  goal_pc: { label: '목표금액 표시 (PC)', setting: 'show_goal_display_pc', def: '1', options: () => ON_OFF },
  goal_mobile: { label: '목표금액 표시 (모바일)', setting: 'show_goal_display_mobile', def: '1', options: () => ON_OFF },
  calendar_button_pc: { label: '거래내역의 달력 버튼 (PC)', setting: 'show_calendar_btn_pc', def: '1', options: () => ON_OFF },
  calendar_button_mobile: { label: '거래내역의 달력 버튼 (모바일)', setting: 'show_calendar_btn_mobile', def: '1', options: () => ON_OFF },
  calendar_unit: {
    label: '달력 금액 단위', setting: 'calendar_mini_amount_unit', def: '만',
    options: () => [{ key: '만', label: '만원' }, { key: 'k', label: 'k (천)' }, { key: 'hidden', label: '숨김' }],
  },
  calendar_click: {
    label: '달력에서 빈 날짜를 누르면', setting: 'calendar_empty_date_action', def: 'event',
    options: () => [{ key: 'event', label: '일정 추가' }, { key: 'transaction', label: '거래 추가' }],
  },
};

const valueNow = (db, def) => (def.get ? def.get(db) : getSetting(db, def.setting, def.def));

/** 지시문 앞부분 — 설정 키·지금 값·고를 값 */
export function settingsPromptLines(db) {
  return [
    '[가계부 설정 — 키: 이름 (지금) / 고를 값]',
    ...Object.entries(APP_SETTINGS).map(([key, def]) => {
      const opts = def.options(db);
      const now = opts.find(o => o.key === valueNow(db, def));
      const list = key === 'trip_category' ? '사용 안 함 또는 카테고리 이름' : opts.map(o => `${o.key}(${o.label})`).join(', ');
      return `${key}: ${def.label} (${now ? now.label : '?'}) / ${list}`;
    }),
  ];
}

/** 고른 값 → 선택지 — 키·이름, 켜기/끄기 말, '없음'(여행 카테고리) */
function optionOf(db, def, value) {
  const opts = def.options(db);
  const v = s(String(value ?? ''));
  // 빈 값은 모름이다 — '사용 안 함'(키 '')으로 읽지 않는다
  if (!v) return null;
  const direct = opts.find(o => o.key === v || o.label === v);
  if (direct) return direct;
  if (opts === ON_OFF) {
    const on = onOff(v);
    if (on !== null) return ON_OFF[on ? 0 : 1];
  }
  if (['없음', '해제', 'off', '끄기', '안 함'].includes(v) && opts.some(o => o.key === '')) return opts.find(o => o.key === '');
  return null;
}

function planAppSetting(db, a, step) {
  const key = s(a.setting?.key);
  const def = APP_SETTINGS[key];
  if (!def) return fail(step, '어떤 설정인지 알 수 없어요');
  const opt = optionOf(db, def, a.setting?.value);
  if (!opt) return fail({ ...step, title: def.label }, `${def.label}을(를) 무엇으로 할지 알 수 없어요`);
  const before = valueNow(db, def);
  const title = `${def.label}: ${opt.label}`;
  if (before === opt.key) return fail({ ...step, title }, '이미 그렇게 되어 있어요');
  return { ...step, title, data: { key, before, after: opt.key } };
}

function runAppSetting(db, d) {
  const def = APP_SETTINGS[d.key];
  if (valueNow(db, def) !== d.before) return null;
  setSetting(db, def.setting, d.after);
  return d;
}

function undoAppSetting(db, r) {
  const def = APP_SETTINGS[r.key];
  if (valueNow(db, def) !== r.after) return false;
  setSetting(db, def.setting, r.before);
  return true;
}

// ── 정기지출의 구독 표시 ──────────────────────────────────────────

const recurringOf = (db, a) => {
  const id = Math.round(n(a.target?.recurring_id));
  return id > 0 ? getRecurringTransactions(db).find(r => r.id === id) || null : null;
};

function planSubscription(db, a, step) {
  const r = recurringOf(db, a);
  if (!r) return fail(step, '어느 정기지출인지 찾지 못했어요 — 정기지출 이름을 함께 말해 주세요');
  const on = onOff(a.setting?.value);
  if (on === null) return fail(step, '구독으로 표시할지 뺄지 알 수 없어요');
  const name = r.detail || r.sub_category || r.budget_category;
  const title = `구독 ${on ? '표시' : '표시 빼기'} — ${name}`;
  if (!!r.is_subscription === on) return fail({ ...step, title }, `이미 구독${on ? '으로 표시되어' : '이 아니에'} 있어요`);
  const enable = on && !isSubscriptionsEnabled(db);
  return { ...step, title, lines: enable ? ["'구독 모아보기' 선택 기능도 켜요"] : [], data: { id: r.id, on, enable } };
}

function runSubscription(db, d) {
  const r = getRecurringTransactions(db).find(x => x.id === d.id);
  if (!r || !!r.is_subscription === d.on) return null;
  if (d.enable) setSubscriptionsEnabled(db, true);
  setRecurringSubscription(db, d.id, d.on);
  return d;
}

function undoSubscription(db, r) {
  const now = getRecurringTransactions(db).find(x => x.id === r.id);
  if (!now || !!now.is_subscription !== r.on) return false;
  setRecurringSubscription(db, r.id, !r.on);
  if (r.enable && isSubscriptionsEnabled(db)) setSubscriptionsEnabled(db, false);
  return true;
}

export const SETTING_ACTIONS = {
  app_setting: {
    auto: true,
    help: '- app_setting: 가계부 설정 바꾸기 (setting.key 가계부 설정 키, setting.value 고를 값)',
    plan: planAppSetting,
    run: runAppSetting,
    undo: undoAppSetting,
  },
  recurring_subscription: {
    auto: true,
    help: '- recurring_subscription: 정기지출을 구독으로 표시하거나 빼기 (target.recurring_id, setting.value on | off)',
    plan: planSubscription,
    run: runSubscription,
    undo: undoSubscription,
  },
};
