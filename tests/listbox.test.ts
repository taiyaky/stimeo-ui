import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListboxController } from "../src/controllers/listbox_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { keyEvent, press as pressKey, typeKey } from "./helpers/keyboard";
import { changedAttributes } from "./helpers/mutations";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import { flushMicrotasks, tick } from "./helpers/timing";

const markup = `
  <div data-controller="stimeo--listbox">
    <span id="lb-label">Favorite fruit</span>
    <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false"
            aria-controls="lb-list"
            aria-labelledby="lb-label lb-value"
            data-stimeo--listbox-target="trigger"
            data-action="click->stimeo--listbox#toggle
                         keydown->stimeo--listbox#onTriggerKeydown">
      <span id="lb-value" data-stimeo--listbox-target="value">Choose…</span>
    </button>
    <ul id="lb-list" role="listbox" aria-label="Options" hidden
        data-stimeo--listbox-target="list">
      <li id="opt-1" role="option" aria-selected="false" data-value="apple"
          data-stimeo--listbox-target="option"
          data-action="click->stimeo--listbox#select">Apple</li>
      <li id="opt-2" role="option" aria-selected="false" data-value="banana"
          data-stimeo--listbox-target="option"
          data-action="click->stimeo--listbox#select">Banana</li>
      <li id="opt-3" role="option" aria-selected="false" data-value="cherry"
          data-stimeo--listbox-target="option"
          data-action="click->stimeo--listbox#select">Cherry</li>
    </ul>
    <input type="hidden" data-stimeo--listbox-target="field" />
  </div>`;

/**
 * Behavioral tests for {@link ListboxController}: the APG select-only listbox —
 * open/close, `aria-activedescendant` roving with focus on the trigger,
 * typeahead, single selection (`aria-selected` + trigger label + hidden field),
 * focus restoration, outside-click/Escape/Tab dismissal, and the `change` event.
 */
