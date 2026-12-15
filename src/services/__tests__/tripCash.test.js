// 여행 현금 지갑 — 넣은 기록 없이 쓴 현금(B-104), 교통카드 같은 충전 카드 지갑(I-076)
import initSqlJs from 'sql.js';
import {
  createDatabase, SCHEMA_VERSION, addCalendarEvent, addEventCountry, addTransaction, addPaymentMethod, getPaymentMethods,
  addEventCashFlow, getEventWallets, getEventUntrackedCash, getEventCashLedger, getEventCountries, getWalletRate,
  chargeCardWallet, moveWalletMoney, deleteEventCashFlow, getCashFlowLinks, reconcileEventWallet, closeEventWallet,
  getPaymentMethodUsage, deletePaymentMethod, getAllPaymentMethods, addAccount, getAccountTransactions,
} from '../dbManager';

let SQL;
beforeAll(async () => { SQL = await initSqlJs(); });

function makeDb() {
  const { db } = createDatabase(SQL, null);
  addPaymentMethod(db, '현금');
  addPaymentMethod(db, '신한카드');
  const trip = addCalendarEvent(db, { title: '히로시마', date_from: '2026-12-13', date_to: '2026-12-15', event_type: 'trip' });
  addEventCountry(db, trip, '일본', 'JPY', 8.23);
  const spend = (method, jpy, extra = {}) => addTransaction(db, {
    payment_method: method, date: '2026-12-14', budget_category: '여행', detail: extra.detail || '지출',
    amount: Math.round(jpy * 8.23), event_id: trip, foreign_amounts: jpy ? { JPY: jpy } : {}, ...extra,
  });
  const exchange = (jpy, krw) => addEventCashFlow(db, {
    event_id: trip, date: '2026-12-13', type: 'exchange', currency: 'JPY', amount: jpy, krw_cost: krw,
  });
  return { db, trip, spend, exchange };
}
const view = ws => ws.map(w => [w.method, w.currency, Math.round(w.balance * 100) / 100]);

describe('넣은 기록 없이 쓴 현금 (B-104)', () => {
  test('엔화 환전·출금 기록이 없으면 현금으로 적은 엔화를 남은 현금에서 빼지 않는다 — 마이너스 지갑이 없다', () => {
    const { db, trip, spend } = makeDb();
    spend('현금', 2000, { detail: '전철' });
    spend('현금', 506, { detail: '자판기' });
    spend('신한카드', 5000, { detail: '라멘' });

    expect(getEventWallets(db, trip)).toEqual([]);
    expect(getEventCashLedger(db, trip)).toEqual([]);

    const untracked = getEventUntrackedCash(db, trip);
    expect(untracked).toHaveLength(1);
    expect(untracked[0]).toMatchObject({ wallet: '', method: '현금', currency: 'JPY', amount: 2506 });
    expect(untracked[0].rows.map(r => r.note)).toEqual(['전철', '자판기']);
  });

  test('원화 현금 사용은 원화 지갑이 없으면 알리지도 않는다 (늘 있는 일)', () => {
    const { db, trip } = makeDb();
    addTransaction(db, { payment_method: '현금', date: '2026-12-13', budget_category: '여행', detail: '공항버스', amount: 17000, event_id: trip });
    expect(getEventWallets(db, trip)).toEqual([]);
    expect(getEventUntrackedCash(db, trip)).toEqual([]);
  });

  test('환전 기록이 있으면 예전처럼 쓴 만큼 빠지고, 더 쓰면 마이너스로 알린다', () => {
    const { db, trip, spend, exchange } = makeDb();
    exchange(10000, 90000);
    spend('현금', 2506);
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', 7494]]);
    expect(getEventUntrackedCash(db, trip)).toEqual([]);
    spend('현금', 9000);
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', -1506]]);
  });
});

