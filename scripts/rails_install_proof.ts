import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Hashes the browser JavaScript payload of a completed public build. */
export function browserDigests(dist: string): Record<string, string> {
  const files: Record<string, string> = {};
  const visit = (directory: string, prefix: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (prefix === "" && entry.name === "inspector") continue;
      const path = join(directory, entry.name);
      const relative = prefix + entry.name;
      if (entry.isDirectory()) visit(path, `${relative}/`);
      else if (entry.isFile() && entry.name.endsWith(".js")) {
        files[relative] = digest(readFileSync(path));
      }
    }
  };
  visit(dist, "");
  if (!files["index.js"]) throw new Error("Missing browser entry point index.js");
  return Object.fromEntries(
    Object.entries(files).sort(([left], [right]) => left.localeCompare(right)),
  );
}

/** Writes the gem-only Inspector payload outside the npm package's dist tree. */
export function writeRailsInstallProof(root: string, dist: string): void {
  const bytes = readFileSync(join(dist, "inspector", "manifest.json"));
  const { packageVersion } = JSON.parse(bytes.toString("utf8")) as { packageVersion: string };
  const proof = {
    schemaVersion: 1,
    packageVersion,
    manifestSha256: digest(bytes),
    javascript: browserDigests(dist),
  };
  const out = join(root, "rails-inspector");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "manifest.json"), bytes);
  writeFileSync(join(out, "install-proof.json"), `${JSON.stringify(proof, null, 2)}\n`);
}