describe("ListboxController", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = markup;
    application = Application.start();
    application.register("stimeo--listbox", ListboxController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--listbox']") as HTMLElement;
  const trigger = () =>
    document.querySelector<HTMLElement>("[data-stimeo--listbox-target='trigger']") as HTMLElement;
  const valueLabel = () =>
    document.querySelector<HTMLElement>("[data-stimeo--listbox-target='value']") as HTMLElement;
  const listEl = () =>
    document.querySelector<HTMLElement>("[data-stimeo--listbox-target='list']") as HTMLElement;
  const field = () =>
    document.querySelector<HTMLInputElement>(
      "[data-stimeo--listbox-target='field']",
    ) as HTMLInputElement;
  const options = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-stimeo--listbox-target='option']"));
  const selected = () => options().map((option) => option.getAttribute("aria-selected"));
  const active = () => trigger().getAttribute("aria-activedescendant");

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
  )("yields an unassigned Home/End chord (%s, %s)", async (key, _modifier, init) => {
    options()[1]?.click();
    pressKey(trigger(), "ArrowDown");
    const current = trigger();
    current.focus();
    const element = root();
    const events: Event[] = [];
    for (const name of ["stimeo--listbox:change", "stimeo--listbox:reconcile", "input", "change"]) {
      element.addEventListener(name, (event) => events.push(event));
    }
    const before = element.outerHTML;
    const rejected = pressKey(current, key, init);
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(current);
    expect(element.outerHTML).toBe(before);
    expect(events).toEqual([]);
    expect(active()).toBe("opt-2");
    expect(selected()).toEqual(["false", "true", "false"]);
    expect(field().value).toBe("banana");
    expect(listEl().hidden).toBe(false);
    expect(current.getAttribute("aria-expanded")).toBe("true");
    expect(pressKey(current, key).defaultPrevented).toBe(true);
    expect(active()).toBe(key === "Home" ? "opt-1" : "opt-3");
    expect(field().value).toBe("banana");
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
  )(
    "yields an unassigned Home/End chord (%s, %s) before active-option repair",
    async (key, _modifier, init) => {
      options()[1]?.click();
      pressKey(trigger(), "ArrowDown");
      const current = trigger();
      current.focus();
      current.setAttribute("aria-activedescendant", "missing-option");
      const element = root();
      const events: Event[] = [];
      for (const name of [
        "stimeo--listbox:change",
        "stimeo--listbox:reconcile",
        "input",
        "change",
      ]) {
        element.addEventListener(name, (event) => events.push(event));
      }
      const before = element.outerHTML;
      // Dispatch the retained key target without a new focus transition before reconciliation.
      const rejected = typeKey(current, key, init);
      expect(rejected.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(current);
      expect(element.outerHTML).toBe(before);
      expect(events).toEqual([]);
      expect(active()).toBe("missing-option");
      expect(field().value).toBe("banana");
      expect(selected()).toEqual(["false", "true", "false"]);
      expect(typeKey(current, key).defaultPrevented).toBe(true);
      expect(active()).toBe(key === "Home" ? "opt-1" : "opt-3");
      expect(field().value).toBe("banana");
    },
  );

  it("element API reentry reports the newest native-field commit with its own reason", () => {
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--listbox']");
    if (!element) throw new Error("Missing root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--listbox",
    ) as ListboxController;
    const first = instance.optionTargets[0];
    const second = instance.optionTargets[1];
    if (!first || !second) throw new Error("Missing options");
    let replaced = false;
    field().addEventListener("change", () => {
      if (replaced) return;
      replaced = true;
      instance.select(second);
    });
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--listbox:change", (event) =>
      reports.push(event as CustomEvent),
    );
    instance.select(first);
    expect(field().value).toBe(second.dataset.value);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail).toMatchObject({ value: second.dataset.value, reason: "api" });
  });

  it("ignores an unmarked owned element and still accepts an owned option", () => {
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--listbox']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--listbox",
    ) as ListboxController;
    const unmarked = document.createElement("span");
    element.append(unmarked);
    const initial = instance.optionTargets[0];
    if (!initial) throw new Error("Missing initial option");
    instance.select(initial);
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--listbox:change", (event) =>
      reports.push(event as CustomEvent),
    );
    instance.open();
    expect(() => instance.select(unmarked)).not.toThrow();
    expect(reports).toHaveLength(0);
    expect(initial.getAttribute("aria-selected")).toBe("true");
    const target = instance.optionTargets[1];
    if (!target) throw new Error("Missing option");
    instance.select(target);
    expect(reports).toHaveLength(1);
  });

  it("rejects nested-origin action events while accepting owned descendants", async () => {
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--listbox']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--listbox",
    ) as ListboxController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--listbox-target='option']",
    )[1];
    if (!target) throw new Error("Missing target");

    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--listbox");
    const inner = target.cloneNode(true) as HTMLElement;
    inner.removeAttribute("data-action");
    nested.append(inner);
    target.append(nested);
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--listbox:change", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener("pointerup", (event) => instance.select(event));
    inner.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(0);
    nested.remove();
    const owned = document.createElement("span");
    target.append(owned);
    owned.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail.reason).toBe("user");
  });

  it.each([false, true])(
    "element API focus respects an inside caller and a subscriber's handoff (handoff=%s)",
    async (handoff) => {
      const element = document.querySelector<HTMLElement>("[data-controller='stimeo--listbox']");
      if (!element) throw new Error("Missing controller root");
      const instance = application.getControllerForElementAndIdentifier(
        element,
        "stimeo--listbox",
      ) as ListboxController;
      instance.open();
      const inside = document.createElement("button");
      element.append(inside);
      inside.focus();
      const outside = document.createElement("button");
      document.body.append(outside);
      if (handoff)
        element.addEventListener("stimeo--listbox:change", () => outside.focus(), { once: true });
      const target = instance.optionTargets[1];
      if (!target) throw new Error("Missing option");
      instance.select(target);
      expect(document.activeElement).toBe(handoff ? outside : trigger());
    },
  );

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
  ])("preserves action event modality %s", async (type, reason) => {
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--listbox']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--listbox",
    ) as ListboxController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--listbox-target='option']",
    )[1];
    if (!target) throw new Error("Missing action target");

    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--listbox:change", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener(type, (event) => instance.select(event), { once: true });
    target.dispatchEvent(new Event(type));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail.reason).toBe(reason);
  });

  it.each([false, true])(
    "accepts an owned element API source (descendant=%s) without stealing outside focus",
    async (descendant) => {
      const element = document.querySelector<HTMLElement>("[data-controller='stimeo--listbox']");
      if (!element) throw new Error("Missing controller root");
      const instance = application.getControllerForElementAndIdentifier(
        element,
        "stimeo--listbox",
      ) as ListboxController;
      const target = element.querySelectorAll<HTMLElement>(
        "[data-stimeo--listbox-target='option']",
      )[1];
      if (!target) throw new Error("Missing action target");
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      const reports: CustomEvent[] = [];
      element.addEventListener("stimeo--listbox:change", (event) =>
        reports.push(event as CustomEvent),
      );

      const child = document.createElement("span");
      target.append(child);
      const foreign = target.cloneNode(true) as HTMLElement;
      foreign.removeAttribute("data-action");
      const nested = document.createElement("div");
      nested.setAttribute("data-controller", "stimeo--listbox");
      const nestedTarget = foreign.cloneNode(true) as HTMLElement;
      nested.append(nestedTarget);
      element.append(nested);
      const before = element.innerHTML;
      instance.select(foreign);
      document.body.append(foreign);
      instance.select(foreign);
      instance.select(nestedTarget);
      expect(element.innerHTML).toBe(before);
      expect(reports).toHaveLength(0);
      instance.select(descendant ? child : target);
      expect(field().value).toBe("banana");
      expect(reports).toHaveLength(1);
      expect(reports[0]?.detail.reason).toBe("api");
      expect(document.activeElement).toBe(outside);
    },
  );

  it("starts closed", () => {
    expect(listEl().hidden).toBe(true);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens on a click with nonzero detail and ignores one with zero detail", () => {
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(listEl().hidden).toBe(true); // The zero-detail click models keyboard activation.
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(listEl().hidden).toBe(false);
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
  });

  it("toggles shut on a second click with nonzero detail", () => {
    // `toggle` has to branch on the current state. A handler that only ever opens
    // still passes every other open-path case in this file.
    const click = () =>
      trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    click();
    click();
    expect(listEl().hidden).toBe(true);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("follows the active option by scrolling the LIST only", () => {
    // happy-dom has no layout: the rect/size INPUTS of the scroll math are
    // modeled here as an 80px viewport over the options.
    trigger().focus();
    pressKey(trigger(), "ArrowDown"); // open, active opt-1
    Object.defineProperties(listEl(), {
      scrollHeight: { value: 200, configurable: true },
      clientHeight: { value: 80, configurable: true },
    });
    vi.spyOn(listEl(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 80));
    const cherry = options()[2] as HTMLElement;
    vi.spyOn(cherry, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 100, 40));
    pressKey(trigger(), "ArrowDown"); // opt-2 (zero-rect mock -> visible, no scroll)
    expect(listEl().scrollTop).toBe(0);
    pressKey(trigger(), "ArrowDown"); // opt-3: bottom 140 > list bottom 80 -> +60
    expect(listEl().scrollTop).toBe(60);
  });

  it("keeps manual scrolling until the active option moves", () => {
    const list = listEl();
    const [apple, banana] = options() as [HTMLElement, HTMLElement, HTMLElement];
    Object.defineProperties(list, {
      scrollHeight: { value: 200, configurable: true },
      clientHeight: { value: 80, configurable: true },
    });
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 80));
    vi.spyOn(apple, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, -list.scrollTop, 100, 40),
    );
    vi.spyOn(banana, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 40 - list.scrollTop, 100, 40),
    );

    pressKey(trigger(), "ArrowDown");
    expect(active()).toBe("opt-1");
    list.scrollTop = 80;

    expect(pressKey(trigger(), "F2").defaultPrevented).toBe(false);
    expect(active()).toBe("opt-1");
    expect(list.scrollTop).toBe(80);

    pressKey(trigger(), "ArrowDown");
    expect(active()).toBe("opt-2");
    expect(list.scrollTop).toBe(40);
  });

  it("opens with ArrowDown and activates the first option (focus stays on trigger)", () => {
    trigger().focus();
    pressKey(trigger(), "ArrowDown");
    expect(listEl().hidden).toBe(false);
    expect(active()).toBe("opt-1");
    expect(document.activeElement).toBe(trigger());
  });

  it("opens on every closed-state activation key, claiming the press", () => {
    // Enter, Space and ArrowUp reach the same open path as ArrowDown. Exercising
    // one representative key leaves the other three branches free to be deleted.
    for (const key of ["Enter", " ", "ArrowUp", "ArrowDown"]) {
      const event = pressKey(trigger(), key);
      expect(listEl().hidden, `${key} should open the list`).toBe(false);
      expect(event.defaultPrevented, `${key} should be claimed`).toBe(true);
      pressKey(trigger(), "Escape");
    }
  });

  it("leaves a modified arrow to the browser", () => {
    /** The select-only listbox leaves modified arrow keys to the browser. */
    trigger().focus();
    pressKey(trigger(), "ArrowDown"); // open, active opt-1
    expect(active()).toBe("opt-1");

    const event = pressKey(trigger(), "ArrowDown", { altKey: true });

    expect(event.defaultPrevented).toBe(false);
    expect(active()).toBe("opt-1");
    expect(listEl().hidden).toBe(false);

    for (const modifier of ["shiftKey", "ctrlKey"] as const) {
      const chord = pressKey(trigger(), "ArrowDown", { [modifier]: true });
      expect(chord.defaultPrevented).toBe(false);
      expect(active()).toBe("opt-1");
    }
  });

  it("claims every open-state key it acts on and leaves Tab to the browser", () => {
    const open = () => {
      if (listEl().hidden) {
        trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      }
    };
    open();
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "b"]) {
      expect(pressKey(trigger(), key).defaultPrevented, `${key} should be claimed`).toBe(true);
    }
    for (const key of ["Enter", " ", "Escape"]) {
      open();
      expect(pressKey(trigger(), key).defaultPrevented, `${key} should be claimed`).toBe(true);
      expect(listEl().hidden, `${key} should close the list`).toBe(true);
    }
    open();
    expect(pressKey(trigger(), "Tab").defaultPrevented).toBe(false);
  });

  it("moves the active option with arrows, wrapping, and Home/End", () => {
    pressKey(trigger(), "ArrowDown"); // open, active opt-1
    pressKey(trigger(), "ArrowDown");
    expect(active()).toBe("opt-2");
    pressKey(trigger(), "ArrowUp");
    expect(active()).toBe("opt-1");
    pressKey(trigger(), "ArrowUp"); // wrap to last
    expect(active()).toBe("opt-3");
    pressKey(trigger(), "End");
    expect(active()).toBe("opt-3");
    pressKey(trigger(), "Home");
    expect(active()).toBe("opt-1");
  });

  it("activates by typeahead and resets the buffer after a pause", () => {
    vi.useFakeTimers();
    try {
      pressKey(trigger(), "ArrowDown"); // open
      pressKey(trigger(), "c");
      expect(active()).toBe("opt-3"); // Cherry
      vi.advanceTimersByTime(600); // buffer resets after the typeahead timeout
      pressKey(trigger(), "b");
      expect(active()).toBe("opt-2"); // a fresh "b" now matches Banana
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the typeahead buffer when closed", () => {
    pressKey(trigger(), "ArrowDown"); // open
    pressKey(trigger(), "c"); // buffer "c" -> Cherry
    expect(active()).toBe("opt-3");
    pressKey(trigger(), "Escape"); // close resets the buffer
    pressKey(trigger(), "ArrowDown"); // re-open
    pressKey(trigger(), "b"); // a stale "cb" would not match; a fresh "b" reaches Banana
    expect(active()).toBe("opt-2");
  });

  it("selects the active option with Enter, syncing label, field, and aria-selected", () => {
    trigger().focus();
    pressKey(trigger(), "ArrowDown"); // active opt-1
    pressKey(trigger(), "ArrowDown"); // active opt-2
    pressKey(trigger(), "Enter");
    expect(selected()).toEqual(["false", "true", "false"]);
    expect(valueLabel().textContent).toBe("Banana");
    expect(field().value).toBe("banana");
    expect(listEl().hidden).toBe(true);
    expect(document.activeElement).toBe(trigger());
  });

  it("commits the active option with Space as well as Enter", () => {
    trigger().focus();
    pressKey(trigger(), "ArrowDown"); // open, active opt-1
    pressKey(trigger(), "ArrowDown"); // opt-2
    pressKey(trigger(), " ");
    expect(field().value).toBe("banana");
    expect(listEl().hidden).toBe(true);
  });

  it("selects an option on click", () => {
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    options()[2]?.click();
    expect(selected()).toEqual(["false", "false", "true"]);
    expect(field().value).toBe("cherry");
    expect(listEl().hidden).toBe(true);
  });

  it("returns focus to the trigger after a click selection", () => {
    // The list is being dismissed, so focus has to land somewhere deliberate:
    // left on an option that is now hidden, the keyboard user is stranded.
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    options()[2]?.click();
    expect(document.activeElement).toBe(trigger());
  });

  it("leaves exactly one option marked active as the active one moves", () => {
    trigger().focus();
    pressKey(trigger(), "ArrowDown"); // opt-1
    pressKey(trigger(), "ArrowDown"); // opt-2
    pressKey(trigger(), "ArrowDown"); // opt-3
    pressKey(trigger(), "ArrowDown"); // wraps back to opt-1
    expect(options().map((option) => option.hasAttribute("data-active"))).toEqual([
      true,
      false,
      false,
    ]);
    pressKey(trigger(), "Escape");
    expect(options().some((option) => option.hasAttribute("data-active"))).toBe(false);
  });

  it("re-opens with the selected option active", () => {
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    options()[1]?.click(); // select Banana, closes
    pressKey(trigger(), "ArrowDown"); // re-open
    expect(active()).toBe("opt-2");
  });

  it("closes on Escape and returns focus to the trigger", () => {
    trigger().focus();
    pressKey(trigger(), "ArrowDown");
    pressKey(trigger(), "Escape");
    expect(listEl().hidden).toBe(true);
    expect(active()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("returns focus to the trigger on Escape and on a commit routed from the popup", () => {
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;
    listEl().tabIndex = -1;
    listEl().addEventListener("keydown", (event) => instance.onTriggerKeydown(event));
    for (const key of ["Escape", "Enter"]) {
      trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      pressKey(listEl(), key);
      expect(listEl().hidden, `${key} should close the list`).toBe(true);
      expect(document.activeElement, `${key} should return focus`).toBe(trigger());
    }
  });

  it("stays open on an Escape that cancels an IME composition", () => {
    trigger().focus();
    pressKey(trigger(), "ArrowDown");
    // A composing press steers the IME conversion and never dismisses the popup.
    pressKey(trigger(), "Escape", { isComposing: true });
    expect(listEl().hidden).toBe(false);
  });

  it("consumes the repeats of a held Escape without closing the list", () => {
    pressKey(trigger(), "ArrowDown");
    expect(pressKey(trigger(), "Escape", { repeat: true }).defaultPrevented).toBe(true);
    expect(listEl().hidden).toBe(false);

    // With the list closed the widget owns no Escape, held or not.
    pressKey(trigger(), "Escape");
    expect(listEl().hidden).toBe(true);
    expect(pressKey(trigger(), "Escape", { repeat: true }).defaultPrevented).toBe(false);
  });

  it("closes on Tab without forcing focus back", () => {
    trigger().focus();
    pressKey(trigger(), "ArrowDown");
    const focusBack = vi.spyOn(trigger(), "focus");
    // Focus is already on the trigger; this dispatch measures only controller focus calls.
    typeKey(trigger(), "Tab");
    expect(listEl().hidden).toBe(true);
    // Tab is the user moving on; pulling focus back to the trigger traps them.
    expect(focusBack).not.toHaveBeenCalled();
    focusBack.mockRestore();
  });

  it("closes on an outside click", () => {
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(listEl().hidden).toBe(false);
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(listEl().hidden).toBe(true);
  });

  it("leaves focus on whatever the outside click landed on", () => {
    const outside = document.createElement("button");
    outside.type = "button";
    document.body.append(outside);
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    outside.focus();
    outside.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(listEl().hidden).toBe(true);
    // Dismissing is not a reason to steal the focus the click just placed.
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("dispatches change with the value and option", () => {
    const details: Array<{ value: string }> = [];
    root().addEventListener("stimeo--listbox:change", (event) => {
      const detail = (event as CustomEvent).detail;
      details.push({ value: detail.value });
      expect(detail.option).toBe(options()[0]);
    });
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    options()[0]?.click();
    expect(details).toEqual([{ value: "apple" }]);
  });

  it("fires a native change on the field only when the value actually changes", () => {
    const changes: string[] = [];
    field().addEventListener("change", () => changes.push(field().value));

    // First selection writes the field and fires one native change.
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    options()[0]?.click();
    // Re-selecting the same option leaves the value unchanged → no extra change
    // (matching <select> semantics).
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    options()[0]?.click();

    expect(changes).toEqual(["apple"]);
  });

  it("bubbles the native change out of the field", () => {
    // Form-level behaviors listen on the <form>, not on the hidden input, so a
    // non-bubbling change reaches nobody. Listening on the field itself cannot
    // tell the two apart.
    const heard: string[] = [];
    root().addEventListener("change", (event) => {
      heard.push((event.target as HTMLInputElement).value);
    });
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    options()[1]?.click();
    expect(heard).toEqual(["banana"]);
  });

  it("removes aria-activedescendant when closed (never empty string)", () => {
    pressKey(trigger(), "ArrowDown");
    expect(trigger().hasAttribute("aria-activedescendant")).toBe(true);
    pressKey(trigger(), "Escape");
    expect(trigger().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("releases the document outside-click listener on disconnect", () => {
    // disconnect() is called directly, so the case measures the controller's own
    // teardown without removing the element.
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(listEl().hidden).toBe(false);
    const controller = application.getControllerForElementAndIdentifier(root(), "stimeo--listbox");
    controller?.disconnect();
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(listEl().hidden).toBe(false); // a surviving listener would have closed it
  });

  it("announces the labelled combobox and its value", async () => {
    const phrases = await captureSpeech({ container: root(), steps: 2 });
    expect(phrases).toEqual([
      "Favorite fruit",
      "combobox, Favorite fruit Choose…, not expanded, has popup listbox, 1 control",
      "Choose…",
    ]);
  });

  it("has no machine-detectable a11y violations (closed and open)", async () => {
    await expectNoA11yViolations(root());
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await expectNoA11yViolations(root());
  });

  it("yields a keydown another handler already consumed", () => {
    const claim = (event: Event) => event.preventDefault();
    document.addEventListener("keydown", claim, true);
    try {
      trigger().focus();
      const event = pressKey(trigger(), "ArrowDown");
      expect(event.defaultPrevented).toBe(true);
    } finally {
      document.removeEventListener("keydown", claim, true);
    }

    expect(listEl().hidden).toBe(true);
    expect(active()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("stays open when an inside click removes its own target", () => {
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    const inner = document.createElement("button");
    inner.type = "button";
    inner.addEventListener("click", () => inner.remove());
    root().appendChild(inner);

    inner.click();

    expect(listEl().hidden).toBe(false);
  });

  it("closes the previous instance when another listbox trigger opens", async () => {
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(listEl().hidden).toBe(false);

    const second = document.createElement("div");
    second.setAttribute("data-controller", "stimeo--listbox");
    second.innerHTML = `
      <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false"
              aria-controls="lb-list-2" aria-label="Second"
              data-stimeo--listbox-target="trigger"
              data-action="click->stimeo--listbox#toggle
                           keydown->stimeo--listbox#onTriggerKeydown">Choose…</button>
      <ul id="lb-list-2" role="listbox" aria-label="Second options" hidden
          data-stimeo--listbox-target="list">
        <li id="opt-2-apple" role="option" aria-selected="false" data-value="apple"
            data-stimeo--listbox-target="option"
            data-action="click->stimeo--listbox#select">Apple</li>
      </ul>`;
    document.body.appendChild(second);
    await tick();

    const secondTrigger = second.querySelector<HTMLElement>("[role='combobox']") as HTMLElement;
    secondTrigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    expect(listEl().hidden).toBe(true);
    expect((document.getElementById("lb-list-2") as HTMLElement).hidden).toBe(false);
  });

  describe("runtime option removal reconciliation", () => {
    const activeMarkerIds = () =>
      Array.from(root().querySelectorAll<HTMLElement>("[data-active]"), (option) => option.id);

    it("keeps the same active option when a preceding option is removed", async () => {
      pressKey(trigger(), "ArrowDown");
      pressKey(trigger(), "ArrowDown"); // Banana

      options()[0]?.remove();
      await tick();

      expect(active()).toBe("opt-2");
      expect(activeMarkerIds()).toEqual(["opt-2"]);

      pressKey(trigger(), "Enter");
      expect(field().value).toBe("banana");
      expect(valueLabel().textContent).toBe("Banana");
    });

    it("falls forward when the active target token is removed", async () => {
      pressKey(trigger(), "ArrowDown");
      pressKey(trigger(), "ArrowDown"); // Banana
      const removedActive = options()[1] as HTMLElement;

      removedActive.removeAttribute("data-stimeo--listbox-target");
      await tick();

      expect(active()).toBe("opt-3");
      expect(activeMarkerIds()).toEqual(["opt-3"]);
      expect(removedActive.hasAttribute("data-active")).toBe(false);

      pressKey(trigger(), " ");
      expect(field().value).toBe("cherry");
      expect(valueLabel().textContent).toBe("Cherry");
    });

    it("ignores a click from an option after its target token is removed", async () => {
      const removed = options()[0] as HTMLElement;
      const initialLabel = valueLabel().textContent;
      const changes: unknown[] = [];
      root().addEventListener("stimeo--listbox:change", (event) => changes.push(event));

      removed.removeAttribute("data-stimeo--listbox-target");
      await tick();
      removed.click();

      expect(changes).toEqual([]);
      expect(field().value).toBe("");
      expect(valueLabel().textContent).toBe(initialLabel);
    });

    it("falls back to the previous survivor when the active option was last", async () => {
      pressKey(trigger(), "ArrowDown");
      pressKey(trigger(), "End"); // Cherry
      const removedActive = options()[2] as HTMLElement;

      removedActive.remove();
      await tick();

      expect(active()).toBe("opt-2");
      expect(activeMarkerIds()).toEqual(["opt-2"]);
      expect(removedActive.hasAttribute("data-active")).toBe(false);

      pressKey(trigger(), "Enter");
      expect(field().value).toBe("banana");
    });

    it("transfers active identity and commit ownership to a same-id replacement", async () => {
      pressKey(trigger(), "ArrowDown");
      pressKey(trigger(), "ArrowDown"); // Banana
      const original = options()[1] as HTMLElement;
      const replacement = document.createElement("li");
      replacement.id = original.id;
      replacement.setAttribute("role", "option");
      replacement.setAttribute("aria-selected", "false");
      replacement.dataset.value = "plantain";
      replacement.setAttribute("data-stimeo--listbox-target", "option");
      replacement.setAttribute("data-action", "click->stimeo--listbox#select");
      replacement.textContent = "Plantain";

      original.replaceWith(replacement);
      await tick();

      expect(active()).toBe("opt-2");
      expect(activeMarkerIds()).toEqual(["opt-2"]);
      expect(replacement.hasAttribute("data-active")).toBe(true);
      expect(original.hasAttribute("data-active")).toBe(false);

      pressKey(trigger(), "Enter");
      expect(field().value).toBe("plantain");
      expect(valueLabel().textContent).toBe("Plantain");
    });

    it("does not adopt a stale active marker from a different-id replacement", () => {
      pressKey(trigger(), "ArrowDown");
      pressKey(trigger(), "ArrowDown"); // Banana
      const original = options()[1] as HTMLElement;
      const replacement = document.createElement("li");
      replacement.id = "opt-replacement";
      replacement.setAttribute("role", "option");
      replacement.setAttribute("aria-selected", "false");
      replacement.setAttribute("data-active", "");
      replacement.dataset.value = "replacement";
      replacement.setAttribute("data-stimeo--listbox-target", "option");
      replacement.setAttribute("data-action", "click->stimeo--listbox#select");
      replacement.textContent = "Replacement";

      original.replaceWith(replacement);
      pressKey(trigger(), "Enter");

      expect(field().value).toBe("cherry");
      expect(valueLabel().textContent).toBe("Cherry");
    });

    it("clears active state and makes commit keys inert after the last option is removed", async () => {
      for (const option of options().slice(1)) option.remove();
      await tick();
      pressKey(trigger(), "ArrowDown"); // Apple is the only option.
      const last = options()[0] as HTMLElement;
      const changes: unknown[] = [];
      root().addEventListener("stimeo--listbox:change", (event) => changes.push(event));

      last.remove();
      await tick();

      expect(active()).toBeNull();
      expect(activeMarkerIds()).toEqual([]);
      expect(last.hasAttribute("data-active")).toBe(false);

      pressKey(trigger(), "Enter");
      pressKey(trigger(), " ");
      expect(changes).toEqual([]);
      expect(field().value).toBe("");
      expect(listEl().hidden).toBe(false);
    });

    it.each(["Enter", " "])(
      "does not commit a shifted option on synchronous %s before target callbacks run",
      (key) => {
        pressKey(trigger(), "ArrowDown");
        pressKey(trigger(), "ArrowDown"); // Banana

        options()[0]?.remove();
        pressKey(trigger(), key);

        expect(field().value).toBe("banana");
        expect(valueLabel().textContent).toBe("Banana");
      },
    );
  });

  describe("the authored initial selection", () => {
    /**
     * Mounts a fresh listbox whose options carry `attrs[i]` instead of the
     * default `aria-selected="false"`, so each case can describe the exact DOM a
     * server might render.
     */
    const startWith = async (attrs: readonly string[]) => {
      disconnectAndStopApplication(application);
      const opts = ["apple", "banana", "cherry"]
        .map(
          (value, i) => `
          <li id="opt2-${i + 1}" role="option" ${attrs[i] ?? ""} data-value="${value}"
              data-stimeo--listbox-target="option"
              data-action="click->stimeo--listbox#select">${value[0]?.toUpperCase()}${value.slice(1)}</li>`,
        )
        .join("");
      document.body.innerHTML = `
        <div data-controller="stimeo--listbox">
          <span id="lb-label2">Favorite fruit</span>
          <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false"
                  aria-controls="lb-list2"
                  aria-labelledby="lb-label2 lb-value2"
                  data-stimeo--listbox-target="trigger"
                  data-action="click->stimeo--listbox#toggle
                               keydown->stimeo--listbox#onTriggerKeydown">
            <span id="lb-value2" data-stimeo--listbox-target="value">Choose…</span>
          </button>
          <ul id="lb-list2" role="listbox" aria-label="Options" hidden
              data-stimeo--listbox-target="list">${opts}</ul>
          <input type="hidden" data-stimeo--listbox-target="field" />
        </div>`;
      application = Application.start();
      application.register("stimeo--listbox", ListboxController);
      await tick();
    };

    it("derives the trigger label and the hidden field from it", async () => {
      // The failure this guards is silent data loss: the popup announces Banana
      // as selected, the trigger still reads "Choose…", and the form posts "".
      await startWith(["", 'aria-selected="true"', ""]);

      expect(valueLabel().textContent).toBe("Banana");
      expect(field().value).toBe("banana");
    });

    it("gives every option an explicit value", async () => {
      // APG has every selectable but unselected option carry `aria-selected="false"`;
      // the controller writes it rather than relying on the role's implicit default.
      await startWith(["", "", ""]);

      expect(selected()).toEqual(["false", "false", "false"]);
    });

    it("keeps the first of several selected options and drops the rest", async () => {
      await startWith(['aria-selected="true"', 'aria-selected="true"', ""]);

      expect(selected()).toEqual(["true", "false", "false"]);
      expect(field().value).toBe("apple");
    });

    it("does not emit change while describing the initial state", async () => {
      const seen: unknown[] = [];
      const listener = (event: Event) => seen.push(event);
      document.addEventListener("change", listener);
      await startWith(["", 'aria-selected="true"', ""]);
      document.removeEventListener("change", listener);

      expect(seen).toEqual([]);
    });

    it("re-establishes the baseline for an option added after connect", async () => {
      await startWith(['aria-selected="true"', "", ""]);
      const late = document.createElement("li");
      late.id = "opt2-late";
      late.setAttribute("role", "option");
      late.dataset.value = "date";
      late.setAttribute("data-stimeo--listbox-target", "option");
      late.textContent = "Date";
      listEl().appendChild(late);
      await tick();

      expect(selected()).toEqual(["true", "false", "false", "false"]);
    });

    it("does not touch a role=option without the target", async () => {
      // The scan is the target set: an option outside the contract is neither
      // counted for uniqueness nor written to.
      await startWith(['aria-selected="true"', "", ""]);
      const stray = document.createElement("li");
      stray.setAttribute("role", "option");
      stray.setAttribute("aria-selected", "true");
      stray.textContent = "Stray";
      listEl().appendChild(stray);
      await tick();

      expect(stray.getAttribute("aria-selected")).toBe("true");
      expect(selected()).toEqual(["true", "false", "false"]);
    });
  });

  describe("an option added before the active one", () => {
    it("keeps the active identity so Enter commits the option referenced by aria-activedescendant", async () => {
      // The active option is a stable id, not a position index, so prepending an
      // option leaves `aria-activedescendant` and what Enter commits in agreement.
      // This pins the *addition* side of that identity.
      pressKey(trigger(), "ArrowDown"); // opens and activates
      pressKey(trigger(), "ArrowDown");
      const active = trigger().getAttribute("aria-activedescendant");
      expect(active).toBeTruthy();

      const late = document.createElement("li");
      late.id = "opt-late";
      late.setAttribute("role", "option");
      late.dataset.value = "late";
      late.setAttribute("data-stimeo--listbox-target", "option");
      late.setAttribute("data-action", "click->stimeo--listbox#select");
      late.textContent = "Late";
      listEl().prepend(late);
      await tick();

      expect(trigger().getAttribute("aria-activedescendant")).toBe(active);
      // Strict: assert against the option the active id names, so committing its
      // *neighbour* fails — a mere `!== "late"` check would not.
      const expected = document.getElementById(active as string) as HTMLElement;
      pressKey(trigger(), "Enter");
      expect(field().value).toBe(expected.dataset.value);
    });
  });

  /**
   * The open state lives on the trigger (`aria-expanded`, `aria-activedescendant`)
   * and the list (`hidden`). A trigger or a list that takes over — in one task, or
   * after an earlier one leaves in a later task — carries that state, silently; one
   * that stops being a target gets back the values its markup carried, unless the
   * page rewrote them after this listbox did.
   */
  describe("a trigger or a list that takes over", () => {
    const instance = () =>
      application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--listbox",
      ) as ListboxController;
    let heard: string[];
    const listen = () => {
      heard = [];
      for (const name of ["stimeo--listbox:change", "stimeo--listbox:reconcile", "change"]) {
        root().addEventListener(name, () => heard.push(name));
      }
    };

    it("carries the open state onto a trigger replaced while open", async () => {
      instance().open();
      listen();
      const original = trigger();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.setAttribute("aria-expanded", "false");
      successor.removeAttribute("aria-activedescendant");
      original.replaceWith(successor);
      await tick();

      expect(trigger()).toBe(successor);
      expect(successor.getAttribute("aria-expanded")).toBe("true");
      expect(successor.getAttribute("aria-activedescendant")).toBe("opt-1");
      expect(heard).toEqual([]);
    });

    it("carries the open state onto a trigger that stays after an earlier one leaves", async () => {
      const original = trigger();
      const successor = original.cloneNode(true) as HTMLElement;
      original.after(successor);
      await tick();
      instance().open();
      await tick();
      listen();
      original.remove();
      await tick();

      expect(trigger()).toBe(successor);
      expect(successor.getAttribute("aria-expanded")).toBe("true");
      expect(successor.getAttribute("aria-activedescendant")).toBe("opt-1");
      expect(heard).toEqual([]);
    });

    it("carries the open state onto a list replaced while open", async () => {
      instance().open();
      listen();
      const original = listEl();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.hidden = true;
      original.replaceWith(successor);
      await tick();

      expect(listEl()).toBe(successor);
      expect(successor.hidden).toBe(false);
      expect(trigger().getAttribute("aria-expanded")).toBe("true");
      expect(active()).toBe("opt-1");
      expect(heard).toEqual([]);
    });

    it.each(["toggle", "Escape", "ArrowDown"] as const)(
      "handles %s with a settled, immediate or still absent replacement list",
      async (action) => {
        for (const timing of ["settled", "same task", "no target"]) {
          instance().open();
          const current = listEl();
          const next = current.cloneNode(true) as HTMLElement;
          next.hidden = true;
          if (timing === "no target") current.remove();
          else current.replaceWith(next);
          if (timing !== "same task") await tick();
          const remainsOpen = action === "ArrowDown";

          if (action === "toggle") {
            trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
          } else {
            expect(pressKey(trigger(), action).defaultPrevented, timing).toBe(
              timing !== "no target" || action === "Escape",
            );
          }
          expect(trigger().getAttribute("aria-expanded"), timing).toBe(String(remainsOpen));
          if (timing === "no target") root().append(next);
          else expect(next.hidden, timing).toBe(!remainsOpen);
          await tick();
          expect(next.hidden, timing).toBe(!remainsOpen);
          if (!remainsOpen) expect(active(), timing).toBeNull();
          else if (timing !== "no target") expect(active(), timing).toBe("opt-2");
        }
      },
    );

    it("keeps the active option suspended while only the list target marker is absent", async () => {
      instance().open();
      pressKey(trigger(), "ArrowDown");
      expect(active()).toBe("opt-2");
      const original = listEl();
      const marker = "data-stimeo--listbox-target";

      original.removeAttribute(marker);
      await tick();

      expect(active()).toBeNull();
      expect(pressKey(trigger(), "Enter").defaultPrevented).toBe(false);
      expect(field().value).toBe("");
      expect(trigger().getAttribute("aria-expanded")).toBe("true");

      original.setAttribute(marker, "list");
      await tick();
      expect(active()).toBe("opt-2");
    });

    it("uses a page-opened list's live visibility to handle an outside click", () => {
      expect(listEl().hidden).toBe(true);
      listEl().hidden = false;

      document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(listEl().hidden).toBe(true);
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps a closed list hidden when open is requested without a trigger", async () => {
      const listbox = instance();
      trigger().remove();
      await tick();

      listbox.open();

      expect(listEl().hidden).toBe(true);
    });

    it("preserves an opening key pressed before the first replacement list arrives", async () => {
      const original = listEl();
      const next = original.cloneNode(true) as HTMLElement;
      original.remove();
      await tick();
      expect(pressKey(trigger(), "ArrowDown").defaultPrevented).toBe(true);
      expect(trigger().getAttribute("aria-expanded")).toBe("true");
      root().append(next);
      await tick();

      expect(next.hidden).toBe(false);
      expect(active()).toBe("opt-1");
    });

    it("carries the open state onto a list that stays after an earlier one leaves", async () => {
      const original = listEl();
      const successor = original.cloneNode(true) as HTMLElement;
      original.after(successor);
      await tick();
      instance().open();
      await tick();
      listen();
      original.remove();
      await tick();

      expect(listEl()).toBe(successor);
      expect(successor.hidden).toBe(false);
      expect(trigger().getAttribute("aria-expanded")).toBe("true");
      expect(active()).toBe("opt-1");
      expect(heard).toEqual([]);
    });

    it("carries the open state when the trigger and the list are replaced together", async () => {
      instance().open();
      const oldTrigger = trigger();
      const newTrigger = oldTrigger.cloneNode(true) as HTMLElement;
      newTrigger.setAttribute("aria-expanded", "false");
      newTrigger.removeAttribute("aria-activedescendant");
      const oldList = listEl();
      const newList = oldList.cloneNode(true) as HTMLElement;
      newList.hidden = true;
      oldTrigger.replaceWith(newTrigger);
      oldList.replaceWith(newList);
      await tick();

      expect(newList.hidden).toBe(false);
      expect(newTrigger.getAttribute("aria-expanded")).toBe("true");
      expect(newTrigger.getAttribute("aria-activedescendant")).toBe("opt-1");
    });

    it("brings a trigger added on its own after connect to the open state", async () => {
      instance().open();
      const original = trigger();
      original.remove();
      await tick();

      // Only the trigger arrives, so its own callback alone brings the pass.
      const late = document.createElement("button");
      late.type = "button";
      late.setAttribute("role", "combobox");
      late.setAttribute("aria-expanded", "false");
      late.setAttribute("data-stimeo--listbox-target", "trigger");
      root().prepend(late);
      await tick();

      expect(late.getAttribute("aria-expanded")).toBe("true");
      expect(late.getAttribute("aria-activedescendant")).toBe("opt-1");
    });

    it("opens an empty list added on its own after the open list left", async () => {
      instance().open();
      listEl().remove();
      await tick();

      // Only an empty list arrives, so its own callback alone brings the pass.
      const late = document.createElement("ul");
      late.setAttribute("role", "listbox");
      late.hidden = true;
      late.setAttribute("data-stimeo--listbox-target", "list");
      root().append(late);
      await tick();

      expect(late.hidden).toBe(false);
      expect(trigger().getAttribute("aria-expanded")).toBe("true");
      expect(active()).toBeNull();
    });

    it("shows the list that stays when an earlier one only drops its target token", async () => {
      const original = listEl();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.id = "lb-list-successor";
      for (const option of successor.querySelectorAll("[data-stimeo--listbox-target]")) {
        option.removeAttribute("data-stimeo--listbox-target");
      }
      original.after(successor);
      await tick();
      instance().open();
      await tick();

      // Only the list's token goes, so its own callback alone brings the pass.
      original.removeAttribute("data-stimeo--listbox-target");
      await tick();

      expect(original.hidden).toBe(true);
      expect(successor.hidden).toBe(false);
    });

    it("carries the open state onto the trigger that stays when an earlier one only drops its token", async () => {
      const original = trigger();
      const successor = original.cloneNode(true) as HTMLElement;
      for (const part of successor.querySelectorAll("[data-stimeo--listbox-target]")) {
        part.removeAttribute("data-stimeo--listbox-target");
      }
      original.after(successor);
      await tick();
      instance().open();
      await tick();

      // Only the trigger's token goes, so its own callback alone brings the pass.
      original.removeAttribute("data-stimeo--listbox-target");
      await tick();

      expect(original.getAttribute("aria-expanded")).toBe("false");
      expect(successor.getAttribute("aria-expanded")).toBe("true");
      expect(successor.getAttribute("aria-activedescendant")).toBe("opt-1");
    });

    it("keeps closed a list replaced while closed", async () => {
      const original = listEl();
      const successor = original.cloneNode(true) as HTMLElement;
      original.replaceWith(successor);
      await tick();

      expect(successor.hidden).toBe(true);
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps closed a list the page closed, when it is then replaced", async () => {
      instance().open();
      listEl().hidden = true;
      instance().fieldTargetConnected();
      await tick();
      expect(trigger().getAttribute("aria-expanded")).toBe("false");

      const original = listEl();
      const successor = original.cloneNode(true) as HTMLElement;
      original.replaceWith(successor);
      await tick();

      expect(successor.hidden).toBe(true);
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps closed the list that stays when the page hid the list it opened after that one arrived", async () => {
      instance().open();
      const original = listEl();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.id = "lb-list-next";
      successor.hidden = true;
      original.after(successor);
      await tick();
      original.hidden = true;
      await tick();
      original.remove();
      await tick();

      expect(listEl()).toBe(successor);
      expect(successor.hidden).toBe(true);
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps closed a list that replaces, in a later task, the list it opened and the page hid", async () => {
      instance().open();
      const original = listEl();
      original.hidden = true;
      await tick();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.id = "lb-list-next";
      original.replaceWith(successor);
      await tick();

      expect(listEl()).toBe(successor);
      expect(successor.hidden).toBe(true);
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps closed a list added, as the list it opened and the page hid leaves, in one later task", async () => {
      instance().open();
      const original = listEl();
      original.hidden = true;
      await tick();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.id = "lb-list-next";
      // The arrival is reported before the departure.
      original.after(successor);
      original.remove();
      await tick();

      expect(listEl()).toBe(successor);
      expect(successor.hidden).toBe(true);
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps closed a list that arrives in front of the list it opened and the page hid", async () => {
      instance().open();
      const original = listEl();
      original.hidden = true;
      await tick();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.id = "lb-list-next";
      original.before(successor);
      await tick();

      expect(listEl()).toBe(successor);
      expect(successor.hidden).toBe(true);
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
    });

    it("opens a list that arrives after the one it showed left", async () => {
      instance().open();
      const original = listEl();
      original.remove();
      await tick();

      const late = original.cloneNode(true) as HTMLElement;
      late.hidden = true;
      trigger().after(late);
      await tick();

      expect(late.hidden).toBe(false);
    });

    it("gives a trigger that stops being the target back its authored closed state", async () => {
      instance().open();
      const leaving = trigger();
      leaving.removeAttribute("data-stimeo--listbox-target");
      await tick();

      expect(leaving.isConnected).toBe(true);
      expect(leaving.getAttribute("aria-expanded")).toBe("false");
      expect(leaving.hasAttribute("aria-activedescendant")).toBe(false);
    });

    it("gives a list that stops being the target back its authored hidden", async () => {
      instance().open();
      const leaving = listEl();
      leaving.removeAttribute("data-stimeo--listbox-target");
      await tick();

      expect(leaving.isConnected).toBe(true);
      expect(leaving.hidden).toBe(true);
    });

    it("gives the authored closed state back when the element stops being a listbox", async () => {
      instance().open();
      root().removeAttribute("data-controller");
      await tick();

      expect(listEl().hidden).toBe(true);
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
      expect(trigger().hasAttribute("aria-activedescendant")).toBe(false);
    });

    it("leaves a list the page shows as it stops being the target as the page left it", async () => {
      const leaving = listEl();
      expect(leaving.hidden).toBe(true);
      leaving.removeAttribute("data-stimeo--listbox-target");
      leaving.hidden = false;
      await tick();

      expect(leaving.hidden).toBe(false);
    });

    it("leaves the expanded state the page writes on a trigger as it stops being the target", async () => {
      const leaving = trigger();
      expect(leaving.getAttribute("aria-expanded")).toBe("false");
      leaving.removeAttribute("data-stimeo--listbox-target");
      leaving.setAttribute("aria-expanded", "true");
      await tick();

      expect(leaving.getAttribute("aria-expanded")).toBe("true");
    });

    it("leaves the active descendant the page writes on a trigger as it stops being the target", async () => {
      instance().open();
      const leaving = trigger();
      expect(leaving.getAttribute("aria-activedescendant")).toBe("opt-1");
      leaving.removeAttribute("data-stimeo--listbox-target");
      leaving.setAttribute("aria-activedescendant", "opt-3");
      await tick();

      expect(leaving.getAttribute("aria-activedescendant")).toBe("opt-3");
      expect(leaving.getAttribute("aria-expanded")).toBe("false");
    });

    it("leaves a list the page shows as the element stops being a listbox as the page left it", async () => {
      root().removeAttribute("data-controller");
      listEl().hidden = false;
      await tick();

      expect(listEl().hidden).toBe(false);
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps the open state through a teardown", async () => {
      instance().open();
      application.unload("stimeo--listbox");
      await tick();

      expect(listEl().hidden).toBe(false);
      expect(trigger().getAttribute("aria-expanded")).toBe("true");
    });

    it("keeps working when the sole trigger and list leave", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const leavingTrigger = trigger();
        const leavingList = listEl();
        leavingTrigger.remove();
        leavingList.remove();
        await tick();
        expect(() => instance().triggerTargetDisconnected(leavingTrigger)).not.toThrow();
        expect(() => instance().listTargetDisconnected(leavingList)).not.toThrow();
        await tick();
        expect(errors).not.toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }
    });
  });
});

/**
 * An empty listbox (no `option` targets) must stay inert under navigation keys:
 * opening leaves no active option and arrow/Enter never corrupt the active index
 * into NaN (`% 0`).
 */
describe("ListboxController with no options", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--listbox">
        <span id="empty-label">No options</span>
        <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false"
                aria-controls="empty-list" aria-labelledby="empty-label"
                data-stimeo--listbox-target="trigger"
                data-action="click->stimeo--listbox#toggle
                             keydown->stimeo--listbox#onTriggerKeydown">None</button>
        <ul id="empty-list" role="listbox" aria-label="No options" hidden
            data-stimeo--listbox-target="list"></ul>
      </div>`;
    application = Application.start();
    application.register("stimeo--listbox", ListboxController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const trigger = () =>
    document.querySelector<HTMLElement>("[data-stimeo--listbox-target='trigger']") as HTMLElement;
  const listEl = () =>
    document.querySelector<HTMLElement>("[data-stimeo--listbox-target='list']") as HTMLElement;

  it("opens but activates nothing, and navigation keys are inert", () => {
    pressKey(trigger(), "ArrowDown"); // open
    expect(listEl().hidden).toBe(false);
    expect(trigger().hasAttribute("aria-activedescendant")).toBe(false);

    pressKey(trigger(), "ArrowDown"); // no options -> no-op (no NaN)
    pressKey(trigger(), "End");
    pressKey(trigger(), "Enter"); // nothing to commit
    expect(trigger().hasAttribute("aria-activedescendant")).toBe(false);
    expect(listEl().hidden).toBe(false);

    pressKey(trigger(), "Escape"); // still closes cleanly
    expect(listEl().hidden).toBe(true);
  });

  it("opens with no active descendant, even one the page wrote onto the trigger", () => {
    trigger().setAttribute("aria-activedescendant", "ghost");
    pressKey(trigger(), "ArrowDown");
    expect(listEl().hidden).toBe(false);
    expect(trigger().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("navigates into options appended after an empty open", async () => {
    pressKey(trigger(), "ArrowDown"); // opens with nothing to activate
    ["First", "Second"].forEach((label, index) => {
      const option = document.createElement("li");
      option.id = `late-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.dataset.value = label.toLowerCase();
      option.setAttribute("data-stimeo--listbox-target", "option");
      option.textContent = label;
      listEl().append(option);
    });
    await tick();

    // ArrowUp with nothing active enters at the END of the list; entering at the
    // top instead is indistinguishable while only one option exists.
    pressKey(trigger(), "ArrowUp");
    expect(trigger().getAttribute("aria-activedescendant")).toBe("late-1");
  });
});

/**
 * Two markup shapes the contract allows but the default fixture does not carry:
 * a list the author left open, and a listbox with no hidden field to mirror into.
 */
describe("ListboxController markup variants", () => {
  let application: Application;

  const start = async (html: string) => {
    document.body.innerHTML = html;
    application = Application.start();
    application.register("stimeo--listbox", ListboxController);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const trigger = () =>
    document.querySelector<HTMLElement>("[data-stimeo--listbox-target='trigger']") as HTMLElement;
  const listEl = () =>
    document.querySelector<HTMLElement>("[data-stimeo--listbox-target='list']") as HTMLElement;

  it("closes a list the markup left open", async () => {
    // Everything downstream reads the closed baseline, so connect owns it rather
    // than trusting whatever state the server rendered.
    await start(`
      <div data-controller="stimeo--listbox">
        <span id="open-label">Fruit</span>
        <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="true"
                aria-controls="open-list" aria-labelledby="open-label"
                data-stimeo--listbox-target="trigger"
                data-action="keydown->stimeo--listbox#onTriggerKeydown">Pick</button>
        <ul id="open-list" role="listbox" aria-label="Fruit"
            data-stimeo--listbox-target="list">
          <li id="open-1" role="option" aria-selected="false" data-value="apple"
              data-stimeo--listbox-target="option">Apple</li>
        </ul>
      </div>`);

    expect(listEl().hidden).toBe(true);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("gives a trigger and a list the markup left open their authored state back once they stop being targets", async () => {
    await start(`
      <div data-controller="stimeo--listbox">
        <span id="open-label">Fruit</span>
        <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="true"
                aria-controls="open-list" aria-labelledby="open-label"
                data-stimeo--listbox-target="trigger"
                data-action="keydown->stimeo--listbox#onTriggerKeydown">Pick</button>
        <ul id="open-list" role="listbox" aria-label="Fruit"
            data-stimeo--listbox-target="list">
          <li id="open-1" role="option" aria-selected="false" data-value="apple"
              data-stimeo--listbox-target="option">Apple</li>
        </ul>
      </div>`);
    const leavingTrigger = trigger();
    const leavingList = listEl();
    expect(leavingList.hidden).toBe(true);

    leavingTrigger.removeAttribute("data-stimeo--listbox-target");
    leavingList.removeAttribute("data-stimeo--listbox-target");
    await tick();

    expect(leavingList.hidden).toBe(false);
    expect(leavingTrigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("selects without a hidden field to mirror into", async () => {
    await start(`
      <div data-controller="stimeo--listbox">
        <span id="bare-label">Fruit</span>
        <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false"
                aria-controls="bare-list" aria-labelledby="bare-label bare-value"
                data-stimeo--listbox-target="trigger"
                data-action="click->stimeo--listbox#toggle
                             keydown->stimeo--listbox#onTriggerKeydown">
          <span id="bare-value" data-stimeo--listbox-target="value">Choose…</span>
        </button>
        <ul id="bare-list" role="listbox" aria-label="Fruit" hidden
            data-stimeo--listbox-target="list">
          <li id="bare-1" role="option" aria-selected="false" data-value="apple"
              data-stimeo--listbox-target="option"
              data-action="click->stimeo--listbox#select">Apple</li>
        </ul>
      </div>`);

    const changes: string[] = [];
    const root = document.querySelector("[data-controller='stimeo--listbox']") as HTMLElement;
    root.addEventListener("stimeo--listbox:change", (event) => {
      changes.push((event as CustomEvent).detail.value);
    });

    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    document.getElementById("bare-1")?.click();

    // The field is optional: reaching for it anyway throws mid-selection, so the
    // event and the close that follow it are what prove the guard is still there.
    expect(changes).toEqual(["apple"]);
    expect(document.getElementById("bare-value")?.textContent).toBe("Apple");
    expect(listEl().hidden).toBe(true);
  });
});

/**
 * Moving the active marker scans the options and writes only where the marker changes.
 */
describe("ListboxController active-marker writes", () => {
  let application: Application;

  beforeEach(async () => {
    const items = Array.from(
      { length: 20 },
      (_, index) =>
        `<li id="big-${index}" role="option" aria-selected="false" data-value="v${index}"
             data-stimeo--listbox-target="option">Item ${index}</li>`,
    ).join("");
    document.body.innerHTML = `
      <div data-controller="stimeo--listbox">
        <span id="big-label">Many</span>
        <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false"
                aria-controls="big-list" aria-labelledby="big-label"
                data-stimeo--listbox-target="trigger"
                data-action="keydown->stimeo--listbox#onTriggerKeydown">Pick</button>
        <ul id="big-list" role="listbox" aria-label="Many" hidden
            data-stimeo--listbox-target="list">${items}</ul>
      </div>`;
    application = Application.start();
    application.register("stimeo--listbox", ListboxController);
    await tick();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("writes the marker only where it changes, whatever the option count", () => {
    const trigger = document.querySelector<HTMLElement>(
      "[data-stimeo--listbox-target='trigger']",
    ) as HTMLElement;
    const items = Array.from(
      document.querySelectorAll<HTMLElement>("[data-stimeo--listbox-target='option']"),
    );
    const arrowDown = () => pressKey(trigger, "ArrowDown");

    trigger.focus();
    arrowDown(); // opens on the first option

    let writes = 0;
    for (const item of items) {
      const setAttribute = item.setAttribute.bind(item);
      const removeAttribute = item.removeAttribute.bind(item);
      vi.spyOn(item, "setAttribute").mockImplementation((name, value) => {
        if (name === "data-active") writes += 1;
        setAttribute(name, value);
      });
      vi.spyOn(item, "removeAttribute").mockImplementation((name) => {
        if (name === "data-active") writes += 1;
        removeAttribute(name);
      });
    }

    arrowDown(); // moves the marker one option along

    // One marker off, one marker on — never one call per option.
    expect(writes).toBe(2);
    expect(items.filter((item) => item.hasAttribute("data-active"))).toHaveLength(1);
    expect(items[1]?.hasAttribute("data-active")).toBe(true);
  });
});

/**
 * Typeahead runs on the shared {@link Typeahead} primitive. The fixture carries
 * repeated first letters and an `aria-label` that disagrees with the visible
 * text, the two contracts under test: a repeated key cycles through the matches
 * instead of growing the query, and matching uses the supplied `aria-label`.
 */
describe("ListboxController typeahead", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--listbox">
        <span id="ta-label">Command</span>
        <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false"
                aria-controls="ta-list" aria-labelledby="ta-label"
                data-stimeo--listbox-target="trigger"
                data-action="click->stimeo--listbox#toggle
                             keydown->stimeo--listbox#onTriggerKeydown">Choose…</button>
        <ul id="ta-list" role="listbox" aria-label="Commands" hidden
            data-stimeo--listbox-target="list">
          <li id="ta-1" role="option" aria-selected="false" data-value="save"
              data-stimeo--listbox-target="option">Save</li>
          <li id="ta-2" role="option" aria-selected="false" data-value="save-as"
              data-stimeo--listbox-target="option">Save as…</li>
          <li id="ta-3" role="option" aria-selected="false" data-value="send"
              data-stimeo--listbox-target="option">Send</li>
          <li id="ta-4" role="option" aria-selected="false" data-value="misc"
              aria-label="Zeta" data-stimeo--listbox-target="option">Archive</li>
        </ul>
      </div>`;
    application = Application.start();
    application.register("stimeo--listbox", ListboxController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const trigger = () =>
    document.querySelector<HTMLElement>("[data-stimeo--listbox-target='trigger']") as HTMLElement;
  const active = () => trigger().getAttribute("aria-activedescendant");

  it("cycles through the options sharing a first letter when the key repeats", () => {
    pressKey(trigger(), "ArrowDown"); // open, activates ta-1
    pressKey(trigger(), "s");
    expect(active()).toBe("ta-2"); // search resumes after the active option
    pressKey(trigger(), "s");
    expect(active()).toBe("ta-3");
    pressKey(trigger(), "s");
    expect(active()).toBe("ta-1"); // wraps
  });

  it("keeps the repeated-prefix match active after the following character", () => {
    vi.useFakeTimers();
    try {
      pressKey(trigger(), "ArrowDown"); // open, activates ta-1
      pressKey(trigger(), "s");
      expect(active()).toBe("ta-2");
      pressKey(trigger(), "s");
      expect(active()).toBe("ta-3"); // repeat: the query stays "s"
      pressKey(trigger(), "e");
      expect(active()).toBe("ta-3"); // The Send option remains active.
    } finally {
      vi.useRealTimers();
    }
  });

  it("narrows to a multi-character prefix while the query is fresh", () => {
    vi.useFakeTimers();
    try {
      pressKey(trigger(), "ArrowDown"); // open, activates ta-1
      pressKey(trigger(), "s");
      expect(active()).toBe("ta-2"); // Save as…
      vi.advanceTimersByTime(400); // still inside the idle window
      pressKey(trigger(), "e");
      expect(active()).toBe("ta-3"); // "se" -> Send
    } finally {
      vi.useRealTimers();
    }
  });

  it("matches the authored aria-label rather than the visible text", () => {
    pressKey(trigger(), "ArrowDown"); // open, activates ta-1
    pressKey(trigger(), "z");
    expect(active()).toBe("ta-4");

    pressKey(trigger(), "Escape");
    pressKey(trigger(), "ArrowDown"); // re-open with a fresh query
    pressKey(trigger(), "a");
    expect(active()).toBe("ta-1"); // "Archive" is named Zeta, so nothing matches "a"
  });

  it("reaches an option whose aria-label is blank by its visible text", () => {
    // accname skips a whitespace-only aria-label, so a screen reader announces
    // "Send" here — type-ahead must agree.
    document.querySelector("#ta-3")?.setAttribute("aria-label", "  ");

    pressKey(trigger(), "ArrowDown"); // open, activates ta-1
    pressKey(trigger(), "s");
    expect(active()).toBe("ta-2");
    pressKey(trigger(), "s");
    expect(active()).toBe("ta-3"); // still reachable by its own text
  });

  it("leaves the active option alone when nothing matches", () => {
    pressKey(trigger(), "ArrowDown"); // open, activates ta-1
    pressKey(trigger(), "q");
    expect(active()).toBe("ta-1");
  });

  it("ignores printable keys pressed with a command modifier", () => {
    pressKey(trigger(), "ArrowDown"); // open, activates ta-1
    pressKey(trigger(), "s", { ctrlKey: true });
    expect(active()).toBe("ta-1");
  });

  it("drops the pending idle reset on disconnect", async () => {
    vi.useFakeTimers();
    try {
      pressKey(trigger(), "ArrowDown"); // open
      pressKey(trigger(), "s"); // arms the idle reset
      expect(vi.getTimerCount()).toBe(1);

      disconnectAndStopApplication(application);
      await flushMicrotasks();
      /** Disconnect resets the typeahead and cancels its pending idle timer. */
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the pending idle reset as it leaves the page", async () => {
    vi.useFakeTimers();
    try {
      pressKey(trigger(), "ArrowDown"); // open
      pressKey(trigger(), "s"); // arms the idle reset
      expect(vi.getTimerCount()).toBe(1);

      document.querySelector('[data-controller="stimeo--listbox"]')?.remove();
      await flushMicrotasks();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * A selection the page moves — a morph, a Turbo Stream, a script — is the
 * controller's to reconcile and report as `reconcile`, once per batch and only
 * when the selection it publishes moved. The trigger shows the selected option's
 * label. With no selection it shows the declared `placeholder` or restores the
 * authored text when no placeholder is set.
 */
describe("ListboxController a selection the page moves", () => {
  let application: Application;

  const fruits = ["apple", "banana", "cherry"];
  const title = (value: string) => `${value[0]?.toUpperCase()}${value.slice(1)}`;
  const option = (value: string, selected: boolean) => `
    <li id="${value}" role="option" aria-selected="${selected}" data-value="${value}"
        data-stimeo--listbox-target="option"
        data-action="click->stimeo--listbox#select">${title(value)}</li>`;

  /**
   * A listbox nested in the one under test: its options `n1` and `n2` carry the
   * attributes the outer listbox watches, but they are not its options.
   */
  const NESTED_WIDGET = `
    <ul role="listbox" aria-label="Nested">
      <li id="n1" role="option" aria-selected="true">One</li>
      <li id="n2" role="option" aria-selected="false">Two</li>
    </ul>`;

  /**
   * The listbox markup; `label` is the value span's authored text, and `nested`
   * puts {@link NESTED_WIDGET} inside it.
   */
  const listbox = (
    selected: string | null,
    { extra = "", label = "Choose…", nested = false } = {},
  ) => `
    <div data-controller="stimeo--listbox" ${extra}>
      <span id="pm-label">Fruit</span>
      <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false"
              aria-controls="pm-list" aria-labelledby="pm-label pm-value"
              data-stimeo--listbox-target="trigger"
              data-action="click->stimeo--listbox#toggle
                           keydown->stimeo--listbox#onTriggerKeydown">
        <span id="pm-value" data-stimeo--listbox-target="value">${label}</span>
      </button>
      <ul id="pm-list" role="listbox" aria-label="Fruit" hidden
          data-stimeo--listbox-target="list">
        ${fruits.map((value) => option(value, value === selected)).join("")}
      </ul>
      ${nested ? NESTED_WIDGET : ""}
      <input type="hidden" name="fruit" data-stimeo--listbox-target="field" />
    </div>`;

  const mount = async (html: string) => {
    document.body.innerHTML = html;
    application = Application.start();
    application.register("stimeo--listbox", ListboxController);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--listbox']") as HTMLElement;
  const byId = (id: string) => document.getElementById(id) as HTMLElement;
  const label = () => (byId("pm-value").textContent ?? "").trim();
  const field = () =>
    document.querySelector<HTMLInputElement>(
      "[data-stimeo--listbox-target='field']",
    ) as HTMLInputElement;
  const list = () => byId("pm-list");
  const selectedIds = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[role='option']"))
      .filter((element) => element.getAttribute("aria-selected") === "true")
      .map((element) => element.id);
  const openAndClick = (id: string) => {
    byId("pm-value")
      .closest("button")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    byId(id).click();
  };

  /**
   * Records what the listbox reports, in order: `change:<value>`,
   * `reconcile:<value>` and `native` for the field's bubbling `change`.
   */
  const record = (target: HTMLElement = root()) => {
    const seen: string[] = [];
    const value = (event: Event) => (event as CustomEvent<{ value: string }>).detail.value;
    target.addEventListener("stimeo--listbox:change", (event) => {
      seen.push(`change:${value(event)}`);
    });
    target.addEventListener("stimeo--listbox:reconcile", (event) => {
      seen.push(`reconcile:${value(event)}`);
    });
    target.addEventListener("change", () => seen.push("native"));
    return seen;
  };

  /** Collects, from here on, the ids of the options whose `aria-selected` is written. */
  const optionWrites = () => {
    const writes: string[] = [];
    const probe = new MutationObserver((records) => {
      for (const entry of records) {
        const element = entry.target as HTMLElement;
        if (element.hasAttribute("data-stimeo--listbox-target")) writes.push(element.id);
      }
    });
    probe.observe(root(), { subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
    return writes;
  };

  /** What {@link witnessNoPass} writes into the field. */
  const UNTOUCHED = "untouched";

  /**
   * Writes over the field behind the listbox's back. Only a pass or the user's
   * selection writes the field, so the value still being there after an await
   * shows that no pass ran in between.
   */
  const witnessNoPass = () => {
    field().value = UNTOUCHED;
  };

  it("writes only the options whose state a pass changes", async () => {
    await mount(listbox("banana"));
    const writes = optionWrites();

    byId("banana").setAttribute("aria-selected", "false");
    byId("apple").setAttribute("aria-selected", "true");
    await tick();

    // The two writes are the page's own; the pass settles on apple without
    // rewriting the option it leaves as it is.
    expect(field().value).toBe("apple");
    expect(writes).toEqual(["banana", "apple"]);
  });

  it("writes the label's ownership record only when it changes", async () => {
    await mount(listbox("banana", { extra: 'data-stimeo--listbox-placeholder-value="Pick"' }));
    const writes: string[] = [];
    const probe = new MutationObserver((records) => {
      for (const entry of records) writes.push(entry.attributeName ?? "");
    });
    probe.observe(byId("pm-value"), {
      attributes: true,
      attributeFilter: ["data-stimeo--listbox-owns-label"],
    });

    witnessNoPass();
    byId("cherry").remove();
    await tick();
    expect(field().value).toBe("banana");
    witnessNoPass();
    root().setAttribute("data-stimeo--listbox-placeholder-value", "Pick one");
    await tick();
    expect(field().value).toBe("banana");

    // Both passes ran, and neither moved the selection, so the record already
    // held what they would have written.
    expect(writes).toEqual([]);

    openAndClick("apple");
    await tick();
    probe.disconnect();

    // The user's selection changes the label's text, and with it the record.
    expect(writes).toEqual(["data-stimeo--listbox-owns-label"]);
  });

  it("runs no second pass for the writes a pass makes", async () => {
    await mount(listbox("banana"));
    root().addEventListener("stimeo--listbox:reconcile", witnessNoPass, { once: true });

    byId("banana").setAttribute("aria-selected", "false");
    byId("apple").setAttribute("aria-selected", "true");
    byId("cherry").setAttribute("aria-selected", "true"); // the pass writes it back
    await tick();

    expect(selectedIds()).toEqual(["apple"]);
    expect(field().value).toBe(UNTOUCHED);
  });

  it("leaves a widget nested in the listbox to itself", async () => {
    await mount(listbox("banana", { nested: true }));
    const seen = record();
    const writes = optionWrites();
    witnessNoPass();

    for (let turn = 0; turn < 10; turn += 1) {
      byId("n1").setAttribute("aria-selected", turn % 2 ? "true" : "false");
      byId("n2").setAttribute("aria-selected", turn % 2 ? "false" : "true");
      await tick();
    }

    // The nested options are not this listbox's: no pass runs, and none of its own
    // options is written.
    expect(field().value).toBe(UNTOUCHED);
    expect(writes).toEqual([]);

    // A move on one of its own options is still reconciled.
    move("banana", "apple");
    await tick();
    expect(seen).toEqual(["reconcile:apple"]);
    expect(field().value).toBe("apple");
  });

  it("reconciles an option move that shares a batch with a nested widget's write", async () => {
    await mount(listbox("banana", { nested: true }));
    const seen = record();

    byId("n1").setAttribute("aria-selected", "false");
    move("banana", "apple");
    byId("n2").setAttribute("aria-selected", "true");
    await tick();

    // The options' records sit between the nested options' in one batch, and they
    // still start the pass.
    expect(field().value).toBe("apple");
    expect(label()).toBe("Apple");
    expect(seen).toEqual(["reconcile:apple"]);
  });

  it("reports an in-place morph that moves the selection as reconcile", async () => {
    await mount(listbox("banana"));
    const details: Array<{ value: string; option: HTMLElement | null }> = [];
    root().addEventListener("stimeo--listbox:reconcile", (event) => {
      details.push((event as CustomEvent<{ value: string; option: HTMLElement | null }>).detail);
    });
    const seen = record();

    byId("banana").setAttribute("aria-selected", "false");
    byId("apple").setAttribute("aria-selected", "true");
    await tick();

    expect(field().value).toBe("apple");
    expect(label()).toBe("Apple");
    expect(seen).toEqual(["reconcile:apple"]);
    // Reconciliation carries the shared value and option fields.
    expect(details).toEqual([{ value: "apple", option: byId("apple") }]);
  });

  it("seeds a replaced field with the selection, without reporting", async () => {
    await mount(listbox("banana"));
    const seen = record();

    const fresh = document.createElement("input");
    fresh.type = "hidden";
    fresh.name = "fruit";
    fresh.setAttribute("data-stimeo--listbox-target", "field");
    field().replaceWith(fresh);
    await tick();

    expect(fresh.value).toBe("banana");
    expect(seen).toEqual([]);
  });

  it("seeds a replaced label with the selection", async () => {
    await mount(listbox("banana"));

    const fresh = document.createElement("span");
    fresh.id = "pm-value";
    fresh.textContent = "Choose…";
    fresh.setAttribute("data-stimeo--listbox-target", "value");
    byId("pm-value").replaceWith(fresh);
    await tick();

    expect(label()).toBe("Banana");
  });

  it("writes the selection into a value added after connect", async () => {
    await mount(listbox("banana"));
    const trigger = byId("pm-value").parentElement as HTMLElement;
    byId("pm-value").remove();
    await tick();

    // Only the value arrives, so its own callback alone brings the pass.
    const late = document.createElement("span");
    late.id = "pm-value";
    late.textContent = "Choose…";
    late.setAttribute("data-stimeo--listbox-target", "value");
    trigger.append(late);
    await tick();

    expect(label()).toBe("Banana");
  });

  it("reflects the selection into a field that stays after an earlier one leaves", async () => {
    await mount(listbox("banana"));
    const seen = record();
    const original = field();
    const successor = original.cloneNode() as HTMLInputElement;
    successor.value = "";
    original.after(successor);
    await tick();
    original.remove();
    await tick();

    expect(field()).toBe(successor);
    expect(successor.value).toBe("banana");
    // The field that stays is brought to the selection silently.
    expect(seen).toEqual([]);
  });

  it("writes the selection into a value that stays after an earlier one leaves", async () => {
    await mount(listbox("banana"));
    const seen = record();
    const original = byId("pm-value");
    const successor = original.cloneNode(true) as HTMLElement;
    successor.textContent = "Choose…";
    original.after(successor);
    await tick();
    original.remove();
    await tick();

    expect(byId("pm-value")).toBe(successor);
    expect(label()).toBe("Banana");
    expect(seen).toEqual([]);
  });

  it("keeps selecting when the sole field and the sole value leave", async () => {
    await mount(listbox("banana"));
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const [goneField, goneValue] = [field(), byId("pm-value")];
      goneField.remove();
      goneValue.remove();
      await tick();
      expect(() => instance.fieldTargetDisconnected(goneField)).not.toThrow();
      expect(() => instance.valueTargetDisconnected(goneValue)).not.toThrow();
      await tick();
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }

    instance.select(byId("cherry"));
    expect(selectedIds()).toEqual(["cherry"]);
  });

  it("reports the removal of the selected option and restores the authored label", async () => {
    await mount(listbox("banana"));
    const details: Array<{ value: string; option: HTMLElement | null }> = [];
    root().addEventListener("stimeo--listbox:reconcile", (event) => {
      details.push((event as CustomEvent<{ value: string; option: HTMLElement | null }>).detail);
    });
    const seen = record();
    expect(label()).toBe("Banana");

    byId("banana").remove();
    await tick();

    expect(field().value).toBe("");
    // Never the text of the option that left: the label the author wrote returns.
    expect(label()).toBe("Choose…");
    expect(seen).toEqual(["reconcile:"]);
    expect(details).toEqual([{ value: "", option: null }]);
    // Handed back, the label carries none of the controller's bookkeeping.
    expect(byId("pm-value").hasAttribute("data-stimeo--listbox-owns-label")).toBe(false);
  });

  it("shows the placeholder Value once nothing is selected", async () => {
    await mount(
      listbox("banana", { extra: 'data-stimeo--listbox-placeholder-value="Pick a fruit"' }),
    );

    byId("banana").remove();
    await tick();

    expect(label()).toBe("Pick a fruit");
  });

  it("empties a label that only ever showed the selection when that option leaves", async () => {
    // The server rendered the selection's own text, so there is no empty-state
    // text to go back to; keeping "Banana" would name an option that is gone.
    await mount(listbox("banana", { label: "Banana" }));

    byId("banana").remove();
    await tick();

    expect(label()).toBe("");
    expect(field().value).toBe("");
  });

  it("follows a runtime placeholder while nothing is selected", async () => {
    await mount(listbox(null, { extra: 'data-stimeo--listbox-placeholder-value="Pick"' }));
    expect(label()).toBe("Pick");

    root().setAttribute("data-stimeo--listbox-placeholder-value", "Pick one");
    await tick();
    expect(label()).toBe("Pick one");

    root().removeAttribute("data-stimeo--listbox-placeholder-value");
    await tick();
    expect(label()).toBe("Choose…");
  });

  it("returns to the authored label after a cache restore", async () => {
    // A cached snapshot keeps the label as the controller left it; what it held
    // before has to survive in the DOM for the new instance to return to it.
    await mount(listbox("banana"));
    const snapshot = root().outerHTML;
    disconnectAndStopApplication(application);
    await mount(snapshot);
    expect(label()).toBe("Banana");

    byId("banana").remove();
    await tick();

    expect(label()).toBe("Choose…");
  });

  it("leaves a value the page rewrote alone while nothing is selected, placeholder or not", async () => {
    await mount(listbox(null, { extra: 'data-stimeo--listbox-placeholder-value="Pick"' }));
    expect(label()).toBe("Pick");

    byId("pm-value").textContent = "Custom";
    const pageLeft = byId("pm-value").outerHTML;
    byId("cherry").remove(); // a pass that moves nothing
    await tick();

    expect(byId("pm-value").outerHTML).toBe(pageLeft);
  });

  it("leaves a value the page added an element to alone while nothing is selected", async () => {
    await mount(listbox(null, { extra: 'data-stimeo--listbox-placeholder-value="Pick"' }));

    byId("pm-value").insertAdjacentHTML("afterbegin", '<svg aria-hidden="true"></svg>');
    const pageLeft = byId("pm-value").outerHTML;
    byId("cherry").remove(); // a pass that moves nothing
    await tick();

    expect(byId("pm-value").outerHTML).toBe(pageLeft);
  });

  it("leaves a value the page added an element to when the selection leaves", async () => {
    await mount(listbox("banana"));
    byId("pm-value").insertAdjacentHTML("afterbegin", '<svg aria-hidden="true"></svg>');
    const pageLeft = byId("pm-value").outerHTML;

    byId("banana").remove();
    await tick();

    // The value became the page's when an element was added to it, so it keeps
    // what the page left there instead of going back to the author's text.
    expect(byId("pm-value").outerHTML).toBe(pageLeft);
    expect(field().value).toBe("");
  });

  it("goes back to the text the page left in the label", async () => {
    await mount(listbox(null));
    byId("pm-value").textContent = "Select a fruit";

    openAndClick("apple");
    expect(label()).toBe("Apple");

    byId("apple").remove();
    await tick();

    expect(label()).toBe("Select a fruit");
  });

  it("hands the selection to a selected option that arrives ahead of it", async () => {
    await mount(listbox("banana"));
    const seen = record();

    list().insertAdjacentHTML("afterbegin", option("apricot", true));
    await tick();

    expect(selectedIds()).toEqual(["apricot"]);
    expect(field().value).toBe("apricot");
    expect(label()).toBe("Apricot");
    expect(seen).toEqual(["reconcile:apricot"]);
  });

  it("follows a morph of the selected option's value", async () => {
    await mount(listbox("banana"));
    const seen = record();

    byId("banana").setAttribute("data-value", "plantain");
    await tick();

    expect(field().value).toBe("plantain");
    expect(seen).toEqual(["reconcile:plantain"]);
  });

  it("keeps one selected option after an in-place morph adds a second", async () => {
    await mount(listbox("banana"));
    const seen = record();

    byId("cherry").setAttribute("aria-selected", "true");
    await tick();

    expect(selectedIds()).toEqual(["banana"]);
    expect(field().value).toBe("banana");
    expect(seen).toEqual([]);
  });

  it("reports nothing when the page leaves the selection where it was", async () => {
    await mount(listbox("banana"));
    const seen = record();

    byId("cherry").remove();
    list().insertAdjacentHTML("beforeend", option("date", false));
    root().setAttribute("data-stimeo--listbox-placeholder-value", "Pick");
    await tick();

    expect(field().value).toBe("banana");
    expect(label()).toBe("Banana");
    expect(seen).toEqual([]);
  });

  it("reports nothing on connect, whatever the authored selection", async () => {
    document.body.innerHTML = listbox("banana").replace(
      'id="cherry" role="option" aria-selected="false"',
      'id="cherry" role="option" aria-selected="true"',
    );
    const seen = record();
    application = Application.start();
    application.register("stimeo--listbox", ListboxController);
    await tick();

    expect(selectedIds()).toEqual(["banana"]);
    expect(seen).toEqual([]);
  });

  it("reports a user selection as change alone", async () => {
    await mount(listbox("banana"));
    const seen = record();

    openAndClick("cherry");
    await tick();

    expect(seen).toEqual(["native", "change:cherry"]);
  });

  it("reports one batch of page changes once, with the settled selection", async () => {
    await mount(listbox("banana"));
    const seen = record();

    byId("banana").setAttribute("aria-selected", "false");
    byId("cherry").remove();
    byId("apple").setAttribute("aria-selected", "true");
    await tick();

    expect(field().value).toBe("apple");
    expect(seen).toEqual(["reconcile:apple"]);
  });

  it("reports what a change subscriber moves right away as reconcile", async () => {
    await mount(listbox("banana"));
    const seen = record();
    root().addEventListener(
      "stimeo--listbox:change",
      () => {
        byId("cherry").setAttribute("aria-selected", "false");
        byId("apple").setAttribute("aria-selected", "true");
      },
      { once: true },
    );

    openAndClick("cherry");
    await tick();

    expect(field().value).toBe("apple");
    expect(label()).toBe("Apple");
    expect(seen).toEqual(["native", "change:cherry", "reconcile:apple"]);
  });

  /** Moves the selection from `from` to `to` the way a morph does, in place. */
  const move = (from: string, to: string) => {
    byId(from).setAttribute("aria-selected", "false");
    byId(to).setAttribute("aria-selected", "true");
  };

  /** Rewrites an unselected option's state unchanged: a pass that moves nothing. */
  const unrelatedPass = (id: string) => {
    byId(id).setAttribute("aria-selected", "false");
  };

  it("measures page moves against the selection the user made", async () => {
    await mount(listbox("banana"));
    const seen = record();

    openAndClick("cherry");
    await tick();
    unrelatedPass("apple");
    await tick();
    move("cherry", "banana"); // the page puts back the option the user left
    await tick();

    expect(field().value).toBe("banana");
    expect(seen).toEqual(["native", "change:cherry", "reconcile:banana"]);
  });

  it("measures page moves against the last reconcile", async () => {
    await mount(listbox("banana"));
    const seen = record();

    move("banana", "apple");
    await tick();
    unrelatedPass("cherry");
    await tick();
    move("apple", "banana");
    await tick();

    expect(field().value).toBe("banana");
    expect(seen).toEqual(["reconcile:apple", "reconcile:banana"]);
  });

  it("reports and mirrors what a reconcile subscriber moves right away", async () => {
    await mount(listbox("banana"));
    const seen = record();
    root().addEventListener("stimeo--listbox:reconcile", () => move("apple", "cherry"), {
      once: true,
    });

    move("banana", "apple");
    await tick();

    // The subscriber's move comes after the report, so the next pass settles it.
    expect(field().value).toBe("cherry");
    expect(label()).toBe("Cherry");
    expect(seen).toEqual(["reconcile:apple", "reconcile:cherry"]);
  });

  it("measures later passes against a selection a reconcile subscriber makes", async () => {
    await mount(listbox("banana"));
    const seen = record();
    root().addEventListener("stimeo--listbox:reconcile", () => openAndClick("cherry"), {
      once: true,
    });

    move("banana", "apple");
    await tick();
    unrelatedPass("banana");
    await tick();

    // The report settled `apple` before the subscriber chose `cherry`, so `cherry` stays settled.
    expect(field().value).toBe("cherry");
    expect(seen).toEqual(["reconcile:apple", "native", "change:cherry"]);
  });

  it("mirrors the field and the label before a reconcile subscriber reads them", async () => {
    await mount(listbox("banana"));
    const read: string[] = [];
    root().addEventListener("stimeo--listbox:reconcile", () => {
      read.push(field().value, label());
    });

    move("banana", "apple");
    await tick();

    expect(read).toEqual(["apple", "Apple"]);
  });

  it("never takes its own writes for the page's", async () => {
    await mount(listbox("banana"));
    const writes = optionWrites();

    openAndClick("cherry");
    witnessNoPass();
    await tick();

    // The selection writes the two options it changes, once each, and its own
    // writes start no pass.
    expect(writes).toEqual(["banana", "cherry"]);
    expect(field().value).toBe(UNTOUCHED);
  });

  it("lets go of the options when disconnected, so a reconnect starts quiet", async () => {
    await mount(listbox("banana"));
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;

    controller.disconnect();
    await flushMicrotasks();
    byId("banana").setAttribute("aria-selected", "false");
    byId("apple").setAttribute("aria-selected", "true");
    controller.connect();
    expect(field().value).toBe("apple");
    witnessNoPass();
    const written = await changedAttributes(root(), async () => {
      for (let turn = 0; turn < 10; turn += 1) await flushMicrotasks();
    });

    // Nothing watched the options while disconnected, so no pass runs for those writes.
    expect(written).toEqual([]);
    expect(field().value).toBe(UNTOUCHED);
  });

  it("stops watching the options once disconnected", async () => {
    await mount(listbox("banana"));
    const seen = record();
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;

    controller.disconnect();
    byId("banana").setAttribute("aria-selected", "false");
    byId("apple").setAttribute("aria-selected", "true");
    await tick();

    expect(field().value).toBe("banana");
    expect(seen).toEqual([]);
  });
});

/** Verifies settled-state comparisons and synchronous nested commits. */
describe("ListboxController settled reports", () => {
  let application: Application;
  const root = () =>
    document.querySelector<HTMLElement>('[data-controller="stimeo--listbox"]') as HTMLElement;
  const items = () =>
    Array.from(root().querySelectorAll<HTMLElement>('[data-stimeo--listbox-target="option"]'));
  const act = (index: number) => {
    items()[index]?.click();
  };
  const write = (index: number) => {
    items().forEach((item, position) => {
      item.setAttribute("aria-selected", String(position === index));
    });
  };
  const submitted = () =>
    Array.from(root().querySelectorAll<HTMLInputElement>("input"))
      .map((field) => field.value)
      .join(",");
  const record = () => {
    const seen: string[] = [];
    for (const name of ["change", "reconcile"])
      root().addEventListener(`stimeo--listbox:${name}`, (event) => {
        const detail = (event as CustomEvent<{ value: string }>).detail;
        seen.push(`${name}:${detail.value}`);
      });
    return seen;
  };
  beforeEach(async () => {
    document.body.innerHTML = `<div data-controller="stimeo--listbox"><button data-stimeo--listbox-target="trigger">Choose</button><span data-stimeo--listbox-target="value"></span><ul data-stimeo--listbox-target="list" role="listbox"><li role="option" aria-selected="true" tabindex="0" data-value="a" data-stimeo--listbox-target="option" data-action="click->stimeo--listbox#select">a</li><li role="option" aria-selected="false" tabindex="-1" data-value="b" data-stimeo--listbox-target="option" data-action="click->stimeo--listbox#select">b</li><li role="option" aria-selected="false" tabindex="-1" data-value="c" data-stimeo--listbox-target="option" data-action="click->stimeo--listbox#select">c</li></ul><input type="hidden" data-stimeo--listbox-target="field"></div>`;
    application = Application.start();
    application.register("stimeo--listbox", ListboxController);
    await tick();
  });
  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });
  it("clears virtual focus when a repair finds the list closed by the page", async () => {
    items().forEach((item, index) => {
      item.id = `closed-option-${index}`;
    });
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;
    instance.open();
    const trigger = root().querySelector("button") as HTMLButtonElement;
    expect(trigger.hasAttribute("aria-activedescendant")).toBe(true);
    const list = root().querySelector('[data-stimeo--listbox-target="list"]') as HTMLElement;
    list.hidden = true;
    instance.fieldTargetConnected();
    await tick();
    expect(trigger.hasAttribute("aria-activedescendant")).toBe(false);
    expect(items().some((item) => item.hasAttribute("data-active"))).toBe(false);
  });
  it("does not reuse a closed session's fallback order after an authored reopen", () => {
    items().forEach((item, index) => {
      item.id = `reopened-option-${index}`;
    });
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;
    instance.open();
    instance.close();
    const first = items()[0] as HTMLElement;
    first.remove();
    const list = root().querySelector('[data-stimeo--listbox-target="list"]') as HTMLElement;
    list.hidden = false;
    const trigger = root().querySelector("button") as HTMLButtonElement;
    trigger.setAttribute("aria-activedescendant", first.id);
    instance.onTriggerKeydown(keyEvent("Shift"));
    expect(trigger.hasAttribute("aria-activedescendant")).toBe(false);
    expect(items().some((item) => item.hasAttribute("data-active"))).toBe(false);
  });
  it("reads an authored active descendant before moving the virtual cursor", () => {
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;
    items().forEach((item, index) => {
      item.id = `settled-option-${index}`;
    });
    instance.open();
    const trigger = root().querySelector("button") as HTMLButtonElement;
    trigger.setAttribute("aria-activedescendant", (items()[2] as HTMLElement).id);
    instance.onTriggerKeydown(keyEvent("ArrowUp"));
    expect(trigger.getAttribute("aria-activedescendant")).toBe((items()[1] as HTMLElement).id);
  });
  it("clears an unknown active descendant without choosing an unrelated fallback", () => {
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;
    items().forEach((item, index) => {
      item.id = `settled-option-${index}`;
    });
    instance.open();
    const trigger = root().querySelector("button") as HTMLButtonElement;
    trigger.setAttribute("aria-activedescendant", "unknown-option");
    instance.onTriggerKeydown(keyEvent("Shift"));
    expect(trigger.hasAttribute("aria-activedescendant")).toBe(false);
    expect(items().some((item) => item.hasAttribute("data-active"))).toBe(false);
  });
  it("keeps an id-less active option when a late option arrives already marked active", async () => {
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;
    const marked = () =>
      items()
        .filter((item) => item.hasAttribute("data-active"))
        .map((item) => item.dataset.value);
    instance.open();
    instance.onTriggerKeydown(keyEvent("ArrowDown"));
    expect(marked()).toEqual(["b"]);
    const late = document.createElement("li");
    late.setAttribute("role", "option");
    late.setAttribute("aria-selected", "false");
    late.setAttribute("data-active", "");
    late.dataset.value = "z";
    late.setAttribute("data-stimeo--listbox-target", "option");
    late.textContent = "z";
    root().querySelector('[data-stimeo--listbox-target="list"]')?.prepend(late);
    instance.optionTargetConnected(late);
    await tick();
    expect(marked()).toEqual(["b"]);
    instance.onTriggerKeydown(keyEvent("Enter"));
    expect(submitted()).toBe("b");
  });
  it("ignores a non-opening key while its trigger is absent", () => {
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;
    root().querySelector("button")?.removeAttribute("data-stimeo--listbox-target");
    expect(() => instance.onTriggerKeydown(keyEvent("Shift"))).not.toThrow();
  });
  it("tolerates open and close calls after the list target is removed", () => {
    const list = root().querySelector('[data-stimeo--listbox-target="list"]') as HTMLElement;
    list.removeAttribute("data-stimeo--listbox-target");
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--listbox",
    ) as ListboxController;
    expect(() => instance.open()).not.toThrow();
    expect(() => instance.close()).not.toThrow();
  });
  it("includes an undelivered page write in the user's settled change", async () => {
    const seen = record();
    write(1);
    act(1);
    await tick();
    expect(seen).toEqual(["change:b"]);
    expect(submitted()).toBe("b");
  });
  it("publishes nothing when the action returns to the last settled selection", async () => {
    const seen = record();
    let native = 0;
    root().addEventListener("change", () => {
      native += 1;
    });
    write(1);
    act(0);
    await tick();
    expect(seen).toEqual([]);
    expect(native).toBe(0);
    expect(submitted()).toBe("a");
  });
  it("drops the outer report after a native subscriber commits a newer selection", async () => {
    const seen = record();
    let spent = false;
    root().addEventListener("change", () => {
      if (spent) return;
      spent = true;
      act(2);
    });
    act(1);
    await tick();
    expect(seen).toEqual(["change:c"]);
    expect(submitted()).toBe("c");
  });
  it("keeps the outer report when a native subscriber only reads the selection", async () => {
    const seen = record();
    const reads: string[] = [];
    root().addEventListener("change", () => reads.push(submitted()));
    act(1);
    await tick();
    expect(reads).toEqual(["b"]);
    expect(seen).toEqual(["change:b"]);
  });
  it("keeps the outer report when a native subscriber confirms the same selection", async () => {
    const seen = record();
    let spent = false;
    root().addEventListener("change", () => {
      if (spent) return;
      spent = true;
      act(1);
    });
    act(1);
    await tick();
    expect(seen).toEqual(["change:b"]);
    expect(submitted()).toBe("b");
  });
});

/** Option departure gives back selection attributes while preserving derived content rules. */
describe("ListboxController option ownership", () => {
  let application: Application | undefined;
  const element = (id: string): HTMLElement => {
    const found = document.getElementById(id);
    if (!found) throw new Error(`Missing listbox ownership fixture ${id}`);
    return found;
  };
  const option = (value: string): HTMLElement => {
    const found = document.querySelector<HTMLElement>(`[data-value="${value}"]`);
    if (!found) throw new Error(`Missing listbox option ${value}`);
    return found;
  };
  const instance = (): ListboxController =>
    application?.getControllerForElementAndIdentifier(
      element("ownership-host"),
      "stimeo--listbox",
    ) as ListboxController;
  const mount = async (
    authored: boolean,
    ids = true,
    initial: string | null = null,
  ): Promise<void> => {
    document.body.innerHTML = `<form id="ownership-form"><div id="ownership-host"
      data-controller="stimeo--listbox">
      <button id="ownership-trigger" type="button" role="combobox" aria-label="Fruit"
        aria-haspopup="listbox" aria-expanded="false" aria-controls="ownership-list"
        data-stimeo--listbox-target="trigger"
        data-action="keydown->stimeo--listbox#onTriggerKeydown">
        <span id="ownership-label" data-stimeo--listbox-target="value">Choose…</span>
      </button>
      <div id="ownership-list" role="listbox" hidden data-stimeo--listbox-target="list">
        ${[
          ["a", "Apple"],
          ["b", "Banana"],
          ["c", "Cherry"],
        ]
          .map(
            ([value, label]) =>
              `<div ${ids ? `id="ownership-${value}"` : ""} role="option" data-value="${value}"
            ${initial === value ? 'aria-selected="true"' : authored ? 'aria-selected="false"' : ""}
            data-stimeo--listbox-target="option"
            data-action="click->stimeo--listbox#select">${label}</div>`,
          )
          .join("")}
      </div>
      <input type="hidden" name="fruit" data-stimeo--listbox-target="field">
    </div></form>`;
    application = Application.start();
    application.register("stimeo--listbox", ListboxController);
    await tick();
    option("a").click();
    await tick();
  };
  const submitted = () => new FormData(element("ownership-form") as HTMLFormElement).get("fruit");
  const depart = (target: HTMLElement, kind: "token" | "identifier"): void => {
    if (kind === "token") target.removeAttribute("data-stimeo--listbox-target");
    else element("ownership-host").removeAttribute("data-controller");
  };
  const hasLease = (target: HTMLElement): boolean =>
    target.hasAttribute("data-stimeo--listbox-aria-selected-lease");
  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    document.body.innerHTML = "";
  });

  describe.each([false, true])("with authored selection=%s", (authored) => {
    it.each(["token", "identifier"] as const)(
      "returns live selection on %s departure",
      async (kind) => {
        await mount(authored);
        instance().open();
        const target = option("a");
        expect(target.getAttribute("aria-selected")).toBe("true");
        expect(target.hasAttribute("data-active")).toBe(true);
        const native = vi.fn();
        const user = vi.fn();
        const reconciled = vi.fn();
        element("ownership-host").addEventListener("change", native);
        element("ownership-host").addEventListener("stimeo--listbox:change", user);
        element("ownership-host").addEventListener("stimeo--listbox:reconcile", reconciled);
        depart(target, kind);
        await tick();
        expect(target.getAttribute("aria-selected")).toBe(authored ? "false" : null);
        expect(target.hasAttribute("data-active")).toBe(false);
        expect(hasLease(target)).toBe(false);
        expect(submitted()).toBe(kind === "token" ? "" : "a");
        expect(element("ownership-label").textContent).toBe(kind === "token" ? "Choose…" : "Apple");
        expect(native).not.toHaveBeenCalled();
        expect(user).not.toHaveBeenCalled();
        expect(reconciled).toHaveBeenCalledTimes(kind === "token" ? 1 : 0);
      },
    );

    it.each(["token", "identifier"] as const)(
      "returns cached selection on %s departure",
      async (kind) => {
        await mount(authored);
        if (!application) throw new Error("Missing listbox application");
        application = await restoreFromCache(application, (restored) => {
          restored.register("stimeo--listbox", ListboxController);
        });
        instance().open();
        const target = option("a");
        depart(target, kind);
        await tick();
        expect(target.getAttribute("aria-selected")).toBe(authored ? "false" : null);
        expect(target.hasAttribute("data-active")).toBe(false);
        expect(hasLease(target)).toBe(false);
        expect(submitted()).toBe(kind === "token" ? "" : "a");
      },
    );
  });

  it("returns the markup's initial true after another option was chosen", async () => {
    await mount(false, true, "a");
    const target = option("a");
    option("b").click();
    await tick();
    depart(target, "token");
    await tick();
    expect(target.getAttribute("aria-selected")).toBe("true");
    expect(submitted()).toBe("b");
  });

  it("returns a controller root that also stops being an option", async () => {
    await mount(false);
    const host = element("ownership-host");
    host.setAttribute("data-stimeo--listbox-target", "option");
    host.setAttribute("data-value", "root");
    await tick();
    instance().select(host);
    expect(host.getAttribute("aria-selected")).toBe("true");
    host.removeAttribute("data-controller");
    await tick();
    expect(host.getAttribute("aria-selected")).toBeNull();
    expect(hasLease(host)).toBe(false);
    expect(submitted()).toBe("root");
  });

  it("returns an authored true selection after another option was chosen", async () => {
    await mount(false);
    const target = option("a");
    target.setAttribute("aria-selected", "true");
    await tick();
    option("b").click();
    await tick();
    expect(target.getAttribute("aria-selected")).toBe("false");
    depart(target, "token");
    await tick();
    expect(target.getAttribute("aria-selected")).toBe("true");
    expect(submitted()).toBe("b");
    expect(element("ownership-label").textContent).toBe("Banana");
  });

  it("remembers an observed page false before the option is chosen again", async () => {
    await mount(false);
    const target = option("a");
    target.setAttribute("aria-selected", "false");
    await tick();
    expect(submitted()).toBe("");
    target.click();
    await tick();
    depart(target, "token");
    await tick();
    expect(target.getAttribute("aria-selected")).toBe("false");
    expect(hasLease(target)).toBe(false);
  });

  it.each(["token", "identifier"] as const)(
    "drains a repeated page selection before %s departure",
    async (kind) => {
      await mount(false);
      const target = option("a");
      target.setAttribute("aria-selected", "true");
      depart(target, kind);
      await tick();
      expect(target.getAttribute("aria-selected")).toBe("true");
      expect(hasLease(target)).toBe(false);
      expect(submitted()).toBe(kind === "token" ? "" : "a");
    },
  );

  it("takes a queued page selection before a synchronous user choice overwrites it", async () => {
    await mount(false);
    const target = option("a");
    target.setAttribute("aria-selected", "true");
    option("b").click();
    await tick();
    depart(target, "token");
    await tick();
    expect(target.getAttribute("aria-selected")).toBe("true");
    expect(submitted()).toBe("b");
  });

  it("adopts page selection changes made while the whole controller was detached", async () => {
    await mount(false);
    const host = element("ownership-host");
    host.remove();
    await tick();
    const first = host.querySelector<HTMLElement>('[data-value="a"]');
    const second = host.querySelector<HTMLElement>('[data-value="b"]');
    if (!first || !second) throw new Error("Missing detached options");
    first.setAttribute("aria-selected", "false");
    second.setAttribute("aria-selected", "true");
    element("ownership-form").append(host);
    await tick();
    expect(submitted()).toBe("b");
    expect(element("ownership-label").textContent).toBe("Banana");
    first.click();
    await tick();
    depart(second, "token");
    await tick();
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(submitted()).toBe("a");
  });

  it.each([false, true])(
    "keeps selection, active output and form content through a same-scope move, ids=%s",
    async (ids) => {
      await mount(false, ids);
      instance().open();
      pressKey(element("ownership-trigger"), "ArrowDown");
      const target = option("b");
      expect(target.hasAttribute("data-active")).toBe(true);
      const writes: MutationRecord[] = [];
      const observer = new MutationObserver((records) => writes.push(...records));
      observer.observe(element("ownership-host"), {
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-selected", "data-active"],
      });
      const native = vi.fn();
      const changed = vi.fn();
      const reconciled = vi.fn();
      element("ownership-host").addEventListener("change", native);
      element("ownership-host").addEventListener("stimeo--listbox:change", changed);
      element("ownership-host").addEventListener("stimeo--listbox:reconcile", reconciled);
      const wrapper = document.createElement("div");
      target.before(wrapper);
      wrapper.append(target);
      await tick();
      observer.disconnect();
      expect(target.hasAttribute("data-active")).toBe(true);
      expect(option("a").getAttribute("aria-selected")).toBe("true");
      expect(target.getAttribute("aria-selected")).toBe("false");
      expect(submitted()).toBe("a");
      expect(element("ownership-label").textContent).toBe("Apple");
      expect(writes).toEqual([]);
      expect(native).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      expect(reconciled).not.toHaveBeenCalled();
    },
  );

  it("keeps selection and active output during a whole-root detach, then reconnects closed", async () => {
    await mount(false);
    instance().open();
    const host = element("ownership-host");
    const target = option("a");
    host.remove();
    await tick();
    expect(target.getAttribute("aria-selected")).toBe("true");
    expect(target.hasAttribute("data-active")).toBe(true);
    const form = element("ownership-form");
    form.append(host);
    await tick();
    expect(target.getAttribute("aria-selected")).toBe("true");
    expect(target.hasAttribute("data-active")).toBe(false);
    expect(submitted()).toBe("a");
    expect(element("ownership-trigger").getAttribute("aria-expanded")).toBe("false");
  });

  it("returns a token that was removed during a whole-root detach", async () => {
    await mount(true);
    const host = element("ownership-host");
    const target = option("a");
    host.remove();
    await tick();
    target.removeAttribute("data-stimeo--listbox-target");
    element("ownership-form").append(host);
    await tick();
    expect(target.getAttribute("aria-selected")).toBe("false");
    expect(hasLease(target)).toBe(false);
    expect(submitted()).toBe("");
  });

  it("returns a removed option and lets selection and form reconcile once", async () => {
    await mount(true);
    instance().open();
    const target = option("a");
    const reconciled = vi.fn();
    element("ownership-host").addEventListener("stimeo--listbox:reconcile", reconciled);
    target.remove();
    await tick();
    expect(target.getAttribute("aria-selected")).toBe("false");
    expect(target.hasAttribute("data-active")).toBe(false);
    expect(hasLease(target)).toBe(false);
    expect(submitted()).toBe("");
    expect(reconciled).toHaveBeenCalledOnce();
    target.setAttribute("data-active", "");
    const atEntry: boolean[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if ([...record.addedNodes].includes(target))
          atEntry.push(target.hasAttribute("data-active"));
      }
    });
    observer.observe(element("ownership-list"), { childList: true });
    element("ownership-list").append(target);
    await tick();
    observer.disconnect();
    expect(atEntry).toEqual([false]);
    expect(target.getAttribute("aria-selected")).toBe("false");
    expect(submitted()).toBe("");
  });
});
