import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { StyleSheet, View, type ViewProps } from "react-native";
import {
  SafeAreaListener,
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
  type Edge,
} from "react-native-safe-area-context";
import { panes } from "../presentation/panes.ts";
import { VerticalBarHost, type ScrollHeaderGuideProps } from "./VerticalBar.tsx";

export type ScreenPane = "list" | "detail";

const Frame = createContext({
  margin: 0,
  clockEdge: undefined as "left" | "right" | undefined,
  clockMargin: 0,
  clockWidth: undefined as number | undefined,
});

/** Window measurements are read once, alongside the native rail's shape. */
export function useScreenInsets() {
  return useSafeAreaInsets();
}

export function useScreenBottomInset() {
  return useContext(VerticalBarHost)?.insets?.bottom ?? 0;
}

/**
 * Scroll view props for a list in the side pane beside the chat. UIKit gives every screen of a
 * nested native stack the vertical bar's inset, even the side pane's, which never reaches the bar,
 * so the scroll bar would sit a bar's width in from the pane's edge (#3491). The frame already keeps
 * the list clear of the other edges; a list that runs to the window's foot keeps that inset.
 */
export function useSidePaneIndicators(besideChat: boolean, reachesBottom = false) {
  const bottom = useScreenBottomInset();
  return besideChat
    ? {
        automaticallyAdjustsScrollIndicatorInsets: false,
        scrollIndicatorInsets: { bottom: reachesBottom ? bottom : 0 },
      }
    : {};
}

type FrameProps = Omit<
  ComponentProps<typeof SafeAreaView>,
  "edges" | "mode" | "cornerAdaptation" | "children"
> & {
  /** The screen or the split it belongs to supplies controls to the system rail. */
  rail?: boolean | undefined;
  pane?: ScreenPane | undefined;
  /** A translucent navigation bar changes the screen’s safe area independently of the window. */
  top?: boolean | "local" | undefined;
  bottom?: boolean | undefined;
  /** Use ScreenContent around the content when decoration and content share a scroll view. */
  edgeToEdge?: boolean | undefined;
  children?: ReactNode | ((sideIndicators: boolean) => ReactNode);
};

export function ScreenFrame({
  rail = false,
  pane,
  top = true,
  bottom = true,
  edgeToEdge = false,
  style,
  children,
  ...props
}: FrameProps) {
  const host = useContext(VerticalBarHost);
  const shape = host?.shape;
  const [local, setLocal] = useState<{ left: number; right: number; width: number } | null>(null);
  const measure = !rail && shape?.hasHinge === true;
  const measured = measure ? local : null;
  const edges: Edge[] = [];
  if (top) edges.push("top");
  if (bottom) edges.push("bottom");
  const left = pane !== "detail";
  const right = pane !== "list";
  // A native sheet can change the provider's insets during a posture change.
  // The window still reports the space held by the system rail.
  const leftInset = left
    ? (measured?.left ?? Math.max(host?.insets?.left ?? 0, shape?.safeArea.left ?? 0))
    : 0;
  const rightInset = right
    ? (measured?.right ?? Math.max(host?.insets?.right ?? 0, shape?.safeArea.right ?? 0))
    : 0;
  // UIKit can report the rail to the presented sheet before it reports it to
  // the underlying window. On Duo an unequal side inset identifies that edge.
  let bar = shape?.verticalBarEdge;
  if (measured && measured.left !== measured.right)
    bar = measured.left > measured.right ? "left" : "right";
  const onRailEdge = (bar === "left" && left) || (bar === "right" && right);
  const clockInset = bar === "left" ? leftInset : bar === "right" ? rightInset : 0;
  const useNativeSides =
    rail || (!measure && !edgeToEdge && !onRailEdge && leftInset === rightInset);
  const margin = useNativeSides
    ? 0
    : Math.max(bar === "left" ? 0 : leftInset, bar === "right" ? 0 : rightInset);
  const split = pane && shape ? panes(shape) : null;
  const width =
    measured?.width ??
    (split?.kind === "split" ? (pane === "list" ? split.list : split.chat).width : shape?.width);
  const clockEdge =
    !rail && clockInset > 0 && width && (bar === "left" || bar === "right") ? bar : undefined;
  const clockMargin = clockEdge ? Math.max(0, clockInset - margin) : 0;
  const clockWidth = clockEdge ? Math.max(0, width! - 2 * Math.max(clockInset, margin)) : undefined;
  const contentMargin = edgeToEdge ? margin : 0;
  const frame = useMemo(
    () => ({ margin: contentMargin, clockEdge, clockMargin, clockWidth }),
    [contentMargin, clockEdge, clockMargin, clockWidth],
  );
  if (useNativeSides) {
    if (left) edges.push("left");
    if (right) edges.push("right");
  }
  const body = (
    <SafeAreaView
      {...props}
      edges={edges}
      style={
        margin > 0 && !edgeToEdge
          ? [style ?? { flex: 1 }, { paddingHorizontal: margin }]
          : (style ?? { flex: 1 })
      }
    >
      {measure && (
        <SafeAreaListener
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onChange={({ insets: { left, right }, frame: { width } }) => {
            setLocal((previous) =>
              previous?.left === left && previous.right === right && previous.width === width
                ? previous
                : { left, right, width },
            );
          }}
        />
      )}
      <Frame.Provider value={frame}>
        {typeof children === "function" ? children(clockWidth !== undefined) : children}
      </Frame.Provider>
    </SafeAreaView>
  );
  return top === "local" ? <SafeAreaProvider>{body}</SafeAreaProvider> : body;
}

