/**
 * AI 명령 — 목록·분류 정리 (I-068): 카테고리·세부카테고리·결제수단·구성원·일정 유형의 이름 바꾸기·숨기기·지우기,
 * 일정 유형 더하기, 연말정산 분류, 즐겨찾기, 결제수단 할인 규칙. 할 일 모양은 aiCommandShared 머리말.
 *
 * 이름을 바꾸면 모든 참조가 함께 바뀌고(masterData의 rename*, AGENTS §3) 지우기는 쓰는 곳이 없을 때만 한다 —
 * 쓰는 항목은 숨기거나 설정 화면에서 정리하게 한다. 결제수단 이름 바꾸기는 앱에 없어(카드 문자 기억 등이 이름을 쓴다) 하지 않는다.
 */
import { s, n, fail, won, onOff, resolveCategoryPath, pathText, sameFields } from './aiCommandShared';
import {
  getAllBudgetCategories, getAllSubCategories, getAllPaymentMethods, getPaymentMethods, getMembers,
  getCalendarEventTypes, addCalendarEventType, deleteCalendarEventType, getCalendarEventTypeUsageCount, updateCalendarEventType,
  renameBudgetCategory, renameSubCategory, renameMember, getBudgetCategoryUsage, getSubCategoryUsage, getMemberUsage,
  setMasterItemHidden, listItemInUse, deleteListItemForUndo, restoreListItem,
  getTaxClassification, setPaymentMethodTaxType, setCategoryTaxTag, setSubCategoryTaxTag, isTaxSummaryEnabled, setTaxSummaryEnabled,
  TAX_TYPES, TAX_TAGS, TAX_TAG_NONE,
  getFavorites, addFavorite, deleteFavorite, deleteFavoriteForUndo, restoreFavorite,
  getDiscountRules, addDiscountRule, deleteDiscountRule, deleteDiscountRulesForUndo, restoreDiscountRules,
  STARTER_NAME_MAX,
} from './dbManager';
import { getDeviceMember, setDeviceMember } from './deviceMember';

const KIND_LABEL = {
  category: '카테고리', sub_category: '세부카테고리', payment_method: '결제수단', member: '구성원', event_type: '일정 유형',
};
const kindOf = a => (KIND_LABEL[s(a.setting?.key)] ? s(a.setting?.key) : '');
const itemText = (kind, name, parent) => (kind === 'sub_category' && parent ? `${parent} > ${name}` : name);

/**
 * 목록 항목 찾기(숨긴 것 포함) → { id, name, parent, hidden } | null.
 * 세부카테고리는 카테고리를 말하지 않았어도 그 이름이 하나뿐이면 찾는다
 */
function findItem(db, kind, name, parent) {
  if (!name) return null;
  if (kind === 'category') {
    const c = getAllBudgetCategories(db).find(x => x.name === name);
    return c ? { id: c.id, name: c.name, parent: '', hidden: !!c.is_hidden } : null;
  }
  if (kind === 'sub_category') {
    const list = (parent ? getAllSubCategories(db, parent) : getAllSubCategories(db)).filter(x => x.name === name);
    return list.length === 1 ? { id: list[0].id, name, parent: list[0].budget_category, hidden: !!list[0].is_hidden } : null;
  }
  if (kind === 'payment_method') {
    const m = getAllPaymentMethods(db).find(x => x.name === name);
    return m ? { id: m.id, name: m.name, parent: '', hidden: !!m.is_hidden } : null;
  }
  if (kind === 'member') {
    const m = getMembers(db).find(x => x.name === name);
    return m ? { id: m.id, name: m.name, parent: '', hidden: false } : null;
  }
  const t = getCalendarEventTypes(db).find(x => x.label === name || x.value === name);
  return t ? { id: t.id, name: t.label, parent: '', hidden: false, value: t.value, color: t.color } : null;
}

