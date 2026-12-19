/**
 * Builds declarations, finalizes the Inspector CLI and examples, and prepares Rails installation data
 * when enabled. Run `bun scripts/postbuild.ts` for `dist/`, or pass `--dist <dir>`
 * when tsup built into another directory under the repository root.
 */

import { join } from "node:path";
import process from "node:process";
import { build } from "rolldown";
import { dts } from "rolldown-plugin-dts";
import { modules } from "../tsup.config";
import { buildEntryName, resolveDistDirectory } from "./controller_entries";
import { runPostbuild } from "./postbuild_steps";

const root = join(import.meta.dirname, "..");
const dist = resolveDistDirectory(root, process.argv.slice(2));

// Preserve the entry paths used by package exports and write only declarations
// alongside the JavaScript in this generation, before checking its artifacts.
await build({
  cwd: root,
  input: Object.fromEntries(modules.entry.map((file) => [buildEntryName(file), file])),
  external: modules.external,
  plugins: [
    dts({
      cwd: root,
      tsconfig: join(root, "tsconfig.declarations.json"),
      generator: "tsgo",
      tsgo: { moduleUrl: import.meta.resolve("typescript") },
      typecheck: true,
      dtsOnly: true,
      resolver: "oxc",
    }),
  ],
  output: { dir: dist, format: "esm", cleanDir: false },
});

/** Controller and example counts in the completed build. */
export const summary = runPostbuild(root, dist);
