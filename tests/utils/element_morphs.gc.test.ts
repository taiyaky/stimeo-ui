import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { AttributeLease } from "../../src/utils/attribute_lease";
import { StylePropertyLease } from "../../src/utils/style_property_lease";
import { TabindexLoan } from "../../src/utils/tabindex_loan";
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

/** An element of the page a morph renders, without happy-dom's document-owned roots. */
function makeRendered(): Element {
  const style = { getPropertyValue: () => "", getPropertyPriority: () => "" };
  return Object.create(Element.prototype, {
    getAttribute: { value: () => null },
    hasAttribute: { value: () => false },
    style: { value: style },
  }) as Element;
}

/** Announces a morph of `element` that nothing settles, as one the page cancels. */
function announceMorph(element: Element, holder?: { rendered?: Element }): WeakRef<object> {
  const newElement = makeRendered();
  if (holder) holder.rendered = newElement;
  const init = { bubbles: true, cancelable: true, detail: { newElement } };
  element.dispatchEvent(new CustomEvent("turbo:before-morph-element", init));
  return new NativeWeakRef(newElement);
}

describe("a morph the page cancels", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each<[string, (element: HTMLElement) => void]>([
    [
      "an attribute",
      (element) => new AttributeLease("hidden", leaseHost("stimeo--gc-probe")).write(element, ""),
    ],
    [
      "a declaration",
      (element) =>
        new StylePropertyLease("--gc-probe", leaseHost("stimeo--gc-probe")).write(element, "1"),
    ],
    ["a loan", (element) => new TabindexLoan("-1", "stimeo--gc-probe").lend(element)],
  ])("does not keep the new page alive for %s that lasts across it", async (_, hold) => {
    const element = document.createElement("div");
    document.body.append(element);
    hold(element);

    const rendered = announceMorph(element);
    // The document's last event is not this one any more.
    element.dispatchEvent(new Event("probe"));

    const holder: { rendered?: Element } = {};
    const held = announceMorph(document.createElement("div"), holder);
    expect(await collected(held)).toBe(false);
    expect(await collected(rendered)).toBe(true);
    expect(holder.rendered).toBeDefined();
  });
});
