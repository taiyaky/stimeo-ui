import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLES_SCHEMA_VERSION } from "../../src/inspector/examples";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual };
});

const realReadFileSync = fs.readFileSync;
const realStatSync = fs.statSync;

/** Answers reads of the example index bundled next to the CLI with `json`. */
function serveBundledIndex(json: string): void {
  vi.spyOn(fs, "readFileSync").mockImplementation(((...args: Parameters<typeof fs.readFileSync>) =>
    String(args[0]).endsWith(join("inspector", "examples.json"))
      ? json
      : realReadFileSync(...args)) as typeof fs.readFileSync);
}

/** Makes `stat` of exactly `path` fail with `error`. */
function failStat(path: string, error: NodeJS.ErrnoException): void {
  vi.spyOn(fs, "statSync").mockImplementation(((...args: Parameters<typeof fs.statSync>) => {
    if (args[0] === path) throw error;
    return realStatSync(...args);
  }) as typeof fs.statSync);
}

/**
 * Loads a fresh CLI against the filesystem exports patched for the current case.
 */
async function freshCli(): Promise<typeof import("../../src/inspector/cli")> {
  vi.resetModules();
  return await import("../../src/inspector/cli");
}

/**
 * CLI behaviour that depends on what the filesystem hands back: the example
 * index bundled next to the CLI (absent from a source checkout), and an access
 * error a test run as root cannot provoke for real, since root bypasses
 * permission bits.
 */
describe("CLI filesystem answers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads the bundled example index when its format version matches this build", async () => {
    const index = {
      schemaVersion: EXAMPLES_SCHEMA_VERSION,
      examples: {
        "stimeo--demo": {
          file: "app/views/components/demos/demo/_demo.html.erb",
          source: "<div></div>",
        },
      },
    };
    serveBundledIndex(JSON.stringify(index));
    const { loadExamplesIndex } = await freshCli();
    expect(loadExamplesIndex()).toEqual(index);
  });

  it("reports the manifest read by the default loader even for zero checkable inputs", async () => {
    const manifest = { packageVersion: "1.2.3", schemaVersion: 8, controllers: {} };
    vi.spyOn(fs, "readFileSync").mockImplementation(((
      ...args: Parameters<typeof fs.readFileSync>
    ) =>
      String(args[0]).endsWith(join("inspector", "manifest.json"))
        ? JSON.stringify(manifest)
        : realReadFileSync(...args)) as typeof fs.readFileSync);
    const { runCli } = await freshCli();
    const lines: string[] = [];
    expect(runCli(["check", "--json", "package.json"], (line) => lines.push(line))).toBe(0);
    expect(JSON.parse(lines.join("\n"))).toMatchObject({
      ok: true,
      checkedFiles: 0,
      files: [],
      inspection: {
        manifest: { packageVersion: "1.2.3", schemaVersion: 8, source: "package-bundled" },
        scope: { kind: "files", sources: [], announcerCheck: "run-scoped-hint" },
      },
    });
  });

  it("refuses a bundled example index written for another format version", async () => {
    const foreign = EXAMPLES_SCHEMA_VERSION + 1;
    serveBundledIndex(JSON.stringify({ schemaVersion: foreign, examples: {} }));
    const { loadExamplesIndex } = await freshCli();
    expect(() => loadExamplesIndex()).toThrow(
      `examples.json schema version ${foreign} does not match this build ` +
        `(expected ${EXAMPLES_SCHEMA_VERSION}); reinstall or rebuild the package.`,
    );
  });

  it("reports a path it may not read as permission denied (exit 2)", async () => {
    failStat(
      "locked",
      Object.assign(new Error("EACCES: permission denied, stat 'locked'"), { code: "EACCES" }),
    );
    const { runCli } = await freshCli();
    const lines: string[] = [];
    const code = runCli(["check", "locked"], (line) => lines.push(line));
    expect(code).toBe(2);
    expect(lines.join("\n").split("\n")[0]).toBe('Cannot read path "locked": permission denied.');
  });
});
