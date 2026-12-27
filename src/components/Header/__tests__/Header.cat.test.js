/**
 * @vitest-environment jsdom
 */
// 왼쪽 위 오냥을 누르면 고양이 표정이 바뀌고 이 기기가 기억한다 (I-081)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Header from '../Header';
import { HEADER_CATS, HEADER_CAT_KEY, resetDisplayPrefsWatch, setHeaderCat } from '../../../services/displayPrefs';

vi.mock('@azure/msal-react', () => ({ useMsal: () => ({ accounts: [] }) }));

global.IS_REACT_ACT_ENVIRONMENT = true;

let el, root;
beforeEach(() => { window.localStorage.clear(); resetDisplayPrefsWatch(); });
afterEach(() => { act(() => root.unmount()); });

function open(props) {
  el = document.createElement('div');
  root = createRoot(el);
  act(() => { root.render(<Header onRefresh={() => {}} onSettings={() => {}} onLogout={() => {}} {...props} />); });
}
/** 앱을 닫았다가 다시 열기 — 이번에 고른 값은 잊고 저장소에 남은 것만 */
function reopen(props) {
  act(() => root.unmount());
  resetDisplayPrefsWatch();
  open(props);
}
const cat = () => el.querySelector('.header-cat');
const mood = () => cat().querySelector('.cat-face').getAttribute('data-mood');
const tap = () => act(() => { cat().click(); });

test('누를 때마다 다음 표정으로 바뀌고, 한 바퀴 돌면 처음의 오!로 돌아온다', () => {
  open();
  expect(cat().textContent).toBe('오냥');   // 이름을 눌러도 바뀐다
  const seen = [mood()];
  HEADER_CATS.forEach(() => { tap(); seen.push(mood()); });
  expect(seen).toEqual(['oh', 'smile', 'calm', 'tilt', 'worry', 'oh']);
  expect(window.localStorage.getItem(HEADER_CAT_KEY)).toBeNull();   // 기본은 저장하지 않는다
});

test('고른 표정은 앱을 다시 열어도 그대로고, 모르는 값이면 오!', () => {
  open();
  tap();
  tap();
  expect(window.localStorage.getItem(HEADER_CAT_KEY)).toBe('calm');
  reopen();
  expect(mood()).toBe('calm');
  expect(cat().getAttribute('aria-label')).toBe('오냥 — 고양이 표정 바꾸기 (지금 느긋)');
  window.localStorage.setItem(HEADER_CAT_KEY, 'dog');
  reopen();
  expect(mood()).toBe('oh');
});

test('다른 곳(AI 명령)에서 바꿔도 머리글에 바로 보인다', () => {
  open();
  act(() => setHeaderCat('tilt'));
  expect(mood()).toBe('tilt');
});

test('공유받은 가계부가 있으면 이름은 가계부 바꾸기 그대로고, 고양이만 표정을 바꾼다', () => {
  const onSwitchLedger = vi.fn();
  open({ ledgerName: '엄마 가계부', onSwitchLedger });
  expect(cat().textContent).toBe('');
  tap();
  expect(mood()).toBe('smile');
  expect(onSwitchLedger).not.toHaveBeenCalled();
  act(() => { el.querySelector('.header-title-btn').click(); });
  expect(onSwitchLedger).toHaveBeenCalledTimes(1);
  expect(mood()).toBe('smile');
});
