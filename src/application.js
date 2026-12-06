import { integrationCatalog, integrationReady } from "./integration-config.js";
import { runIntegration } from "./integration-runner.js";
import {
  createAttackRunner,
  getAttackCatalog,
  validateAttackInput,
} from "./attack-runner.js";
import { createServer } from "node:http";
import { catalog, runScenario } from "./runner.js";
import { createEnvironmentStore, EnvironmentError } from "./environments.js";
import { createHttpRunner, getHttpCatalog } from "./http-runner.js";

export function createDashboardServer({
  environmentsFile,
  readAsset,
  httpInterval = 500,
  publicHosts = [],
} = {}) {
  if (typeof environmentsFile !== "string" || typeof readAsset !== "function")
    throw new Error("Missing dashboard runtime configuration");
  // 公開展示模式：只允許列出的對外網域，且只能跑內建模擬環境（不能新增 HTTP 目標，避免被當成對外打流量的跳板）。
  const publicDemo = publicHosts.length > 0;
  const publicHostSet = new Set(publicHosts.map((h) => h.toLowerCase()));
  let active = false;
  const environments = createEnvironmentStore(environmentsFile);
  const runHttp = createHttpRunner({ minimumInterval: httpInterval });
  const runAttack = createAttackRunner({ minimumInterval: httpInterval });
  const defenseRunners = {
    http: runHttp,
    simulation: async (id, profile, options) => ({
      ...(await runScenario(id, options)),
      environmentId: profile.id,
      environmentName: profile.name,
      environmentRevision: profile.revision,
      configuration: profile,
    }),
  };
  const modes = Object.freeze({
    integration: {
      catalogFor: (profile) =>
        profile.type === "simulation" ? integrationCatalog : [],
      run: (input, profile, options) =>
        runIntegration(input.id, profile, options),
    },
    defense: {
      catalogFor: (profile) =>
        profile.type === "simulation" ? catalog : getHttpCatalog(profile),
      run: (input, profile, options) =>
        defenseRunners[profile.type](input.id, profile, options),
    },
    attack: {
      catalogFor: getAttackCatalog,
      run: (input, profile, options) =>
        runAttack(input.id, profile, input.attack, options),
    },
  });
  function testingMode(value = "defense") {
    if (typeof value !== "string" || !Object.hasOwn(modes, value))
      throw new EnvironmentError("invalid_testing_mode");
    return value;
  }
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const json = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    try {
      // Bind loopback and reject DNS rebinding; mutations also require same-origin JSON.
      const host = req.headers.host;
      const loopback = !!host && /^(127\.0\.0\.1|localhost):\d+$/.test(host);
      const publicHost =
        publicDemo && !!host && publicHostSet.has(host.toLowerCase());
      // 健康檢查不含任何資料，允許平台（Render、Fly、Cloudflare）以內部 Host 探測
      if (
        publicDemo &&
        req.method === "GET" &&
        req.url === "/api/health"
      )
        return json(200, { ok: true, busy: active, publicDemo });
      if (!loopback && !publicHost)
        return json(403, { error: "invalid_host" });
      const url = new URL(req.url, `http://${host}`);
      const path = url.pathname;
      if (req.method === "GET" && path === "/api/environments")
        return json(200, { environments: await environments.list() });
      if (req.method === "GET" && path === "/api/catalog") {
        const profile = await environments.get(
          url.searchParams.get("environmentId") || "local",
        );
        const mode = testingMode(
          url.searchParams.get("testingMode") || "defense",
        );
        return json(200, {
          environment:
            profile.type === "simulation" ? "SIMULATION" : "CUSTOM_HTTP",
          profile,
          testingMode: mode,
          catalog: modes[mode].catalogFor(profile),
          ...(mode === "integration"
            ? { integration: await integrationReady() }
            : {}),
        });
      }
      if (req.method === "GET" && path === "/api/health")
        return json(200, {
          ok: true,
          environment: "SIMULATION",
          busy: active,
          publicDemo,
        });
      const profileMatch = /^\/api\/environments(?:\/([a-z0-9-]+))?$/.exec(
        path,
      );
      if (
        (profileMatch && ["POST", "PUT", "DELETE"].includes(req.method)) ||
        (req.method === "POST" && path === "/api/run")
      ) {
        const origins = publicHost
          ? [`https://${host}`, `http://${host}`]
          : [`http://${host}`];
        if (
          !origins.includes(req.headers.origin) ||
          req.headers["content-type"] !== "application/json"
        )
          return json(403, { error: "same_origin_json_required" });
        if (publicDemo && profileMatch)
          return json(403, { error: "public_demo_read_only" });
        if (active) return json(429, { error: "runner_busy" });
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
          if (Buffer.byteLength(raw) > 8192)
            return json(413, { error: "body_too_large" });
        }
        let input;
        try {
          input = JSON.parse(raw);
        } catch {
          return json(400, { error: "invalid_json" });
        }
        if (!input || typeof input !== "object" || Array.isArray(input))
          return json(400, { error: "invalid_input" });
        if (active) return json(429, { error: "runner_busy" });
        active = true;
        try {
          if (profileMatch) {
            const environmentId = profileMatch[1];
            if (req.method === "POST" && !environmentId)
              return json(201, await environments.create(input));
            if (req.method === "PUT" && environmentId) {
              const { revision, ...profile } = input;
              return json(
                200,
                await environments.update(environmentId, revision, profile),
              );
            }
            if (
              req.method === "DELETE" &&
              environmentId &&
              Object.keys(input).length === 1
            )
              return json(
                200,
                await environments.remove(environmentId, input.revision),
              );
            return json(400, { error: "invalid_environment_operation" });
          }
          const profile = await environments.get(
            input.environmentId || "local",
          );
          const mode = testingMode(input.testingMode);
          if (
            publicDemo &&
            (profile.type !== "simulation" || mode === "integration")
          )
            return json(403, { error: "public_demo_simulation_only" });
          const selectedCatalog = modes[mode].catalogFor(profile);
          const allowedFields = [
            "id",
            "environmentId",
            "environmentRevision",
            "testingMode",
            ...(mode === "attack" ? ["attack"] : []),
          ];
          if (mode === "attack") {
            try {
              validateAttackInput(input.attack, input.id);
            } catch {
              return json(400, { error: "invalid_attack_input" });
            }
          }
          if (
            !selectedCatalog.some((s) => s.id === input.id) ||
            Object.keys(input).some((k) => !allowedFields.includes(k))
          )
            return json(400, { error: "invalid_scenario" });
          if (
            (profile.id !== "local" ||
              input.environmentRevision !== undefined) &&
            input.environmentRevision !== profile.revision
          )
            return json(409, { error: "environment_changed" });
          const controller = new AbortController();
          res.on("close", () => {
            if (!res.writableEnded) controller.abort();
          });
          return json(
            200,
            await modes[mode].run(input, profile, {
              signal: controller.signal,
            }),
          );
        } finally {
          active = false;
        }
      }
      const assets = {
        "/": ["index.html", "text/html; charset=utf-8"],
        "/index.html": ["index.html", "text/html; charset=utf-8"],
        "/app.js": ["app.js", "text/javascript; charset=utf-8"],
        "/style.css": ["style.css", "text/css; charset=utf-8"],
      };
      if (req.method !== "GET" || !assets[path])
        return json(404, { error: "not_found" });
      const [file, type] = assets[path];
      const content = await readAsset(file);
      res.writeHead(200, { "Content-Type": type });
      res.end(content);
    } catch (error) {
      if (!res.headersSent)
        json(error instanceof EnvironmentError ? error.status : 500, {
          error:
            error instanceof EnvironmentError
              ? error.message
              : "internal_error",
        });
      else res.end();
    }
  });
}
