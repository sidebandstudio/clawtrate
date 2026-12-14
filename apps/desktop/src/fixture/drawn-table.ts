// A table a bot drew with code as a PNG and handed over with a MEDIA: line (the guide's
// "Pictures" paragraph): its words and numbers drawn exactly. Drawn here on a canvas, once, the
// first time it is asked for; every name and figure in it is invented.

let drawn: { data: string; bytes: number } | null = null;

export const DRAWN_TABLE_WIDTH = 640;
export const DRAWN_TABLE_HEIGHT = 300;

/** The table's PNG, as base64, and its size in bytes. */
export function drawnTable(): { data: string; bytes: number } {
  if (drawn) return drawn;
  const canvas = document.createElement("canvas");
  canvas.width = DRAWN_TABLE_WIDTH;
  canvas.height = DRAWN_TABLE_HEIGHT;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, DRAWN_TABLE_WIDTH, DRAWN_TABLE_HEIGHT);
  const text = (value: string, x: number, y: number, weight: string, colour: string) => {
    ctx.font = `${weight} 17px sans-serif`;
    ctx.fillStyle = colour;
    ctx.fillText(value, x, y);
  };
  text("Ridge loop: stops and water", 24, 38, "600", "#1f2328");
  const columns = [24, 250, 410, 520];
  const rows = [
    ["Stop", "From start", "Climb", "Water"],
    ["Trailhead car park", "0 km", "0 m", "Tap"],
    ["Hollow Oak bench", "3.2 km", "140 m", "None"],
    ["Fern Gate spring", "6.8 km", "310 m", "Spring"],
    ["Summit cairn", "9.5 km", "520 m", "None"],
  ];
  rows.forEach((row, index) => {
    const y = 84 + index * 44;
    if (index === 0) {
      ctx.fillStyle = "#eef1f4";
      ctx.fillRect(16, y - 28, DRAWN_TABLE_WIDTH - 32, 40);
    } else {
      ctx.fillStyle = "#d8dde3";
      ctx.fillRect(16, y - 30, DRAWN_TABLE_WIDTH - 32, 1);
    }
    row.forEach((cell, column) =>
      text(cell, columns[column]!, y, index === 0 ? "600" : "400", "#1f2328"),
    );
  });
  const data = canvas.toDataURL("image/png").slice("data:image/png;base64,".length);
  drawn = { data, bytes: Math.floor((data.length * 3) / 4) - (data.match(/=+$/)?.[0].length ?? 0) };
  return drawn;
}
