import type { Repair } from "@clawtrate/core";
import { garage, playRepair } from "@clawtrate/core/engine-scene";
import { useLayoutEffect, useMemo } from "react";
import { useWindowDimensions, View } from "react-native";
import { parse, SvgAst, type G, type XmlAST } from "react-native-svg";
import mark from "../../assets/logo-mark.png";
import { useTheme } from "../theme/index.ts";
import { useInFront, useReduceMotion } from "./motion.ts";

// Parse the bundled vector drawing once. The parser's middleware runs before it creates
// React elements, so the moving groups can take refs and the badge can use Metro's asset.
function drawing(dark: boolean, version: string | null) {
  const parts = new Map<string, G<unknown>>();
  const attach = (node: XmlAST) => {
    const { id } = node.props;
    if (node.tag === "image") Object.assign(node.props, { href: mark });
    if (node.tag === "g" && typeof id === "string") {
      Object.assign(node.props, {
        ref: (group: G<unknown> | null) => {
          if (group) parts.set(id, group);
          else parts.delete(id);
        },
      });
    }
    for (const child of node.children) if (typeof child !== "string") attach(child);
    return node;
  };
  return { ast: parse(garage(dark, version), attach), parts };
}

export function EngineScene({ phase, version }: { phase: Repair; version: string | null }) {
  const { scheme } = useTheme();
  const { height } = useWindowDimensions();
  const front = useInFront(true);
  const reduce = useReduceMotion(front);
  const { ast, parts } = useMemo(() => drawing(scheme === "dark", version), [scheme, version]);
  useLayoutEffect(
    () =>
      playRepair(
        phase,
        front && !reduce,
        (id, part) => {
          parts.get(id)?.setNativeProps(part);
        },
        globalThis,
      ),
    [phase, parts, front, reduce],
  );

  return (
    <View
      testID={`engine-scene-${phase}`}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: "100%",
        maxWidth: Math.min(480, height * 0.8),
        aspectRatio: 730 / 348,
        alignSelf: "center",
      }}
    >
      <SvgAst ast={ast} override={{ width: "100%", height: "100%" }} />
    </View>
  );
}
