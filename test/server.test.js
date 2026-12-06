import test from "node:test";
import assert from "node:assert/strict";
import { dashboardServer } from "../src/server.js";
import { catalog as scenarios } from "../src/runner.js";

test("dashboard serves assets and runs only same-origin simulation requests", async () => {
  const server = dashboardServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const path of ["/", "/index.html", "/app.js", "/style.css"]) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200);
      assert.match(
        response.headers.get("content-security-policy"),
        /frame-ancestors 'none'/,
      );
      assert.ok((await response.text()).length > 100);
    }
    const catalog = await (await fetch(base + "/api/catalog")).json();
    assert.equal(catalog.environment, "SIMULATION");
    assert.equal(catalog.catalog.length, scenarios.length);
    const request = (body, origin = base) =>
      fetch(base + "/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify(body),
      });
    const foreign = await request({ id: "rotation" }, "https://evil.test");
    assert.equal(foreign.status, 403);
    await foreign.text();
    const live = await request({
      id: "rotation",
      target: "https://auth.cirenjhong.com",
    });
    assert.equal(live.status, 400);
    await live.text();
    const unknown = await request({ id: "unknown" });
    assert.equal(unknown.status, 400);
    await unknown.text();
    const fault = await request({ id: "token-origin", fault: "token-origin" });
    assert.equal(fault.status, 400);
    await fault.text();
    const run = await request({ id: "rotation" });
    assert.equal(run.status, 200);
    const result = await run.json();
    assert.equal(result.status, "PASS");
    assert.equal(result.environment, "SIMULATION");
    assert.equal(result.evidence.length, 3);
    const missing = await fetch(base + "/does-not-exist");
    assert.equal(missing.status, 404);
    await missing.text();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("public demo mode accepts listed hosts but only runs the built-in simulation", async () => {
  const server = dashboardServer({ publicHosts: ["lab.example.test"] });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const { request: httpRequest } = await import("node:http");
  // fetch 不允許自訂 Host，改用 node:http 模擬反向代理轉進來的請求
  const send = (method, path, { host = "lab.example.test", origin, body } = {}) =>
    new Promise((resolve, reject) => {
      const headers = { Host: host };
      if (origin) headers.Origin = origin;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const req = httpRequest(
        { port, method, path, headers, host: "127.0.0.1" },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => resolve({ status: res.statusCode, data }));
        },
      );
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  try {
    assert.equal((await send("GET", "/")).status, 200);
    const health = JSON.parse((await send("GET", "/api/health")).data);
    assert.equal(health.publicDemo, true);
    assert.equal((await send("GET", "/", { host: "evil.test" })).status, 403);
    const origin = "https://lab.example.test";
    const create = await send("POST", "/api/environments", {
      origin,
      body: { name: "x", type: "http", baseUrl: "https://example.com" },
    });
    assert.equal(create.status, 403);
    assert.match(create.data, /public_demo_read_only/);
    const integration = await send("POST", "/api/run", {
      origin,
      body: { id: "anything", testingMode: "integration" },
    });
    assert.equal(integration.status, 403);
    const foreign = await send("POST", "/api/run", {
      origin: "https://evil.test",
      body: { id: "rotation" },
    });
    assert.equal(foreign.status, 403);
    const run = await send("POST", "/api/run", { origin, body: { id: "rotation" } });
    assert.equal(run.status, 200);
    assert.equal(JSON.parse(run.data).status, "PASS");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
