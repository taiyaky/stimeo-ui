import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComboboxController } from "../src/controllers/combobox_controller";
import { StateRegions } from "../src/utils/state_regions";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { captureFieldCommits } from "./helpers/field_commits";
import { composeDraft } from "./helpers/ime";
import { keyEvent, press as pressKey } from "./helpers/keyboard";
import { leaseHost } from "./helpers/lease_host";
import { captureSpeech } from "./helpers/speech";
import { captureStateEvents } from "./helpers/state_events";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import { withoutAttribute } from "./helpers/target_gap";
import { tick } from "./helpers/timing";
import { morphElement } from "./helpers/turbo_morph";

/**
 * Behavioral tests for {@link ComboboxController}: list-autocomplete filtering,
 * `aria-expanded`/`aria-activedescendant`, and arrow/Enter/Escape interaction.
 */
describe("ComboboxController", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--combobox">
        <input type="text" role="combobox" aria-expanded="false"
               aria-autocomplete="list" aria-controls="listbox" aria-label="Fruit"
               data-stimeo--combobox-target="input"
               data-action="input->stimeo--combobox#filter keydown->stimeo--combobox#onKeydown focus->stimeo--combobox#open click->stimeo--combobox#open" />
        <ul id="listbox" role="listbox" data-stimeo--combobox-target="list" hidden>
          <li role="option" id="opt-apple" data-value="apple"
              data-stimeo--combobox-target="option"
              data-action="click->stimeo--combobox#select">Apple</li>
          <li role="option" id="opt-apricot" data-value="apricot"
              data-stimeo--combobox-target="option"
              data-action="click->stimeo--combobox#select">Apricot</li>
          <li role="option" id="opt-banana" data-value="banana"
              data-stimeo--combobox-target="option"
              data-action="click->stimeo--combobox#select">Banana</li>
        </ul>
      </div>`;
    application = Application.start();
    application.register("stimeo--combobox", ComboboxController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const input = () =>
    document.querySelector<HTMLInputElement>(
      "[data-stimeo--combobox-target='input']",
    ) as HTMLInputElement;
  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--combobox']") as HTMLElement;
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--combobox",
    ) as ComboboxController;
  const list = () => document.getElementById("listbox") as HTMLElement;
  const option = (id: string) => document.getElementById(id) as HTMLElement;
  const type = (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const press = (key: string) => !pressKey(input(), key, { bubbles: true }).defaultPrevented;
  const clickInput = () => input().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  /** Runs `act`, lets Stimulus deliver the callbacks, and returns the writes to `attributes`. */
  const attributeWrites = async (element: Element, attributes: string[], act: () => void) => {
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(element, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: attributes,
    });
    act();
    await tick();
    records.push(...observer.takeRecords());
    observer.disconnect();
    return records;
  };

  it("element API reentry reports the newest native-field commit with its own reason", () => {
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--combobox']");
    if (!element) throw new Error("Missing root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--combobox",
    ) as ComboboxController;
    const first = instance.optionTargets[0];
    const second = instance.optionTargets[1];
    if (!first || !second) throw new Error("Missing options");
    let replaced = false;
    input().addEventListener("change", () => {
      if (replaced) return;
      replaced = true;
      instance.select(second);
    });
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--combobox:selected", (event) =>
      reports.push(event as CustomEvent),
    );
    instance.select(first);
    expect(input().value).toBe(second.dataset.value);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail).toMatchObject({ value: second.dataset.value, reason: "api" });
  });

  it("rejects nested-origin action events while accepting owned descendants", async () => {
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--combobox']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--combobox",
    ) as ComboboxController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--combobox-target='option']",
    )[1];
    if (!target) throw new Error("Missing target");

    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--combobox");
    const inner = target.cloneNode(true) as HTMLElement;
    inner.removeAttribute("data-action");
    nested.append(inner);
    target.append(nested);
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--combobox:selected", (event) =>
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
    const text = document.createTextNode("Owned label");
    target.append(text);
    text.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(2);
  });

  it.each([false, true])(
    "element API focus respects an inside caller and a subscriber's handoff (handoff=%s)",
    async (handoff) => {
      const element = document.querySelector<HTMLElement>("[data-controller='stimeo--combobox']");
      if (!element) throw new Error("Missing controller root");
      const instance = application.getControllerForElementAndIdentifier(
        element,
        "stimeo--combobox",
      ) as ComboboxController;
      instance.open();
      const inside = document.createElement("button");
      element.append(inside);
      inside.focus();
      const outside = document.createElement("button");
      document.body.append(outside);
      if (handoff)
        element.addEventListener("stimeo--combobox:selected", () => outside.focus(), {
          once: true,
        });
      const target = instance.optionTargets[1];
      if (!target) throw new Error("Missing option");
      instance.select(target);
      expect(document.activeElement).toBe(handoff ? outside : input());
    },
  );

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
  ])("preserves action event modality %s", async (type, reason) => {
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--combobox']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--combobox",
    ) as ComboboxController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--combobox-target='option']",
    )[1];
    if (!target) throw new Error("Missing action target");

    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--combobox:selected", (event) =>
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
      const element = document.querySelector<HTMLElement>("[data-controller='stimeo--combobox']");
      if (!element) throw new Error("Missing controller root");
      const instance = application.getControllerForElementAndIdentifier(
        element,
        "stimeo--combobox",
      ) as ComboboxController;
      const target = element.querySelectorAll<HTMLElement>(
        "[data-stimeo--combobox-target='option']",
      )[1];
      if (!target) throw new Error("Missing action target");
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      const reports: CustomEvent[] = [];
      element.addEventListener("stimeo--combobox:selected", (event) =>
        reports.push(event as CustomEvent),
      );

      const child = document.createElement("span");
      target.append(child);
      const foreign = target.cloneNode(true) as HTMLElement;
      foreign.removeAttribute("data-action");
      const nested = document.createElement("div");
      nested.setAttribute("data-controller", "stimeo--combobox");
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
      expect(input().value).toBe("apricot");
      expect(reports).toHaveLength(1);
      expect(reports[0]?.detail.reason).toBe("api");
      expect(document.activeElement).toBe(outside);
    },
  );

  it("re-filters an open popup when its input target is replaced", async () => {
    controller().open();
    const replacement = input().cloneNode(true) as HTMLInputElement;
    replacement.value = "Ban";
    input().replaceWith(replacement);
    controller().inputTargetConnected(replacement);
    await tick();
    expect(option("opt-apple").hidden).toBe(true);
    expect(option("opt-banana").hidden).toBe(false);
  });

  it("re-filters an open popup against an input that arrives after the only one left", async () => {
    controller().open();
    const original = input();
    original.remove();
    await tick();
    const arrival = original.cloneNode(true) as HTMLInputElement;
    arrival.value = "Ban";
    root().prepend(arrival);
    controller().inputTargetConnected(arrival);
    await tick();

    expect(option("opt-apple").hidden).toBe(true);
    expect(option("opt-banana").hidden).toBe(false);
  });

  it("reconciles an option that arrives after the only ones left", async () => {
    type("Ban");
    for (const id of ["opt-apple", "opt-apricot", "opt-banana"]) option(id).remove();
    await tick();
    const arrival = document.createElement("li");
    arrival.id = "opt-avocado";
    arrival.setAttribute("role", "option");
    arrival.setAttribute("aria-selected", "true");
    arrival.setAttribute("data-stimeo--combobox-target", "option");
    arrival.textContent = "Avocado";
    list().append(arrival);
    await tick();

    expect(arrival.hidden).toBe(true);
    expect(arrival.getAttribute("aria-selected")).toBe("false");
  });

  it("filters a newly added option against the open input", async () => {
    type("Ban");
    const added = option("opt-apple").cloneNode(true) as HTMLElement;
    added.id = "opt-new";
    added.hidden = false;
    list().append(added);
    controller().optionTargetConnected(added);
    await tick();
    expect(added.hidden).toBe(true);
  });

  it("uses an authored active descendant as the starting option for navigation", () => {
    input().focus();
    input().setAttribute("aria-activedescendant", "opt-apricot");
    press("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-banana");
  });

  it("keeps navigation safe after the input leaves an open popup", () => {
    controller().open();
    input().remove();
    expect(() => controller().onKeydown(keyEvent("ArrowDown", {}))).not.toThrow();
    expect(option("opt-apple").getAttribute("aria-selected")).toBe("true");
  });

  it("omits a selection superseded by a native change listener", () => {
    const values: string[] = [];
    root().addEventListener("stimeo--combobox:selected", (event) =>
      values.push((event as CustomEvent).detail.value),
    );
    let replaced = false;
    input().addEventListener(
      "change",
      () => {
        if (replaced) return;
        replaced = true;
        option("opt-banana").click();
      },
      { once: true },
    );
    option("opt-apple").click();
    expect(values).toEqual(["banana"]);
    expect(input().value).toBe("banana");
  });

  it.each(["", "apple"])("omits a selection superseded while returning focus (%s)", (initial) => {
    input().value = initial;
    const values: string[] = [];
    const native: string[] = [];
    input().addEventListener("change", () => native.push(input().value));
    root().addEventListener("stimeo--combobox:selected", (event) =>
      values.push((event as CustomEvent).detail.value),
    );
    input().addEventListener("focus", () => option("opt-banana").click(), { once: true });
    option("opt-apple").click();
    expect(values).toEqual(["banana"]);
    expect(native).toEqual(["banana"]);
    expect(input().value).toBe("banana");
  });

  it("keeps selection reports for readers and unchanged reentrant selections", () => {
    const values: string[] = [];
    root().addEventListener("stimeo--combobox:selected", (event) =>
      values.push((event as CustomEvent).detail.value),
    );
    input().addEventListener(
      "change",
      () => {
        expect(input().value).toBe("apple");
        option("opt-apple").click();
      },
      { once: true },
    );
    option("opt-apple").click();
    expect(values).toEqual(["apple", "apple"]);
  });

  it("starts closed", () => {
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens and filters options as the user types", () => {
    type("ap");
    expect(list().hidden).toBe(false);
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(option("opt-apple").hidden).toBe(false);
    expect(option("opt-apricot").hidden).toBe(false);
    expect(option("opt-banana").hidden).toBe(true);
  });

  it("follows the active option by scrolling the LIST only", () => {
    // happy-dom has no layout: the rect/size INPUTS of the scroll math are
    // modeled here (an 80px viewport over the options); real geometry needs a
    // real browser.
    type("a"); // all three options match and the list opens
    Object.defineProperties(list(), {
      scrollHeight: { value: 200, configurable: true },
      clientHeight: { value: 80, configurable: true },
    });
    vi.spyOn(list(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 80));
    vi.spyOn(option("opt-banana"), "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 100, 100, 40),
    );
    press("ArrowDown"); // Apple (zero-rect mock -> visible, no scroll)
    press("ArrowDown"); // Apricot
    expect(list().scrollTop).toBe(0);
    press("ArrowDown"); // Banana: bottom 140 > list bottom 80 -> +60
    expect(list().scrollTop).toBe(60);
    vi.spyOn(option("opt-apple"), "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, -40, 100, 40),
    );
    press("ArrowDown"); // wraps to Apple: top -40 < 0 -> back up by 40
    expect(list().scrollTop).toBe(20);
  });

  it("tracks the active option via aria-activedescendant on ArrowDown", () => {
    type("ap");
    press("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apple");
    expect(option("opt-apple").getAttribute("aria-selected")).toBe("true");
    press("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
  });

  it("shows the popup on Alt+ArrowDown without moving into it", () => {
    input().focus();
    controller().close();
    expect(document.activeElement).toBe(input());
    // Alt+ArrowDown shows the list without moving into it: no option becomes active,
    // so the next bare ArrowDown starts from the top.
    const event = keyEvent("ArrowDown", { altKey: true, bubbles: true, cancelable: true });
    pressKey(input(), event);

    expect(event.defaultPrevented).toBe(true);
    expect(list().hidden).toBe(false);
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("closes the popup and keeps focus on Alt+ArrowUp", () => {
    input().focus();
    press("ArrowDown"); // open with an active option
    expect(list().hidden).toBe(false);

    const event = keyEvent("ArrowUp", { altKey: true, bubbles: true, cancelable: true });
    pressKey(input(), event);

    expect(event.defaultPrevented).toBe(true);
    expect(list().hidden).toBe(true);
    expect(document.activeElement).toBe(input());
  });

  it("leaves Alt+ArrowUp to the browser while the popup is closed", () => {
    input().focus();
    controller().close();
    expect(document.activeElement).toBe(input());
    // The pattern binds Alt+Up only while the popup is displayed. With it down
    // there is nothing to close, so the press is not the widget's to swallow.
    expect(list().hidden).toBe(true);
    const event = keyEvent("ArrowUp", { altKey: true, bubbles: true, cancelable: true });
    pressKey(input(), event);

    expect(event.defaultPrevented).toBe(false);
    expect(list().hidden).toBe(true);
  });

  it("leaves Alt+ArrowDown to the browser while the popup is open", () => {
    // Symmetrically, Alt+Down is bound only while the popup is not displayed.
    press("ArrowDown");
    expect(list().hidden).toBe(false);
    const active = input().getAttribute("aria-activedescendant");

    const event = keyEvent("ArrowDown", { altKey: true, bubbles: true, cancelable: true });
    pressKey(input(), event);

    expect(event.defaultPrevented).toBe(false);
    expect(list().hidden).toBe(false);
    expect(input().getAttribute("aria-activedescendant")).toBe(active);
  });

  it("leaves a ctrl-modified arrow to the browser", () => {
    input().focus();
    controller().close();
    expect(document.activeElement).toBe(input());
    // A bare arrow belongs to the combobox; a chorded one does not. Alt is the
    // only modifier this pattern claims (Alt+Down/Up open and close the popup),
    // so Ctrl passes straight through: the popup stays down, no option becomes
    // active, and the press reaches the browser uncanceled.
    const event = keyEvent("ArrowDown", { ctrlKey: true, bubbles: true, cancelable: true });
    pressKey(input(), event);

    expect(event.defaultPrevented).toBe(false);
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("activates the last option on ArrowUp from the input (no active option)", () => {
    input().focus();
    controller().close();
    expect(list().hidden).toBe(true);
    press("ArrowUp");
    expect(list().hidden).toBe(false);
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-banana");
    expect(option("opt-banana").getAttribute("aria-selected")).toBe("true");
  });

  it("selects the active option on Enter and closes", () => {
    type("ap");
    press("ArrowDown");
    press("Enter");
    expect(input().value).toBe("apple");
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("ignores Enter fired during an IME composition", () => {
    type("ap");
    press("ArrowDown"); // active apple
    // Enter with isComposing=true leaves the input and popup unchanged.
    pressKey(input(), "Enter", { isComposing: true, bubbles: true });
    expect(input().value).toBe("ap");
    expect(list().hidden).toBe(false);
    // A real Enter then commits.
    press("Enter");
    expect(input().value).toBe("apple");
    expect(list().hidden).toBe(true);
  });

  it("defers filtering until compositionend and ignores its unflagged Enter", () => {
    type("ap");
    press("ArrowDown"); // active apple

    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    composeDraft(input(), "b");

    // Some browsers omit isComposing on the confirming keydown. The controller's
    // lifecycle state must still protect Enter and defer intermediate filtering.
    press("Enter");
    expect(input().value).toBe("b");
    expect(list().hidden).toBe(false);
    expect(option("opt-apple").hidden).toBe(false);
    expect(option("opt-apricot").hidden).toBe(false);
    expect(option("opt-banana").hidden).toBe(true);

    input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(option("opt-apple").hidden).toBe(true);
    expect(option("opt-apricot").hidden).toBe(true);
    expect(option("opt-banana").hidden).toBe(false);

    press("ArrowDown");
    press("Enter");
    expect(input().value).toBe("banana");
    expect(list().hidden).toBe(true);
  });

  it("clears composition state across disconnect and reconnect", () => {
    type("ap");
    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    controller().disconnect();
    controller().connect();
    press("ArrowDown");

    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apple");
    press("Enter");
    expect(input().value).toBe("apple");
  });

  it("selects an option on click", () => {
    type("b");
    option("opt-banana").click();
    expect(input().value).toBe("banana");
    expect(list().hidden).toBe(true);
  });

  it("fires a native bubbling change on the input when a selection changes the value", () => {
    // form-level behaviors (validation, auto-submit) listen for native `change`;
    // it must bubble and fire only on an actual value change — but never `input`,
    // which is the filter trigger and would reopen the popup.
    const changes: Event[] = [];
    const inputs: Event[] = [];
    document.addEventListener("change", (e) => changes.push(e));
    input().addEventListener("input", (e) => inputs.push(e));

    type("b"); // one input event from typing (the filter trigger)
    expect(inputs).toHaveLength(1);

    option("opt-banana").click();
    expect(input().value).toBe("banana");
    expect(changes).toHaveLength(1);
    expect(changes[0]?.bubbles).toBe(true);
    // Selecting did NOT synthesize an extra `input` (which would reopen/refilter).
    expect(inputs).toHaveLength(1);
  });

  it("does not fire change when the selection does not change the value", () => {
    const changes: Event[] = [];
    document.addEventListener("change", (e) => changes.push(e));

    type("apple"); // value already equals the option's value
    option("opt-apple").click();
    expect(input().value).toBe("apple");
    expect(changes).toHaveLength(0);
  });

  it("closes on Escape", () => {
    type("ap");
    press("Escape");
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("consumes the repeats of a held Escape without closing the list", () => {
    type("ap");
    expect(pressKey(input(), "Escape", { repeat: true }).defaultPrevented).toBe(true);
    expect(list().hidden).toBe(false);

    // With the list closed the widget owns no Escape, held or not.
    press("Escape");
    expect(list().hidden).toBe(true);
    expect(pressKey(input(), "Escape", { repeat: true }).defaultPrevented).toBe(false);
  });

  it("leaves Escape unconsumed while the list is closed", () => {
    input().focus();
    controller().close();
    expect(document.activeElement).toBe(input());
    // With nothing to close the widget owns no dismissable state, so the press
    // stays free for the shared Escape resolver (an enclosing dialog etc.).
    expect(list().hidden).toBe(true);
    const event = keyEvent("Escape", { bubbles: true, cancelable: true });
    pressKey(input(), event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("closes when Tab moves focus out", () => {
    type("ap");
    press("Tab");
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("closes when a click lands outside the combobox", () => {
    type("ap");
    expect(list().hidden).toBe(false);
    document.body.click();
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the popup open when clicking an option, then selects and closes", () => {
    type("ap");
    option("opt-apple").click();
    expect(input().value).toBe("apple");
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("re-opens on a click after a selection closed the listbox", () => {
    type("ap");
    option("opt-apple").click();
    expect(list().hidden).toBe(true);
    clickInput();
    expect(list().hidden).toBe(false);
    expect(input().getAttribute("aria-expanded")).toBe("true");
  });

  it("re-filters on open so a stale non-matching value keeps the empty state", () => {
    input().value = "zz";
    clickInput();
    expect(list().hidden).toBe(false);
    expect(option("opt-apple").hidden).toBe(true);
    expect(root().hasAttribute("data-stimeo--combobox-empty")).toBe(true);
  });

  it("flags the empty state when no option matches the query", () => {
    const root = () =>
      document.querySelector("[data-controller='stimeo--combobox']") as HTMLElement;
    type("zz");
    expect(list().hidden).toBe(false);
    expect(root().hasAttribute("data-stimeo--combobox-empty")).toBe(true);
    type("ap");
    expect(root().hasAttribute("data-stimeo--combobox-empty")).toBe(false);
  });

  // Machine-detectable a11y, asserted with the listbox expanded — the
  // interesting accessibility tree for this widget.
  it("has no machine-detectable a11y violations while expanded", async () => {
    const root = document.querySelector("[data-controller='stimeo--combobox']") as HTMLElement;
    type("ap");
    expect(list().hidden).toBe(false);
    // The `region` landmark rule is a page-author concern, not this headless
    // widget's; scope it out so the audit covers the combobox's own semantics.
    await expectNoA11yViolations(root, { rules: { region: { enabled: false } } });
  });

  // Speech-order check. Captured before AND after moving the active option:
  // the whole ordered array pins aria-expanded, the option set, and the
  // aria-activedescendant / aria-selected flip on ArrowDown.
  it("announces the expanded listbox and the active option in order on ArrowDown", async () => {
    const root = document.querySelector("[data-controller='stimeo--combobox']") as HTMLElement;
    type("ap");

    const before = await captureSpeech({ container: root, steps: 4 });
    expect(before).toEqual([
      "combobox, Fruit, ap, expanded, has popup listbox, autocomplete in list, 1 control",
      "listbox, orientated vertically",
      "option, Apple, not selected, position 1, set size 2",
      "option, Apricot, not selected, position 2, set size 2",
      "end of listbox, orientated vertically",
    ]);

    press("ArrowDown");
    const after = await captureSpeech({ container: root, steps: 4 });
    expect(after).toEqual([
      "combobox, Fruit, ap, expanded, has popup listbox, active descendant Apple, autocomplete in list, 1 control",
      "listbox, orientated vertically",
      "option, Apple, selected, position 1, set size 2",
      "option, Apricot, not selected, position 2, set size 2",
      "end of listbox, orientated vertically",
    ]);
  });

  // Teardown check: disconnect() must drop the document-level outside-click
  // listener. It leaves the listbox markup as-is, so a surviving listener would
  // still close the detached popup on an outside click — assert it stays open to
  // prove the listener was removed. The test stays synchronous, so it calls
  // disconnect() directly instead of waiting for the MutationObserver delivery.
  it("releases the document outside-click listener on disconnect", () => {
    const root = document.querySelector("[data-controller='stimeo--combobox']") as HTMLElement;
    type("ap");
    expect(list().hidden).toBe(false);

    const controller = application.getControllerForElementAndIdentifier(root, "stimeo--combobox");
    if (!controller) throw new Error("combobox controller not found");
    controller.disconnect();

    document.body.click();
    expect(list().hidden).toBe(false);
  });

  it.each(
    ["Home", "End"].flatMap((key) =>
      (["altKey", "ctrlKey", "metaKey", "shiftKey"] as const).map((modifier) => ({
        key,
        modifier,
      })),
    ),
  )(
    "yields modified boundary key $modifier+$key without changing popup or input state",
    async ({ key, modifier }) => {
      input().focus();
      pressKey(input(), "ArrowDown");
      pressKey(input(), "ArrowDown");
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
      input().value = "sample text";
      input().setSelectionRange(3, 7);
      const seen: string[] = [];
      for (const name of ["stimeo--combobox:selected", "input", "change"]) {
        root().addEventListener(name, () => seen.push(name));
      }
      const before = root().innerHTML;
      const values = Array.from(root().querySelectorAll<HTMLInputElement>("input")).map(
        (field) => field.value,
      );
      const event = pressKey(input(), key, { [modifier]: true });
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(root().innerHTML).toBe(before);
      expect(
        Array.from(root().querySelectorAll<HTMLInputElement>("input")).map((field) => field.value),
      ).toEqual(values);
      expect(input().value).toBe("sample text");
      expect(input().selectionStart).toBe(3);
      expect(input().selectionEnd).toBe(7);
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
      expect(seen).toEqual([]);
    },
  );

  it.each(
    ["Home", "End"].flatMap((key) =>
      (["altKey", "ctrlKey", "metaKey", "shiftKey"] as const).map((modifier) => ({
        key,
        modifier,
      })),
    ),
  )(
    "yields modified boundary key $modifier+$key before reconciling a replaced active option",
    async ({ key, modifier }) => {
      input().focus();
      pressKey(input(), "ArrowDown");
      pressKey(input(), "ArrowDown");
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
      input().value = "sample text";
      input().setSelectionRange(3, 7);
      const active = [option("opt-apple"), option("opt-apricot"), option("opt-banana")][1];
      if (!active) throw new Error("Missing active option");
      const replacement = active.cloneNode(true) as HTMLElement;
      replacement.removeAttribute("data-active");
      replacement.setAttribute("aria-selected", "false");
      active.replaceWith(replacement);
      const seen: string[] = [];
      for (const name of ["stimeo--combobox:selected", "input", "change"]) {
        root().addEventListener(name, () => seen.push(name));
      }
      const before = root().innerHTML;
      const values = Array.from(root().querySelectorAll<HTMLInputElement>("input")).map(
        (field) => field.value,
      );
      const event = pressKey(input(), key, { [modifier]: true });
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(root().innerHTML).toBe(before);
      expect(
        Array.from(root().querySelectorAll<HTMLInputElement>("input")).map((field) => field.value),
      ).toEqual(values);
      expect(input().value).toBe("sample text");
      expect(input().selectionStart).toBe(3);
      expect(input().selectionEnd).toBe(7);
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
      expect(seen).toEqual([]);
    },
  );

  it("jumps to the first option on Home and the last on End", () => {
    type("ap"); // Apple, Apricot visible
    press("End");
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
    press("Home");
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apple");
  });

  it("wraps the active option from last back to first on ArrowDown", () => {
    type("ap"); // Apple, Apricot
    press("ArrowDown"); // Apple
    press("ArrowDown"); // Apricot
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
    press("ArrowDown"); // wraps → Apple
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apple");
  });

  it("does not activate anything when no option matches on ArrowDown", () => {
    type("zz"); // nothing matches → empty state
    press("ArrowDown");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("Home/End are inert while the listbox is closed", () => {
    input().focus();
    controller().close();
    expect(document.activeElement).toBe(input());
    press("Home"); // closed → no preventDefault, no activedescendant
    expect(list().hidden).toBe(true);
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("falls back to the option's text when it has no data-value", () => {
    const banana = option("opt-banana");
    banana.removeAttribute("data-value");
    type("ban");
    banana.click();
    expect(input().value).toBe("Banana"); // textContent, trimmed
  });

  it("moves the active option backwards on ArrowUp from an active option", () => {
    // The wrapping *backwards* branch, distinct from the "from the input" case
    // above: ArrowUp on the first visible option loops to the last.
    type("ap"); // Apple, Apricot
    input().focus();
    press("ArrowDown"); // Apple
    press("ArrowDown"); // Apricot
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
    press("ArrowUp");
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apple");
    press("ArrowUp"); // wraps backwards to the last visible option
    expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
  });

  it("re-observes IME composition on the input after a disconnect/connect cycle", () => {
    // The sibling case above only proves composition state is *cleared*; this one
    // pins that connect() re-attaches the composition listeners. Without them a
    // browser that omits isComposing on the confirming keydown commits an option
    // mid-conversion.
    controller().disconnect();
    controller().connect();

    type("ap");
    input().focus();
    press("ArrowDown"); // active apple
    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    press("Enter"); // no isComposing flag: only the lifecycle state can protect it
    expect(input().value).toBe("ap");
    expect(list().hidden).toBe(false);
  });

  it("ignores a keydown an outer handler already consumed", () => {
    // A composite widget yields a key a descendant or an enclosing widget
    // already claimed instead of ALSO acting on it.
    type("ap");
    const claim = (event: Event) => event.preventDefault();
    document.addEventListener("keydown", claim, true);
    try {
      input().focus();
      pressKey(input(), "ArrowDown", { bubbles: true, cancelable: true });
    } finally {
      document.removeEventListener("keydown", claim, true);
    }
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("stays open when a click inside the combobox detaches its own target node", () => {
    // The outside-click listener runs in the capture phase. On bubble the clicked
    // node is already detached by the time the document listener runs, so
    // contains() reports an INSIDE click as outside and closes the popup.
    type("ap");
    const inner = document.createElement("button");
    inner.type = "button";
    inner.addEventListener("click", () => inner.remove());
    root().appendChild(inner);

    inner.click();
    expect(list().hidden).toBe(false);
  });

  it("closes the previous instance when another combobox's input is clicked", async () => {
    // The other side of that capture phase: the document listener runs before the
    // clicked trigger's own handler, so the hand-off must still work.
    type("ap");
    expect(list().hidden).toBe(false);

    const second = document.createElement("div");
    second.setAttribute("data-controller", "stimeo--combobox");
    second.innerHTML = `
      <input type="text" role="combobox" aria-expanded="false" aria-label="Second"
             data-stimeo--combobox-target="input"
             data-action="input->stimeo--combobox#filter click->stimeo--combobox#open" />
      <ul id="listbox-2" role="listbox" data-stimeo--combobox-target="list" hidden>
        <li role="option" id="opt-2-apple" data-value="apple"
            data-stimeo--combobox-target="option"
            data-action="click->stimeo--combobox#select">Apple</li>
      </ul>`;
    document.body.appendChild(second);
    await tick();

    const secondInput = second.querySelector("input") as HTMLInputElement;
    secondInput.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(list().hidden).toBe(true);
    expect((document.getElementById("listbox-2") as HTMLElement).hidden).toBe(false);
  });

  it("writes aria-selected only where it changes", () => {
    // `#setActive` runs on every keystroke and every arrow repeat, and at most
    // two options differ. Writing all of them costs one attribute mutation per
    // option per press, and the option count is authored (unbounded) — so the
    // write has to be conditional, and only a test that counts writes says so.
    type("a"); // all three options visible
    input().focus();
    press("ArrowDown"); // Apple active — every option now holds a value

    const writes: string[] = [];
    const realSet = HTMLElement.prototype.setAttribute;
    // Patching the prototype leaks into every later test in this file (vitest is
    // not configured with `restoreMocks`), so restore it in `finally`.
    const spy = vi.spyOn(HTMLElement.prototype, "setAttribute").mockImplementation(function (
      this: HTMLElement,
      name: string,
      value: string,
    ) {
      if (name === "aria-selected") writes.push(`${this.id}=${value}`);
      return realSet.call(this, name, value);
    });
    try {
      press("ArrowDown"); // Apple → Apricot: exactly two options change
    } finally {
      spy.mockRestore();
    }

    expect(HTMLElement.prototype.setAttribute).toBe(realSet);
    expect(writes).toEqual(["opt-apple=false", "opt-apricot=true"]);
    // …and the resulting state is still exhaustive across every option.
    expect(
      Array.from(document.querySelectorAll("[role='option']"), (o) =>
        o.getAttribute("aria-selected"),
      ),
    ).toEqual(["false", "true", "false"]);
  });

  it("dispatches stimeo--combobox:selected carrying the committed value", () => {
    // Committing an option is a public event carrying the committed value.
    const details: unknown[] = [];
    root().addEventListener("stimeo--combobox:selected", (event) => {
      details.push((event as CustomEvent).detail);
    });

    type("ap");
    input().focus();
    press("ArrowDown");
    press("Enter");

    expect(input().value).toBe("apple");
    expect(details).toEqual([{ value: "apple", reason: "user" }]);
  });

  it("no-ops instead of throwing when the list target is absent", () => {
    // Every path that reaches the list guards its absence on its own: an unguarded
    // dereference in any of them throws out of the caller. Here the missing target
    // is the list; the case below covers the missing input.
    type("ap");
    list().remove();

    expect(() => controller().close()).not.toThrow();
    expect(() => controller().open()).not.toThrow();
  });

  it("still closes the listbox on an outside click after the input target is removed", () => {
    // The missing-input guard covers only the ARIA half of `close()`: with the
    // input gone the widget cannot update ARIA, but the popup itself must still
    // come down — guarding the *whole* of `close()` would leave a detached
    // listbox floating over the page for the rest of the session.
    type("ap");
    expect(list().hidden).toBe(false);

    input().remove();
    document.body.click();

    expect(list().hidden).toBe(true);
    expect(root().hasAttribute("data-stimeo--combobox-empty")).toBe(false);
  });

  it("still commits a clicked option after the input target is removed", () => {
    // Selection is reachable in the same degraded state the close guard exists
    // for: the popup is open, the input is gone, and the options stay clickable.
    // The commit must come down and still report the choice instead of throwing.
    type("ap");
    expect(list().hidden).toBe(false);
    const selected: string[] = [];
    root().addEventListener("stimeo--combobox:selected", (event) => {
      selected.push((event as CustomEvent<{ value: string }>).detail.value);
    });

    input().remove();
    expect(() =>
      option("opt-apricot").dispatchEvent(new MouseEvent("click", { bubbles: true })),
    ).not.toThrow();

    expect(list().hidden).toBe(true);
    expect(selected).toEqual(["apricot"]);
  });

  it("closes and reports a local choice after Stimulus delivers the input removal", async () => {
    type("ap");
    const field = input();
    const changes = vi.fn();
    field.addEventListener("change", changes);
    const selected: unknown[] = [];
    root().addEventListener("stimeo--combobox:selected", (event) => {
      selected.push((event as CustomEvent).detail);
    });

    field.remove();
    await tick();
    expect(list().hidden).toBe(false);
    option("opt-apricot").click();

    expect(list().hidden).toBe(true);
    expect(selected).toEqual([{ value: "apricot", reason: "user" }]);
    expect(field.value).toBe("ap");
    expect(changes).not.toHaveBeenCalled();
  });

  it("registers the outside-click listener when the input arrives after connect", async () => {
    // `inputTargetConnected`'s TSDoc promises an input "added initially or after
    // connect", and connect() guards `hasInputTarget` for exactly that case. Any
    // unguarded `inputTarget` dereference on the connect path throws before
    // addEventListener runs, leaving the popup undismissable by an outside click.
    const late = document.createElement("div");
    late.setAttribute("data-controller", "stimeo--combobox");
    late.innerHTML = `
      <ul id="listbox-late" role="listbox" data-stimeo--combobox-target="list" hidden>
        <li role="option" id="opt-late-apple" data-value="apple"
            data-stimeo--combobox-target="option"
            data-action="click->stimeo--combobox#select">Apple</li>
      </ul>`;
    document.body.appendChild(late);
    await tick();

    const lateInput = document.createElement("input");
    lateInput.type = "text";
    lateInput.setAttribute("role", "combobox");
    lateInput.setAttribute("aria-expanded", "false");
    lateInput.setAttribute("aria-label", "Late");
    lateInput.setAttribute("data-stimeo--combobox-target", "input");
    lateInput.setAttribute("data-action", "input->stimeo--combobox#filter");
    late.insertBefore(lateInput, late.firstChild);
    await tick();

    const lateList = document.getElementById("listbox-late") as HTMLElement;
    lateInput.value = "ap";
    lateInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(lateList.hidden).toBe(false);

    document.body.click();
    expect(lateList.hidden).toBe(true);
  });

  it("closes a popup a restored snapshot left open when it connects", async () => {
    const restored = document.createElement("div");
    restored.setAttribute("data-controller", "stimeo--combobox");
    restored.innerHTML = `
      <input type="text" role="combobox" aria-expanded="true" aria-label="Restored"
             aria-autocomplete="list" aria-controls="listbox-restored"
             aria-activedescendant="opt-restored-kiwi"
             data-stimeo--combobox-target="input" />
      <ul id="listbox-restored" role="listbox" data-stimeo--combobox-target="list">
        <li role="option" id="opt-restored-kiwi" aria-selected="true" data-value="kiwi"
            data-stimeo--combobox-target="option">Kiwi</li>
      </ul>`;
    document.body.appendChild(restored);
    await tick();

    const restoredInput = restored.querySelector("input") as HTMLInputElement;
    expect((restored.querySelector("ul") as HTMLElement).hidden).toBe(true);
    expect(restoredInput.getAttribute("aria-expanded")).toBe("false");
    expect(restoredInput.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("runs no option reconciliation still pending when it disconnects", async () => {
    type("Ban");
    const added = option("opt-apple").cloneNode(true) as HTMLElement;
    added.id = "opt-new";
    added.hidden = false;
    list().append(added);
    controller().optionTargetConnected(added);

    controller().disconnect();
    await tick();

    expect(added.hidden).toBe(false);
  });

  it("tracks IME composition on an input that replaces the original after connect", () => {
    const replacement = input().cloneNode(true) as HTMLInputElement;
    input().replaceWith(replacement);
    controller().inputTargetConnected(replacement);
    replacement.value = "ap";
    controller().open();
    controller().onKeydown(keyEvent("ArrowDown", {}));

    replacement.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    controller().onKeydown(keyEvent("Enter", {}));

    expect(replacement.value).toBe("ap");
    expect(list().hidden).toBe(false);
  });

  it("lets a replacement input commit after the original leaves mid-composition", () => {
    const original = input();
    original.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const replacement = original.cloneNode(true) as HTMLInputElement;
    original.replaceWith(replacement);
    controller().inputTargetDisconnected(original);
    controller().inputTargetConnected(replacement);

    replacement.value = "ap";
    controller().open();
    controller().onKeydown(keyEvent("ArrowDown", {}));
    controller().onKeydown(keyEvent("Enter", {}));

    expect(replacement.value).toBe("apple");
  });

  it("marks an option added to the open popup as not active", async () => {
    type("a");
    press("ArrowDown"); // Apple active
    const late = document.createElement("li");
    late.id = "opt-late";
    late.setAttribute("role", "option");
    late.dataset.value = "avocado";
    late.setAttribute("data-stimeo--combobox-target", "option");
    late.textContent = "Avocado";
    list().append(late);
    controller().optionTargetConnected(late);
    await tick();

    expect(
      Array.from(root().querySelectorAll('[role="option"]'), (candidate) =>
        candidate.getAttribute("aria-selected"),
      ),
    ).toEqual(["true", "false", "false", "false"]);
  });

  it("drops the active option when typing filters it out", () => {
    type("a");
    press("ArrowDown"); // Apple active
    type("b");

    expect(option("opt-apple").hidden).toBe(true);
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    expect(option("opt-apple").getAttribute("aria-selected")).toBe("false");
  });

  it.each(["Escape", "Enter"])("leaves no active option behind when %s closes the popup", (key) => {
    type("a");
    press("ArrowDown"); // Apple active
    press(key);

    expect(list().hidden).toBe(true);
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    expect(root().querySelectorAll('[role="option"][aria-selected="true"]')).toHaveLength(0);
  });

  it.each(["ArrowDown", "ArrowUp", "Home", "End", "Enter"])(
    "consumes %s when it acts on the open popup",
    (key) => {
      type("a");
      press("ArrowDown"); // Apple active
      const event = keyEvent(key, { bubbles: true, cancelable: true });
      pressKey(input(), event);

      expect(event.defaultPrevented).toBe(true);
    },
  );

  it("drops an active descendant a replacement input brings to the closed popup", async () => {
    const replacement = input().cloneNode(true) as HTMLInputElement;
    replacement.setAttribute("aria-activedescendant", "opt-apple");
    input().replaceWith(replacement);
    controller().inputTargetConnected(replacement);
    await tick();

    expect(list().hidden).toBe(true);
    expect(replacement.hasAttribute("aria-activedescendant")).toBe(false);
  });

  describe("an input that stays after an earlier one leaves", () => {
    /** Opens the popup with Apple active and inserts a stale copy of the input after it. */
    const insertSuccessor = async (): Promise<[HTMLInputElement, HTMLInputElement]> => {
      controller().open();
      press("ArrowDown"); // Apple active
      const original = input();
      const successor = original.cloneNode(true) as HTMLInputElement;
      successor.setAttribute("aria-expanded", "false");
      successor.removeAttribute("aria-activedescendant");
      original.after(successor);
      await tick();
      return [original, successor];
    };

    it("reflects the open popup into the input that stays", async () => {
      const [original, successor] = await insertSuccessor();
      original.remove();
      await tick();

      expect(input()).toBe(successor);
      expect(list().hidden).toBe(false);
      expect(successor.getAttribute("aria-expanded")).toBe("true");
    });

    it("reflects the open popup into a replacement delivered in one task", async () => {
      controller().open();
      const replacement = input().cloneNode(true) as HTMLInputElement;
      replacement.setAttribute("aria-expanded", "false");
      input().replaceWith(replacement);
      await tick();

      expect(input()).toBe(replacement);
      expect(replacement.getAttribute("aria-expanded")).toBe("true");
    });

    it.each([
      ["authors it", 'aria-expanded="true"'],
      ["omits it", ""],
    ])("writes aria-expanded once at connect when the markup %s", async (_label, attribute) => {
      const late = document.createElement("div");
      late.setAttribute("data-controller", "stimeo--combobox");
      late.innerHTML = `
        <input type="text" role="combobox" ${attribute} aria-label="Late"
               data-stimeo--combobox-target="input" />
        <ul role="listbox" data-stimeo--combobox-target="list">
          <li role="option" id="opt-late-kiwi" data-stimeo--combobox-target="option">Kiwi</li>
        </ul>`;
      const lateInput = late.querySelector("input") as HTMLInputElement;
      const writes: Array<string | null> = [];
      const observer = new MutationObserver((records) => {
        for (const _record of records) writes.push(lateInput.getAttribute("aria-expanded"));
      });
      observer.observe(lateInput, { attributes: true, attributeFilter: ["aria-expanded"] });
      document.body.appendChild(late);
      await tick();
      await tick();
      observer.disconnect();

      expect(writes).toEqual(["false"]);
    });

    it("points the input that stays at the active option", async () => {
      const [original, successor] = await insertSuccessor();
      original.remove();
      await tick();

      expect(input()).toBe(successor);
      expect(successor.getAttribute("aria-activedescendant")).toBe("opt-apple");
      expect(option("opt-apple").getAttribute("aria-selected")).toBe("true");
    });

    it("reports nothing while it synchronizes the input that stays", async () => {
      const [original] = await insertSuccessor();
      const events = captureStateEvents("stimeo--combobox", ["selected"]);
      const commits = captureFieldCommits();
      original.remove();
      await tick();

      expect(events.names()).toEqual([]);
      expect(commits.seen).toEqual([]);
      events.stop();
      commits.stop();
    });

    it("tolerates the removal of the only input", async () => {
      controller().open();
      const only = input();
      only.remove();

      // Drive the callback directly, so a throw from it fails this case instead of
      // surfacing outside the test.
      expect(() => controller().inputTargetDisconnected(only)).not.toThrow();
      await tick();
      expect(list().hidden).toBe(false);
    });

    it("writes nothing into the input that stays once it has disconnected", async () => {
      const [original, successor] = await insertSuccessor();
      const instance = controller();
      instance.disconnect();
      original.remove();
      instance.inputTargetDisconnected(original);
      await tick();

      expect(successor.hasAttribute("aria-activedescendant")).toBe(false);
    });

    it("gives the authored ARIA back to an input that stops being the input", async () => {
      controller().open();
      press("ArrowDown");
      const former = input();
      expect(former.getAttribute("aria-activedescendant")).toBe("opt-apple");

      // The element stays; only the attribute naming it the input goes.
      former.removeAttribute("data-stimeo--combobox-target");
      await tick();

      expect(former.getAttribute("aria-expanded")).toBe("false");
      expect(former.hasAttribute("aria-activedescendant")).toBe(false);
    });

    it("gives the input back its own ARIA when the combobox loses its controller", async () => {
      controller().open();
      press("ArrowDown");
      const departed = input();

      root().removeAttribute("data-controller");
      await tick();

      expect(departed.getAttribute("aria-expanded")).toBe("false");
      expect(departed.hasAttribute("aria-activedescendant")).toBe(false);
    });

    it("keeps what it wrote on an input that moves within the combobox", async () => {
      controller().open();
      press("ArrowDown");
      const moving = input();

      const writes = await attributeWrites(moving, ["aria-expanded", "aria-activedescendant"], () =>
        root().append(moving),
      );

      expect(moving.getAttribute("aria-expanded")).toBe("true");
      expect(moving.getAttribute("aria-activedescendant")).toBe("opt-apple");
      // A write that replaced a value other than the final one means the input was
      // handed back on the way; a rewrite of the same value does not.
      const transient = writes.filter(
        (write) => write.oldValue !== moving.getAttribute(write.attributeName ?? ""),
      );
      expect(transient.map((write) => write.attributeName)).toEqual([]);
    });

    it("keeps what it wrote on the input and list when the whole combobox leaves the page", async () => {
      controller().open();
      press("ArrowDown");
      const keptInput = input();
      const keptList = list();

      root().remove();
      await tick();

      expect(keptInput.getAttribute("aria-expanded")).toBe("true");
      expect(keptInput.getAttribute("aria-activedescendant")).toBe("opt-apple");
      expect(keptList.hidden).toBe(false);
    });
  });

  describe("a list that replaces the current one", () => {
    /** A server-rendered copy of the list with `hidden` as given. */
    const listCopy = (hidden: boolean): HTMLElement => {
      const copy = list().cloneNode(true) as HTMLElement;
      copy.hidden = hidden;
      return copy;
    };

    it.each([false, true])(
      "adopts the page's last visibility before a list replacement (hidden: %s)",
      async (hidden) => {
        if (hidden) controller().open();
        const previous = list();
        expect(previous.hidden).toBe(!hidden);
        previous.hidden = hidden;
        const successor = listCopy(!hidden);

        previous.replaceWith(successor);
        await tick();

        expect(successor.hidden).toBe(hidden);
        expect(input().getAttribute("aria-expanded")).toBe(String(!hidden));
      },
    );

    it("keeps the popup open on a replacement delivered in one task", async () => {
      controller().open();
      const successor = listCopy(true);
      list().replaceWith(successor);
      await tick();

      expect(successor.hidden).toBe(false);
      expect(input().getAttribute("aria-expanded")).toBe("true");
    });

    it("keeps the popup open on the list that stays after an earlier one leaves", async () => {
      controller().open();
      const original = list();
      const successor = listCopy(true);
      original.after(successor);
      await tick();
      original.remove();
      await tick();

      expect(successor.hidden).toBe(false);
      expect(input().getAttribute("aria-expanded")).toBe("true");
    });

    it("keeps the popup closed on a replacement authored open", async () => {
      const successor = listCopy(false);
      list().replaceWith(successor);
      await tick();

      expect(successor.hidden).toBe(true);
      expect(input().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps the popup open while the only list is absent", async () => {
      controller().open();
      const arrival = listCopy(true);
      list().remove();
      await tick();
      expect(input().getAttribute("aria-expanded")).toBe("true");

      root().append(arrival);
      await tick();
      expect(arrival.hidden).toBe(false);
    });

    it.each(["close", "Escape", "open", "ArrowDown", "ArrowUp"] as const)(
      "handles %s before a replacement list is observed or while no list exists",
      async (action) => {
        const opens = action === "open" || action === "ArrowDown" || action === "ArrowUp";
        for (const timing of ["settled", "same task", "no target"]) {
          if (opens) controller().close();
          else controller().open();
          const oldList = list();
          const arrival = listCopy(true);
          if (timing === "no target") oldList.remove();
          else oldList.replaceWith(arrival);
          if (timing !== "same task") await tick();

          if (action === "open" || action === "close") controller()[action]();
          else expect(press(action), timing).toBe(false);
          expect(input().getAttribute("aria-expanded"), timing).toBe(String(opens));
          if (timing === "no target") root().append(arrival);
          await tick();
          expect(arrival.hidden, timing).toBe(!opens);
          const active = input().getAttribute("aria-activedescendant");
          const expected = {
            close: null,
            Escape: null,
            open: null,
            ArrowDown: "opt-apple",
            ArrowUp: "opt-banana",
          };
          expect(active, timing).toBe(expected[action]);
        }
      },
    );

    it("waits for the popup target before activating options still in scope", async () => {
      controller().open();
      const popup = list();
      const targetAttribute = "data-stimeo--combobox-target";
      popup.removeAttribute(targetAttribute);
      await tick();
      expect(option("opt-apple").hidden).toBe(false);

      expect(press("ArrowDown")).toBe(false);
      expect(input().hasAttribute("aria-activedescendant")).toBe(false);
      expect(option("opt-apple").getAttribute("aria-selected")).toBe("false");

      await tick();
      popup.setAttribute(targetAttribute, "list");
      await tick();
      expect(popup.hidden).toBe(false);
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apple");
    });

    it("dismisses a popup the page showed on an outside click", () => {
      const popup = list();
      expect(popup.hidden).toBe(true);
      popup.hidden = false;

      document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(popup.hidden).toBe(true);
      expect(input().getAttribute("aria-expanded")).toBe("false");
    });

    it("hides a list left in the page without its target token", async () => {
      controller().open();
      const original = list();
      const successor = listCopy(true);
      original.after(successor);
      await tick();
      original.removeAttribute("data-stimeo--combobox-target");
      await tick();

      expect(original.hidden).toBe(true);
      expect(successor.hidden).toBe(false);
    });

    it("moves the next active option on a replacement list before target callbacks run", async () => {
      controller().open();
      press("ArrowDown");
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apple");
      const successor = listCopy(true);
      list().replaceWith(successor);

      expect(press("ArrowDown")).toBe(false);
      expect(successor.hidden).toBe(false);
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
      await tick();
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
    });

    it("returns authored hidden while the only list loses its target token", async () => {
      controller().open();
      list().removeAttribute("data-stimeo--combobox-target");
      await tick();

      expect(input().getAttribute("aria-expanded")).toBe("true");
      expect(list().hidden).toBe(true);
    });

    it("keeps a hidden value the page wrote on a list that stops being the target", async () => {
      controller().open();
      const original = list();
      original.setAttribute("hidden", "until-found");
      original.removeAttribute("data-stimeo--combobox-target");
      await tick();

      expect(original.getAttribute("hidden")).toBe("until-found");
    });

    it("gives the list back its own hidden when the combobox loses its controller", async () => {
      controller().open();
      const departed = list();

      root().removeAttribute("data-controller");
      await tick();

      expect(departed.hidden).toBe(true);
    });

    it("keeps the open state on a list that moves within the combobox", async () => {
      controller().open();
      const moving = list();

      const writes = await attributeWrites(moving, ["hidden"], () => root().prepend(moving));

      expect(moving.hidden).toBe(false);
      expect(writes.map((write) => write.attributeName)).toEqual([]);
    });

    it("writes nothing into the input when a list arrives behind the current one", async () => {
      controller().open();
      const writes: MutationRecord[] = [];
      const observer = new MutationObserver((records) => writes.push(...records));
      observer.observe(input(), { attributes: true });
      const behind = document.createElement("ul");
      behind.setAttribute("role", "listbox");
      behind.setAttribute("data-stimeo--combobox-target", "list");
      behind.hidden = true;
      list().after(behind);
      await tick();
      observer.disconnect();

      expect(writes).toEqual([]);
      expect(behind.hidden).toBe(true);
    });

    it("keeps a page-shown option visible when a list arrives behind the open one", async () => {
      input().focus();
      type("ap");
      press("ArrowDown");
      const banana = option("opt-banana");
      expect(banana.hidden).toBe(true);
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apple");
      banana.hidden = false;

      const behind = document.createElement("ul");
      behind.setAttribute("role", "listbox");
      behind.setAttribute("data-stimeo--combobox-target", "list");
      behind.hidden = true;
      list().after(behind);
      await tick();

      expect(behind.hidden).toBe(true);
      expect(list().hidden).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(input().getAttribute("aria-expanded")).toBe("true");
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apple");
      expect(option("opt-apple").getAttribute("aria-selected")).toBe("true");
      expect(banana.hidden).toBe(false);

      type("app");
      expect(banana.hidden).toBe(true);
    });

    it("reports nothing while it moves the open state", async () => {
      controller().open();
      const events = captureStateEvents("stimeo--combobox", ["selected"]);
      const commits = captureFieldCommits();
      list().replaceWith(listCopy(true));
      await tick();

      expect(events.names()).toEqual([]);
      expect(commits.seen).toEqual([]);
      events.stop();
      commits.stop();
    });

    it("tolerates the removal of the only list", () => {
      controller().open();
      const only = list();
      only.remove();

      expect(() => controller().listTargetDisconnected(only)).not.toThrow();
    });

    it("moves nothing once it has disconnected", async () => {
      controller().open();
      const original = list();
      const successor = listCopy(true);
      original.after(successor);
      await tick();
      const instance = controller();
      instance.disconnect();
      original.remove();
      instance.listTargetDisconnected(original);

      expect(successor.hidden).toBe(true);
    });
  });

  describe("runtime option removal reconciliation", () => {
    const activeOptionIds = () =>
      Array.from(
        root().querySelectorAll<HTMLElement>('[role="option"][aria-selected="true"]'),
        (candidate) => candidate.id,
      );
    const activateApricot = () => {
      type("a");
      press("ArrowDown");
      press("ArrowDown");
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
    };

    it("keeps the same active option when a preceding option is removed", async () => {
      activateApricot();

      option("opt-apple").remove();
      await tick();

      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
      expect(activeOptionIds()).toEqual(["opt-apricot"]);

      press("Enter");
      expect(input().value).toBe("apricot");
    });

    it("preserves an active ID-less option when it moves within its combobox", async () => {
      const apple = option("opt-apple");
      apple.removeAttribute("id");
      type("ap");
      press("ArrowDown");
      expect(apple.getAttribute("aria-selected")).toBe("true");
      expect(input().hasAttribute("aria-activedescendant")).toBe(false);

      list().append(apple);
      await tick();
      expect(apple.getAttribute("aria-selected")).toBe("true");
      press("Enter");
      expect(input().value).toBe("apple");
    });

    it("returns a page update after navigation writes to that option again", async () => {
      activateApricot();
      const banana = option("opt-banana");
      expect(banana.getAttribute("aria-selected")).toBe("false");
      banana.setAttribute("aria-selected", "true");
      press("ArrowUp");
      expect(banana.getAttribute("aria-selected")).toBe("false");

      banana.removeAttribute("data-stimeo--combobox-target");
      await tick();
      expect(banana.getAttribute("aria-selected")).toBe("true");
    });

    it("initializes a re-admitted candidate before reconciling its page-written selection", async () => {
      type("ap");
      const apple = option("opt-apple");
      apple.removeAttribute("id");
      apple.removeAttribute("data-stimeo--combobox-target");
      await tick();
      apple.setAttribute("aria-selected", "true");
      apple.setAttribute("data-stimeo--combobox-target", "option");
      await tick();

      expect(apple.getAttribute("aria-selected")).toBe("false");
      press("Enter");
      expect(input().value).toBe("ap");
    });

    it("returns visibility and selection on reconnect when an option was unmarked offline", async () => {
      type("ap");
      const host = root();
      const banana = option("opt-banana");
      expect(banana.hidden).toBe(true);
      expect(banana.getAttribute("aria-selected")).toBe("false");

      host.remove();
      await tick();
      expect(banana.hidden).toBe(true);
      expect(banana.getAttribute("aria-selected")).toBe("false");
      banana.removeAttribute("data-stimeo--combobox-target");
      document.body.append(host);
      await tick();

      expect(banana.hidden).toBe(false);
      expect(banana.hasAttribute("aria-selected")).toBe(false);
      expect(list().hidden).toBe(true);
    });

    it("clears active state when the active target token is removed", async () => {
      activateApricot();
      const removedActive = option("opt-apricot");
      const selections: unknown[] = [];
      root().addEventListener("stimeo--combobox:selected", (event) => selections.push(event));

      removedActive.removeAttribute("data-stimeo--combobox-target");
      await tick();

      expect(input().hasAttribute("aria-activedescendant")).toBe(false);
      expect(activeOptionIds()).toEqual([]);
      expect(removedActive.hasAttribute("aria-selected")).toBe(false);

      press("Enter");
      expect(selections).toEqual([]);
      expect(input().value).toBe("a");
      expect(list().hidden).toBe(false);
    });

    it("ignores a click from an option after its target token is removed", async () => {
      type("a");
      const removed = option("opt-apple");
      const selections: unknown[] = [];
      root().addEventListener("stimeo--combobox:selected", (event) => selections.push(event));

      removed.removeAttribute("data-stimeo--combobox-target");
      await tick();
      removed.click();

      expect(selections).toEqual([]);
      expect(input().value).toBe("a");
      expect(list().hidden).toBe(false);
    });

    it("transfers active identity and commit ownership to a same-id replacement", async () => {
      activateApricot();
      const original = option("opt-apricot");
      const replacement = document.createElement("li");
      replacement.id = original.id;
      replacement.setAttribute("role", "option");
      replacement.dataset.value = "apricot-next";
      replacement.setAttribute("data-stimeo--combobox-target", "option");
      replacement.setAttribute("data-action", "click->stimeo--combobox#select");
      replacement.textContent = "Apricot Next";

      original.replaceWith(replacement);
      await tick();

      expect(input().getAttribute("aria-activedescendant")).toBe("opt-apricot");
      expect(activeOptionIds()).toEqual(["opt-apricot"]);
      expect(replacement.getAttribute("aria-selected")).toBe("true");
      expect(original.hasAttribute("aria-selected")).toBe(false);

      press("Enter");
      expect(input().value).toBe("apricot-next");
    });

    it("does not adopt active ARIA from a different-id replacement", () => {
      activateApricot();
      const original = option("opt-apricot");
      const replacement = document.createElement("li");
      replacement.id = "opt-replacement";
      replacement.setAttribute("role", "option");
      replacement.setAttribute("aria-selected", "true");
      replacement.dataset.value = "replacement";
      replacement.setAttribute("data-stimeo--combobox-target", "option");
      replacement.setAttribute("data-action", "click->stimeo--combobox#select");
      replacement.textContent = "Replacement";
      const selections: unknown[] = [];
      root().addEventListener("stimeo--combobox:selected", (event) => selections.push(event));

      original.replaceWith(replacement);
      press("Enter");

      expect(selections).toEqual([]);
      expect(input().value).toBe("a");
      expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    });

    it("clears IDREF and exposes the empty state after the last option is removed", async () => {
      option("opt-apple").remove();
      option("opt-apricot").remove();
      await tick();
      type("ban");
      press("ArrowDown");
      const last = option("opt-banana");
      const selections: unknown[] = [];
      root().addEventListener("stimeo--combobox:selected", (event) => selections.push(event));
      expect(input().getAttribute("aria-activedescendant")).toBe("opt-banana");

      last.remove();
      await tick();

      expect(input().hasAttribute("aria-activedescendant")).toBe(false);
      expect(activeOptionIds()).toEqual([]);
      expect(last.hasAttribute("aria-selected")).toBe(false);
      expect(root().hasAttribute("data-stimeo--combobox-empty")).toBe(true);

      press("Enter");
      expect(selections).toEqual([]);
      expect(input().value).toBe("ban");
      expect(list().hidden).toBe(false);
    });

    it("does not commit a shifted option synchronously before target callbacks run", () => {
      activateApricot();

      option("opt-apple").remove();
      press("Enter");

      expect(input().value).toBe("apricot");
    });
  });

  describe("an option added before the active one", () => {
    it("keeps the active identity, so Enter commits what AT announced", async () => {
      // The active option is tracked by id, not by position, so prepending an
      // option cannot shift it: `aria-activedescendant` and what Enter commits
      // stay the same element. This is the *addition* side of that contract.
      type("a");
      press("ArrowDown");
      press("ArrowDown");
      const active = input().getAttribute("aria-activedescendant");
      expect(active).toBe("opt-apricot");

      const late = document.createElement("li");
      late.id = "opt-late";
      late.setAttribute("role", "option");
      late.dataset.value = "avocado";
      late.setAttribute("data-stimeo--combobox-target", "option");
      late.setAttribute("data-action", "click->stimeo--combobox#select");
      late.textContent = "Avocado";
      list().prepend(late);
      await tick();

      expect(input().getAttribute("aria-activedescendant")).toBe(active);
      press("Enter");
      expect(input().value).toBe("apricot");
    });
  });

  it.each(["available", "disabled", "missing"])(
    "moves focus before hiding an empty result with the input %s",
    async (state) => {
      const region = document.createElement("div");
      region.setAttribute("data-stimeo--combobox-target", "empty");
      const reset = document.createElement("button");
      region.append(reset);
      root().append(region);
      await tick();
      const field = input();
      field.value = "zzz";
      controller().filter();
      expect(region.hidden).toBe(false);
      reset.focus();
      if (state === "disabled") field.disabled = true;
      if (state === "missing") field.remove();
      const destination = state === "available" ? field : root();
      const observed: HTMLElement["hidden"][] = [];
      destination.addEventListener("focus", () => observed.push(region.hidden));
      controller().close();
      expect(observed).toEqual([false]);
      expect(document.activeElement).toBe(destination);
      expect(region.hidden).toBe(true);
      expect(list().hidden).toBe(true);
      if (field.isConnected) expect(field.getAttribute("aria-expanded")).toBe("false");
      expect(root().getAttribute("tabindex")).toBe(state === "available" ? null : "-1");
      if (state === "missing") {
        application = await restoreFromCache(application, (restored) =>
          restored.register("stimeo--combobox", ComboboxController),
        );
        expect(destination.hasAttribute("tabindex")).toBe(false);
        expect(root()).not.toBe(destination);
        expect(root().hasAttribute("tabindex")).toBe(false);
        return;
      }
      destination.blur();
      expect(root().hasAttribute("tabindex")).toBe(false);
      field.disabled = false;
      field.focus();
      expect(list().hidden).toBe(false);
    },
  );

  describe("the declared empty-state region", () => {
    // The region is a declared target that sits OUTSIDE the listbox: it is what the
    // page shows in place of options, so `role="listbox"` never owns it.
    // Both recordings cover everything this controller can report — the events it
    // declares and the native commit it mirrors into the field — so a test can say
    // "nothing was announced" about the whole surface rather than one name of it.
    let events: ReturnType<typeof captureStateEvents>;
    let commits: ReturnType<typeof captureFieldCommits>;

    beforeEach(() => {
      events = captureStateEvents("stimeo--combobox", ComboboxController.events);
      commits = captureFieldCommits();
    });

    afterEach(() => {
      events.stop();
      commits.stop();
    });

    const mountWithRegion = async (regionMarkup: string): Promise<HTMLElement> => {
      const host = document.createElement("div");
      host.setAttribute("data-controller", "stimeo--combobox");
      host.innerHTML = `
        <input type="text" role="combobox" aria-expanded="false"
               aria-autocomplete="list" aria-controls="listbox-berry" aria-label="Berry"
               data-stimeo--combobox-target="input"
               data-action="input->stimeo--combobox#filter keydown->stimeo--combobox#onKeydown click->stimeo--combobox#open" />
        <ul id="listbox-berry" role="listbox" data-stimeo--combobox-target="list" hidden>
          <li role="option" id="opt-berry" data-value="berry"
              data-stimeo--combobox-target="option"
              data-action="click->stimeo--combobox#select">Berry</li>
        </ul>
        ${regionMarkup}`;
      document.body.appendChild(host);
      await tick();
      return host;
    };
    const field = (host: HTMLElement) => host.querySelector("input") as HTMLInputElement;
    const emptyRegion = (host: HTMLElement) =>
      host.querySelector("[data-stimeo--combobox-target='empty']") as HTMLElement;
    const berryList = (host: HTMLElement) => host.querySelector("#listbox-berry") as HTMLElement;
    const typeInto = (host: HTMLElement, value: string) => {
      field(host).value = value;
      field(host).dispatchEvent(new Event("input", { bubbles: true }));
    };

    it.each([
      ["connected", "input"],
      ["unloaded", "#next"],
      ["target removed", "#previous"],
    ])(
      "moves focus before another owner stops showing the empty result (%s)",
      async (state, selector) => {
        const host = await mountWithRegion(`
          <button id="previous">Previous</button>
          <button hidden data-stimeo--combobox-target="empty">Clear search</button>
          <button id="next">Next</button>`);
        const region = emptyRegion(host);
        const cover = new StateRegions({ whenTrue: () => [region] }, leaseHost("other-owner"));
        expect(region.hidden).toBe(true);
        cover.reflect(region, true);
        region.focus();
        if (state === "unloaded") application.unload("stimeo--combobox");
        if (state === "target removed") {
          region.removeAttribute("data-stimeo--combobox-target");
          query<HTMLButtonElement>("#next", host).disabled = true;
        }
        await tick();
        expect(region.hidden).toBe(false);
        expect(document.activeElement).toBe(region);

        const destination = query(selector, host);
        const onFocus = vi.fn(() => region.hidden);
        destination.addEventListener("focus", onFocus);
        cover.release(region);
        expect(onFocus).toHaveReturnedWith(false);
        expect(region.hidden).toBe(true);
        expect(document.activeElement).toBe(destination);
      },
    );

    it("shows the region while nothing matches and hides it once an option does", async () => {
      // Which side the region is on is a pure function of the empty state, so it
      // follows the state hook in both directions.
      const host = await mountWithRegion(
        `<p hidden data-stimeo--combobox-target="empty">No fruit matches.</p>`,
      );

      typeInto(host, "zz");
      expect(host.hasAttribute("data-stimeo--combobox-empty")).toBe(true);
      expect(emptyRegion(host).hidden).toBe(false);

      typeInto(host, "be");
      expect(host.hasAttribute("data-stimeo--combobox-empty")).toBe(false);
      expect(emptyRegion(host).hidden).toBe(true);
    });

    it("hides the region when the popup closes over an empty result", async () => {
      // Closing ends the empty state, so the region comes down with the popup
      // instead of surviving as a "no results" message over a closed listbox.
      const host = await mountWithRegion(
        `<p hidden data-stimeo--combobox-target="empty">No fruit matches.</p>`,
      );

      typeInto(host, "zz");
      expect(emptyRegion(host).hidden).toBe(false);

      pressKey(field(host), "Escape", { bubbles: true });

      expect(berryList(host).hidden).toBe(true);
      expect(host.hasAttribute("data-stimeo--combobox-empty")).toBe(false);
      expect(emptyRegion(host).hidden).toBe(true);
    });

    it("corrects a region authored on the wrong side at the first connection", async () => {
      // A restored snapshot can bring the region back visible while the widget
      // starts closed. The authored visibility is never read back: the first
      // reflection settles it. Normalizing a fresh connection is not a
      // transition, so nothing is announced and no commit is reported.
      const host = await mountWithRegion(
        `<p data-stimeo--combobox-target="empty">No fruit matches.</p>`,
      );

      expect(host.hasAttribute("data-stimeo--combobox-empty")).toBe(false);
      expect(emptyRegion(host).hidden).toBe(true);
      expect(events.seen).toEqual([]);
      expect(commits.seen).toEqual([]);
    });

    it("settles a region inserted after connect on the side the state is on", async () => {
      // A region delivered by a Turbo Stream lands on the current state the same
      // way one present at connect does.
      const host = await mountWithRegion("");
      typeInto(host, "zz");
      expect(host.hasAttribute("data-stimeo--combobox-empty")).toBe(true);

      const late = document.createElement("p");
      late.hidden = true;
      late.setAttribute("data-stimeo--combobox-target", "empty");
      late.textContent = "No fruit matches.";
      host.appendChild(late);
      await tick();

      expect(late.hidden).toBe(false);
    });

    it("settles a region that arrives after the only one left", async () => {
      const host = await mountWithRegion(
        `<p hidden data-stimeo--combobox-target="empty">No fruit matches.</p>`,
      );
      typeInto(host, "zz");
      emptyRegion(host).remove();
      await tick();
      const late = document.createElement("p");
      late.hidden = true;
      late.setAttribute("data-stimeo--combobox-target", "empty");
      host.appendChild(late);
      await tick();

      expect(late.hidden).toBe(false);
    });
  });
});

/** Returns a Rails-rendered option with a stable, document-unique ID. */
const option = (id: string, name = "Alice Smith") =>
  `<li id="assignee-${id}" role="option" data-value="${id}">${name}</li>`;

describe("ComboboxController remote association", () => {
  const sourceAttribute = "data-stimeo--combobox-source-url-value";
  let application: Application;
  /** What the server renders inside the form. */
  let authored: string;
  let form: HTMLFormElement;
  let host: HTMLElement;
  let input: HTMLInputElement;
  let field: HTMLInputElement;
  let list: HTMLElement;
  let status: HTMLElement;
  let retry: HTMLButtonElement;
  const requests: ((response: Response) => void)[] = [];
  const fetchOptions = vi.fn(
    (_url: URL, _options: RequestInit) =>
      new Promise<Response>((resolve) => requests.push(resolve)),
  );

  beforeEach(async () => {
    requests.length = 0;
    fetchOptions.mockClear();
    vi.stubGlobal("fetch", fetchOptions);
    authored = `
        <div data-controller="stimeo--combobox" data-stimeo--combobox-source-url-value="/assignees?scope=task">
          <input id="query" role="combobox" aria-controls="choices" aria-expanded="false"
                 aria-autocomplete="list" aria-label="Assignee" value="Alice Smith"
                 data-stimeo--combobox-target="input"
                 data-action="input->stimeo--combobox#filter focus->stimeo--combobox#open
                              keydown->stimeo--combobox#onKeydown">
          <input id="assignee-id" type="text" hidden name="assignee_id" value="42"
                 data-stimeo--combobox-target="field">
          <ul id="choices" role="listbox" aria-label="Assignees" hidden
              data-stimeo--combobox-target="list" data-action="click->stimeo--combobox#select"></ul>
          <p id="status" role="status" data-stimeo--combobox-target="status"></p>
          <button type="button" hidden data-stimeo--combobox-target="retry"
                  data-action="click->stimeo--combobox#retry">Retry</button>
        </div>`;
    document.body.innerHTML = `<form>${authored}</form>`;
    form = document.querySelector("form") as HTMLFormElement;
    host = form.querySelector("[data-controller]") as HTMLElement;
    input = document.querySelector("#query") as HTMLInputElement;
    field = document.querySelector("#assignee-id") as HTMLInputElement;
    list = document.querySelector("#choices") as HTMLElement;
    status = document.querySelector("#status") as HTMLElement;
    retry = document.querySelector("button") as HTMLButtonElement;
    application = Application.start();
    application.register("stimeo--combobox", ComboboxController);
    await tick();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function type(value: string, isComposing = false): void {
    input.value = value;
    input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing }));
  }

  async function answer(index: number, html: string, code = 200): Promise<void> {
    const resolve = requests[index];
    if (!resolve) throw new Error(`No request ${index}`);
    resolve(new Response(html, { status: code }));
    await vi.advanceTimersByTimeAsync(0);
  }

  const startSearch = () => vi.advanceTimersByTimeAsync(150);
  const submitted = () => new FormData(form).get("assignee_id");
  const signal = (index: number) => fetchOptions.mock.calls[index]?.[1].signal;

  it.each(["neither", "input", "field"] as const)(
    "requires both fields to commit a clicked remote result when %s is removed",
    async (removed) => {
      const changes = vi.fn();
      const selected = vi.fn();
      field.addEventListener("change", changes);
      host.addEventListener("stimeo--combobox:selected", selected);
      input.focus();
      await startSearch();
      await answer(0, option("57", "Someone Else"));
      if (removed !== "neither") {
        ({ input, field })[removed].remove();
      }
      await vi.advanceTimersByTimeAsync(0);
      const result = query("#assignee-57", list);
      expect(list.hidden).toBe(false);
      expect(result.hidden).toBe(false);
      result.click();

      const accepted = removed === "neither";
      expect(input.value).toBe(accepted ? "Someone Else" : "Alice Smith");
      expect(field.value).toBe(accepted ? "57" : "42");
      expect(changes).toHaveBeenCalledTimes(accepted ? 1 : 0);
      expect(selected).toHaveBeenCalledTimes(accepted ? 1 : 0);
    },
  );

  it("keeps the saved pair when a result omits its ID and commits a same-name ID through the field", async () => {
    const changes = vi.fn();
    field.addEventListener("change", changes);
    input.focus();
    await startSearch();
    expect(fetchOptions.mock.calls[0]?.[0].search).toBe("?scope=task&q=");
    await answer(0, option("57"));
    expect(submitted()).toBe("42");
    expect(input.value).toBe("Alice Smith");
    expect(changes).not.toHaveBeenCalled();

    pressKey(input, "ArrowDown");
    expect(submitted()).toBe("42");
    expect(changes).not.toHaveBeenCalled();
    pressKey(input, "Enter");
    expect(submitted()).toBe("57");
    expect(input.value).toBe("Alice Smith");
    expect(changes).toHaveBeenCalledTimes(1);
    pressKey(input, "ArrowDown");
    pressKey(input, "Enter");
    expect(submitted()).toBe("57");
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it("ignores an older answer during the next query's debounce, before the next fetch starts", async () => {
    type("alice@example.test");
    expect(submitted()).toBe("");
    await startSearch();
    type("alias");
    expect(fetchOptions.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    await answer(0, option("42", "Old answer"));
    await vi.advanceTimersByTimeAsync(149);
    expect(fetchOptions).toHaveBeenCalledTimes(1);
    expect(list.childElementCount).toBe(0);
    pressKey(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    expect(submitted()).toBe("");
    await vi.advanceTimersByTimeAsync(1);
    await answer(1, option("57"));
    expect(list.textContent).toBe("Alice Smith");
    expect(submitted()).toBe("");
    pressKey(input, "Escape");
    pressKey(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe("assignee-57");
    pressKey(input, "Enter");
    expect(submitted()).toBe("57");
    expect(input.value).toBe("Alice Smith");
    expect(new FormData(form).has("query")).toBe(false);
  });

  it("ignores an old response after the latest options are already visible", async () => {
    type("old");
    await startSearch();
    type("new");
    await startSearch();
    await answer(1, option("57"));
    await answer(0, option("42", "Old answer"));
    expect(list.textContent).toBe("Alice Smith");
    pressKey(input, "ArrowDown");
    expect(submitted()).toBe("");
    pressKey(input, "Enter");
    expect(submitted()).toBe("57");
  });

  it("starts only the last request in a burst of edits", async () => {
    type("fir");
    await vi.advanceTimersByTimeAsync(149);
    type("final");
    await vi.advanceTimersByTimeAsync(149);
    expect(fetchOptions).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchOptions).toHaveBeenCalledTimes(1);
    expect(fetchOptions.mock.calls[0]?.[0].searchParams.get("q")).toBe("final");
  });

  it("distinguishes loading, no results and failure, then retries the same query", async () => {
    type("missing");
    expect(status.textContent).toBe("Searching…");
    await startSearch();
    await answer(0, "");
    expect(status.textContent).toBe("No results.");
    expect(retry.hidden).toBe(true);
    type("alias");
    await startSearch();
    await answer(1, "", 503);
    expect(status.textContent).toBe("Search failed. Try again.");
    expect(retry.hidden).toBe(false);
    retry.click();
    expect(document.activeElement).toBe(input);
    expect(fetchOptions.mock.calls[2]?.[0].searchParams.get("q")).toBe("alias");
    await answer(2, option("57"));
    expect(status.textContent).toBe("1 found.");
    expect(retry.hidden).toBe(true);
    list.querySelector("li")?.click();
    expect(submitted()).toBe("57");
  });

  it("does not search or select draft IME text and searches the confirmed value once", async () => {
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    type("あり", true);
    pressKey(input, "Enter");
    expect(fetchOptions).not.toHaveBeenCalled();
    expect(submitted()).toBe("");
    input.value = "アリス";
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    type("アリス");
    await startSearch();
    expect(fetchOptions).toHaveBeenCalledTimes(1);
    expect(fetchOptions.mock.calls[0]?.[0].searchParams.get("q")).toBe("アリス");
    await answer(0, option("57"));
    expect(list.textContent).toBe("Alice Smith");
  });

  it("aborts the previous list's request and uses the replacement list without changing the ID", async () => {
    input.focus();
    await startSearch();
    const replacement = list.cloneNode() as HTMLElement;
    list.replaceWith(replacement);
    await startSearch();
    expect(fetchOptions.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    await answer(0, option("42", "Old result"));
    await answer(1, option("57", "New result"));
    expect(list.childElementCount).toBe(0);
    expect(replacement.textContent).toBe("New result");
    expect(submitted()).toBe("42");
  });

  it("uses a newly declared source while open", async () => {
    input.focus();
    await startSearch();
    input.parentElement?.setAttribute("data-stimeo--combobox-source-url-value", "/other");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchOptions.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    await startSearch();
    expect(fetchOptions.mock.calls[1]?.[0].pathname).toBe("/other");
    await answer(0, option("42", "Old source"));
    await answer(1, option("57", "New source"));
    expect(list.textContent).toBe("New source");
    expect(submitted()).toBe("42");
  });

  describe("across a Turbo morph", () => {
    /** Morphs the form into what the server renders for it, which has no results in the list. */
    const refresh = async (label = "Alice Smith", id = "42", query = "query") => {
      const rendered = document.createElement("form");
      rendered.innerHTML = authored
        .replace('id="query"', `id="${query}"`)
        .replace('value="Alice Smith"', `value="${label}"`)
        .replace('value="42"', `value="${id}"`);
      morphElement(form, rendered);
      await vi.advanceTimersByTimeAsync(0);
    };
    const active = () => input.getAttribute("aria-activedescendant");
    const results = option("57") + option("58", "Alice Jones");

    it("keeps the results, the active option and the query without another request", async () => {
      input.focus();
      type("ali");
      expect(submitted()).toBe("");
      await startSearch();
      await answer(0, results);
      pressKey(input, "ArrowDown");
      pressKey(input, "ArrowDown");
      const shown = [...list.children];
      expect([active(), status.textContent]).toEqual(["assignee-58", "2 found."]);

      await refresh();
      await startSearch();
      expect([...list.children]).toEqual(shown);
      expect(list.hidden).toBe(false);
      expect([active(), status.textContent]).toEqual(["assignee-58", "2 found."]);
      expect([input.value, submitted()]).toEqual(["ali", ""]);
      expect(shown.map((each) => each.getAttribute("aria-selected"))).toEqual(["false", "true"]);
      expect(fetchOptions).toHaveBeenCalledTimes(1);

      pressKey(input, "Enter");
      expect([input.value, submitted()]).toEqual(["Alice Jones", "58"]);
      await refresh();
      expect([input.value, submitted()]).toEqual(["Alice Smith", "42"]);
      type("Alice Smith");
      expect(submitted()).toBe("42");
    });

    it("leaves results alone that the morph leaves alone", async () => {
      input.focus();
      await startSearch();
      await answer(0, results);
      const replace = vi.spyOn(list, "replaceChildren");
      host.dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(0);
      expect(replace).not.toHaveBeenCalled();
      expect(list.childElementCount).toBe(2);
    });

    it("goes on with the search that is loading", async () => {
      input.focus();
      type("ali");
      await startSearch();
      await refresh();
      expect(signal(0)?.aborted).toBe(false);
      expect(status.textContent).toBe("Searching…");
      await answer(0, results);
      expect(list.childElementCount).toBe(2);
      expect(fetchOptions).toHaveBeenCalledTimes(1);
    });

    it("searches again where the server renders another choice than the query's", async () => {
      input.focus();
      type("ali");
      await startSearch();
      await answer(0, results);
      form.dispatchEvent(new CustomEvent("turbo:submit-start", { bubbles: true }));
      await refresh("Bob Brown", "72");
      expect([input.value, submitted(), list.childElementCount]).toEqual(["Bob Brown", "72", 0]);
      await startSearch();
      expect(fetchOptions.mock.calls[1]?.[0].searchParams.get("q")).toBe("");
      type("Bob Brown");
      expect(submitted()).toBe("72");
    });

    it("closes and drops the results where the input is another item's", async () => {
      input.focus();
      await startSearch();
      await answer(0, results);
      pressKey(input, "ArrowDown");
      await refresh("Bob Brown", "72", "query-2");
      const next = document.querySelector("#query-2") as HTMLInputElement;
      expect(next.getAttribute("aria-expanded")).toBe("false");
      expect([list.hidden, list.childElementCount]).toEqual([true, 0]);
      pressKey(next, "Enter");
      expect([next.value, submitted()]).toEqual(["Bob Brown", "72"]);
      expect(fetchOptions).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ["is loading", false],
    ["found its results", true],
  ])("goes on with a search that %s as the combobox moves within the page", async (_, isReady) => {
    input.focus();
    type("ali");
    await startSearch();
    const results = option("57") + option("58", "Alice Jones");
    if (isReady) await answer(0, results);
    const container = document.createElement("section");
    host.replaceWith(container);
    container.append(host);
    await startSearch();
    if (!isReady) await answer(0, results);

    expect(signal(0)?.aborted).toBe(false);
    expect([list.hidden, list.childElementCount, status.textContent]).toEqual([
      false,
      2,
      "2 found.",
    ]);
    expect(fetchOptions).toHaveBeenCalledTimes(1);
  });

  it("drops a pending search after reset and restores the form's initial pair", async () => {
    input.focus();
    await startSearch();
    type("later");
    await startSearch();
    form.reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchOptions.mock.calls[1]?.[1].signal?.aborted).toBe(true);
    await answer(1, option("57"));
    expect(submitted()).toBe("42");
    expect(input.value).toBe("Alice Smith");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(list.childElementCount).toBe(0);
  });

  it("does not place a duplicate-ID response in the result list", async () => {
    type("alias");
    await startSearch();
    await answer(0, option("57") + option("57", "Other person"));
    expect(status.textContent).toBe("Search failed. Try again.");
    expect(list.childElementCount).toBe(0);
    expect(submitted()).toBe("");
  });

  it("replaces the saved pair on a retained morph without requiring the targets to reconnect", async () => {
    input.focus();
    await startSearch();
    await answer(0, option("57"));
    input.value = "New saved name";
    field.value = "72";
    input.setAttribute("aria-expanded", "false");
    list.dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(status.textContent).toBe("1 found.");
    type("New saved name");
    expect(submitted()).toBe("72");
    await startSearch();
    expect(fetchOptions).toHaveBeenCalledTimes(1);
  });

  it("cancels a closed remote request on source removal and retains the new local state", async () => {
    type("original query");
    await startSearch();
    pressKey(input, "Escape");
    host.removeAttribute(sourceAttribute);
    await vi.advanceTimersByTimeAsync(0);
    expect(signal(0)?.aborted).toBe(true);
    await answer(0, option("57"));
    expect(list.childElementCount).toBe(0);

    status.textContent = "Page-owned status";
    for (const name of ["loading", "results", "empty", "error"]) {
      host.setAttribute(`data-stimeo--combobox-${name}-message-value`, "Authored copy");
    }
    input.dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(status.textContent).toBe("Page-owned status");
    expect(fetchOptions).toHaveBeenCalledTimes(1);
  });

  it("drops ready options and failure UI when switching off the remote source", async () => {
    input.focus();
    await startSearch();
    await answer(0, option("57"));
    host.removeAttribute(sourceAttribute);
    await vi.advanceTimersByTimeAsync(0);
    expect(list.childElementCount).toBe(0);
    expect(status.textContent).toBe("");

    input.value = "Saved in the form";
    field.value = "62";
    host.setAttribute(sourceAttribute, "/second-source");
    await vi.advanceTimersByTimeAsync(0);
    type("Saved in the form");
    expect(submitted()).toBe("62");
    await startSearch();
    expect(fetchOptions.mock.calls[1]?.[0].pathname).toBe("/second-source");
    await answer(1, "", 503);
    expect(retry.hidden).toBe(false);
    host.removeAttribute(sourceAttribute);
    await vi.advanceTimersByTimeAsync(0);
    expect(retry.hidden).toBe(true);
    expect(status.textContent).toBe("");
  });

  it("aborts the removed field's in-flight search and loads when the replacement arrives", async () => {
    input.focus();
    await startSearch();
    field.remove();
    await vi.advanceTimersByTimeAsync(0);
    expect(signal(0)?.aborted).toBe(true);
    expect(status.textContent).toBe("");
    await answer(0, option("57", "Before the replacement"));
    expect(list.childElementCount).toBe(0);

    field.value = "62";
    input.value = "Replacement assignee";
    host.append(field);
    await startSearch();
    expect(fetchOptions).toHaveBeenCalledTimes(2);
    type("Replacement assignee");
    expect(submitted()).toBe("62");
    await answer(1, option("57", "Current option"));
    expect(list.textContent).toBe("Current option");
  });

  describe("with another target beside the one in use", () => {
    const token = "data-stimeo--combobox-target";
    /** Every ID the form submits, one for each field in it. */
    const allSubmitted = () => new FormData(form).getAll("assignee_id");
    const settles = () => vi.advanceTimersByTimeAsync(0);
    /** Searches by typing, and moves to the option the answer carries. */
    const reachOption = async () => {
      type("alias");
      await startSearch();
      await answer(0, option("57"));
      pressKey(input, "ArrowDown");
      expect(input.getAttribute("aria-activedescendant")).toBe("assignee-57");
    };
    const twin = <T extends HTMLElement>(element: T) => {
      const copy = element.cloneNode() as T;
      copy.id = `twin-${element.id}`;
      return copy;
    };

    it("submits the new ID through a field that has just been put ahead, and the one behind", async () => {
      field.after(twin(field));
      field.value = "42";
      await settles();
      await reachOption();
      const ahead = twin(field);
      ahead.value = "42";

      field.before(ahead);
      pressKey(input, "Enter");

      expect(ahead.value).toBe("57");
      expect(field.value).toBe("57");
    });

    it("clears the ID in every field it wrote when the label is edited", async () => {
      await reachOption();
      pressKey(input, "Enter");
      const ahead = twin(field);
      ahead.value = "57";
      field.before(ahead);

      type("bob");

      expect(allSubmitted()).toEqual(["", ""]);
    });

    it.each(["field", "input", "list"] as const)(
      "takes a choice made while the attribute of its %s is away and another one stands first",
      async (name) => {
        const held = { field, input, list }[name];
        const behind = twin(held);
        held.after(behind);
        await settles();
        await reachOption();
        const commits = vi.fn();
        const chosen = vi.fn();
        form.addEventListener("change", commits);
        host.addEventListener("stimeo--combobox:selected", chosen);

        withoutAttribute(held, token, () => pressKey(input, "Enter"));
        await settles();

        expect(field.value).toBe("57");
        expect(input.value).toBe("Alice Smith");
        expect(list.hidden).toBe(true);
        expect(commits).toHaveBeenCalledTimes(1);
        expect(chosen).toHaveBeenCalledTimes(1);
      },
    );

    it.each(["field", "input"] as const)(
      "keeps a failed search open to a retry while the attribute of its %s is away",
      async (name) => {
        const held = { field, input }[name];
        const behind = twin(held);
        held.after(behind);
        behind.value = name === "input" ? "alias" : "";
        await settles();
        input.focus();
        type("alias");
        await startSearch();
        await answer(0, "", 503);
        const shown: { withdrawn: HTMLElement["hidden"]; retried: number } = {
          withdrawn: true,
          retried: 0,
        };

        withoutAttribute(held, token, () => {
          pressKey(input, "Tab");
          shown.withdrawn = retry.hidden;
          retry.click();
          shown.retried = fetchOptions.mock.calls.length;
        });

        expect(shown).toEqual({ withdrawn: false, retried: 2 });
      },
    );

    it.each(["field", "input", "list"] as const)(
      "searches again once another %s has taken the place of the one searched for",
      async (name) => {
        const held = { field, input, list }[name];
        await reachOption();
        const ahead = twin(held);

        held.before(ahead);
        await settles();
        await startSearch();

        expect(fetchOptions).toHaveBeenCalledTimes(2);
      },
    );
  });

  it("adopts a replacement input's saved label while the field and list stay in place", async () => {
    const replacement = input.cloneNode() as HTMLInputElement;
    replacement.value = "Replacement assignee";
    field.value = "62";
    input.replaceWith(replacement);
    input = replacement;
    await vi.advanceTimersByTimeAsync(0);
    type("Replacement assignee");
    expect(submitted()).toBe("62");
    await startSearch();
    expect(fetchOptions.mock.calls[0]?.[0].searchParams.get("q")).toBe("");
  });

  it("releases both a pending debounce and an in-flight request on separate detachments", async () => {
    type("waiting for debounce");
    const withDebounce = vi.getTimerCount();
    host.remove();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBeLessThan(withDebounce);
    await startSearch();
    expect(fetchOptions).not.toHaveBeenCalled();
    form.append(host);
    await vi.advanceTimersByTimeAsync(0);
    type("in flight");
    await startSearch();
    host.remove();
    await vi.advanceTimersByTimeAsync(0);
    expect(signal(0)?.aborted).toBe(true);
    await answer(0, option("57"));
    expect(list.childElementCount).toBe(0);
  });

  it("updates the active live message when each of its values changes", async () => {
    async function changeMessage(name: string, message: string): Promise<void> {
      host.setAttribute(`data-stimeo--combobox-${name}-message-value`, message);
      await vi.advanceTimersByTimeAsync(0);
    }

    type("alice");
    await changeMessage("loading", "Looking up people…");
    expect(status.textContent).toBe("Looking up people…");
    await startSearch();
    await answer(0, option("57"));
    await changeMessage("results", "Matches: {count}");
    expect(status.textContent).toBe("Matches: 1");
    type("absent");
    await startSearch();
    await answer(1, "");
    await changeMessage("empty", "No matching people");
    expect(status.textContent).toBe("No matching people");
    type("unavailable");
    await startSearch();
    await answer(2, "", 503);
    await changeMessage("error", "Unavailable. Try again.");
    expect(status.textContent).toBe("Unavailable. Try again.");
  });

  it("clears a highlighted choice and status as soon as a different IME draft arrives", async () => {
    input.focus();
    await startSearch();
    await answer(0, option("57"));
    pressKey(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe("assignee-57");
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    type("あ", true);
    expect(submitted()).toBe("");
    expect(signal(0)?.aborted).toBe(true);
    expect(status.textContent).toBe("");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    await startSearch();
    expect(fetchOptions).toHaveBeenCalledTimes(1);
  });

  it.each(["readonly", "disabled"])("does not open or search a %s input", async (attribute) => {
    input.setAttribute(attribute, "");
    const combobox = application.getControllerForElementAndIdentifier(host, "stimeo--combobox");
    expect(combobox).toBeInstanceOf(ComboboxController);
    (combobox as ComboboxController).open();
    expect(list.hidden).toBe(true);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    await startSearch();
    expect(fetchOptions).not.toHaveBeenCalled();
  });

  it("reopens a dismissed error without a focus action and starts retry immediately", async () => {
    input.setAttribute(
      "data-action",
      "input->stimeo--combobox#filter keydown->stimeo--combobox#onKeydown",
    );
    await vi.advanceTimersByTimeAsync(0);
    retry.click();
    expect(list.hidden).toBe(true);
    expect(fetchOptions).not.toHaveBeenCalled();
    type("alias");
    await startSearch();
    await answer(0, "", 503);
    pressKey(input, "Tab");
    expect(list.hidden).toBe(true);
    expect(retry.hidden).toBe(false);
    retry.focus();
    retry.click();
    expect(document.activeElement).toBe(input);
    expect(list.hidden).toBe(false);
    expect(status.textContent).toBe("Searching…");
    expect(retry.hidden).toBe(true);
    expect(fetchOptions).toHaveBeenCalledTimes(2);
  });

  describe("the retry button with focus", () => {
    const fail = async () => {
      input.focus();
      type("alias");
      await startSearch();
      await answer(0, "", 503);
      pressKey(input, "Tab");
      retry.focus();
      expect([retry.hidden, list.hidden]).toEqual([false, true]);
    };
    const ask = (address: string) => () => host.setAttribute(sourceAttribute, address);

    it.each([
      ["another address", ask("/second-source"), () => input],
      ["no address", () => host.removeAttribute(sourceAttribute), () => input],
      ["no query field", () => input.remove(), () => host],
      [
        "another address and a query field out of use",
        () => {
          input.disabled = true;
          ask("/second-source")();
        },
        () => host,
      ],
    ])("hands it on before it hides, with %s", async (_, change, destination) => {
      await fail();
      const observed: HTMLElement["hidden"][] = [];
      const next = destination();
      next.addEventListener("focus", () => observed.push(retry.hidden));

      change();
      await startSearch();

      expect(observed).toEqual([false]);
      expect(document.activeElement).toBe(next);
      expect([retry.hidden, list.hidden]).toEqual([true, true]);
      expect(fetchOptions).toHaveBeenCalledTimes(1);
      expect(host.getAttribute("tabindex")).toBe(next === host ? "-1" : null);
      next.blur();
      expect(host.hasAttribute("tabindex")).toBe(false);
    });

    it("hands it on to the query field the page empties, which searches again", async () => {
      await fail();

      type("");
      await startSearch();

      expect(document.activeElement).toBe(input);
      expect([retry.hidden, list.hidden]).toEqual([true, false]);
      expect(fetchOptions).toHaveBeenCalledTimes(2);
    });

    it("keeps it while the search stays failed", async () => {
      await fail();

      host.setAttribute("data-stimeo--combobox-error-message-value", "No answer");
      await vi.advanceTimersByTimeAsync(0);

      expect(status.textContent).toBe("No answer");
      expect(retry.hidden).toBe(false);
      expect(document.activeElement).toBe(retry);
    });

    it("keeps it as the combobox moves within the page, which says nothing again", async () => {
      await fail();
      const said = new MutationObserver(() => {});
      const wrapper = document.createElement("section");
      form.append(wrapper);

      wrapper.append(host);
      retry.focus();
      said.observe(status, { childList: true });
      await vi.advanceTimersByTimeAsync(0);

      expect(retry.hidden).toBe(false);
      expect(document.activeElement).toBe(retry);
      expect(said.takeRecords()).toEqual([]);
      said.disconnect();
    });

    it("leaves focus the user has elsewhere", async () => {
      await fail();
      const elsewhere = document.createElement("button");
      document.body.append(elsewhere);
      elsewhere.focus();

      ask("/second-source")();
      await startSearch();

      expect(retry.hidden).toBe(true);
      expect(document.activeElement).toBe(elsewhere);
    });
  });

  it.each([
    ["the name chosen before, which has none", "Bob Jones", ""],
    ["the name it brought back", "Alice Smith", "42"],
  ])("after a choice, a query and a reset, submits the ID of %s", async (_, name, id) => {
    input.focus();
    await startSearch();
    await answer(0, option("57", "Bob Jones"));
    list.querySelector("li")?.click();
    expect(submitted()).toBe("57");
    type("Bob Jones x");
    form.reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(input);
    expect([input.value, submitted()]).toEqual(["Alice Smith", "42"]);
    type(name);
    expect(submitted()).toBe(id);
  });

  it("preserves a saved pair on unrelated or cancelled resets and adopts a restored pair", async () => {
    const other = document.createElement("form");
    document.body.append(other);
    input.focus();
    await startSearch();
    await answer(0, option("57", "Second assignee"));
    list.querySelector("li")?.click();
    pressKey(input, "ArrowDown");
    other.reset();
    form.addEventListener("reset", (event) => event.preventDefault(), { once: true });
    form.dispatchEvent(new Event("reset", { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(submitted()).toBe("57");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    form.reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(input.value).toBe("Alice Smith");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    type("Alice Smith");
    expect(submitted()).toBe("42");
  });

  it.each([
    ["42", "42"],
    ["", ""],
    [null, ""],
  ])(
    "takes a choice back out of a hidden field on a reset, down to the value %j",
    async (value, id) => {
      field.type = "hidden";
      if (value === null) field.removeAttribute("value");
      else field.value = value;
      input.focus();
      await startSearch();
      await answer(0, option("57", "Second assignee"));
      list.querySelector("li")?.click();
      expect([input.value, submitted()]).toEqual(["Second assignee", "57"]);
      form.reset();
      await vi.advanceTimersByTimeAsync(0);
      expect([input.value, submitted()]).toEqual(["Alice Smith", id]);
      expect(field.getAttribute("value")).toBe(value);
    },
  );

  it("reports malformed top-level text and leaves a newer successful request on a late HTTP error", async () => {
    type("invalid fragment");
    await startSearch();
    await answer(0, `Unexpected text ${option("57")}`);
    expect(status.textContent).toBe("Search failed. Try again.");
    expect(list.childElementCount).toBe(0);

    type("older failure");
    await startSearch();
    type("latest result");
    await startSearch();
    await answer(2, option("62"));
    await answer(1, "", 503);
    expect(status.textContent).toBe("1 found.");
    expect(retry.hidden).toBe(true);
    expect(list.firstElementChild?.id).toBe("assignee-62");
  });

  it("reports a rejected fetch and applies a successful retry", async () => {
    fetchOptions.mockRejectedValueOnce(new TypeError("Network unavailable"));
    type("alias");
    await startSearch();
    expect(status.textContent).toBe("Search failed. Try again.");
    expect(retry.hidden).toBe(false);
    retry.click();
    await answer(0, option("57"));
    expect(status.textContent).toBe("1 found.");
    expect(retry.hidden).toBe(true);
  });

  it("removes old candidates immediately and only commits current, visible results", async () => {
    type("first");
    await startSearch();
    await answer(0, option("57"));
    const first = list.firstElementChild as HTMLElement;
    first.hidden = true;
    first.click();
    expect(submitted()).toBe("");
    first.hidden = false;
    input.value = "Changed by the page before an input event";
    first.click();
    pressKey(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    expect(submitted()).toBe("");

    type("latest");
    expect(list.childElementCount).toBe(0);
    list.insertAdjacentHTML(
      "afterbegin",
      option("80").replace("role=", 'data-stimeo--combobox-target="option" role='),
    );
    pressKey(input, "ArrowDown");
    (list.firstElementChild as HTMLElement).click();
    expect(submitted()).toBe("");
    await startSearch();
    await answer(1, option("62"));
    (list.firstElementChild as HTMLElement).click();
    expect(submitted()).toBe("62");
  });
});
