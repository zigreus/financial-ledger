/**
 * 한국 음력 표 — 음력 1950년 ~ 2049년 (우주항공청(옛 한국천문연구원) 기준, I-069)
 *
 * 해마다 값 하나(36진수):
 *   (설날의 양력 날짜가 그해 1월 1일부터 며칠 뒤인지 << 17) | (윤달, 없으면 0 << 13) | 달 크기 비트
 * 달 크기 비트는 1월부터 차례로(윤달은 그 달 바로 뒤에) 한 비트씩, 1이면 30일·0이면 29일.
 * 한국 음력은 중국 음력과 며칠 다른 해가 있어 중국 표를 쓰지 않는다.
 * 2050년부터는 넣지 않았다 — 음력 반복 일정은 2049년(음력)까지만 보인다.
 */
export const LUNAR_FIRST_YEAR = 1950;

export const LUNAR_TABLE = (
  '3o2el,2t6zx,221d6,3fooi,2nlb8,1tavd,3a2bu,2dtw5,3tpqu,2ys7q,24yph,3ih91,2qd3m,1w7fp,3cvqd,2hz62,1nlau,31me3,2atee,3o2ga,'
  + '2t74p,221qq,3igk2,2kqw5,1qmob,378ln,2dsbv,3qv1p,2vz3f,24yuh,3lay1,2qefm,1w9wl,3cvfp,2jsr1,3wity,31kty,27u0d,3qvv8,2t7l5,'
  + '222z6,3ihzm,2nl7q,1qdzq,34fh3,2dsc6,3tpwa,2ysic,24t6x,3l9op,2qd1v,1tfl3,3a0q3,2f597,1ngpm,31kyy,281g5,3qwtg,2w095,1z98z,'
  + '3fo2d,2kqi5,1qdzx,34fjh,2dz8q,3tosy,2ytut,24w22,3lave,2qdud,1w8q5,3a0ra,2f5bp,1ngru,34es2,27smd,3o49x,2w0ui,21zme,3cvbv,'
  + '2kqje,1qe39,378tl,2ec7m,3tp3m,2ytd1,250zv,3ih57,2njjf,1tisb,3a0rx,2f5gp,1nhw2,34g42,2auxx,3o3z9,2t6x9,1z831,3fmie,2hxh1'
).split(',').map(s => parseInt(s, 36));
