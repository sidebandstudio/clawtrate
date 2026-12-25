/* global ObjC, $ */
// Run by osascript -l JavaScript on the hosted Mac: one click at a point of the screen, for a
// question of macOS's that System Events can't press.
ObjC.import("CoreGraphics");

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- osascript calls run.
function run([x, y]) {
  const at = $.CGPointMake(Number(x), Number(y));
  for (const kind of [$.kCGEventMouseMoved, $.kCGEventLeftMouseDown, $.kCGEventLeftMouseUp]) {
    $.CGEventPost(
      $.kCGHIDEventTap,
      $.CGEventCreateMouseEvent(null, kind, at, $.kCGMouseButtonLeft),
    );
    delay(0.15);
  }
  return "clicked";
}
