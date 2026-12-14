// A self-contained study session. The exact same bytes can be delivered as a
// static attachment or published for interaction. No files or remote fonts.
export const STUDY_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
* { box-sizing:border-box }
body { margin:0; color:#fff5e8; font:15px/1.45 system-ui,sans-serif }
main { background:#171920; border:1px solid #34363c; border-radius:18px; overflow:hidden }
header, footer, .line { display:flex; align-items:center; justify-content:space-between; gap:12px }
header { padding:19px 24px; color:#eadaa9; font:600 12px/1.3 ui-monospace,monospace; letter-spacing:1.6px }
header span:last-child { color:#c7c5cb; letter-spacing:1px; white-space:nowrap }
.track { background:#353640; height:3px }
#bar { height:100%; background:#f5c792; width:25% }
section { display:grid; align-items:center; grid-template-columns:43% 1fr; min-height:305px; background:#13151d }
svg { width:100%; height:auto; display:block }
.copy { padding:34px 26px 34px 8px }
small { display:block; font-size:13px; color:#d6b897; font-weight:500; margin-bottom:12px }
h2 { margin:0; font:normal clamp(27px,4.7vw,38px)/1.13 Georgia,serif; letter-spacing:-.03em; text-wrap:balance }
p { color:#d8d6d4; margin:12px 0 0 }
footer { flex-wrap:wrap; padding:16px 22px; border-top:1px solid #2a2d36 }
button { border:1px solid #41434b; color:#eee; padding:11px 17px; border-radius:11px; background:transparent; font:600 14px system-ui; cursor:pointer; min-height:44px }
button:hover { background:#282b33 }
button:focus-visible { outline:2px solid white; outline-offset:3px }
#action { color:#251b0e; background:#f5c792; border-color:transparent }
#action:hover { background:#ffdfb8 }
#score { color:#c2c3ce; font-size:13px }
[hidden] { display:none }
@media(max-width:500px) {
  header,footer { padding:15px 16px }
  section { grid-template-columns:1fr }
  svg { height:180px }
  .copy { padding:0 20px 24px; min-height:132px }
  button { padding:10px 13px }
  #score { width:100% }
  .line { width:100% }
  #action { flex:1 }
}
</style>
</head>
<body>
<main>
<header><span>THE SOLAR SYSTEM</span><span id="count">01 / 04</span></header>
<div class="track"><div id="bar"></div></div>
<section>
<svg viewBox="0 0 300 270" role="img" aria-label="Saturn and its rings seen from above the equator">
<defs>
  <linearGradient id="bands" x1="0" y1="0" x2="0" y2="1">
    <stop stop-color="#bc8969"/><stop offset=".1" stop-color="#f4d5a1"/>
    <stop offset=".21" stop-color="#cf9160"/><stop offset=".24" stop-color="#e3ae75"/>
    <stop offset=".33" stop-color="#754d47"/><stop offset=".37" stop-color="#d4946d"/>
    <stop offset=".46" stop-color="#fce0aa"/><stop offset=".58" stop-color="#eac694"/>
    <stop offset=".62" stop-color="#c78760"/><stop offset=".72" stop-color="#efb581"/>
    <stop offset=".74" stop-color="#976044"/><stop offset=".8" stop-color="#b57957"/>
    <stop offset="1" stop-color="#80524c"/>
  </linearGradient>
  <radialGradient id="shade" cx=".27" cy=".19" r=".82">
    <stop offset=".32" stop-color="#f8c782" stop-opacity="0"/><stop offset=".74" stop-color="#241a28" stop-opacity=".32"/><stop offset="1" stop-color="#151520" stop-opacity=".94"/>
  </radialGradient>
</defs>
<g fill="#e8decb">
<circle cx="56" cy="58" r="1.4"/><circle cx="197" cy="36" r="1"/><circle cx="80" cy="210" r="1"/>
<circle cx="260" cy="212" r="1.5"/><circle cx="225" cy="191" r=".7"/><circle cx="34" cy="131" r=".9"/>
<circle cx="105" cy="236" r="1.4"/><circle cx="278" cy="76" r="1"/><circle cx="133" cy="39" r=".7"/>
<path d="M232 45l1 6 6 1-6 1-1 6-1-6-6-1 6-1zM50 90l1 5 5 1-5 1-1 5-1-5-5-1 5-1z"/>
</g>
<g transform="translate(150 138) rotate(-23)">
<g fill="none"><ellipse rx="137" ry="37" stroke="#a69381" stroke-width="4"/><ellipse rx="122" ry="31" stroke="#73655e" stroke-width="13"/></g>
<ellipse rx="78" ry="71" fill="url(#bands)"/><ellipse rx="78" ry="71" fill="url(#shade)"/>
<g fill="none"><path d="M-138 0a138 37 0 0 0 276 0" stroke="#dec7a6" stroke-width="4"/>
<path d="M-122 0a122 31 0 0 0 244 0" stroke="#d0af8b" stroke-width="11"/>
<path d="M-110 0a110 24 0 0 0 220 0" stroke="#857262" stroke-width="3"/>
<path d="M-132 0a132 34 0 0 0 264 0" stroke="#29232a" stroke-width="2"/></g>
</g></svg>
<div class="copy" aria-live="polite"><small id="topic">Saturn · Rings</small><h2 id="question">What are Saturn’s rings made of?</h2><p id="why" hidden></p></div>
</section>
<footer><span id="score">0 mastered</span><div class="line"><button id="again" hidden>Study again</button><button id="action">Reveal answer</button></div></footer>
</main>
<script>
const cards = [
  ["Rings","What are Saturn’s rings made of?","Mostly water ice.","The pieces range from tiny grains to chunks as big as mountains. Rock and dust give the rings color."],
  ["Density","Is Saturn denser than water?","No, its average density is lower.","Hydrogen and helium make up most of the planet."],
  ["Moons","Which moon has lakes of liquid methane?","Titan.","It is cold enough for methane to fall as rain and collect in lakes."],
  ["Orbit","How long is a year on Saturn?","About 29 Earth years.","Saturn travels a much longer path around the Sun than Earth does."]
];
const get=id=>document.getElementById(id);
let deck=[...cards], revealed=false;
function update(){
 const current=deck[0], count=cards.length-deck.length;
 get("score").textContent=count+" mastered";
 get("count").textContent="0"+Math.min(cards.length,count+1)+" / 04";
 get("bar").style.width=Math.min(100,25*(count+1))+"%";
 get("topic").textContent=current?"Saturn · "+current[0]:"Session complete";
 get("question").textContent=current?current[revealed?2:1]:"Four for four.";
 get("why").textContent=current?current[3]:"";
 get("why").hidden=!revealed;
 get("again").hidden=!revealed;
 get("action").textContent=current?(revealed?"Got it":"Reveal answer"):"Start over";
}
get("action").addEventListener("click",()=>{
 if(!deck.length)deck=[...cards];
 else if(revealed){deck.shift();revealed=false}
 else revealed=true;
 update();
});
get("again").addEventListener("click",()=>{
 deck.push(deck.shift());revealed=false;update();get("action").focus();
});
</script></body></html>`;
