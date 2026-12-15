// A template's picture: a sunrise over hills, a city at dusk, or a calm sea. Drawn here, with no
// files, so it is the same in every theme and at every width.

import { useId, type ReactNode } from "react";
import type { RoutineTemplate } from "./templates.ts";

function bird(x: number, y: number, k = 1): ReactNode {
  return (
    <path
      key={x}
      transform={`translate(${x} ${y}) scale(${k})`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      d="M-9-4Q-2-3 0 2Q3-4 10-5"
    />
  );
}
function pine(x: number, y: number, h: number, color: string): ReactNode {
  return (
    <path
      key={x}
      fill={color}
      transform={`translate(${x} ${y}) scale(${h / 42})`}
      d="M0-42l-3 9 1.6-1L-5-27l2.4-1.6L-6-22l2.6-.8-4.7 8.4 3.4-1L-9-7l3.6-1.4L-11 0l10-2v7H1v-7L11 0 5.6-9 9-7l-4.7-9.2L8-14l-5-9.5 3.5 1.4L2-29l2.3 1-3-6.4L3-33Z"
    />
  );
}
const repeat = (n: number, draw: (index: number) => ReactNode) =>
  Array.from({ length: n }, (_, index) => draw(index));
/** The same scatter on every draw: stars, windows and grain stay where they were. */
const random = (index: number) => {
  const value = Math.sin(index * 16.9823 + 11.243) * 45758.5453;
  return value - Math.floor(value);
};

export function TemplateArt({ art }: { art: RoutineTemplate["art"] }) {
  const id = `r-art-${useId().replaceAll(":", "")}-`;
  const paint = (name: string) => `url(#${id}${name})`;
  const dawn = art === "dawn";
  const city = art === "city";
  const sky = dawn
    ? ["#f37c4d", "#ffbc6b", "#ffe4a7"]
    : city
      ? ["#252563", "#7464b8", "#ffab97"]
      : ["#2a909a", "#8cd2c7", "#fff1bf"];
  return (
    <svg
      className="r-art"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 480 178"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={id + "sky"} x2="0" y2="1">
          <stop stopColor={sky[0]} />
          <stop offset=".54" stopColor={sky[1]} />
          <stop offset=".88" stopColor={sky[2]} />
        </linearGradient>
        <linearGradient id={id + "sun"} x2="0" y2="1">
          <stop stopColor="#fffeea" />
          <stop offset="1" stopColor="#ffde81" />
        </linearGradient>
        <radialGradient id={id + "glow"}>
          <stop stopColor="#ffed91" stopOpacity=".75" />
          <stop offset="1" stopColor="#ffe492" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + "wave"} x2=".5" y2="1">
          <stop stopColor="#60ccbf" />
          <stop offset="1" stopColor="#126878" />
        </linearGradient>
        <linearGradient id={id + "cloud"}>
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".7" stopColor="white" stopOpacity=".7" />
          <stop offset="1" stopColor="white" stopOpacity=".15" />
        </linearGradient>
        <pattern id={id + "grain"} patternUnits="userSpaceOnUse" width="37" height="31">
          {repeat(92, (i) => (
            <circle
              key={i}
              cx={random(i) * 37}
              cy={random(i + 91) * 31}
              r={0.25 + random(i * 5) * 0.66}
              fill={i % 2 ? "#fff" : "#231512"}
              opacity=".13"
            />
          ))}
        </pattern>
      </defs>
      <rect width="480" height="178" fill={paint("sky")} />
      {dawn ? (
        <g>
          <circle cx="311" cy="91" r="130" fill={paint("glow")} />
          <circle cx="311" cy="91" r="43" fill={paint("sun")} />
          <g fill="#fff1ce" opacity=".68">
            <path d="M-20 66h178l-76 4H-20zm88-9h95c-18-2-23-7-38-7l-23 1c-16-1-22 1-34 6Zm288 16c34 0 42-7 74-6h22l33-3v11H351Z" />
            <path d="M201 79h139l-44 2-73 1Z" />
          </g>
          <path fill="#ee9459" d="M0 122l78-24 54 6 74-31 67 34 92-8 77-33 46 9v108H0Z" />
          <path
            fill="#ce6651"
            d="M0 70l82 28 31 4 47 21 55-12 39 4 65-14 21 2 46-18 27 4 75-16v110H0Z"
          />
          <path fill="#863c48" d="M0 93q46-7 111 31t124 8c46-25 71-5 113-22s100-15 139-22v96H0Z" />
          <path fill="#502841" d="M0 107q75 26 125 26l52 13 43 6q151-25 276-14v47H0Z" />
          <path
            fill="#ffad62"
            d="M233 137q-64-3-6-6l97-3-70 4q-34 2-9 3l47 3-79 5q-58 5 12 6l110 7-28 23h-88l39-17-77-7c-34-5-36-11 19-14Z"
          />
          <path
            d="M0 106L56 124 108 153 191 171 204 178H0Zm480-13L439 112 401 123 391 136 323 150 235 178H480Z"
            fill="#291f36"
          />
          {repeat(18, (i) => pine(i * 5 - 3, 117 + i * 2.2, 7 + random(i + 80) * 27, "#291f36"))}
          {repeat(24, (i) => pine(360 + i * 5, 148 - i * 2, 10 + random(i) * 34, "#291f36"))}
          <g color="#54282e">
            {bird(142, 39, 0.83)}
            {bird(118, 47, 0.54)}
            {bird(168, 37, 0.45)}
          </g>
        </g>
      ) : city ? (
        <g>
          {repeat(48, (i) => (
            <circle
              key={i}
              cx={random(i + 5) * 480}
              cy={random(i + 123) * 100}
              r={0.3 + random(120 * i) * 1.18}
              fill="#fffbcf"
              opacity={0.34 + 0.63 * random(i)}
            />
          ))}
          <path fill="#fff4d9" d="M113 25a24 24 0 1 0 28 32 24 24 0 0 1-28-32Z" />
          <g fill={paint("cloud")} opacity=".48">
            <path d="M187 88h287l-35-4-62 1-32-6h-60Z" />
            <path d="M16 107h225l-34-3-44 1-33-6Z" />
          </g>
          {repeat(36, (i) => (
            <rect
              key={i}
              x={i * 14 - 4}
              width={22}
              y={96 + random(i) * 44}
              height={100}
              fill="#725697"
            />
          ))}
          <g fill="#473c7d">
            <path d="M-5 179V71h25v38h16V91h37v38l51-8v-19h33v19h24V87h26v48h58V90h31v13h14V69h21v-7h5V43h3v19h6v15h9v36h47V95h16v-7h15v35h22V70h38v111Z" />
            <path d="M222 139V87h8v-9h6V65h3V44h2v21h3v13h6v9h7v52Z" />
          </g>
          {repeat(78, (i) => (
            <rect
              key={i}
              x={i % 3 === 0 ? 183 + (i % 5) * 4 : 313 + (i % 9) * 4}
              y={83 + Math.floor(i / 9) * 5}
              width="2"
              height="2.5"
              fill={i % 7 === 0 ? "#ffcd92" : "#8871af"}
            />
          ))}
          <path
            fill="#242751"
            d="M-5 178v-50h72v-13h23V82h32v66h15v-37h45v20h45v-17h21v18h12v-23h57v43h31v-25h14V80h6v-8h24v8h8v56h13V98h39v40h28v40Z"
          />
          {repeat(70, (i) => (
            <rect
              key={i}
              x={93 + (i % 5) * 5}
              y={87 + Math.floor(i / 5) * 5}
              width="2.7"
              height="2.6"
              fill={random(i) > 0.7 ? "#f1c39c" : "#55487b"}
            />
          ))}
          {repeat(63, (i) => (
            <rect
              key={i}
              x={368 + (i % 7) * 4}
              y={86 + Math.floor(i / 7) * 5}
              width="2"
              height="2.8"
              fill={random(66 + i) > 0.63 ? "#f7be91" : "#584d83"}
            />
          ))}
          <path
            fill="#171b3a"
            d="M0 112h41v28h12v-7h28v18h66v-11h83v21h73v-29h28v20h60V95h56v28h35v56H0Z"
          />
          <path
            fill="#ffbf8e"
            d="M61 141h6v4h-6zm111 6h13v4h-13zm17 0h5v4h-5zm117-8h11v4h-11zm100-32h13v4h-13zm18 0h8v4h-8zm-18 18h19v4h-19z"
          />
          <path fill="#fff1cb" opacity=".82" d="M278 34l-57 25-2-1Z" />
        </g>
      ) : (
        <g>
          <circle fill={paint("glow")} cx="185" cy="90" r="98" />
          <circle fill="#fffbd3" cx="185" cy="90" r="29" />
          <path
            fill="#effce7"
            opacity=".86"
            d="M-5 56l90-1-16-6H55c-28-23-35-7-46-8L-5 42Zm257 15h227V51c-31 0-33 11-62 9-21-35-61-30-77-11-34-6-25 12-41 11Z"
          />
          <path
            fill="#569f99"
            d="M0 87l43-13 35 9 15 7 33-1 41 23 70-4 45-21 27 4 38-24 38 9 65-17 37 6v75H0Z"
          />
          <path
            fill="#287581"
            d="M-8 66q62 14 93 29l50 20 69 4 61-10 27-10 61-4 51-17 76-3v78H-8Z"
          />
          <path fill={paint("wave")} d="M0 112h480v66H0Z" />
          {repeat(60, (i) => (
            <rect
              key={i}
              x={random(i) * 440}
              y={115 + random(4 + i) * 64}
              rx="1"
              fill="#f2ffe2"
              opacity={0.22 + 0.5 * random(i + 10)}
              width={5 + random(i * 8) * 37}
              height=".85"
            />
          ))}
          <path
            fill="#fbebae"
            d="M156 113h52l-30 2h-19Zm19 7h31l-6 1h-30Zm-6 5h22l7 2h-34Zm-18 5h58l-38 2Zm14 7h31l-20 1Z"
          />
          <path fill="#103f4b" d="M0 87l82 19 10 5 45 6H0Zm480-22-75 24-51 22-37 11h163Z" />
          <g transform="translate(255 82)">
            <path d="M0 50l39-1-7 6H7Z" fill="#472e36" />
            <path d="M19 1v46H-1q15-24 20-46Z" fill="#fff5cf" />
            <path d="M22 14v33h15Z" fill="#ff8d56" />
            <path d="M20 3v48" stroke="#613b31" strokeWidth="1.2" />
            <path fill="#fff4c4" d="M-8 56h57l-26 1Z" />
          </g>
          <path
            fill="#0c333a"
            d="M0 121l21 8 11 11 47 7 70 31H0Zm480-19-25 21-16 5-11 12-49 8-43 30h144Z"
          />
          {repeat(15, (i) => pine(2 + i * 4, 135 + i * 2, 20 + random(i) * 50, "#0c333a"))}
          {repeat(18, (i) => pine(382 + i * 6, 159 - i * 2.5, 18 + random(i + 2) * 58, "#0c333a"))}
          <g color="#176774">
            {bird(268, 51, 0.86)}
            {bird(294, 43, 0.55)}
            {bird(240, 41, 0.46)}
          </g>
        </g>
      )}
      <rect width="480" height="178" fill={paint("grain")} pointerEvents="none" />
    </svg>
  );
}
