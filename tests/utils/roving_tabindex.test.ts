import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { focusedItem, RovingTabindex, rovingMove } from "../../src/utils/roving_tabindex";

/**
 * Unit tests for the {@link RovingTabindex} primitive and the pure
 * {@link rovingMove} index helper: the mechanical half of the APG
 * roving-tabindex pattern (one tabbable item, focus follows) with no per-widget
 * policy baked in.
 */
describe("RovingTabindex", () => {
  let items: HTMLElement[];

  beforeEach(() => {
    document.body.innerHTML = `
      <div role="radio" tabindex="0">A</div>
      <div role="radio" tabindex="-1">B</div>
      <div role="radio" tabindex="-1">C</div>`;
    items = Array.from(document.querySelectorAll<HTMLElement>("[role='radio']"));
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  const roving = () => new RovingTabindex(() => items);

  it("makes exactly one item tabbable and removes the rest", () => {
    roving().setActive(2);
    expect(items.map((item) => item.tabIndex)).toEqual([-1, -1, 0]);
  });

  it("reports the active index", () => {
    const r = roving();
    r.setActive(1);
    expect(r.activeIndex).toBe(1);
  });

  it("returns -1 as the active index when nothing is tabbable", () => {
    const r = roving();
    r.setActive(-1);
    expect(items.map((item) => item.tabIndex)).toEqual([-1, -1, -1]);
    expect(r.activeIndex).toBe(-1);
  });

  it("moves DOM focus only when requested", () => {
    const r = roving();
    r.setActive(1, { focus: false });
    expect(document.activeElement).not.toBe(items[1]);
    r.setActive(2, { focus: true });
    expect(document.activeElement).toBe(items[2]);
  });

  it("reads items lazily so a changed target list is honored", () => {
    const r = roving();
    items.push(document.createElement("div"));
    document.body.appendChild(items[3] as HTMLElement);
    r.setActive(3);
    expect(items[3]?.tabIndex).toBe(0);
    expect(r.activeIndex).toBe(3);
  });

  it("uses an injected writer with a supplied item snapshot before moving focus", () => {
    const snapshot = [items[2], items[0], items[1]].filter(
      (item): item is HTMLElement => item !== undefined,
    );
    const writes: [HTMLElement, number][] = [];
    const r = new RovingTabindex(
      () => {
        throw new Error("The supplied snapshot must be used");
      },
      (item, value) => {
        writes.push([item, value]);
        item.tabIndex = value;
      },
    );
    r.setActive(1, { items: snapshot, focus: true });

    expect(writes).toEqual(snapshot.map((item, index) => [item, index === 1 ? 0 : -1]));
    expect(snapshot.map((item) => item.tabIndex)).toEqual([-1, 0, -1]);
    expect(document.activeElement).toBe(snapshot[1]);
  });

  describe("with the user on an item as the first one is asked for", () => {
    const [A, B, C] = [0, 1, 2];
    const tabbable = () => items.flatMap((item, index) => (item.tabIndex === 0 ? [index] : []));
    /** A primitive asked for A while the user is on the item `at`. */
    const startAt = (at: number) => {
      items[at]?.focus();
      const r = roving();
      r.setActive(A);
      return r;
    };

    it("makes that one tabbable, for as long as no other is asked for", () => {
      const r = startAt(C);
      expect(tabbable()).toEqual([C]);
      for (const index of [A, C, A]) {
        r.setActive(index);
        expect(tabbable()).toEqual([C]);
      }

      r.setActive(B);
      expect(tabbable()).toEqual([B]);
      r.setActive(A);
      expect(tabbable()).toEqual([A]);
      expect(document.activeElement).toBe(items[C]);
    });

    it("makes the one asked for tabbable once the user is somewhere else", () => {
      const r = startAt(C);
      items[B]?.focus();
      r.setActive(A);
      expect(tabbable()).toEqual([A]);
      items[C]?.focus();
      r.setActive(A);
      expect(tabbable()).toEqual([A]);
    });

    it("goes to the one asked for with the focus", () => {
      const r = startAt(C);
      r.setActive(A, { focus: true });
      expect(tabbable()).toEqual([A]);
      items[C]?.focus();
      r.setActive(A);
      expect(tabbable()).toEqual([A]);
    });

    it("makes none tabbable where none is asked for", () => {
      const r = startAt(C);
      r.setActive(-1);
      expect(tabbable()).toEqual([]);
      r.setActive(A);
      expect(tabbable()).toEqual([A]);
    });

    it("keeps to the one asked for where the user comes to an item later", () => {
      const r = roving();
      r.setActive(A);
      items[C]?.focus();
      r.setActive(A);
      expect(tabbable()).toEqual([A]);
    });
  });
});

describe("focusedItem", () => {
  const show = (html: string) => {
    document.body.innerHTML = html;
    return [...document.querySelectorAll<HTMLElement>("[role='treeitem']")];
  };
  const focus = (selector: string) => document.querySelector<HTMLElement>(selector)?.focus();

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("is the innermost item that the focus is on or in", () => {
    const items = show(`<div role="treeitem" id="outer" tabindex="0">
      <div role="treeitem" id="inner" tabindex="0"><button id="button">x</button></div></div>
      <button id="outside">y</button>`);
    for (const [at, item] of Object.entries({ outer: 0, inner: 1, button: 1 })) {
      focus(`#${at}`);
      expect(focusedItem(items), at).toBe(items[item]);
    }
    focus("#outside");
    expect(focusedItem(items)).toBeUndefined();
  });

  it("looks into the shadow root of an item", () => {
    const items = show('<div role="treeitem"></div><div role="treeitem"></div>');
    const root = items[1]?.attachShadow({ mode: "open" }) as ShadowRoot;
    root.innerHTML = "<button>x</button>";
    root.querySelector("button")?.focus();
    expect(focusedItem(items)).toBe(items[1]);
  });

  it("is none that was just hidden or disabled, though it is still the active element", () => {
    const items = show('<button role="treeitem">a</button><button role="treeitem">b</button>');
    for (const attribute of ["hidden", "disabled"]) {
      items[1]?.focus();
      items[1]?.setAttribute(attribute, "");
      expect(document.activeElement).toBe(items[1]);
      expect(focusedItem(items), attribute).toBeUndefined();
      items[1]?.removeAttribute(attribute);
    }
    expect(focusedItem(items)).toBe(items[1]);
    (items[1] as HTMLElement).checkVisibility = () => false;
    expect(focusedItem(items), "by a style").toBeUndefined();
  });
});

describe("rovingMove", () => {
  it("steps forward and backward", () => {
    expect(rovingMove(0, 3, 1, "wrap")).toBe(1);
    expect(rovingMove(2, 3, -1, "wrap")).toBe(1);
  });

  it("wraps around both ends in wrap mode", () => {
    expect(rovingMove(2, 3, 1, "wrap")).toBe(0);
    expect(rovingMove(0, 3, -1, "wrap")).toBe(2);
  });

  it("stops at both ends in clamp mode", () => {
    expect(rovingMove(2, 3, 1, "clamp")).toBe(2);
    expect(rovingMove(0, 3, -1, "clamp")).toBe(0);
  });

  it("returns -1 for an empty set", () => {
    expect(rovingMove(0, 0, 1, "wrap")).toBe(-1);
    expect(rovingMove(0, 0, -1, "clamp")).toBe(-1);
  });
});
