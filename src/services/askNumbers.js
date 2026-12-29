/**
 * 가계부 질문의 답에 쓴 숫자 살피기 (I-082) — AI가 쓴 금액·횟수·비율이 찾은 결과에 있는지 이 기기에서 견준다.
 *
 *  - 금액·비율은 결과의 값, 한 줄 안·한 칸(열) 안에서 더하고 빼고 나눈 값까지 있는 것으로 친다. 아무 값끼리 섞지 않는다 —
 *    값이 많으면 무엇이든 우연히 맞아 버린다.
 *  - 횟수(번·회·건)는 결과에 그대로 있는 값·줄 수·칸의 합계만.
 *  - 날짜는 숫자로 세지 않는다. 며칠·몇 개·몇 곳처럼 세는 말은 살피지 않는다(사용자가 목록으로 볼 수 있는 것).
 */

const UNITS = { 억: 1e8, 천만: 1e7, 백만: 1e6, 십만: 1e5, 만: 1e4, 천: 1e3 };
const SCALE = '억|천만|백만|십만|만|천';
const NUMBER_RE = new RegExp([
  '(약|대략|거의)?\\s*',
  `(((?:\\d[\\d,]*(?:\\.\\d+)?\\s*(?:${SCALE})\\s*)*)`,
  '(\\d[\\d,]*(?:\\.\\d+)?)?\\s*',
  '(개월|시간|주년|번째|원|엔|달러|유로|%|퍼센트|프로|배|번|회|건|곳|개|명|년|월|일|주|박|위|시|분|살)?)',
  '(대(?!비|신|로|략)|\\s*(?:정도|쯤|가량|안팎|남짓|내외)|\\s*(?:넘|이상|초과))?',
].join(''), 'g');
const PERCENT = new Set(['%', '퍼센트', '프로']);
const COUNTS = new Set(['번', '회', '건']);
const CHECKED = new Set(['원', '엔', '달러', '유로', '배', ...PERCENT, ...COUNTS]);

const MAX_GROUP = 12;    // 서로 더하고 빼 볼 값의 수
const MAX_RATIOS = 6;    // 한 칸에서 서로 나누어 볼 값의 수
const MAX_SINGLES = 16;  // 한 줄짜리 결과들과 앞의 말에서 서로 견줄 값의 수

/** 날짜를 지운 글 — 2026-06-15 · 2026-06 · 2026/6/15 · 2026.6.15 · 6/15 */
const dateless = text => String(text ?? '')
  .replace(/\d{4}-\d{1,2}(-\d{1,2})?/g, ' ')
  .replace(/(19|20)\d{2}\/\d{1,2}(\/\d{1,2})?/g, ' ')
  .replace(/(19|20)\d{2}\.\s?\d{1,2}\.\s?\d{1,2}\.?/g, ' ')
  .replace(/(^|[^\d.,/])\d{1,2}\/\d{1,2}(?![\d/])/g, '$1 ');

const toNumber = t => Number(t.replace(/,/g, ''));
const plainNumbers = text => [...dateless(text).matchAll(/\d[\d,]*(?:\.\d+)?/g)].map(m => toNumber(m[0]));

/** 글의 숫자 → [{ text, value, center, slack, kind }] — center ± slack 안에 있으면 같은 값. slack은 '32만원'처럼 줄여 말한 만큼(반올림) */
function answerNumbers(text) {
  return [...dateless(text).matchAll(NUMBER_RE)].flatMap((m) => {
    const [, about, said, scaled, plain, unit = '', tail = ''] = m;
    if (!scaled && !plain) return [];
    let value = 0;
    let step = 1;
    [...(scaled || '').matchAll(new RegExp(`(\\d[\\d,]*(?:\\.(\\d+))?)\\s*(${SCALE})`, 'g'))].forEach(([, n, dec = '', u]) => {
      value += toNumber(n) * UNITS[u];
      step = UNITS[u] / 10 ** dec.length;
    });
    if (plain) {
      value += toNumber(plain);
      step = 1 / 10 ** (plain.split('.')[1] || '').length;
    }
    if (!CHECKED.has(unit) && (unit || value < 1000)) return [];
    let slack = step / 2;
    let center = value;
    if (tail === '대' || /넘|이상|초과/.test(tail)) {   // 4만원대·30만원 넘게 — 그 값부터 위로
      slack = Math.max(step, tail === '대' ? 0 : value * 0.05) / 2;
      center = value + slack;
    } else if (about || tail) {
      slack = Math.max(slack, value * 0.05);
    }
    const kind = PERCENT.has(unit) ? 'percent' : (COUNTS.has(unit) && 'count') || (unit === '배' && 'times') || 'amount';
    return [{ text: said.trim(), value, center, slack, kind }];
  });
}

