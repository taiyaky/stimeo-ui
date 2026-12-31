import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CarouselController } from "../src/controllers/carousel_controller";
import { AttributeLease } from "../src/utils/attribute_lease";
import { expectNoA11yViolations } from "./helpers/a11y";
import { keyEvent, press as pressKey, typeKey } from "./helpers/keyboard";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import { describeTargetGap, gapCases, keys, type Part, read } from "./helpers/target_gap";
import { tick } from "./helpers/timing";

const markup = (attrs = "") => `
  <section data-controller="stimeo--carousel" aria-roledescription="carousel"
           aria-label="Featured" ${attrs}
           data-action="mouseenter->stimeo--carousel#pause
                        mouseleave->stimeo--carousel#resume
                        focusin->stimeo--carousel#pause
                        focusout->stimeo--carousel#resume">
    <button type="button" aria-label="Slide autoplay"
            data-stimeo--carousel-target="playToggle"
            data-action="stimeo--carousel#togglePlay"><span aria-hidden="true">▶</span></button>
    <div data-stimeo--carousel-target="viewport">
      <div id="s1" role="tabpanel" aria-roledescription="slide" aria-label="1 of 3"
           aria-labelledby="d1" data-stimeo--carousel-target="slide">One</div>
      <div id="s2" role="tabpanel" aria-roledescription="slide" aria-label="2 of 3"
           aria-labelledby="d2" data-stimeo--carousel-target="slide" hidden>Two</div>
      <div id="s3" role="tabpanel" aria-roledescription="slide" aria-label="3 of 3"
           aria-labelledby="d3" data-stimeo--carousel-target="slide" hidden>Three</div>
    </div>
    <button type="button" aria-label="Previous" data-stimeo--carousel-target="prev"
            data-action="stimeo--carousel#prev">‹</button>
    <button type="button" aria-label="Next" data-stimeo--carousel-target="next"
            data-action="stimeo--carousel#next">›</button>
    <div role="tablist" aria-label="Slides">
      <button id="d1" role="tab" aria-selected="true" aria-controls="s1" aria-label="Slide 1"
              tabindex="0" data-stimeo--carousel-target="picker"
              data-action="stimeo--carousel#goto keydown->stimeo--carousel#onPickerKeydown"></button>
      <button id="d2" role="tab" aria-selected="false" aria-controls="s2" aria-label="Slide 2"
              tabindex="-1" data-stimeo--carousel-target="picker"
              data-action="stimeo--carousel#goto keydown->stimeo--carousel#onPickerKeydown"></button>
      <button id="d3" role="tab" aria-selected="false" aria-controls="s3" aria-label="Slide 3"
              tabindex="-1" data-stimeo--carousel-target="picker"
              data-action="stimeo--carousel#goto keydown->stimeo--carousel#onPickerKeydown"></button>
    </div>
  </section>`;

/** Builds a carousel with an arbitrary picker/slide split and no authored pre-selection. */
const skewedMarkup = (slides: number, pickers: number, attrs = "") => `
  <section data-controller="stimeo--carousel" aria-roledescription="carousel"
           aria-label="Featured" ${attrs}>
    <button type="button" aria-label="Slide autoplay"
            data-stimeo--carousel-target="playToggle"
            data-action="stimeo--carousel#togglePlay"><span aria-hidden="true">▶</span></button>
    <div data-stimeo--carousel-target="viewport">
      ${Array.from(
        { length: slides },
        (_, i) =>
          `<div id="s${i + 1}" role="tabpanel" aria-label="${i + 1}" data-stimeo--carousel-target="slide"${
            i > 0 ? " hidden inert" : ""
          }>S${i + 1}</div>`,
      ).join("")}
    </div>
    <button type="button" aria-label="Previous" data-stimeo--carousel-target="prev"
            data-action="stimeo--carousel#prev">‹</button>
    <button type="button" aria-label="Next" data-stimeo--carousel-target="next"
            data-action="stimeo--carousel#next">›</button>
    <div role="tablist" aria-label="Slides">
      ${Array.from(
        { length: pickers },
        (_, i) =>
          `<button id="d${i + 1}" role="tab" aria-label="Slide ${i + 1}"
              data-stimeo--carousel-target="picker"
              data-action="stimeo--carousel#goto keydown->stimeo--carousel#onPickerKeydown"></button>`,
      ).join("")}
    </div>
  </section>`;

/** The same carousel with no `data-action` at all: the delegated path must carry it. */
const actionlessMarkup = () =>
  markup()
    .replace(/data-action="[^"]*"/g, "")
    .replace(/data-action="[\s\S]*?"/g, "");

const AUTOPLAY_ATTR = "data-stimeo--carousel-autoplay-value";

/** Makes `prefers-reduced-motion: reduce` match until the returned spy is restored. */
const preferReducedMotion = () =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
      }) as MediaQueryList,
  );

/**
 * Behavioral tests for {@link CarouselController}: the APG Carousel — slide
 * navigation with `data-state`/`hidden`/`inert` sync, picker `aria-selected` +
 * roving tabindex, autoplay whose intent lives in the `autoplay` Value and whose
 * suspensions (hover, focus, hidden tab) each lift on their own, the leased ARIA
 * on the step controls and the slide container, and timer teardown on disconnect.
 */
