import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { issueImageTicket, verifyImageTicket } from "../src/server/image-proxy";

const php = process.env.PHP_BIN || "php";
const available = spawnSync(php, ["-v"]).status === 0;
const source = resolve(__dirname, "../../../php/dewee-webchat.php");

describe.skipIf(!available)("PHP image proxy", () => {
  const servers: ChildProcess[] = [];
  let base: string;
  async function start(extra: Record<string, unknown> = {}, phpArgs: string[] = []): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), "webchat-images-"));
    const options = { gatewayUrl: "https://gateway.example", token: "fixture", secret: "fixture-secret-at-least-32-bytes-long", agents: ["support"], rateLimit: false, imageSources: ["https://localhost/images/", "https://127.0.0.1/images/", "https://cdn.example/images/"], ...extra };
    writeFileSync(join(dir, "options.json"), JSON.stringify(options));
    writeFileSync(join(dir, "router.php"), `<?php\nrequire ${JSON.stringify(source)};\nDeweeWebchat::handle(json_decode(file_get_contents(__DIR__.'/options.json'), true));`);
    const port = await new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
    const url = `http://127.0.0.1:${port}/api/dewee`;
    servers.push(spawn(php, [...phpArgs, "-S", `127.0.0.1:${port}`, join(dir, "router.php")], { stdio: "ignore" }));
    for (let i = 0; i < 100; i++) { try { await fetch(`${url}/config`); return url; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    throw new Error("PHP server did not start");
  }
  /** Calls a private static method and prints each result as one character. */
  function invoke(method: string, calls: string, phpArgs: string[] = []) {
    const expression = `require ${JSON.stringify(source)}; $f=new ReflectionMethod(DeweeWebchat::class,'${method}'); ${calls}`;
    return spawnSync(php, [...phpArgs, "-r", expression], { encoding: "utf8" });
  }
  beforeAll(async () => { base = await start(); }, 30000);
  afterAll(() => servers.forEach((server) => server.kill("SIGTERM")));

  it("refuses private and unapproved origins before any network request", async () => {
    const session = await (await fetch(`${base}/session`, { method: "POST", body: "{}" })).json();
    for (const src of ["https://localhost/images/a", "https://127.0.0.1/images/a", "https://evil.example/a", "https://user@cdn.example/images/a", "file:///etc/passwd", "https://cdn.example/images/a#fragment"]) {
      const response = await fetch(`${base}/image-ticket`, { method: "POST", headers: { authorization: `Bearer ${session.token}` }, body: JSON.stringify({ url: src }) });
      expect(response.status, src).toBe(403);
    }
    expect((await fetch(`${base}/image?ticket=invalid`)).status).toBe(401);
  });

  it("distinguishes public and reserved IPv4 and IPv6 addresses", () => {
    const expression = `require ${JSON.stringify(source)}; $f=new ReflectionMethod(DeweeWebchat::class,'publicImageAddress'); foreach (['8.8.8.8','127.0.0.1','100.64.1.2','192.0.2.1','2606:4700:4700::1111','::1','::ffff:127.0.0.1','fc00::1','2001:db8::1'] as $ip) echo $f->invoke(null,$ip) ? '1' : '0';`;
    const result = spawnSync(php, ["-r", expression], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("100010000");
  });

  it("seals tickets interoperably with the TypeScript backend without exposing source URLs", async () => {
    const secret = "fixture-secret-at-least-32-bytes-long";
    const namespace = "https://gateway.example\n";
    const sourceUrl = "https://cdn.example/images/qr.png?secret=checkout";
    const session = await (await fetch(`${base}/session`, { method: "POST", body: "{}" })).json();
    const response = await fetch(`${base}/image-ticket`, { method: "POST", headers: { authorization: `Bearer ${session.token}` }, body: JSON.stringify({ url: sourceUrl }) });
    expect(response.status).toBe(200);
    const { ticket } = await response.json();
    expect(ticket).not.toContain("cdn.example");
    expect(await verifyImageTicket(secret, namespace, ticket)).toEqual({ visitor: session.visitorId, source: sourceUrl });
    expect(await verifyImageTicket(secret, `${namespace}wrong`, ticket)).toBeNull();
    const nodeTicket = await issueImageTicket(secret, namespace, session.visitorId, sourceUrl);
    const redeemed = await fetch(`${base}/image?ticket=${encodeURIComponent(nodeTicket)}`);
    expect(redeemed.status).not.toBe(401);
    expect(await redeemed.text()).not.toContain(sourceUrl);
  });

  it("rejects pixel bombs and animated PNG data", () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6P1cAAAAASUVORK5CYII=";
    const animation = resolve(__dirname, "fixtures/images/animated.png");
    const expression = `require ${JSON.stringify(source)}; $f=new ReflectionMethod(DeweeWebchat::class,'safeRasterDimensions'); $b=base64_decode('${png}'); echo $f->invoke(null,$b,'image/png')?'1':'0'; $bomb=substr_replace($b,pack('N',100000),16,4); echo $f->invoke(null,$bomb,'image/png')?'1':'0'; echo $f->invoke(null,file_get_contents(${JSON.stringify(animation)}),'image/png')?'1':'0';`;
    const result = spawnSync(php, ["-r", expression], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("100");
  });

  it("accepts static container payloads containing marker bytes and rejects animated files", () => {
    const fixtures = ["static-noisy.gif", "animated.gif", "static-marker.png", "animated.png", "static.jpg", "static.webp", "animated.webp", "static-alpha.webp"].map((name) => resolve(__dirname, "fixtures/images", name));
    const expression = `require ${JSON.stringify(source)}; $f=new ReflectionMethod(DeweeWebchat::class,'safeRasterDimensions'); foreach (${JSON.stringify(fixtures)} as $i=>$p) echo $f->invoke(null,file_get_contents($p),$i<2?'image/gif':($i<4?'image/png':($i===4?'image/jpeg':'image/webp')))?'1':'0';`;
    // PHP syntax for an array differs from JSON only in its literal delimiters, which are shared here.
    const result = spawnSync(php, ["-r", expression], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("10101101");
  });

  it("bounds concurrent fetches to eight slots and reuses a released slot", () => {
    const dir = mkdtempSync(join(tmpdir(), "webchat-slots-"));
    // The attested mode reopens a slot that is a regular file; the verified mode also checks its owner.
    for (const attested of process.platform === "win32" ? ["true"] : ["true", "false"]) {
      const result = invoke("acquireImageSlot", `$held=[]; for ($i=0;$i<9;$i++) { $s=$f->invoke(null,${JSON.stringify(dir)},${attested}); echo is_resource($s)?'1':'0'; $held[]=$s; } fclose($held[3]); $again=$f->invoke(null,${JSON.stringify(dir)},${attested}); echo is_resource($again)?'1':'0'; echo $f->invoke(null,${JSON.stringify(dir)},${attested})===null?'0':'1';`);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("11111111010");
    }
    expect(existsSync(join(dir, "image-slot-7"))).toBe(true);
    expect(existsSync(join(dir, "image-slot-8"))).toBe(false);
  });

  it("never follows a link planted as a slot", () => {
    const dir = mkdtempSync(join(tmpdir(), "webchat-slots-"));
    const target = join(dir, "target");
    writeFileSync(target, "kept");
    const result = invoke("acquireImageSlot", `for ($i=0;$i<8;$i++) if (!@symlink(${JSON.stringify(target)},${JSON.stringify(dir)}.DIRECTORY_SEPARATOR.'image-slot-'.$i)) { echo 'skip'; exit; } echo $f->invoke(null,${JSON.stringify(dir)},true)===null?'0':'1';`);
    expect(result.status, result.stderr).toBe(0);
    // Creating links needs a privilege that Windows accounts often lack.
    expect(["0", "skip"]).toContain(result.stdout);
  });

  it("uses an attested lock directory only when it exists outside the temp directory", () => {
    const root = mkdtempSync(join(tmpdir(), "webchat-lockdir-"));
    const [temp, locks, file] = [join(root, "tmp"), join(root, "locks"), join(root, "file")];
    mkdirSync(join(temp, "inside"), { recursive: true });
    mkdirSync(locks);
    writeFileSync(file, "");
    // On Windows a path without its drive, or a share, is not a local absolute path.
    const unrooted = process.platform === "win32" ? [locks.slice(2), `\\\\localhost\\${locks[0]}$${locks.slice(2)}`] : ["./locks", "locks/"];
    const candidates = [locks, null, "", "locks", join(root, "missing"), file, temp, join(temp, "inside"), `${locks}\n`, ...unrooted];
    const result = invoke("imageSlotDir", `foreach (json_decode(${JSON.stringify(JSON.stringify(candidates))}) as $d) echo $f->invoke(null,$d,true)===null?'0':'1'; echo $f->invoke(null,${JSON.stringify(locks)},true)===realpath(${JSON.stringify(locks)})?'1':'0';`, ["-d", `sys_temp_dir=${temp}`]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("100000000001");
    expect(result.stderr.match(/imageLockDir must be/g)).toHaveLength(10);
  });

  it("reads the lock directory from the environment", () => {
    const result = spawnSync(php, ["-r", `require ${JSON.stringify(source)}; $o=DeweeWebchat::optionsFromEnv(['DEWEE_IMAGE_LOCK_DIR'=>'D:/locks']); echo $o['imageLockDir'], '|', var_export(DeweeWebchat::optionsFromEnv([])['imageLockDir'], true);`], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("D:/locks|NULL");
  });

  it.skipIf(process.platform === "win32")("keeps the verified private temp directory where ownership can be checked", () => {
    const root = mkdtempSync(join(tmpdir(), "webchat-lockdir-"));
    mkdirSync(join(root, "locks"));
    const result = invoke("imageSlotDir", `echo $f->invoke(null,${JSON.stringify(join(root, "locks"))});`, ["-d", `sys_temp_dir=${root}`]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/[\\/]dewee-webchat-\d+$/);
  });

  it.skipIf(process.platform !== "win32")("serves images on Windows only with an attested lock directory", async () => {
    const redeem = async (url: string) => {
      const session = await (await fetch(`${url}/session`, { method: "POST", body: "{}" })).json();
      const ticket = await issueImageTicket("fixture-secret-at-least-32-bytes-long", "https://gateway.example\n", session.visitorId, "https://cdn.example/images/qr.png");
      return fetch(`${url}/image?ticket=${encodeURIComponent(ticket)}`);
    };
    const refused = await redeem(base);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ error: { code: "image_unavailable" } });

    const root = mkdtempSync(join(tmpdir(), "webchat-lockdir-"));
    const [temp, locks] = [join(root, "tmp"), join(root, "locks")];
    mkdirSync(temp);
    mkdirSync(locks);
    const inTemp = await redeem(await start({ imageLockDir: join(temp) }, ["-d", `sys_temp_dir=${temp}`]));
    expect(inTemp.status).toBe(503);
    // The reserved name does not resolve, so the fetch itself fails after a slot was taken.
    const served = await redeem(await start({ imageLockDir: locks }, ["-d", `sys_temp_dir=${temp}`]));
    expect(served.status).toBe(502);
    expect(existsSync(join(locks, "image-slot-0"))).toBe(true);
  }, 60000);
});