describe('교통카드 지갑 (I-076)', () => {
  test('스키마 — event_cash_flows.wallet이 생기고, 예전 파일을 열면 한 번만 다시 저장한다', () => {
    const { db } = makeDb();
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(10);
    const cols = db.exec('PRAGMA table_info(event_cash_flows)')[0].values.map(r => r[1]);
    expect(cols).toContain('wallet');

    const old = createDatabase(SQL, null).db;
    old.run('ALTER TABLE event_cash_flows DROP COLUMN wallet');
    old.run('PRAGMA user_version = 9');
    const reopened = createDatabase(SQL, old.export());
    expect(reopened.didMigrate).toBe(true);
    expect(reopened.migrationErrors).toEqual([]);
    expect(createDatabase(SQL, reopened.db.export()).didMigrate).toBe(false);
  });

  test('현금으로 충전 — 현금이 줄고 카드 잔액이 생기며, 그 카드로 낸 교통비가 카드에서 빠진다', () => {
    const { db, trip, spend, exchange } = makeDb();
    exchange(10000, 90000);
    chargeCardWallet(db, { event_id: trip, date: '2026-12-13', currency: 'JPY', amount: 2000, card: 'ICOCA', create_card: true, source: 'cash' });

    expect(getPaymentMethods(db)).toContain('ICOCA');
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', 8000], ['ICOCA', 'JPY', 2000]]);
    const card = getEventWallets(db, trip).find(w => w.wallet === 'ICOCA');
    expect(card.avgRate).toBe(9);            // 현금의 원가 환율을 그대로 넘겨받는다
    // 지갑 사이 이동은 새로 산 엔화가 아니다 — 일정 환율은 환전 기록 그대로
    expect(getEventCountries(db, trip)[0].exchange_rate).toBe(9);

    spend('ICOCA', 230, { detail: '노면전차' });
    spend('ICOCA', 240, { detail: '노면전차' });
    spend('현금', 1000, { detail: '오코노미야키' });
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', 7000], ['ICOCA', 'JPY', 1530]]);

    const ledger = getEventCashLedger(db, trip);
    expect(ledger.filter(r => r.wallet === 'ICOCA').map(r => [r.kind, r.type, r.amount]))
      .toEqual([['flow', 'transfer_in', 2000], ['spend', 'spend', -230], ['spend', 'spend', -240]]);
  });

  test('남은 현금보다 많이 충전하면 막고, 새 카드(결제수단)도 남기지 않는다', () => {
    const { db, trip, exchange } = makeDb();
    exchange(1000, 9000);
    expect(() => chargeCardWallet(db, {
      event_id: trip, currency: 'JPY', amount: 2000, card: 'ICOCA', create_card: true, source: 'cash',
    })).toThrow('보다 많이 옮길 수 없습니다');
    expect(getPaymentMethods(db)).not.toContain('ICOCA');
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', 1000]]);
  });

  test('현금 기록이 없으면 현금에서 충전할 수 없다 — 그 밖의 돈으로 적으면 된다', () => {
    const { db, trip } = makeDb();
    addPaymentMethod(db, 'ICOCA');
    expect(() => chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 2000, card: 'ICOCA', source: 'cash' }))
      .toThrow('현금 기록');
    chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 2000, card: 'ICOCA', source: 'krw' });
    const [w] = getEventWallets(db, trip);
    expect(view([w])).toEqual([['ICOCA', 'JPY', 2000]]);
    expect(w.krwCost).toBe(0);
    expect(getWalletRate(db, trip, w)).toBe(8.23); // 낸 원화를 모르면 일정 환율로
  });

  test('원화로 충전하고 계좌를 고르면 계좌 출금으로도 적고, 일정 환율에 반영한다', () => {
    const { db, trip } = makeDb();
    const acct = addAccount(db, { name: '생활비 통장', initial_balance: 500000 });
    chargeCardWallet(db, {
      event_id: trip, date: '2026-12-13', currency: 'JPY', amount: 3000, card: '교통카드', create_card: true,
      source: 'krw', krw_cost: 27000, account_id: acct,
    });
    expect(view(getEventWallets(db, trip))).toEqual([['교통카드', 'JPY', 3000]]);
    expect(getAccountTransactions(db, acct).map(t => [t.type, t.amount, t.description]))
      .toEqual([['expense', 27000, '교통카드 충전']]);
    expect(getEventCountries(db, trip)[0].exchange_rate).toBe(9);
  });

  test('목록에 없는 카드, 현금이라는 이름, 0원 충전은 막는다', () => {
    const { db, trip } = makeDb();
    expect(() => chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 1000, card: 'PASMO', source: 'krw' }))
      .toThrow("'PASMO'");
    expect(() => chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 1000, card: '현금', source: 'krw' }))
      .toThrow('카드 이름');
    expect(() => chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 0, card: 'ICOCA', create_card: true, source: 'krw' }))
      .toThrow('금액');
    expect(() => addEventCashFlow(db, { event_id: trip, date: '2026-12-13', currency: 'JPY', amount: 1000, wallet: 'PASMO' }))
      .toThrow('결제수단 목록');
  });

  test('충전 기록을 지우면 짝(현금 쪽)도 함께 지워 두 지갑이 원래대로', () => {
    const { db, trip, exchange } = makeDb();
    exchange(10000, 90000);
    const { inId, outId } = chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 2000, card: 'ICOCA', create_card: true, source: 'cash' });
    const links = getCashFlowLinks(db, inId);
    expect(links.pairFlow).toMatchObject({ id: outId, wallet: '', type: 'transfer_out', amount: -2000 });
    deleteEventCashFlow(db, inId);
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', 10000]]);
  });

  test('카드 잔액 맞추기 — 모자란 만큼 그 카드로 쓴 지출로 적거나 잔액만 맞춘다', () => {
    const { db, trip, exchange } = makeDb();
    exchange(10000, 90000);
    chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 2000, card: 'ICOCA', create_card: true, source: 'cash' });
    reconcileEventWallet(db, {
      event_id: trip, wallet: 'ICOCA', currency: 'JPY', actual: 1700, mode: 'expense', date: '2026-12-14',
      budget_category: '여행', sub_category: '',
    });
    const tx = db.exec("SELECT payment_method, amount, foreign_amounts, detail FROM transactions WHERE detail LIKE '미기록%'")[0].values[0];
    expect(tx).toEqual(['ICOCA', 2700, '{"JPY":300}', '미기록 ICOCA 사용 (정산)']);
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', 8000], ['ICOCA', 'JPY', 1700]]);

    reconcileEventWallet(db, { event_id: trip, wallet: 'ICOCA', currency: 'JPY', actual: 1800, mode: 'adjust' });
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', 8000], ['ICOCA', 'JPY', 1800]]);
  });

  test('여행 끝 — 카드를 환불받아 현금으로, 또는 다음 여행으로 카드째 이월', () => {
    const { db, trip, exchange } = makeDb();
    const next = addCalendarEvent(db, { title: '오사카', date_from: '2027-03-01', event_type: 'trip' });
    exchange(10000, 90000);
    chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 2000, card: 'ICOCA', create_card: true, source: 'cash' });

    closeEventWallet(db, { event_id: trip, wallet: 'ICOCA', currency: 'JPY', mode: 'tocash', date: '2026-12-15' });
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', 10000], ['ICOCA', 'JPY', 0]]);
    expect(() => closeEventWallet(db, { event_id: trip, wallet: '', currency: 'JPY', mode: 'tocash' })).toThrow('현금 지갑');

    chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 1500, card: 'ICOCA', source: 'cash' });
    closeEventWallet(db, { event_id: trip, wallet: 'ICOCA', currency: 'JPY', mode: 'carryover', target_event_id: next, date: '2026-12-15' });
    expect(view(getEventWallets(db, next))).toEqual([['ICOCA', 'JPY', 1500]]);
    expect(getEventWallets(db, next)[0].krwCost).toBe(13500);
    expect(view(getEventWallets(db, trip))).toEqual([['현금', 'JPY', 8500], ['ICOCA', 'JPY', 0]]);
  });

  test('카드 거래에 현지 금액을 안 적었으면 잔액에서 빼지 않고 알린다', () => {
    const { db, trip } = makeDb();
    chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 2000, card: 'ICOCA', create_card: true, source: 'krw' });
    addTransaction(db, { payment_method: 'ICOCA', date: '2026-12-14', budget_category: '여행', detail: '전철', amount: 1900, event_id: trip });
    expect(view(getEventWallets(db, trip))).toEqual([['ICOCA', 'JPY', 2000]]);
    expect(getEventUntrackedCash(db, trip).map(g => [g.method, g.currency, g.amount])).toEqual([['ICOCA', 'KRW', 1900]]);
  });

  test('충전 기록이 있는 결제수단은 지울 수 없다 (잔액을 셀 수 없게 되므로)', () => {
    const { db, trip } = makeDb();
    chargeCardWallet(db, { event_id: trip, currency: 'JPY', amount: 2000, card: 'ICOCA', create_card: true, source: 'krw' });
    expect(getPaymentMethodUsage(db, 'ICOCA').cashWallets).toBe(1);
    const id = getAllPaymentMethods(db).find(m => m.name === 'ICOCA').id;
    expect(() => deletePaymentMethod(db, id)).toThrow('사용 중');
    expect(getPaymentMethodUsage(db, '신한카드').cashWallets).toBe(0);
  });

  test('지갑 사이 이동 — 같은 곳끼리, 기록 없는 카드에서는 옮기지 않는다', () => {
    const { db, trip, exchange } = makeDb();
    exchange(10000, 90000);
    addPaymentMethod(db, 'ICOCA');
    expect(() => moveWalletMoney(db, { event_id: trip, currency: 'JPY', amount: 100, from_wallet: '', to_wallet: '현금' }))
      .toThrow('같습니다');
    expect(() => moveWalletMoney(db, { event_id: trip, currency: 'JPY', amount: 100, from_wallet: 'ICOCA', to_wallet: '' }))
      .toThrow('잔액 기록이 없습니다');
  });
});
