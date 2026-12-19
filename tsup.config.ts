import { defineConfig } from "tsup";
import { stripCommentsPlugin } from "./scripts/comment_strip";
import { coreControllerEntries } from "./scripts/controller_entries";

/**
 * Every core controller is a public `stimeo-ui/controllers/*` subpath.
 *
 * Deriving the entries from source prevents a new barrel-registered controller
 * from silently shipping without its individual JavaScript and declaration
 * files. The postbuild step verifies the resulting artifacts as a second guard.
 */
const coreEntries = coreControllerEntries(import.meta.dirname);

/** JavaScript and declaration builds share entry points and external peers. */
export const modules = {
  entry: [
    "src/index.ts",
    ...coreEntries,
    "src/positioning/index.ts",
    "src/cable/index.ts",
    "src/inspector/cli.ts",
    "src/inspector/cli_bin.ts",
  ],
  external: ["@hotwired/stimulus", "@floating-ui/dom", "@rails/actioncable"],
};

export default defineConfig(() => {
  return {
    ...modules,
    format: ["esm"],
    target: "es2022",
    dts: false,
    clean: true,
    sourcemap: true,
    splitting: false,
    treeshake: true,
    // The emitted JavaScript carries no comments except those a tool reads (bundler
    // annotations, legal comments, the source-map directive); the `.d.ts` files keep the
    // TSDoc. Unminified, so the output still reads as code.
    plugins: [stripCommentsPlugin()],
    outDir: "dist",
  };
});
