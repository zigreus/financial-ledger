// @vitest-environment jsdom
// 오냥 고양이 (I-079) — 앱 아이콘과 같은 고양이인지, 상황마다 표정이 다른지
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import fs from 'fs';
import path from 'path';
import CatFace from '../CatFace';

global.IS_REACT_ACT_ENVIRONMENT = true;

let root, box;
beforeEach(() => { box = document.createElement('div'); document.body.appendChild(box); root = createRoot(box); });
afterEach(() => { act(() => root.unmount()); box.remove(); });

const draw = (mood) => { act(() => root.render(<CatFace mood={mood} />)); return box.querySelector('svg'); };
// 그림 조각을 순서대로 — 속성 적은 순서·이름 표기는 다를 수 있어 이름순으로 맞춘다
const shapes = (svg) => [...svg.querySelectorAll('rect,path,ellipse,circle')]
  .filter(el => !el.closest('clipPath'))
  .map(el => `${el.tagName} ${[...el.attributes].map(a => `${a.name}=${a.value}`).sort().join(' ')}`);

test("'오!' 고양이는 앱 아이콘과 같은 그림이다", () => {
  const icon = new DOMParser().parseFromString(
    fs.readFileSync(path.resolve(process.cwd(), 'public/icon.svg'), 'utf8'), 'image/svg+xml');
  expect(shapes(draw('oh'))).toEqual(shapes(icon.documentElement));
});

test('표정 다섯 가지가 서로 다르고, 모르는 표정이면 오!로 그린다', () => {
  const drawn = ['oh', 'smile', 'calm', 'tilt', 'worry'].map(m => draw(m).innerHTML);
  expect(new Set(drawn).size).toBe(5);
  expect(draw('nope').innerHTML).toBe(drawn[0]);
});

test('눈동자는 평온할 때만 일자로 가늘고, 놀라거나 걱정할 때는 동그랗다', () => {
  // 눈마다 [홍채, 눈동자] 순서로 그린다 — 눈동자의 가로 반지름
  const pupil = m => Number(draw(m).querySelectorAll('ellipse')[1].getAttribute('rx'));
  expect(pupil('calm')).toBeLessThan(15);
  for (const m of ['oh', 'smile', 'tilt', 'worry']) expect(pupil(m)).toBeGreaterThan(20);
});

test('꾸밈이라 화면 낭독기가 읽지 않는다', () => {
  const svg = draw('smile');
  expect(svg.getAttribute('aria-hidden')).toBe('true');
  expect(svg.textContent).toBe('');
});
