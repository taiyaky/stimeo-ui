import { readdirSync, readFileSync } from "node:fs";

/** Where the components are: the core, and the two subpaths a page opts in to. */
const DIRECTORIES = ["src/controllers", "src/cable", "src/positioning"];

/**
 * The names of the components in `directories` whose source matches one of `patterns` outside
 * its comments, sorted. A table that has to cover every component of a kind compares itself
 * with this list, so a new component, or a row that is gone, fails the comparison.
 */
export function controllersMatching(
  patterns: readonly RegExp[],
  directories: readonly string[] = DIRECTORIES,
): string[] {
  return directories
    .flatMap((directory) =>
      readdirSync(directory)
        .filter((file) => file.endsWith("_controller.ts"))
        .filter((file) => {
          const source = readFileSync(`${directory}/${file}`, "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .replace(/^\s*\/\/.*$/gm, "");
          return patterns.some((pattern) => pattern.test(source));
        }),
    )
    .map((file) => file.replace("_controller.ts", "").replaceAll("_", "-"))
    .sort();
}
