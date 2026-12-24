// The real `Bonjour`: `@homebridge/ciao`'s responder, in this process. No launch gives it to an engine
// until an app looks for one this way (`LanSetUp`); tests never make it. The package is loaded at the
// first publish, not before: nothing of it runs in an engine whose local network was never turned on.
// (Its entry registers `source-map-support` for the process when it loads.)
import type * as CiaoModule from "@homebridge/ciao";
import type { Bonjour } from "./bonjour.ts";

type Ciao = typeof CiaoModule;

/** The real responder, made at the first publish. Tests never call it. */
export function ciaoBonjour(): Bonjour {
  let responder: ReturnType<Ciao["getResponder"]> | undefined;
  return {
    async publish(service) {
      const ciao: Ciao = await import("@homebridge/ciao");
      responder ??= ciao.getResponder();
      const made = responder.createService({
        name: service.name,
        type: service.type,
        port: service.port,
        txt: { ...service.txt },
      });
      await made.advertise();
      return {
        hostname: () =>
          made
            .getHostname()
            .replace(/\.$/, "")
            .replace(/\.local$/i, ""),
        async end() {
          await made.end();
          await made.destroy();
        },
      };
    },
    async close() {
      const held = responder;
      responder = undefined;
      await held?.shutdown();
    },
  };
}