const notFound = (kind, name, parent) => `'${itemText(kind, name, parent)}' ${KIND_LABEL[kind]}을(를) 찾지 못했어요`;
const usageText = (u) => {
  const parts = [['거래', u.transactions], ['정기지출', u.recurring], ['즐겨찾기', u.favorites], ['할인 규칙', u.discountRules]]
    .filter(([, c]) => c > 0).map(([l, c]) => `${l} ${c}건`);
  return parts.join('·');
};

// ── 이름 바꾸기 ──────────────────────────────────────────────────

function planRename(db, a, step) {
  const kind = kindOf(a);
  if (!kind) return fail(step, '어느 목록의 이름인지 알 수 없어요');
  if (kind === 'payment_method') return fail(step, '결제수단 이름은 바꿀 수 없어요 — 새 이름으로 만들고 예전 것은 숨겨 주세요');
  const item = findItem(db, kind, s(a.setting?.name), s(a.setting?.parent));
  if (!item) return fail(step, notFound(kind, s(a.setting?.name), s(a.setting?.parent)));
  const to = s(a.setting?.value);
  const named = { ...step, title: `${KIND_LABEL[kind]} 이름 바꾸기 — ${itemText(kind, item.name, item.parent)} → ${to || '?'}` };
  if (!to) return fail(named, '새 이름을 알 수 없어요');
  if (to.length > STARTER_NAME_MAX) return fail(named, `이름은 ${STARTER_NAME_MAX}자까지예요`);
  if (to === item.name) return fail(named, '이미 그 이름이에요');
  if (findItem(db, kind, to, item.parent)) return fail(named, '같은 이름이 이미 있어요(숨긴 것 포함)');
  const lines = [];
  if (kind === 'category') {
    const u = usageText(getBudgetCategoryUsage(db, item.name));
    if (u) lines.push(`${u}의 카테고리 이름도 함께 바뀌어요`);
  } else if (kind === 'sub_category') {
    const u = usageText(getSubCategoryUsage(db, item.parent, item.name));
    if (u) lines.push(`${u}의 세부카테고리 이름도 함께 바뀌어요`);
  } else if (kind === 'member') {
    const c = getMemberUsage(db, item.name);
    if (c) lines.push(`거래 ${c}건의 '누가'도 함께 바뀌어요`);
  }
  return { ...named, lines, data: { kind, from: item.name, to, parent: item.parent } };
}

function renameTo(db, kind, parent, from, to) {
  if (kind === 'category') renameBudgetCategory(db, from, to);
  else if (kind === 'sub_category') renameSubCategory(db, parent, from, to);
  else if (kind === 'member') renameMember(db, from, to);
  else {
    const t = getCalendarEventTypes(db).find(x => x.label === from);
    updateCalendarEventType(db, t.id, { label: to, color: t.color });
  }
}

/** 바꿀 수 있는지 — 옛 이름이 있고 새 이름이 아직 없다(그사이 바뀌지 않았다) */
const canRename = (db, kind, parent, from, to) => {
  const has = name => (kind === 'sub_category'
    ? getAllSubCategories(db, parent).some(x => x.name === name) : !!findItem(db, kind, name, parent));
  return has(from) && !has(to);
};

function runRename(db, d) {
  if (!canRename(db, d.kind, d.parent, d.from, d.to)) return null;
  renameTo(db, d.kind, d.parent, d.from, d.to);
  // 이 기기 사용자였으면 새 이름으로 — 설정 화면과 같게. DB가 모두 된 뒤에 바꾼다
  const device = d.kind === 'member' && getDeviceMember() === d.from;
  return { ...d, device, afterCommit: device ? () => setDeviceMember(d.to) : undefined };
}

function undoRename(db, r) {
  if (!canRename(db, r.kind, r.parent, r.to, r.from)) return false;
  renameTo(db, r.kind, r.parent, r.to, r.from);
  return { afterCommit: r.device && getDeviceMember() === r.to ? () => setDeviceMember(r.from) : undefined };
}

