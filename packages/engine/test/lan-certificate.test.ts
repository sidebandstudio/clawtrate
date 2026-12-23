// The certificate the engine makes for its local network, read by Node and by the programs a device
// or a person's system reads one with: OpenSSL, LibreSSL and macOS. The last two are where the
// macos job runs this file; a check left out for want of its program says so.
import { spawnSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync, X509Certificate } from "node:crypto";
import { writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { createSecureContext } from "node:tls";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { certificateOf } from "../src/lan/key.ts";

const newKey = () => generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
const pemOf = (key: ReturnType<typeof newKey>) =>
  key.export({ type: "pkcs8", format: "pem" }) as string;

/** Each `openssl` of this computer by what it says it is: "OpenSSL" or "LibreSSL". */
const programs = new Map<string, string>();
for (const folder of ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"]) {
  const path = join(folder, "openssl");
  const said = spawnSync(path, ["version"], { encoding: "utf8" }).stdout?.split(" ")[0];
  if (said && !programs.has(said)) programs.set(said, path);
}
const onMac = process.platform === "darwin";
// In CI, Linux has OpenSSL and a Mac has LibreSSL: without it there a check fails, and is not left out.
const checked = {
  OpenSSL: programs.has("OpenSSL") || Boolean(process.env.CI && !onMac),
  LibreSSL: programs.has("LibreSSL") || Boolean(process.env.CI && onMac),
};
if (!checked.OpenSSL) console.info("Left out: this computer has no OpenSSL to read a certificate.");
if (!checked.LibreSSL) console.info("Left out: this computer has no LibreSSL.");
if (!onMac) console.info("Left out: macOS's own check of a certificate runs on a Mac.");

/** `program` run on a new certificate, its path in place of "CERT". */
function readBy(program: string, ...args: string[]) {
  const path = join(tempDir("lan-certificate-"), "cert.pem");
  writeFileSync(path, certificateOf(newKey()));
  const ran = spawnSync(
    program,
    args.map((arg) => (arg === "CERT" ? path : arg)),
    {
      encoding: "utf8",
    },
  );
  return { status: ran.status, said: `${ran.stdout}${ran.stderr}` };
}

describe("the engine's certificate", () => {
  it("#4530: a listener takes it, and it is its own key's, for every key", () => {
    // Enough for each length its numbers and its signature can have.
    for (let i = 0; i < 300; i++) {
      const key = newKey();
      const pem = certificateOf(key);
      const cert = new X509Certificate(pem);
      expect(cert.checkPrivateKey(key)).toBe(true);
      expect(cert.verify(createPublicKey(key))).toBe(true);
      createSecureContext({ key: pemOf(key), cert: pem });
    }
  });

  it("#4530: beside the key and a serial number every field is fixed, and none names the computer", () => {
    const key = newKey();
    const [one, two] = [certificateOf(key), certificateOf(key)].map(
      (pem) => new X509Certificate(pem),
    );
    for (const cert of [one!, two!]) {
      expect(cert.subject).toBe("CN=clawtrate-engine");
      expect(cert.issuer).toBe("CN=clawtrate-engine");
      expect(cert.validFrom).toBe("Jan  1 00:00:00 2025 GMT");
      expect(cert.validTo).toBe("Dec 31 23:59:59 2049 GMT");
      expect(cert.subjectAltName).toBeUndefined();
      expect(cert.infoAccess).toBeUndefined();
      expect(cert.serialNumber).toMatch(/^[4-7][0-9A-F]{31}$/);
      expect(cert.raw.includes(hostname())).toBe(false);
    }
    expect(one!.serialNumber).not.toBe(two!.serialNumber);
    // Everything signed but the serial number, whose 16 bytes come after the version.
    const signed = (cert: X509Certificate) => {
      const from = cert.raw.indexOf(Buffer.from(cert.serialNumber, "hex")) + 16;
      const spki = cert.publicKey.export({ type: "spki", format: "der" });
      return cert.raw.subarray(from, cert.raw.indexOf(spki) + spki.length);
    };
    expect(signed(one!)).toEqual(signed(two!));
    expect(signed(one!).length).toBeGreaterThan(150);
  });

  it.runIf(checked.OpenSSL)("#4530: OpenSSL accepts it", () => {
    const openssl = programs.get("OpenSSL");
    expect(openssl).toBeDefined();
    expect(readBy(openssl!, "verify", "-CAfile", "CERT", "CERT")).toEqual({
      status: 0,
      said: expect.stringMatching(/: OK\n$/),
    });
  });

  it.runIf(checked.LibreSSL)("#4530: LibreSSL accepts it", () => {
    const libressl = programs.get("LibreSSL");
    expect(libressl).toBeDefined();
    expect(readBy(libressl!, "verify", "-CAfile", "CERT", "CERT")).toEqual({
      status: 0,
      said: expect.stringMatching(/: OK\n$/),
    });
  });

  it.runIf(onMac)("#4530: macOS accepts it", () => {
    expect(
      readBy("/usr/bin/security", "verify-cert", "-c", "CERT", "-r", "CERT", "-p", "basic", "-L"),
    ).toEqual({ status: 0, said: expect.stringContaining("certificate verification successful") });
  });
});
