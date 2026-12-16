// ホームの絵記号。見出しと操作名は HTML 側に置く。
export const sprout = '<img class="sprout" src="/assets/sprout.svg" alt="">';

const marks = {
  staff: `<rect x="11" y="9" width="58" height="54" rx="6" fill="#fff"/><path d="M21 9v54m-14-43h7M7 35h7M7 50h7"/>
    <circle cx="45" cy="27" r="8" fill="#ffe2b0"/><path fill="#81c4a0" d="M31 51a14 13 0 0 1 28 0Z"/>
    <path stroke="#efa816" d="m78 16 5-8m1 16 9-2"/>`,
  people: `<circle cx="56" cy="23" r="11" fill="#ffe7cb"/><path fill="#76bee8" d="M39 57v-4a19 15 0 0 1 38 0v4Z"/>
    <circle cx="30" cy="21" r="14" fill="#ffe7cb"/><path fill="#fff" d="M8 62v-5a22 18 0 0 1 44 0v5Z"/>
    <path stroke="#26a989" d="m77 12 3-7m3 14 9-4"/>`,
  org_status: `<rect x="7" y="10" width="68" height="48" rx="5" fill="#fff"/><path d="M28 65h26M41 58v7"/>
    <path d="M22 46v-9m15 9V28m15 18V34m13 12V20" stroke-width="7" stroke="#e78460"/>
    <path stroke="#f2a22a" d="m82 14 4-7m0 16 9-4"/>`,
  payroll: `<rect x="10" y="5" width="48" height="59" rx="5" fill="#fff"/><rect x="20" y="15" width="28" height="11" rx="2" fill="#a6dacd"/>
    <path d="M22 37h1m10 0h1m10 0h1M22 48h1m10 0h1m10 0h1" stroke-width="5"/>
    <circle cx="65" cy="46" r="19" fill="#ffe685"/><path d="m58 37 7 9 7-9m-7 9v10m-7-10h14m-14 5h14"/>
    <path stroke="#efa816" d="m73 16 4-8m2 15 9-3"/>`,
  consult: `<path fill="#fffbee" d="M50 33c22-2 33 14 23 25l2 8-12-5c-19 4-31-5-30-16Z"/>
    <path fill="#fff" d="M33 6C5 6-2 32 14 42l-3 10 13-7C64 54 69 6 33 6Z"/>
    <path stroke-width="5" d="M22 26h.1m10 0h.1m10 0h.1"/>
    <path fill="#ffcf29" stroke="#ffca18" d="m75 9 4 10 11 1-8 7 2 10-10-5-9 4 2-10-7-7 11-.5Z"/>
    <path stroke="#ffbb17" d="m86 10 4-5m0 11 6-2"/>`,
  search: `<path fill="#fff" d="M9 7h46v55H9z"/><path d="M18 19h27m-27 9h16m-16 9h9"/>
    <path stroke-width="9" d="m65 48 15 14"/><circle cx="53" cy="36" r="17" fill="#bcf2e3"/>
    <path stroke="#fff" d="M44 35q2-7 9-8"/><path stroke="#f3af25" d="m74 18 5-7m1 14 9-2"/>`,
  docs_new: `<g transform="rotate(-3 32 34)"><rect x="9" y="7" width="50" height="55" rx="3" fill="#fffef8"/>
    <path stroke="#76ac96" d="M19 21h29m-29 10h29m-29 10h16"/></g>
    <path fill="#86cdf9" d="m48 53 24-30q5-6 10-2t1 9L58 61l-13 4Z"/><path d="m49 53 9 8"/>
    <path stroke="#35a589" d="m76 10 2-7m7 12 6-5"/>`,
  play: `<path stroke="#a88851" fill="#fff4c3" d="M32 24h32v17H32Z"/>
    <path fill="#fc8873" stroke="#b74b40" d="M47 4 22 28h50Z"/>
    <rect stroke="#d99a13" fill="#ffdb63" x="12" y="42" width="32" height="22" rx="2"/>
    <rect stroke="#4280a1" fill="#86d1ee" x="51" y="39" width="28" height="25" rx="3"/>
    <path stroke="#fa914d" d="m78 15 3-8m5 15 6-4"/>`,
  shift: `<rect x="8" y="12" width="63" height="50" rx="7" fill="#fffef7"/>
    <path d="M9 26h61M24 6v12M54 6v12"/><path stroke="#72aa73" stroke-width="6" stroke-linecap="square" d="M24 38h1m14 0h1m14 0h1M24 51h1m14 0h1"/>
    <path stroke="#efa816" d="m79 13 5-7m0 15 8-2"/>`,
};
marks.people_hq = marks.people;
marks.docs_hq = marks.docs_new;

export function taskIcon(key, fallback) {
  if (!marks[key]) return fallback;
  return `<svg class="task-icon" viewBox="0 0 100 70" fill="none" stroke="#205e42" stroke-linecap="round" stroke-linejoin="round" stroke-width="3.7" aria-hidden="true">${marks[key]}</svg>`;
}