// ── 숨기기·다시 보이기 ────────────────────────────────────────────

const HIDE_TABLE = { category: 'budget_categories', sub_category: 'sub_categories', payment_method: 'payment_methods' };

function planHide(db, a, step) {
  const kind = kindOf(a);
  if (!HIDE_TABLE[kind]) return fail(step, '카테고리·세부카테고리·결제수단만 숨길 수 있어요');
  // on = 숨기기 — '숨기기'·'보이기' 같은 말도 (onOff의 '숨김'은 '끄기'라 여기서는 먼저 본다)
  const v = s(a.setting?.value);
  const hide = /숨|hide/i.test(v) ? true : /보이|show|표시/i.test(v) ? false : onOff(v);
  if (hide === null) return fail(step, '숨길지 다시 보일지 알 수 없어요');
  const item = findItem(db, kind, s(a.setting?.name), s(a.setting?.parent));
  if (!item) return fail(step, notFound(kind, s(a.setting?.name), s(a.setting?.parent)));
  const title = `${KIND_LABEL[kind]} ${hide ? '숨기기' : '다시 보이기'} — ${itemText(kind, item.name, item.parent)}`;
  if (item.hidden === hide) return fail({ ...step, title }, `이미 ${hide ? '숨겨져' : '보이고'} 있어요`);
  return {
    ...step, title,
    lines: hide ? ['예전 거래는 그대로이고, 새 거래를 넣을 때 고르는 목록에서만 빠져요'] : [],
    data: { kind, id: item.id, name: item.name, parent: item.parent, hide },
  };
}

const hiddenNow = (db, d) => findItem(db, d.kind, d.name, d.parent);

function runHide(db, d) {
  const item = hiddenNow(db, d);
  if (!item || item.id !== d.id || item.hidden === d.hide) return null;
  setMasterItemHidden(db, HIDE_TABLE[d.kind], d.id, d.hide);
  return d;
}

function undoHide(db, r) {
  const item = hiddenNow(db, r);
  if (!item || item.id !== r.id || item.hidden !== r.hide) return false;
  setMasterItemHidden(db, HIDE_TABLE[r.kind], r.id, !r.hide);
  return true;
}

// ── 지우기 (쓰는 곳이 없을 때만) ──────────────────────────────────

function planListDelete(db, a, step) {
  const kind = kindOf(a);
  if (!kind) return fail(step, '어느 목록에서 지울지 알 수 없어요');
  const item = findItem(db, kind, s(a.setting?.name), s(a.setting?.parent));
  if (!item) return fail(step, notFound(kind, s(a.setting?.name), s(a.setting?.parent)));
  const named = { ...step, title: `${KIND_LABEL[kind]} 지우기 — ${itemText(kind, item.name, item.parent)}` };
  const reason = listItemInUse(db, kind, item.name, item.parent);
  if (reason) return fail(named, `${reason} — ${HIDE_TABLE[kind] ? '숨기거나 ' : ''}설정 화면에서 정리해 주세요`);
  const lines = [];
  if (kind === 'category') {
    const subs = getAllSubCategories(db, item.name).length;
    if (subs) lines.push(`그 아래 세부카테고리 ${subs}개도 함께 지워요`);
  }
  return { ...named, lines, data: { kind, name: item.name, parent: item.parent } };
}

function runListDelete(db, d) {
  if (!findItem(db, d.kind, d.name, d.parent) || listItemInUse(db, d.kind, d.name, d.parent)) return null;
  return { undo: deleteListItemForUndo(db, d.kind, d.name, d.parent) };
}

// ── 일정 유형 더하기 ─────────────────────────────────────────────

