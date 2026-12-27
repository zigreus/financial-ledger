// 서비스 워커(public/sw.js)가 앱 화면을 두고 지우는 순서 — 브라우저 없이 가짜 캐시로 그 파일을 그대로 돌린다.
// 화면 보관함 이름(SHELL_CACHE)을 올린 배포에서도, 열려 있는 옛 화면이 아직 안 불러온 파일은 남아 있어야 한다 (I-033, I-078)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const CODE = fs.readFileSync(path.resolve(__dirname, '../../../public/sw.js'), 'utf8');
const SHELL = CODE.match(/const SHELL_CACHE = '([^']+)'/)[1];
const ORIGIN = 'https://app.test';
const pathOf = r => new URL(typeof r === 'string' ? r : r.url, ORIGIN).pathname;

function makeCaches() {
  const stores = new Map();
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      match: async (r) => { const v = m.get(pathOf(r)); return v && v.clone(); },
      put: async (r, res) => { m.set(pathOf(r), res); },
      addAll: async (list) => { list.forEach(p => m.set(p, new Response('x'))); },
      keys: async () => [...m.keys()].map(p => ({ url: ORIGIN + p })),
      delete: async r => m.delete(pathOf(r)),
    };
  };
  return { stores, open, keys: async () => [...stores.keys()], delete: async n => stores.delete(n) };
}

const page = file => `<script src="/assets/${file}"></script>`;
const html = (body) => {
  const res = new Response(body, { headers: { 'Content-Type': 'text/html' } });
  Object.defineProperty(res, 'type', { value: 'basic' });
  const clone = res.clone.bind(res);
  res.clone = () => { const c = clone(); Object.defineProperty(c, 'type', { value: 'basic' }); return c; };
  return res;
};

function startWorker(caches, server) {
  const on = {};
  const self = {
    location: { origin: ORIGIN }, addEventListener: (type, fn) => { on[type] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
  };
  const fetch = async r => (['/', '/index.html'].includes(pathOf(r)) ? html(server.html) : new Response('x'));
  vm.runInNewContext(CODE, { self, caches, fetch, URL, Response, Set, Promise, setTimeout, clearTimeout });
  return async (type, event = {}) => {
    const waits = [];
    on[type]({ ...event, waitUntil: p => waits.push(p), respondWith: p => waits.push(p) });
    for (let i = 0; i < waits.length; i += 1) await waits[i]; // eslint-disable-line no-await-in-loop
  };
}

test('보관함 이름을 올린 첫 설치에서는 옛 화면의 파일을 남기고, 다음에 열 때 지운다', async () => {
  const caches = makeCaches();
  await (await caches.open('shell-old')).put('/index.html', html(page('old.js')));
  await (await caches.open('assets')).put('/assets/old.js', new Response('x'));
  const fire = startWorker(caches, { html: page('new.js') });

  await fire('install');
  await fire('activate');
  expect([...caches.stores.keys()].sort()).toEqual(['assets', SHELL].sort());
  expect([...caches.stores.get('assets').keys()].sort()).toEqual(['/assets/new.js', '/assets/old.js']);

  await fire('fetch', { request: { url: `${ORIGIN}/`, method: 'GET', mode: 'navigate' } });
  expect([...caches.stores.get('assets').keys()]).toEqual(['/assets/new.js']);
});
