// A made-up desktop for the fixture's Mac (mac-view.ts): meter readings typed from a page into a
// table. It is drawn from its clock alone, so the small and the full picture show the same moment.

const READ = ["3,904", "2,771", "4,182", "5,016", "1,338", "2,640"];
const LAST = ["3,811", "2,702", "4,097", "4,930", "1,290", "2,588"];
/** When each reading is typed, in seconds. */
const TYPED = [3.2, 5.6, 10.3, 11.4, 12.5, 13.4];
/** Where the pointer is: seconds, across, down. */
const WAY = [
  [0, 900, 640],
  [1.5, 400, 300],
  [3, 1190, 322],
  [5.2, 1190, 322],
  [5.6, 1190, 378],
  [8, 1190, 378],
  [9, 430, 424],
  [10, 430, 424],
  [10.3, 1190, 434],
  [13.4, 1190, 602],
  [15, 1240, 700],
] as const;

function pointer(clock: number): [number, number] {
  const next = WAY.findIndex(([at]) => at >= clock);
  if (next <= 0) return next === 0 ? [WAY[0][1], WAY[0][2]] : [1240, 700];
  const [from, x, y] = WAY[next - 1]!;
  const [to, toX, toY] = WAY[next]!;
  const way = (clock - from) / (to - from);
  const eased = way * way * (3 - 2 * way);
  return [x + (toX - x) * eased, y + (toY - y) * eased];
}

let canvas: HTMLCanvasElement | null = null;

/** The screen at `clock` seconds as a JPEG in base64, at the size the Mac sends. */
export function drawScreen(clock: number, full: boolean): string {
  canvas ??= document.createElement("canvas");
  canvas.width = full ? 1440 : 480;
  canvas.height = full ? 900 : 300;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(canvas.width / 1440, canvas.width / 1440);
  ctx.textBaseline = "middle";
  const box = (
    x: number,
    y: number,
    width: number,
    height: number,
    round: number,
    fill: string,
  ) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, round);
    ctx.fill();
  };
  const text = (words: string, x: number, y: number, size = 22, fill = "#333", weight = 400) => {
    ctx.fillStyle = fill;
    ctx.font = `${weight} ${size}px "Figtree Variable", sans-serif`;
    ctx.fillText(words, x, y);
  };
  const line = (x: number, y: number, width: number) => box(x, y, width, 1.5, 0, "#e4e4e1");
  const sky = ctx.createLinearGradient(0, 0, 0, 900);
  sky.addColorStop(0, "#2f5966");
  sky.addColorStop(0.6, "#8fa595");
  sky.addColorStop(1, "#d9b98a");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 1440, 900);
  box(0, 0, 1440, 34, 0, "#e4e9e8");
  text("Table", 52, 18, 18, "#111", 700);
  text("File     Edit     View     Window", 124, 18, 18);

  const panel = (x: number, y: number, width: number, height: number, title: string) => {
    box(x, y, width, height, 14, "#fff");
    box(x, y, width, 48, 14, "#ececea");
    ["#ed6a5e", "#f4bf4f", "#61c554"].forEach((color, i) =>
      box(x + 17 + i * 24, y + 17, 14, 14, 7, color),
    );
    text(title, x + width / 2 - 50, y + 24, 19, "#333", 600);
  };
  panel(80, 96, 540, 660, "Readings.pdf");
  text("Meter readings", 124, 186, 30, "#111", 700);
  READ.forEach((reading, i) => {
    const y = 300 + i * 62;
    text(`Flat ${i + 1}`, 124, y);
    text(reading, 400, y, 28, "#21418a", 600);
    if (i === 2) box(424, y - 16, 30, 32, 14, "#3c466e99");
    line(124, y + 30, 450);
  });
  panel(680, 150, 680, 570, "Meters");
  text("Flat", 716, 240, 20, "#666", 600);
  text("November", 860, 240, 20, "#666", 600);
  text("December", 1110, 240, 20, "#666", 600);
  READ.forEach((reading, i) => {
    const y = 302 + i * 56;
    line(700, y - 28, 640);
    text(String(i + 1), 716, y);
    text(LAST[i]!, 860, y);
    const letters = Math.floor((clock - TYPED[i]!) / 0.2);
    if (letters > 0) text(reading.slice(0, letters), 1110, y, 22, "#111", 600);
  });
  const row = TYPED.findLastIndex((at) => clock >= at - 0.2);
  if (row >= 0) {
    ctx.strokeStyle = "#2a6fc9";
    ctx.lineWidth = 3;
    ctx.strokeRect(1096, 276 + row * 56, 234, 52);
  }

  const [x, y] = pointer(clock);
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (const [dx, dy] of [
    [0, 34],
    [9, 26],
    [15, 39],
    [21, 36],
    [15, 24],
    [26, 24],
  ] as const)
    ctx.lineTo(dx, dy);
  ctx.closePath();
  ctx.fillStyle = "#111";
  ctx.fill();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  return canvas.toDataURL("image/jpeg", 0.7).split(",")[1]!;
}