function planAddEventType(db, a, step) {
  const name = s(a.setting?.name);
  if (!name) return fail(step, '새 이름을 알 수 없어요');
  if (name.length > STARTER_NAME_MAX) return fail(step, `이름은 ${STARTER_NAME_MAX}자까지예요`);
  const title = `일정 유형 '${name}' 만들기`;
  if (findItem(db, 'event_type', name)) return fail({ ...step, title }, '이미 있어요');
  return { ...step, title, data: { name } };
}

// ── 연말정산 분류 ────────────────────────────────────────────────

const TAX_KINDS = { payment_method: '결제수단 유형', category: '카테고리 항목', sub_category: '세부카테고리 항목' };
const NONE_WORDS = new Set(['없음', '해제', '없애기', '안 함']);

/**
 * 고를 값 → 저장할 값 | null(모름). 결제수단은 유형 키·이름, 분류는 항목 이름('제외'는 세부카테고리만 — 카테고리 항목을 따르지 않음).
 * 빈 값은 모름이다 — '없음'처럼 말했을 때만 분류를 지운다
 */
function taxValue(kind, value) {
  const v = s(value);
  if (!v) return null;
  if (NONE_WORDS.has(v)) return '';
  if (kind === 'payment_method') return (TAX_TYPES.find(t => t.key === v || t.label === v) || {}).key ?? null;
  if (kind === 'sub_category' && (v === '제외' || v === TAX_TAG_NONE)) return TAX_TAG_NONE;
  return TAX_TAGS.find(t => t === v || t.startsWith(v)) || null;
}
const taxLabel = (kind, v) => {
  if (!v) return '없음';
  if (kind === 'payment_method') return (TAX_TYPES.find(t => t.key === v) || {}).label || v;
  return v === TAX_TAG_NONE ? '제외' : v;
};

function currentTax(db, kind, name, parent) {
  const c = getTaxClassification(db);
  if (kind === 'payment_method') return c.methods.find(m => m.name === name)?.taxType ?? null;
  const cat = c.categories.find(x => x.name === (kind === 'category' ? name : parent));
  if (!cat) return null;
  return kind === 'category' ? cat.taxTag : cat.subs.find(x => x.name === name)?.taxTag ?? null;
}

function setTax(db, kind, name, parent, value) {
  if (kind === 'payment_method') setPaymentMethodTaxType(db, name, value);
  else if (kind === 'category') setCategoryTaxTag(db, name, value);
  else setSubCategoryTaxTag(db, parent, name, value);
}

function planTax(db, a, step) {
  const kind = TAX_KINDS[s(a.setting?.key)] ? s(a.setting?.key) : '';
  if (!kind) return fail(step, '결제수단·카테고리·세부카테고리 중 무엇의 연말정산 분류인지 알 수 없어요');
  const item = findItem(db, kind, s(a.setting?.name), s(a.setting?.parent));
  if (!item) return fail(step, notFound(kind, s(a.setting?.name), s(a.setting?.parent)));
  const value = taxValue(kind, a.setting?.value);
  if (value === null) {
    return fail(step, s(a.setting?.value) ? `'${s(a.setting?.value)}'은(는) 고를 수 있는 ${TAX_KINDS[kind]}이 아니에요` : `무엇으로 할지 알 수 없어요 — 없애려면 '없음'이라고 말해 주세요`);
  }
  const before = currentTax(db, kind, item.name, item.parent);
  const title = `연말정산 ${TAX_KINDS[kind]} — ${itemText(kind, item.name, item.parent)}: ${taxLabel(kind, value)}`;
  if (before === value) return fail({ ...step, title }, '이미 그렇게 되어 있어요');
  const enable = !!value && !isTaxSummaryEnabled(db);
  return {
    ...step, title, lines: enable ? ["'연말정산 참고 합계' 선택 기능도 켜요"] : [],
    data: { kind, name: item.name, parent: item.parent, before, after: value, enable },
  };
}

function runTax(db, d) {
  if (currentTax(db, d.kind, d.name, d.parent) !== d.before) return null;
  if (d.enable) setTaxSummaryEnabled(db, true);
  setTax(db, d.kind, d.name, d.parent, d.after);
  return d;
}

