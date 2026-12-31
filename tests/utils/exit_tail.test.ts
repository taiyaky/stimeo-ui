import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttributeLease } from "../../src/utils/attribute_lease";
import { ExitTail } from "../../src/utils/exit_tail";
import { isLeaving } from "../../src/utils/retreat_focus";
import { leaseHost } from "../helpers/lease_host";

/** A computed style whose one transition lasts 200ms. */
const transitionStyle = (): CSSStyleDeclaration =>
  ({
    transitionProperty: "opacity",
    transitionDuration: "200ms",
    transitionDelay: "0s",
  }) as CSSStyleDeclaration;

/** Dispatches the terminal event of the `opacity` transition on `element`. */
const endTransition = (element: HTMLElement): void => {
  const event = new Event("transitionend", { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: "opacity" });
  Object.defineProperty(event, "pseudoElement", { value: "" });
  element.dispatchEvent(event);
};

/** Unit tests for the visual tail a closed part keeps while its exit transition runs. */
describe("ExitTail", () => {
  let panel: HTMLElement;
  let backdrop: HTMLElement;
  let tail: ExitTail;

  /** Gives every element a 200ms transition, so a tail stays pending until it is ended. */
  const withTransition = () =>
    vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());

  beforeEach(() => {
    vi.useFakeTimers();
    panel = document.createElement("div");
    backdrop = document.createElement("div");
    document.body.append(backdrop, panel);
    tail = new ExitTail("stimeo--example");
  });

  afterEach(() => {
    tail.stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("completes before returning and leaves no inert when there is no transition to wait for", () => {
    const complete = vi.fn(() => {
      expect(panel.hasAttribute("inert")).toBe(true);
    });
    tail.begin(panel, [panel, backdrop], complete);

    expect(complete).toHaveBeenCalledTimes(1);
    expect(tail.pending).toBe(false);
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(backdrop.hasAttribute("inert")).toBe(false);
  });

  it("keeps every element inert until the transition of the timing element ends", () => {
    withTransition();
    const complete = vi.fn();
    tail.begin(panel, [panel, backdrop], complete);

    expect(tail.pending).toBe(true);
    expect(panel.getAttribute("inert")).toBe("");
    expect(backdrop.getAttribute("inert")).toBe("");
    expect(complete).not.toHaveBeenCalled();

    endTransition(backdrop);

    expect(tail.pending).toBe(true);
    expect(complete).not.toHaveBeenCalled();

    endTransition(panel);

    expect(complete).toHaveBeenCalledTimes(1);
    expect(tail.pending).toBe(false);
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(backdrop.hasAttribute("inert")).toBe(false);
  });

  it("completes through the bounded fallback when no transition event arrives", () => {
    withTransition();
    const complete = vi.fn();
    tail.begin(panel, [panel], complete);

    vi.advanceTimersByTime(249);
    expect(complete).not.toHaveBeenCalled();
    expect(panel.hasAttribute("inert")).toBe(true);

    vi.advanceTimersByTime(1);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(panel.hasAttribute("inert")).toBe(false);
  });

  it("is no longer pending while the completion runs, and gives the inert back after it", () => {
    withTransition();
    const seen: [boolean, boolean][] = [];
    tail.begin(panel, [panel], () => seen.push([tail.pending, panel.hasAttribute("inert")]));
    endTransition(panel);

    expect(seen).toEqual([[false, true]]);
    expect(panel.hasAttribute("inert")).toBe(false);
  });

  it("gives the inert back when the completion throws", () => {
    withTransition();
    tail.begin(panel, [panel, backdrop], () => {
      throw new Error("hide failed");
    });

    expect(() => endTransition(panel)).toThrow("hide failed");
    expect(tail.pending).toBe(false);
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(backdrop.hasAttribute("inert")).toBe(false);
  });

  it("ends early without completing and gives every inert back", () => {
    withTransition();
    const complete = vi.fn();
    tail.begin(panel, [panel, backdrop], complete);
    tail.stop();

    expect(tail.pending).toBe(false);
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(backdrop.hasAttribute("inert")).toBe(false);

    endTransition(panel);
    vi.advanceTimersByTime(250);

    expect(complete).not.toHaveBeenCalled();
  });

  it("replaces a running tail: the earlier one never completes and its elements are released", () => {
    withTransition();
    const earlier = vi.fn();
    const later = vi.fn();
    const successor = document.createElement("div");
    document.body.append(successor);
    tail.begin(panel, [panel, backdrop], earlier);
    tail.begin(successor, [successor], later);

    expect(panel.hasAttribute("inert")).toBe(false);
    expect(backdrop.hasAttribute("inert")).toBe(false);
    expect(successor.hasAttribute("inert")).toBe(true);

    endTransition(panel);
    expect(earlier).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();

    endTransition(successor);
    expect(earlier).not.toHaveBeenCalled();
    expect(later).toHaveBeenCalledTimes(1);
    expect(successor.hasAttribute("inert")).toBe(false);
  });

  it("knows its elements as leaving for as long as the tail runs", () => {
    withTransition();
    const inside = document.createElement("button");
    panel.append(inside);
    expect(isLeaving(inside)).toBe(false);

    tail.begin(panel, [panel, backdrop], vi.fn());
    expect(isLeaving(inside)).toBe(true);
    expect(isLeaving(backdrop)).toBe(true);
    tail.release(backdrop);
    expect(isLeaving(backdrop)).toBe(false);

    tail.stop();
    expect(isLeaving(inside)).toBe(false);

    tail.begin(panel, [panel], vi.fn());
    endTransition(panel);
    expect(isLeaving(inside)).toBe(false);
  });

  it("knows announced elements as leaving until the tail that follows is over, or is stopped", () => {
    withTransition();
    tail.announce([panel, backdrop]);
    expect([panel, backdrop].map(isLeaving)).toEqual([true, true]);
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(tail.pending).toBe(false);

    tail.begin(panel, [panel, backdrop], () => {});
    endTransition(panel);
    expect([panel, backdrop].map(isLeaving)).toEqual([false, false]);

    tail.announce([panel, backdrop]);
    tail.stop();
    expect([panel, backdrop].map(isLeaving)).toEqual([false, false]);
  });

  it("completes a running tail at once when it is finished ahead of its transition", () => {
    withTransition();
    const seen: [boolean, boolean][] = [];
    const complete = vi.fn(() => seen.push([tail.pending, panel.hasAttribute("inert")]));
    tail.begin(panel, [panel, backdrop], complete);

    tail.finish();

    expect(seen).toEqual([[false, true]]);
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(backdrop.hasAttribute("inert")).toBe(false);

    endTransition(panel);
    vi.advanceTimersByTime(250);
    tail.finish();

    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("finishes nothing while no tail runs", () => {
    withTransition();
    const complete = vi.fn();
    tail.finish();
    tail.begin(panel, [panel], complete);
    tail.stop();
    tail.finish();

    expect(complete).not.toHaveBeenCalled();
  });

  it("covers an element that joins a running tail and releases it with the rest", () => {
    withTransition();
    const joined = document.createElement("div");
    document.body.append(joined);
    tail.begin(panel, [panel], vi.fn());
    tail.cover(joined);

    expect(joined.hasAttribute("inert")).toBe(true);

    endTransition(panel);

    expect(joined.hasAttribute("inert")).toBe(false);
  });

  it("covers nothing while no tail runs", () => {
    tail.cover(panel);

    expect(panel.hasAttribute("inert")).toBe(false);
  });

  it("releases one element and keeps the rest of the tail inert", () => {
    withTransition();
    const complete = vi.fn();
    tail.begin(panel, [panel, backdrop], complete);
    tail.release(backdrop);

    expect(backdrop.hasAttribute("inert")).toBe(false);
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(tail.pending).toBe(true);

    endTransition(panel);

    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("releases the inert a copy of an element carries from a tail another instance was running", () => {
    withTransition();
    tail.begin(panel, [panel], vi.fn());
    const copy = panel.cloneNode(true) as HTMLElement;
    document.body.append(copy);
    expect(copy.hasAttribute("inert")).toBe(true);

    new ExitTail("stimeo--example").release(copy);

    expect(copy.hasAttribute("inert")).toBe(false);
    expect(copy.getAttributeNames()).toEqual([]);
    expect(panel.hasAttribute("inert")).toBe(true);
  });

  it("leaves an inert the page wrote on the element in place once the tail is over", () => {
    withTransition();
    panel.setAttribute("inert", "");
    tail.begin(panel, [panel], vi.fn());
    endTransition(panel);

    expect(panel.hasAttribute("inert")).toBe(true);
  });

  it("hands the element back to an inert another owner holds beneath it", () => {
    withTransition();
    const other = new AttributeLease<HTMLElement>("inert", leaseHost("stimeo--other"));
    other.write(panel, "");
    tail.begin(panel, [panel], vi.fn());
    endTransition(panel);

    expect(panel.hasAttribute("inert")).toBe(true);

    other.returnAll();

    expect(panel.hasAttribute("inert")).toBe(false);
  });
});
