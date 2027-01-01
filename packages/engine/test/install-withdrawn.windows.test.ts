// What the installs' question to Windows, whether a certificate was withdrawn, says of files that a
// made-up issuer signed. Windows has to trust that issuer, so those cases run only on GitHub's own
// Windows machine, which is thrown away after its job: no PC of anyone's ever trusts it. Its keys are
// gone before it's trusted, and it's taken away again at the end. No signed file is ever run.
import { spawn } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer as createWebServer, type Server as WebServer } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  callsOf,
  POWERSHELL_ARGS,
  WITHDRAWN,
  WITHDRAWN_CALLS,
  WITHDRAWN_MS,
} from "../src/agents/install-windows-check.ts";

const SLOW = 180_000;
const onWindows = process.platform === "win32";
const isThrownAway =
  process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted";

/** What Windows PowerShell prints for `code`; a throw where it fails. */
function says(code: string, env: Record<string, string> = {}): Promise<string> {
  const shell = ["System32", "WindowsPowerShell", "v1.0"];
  const child = spawn(
    join(process.env.SystemRoot!, ...shell, "powershell.exe"),
    [...POWERSHELL_ARGS, code],
    {
      // Another PowerShell's modules, as of the one a job's steps run in, aren't for this one.
      env: {
        ...process.env,
        PSModulePath: join(process.env.SystemRoot!, ...shell, "Modules"),
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  let said = "";
  let wrong = "";
  child.stdout.on("data", (part: Buffer) => (said += part.toString()));
  child.stderr.on("data", (part: Buffer) => (wrong += part.toString()));
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (ended) =>
      ended === 0 ? resolve(said.trim()) : reject(new Error(`${ended}: ${said}${wrong}`)),
    );
  });
}

/** The engine's own lines for the file at `path`, then PowerShell's own word for it. */
const asks = (path: string, changed: (lines: string) => string = (lines) => lines) =>
  [
    "$ErrorActionPreference='Stop'",
    `$path='${path.replaceAll("'", "''")}'`,
    ...callsOf(...WITHDRAWN_CALLS),
    changed(WITHDRAWN.join("\n")),
    "$trust+', '+(Get-AuthenticodeSignature -LiteralPath $path).Status",
  ].join("\n");

/**
 * Makes an issuer, a certificate for each of `$env:KINDS` (`kind=where its list is`), a file each of
 * them signed and the issuer's list of withdrawn ones (RFC 5280), with `withdrawn` alone in it.
 * Windows signs only with a key it keeps, so each is one with a random name, and deleted here.
 */
const MAKE = `
$ErrorActionPreference='Stop'
$to=$env:MADE_IN; $tag=[Guid]::NewGuid().ToString('N')
$Sha=[Security.Cryptography.HashAlgorithmName]::SHA256; $Pad=[Security.Cryptography.RSASignaturePadding]::Pkcs1
function Der([int]$tag,[byte[]]$of) {
  $n=$of.Length
  [byte[]]$size=if ($n -lt 128) {$n} elseif ($n -lt 256) {0x81,$n} else {0x82,($n -shr 8),($n -band 255)}
  ,[byte[]](@([byte]$tag)+$size+$of)
}
function Join-Bytes([object[]]$parts) {$all=[IO.MemoryStream]::new(); foreach ($part in $parts) {$all.Write($part,0,$part.Length)}; ,$all.ToArray()}
function Time-Der([DateTimeOffset]$at) {,(Der 0x17 ([Text.Encoding]::ASCII.GetBytes($at.UtcDateTime.ToString('yyMMddHHmmss',[Globalization.CultureInfo]::InvariantCulture)+'Z')))}
$keys=@()
function New-Key {
  $how=[Security.Cryptography.CngKeyCreationParameters]::new()
  $how.ExportPolicy='None'; $how.KeyUsage='Signing'
  $how.Parameters.Add([Security.Cryptography.CngProperty]::new('Length',[BitConverter]::GetBytes(2048),'None'))
  $key=[Security.Cryptography.RSACng]::new([Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa,'clawtrate-test-'+$tag+'-'+$script:keys.Count,$how))
  $script:keys+=$key
  $key
}
$programs=[Security.Cryptography.OidCollection]::new(); [void]$programs.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.3'))
function Ask-For([string]$who,$key,[bool]$issues) {
  $asks=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN='+$who,$key,$Sha,$Pad)
  $asks.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($issues,$issues,0,$true))
  $asks.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($(if ($issues) {'KeyCertSign, CrlSign'} else {'DigitalSignature'}),$true))
  $asks.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($programs,$false))
  $asks
}
try {
  $now=[DateTimeOffset]::UtcNow; $from=$now.AddMinutes(-10); $until=$now.AddHours(2)
  $own=New-Key
  $issuer=(Ask-For ('Clawtrate test issuer '+$tag) $own $true).CreateSelfSigned($from,$until)
  $random=[Security.Cryptography.RandomNumberGenerator]::Create()
  foreach ($each in $env:KINDS.Split('|')) {
    $kind,$where=$each.Split('=')
    $key=New-Key
    $asks=Ask-For ('Clawtrate test '+$kind) $key $false
    if ($where) {
      $at=Der 0x86 ([Text.Encoding]::ASCII.GetBytes($where))
      $asks.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509Extension]::new('2.5.29.31',(Der 0x30 (Der 0x30 (Der 0xa0 (Der 0xa0 $at)))),$false))
    }
    $number=[byte[]]::new(8); $random.GetBytes($number); $number[0]=($number[0] -band 0x3f) -bor 0x40
    if ($kind -eq 'withdrawn') {$gone=$number}
    $certificate=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::CopyWithPrivateKey($asks.Create($issuer,$from,$until.AddMinutes(-1),$number),$key)
    $file=Join-Path $to ($kind+'.ps1')
    [IO.File]::WriteAllText($file,'# A made-up file of a test. It does nothing.'+[Environment]::NewLine)
    $signed=Set-AuthenticodeSignature -LiteralPath $file -Certificate $certificate -HashAlgorithm SHA256
    if ($signed.SignerCertificate.Thumbprint -ne $certificate.Thumbprint) {throw 'not signed'}
  }
  $how=[byte[]](0x30,0x0d,0x06,0x09,0x2a,0x86,0x48,0x86,0xf7,0x0d,0x01,0x01,0x0b,0x05,0x00)
  $entry=Der 0x30 (Join-Bytes @((Der 0x02 $gone),(Time-Der $now.AddMinutes(-5))))
  $body=Der 0x30 (Join-Bytes @([byte[]](2,1,1),$how,$issuer.SubjectName.RawData,(Time-Der $from),(Time-Der $until),(Der 0x30 $entry)))
  $signed=$own.SignData($body,$Sha,$Pad)
  [IO.File]::WriteAllBytes((Join-Path $to 'list.crl'),(Der 0x30 (Join-Bytes @($body,$how,(Der 0x03 (Join-Bytes @([byte[]](,0),$signed)))))))
  [IO.File]::WriteAllBytes((Join-Path $to 'issuer.cer'),$issuer.RawData)
} finally {foreach ($key in $keys) {$key.Key.Delete(); $key.Dispose()}}
`;

