import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TemporaryFocus } from "../../src/utils/temporary_focus";
import { byId } from "../helpers/dom";
import { recordListeners } from "../helpers/listeners";

const owner = "stimeo--temporary-focus";
const record = `data-${owner}-tabindex-loan`;

describe("TemporaryFocus", () => {
  let temporary: TemporaryFocus;

  beforeEach(() => {
    temporary = new TemporaryFocus(owner);
  });

  afterEach(() => {
    temporary.dispose();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("skips detached, disabled and unrendered destinations before calling focus", () => {
    document.body.innerHTML =
      '<button id="disabled" disabled></button><p id="hidden" style="display:none"></p>';
    for (const target of [document.createElement("p"), byId("disabled"), byId("hidden")]) {
      const move = vi.spyOn(target, "focus");
      expect(temporary.focus(target, true)).toBe(false);
      expect(move).not.toHaveBeenCalled();
      expect(target.hasAttribute(record)).toBe(false);
    }
  });

  it("lends a shadow destination until blur and accepts reentry without focusing it again", () => {
    const host = document.createElement("div");
    const target = document.createElement("h2");
    document.body.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    shadow.append(target);
    const listeners = recordListeners();
    const move = vi.spyOn(target, "focus");
    const onFocus = vi.fn(() => [temporary.moving, temporary.focus(target, false)]);
    target.addEventListener("focus", onFocus);

    expect(temporary.focus(target, true)).toBe(true);
    expect(shadow.activeElement).toBe(target);
    expect(onFocus).toHaveReturnedWith([true, true]);
    expect(move).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(temporary.moving).toBe(false);
    expect(target.getAttribute("tabindex")).toBe("-1");
    expect(listeners.live(target, "blur")).toHaveLength(1);

    target.blur();
    expect(target.hasAttribute("tabindex")).toBe(false);
    expect(listeners.live(target, "blur")).toHaveLength(0);
  });

  it("returns a refused loan immediately and preserves the current destination", () => {
    document.body.innerHTML = '<h2 id="current"></h2><h2 id="refused"></h2>';
    const current = byId("current");
    const refused = byId("refused");
    expect(temporary.focus(current, false)).toBe(true);
    const move = vi.spyOn(refused, "focus").mockImplementation(() => {});

    expect(temporary.focus(refused, false)).toBe(false);
    expect(move).toHaveBeenCalledWith({ preventScroll: false });
    expect(refused.hasAttribute("tabindex")).toBe(false);
    expect(refused.hasAttribute(record)).toBe(false);
    expect(document.activeElement).toBe(current);
    expect(current.getAttribute("tabindex")).toBe("-1");
    current.blur();
    expect(current.hasAttribute("tabindex")).toBe(false);
  });

  it("ends an in-flight loan on disposal without subscribing after focus returns", () => {
    const target = document.createElement("h2");
    document.body.append(target);
    const listeners = recordListeners();
    const onFocus = vi.fn(() => {
      const before = target.getAttribute(record);
      temporary.dispose();
      return {
        before,
        record: target.getAttribute(record),
        tabindex: target.getAttribute("tabindex"),
        moving: temporary.moving,
      };
    });
    target.addEventListener("focus", onFocus, { once: true });

    expect(temporary.focus(target, false)).toBe(true);
    expect
      .soft(onFocus)
      .toHaveReturnedWith({ before: "-1", record: null, tabindex: null, moving: true });
    expect.soft(listeners.live(target, "blur")).toHaveLength(0);
    expect(temporary.moving).toBe(false);

    target.blur();
    expect(temporary.focus(target, false)).toBe(true);
    expect(target.getAttribute(record)).toBe("-1");
    expect(listeners.live(target, "blur")).toHaveLength(1);
    target.blur();
    expect(target.hasAttribute("tabindex")).toBe(false);
  });

  it("keeps the next loan when its move blurs the previous destination", () => {
    const previous = document.createElement("h2");
    const next = document.createElement("h2");
    document.body.append(previous, next);
    const listeners = recordListeners();

    expect(temporary.focus(previous, false)).toBe(true);
    expect(temporary.focus(next, false)).toBe(true);
    expect(previous.hasAttribute("tabindex")).toBe(false);
    expect(listeners.live(previous, "blur")).toHaveLength(0);
    expect(next.getAttribute("tabindex")).toBe("-1");
    expect(next.getAttribute(record)).toBe("-1");
    expect(listeners.live(next, "blur")).toHaveLength(1);
  });

  it("returns the loan and propagates an error from a destination's focus method", () => {
    const target = document.createElement("h2");
    document.body.append(target);
    const error = new Error("Destination unavailable");
    vi.spyOn(target, "focus").mockImplementation(() => {
      throw error;
    });

    expect(() => temporary.focus(target, false)).toThrow(error);
    expect(temporary.moving).toBe(false);
    expect(target.hasAttribute("tabindex")).toBe(false);
    expect(target.hasAttribute(record)).toBe(false);
  });

  it("keeps moving through a nested transfer and returns the abandoned destination's loan", () => {
    document.body.innerHTML = '<h2 id="first"></h2><button id="second"></button>';
    const first = byId("first");
    const second = byId("second");
    const afterNestedMove = vi.fn();
    first.addEventListener("focus", () => {
      temporary.focus(second, true);
      afterNestedMove(temporary.moving);
    });

    expect(temporary.focus(first, false)).toBe(false);
    expect(document.activeElement).toBe(second);
    expect(afterNestedMove).toHaveBeenCalledExactlyOnceWith(true);
    expect(temporary.moving).toBe(false);
    expect(first.hasAttribute("tabindex")).toBe(false);
    expect(second.hasAttribute("tabindex")).toBe(false);
  });

  it("releases the previous loan and blur listener when a page handler intercepted blur", () => {
    document.body.innerHTML = '<h2 id="previous"></h2><h2 id="heading" tabindex="-1"></h2>';
    const previous = byId("previous");
    const heading = byId("heading");
    previous.addEventListener("blur", (event) => event.stopImmediatePropagation(), { once: true });
    const listeners = recordListeners();
    expect(temporary.focus(previous, false)).toBe(true);
    expect(previous.getAttribute("tabindex")).toBe("-1");
    expect(previous.getAttribute(record)).toBe("-1");
    expect(listeners.live(previous, "blur")).toHaveLength(1);

    expect(temporary.focus(heading, false)).toBe(true);
    expect(listeners.live(previous, "blur")).toHaveLength(0);
    expect(previous.hasAttribute("tabindex")).toBe(false);
    expect(previous.hasAttribute(record)).toBe(false);
    heading.blur();
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(heading.hasAttribute(record)).toBe(false);
  });

  it("ends its listener and loan on disposal and preserves a page edit after reuse", () => {
    const target = document.createElement("main");
    document.body.append(target);
    const listeners = recordListeners();
    expect(temporary.focus(target, false)).toBe(true);
    expect(target.getAttribute("tabindex")).toBe("-1");
    temporary.dispose();
    expect(target.hasAttribute("tabindex")).toBe(false);
    expect(listeners.live(target, "blur")).toHaveLength(0);
    target.blur();

    expect(temporary.focus(target, false)).toBe(true);
    expect(target.getAttribute(record)).toBe("-1");
    target.tabIndex = 0;
    target.blur();
    expect(target.getAttribute("tabindex")).toBe("0");
    expect(target.hasAttribute(record)).toBe(false);
  });

  it("reclaims its own restored records on both the root and a descendant", () => {
    const live = document.createElement("section");
    document.body.append(live);
    expect(temporary.focus(live, false)).toBe(true);
    const root = live.cloneNode() as HTMLElement;
    const child = live.cloneNode() as HTMLElement;
    const authored = document.createElement("p");
    authored.tabIndex = -1;
    root.append(child, authored);
    document.body.append(root);
    expect(root.getAttribute(record)).toBe("-1");
    expect(child.getAttribute(record)).toBe("-1");

    new TemporaryFocus(owner).reclaimWithin(root);
    for (const element of [root, child]) {
      expect(element.hasAttribute(record)).toBe(false);
      expect(element.hasAttribute("tabindex")).toBe(false);
    }
    expect(authored.getAttribute("tabindex")).toBe("-1");
    expect(live.getAttribute("tabindex")).toBe("-1");
  });
});
