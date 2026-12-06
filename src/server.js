import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createDashboardServer } from "./application.js";

export function publicHostsFromEnv(value = process.env.PUBLIC_DEMO_HOSTS) {
  return (value || "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
}

export function dashboardServer(options = {}) {
  return createDashboardServer({
    publicHosts: publicHostsFromEnv(),
    environmentsFile:
      process.env.DASHBOARD_ENVIRONMENTS_FILE ||
      fileURLToPath(new URL("../.local/environments.json", import.meta.url)),
    readAsset: (file) =>
      readFile(new URL(`../public/${file}`, import.meta.url)),
    ...options,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid PORT");
  // 預設只綁 loopback；容器內由 Docker 設 HOST=0.0.0.0，再由 compose 只對主機 127.0.0.1 開放。
  const hostname = process.env.HOST || "127.0.0.1";
  dashboardServer().listen(port, hostname, () => {
    console.log(
      `OAuth Lab 已啟動：http://localhost:${port}\n請透過此服務開啟儀表板，不要直接開啟 public/index.html。`,
    );
    const hosts = publicHostsFromEnv();
    if (hosts.length)
      console.log(`公開展示模式：允許 ${hosts.join(", ")}，只能使用內建模擬環境。`);
  });
}
