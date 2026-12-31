import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HighlightController } from "../src/controllers/highlight_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { flushMicrotasks, installRecyclingTimers, tick } from "./helpers/timing";

/*
 * Behavioral tests for `HighlightController`, driven by a mocked clock: the
 * self-highlight on connect, the timed removal, the start / end events, container
 * mode highlighting added children via a MutationObserver, reduced-motion
 * suppression, and observer / timer teardown.
 */

let originalMatchMedia: typeof window.matchMedia;

/** Installs a matchMedia whose reduce-motion result is `reduce`. */
const setReducedMotion = (reduce: boolean) => {
  window.matchMedia = ((queryString: string) => ({
    media: queryString,
    matches: reduce && queryString.includes("prefers-reduced-motion"),
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
};

describe("HighlightController", () => {
  let application: Application | undefined;

  const mount = async (html: string) => {
    document.body.innerHTML = html;
    application = Application.start();
    application.register("stimeo--highlight", HighlightController);
    await vi.advanceTimersByTimeAsync(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    originalMatchMedia = window.matchMedia;
    setReducedMotion(false);
  });

  afterEach(() => {
    // A case that only reads a static declaration never mounts, so the teardown is
    // conditional; clearing the reference afterwards keeps each case from inheriting
    // an Application an earlier one started.
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    vi.useRealTimers();
    window.matchMedia = originalMatchMedia;
    document.body.innerHTML = "";
  });

  const root = () => query("[data-controller='stimeo--highlight']");
  const flush = () => vi.advanceTimersByTimeAsync(0);

  it("flags the element on connect and removes it after the default duration", async () => {
    await mount('<li data-controller="stimeo--highlight">New</li>');
    expect(root().getAttribute("data-highlight")).toBe("true");

    vi.advanceTimersByTime(1499);
    expect(root().hasAttribute("data-highlight")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(root().hasAttribute("data-highlight")).toBe(false);
  });

  it("honors a custom duration", async () => {
    await mount(
      '<li data-controller="stimeo--highlight" data-stimeo--highlight-duration-value="500">x</li>',
    );
    vi.advanceTimersByTime(499);
    expect(root().hasAttribute("data-highlight")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(root().hasAttribute("data-highlight")).toBe(false);
  });

  it("dispatches start then end carrying the highlighted element", async () => {
    // Container mode so a listener can be attached before the highlight begins.
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"></ul>',
    );
    const events: Array<{ type: string; detail: unknown; target: EventTarget | null }> = [];
    for (const type of ["start", "end"] as const) {
      root().addEventListener(`stimeo--highlight:${type}`, (e) => {
        events.push({ type, detail: (e as CustomEvent).detail, target: e.target });
      });
    }
    const li = document.createElement("li");
    root().appendChild(li);
    await flush();
    // `detail` is compared whole, so an extra key would fail; `target` pins the
    // highlighted child as the dispatch origin rather than the container.
    expect(events).toEqual([{ type: "start", detail: { element: li }, target: li }]);

    vi.advanceTimersByTime(1500);
    expect(events).toEqual([
      { type: "start", detail: { element: li }, target: li },
      { type: "end", detail: { element: li }, target: li },
    ]);
  });

  it("highlights every child of a single multi-node mutation record", async () => {
    // happy-dom emits one record per inserted node, while browsers batch a multi-node
    // insert — `append(a, b)`, or the fragment a Turbo Stream append inserts — into one
    // record whose `addedNodes` holds them all. Drive the callback with that shape so
    // the loop over `addedNodes` is exercised.
    const nativeObserver = window.MutationObserver;
    let deliver: MutationCallback | undefined;
    class CapturingObserver {
      constructor(callback: MutationCallback) {
        deliver = callback;
      }
      observe(): void {}
      disconnect(): void {}
      takeRecords(): MutationRecord[] {
        return [];
      }
    }
    window.MutationObserver = CapturingObserver as unknown as typeof MutationObserver;
    try {
      await mount(
        '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"></ul>',
      );
      const a = document.createElement("li");
      const b = document.createElement("li");
      deliver?.([{ addedNodes: [a, b] } as unknown as MutationRecord], {} as MutationObserver);
      expect(a.getAttribute("data-highlight")).toBe("true");
      expect(b.getAttribute("data-highlight")).toBe("true");
    } finally {
      window.MutationObserver = nativeObserver;
    }
  });

  it("highlights children added in container mode but not the container", async () => {
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"></ul>',
    );
    expect(root().hasAttribute("data-highlight")).toBe(false);

    const li = document.createElement("li");
    root().appendChild(li);
    await flush();
    expect(li.getAttribute("data-highlight")).toBe("true");
    expect(root().hasAttribute("data-highlight")).toBe(false);

    vi.advanceTimersByTime(1500);
    expect(li.hasAttribute("data-highlight")).toBe(false);
  });

  it("highlights each of several children added at once", async () => {
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"></ul>',
    );
    const a = document.createElement("li");
    const b = document.createElement("li");
    root().append(a, b);
    await flush();
    expect(a.getAttribute("data-highlight")).toBe("true");
    expect(b.getAttribute("data-highlight")).toBe("true");
  });

  it("watches only its direct children, not deeper descendants", async () => {
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true">' +
        '<li id="row">a</li></ul>',
    );
    // Content added *inside* an existing row is not a child of the container.
    const span = document.createElement("span");
    query("#row").appendChild(span);
    await flush();
    expect(span.hasAttribute("data-highlight")).toBe(false);

    // A direct child added right after still is one.
    const li = document.createElement("li");
    root().appendChild(li);
    await flush();
    expect(li.getAttribute("data-highlight")).toBe("true");
  });

  it("gives a re-inserted child the full duration again", async () => {
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"></ul>',
    );
    const a = document.createElement("li");
    const b = document.createElement("li");
    root().append(a, b);
    await flush();

    // Reordering re-inserts the node, which the observer reports as an addition.
    vi.advanceTimersByTime(1000);
    root().appendChild(a);
    await flush();
    expect(a.getAttribute("data-highlight")).toBe("true");

    // Past the first highlight's deadline: only the second one owns the hook now.
    vi.advanceTimersByTime(1000);
    expect(a.getAttribute("data-highlight")).toBe("true");
    vi.advanceTimersByTime(500);
    expect(a.hasAttribute("data-highlight")).toBe(false);
  });

  it("emits end once per element when a child is re-inserted mid-highlight", async () => {
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"></ul>',
    );
    const seen: string[] = [];
    for (const type of ["start", "end"] as const) {
      root().addEventListener(`stimeo--highlight:${type}`, (e) => {
        seen.push(`${type}:${(e as CustomEvent).detail.element.id}`);
      });
    }
    const a = document.createElement("li");
    a.id = "a";
    const b = document.createElement("li");
    b.id = "b";
    root().append(a, b);
    await flush();

    vi.advanceTimersByTime(1000);
    root().appendChild(a);
    await flush();
    vi.advanceTimersByTime(2000);

    // Two highlights of `a`, but its hook is removed once: starting the second
    // releases the first timer, so only the timer that owns the current emphasis
    // reports its `end`.
    expect(seen.filter((e) => e === "end:a")).toEqual(["end:a"]);
    expect(seen).toEqual(["start:a", "start:b", "start:a", "end:b", "end:a"]);
  });

  it("hands the hook over when a highlighted child moves to another watched container", async () => {
    await mount(
      '<ul id="from" data-controller="stimeo--highlight" ' +
        'data-stimeo--highlight-observe-value="true"></ul>' +
        '<ul id="to" data-controller="stimeo--highlight" ' +
        'data-stimeo--highlight-observe-value="true"></ul>',
    );
    const ends: string[] = [];
    const record = (e: Event) => ends.push(`end:${(e as CustomEvent).detail.element.id}`);
    document.addEventListener("stimeo--highlight:end", record);
    try {
      const li = document.createElement("li");
      li.id = "moved";
      query("#from").appendChild(li);
      await flush();
      expect(li.getAttribute("data-highlight")).toBe("true");

      vi.advanceTimersByTime(1000);
      query("#to").appendChild(li);
      await flush();
      expect(li.getAttribute("data-highlight")).toBe("true");

      // The container the row left holds no claim on the hook any more: its deadline
      // passes without cutting the emphasis the new container started.
      vi.advanceTimersByTime(500);
      expect(li.getAttribute("data-highlight")).toBe("true");
      expect(ends).toEqual([]);

      // The full duration is measured from the second highlight, and only the timer
      // that owns the hook reports its `end`.
      vi.advanceTimersByTime(1000);
      expect(li.hasAttribute("data-highlight")).toBe(false);
      expect(ends).toEqual(["end:moved"]);
    } finally {
      document.removeEventListener("stimeo--highlight:end", record);
    }
  });

  it("suppresses the highlight entirely under reduced motion", async () => {
    setReducedMotion(true);
    // `connect()` dispatches synchronously inside `mount()`, so the listener has to be
    // in place before the element exists — `document` catches the bubbled event.
    const events: string[] = [];
    const record = (e: Event) => events.push(e.type);
    for (const type of ["start", "end"] as const) {
      document.addEventListener(`stimeo--highlight:${type}`, record);
    }
    try {
      await mount('<li data-controller="stimeo--highlight">New</li>');
      expect(root().hasAttribute("data-highlight")).toBe(false);
      expect(events).toEqual([]);
      // Nothing is scheduled either, so no event arrives once the duration elapses.
      vi.advanceTimersByTime(2000);
      expect(root().hasAttribute("data-highlight")).toBe(false);
      expect(events).toEqual([]);
    } finally {
      for (const type of ["start", "end"] as const) {
        document.removeEventListener(`stimeo--highlight:${type}`, record);
      }
    }
  });

  it("stops observing and clears timers after disconnect", async () => {
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"></ul>',
    );
    const list = root();
    list.remove();
    await flush();

    const li = document.createElement("li");
    list.appendChild(li);
    await flush();
    expect(li.hasAttribute("data-highlight")).toBe(false);
  });

  it("clears a stale hook a restored snapshot left on a child", async () => {
    // Listen on document, since connect() runs inside mount().
    const events: string[] = [];
    const record = (e: Event) => events.push(e.type);
    for (const type of ["start", "end"] as const) {
      document.addEventListener(`stimeo--highlight:${type}`, record);
    }
    try {
      await mount(
        '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true">' +
          '<li id="stale" data-highlight="true">restored</li></ul>',
      );
      // No timer of this connection would ever remove it, so the hook must not survive.
      expect(query("#stale").hasAttribute("data-highlight")).toBe(false);
      // Clearing a hook this connection never set is not the end of a highlight.
      expect(events).toEqual([]);

      // The container still watches for genuinely new children.
      const li = document.createElement("li");
      root().appendChild(li);
      await flush();
      expect(li.getAttribute("data-highlight")).toBe("true");
      vi.advanceTimersByTime(1500);
      expect(li.hasAttribute("data-highlight")).toBe(false);
      expect(events).toEqual(["stimeo--highlight:start", "stimeo--highlight:end"]);
    } finally {
      for (const type of ["start", "end"] as const) {
        document.removeEventListener(`stimeo--highlight:${type}`, record);
      }
    }
  });

  it("clears a stale hook the container itself arrived with in observe mode", async () => {
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true" ' +
        'data-highlight="true"><li id="row">a</li></ul>',
    );
    // A container is never the target of its own highlight, so no timer of this
    // connection would ever take the hook off.
    expect(root().hasAttribute("data-highlight")).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(root().hasAttribute("data-highlight")).toBe(false);
  });

  const CONTAINER =
    '<div id="from"><ul data-controller="stimeo--highlight" ' +
    'data-stimeo--highlight-observe-value="true"></ul></div><div id="to"></div>';

  it("goes on with a child's emphasis when the container moves within the page", async () => {
    await mount(CONTAINER);
    const heard: string[] = [];
    for (const name of ["start", "end"]) {
      document.addEventListener(`stimeo--highlight:${name}`, () => heard.push(name));
    }
    const list = root();
    const li = document.createElement("li");
    list.appendChild(li);
    await flush();
    vi.advanceTimersByTime(1000);

    query("#to").appendChild(list);
    await flush();
    expect(li.getAttribute("data-highlight")).toBe("true");

    vi.advanceTimersByTime(499);
    expect(li.getAttribute("data-highlight")).toBe("true");
    vi.advanceTimersByTime(1);
    expect(li.hasAttribute("data-highlight")).toBe(false);
    expect(heard).toEqual(["start", "end"]);

    const next = document.createElement("li");
    list.appendChild(next);
    await flush();
    expect(next.getAttribute("data-highlight")).toBe("true");
  });

  it.each([
    ["leaves the page and comes back", "", flush],
    ["is carried to the next page", "data-turbo-permanent", flushMicrotasks],
  ])("ends the emphasis of a child whose container %s", async (_, attributes, away) => {
    await mount(CONTAINER.replace("<ul", `<ul ${attributes}`));
    const ends = vi.fn();
    document.addEventListener("stimeo--highlight:end", ends);
    const list = root();
    const li = document.createElement("li");
    list.appendChild(li);
    await flush();

    list.remove();
    await away();
    query("#to").appendChild(list);
    await flush();

    expect(li.hasAttribute("data-highlight")).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(ends).not.toHaveBeenCalled();
  });

  it("drops its own emphasis silently when it moves once motion is unwanted", async () => {
    await mount('<p data-controller="stimeo--highlight">Row</p><div id="to"></div>');
    const ends = vi.fn();
    document.addEventListener("stimeo--highlight:end", ends);

    setReducedMotion(true);
    query("#to").appendChild(root());
    await flush();

    expect(root().hasAttribute("data-highlight")).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(ends).not.toHaveBeenCalled();
  });

  it("highlights itself for the full duration again when it moves within the page", async () => {
    await mount('<p data-controller="stimeo--highlight">Row</p><div id="to"></div>');
    const heard: string[] = [];
    for (const name of ["start", "end"]) {
      document.addEventListener(`stimeo--highlight:${name}`, () => heard.push(name));
    }
    vi.advanceTimersByTime(1000);

    query("#to").appendChild(root());
    await flush();
    vi.advanceTimersByTime(1499);
    expect(heard).toEqual(["start"]);
    vi.advanceTimersByTime(1);
    expect(heard).toEqual(["start", "end"]);
  });

  it("drops the whole ledger on disconnect so a recycled id cannot cancel another row", async () => {
    await mount(
      '<div id="from"><ul data-controller="stimeo--highlight" ' +
        'data-stimeo--highlight-observe-value="true"></ul></div><div id="to"></div>',
    );
    const timers = installRecyclingTimers();
    try {
      const list = root();
      const a = document.createElement("li");
      list.appendChild(a);
      await flush();
      const idA = timers.handed.at(-1);
      // A handle really was handed out, so the collision below is a collision.
      expect(idA).toBeTypeOf("number");

      // Leaving the page disconnects the container, releasing `a`'s timer handle.
      list.remove();
      await flush();
      query("#to").appendChild(list);
      await flush();

      const b = document.createElement("li");
      list.appendChild(b);
      await flush();
      expect(timers.handed.at(-1)).toBe(idA); // the released handle came back
      expect(b.hasAttribute("data-highlight")).toBe(true); // and `b` is emphasized by it

      // Re-inserting `a` releases the timer `a` has pending — which is none. A ledger
      // entry surviving the disconnect would name `b`'s live timer instead.
      list.appendChild(a);
      await flush();

      vi.advanceTimersByTime(1500);
      expect(b.hasAttribute("data-highlight")).toBe(false);
    } finally {
      timers.restore();
    }
  });

  it("drops a fired timer from the ledger so a recycled id cannot cancel another row", async () => {
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"></ul>',
    );
    const timers = installRecyclingTimers();
    try {
      const list = root();
      const a = document.createElement("li");
      list.appendChild(a);
      await flush();
      const idA = timers.handed.at(-1);
      // A handle really was handed out, so the collision below is a collision.
      expect(idA).toBeTypeOf("number");

      // `a`'s highlight ends on its own, releasing the handle.
      vi.advanceTimersByTime(1500);
      expect(a.hasAttribute("data-highlight")).toBe(false);

      const b = document.createElement("li");
      list.appendChild(b);
      await flush();
      expect(timers.handed.at(-1)).toBe(idA); // the released handle came back
      expect(b.hasAttribute("data-highlight")).toBe(true); // and `b` is emphasized by it

      list.appendChild(a);
      await flush();

      vi.advanceTimersByTime(1500);
      expect(b.hasAttribute("data-highlight")).toBe(false);
    } finally {
      timers.restore();
    }
  });

  it("clears a stale self hook when motion is suppressed", async () => {
    setReducedMotion(true);
    await mount('<li data-controller="stimeo--highlight" data-highlight="true">restored</li>');
    // Reduced motion emits no hook at all, so a hook carried in has nothing to end it.
    expect(root().hasAttribute("data-highlight")).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(root().hasAttribute("data-highlight")).toBe(false);
  });

  it("clears a pending self-highlight timer on disconnect", async () => {
    await mount('<li data-controller="stimeo--highlight">New</li>');
    const li = root();
    expect(li.getAttribute("data-highlight")).toBe("true");
    li.remove();
    await flush();
    // Disconnect clears the removal timer, so the detached node keeps no stale work.
    vi.advanceTimersByTime(2000);
    expect(li.getAttribute("data-highlight")).toBe("true");
  });

  // --- Runtime declaration changes -------------------------------------------

  /** Records `start` / `end` as `type:id` from the document, for events on any element. */
  const recordEvents = (): { seen: string[]; stop: () => void } => {
    const seen: string[] = [];
    const record = (e: Event) =>
      seen.push(`${e.type.replace("stimeo--highlight:", "")}:${(e.target as Element).id}`);
    for (const type of ["start", "end"] as const) {
      document.addEventListener(`stimeo--highlight:${type}`, record);
    }
    return {
      seen,
      stop: () => {
        for (const type of ["start", "end"] as const) {
          document.removeEventListener(`stimeo--highlight:${type}`, record);
        }
      },
    };
  };

  it("starts watching children when observe is turned on, keeping its own emphasis", async () => {
    const events = recordEvents();
    try {
      await mount('<ul id="list" data-controller="stimeo--highlight"></ul>');
      expect(events.seen).toEqual(["start:list"]);

      vi.advanceTimersByTime(500);
      root().setAttribute("data-stimeo--highlight-observe-value", "true");
      await flush();
      const li = document.createElement("li");
      li.id = "row";
      root().appendChild(li);
      await flush();
      expect(li.getAttribute("data-highlight")).toBe("true");

      // The emphasis the element started as an inserted row keeps the deadline it
      // began with; switching modes neither cuts it short nor restarts it.
      expect(root().getAttribute("data-highlight")).toBe("true");
      vi.advanceTimersByTime(1000);
      expect(root().hasAttribute("data-highlight")).toBe(false);
      expect(events.seen).toEqual(["start:list", "start:row", "end:list"]);
    } finally {
      events.stop();
    }
  });

  it("stops watching children when observe is turned off, letting started ones finish", async () => {
    const events = recordEvents();
    try {
      await mount(
        '<ul id="list" data-controller="stimeo--highlight" ' +
          'data-stimeo--highlight-observe-value="true"></ul>',
      );
      const first = document.createElement("li");
      first.id = "first";
      root().appendChild(first);
      await flush();

      vi.advanceTimersByTime(500);
      root().setAttribute("data-stimeo--highlight-observe-value", "false");
      await flush();
      const second = document.createElement("li");
      second.id = "second";
      root().appendChild(second);
      await flush();
      expect(second.hasAttribute("data-highlight")).toBe(false);

      // The child already emphasized ends on its own deadline, and turning the
      // mode off is not an insertion of the element itself.
      vi.advanceTimersByTime(1000);
      expect(first.hasAttribute("data-highlight")).toBe(false);
      expect(root().hasAttribute("data-highlight")).toBe(false);
      expect(events.seen).toEqual(["start:first", "end:first"]);
    } finally {
      events.stop();
    }
  });

  it("clears hooks the children arrived with when observe is turned on", async () => {
    const events = recordEvents();
    try {
      await mount(
        '<ul id="list" data-controller="stimeo--highlight">' +
          '<li id="stale" data-highlight="true">restored</li></ul>',
      );
      vi.advanceTimersByTime(1500); // the element's own emphasis ends
      events.seen.length = 0;

      root().setAttribute("data-stimeo--highlight-observe-value", "true");
      await flush();
      // No timer of this connection would ever take it off.
      expect(query("#stale").hasAttribute("data-highlight")).toBe(false);
      expect(events.seen).toEqual([]);
    } finally {
      events.stop();
    }
  });

  it("keeps a child emphasis still running across an off-and-on switch", async () => {
    const events = recordEvents();
    try {
      await mount(
        '<ul id="list" data-controller="stimeo--highlight" ' +
          'data-stimeo--highlight-observe-value="true"></ul>',
      );
      const li = document.createElement("li");
      li.id = "row";
      root().appendChild(li);
      await flush();

      vi.advanceTimersByTime(500);
      root().setAttribute("data-stimeo--highlight-observe-value", "false");
      await flush();
      root().setAttribute("data-stimeo--highlight-observe-value", "true");
      await flush();
      // The timer that owns the hook is still pending, so it is not a leftover.
      expect(li.getAttribute("data-highlight")).toBe("true");
      vi.advanceTimersByTime(999);
      expect(li.getAttribute("data-highlight")).toBe("true");
      vi.advanceTimersByTime(1);
      expect(li.hasAttribute("data-highlight")).toBe(false);
      expect(events.seen).toEqual(["start:row", "end:row"]);
    } finally {
      events.stop();
    }
  });

  it("builds one observer when a changed spelling keeps the same mode", async () => {
    const events = recordEvents();
    try {
      await mount(
        '<ul id="list" data-controller="stimeo--highlight" ' +
          'data-stimeo--highlight-observe-value="true"></ul>',
      );
      root().setAttribute("data-stimeo--highlight-observe-value", "TRUE");
      await flush();
      const li = document.createElement("li");
      li.id = "row";
      root().appendChild(li);
      await flush();
      expect(events.seen).toEqual(["start:row"]);
    } finally {
      events.stop();
    }
  });

  it("does not start watching from a mode change outside the connected window", async () => {
    await mount('<ul data-controller="stimeo--highlight"></ul>');
    const controller = application?.getControllerForElementAndIdentifier(
      root(),
      "stimeo--highlight",
    ) as HighlightController;
    controller.disconnect();

    root().setAttribute("data-stimeo--highlight-observe-value", "true");
    controller.observeValueChanged();
    const li = document.createElement("li");
    root().appendChild(li);
    await flush();
    expect(li.hasAttribute("data-highlight")).toBe(false);
  });

  it("keeps a started emphasis to the duration it began with", async () => {
    // `duration` is read as each emphasis starts: a change applies from the next
    // one, and a running one keeps the deadline it was given.
    await mount(
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"></ul>',
    );
    const a = document.createElement("li");
    root().appendChild(a);
    await flush();

    vi.advanceTimersByTime(500);
    root().setAttribute("data-stimeo--highlight-duration-value", "5000");
    await flush();
    vi.advanceTimersByTime(999);
    expect(a.getAttribute("data-highlight")).toBe("true");
    vi.advanceTimersByTime(1);
    expect(a.hasAttribute("data-highlight")).toBe(false);

    const b = document.createElement("li");
    root().appendChild(b);
    await flush();
    vi.advanceTimersByTime(4999);
    expect(b.getAttribute("data-highlight")).toBe("true");
    vi.advanceTimersByTime(1);
    expect(b.hasAttribute("data-highlight")).toBe(false);
  });

  it("does not cut a started emphasis short when duration shrinks", async () => {
    await mount('<li data-controller="stimeo--highlight">New</li>');
    vi.advanceTimersByTime(500);
    root().setAttribute("data-stimeo--highlight-duration-value", "100");
    await flush();
    vi.advanceTimersByTime(100);
    expect(root().getAttribute("data-highlight")).toBe("true");
    vi.advanceTimersByTime(900);
    expect(root().hasAttribute("data-highlight")).toBe(false);
  });

  it("declares the two public events the Inspector manifest reflects", () => {
    // `static events` is a pure declaration, so no behavioral test can reach it: the
    // manifest reads it verbatim, and losing an entry silently drops that event from
    // the published contract.
    expect(HighlightController.events).toEqual(["start", "end"]);
  });

  it("has no a11y violations", async () => {
    vi.useRealTimers();
    document.body.innerHTML =
      '<ul data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"><li>a</li></ul>';
    application = Application.start();
    application.register("stimeo--highlight", HighlightController);
    await tick();
    await expectNoA11yViolations(root());
  });
});
