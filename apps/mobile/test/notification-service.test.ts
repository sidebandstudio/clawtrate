// The notifications checks wait for SpringBoard to listen on the service that answers an app's
// notification settings (#2868). Only that service's `active` counts: the settings service next to
// it stays inactive on a Simulator whose notifications work.

import { describe, expect, it } from "vitest";
import { notificationServiceUp } from "../simulator/harness.ts";

const endpoint = (name: string, active: 0 | 1) =>
  `\t\t"${name}" = {\n\t\t\tport = 0x5503\n\t\t\tactive = ${active}\n\t\t\tmanaged = 1\n\t\t}\n`;
const SERVICE = "com.apple.usernotifications.usernotificationservice";
const SETTINGS = "com.apple.usernotifications.usernotificationsettingsservice";

describe("notificationServiceUp", () => {
  it("is up once SpringBoard listens on the service", () => {
    expect(notificationServiceUp(endpoint(SETTINGS, 0) + endpoint(SERVICE, 1))).toBe(true);
  });

  it("is not up while the service waits, whatever the endpoints around it say", () => {
    expect(notificationServiceUp(endpoint(SERVICE, 0) + endpoint(SETTINGS, 1))).toBe(false);
    expect(notificationServiceUp(endpoint(SETTINGS, 1))).toBe(false);
  });
});
