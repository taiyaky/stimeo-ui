import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { StylePropertyLease } from "../../src/utils/style_property_lease";
import { leaseHost } from "../helpers/lease_host";
import { tick } from "../helpers/timing";

/** Uses the native weak reference rather than the observer setup's strong holder. */
const NativeWeakRef = runInNewContext("WeakRef", Object.create(null)) as typeof WeakRef;

/** Forces a full collection under the supported test runtimes. */
function forceFullGc(): void {
  const runtime = globalThis as unknown as {
    Bun?: { gc?: (fullCollection?: boolean) => void };
    gc?: () => void;
  };
  if (typeof runtime.Bun?.gc === "function") runtime.Bun.gc(true);
  else if (typeof runtime.gc === "function") runtime.gc();
  else throw new Error("This test requires explicit garbage-collection support.");
}

/** Allows callback jobs and native weak-reference retention to expire before collection. */
async function collected(target: WeakRef<object>): Promise<boolean> {
  for (let attempt = 0; attempt < 40; attempt++) {
    await tick();
    forceFullGc();
    await tick();
    if (target.deref() === undefined) return true;
  }
  return false;
}

/** The attributes and declarations a lease reads and writes, without happy-dom's element roots. */
function makeTarget(): HTMLElement {
  const attributes = new Map<string, string>();
  const declarations = new Map<string, string>();
  return {
    hasAttribute: (name: string) => attributes.has(name),
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    style: {
      getPropertyValue: (name: string) => declarations.get(name) ?? "",
      getPropertyPriority: () => "",
      setProperty: (name: string, value: string) => declarations.set(name, value),
      removeProperty: (name: string) => declarations.delete(name),
    },
  } as unknown as HTMLElement;
}

/** Writes a declaration on a new element nothing else refers to, and gives it back if asked. */
function makeLeased(isReturned: boolean): { lease: StylePropertyLease; target: WeakRef<object> } {
  const lease = new StylePropertyLease("--gc-probe", leaseHost("stimeo--gc-probe"));
  const element = makeTarget();
  lease.write(element, "1");
  if (isReturned) lease.return(element);
  return { lease, target: new NativeWeakRef(element) };
}

it("lets go of an element it returned, and of one it holds only on its return", async () => {
  const returned = makeLeased(true);
  const held = makeLeased(false);

  expect(await collected(held.target)).toBe(false);
  expect(await collected(returned.target)).toBe(true);
  returned.lease.returnAll();
  held.lease.returnAll();
  expect(await collected(held.target)).toBe(true);
}, 60_000);
