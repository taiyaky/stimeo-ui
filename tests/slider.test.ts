import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SliderController } from "../src/controllers/slider_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { captureFieldCommits } from "./helpers/field_commits";
import { keyEvent, press as pressKey } from "./helpers/keyboard";
import { captureSpeech } from "./helpers/speech";
import { captureStateEvents, type StateEventCapture } from "./helpers/state_events";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";

/**
 * Behavioral tests for {@link SliderController}: the APG Slider contract —
 * `aria-valuenow` bounds/stepping, keyboard control, and the
 * `--stimeo--slider-fraction` custom property exposed to the consumer's CSS.
 */
describe("SliderController", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--slider"
           data-stimeo--slider-min-value="0"
           data-stimeo--slider-max-value="100"
           data-stimeo--slider-step-value="10"
           data-stimeo--slider-value-value="40">
        <div data-stimeo--slider-target="track"
             data-action="pointerdown->stimeo--slider#onPointerDown">
          <div data-stimeo--slider-target="thumb" role="slider" tabindex="0"
               aria-label="Volume"
               data-action="keydown->stimeo--slider#onKeydown"></div>
        </div>
      </div>`;
    application = Application.start();
    application.register("stimeo--slider", SliderController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--slider']") as HTMLElement;
  const thumb = () =>
    document.querySelector<HTMLElement>("[data-stimeo--slider-target='thumb']") as HTMLElement;
  const track = () =>
    document.querySelector<HTMLElement>("[data-stimeo--slider-target='track']") as HTMLElement;
  const controller = () =>
    application.getControllerForElementAndIdentifier(root(), "stimeo--slider") as SliderController;
  const press = (key: string) => !pressKey(thumb(), key, { bubbles: true }).defaultPrevented;
  const fraction = () => root().style.getPropertyValue("--stimeo--slider-fraction");

  it.each(
    ["Home", "End"].flatMap((key) =>
      (["altKey", "ctrlKey", "metaKey", "shiftKey"] as const).map((modifier) => ({
        key,
        modifier,
      })),
    ),
  )(
    "yields modified boundary key $modifier+$key without changing widget state",
    async ({ key, modifier }) => {
      const field = document.createElement("input");
      field.type = "hidden";
      field.setAttribute("data-stimeo--slider-target", "field");
      root().append(field);
      await tick();
      thumb().focus();
      const seen: string[] = [];
      for (const name of ["stimeo--slider:change", "stimeo--slider:reconcile", "input", "change"]) {
        root().addEventListener(name, () => seen.push(name));
      }
      const before = root().innerHTML;
      const value = controller().valueValue;
      const event = pressKey(thumb(), key, { [modifier]: true });
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(thumb());
      expect(root().innerHTML).toBe(before);
      expect(controller().valueValue).toBe(value);
      expect(field.value).toBe("40");
      expect(fraction()).toBe("0.4");
      expect(seen).toEqual([]);
    },
  );

  it.each(["replace", "read", "repeat"])(
    "keeps only current pending reports after a field listener: %s",
    async (mode) => {
      const field = document.createElement("input");
      field.type = "hidden";
      field.setAttribute("data-stimeo--slider-target", "field");
      root().append(field);
      await tick();
      const changes: number[] = [];
      root().addEventListener("stimeo--slider:change", (event) =>
        changes.push((event as CustomEvent).detail.value),
      );
      const snapshots: Array<string | null> = [];
      let handled = false;
      field.addEventListener(
        "change",
        () => {
          if (handled) return;
          handled = true;
          snapshots.push(thumb().getAttribute("aria-valuenow"));
          if (mode === "replace") press("Home");
          if (mode === "repeat") press("End");
        },
        { once: true },
      );
      press("End");
      expect(snapshots).toEqual(["100"]);
      expect(changes).toEqual(mode === "replace" ? [0] : [100]);
      expect(field.value).toBe(mode === "replace" ? "0" : "100");
    },
  );

  it("reflects the initial value and fraction", () => {
    expect(thumb().getAttribute("aria-valuenow")).toBe("40");
    expect(thumb().getAttribute("aria-valuemin")).toBe("0");
    expect(thumb().getAttribute("aria-valuemax")).toBe("100");
    expect(fraction()).toBe("0.4");
  });

  it("uses the public Value defaults when every data Value is omitted", async () => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = `
      <div data-controller="stimeo--slider">
        <div data-stimeo--slider-target="track"
             data-action="pointerdown->stimeo--slider#onPointerDown">
          <div data-stimeo--slider-target="thumb" role="slider" tabindex="0"
               aria-label="Volume"
               data-action="keydown->stimeo--slider#onKeydown"></div>
        </div>
      </div>`;
    application = Application.start();
    application.register("stimeo--slider", SliderController);
    await tick();

    expect(thumb().getAttribute("aria-valuemin")).toBe("0");
    expect(thumb().getAttribute("aria-valuemax")).toBe("100");
    expect(thumb().getAttribute("aria-valuenow")).toBe("0");
    expect(fraction()).toBe("0");
  });

  it("reports a batch of render Values swapped by a morph as one reconcile", async () => {
    const events = captureStateEvents("stimeo--slider", ["change", "reconcile"]);
    root().setAttribute("data-stimeo--slider-min-value", "10");
    root().setAttribute("data-stimeo--slider-max-value", "94");
    root().setAttribute("data-stimeo--slider-step-value", "10");
    root().setAttribute("data-stimeo--slider-value-value", "94");

    // The test calls the four Value callbacks directly, in one turn, instead of
    // waiting for the MutationObserver delivery.
    controller().minValueChanged();
    controller().maxValueChanged();
    controller().stepValueChanged();
    controller().valueValueChanged();
    await flushMicrotasks();

    expect(thumb().getAttribute("aria-valuemin")).toBe("10");
    expect(thumb().getAttribute("aria-valuemax")).toBe("94");
    expect(thumb().getAttribute("aria-valuenow")).toBe("94");
    expect(fraction()).toBe("1");
    expect(events.seen.map(({ name, detail }) => ({ name, detail }))).toEqual([
      { name: "reconcile", detail: { value: 94 } },
    ]);
    events.stop();
  });

  it("repaints a minimum changed on its own", async () => {
    const events = captureStateEvents("stimeo--slider", ["change", "reconcile"]);
    root().setAttribute("data-stimeo--slider-min-value", "20");
    controller().minValueChanged();
    await flushMicrotasks();

    expect(thumb().getAttribute("aria-valuemin")).toBe("20");
    expect(fraction()).toBe("0.25");
    expect(events.names()).toEqual([]);
    events.stop();
  });

  it("repaints a step changed on its own", async () => {
    const events = captureStateEvents("stimeo--slider", ["change", "reconcile"]);
    root().setAttribute("data-stimeo--slider-step-value", "25");
    controller().stepValueChanged();
    await flushMicrotasks();

    // 40 is off the new grid and snaps to its nearest point.
    expect(thumb().getAttribute("aria-valuenow")).toBe("50");
    expect(fraction()).toBe("0.5");
    expect(events.seen.map(({ name, detail }) => ({ name, detail }))).toEqual([
      { name: "reconcile", detail: { value: 50 } },
    ]);
    events.stop();
  });

  it("hydrates a replacement thumb before a live drag moves focus onto it", () => {
    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    track().dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 120, pointerId: 14, bubbles: true }),
    );
    const previous = thumb();
    const replacement = document.createElement("div");
    replacement.setAttribute("data-stimeo--slider-target", "thumb");
    replacement.setAttribute("role", "slider");
    replacement.setAttribute("tabindex", "0");
    replacement.setAttribute("aria-label", "Volume");
    const announced: Array<string | null> = [];
    replacement.addEventListener("focus", () =>
      announced.push(replacement.getAttribute("aria-valuenow")),
    );
    previous.replaceWith(replacement);

    controller().thumbTargetDisconnected(previous);
    controller().thumbTargetConnected(replacement);

    expect(document.activeElement).toBe(replacement);
    expect(announced).toEqual(["60"]);
    expect(replacement.getAttribute("aria-valuemin")).toBe("0");
    expect(replacement.getAttribute("aria-valuemax")).toBe("100");
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 14, bubbles: true }));
  });

  it("hydrates a replacement thumb with current ARIA without dispatching change", async () => {
    const changes = vi.fn();
    root().addEventListener("stimeo--slider:change", changes);
    const replacement = document.createElement("div");
    replacement.setAttribute("data-stimeo--slider-target", "thumb");
    replacement.setAttribute("role", "slider");
    replacement.setAttribute("tabindex", "0");
    replacement.setAttribute("aria-label", "Volume");
    thumb().replaceWith(replacement);

    controller().thumbTargetConnected(replacement);
    await flushMicrotasks();

    expect(replacement.getAttribute("aria-valuemin")).toBe("0");
    expect(replacement.getAttribute("aria-valuemax")).toBe("100");
    expect(replacement.getAttribute("aria-valuenow")).toBe("40");
    expect(changes).not.toHaveBeenCalled();
  });

  it("brings a thumb that stays to a value moved while an earlier one was first", async () => {
    const original = thumb();
    const successor = original.cloneNode(true) as HTMLElement;
    original.after(successor);
    await tick();
    press("ArrowRight");
    await tick();
    const events = captureStateEvents("stimeo--slider", ["change", "reconcile"]);
    original.remove();
    await tick();

    expect(thumb()).toBe(successor);
    expect(successor.getAttribute("aria-valuenow")).toBe("50");
    // The thumb that stays is brought to the value silently.
    expect(events.seen).toEqual([]);
    events.stop();
  });

  it("keeps publishing the value when the sole thumb leaves", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const leaving = thumb();
      leaving.remove();
      await tick();
      expect(() => controller().thumbTargetDisconnected(leaving)).not.toThrow();
      await tick();
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }

    root().setAttribute("data-stimeo--slider-value-value", "70");
    controller().valueValueChanged();
    await flushMicrotasks();
    expect(fraction()).toBe("0.7");
  });

  it("transfers focus to a replacement thumb during an active drag, without a scroll", () => {
    const activeTrack = track();
    const previousThumb = thumb();
    activeTrack.getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    activeTrack.dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 80, pointerId: 11, bubbles: true }),
    );
    const replacement = previousThumb.cloneNode(true) as HTMLElement;
    previousThumb.replaceWith(replacement);
    const focus = vi.spyOn(replacement, "focus");

    controller().thumbTargetDisconnected(previousThumb);
    controller().thumbTargetConnected(replacement);

    expect(document.activeElement).toBe(replacement);
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 11, bubbles: true }));
  });

  // Each way takes the thumb a drag is on away from the first place. `waiting` says whether
  // another thumb already waits behind it, which then hears of no arrival of its own.
  const departures = [
    ["moves behind a waiting one", true, (from, other) => other.after(from)],
    ["leaves a waiting one behind", true, (from) => from.remove()],
    [
      "is replaced in two steps",
      false,
      (from, other) => {
        from.after(other);
        from.remove();
      },
    ],
    [
      "loses its target attribute",
      true,
      (from) => from.removeAttribute("data-stimeo--slider-target"),
    ],
  ] satisfies ReadonlyArray<
    readonly [string, boolean, (from: HTMLElement, other: HTMLElement) => void]
  >;

  /** Presses the track at 60 with another thumb ready, and names the two. */
  const dragWithSpare = async (waiting: boolean) => {
    const from = thumb();
    const other = from.cloneNode(true) as HTMLElement;
    if (waiting) from.after(other);
    await tick();
    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    track().dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 120, pointerId: 21, bubbles: true }),
    );
    expect(document.activeElement).toBe(from);
    // The repaint the press asked for is over, so it writes nothing on a thumb that follows.
    await tick();
    return { from, other };
  };
  const dragTo = (clientX: number) =>
    document.dispatchEvent(
      new PointerEvent("pointermove", { clientX, pointerId: 21, bubbles: true }),
    );
  const release = () =>
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 21, bubbles: true }));

  it.each(departures)(
    "hands a live drag and its focus to the first thumb when its own %s",
    async (_way, waiting, depart) => {
      const { from, other } = await dragWithSpare(waiting);
      const announced: Array<string | null> = [];
      other.addEventListener("focus", () => announced.push(other.getAttribute("aria-valuenow")));

      depart(from, other);
      await tick();

      expect(document.activeElement).toBe(other);
      expect(announced).toEqual(["60"]);
      dragTo(160);
      expect(other.getAttribute("aria-valuenow")).toBe("80");
      release();
      pressKey(document.activeElement as HTMLElement, "ArrowRight", { bubbles: true });
      expect(other.getAttribute("aria-valuenow")).toBe("90");
    },
  );

  it.each(departures)(
    "leaves the focus where the user took it during a drag whose thumb %s",
    async (_way, waiting, depart) => {
      const elsewhere = document.createElement("button");
      document.body.append(elsewhere);
      const { from, other } = await dragWithSpare(waiting);
      elsewhere.focus();

      depart(from, other);
      await tick();

      expect(document.activeElement).toBe(elsewhere);
      dragTo(160);
      expect(other.getAttribute("aria-valuenow")).toBe("80");
      release();
    },
  );

  it.each([
    ["left the page", (from: HTMLElement) => from.remove()],
    [
      "lost its target attribute",
      (from: HTMLElement) => from.removeAttribute("data-stimeo--slider-target"),
    ],
  ] as const)(
    "hands a live drag and its focus to a thumb that arrives after its own %s",
    async (_way, depart) => {
      const { from, other } = await dragWithSpare(false);
      const announced: Array<string | null> = [];
      other.addEventListener("focus", () => announced.push(other.getAttribute("aria-valuenow")));
      depart(from);
      await tick();

      track().append(other);
      await tick();

      expect(document.activeElement).toBe(other);
      expect(announced).toEqual(["60"]);
      release();
    },
  );

  it("gives a live drag and its focus back to its own thumb when that one returns later", async () => {
    const { from } = await dragWithSpare(false);
    from.remove();
    await tick();
    expect(document.activeElement).toBe(document.body);

    track().append(from);
    await tick();

    expect(document.activeElement).toBe(from);
    dragTo(160);
    release();
    pressKey(document.activeElement as HTMLElement, "ArrowRight", { bubbles: true });
    expect(from.getAttribute("aria-valuenow")).toBe("90");
  });

  it("gives a live drag to the first thumb when its own returns later behind another", async () => {
    const { from, other } = await dragWithSpare(false);
    from.remove();
    await tick();

    track().append(other, from);
    await tick();

    expect(document.activeElement).toBe(other);
    dragTo(160);
    release();
    pressKey(document.activeElement as HTMLElement, "ArrowRight", { bubbles: true });
    expect(other.getAttribute("aria-valuenow")).toBe("90");
  });

  it("keeps a drag its own thumb came back to when another arrives in front", async () => {
    const { from, other } = await dragWithSpare(false);
    from.remove();
    await tick();
    track().append(from);
    await tick();

    from.before(other);
    await tick();

    expect(document.activeElement).toBe(from);
    release();
  });

  it("leaves the focus where the user took it when the dragged thumb returns later", async () => {
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    const { from } = await dragWithSpare(false);
    from.remove();
    await tick();
    elsewhere.focus();

    track().append(from);
    await tick();

    expect(document.activeElement).toBe(elsewhere);
    release();
  });

  it("leaves the focus where the user took it when a thumb arrives during a drag without one", async () => {
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    const { from, other } = await dragWithSpare(false);
    from.remove();
    await tick();
    elsewhere.focus();

    track().append(other);
    await tick();

    expect(document.activeElement).toBe(elsewhere);
    expect(other.getAttribute("aria-valuenow")).toBe("60");
    release();
  });

  it("keeps the focus on the dragged thumb while others come and go around it", async () => {
    const { from, other } = await dragWithSpare(false);
    const passing = other.cloneNode(true) as HTMLElement;

    from.before(other, passing);
    await tick();
    expect(document.activeElement).toBe(from);

    passing.remove();
    await tick();

    expect(document.activeElement).toBe(from);
    release();
  });

  it("hands a live drag on again when the thumb that took it leaves too", async () => {
    const { from, other } = await dragWithSpare(true);
    const last = other.cloneNode(true) as HTMLElement;
    other.after(last);
    await tick();

    from.remove();
    await tick();
    other.remove();
    await tick();

    expect(document.activeElement).toBe(last);
    expect(last.getAttribute("aria-valuenow")).toBe("60");
    release();
  });

  it("takes no focus when a thumb leaves after the drag has ended", async () => {
    const { from, other } = await dragWithSpare(true);
    release();

    from.remove();
    await tick();

    expect(document.activeElement).not.toBe(other);
    expect(other.getAttribute("aria-valuenow")).toBe("60");
  });

  it("reports each value change once and stays silent at the upper bound", () => {
    const values: number[] = [];
    root().addEventListener("stimeo--slider:change", (e) =>
      values.push((e as CustomEvent).detail.value),
    );
    press("ArrowRight"); // 40 -> 50
    expect(values).toEqual([50]);
    press("End"); // -> 100
    press("ArrowRight"); // already at max: no change, no event
    expect(values).toEqual([50, 100]);
  });

  it("reports nothing for a key at the lower edge or a press that lands on the current value", () => {
    const values: number[] = [];
    root().addEventListener("stimeo--slider:change", (e) =>
      values.push((e as CustomEvent).detail.value),
    );
    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);

    press("Home"); // 40 -> 0
    press("Home");
    press("ArrowLeft");
    press("PageDown");
    // The left end of the track maps to the minimum the thumb already holds.
    track().dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 0, pointerId: 41, bubbles: true }),
    );
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 41, bubbles: true }));

    expect(values).toEqual([0]);
  });

  it("increments by one step on ArrowRight", () => {
    press("ArrowRight");
    expect(thumb().getAttribute("aria-valuenow")).toBe("50");
    expect(fraction()).toBe("0.5");
  });

  it("decrements by one step on ArrowDown", () => {
    press("ArrowDown");
    expect(thumb().getAttribute("aria-valuenow")).toBe("30");
  });

  it("clamps at the maximum", () => {
    for (let i = 0; i < 10; i += 1) press("ArrowRight");
    expect(thumb().getAttribute("aria-valuenow")).toBe("100");
    expect(fraction()).toBe("1");
  });

  it.each(
    (["PageUp", "PageDown"] as const).flatMap((key) =>
      (
        [
          ["Alt", { altKey: true }],
          ["Ctrl", { ctrlKey: true }],
          ["Meta", { metaKey: true }],
          ["Shift", { shiftKey: true }],
          ["Alt+Shift", { altKey: true, shiftKey: true }],
          ["Ctrl+Shift", { ctrlKey: true, shiftKey: true }],
          ["Meta+Shift", { metaKey: true, shiftKey: true }],
        ] as const
      ).map(([modifier, init]) => [key, modifier, init] as const),
    ),
  )("yields an unassigned Page chord (%s, %s)", async (key, _modifier, init) => {
    const field = document.createElement("input");
    field.type = "hidden";
    field.setAttribute("data-stimeo--slider-target", "field");
    root().append(field);
    await tick();
    thumb().focus();
    const seen: string[] = [];
    for (const name of ["stimeo--slider:change", "stimeo--slider:reconcile", "input", "change"]) {
      root().addEventListener(name, () => seen.push(name));
    }
    const before = root().outerHTML;
    const rejected = pressKey(thumb(), key, init);
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(thumb());
    expect(root().outerHTML).toBe(before);
    expect(controller().valueValue).toBe(40);
    expect(field.value).toBe("40");
    expect(fraction()).toBe("0.4");
    expect(seen).toEqual([]);

    expect(pressKey(thumb(), key).defaultPrevented).toBe(true);
    const expected = key === "PageUp" ? 100 : 0;
    expect(controller().valueValue).toBe(expected);
    expect(thumb().getAttribute("aria-valuenow")).toBe(String(expected));
    expect(field.value).toBe(String(expected));
    expect(document.activeElement).toBe(thumb());
    expect(seen).toEqual(["change", "stimeo--slider:change"]);
  });

  it("jumps to min on Home and max on End", () => {
    press("Home");
    expect(thumb().getAttribute("aria-valuenow")).toBe("0");
    press("End");
    expect(thumb().getAttribute("aria-valuenow")).toBe("100");
  });

  it("clamps PageDown at the minimum", () => {
    press("PageDown");
    expect(thumb().getAttribute("aria-valuenow")).toBe("0");
  });

  it("clamps PageUp at the maximum", () => {
    press("PageUp"); // 40 + 10*10 = 140 → clamped to 100
    expect(thumb().getAttribute("aria-valuenow")).toBe("100");
  });

  it("leaves a modified arrow to the browser", () => {
    // A chorded arrow is the browser's (history back/forward and the like), so
    // the slider neither consumes the key nor steps its value.
    const chord = keyEvent("ArrowRight", { altKey: true, bubbles: true, cancelable: true });
    pressKey(thumb(), chord);

    expect(chord.defaultPrevented).toBe(false);
    expect(thumb().getAttribute("aria-valuenow")).toBe("40");
    expect(fraction()).toBe("0.4");
  });

  it("consumes a key it handles so the page does not scroll", () => {
    for (const key of ["ArrowRight", "ArrowDown", "PageUp", "Home"]) {
      const event = keyEvent(key, { bubbles: true, cancelable: true });
      pressKey(thumb(), event);
      expect(event.defaultPrevented).toBe(true);
    }
  });

  it("ignores unrelated keys without preventing default", () => {
    const event = keyEvent("a", { bubbles: true, cancelable: true });
    pressKey(thumb(), event);
    expect(thumb().getAttribute("aria-valuenow")).toBe("40");
    expect(event.defaultPrevented).toBe(false);
  });

  it("ignores a pointer press when the track has zero width", () => {
    const track = document.querySelector<HTMLElement>("[data-stimeo--slider-target='track']");
    if (!track) throw new Error("track not found");
    track.getBoundingClientRect = () => new DOMRect();
    track.dispatchEvent(new PointerEvent("pointerdown", { clientX: 150, bubbles: true }));
    expect(thumb().getAttribute("aria-valuenow")).toBe("40"); // unchanged
  });

  it("sets the value from a pointer press on the track", () => {
    const track = document.querySelector<HTMLElement>("[data-stimeo--slider-target='track']");
    if (!track) throw new Error("track not found");
    // happy-dom returns a zero-size rect; stub geometry so the math is exercised.
    track.getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    track.dispatchEvent(new PointerEvent("pointerdown", { clientX: 150, bubbles: true }));
    expect(thumb().getAttribute("aria-valuenow")).toBe("80");
  });

  it("consumes the primary press it turns into a value", () => {
    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    const press = new PointerEvent("pointerdown", {
      clientX: 150,
      pointerId: 3,
      bubbles: true,
      cancelable: true,
    });

    track().dispatchEvent(press);

    expect(press.defaultPrevented).toBe(true);
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 3, bubbles: true }));
  });

  it("moves focus to the thumb when a primary pointer interaction starts", () => {
    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);

    track().dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 150, pointerId: 1, bubbles: true }),
    );

    expect(document.activeElement).toBe(thumb());
  });

  it("ignores secondary pointer buttons without moving or focusing", () => {
    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    const event = new PointerEvent("pointerdown", {
      button: 2,
      clientX: 180,
      pointerId: 2,
      bubbles: true,
      cancelable: true,
    });

    track().dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(thumb().getAttribute("aria-valuenow")).toBe("40");
    expect(document.activeElement).not.toBe(thumb());
  });

  it("owns the initiating pointer through move and termination", () => {
    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    track().dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 20, pointerId: 7, bubbles: true }),
    );
    expect(thumb().getAttribute("aria-valuenow")).toBe("10");

    document.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 180, pointerId: 8, bubbles: true }),
    );
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 8, bubbles: true }));
    expect(thumb().getAttribute("aria-valuenow")).toBe("10");

    document.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 100, pointerId: 7, bubbles: true }),
    );
    expect(thumb().getAttribute("aria-valuenow")).toBe("50");
  });

  it("maps each move of a live drag onto the range current at that move", async () => {
    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    track().dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 100, pointerId: 5, bubbles: true }),
    );
    expect(thumb().getAttribute("aria-valuenow")).toBe("50");

    root().setAttribute("data-stimeo--slider-max-value", "200");
    await tick();
    document.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 100, pointerId: 5, bubbles: true }),
    );
    expect(thumb().getAttribute("aria-valuenow")).toBe("100");
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 5, bubbles: true }));

    // The next press reads the range as it stands then.
    root().setAttribute("data-stimeo--slider-min-value", "100");
    await tick();
    track().dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 100, pointerId: 6, bubbles: true }),
    );
    expect(thumb().getAttribute("aria-valuenow")).toBe("150");
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 6, bubbles: true }));
  });

  it("keeps the drag alive when the track loses pointer capture", () => {
    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    track().dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 20, pointerId: 13, bubbles: true }),
    );
    expect(thumb().getAttribute("aria-valuenow")).toBe("10");

    // Pointer capture is delivery, not lifetime: a consumer re-inserting the
    // owner mid-gesture releases it, and the document listeners keep the pointer.
    track().dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 13, bubbles: true }));
    document.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 100, pointerId: 13, bubbles: true }),
    );
    expect(thumb().getAttribute("aria-valuenow")).toBe("50");

    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 13, bubbles: true }));
  });

  it("keeps simultaneous sliders isolated by pointer identity", async () => {
    const second = root().cloneNode(true) as HTMLElement;
    second.setAttribute("data-stimeo--slider-value-value", "90");
    root().after(second);
    await tick();
    const roots = [...document.querySelectorAll<HTMLElement>("[data-controller='stimeo--slider']")];
    const tracks = roots.map((element) =>
      element.querySelector<HTMLElement>("[data-stimeo--slider-target='track']"),
    );
    const thumbs = roots.map((element) =>
      element.querySelector<HTMLElement>("[data-stimeo--slider-target='thumb']"),
    );
    if (!tracks[0] || !tracks[1] || !thumbs[0] || !thumbs[1]) throw new Error("fixture missing");
    tracks[0].getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    tracks[1].getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    tracks[0].dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 20, pointerId: 1, bubbles: true }),
    );
    tracks[1].dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 180, pointerId: 2, bubbles: true }),
    );

    document.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 100, pointerId: 1, bubbles: true }),
    );

    expect(thumbs[0].getAttribute("aria-valuenow")).toBe("50");
    expect(thumbs[1].getAttribute("aria-valuenow")).toBe("90");
  });

  it("ends safely when the active track is removed mid-drag", () => {
    const activeTrack = track();
    const activeThumb = thumb();
    activeTrack.getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    activeTrack.dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 160, pointerId: 4, bubbles: true }),
    );
    expect(activeThumb.getAttribute("aria-valuenow")).toBe("80");

    activeTrack.remove();
    controller().trackTargetDisconnected(activeTrack);

    expect(() =>
      document.dispatchEvent(
        new PointerEvent("pointermove", { clientX: 0, pointerId: 4, bubbles: true }),
      ),
    ).not.toThrow();
    expect(activeThumb.getAttribute("aria-valuenow")).toBe("80");
  });

  it("ends the drag at the first move after its track left the document, so the next press starts anew", () => {
    const activeTrack = track();
    activeTrack.getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    activeTrack.dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 160, pointerId: 15, bubbles: true }),
    );
    const parent = activeTrack.parentElement as HTMLElement;

    // No target callback reports the removal here; the move finds the track detached.
    activeTrack.remove();
    document.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 0, pointerId: 15, bubbles: true }),
    );
    parent.append(activeTrack);
    activeTrack.dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 40, pointerId: 16, bubbles: true }),
    );

    expect(thumb().getAttribute("aria-valuenow")).toBe("20");
    document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 16, bubbles: true }));
  });

  it("ends when the live track remains connected but ceases to be a target", () => {
    const activeTrack = track();
    const activeThumb = thumb();
    activeTrack.getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    activeTrack.dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 160, pointerId: 12, bubbles: true }),
    );
    expect(activeThumb.getAttribute("aria-valuenow")).toBe("80");

    activeTrack.removeAttribute("data-stimeo--slider-target");
    controller().trackTargetDisconnected(activeTrack);
    document.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 0, pointerId: 12, bubbles: true }),
    );

    expect(activeThumb.getAttribute("aria-valuenow")).toBe("80");
  });

  it("reaches an off-grid maximum from keyboard and pointer input", async () => {
    root().setAttribute("data-stimeo--slider-max-value", "94");
    root().setAttribute("data-stimeo--slider-value-value", "90");
    controller().maxValueChanged();
    controller().valueValueChanged();
    await flushMicrotasks();

    press("End");
    expect(thumb().getAttribute("aria-valuenow")).toBe("94");
    expect(fraction()).toBe("1");
    press("ArrowLeft");
    expect(thumb().getAttribute("aria-valuenow")).toBe("90");
    press("ArrowRight");
    expect(thumb().getAttribute("aria-valuenow")).toBe("94");

    track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    track().dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 200, pointerId: 5, bubbles: true }),
    );
    expect(thumb().getAttribute("aria-valuenow")).toBe("94");
  });

  it("steps one unit near zero between huge finite bounds", async () => {
    root().setAttribute("data-stimeo--slider-min-value", "-1e17");
    root().setAttribute("data-stimeo--slider-max-value", "1e17");
    root().setAttribute("data-stimeo--slider-step-value", "1");
    root().setAttribute("data-stimeo--slider-value-value", "0");
    controller().minValueChanged();
    controller().maxValueChanged();
    controller().stepValueChanged();
    controller().valueValueChanged();
    await flushMicrotasks();
    expect(thumb().getAttribute("aria-valuenow")).toBe("0");

    press("ArrowRight");
    expect(thumb().getAttribute("aria-valuenow")).toBe("1");
    press("ArrowLeft");
    press("ArrowLeft");
    expect(thumb().getAttribute("aria-valuenow")).toBe("-1");
  });

  it("falls back to step one when the authored step is invalid", async () => {
    root().setAttribute("data-stimeo--slider-step-value", "0");
    root().setAttribute("data-stimeo--slider-value-value", "2.6");
    controller().stepValueChanged();
    controller().valueValueChanged();
    await flushMicrotasks();

    expect(thumb().getAttribute("aria-valuenow")).toBe("3");
    press("ArrowRight");
    expect(thumb().getAttribute("aria-valuenow")).toBe("4");
  });

  it("avoids repeated DOM writes while a snapped value stays unchanged", () => {
    const activeTrack = track();
    const activeThumb = thumb();
    activeTrack.getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
    const attributeWrites = vi.spyOn(activeThumb, "setAttribute");
    const fractionWrites = vi.spyOn(root().style, "setProperty");
    activeTrack.dispatchEvent(
      new PointerEvent("pointerdown", { clientX: 80, pointerId: 6, bubbles: true }),
    );
    for (let index = 0; index < 20; index += 1) {
      document.dispatchEvent(
        new PointerEvent("pointermove", { clientX: 100, pointerId: 6, bubbles: true }),
      );
    }

    expect(attributeWrites.mock.calls.filter(([name]) => name === "aria-valuenow")).toHaveLength(1);
    expect(
      fractionWrites.mock.calls.filter(([name]) => name === "--stimeo--slider-fraction"),
    ).toHaveLength(1);
  });

  // Machine-detectable a11y.
  it("has no machine-detectable a11y violations", async () => {
    await expectNoA11yViolations(root());
  });

  // Speech-order check. Scoping to the thumb (the `role="slider"` element)
  // yields a single, deterministic announcement; capturing it before and after a
  // keyboard step pins role, accessible name, bounds, and the announced value so
  // a lost role/name or a stale value surfaces as a diff.
  it("announces the slider role, name, bounds, and value before and after a step", async () => {
    const before = await captureSpeech({ container: thumb(), steps: 0 });
    expect(before).toEqual([
      "slider, Volume, orientated horizontally, max value 100, min value 0, 40",
    ]);

    press("ArrowRight");

    const after = await captureSpeech({ container: thumb(), steps: 0 });
    expect(after).toEqual([
      "slider, Volume, orientated horizontally, max value 100, min value 0, 50",
    ]);
  });

  // Disconnect-teardown check: the drag's `document` listeners are bound to
  // an AbortController aborted in disconnect(), so a pointermove after teardown
  // must not move the value (no leaked listener).
  it("removes drag listeners on disconnect so a later pointermove is ignored", () => {
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--slider",
    ) as SliderController;
    const track = document.querySelector<HTMLElement>("[data-stimeo--slider-target='track']");
    if (!track) throw new Error("track not found");
    track.getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);

    track.dispatchEvent(new PointerEvent("pointerdown", { clientX: 150, bubbles: true }));
    expect(thumb().getAttribute("aria-valuenow")).toBe("80");

    // Tearing the controller down mid-drag must abort the document drag listeners.
    controller.disconnect();

    document.dispatchEvent(new PointerEvent("pointermove", { clientX: 0, bubbles: true }));
    expect(thumb().getAttribute("aria-valuenow")).toBe("80");
  });

  // A track built from physical CSS does not mirror, so nothing may follow the
  // writing direction unless the consumer says their track does. `dir="rtl"` is
  // the authoring contract, but happy-dom does not resolve it into the computed
  // style, so the direction is set as an inline style instead.
  describe("writing direction", () => {
    const pressTrack = (clientX: number) => {
      const track = document.querySelector<HTMLElement>("[data-stimeo--slider-target='track']");
      if (!track) throw new Error("track not found");
      track.getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
      track.dispatchEvent(
        new PointerEvent("pointerdown", { clientX, pointerId: 1, bubbles: true }),
      );
      document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, bubbles: true }));
    };

    it("ignores RTL when the track was not declared logical", () => {
      track().style.direction = "rtl";

      pressTrack(200);
      expect(thumb().getAttribute("aria-valuenow")).toBe("100");

      press("ArrowLeft");
      expect(thumb().getAttribute("aria-valuenow")).toBe("90");
    });

    it("reads the pointer from the right edge on a logical track under RTL", () => {
      root().setAttribute("data-stimeo--slider-logical-track-value", "true");
      track().style.direction = "rtl";

      pressTrack(200);
      expect(thumb().getAttribute("aria-valuenow")).toBe("0");

      pressTrack(0);
      expect(thumb().getAttribute("aria-valuenow")).toBe("100");
    });

    it("keeps the direction a drag started with when logicalTrack changes, and reads it anew at the next press", async () => {
      track().style.direction = "rtl";
      track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
      track().dispatchEvent(
        new PointerEvent("pointerdown", { clientX: 40, pointerId: 2, bubbles: true }),
      );
      expect(thumb().getAttribute("aria-valuenow")).toBe("20");

      root().setAttribute("data-stimeo--slider-logical-track-value", "true");
      await tick();
      // The live drag keeps the physical mapping it resolved at its press.
      document.dispatchEvent(
        new PointerEvent("pointermove", { clientX: 160, pointerId: 2, bubbles: true }),
      );
      expect(thumb().getAttribute("aria-valuenow")).toBe("80");
      document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 2, bubbles: true }));

      pressTrack(160);
      expect(thumb().getAttribute("aria-valuenow")).toBe("20");
    });

    it("trades the horizontal arrows on a logical track under RTL", () => {
      root().setAttribute("data-stimeo--slider-logical-track-value", "true");
      track().style.direction = "rtl";

      // The greater value sits at the visual left, so ArrowLeft must increase.
      press("ArrowLeft");
      expect(thumb().getAttribute("aria-valuenow")).toBe("50");

      press("ArrowRight");
      expect(thumb().getAttribute("aria-valuenow")).toBe("40");

      // The vertical pair names an axis the writing direction does not mirror.
      press("ArrowUp");
      expect(thumb().getAttribute("aria-valuenow")).toBe("50");
    });

    it("leaves a logical track alone under LTR", () => {
      root().setAttribute("data-stimeo--slider-logical-track-value", "true");

      pressTrack(200);
      expect(thumb().getAttribute("aria-valuenow")).toBe("100");

      press("ArrowLeft");
      expect(thumb().getAttribute("aria-valuenow")).toBe("90");
    });

    it("reads the current track direction while ignoring the thumb direction", async () => {
      root().setAttribute("data-stimeo--slider-logical-track-value", "true");
      root().style.direction = "rtl";
      track().style.direction = "ltr";
      thumb().style.direction = "rtl";
      press("ArrowRight");
      expect(thumb().getAttribute("aria-valuenow")).toBe("50");

      const replacement = track().cloneNode(true) as HTMLElement;
      replacement.style.direction = "rtl";
      track().replaceWith(replacement);
      await tick();
      press("ArrowLeft");
      expect(thumb().getAttribute("aria-valuenow")).toBe("60");

      replacement.style.direction = "ltr";
      press("ArrowRight");
      expect(thumb().getAttribute("aria-valuenow")).toBe("70");
    });

    it("falls back to root direction when the track target is absent", async () => {
      root().setAttribute("data-stimeo--slider-logical-track-value", "true");
      root().style.direction = "rtl";
      track().removeAttribute("data-stimeo--slider-target");
      await tick();
      press("ArrowLeft");
      expect(thumb().getAttribute("aria-valuenow")).toBe("50");
    });

    it("keeps a drag's direction when the track direction changes", () => {
      root().setAttribute("data-stimeo--slider-logical-track-value", "true");
      track().style.direction = "rtl";
      track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);
      track().dispatchEvent(
        new PointerEvent("pointerdown", { clientX: 160, pointerId: 4, bubbles: true }),
      );
      expect(thumb().getAttribute("aria-valuenow")).toBe("20");
      track().style.direction = "ltr";
      document.dispatchEvent(
        new PointerEvent("pointermove", { clientX: 40, pointerId: 4, bubbles: true }),
      );
      expect(thumb().getAttribute("aria-valuenow")).toBe("80");
      document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 4, bubbles: true }));
      pressTrack(40);
      expect(thumb().getAttribute("aria-valuenow")).toBe("20");
    });
  });

  // --- Hidden form field ---

  describe("hidden form field", () => {
    let commits: ReturnType<typeof captureFieldCommits>;

    const mount = async (value = "40") => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = `
        <div data-controller="stimeo--slider"
             data-stimeo--slider-min-value="0" data-stimeo--slider-max-value="100"
             data-stimeo--slider-step-value="10" data-stimeo--slider-value-value="${value}">
          <input type="hidden" name="volume" data-stimeo--slider-target="field" />
          <div data-stimeo--slider-target="track">
            <div data-stimeo--slider-target="thumb" role="slider" tabindex="0" aria-label="Volume"
                 data-action="keydown->stimeo--slider#onKeydown"></div>
          </div>
        </div>`;
      application = Application.start();
      application.register("stimeo--slider", SliderController);
      await tick();
    };

    const field = () =>
      document.querySelector<HTMLInputElement>(
        "[data-stimeo--slider-target='field']",
      ) as HTMLInputElement;

    beforeEach(() => {
      commits = captureFieldCommits();
    });

    afterEach(() => {
      commits.stop();
    });

    it.each([false, true])(
      "canonicalizes an invalid Value at its fractional fallback before reports (published: %s)",
      async (published) => {
        await mount();
        root().setAttribute("data-stimeo--slider-min-value", "-100.25");
        root().setAttribute("data-stimeo--slider-step-value", "0.25");
        controller().minValueChanged();
        controller().stepValueChanged();
        await flushMicrotasks();
        root().setAttribute("data-stimeo--slider-value-value", "NaN");
        if (published) {
          controller().valueValueChanged();
          await flushMicrotasks();
        }
        const readings: Array<[string, number, string]> = [];
        const read = (event: string) =>
          readings.push([event, controller().valueValue, field().value]);
        field().addEventListener("change", () => read("native"));
        root().addEventListener("stimeo--slider:change", () => read("change"));
        expect(root().getAttribute("data-stimeo--slider-value-value")).toBe("NaN");

        press("Home");

        expect(root().getAttribute("data-stimeo--slider-value-value")).toBe("-100.25");
        expect(field().value).toBe("-100.25");
        expect(thumb().getAttribute("aria-valuenow")).toBe("-100.25");
        expect(readings).toEqual(
          published
            ? []
            : [
                ["native", -100.25, "-100.25"],
                ["change", -100.25, "-100.25"],
              ],
        );
      },
    );

    it("seeds the field from the value without reporting a commit", async () => {
      await mount();

      expect(field().value).toBe("40");
      expect(commits.seen).toEqual([]);
    });

    it("writes and reports once per key the user pressed", async () => {
      await mount();
      commits.clear();

      press("ArrowRight");

      expect(field().value).toBe("50");
      expect(commits.seen).toEqual([field()]);
    });

    it("stays silent at a bound where the value cannot move", async () => {
      await mount("100");
      commits.clear();

      press("ArrowRight");

      expect(field().value).toBe("100");
      expect(commits.seen).toEqual([]);
    });

    it("writes a value changed by application code without reporting a commit", async () => {
      await mount();
      commits.clear();
      const events = captureStateEvents("stimeo--slider", ["change", "reconcile"]);

      controller().valueValue = 70;
      controller().valueValueChanged();
      await tick();
      await flushMicrotasks();

      expect(field().value).toBe("70");
      expect(commits.seen).toEqual([]);
      expect(events.names()).toEqual(["reconcile"]);
      events.stop();
    });

    it("fills a field inserted after connect without reporting a commit", async () => {
      await mount();
      field().remove();
      commits.clear();

      const late = document.createElement("input");
      late.type = "hidden";
      late.setAttribute("data-stimeo--slider-target", "field");
      root().append(late);
      // The test calls the target callback directly instead of waiting for the
      // MutationObserver delivery.
      controller().fieldTargetConnected();
      await flushMicrotasks();

      expect(late.value).toBe("40");
      expect(commits.seen).toEqual([]);
    });

    it("reflects the value into a field that stays after an earlier one leaves", async () => {
      await mount();
      commits.clear();
      const events = captureStateEvents("stimeo--slider", ["change", "reconcile"]);
      const original = field();
      const successor = original.cloneNode() as HTMLInputElement;
      successor.value = "";
      original.after(successor);
      await tick();
      original.remove();
      await tick();

      expect(field()).toBe(successor);
      expect(successor.value).toBe("40");
      // The field that stays is brought to the value silently.
      expect(commits.seen).toEqual([]);
      expect(events.seen).toEqual([]);
      events.stop();
    });

    it("keeps stepping when the sole field leaves", async () => {
      await mount();
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const former = field();
        former.remove();
        await tick();
        expect(() => controller().fieldTargetDisconnected(former)).not.toThrow();
        await tick();
        expect(errors).not.toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }

      press("ArrowRight");
      expect(thumb().getAttribute("aria-valuenow")).toBe("50");
    });
  });

  // --- Page-driven reconciliation ---

  describe("page-driven reconciliation", () => {
    let events: StateEventCapture;

    const mount = async (value: string) => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = `
        <div data-controller="stimeo--slider"
             data-stimeo--slider-min-value="0" data-stimeo--slider-max-value="100"
             data-stimeo--slider-step-value="5" data-stimeo--slider-value-value="${value}">
          <input type="hidden" name="volume" data-stimeo--slider-target="field" />
          <div data-stimeo--slider-target="track"
               data-action="pointerdown->stimeo--slider#onPointerDown">
            <div data-stimeo--slider-target="thumb" role="slider" tabindex="0" aria-label="Volume"
                 data-action="keydown->stimeo--slider#onKeydown"></div>
          </div>
        </div>`;
      application = Application.start();
      application.register("stimeo--slider", SliderController);
      await tick();
    };

    const field = () =>
      document.querySelector<HTMLInputElement>(
        "[data-stimeo--slider-target='field']",
      ) as HTMLInputElement;
    const declared = () => root().getAttribute("data-stimeo--slider-value-value");
    const reports = () => events.seen.map(({ name, detail }) => ({ name, detail }));
    /** Writes `value` the way a morph does and delivers its callback directly. */
    const declare = async (value: string) => {
      root().setAttribute("data-stimeo--slider-value-value", value);
      controller().valueValueChanged();
      await flushMicrotasks();
    };

    beforeEach(() => {
      events = captureStateEvents("stimeo--slider", ["change", "reconcile"]);
    });

    afterEach(() => {
      events.stop();
    });

    it("keeps an off-grid declaration on connect and publishes the snapped value silently", async () => {
      await mount("47.3");

      expect(declared()).toBe("47.3");
      expect(thumb().getAttribute("aria-valuenow")).toBe("45");
      expect(field().value).toBe("45");
      expect(fraction()).toBe("0.45");
      expect(reports()).toEqual([]);
    });

    it("reports a declaration that snaps to a new published value once as reconcile", async () => {
      await mount("40");

      await declare("47.3");

      expect(declared()).toBe("47.3");
      expect(thumb().getAttribute("aria-valuenow")).toBe("45");
      expect(field().value).toBe("45");
      expect(reports()).toEqual([{ name: "reconcile", detail: { value: 45 } }]);
    });

    it("reports a move once, so a later pass that finds the same value stays silent", async () => {
      await mount("40");

      await declare("60");
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(reports()).toEqual([{ name: "reconcile", detail: { value: 60 } }]);
    });

    it("takes a new baseline silently when it connects again after the declaration moved", async () => {
      await mount("40");

      controller().disconnect();
      root().setAttribute("data-stimeo--slider-value-value", "70");
      controller().connect();
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(thumb().getAttribute("aria-valuenow")).toBe("70");
      expect(reports()).toEqual([]);
    });

    it("stays silent when a page change leaves the published value where it was", async () => {
      await mount("40");

      // 41 snaps back onto 40, and a lower maximum still contains it.
      await declare("41");
      root().setAttribute("data-stimeo--slider-max-value", "90");
      controller().maxValueChanged();
      await flushMicrotasks();

      expect(thumb().getAttribute("aria-valuenow")).toBe("40");
      expect(thumb().getAttribute("aria-valuemax")).toBe("90");
      expect(reports()).toEqual([]);
    });

    it("reports a user's move as change only, and the pass its Value write starts stays silent", async () => {
      await mount("40");

      press("ArrowRight");
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(declared()).toBe("45");
      expect(reports()).toEqual([{ name: "change", detail: { value: 45 } }]);
    });

    it("steps from the published value when the declaration is off the grid", async () => {
      await mount("47.3");

      press("ArrowRight");

      expect(thumb().getAttribute("aria-valuenow")).toBe("50");
      expect(declared()).toBe("50");
      expect(reports()).toEqual([{ name: "change", detail: { value: 50 } }]);
    });

    it("reports a move a reconcile subscriber makes on the next pass, from the new baseline", async () => {
      await mount("40");
      let redirected = false;
      root().addEventListener("stimeo--slider:reconcile", () => {
        if (redirected) return;
        redirected = true;
        root().setAttribute("data-stimeo--slider-value-value", "80");
        controller().valueValueChanged();
      });

      await declare("60");
      await tick();

      expect(thumb().getAttribute("aria-valuenow")).toBe("80");
      expect(reports()).toEqual([
        { name: "reconcile", detail: { value: 60 } },
        { name: "reconcile", detail: { value: 80 } },
      ]);
    });

    it("keeps the baseline in step when a change subscriber moves again synchronously", async () => {
      await mount("40");
      let again = true;
      // Registered after the capture, so the capture records each report before
      // this subscriber answers it.
      const moveAgain = (): void => {
        if (!again) return;
        again = false;
        press("ArrowRight");
      };
      document.addEventListener("stimeo--slider:change", moveAgain);

      press("ArrowRight");
      controller().valueValueChanged();
      await flushMicrotasks();
      document.removeEventListener("stimeo--slider:change", moveAgain);

      expect(thumb().getAttribute("aria-valuenow")).toBe("50");
      expect(reports()).toEqual([
        { name: "change", detail: { value: 45 } },
        { name: "change", detail: { value: 50 } },
      ]);
    });

    it("drops a pass queued before disconnect", async () => {
      await mount("40");

      root().setAttribute("data-stimeo--slider-value-value", "60");
      controller().valueValueChanged();
      controller().disconnect();
      await flushMicrotasks();

      expect(reports()).toEqual([]);
    });

    it.each([
      ["a script writes the value just before the key", false],
      ["a keydown listener ahead of the slider writes the value", true],
    ] as const)(
      "reports a page write folded into a key once, as that key's change, when %s",
      async (_case, ahead) => {
        await mount("40");
        const commits = captureFieldCommits();
        const write = (): void => {
          root().setAttribute("data-stimeo--slider-value-value", "100");
        };
        const writeAhead = (event: Event): void => {
          if ((event as KeyboardEvent).key === "End") write();
        };
        if (ahead) document.addEventListener("keydown", writeAhead, true);
        else write();

        press("End");
        document.removeEventListener("keydown", writeAhead, true);
        controller().valueValueChanged();
        await flushMicrotasks();

        expect(thumb().getAttribute("aria-valuenow")).toBe("100");
        expect(reports()).toEqual([{ name: "change", detail: { value: 100 } }]);
        // The field reports the same move once, as the user's commit.
        expect(commits.values()).toEqual(["100"]);
        commits.stop();
      },
    );

    it("reports a page write folded into a pointer press once, as that press's change", async () => {
      await mount("40");
      track().getBoundingClientRect = () => new DOMRect(0, 0, 200, 10);

      // The press lands on the value the page has just declared.
      root().setAttribute("data-stimeo--slider-value-value", "70");
      track().dispatchEvent(
        new PointerEvent("pointerdown", { clientX: 140, pointerId: 51, bubbles: true }),
      );
      document.dispatchEvent(new PointerEvent("pointerup", { pointerId: 51, bubbles: true }));
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(thumb().getAttribute("aria-valuenow")).toBe("70");
      expect(reports()).toEqual([{ name: "change", detail: { value: 70 } }]);
    });

    it("reports nothing when a page write and a key in one task end on the value last published", async () => {
      await mount("40");
      const commits = captureFieldCommits();

      root().setAttribute("data-stimeo--slider-value-value", "45");
      press("ArrowLeft");
      controller().valueValueChanged();
      await flushMicrotasks();

      expect(thumb().getAttribute("aria-valuenow")).toBe("40");
      expect(reports()).toEqual([]);
      expect(commits.seen).toEqual([]);
      commits.stop();
    });

    it("keeps a key pressed inside a reconcile listener a change, and reports nothing after it", async () => {
      await mount("40");
      let spent = false;
      // Registered after the capture, so the recording keeps dispatch order.
      const pressOnce = (): void => {
        if (spent) return;
        spent = true;
        press("ArrowRight");
      };
      document.addEventListener("stimeo--slider:reconcile", pressOnce);

      await declare("60");
      controller().valueValueChanged();
      await flushMicrotasks();
      document.removeEventListener("stimeo--slider:reconcile", pressOnce);

      expect(thumb().getAttribute("aria-valuenow")).toBe("65");
      expect(reports()).toEqual([
        { name: "reconcile", detail: { value: 60 } },
        { name: "change", detail: { value: 65 } },
      ]);
    });
  });
});

/** What SliderController writes, or reads, while the token of one of its targets is briefly away. */
describe("SliderController with a target that is briefly not one", () => {
  gap.describeTargetGap([
    ...gap.gapCases(
      "slider",
      SliderController,
      (part) => `
    <div ${part("track")}>
      <div ${part("thumb")} role="slider" tabindex="0" aria-label="Volume"
           data-action="keydown->stimeo--slider#onKeydown"></div>
    </div>
    <input ${part("field")} type="hidden">`,
      'data-stimeo--slider-value-value="10"',
      {
        field: gap.mirrored(".value", gap.keys("ArrowUp", "thumb"), gap.keys("ArrowDown", "thumb")),
      },
    ),

    ...gap.gapCases(
      "slider",
      SliderController,
      (part) => `
    <div ${part("track")} data-action="pointerdown->stimeo--slider#onPointerDown">
      ${gap.thumb(part, "thumb", "Volume")}
    </div>`,
      'data-stimeo--slider-value-value="10"',
      {
        track: { ...gap.read(gap.points("held", 50), gap.points("held", 20)), setup: gap.laysOut },
        thumb: {
          ...gap.mirrored("aria-valuenow", gap.points("track", 50), gap.points("track", 20)),
          setup: gap.laysOut,
        },
      },
    ),
  ]);
});
