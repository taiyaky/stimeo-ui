import { type Application, Controller } from "@hotwired/stimulus";
import { expect, vi } from "vitest";
import { openLayerRegions } from "../../src/utils/escape_layer";
import { byId } from "./dom";
import { recordListeners } from "./listeners";

/** What a controller still holds or does once it is turned off. */
export interface Leftovers {
  /** The listeners it added that the page still holds, by target and type. */
  readonly listeners: string[];
  /** How many of the MutationObservers it started still observe. */
  readonly observers: number;
  /** How many timers it left running. */
  readonly timers: number;
  /** The elements that keep a `tabindex` it lent. */
  readonly loans: string[];
  /** The regions of its Escape layers that are still open. */
  readonly layers: string[];
  /** The events it reported after it was turned off. */
  readonly events: string[];
}

/** What a controller that is off holds and says. */
export const NOTHING: Leftovers = {
  listeners: [],
  observers: 0,
  timers: 0,
  loans: [],
  layers: [],
  events: [],
};

const nameOf = (target: EventTarget): string =>
  target instanceof Element ? target.id || target.localName : target.constructor.name;

/** The markup with its controller declared in `data-later`, so it stays unconnected. */
export const withheld = (html: string): string => html.replace("data-controller=", "data-later=");

/**
 * Records what the controller `identifier` of `root` starts and still holds, and the events it
 * reports once `counts` says so. The function it returns ends the recording, a second of timers
 * later, and says what is left. Timers are fake in between.
 */
export function recordLeftovers(
  identifier: string,
  root: Element,
  counts: () => boolean,
): () => Promise<Leftovers> {
  const events: string[] = [];
  const observing = new Set<MutationObserver>();
  const { observe, disconnect } = MutationObserver.prototype;
  const observed = vi.spyOn(MutationObserver.prototype, "observe").mockImplementation(function (
    this: MutationObserver,
    ...args: Parameters<typeof observe>
  ) {
    observing.add(this);
    observe.apply(this, args);
  });
  const released = vi.spyOn(MutationObserver.prototype, "disconnect").mockImplementation(function (
    this: MutationObserver,
  ) {
    observing.delete(this);
    disconnect.call(this);
  });
  const { dispatch } = Controller.prototype;
  const reported = vi.spyOn(Controller.prototype, "dispatch").mockImplementation(function (
    this: Controller,
    ...args: Parameters<typeof dispatch>
  ) {
    if (counts() && this.identifier === identifier) events.push(args[0]);
    return dispatch.apply(this, args);
  });
  const ledger = recordListeners();
  vi.useFakeTimers();

  return async () => {
    await vi.advanceTimersByTimeAsync(0);
    const timers = vi.getTimerCount();
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    ledger.restore();
    for (const spy of [observed, released, reported]) spy.mockRestore();
    return {
      listeners: ledger.live().map(({ target, type }) => `${nameOf(target)}:${type}`),
      observers: observing.size,
      timers,
      loans: [...document.querySelectorAll("*")]
        .filter((element) => element.getAttributeNames().some((name) => name.endsWith("-loan")))
        .map(nameOf),
      layers: [...openLayerRegions(document)]
        .filter((region) => region !== null)
        .filter((region) => root.contains(region))
        .map(nameOf),
      events,
    };
  };
}

/**
 * Connects the controller withheld on `#root`, or connects it again by a move to the end of the
 * page when it is there already, and turns it off from inside its own `connect()`: `arm` gets
 * the function that does it, and hands it to a listener of what the connection does. Expects the
 * listener to have run, and the controller to hold nothing afterwards and to have reported
 * `last` alone, what its disconnection says of the state it ends.
 */
export async function expectNothingLeftBy(
  application: Application,
  arm: (cut: () => void) => void,
  last: readonly string[] = [],
): Promise<void> {
  const root = byId("root");
  const later = root.getAttribute("data-later");
  const identifier = later ?? (root.getAttribute("data-controller") as string);
  let off = false;
  arm(() => {
    off = true;
    application.unload(identifier);
  });
  const finish = recordLeftovers(identifier, root, () => off);

  if (later) root.setAttribute("data-controller", identifier);
  else document.body.append(root);
  const left = await finish();

  expect(off).toBe(true);
  expect(left).toEqual({ ...NOTHING, events: last });
}
