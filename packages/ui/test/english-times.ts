// Dates and times in US English, whatever language the computer that runs the test is set to. Import
// it before what shows a time.
import { afterAll } from "vitest";

const Own = Intl.DateTimeFormat;
class InEnglish extends Own {
  constructor(_locale?: unknown, options?: Intl.DateTimeFormatOptions) {
    super("en-US", options);
  }
}
const use = (value: unknown) =>
  Object.defineProperty(Intl, "DateTimeFormat", { value, configurable: true, writable: true });
use(InEnglish);
afterAll(() => void use(Own));
