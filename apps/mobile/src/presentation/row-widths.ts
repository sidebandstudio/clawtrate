/** Reserve room for the name first, then a complete time, then a shortened tag. */
export function rowWidths(
  width: number,
  name: number,
  time: number,
  tag: number,
  shortestTag: number,
  gap: number,
): { time: boolean; tag: number } {
  const remaining = width - name;
  const showTime = time > 0 && remaining >= gap + time;
  const tagRoom = remaining - (time > 0 ? gap + time : 0) - gap;
  return {
    time: showTime,
    tag: tag > 0 && tagRoom >= Math.min(tag, shortestTag) ? Math.min(tag, tagRoom) : 0,
  };
}
