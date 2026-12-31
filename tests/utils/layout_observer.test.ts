import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutObserver } from "../../src/utils/layout_observer";
import { FakeResizeObserver } from "../helpers/resize_observer";
import { separateCopy } from "../helpers/separate_copy";

/*
 * Unit tests for `LayoutObserver`. A fake `ResizeObserver` keeps the
 * element-resize path deterministic (happy-dom does not synthesize real resize
 * notifications), while the viewport path is driven by dispatching `resize`.
 */

describe("LayoutObserver", () => {
  /** Every observer a test made, so none leaves an element in the page's registry. */
  const made: LayoutObserver[] = [];

  beforeEach(() => {
    FakeResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  });

  afterEach(() => {
    for (const observer of made.splice(0)) observer.disconnect();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  /** Resolves once the frame callbacks queued before it have run. */
  const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  /** Holds the microtasks queued from now on, and says what each one throws at the page. */
  const capturePageErrors = () => {
    const queued: (() => void)[] = [];
    vi.stubGlobal("queueMicrotask", (run: () => void) => queued.push(run));
    return () =>
      queued.map((run) => {
        try {
          run();
        } catch (error) {
          return error instanceof Error ? error.message : error;
        }
        return null;
      });
  };

  const makeObserver = (callback: () => void) => {
    const observer = new LayoutObserver(callback);
    made.push(observer);
    return observer;
  };

  describe("viewport", () => {
    it("invokes the callback on window resize", () => {
      const spy = vi.fn();
      const observer = new LayoutObserver(spy);
      observer.observeViewport();

      window.dispatchEvent(new Event("resize"));
      expect(spy).toHaveBeenCalledTimes(1);
      observer.disconnect();
    });

    it("registers the viewport listener only once", () => {
      const spy = vi.fn();
      const observer = new LayoutObserver(spy);
      observer.observeViewport();
      observer.observeViewport();

      window.dispatchEvent(new Event("resize"));
      expect(spy).toHaveBeenCalledTimes(1);
      observer.disconnect();
    });

    it("stops invoking the callback after disconnect", () => {
      const spy = vi.fn();
      const observer = new LayoutObserver(spy);
      observer.observeViewport();
      observer.disconnect();

      window.dispatchEvent(new Event("resize"));
      expect(spy).not.toHaveBeenCalled();
    });

    it("unobserveViewport removes only the viewport listener", () => {
      const spy = vi.fn();
      const observer = new LayoutObserver(spy);
      observer.observeViewport();
      observer.unobserveViewport();

      window.dispatchEvent(new Event("resize"));
      expect(spy).not.toHaveBeenCalled();
    });

    it("unobserveViewport leaves element resize observation active", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const element = document.createElement("div");
      observer.observe(element);
      observer.observeViewport();
      observer.unobserveViewport();

      window.dispatchEvent(new Event("resize"));
      expect(spy).not.toHaveBeenCalled();
      FakeResizeObserver.instances[0]?.trigger(element);
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  describe("element resize", () => {
    it("observes an element and invokes the callback on resize", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const element = document.createElement("div");

      observer.observe(element);
      const ro = FakeResizeObserver.instances[0];
      expect(ro?.observed.has(element)).toBe(true);

      ro?.trigger();
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("reuses a single ResizeObserver for multiple elements", () => {
      const observer = makeObserver(vi.fn());
      observer.observe(document.createElement("div"));
      observer.observe(document.createElement("div"));

      expect(FakeResizeObserver.instances).toHaveLength(1);
    });

    it("unobserve stops watching a single element", () => {
      const observer = makeObserver(vi.fn());
      const element = document.createElement("div");
      observer.observe(element);
      observer.unobserve(element);

      expect(FakeResizeObserver.instances[0]?.observed.has(element)).toBe(false);
    });

    it("unobserve leaves callbacks active for other observed elements", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const removed = document.createElement("div");
      const remaining = document.createElement("div");
      observer.observe(removed);
      observer.observe(remaining);
      observer.unobserve(removed);

      const ro = FakeResizeObserver.instances[0];
      ro?.trigger(removed);
      expect(spy).not.toHaveBeenCalled();
      ro?.trigger(remaining);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("disconnect tears down the ResizeObserver", () => {
      const observer = makeObserver(vi.fn());
      observer.observe(document.createElement("div"));
      observer.disconnect();

      expect(FakeResizeObserver.instances[0]?.disconnected).toBe(true);
    });

    it("creates a fresh ResizeObserver after disconnect (reconnect)", () => {
      const observer = makeObserver(vi.fn());
      observer.observe(document.createElement("div"));
      observer.disconnect();
      observer.observe(document.createElement("div"));

      expect(FakeResizeObserver.instances).toHaveLength(2);
      expect(FakeResizeObserver.instances[1]?.disconnected).toBe(false);
    });

    it("no-ops when no ResizeObserver implementation is available", () => {
      const original = globalThis.ResizeObserver;
      // @ts-expect-error deliberately removing the global for this assertion
      globalThis.ResizeObserver = undefined;
      try {
        const bare = new LayoutObserver(vi.fn());
        expect(() => bare.observe(document.createElement("div"))).not.toThrow();
        expect(() => bare.disconnect()).not.toThrow();
      } finally {
        globalThis.ResizeObserver = original;
      }
    });
  });

  describe("what the callback writes", () => {
    const small = { width: 100, height: 20 };
    const tall = { width: 100, height: 44 };

    /** One observed element whose observer the test drives, with the callback spied on. */
    const watch = (callback: () => void = () => {}) => {
      const spy = vi.fn(callback);
      const observer = makeObserver(spy);
      const element = document.createElement("div");
      observer.observe(element);
      const ro = FakeResizeObserver.instances.at(-1);
      if (!ro) throw new Error("Expected a ResizeObserver");
      return { spy, observer, element, ro };
    };

    it("holds no observation while the callback runs, and restores it on the next frame", async () => {
      const during: boolean[] = [];
      const { ro, element, spy } = watch(() => during.push(ro.observed.has(element)));

      ro.deliver([element, small]);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(during).toEqual([false]);
      await Promise.resolve();
      expect(ro.observed.has(element)).toBe(false);

      await nextFrame();
      expect(ro.observed.has(element)).toBe(true);
    });

    it("drops every element it observes, not only the reported one", async () => {
      const { ro, element, observer } = watch();
      const sibling = document.createElement("div");
      observer.observe(sibling);

      ro.deliver([element, small]);
      expect(ro.observed.size).toBe(0);

      await nextFrame();
      expect([...ro.observed]).toEqual([element, sibling]);
    });

    it("stays silent when the restored observation repeats the reported size", async () => {
      const { ro, element, spy } = watch();
      ro.deliver([element, small]);
      await nextFrame();

      ro.deliver([element, small]);
      expect(spy).toHaveBeenCalledTimes(1);
      // The silent delivery drops nothing, so no further frame is asked for.
      expect(ro.observed.has(element)).toBe(true);
      await nextFrame();
      expect(ro.observeCalls).toEqual([element, element]);
    });

    it("reports the size the callback left behind once, on the restored observation", async () => {
      const { ro, element, spy } = watch();
      ro.deliver([element, small]);
      await nextFrame();
      ro.deliver([element, tall]);
      expect(spy).toHaveBeenCalledTimes(2);
      await nextFrame();
      ro.deliver([element, tall]);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["width", { width: 101, height: 20 }],
      ["height", { width: 100, height: 21 }],
    ])("reports a change of the %s alone", async (_axis, size) => {
      const { ro, element, spy } = watch();
      ro.deliver([element, small]);
      await nextFrame();
      ro.deliver([element, size]);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("reports a box that collapses and comes back at its former size", async () => {
      const { ro, element, spy } = watch();
      for (const size of [small, { width: 0, height: 0 }, small]) {
        ro.deliver([element, size]);
        await nextFrame();
      }
      expect(spy).toHaveBeenCalledTimes(3);
    });

    it("reports the first size of a collapsed box", () => {
      const { ro, element, spy } = watch();
      ro.deliver([element, { width: 0, height: 0 }]);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("reports once when only one of several restored elements changed", async () => {
      const { ro, element, observer, spy } = watch();
      const sibling = document.createElement("div");
      observer.observe(sibling);
      ro.deliver([element, small], [sibling, small]);
      expect(spy).toHaveBeenCalledTimes(1);
      await nextFrame();
      ro.deliver([element, small], [sibling, tall]);
      expect(spy).toHaveBeenCalledTimes(2);
      await nextFrame();
      ro.deliver([element, small], [sibling, tall]);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("waits for the next frame with an element added while the observation is dropped", async () => {
      const added = document.createElement("div");
      const { ro, element, observer, spy } = watch(() => observer.observe(added));
      ro.deliver([element, small]);
      expect(ro.observeCalls).toEqual([element]);

      await nextFrame();
      expect([...ro.observed]).toEqual([element, added]);
      ro.deliver([element, small], [added, small]);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("keeps the reported size of an element that is observed again without being released", async () => {
      const { ro, element, observer, spy } = watch();
      ro.deliver([element, small]);
      observer.observe(element);
      await nextFrame();
      ro.deliver([element, small]);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("forgets the reported size of a released element", async () => {
      const { ro, element, observer, spy } = watch();
      observer.observe(document.createElement("div"));
      ro.deliver([element, small]);
      observer.unobserve(element);
      await nextFrame();
      expect(ro.observed.has(element)).toBe(false);

      observer.observe(element);
      expect(ro.observed.has(element)).toBe(true);
      ro.deliver([element, small]);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("ignores a delivery that still names a released element", async () => {
      const { ro, element, observer, spy } = watch();
      observer.unobserve(element);
      ro.deliver([element, small]);
      await nextFrame();
      expect(spy).not.toHaveBeenCalled();
      expect(ro.observed.has(element)).toBe(false);
    });

    it("restores nothing after a disconnect, from outside or from the callback", async () => {
      const { ro, element, observer } = watch();
      ro.deliver([element, small]);
      observer.disconnect();
      await nextFrame();
      expect(ro.observed.size).toBe(0);

      const inner = watch(() => inner.observer.disconnect());
      inner.ro.deliver([inner.element, small]);
      await nextFrame();
      expect(inner.ro.observed.size).toBe(0);
      expect(FakeResizeObserver.instances).toHaveLength(2);
    });

    it("observes at once, and once, after a disconnect that interrupted a dropped observation", async () => {
      const { ro, element, observer } = watch();
      ro.deliver([element, small]);
      observer.disconnect();
      observer.observe(element);
      const next = FakeResizeObserver.instances.at(-1);
      expect(next?.observed.has(element)).toBe(true);
      await nextFrame();
      expect(next?.observeCalls).toEqual([element]);
    });

    it("restores the observation when the callback throws", async () => {
      const errors = capturePageErrors();
      const { ro, element } = watch(() => {
        throw new Error("consumer failed");
      });
      ro.deliver([element, small]);
      expect(errors()).toEqual(["consumer failed"]);
      await nextFrame();
      expect(ro.observed.has(element)).toBe(true);
    });

    it("keeps reporting the viewport and loads while the observation is dropped", () => {
      const { ro, element, observer, spy } = watch();
      const image = document.createElement("img");
      element.append(image);
      document.body.append(element);
      observer.observeViewport();
      observer.observeDescendantLoads(element);
      ro.deliver([element, small]);

      window.dispatchEvent(new Event("resize"));
      image.dispatchEvent(new Event("load"));
      expect(spy).toHaveBeenCalledTimes(3);
      observer.disconnect();
    });
  });

  describe("several observers on one page", () => {
    const small = { width: 100, height: 20 };
    const tall = { width: 100, height: 44 };
    const wide = { width: 200, height: 20 };

    /** An outer element holding an inner one, each watched by an observer of its own. */
    const nested = (onInner: () => void = () => {}) => {
      const outer = document.createElement("div");
      const inner = outer.appendChild(document.createElement("div"));
      const reports = { outer: vi.fn(), inner: vi.fn(onInner) };
      const observers = { outer: makeObserver(reports.outer), inner: makeObserver(reports.inner) };
      observers.outer.observe(outer);
      observers.inner.observe(inner);
      const [ro] = FakeResizeObserver.instances;
      if (!ro) throw new Error("Expected a ResizeObserver");
      return { ro, outer, inner, reports, observers };
    };

    it("shares one ResizeObserver, also with another copy of the module", async () => {
      const other = await separateCopy(() => import("../../src/utils/layout_observer"));
      expect(other.LayoutObserver).not.toBe(LayoutObserver);
      const { ro, inner } = nested();
      const element = document.createElement("div");
      const spy = vi.fn();
      const observer = new other.LayoutObserver(spy);
      observer.observe(element);
      expect(FakeResizeObserver.instances).toEqual([ro]);

      ro.deliver([element, small]);
      expect(spy).toHaveBeenCalledTimes(1);
      expect([...ro.observed]).toEqual([inner]);
      observer.disconnect();
      await nextFrame();
      expect(ro.observed.size).toBe(2);
    });

    it("drops the outer element while the observer of an inner one answers", async () => {
      const during: boolean[] = [];
      const { ro, outer, inner, reports } = nested(() => during.push(ro.observed.has(outer)));
      ro.deliver([outer, small], [inner, small]);
      await nextFrame();
      during.length = 0;

      ro.deliver([inner, wide]);
      expect(during).toEqual([false]);
      expect(reports.outer).toHaveBeenCalledTimes(1);

      await nextFrame();
      ro.deliver([outer, tall], [inner, wide]);
      expect(reports.outer).toHaveBeenCalledTimes(2);
      expect(reports.inner).toHaveBeenCalledTimes(2);
    });

    it("reports a deeper element in the frame that reported the outer one", () => {
      const { ro, outer, inner, reports } = nested();
      ro.deliver([outer, small]);
      expect([...ro.observed]).toEqual([inner]);
      ro.deliver([inner, small]);
      expect(reports.inner).toHaveBeenCalledTimes(1);
      expect(ro.observed.size).toBe(0);
    });

    it("keeps every element deeper than the shallowest delivered one observed, and no other", () => {
      const page = document.createElement("div");
      page.innerHTML = `
        <section id="level"></section>
        <section id="reported"><p id="inside"></p></section>
        <section><p id="beside"><b id="reported-deeper"></b></p></section>`;
      const at = (id: string) => page.querySelector(`#${id}`) as Element;
      const observer = makeObserver(() => {});
      const names = ["level", "reported", "inside", "beside", "reported-deeper"];
      for (const element of [page, ...names.map(at)]) observer.observe(element);
      const [ro] = FakeResizeObserver.instances;

      ro?.deliver([at("reported-deeper"), small], [at("reported"), small]);
      const kept = Array.from(ro?.observed ?? [], (element) => element.id);
      expect(kept).toEqual(["inside", "beside", "reported-deeper"]);
    });

    it("measures how deep an element is in the flattened tree", () => {
      document.body.innerHTML = `
        <section><p id="reported"></p></section>
        <article id="host"><p id="slotted"></p></article>`;
      const at = (id: string) => document.querySelector(`#${id}`) as Element;
      const root = at("host").attachShadow({ mode: "open" });
      root.innerHTML = '<div id="level"><i id="below"></i><slot></slot></div>';
      // happy-dom assigns nothing to a slot.
      Object.defineProperty(at("slotted"), "assignedSlot", { value: root.querySelector("slot") });
      const observer = makeObserver(() => {});
      const inShadow = root.querySelectorAll("div, i");
      for (const element of [at("reported"), at("slotted"), ...inShadow]) observer.observe(element);
      const [ro] = FakeResizeObserver.instances;

      ro?.deliver([at("reported"), small]);
      const kept = Array.from(ro?.observed ?? [], (element) => element.id);
      expect(kept).toEqual(["slotted", "below"]);
    });

    it("reports the delivery that also names a link taken off the page", () => {
      const link = document.createElement("a");
      link.href = "https://example.com/";
      const element = document.body.appendChild(document.createElement("div"));
      const spy = vi.fn();
      const observer = makeObserver(spy);
      observer.observe(link);
      observer.observe(element);

      FakeResizeObserver.instances[0]?.deliver([link, small], [element, small]);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("gives a second observer of an element its first report without repeating the other's", async () => {
      const { ro, inner, reports } = nested();
      ro.deliver([inner, small]);
      await nextFrame();
      const calls = ro.observeCalls.length;

      const late = vi.fn();
      makeObserver(late).observe(inner);
      // An element that stays observed delivers nothing, so the observation starts afresh.
      expect(ro.observeCalls.slice(calls)).toEqual([inner]);
      expect(ro.unobserveCalls.at(-1)).toBe(inner);
      ro.deliver([inner, small]);
      expect(late).toHaveBeenCalledTimes(1);
      expect(reports.inner).toHaveBeenCalledTimes(1);
    });

    it("starts a kept observation afresh for an observer that joined before the restore", async () => {
      const { ro, outer, inner } = nested();
      ro.deliver([outer, small]);
      const late = vi.fn();
      makeObserver(late).observe(inner);
      expect(ro.unobserveCalls).toEqual([outer, inner, outer]);
      await nextFrame();
      expect(ro.unobserveCalls.slice(-2)).toEqual([outer, inner]);
      expect([...ro.observed]).toEqual([outer, inner]);
    });

    it("keeps an element observed until its last observer lets go", () => {
      const { ro, inner, observers } = nested();
      const other = makeObserver(vi.fn());
      other.observe(inner);
      observers.inner.disconnect();
      expect(ro.observed.has(inner)).toBe(true);
      other.unobserve(inner);
      expect(ro.observed.has(inner)).toBe(false);
      expect(ro.disconnected).toBe(false);
    });

    it("leaves another observer's element alone when asked to release it", () => {
      const { ro, inner, observers } = nested();
      observers.outer.unobserve(inner);
      expect(ro.observed.has(inner)).toBe(true);
    });

    it("releases the ResizeObserver and the pending frame with the last element", async () => {
      const { ro, outer, observers } = nested();
      ro.deliver([outer, small]);
      observers.outer.disconnect();
      expect(ro.disconnected).toBe(false);
      observers.inner.disconnect();
      expect(ro.disconnected).toBe(true);
      const calls = ro.observeCalls.length;
      await nextFrame();
      expect(ro.observeCalls).toHaveLength(calls);
      expect(FakeResizeObserver.instances).toEqual([ro]);
    });

    it("reports to the others when one callback throws, and every error to the page", async () => {
      const errors = capturePageErrors();
      const { ro, outer, inner, reports } = nested(() => {
        throw new Error("inner failed");
      });
      reports.outer.mockImplementation(() => {
        throw new Error("outer failed");
      });
      ro.deliver([outer, small], [inner, small]);
      expect(reports.inner).toHaveBeenCalledTimes(1);
      expect(errors()).toEqual(["outer failed", "inner failed"]);
      await nextFrame();
      expect(ro.observed.size).toBe(2);
    });

    it("does not report to an observer that another callback disconnected", () => {
      const { ro, outer, inner, reports, observers } = nested();
      reports.outer.mockImplementation(() => observers.inner.disconnect());
      ro.deliver([outer, small], [inner, small]);
      expect(reports.outer).toHaveBeenCalledTimes(1);
      expect(reports.inner).not.toHaveBeenCalled();
    });

    it("reports once to an observer of several resized elements", () => {
      const { ro, outer, inner } = nested();
      const both = vi.fn();
      const observer = makeObserver(both);
      observer.observe(outer);
      observer.observe(inner);
      ro.deliver([outer, small], [inner, small]);
      expect(both).toHaveBeenCalledTimes(1);
    });
  });

  describe("descendant loads", () => {
    /** A container holding one image, both attached so events propagate for real. */
    const container = (id: string): { root: HTMLElement; image: HTMLElement } => {
      const root = document.createElement("div");
      root.id = id;
      const image = document.createElement("img");
      root.append(image);
      document.body.append(root);
      return { root, image };
    };

    /** `load` does not bubble, which is the whole reason the listener is a capture one. */
    const fireLoad = (element: HTMLElement): void => {
      element.dispatchEvent(new Event("load"));
    };

    it("reports a load from a descendant", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const { root, image } = container("content");

      observer.observeDescendantLoads(root);
      fireLoad(image);

      expect(spy).toHaveBeenCalledTimes(1);
      observer.disconnect();
    });

    it("ignores a load outside the container", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const { root } = container("content");
      const { image: outside } = container("elsewhere");

      observer.observeDescendantLoads(root);
      fireLoad(outside);

      expect(spy).not.toHaveBeenCalled();
      observer.disconnect();
    });

    it("moves the observation, leaving the container it let go inert", () => {
      // The release lives here because the consumer never names it: pointing at
      // the new container is the only thing a swapped target has to do.
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const first = container("first");
      const second = container("second");

      observer.observeDescendantLoads(first.root);
      observer.observeDescendantLoads(second.root);
      fireLoad(first.image);
      expect(spy).not.toHaveBeenCalled();

      fireLoad(second.image);
      expect(spy).toHaveBeenCalledTimes(1);
      observer.disconnect();
    });

    it("reports once when the same container is named again", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const { root, image } = container("content");

      observer.observeDescendantLoads(root);
      observer.observeDescendantLoads(root);
      fireLoad(image);

      expect(spy).toHaveBeenCalledTimes(1);
      observer.disconnect();
    });

    it("stops reporting after unobserveDescendantLoads, which is safe to call unarmed", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const { root, image } = container("content");

      expect(() => observer.unobserveDescendantLoads()).not.toThrow();
      observer.observeDescendantLoads(root);
      observer.unobserveDescendantLoads();
      observer.unobserveDescendantLoads();
      fireLoad(image);

      expect(spy).not.toHaveBeenCalled();
      observer.disconnect();
    });

    it("leaves element and viewport observation alone", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const element = document.createElement("div");
      const { root } = container("content");
      observer.observe(element);
      observer.observeViewport();
      observer.observeDescendantLoads(root);

      observer.unobserveDescendantLoads();

      FakeResizeObserver.instances[0]?.trigger(element);
      window.dispatchEvent(new Event("resize"));
      expect(spy).toHaveBeenCalledTimes(2);
      observer.disconnect();
    });
  });

  describe("combined teardown", () => {
    it("disconnect releases both element and viewport observation", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      observer.observe(document.createElement("div"));
      observer.observeViewport();

      observer.disconnect();

      const ro = FakeResizeObserver.instances[0];
      expect(ro?.disconnected).toBe(true);
      window.dispatchEvent(new Event("resize"));
      expect(spy).not.toHaveBeenCalled();
    });

    it("is safe to disconnect twice", () => {
      const observer = makeObserver(vi.fn());
      observer.observe(document.createElement("div"));
      observer.observeViewport();

      observer.disconnect();
      expect(() => observer.disconnect()).not.toThrow();
    });

    it("disconnect releases descendant loads, and they can be observed again", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      const root = document.createElement("div");
      const image = document.createElement("img");
      root.append(image);
      document.body.append(root);
      observer.observeDescendantLoads(root);

      observer.disconnect();
      image.dispatchEvent(new Event("load"));
      expect(spy).not.toHaveBeenCalled();

      observer.observeDescendantLoads(root);
      image.dispatchEvent(new Event("load"));
      expect(spy).toHaveBeenCalledTimes(1);
      observer.disconnect();
    });

    it("can re-observe the viewport after disconnect", () => {
      const spy = vi.fn();
      const observer = makeObserver(spy);
      observer.observeViewport();
      observer.disconnect();

      observer.observeViewport();
      window.dispatchEvent(new Event("resize"));
      expect(spy).toHaveBeenCalledTimes(1);
      observer.disconnect();
    });
  });
});
