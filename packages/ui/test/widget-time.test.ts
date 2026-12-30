import type { ShownBlock } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WidgetFace, widgetTime } from "../src/widgets/WidgetFace.tsx";

const now = new Date(2027, 0, 5, 9, 12).getTime();
const MINUTE = 60_000;

it("#7457: a widget's times read as the iPhone writes them", () => {
  const at = (minutes: number, show: Parameters<typeof widgetTime>[1]) =>
    widgetTime(now + minutes * MINUTE, show, now);
  expect(at(18, "left")).toBe("in 18 minutes");
  expect(at(-190, "ago")).toBe("3 hours ago");
  expect(at(84, "timer")).toBe("1:24:00");
  expect(at(18, "clock")).toBe("9:30 AM");
  expect(at(18, "day")).toBe("Today");
  expect(at(24 * 60, "day")).toBe("Tomorrow");
  expect(at(3 * 24 * 60, "day")).toBe("Fri, Jan 8");
  expect(at(15 * 60, "days")).toBe("1");
});

function render(small: ShownBlock) {
  return renderToStaticMarkup(
    createElement(WidgetFace, {
      widget: {
        name: "Today",
        tint: "green",
        fill: "plain",
        asOf: now,
        moments: [{ at: now, sizes: { small } }],
      },
      size: "small",
      now,
    }),
  );
}

it("#7457: a stored widget with an impossible date still opens in chat", () => {
  const html = render({
    type: "time",
    at: 1798761600000000000,
    show: "clock",
    style: "body",
    tone: "quiet",
  });
  expect(html).toContain("–");
  expect(html).not.toContain("dateTime=");
});

it("#7457: an old chart spanning opposite extremes draws finite points", () => {
  const html = render({
    type: "chart",
    kind: "line",
    tone: "tint",
    points: [
      { label: "Low", value: -1e308 },
      { label: "High", value: 1e308 },
    ],
  });
  expect(html).not.toMatch(/NaN|Infinity/);
});

it("#7457: a ring tells a screen reader its percentage and keeps its label", () => {
  const html = render({ type: "meter", shape: "ring", part: 0.375, tone: "tint", text: "Water" });
  expect(html).toContain('role="img" aria-label="Water, 38%"');
});