/** Has Windows trust the made-up issuer, or no longer. */
const trust = (how: "Add" | "Remove") => `
$ErrorActionPreference='Stop'
$issuer=[Security.Cryptography.X509Certificates.X509Certificate2]::new((Join-Path $env:MADE_IN 'issuer.cer'))
if ($issuer.HasPrivateKey) {throw 'it has its key'}
$store=[Security.Cryptography.X509Certificates.X509Store]::new('Root','LocalMachine')
$store.Open('ReadWrite'); $store.${how}($issuer); $store.Close()
`;

const listens = (server: Server | WebServer) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );

describe.runIf(onWindows)(
  "whether a signature's certificate was withdrawn, on real Windows",
  () => {
    it(
      "#2109: a question that never ends is over at its limit, and the answer isn't known",
      async () => {
        const limit = `WaitOne(${WITHDRAWN_MS})`;
        const code = asks(join(process.env.SystemRoot!, "System32", "whoami.exe"), (lines) => {
          expect(lines.split(limit)).toHaveLength(2);
          return lines
            .replace(limit, "WaitOne(2000)")
            .replace("$asks={param($k,$path)", "$&\nStart-Sleep 100000");
        });
        expect(await says(code)).toMatch(/^unknown, /u);
      },
      SLOW,
    );
  },
);

describe.runIf(onWindows && isThrownAway)("a made-up issuer's certificates on real Windows", () => {
  let folder = "";
  let trusted = false;
  /** Hands out the list, but never answers for `hangs`. */
  const web = createWebServer(({ url }, answer) => {
    if (url?.startsWith("/hangs")) return;
    answer.setHeader("content-type", "application/pkix-crl");
    answer.end(readFileSync(join(folder, "list.crl")));
  });

  beforeAll(async () => {
    folder = realpathSync.native(tempDir("issuer-"));
    const address = `http://127.0.0.1:${await listens(web)}`;
    // A port that was free a moment ago: nobody listens there.
    const gone = createServer();
    const closed = await listens(gone);
    await new Promise((resolve) => gone.close(resolve));
    const kinds = {
      ...{ good: `${address}/good.crl`, withdrawn: `${address}/withdrawn.crl` },
      ...{ hangs: `${address}/hangs.crl`, closed: `http://127.0.0.1:${closed}/list.crl` },
      ...{ "no-name": "http://clawtrate-test.invalid/list.crl", "no-address": "" },
    };
    const list = Object.entries(kinds).map(([kind, where]) => `${kind}=${where}`);
    const env = { MADE_IN: folder, KINDS: list.join("|") };
    // Too long for a command line's comfort, and a file's own run would need a policy.
    writeFileSync(join(folder, "make.txt"), MAKE);
    await says(
      ". ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $env:MADE_IN 'make.txt'))))",
      env,
    );
    trusted = true;
    await says(trust("Add"), env);
  }, SLOW);

  afterAll(async () => {
    web.closeAllConnections();
    web.close();
    if (trusted) await says(trust("Remove"), { MADE_IN: folder });
  }, SLOW);

  // Those without an answer first: one that Windows kept from another case can't help them. It calls
  // each of them valid itself.
  it.each([
    ["has no address for it", "no-address", "unknown, Valid"],
    ["has an address where nobody listens", "closed", "unknown, Valid"],
    ["has an address with a name that isn't there", "no-name", "unknown, Valid"],
    ["has an address that never answers", "hangs", "unknown, Valid"],
    ["isn't on its issuer's list", "good", "good, Valid"],
    ["is on its issuer's list", "withdrawn", "withdrawn, "],
  ])(
    "#2109: of a certificate that %s (%s), Windows says: %s",
    async (_, kind, said) => {
      expect((await says(asks(join(folder, `${kind}.ps1`)))).startsWith(said)).toBe(true);
    },
    SLOW,
  );
});
