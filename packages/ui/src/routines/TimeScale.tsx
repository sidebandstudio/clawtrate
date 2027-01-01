import { useId } from "react";
import { CLOCK_HOURS } from "@clawtrate/core";
import { mix } from "../appearance/colour.ts";
import { haptic } from "../haptics.ts";

const DAY = 24 * 60;
const STEP = 15;
const ticks = Array.from({ length: DAY / STEP + 1 }, (_, index) => <i key={index} />);

const HOURS = CLOCK_HOURS.hourCycle
  ? ["00", "06", "12", "18", "24"]
  : ["12 AM", "6 AM", "Noon", "6 PM", "12 AM"];

export function TimeScale({ time, onChange }: { time: string; onChange: (time: string) => void }) {
  const hour = Number(time.slice(0, 2));
  const minutes = hour * 60 + Number(time.slice(3));
  const onStep = minutes % STEP === 0;
  const choose = (next: number) => {
    if (next === minutes && time) return;
    if (next % 60 === 0) haptic("align");
    const hours = String(Math.floor(next / 60)).padStart(2, "0");
    onChange(`${hours}:${String(next % 60).padStart(2, "0")}`);
  };
  return (
    <div className="r-time-scale">
      <Harbour hour={minutes / 60} />
      <div className="r-ticks" aria-hidden="true">
        {ticks}
        {time && <span style={{ left: `${(minutes / DAY) * 100}%` }} />}
      </div>
      <div className="r-hours" aria-hidden="true">
        {HOURS.map((hour, index) => (
          <span key={index}>{hour}</span>
        ))}
      </div>
      <input
        type="range"
        aria-label="Time of day"
        aria-valuetext={
          time
            ? CLOCK_HOURS.hourCycle
              ? time
              : `${hour % 12 || 12}:${time.slice(3)} ${hour < 12 ? "AM" : "PM"}`
            : "No time selected"
        }
        min={0}
        max={DAY - 1}
        step={onStep ? STEP : 1}
        value={minutes}
        onChange={(event) => {
          const nearest = Math.round(event.currentTarget.valueAsNumber / STEP) * STEP;
          choose(Math.min(nearest, DAY - STEP));
        }}
        onPointerUp={(event) => {
          // A cleared time and midnight share the first stop, so a press there emits no change.
          if (!time && event.button === 0) choose(0);
        }}
        onKeyDown={(event) => {
          if (!time && event.key === "Home") choose(0);
          // Keep a typed minute exact until the person moves to the next quarter hour.
          if (onStep) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
            event.preventDefault();
            choose(Math.floor(minutes / STEP) * STEP);
          } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = Math.ceil(minutes / STEP) * STEP;
            if (next < DAY) choose(next);
          }
        }}
      />
    </div>
  );
}

