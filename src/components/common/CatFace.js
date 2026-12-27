import React from 'react';
import './CatFace.css';

const FUR = '#20242F';
const PINK = '#F58FA3';
const MOUTH = '#C9485F';
const TONGUE = '#FF9FAF';

// 몸·무늬·눈은 앱 아이콘(public/icon.svg)과 같은 그림 — 바꾸면 함께 바꾼다(CatFace.test.js가 본다)
const BODY = 'M76 407C76 340 81 280 93 218C98 191 122 184 143 198L211 244Q256 234 301 244L369 198C390 184 414 191 419 218C431 280 436 340 436 407V512H76Z';
const MASK = 'M76.2 387.1C77.1 328 82.2 273.8 93 218C98 191 122 184 143 198L211 244Q256 234 301 244L369 198C390 184 414 191 419 218C429.8 273.8 434.9 328 435.8 387.1C399.8 404 336 394 302 356C288 322 268 286 256 256C244 286 224 322 210 356C176 394 112.2 404 76.2 387.1Z';

const Eye = ({ x }) => (
  <>
    <ellipse cx={x} cy="328" rx="37" ry="40" fill="#B9DB6A" />
    <ellipse cx={x} cy="328" rx="26" ry="30" fill={FUR} />
    <circle cx={x + 8} cy="316" r="11" fill="#fff" />
    <circle cx={x - 9} cy="342" r="5" fill="#fff" />
  </>
);

/** 일자로 가늘어진 눈동자 — 고양이는 평온할 때 가늘어지고, 놀라거나 겁나면 동그랗게 커진다 */
const SlitEye = ({ x }) => (
  <>
    <ellipse cx={x} cy="328" rx="37" ry="40" fill="#B9DB6A" />
    <ellipse cx={x} cy="328" rx="9" ry="33" fill={FUR} />
    <circle cx={x + 13} cy="312" r="8" fill="#fff" />
  </>
);

const Nose = ({ y }) => (
  <path transform={`translate(256 ${y}) scale(1.2)`} d="M-13 -7H13L0 8Z" fill={PINK} stroke={PINK} strokeWidth="8" strokeLinejoin="round" />
);

const lip = { fill: 'none', stroke: FUR, strokeLinecap: 'round', strokeLinejoin: 'round' };

/** 놀란 '오!' — 앱 아이콘과 같은 입 */
const ohMouth = (
  <>
    <Nose y={370} />
    <ellipse cx="256" cy="434" rx="29" ry="36" fill={MOUTH} />
    <path d="M228.16 444.08A29 36 0 0 0 283.84 444.08Q256 424.28 228.16 444.08Z" fill={TONGUE} />
  </>
);

/** ㅅ 입술 아래로 활짝 벌린 입 */
const smileMouth = (
  <>
    <Nose y={364} />
    <path d="M231 408Q256 396 281 408C285 445.4 271 464 256 464C241 464 227 445.4 231 408Z" fill={MOUTH} />
    <ellipse cx="256" cy="446" rx="17" ry="12" fill={TONGUE} />
    <path d="M256 386V400M222 398Q239 416 256 400Q273 416 290 398" strokeWidth="9" {...lip} />
  </>
);

/** ㅅ 입술을 편하게 다문 입 */
const closedMouth = (
  <>
    <Nose y={370} />
    <path d="M256 390V408M224 404Q240 424 256 408Q272 424 288 404" strokeWidth="9" {...lip} />
  </>
);

/** 물결처럼 꾹 다문 입 */
const waveMouth = (
  <>
    <Nose y={370} />
    <path d="M220 420Q232 406 244 420T268 420T292 420" strokeWidth="9" {...lip} />
  </>
);

const MOODS = {
  oh: { mouth: ohMouth },
  smile: { mouth: smileMouth },
  calm: { mouth: closedMouth, eye: SlitEye },
  worry: { mouth: waveMouth },
  // 고개를 기울이면 몸 아래가 들리므로 몸을 칸 밖까지 내려 그린다
  tilt: { mouth: ohMouth, turn: 'rotate(-12 256 470) translate(0 -6)' },
};

/**
 * 오냥 고양이 (I-079) — 상황에 맞는 표정을 보이는 그림. 꾸밈이라 화면 낭독기는 읽지 않는다(뜻은 옆의 글이 전한다).
 *  - oh    놀란 '오!'(앱 아이콘과 같음): 첫 거래 안내
 *  - smile 활짝: 가계부를 불러오는 동안, 가계부 시작하기, 카드 대조가 모두 맞을 때
 *  - calm  일자 눈에 다문 ㅅ 입술: 평온할 때(카드 내역을 읽는 동안, 아직 계좌가 없을 때, 화면을 가려 둔 동안)
 *  - tilt  갸웃: 찾는 거래가 없을 때
 *  - worry 동그란 눈에 꾹 다문 입: 문제가 생겼을 때(불러오지 못함·화면 오류)
 * 머리글의 고양이는 상황과 상관없이 사용자가 눌러 고른 표정이다(displayPrefs의 HEADER_CATS, I-081).
 * 파일을 받지 않고 바로 그린다 — 연결이 없거나 화면 오류가 났을 때도 보이게.
 */
export default function CatFace({ mood = 'oh', size = 88 }) {
  const { mouth, turn, eye: Eyes = Eye } = MOODS[mood] || MOODS.oh;
  return (
    <svg className="cat-face" data-mood={mood} viewBox="0 0 512 512" width={size} height={size} aria-hidden="true" focusable="false">
      <rect width="512" height="512" fill="#A8D5FF" />
      <g transform={turn}>
        <path d={turn ? BODY.replace('V512', 'V640') : BODY} fill="#fff" />
        <path d={MASK} fill={FUR} />
        <Eyes x={173} />
        <Eyes x={339} />
        {mouth}
      </g>
    </svg>
  );
}
