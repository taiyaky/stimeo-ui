/**
 * Finalizes the Inspector CLI and examples, and prepares Rails installation data
 * when enabled. Run `bun scripts/postbuild.ts` for `dist/`, or pass `--dist <dir>`
 * when tsup built into another directory under the repository root.
 */

import { join } from "node:path";
import process from "node:process";
import { resolveDistDirectory } from "./controller_entries";
import { runPostbuild } from "./postbuild_steps";

const root = join(import.meta.dirname, "..");
const dist = resolveDistDirectory(root, process.argv.slice(2));

/** Controller and example counts in the completed build. */
export const summary = runPostbuild(root, dist);