describe("CarouselController", () => {
  let application: Application;

  const boot = async () => {
    application = Application.start();
    application.register("stimeo--carousel", CarouselController);
    await vi.advanceTimersByTimeAsync(0);
  };

  const start = async (attrs = "") => {
    document.body.innerHTML = markup(attrs);
    await boot();
  };

  const startWith = async (html: string) => {
    document.body.innerHTML = html;
    await boot();
  };

  // axe and the virtual screen reader rely on real async, so the a11y/speech
  // tests run on the real clock rather than the mocked one.
  const startReal = async (attrs = "") => {
    vi.useRealTimers();
    document.body.innerHTML = markup(attrs);
    application = Application.start();
    application.register("stimeo--carousel", CarouselController);
    await tick();
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    vi.useRealTimers();
    // A test that fails before its own `mockRestore()` must not hand a stubbed
    // `matchMedia` or `visibilityState` to the tests after it.
    vi.restoreAllMocks();
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--carousel']") as HTMLElement;
  const carousel = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--carousel",
    ) as CarouselController;
  const slides = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-stimeo--carousel-target='slide']"));
  const pickers = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-stimeo--carousel-target='picker']"));
  /**
   * Counts the passes over what the carousel publishes: each pass writes the play toggle's
   * `aria-pressed` through its lease, whether or not the value moves.
   */
  const publishingPasses = () => {
    const write = vi.spyOn(AttributeLease.prototype, "write");
    return () =>
      write.mock.calls.filter(
        ([element, value]) => element === playToggle() && (value === "true" || value === "false"),
      ).length;
  };
  const playToggle = () =>
    document.querySelector<HTMLElement>(
      "[data-stimeo--carousel-target='playToggle']",
    ) as HTMLElement;
  const viewport = () =>
    document.querySelector<HTMLElement>("[data-stimeo--carousel-target='viewport']") as HTMLElement;
  const stepControl = (name: "prev" | "next") =>
    document.querySelector<HTMLElement>(`[data-stimeo--carousel-target='${name}']`) as HTMLElement;
  const states = () => slides().map((slide) => slide.getAttribute("data-state"));
  const selected = () => pickers().map((picker) => picker.getAttribute("aria-selected"));
  const autoplayAttr = () => root().getAttribute(AUTOPLAY_ATTR);
  const click = (element: HTMLElement | undefined) =>
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const press = (element: HTMLElement | undefined, key: string) =>
    !pressKey(element as HTMLElement, key, { bubbles: true, cancelable: true }).defaultPrevented;
  /** Mirrors a real focus move: `focusout` names where focus is going. */
  const moveFocus = (from: HTMLElement | null, to: HTMLElement | null) => {
    from?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to }));
    to?.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: from }));
  };
  /** Records the `play` / `pause` edges the root reports, in order. */
  const recordRunEdges = () => {
    const edges: string[] = [];
    const host = root();
    for (const type of ["play", "pause"]) {
      host.addEventListener(`stimeo--carousel:${type}`, () => edges.push(type));
    }
    return edges;
  };
  /** Mounts the default carousel inside a host it can be moved out of. */
  const startMovable = async (attrs: string) => {
    document.body.innerHTML = `<div id="from"></div><div id="to"></div>`;
    (document.getElementById("from") as HTMLElement).innerHTML = markup(attrs);
    await boot();
  };
  /** Re-inserts the root elsewhere, so Stimulus reconnects the same instance. */
  const moveRoot = async () => {
    (document.getElementById("to") as HTMLElement).appendChild(root());
    await vi.advanceTimersByTimeAsync(0);
  };
  /**
   * Answers `:hover` for the root from `hovered`. This DOM-only environment has no
   * pointer, so the engine's answer is modelled; after a move an engine can go on
   * answering from before the move until the pointer moves again.
   */
  const stubHover = (hovered: () => boolean) => {
    const host = root();
    const matches = host.matches.bind(host);
    vi.spyOn(host, "matches").mockImplementation((selector: string) =>
      selector === ":hover" ? hovered() : matches(selector),
    );
  };
  /** Moves the pointer somewhere on the page, the way a person does. */
  const movePointer = () =>
    document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
  /**
   * Reports whether the controller is listening for the pointer to move: every
   * `pointermove` registration it makes on the document from here on, and whether one of
   * them is still live.
   */
  const watchPointerListener = () => {
    const signals: AbortSignal[] = [];
    const add = document.addEventListener.bind(document);
    vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
      if (type === "pointermove" && typeof options === "object" && options.signal) {
        signals.push(options.signal);
      }
      add(type, listener, options);
    });
    return { listening: () => signals.some((signal) => !signal.aborted) };
  };

  it("does not replay a picker action after its change subscriber advances again", async () => {
    await startReal();
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--carousel",
    ) as CarouselController;
    const reports: number[] = [];
    root().addEventListener("stimeo--carousel:change", (event) =>
      reports.push((event as CustomEvent<{ index: number }>).detail.index),
    );
    let advanced = false;
    root().addEventListener("stimeo--carousel:change", () => {
      if (advanced) return;
      advanced = true;
      instance.next();
    });
    click(pickers()[1]);
    expect(reports).toEqual([1, 2]);
    expect(states()).toEqual(["inactive", "inactive", "active"]);
    const first = pickers()[0];
    if (!first) throw new Error("Missing first picker");
    first.removeAttribute("data-action");
    await tick();
    click(first);
    expect(reports).toEqual([1, 2, 0]);
    expect(states()).toEqual(["active", "inactive", "inactive"]);
  });

  it("ignores an unmarked owned element without resetting the current slide", async () => {
    await startReal();
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--carousel",
    ) as CarouselController;
    instance.next();
    expect(states()).toEqual(["inactive", "active", "inactive"]);
    const unmarked = document.createElement("span");
    root().append(unmarked);
    const reports: CustomEvent[] = [];
    root().addEventListener("stimeo--carousel:change", (event) =>
      reports.push(event as CustomEvent),
    );
    instance.goto(unmarked);
    expect(states()).toEqual(["inactive", "active", "inactive"]);
    expect(reports).toHaveLength(0);
    const target = pickers()[2];
    if (!target) throw new Error("Missing picker");
    instance.goto(target);
    expect(states()).toEqual(["inactive", "inactive", "active"]);
    expect(reports).toHaveLength(1);
  });

  it("rejects nested-origin action events while accepting owned descendants", async () => {
    await startReal();
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--carousel']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--carousel",
    ) as CarouselController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--carousel-target='picker']",
    )[1];
    if (!target) throw new Error("Missing target");

    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--carousel");
    const inner = target.cloneNode(true) as HTMLElement;
    inner.removeAttribute("data-action");
    nested.append(inner);
    target.append(nested);
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--carousel:change", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener("pointerup", (event) => instance.goto(event));
    inner.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(0);
    nested.remove();
    const owned = document.createElement("span");
    target.append(owned);
    owned.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail.reason).toBe("user");
  });

  it("distinguishes autoplay reason from no-argument navigation", async () => {
    await start(
      'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
    );
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--carousel",
    ) as CarouselController;
    const reasons: string[] = [];
    root().addEventListener("stimeo--carousel:change", (event) =>
      reasons.push((event as CustomEvent).detail.reason),
    );
    await vi.advanceTimersByTimeAsync(500);
    instance.next();
    expect(reasons).toEqual(["timeout", "api"]);
  });

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
  ])("preserves action event modality %s", async (type, reason) => {
    await startReal();
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--carousel']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--carousel",
    ) as CarouselController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--carousel-target='picker']",
    )[1];
    if (!target) throw new Error("Missing action target");

    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--carousel:change", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener(type, (event) => instance.goto(event), { once: true });
    target.dispatchEvent(new Event(type));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail.reason).toBe(reason);
  });

  it.each([false, true])(
    "accepts an owned element API source (descendant=%s) without stealing outside focus",
    async (descendant) => {
      await startReal();
      const element = document.querySelector<HTMLElement>("[data-controller='stimeo--carousel']");
      if (!element) throw new Error("Missing controller root");
      const instance = application.getControllerForElementAndIdentifier(
        element,
        "stimeo--carousel",
      ) as CarouselController;
      const target = element.querySelectorAll<HTMLElement>(
        "[data-stimeo--carousel-target='picker']",
      )[1];
      if (!target) throw new Error("Missing action target");
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      const reports: CustomEvent[] = [];
      element.addEventListener("stimeo--carousel:change", (event) =>
        reports.push(event as CustomEvent),
      );

      const child = document.createElement("span");
      target.append(child);
      const foreign = target.cloneNode(true) as HTMLElement;
      foreign.removeAttribute("data-action");
      const nested = document.createElement("div");
      nested.setAttribute("data-controller", "stimeo--carousel");
      const nestedTarget = foreign.cloneNode(true) as HTMLElement;
      nested.append(nestedTarget);
      element.append(nested);
      const before = element.innerHTML;
      instance.goto(foreign);
      document.body.append(foreign);
      instance.goto(foreign);
      instance.goto(nestedTarget);
      expect(element.innerHTML).toBe(before);
      expect(reports).toHaveLength(0);
      instance.goto(descendant ? child : target);
      expect(target.getAttribute("aria-selected")).toBe("true");
      expect(reports).toHaveLength(1);
      expect(reports[0]?.detail.reason).toBe("api");
      expect(document.activeElement).toBe(outside);
    },
  );

  it.each([false, true])(
    "keeps the outer carousel report when a pause listener only reads or repeats (%s)",
    async (repeat) => {
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-loop-value="false"',
      );
      const seen: number[] = [];
      const instance = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--carousel",
      ) as CarouselController;
      root().addEventListener("stimeo--carousel:change", (event) =>
        seen.push((event as CustomEvent).detail.index),
      );
      root().addEventListener(
        "stimeo--carousel:pause",
        () => {
          expect(playToggle().getAttribute("aria-pressed")).toBe("false");
          expect(viewport().getAttribute("aria-live")).toBe("polite");
          if (repeat) instance.next();
        },
        { once: true },
      );
      instance.next();
      seen.length = 0;
      instance.next();
      expect(seen).toEqual([2]);
    },
  );

  it("steps from the page's active slide before reconciliation", async () => {
    await start();
    const seen: number[] = [];
    root().addEventListener("stimeo--carousel:change", (event) =>
      seen.push((event as CustomEvent).detail.index),
    );
    slides().forEach((slide, index) => {
      slide.setAttribute("data-state", index === 1 ? "active" : "inactive");
    });
    click(stepControl("next"));
    expect(states()).toEqual(["inactive", "inactive", "active"]);
    expect(seen).toEqual([2]);
  });

  it("does not report a step ending at the previously published slide", async () => {
    await start();
    const seen: Event[] = [];
    root().addEventListener("stimeo--carousel:change", (event) => seen.push(event));
    slides().forEach((slide, index) => {
      slide.setAttribute("data-state", index === 1 ? "active" : "inactive");
    });
    click(stepControl("prev"));
    expect(states()).toEqual(["active", "inactive", "inactive"]);
    expect(seen).toEqual([]);
  });

  it("keeps the replacement slide and timer state after a pause listener navigates", async () => {
    await start(
      'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-loop-value="false"',
    );
    const seen: number[] = [];
    root().addEventListener("stimeo--carousel:change", (event) =>
      seen.push((event as CustomEvent).detail.index),
    );
    root().addEventListener("stimeo--carousel:pause", () => click(stepControl("prev")), {
      once: true,
    });
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--carousel",
    ) as CarouselController;
    instance.next();
    seen.length = 0;
    instance.next();
    expect(seen).toEqual([1]);
    expect(states()).toEqual(["inactive", "active", "inactive"]);
    expect(playToggle().getAttribute("aria-pressed")).toBe("true");
    expect(viewport().getAttribute("aria-live")).toBe("off");
  });

  it.each([false, true])(
    "uses an optional picker list for RTL, leaving Down/Up alone (%s)",
    async (withList) => {
      // Logical direction: APG describes the horizontal pair as "next / previous",
      // so it reverses with the writing direction. `dir="rtl"` is the authoring
      // contract, but happy-dom does not resolve it into the computed style, so the
      // direction is set inline instead.
      await start();
      const list = root().querySelector<HTMLElement>('[role="tablist"]') as HTMLElement;
      if (withList) {
        list.setAttribute("data-stimeo--carousel-target", "pickerList");
        await vi.advanceTimersByTimeAsync(0);
      }
      const directionElement = withList ? list : root();
      directionElement.style.direction = "rtl";
      pickers()[0]?.style.setProperty("direction", "ltr");

      press(pickers()[0], "ArrowLeft"); // "next" under RTL
      expect(document.activeElement).toBe(pickers()[1]);

      press(pickers()[1], "ArrowRight"); // "previous"
      expect(document.activeElement).toBe(pickers()[0]);

      press(pickers()[0], "ArrowDown"); // the vertical pair carries no direction
      expect(document.activeElement).toBe(pickers()[1]);

      directionElement.style.direction = "ltr";
      press(pickers()[1], "ArrowRight");
      expect(document.activeElement).toBe(pickers()[2]);

      if (withList) {
        const replacement = list.cloneNode(true) as HTMLElement;
        replacement.style.direction = "rtl";
        list.replaceWith(replacement);
        await vi.advanceTimersByTimeAsync(0);
        press(pickers()[0], "ArrowLeft");
        expect(document.activeElement).toBe(pickers()[1]);
      }
    },
  );

  it("yields a picker key a descendant widget already consumed", async () => {
    // A composed widget that claims the key must not ALSO move the picker focus
    // or change the slide — composition depends on this yield.
    await start();
    pickers()[0]?.focus();
    const inner = document.createElement("span");
    inner.tabIndex = -1;
    pickers()[0]?.append(inner);
    inner.addEventListener("keydown", (event) => event.preventDefault());

    const claimed = keyEvent("ArrowRight", { bubbles: true, cancelable: true });
    const notCanceled = !pressKey(inner, claimed).defaultPrevented;

    expect(notCanceled).toBe(false); // the claim really took (a non-cancelable event would not)
    expect(document.activeElement).toBe(inner);
    expect(selected()[0]).toBe("true");
  });

  it("ignores a picker key delivered from outside the picker set", async () => {
    // The action is authored, so it can be wired to a button that is not a
    // picker; the handler has no position to move from and must do nothing.
    await start();
    const stray = document.createElement("button");
    stray.setAttribute("data-action", "keydown->stimeo--carousel#onPickerKeydown");
    root().append(stray);
    await vi.advanceTimersByTimeAsync(0);
    pickers()[0]?.focus();

    const event = keyEvent("ArrowRight", { bubbles: true, cancelable: true });
    // The unowned origin must leave the currently focused picker untouched.
    typeKey(stray, event);

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(pickers()[0]);
  });

  it("activates the first slide and hides the rest on connect", async () => {
    await start();
    expect(states()).toEqual(["active", "inactive", "inactive"]);
    expect(slides().map((slide) => slide.hidden)).toEqual([false, true, true]);
    expect(selected()).toEqual(["true", "false", "false"]);
  });

  it("keeps inactive slides out of the focus order with inert as well as hidden", async () => {
    // Consumer CSS lays the slides out as a track, which overrides `hidden`;
    // `inert` is the half of the contract that survives that.
    await start();
    expect(slides().map((slide) => slide.hasAttribute("inert"))).toEqual([false, true, true]);

    click(stepControl("next"));
    expect(slides().map((slide) => slide.hasAttribute("inert"))).toEqual([true, false, true]);
  });

  it("advances to the next slide and syncs state hooks", async () => {
    await start();
    click(stepControl("next"));
    expect(states()).toEqual(["inactive", "active", "inactive"]);
    expect(slides().map((slide) => slide.hidden)).toEqual([true, false, true]);
    expect(selected()).toEqual(["false", "true", "false"]);
  });

  it("wraps from the last slide to the first when loop is on (default)", async () => {
    await start();
    click(stepControl("next"));
    click(stepControl("next"));
    click(stepControl("next")); // wraps
    expect(states()).toEqual(["active", "inactive", "inactive"]);
  });

  it("clamps at the ends when loop is false", async () => {
    await start('data-stimeo--carousel-loop-value="false"');
    click(stepControl("prev"));
    expect(states()).toEqual(["active", "inactive", "inactive"]);
  });

  it("does not emit change when clamped at an end (loop off)", async () => {
    await start('data-stimeo--carousel-loop-value="false"');
    const detail: unknown[] = [];
    root().addEventListener("stimeo--carousel:change", (e) =>
      detail.push((e as CustomEvent).detail),
    );
    // Already on the first slide: prev clamps to the same index, so no change fires.
    click(stepControl("prev"));
    expect(detail).toEqual([]);
  });

  it("jumps to a slide when its picker is activated", async () => {
    await start();
    click(pickers()[2]);
    expect(states()).toEqual(["inactive", "inactive", "active"]);
    expect(selected()).toEqual(["false", "false", "true"]);
  });

  it("emits change with the index and total", async () => {
    await start();
    const detail: Array<{ index: number; total: number }> = [];
    root().addEventListener("stimeo--carousel:change", (event) => {
      detail.push((event as CustomEvent<{ index: number; total: number }>).detail);
    });
    click(stepControl("next"));
    expect(detail).toEqual([{ index: 1, total: 3, reason: "user" }]);
  });

  it("moves picker focus only with the arrow keys (manual activation)", async () => {
    await start();
    press(pickers()[0], "ArrowRight");
    expect(document.activeElement).toBe(pickers()[1]);
    // The active slide and aria-selected are unchanged by mere focus movement.
    expect(states()).toEqual(["active", "inactive", "inactive"]);
    expect(selected()).toEqual(["true", "false", "false"]);
  });

  it("leaves a modified arrow to the browser", async () => {
    // Alt+Arrow is a browser binding: the picker neither moves focus nor calls
    // preventDefault().
    await start();
    pickers()[0]?.focus();
    const event = keyEvent("ArrowRight", { altKey: true, bubbles: true, cancelable: true });
    pressKey(pickers()[0] as HTMLElement, event);

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(pickers()[0]);
    expect(selected()).toEqual(["true", "false", "false"]);
  });

  it.each(
    (["Home", "End"] as const).flatMap((key) =>
      (
        [
          ["Alt", { altKey: true }],
          ["Ctrl", { ctrlKey: true }],
          ["Meta", { metaKey: true }],
          ["Shift", { shiftKey: true }],
          ["Ctrl+Shift", { ctrlKey: true, shiftKey: true }],
        ] as const
      ).map(([modifier, init]) => [key, modifier, init] as const),
    ),
  )("preserves a modified non-arrow key (%s, %s)", async (key, _modifier, init) => {
    await start();
    const current = pickers()[1];
    if (!current) throw new Error("Expected middle picker");
    click(current);
    current.focus();
    const element = root();
    const events: Event[] = [];
    for (const name of [
      "stimeo--carousel:change",
      "stimeo--carousel:play",
      "stimeo--carousel:pause",
      "stimeo--carousel:reconcile",
    ]) {
      element.addEventListener(name, (event) => events.push(event));
    }
    const before = element.outerHTML;
    const rejected = pressKey(current, key, init);
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(current);
    expect(element.outerHTML).toBe(before);
    expect(events).toEqual([]);
    expect(selected()).toEqual(["false", "true", "false"]);
    expect(states()).toEqual(["inactive", "active", "inactive"]);
    expect(pressKey(current, key).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(pickers()[key === "Home" ? 0 : 2]);
    expect(selected()).toEqual(["false", "true", "false"]);
    expect(states()).toEqual(["inactive", "active", "inactive"]);
  });

  it("leaves a modified Home or End to the browser", async () => {
    // `Control+Home` scrolls the document. A widget that swallows it makes the
    // shortcut work or not depending on where focus happens to sit.
    await start();
    pickers()[0]?.focus();

    for (const key of ["Home", "End"]) {
      const event = keyEvent(key, { ctrlKey: true, bubbles: true, cancelable: true });
      pressKey(pickers()[0] as HTMLElement, event);

      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(pickers()[0]);
    }
    expect(states()).toEqual(["active", "inactive", "inactive"]);
  });

  it("moves picker focus only with Home and End (manual activation)", async () => {
    /** Unmodified Home and End move focus. Enter, Space or click activates a picker. */
    await start();
    press(pickers()[0], "End");
    expect(document.activeElement).toBe(pickers()[2]);
    expect(states()).toEqual(["active", "inactive", "inactive"]);
    expect(selected()).toEqual(["true", "false", "false"]);

    press(pickers()[2], "Home");
    expect(document.activeElement).toBe(pickers()[0]);
    expect(states()).toEqual(["active", "inactive", "inactive"]);
  });

  it("consumes the picker keys it handles, so the page does not scroll with them", async () => {
    await start();
    const keys = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"];
    const prevented = keys.map((key) => {
      const event = keyEvent(key, { bubbles: true, cancelable: true });
      pressKey(pickers()[1] as HTMLElement, event);
      return event.defaultPrevented;
    });
    expect(prevented).toEqual([true, true, true, true, true, true]);
  });

  it("lands End on the last picker even when the sets are not paired one to one", async () => {
    await startWith(skewedMarkup(4, 2));
    press(pickers()[0], "End");
    expect(document.activeElement).toBe(pickers()[1]);
    expect(states()).toEqual(["active", "inactive", "inactive", "inactive"]);
  });

  it("wraps picker focus backward with ArrowLeft (focus only, no activation)", async () => {
    await start();
    // ArrowLeft from the first picker wraps focus to the last; the slide is unchanged.
    press(pickers()[0], "ArrowLeft");
    expect(document.activeElement).toBe(pickers()[2]);
    expect(states()).toEqual(["active", "inactive", "inactive"]);
    expect(selected()).toEqual(["true", "false", "false"]);
  });

  it("keeps exactly one slide visible when more pickers than slides exist", async () => {
    // The picker set can outrun the slide set. An index taken straight from the
    // picker would fall outside the slides and hide every one of them.
    await startWith(skewedMarkup(2, 4));
    click(pickers()[3]);

    expect(slides().filter((slide) => !slide.hidden)).toHaveLength(1);
    expect(states()).toEqual(["inactive", "active"]);
  });

  it("survives next and prev with no slides at all", async () => {
    await startWith(skewedMarkup(0, 2));
    const changes: unknown[] = [];
    root().addEventListener("stimeo--carousel:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });

    click(stepControl("next"));
    click(stepControl("prev"));

    expect(changes).toEqual([]);
    expect(pickers().filter((picker) => picker.tabIndex === 0)).toHaveLength(1);
  });

  describe("initial slide resolution", () => {
    it("honors an authored pre-selection on a picker other than the first", async () => {
      await startWith(
        skewedMarkup(3, 3).replace('id="d3" role="tab"', 'id="d3" role="tab" aria-selected="true"'),
      );
      expect(states()).toEqual(["inactive", "inactive", "active"]);
      expect(pickers().map((picker) => picker.tabIndex)).toEqual([-1, -1, 0]);
    });

    it("falls back to the first slide when no picker is pre-selected", async () => {
      await startWith(skewedMarkup(3, 3));
      expect(states()).toEqual(["active", "inactive", "inactive"]);
      expect(selected()).toEqual(["true", "false", "false"]);
    });

    it("keeps the first of several authored pre-selections", async () => {
      await startWith(
        skewedMarkup(3, 3)
          .replace('id="d2" role="tab"', 'id="d2" role="tab" aria-selected="true"')
          .replace('id="d3" role="tab"', 'id="d3" role="tab" aria-selected="true"'),
      );
      expect(states()).toEqual(["inactive", "active", "inactive"]);
      expect(selected()).toEqual(["false", "true", "false"]);
    });

    it("restores the visible slide from data-state with no pickers present", async () => {
      // A Turbo cache restore hands back the slides the controller last painted.
      // Nothing else carries the position when the carousel has no tablist.
      const html = skewedMarkup(3, 0)
        .replace('id="s1"', 'id="s1" data-state="inactive" hidden inert')
        .replace('id="s2" role="tabpanel" aria-label="2"', 'id="s2" data-state="active"')
        .replace('id="s3"', 'id="s3" data-state="inactive"');
      await startWith(html);

      expect(states()).toEqual(["inactive", "active", "inactive"]);
      expect(slides().map((slide) => slide.hidden)).toEqual([true, false, true]);
    });
  });

  describe("autoplay", () => {
    it("toggles autoplay, writes the intent back to the Value, and reflects aria-pressed", async () => {
      await start('data-stimeo--carousel-interval-value="1000"');
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      // A carousel with somewhere to rotate to keeps its toggle available.
      expect(playToggle().hasAttribute("aria-disabled")).toBe(false);

      click(playToggle());
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      // The Value is the single source of truth, so it carries the intent through
      // a Turbo cache restore without a second, competing signal.
      expect(root().getAttribute("data-stimeo--carousel-autoplay-value")).toBe("true");

      vi.advanceTimersByTime(1000);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("starts autoplay on connect when autoplay is true", async () => {
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("starts autoplay even when the toggle carries an authored aria-pressed", async () => {
      // The Value alone decides whether the carousel rotates, so an aria-pressed
      // left on the toggle cannot silence one the author asked to rotate.
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      playToggle().setAttribute("aria-pressed", "false");
      document.body.innerHTML = markup(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      ).replace(
        'data-stimeo--carousel-target="playToggle"',
        'aria-pressed="false" data-stimeo--carousel-target="playToggle"',
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("emits play and pause as the rotation starts and stops", async () => {
      await start('data-stimeo--carousel-interval-value="500"');
      const log: string[] = [];
      root().addEventListener("stimeo--carousel:play", () => log.push("play"));
      root().addEventListener("stimeo--carousel:pause", () => log.push("pause"));

      click(playToggle());
      expect(log).toEqual(["play"]);

      click(playToggle());
      expect(log).toEqual(["play", "pause"]);
    });

    it("publishes whether it is rotating as a state hook on the root", async () => {
      // The events are edges. A consumer that subscribes after connect — every
      // consumer, after a Turbo restore — reads the level from here instead.
      await start('data-stimeo--carousel-interval-value="500"');
      expect(root().dataset.state).toBe("paused");

      click(playToggle());
      expect(root().dataset.state).toBe("playing");

      // A suspension is not the intent: the toggle still reads pressed, but the
      // hook says what is actually happening.
      root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      expect(root().dataset.state).toBe("paused");
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");

      root().dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
      expect(root().dataset.state).toBe("playing");
    });

    it("recomputes the run state on connect instead of trusting the cached hook", async () => {
      // A Turbo snapshot carries whatever was on screen. Connecting under a
      // pointer that is no longer there must not leave a stale "playing".
      document.body.innerHTML = markup(
        'data-state="playing" data-stimeo--carousel-interval-value="500"',
      );
      await boot();

      expect(root().dataset.state).toBe("paused");
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
    });

    it("carries an empty detail on play and pause", async () => {
      /** Both events have empty detail. The root's `data-state` shows whether it is rotating. */
      await start('data-stimeo--carousel-interval-value="500"');
      const details: unknown[] = [];
      const record = (event: Event) => details.push((event as CustomEvent).detail);
      root().addEventListener("stimeo--carousel:play", record);
      root().addEventListener("stimeo--carousel:pause", record);

      click(playToggle());
      click(playToggle());

      expect(details).toEqual([{}, {}]);
    });

    it("suspends autoplay on hover and resumes on leave", async () => {
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );

      root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      vi.advanceTimersByTime(1000);
      expect(states()).toEqual(["active", "inactive", "inactive"]); // paused, no advance

      root().dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]); // resumed
    });

    it("suspends autoplay while focus is inside and resumes when it leaves", async () => {
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const outside = document.createElement("button");
      document.body.append(outside);

      moveFocus(null, pickers()[0] ?? null);
      vi.advanceTimersByTime(1000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
      // The intent is untouched: the suspension is not a stop.
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");

      moveFocus(pickers()[0] ?? null, outside);
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("holds the focus suspension while focus moves between its own controls", async () => {
      /**
       * Releasing the suspension on an internal `focusout` would restart rotation
       * before the following `focusin` pauses it again.
       */
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const log: string[] = [];
      root().addEventListener("stimeo--carousel:play", () => log.push("play"));
      root().addEventListener("stimeo--carousel:pause", () => log.push("pause"));

      moveFocus(null, pickers()[0] ?? null);
      expect(log).toEqual(["pause"]);

      moveFocus(pickers()[0] ?? null, pickers()[1] ?? null);
      moveFocus(pickers()[1] ?? null, stepControl("next"));

      expect(log).toEqual(["pause"]);
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
    });

    it("stops for good when the toggle is pressed with the pointer over the carousel", async () => {
      // Reaching the toggle means hovering it and focusing it first. Neither may
      // flip the intent, or the press that follows would restart the rotation the
      // user just asked to stop (WCAG 2.2.2).
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );

      root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      moveFocus(null, playToggle());
      click(playToggle());
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");

      moveFocus(playToggle(), null);
      root().dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
      vi.advanceTimersByTime(2000);

      expect(states()).toEqual(["active", "inactive", "inactive"]);
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
    });

    it("keeps the intent through a focus move that follows an explicit play", async () => {
      await start('data-stimeo--carousel-interval-value="500"');
      click(playToggle());
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");

      moveFocus(playToggle(), pickers()[0] ?? null);

      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      expect(root().getAttribute("data-stimeo--carousel-autoplay-value")).toBe("true");
    });

    it("suspends autoplay while the tab is hidden", async () => {
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const visibility = vi.spyOn(document, "visibilityState", "get");

      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);

      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);

      visibility.mockRestore();
    });

    it("connects held while the tab is hidden, and starts once the tab is shown", async () => {
      // `connect()` asks the document whether the tab is hidden, so a carousel that
      // connects in a background tab keeps still and reports no run until it is shown.
      document.body.innerHTML = markup(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const edges = recordRunEdges();
      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      await boot();

      expect(root().dataset.state).toBe("paused");
      expect(edges).toEqual([]);
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);

      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      expect(edges).toEqual(["play"]);
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("does not autostart when the user asked for reduced motion", async () => {
      const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(
        (query: string) =>
          ({
            matches: query.includes("prefers-reduced-motion"),
            media: query,
          }) as MediaQueryList,
      );

      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
      // The preference holds the declaration back; it does not rewrite it.
      expect(autoplayAttr()).toBe("true");

      // An explicit press still rotates: the preference suppresses the autostart,
      // not the control.
      click(playToggle());
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
      expect(autoplayAttr()).toBe("true");

      matchMedia.mockRestore();
    });

    it("keeps holding a declared autoplay back when a morph re-renders the same declaration", async () => {
      // The attribute still reads what the page declared, so a morph carrying the
      // same markup is no change at all and the preference keeps its hold.
      const matchMedia = preferReducedMotion();
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );

      root().setAttribute(AUTOPLAY_ATTR, "true");
      await vi.advanceTimersByTimeAsync(0);

      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
      matchMedia.mockRestore();
    });

    it("follows an autoplay Value the page turns on at runtime under reduced motion", async () => {
      // The preference holds back the intent declared at connect; an intent the page
      // states afterwards is followed, as the user's press is.
      const matchMedia = preferReducedMotion();
      await start('data-stimeo--carousel-interval-value="500"');

      root().setAttribute(AUTOPLAY_ATTR, "true");
      await vi.advanceTimersByTimeAsync(0);

      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
      matchMedia.mockRestore();
    });

    it("hard-stops autoplay at the last slide when loop is off", async () => {
      await start(
        'data-stimeo--carousel-loop-value="false" data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      vi.advanceTimersByTime(500); // -> slide 2
      expect(states()).toEqual(["inactive", "active", "inactive"]);

      vi.advanceTimersByTime(500); // -> slide 3 (last): nothing left to advance to
      expect(states()).toEqual(["inactive", "inactive", "active"]);
      // With nowhere to go the toggle reads off and unavailable…
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      expect(playToggle().getAttribute("aria-disabled")).toBe("true");
      // …while the declaration stays as the page wrote it…
      expect(autoplayAttr()).toBe("true");

      // …and the interval is gone — further time never wraps or re-advances.
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["inactive", "inactive", "active"]);
    });

    it("rotates again once a move back from the non-looping end leaves somewhere to go", async () => {
      // The run-out is a state of the slide set, not a stop the user asked for, so
      // the declared intent takes effect again as soon as a slide lies ahead.
      await start(
        'data-stimeo--carousel-loop-value="false" data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      vi.advanceTimersByTime(1000); // -> slide 3 (last)
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");

      click(stepControl("prev"));
      expect(states()).toEqual(["inactive", "active", "inactive"]);
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      expect(playToggle().hasAttribute("aria-disabled")).toBe(false);

      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "inactive", "active"]);
      expect(autoplayAttr()).toBe("true");
    });

    it("keeps a declared autoplay on a carousel with nothing to rotate, and rotates once slides arrive", async () => {
      // The page's declaration is delivered once and never answered with a write;
      // the toggle reads off only while a single slide leaves nowhere to go.
      const deliveries: string[] = [];
      document.body.innerHTML = skewedMarkup(
        1,
        1,
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      application = Application.start();
      application.register(
        "stimeo--carousel",
        class extends CarouselController {
          override autoplayValueChanged(): void {
            deliveries.push(String(this.autoplayValue));
            super.autoplayValueChanged();
          }
        },
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);

      expect(deliveries).toEqual(["true"]);
      expect(autoplayAttr()).toBe("true");
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      expect(playToggle().getAttribute("aria-disabled")).toBe("true");

      const tablist = document.querySelector('[role="tablist"]') as HTMLElement;
      for (const n of [2, 3]) {
        const slide = document.createElement("div");
        slide.id = `s${n}`;
        slide.setAttribute("role", "tabpanel");
        slide.setAttribute("aria-label", String(n));
        slide.setAttribute("data-stimeo--carousel-target", "slide");
        viewport().appendChild(slide);
        const picker = document.createElement("button");
        picker.id = `d${n}`;
        picker.type = "button";
        picker.setAttribute("role", "tab");
        picker.setAttribute("aria-label", `Slide ${n}`);
        picker.setAttribute("data-stimeo--carousel-target", "picker");
        tablist.appendChild(picker);
      }
      await vi.advanceTimersByTimeAsync(0);

      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      expect(playToggle().hasAttribute("aria-disabled")).toBe(false);
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
      expect(deliveries).toEqual(["true"]);
    });

    it("marks the toggle unavailable when there is nothing to rotate", async () => {
      await startWith(skewedMarkup(1, 1));
      const log: string[] = [];
      root().addEventListener("stimeo--carousel:play", () => log.push("play"));
      expect(playToggle().getAttribute("aria-disabled")).toBe("true");

      click(playToggle());

      // A toggle that publishes itself as unavailable does not touch the intent
      // at all — the Value is never written, not written and normalized back.
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      expect(root().hasAttribute("data-stimeo--carousel-autoplay-value")).toBe(false);
      expect(log).toEqual([]);
    });

    it("follows an interval changed while the rotation is running", async () => {
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="1000"',
      );
      const log: string[] = [];
      root().addEventListener("stimeo--carousel:play", () => log.push("play"));
      root().addEventListener("stimeo--carousel:pause", () => log.push("pause"));

      root().setAttribute("data-stimeo--carousel-interval-value", "100");
      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersByTime(100);

      expect(states()).toEqual(["inactive", "active", "inactive"]);
      // Re-arming is the same state, so it is not reported as a transition.
      expect(log).toEqual([]);
    });

    it("falls back to the default interval for a declaration it cannot read", async () => {
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="oops"',
      );
      vi.advanceTimersByTime(100);
      expect(states()).toEqual(["active", "inactive", "inactive"]);

      vi.advanceTimersByTime(4900); // the 5000ms default
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("follows an autoplay Value the page changes at runtime", async () => {
      await start('data-stimeo--carousel-interval-value="500"');
      root().setAttribute("data-stimeo--carousel-autoplay-value", "true");
      await vi.advanceTimersByTimeAsync(0);

      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("re-evaluates the non-looping end when loop is turned off at runtime", async () => {
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      vi.advanceTimersByTime(500);
      vi.advanceTimersByTime(500); // -> last slide, still looping

      root().setAttribute("data-stimeo--carousel-loop-value", "false");
      await vi.advanceTimersByTimeAsync(0);

      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["inactive", "inactive", "active"]);
      expect(autoplayAttr()).toBe("true");

      // Looping again leaves somewhere to go, and the declared intent rotates again.
      root().setAttribute("data-stimeo--carousel-loop-value", "true");
      await vi.advanceTimersByTimeAsync(0);

      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
    });

    it("keeps a slide move the page writes in the same batch as a loop change, and reports it once", async () => {
      await start();
      const reports: string[] = [];
      for (const type of ["change", "reconcile"]) {
        root().addEventListener(`stimeo--carousel:${type}`, (event) =>
          reports.push(`${type} ${(event as CustomEvent<{ index: number }>).detail.index}`),
        );
      }

      // One batch, as a morph writes it: loop goes off and the second slide becomes current.
      root().setAttribute("data-stimeo--carousel-loop-value", "false");
      slides()[0]?.setAttribute("data-state", "inactive");
      slides()[1]?.setAttribute("data-state", "active");
      await vi.advanceTimersByTimeAsync(0);

      expect(states()).toEqual(["inactive", "active", "inactive"]);
      expect(selected()).toEqual(["false", "true", "false"]);
      expect(reports).toEqual(["reconcile 1"]);
    });

    it("reports nothing and publishes once when loop changes at runtime", async () => {
      await start();
      const reports: string[] = [];
      for (const type of ["change", "reconcile"]) {
        root().addEventListener(`stimeo--carousel:${type}`, () => reports.push(type));
      }
      const passes = publishingPasses();

      root().setAttribute("data-stimeo--carousel-loop-value", "false");
      await vi.advanceTimersByTimeAsync(0);

      // The index stays where it was, so nothing is reported.
      expect(reports).toEqual([]);
      expect(passes()).toBe(1);
      expect(stepControl("prev").getAttribute("aria-disabled")).toBe("true");
      expect(states()).toEqual(["active", "inactive", "inactive"]);
    });

    it("clears the autoplay interval of a tree that leaves the document, silently", async () => {
      // A node on its way out keeps the markup it had: no reader is left for a
      // `pause`, and the timer goes at once.
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const host = root();
      const held = slides();
      const edges = recordRunEdges();
      const controller = application.getControllerForElementAndIdentifier(
        host,
        "stimeo--carousel",
      ) as CarouselController;

      host.remove();
      controller.disconnect();
      vi.advanceTimersByTime(2000);

      expect(held.map((slide) => slide.getAttribute("data-state"))).toEqual([
        "active",
        "inactive",
        "inactive",
      ]);
      expect(edges).toEqual([]);
      expect(host.dataset.state).toBe("playing");
    });

    it("ends the run with pause when no reconnect follows a disconnect", async () => {
      // An element left in the document with no reconnect — the application
      // stopping, the element leaving a scoped root — is still read, so the run it
      // heard start is heard ending once the one-microtask probe finds no reconnect.
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const edges = recordRunEdges();
      const controller = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--carousel",
      ) as CarouselController;

      controller.disconnect();
      await Promise.resolve();

      expect(edges).toEqual(["pause"]);
      expect(root().dataset.state).toBe("paused");
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
    });

    it("ends the run once when an ambiguous disconnect is followed by a definite one", async () => {
      // The probe the first disconnect queued is disarmed by the second, and the
      // end of the run is reported a single time however many disconnects follow.
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const host = root();
      const edges = recordRunEdges();
      const controller = application.getControllerForElementAndIdentifier(
        host,
        "stimeo--carousel",
      ) as CarouselController;

      controller.disconnect(); // the element and its identifier are both still there
      host.setAttribute("data-controller", "");
      controller.disconnect();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);

      expect(edges).toEqual(["pause"]);
      expect(host.dataset.state).toBeUndefined();
    });

    it("ends the run with pause when the identifier leaves a carousel still in the document", async () => {
      // A morph that drops the controller keeps the element, and the level hook
      // must stop claiming a rotation nothing drives any more: it reads `paused`
      // where `pause` is heard, and goes back to the author's value after that.
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const host = root();
      const edges = recordRunEdges();
      const heard: unknown[] = [];
      host.addEventListener("stimeo--carousel:pause", () => heard.push(host.dataset.state));

      host.setAttribute("data-controller", "");
      await vi.advanceTimersByTimeAsync(0);

      expect(edges).toEqual(["pause"]);
      expect(heard).toEqual(["paused"]);
      expect(host.dataset.state).toBeUndefined();
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual([null, null, null]);
      expect(slides().map((slide) => slide.hidden)).toEqual([false, true, true]);
      expect(slides().map((slide) => slide.hasAttribute("inert"))).toEqual([false, false, false]);
    });

    it("keeps the rotation and its phase across an in-page move, reporting nothing", async () => {
      // The move reconnects the same instance with the run unchanged: there is no
      // edge to report, and the interval keeps counting from where it was.
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const edges = recordRunEdges();
      vi.advanceTimersByTime(300);

      await moveRoot();
      expect(edges).toEqual([]);
      expect(root().dataset.state).toBe("playing");

      vi.advanceTimersByTime(200); // 500ms since the rotation started
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("reports pause when an in-page move lands where the rotation is held back", async () => {
      preferReducedMotion();
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const edges = recordRunEdges();
      click(playToggle());
      expect(edges).toEqual(["play"]);

      await moveRoot();

      expect(edges).toEqual(["play", "pause"]);
      expect(root().dataset.state).toBe("paused");
    });

    it("keeps the hover suspension across an in-page move until the pointer moves off the carousel", async () => {
      // Stimulus hands an in-page move to the same controller instance, and the
      // element leaves the pointer without ever firing mouseleave, while `:hover` may
      // still answer from before the move. The suspension stays until the pointer moves.
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));

      await moveRoot();
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
      expect(root().dataset.state).toBe("paused");

      // The engine answers `:hover` afresh once the pointer moves; here it is elsewhere.
      movePointer();
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
    });

    it("reports play once the pointer moves and finds a moved hover-paused carousel away from it", async () => {
      // The move keeps the suspension; the first pointer movement reads `:hover` afresh,
      // so the run the hover suspended starts then, and its start is reported as the edge
      // it is.
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const edges = recordRunEdges();
      root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      expect(edges).toEqual(["pause"]);

      await moveRoot();
      expect(edges).toEqual(["pause"]);

      movePointer();
      expect(edges).toEqual(["pause", "play"]);
      expect(root().dataset.state).toBe("playing");
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("reports pause when the reconnect finds the pointer over the moved carousel", async () => {
      // The reconnect suspends the rotation on whatever `:hover` answers at that
      // moment; the stub gives that answer directly, and the stop is its edge. The
      // pointer's next movement confirms it.
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const edges = recordRunEdges();
      stubHover(() => true);

      await moveRoot();
      expect(edges).toEqual(["pause"]);
      expect(root().dataset.state).toBe("paused");

      movePointer();
      vi.advanceTimersByTime(2000);
      expect(edges).toEqual(["pause"]);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
    });

    it("lifts a suspension the reconnect read from a stale `:hover` once the pointer moves", async () => {
      // After a move `:hover` can still answer from before it, and no mouseleave reaches
      // the moved node. The pointer's next movement is what tells the carousel it left.
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const edges = recordRunEdges();
      let hovered = true;
      stubHover(() => hovered);
      await moveRoot();
      expect(edges).toEqual(["pause"]);

      hovered = false;
      movePointer();

      expect(edges).toEqual(["pause", "play"]);
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("reads the pointer on the first movement after the move only", async () => {
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const watch = watchPointerListener();
      let hovered = true;
      stubHover(() => hovered);
      await moveRoot();
      expect(watch.listening()).toBe(true);

      movePointer();
      expect(watch.listening()).toBe(false);

      // Past the first movement the carousel's own mouseleave says when the pointer leaves.
      hovered = false;
      movePointer();
      expect(root().dataset.state).toBe("paused");
    });

    it("stops listening for the pointer when the controller disconnects", async () => {
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const watch = watchPointerListener();
      root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      await moveRoot();
      expect(watch.listening()).toBe(true);

      const controller = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--carousel",
      ) as CarouselController;
      controller.disconnect();

      expect(watch.listening()).toBe(false);
    });

    it("leaves a pause called after the move to the calls and events that follow it", async () => {
      // A newer answer about the pointer suspension ends the wait on the next movement,
      // so that movement cannot lift a suspension the page asked for itself.
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const watch = watchPointerListener();
      root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      await moveRoot();
      const controller = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--carousel",
      ) as CarouselController;

      controller.pause();
      expect(watch.listening()).toBe(false);
      movePointer();
      vi.advanceTimersByTime(2000);

      expect(root().dataset.state).toBe("paused");
      expect(states()).toEqual(["active", "inactive", "inactive"]);
    });

    it("suspends a carousel the pointer reads over when it first connects, until the pointer moves off it", async () => {
      document.body.innerHTML = markup(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      let hovered = true;
      stubHover(() => hovered);
      await boot();
      expect(root().dataset.state).toBe("paused");

      hovered = false;
      movePointer();

      expect(root().dataset.state).toBe("playing");
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("carries no pointer suspension into a connect that follows a disconnect without an immediate reconnect", async () => {
      // Let the disconnect's microtask finish before reconnecting the same controller.
      // The later connect reads the pointer state afresh.
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      const controller = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--carousel",
      ) as CarouselController;

      controller.disconnect();
      await Promise.resolve(); // no reconnect: the probe ends the run
      controller.connect();

      expect(root().dataset.state).toBe("playing");
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("holds the declared intent back again under reduced motion after an in-page move", async () => {
      // The press lifts the hold for the connection it happens in. An in-page move
      // connects the same instance again, every connect reads the preference afresh,
      // and the declaration the hold applies to stays as the page wrote it.
      preferReducedMotion();
      document.body.innerHTML = `<div id="from"></div><div id="to"></div>`;
      (document.getElementById("from") as HTMLElement).innerHTML = markup(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      await boot();
      click(playToggle());
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      expect(root().dataset.state).toBe("playing");

      (document.getElementById("to") as HTMLElement).appendChild(root());
      await vi.advanceTimersByTimeAsync(0);

      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      expect(root().dataset.state).toBe("paused");
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
      expect(autoplayAttr()).toBe("true");
    });

    it("reads focus afresh at an in-page move, holding while it stays inside and starting once it has gone", async () => {
      // A move reconnects the same instance, and `connect()` asks the document where
      // focus is: still inside, the suspension holds with no edge; gone, the run starts
      // and reports it.
      await startMovable(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const edges = recordRunEdges();
      const focused = vi.spyOn(document, "activeElement", "get").mockReturnValue(playToggle());
      moveFocus(null, playToggle());
      expect(edges).toEqual(["pause"]);

      await moveRoot();
      expect(edges).toEqual(["pause"]);
      vi.advanceTimersByTime(1000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);

      focused.mockReturnValue(document.body);
      await moveRoot();
      expect(edges).toEqual(["pause", "play"]);
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });
  });

  describe("play toggle labels", () => {
    /** A label pair authored for a carousel that is not rotating. */
    const stoppedPair = `
        <span aria-hidden="true" data-stimeo--carousel-target="onLabel" hidden>❚❚</span>
        <span aria-hidden="true" data-stimeo--carousel-target="offLabel">▶</span>`;
    /** The same pair authored the other way round. */
    const rotatingPair = `
        <span aria-hidden="true" data-stimeo--carousel-target="onLabel">❚❚</span>
        <span aria-hidden="true" data-stimeo--carousel-target="offLabel" hidden>▶</span>`;
    /** A pair with no authored visibility on either half. */
    const barePair = `
        <span aria-hidden="true" data-stimeo--carousel-target="onLabel">❚❚</span>
        <span aria-hidden="true" data-stimeo--carousel-target="offLabel">▶</span>`;

    /** The default carousel with `inner` as the play toggle's content. */
    const toggleMarkup = (inner: string, attrs = "") =>
      markup(attrs).replace('<span aria-hidden="true">▶</span>', inner);

    /** The same carousel with a second play toggle, each carrying its own content. */
    const twoToggles = (first: string, second: string, attrs = "") =>
      toggleMarkup(first, attrs).replace(
        '<div data-stimeo--carousel-target="viewport">',
        `<button type="button" aria-label="Autoplay (caption)"
            data-stimeo--carousel-target="playToggle"
            data-action="stimeo--carousel#togglePlay">${second}</button>
    <div data-stimeo--carousel-target="viewport">`,
      );

    const playToggles = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>("[data-stimeo--carousel-target='playToggle']"),
      );
    /** Whether each half of the pair inside `host` is hidden, in on/off order. */
    const pairIn = (host: HTMLElement): Array<HTMLElement["hidden"] | undefined> =>
      (["onLabel", "offLabel"] as const).map(
        (name) =>
          host.querySelector<HTMLElement>(`[data-stimeo--carousel-target='${name}']`)?.hidden,
      );
    const pair = () => pairIn(playToggle());

    it("shows the half the rotation state belongs to, in both directions", async () => {
      await startWith(toggleMarkup(stoppedPair, 'data-stimeo--carousel-interval-value="500"'));
      expect(pair()).toEqual([true, false]);

      click(playToggle());
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      expect(pair()).toEqual([false, true]);

      click(playToggle());
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      expect(pair()).toEqual([true, false]);
    });

    it("corrects a pair the markup authored against the rotation state", async () => {
      // Which half shows is a pure function of the state, so an authored `hidden`
      // is settled by the first reflection rather than read back.
      await startWith(
        toggleMarkup(
          stoppedPair,
          'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
        ),
      );

      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
      expect(pair()).toEqual([false, true]);
    });

    it("settles a pair that carries no authored visibility, reporting nothing", async () => {
      // The opening reflection is normalization, not a state change, so it stays
      // silent on every event this controller publishes.
      const reports: string[] = [];
      const record = (event: Event) => reports.push(event.type);
      const types = ["change", "play", "pause", "reconcile"].map(
        (name) => `stimeo--carousel:${name}`,
      );
      for (const type of types) document.body.addEventListener(type, record);

      await startWith(toggleMarkup(barePair));
      await vi.advanceTimersByTimeAsync(0);

      expect(pair()).toEqual([true, false]);
      expect(reports).toEqual([]);
      for (const type of types) document.body.removeEventListener(type, record);
    });

    it("leaves a toggle's lone half as the author wrote it", async () => {
      // A toggle's lone half keeps its authored visibility; reflection needs both
      // halves inside the same toggle.
      await startWith(
        twoToggles(
          stoppedPair,
          '<span aria-hidden="true" data-stimeo--carousel-target="onLabel">❚❚</span>',
          'data-stimeo--carousel-interval-value="500"',
        ),
      );
      const lone = playToggles()[1] as HTMLElement;
      expect(pairIn(playToggles()[0] as HTMLElement)).toEqual([true, false]);
      expect(pairIn(lone)).toEqual([false, undefined]);

      click(playToggles()[0] as HTMLElement);

      expect(pairIn(playToggles()[0] as HTMLElement)).toEqual([false, true]);
      expect(pairIn(lone)).toEqual([false, undefined]);
    });

    it("reflects each play toggle from the pair that sits inside it", async () => {
      // The two toggles hold different material: the whole pair follows the
      // rotation in both directions, while the toggle holding a single half keeps
      // what the author wrote through the very transition that moves the pair.
      await startWith(
        twoToggles(
          rotatingPair,
          '<span aria-hidden="true" data-stimeo--carousel-target="offLabel" hidden>▶</span>',
          'data-stimeo--carousel-interval-value="500"',
        ),
      );
      const paired = playToggles()[0] as HTMLElement;
      const lone = playToggles()[1] as HTMLElement;
      expect(pairIn(paired)).toEqual([true, false]);
      expect(pairIn(lone)).toEqual([undefined, true]);

      click(paired);

      expect(paired.getAttribute("aria-pressed")).toBe("true");
      expect(pairIn(paired)).toEqual([false, true]);
      expect(pairIn(lone)).toEqual([undefined, true]);
    });

    it("settles a whole play toggle that joins after connect", async () => {
      await startWith(toggleMarkup(stoppedPair));

      /** The target callback reflects rotation intent on a toggle with no label targets. */
      const late = document.createElement("button");
      late.type = "button";
      late.innerHTML = '<span aria-hidden="true">▶</span>';
      late.setAttribute("aria-label", "Autoplay (caption)");
      late.setAttribute("data-stimeo--carousel-target", "playToggle");
      playToggle().after(late);
      await vi.advanceTimersByTimeAsync(0);

      expect(late.getAttribute("aria-pressed")).toBe("false");
    });

    it("reflects a pair completed by an on half that arrives after connect", async () => {
      // A half joining a connected toggle is a childList change, which the
      // state-attribute observer does not report: only the target callback does.
      await startWith(
        toggleMarkup(
          '<span aria-hidden="true" data-stimeo--carousel-target="offLabel" hidden>▶</span>',
        ),
      );
      expect(pair()).toEqual([undefined, true]);

      const half = document.createElement("span");
      half.setAttribute("data-stimeo--carousel-target", "onLabel");
      half.setAttribute("aria-hidden", "true");
      half.textContent = "❚❚";
      playToggle().appendChild(half);
      await vi.advanceTimersByTimeAsync(0);

      expect(pair()).toEqual([true, false]);
    });

    it("reflects a pair completed by an off half that arrives after connect", async () => {
      await startWith(
        toggleMarkup('<span aria-hidden="true" data-stimeo--carousel-target="onLabel">❚❚</span>'),
      );
      expect(pair()).toEqual([false, undefined]);

      const half = document.createElement("span");
      half.setAttribute("data-stimeo--carousel-target", "offLabel");
      half.setAttribute("aria-hidden", "true");
      half.hidden = true;
      half.textContent = "▶";
      playToggle().appendChild(half);
      await vi.advanceTimersByTimeAsync(0);

      expect(pair()).toEqual([true, false]);
    });

    it("leaves the rotation for the opening pass to publish", async () => {
      // The authored halves connect ahead of `connect()`, where the suspensions
      // and the reduced-motion hold settle. Publishing from a half that arrived
      // first would report a rotation that never runs.
      const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(
        (query: string) =>
          ({
            matches: query.includes("prefers-reduced-motion"),
            media: query,
          }) as MediaQueryList,
      );
      const reports: string[] = [];
      const record = (event: Event) => reports.push(event.type);
      document.body.addEventListener("stimeo--carousel:play", record);
      document.body.addEventListener("stimeo--carousel:pause", record);

      await startWith(
        toggleMarkup(
          barePair,
          'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
        ),
      );

      expect(reports).toEqual([]);
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      expect(pair()).toEqual([true, false]);

      document.body.removeEventListener("stimeo--carousel:play", record);
      document.body.removeEventListener("stimeo--carousel:pause", record);
      matchMedia.mockRestore();
    });

    it("moves a label only on a transition, leaving the observer nothing to repair", async () => {
      // The controller watches `hidden` across its own subtree, so a label written
      // on every reflection would feed it a pass for every pass.
      await startWith(toggleMarkup(stoppedPair, 'data-stimeo--carousel-interval-value="1000"'));
      const repairs: unknown[] = [];
      root().addEventListener("stimeo--carousel:reconcile", (event) => {
        repairs.push((event as CustomEvent).detail);
      });
      const writes: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          writes.push(
            (record.target as HTMLElement).getAttribute("data-stimeo--carousel-target") as string,
          );
        }
      });
      observer.observe(root(), { subtree: true, attributes: true, attributeFilter: ["hidden"] });

      click(playToggle());
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);

      // One transition is one write per half, and no repair follows it.
      expect(pair()).toEqual([false, true]);
      expect(writes).toEqual(["onLabel", "offLabel"]);
      expect(repairs).toEqual([]);

      // Re-arming at a new interval reflects the same rotation state again.
      root().setAttribute("data-stimeo--carousel-interval-value", "100");
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);

      expect(pair()).toEqual([false, true]);
      expect(writes).toEqual(["onLabel", "offLabel"]);
      expect(repairs).toEqual([]);
      observer.disconnect();
    });
  });

  describe("published state", () => {
    it("marks the step control a non-looping carousel cannot reach", async () => {
      await start('data-stimeo--carousel-loop-value="false"');
      expect(stepControl("prev").getAttribute("aria-disabled")).toBe("true");
      expect(stepControl("next").hasAttribute("aria-disabled")).toBe(false);

      click(stepControl("next"));
      expect(stepControl("prev").hasAttribute("aria-disabled")).toBe(false);
      expect(stepControl("next").hasAttribute("aria-disabled")).toBe(false);

      click(stepControl("next"));
      expect(stepControl("next").getAttribute("aria-disabled")).toBe("true");
    });

    it("leaves both step controls reachable while the carousel loops", async () => {
      await start();
      expect(stepControl("prev").hasAttribute("aria-disabled")).toBe(false);
      expect(stepControl("next").hasAttribute("aria-disabled")).toBe(false);
    });

    it("switches the slide container's live region with the rotation", async () => {
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      expect(viewport().getAttribute("aria-live")).toBe("off");
      expect(viewport().getAttribute("aria-atomic")).toBe("false");

      click(playToggle());
      expect(viewport().getAttribute("aria-live")).toBe("polite");
    });

    it("returns every leased attribute on disconnect", async () => {
      await start('data-stimeo--carousel-loop-value="false"');
      expect(stepControl("prev").getAttribute("aria-disabled")).toBe("true");

      const controller = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--carousel",
      ) as CarouselController;
      controller.disconnect();

      expect(stepControl("prev").hasAttribute("aria-disabled")).toBe(false);
      expect(viewport().hasAttribute("aria-live")).toBe(false);
      expect(viewport().hasAttribute("aria-atomic")).toBe(false);
      expect(playToggle().hasAttribute("aria-pressed")).toBe(false);
    });

    it("keeps every leased attribute through turbo:before-cache, which also fires on a page that stays", async () => {
      await start('data-stimeo--carousel-loop-value="false"');
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");

      document.dispatchEvent(new Event("turbo:before-cache"));

      expect(stepControl("prev").getAttribute("aria-disabled")).toBe("true");
      expect(viewport().getAttribute("aria-live")).toBe("polite");
      expect(viewport().getAttribute("aria-atomic")).toBe("false");
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
      const snapshot = root().cloneNode(true) as HTMLElement;
      expect(
        snapshot
          .querySelector("[data-stimeo--carousel-target='playToggle']")
          ?.getAttribute("aria-pressed"),
      ).toBe("false");
    });

    it("gives the author's attributes back on a page restored from the cache", async () => {
      await start('data-stimeo--carousel-loop-value="false"');
      application = await restoreFromCache(
        application,
        (restored) => restored.register("stimeo--carousel", CarouselController),
        () => vi.advanceTimersByTimeAsync(0),
      );
      expect(stepControl("prev").getAttribute("aria-disabled")).toBe("true");

      carousel().disconnect();

      expect(stepControl("prev").hasAttribute("aria-disabled")).toBe(false);
      expect(viewport().hasAttribute("aria-live")).toBe(false);
      expect(viewport().hasAttribute("aria-atomic")).toBe(false);
      expect(
        viewport()
          .getAttributeNames()
          .filter((name) => name.endsWith("-lease")),
      ).toEqual([]);
    });
  });

  it("has no machine-detectable a11y violations", async () => {
    await startReal();
    await expectNoA11yViolations(root());
  });

  // Speech-order check over the picker tablist: role, name, and selected
  // state are announced in order so a lost role/state surfaces as a diff.
  it("announces the tablist pickers with roles and selected state", async () => {
    await startReal();
    const tablist = document.querySelector<HTMLElement>("[role='tablist']") as HTMLElement;
    const phrases = await captureSpeech({ container: tablist, steps: 3 });
    expect(phrases).toEqual([
      "tablist, Slides, orientated horizontally",
      "tab, Slide 1, selected, position 1, set size 3",
      "tab, Slide 2, not selected, position 2, set size 3",
      "tab, Slide 3, not selected, position 3, set size 3",
    ]);
  });

  describe("wiring", () => {
    /** The actionless carousel, rotating every 500ms. */
    const rotatingActionless = () =>
      actionlessMarkup().replace(
        'aria-label="Featured"',
        'aria-label="Featured" data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );

    it("drives every control with no data-action in the markup", async () => {
      await startWith(actionlessMarkup());
      expect(root().hasAttribute("data-action")).toBe(false);

      click(stepControl("next"));
      expect(states()).toEqual(["inactive", "active", "inactive"]);

      click(stepControl("prev"));
      expect(states()).toEqual(["active", "inactive", "inactive"]);

      click(pickers()[2]);
      expect(states()).toEqual(["inactive", "inactive", "active"]);

      press(pickers()[2], "ArrowLeft");
      expect(document.activeElement).toBe(pickers()[1]);

      click(playToggle());
      expect(playToggle().getAttribute("aria-pressed")).toBe("true");
    });

    it("suspends and resumes from delegated hover with no data-action", async () => {
      await startWith(
        actionlessMarkup().replace(
          'aria-label="Featured"',
          'aria-label="Featured" data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
        ),
      );

      root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      vi.advanceTimersByTime(1000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);

      root().dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it("handles one interaction once when an authored action and the delegation overlap", async () => {
      // The default fixture wires every control with data-action, so both paths
      // see each event; a second handling would step two slides, not one.
      await start();
      const detail: unknown[] = [];
      root().addEventListener("stimeo--carousel:change", (event) => {
        detail.push((event as CustomEvent).detail);
      });

      click(stepControl("next"));
      expect(states()).toEqual(["inactive", "active", "inactive"]);

      click(stepControl("prev"));
      expect(states()).toEqual(["active", "inactive", "inactive"]);

      expect(detail).toEqual([
        { index: 1, total: 3, reason: "user" },
        { index: 0, total: 3, reason: "user" },
      ]);
    });

    it("publishes once for a hover or focus move the authored pause and resume also hear", async () => {
      // The default fixture binds all four on the root, where the delegation listens too.
      await start(
        'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
      );
      const outside = document.createElement("button");
      document.body.append(outside);
      const counted = publishingPasses();
      let seen = 0;
      const passes = (interaction: () => void) => {
        interaction();
        const total = counted();
        const these = total - seen;
        seen = total;
        return these;
      };

      const counts = [
        passes(() => root().dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }))),
        passes(() => root().dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }))),
        passes(() => moveFocus(null, pickers()[0] ?? null)),
        passes(() => moveFocus(pickers()[0] ?? null, outside)),
      ];
      expect(counts).toEqual([1, 1, 1, 1]);
    });

    it("moves picker focus once for a key both wirings hear, even when it cannot be cancelled", async () => {
      /** This keydown has `cancelable: false`, so `defaultPrevented` cannot record handling. */
      await start();
      const focus = vi.spyOn(pickers()[1] as HTMLElement, "focus");

      pressKey(pickers()[0] as HTMLElement, "ArrowRight", { bubbles: true, cancelable: false });

      expect(document.activeElement).toBe(pickers()[1]);
      expect(focus).toHaveBeenCalledTimes(1);
    });

    it("yields a control a descendant already consumed", async () => {
      // Composition: an icon inside the control that claims the click owns it,
      // and neither the authored action nor the delegated path may act.
      await start();
      const consume = (host: HTMLElement) => {
        const icon = document.createElement("span");
        host.append(icon);
        icon.addEventListener("click", (event) => event.preventDefault());
        icon.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      };

      consume(stepControl("next"));
      consume(stepControl("prev"));
      consume(pickers()[2] as HTMLElement);
      consume(playToggle());

      expect(states()).toEqual(["active", "inactive", "inactive"]);
      expect(selected()).toEqual(["true", "false", "false"]);
      expect(playToggle().getAttribute("aria-pressed")).toBe("false");
    });

    it("ignores a picker key pressed on a control that is not a picker", async () => {
      // The delegated keydown sees every key in the carousel; only a picker's
      // may move the roving position.
      await startWith(actionlessMarkup());
      stepControl("next").focus();

      press(stepControl("next"), "ArrowRight");

      expect(document.activeElement).toBe(stepControl("next"));
      expect(pickers().map((picker) => picker.tabIndex)).toEqual([0, -1, -1]);
    });

    it("holds the delegated focus suspension while focus moves between own controls", async () => {
      // Without data-action the delegated focusout is the only path, so this is
      // where the relatedTarget check has to hold.
      await startWith(
        actionlessMarkup().replace(
          'aria-label="Featured"',
          'aria-label="Featured" data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="500"',
        ),
      );
      const log: string[] = [];
      root().addEventListener("stimeo--carousel:play", () => log.push("play"));
      root().addEventListener("stimeo--carousel:pause", () => log.push("pause"));

      moveFocus(null, pickers()[0] ?? null);
      expect(log).toEqual(["pause"]);

      moveFocus(pickers()[0] ?? null, pickers()[1] ?? null);
      moveFocus(pickers()[1] ?? null, stepControl("next"));

      expect(log).toEqual(["pause"]);
      vi.advanceTimersByTime(2000);
      expect(states()).toEqual(["active", "inactive", "inactive"]);
    });

    it("resumes from a delegated focus that leaves the carousel with no data-action", async () => {
      await startWith(rotatingActionless());
      const edges = recordRunEdges();
      const outside = document.createElement("button");
      document.body.append(outside);

      moveFocus(null, pickers()[0] ?? null);
      moveFocus(pickers()[0] ?? null, outside);

      expect(edges).toEqual(["pause", "play"]);
      vi.advanceTimersByTime(500);
      expect(states()).toEqual(["inactive", "active", "inactive"]);
    });

    it.each([
      { type: "click", fire: () => click(stepControl("next")) },
      { type: "keydown", fire: () => press(pickers()[0], "ArrowRight") },
      { type: "focusin", fire: () => moveFocus(null, pickers()[0] ?? null) },
      { type: "focusout", fire: () => moveFocus(pickers()[0] ?? null, null) },
      { type: "mouseenter", fire: () => root().dispatchEvent(new MouseEvent("mouseenter")) },
      { type: "mouseleave", fire: () => root().dispatchEvent(new MouseEvent("mouseleave")) },
      {
        type: "visibilitychange",
        fire: () => document.dispatchEvent(new Event("visibilitychange")),
      },
    ])("hears no delegated $type once disconnect() has run", async ({ fire }) => {
      await startWith(rotatingActionless());
      carousel().disconnect();
      await Promise.resolve(); // no reconnect: the probe ends the run
      const edges = recordRunEdges();

      fire();
      vi.advanceTimersByTime(1000);

      expect(states()).toEqual(["active", "inactive", "inactive"]);
      expect(pickers().map((picker) => picker.tabIndex)).toEqual([0, -1, -1]);
      expect(viewport().hasAttribute("aria-live")).toBe(false);
      expect(edges).toEqual([]);
    });

    it("drives a pair added at runtime with no action of its own", async () => {
      // Delegation is what makes this work: a per-element binding would have to
      // be authored onto the new picker before it could be operated.
      await start();
      const slide = document.createElement("div");
      slide.setAttribute("role", "tabpanel");
      slide.setAttribute("aria-label", "4 of 4");
      slide.setAttribute("data-stimeo--carousel-target", "slide");
      viewport().appendChild(slide);
      const tablist = document.querySelector('[role="tablist"]') as HTMLElement;
      const late = document.createElement("button");
      late.type = "button";
      late.setAttribute("role", "tab");
      late.setAttribute("aria-label", "Slide 4");
      late.setAttribute("data-stimeo--carousel-target", "picker");
      tablist.appendChild(late);
      await vi.advanceTimersByTimeAsync(0);

      press(late, "ArrowLeft");
      expect(document.activeElement).toBe(pickers()[2]);

      click(late);
      expect(selected()).toEqual(["false", "false", "false", "true"]);
      expect(states()).toEqual(["inactive", "inactive", "inactive", "active"]);
    });
  });

  describe("a changing target set", () => {
    it("reconciles a retained element whose state attributes are rewritten in place", async () => {
      // A Turbo morph that keeps the elements swaps only their attributes, so no
      // target connects or disconnects and only the observer can see the change.
      await start();
      const repairs: unknown[] = [];
      root().addEventListener("stimeo--carousel:reconcile", (event) => {
        repairs.push((event as CustomEvent).detail);
      });

      for (const slide of slides()) slide.removeAttribute("data-state");
      pickers()[0]?.setAttribute("aria-selected", "false");
      pickers()[2]?.setAttribute("aria-selected", "true");
      await vi.advanceTimersByTimeAsync(0);

      expect(states()).toEqual(["inactive", "inactive", "active"]);
      expect(repairs).toEqual([{ index: 2, total: 3 }]);
    });

    it("stops recording state-attribute rewrites once disconnect() has run", async () => {
      const observe = vi.spyOn(MutationObserver.prototype, "observe");
      await start();
      const index = observe.mock.calls.findIndex(
        ([target, options]) =>
          target === root() && options?.attributeFilter?.includes("aria-selected") === true,
      );
      const observer = observe.mock.contexts[index];
      observe.mockRestore();
      if (!(observer instanceof MutationObserver)) throw new Error("expected the state observer");

      carousel().disconnect();
      slides()[1]?.setAttribute("data-state", "active");

      expect(observer.takeRecords()).toEqual([]);
    });

    it("does not feed its own repaint back into the observer", async () => {
      // The controller writes the very attributes it watches; an unconditional
      // rewrite would schedule a pass for every pass.
      await start();
      const repairs: unknown[] = [];
      root().addEventListener("stimeo--carousel:reconcile", (event) => {
        repairs.push((event as CustomEvent).detail);
      });

      click(stepControl("next"));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);

      expect(states()).toEqual(["inactive", "active", "inactive"]);
      expect(repairs).toEqual([]);
    });

    it("re-establishes the single selected picker", async () => {
      /**
       * The active slide keeps precedence over the appended picker's `aria-selected`.
       * Reconciliation clears the extra selection.
       */
      await start();
      expect(selected()).toEqual(["true", "false", "false"]);

      const tablist = document.querySelector('[role="tablist"]') as HTMLElement;
      const slide = document.createElement("div");
      slide.id = "s4";
      slide.setAttribute("role", "tabpanel");
      slide.setAttribute("aria-labelledby", "d4");
      slide.setAttribute("data-stimeo--carousel-target", "slide");
      slide.textContent = "Four";
      viewport().appendChild(slide);
      const late = document.createElement("button");
      late.id = "d4";
      late.type = "button";
      late.setAttribute("role", "tab");
      late.setAttribute("aria-selected", "true");
      late.setAttribute("aria-controls", "s4");
      late.setAttribute("aria-label", "Slide 4");
      late.setAttribute("data-stimeo--carousel-target", "picker");
      tablist.appendChild(late);
      await vi.advanceTimersByTimeAsync(0);

      expect(selected()).toEqual(["true", "false", "false", "false"]);
      expect(pickers().map((picker) => picker.tabIndex)).toEqual([0, -1, -1, -1]);
    });

    it("re-establishes the single selected picker when a picker arrives without a slide", async () => {
      // No slide joins with it, so the picker's own target callback is what resolves
      // the second selection.
      await start();
      const late = document.createElement("button");
      late.type = "button";
      late.setAttribute("role", "tab");
      late.setAttribute("aria-selected", "true");
      late.setAttribute("aria-label", "Slide 4");
      late.setAttribute("data-stimeo--carousel-target", "picker");
      (document.querySelector('[role="tablist"]') as HTMLElement).appendChild(late);
      await vi.advanceTimersByTimeAsync(0);

      expect(selected()).toEqual(["true", "false", "false", "false"]);
    });

    it("hides a slide that arrives without a picker and reports the new total", async () => {
      await start();
      const repairs: unknown[] = [];
      root().addEventListener("stimeo--carousel:reconcile", (event) => {
        repairs.push((event as CustomEvent).detail);
      });
      const slide = document.createElement("div");
      slide.setAttribute("role", "tabpanel");
      slide.setAttribute("data-stimeo--carousel-target", "slide");
      viewport().appendChild(slide);
      await vi.advanceTimersByTimeAsync(0);

      expect(states()).toEqual(["active", "inactive", "inactive", "inactive"]);
      expect(slide.hidden).toBe(true);
      expect(repairs).toEqual([{ index: 0, total: 4 }]);
    });

    it("shows the first of two active slides once a script put the carousel elsewhere", async () => {
      await startMovable("");
      click(pickers()[2]);
      const slide = document.createElement("div");
      slide.dataset.state = "active";
      slide.setAttribute("data-stimeo--carousel-target", "slide");

      viewport().prepend(slide);
      await moveRoot();

      expect(states()).toEqual(["active", "inactive", "inactive", "inactive"]);
    });

    it("re-establishes selection and the Tab stop when the active pair is removed", async () => {
      await start();
      click(pickers()[2]);
      expect(states()).toEqual(["inactive", "inactive", "active"]);

      slides()[2]?.remove();
      pickers()[2]?.remove();
      await vi.advanceTimersByTimeAsync(0);

      expect(states()).toEqual(["inactive", "active"]);
      expect(selected()).toEqual(["false", "true"]);
      expect(pickers().map((picker) => picker.tabIndex)).toEqual([-1, 0]);
    });

    it("reports a slide clamped by removal as reconcile, not change", async () => {
      await start();
      click(pickers()[2]);
      const changes: unknown[] = [];
      const repairs: unknown[] = [];
      root().addEventListener("stimeo--carousel:change", (event) => {
        changes.push((event as CustomEvent).detail);
      });
      root().addEventListener("stimeo--carousel:reconcile", (event) => {
        repairs.push((event as CustomEvent).detail);
      });

      slides()[2]?.remove();
      pickers()[2]?.remove();
      await vi.advanceTimersByTimeAsync(0);

      // The clamp onto the nearest surviving slide is the controller's decision.
      expect(repairs).toEqual([{ index: 1, total: 2 }]);
      expect(changes).toEqual([]);
    });

    it("reports a changed total even when the visible slide stays put", async () => {
      // Consumers render "n of m" from the detail, so a set that grew or shrank
      // behind an unmoved index still has to reach them.
      await start();
      const repairs: unknown[] = [];
      root().addEventListener("stimeo--carousel:reconcile", (event) => {
        repairs.push((event as CustomEvent).detail);
      });

      slides()[2]?.remove();
      await vi.advanceTimersByTimeAsync(0);

      expect(repairs).toEqual([{ index: 0, total: 2 }]);
    });

    /** Appends a bare slide so a reconciliation runs against a changed target set. */
    const appendSlide = () => {
      const slide = document.createElement("div");
      slide.setAttribute("role", "tabpanel");
      slide.setAttribute("data-stimeo--carousel-target", "slide");
      viewport().appendChild(slide);
    };

    it("keeps the live active slide when a picker claims a different one", async () => {
      await start();
      click(pickers()[2]);
      expect(states()).toEqual(["inactive", "inactive", "active"]);

      // The page marks a second picker selected. What the reader is actually
      // looking at is the live slide, so it outranks the picker's claim.
      pickers()[0]?.setAttribute("aria-selected", "true");
      appendSlide();
      await vi.advanceTimersByTimeAsync(0);

      expect(states()).toEqual(["inactive", "inactive", "active", "inactive"]);
    });

    it("keeps the live active slide when an inserted slide claims to be active", async () => {
      // Two slides claiming `active` is a conflict only the element the last
      // render actually showed can settle.
      await start();
      click(pickers()[1]);
      expect(states()).toEqual(["inactive", "active", "inactive"]);

      const intruder = document.createElement("div");
      intruder.setAttribute("role", "tabpanel");
      intruder.setAttribute("data-stimeo--carousel-target", "slide");
      intruder.setAttribute("data-state", "active");
      viewport().insertBefore(intruder, viewport().firstChild);
      await vi.advanceTimersByTimeAsync(0);

      expect(states()).toEqual(["inactive", "inactive", "active", "inactive"]);
      expect(slides()[2]?.id).toBe("s2");
    });

    it("falls back to the selected picker when no slide is marked active", async () => {
      await start();
      // A render can arrive with the picker marked and no slide state yet.
      for (const slide of slides()) slide.removeAttribute("data-state");
      pickers()[0]?.setAttribute("aria-selected", "false");
      pickers()[2]?.setAttribute("aria-selected", "true");
      appendSlide();
      await vi.advanceTimersByTimeAsync(0);

      expect(states()).toEqual(["inactive", "inactive", "active", "inactive"]);
    });

    it("falls back to the first position when every slide is removed", async () => {
      await start();
      for (const slide of slides()) slide.remove();
      await vi.advanceTimersByTimeAsync(0);

      // No slide survives, but the tablist still needs exactly one Tab stop.
      expect(pickers().filter((picker) => picker.tabIndex === 0)).toHaveLength(1);
      expect(selected()).toEqual(["true", "false", "false"]);
    });

    it("keeps one Tab stop when only the active picker leaves", async () => {
      await start();
      click(pickers()[2]);
      expect(states()).toEqual(["inactive", "inactive", "active"]);

      // The slide stays and only its picker leaves, so the picker set is shorter
      // than the slide set and the active index falls outside it.
      pickers()[2]?.remove();
      await vi.advanceTimersByTimeAsync(0);

      expect(pickers().filter((picker) => picker.tabIndex === 0)).toHaveLength(1);
      expect(selected().filter((state) => state === "true")).toHaveLength(1);
    });

    it("hands selection and the Tab stop on when the selected picker leaves a settled carousel", async () => {
      // Nothing the controller wrote is still waiting on its observer, so the picker's
      // own target callback is the only thing that answers the removal.
      await start();
      pickers()[0]?.remove();
      await vi.advanceTimersByTimeAsync(0);

      expect(selected()).toEqual(["true", "false"]);
      expect(pickers().map((picker) => picker.tabIndex)).toEqual([0, -1]);
    });
  });

  describe("viewport that arrives or stays", () => {
    const VIEWPORT = "data-stimeo--carousel-target";
    /** A carousel whose viewport wraps a track, so the target can move without the slides. */
    const trackMarkup = (attrs = "", viewportAttrs = "") => `
      <section data-controller="stimeo--carousel" aria-roledescription="carousel"
               aria-label="Featured" ${attrs}>
        <button type="button" aria-label="Slide autoplay"
                data-stimeo--carousel-target="playToggle"><span aria-hidden="true">▶</span></button>
        <div id="outer" data-stimeo--carousel-target="viewport" ${viewportAttrs}>
          <div id="track">
            <div role="group" data-stimeo--carousel-target="slide">One</div>
            <div role="group" data-stimeo--carousel-target="slide" hidden inert>Two</div>
          </div>
        </div>
        <button type="button" aria-label="Next" data-stimeo--carousel-target="next">›</button>
      </section>`;
    const outer = () => document.getElementById("outer") as HTMLElement;
    const track = () => document.getElementById("track") as HTMLElement;
    const settle = () => vi.advanceTimersByTimeAsync(0);
    const ROTATING =
      'data-stimeo--carousel-autoplay-value="true" data-stimeo--carousel-interval-value="1000"';

    it("publishes the live region on a viewport that replaces the current one", async () => {
      await start(ROTATING);
      click(playToggle());
      expect(viewport().getAttribute("aria-live")).toBe("polite");
      const successor = viewport().cloneNode(true) as HTMLElement;
      successor.setAttribute("aria-live", "off");

      viewport().replaceWith(successor);
      await settle();

      expect(viewport()).toBe(successor);
      expect(successor.getAttribute("aria-live")).toBe("polite");
      expect(successor.getAttribute("aria-atomic")).toBe("false");
    });

    it("publishes the live region on an element the viewport target moves to", async () => {
      await startWith(trackMarkup());
      expect(outer().getAttribute("aria-live")).toBe("polite");

      outer().removeAttribute(VIEWPORT);
      track().setAttribute(VIEWPORT, "viewport");
      await settle();

      expect(viewport()).toBe(track());
      expect(track().getAttribute("aria-live")).toBe("polite");
      expect(track().getAttribute("aria-atomic")).toBe("false");
    });

    it("publishes the live region on a viewport that stays after an earlier one leaves", async () => {
      await startWith(trackMarkup(ROTATING));
      expect(outer().getAttribute("aria-live")).toBe("off");
      const successor = document.createElement("div");
      successor.setAttribute(VIEWPORT, "viewport");
      outer().after(successor);
      await settle();
      successor.append(track());
      await settle();
      click(playToggle());
      await settle();
      expect(outer().getAttribute("aria-live")).toBe("polite");
      outer().remove();
      await settle();

      expect(viewport()).toBe(successor);
      expect(successor.getAttribute("aria-live")).toBe("polite");
      expect(successor.getAttribute("aria-atomic")).toBe("false");
    });

    it("brings a viewport up to date without an event", async () => {
      await startWith(trackMarkup(ROTATING));
      const events: string[] = [];
      for (const type of ["change", "reconcile", "play", "pause"]) {
        root().addEventListener(`stimeo--carousel:${type}`, () => events.push(type));
      }
      root().addEventListener("change", () => events.push("native change"));

      outer().removeAttribute(VIEWPORT);
      track().setAttribute(VIEWPORT, "viewport");
      await settle();

      expect(track().getAttribute("aria-live")).toBe("off");
      expect(events).toEqual([]);
    });

    it("keeps working when its only viewport leaves", async () => {
      await startWith(trackMarkup());
      outer().removeAttribute(VIEWPORT);
      await settle();
      click(stepControl("next"));
      await settle();

      expect(states()).toEqual(["inactive", "active"]);
    });

    it("publishes the live region on a viewport that arrives after the only one left", async () => {
      await startWith(trackMarkup());
      outer().removeAttribute(VIEWPORT);
      await settle();

      track().setAttribute(VIEWPORT, "viewport");
      await settle();

      expect(track().getAttribute("aria-live")).toBe("polite");
      expect(track().getAttribute("aria-atomic")).toBe("false");
    });

    it("gives a viewport that stops being one back the live region it was authored without", async () => {
      await startWith(trackMarkup());
      const departed = outer();
      expect(departed.getAttribute("aria-live")).toBe("polite");

      departed.removeAttribute(VIEWPORT);
      await settle();

      expect(departed.hasAttribute("aria-live")).toBe(false);
      expect(departed.hasAttribute("aria-atomic")).toBe(false);
    });

    it("gives a departed viewport back the live region it was authored with", async () => {
      await startWith(trackMarkup(ROTATING, 'aria-live="assertive" aria-atomic="true"'));
      const departed = outer();
      expect(departed.getAttribute("aria-live")).toBe("off");

      departed.removeAttribute(VIEWPORT);
      await settle();

      expect(departed.getAttribute("aria-live")).toBe("assertive");
      expect(departed.getAttribute("aria-atomic")).toBe("true");
    });

    it("keeps a live region the page wrote on a viewport after the last write", async () => {
      await startWith(trackMarkup());
      const departed = outer();
      departed.setAttribute("aria-live", "assertive");

      departed.removeAttribute(VIEWPORT);
      await settle();

      expect(departed.getAttribute("aria-live")).toBe("assertive");
      expect(departed.hasAttribute("aria-atomic")).toBe(false);
    });

    it("gives the viewport back its own live region when the carousel loses its controller", async () => {
      await startWith(trackMarkup(ROTATING, 'aria-live="assertive"'));
      const departed = outer();

      root().removeAttribute("data-controller");
      await settle();

      expect(departed.getAttribute("aria-live")).toBe("assertive");
      expect(departed.hasAttribute("aria-atomic")).toBe(false);
    });

    it("keeps a viewport that moves within the carousel published without touching it", async () => {
      await startWith(trackMarkup());
      const moving = outer();
      const writes: string[] = [];
      new MutationObserver((records) => {
        for (const record of records) {
          if (record.attributeName?.startsWith("aria-")) writes.push(record.attributeName);
        }
      }).observe(moving, { attributes: true });

      root().append(moving);
      await settle();

      expect(viewport()).toBe(moving);
      expect(moving.getAttribute("aria-live")).toBe("polite");
      expect(writes).toEqual([]);
    });

    it("removes controller-added live-region attributes from the viewport on unload", async () => {
      await startWith(trackMarkup());

      application.unload("stimeo--carousel");
      await settle();

      expect(outer().hasAttribute("aria-live")).toBe(false);
      expect(outer().hasAttribute("aria-atomic")).toBe(false);
    });
  });
});

const rotates = (controller: Record<string, () => unknown>) => void controller.togglePlay?.();
const carousel = (part: Part) => `
  <button id="toggle" type="button" data-stimeo--carousel-target="playToggle">Rotate</button>
  <div ${part("viewport")}>
    <div role="group" aria-label="1 of 2" data-stimeo--carousel-target="slide">One</div>
    <div role="group" aria-label="2 of 2" data-stimeo--carousel-target="slide">Two</div>
  </div>
  <div ${part("pickerList", "list")} role="tablist" aria-label="Slides" style="direction: rtl">
    <button id="one" type="button" role="tab" data-stimeo--carousel-target="picker">One</button>
    <button id="two" type="button" role="tab" data-stimeo--carousel-target="picker">Two</button>
    <button id="three" type="button" role="tab" data-stimeo--carousel-target="picker">Three</button>
  </div>`;
describe("a slide whose target attribute is away for a moment", () => {
  let application: Application;

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("still counts, so a step taken meanwhile shows the slide it would without the gap", async () => {
    document.body.innerHTML = markup();
    application = Application.start();
    application.register("stimeo--carousel", CarouselController);
    await tick();
    const [first, second, third] = ["s1", "s2", "s3"].map(
      (id) => document.getElementById(id) as HTMLElement,
    ) as [HTMLElement, HTMLElement, HTMLElement];
    const name = "data-stimeo--carousel-target";
    const next = document.querySelector<HTMLElement>(`[${name}="next"]`);

    second.removeAttribute(name);
    next?.click();
    second.setAttribute(name, "slide");
    await tick();

    expect([first, second, third].map((slide) => slide.dataset.state)).toEqual([
      "inactive",
      "active",
      "inactive",
    ]);
    expect([first, second, third].map((slide) => slide.hidden)).toEqual([true, false, true]);
  });

  it("gets the author's attributes back once it stays away", async () => {
    document.body.innerHTML = markup();
    application = Application.start();
    application.register("stimeo--carousel", CarouselController);
    await tick();
    const second = document.getElementById("s2") as HTMLElement;

    second.removeAttribute("data-stimeo--carousel-target");
    await tick();

    expect(second.dataset.state).toBeUndefined();
    expect([second.hidden, second.hasAttribute("inert")]).toEqual([true, false]);
  });

  it("does not count once it lost the attribute while the carousel was off the page", async () => {
    document.body.innerHTML = markup();
    application = Application.start();
    application.register("stimeo--carousel", CarouselController);
    await tick();
    const host = document.querySelector("section") as HTMLElement;
    const [second, third] = ["s2", "s3"].map((id) => document.getElementById(id) as HTMLElement);
    host.remove();
    await tick();
    second?.removeAttribute("data-stimeo--carousel-target");
    document.body.append(host);
    await tick();

    host.querySelector<HTMLElement>('[data-stimeo--carousel-target="next"]')?.click();

    expect(second?.dataset.state).toBeUndefined();
    expect(third?.dataset.state).toBe("active");
  });
});

describeTargetGap(
  gapCases("carousel", CarouselController, carousel, 'aria-label="Photos"', {
    viewport: {
      open: rotates,
      close: rotates,
      attributes: ["aria-live", "aria-atomic"],
      former: "same",
    },
    pickerList: read(keys("ArrowRight", "one"), keys("ArrowLeft", "three")),
  }),
);
