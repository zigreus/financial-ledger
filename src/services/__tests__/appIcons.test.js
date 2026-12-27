// 앱 이름·아이콘 (I-078) — 이름은 여러 파일에 따로 적혀 있어 서로 같은지, 가리키는 아이콘 파일이 실제로 있는지 본다.
// 서비스 워커는 목록의 파일이 하나라도 없으면 설치되지 않아 연결 없이 열기가 멈춘다.
import fs from 'node:fs';
import path from 'node:path';
import { APP_NAME, OPERATOR_NAME } from '../../config';

const ROOT = path.resolve(__dirname, '../../..');
const PUBLIC = path.join(ROOT, 'public');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const manifest = JSON.parse(read('public', 'manifest.json'));
const pngSize = (file) => {
  const b = fs.readFileSync(path.join(PUBLIC, file));
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
};

test('manifest의 아이콘은 파일이 있고 적힌 크기와 같으며, 안드로이드가 모양대로 자를 아이콘(maskable)이 있다', () => {
  const icons = [...manifest.icons, ...manifest.shortcuts.flatMap(s => s.icons)];
  icons.forEach(i => expect([i.src, pngSize(i.src)]).toEqual([i.src, i.sizes]));
  expect(manifest.icons.filter(i => i.purpose === 'maskable').map(i => i.sizes)).toEqual(['192x192', '512x512']);
});

test('서비스 워커가 두는 아이콘은 모두 있고, manifest·index.html이 쓰는 아이콘을 빠짐없이 둔다', () => {
  const kept = [...read('public', 'sw.js').match(/const ICONS = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  kept.forEach(p => expect([p, fs.existsSync(path.join(PUBLIC, p))]).toEqual([p, true]));
  const linked = [...read('index.html').matchAll(/<link rel="(?:icon|apple-touch-icon)" href="([^"]+)"/g)].map(m => m[1]);
  expect(linked).toContain('/apple-touch-icon.png');
  expect(pngSize('apple-touch-icon.png')).toBe('180x180');
  expect(kept).toEqual(expect.arrayContaining([...linked, ...manifest.icons.map(i => i.src)]));
});

test('시작 화면·위쪽 막대·로그인 화면의 바탕은 아이콘과 같은 하늘색 (I-080)', () => {
  const sky = read('public', 'icon.svg').match(/<rect width="512" height="512" fill="(#[0-9A-F]{6})"/)[1];
  expect([manifest.background_color, manifest.theme_color]).toEqual([sky, sky]);
  expect(read('index.html')).toContain(`<meta name="theme-color" content="${sky}" />`);
  expect(read('src', 'index.css').match(/--c-sky-300: (#[0-9A-F]{6});/)[1]).toBe(sky);
  expect(read('src', 'components', 'LoginPage', 'LoginPage.css')).toMatch(/\.login-page \{[^}]*background: var\(--c-sky-300\);/);
});

test('앱 이름이 화면(config)·manifest·index.html·정적 페이지에서 같다', () => {
  expect([manifest.name, manifest.short_name]).toEqual([APP_NAME, APP_NAME]);
  expect(read('index.html')).toContain(`<title>${manifest.name}</title>`);
  ['privacy.html', 'terms.html'].forEach((f) => {
    const html = read('public', f);
    expect(html).toContain(`· ${manifest.name}</title>`);
    expect(html).toContain(`운영: ${OPERATOR_NAME}`);
  });
});
