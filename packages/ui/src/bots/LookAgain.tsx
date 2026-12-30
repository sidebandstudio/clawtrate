import { useState } from "react";
import { useBridge } from "../bridge.tsx";

/** Under a refusal: has the programs looked at again, so that what is shown is what is there now. */
export function LookAgain({ onLooked }: { onLooked: () => void }) {
  const bridge = useBridge();
  const [looking, setLooking] = useState(false);
  const look = async () => {
    if (looking) return;
    setLooking(true);
    await bridge.invoke({ type: "refreshAccounts", fresh: true }).catch(() => {});
    setLooking(false);
    onLooked();
  };
  return (
    <button type="button" className="button" disabled={looking} onClick={() => void look()}>
      {looking ? "Looking…" : "Look again"}
    </button>
  );
}