function undoTax(db, r) {
  if (currentTax(db, r.kind, r.name, r.parent) !== r.after) return false;
  setTax(db, r.kind, r.name, r.parent, r.before);
  if (r.enable && isTaxSummaryEnabled(db)) setTaxSummaryEnabled(db, false);
  return true;
}

// ── 즐겨찾기 ─────────────────────────────────────────────────────

const FAVORITE_FIELDS = ['name', 'payment_method', 'budget_category', 'sub_category', 'detail', 'amount'];
const favoriteLine = f => `${f.name}: ${pathText(f.budget_category, f.sub_category)} · ${f.payment_method}${f.amount ? ` · ${won(f.amount)}` : ''}`;

function planFavoriteAdd(db, a, step) {
  const c = a.changes || {};
  const path = resolveCategoryPath(db, c.category);
  if (!path) return fail(step, s(c.category) ? `'${s(c.category)}' 카테고리가 목록에 없어요` : '어느 카테고리인지 함께 말해 주세요');
  const method = s(c.payment_method);
  if (!getPaymentMethods(db).includes(method)) return fail(step, method && method !== '모름' ? `'${method}' 결제수단이 목록에 없어요` : '결제수단을 함께 말해 주세요');
  const amount = Math.round(n(c.amount));
  if (amount < 0) return fail(step, '금액을 확인해 주세요');
  const detail = s(c.detail).slice(0, 100);
  const name = (s(a.setting?.name) || detail || path.sub || path.category).slice(0, 30);
  const row = { name, payment_method: method, budget_category: path.category, sub_category: path.sub, detail, amount: amount > 0 ? amount : null };
  const title = `즐겨찾기 만들기 — ${name}`;
  if (getFavorites(db).some(f => f.name === name)) return fail({ ...step, title }, '같은 이름의 즐겨찾기가 이미 있어요');
  return { ...step, title, lines: [favoriteLine(row)], data: { row } };
}

function planFavoriteDelete(db, a, step) {
  const id = Math.round(n(a.target?.item_id));
  const fav = getFavorites(db).find(f => f.id === id);
  if (!fav) return fail(step, '어느 즐겨찾기인지 찾지 못했어요 — 즐겨찾기 이름을 함께 말해 주세요');
  return { ...step, title: `즐겨찾기 지우기 — ${fav.name}`, lines: [favoriteLine(fav)], data: { id, before: fav } };
}

// ── 결제수단 할인 규칙 ────────────────────────────────────────────

const RULE_FIELDS = ['payment_method_name', 'budget_category', 'sub_category', 'detail_keyword', 'rule_type', 'value', 'min_amount'];
const ruleText = (r) => {
  const cond = [r.budget_category && pathText(r.budget_category, r.sub_category), r.detail_keyword && `'${r.detail_keyword}'`].filter(Boolean).join(' · ') || '모든 결제';
  const amount = r.rule_type === 'percent' ? `${Math.round(r.value * 10000) / 100}%` : r.rule_type === 'fixed' ? won(r.value) : `${won(r.value)} 단위 끝전`;
  return `${r.payment_method_name}: ${cond} ${amount} 할인${r.min_amount ? ` (${won(r.min_amount)} 이상)` : ''}`;
};
const ruleMethod = a => s(a.target?.payment_method) || s(a.changes?.payment_method);

