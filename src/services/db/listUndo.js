// 목록 항목(카테고리·세부카테고리·결제수단·구성원·일정 유형) 지우기와 되살리기 — AI 명령의 되돌리기(I-068).
// 쓰는 곳이 없는 항목만 지운다(쓰는 항목은 각 delete 함수가 막거나, 이름이 비워지는 참조가 생긴다).
// 되살릴 때는 지울 때의 행을 새 번호로 다시 넣는다 — 순서·숨김·연말정산 분류 등 칸이 그대로 돌아오고, 병합 때 번호가 겹치지 않는다.

import { dbRowsToObjects, reinsert, withTransaction } from './common';
import {
  deleteBudgetCategory, deleteSubCategory, deletePaymentMethod, getBudgetCategoryUsage, getSubCategoryUsage, getPaymentMethodUsage,
} from './masterData';
import { deleteMember, getMemberUsage } from './members';
import { deleteCalendarEventType, getCalendarEventTypeUsageCount } from './calendar';
import { countCategoryBudgets } from './categoryBudgets';
import { getSetting, setSetting } from './settings';

const rows = (db, sql, params) => dbRowsToObjects(db.exec(sql, params));

/**
 * 지울 수 없는 이유 — 쓰는 곳이 있으면 그 내용, 없으면 ''.
 * kind: category | sub_category | payment_method | member | event_type, parent: 세부카테고리의 카테고리
 */
export function listItemInUse(db, kind, name, parent = '') {
  const used = usage => Object.values(usage).some(n => n > 0);
  if (kind === 'category') {
    if (used(getBudgetCategoryUsage(db, name))) return '거래·정기지출·즐겨찾기·할인 규칙에서 쓰고 있어요';
    return countCategoryBudgets(db, name) > 0 ? '카테고리 예산이 정해져 있어요' : '';
  }
  if (kind === 'sub_category') return used(getSubCategoryUsage(db, parent, name)) ? '거래·정기지출·즐겨찾기·할인 규칙에서 쓰고 있어요' : '';
  if (kind === 'payment_method') return used(getPaymentMethodUsage(db, name)) ? '거래·정기지출·즐겨찾기·할인 규칙·계좌 자동 출금·여행 충전 카드 기록에서 쓰고 있어요' : '';
  if (kind === 'member') return getMemberUsage(db, name) > 0 ? '거래의 \'누가\'에 쓰고 있어요' : '';
  if (kind === 'event_type') {
    const t = rows(db, 'SELECT value, is_system FROM calendar_event_types WHERE label = ?', [name])[0];
    if (t && t.is_system) return '기본 유형이라 지울 수 없어요';
    return t && getCalendarEventTypeUsageCount(db, t.value) > 0 ? '그 유형의 일정이 있어요' : '';
  }
  return '알 수 없는 목록이에요';
}

/**
 * 쓰는 곳이 없는 목록 항목을 지우고 되살릴 기록을 돌려준다 — 쓰는 곳이 있거나 없는 항목이면 오류.
 * 카테고리는 그 아래 세부카테고리도 함께(되살릴 때 함께), 여행 일정 자동 카테고리였으면 그 설정도 되살린다.
 */
export function deleteListItemForUndo(db, kind, name, parent = '') {
  const reason = listItemInUse(db, kind, name, parent);
  if (reason) throw new Error(reason);
  return withTransaction(db, () => {
    if (kind === 'category') {
      const row = rows(db, 'SELECT * FROM budget_categories WHERE name = ?', [name])[0];
      if (!row) throw new Error('없는 카테고리예요');
      const subs = rows(db, 'SELECT * FROM sub_categories WHERE budget_category = ?', [name]);
      const tripDefault = getSetting(db, 'trip_default_category', '') === name;
      deleteBudgetCategory(db, name);
      return { kind, rows: [row], subs, tripDefault };
    }
    if (kind === 'sub_category') {
      const row = rows(db, 'SELECT * FROM sub_categories WHERE budget_category = ? AND name = ?', [parent, name])[0];
      if (!row) throw new Error('없는 세부카테고리예요');
      const patterns = rows(db, 'SELECT * FROM auto_pattern_settings WHERE sub_category = ?', [name]);
      deleteSubCategory(db, parent, name);
      return { kind, rows: [row], patterns };
    }
    if (kind === 'payment_method') {
      const row = rows(db, 'SELECT * FROM payment_methods WHERE name = ?', [name])[0];
      if (!row) throw new Error('없는 결제수단이에요');
      deletePaymentMethod(db, row.id);
      return { kind, rows: [row] };
    }
    if (kind === 'member') {
      const row = rows(db, 'SELECT * FROM members WHERE name = ?', [name])[0];
      if (!row) throw new Error('없는 구성원이에요');
      deleteMember(db, name);
      return { kind, rows: [row] };
    }
    if (kind === 'event_type') {
      const row = rows(db, 'SELECT * FROM calendar_event_types WHERE label = ?', [name])[0];
      if (!row) throw new Error('없는 일정 유형이에요');
      deleteCalendarEventType(db, row.id);
      return { kind, rows: [row] };
    }
    throw new Error('알 수 없는 목록이에요');
  });
}

const TABLE = {
  category: 'budget_categories', sub_category: 'sub_categories', payment_method: 'payment_methods',
  member: 'members', event_type: 'calendar_event_types',
};
const KEY = { category: 'name', sub_category: 'name', payment_method: 'name', member: 'name', event_type: 'label' };

/**
 * 지운 목록 항목을 되살린다 — 그사이 같은 이름이 다시 생겼으면(직접 만듦·다른 기기와 합침) 되살리지 않고 false.
 */
export function restoreListItem(db, undo) {
  if (!undo || !TABLE[undo.kind]) return false;
  const [row] = undo.rows;
  const table = TABLE[undo.kind];
  const key = KEY[undo.kind];
  const where = undo.kind === 'sub_category' ? `${key} = ? AND budget_category = ?` : `${key} = ?`;
  const params = undo.kind === 'sub_category' ? [row[key], row.budget_category] : [row[key]];
  if (rows(db, `SELECT 1 FROM ${table} WHERE ${where}`, params).length) return false;
  if (undo.kind === 'event_type' && rows(db, 'SELECT 1 FROM calendar_event_types WHERE value = ?', [row.value]).length) return false;
  withTransaction(db, () => {
    reinsert(db, table, row);
    (undo.subs || []).forEach((sub) => {
      if (!rows(db, 'SELECT 1 FROM sub_categories WHERE budget_category = ? AND name = ?', [sub.budget_category, sub.name]).length) {
        reinsert(db, 'sub_categories', sub);
      }
    });
    (undo.patterns || []).forEach((p) => {
      db.run('INSERT OR IGNORE INTO auto_pattern_settings (sub_category, is_disabled) VALUES (?, ?)', [p.sub_category, p.is_disabled]);
    });
    if (undo.tripDefault && !getSetting(db, 'trip_default_category', '')) {
      setSetting(db, 'trip_default_category', row.name);
    }
  });
  return true;
}
