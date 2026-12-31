import { describe, expect, it } from "vitest";
import { dropInertAndRecords } from "./modal_stack";

/**
 * The suites that call it assert what a component puts back after a morph, which also holds
 * when nothing was taken off. So what it takes off is pinned here.
 */
describe("dropInertAndRecords", () => {
  it("takes off inert and every record, and leaves the rest of the markup", () => {
    /** This fixture's records are Stimeo lease and inert attributes. */
    const element = document.createElement("div");
    element.innerHTML = `<p inert data-stimeo--drawer-inert-lease='[null,""]'
      data-stimeo-focus-trap-inert="" data-stimeo--drawer-hidden-lease='[null,""]'
      data-stimeo--drawer-target="panel" data-state="closed" hidden></p>`;
    const panel = element.firstElementChild as HTMLElement;

    dropInertAndRecords(panel);

    expect(panel.getAttributeNames().sort()).toEqual([
      "data-state",
      "data-stimeo--drawer-target",
      "hidden",
    ]);
  });
});