function planDiscountAdd(db, a, step) {
  const method = ruleMethod(a);
  if (!getPaymentMethods(db).includes(method)) return fail(step, method ? `'${method}' 결제수단이 목록에 없어요` : '어느 결제수단의 할인인지 함께 말해 주세요');
  const percent = n(a.changes?.percent);
  const fixed = Math.round(n(a.changes?.amount));
  if (percent && fixed) return fail(step, '할인율과 할인 금액 중 하나만 말해 주세요 (최소 결제 금액은 "1만원 이상"처럼)');
  const kind = s(a.setting?.value) === 'fixed' || (!percent && fixed > 0) ? 'fixed' : 'percent';
  if (kind === 'percent' && !(percent > 0 && percent < 100)) return fail(step, '할인율(%)을 확인해 주세요');
  if (kind === 'fixed' && !(fixed > 0)) return fail(step, '할인 금액을 확인해 주세요');
  const minAmount = Math.round(n(a.changes?.min_amount));
  if (minAmount < 0) return fail(step, '최소 결제 금액을 확인해 주세요');
  const catText = s(a.changes?.category) || s(a.target?.category);
  const path = catText ? resolveCategoryPath(db, catText) : { category: '', sub: '' };
  if (!path) return fail(step, `'${catText}' 카테고리가 목록에 없어요`);
  const rule = {
    payment_method_name: method, budget_category: path.category, sub_category: path.sub,
    detail_keyword: s(a.setting?.name).slice(0, 30), rule_type: kind,
    value: kind === 'percent' ? Math.round(percent * 100) / 10000 : fixed, min_amount: minAmount, note: '',
  };
  const title = `할인 규칙 더하기 — ${ruleText(rule)}`;
  if (getDiscountRules(db, method).some(r => sameFields(r, rule, RULE_FIELDS))) return fail({ ...step, title }, '같은 규칙이 이미 있어요');
  return { ...step, title, lines: ['앞으로 넣는 거래부터 할인이 저절로 들어가요 (이미 넣은 거래는 그대로)'], data: { rule } };
}

function planDiscountDelete(db, a, step) {
  const method = ruleMethod(a);
  if (!getAllPaymentMethods(db).some(m => m.name === method)) return fail(step, method ? `'${method}' 결제수단이 목록에 없어요` : '어느 결제수단의 할인 규칙인지 함께 말해 주세요');
  const catText = s(a.changes?.category) || s(a.target?.category);
  const path = catText ? resolveCategoryPath(db, catText) : null;
  if (catText && !path) return fail(step, `'${catText}' 카테고리가 목록에 없어요`);
  const keyword = s(a.setting?.name);
  const rules = getDiscountRules(db, method).filter(r => (!path || (r.budget_category === path.category && (!path.sub || r.sub_category === path.sub)))
    && (!keyword || String(r.detail_keyword || '').toLowerCase() === keyword.toLowerCase()));
  if (!rules.length) return fail(step, '맞는 할인 규칙이 없어요');
  return {
    ...step, title: `할인 규칙 ${rules.length}개 지우기 — ${method}`, lines: rules.map(ruleText),
    data: { method, rules },
  };
}

function runDiscountDelete(db, d) {
  const now = getDiscountRules(db, d.method);
  const ids = d.rules.filter(r => now.some(x => x.id === r.id && sameFields(x, r, RULE_FIELDS))).map(r => r.id);
  if (!ids.length) return null;
  return { rows: deleteDiscountRulesForUndo(db, ids) };
}

