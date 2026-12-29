import { expect, it } from "vitest";
import { widgetTime } from "../src/widgets/WidgetFace.tsx";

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