const sumsOf = list => list.flatMap((a, i) => list.slice(i + 1).flatMap(b => [a + b, a - b]));
const ratiosOf = list => list.flatMap((a, i) => list.flatMap((b, j) => (i !== j && b ? [a / b, (a - b) / b] : [])));

/** 찾은 결과와 앞의 말 → 있는 것으로 칠 값들 */
function knownValues(results, texts) {
  const direct = [];     // 그대로 있는 값 — 횟수는 이것만
  const sums = [];
  const ratios = [];
  const singles = texts.flatMap(t => [...plainNumbers(t), ...answerNumbers(t).map(x => x.value)]);
  let zero = false;
  direct.push(...singles);
  results.forEach((r) => {
    direct.push(r.rowCount);
    if (!r.rows.length || r.rows.some(row => row.some(c => c === '' || Number(c) === 0))) zero = true;
    r.rows.forEach((row) => {
      const values = row.flatMap(plainNumbers);
      direct.push(...values);
      if (r.rows.length === 1) singles.push(...values);
      if (values.length <= MAX_GROUP) {
        sums.push(...sumsOf(values));
        ratios.push(...ratiosOf(values));
      }
    });
    const width = r.rows[0]?.length || 0;
    for (let c = 0; c < width && r.rows.length > 1; c += 1) {
      const cells = r.rows.map(row => row[c]).filter(v => v !== '');
      const values = cells.map(Number);
      if (!values.length || !values.every(Number.isFinite)) continue;
      if (new Set(values).size < values.length) zero = true;   // 같은 값이 둘 — 차이가 0이라고 말할 수 있다
      if (values.length <= MAX_GROUP) sums.push(...sumsOf(values));
      if (values.length <= MAX_RATIOS) ratios.push(...ratiosOf(values));
      if (r.more) continue;                                    // 앞부분만 읽었으면 더한 값은 합계가 아니다
      const total = values.reduce((a, b) => a + b, 0);
      let running = 0;
      values.forEach((v) => {
        running += v;
        sums.push(running, total - running);
        if (total) ratios.push(v / total, running / total);
      });
      direct.push(total);
      sums.push(total / values.length);
    }
  });
  const recent = singles.slice(-MAX_SINGLES);
  sums.push(...sumsOf(recent));
  ratios.push(...ratiosOf(recent));
  if (new Set(recent).size < recent.length || singles.includes(0)) zero = true;
  return { direct, sums, ratios, zero };
}

/** 답의 숫자 중 찾은 결과·줄 수·질문·앞의 답 어디에도 없는 것 */
export function unknownNumbers(answer, { results = [], texts = [] }) {
  const known = knownValues(results, texts);
  const has = (list, x, scale = 1) => list.some(k => Math.abs(Math.abs(k * scale) - x.center) <= x.slack + 1e-9 * Math.max(1, x.center));
  const found = (x) => {
    if (!x.value) return known.zero;
    if (has(known.direct, x)) return true;
    if (x.kind === 'count') return false;
    if (x.kind === 'percent') return has(known.direct, x, 100) || has(known.ratios, x, 100);
    if (x.kind === 'times') return has(known.ratios, x);
    return has(known.sums, x) || has(known.ratios, x);         // 합계 ÷ 건수 = 한 번에 얼마
  };
  return [...new Set(answerNumbers(answer).filter(x => !found(x)).map(x => x.text))];
}