export const LIST_ACTIONS = {
  add_event_type: {
    auto: true,
    help: '- add_event_type: 일정 유형 새로 만들기 (setting.name)',
    plan: planAddEventType,
    run: (db, d) => ({ id: addCalendarEventType(db, { label: d.name }), name: d.name }),
    undo: (db, r) => {
      const t = getCalendarEventTypes(db).find(x => x.id === r.id);
      if (!t || t.label !== r.name || getCalendarEventTypeUsageCount(db, t.value) > 0) return false;
      deleteCalendarEventType(db, r.id);
      return true;
    },
  },
  list_rename: {
    auto: false,
    help: '- list_rename: 목록 이름 바꾸기 (setting.key category | sub_category | member | event_type, setting.name 지금 이름, setting.parent 세부카테고리의 카테고리, setting.value 새 이름) — 거래 등의 이름도 함께 바뀐다',
    plan: planRename,
    run: runRename,
    undo: undoRename,
  },
  list_hide: {
    auto: true,
    help: '- list_hide: 목록에서 숨기기·다시 보이기 (setting.key category | sub_category | payment_method, setting.name, setting.parent, setting.value on=숨기기 | off=다시 보이기)',
    plan: planHide,
    run: runHide,
    undo: undoHide,
  },
  list_delete: {
    auto: false,
    help: '- list_delete: 목록에서 지우기 — 쓰는 곳이 없을 때만 (setting.key category | sub_category | payment_method | member | event_type, setting.name, setting.parent)',
    plan: planListDelete,
    run: runListDelete,
    undo: (db, r) => restoreListItem(db, r.undo),
  },
  tax_tag: {
    auto: true,
    help: `- tax_tag: 연말정산 참고 합계의 분류 (setting.key payment_method | category | sub_category, setting.name, setting.parent, setting.value — 결제수단 유형: ${TAX_TYPES.map(t => `${t.key}(${t.label})`).join(', ')} / 항목: ${TAX_TAGS.join(', ')}, 세부카테고리만 '제외', 없애려면 '없음')`,
    plan: planTax,
    run: runTax,
    undo: undoTax,
  },
  favorite_add: {
    auto: true,
    help: '- favorite_add: 즐겨찾기 만들기 (setting.name 즐겨찾기 이름, changes.detail·changes.amount(모르면 0)·changes.category·changes.payment_method)',
    plan: planFavoriteAdd,
    run: (db, d) => ({ id: addFavorite(db, d.row), row: d.row }),
    undo: (db, r) => {
      const f = getFavorites(db).find(x => x.id === r.id);
      if (!sameFields(f, r.row, FAVORITE_FIELDS)) return false;
      deleteFavorite(db, r.id);
      return true;
    },
  },
  favorite_delete: {
    auto: false,
    help: '- favorite_delete: 즐겨찾기 지우기 (target.item_id 즐겨찾기 번호)',
    plan: planFavoriteDelete,
    run: (db, d) => {
      if (!sameFields(getFavorites(db).find(x => x.id === d.id), d.before, FAVORITE_FIELDS)) return null;
      const row = deleteFavoriteForUndo(db, d.id);
      return row ? { row } : null;
    },
    undo: (db, r) => !!restoreFavorite(db, r.row),
  },
  discount_rule_add: {
    auto: true,
    help: '- discount_rule_add: 결제수단 할인 규칙 더하기 (target.payment_method, changes.percent 할인율(%) 또는 changes.amount 한 번에 깎는 금액 — 둘 중 하나만, 조건이 있으면 changes.category "카테고리 > 세부"·setting.name 세부내역에 들어간 말·changes.min_amount 최소 결제 금액)',
    plan: planDiscountAdd,
    run: (db, d) => ({ id: addDiscountRule(db, d.rule), rule: d.rule }),
    undo: (db, r) => {
      const rule = getDiscountRules(db, r.rule.payment_method_name).find(x => x.id === r.id);
      if (!sameFields(rule, r.rule, RULE_FIELDS)) return false;
      deleteDiscountRule(db, r.id);
      return true;
    },
  },
  discount_rule_delete: {
    auto: false,
    help: '- discount_rule_delete: 결제수단 할인 규칙 지우기 (target.payment_method, 조건으로 고르려면 changes.category·setting.name)',
    plan: planDiscountDelete,
    run: runDiscountDelete,
    undo: (db, r) => restoreDiscountRules(db, r.rows).length > 0,
  },
};

/** 지시문 앞부분 — 즐겨찾기 목록 */
export function listPromptLines(db) {
  const favs = getFavorites(db);
  return [
    '[즐겨찾기 — 번호: 이름]',
    ...(favs.length ? favs.slice(0, 40).map(f => `${f.id}: ${f.name}`) : ['(없음)']),
  ];
}
