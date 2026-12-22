import { haptic } from "../../haptics.ts";
import type { ImagePlan, ImagePreference } from "./image-plan.ts";

export function ImageChoice({
  plan,
  busy,
  choose,
}: {
  plan: ImagePlan;
  busy: boolean;
  choose: (choice: ImagePreference) => void;
}) {
  const on = plan.kind === "paint" || plan.kind === "revise";
  const label = "Use GPT Image Gen";
  return (
    <div role="group" aria-label={label} className="td-image-choice">
      <span>{label}</span>
      <div className="ap-segments">
        {(["yes", "no"] as const).map((choice) => (
          <button
            type="button"
            key={choice}
            disabled={busy}
            aria-pressed={on === (choice === "yes")}
            onClick={() => {
              choose(choice);
              haptic("align");
            }}
          >
            {choice === "yes" ? "Yes" : "No"}
          </button>
        ))}
      </div>
    </div>
  );
}
