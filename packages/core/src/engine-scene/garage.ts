// Shared vector artwork. The two renderers supply their bundled mark for the single image.
// The only variable text in the drawing is a short, numeric version. Longer build identifiers
// stay in the normal status text. Never put a machine name or arbitrary markup in the SVG.
import { AVATAR_COLORS, AVATAR_INK, CLAWLING_DOME } from "../avatar.ts";

export function garage(dark: boolean, version: string | null) {
  const plate = version && /^\d+\.\d+\.\d+$/.test(version) && version.length <= 7 ? version : "";
  const floor = dark ? "#00000077" : "#4e647b24";
  const cloud = dark ? "#edf7fa9e" : "#80a9b570";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-18 0 730 348" stroke-linecap="round" stroke-linejoin="round">
<defs>
  <!-- The enamel, rubber, and turned metal are painted once. Only rigid parts move. -->
  <linearGradient id="mint" x2="0%" y2="100%">
    <stop stop-color="#adffea"/>
    <stop offset="21%" stop-color="#62efcd"/>
    <stop offset="64%" stop-color="#38d6b7"/>
    <stop offset="100%" stop-color="#16ac9d"/>
  </linearGradient>
  <linearGradient id="side" x1="0%" x2="12%" y2="100%">
    <stop stop-color="#8df6dc"/>
    <stop offset="35%" stop-color="#40d4b8"/>
    <stop offset="88%" stop-color="#1cae9c"/>
    <stop offset="100%" stop-color="#118575"/>
  </linearGradient>
  <linearGradient id="inner" x1="0%" x2="8%" y1="100%" y2="0%">
    <stop stop-color="#54d6b7"/>
    <stop offset="37%" stop-color="#279c89"/>
    <stop offset="100%" stop-color="#105958"/>
  </linearGradient>
  <linearGradient id="cabin" x1="80%" y1="100%" x2="30%" y2="0%">
    <stop stop-color="#193343"/>
    <stop offset="53%" stop-color="#294858"/>
    <stop offset="100%" stop-color="#486e79"/>
  </linearGradient>
  <linearGradient id="glass" x1="90%" y1="98%" x2="10%" y2="20%">
    <stop stop-color="#578c99"/>
    <stop offset="50%" stop-color="#315969"/>
    <stop offset="100%" stop-color="#233e51"/>
  </linearGradient>
  <linearGradient id="ivory" x1="46%" y1="0%" x2="60%" y2="100%">
    <stop stop-color="#fffef1"/>
    <stop offset="52%" stop-color="#faf1d8"/>
    <stop offset="100%" stop-color="#d2c8b4"/>
  </linearGradient>
  <linearGradient id="polish" x2="8%" y2="100%">
    <stop stop-color="#f9ffff"/>
    <stop offset="25%" stop-color="#d9edf3"/>
    <stop offset="50%" stop-color="#bed2dd"/>
    <stop offset="51%" stop-color="#8fa5b7"/>
    <stop offset="95%" stop-color="#bbccd7"/>
  </linearGradient>
  <linearGradient id="steel" x2="10%" y2="100%">
    <stop stop-color="#f5ffff"/>
    <stop offset="29%" stop-color="#d4e0e9"/>
    <stop offset="64%" stop-color="#93adbf"/>
    <stop offset="100%" stop-color="#6e8296"/>
  </linearGradient>
  <linearGradient id="iron" x1="2%" y1="0%" x2="0%" y2="100%">
    <stop stop-color="#6f879c"/>
    <stop offset="54%" stop-color="#47596f"/>
    <stop offset="100%" stop-color="#28384a"/>
  </linearGradient>
  <linearGradient id="wheel" x1="75%" y1="10%" x2="28%" y2="94%">
    <stop stop-color="#343e51"/>
    <stop offset="100%" stop-color="#192338"/>
  </linearGradient>
  <linearGradient id="rim" x1="25%" y1="0%" x2="72%" y2="100%">
    <stop stop-color="#fffdfa"/>
    <stop offset="60%" stop-color="#eee8d8"/>
    <stop offset="100%" stop-color="#ccc6ba"/>
  </linearGradient>
  <radialGradient id="hub" cx="37%" cy="24%" r="75%">
    <stop stop-color="#f7fcff"/>
    <stop offset="58%" stop-color="#b6c7d6"/>
    <stop offset="60%" stop-color="#8198ad"/>
    <stop offset="100%" stop-color="#d1dfe5"/>
  </radialGradient>
  <linearGradient id="red" x2="0%" y2="100%">
    <stop stop-color="#ff9877"/>
    <stop offset="32%" stop-color="#ff745b"/>
    <stop offset="95%" stop-color="#ed4e48"/>
  </linearGradient>
  <linearGradient id="redside" x2="0%" y2="100%">
    <stop stop-color="#e85248"/>
    <stop offset="100%" stop-color="#b5373d"/>
  </linearGradient>
  <linearGradient id="gold" x1="15%" y1="8%" x2="60%" y2="100%">
    <stop stop-color="#ffea95"/>
    <stop offset="42%" stop-color="#ffcc56"/>
    <stop offset="100%" stop-color="#f6a02e"/>
  </linearGradient>
  <linearGradient id="lamp" x1="12%" y1="8%" x2="56%" y2="100%">
    <stop stop-color="#fffdf4"/>
    <stop offset="50%" stop-color="#e3edf0"/>
    <stop offset="100%" stop-color="#a1bac7"/>
  </linearGradient>
  <radialGradient id="lit">
    <stop stop-color="#fffef0"/>
    <stop offset="65%" stop-color="#fff9a3"/>
    <stop offset="100%" stop-color="#ffbf40"/>
  </radialGradient>
  <radialGradient id="halo">
    <stop stop-color="#fff9bc" stop-opacity=".94"/>
    <stop offset="36%" stop-color="#ffdd7a" stop-opacity=".6"/>
    <stop offset="100%" stop-color="#ffb33b" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="blue" x1="35%" y1="0%" x2="62%" y2="100%">
    <stop stop-color="#86bcff"/>
    <stop offset="32%" stop-color="#639bff"/>
    <stop offset="61%" stop-color="${AVATAR_COLORS.blue}"/>
    <stop offset="100%" stop-color="#4778f6"/>
  </linearGradient>
  <linearGradient id="palm" x1="20%" y1="4%" x2="78%" y2="96%">
    <stop stop-color="#8abaff"/>
    <stop offset="43%" stop-color="${AVATAR_COLORS.blue}"/>
    <stop offset="100%" stop-color="#3a68e7"/>
  </linearGradient>
  <linearGradient id="blue-rim" x1="74%" x2="10%" y2="100%">
    <stop stop-color="#84b8ff"/>
    <stop offset="60%" stop-color="${AVATAR_COLORS.blue}"/>
    <stop offset="100%" stop-color="#3366e3"/>
  </linearGradient>
  <linearGradient id="handle" x1="4%" y1="15%" x2="8%" y2="90%">
    <stop stop-color="white"/>
    <stop offset="42%" stop-color="#e1ecf4"/>
    <stop offset="49%" stop-color="#b8cfde"/>
    <stop offset="100%" stop-color="#96abbf"/>
  </linearGradient>
  <radialGradient id="shadow">
    <stop stop-color="${dark ? "#000000" : "#69767e"}" stop-opacity=".62"/>
    <stop offset="68%" stop-color="${dark ? "#000000" : "#69767e"}" stop-opacity=".32"/>
    <stop offset="100%" stop-color="${dark ? "#000000" : "#69767e"}" stop-opacity="0"/>
  </radialGradient>
  <g id="spark">
    <path d="M0-16C1.9-5.6 3-3.3 12 0 3 2.6 2 5 0 16-2 5-3 2.6-12 0-3-3.3-1.9-5.6 0-16Z"/>
  </g>
  <g id="nut">
    <path d="M-12-3L-6-9H6L12-3V5L6 11H-6L-12 5Z" fill="#688299" stroke="#27344a" stroke-width="2"/>
    <path d="M-12-3L-6-9H6L12-3 6 4H-6Z" fill="url(#polish)"/>
    <ellipse cy="-2.6" rx="5.8" ry="3.7" fill="#213448"/>
    <path d="M-5.8 4V9.3H5.9V4" fill="#b2c7d5"/>
  </g>
  <g id="six">
    <path d="M-8-4.62 0-9.24 8-4.62V4.62L0 9.24-8 4.62Z" fill="url(#steel)" stroke="#364659" stroke-width="1.7"/>
    <path d="M-5.6-3.5 0-6.8 5.3-3.7" fill="none" stroke="#fff" stroke-width="1.5"/>
    <circle r="2.7" fill="#597187"/>
  </g>
</defs>
<!-- A few marks behind the silhouette suggest the workshop wall and floor. -->
<g id="shop" fill="none" stroke="${dark ? "#ffffff" : "#111213"}" stroke-opacity=".11" stroke-width="3" stroke-linejoin="round">
  <path d="M36 125H13M24 112H3M49 64h36M85 51H66M259 92h-9M621 92h39m-24 14h-30m61 0h12M627 72h12M673 182h23M685 169h22M672 211h8"/>
  <path d="M21 268h36M10 269H7M664 254h26M699 254h8M53 311h22M337 319h39M546 310h42M603 298h32M179 316h16"/>
</g>
<ellipse cx="456" cy="284" rx="251" ry="42" fill="url(#shadow)" transform="rotate(-3 456 284)"/>
<ellipse cx="442" cy="284" rx="227" ry="23" fill="${floor}" transform="rotate(-3 442 284)"/>
<ellipse cx="131" cy="293" rx="120" ry="18" fill="url(#shadow)"/>
<ellipse cx="135" cy="294" rx="91" ry="8" fill="${floor}"/>
<g id="box">
  <g fill="url(#wheel)" stroke="#142238" stroke-width="2">
    <rect x="63" y="279" width="20" height="16" rx="4"/>
    <rect x="154" y="281" width="20" height="16" rx="4"/>
    <rect x="180" y="275" width="17" height="16" rx="4"/>
  </g>
  <path d="M47 231 81 214 203 216 204 276Q204 282 197 284L170 291H57Q47 291 47 280Z" fill="url(#redside)" stroke="#522c3b" stroke-width="2.4"/>
  <path d="M47 236 172 236V287Q171 291 163 291H56Q47 291 47 281Z" fill="url(#red)" stroke="#8b3138" stroke-width="2"/>
  <path d="M53 249 170 249M53 269H170" stroke="#bc3c41" stroke-width="3.1"/>
  <path d="M55 251H168M55 271H168" stroke="#ff9e7a" stroke-width="1.4"/>
  <path d="M180 244 196 239V272L180 277Z" fill="#b3383f" opacity=".78"/>
  <path d="M181 275v-24l16-5M169 243V281" fill="none" stroke="#fc7e62" stroke-width="2"/>
  <path d="M44 231Q44 227 50 225L75 215Q80 213 87 213H197Q207 213 207 220V229Q207 232 203 234L175 243H51Q44 243 44 237Z" fill="#cc4443" stroke="#733241" stroke-width="2"/>
  <path d="M45 230Q45 228 50 225L75 215Q80 213 87 213H197Q206 213 207 218L176 230Z" fill="#ffa280"/>
  <path d="M44 231H175V242H51Q44 242 44 237Z" fill="url(#red)"/>
  <path d="M50 230H174L200 220" fill="none" stroke="#ffbaa0" stroke-width="2.6"/>
  <g fill="url(#polish)" stroke="#733241" stroke-width="1.6">
    <rect x="77" y="254.5" width="58" height="7" rx="3.3"/><rect x="77" y="274.5" width="58" height="7" rx="3.3"/>
    <rect x="59" y="234" width="11" height="14" rx="2.5"/><rect x="145" y="234" width="11" height="14" rx="2.5"/>
  </g>
  <path d="M62 237h5m81 0h5m-73 20h51m-51 20h51" fill="none" stroke="#fff" stroke-width="2"/>
  <path d="M183 251v7q0 3 3 2l9-3q2-1 2-3v-8" stroke="#6b303d" stroke-width="5" fill="none"/>
  <path d="M183 249v7q0 3 3 2l9-3q2-1 2-3v-8" stroke="#cee0e5" stroke-width="3.7" fill="none"/>
  <g id="sitter" opacity=".62"><ellipse cx="129" cy="222" rx="57" ry="5.4" fill="#8f3a3f"/></g>
</g>
<g id="loose">
  <ellipse fill="${floor}" cx="43" cy="297" rx="22" ry="4"/>
  <use href="#nut" transform="translate(39 288) rotate(-10) scale(.82)"/>
  <use href="#nut" transform="translate(24 293) rotate(6) scale(.66)"/>
  <ellipse fill="${floor}" cx="223" cy="303" rx="51" ry="6"/>
  <g transform="translate(218 297) rotate(-6)">
    <path d="M-1 0H39L47-2H52V2H47L40 3H0Z" fill="url(#steel)" stroke="#29354a" stroke-width="1.7"/>
    <rect x="-36" y="-6" width="39" height="13" rx="6" fill="url(#gold)" stroke="#713e2d" stroke-width="2"/>
    <path d="M-29-2H-7" fill="none" stroke="#fff1ab" stroke-width="2.7"/>
    <rect x="1" y="-6" width="6.6" height="13" rx="2" fill="#3d5066" stroke="#233145" stroke-width="1.5"/>
  </g>
</g>
<defs>
  <!-- Three-quarter view. The rubber stays on the floor as the suspension bobs. -->
  <path id="blade" d="M-3-3Q-13-12-7-19Q-2-23 5-20L3-3Z"/>
  <g id="tire">
    <path d="M-17-46H0A37 46 0 0 1 0 46H-17A37 46 0 0 1-17-46Z" fill="#111b2b" stroke="#111b2b" stroke-width="3"/>
    <ellipse rx="37" ry="46" fill="url(#wheel)" stroke="#121c2c" stroke-width="3"/>
    <path d="M-30-17C-20-52 17-53 29-19" fill="none" stroke="#566378" stroke-width="2.5"/>
    <ellipse rx="26.4" ry="34" fill="url(#rim)" stroke="#17253a" stroke-width="2.4"/>
    <ellipse rx="21.5" ry="27.3" fill="#208b83" stroke="#22525b" stroke-width="2"/>
    <path d="M-17-10C-9-25 4-31 16-16" fill="none" stroke="#80e0ca" stroke-width="2"/>
    <ellipse cx="1.8" rx="14" ry="18" fill="url(#hub)" stroke="#2e5866" stroke-width="2"/>
    <path d="M-6-6Q-2-13 3-13" fill="none" stroke="white" stroke-width="3.2"/>
  </g>
  <g id="headlamp">
    <ellipse cy="3" rx="23" ry="25.4" fill="#11746e" stroke="#1b6e66" stroke-width="1.8"/>
    <ellipse rx="23" ry="25" fill="url(#polish)" stroke="#25505c" stroke-width="2.2"/>
    <ellipse rx="18.5" ry="20.1" fill="url(#lamp)" stroke="#788f9b" stroke-width="1.8"/>
    <path d="M-13 9Q-4 20 10 12M-12-6Q-7-14-1-14" fill="none" stroke="#fff" stroke-width="3.8"/>
    <path d="M-10 2Q-2 7 11 3M-8-2 10-2" fill="none" stroke="#8296a2" stroke-width="1.5" opacity=".55"/>
  </g>
  <g id="beam">
    <ellipse rx="60" ry="60" fill="url(#halo)"/>
    <ellipse rx="18.5" ry="20.1" fill="url(#lit)" stroke="#fff8d4" stroke-width="2"/>
    <path d="M-13-4Q-10-13-1-14" fill="none" stroke="#fff" stroke-width="4"/>
  </g>
  <path id="lid" d="M5 0H154Q163 0 165 12L171 101Q172 119 153 120H10Q-5 120-4 105L-2 9Q-2 0 5 0Z"/>
  <clipPath id="flank-window">
    <path d="M502 157Q502 117 524 99 534 90 558 95 601 103 620 152 622 159 611 161L507 166Q502 166 502 157Z"/>
  </clipPath>
  <clipPath id="windscreen">
    <path d="M347 138Q360 101 387 91Q393 88 420 89L507 94Q477 122 473 159L350 146Q344 145 347 138Z"/>
  </clipPath>
  <clipPath id="well"><path d="M231 103H468V183L397 217H236Z"/></clipPath>
</defs>
<g id="chassis">
  <path d="M254 223 599 193 638 246 439 290 268 269Z" fill="#122436"/>
  <ellipse cx="269" cy="292" rx="40" ry="5" fill="${floor}"/>
  <path d="M245 241C242 272 250 291 267 292L285 293Q309 289 309 247Z" fill="url(#wheel)" stroke="#112132" stroke-width="3"/>
  <path d="M269 274Q272 285 279 287" stroke="#475469" fill="none" stroke-width="2"/>
  <ellipse cx="617" cy="289" rx="48" ry="5.7" fill="${floor}"/>
  <ellipse cx="463" cy="316" rx="55" ry="6" fill="${floor}"/>
  <use href="#tire" transform="translate(619 248) scale(.88)"/>
  <use href="#tire" transform="translate(472 269)"/>
</g>
<g id="bodywork">
  <!-- Roof, glass and the seat behind the little side window. -->
  <path d="M317 166Q336 93 382 80Q411 71 465 71 542 71 567 79Q614 93 637 161L626 182 459 200Z" fill="url(#mint)" stroke="#18444b" stroke-width="3"/>
  <path d="M331 127Q341 96 376 80 401 69 465 69 548 69 571 78 600 88 613 106L610 108Q594 93 569 89L385 86Q349 94 331 127Z" fill="url(#ivory)" stroke="#294551" stroke-width="2.5"/>
  <path d="M377 84Q419 77 491 82T569 87" fill="none" stroke="#fffdf0" stroke-width="5"/>
  <path d="M382 88Q398 84 430 86L515 91Q487 116 477 164L344 149Q338 145 342 135 356 100 382 88Z" fill="#1c3947"/>
  <g clip-path="url(#windscreen)">
    <path d="M338 77H521V166H338Z" fill="url(#glass)"/>
    <path d="M406 81 367 156H400L440 81ZM454 81 415 156H425L464 81Z" fill="#bdfffe" opacity=".24"/>
    <path d="M452 156Q449 133 463 133 478 133 478 156" fill="none" stroke="#192936" stroke-width="6"/>
    <path d="M390 140 409 142" stroke="#c9e5e2" stroke-width="3"/>
  </g>
  <path d="M498 155Q501 120 520 99 532 86 558 91 604 99 624 151 628 162 613 165L507 170Q494 170 498 155Z" fill="#163c45" stroke="#cefff0" stroke-width="2.2"/>
  <g clip-path="url(#flank-window)">
    <path d="M490 84H628V173H490Z" fill="url(#cabin)"/>
    <path d="M539 168 542 140Q544 134 550 133H558Q567 133 568 142V170M597 164 597 140Q600 136 610 136L626 144 622 167" fill="#183342"/>
    <path d="M557 89 511 168H531L577 89ZM586 89 541 168H548L593 89Z" fill="#a8eaff" opacity=".18"/>
    <path d="M573 84 578 170" stroke="#152e3a" stroke-width="10"/>
    <path d="M575 90 580 167" stroke="#7ec7c1" stroke-width="2"/>
    <path d="M512 113Q524 94 539 94" fill="none" stroke="#c7f7fa" opacity=".62" stroke-width="3"/>
  </g>
  <path d="M494 172 636 163Q655 165 661 183L666 220Q668 243 648 246C646 217 634 199 615 201Q580 206 580 259L511 272C511 212 480 202 455 217Q438 226 426 272L369 264V189Z" fill="url(#side)" stroke="#14545a" stroke-width="2.8"/>
  <path d="M502 175 637 166Q650 166 654 175L509 187Z" fill="#8cf5d8"/>
  <path d="M493 175 638 166" stroke="#c4fff0" stroke-width="2.7"/>
  <path d="M505 198 641 185" stroke="#22695e" stroke-width="3.6"/>
  <path d="M505 196 642 183" stroke="#f8f2db" stroke-width="3.7"/>
  <path d="M579 169 584 208M488 174V202M510 258 577 247" stroke="#198c80" fill="none" stroke-width="1.8"/>
  <path d="M642 176Q653 172 657 177L662 196 650 198Q644 198 644 190Z" fill="url(#red)" stroke="#78363c" stroke-width="2.4"/>
  <path d="M644 225 662 222Q673 222 673 231 673 238 665 240L648 243Z" fill="url(#polish)" stroke="#22384b" stroke-width="2.5"/>
  <path d="M653 234 668 231" stroke="#778998" stroke-width="2"/>
  <path d="M570 256C570 222 584 198 610 194C635 191 651 210 652 242L644 244C643 214 626 200 611 203S579 222 579 258Z" fill="url(#mint)" stroke="#15505a" stroke-width="2.4"/>
  <path d="M584 212C597 192 625 190 637 205" stroke="#9bf6db" stroke-width="3.5" fill="none"/>
  <path d="M508 261 578 249 579 258 508 272Z" fill="url(#polish)" stroke="#244a56" stroke-width="2"/>
  <path d="M551 181 568 179" stroke="#19464d" stroke-width="8.4"/>
  <path d="M551 179 568 177" stroke="#e0edf1" stroke-width="5.3"/>
  <g transform="translate(545 222) skewY(-8) scale(.88 1)">
    <circle r="20" fill="#173a40" stroke="#c1f3df" stroke-width="2.1"/>
    <image x="-16" y="-16" width="32" height="32"/>
  </g>
  <path d="M493 175 517 152" fill="none" stroke="#1b414a" stroke-width="8"/>
  <path d="M504 140C506 130 531 130 534 142 538 156 511 162 505 155Q501 150 504 140Z" fill="url(#mint)" stroke="#183f4d" stroke-width="2.5"/>
  <path d="M510 141Q515 136 525 138" fill="none" stroke="#edfff2" stroke-width="2.8"/>
  <path d="M245 193Q244 171 320 143L489 161Q510 168 514 213L507 233Q486 189 431 231L256 221Z" fill="url(#side)" stroke="#1a595d" stroke-width="3"/>
  <path d="M246 200Q252 165 321 145L485 165 414 214Z" fill="#192c3c" stroke="#174852" stroke-width="3.1"/>
  <g id="underhood" transform="matrix(1 .11 -.32 -.785 319 145)">
    <use href="#lid" fill="url(#inner)" stroke="#173d4a" stroke-width="4"/>
    <path d="M8 2 7 98Q6 109 20 109H147Q161 108 160 95L155 4Z" fill="#167969" stroke="#50c9af" stroke-width="3"/>
    <path d="M19 6 20 88Q20 96 28 96H139Q148 96 148 88L144 7Z" fill="#155b59" stroke="#144a49" stroke-width="3"/>
    <path d="M19 8 75 58Q85 68 93 58L145 8M84 60V106" fill="none" stroke="#166a63" stroke-width="15"/>
    <path d="M19 12 76 62Q85 70 94 62L145 12M85 66 85 105" fill="none" stroke="#319887" stroke-width="6"/>
    <path d="M-3 104Q-4 118 11 118L155 118Q169 118 169 105" fill="none" stroke="#87eed3" stroke-width="5"/>
    <rect x="71" y="96" width="28" height="10" rx="3" fill="#235157" stroke="#83c3ae" stroke-width="1.8"/>
    <path d="M81 99V92Q81 86 86 86H88Q93 86 93 92V99" fill="none" stroke="url(#steel)" stroke-width="4"/>
  </g>
  <g id="hoodStay" transform="matrix(-.109 -1.15 1 -.086 445 182)" stroke-linecap="round">
    <path d="M0 0H100" stroke="#233544" stroke-width="6"/><path d="M0 0H100" stroke="#cedee5" stroke-width="3"/>
    <circle cx="100" r="4" fill="#a4b8c8" stroke="#263d4e" stroke-width="2"/>
  </g>
  <!-- A little exposed motor with return hoses, rocker cover, fan and two reachable bolts. -->
  <g clip-path="url(#well)">
    <g id="motor">
      <path d="M370 179V151Q370 133 388 133H405Q422 133 422 150V173" stroke="#18283b" fill="none" stroke-width="20"/>
      <path d="M378 151Q378 135 391 135H406Q418 135 418 152V172" stroke="#687f92" fill="none" stroke-width="10"/>
      <path d="M389 133H403Q416 133 418 148" stroke="#a7bbca" fill="none" stroke-width="3"/>
      <path d="M282 152 374 148V184Q368 201 347 202L273 192Z" fill="url(#iron)" stroke="#0e1f33" stroke-width="2.5"/>
      <path d="M290 172Q285 175 286 187M309 172Q304 176 305 189M328 174Q323 178 324 192" stroke="#132334" fill="none" stroke-width="18"/>
      <path d="M290 172Q285 175 286 187M309 172Q304 176 305 189M328 174Q323 178 324 192" stroke="url(#steel)" fill="none" stroke-width="12"/>
      <g transform="translate(288 113) rotate(5)">
        <path d="M5 8V-1Q5-6 11-6H40Q48-6 48 0V9" fill="url(#steel)" stroke="#1d3241" stroke-width="3"/>
        <path d="M16-3V5M26-3V5M36-3V5" stroke="#3c5365" stroke-width="4"/>
        <path d="M-9 17 7 6H77Q87 6 87 17V42L69 51H-4Q-13 49-13 40V25Q-13 20-9 17Z" fill="url(#redside)" stroke="#293241" stroke-width="3"/>
        <path d="M-8 17 7 6H76Q83 6 85 12L69 20Z" fill="#ff9c72"/>
        <rect x="-13" y="17" width="85" height="36" rx="9" fill="url(#red)" stroke="#873b41" stroke-width="2"/>
        <path d="M-5 20H62" stroke="#ffc093" stroke-width="3"/>
        <path d="M21 26V43M31 26V43M41 26V43M51 26V43" stroke="#b03d37" stroke-width="4"/>
        <path d="M23 27V42M33 27V42M43 27V42M53 27V42" stroke="#ffad77" stroke-width="2"/>
      </g>
      <path d="M270 154 356 162" stroke="#263b49" stroke-width="7"/>
      <path d="M270 152 356 160" stroke="#d1dbdf" stroke-width="3.4"/>
      <g transform="translate(289 145)">
        <circle r="14" fill="#35485b" stroke="#712f39" stroke-width="2"/><circle r="11.5" fill="#172e40"/>
        <g id="boltA"><use href="#six"/></g>
      </g>
      <g transform="translate(310 169)">
        <circle r="12" fill="#35485b" stroke="#172739" stroke-width="2"/><g id="boltB"><use href="#six"/></g>
      </g>
      <g transform="translate(380 169)">
        <circle r="28" fill="#1a2b3b" stroke="#687e8d" stroke-width="3"/>
        <circle r="23" fill="#23374b" stroke="#0f2231" stroke-width="3"/>
        <g id="fan" fill="#b2ccdb" stroke="#668295" stroke-width="1.2">
          <use href="#blade"/>
          <use href="#blade" transform="rotate(72)"/><use href="#blade" transform="rotate(144)"/>
          <use href="#blade" transform="rotate(216)"/><use href="#blade" transform="rotate(288)"/>
        </g>
        <circle r="8.5" fill="#243f51" stroke="#152939" stroke-width="1.5"/>
        <circle r="5" fill="url(#gold)"/>
      </g>
    </g>
  </g>
  <!-- Near fender and front fascia sit in front of the motor. -->
  <path d="M244 187Q250 177 264 178L393 192Q412 194 422 189C440 170 469 169 489 182Q514 199 514 248L511 271Q510 275 505 274C506 229 487 212 469 215Q437 219 433 268L426 278 242 258Q232 248 232 224 232 198 244 187Z" fill="url(#mint)" stroke="#194e56" stroke-width="3"/>
  <path d="M396 269Q409 257 416 222C421 193 445 176 464 178Q505 180 510 238Q501 212 478 209Q442 201 428 259L425 274Z" fill="url(#side)"/>
  <path d="M422 207Q434 181 463 181" fill="none" stroke="#c6ffec" stroke-width="4" opacity=".83"/>
  <path d="M254 181 394 197Q410 198 420 193" fill="none" stroke="#b9ffe8" stroke-width="3"/>
  <path d="M235 229Q291 254 416 248L405 271 241 256Z" fill="#1bb29c" opacity=".76"/>
  <path d="M429 264C433 225 448 211 468 209Q495 206 507 238" fill="none" stroke="#138e83" stroke-width="3.3"/>
  <path d="M434 221 452 216" stroke="#265555" stroke-width="10.5"/>
  <path d="M434 220 452 215" stroke="#ffc361" stroke-width="6.6"/>
  <path d="M436 219 443 217" stroke="#fff3a3" stroke-width="2"/>
  <g transform="translate(274 210) skewY(6)">
    <path d="M7-1H84Q95-1 93 9L88 24Q85 33 73 33H17Q7 33 4 25L-1 9Q-4-1 7-1Z" fill="#193345" stroke="#d8edeb" stroke-width="3"/>
    <path d="M7 8H86M9 16H84M13 24H80" fill="none" stroke="#89a4ad" stroke-width="3"/>
    <path d="M42 2Q47-1 52 2L51 11Q47 16 43 11Z" fill="url(#polish)" stroke="#264659" stroke-width="2"/>
  </g>
  <g id="hoodOutside" opacity="0">
    <use href="#lid" fill="url(#mint)" stroke="#17625f" stroke-width="3.2"/>
    <path d="M11 3Q34 48 13 106M155 3Q137 50 154 108" fill="none" stroke="#bbffec" stroke-width="4.2"/>
    <path d="M62 1H80V120H62ZM88 1H106V120H88Z" fill="#fff7dc"/>
    <path d="M-1 102Q3 114 16 114H152Q166 114 170 103" stroke="#d2fff0" stroke-width="4" fill="none"/>
  </g>
  <g transform="translate(252 210) scale(.8 .85)"><use href="#headlamp"/></g>
  <g transform="translate(397 224)"><use href="#headlamp"/></g>
  <path d="M236 245 393 261Q405 262 424 254L434 251Q442 253 441 262L437 269Q412 284 391 282L236 266Q228 265 227 258V252Q227 245 236 245Z" fill="url(#polish)" stroke="#1b3749" stroke-width="3"/>
  <path d="M235 257 393 273Q411 274 435 261" fill="none" stroke="#708fa2" stroke-width="3.3"/>
  <path d="M236 248 389 264Q412 266 426 257" fill="none" stroke="#f7fcff" stroke-width="3.2"/>
  <g transform="translate(321 266) skewY(6)">
    <rect x="-27" y="-11" width="54" height="23" rx="5" fill="#233944" stroke="#e5e9db" stroke-width="2.7"/>
    <circle cx="-20" r="1.6" fill="#e5e9db"/><circle cx="20" r="1.6" fill="#e5e9db"/>
    <!-- A short running version fits between the two screws. -->
    <text id="plate" x="0" y="4.4" font-size="${plate.length > 5 ? 9 : 12}" font-weight="700" fill="#fffbe9" text-anchor="middle">${plate}</text>
  </g>
  <g id="lights" opacity="0">
    <use href="#beam" transform="translate(252 210) scale(.8 .85)"/><use href="#beam" transform="translate(397 224)"/>
  </g>
  <g id="lightWinks" fill="none" stroke="#ffd365" stroke-width="4.5" opacity="0">
    <path d="M222 213 208 216M224 225 215 233M222 198 211 192"/>
    <path d="M424 242 436 248M428 232 446 233M427 222 437 219"/>
  </g>
</g>
<!-- The blue dome Clawling, drawn at its usual 40-unit size before posing. -->
<defs>
  <clipPath id="iris"><circle r="3.1"/></clipPath>
  <g id="openClaw" stroke-linecap="butt" fill="none">
    <circle r="3.2" stroke-dasharray="15.683 4.423" stroke="#2d54b9" stroke-width="3.88"/>
    <circle r="3.2" stroke-dasharray="15.683 4.423" stroke="url(#palm)" stroke-width="3.4"/>
    <path d="M-4.24-1.1Q-3.7-3.3-1.2-4.15" stroke="#aacbff" stroke-width=".49" stroke-linecap="round"/>
  </g>
  <g id="pupil">
    <circle r="1.67" fill="${AVATAR_INK}"/>
    <circle cx="-.58" cy="-.64" r=".44" fill="white"/>
  </g>
  <g id="sockets"><circle r="4.35" fill="url(#blue-rim)" stroke="#2954bc" stroke-width=".43"/>
    <path d="M-3.36-1.8A3.85 3.85 0 0 1-.14-3.89" stroke="#a8cbff" stroke-width=".48" fill="none"/>
  </g>
  <path id="happy" d="M-1.92 .93Q0-2.23 1.92 .93" stroke="${AVATAR_INK}" stroke-width="1.3" fill="none"/>
  <g id="spanner">
    <!-- Far open jaw, single cast shank and a ratcheting box end. The handle is 62 units from the pin. -->
    <path d="M-101-9Q-91-22-77-10Q-73-6-69-6H-21Q-16-6-12-10A15.5 15.5 0 1 1-12 10Q-16 6-21 6H-69Q-74 6-79 11Q-91 21-101 10L-100 6-88 6-83 0-88-7H-101Z M-9 0  -4.5-7.8H4.5L9 0 4.5 7.8H-4.5Z" fill="url(#handle)" fill-rule="evenodd" stroke="#243750" stroke-width="2.6"/>
    <path d="M-95-12Q-88-16-80-10M-72-4.6H-19Q-16-4.6-12-8.6Q-6-15 2-13.8" fill="none" stroke="#fff" stroke-width="2"/>
    <path d="M-66 0H-25" stroke="#7089a2" stroke-width="4"/>
    <path d="M-66 1H-25" stroke="#c2d6e5" stroke-width="1.4"/>
    <circle r="10.5" stroke="#527080" stroke-width="2.4" fill="none"/>
    <circle r="12" stroke="#f2f9ff" stroke-width="1.4" fill="none" stroke-dasharray="23 38"/>
  </g>
</defs>
<g id="mechanic">
  <g id="reach" transform="translate(178 190) rotate(-52) scale(.87 1)">
    <path d="M0 0H100" fill="none" stroke="#2348ac" stroke-width="16"/>
    <path d="M0 0H100" fill="none" stroke="${AVATAR_COLORS.blue}" stroke-width="12.9"/>
    <path d="M0-3.6H95" fill="none" stroke="#91bdff" stroke-width="2.5"/>
  </g>
  <g id="clawling" transform="translate(126 223) rotate(4) scale(5.25) translate(-20 -34)">
    <g id="balance" transform="rotate(0 10.1 27.5)">
      <path d="M10.1 27.5 5.72 23.44" stroke="#2951b5" stroke-width="3.02"/>
      <path d="M10.1 27.5 5.72 23.44" stroke="${AVATAR_COLORS.blue}" stroke-width="2.5"/>
      <g transform="translate(3.8 21.7) rotate(-92.4)"><use href="#openClaw"/><g id="pearl" opacity="0"><circle cx="2.03" cy="-2.26" r="2.7" fill="#f6f5f2" stroke="#c9c6bf" stroke-width=".58"/></g></g>
    </g>
    <g id="stalks">
      <g id="stalkA" transform="translate(16.6 21.5)">
        <path d="M0 0 -1.6-11.9" stroke="#2e55af" stroke-width="2.9"/>
        <path d="M0 0 -1.6-11.9" stroke="${AVATAR_COLORS.blue}" stroke-width="2.4"/>
        <g transform="translate(-1.6 -11.9)"><g id="eyeA">
          <use href="#sockets"/>
          <g id="lidA" clip-path="url(#iris)">
            <circle r="3.1" fill="#fff"/>
            <g id="pupilA" transform="translate(1 .59)"><use href="#pupil"/></g>
            <g id="happyA" opacity="0"><use href="#happy"/></g>
          </g>
        </g></g>
      </g>
      <g id="stalkB" transform="translate(23.4 21.5)">
        <path d="M0 0 1.6-11.9" stroke="#2e55af" stroke-width="2.9"/>
        <path d="M0 0 1.6-11.9" stroke="${AVATAR_COLORS.blue}" stroke-width="2.4"/>
        <g transform="translate(1.6 -11.9)"><g id="eyeB">
          <use href="#sockets"/>
          <g id="lidB" clip-path="url(#iris)">
            <circle r="3.1" fill="#fff"/>
            <g id="pupilB" transform="translate(1 .59)"><use href="#pupil"/></g>
            <g id="happyB" opacity="0"><use href="#happy"/></g>
          </g>
        </g></g>
      </g>
    </g>
    <path d="${CLAWLING_DOME}" fill="url(#blue)" stroke="#2a53b3" stroke-width=".55"/>
    <path d="M9.5 28.5Q9.9 23.5 13.5 20.6M28.7 32.9H12.1" stroke="#a4cfff" stroke-width=".65" stroke-opacity=".8" fill="none"/>
    <path d="M11.2 32.9H27.9Q30.3 32.85 30.3 30" stroke="#3665dc" stroke-width="1.24" fill="none"/>
    <g id="cap" transform="rotate(-8 20 18)">
      <path d="M15 19Q9 19.5 9 18.35 9.2 17.4 15.5 16.8L21 18.6Z" fill="#ed9038" stroke="#8e4a32" stroke-width=".42"/>
      <path d="M14 18.3Q13.9 13.4 19.5 13.4Q25 13.4 25.7 18.3 21 18.9 14 18.3Z" fill="url(#gold)" stroke="#894935" stroke-width=".42"/>
      <path d="M19.9 13.5Q17.5 14.7 17.8 18.3M20 13.5Q22.7 14.5 22.65 18.3" stroke="#d77f2a" fill="none" stroke-width=".37"/>
      <path d="M19.5 13.1H20.3" stroke="#984d2c" stroke-width=".94"/>
      <path d="M19.4 13H20" stroke="#ffdf8a" stroke-width=".55"/>
      <path d="M15.1 16.45Q15.7 14.8 17.54 14.48" stroke="#fff2b8" fill="none" stroke-width=".5"/>
      <path d="M14.3 18Q19.7 18.4 25 18" stroke="#ed9132" fill="none" stroke-width=".75"/>
    </g>
    <!-- Two smudges of grease, and a small smile which changes with the job. -->
    <path d="M12.4 26.6 15.6 25.3M13.8 28.1 15.4 27.45" stroke="#213d88" stroke-width=".88" opacity=".78"/>
    <g id="face" transform="translate(1.3 .1)" fill="none" stroke="${AVATAR_INK}" stroke-width="1.3">
      <g id="smile"><path d="M18.2 27.4Q20 29.1 21.8 27.4"/></g>
      <g id="focus" opacity="0"><path d="M18.4 28H21.6"/></g>
      <g id="yay" opacity="0"><path d="M17.4 27Q20 30.4 22.6 27"/></g>
      <g id="oops" opacity="0"><path d="M18.2 28.6Q20 27 21.8 28.6"/></g>
      <g id="oh" opacity="0"><circle cx="20" cy="27.7" r="1.36" fill="${AVATAR_INK}" stroke="none"/></g>
    </g>
  </g>
  <g id="wrench" transform="translate(289 145) rotate(24)">
    <use href="#spanner"/>
    <g transform="translate(-62 0)">
      <path d="M10.2-13.6Q3-21-8-15Q-23-5-13 11Q-6 21 10.8 13" stroke="#2c4eaf" stroke-width="16" fill="none" stroke-linecap="butt"/>
      <path d="M10.2-13.6Q3-21-8-15Q-23-5-13 11Q-6 21 10.8 13" stroke="url(#palm)" stroke-width="12.5" fill="none" stroke-linecap="butt"/>
      <path d="M-18.7-6.7Q-15-17-5.6-19.3" stroke="#a1ceff" stroke-width="2.5" fill="none"/>
    </g>
    <g id="wrenchGlint" opacity="0" transform="translate(-90 -10) scale(.5)"><use href="#spark" fill="#fff"/></g>
  </g>
</g>
<g id="click" opacity="0" stroke-linecap="round" fill="none">
  <path d="M0-29V-41M15-24 25-36M26-16 39-22" stroke="#72472e" stroke-width="7.4"/>
  <path d="M0-29V-41M15-24 25-36M26-16 39-22" stroke="#ffdb69" stroke-width="4.6"/>
</g>
<g id="sweat" opacity="0">
  <path d="M0-11C-2-5-7 0-7 4A7 7 0 0 0 7 4Q7 1 0-11Z" fill="#84e6fb" stroke="#2672a2" stroke-width="2"/>
  <path d="M-2 1Q-5 5-2 7" stroke="white" stroke-width="2.6" fill="none"/>
</g>
<g id="surprise" opacity="0" stroke-width="4.8" fill="none">
  <path d="M2 4 6-11M-12 7-19-4M16 12 27 5" stroke="#ffcb59"/>
</g>
<g id="exhaust" fill="none">
  <g id="puffA" opacity="0"><path d="M-18 3Q-25-6-13-12C-8-25 9-23 10-11C25-9 23 10 10 12Q4 20-6 13-17 16-18 3Z" fill="${cloud}"/><circle cx="-24" cy="13" r="4.3" fill="${cloud}"/></g>
  <g id="puffB" opacity="0"><circle r="9.5" fill="${cloud}"/></g>
</g>
<g id="kiss" opacity="0">
  <path d="M0 15C-7 9-23-1-17-12Q-10-23 0-12Q10-23 17-12C23-1 7 9 0 15Z" fill="#ff677d" stroke="#ae3957" stroke-width="2.1"/>
  <path d="M-13-7Q-12-13-7-12" stroke="#ffdecc" fill="none" stroke-width="3"/>
</g>
<g id="finishStars" fill="#ffdb68" opacity="0">
  <use href="#spark" x="34" y="61"/>
  <use href="#spark" transform="translate(48 38) scale(.5)"/>
  <use href="#spark" transform="translate(268 105) scale(.74)"/>
  <use href="#spark" transform="translate(292 87) scale(1.25)"/>
</g>
<g id="shine" opacity="0" fill="#fff"><use href="#spark" transform="scale(.82)"/></g>
<g id="sigh" opacity="0" fill="none" stroke-width="4.3" stroke="currentColor">
  <path d="M0 0Q16 0 12-12M0 8Q27 12 23-7"/>
</g>
</svg>`;
}
