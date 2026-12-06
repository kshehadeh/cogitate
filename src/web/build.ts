import { join } from "node:path";

export async function buildDashboard(outdir?: string) {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "dashboard.tsx")],
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    outdir,
  });
  if (!build.success) throw new Error(`Could not build dashboard: ${build.logs.join("\n")}`);
  return build.outputs;
}
