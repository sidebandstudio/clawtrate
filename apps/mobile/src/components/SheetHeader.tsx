import type { ComponentProps } from "react";
import { useWindowDimensions } from "react-native";
import { S, stacked, TOUCH } from "../theme/index.ts";
import { ClockRow, ScreenScrollHeader, useClockEdge } from "./ScreenFrame.tsx";
import { useFoldedVerticalBar } from "./VerticalBar.tsx";
import { Button, Txt } from "./ui.tsx";

type HeaderButton = Omit<ComponentProps<typeof Button>, "variant" | "style">;

/**
 * A sheet's Cancel, title and one filled button, above the body `bodyID` names. One row with the
 * title centred between the buttons. At the largest text sizes, and beside the folded Duo's
 * clock, the three don't fit on a row: Cancel and the button take its two edges, and the title,
 * whole, its own row under them.
 */
export function SheetHeader({
  id,
  bodyID,
  title,
  titleLines,
  cancel,
  action,
}: {
  /** Names the rows: `<id>-header` holds the buttons, `<id>-title` is the title. */
  id: string;
  bodyID: string;
  title: string;
  /** The lines the title may take before it ends in "…", where the body says it whole too. */
  titleLines?: number;
  cancel: HeaderButton;
  action: HeaderButton;
}) {
  const clockEdge = useClockEdge();
  const folded = useFoldedVerticalBar();
  const stack = stacked(useWindowDimensions().fontScale) || (folded && clockEdge !== undefined);
  const heading = (
    <Txt
      testID={`${id}-title`}
      size={TOUCH.bodyText}
      weight="strong"
      accessibilityRole="header"
      numberOfLines={titleLines}
      // Between the buttons it takes the room left and wraps there, centred.
      style={stack ? undefined : { flex: 1, textAlign: "center" }}
    >
      {title}
    </Txt>
  );
  const titleRow = (
    <ClockRow
      clear={clockEdge === "right"}
      style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-3"] }}
    >
      {heading}
    </ClockRow>
  );
  const header = (
    <ScreenScrollHeader bodyID={bodyID}>
      <ClockRow
        testID={`${id}-header`}
        style={{
          flexDirection: "row",
          // At the largest text sizes a button wraps rather than shrink below its target.
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: S["space-2"],
          padding: S["space-4"],
        }}
      >
        <Button {...cancel} variant="quiet" style={{ minHeight: TOUCH.taskRow }} />
        {!stack && heading}
        <Button {...action} variant="primary" style={{ minHeight: TOUCH.taskRow }} />
      </ClockRow>
      {stack && clockEdge !== "left" && titleRow}
    </ScreenScrollHeader>
  );
  // A clock at the title's start would push it in from the body's edge: it goes below the clock.
  return stack && clockEdge === "left" ? (
    <>
      {header}
      {titleRow}
    </>
  ) : (
    header
  );
}
