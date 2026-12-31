import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { leaseHost } from "../helpers/lease_host";
import { separateCopy } from "../helpers/separate_copy";
import { tick } from "../helpers/timing";

/** Gets native WeakRef from a fresh realm because test setup replaces global WeakRef with StrongRef. */
const NativeWeakRef = runInNewContext("WeakRef", Object.create(null)) as typeof WeakRef;

/** The part of a lease these tests drive. */
interface Lease {
  write(element: Element, value: string | null): void;
}

/** Each lease class, loaded as another file's copy, holding `visibility` for `owner`. */
const leases = {
  AttributeLease: async () => {
    const { AttributeLease } = await separateCopy(() => import("../../src/utils/attribute_lease"));
    return (owner: string): Lease => new AttributeLease("visibility", leaseHost(owner));
  },
  StylePropertyLease: async () => {
    const { StylePropertyLease } = await separateCopy(
      () => import("../../src/utils/style_property_lease"),
    );
    return (owner: string) => new StylePropertyLease("visibility", leaseHost(owner)) as Lease;
  },
};

/** Uses only the methods a lease needs, avoiding happy-dom element roots. */
function makeTarget() {
  const attributes = new Map([["visibility", "visible"]]);
  const declarations = new Map([["visibility", "visible"]]);
  const element = {
    getAttribute: (name: string) => attributes.get(name) ?? null,
    hasAttribute: (name: string) => attributes.has(name),
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    style: {
      getPropertyValue: (name: string) => declarations.get(name) ?? "",
      getPropertyPriority: () => "",
      removeProperty: (name: string) => declarations.delete(name),
    },
  } as unknown as Element;
  return {
    element,
    removed: () => !attributes.has("visibility") || !declarations.has("visibility"),
  };
}

async function collected(target: WeakRef<object>): Promise<boolean> {
  const { gc } = globalThis as unknown as { gc?: () => void };
  if (!gc) throw new Error("This test requires explicit garbage-collection support.");
  for (let attempt = 0; attempt < 40; attempt++) {
    await tick();
    gc();
    if (target.deref() === undefined) return true;
  }
  return false;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * What the leases ask of the document: nothing to be imported or constructed, then one listener
 * for each event of Turbo's morphs, which keep no lease and no element alive.
 */
describe("the leases and the document", () => {
  it("are imported and constructed without a DOM, then share one set of listeners, whatever they hold and whichever copy they come from", async () => {
    for (const name of ["window", "document", "Element", "HTMLElement"]) {
      vi.stubGlobal(name, undefined);
    }
    const early = await Promise.all(Object.values(leases).map((load) => load()));
    const held = early.map((hold) => hold("stimeo--early"));
    vi.unstubAllGlobals();
    const add = vi.spyOn(document, "addEventListener");
    const late = await Promise.all(Object.values(leases).map((load) => load()));
    held.push(...late.map((hold) => hold("stimeo--late")));
    expect(add).not.toHaveBeenCalled();

    for (const element of [document.createElement("div"), document.createElement("div")]) {
      for (const lease of held) lease.write(element, "hidden");
    }

    expect(add.mock.calls.map(([type, , options]) => [type, options])).toEqual([
      ["turbo:before-morph-element", { capture: true }],
      ["turbo:before-morph-attribute", { capture: true }],
      ["turbo:morph-element", { capture: true }],
    ]);
  });
});

describe.each(Object.entries(leases))("%s and the document", (_, load) => {
  it("leaves a dropped lease and its element to the collector", async () => {
    const hold = await load();
    const drop = () => {
      const { element, removed } = makeTarget();
      const lease = hold("stimeo--dropped");
      lease.write(element, null);
      expect(removed()).toBe(true);
      return { element: new NativeWeakRef(element), lease: new NativeWeakRef(lease) };
    };
    const kept = makeTarget();
    const keptLease = (() => {
      const lease = hold("stimeo--kept");
      lease.write(kept.element, null);
      return new NativeWeakRef(lease);
    })();

    const dropped = drop();

    expect(await collected(dropped.element)).toBe(true);
    expect(await collected(dropped.lease)).toBe(true);
    expect(await collected(keptLease)).toBe(false);
    expect(kept.removed()).toBe(true);
  });
});
