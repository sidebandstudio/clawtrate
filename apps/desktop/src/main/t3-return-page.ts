// The page the browser shows once T3 Code's sign-in has come back to this computer
// (t3-return.ts answers the one return with it). One self-contained document: its styles and its
// drawing are inside it, it loads nothing and runs no script. A small creature hops in and waves,
// a check pops beside it, once; after that the creature only bobs and blinks. Reduced motion shows
// the finished picture at once. It follows the system's light or dark setting.

const STYLE = `
:root{--bg:#101112;--ink:#f3f3f2;--dim:#9b9ea3;--body:#45bdf5;--shade:#2b97cc;--eye:#fff;--pupil:#16181b;--ok:#3fe0bd;--ok-ink:#06231d}
@media (prefers-color-scheme:light){:root{--bg:#f7f7f5;--ink:#16181b;--dim:#5b5f66}}
html,body{height:100%;margin:0}
body{display:grid;place-items:center;background:var(--bg);color:var(--ink);font:16px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;text-align:center}
main{padding:24px}
svg{display:block;width:200px;height:175px;margin:0 auto;overflow:visible}
h1{font-size:22px;font-weight:600;margin:10px 0 6px}
p{margin:0;color:var(--dim);font-size:15px}
.creature,.claw,.pupil,.check,.spark{transform-box:fill-box}
.creature{transform-origin:center bottom;animation:hop .7s cubic-bezier(.2,1.4,.4,1) both,bob 3.2s ease-in-out 1.6s infinite}
.claw{animation:wave .9s ease-in-out .55s 2 both}
.claw.left{transform-origin:right bottom;--turn:-24deg}
.claw.right{transform-origin:left bottom;--turn:24deg}
.pupil{transform-origin:center;animation:blink 4s ease-in-out 2s infinite}
.check{transform-origin:center;animation:pop .45s cubic-bezier(.2,1.6,.4,1) .9s both}
.tick{stroke-dasharray:22;stroke-dashoffset:22;animation:draw .3s ease-out 1.15s forwards}
.spark{transform-origin:center;opacity:0;animation:spark .7s ease-out 1s both}
@keyframes hop{from{transform:translateY(26px) scale(.6);opacity:0}to{transform:none;opacity:1}}
@keyframes bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}
@keyframes wave{0%,100%{transform:rotate(0)}50%{transform:rotate(var(--turn))}}
@keyframes blink{0%,46%,54%,100%{transform:scaleY(1)}50%{transform:scaleY(.1)}}
@keyframes pop{from{transform:scale(0);opacity:0}to{transform:scale(1);opacity:1}}
@keyframes draw{to{stroke-dashoffset:0}}
@keyframes spark{0%{opacity:0;transform:translate(0,0) scale(.4)}30%{opacity:1}100%{opacity:0;transform:translate(var(--dx),var(--dy)) scale(1)}}
@media (prefers-reduced-motion:reduce){.creature,.claw,.pupil,.check{animation:none}.tick{animation:none;stroke-dashoffset:0}.spark{display:none}}
`;

const DRAWING = `
<svg viewBox="0 0 160 140" aria-hidden="true">
<g class="creature">
<g stroke="var(--shade)" stroke-width="4" stroke-linecap="round" fill="none"><path d="M58 110l-9 9"/><path d="M68 114l-5 11"/><path d="M92 114l5 11"/><path d="M102 110l9 9"/></g>
<g class="claw left"><path d="M56 88Q42 84 38 70" stroke="var(--body)" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M27 68a11 11 0 1 1 19 7l-8-7 3-10a11 11 0 0 0-14 10z" fill="var(--body)"/></g>
<g class="claw right"><path d="M104 88Q118 84 122 70" stroke="var(--body)" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M133 68a11 11 0 1 0-19 7l8-7-3-10a11 11 0 0 1 14 10z" fill="var(--body)"/></g>
<path d="M68 72L65 54M92 72L95 54" stroke="var(--body)" stroke-width="6" stroke-linecap="round"/>
<ellipse cx="80" cy="92" rx="30" ry="24" fill="var(--body)"/>
<path d="M51 98a30 22 0 0 0 58 0a30 20 0 0 1-58 0z" fill="var(--shade)" opacity=".55"/>
<circle cx="65" cy="50" r="9" fill="var(--eye)"/><circle cx="95" cy="50" r="9" fill="var(--eye)"/>
<circle class="pupil" cx="66.5" cy="51" r="4" fill="var(--pupil)"/><circle class="pupil" cx="96.5" cy="51" r="4" fill="var(--pupil)"/>
<path d="M71 96Q80 104 89 96" stroke="var(--pupil)" stroke-width="3" stroke-linecap="round" fill="none"/>
</g>
<g fill="var(--ok)">
<circle class="spark" cx="136" cy="34" r="2.5" style="--dx:-20px;--dy:-18px"/><circle class="spark" cx="136" cy="34" r="2" style="--dx:2px;--dy:-26px"/>
<circle class="spark" cx="136" cy="34" r="2.5" style="--dx:22px;--dy:-14px"/><circle class="spark" cx="136" cy="34" r="2" style="--dx:26px;--dy:10px"/>
<circle class="spark" cx="136" cy="34" r="2" style="--dx:8px;--dy:26px"/><circle class="spark" cx="136" cy="34" r="2.5" style="--dx:-24px;--dy:8px"/>
</g>
<g class="check"><circle cx="136" cy="34" r="14" fill="var(--ok)"/><path class="tick" d="M129.5 34.5l4.5 4.5 8.5-9.5" stroke="var(--ok-ink)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/></g>
</svg>
`;

/** The whole page: what the browser gets for the one request that is the attempt's return. */
export const T3_RETURN_PAGE =
  '<!doctype html><html lang="en"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<meta name="color-scheme" content="dark light"><title>Clawtrate</title>' +
  `<style>${STYLE}</style><main>${DRAWING}` +
  "<h1>Signed in to T3 Code</h1>" +
  "<p>You can close this tab and go back to Clawtrate.</p></main></html>";
