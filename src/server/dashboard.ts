import { basename } from "node:path";
import { buildDashboard } from "../web/build";
import html from "../web/index.html" with { type: "text" };

const assetTypes = new Map([
  ["/assets/dashboard.js", "text/javascript; charset=utf-8"],
  ["/assets/dashboard.css", "text/css; charset=utf-8"],
]);

let assets: Promise<Map<string, Blob>> | undefined;

async function loadAssets() {
  const embedded = (Bun.embeddedFiles as Array<Blob & { name?: string }>).flatMap((file) =>
    file.name?.startsWith("web/") ? [[basename(file.name), file] as const] : []);
  const files = embedded.length
    ? embedded
    : (await buildDashboard()).map((file) => [basename(file.path), file] as const);
  return new Map(files);
}

export async function dashboardResponse(path: string): Promise<Response | null> {
  if (path === "/") {
    return new Response(html, { headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'",
    } });
  }
  const contentType = assetTypes.get(path);
  if (!contentType) return null;
  assets ??= loadAssets().catch((error) => {
    assets = undefined;
    throw error;
  });
  const file = (await assets).get(basename(path));
  if (!file) throw new Error(`Dashboard asset missing: ${path}`);
  return new Response(file, { headers: { "content-type": contentType, "cache-control": "no-store" } });
}