/** The side of this frame where the clock and connection mark take a column, if they do. */
export function useClockEdge(): "left" | "right" | undefined {
  return useContext(Frame).clockEdge;
}

/** Keep a fixed header above the scroll viewport, extending it to the foot of the status items. */
export function ScreenScrollHeader({ bodyID, children }: { bodyID: string; children: ReactNode }) {
  const { clockWidth } = useContext(Frame);
  const Guide = useContext(VerticalBarHost)?.ScrollHeaderGuide;
  if (clockWidth === undefined || !Guide) return children;
  return (
    <MeasuredScrollHeader Guide={Guide} bodyID={bodyID}>
      {children}
    </MeasuredScrollHeader>
  );
}

function MeasuredScrollHeader({
  Guide,
  bodyID,
  children,
}: {
  Guide: ComponentType<ScrollHeaderGuideProps>;
  bodyID: string;
  children: ReactNode;
}) {
  const [height, setHeight] = useState(0);
  return (
    <View style={{ minHeight: height }}>
      {children}
      <Guide
        bodyID={bodyID}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onClearanceChange={({ nativeEvent }) => setHeight(nativeEvent.height)}
      />
    </View>
  );
}

/** Inset the content while leaving siblings such as the creature row at full width. */
export function ScreenContent({ style, ...props }: ViewProps) {
  const { margin } = useContext(Frame);
  return <View {...props} style={margin > 0 ? [style, { marginHorizontal: margin }] : style} />;
}

/**
 * Keep a row clear of the clock and connection mark. Stops short only on the clock's side so the
 * other edge aligns with rows below; pass `centred` for a centred title or mark.
 */
export function ClockRow({
  clear = true,
  centred = false,
  style,
  ...props
}: ViewProps & { clear?: boolean; centred?: boolean }) {
  const { clockEdge, clockMargin, clockWidth } = useContext(Frame);
  return (
    <View
      {...props}
      style={
        !clear || clockWidth === undefined || !clockEdge
          ? style
          : centred
            ? [style, { width: "100%", maxWidth: clockWidth, alignSelf: "center" }]
            : clockMargin > 0
              ? [
                  style,
                  clockEdge === "left"
                    ? { alignSelf: "stretch", marginLeft: clockMargin }
                    : { alignSelf: "stretch", marginRight: clockMargin },
                ]
              : style
      }
    />
  );
}
