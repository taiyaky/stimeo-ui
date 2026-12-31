import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StickToBottomController } from "../src/controllers/stick_to_bottom_controller";
import { StateRegions } from "../src/utils/state_regions";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { leaseHost } from "./helpers/lease_host";
import { FakeResizeObserver } from "./helpers/resize_observer";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/*
 * Behavioral tests for `StickToBottomController`. happy-dom has no layout, so the
 * scroll geometry is stubbed and `scrollTo` is mocked: pinned detection, the opt-in
 * `pinOnConnect` start (instant jump, whatever `behavior` says), follow-on-append while
 * pinned, the has-new flag + event while unpinned, the region declared for that flag,
 * scroll-driven re-pin, the scrollToBottom action, reduced-motion behavior, and teardown.
 * Real scrolling needs a real browser and is not asserted here.
 */

let originalMatchMedia: typeof window.matchMedia;
const setReducedMotion = (reduce: boolean) => {
  window.matchMedia = ((q: string) => ({
    media: q,
    matches: reduce && q.includes("prefers-reduced-motion"),
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
};

describe("StickToBottomController", () => {
  let application: Application;
  let originalResizeObserver: typeof globalThis.ResizeObserver | undefined;

  const setup = (attrs = "") => {
    document.body.innerHTML = `
      <div id="box" data-controller="stimeo--stick-to-bottom" ${attrs}>
        <ul id="content" data-stimeo--stick-to-bottom-target="content"><li>1</li></ul>
      </div>`;
  };
  const start = async () => {
    application = Application.start();
    application.register("stimeo--stick-to-bottom", StickToBottomController);
    await tick();
  };

  beforeEach(() => {
    originalMatchMedia = window.matchMedia;
    setReducedMotion(false);
    document.body.innerHTML = "";
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    window.matchMedia = originalMatchMedia;
    document.body.innerHTML = "";
    if (originalResizeObserver) {
      globalThis.ResizeObserver = originalResizeObserver;
      originalResizeObserver = undefined;
    }
    FakeResizeObserver.instances = [];
  });

  /** Installs the double so a container with no box can be given one mid-test. */
  const stubResizeObserver = () => {
    originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof globalThis.ResizeObserver;
  };

  const box = () => query("#box");
  const content = () => query("#content");

  /** Stubs the scroll geometry; distance-from-bottom = scrollHeight - clientHeight - scrollTop. */
  const setGeom = (scrollHeight: number, clientHeight: number, scrollTop: number) => {
    for (const [key, value] of Object.entries({ scrollHeight, clientHeight, scrollTop })) {
      Object.defineProperty(box(), key, { configurable: true, value });
    }
  };
  it.each(["root", "target"])(
    "reevaluates pinned geometry on retained morph from %s",
    async (origin) => {
      setup();
      setGeom(800, 200, 600);
      const scroll = spyOnScrollTo();
      await start();
      expect(box().getAttribute("data-pinned")).toBe("true");
      const pins = vi.fn();
      box().addEventListener("stimeo--stick-to-bottom:pin", pins);
      setGeom(1000, 200, 600);
      (origin === "root" ? box() : content()).dispatchEvent(
        new CustomEvent("turbo:morph-element", { bubbles: true }),
      );
      await tick();
      expect(box().hasAttribute("data-pinned")).toBe(false);
      expect(pins).toHaveBeenCalledTimes(1);
      expect((pins.mock.calls[0]?.[0] as CustomEvent | undefined)?.detail).toEqual({
        pinned: false,
      });
      expect(scroll).not.toHaveBeenCalled();
    },
  );

  it.each(["root", "target"])(
    "cancels retained morph work at disconnect from %s",
    async (origin) => {
      setup();
      setGeom(800, 200, 600);
      await start();
      expect(box().getAttribute("data-pinned")).toBe("true");
      const instance = application.getControllerForElementAndIdentifier(
        box(),
        "stimeo--stick-to-bottom",
      ) as StickToBottomController;
      const pins = vi.fn();
      box().addEventListener("stimeo--stick-to-bottom:pin", pins);
      const source = origin === "root" ? box() : content();
      source.dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      instance.disconnect();
      setGeom(1000, 200, 600);
      box().setAttribute("data-pinned", "consumer");
      source.dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await tick();
      expect(box().getAttribute("data-pinned")).toBe("consumer");
      expect(pins).not.toHaveBeenCalled();
    },
  );

  const appendChild = async () => {
    content().appendChild(document.createElement("li"));
    await tick();
  };
  /** The fallback markup: no `content` target, so the container is watched directly. */
  const setupWithoutContentTarget = () => {
    document.body.innerHTML = `
      <div id="box" data-controller="stimeo--stick-to-bottom"><li>1</li></div>`;
  };
  const recordNews = () => {
    const news: Array<{ count: number }> = [];
    box().addEventListener("stimeo--stick-to-bottom:new", (e) =>
      news.push((e as CustomEvent).detail),
    );
    return news;
  };
  /**
   * Replaces `scrollTo` with a spy. Install it *before* `start()` to observe the
   * connect-time jump: happy-dom's own `scrollTo` writes `scrollTop`, which `setGeom`
   * has redefined as a non-writable property.
   */
  const spyOnScrollTo = () => {
    const spy = vi.fn();
    box().scrollTo = spy;
    return spy;
  };
  /**
   * Replaces `scrollTo` with a spy that *lands* the scroll: it writes the requested offset
   * onto the stubbed geometry, clamped to the maximum the way an engine does. A bare
   * `vi.fn()` models the opposite — a request the container never honors.
   */
  const spyOnLandingScrollTo = () => {
    const spy = vi.fn((options?: ScrollToOptions | number) => {
      const el = box();
      const top = typeof options === "object" ? (options?.top ?? 0) : (options ?? 0);
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      Object.defineProperty(el, "scrollTop", { configurable: true, value: Math.min(top, max) });
    });
    box().scrollTo = spy;
    return spy;
  };
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      box(),
      "stimeo--stick-to-bottom",
    ) as StickToBottomController;
  const recordPins = () => {
    const pins: Array<{ pinned: boolean }> = [];
    box().addEventListener("stimeo--stick-to-bottom:pin", (e) =>
      pins.push((e as CustomEvent).detail),
    );
    return pins;
  };

  it("marks pinned on connect when near the bottom", async () => {
    setup();
    setGeom(1000, 400, 600); // distance 0 ≤ 80
    await start();
    expect(box().getAttribute("data-pinned")).toBe("true");
  });

  it("is not pinned on connect when scrolled up", async () => {
    setup();
    setGeom(1000, 400, 100); // distance 500 > 80
    await start();
    expect(box().hasAttribute("data-pinned")).toBe(false);
  });

  it("re-syncs stale hooks from a cache restore on connect", async () => {
    // The cached DOM brings back data-pinned/has-new, but the geometry says unpinned.
    setup('data-pinned="true" data-has-new="true"');
    setGeom(1000, 400, 100); // distance 500 > 80 → not pinned
    await start();
    expect(box().hasAttribute("data-pinned")).toBe(false); // stale value dropped
  });

  it("starts at the bottom, pinned, with pinOnConnect", async () => {
    setup('data-stimeo--stick-to-bottom-pin-on-connect-value="true"');
    setGeom(1000, 400, 0); // The initial distance of 600 px exceeds the 80 px threshold.
    const scrollTo = spyOnLandingScrollTo();
    await start();

    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "instant" });
    expect(box().scrollTop).toBe(600); // clamped to scrollHeight - clientHeight
    expect(box().getAttribute("data-pinned")).toBe("true");
  });

  it("stays unpinned when the pinOnConnect jump does not move the container", async () => {
    // An engine that refuses the request leaves the container where it was, and a pinned
    // state asserted over it would swallow the very first append.
    setup('data-stimeo--stick-to-bottom-pin-on-connect-value="true"');
    setGeom(1000, 400, 0);
    spyOnScrollTo();
    await start();

    expect(box().hasAttribute("data-pinned")).toBe(false);
    await appendChild();
    expect(box().getAttribute("data-has-new")).toBe("true");
  });

  it("follows the first append after pinning on connect", async () => {
    setup('data-stimeo--stick-to-bottom-pin-on-connect-value="true"');
    setGeom(1000, 400, 0);
    const scrollTo = spyOnLandingScrollTo();
    await start();
    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1100 });

    await appendChild();
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1100, behavior: "auto" });
    expect(box().hasAttribute("data-has-new")).toBe(false);
  });

  it("leaves the scroll position alone on connect without pinOnConnect", async () => {
    setup();
    setGeom(1000, 400, 0); // same geometry, no pin-on-connect value
    const scrollTo = spyOnScrollTo();
    await start();

    expect(scrollTo).not.toHaveBeenCalled();
    expect(box().hasAttribute("data-pinned")).toBe(false);
  });

  it("keeps the pinOnConnect jump instant while following smoothly", async () => {
    setup(
      'data-stimeo--stick-to-bottom-pin-on-connect-value="true" ' +
        'data-stimeo--stick-to-bottom-behavior-value="smooth"',
    );
    setGeom(1000, 400, 0);
    const scrollTo = spyOnLandingScrollTo();
    await start();
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "instant" });

    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1100 });
    await appendChild();
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1100, behavior: "smooth" });
  });

  /**
   * A container that is not rendered yet — a chat log inside a closed panel — reports
   * every metric as 0, which reads as "already at the bottom". Settling the pin there
   * would have it come into view at the top still claiming to be at the bottom.
   */
  describe("pinOnConnect before the container has a box", () => {
    /** Connects with no layout, then hands the container one. */
    const connectUnlaidOut = async () => {
      stubResizeObserver();
      setup('data-stimeo--stick-to-bottom-pin-on-connect-value="true"');
      setGeom(0, 0, 0); // display:none → no box to scroll and nothing to measure
      const scrollTo = spyOnLandingScrollTo();
      await start();
      return scrollTo;
    };

    it("holds the jump until the container is laid out", async () => {
      const scrollTo = await connectUnlaidOut();
      expect(scrollTo).not.toHaveBeenCalled();

      setGeom(1000, 400, 0); // revealed
      FakeResizeObserver.instances[0]?.trigger();
      expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "instant" });
      expect(box().scrollTop).toBe(600);
      expect(box().getAttribute("data-pinned")).toBe("true");
    });

    it("stays quiet while the container is still unmeasurable", async () => {
      const scrollTo = await connectUnlaidOut();
      FakeResizeObserver.instances[0]?.trigger(); // still display:none
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("stops waiting on layout once the held jump has run", async () => {
      const scrollTo = await connectUnlaidOut();
      const observer = FakeResizeObserver.instances[0];
      setGeom(1000, 400, 0); // revealed
      observer?.trigger();
      expect(scrollTo).toHaveBeenCalledOnce();
      expect(observer?.observed.size).toBe(0);

      // The reader scrolls up; a later resize must not drag them back to the bottom.
      setGeom(1000, 400, 100);
      box().dispatchEvent(new Event("scroll"));
      observer?.trigger();
      expect(scrollTo).toHaveBeenCalledOnce();
      expect(box().hasAttribute("data-pinned")).toBe(false);
    });

    it("releases the layout watch on disconnect", async () => {
      await connectUnlaidOut();
      const observer = FakeResizeObserver.instances[0];
      expect(observer?.observed.size).toBe(1);
      disconnectAndStopApplication(application);
      expect(observer?.observed.size).toBe(0);
    });

    it("does not watch layout when the container is measurable at connect", async () => {
      stubResizeObserver();
      setup('data-stimeo--stick-to-bottom-pin-on-connect-value="true"');
      setGeom(1000, 400, 0);
      spyOnLandingScrollTo();
      await start();
      expect(FakeResizeObserver.instances).toHaveLength(0);
    });
  });

  it("pins on connect even when the content does not overflow", async () => {
    setup('data-stimeo--stick-to-bottom-pin-on-connect-value="true"');
    setGeom(300, 400, 0); // shorter than the container: there is nowhere to scroll
    const scrollTo = spyOnLandingScrollTo();
    await start();

    expect(scrollTo).toHaveBeenCalledWith({ top: 300, behavior: "instant" });
    expect(box().scrollTop).toBe(0); // the maximum offset of a box with no overflow
    expect(box().getAttribute("data-pinned")).toBe("true");
  });

  it("follows appended content to the bottom while pinned", async () => {
    setup();
    setGeom(1000, 400, 600); // pinned
    await start();
    box().scrollTo = vi.fn();
    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1100 });

    await appendChild();
    expect(box().scrollTo).toHaveBeenCalledWith({ top: 1100, behavior: "auto" });
    expect(box().hasAttribute("data-has-new")).toBe(false);
  });

  it("flags new content without scrolling while unpinned", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();
    const news: Array<{ count: number }> = [];
    box().addEventListener("stimeo--stick-to-bottom:new", (e) =>
      news.push((e as CustomEvent).detail),
    );

    await appendChild();
    expect(box().scrollTo).not.toHaveBeenCalled();
    expect(box().getAttribute("data-has-new")).toBe("true");
    expect(news).toEqual([{ count: 1 }]);
  });

  it("re-pins and clears has-new when the user scrolls back to the bottom", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();
    await appendChild(); // sets data-has-new
    expect(box().getAttribute("data-has-new")).toBe("true");

    const pins: Array<{ pinned: boolean }> = [];
    box().addEventListener("stimeo--stick-to-bottom:pin", (e) =>
      pins.push((e as CustomEvent).detail),
    );
    setGeom(1100, 400, 700); // distance 0 → pinned
    box().dispatchEvent(new Event("scroll"));

    expect(box().getAttribute("data-pinned")).toBe("true");
    expect(box().hasAttribute("data-has-new")).toBe(false);
    expect(pins).toEqual([{ pinned: true }]);
  });

  it("jumps to the bottom and re-pins via the scrollToBottom action", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    const scrollTo = spyOnLandingScrollTo();
    await appendChild();
    const pins = recordPins();

    controller().scrollToBottom();
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "auto" });
    expect(box().hasAttribute("data-has-new")).toBe(false);
    expect(box().getAttribute("data-pinned")).toBe("true");
    expect(pins).toEqual([{ pinned: true }]);
  });

  it("stays unpinned when the jump cannot move the container", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned, and the stubbed geometry never moves
    await start();
    box().scrollTo = vi.fn();
    await appendChild();
    const pins = recordPins();

    controller().scrollToBottom();
    expect(box().scrollTo).toHaveBeenCalled();
    expect(box().hasAttribute("data-pinned")).toBe(false); // never reached, never claimed
    expect(pins).toEqual([]);

    // Still unpinned, so the next arrival raises the flag again instead of being
    // swallowed by a pinned state that would silently follow nothing.
    const news: Array<{ count: number }> = [];
    box().addEventListener("stimeo--stick-to-bottom:new", (e) =>
      news.push((e as CustomEvent).detail),
    );
    await appendChild();
    expect(box().getAttribute("data-has-new")).toBe("true");
    expect(news).toEqual([{ count: 1 }]);
  });

  it("defers re-pinning until a smooth jump lands", async () => {
    setup('data-stimeo--stick-to-bottom-behavior-value="smooth"');
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn(); // a smooth scroll is still in flight when the call returns
    await appendChild();
    const pins = recordPins();

    controller().scrollToBottom();
    expect(box().hasAttribute("data-has-new")).toBe(false); // the arrival is acknowledged
    expect(box().hasAttribute("data-pinned")).toBe(false); // but the container is not there yet
    expect(pins).toEqual([]);

    setGeom(1100, 400, 700); // the animation arrives at the bottom
    box().dispatchEvent(new Event("scroll"));
    expect(box().getAttribute("data-pinned")).toBe("true");
    expect(pins).toEqual([{ pinned: true }]);
  });

  it("forces instant behavior under reduced motion", async () => {
    setReducedMotion(true);
    setup('data-stimeo--stick-to-bottom-behavior-value="smooth"');
    setGeom(1000, 400, 600); // pinned
    await start();
    box().scrollTo = vi.fn();
    Object.defineProperty(box(), "scrollHeight", { configurable: true, value: 1100 });
    await appendChild();
    expect(box().scrollTo).toHaveBeenCalledWith({ top: 1100, behavior: "instant" });
  });

  it("stops observing and listening on disconnect", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();
    const el = box();
    const contentEl = content();
    el.remove();
    await tick();

    const news: number[] = [];
    el.addEventListener("stimeo--stick-to-bottom:new", () => news.push(1));
    contentEl.appendChild(document.createElement("li"));
    await tick();
    expect(news).toEqual([]); // observer severed
  });

  it("watches the container itself when no content target is declared", async () => {
    setupWithoutContentTarget();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();
    const news = recordNews();

    box().appendChild(document.createElement("li"));
    await tick();
    expect(box().getAttribute("data-has-new")).toBe("true");
    expect(news).toEqual([{ count: 1 }]);
  });

  it("ignores a mutation that added no element", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();
    const news = recordNews();

    content().appendChild(document.createTextNode("typing…"));
    content().removeChild(content().children[0] as Element);
    await tick();
    expect(box().hasAttribute("data-has-new")).toBe(false);
    expect(news).toEqual([]);
    expect(box().scrollTo).not.toHaveBeenCalled();
  });

  it("counts every element a single batch added", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();
    const news = recordNews();

    content().append(document.createElement("li"), document.createElement("li"));
    await tick();
    expect(news).toEqual([{ count: 2 }]);
  });

  it("reports the unpin transition too", async () => {
    setup();
    setGeom(1000, 400, 600); // pinned
    await start();
    const pins = recordPins();

    setGeom(1000, 400, 100); // the user scrolled up: distance 500 > 80
    box().dispatchEvent(new Event("scroll"));

    expect(box().hasAttribute("data-pinned")).toBe(false);
    expect(pins).toEqual([{ pinned: false }]);
  });

  it("degrades to flagging when there is no ResizeObserver to wait on", async () => {
    // Without one the held decision never arrives, so the container has to stay usable on
    // the unpinned side rather than throw or settle on a box it cannot measure.
    originalResizeObserver = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined;
    setup('data-stimeo--stick-to-bottom-pin-on-connect-value="true"');
    setGeom(0, 0, 0); // no box, so the deferred decision is the path taken
    spyOnLandingScrollTo();
    await start();

    const news = recordNews();
    await appendChild();
    expect(box().getAttribute("data-has-new")).toBe("true");
    expect(news).toEqual([{ count: 1 }]);
  });

  it("honors a threshold other than the default", async () => {
    setup('data-stimeo--stick-to-bottom-threshold-value="300"');
    setGeom(1000, 400, 400); // distance 200: outside the default 80, inside 300
    await start();
    expect(box().getAttribute("data-pinned")).toBe("true");
  });

  it("counts the threshold distance itself as pinned", async () => {
    setup('data-stimeo--stick-to-bottom-threshold-value="100"');
    setGeom(1000, 400, 500); // distance exactly 100
    await start();
    expect(box().getAttribute("data-pinned")).toBe("true");

    setGeom(1000, 400, 499); // distance 101: one past the threshold
    box().dispatchEvent(new Event("scroll"));
    expect(box().hasAttribute("data-pinned")).toBe(false);
  });

  it("re-derives pinned when the threshold changes at runtime", async () => {
    setup();
    setGeom(1000, 400, 100); // distance 500: unpinned at the default 80
    await start();
    const pins = recordPins();

    box().setAttribute("data-stimeo--stick-to-bottom-threshold-value", "600");
    await tick();

    expect(box().getAttribute("data-pinned")).toBe("true");
    expect(pins).toEqual([{ pinned: true }]);
  });

  it("falls back to the default when the threshold is not a readable number", async () => {
    setup('data-stimeo--stick-to-bottom-threshold-value="abc"');
    setGeom(1000, 400, 600); // distance 0: pinned under any usable threshold
    await start();
    expect(box().getAttribute("data-pinned")).toBe("true");
  });

  it("falls back to the default when the threshold is infinite", async () => {
    // `Infinity` reads as a number but not as a distance: it would hold the container
    // pinned wherever the reader scrolled to, taking the position the flag protects.
    setup('data-stimeo--stick-to-bottom-threshold-value="Infinity"');
    setGeom(1000, 400, 100); // distance 500: outside the default 80
    await start();
    expect(box().hasAttribute("data-pinned")).toBe(false);
  });

  it("falls back to the default when the threshold is negative", async () => {
    // No distance is ever below zero, so a negative one refuses to pin even at the
    // bottom — following would stop and every append would be flagged as new.
    setup('data-stimeo--stick-to-bottom-threshold-value="-10"');
    setGeom(1000, 400, 600); // distance 0
    await start();
    expect(box().getAttribute("data-pinned")).toBe("true");
  });

  it("pins only at the exact bottom when the threshold is zero", async () => {
    setup('data-stimeo--stick-to-bottom-threshold-value="0"');
    setGeom(1000, 400, 600); // distance exactly 0
    await start();
    expect(box().getAttribute("data-pinned")).toBe("true");

    setGeom(1000, 400, 599); // distance 1: past a zero threshold
    box().dispatchEvent(new Event("scroll"));
    expect(box().hasAttribute("data-pinned")).toBe(false);
  });

  it("moves the append watch to a content target swapped at runtime", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();

    const fresh = document.createElement("ul");
    fresh.setAttribute("data-stimeo--stick-to-bottom-target", "content");
    content().replaceWith(fresh);
    await tick();

    fresh.appendChild(document.createElement("li"));
    await tick();
    expect(box().getAttribute("data-has-new")).toBe("true");
  });

  it("moves the append watch onto a content target that arrives at runtime", async () => {
    setupWithoutContentTarget();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();
    const list = document.createElement("ul");
    list.setAttribute("data-stimeo--stick-to-bottom-target", "content");
    box().appendChild(list);
    controller().contentTargetConnected();
    await tick();
    const news = recordNews();

    // An append beside the list, on the container itself, goes unwatched…
    box().appendChild(document.createElement("p"));
    await tick();
    expect(news).toEqual([]);

    // …while an append to the list is followed.
    list.appendChild(document.createElement("li"));
    await tick();
    expect(news).toEqual([{ count: 1 }]);
  });

  it("moves the append watch back onto the container when the content target leaves", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();
    content().remove();
    controller().contentTargetDisconnected();
    await tick();
    const news = recordNews();

    box().appendChild(document.createElement("li"));
    await tick();
    expect(news).toEqual([{ count: 1 }]);
  });

  it("keeps an arrival in flight when the watch re-syncs to the same target", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    box().scrollTo = vi.fn();
    const news = recordNews();

    content().appendChild(document.createElement("li")); // queued, not yet delivered
    controller().contentTargetConnected(); // resolves to the target already held
    await tick();

    expect(news).toEqual([{ count: 1 }]);
  });

  it("skips the append watch when there is no MutationObserver", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    const original = globalThis.MutationObserver;
    const fresh = document.createElement("ul");
    fresh.setAttribute("data-stimeo--stick-to-bottom-target", "content");
    content().replaceWith(fresh);

    try {
      // Removed after start(): Stimulus needs one of its own to reach this controller.
      (globalThis as { MutationObserver?: unknown }).MutationObserver = undefined;
      expect(() => controller().contentTargetConnected()).not.toThrow();
    } finally {
      globalThis.MutationObserver = original;
    }
  });

  it("does not announce a pin before connect", async () => {
    setup();
    setGeom(1000, 400, 600); // pinned: connect reflects that state without a transition
    const pins = recordPins();

    await start();
    expect(box().getAttribute("data-pinned")).toBe("true");
    expect(pins).toEqual([]);
  });

  it("stops reacting to scroll after disconnect", async () => {
    setup();
    setGeom(1000, 400, 100); // unpinned
    await start();
    const el = box();
    el.remove();
    await tick();

    // Distance 0: a live controller would pin here.
    Object.defineProperty(el, "scrollTop", { configurable: true, value: 600 });
    el.dispatchEvent(new Event("scroll"));
    expect(el.hasAttribute("data-pinned")).toBe(false);
  });

  it("drops a stale has-new flag on connect even while unpinned", async () => {
    // The flag records an arrival this connection has not seen, and the restored DOM
    // carries no evidence of one.
    setup('data-has-new="true"');
    setGeom(1000, 400, 100); // distance 500 > 80 → not pinned
    await start();
    expect(box().hasAttribute("data-has-new")).toBe(false);
  });

  describe("a container connected without a box", () => {
    /** Connects with no layout, then hands the container one. */
    const connectUnlaidOut = async (attrs = "") => {
      stubResizeObserver();
      setup(attrs);
      setGeom(0, 0, 0); // display:none → every metric reads 0
      const scrollTo = spyOnLandingScrollTo();
      await start();
      return scrollTo;
    };

    it("does not claim to be at the bottom", async () => {
      await connectUnlaidOut();
      expect(box().hasAttribute("data-pinned")).toBe(false);
    });

    it("flags an append that arrives before layout", async () => {
      await connectUnlaidOut();
      const news = recordNews();

      await appendChild();
      expect(box().getAttribute("data-has-new")).toBe("true");
      expect(news).toEqual([{ count: 1 }]);
    });

    it("decides from the layout the user gets, leaving a top-anchored read alone", async () => {
      const scrollTo = await connectUnlaidOut();

      setGeom(1000, 400, 0); // revealed at the top of an overflowing box
      FakeResizeObserver.instances[0]?.trigger();

      expect(scrollTo).not.toHaveBeenCalled(); // no pinOnConnect: nothing jumps
      expect(box().hasAttribute("data-pinned")).toBe(false);
    });
  });

  /**
   * The has-new flag names a state; the `hasNew` target is the region declared for it —
   * the "new messages" affordance. Which side shows is a pure function of that state,
   * written wherever the flag moves, so an authored `hidden` never survives the first
   * reflection and a restored DOM cannot leave the region contradicting the flag.
   */
  describe("the region declared for the has-new flag", () => {
    const setupWithRegion = (regionAttrs = "", attrs = "") => {
      document.body.innerHTML = `
        <div id="box" data-controller="stimeo--stick-to-bottom" ${attrs}>
          <ul id="content" data-stimeo--stick-to-bottom-target="content"><li>1</li></ul>
          <button id="jump" type="button" ${regionAttrs}
                  data-stimeo--stick-to-bottom-target="hasNew"
                  data-action="stimeo--stick-to-bottom#scrollToBottom">New messages</button>
        </div>`;
    };
    const jump = () => query("#jump");

    it("hides a region authored visible when the connection records no arrival", async () => {
      setupWithRegion(); // no `hidden` authored, and the flag starts down
      setGeom(1000, 400, 100); // unpinned
      const news = recordNews();
      await start();

      expect(box().hasAttribute("data-has-new")).toBe(false);
      expect(jump().hidden).toBe(true);
      expect(news).toEqual([]); // normalizing a region announces no arrival
    });

    it("follows the flag in both directions", async () => {
      setupWithRegion("hidden");
      setGeom(1000, 400, 100); // unpinned: the append is flagged rather than followed
      await start();
      box().scrollTo = vi.fn();

      await appendChild();
      expect(box().getAttribute("data-has-new")).toBe("true");
      expect(jump().hidden).toBe(false);

      setGeom(1100, 400, 700); // the user scrolls back down: distance 0 → pinned
      box().dispatchEvent(new Event("scroll"));
      expect(box().hasAttribute("data-has-new")).toBe(false);
      expect(jump().hidden).toBe(true);
    });

    it("hides the region when a jump that never lands acknowledges the arrival", async () => {
      setupWithRegion("hidden");
      setGeom(1000, 400, 100); // unpinned, and the stubbed geometry never moves
      await start();
      box().scrollTo = vi.fn();
      await appendChild();
      expect(jump().hidden).toBe(false);

      controller().scrollToBottom();
      expect(box().hasAttribute("data-pinned")).toBe(false); // the container never arrived
      expect(jump().hidden).toBe(true); // the arrival is acknowledged all the same
    });

    it.each(["connected", "unloaded", "target removed"])(
      "chooses the retreat for the current owner of a shared jump button (%s)",
      async (state) => {
        setupWithRegion("hidden");
        setGeom(1000, 400, 100);
        await start();
        const following = document.createElement("button");
        const preferred = document.createElement("button");
        document.body.append(following, preferred);
        const beforeHide = vi.fn(() => preferred.focus());
        const cover = new StateRegions(
          { whenTrue: () => [jump()], beforeHide },
          leaseHost("cover"),
        );
        cover.reflect(box(), true);
        jump().focus();
        if (state === "unloaded") application.unload("stimeo--stick-to-bottom");
        if (state === "target removed")
          jump().removeAttribute("data-stimeo--stick-to-bottom-target");
        await tick();
        expect(document.activeElement).toBe(jump());
        cover.release(box());
        expect(jump().hidden).toBe(true);
        expect(document.activeElement).toBe(state === "connected" ? box() : preferred);
        expect(beforeHide).toHaveBeenCalledTimes(state === "connected" ? 0 : 1);
        following.focus();
        expect(box().hasAttribute("tabindex")).toBe(false);
      },
    );

    it("leaves focus on a covered button until releasing the cover hides it", async () => {
      setupWithRegion("hidden");
      setGeom(1000, 400, 100);
      await start();
      box().scrollTo = vi.fn();
      await appendChild();
      const cover = new StateRegions({ whenTrue: () => [jump()] }, leaseHost("cover"));
      cover.reflect(box(), true);
      jump().focus();
      const seen: HTMLElement["hidden"][] = [];
      box().addEventListener("focus", () => seen.push(jump().hidden));
      controller().scrollToBottom();
      expect(jump().hidden).toBe(false);
      expect(document.activeElement).toBe(jump());
      expect(seen).toEqual([]);
      cover.release(box());
      expect(seen).toEqual([false]);
      expect(jump().hidden).toBe(true);
      expect(document.activeElement).toBe(box());
    });

    it("moves focus without scrolling before hiding every region, then returns the loan", async () => {
      setupWithRegion("hidden");
      const other = jump().cloneNode(true) as HTMLElement;
      other.removeAttribute("id");
      box().append(other);
      setGeom(1000, 400, 100);
      await start();
      box().scrollTo = vi.fn();
      await appendChild();
      jump().focus();
      const focus = vi.spyOn(box(), "focus");
      const hidden: HTMLElement["hidden"][] = [];
      box().addEventListener("focus", () => hidden.push(jump().hidden, other.hidden));
      controller().scrollToBottom();

      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(hidden).toEqual([false, false]);
      expect(box().hasAttribute("data-has-new")).toBe(false);
      expect(jump().hidden).toBe(true);
      expect(other.hidden).toBe(true);
      expect(document.activeElement).toBe(box());
      expect(box().getAttribute("tabindex")).toBe("-1");
      box().blur();
      expect(box().hasAttribute("tabindex")).toBe(false);
    });

    it.each(["0", "-1", "3"])(
      "leaves the log's authored tabindex=%s alone on pin",
      async (index) => {
        setupWithRegion("hidden", `tabindex="${index}"`);
        setGeom(1000, 400, 100);
        await start();
        await appendChild();
        jump().focus();
        setGeom(1100, 400, 700);
        box().dispatchEvent(new Event("scroll"));
        expect(jump().hidden).toBe(true);
        expect(document.activeElement).toBe(box());
        expect(box().getAttribute("tabindex")).toBe(index);
        expect(box().hasAttribute("data-stimeo--stick-to-bottom-tabindex-loan")).toBe(false);
        box().blur();
        expect(box().getAttribute("tabindex")).toBe(index);
      },
    );

    it("drops its loan on disconnect, keeping an override made while the log held focus", async () => {
      setupWithRegion("hidden");
      setGeom(1000, 400, 100);
      await start();
      box().scrollTo = vi.fn();
      await appendChild();
      jump().focus();
      controller().scrollToBottom();
      expect(box().getAttribute("tabindex")).toBe("-1");
      box().tabIndex = 0;
      controller().disconnect();
      expect(box().getAttribute("tabindex")).toBe("0");
      expect(box().hasAttribute("data-stimeo--stick-to-bottom-tabindex-loan")).toBe(false);
    });

    it("reclaims a saved loan without moving focus outside the region", async () => {
      setupWithRegion("", 'tabindex="-1" data-stimeo--stick-to-bottom-tabindex-loan="-1"');
      const other = document.createElement("button");
      box().append(other);
      other.focus();
      await start();
      expect(jump().hidden).toBe(true);
      expect(document.activeElement).toBe(other);
      expect(box().hasAttribute("tabindex")).toBe(false);
    });

    it("returns a loan immediately if the log cannot take focus", async () => {
      setupWithRegion();
      jump().focus();
      const focus = vi.spyOn(box(), "focus").mockImplementation(() => {});
      await start();
      expect(focus).toHaveBeenCalledOnce();
      expect(box().hasAttribute("tabindex")).toBe(false);
      expect(jump().hidden).toBe(true);
    });

    it("moves focus for a newly declared region before hiding it", async () => {
      setupWithRegion();
      jump().removeAttribute("data-stimeo--stick-to-bottom-target");
      await start();
      jump().focus();
      jump().setAttribute("data-stimeo--stick-to-bottom-target", "hasNew");
      await tick();
      expect(document.activeElement).toBe(box());
      expect(jump().hidden).toBe(true);
    });

    it("syncs a region that arrives while the flag is already up", async () => {
      setup(); // the markup declares no region yet
      setGeom(1000, 400, 100); // unpinned
      await start();
      box().scrollTo = vi.fn();
      await appendChild();
      expect(box().getAttribute("data-has-new")).toBe("true");

      const late = document.createElement("button");
      late.type = "button";
      late.hidden = true;
      late.textContent = "New messages";
      late.setAttribute("data-stimeo--stick-to-bottom-target", "hasNew");
      box().appendChild(late);
      await tick();

      expect(late.hidden).toBe(false);
    });

    it("hides a region that arrives while no arrival is pending", async () => {
      setup(); // the markup declares no region yet
      setGeom(1000, 400, 100); // unpinned, and nothing has arrived to flag
      await start();
      box().scrollTo = vi.fn();
      expect(box().hasAttribute("data-has-new")).toBe(false);

      const late = document.createElement("button");
      late.type = "button";
      late.textContent = "New messages"; // authored visible
      late.setAttribute("data-stimeo--stick-to-bottom-target", "hasNew");
      box().appendChild(late);
      await tick();

      expect(late.hidden).toBe(true);
    });

    it("leaves a region attached before connect to the connect-time normalization", async () => {
      // Stimulus attaches targets before connect(), and a container that leaves the
      // document and comes back keeps its controller: the flag there still reads the
      // arrival of the connection that ended. The region is settled once, by the
      // normalization that drops it, rather than written to the flagged side first.
      setupWithRegion("hidden");
      setGeom(1000, 400, 100); // unpinned: the append is flagged rather than followed
      await start();
      box().scrollTo = vi.fn();
      await appendChild();
      const el = box();
      const region = jump();
      expect(region.hidden).toBe(false); // the flag is up

      const parent = el.parentElement as HTMLElement;
      el.remove();
      await tick();
      region.hidden = true; // the subtree returns authored the way the markup declares

      let writes = 0;
      const observer = new MutationObserver((records) => {
        writes += records.length;
      });
      observer.observe(region, { attributes: true, attributeFilter: ["hidden"] });
      parent.appendChild(el);
      await tick();
      observer.disconnect();

      expect(box().hasAttribute("data-has-new")).toBe(false); // the flag is dropped
      expect(region.hidden).toBe(true);
      expect(writes).toBe(0); // settled already, so hidden never moved on the way in
    });
  });

  it("has no a11y violations", async () => {
    setup();
    await start();
    await expectNoA11yViolations(box());
  });
});