// The light follows the chosen wall time, independent of the computer's time zone.
function Harbour({ hour }: { hour: number }) {
  const id = useId();
  const paint = (name: string) => `url(#${id}-${name})`;
  const distance = Math.abs(hour - 12);
  const night = Math.min(1, Math.max(0, (distance - 6.5) / 1.5));
  const colour = (midday: string, morning: string, dusk: string, dark: string) => {
    if (distance < 4) return mix(midday, morning, distance / 4);
    if (distance < 6.5) return mix(morning, dusk, (distance - 4) / 2.5);
    return mix(dusk, dark, night);
  };
  const sun = 455 + (hour - 12) * 34;
  const moon = hour < 12 ? 60 + hour * 16 : 870 - (24 - hour) * 12;
  const boat = 188 + hour * 16;
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 910 224">
      <defs>
        <linearGradient id={id + "-sky"} x2="0" y2="1">
          <stop stopColor={colour("#288aca", "#5793d3", "#302d63", "#09122b")} />
          <stop offset=".62" stopColor={colour("#7fcff1", "#d3bfc0", "#b95b88", "#1f2e59")} />
          <stop offset="1" stopColor={colour("#d6f2fb", "#ffefb7", "#ff945b", "#3a497c")} />
        </linearGradient>
        <linearGradient id={id + "-sun"} x2="0" y2="1">
          <stop stopColor="#ffffea" />
          <stop offset="1" stopColor="#ffe499" />
        </linearGradient>
        <radialGradient id={id + "-glow"}>
          <stop stopColor="#ffec96" stopOpacity=".58" />
          <stop offset="1" stopColor="#ffda8c" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + "-beam"}>
          <stop stopColor="#fff2a1" stopOpacity="0" />
          <stop offset="1" stopColor="#fff7b3" stopOpacity=".9" />
        </linearGradient>
        <linearGradient id={id + "-reflection"} x2="0" y2="1">
          <stop stopColor="#fff9be" />
          <stop offset="1" stopColor="#ffe99a" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="910" height="168" fill={paint("sky")} />
      <g opacity={night} fill="#fffde6">
        {Array.from({ length: 47 }, (_, i) => (
          <circle
            key={i}
            cx={(i * 337 + 27) % 910}
            cy={(i * i * 23 + 11) % 135}
            r={i % 4 === 0 ? 1.4 : 0.8}
          />
        ))}
        <g transform={`translate(${moon} ${44 + 4.5 * (12 - distance) ** 2})`}>
          <circle r="42" fill="#bbceff" opacity=".09" />
          <circle r="32" fill="#bbceff" opacity=".12" />
          <circle r="22" />
          <path
            fill="#c7d6ef"
            d="M-13 4a6 6 0 1 0 12 0 6 6 0 1 0-12 0M3-9a4 4 0 1 0 8 0 4 4 0 1 0-8 0"
          />
        </g>
      </g>
      <g
        transform={`translate(${sun} ${48 + 2.2 * distance ** 2})`}
        opacity={Math.max(0, 1 - night * 2)}
      >
        <circle r="124" fill={paint("glow")} />
        <circle r="65" fill="#fff4cf" opacity=".1" />
        <circle r="47" fill="#fff4cf" opacity=".18" />
        <circle r="33" fill={paint("sun")} />
      </g>
      <path
        fill={colour("#73a3bc", "#938b99", "#814b79", "#2a3863")}
        opacity=".83"
        d="M0 127Q69 71 162 130L214 145Q262 126 305 151L365 168H0ZM530 168Q561 139 641 149L747 158Q792 120 845 112L910 95V168Z"
      />
      <path
        fill={colour("#40789b", "#48566f", "#453e5d", "#213256")}
        d="M0 135Q49 115 128 144L218 168H0ZM746 168L809 141Q862 123 910 127V168Z"
      />
      <path fill="#192e46" d="M0 142H54L106 168H0ZM790 168L817 146L855 141L910 116V168Z" />
      <path fill={colour("#289ebb", "#459fb4", "#414b81", "#243960")} d="M0 167H910V224H0Z" />
      <path
        fill="#0c2342"
        opacity=".23"
        d="M0 175Q89 170 170 190T401 194Q512 177 644 185T910 176V224H0Z"
      />
      <path
        fill="none"
        stroke="#c5f3f8"
        strokeWidth="1.5"
        opacity=".48"
        d="M8 173h96m33 10h83m-45-8h66m21 13h29m116 2h81m38-15h73m-67 20h98m132 10h59m-87-21h134"
      />
      <path
        fill={paint("reflection")}
        transform={`translate(${night > 0.5 ? moon : sun} 167)`}
        opacity={Math.abs(1 - night * 2)}
        d="M-63 0H65L25 4H51L-13 8H39L58 10H-14L30 16H7L27 22H-5L16 26L19 31L-16 37L-14 29L-2 27L-32 20L0 18L-53 13L-21 10L-64 6L-20 4Z"
      />
      <g transform={`translate(${boat} 194)`}>
        <path d="M-18 0H18L11 7H-12Z" fill="#101e33" />
        <g opacity={1 - night * 0.45}>
          <path d="M-15-2L0-31V-2Z" fill="#fff2c2" />
          <path d="M3-21L15-2H3Z" fill="#ff9b6a" />
        </g>
      </g>
      <path d="M754 67L522 35V112L754 78Z" fill={paint("beam")} opacity={night} />
      <g fill="#fff0d7">
        <path d="M747 85H769L780 165H737Z" />
        <path
          fill="#e25245"
          d="M745 109L771 94L774 111L743 128ZM741 141L776 123L778 142L739 160Z"
        />
        <path fill="#522842" opacity=".33" d="M758 85H769L780 165H758Z" />
        <path d="M776 149H805V168H776Z" />
        <path d="M768 149L779 138H800L811 149Z" fill="#c64641" />
      </g>
      <path
        fill="#111e33"
        d="M756 53V46H760V53M740 62H776V66H772V80H777V87H739V80H744V66H740ZM790 155H797V166H790Z"
      />
      <path fill="#d74c42" d="M743 62Q758 43 773 62Z" />
      <path fill="#fff6b5" d="M748 67H754V79H748ZM757 67H762V79H757ZM765 67H769V79H765Z" />
      <path stroke="#14233d" strokeWidth="4" strokeLinecap="round" d="M755 97v7m0 13v7m0 14v7" />
      <circle cx="758" cy="73" r="28" fill={paint("glow")} opacity={night} />
      <path
        fill="#112236"
        d="M692 181L706 168L721 165L735 157L759 161L778 166L805 160L820 169V181ZM0 171L45 182L88 188L104 201L169 204L246 224H0ZM746 224L805 213L841 188L910 183V224Z"
      />
    </svg>
  );
}
