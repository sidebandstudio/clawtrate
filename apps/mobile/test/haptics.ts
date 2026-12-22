import { vi } from "vitest";

export const ImpactFeedbackStyle = { Light: "light", Medium: "medium" };
export const NotificationFeedbackType = { Success: "success", Warning: "warning", Error: "error" };
export const impactAsync = vi.fn(async (_style: string) => {});
export const notificationAsync = vi.fn(async (_type: string) => {});
export const selectionAsync = vi.fn(async () => {});
