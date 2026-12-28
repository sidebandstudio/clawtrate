// Keep the last two full-screen apps alive between visits. Only the screen in front borrows
// the WebView, through the same native slot as an expanded page in chat.
import type { AppSummary } from "@clawtrate/core";
import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { AppState, View } from "react-native";
import { useRuntime } from "../runtime.ts";

const AppFrame = lazy(() => import("./AppFrame.tsx"));
type Show = (node: ReactNode) => void;
type Place = { id: string; version: number; show: Show | null };
const Pages = createContext<((page: Place) => () => void) | null>(null);

export function AppPages({
  apps,
  children,
}: {
  apps: AppSummary[] | undefined;
  children: ReactNode;
}) {
  const { redact } = useRuntime();
  const [recent, setRecent] = useState<Place[]>([]);
  const open = useCallback((page: Place) => {
    setRecent((list) => [...list.filter((p) => p.id !== page.id), page].slice(-2));
    return () => setRecent((list) => list.map((p) => (p === page ? { ...p, show: null } : p)));
  }, []);
  useEffect(() => {
    if (!recent.length) return;
    const sub = AppState.addEventListener("memoryWarning", () =>
      setRecent((list) => list.filter((p) => p.show)),
    );
    return () => sub.remove();
  }, [recent.length]);
  const live = recent.flatMap((page) => {
    const app = apps?.find((a) => a.id === page.id && (page.show || a.version === page.version));
    return app ? [{ page, app }] : [];
  });
  if (live.length !== recent.length) setRecent(live.map(({ page }) => page));
  return (
    <Pages.Provider value={open}>
      {children}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        style={{ position: "absolute", width: "100%", height: 1, opacity: 0 }}
      >
        <Suspense fallback={null}>
          {live.map(({ page, app }) => (
            <AppFrame
              key={app.id}
              appId={app.id}
              title={redact(app.name)}
              version={app.version}
              show={page.show}
              onLost={() => setRecent((list) => list.filter((item) => item !== page))}
            />
          ))}
        </Suspense>
      </View>
    </Pages.Provider>
  );
}

export function AppSlot({ app, covered }: { app: AppSummary; covered: boolean }) {
  const open = useContext(Pages)!;
  const [page, show] = useState<ReactNode>(null);
  const { id, version } = app;
  useLayoutEffect(() => {
    if (!covered) return open({ id, version, show });
  }, [id, version, open, covered]);
  return covered ? null : page;
}
