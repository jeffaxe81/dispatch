import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { sanitizeBrowserDiagnosticUrl } from "../server/neoBrowserDiagnostics.ts";
import { findChrome, fetchVisualLoopback, validateDevToolsWebSocket, visualChildEnv, waitForVisualReady } from "./visual-homologation-safety.mjs";

test("redacts embedded URL credentials while preserving an ordinary diagnostic path", () => {
  assert.equal(sanitizeBrowserDiagnosticUrl("https://fixture-user:fixture-pass@example.test/neo/auth?value=fixture#state"), "https://example.test/neo/auth");
});
test("does not return an arbitrary URL protocol in evidence", () => {
  assert.equal(sanitizeBrowserDiagnosticUrl("private-fixture:opaque-value"), "<redacted-url>");
});
test("accepts an executable path with spaces without parsing it as shell syntax", async () => {
  const temp = await mkdtemp(join(tmpdir(), "visual safety "));
  const executable = join(temp, "chrome fixture");
  const prior = process.env.CHROME_BIN;
  try {
    await writeFile(executable, "#!/bin/sh\nexit 0\n");
    await chmod(executable, 0o700);
    process.env.CHROME_BIN = executable;
    assert.equal(findChrome(), executable);
  } finally {
    if (prior === undefined) delete process.env.CHROME_BIN;
    else process.env.CHROME_BIN = prior;
    await rm(temp, {recursive:true, force:true});
  }
});
test("local readiness requests refuse redirects without reaching the destination", async () => {
  let destinationHits = 0;
  const server = createServer((req, res) => {
    if (req.url === "/redirect") { res.writeHead(302, {location:"/destination"}); res.end(); }
    else { destinationHits++; res.end("ok"); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = "http://127.0.0.1:" + server.address().port;
    await assert.rejects(fetchVisualLoopback(url + "/redirect"));
    assert.equal(destinationHits, 0);
    const response = await fetchVisualLoopback(url + "/destination");
    assert.equal(response.status, 200);
    await response.body.cancel();
    assert.equal(destinationHits, 1);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test("rejects non-loopback and credential-bearing local requests before connecting", async () => {
  for (const value of ["https://127.0.0.1:4100/", "http://example.test:4100/", "http://fixture:fixture@127.0.0.1:4100/", "http://127.0.0.1:4100/#fragment"]) {
    await assert.rejects(fetchVisualLoopback(value), /Endpoint visual local inválido/);
  }
});
test("locks CDP WebSocket to the exact local port and document endpoint", () => {
  assert.equal(validateDevToolsWebSocket("ws://127.0.0.1:4100/devtools/page/fixture", 4100), "ws://127.0.0.1:4100/devtools/page/fixture");
  for (const value of ["ws://example.test:4100/devtools/page/fixture", "ws://127.0.0.1:4101/devtools/page/fixture", "ws://127.0.0.1:4100/devtools/browser/fixture", "ws://127.0.0.1:4100/devtools/page/fixture?x=1", "ws://fixture:fixture@127.0.0.1:4100/devtools/page/fixture"]) {
    assert.throws(() => validateDevToolsWebSocket(value, 4100), /Endpoint.*inválido/);
  }
});
test("does not propagate NEO login secrets to child processes", () => {
  const env = { PATH: "/bin", NEO_AUTH_USERNAME: "fixture-user", NEO_AUTH_PASSWORD: "fixture-pass", NODE_ENV: "test" };
  assert.deepEqual(visualChildEnv(env), { PATH: "/bin", NODE_ENV: "test" });
  assert.equal(env.NEO_AUTH_USERNAME, "fixture-user");
  assert.equal(env.NEO_AUTH_PASSWORD, "fixture-pass");
});
test("local readiness times out on a server that never responds", async () => {
  const server = createServer(() => {});
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = "http://127.0.0.1:" + server.address().port + "/";
    await assert.rejects(waitForVisualReady(url, "Fixture", 100), /Fixture não iniciou/);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
