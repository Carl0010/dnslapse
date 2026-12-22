import { chmod } from "node:fs/promises";
import { build } from "esbuild";

const shared = { bundle: true, platform: "node", target: "node22", format: "esm", legalComments: "inline", logLevel: "info" };
await build({ ...shared, entryPoints: ["src/cli.ts"], outfile: "dist/cli.js", banner: { js: "#!/usr/bin/env node" } });
await build({ ...shared, entryPoints: ["src/action.ts"], outfile: "dist/action.js" });
await chmod("dist/cli.js", 0o755);
