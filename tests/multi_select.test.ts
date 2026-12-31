import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnouncerController } from "../src/controllers/announcer_controller";
import { MultiSelectController } from "../src/controllers/multi_select_controller";
import { StateRegions } from "../src/utils/state_regions";
import { expectNoA11yViolations } from "./helpers/a11y";
import { byId } from "./helpers/dom";
import { captureFieldCommits } from "./helpers/field_commits";
import { option as optionOf } from "./helpers/former_first";
import { composeDraft } from "./helpers/ime";
import { keyEvent, press as pressKey, typeKey } from "./helpers/keyboard";
import { leaseHost } from "./helpers/lease_host";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";

const option = (value: string, label: string) => `
  <li id="ms-${value}" role="option" aria-selected="false" data-value="${value}"
      data-stimeo--multi-select-target="option"
      data-action="click->stimeo--multi-select#toggleOption">${label}</li>`;

const markup = (attrs = "") => `
  <div data-controller="stimeo--multi-select" ${attrs}>
    <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
    <input type="text" role="combobox" aria-expanded="false" aria-autocomplete="list"
           aria-controls="ms-list" aria-label="Fruits"
           data-stimeo--multi-select-target="input"
           data-action="input->stimeo--multi-select#filter
                        keydown->stimeo--multi-select#onKeydown
                        focus->stimeo--multi-select#open" />
    <ul id="ms-list" role="listbox" aria-multiselectable="true" aria-label="Options" hidden
        data-stimeo--multi-select-target="list">
      ${option("apple", "Apple")}
      ${option("banana", "Banana")}
      ${option("cherry", "Cherry")}
    </ul>
    <template data-stimeo--multi-select-target="tagTemplate">
      <li data-stimeo--multi-select-target="tag">
        <span data-stimeo--multi-select-target="label"></span>
        <button type="button" tabindex="-1" aria-label="Remove {label}"
                data-stimeo--multi-select-target="remove">×</button>
      </li>
    </template>
  </div>`;

/** Markup variant with a `fields` target, for the hidden-input mirroring tests. */
const markupWithFields = (attrs = "", preselected = "") => `
  <div data-controller="stimeo--multi-select" ${attrs}>
    <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
    <input type="text" role="combobox" aria-expanded="false" aria-autocomplete="list"
           aria-controls="ms-list2" aria-label="Fruits"
           data-stimeo--multi-select-target="input"
           data-action="input->stimeo--multi-select#filter
                        keydown->stimeo--multi-select#onKeydown
                        focus->stimeo--multi-select#open" />
    <ul id="ms-list2" role="listbox" aria-multiselectable="true" aria-label="Options" hidden
        data-stimeo--multi-select-target="list">
      <li id="ms2-apple" role="option" aria-selected="${preselected.includes("apple")}"
          data-value="apple" data-stimeo--multi-select-target="option"
          data-action="click->stimeo--multi-select#toggleOption">Apple</li>
      <li id="ms2-banana" role="option" aria-selected="${preselected.includes("banana")}"
          data-value="banana" data-stimeo--multi-select-target="option"
          data-action="click->stimeo--multi-select#toggleOption">Banana</li>
    </ul>
    <div data-stimeo--multi-select-target="fields"></div>
    <template data-stimeo--multi-select-target="tagTemplate">
      <li data-stimeo--multi-select-target="tag">
        <span data-stimeo--multi-select-target="label"></span>
        <button type="button" tabindex="-1" aria-label="Remove {label}"
                data-stimeo--multi-select-target="remove">×</button>
      </li>
    </template>
  </div>`;

/**
 * Behavioral tests for {@link MultiSelectController}: substring filtering with
 * activedescendant roving, multi toggle (`aria-selected` + chips), the `max`
 * cap, chip removal/Backspace, focus management, dismissal, and the
 * `change`/`filter` events.
 */
describe("MultiSelectController", () => {
  let application: Application;
  let announcements: Array<{ message: string; assertive: boolean }>;

  const onAnnouncement = (event: Event) => {
    announcements.push((event as CustomEvent).detail);
  };

  beforeEach(() => {
    announcements = [];
    window.addEventListener("stimeo--announcer:announce", onAnnouncement);
  });

  const mount = async (attrs = "") => {
    document.body.innerHTML = markup(attrs);
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
  };

  const mountFields = async (attrs = "", preselected = "") => {
    document.body.innerHTML = markupWithFields(attrs, preselected);
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
  };

  const fields = () =>
    Array.from(
      document.querySelectorAll<HTMLInputElement>(
        "[data-stimeo--multi-select-target='fields'] input",
      ),
    );

  afterEach(() => {
    window.removeEventListener("stimeo--announcer:announce", onAnnouncement);
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--multi-select']") as HTMLElement;
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--multi-select",
    ) as MultiSelectController;
  const input = () =>
    document.querySelector<HTMLInputElement>(
      "[data-stimeo--multi-select-target='input']",
    ) as HTMLInputElement;
  const list = () =>
    document.querySelector<HTMLElement>("[data-stimeo--multi-select-target='list']") as HTMLElement;
  const options = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-stimeo--multi-select-target='option']"),
    );
  const tags = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-stimeo--multi-select-target='tag']"));
  const buttons = () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        "[data-stimeo--multi-select-target='tags'] button",
      ),
    );
  const selected = () => options().map((o) => o.getAttribute("aria-selected"));

  it("retains a chip name without rewriting it when a morph keeps its label", async () => {
    await mountFields("", "apple");
    const button = buttons()[0];
    if (!button) throw new Error("Missing chip button");
    expect(button.getAttribute("aria-label")).toBe("Remove Apple");
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(button, { attributes: true, attributeFilter: ["aria-label"] });
    try {
      root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
      await tick();
      records.push(...observer.takeRecords());
      expect(records).toHaveLength(0);
      expect(buttons()[0]).toBe(button);

      const option = document.getElementById("ms2-apple");
      if (!option) throw new Error("Missing selected option");
      option.textContent = "Green Apple";
      root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
      await tick();
      records.push(...observer.takeRecords());
      expect(button.getAttribute("aria-label")).toBe("Remove Green Apple");
      expect(records).toHaveLength(1);
      expect(buttons()[0]).toBe(button);
    } finally {
      observer.disconnect();
    }
  });
  const active = () => input().getAttribute("aria-activedescendant");
  const filterTo = (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event("input", { bubbles: true }));
  };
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

  it("keeps an authored hidden value through matching, nonmatching and cleared queries", async () => {
    document.body.innerHTML = markup().replace(
      'id="ms-apple"',
      'id="ms-apple" hidden="until-found"',
    );
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
    const apple = document.getElementById("ms-apple") as HTMLElement;

    for (const query of ["ap", "ban", ""]) {
      filterTo(query);
      expect(apple.getAttribute("hidden")).toBe("until-found");
    }
    expect(
      options()
        .slice(1)
        .every((option) => !option.hidden),
    ).toBe(true);
    expect(active()).toBe("ms-banana");
  });

  it("leaves page edits to a selected and filtered option when its target role ends", async () => {
    await mount();
    const apple = options()[0] as HTMLElement;
    apple.click();
    filterTo("ban");
    apple.setAttribute("aria-selected", "mixed");
    apple.setAttribute("hidden", "until-found");

    apple.removeAttribute("data-stimeo--multi-select-target");
    await tick();

    expect(apple.getAttribute("aria-selected")).toBe("mixed");
    expect(apple.getAttribute("hidden")).toBe("until-found");
    expect(apple.hasAttribute("data-stimeo--multi-select-aria-selected-lease")).toBe(false);
    expect(apple.hasAttribute("data-stimeo--multi-select-hidden-lease")).toBe(false);
  });

  it("writes selected state only when the value changes", async () => {
    await mount();
    const apple = options()[0] as HTMLElement;
    const unchanged = await attributeWrites(apple, ["aria-selected"], () =>
      root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true })),
    );
    expect(unchanged).toHaveLength(0);
    expect(apple.hasAttribute("data-stimeo--multi-select-aria-selected-lease")).toBe(false);

    const changed = await attributeWrites(apple, ["aria-selected"], () => apple.click());
    expect(changed).toHaveLength(1);
    expect(apple.getAttribute("aria-selected")).toBe("true");
  });

  it("keeps selected state and virtual focus when the same option moves inside the list", async () => {
    await mount();
    const apple = options()[0] as HTMLElement;
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown");
    apple.click();

    const writes = await attributeWrites(apple, ["aria-selected", "hidden"], () =>
      list().append(apple),
    );

    expect(writes).toHaveLength(0);
    expect(apple.getAttribute("aria-selected")).toBe("true");
    expect(apple.hasAttribute("data-active")).toBe(true);
    expect(active()).toBe(apple.id);
  });

  it("rejects nested-origin action events while accepting owned descendants", async () => {
    await mount();
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--multi-select']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--multi-select",
    ) as MultiSelectController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--multi-select-target='option']",
    )[1];
    if (!target) throw new Error("Missing target");

    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--multi-select");
    const inner = target.cloneNode(true) as HTMLElement;
    inner.removeAttribute("data-action");
    nested.append(inner);
    target.append(nested);
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--multi-select:change", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener("pointerup", (event) => instance.toggleOption(event));
    inner.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(0);
    nested.remove();
    const owned = document.createElement("span");
    target.append(owned);
    owned.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail.reason).toBe("user");
  });

  it("returns focus to the input after an option activation blocked by the selection cap", async () => {
    await mount('data-stimeo--multi-select-max-value="1"');
    options()[0]?.click();
    const inside = document.createElement("button");
    root().append(inside);
    inside.focus();
    options()[1]?.click();
    expect(document.activeElement).toBe(input());
    expect(options()[1]?.getAttribute("aria-selected")).toBe("false");
  });

  it.each([false, true])(
    "element API focus respects an inside caller and a subscriber's handoff (handoff=%s)",
    async (handoff) => {
      await mount();
      const element = document.querySelector<HTMLElement>(
        "[data-controller='stimeo--multi-select']",
      );
      if (!element) throw new Error("Missing controller root");
      const instance = application.getControllerForElementAndIdentifier(
        element,
        "stimeo--multi-select",
      ) as MultiSelectController;
      instance.open();
      const inside = document.createElement("button");
      element.append(inside);
      inside.focus();
      const outside = document.createElement("button");
      document.body.append(outside);
      if (handoff)
        element.addEventListener("stimeo--multi-select:change", () => outside.focus(), {
          once: true,
        });
      const target = instance.optionTargets[1];
      if (!target) throw new Error("Missing option");
      instance.toggleOption(target);
      expect(document.activeElement).toBe(handoff ? outside : input());
    },
  );

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
  ])("preserves action event modality %s", async (type, reason) => {
    await mount();
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--multi-select']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--multi-select",
    ) as MultiSelectController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--multi-select-target='option']",
    )[1];
    if (!target) throw new Error("Missing action target");

    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--multi-select:change", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener(type, (event) => instance.toggleOption(event), { once: true });
    target.dispatchEvent(new Event(type));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail.reason).toBe(reason);
  });

  it.each([false, true])(
    "accepts an owned element API source (descendant=%s) without stealing outside focus",
    async (descendant) => {
      await mount();
      const element = document.querySelector<HTMLElement>(
        "[data-controller='stimeo--multi-select']",
      );
      if (!element) throw new Error("Missing controller root");
      const instance = application.getControllerForElementAndIdentifier(
        element,
        "stimeo--multi-select",
      ) as MultiSelectController;
      const target = element.querySelectorAll<HTMLElement>(
        "[data-stimeo--multi-select-target='option']",
      )[1];
      if (!target) throw new Error("Missing action target");
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      const reports: CustomEvent[] = [];
      element.addEventListener("stimeo--multi-select:change", (event) =>
        reports.push(event as CustomEvent),
      );

      const child = document.createElement("span");
      target.append(child);
      const foreign = target.cloneNode(true) as HTMLElement;
      foreign.removeAttribute("data-action");
      const nested = document.createElement("div");
      nested.setAttribute("data-controller", "stimeo--multi-select");
      const nestedTarget = foreign.cloneNode(true) as HTMLElement;
      nested.append(nestedTarget);
      element.append(nested);
      const before = element.innerHTML;
      instance.toggleOption(foreign);
      document.body.append(foreign);
      instance.toggleOption(foreign);
      instance.toggleOption(nestedTarget);
      expect(element.innerHTML).toBe(before);
      expect(reports).toHaveLength(0);
      instance.toggleOption(descendant ? child : target);
      expect(target.getAttribute("aria-selected")).toBe("true");
      expect(reports).toHaveLength(1);
      expect(reports[0]?.detail.reason).toBe("api");
      expect(document.activeElement).toBe(outside);
    },
  );

  it.each([false, true])(
    "keeps the outer selection report when a field listener only reads or attempts a capped add (%s)",
    async (repeat) => {
      await mountFields(
        'data-stimeo--multi-select-name-value="fruit[]" data-stimeo--multi-select-max-value="1"',
      );
      const host = document.querySelector(
        '[data-controller="stimeo--multi-select"]',
      ) as HTMLElement;
      const seen: string[][] = [];
      host.addEventListener("stimeo--multi-select:change", (event) =>
        seen.push((event as CustomEvent).detail.values),
      );
      host.querySelector('[data-stimeo--multi-select-target="fields"]')?.addEventListener(
        "change",
        () => {
          expect(fields().map((field) => field.value)).toEqual(["apple"]);
          if (repeat) document.getElementById("ms2-banana")?.click();
        },
        { once: true },
      );
      document.getElementById("ms2-apple")?.click();
      expect(seen).toEqual([["apple"]]);
    },
  );

  it.each([1, 2])(
    "stops an older reconciliation after its first removed announcement is replaced (%s entries)",
    async (count) => {
      await mount(
        'data-stimeo--multi-select-announce-text-value="{label} added" data-stimeo--multi-select-announce-removed-text-value="{label} removed"',
      );
      options()[0]?.click();
      options()[1]?.click();
      announcements.length = 0;
      const reports: string[][] = [];
      root().addEventListener("stimeo--multi-select:reconcile", (event) =>
        reports.push((event as CustomEvent).detail.values),
      );
      let replaced = false;
      const replace = () => {
        if (replaced) return;
        replaced = true;
        options()[2]?.click();
      };
      window.addEventListener("stimeo--announcer:announce", replace);
      try {
        options()[0]?.setAttribute("aria-selected", "false");
        if (count === 2) options()[1]?.setAttribute("aria-selected", "false");
        controller().optionTargetConnected();
        await tick();
        expect(reports).toEqual([]);
        expect(announcements.map((item) => item.message)).toEqual([
          "Apple removed",
          "Cherry added",
        ]);
        expect(tags().some((tag) => tag.dataset.value === "cherry")).toBe(true);
      } finally {
        window.removeEventListener("stimeo--announcer:announce", replace);
      }
    },
  );

  it.each([1, 2])(
    "stops an older reconciliation after its first added announcement is replaced (%s entries)",
    async (count) => {
      await mount(
        'data-stimeo--multi-select-announce-text-value="{label} added" data-stimeo--multi-select-announce-removed-text-value="{label} removed"',
      );

      const reports: string[][] = [];
      root().addEventListener("stimeo--multi-select:reconcile", (event) =>
        reports.push((event as CustomEvent).detail.values),
      );
      let replaced = false;
      const replace = () => {
        if (replaced) return;
        replaced = true;
        options()[2]?.click();
      };
      window.addEventListener("stimeo--announcer:announce", replace);
      try {
        options()[0]?.setAttribute("aria-selected", "true");
        if (count === 2) options()[1]?.setAttribute("aria-selected", "true");
        controller().optionTargetConnected();
        await tick();
        expect(reports).toEqual([]);
        expect(announcements.map((item) => item.message)).toEqual(["Apple added", "Cherry added"]);
        expect(tags().some((tag) => tag.dataset.value === "cherry")).toBe(true);
      } finally {
        window.removeEventListener("stimeo--announcer:announce", replace);
      }
    },
  );

  it("stops pending reports after a replacement from a field listener", async () => {
    await mountFields('data-stimeo--multi-select-announce-text-value="{label} added"');
    const seen: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) =>
      seen.push((event as CustomEvent).detail.values),
    );
    let replaced = false;
    const replace = () => {
      if (replaced) return;
      replaced = true;
      options()[1]?.click();
    };
    root()
      .querySelector(`[data-stimeo--multi-select-target="fields"]`)
      ?.addEventListener("change", replace);
    try {
      options()[0]?.click();
      expect(seen).toEqual([["apple", "banana"]]);
      expect(announcements.map((item) => item.message)).toEqual(["Banana added"]);
    } finally {
      root()
        .querySelector(`[data-stimeo--multi-select-target="fields"]`)
        ?.removeEventListener("change", replace);
    }
  });

  it("stops pending reports after a replacement from an announcement listener", async () => {
    await mountFields('data-stimeo--multi-select-announce-text-value="{label} added"');
    const seen: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) =>
      seen.push((event as CustomEvent).detail.values),
    );
    let replaced = false;
    const replace = () => {
      if (replaced) return;
      replaced = true;
      options()[1]?.click();
    };
    window?.addEventListener("stimeo--announcer:announce", replace);
    try {
      options()[0]?.click();
      expect(seen).toEqual([["apple", "banana"]]);
      expect(announcements.map((item) => item.message)).toEqual(["Apple added", "Banana added"]);
    } finally {
      window?.removeEventListener("stimeo--announcer:announce", replace);
    }
  });

  it("omits reports superseded by a field listener", async () => {
    await mountFields('data-stimeo--multi-select-name-value="fruit[]"');
    const host = document.querySelector('[data-controller="stimeo--multi-select"]') as HTMLElement;
    const seen: string[][] = [];
    let replaced = false;
    host.addEventListener("stimeo--multi-select:change", (event) =>
      seen.push((event as CustomEvent).detail.values),
    );
    host.querySelector('[data-stimeo--multi-select-target="fields"]')?.addEventListener(
      "change",
      () => {
        if (replaced) return;
        replaced = true;
        document.getElementById("ms2-banana")?.click();
      },
      { once: true },
    );
    document.getElementById("ms2-apple")?.click();
    expect(seen).toEqual([["apple", "banana"]]);
  });

  it("includes an unreconciled page selection in a user's selection", async () => {
    await mountFields();
    const host = document.querySelector('[data-controller="stimeo--multi-select"]') as HTMLElement;
    const seen: string[][] = [];
    host.addEventListener("stimeo--multi-select:change", (event) =>
      seen.push((event as CustomEvent).detail.values),
    );
    document.getElementById("ms2-apple")?.setAttribute("aria-selected", "true");
    document.getElementById("ms2-banana")?.click();
    expect(seen).toEqual([["apple", "banana"]]);
  });

  it("does not report deselection that returns to the published selection", async () => {
    await mountFields();
    const host = document.querySelector('[data-controller="stimeo--multi-select"]') as HTMLElement;
    const seen: Event[] = [];
    host.addEventListener("stimeo--multi-select:change", (event) => seen.push(event));
    document.getElementById("ms2-apple")?.setAttribute("aria-selected", "true");
    document.getElementById("ms2-apple")?.click();
    expect(seen).toEqual([]);
  });

  it.each([
    ["rtl", "ltr", "ArrowRight", "ArrowLeft"],
    ["ltr", "rtl", "ArrowLeft", "ArrowRight"],
  ])(
    "uses the %s tags row when the root and focused controls are %s",
    async (direction, opposite, previous, next) => {
      await mount();
      options()[0]?.click();
      options()[1]?.click();
      const row = root().querySelector<HTMLElement>(
        "[data-stimeo--multi-select-target='tags']",
      ) as HTMLElement;
      row.style.direction = direction;
      root().style.direction = opposite;
      input().style.direction = opposite;
      for (const button of buttons()) button.style.direction = opposite;
      expect(buttons()).toHaveLength(2);

      input().value = "editing";
      expect(pressKey(input(), previous).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input());
      input().value = "";
      expect(pressKey(input(), next).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(pressKey(input(), previous).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons()[1]);
      expect(buttons().map((button) => button.tabIndex)).toEqual([-1, 0]);

      expect(pressKey(buttons()[1] as HTMLElement, previous).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons()[0]);
      expect(pressKey(buttons()[0] as HTMLElement, previous).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(buttons()[0]);
      expect(pressKey(buttons()[0] as HTMLElement, next).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons()[1]);
      expect(pressKey(buttons()[1] as HTMLElement, next).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(input());
    },
  );

  it("reads live tags direction for both chip keys and the empty-input boundary", async () => {
    await mount();
    options()[0]?.click();
    options()[1]?.click();
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--multi-select-target='tags']",
    ) as HTMLElement;
    row.style.direction = "ltr";
    root().style.direction = "ltr";
    input().value = "";

    pressKey(input(), "ArrowLeft");
    expect(document.activeElement).toBe(buttons()[1]);
    row.style.direction = "rtl";
    pressKey(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[0]);
    pressKey(buttons()[1] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(input());
    pressKey(input(), "ArrowRight");
    expect(document.activeElement).toBe(buttons()[1]);
  });

  it("reads the replacement tags target's direction at the next input or chip operation", async () => {
    await mount();
    options()[0]?.click();
    options()[1]?.click();
    const old = root().querySelector<HTMLElement>(
      "[data-stimeo--multi-select-target='tags']",
    ) as HTMLElement;
    old.style.direction = "ltr";
    const replacement = old.cloneNode(true) as HTMLElement;
    replacement.style.direction = "rtl";
    old.replaceWith(replacement);
    input().value = "";

    pressKey(input(), "ArrowRight");
    expect(document.activeElement).toBe(buttons()[1]);
    const instance = controller();
    instance.tagsTargetConnected(replacement);
    instance.tagsTargetDisconnected(old);
    await tick();

    pressKey(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[0]);
    pressKey(buttons()[1] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(input());
  });

  it("uses the root direction for the empty-input boundary while the tags target is absent", async () => {
    await mount();
    options()[0]?.click();
    options()[1]?.click();
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--multi-select-target='tags']",
    ) as HTMLElement;
    row.style.direction = "ltr";
    root().style.direction = "rtl";
    input().style.direction = "ltr";
    row.removeAttribute("data-stimeo--multi-select-target");
    await tick();
    input().value = "";

    expect(pressKey(input(), "ArrowRight").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(row.querySelectorAll("button")[1]);
  });

  it("scrolls the list to bring the active option into view", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown"); // open + first option active
    // happy-dom has no layout: the rect/size INPUTS of the scroll math are
    // modeled here as an 80px viewport over the options.
    Object.defineProperties(list(), {
      scrollHeight: { value: 200, configurable: true },
      clientHeight: { value: 80, configurable: true },
    });
    vi.spyOn(list(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 80));
    const third = options()[2] as HTMLElement;
    vi.spyOn(third, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 100, 40));
    pressKey(input(), "ArrowDown"); // second (zero-rect mock -> visible, no scroll)
    expect(list().scrollTop).toBe(0);
    pressKey(input(), "ArrowDown"); // third: bottom 140 > list bottom 80 -> +60
    expect(list().scrollTop).toBe(60);
  });

  it("starts closed", async () => {
    await mount();
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("repairs a stale authored expanded state when it starts closed", async () => {
    document.body.innerHTML = markup().replace('aria-expanded="false"', 'aria-expanded="true"');
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();

    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("filters options by substring and dispatches filter", async () => {
    await mount();
    const queries: string[] = [];
    root().addEventListener("stimeo--multi-select:filter", (event) => {
      queries.push((event as CustomEvent).detail.query);
    });
    filterTo("an"); // matches Banana only
    expect(list().hidden).toBe(false);
    expect(options().map((o) => o.hidden)).toEqual([true, false, true]);
    expect(active()).toBe("ms-banana");
    expect(queries).toEqual(["an"]);
  });

  it("flags an empty result set", async () => {
    await mount();
    filterTo("zzz");
    expect(root().hasAttribute("data-stimeo--multi-select-empty")).toBe(true);
    expect(active()).toBeNull();

    controller().close();
    expect(root().hasAttribute("data-stimeo--multi-select-empty")).toBe(false);

    controller().open();
    expect(root().hasAttribute("data-stimeo--multi-select-empty")).toBe(true);
  });

  it("opens and moves the active option with arrows (wrapping)", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown"); // open, active apple
    expect(active()).toBe("ms-apple");
    pressKey(input(), "ArrowDown");
    expect(active()).toBe("ms-banana");
    pressKey(input(), "ArrowUp");
    expect(active()).toBe("ms-apple");
    pressKey(input(), "ArrowUp"); // wrap to last
    expect(active()).toBe("ms-cherry");
    pressKey(input(), "Home");
    expect(active()).toBe("ms-apple");
    pressKey(input(), "End");
    expect(active()).toBe("ms-cherry");
  });

  it("opens a closed list on ArrowUp and consumes the press", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();

    expect(pressKey(input(), "ArrowUp").defaultPrevented).toBe(true);

    expect(list().hidden).toBe(false);
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(active()).toBe("ms-apple");
  });

  // An unconsumed arrow, Home or End would also move the caret, an unconsumed
  // Enter would submit an enclosing form, and an unconsumed Escape would also
  // reach the shared Escape resolver and close an enclosing dialog.
  it("consumes the ArrowDown, Home, End, Enter and Escape it acts on", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();

    expect(pressKey(input(), "ArrowDown").defaultPrevented).toBe(true); // opens
    expect(pressKey(input(), "ArrowDown").defaultPrevented).toBe(true); // moves
    expect(active()).toBe("ms-banana");
    expect(pressKey(input(), "End").defaultPrevented).toBe(true);
    expect(active()).toBe("ms-cherry");
    expect(pressKey(input(), "Home").defaultPrevented).toBe(true);
    expect(active()).toBe("ms-apple");
    expect(pressKey(input(), "Enter").defaultPrevented).toBe(true);
    expect(selected()).toEqual(["true", "false", "false"]);
    expect(pressKey(input(), "Escape").defaultPrevented).toBe(true);
    expect(list().hidden).toBe(true);
  });

  it("chooses the directional edge when an open list has no active option", async () => {
    await mount();
    // Focusing opens the list; close it so the lines below can open it by hand with no
    // active option.
    input().focus();
    controller().close();

    list().hidden = false;
    input().setAttribute("aria-expanded", "true");
    pressKey(input(), "ArrowUp");
    expect(active()).toBe("ms-cherry");

    controller().close();
    list().hidden = false;
    input().setAttribute("aria-expanded", "true");
    pressKey(input(), "ArrowDown");
    expect(active()).toBe("ms-apple");
  });

  it("does not rewrite virtual-focus attributes for an unrelated key with no active option", async () => {
    await mount();
    // Focus is established before measuring the unrelated key's attribute writes.
    input().focus();
    controller().close();
    const toggle = vi.spyOn(options()[0] as HTMLElement, "toggleAttribute");
    const remove = vi.spyOn(input(), "removeAttribute");

    pressKey(input(), "a");

    expect(toggle).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalledWith("aria-activedescendant");
  });

  it("toggles selection with Enter and keeps the list open, adding a chip", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    const changes: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) => {
      changes.push((event as CustomEvent).detail.values);
    });
    pressKey(input(), "ArrowDown"); // active apple
    pressKey(input(), "Enter"); // select apple
    expect(selected()).toEqual(["true", "false", "false"]);
    expect(list().hidden).toBe(false);
    expect(tags().map((t) => t.dataset.value)).toEqual(["apple"]);
    expect(buttons()[0]?.getAttribute("aria-label")).toBe("Remove Apple");
    expect(buttons().map((button) => button.tabIndex)).toEqual([0]);
    pressKey(input(), "Enter"); // toggle apple off
    expect(selected()).toEqual(["false", "false", "false"]);
    expect(tags()).toHaveLength(0);
    expect(changes).toEqual([["apple"], []]);
  });

  // The chip row holds exactly the chips: a template is authored across lines, so
  // anything cloned beyond its first element would settle in the row as the author
  // selects and deselects, and only the chip itself is taken back.
  it("leaves nothing behind in the chip row across repeated select/deselect cycles", async () => {
    await mount();

    for (let round = 0; round < 100; round++) {
      options()[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      options()[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }

    const row = document.querySelector<HTMLElement>(
      "[data-stimeo--multi-select-target='tags']",
    ) as HTMLElement;
    expect(row.children).toHaveLength(0);
    expect(row.childNodes).toHaveLength(0);
  });

  it("announces selection and removal with localized state and count templates", async () => {
    await mount(
      'data-stimeo--multi-select-announce-text-value="Selected {label} ({value}); {count} total" ' +
        'data-stimeo--multi-select-announce-removed-text-value="Removed {label} ({value}); {count} total"',
    );

    options()[0]?.click();
    options()[0]?.click();

    expect(announcements).toEqual([
      { message: "Selected Apple (apple); 1 total", assertive: false },
      { message: "Removed Apple (apple); 0 total", assertive: false },
    ]);
  });

  it("stays silent when announcement templates are not authored", async () => {
    await mount();

    options()[0]?.click();
    options()[0]?.click();

    expect(announcements).toEqual([]);
  });

  it("honors the standard per-event IME signal", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown"); // open, active apple
    // The Enter confirming an IME candidate carries isComposing=true: it must
    // not toggle the active option.
    pressKey(input(), "Enter", { isComposing: true });
    expect(selected()).toEqual(["false", "false", "false"]);
    expect(tags()).toHaveLength(0);
    // A real Enter still selects.
    pressKey(input(), "Enter");
    expect(selected()).toEqual(["true", "false", "false"]);
  });

  it("defers filtering until compositionend and ignores its unflagged Enter", async () => {
    await mount();
    filterTo("a"); // Apple and Banana are visible; Apple is active.
    const queries: string[] = [];
    root().addEventListener("stimeo--multi-select:filter", (event) => {
      queries.push((event as CustomEvent).detail.query);
    });

    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    composeDraft(input(), "ch");
    pressKey(input(), "Enter");

    expect(selected()).toEqual(["false", "false", "false"]);
    expect(options().map((option) => option.hidden)).toEqual([false, false, true]);

    input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    // A composition input echoing the confirmation leaves the query event count unchanged.
    input().dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertFromComposition" }),
    );
    expect(options().map((option) => option.hidden)).toEqual([true, true, false]);
    expect(active()).toBe("ms-cherry");
    expect(queries).toEqual(["ch"]);

    pressKey(input(), "Enter");
    expect(selected()).toEqual(["false", "false", "true"]);
  });

  it("filters a keyless edit that lands right after a commit", async () => {
    // Dictation, autofill and a drop arrive with no key before them, so the
    // window that absorbs the browser's echo has to read the kind the engine
    // reports rather than assume the next event is the echo.
    await mount();
    const queries: string[] = [];
    root().addEventListener("stimeo--multi-select:filter", (event) => {
      queries.push((event as CustomEvent).detail.query);
    });

    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    composeDraft(input(), "ch");
    input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));

    input().value = "che";
    input().dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));

    expect(queries).toEqual(["ch", "che"]);
  });

  it("clears composition state across disconnect and reconnect", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    // Moving the controller element without moveBefore takes focus from the field; in
    // Chromium the move ends the conversion with no compositionend. The controller disconnects
    // and connects again.
    const part = controller().element;
    part.parentElement?.append(part);
    controller().disconnect();
    controller().connect();
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown");

    expect(active()).toBe("ms-apple");
    pressKey(input(), "Enter");
    expect(selected()).toEqual(["true", "false", "false"]);
  });

  it("forgets a composition left open on an input that was replaced", async () => {
    await mount();
    const original = input();
    original.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const replacement = original.cloneNode() as HTMLInputElement;
    original.replaceWith(replacement);
    controller().inputTargetDisconnected(original);
    controller().inputTargetConnected(replacement);

    controller().onKeydown(keyEvent("ArrowDown"));

    expect(list().hidden).toBe(false);
    expect(replacement.getAttribute("aria-expanded")).toBe("true");
  });

  it("selects options by click", async () => {
    await mount();
    input().dispatchEvent(new FocusEvent("focus"));
    options()[1]?.click(); // Banana
    options()[2]?.click(); // Cherry
    expect(selected()).toEqual(["false", "true", "true"]);
    expect(tags().map((t) => t.dataset.value)).toEqual(["banana", "cherry"]);
  });

  it("keeps focus on the input after an option click", async () => {
    await mount();
    input().focus();
    // Click the option and verify that keyboard focus is on the input afterward.
    options()[0]?.click();
    expect(list().hidden).toBe(false); // the list deliberately stays open…
    expect(document.activeElement).toBe(input()); // …so the keyboard must stay live
  });

  it("mirrors the selection into named hidden fields", async () => {
    await mountFields('data-stimeo--multi-select-name-value="fruits[]"');
    expect(fields()).toHaveLength(0); // nothing selected yet
    options()[0]?.click(); // Apple
    options()[1]?.click(); // Banana
    expect(fields().map((f) => f.value)).toEqual(["apple", "banana"]);
    expect(fields().every((f) => f.name === "fruits[]")).toBe(true);
    expect(fields().every((f) => f.type === "hidden")).toBe(true);
  });

  it("defaults the hidden-field name to options[]", async () => {
    await mountFields();
    options()[0]?.click();
    expect(fields().map((f) => f.name)).toEqual(["options[]"]);
  });

  it("removes a hidden field when its option is deselected", async () => {
    await mountFields();
    options()[0]?.click(); // select Apple
    options()[1]?.click(); // select Banana
    options()[0]?.click(); // deselect Apple
    expect(fields().map((f) => f.value)).toEqual(["banana"]);
  });

  it("leaves a modified arrow to the browser in the chip row", async () => {
    // The chip row is delegated on the tags container, so a chorded arrow reaches
    // it as well; it must neither consume the press nor move the chip focus.
    await mount();
    input().dispatchEvent(new FocusEvent("focus"));
    options()[0]?.click();
    options()[1]?.click();
    expect(buttons().length).toBe(2);
    buttons()[0]?.focus();

    const chord = pressKey(buttons()[0] as HTMLElement, "ArrowRight", { altKey: true });

    expect(chord.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it("yields a chip key a descendant widget already consumed", async () => {
    // Chips render from the consumer's template, so an arbitrary widget can live
    // inside one. A key it claimed must not ALSO move the chip focus.
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown"); // open + active first
    pressKey(input(), "Enter");
    pressKey(input(), "ArrowDown");
    pressKey(input(), "Enter");
    input().value = "";
    expect(buttons().length).toBe(2);
    /** A generic descendant claims the key without native-control semantics. */
    const inner = document.createElement("span");
    inner.tabIndex = -1;
    buttons()[0]?.append(inner);
    inner.addEventListener("keydown", (event) => event.preventDefault());
    buttons()[0]?.focus();

    const claimed = pressKey(inner, "ArrowRight");

    expect(claimed.defaultPrevented).toBe(true); // the claim really took (a non-cancelable event would not)
    expect(document.activeElement).toBe(inner);
  });

  it("leaves a modified arrow to the browser at the input", async () => {
    // A chorded arrow belongs to the browser or the OS (Alt+Down is not this
    // widget's binding), so the press must be left alone: the list must not open
    // and no option may become active.
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();

    const chord = pressKey(input(), "ArrowDown", { altKey: true });

    expect(chord.defaultPrevented).toBe(false);
    expect(list().hidden).toBe(true);
    expect(active()).toBe(null);
  });

  it("yields an input key an enclosing widget already consumed", async () => {
    // The claim comes from a capture-phase handler because the binding is on the
    // INPUT, which has no children.
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    const root = document.querySelector("[data-controller='stimeo--multi-select']") as HTMLElement;
    root.addEventListener("keydown", (event) => event.preventDefault(), { capture: true });

    const claimed = pressKey(input(), "ArrowDown");

    expect(claimed.defaultPrevented).toBe(true); // the claim really took (a non-cancelable event would not)
    expect(list().hidden).toBe(true);
    expect(active()).toBe(null);
  });

  it("removes a hidden field via the chip remove button (#removeTagAt path)", async () => {
    await mountFields();
    options()[0]?.click(); // select Apple
    options()[1]?.click(); // select Banana
    expect(fields().map((f) => f.value)).toEqual(["apple", "banana"]);
    // Remove via the chip's remove button — a different code path than option click.
    buttons()[0]?.click(); // remove the Apple chip
    expect(fields().map((f) => f.value)).toEqual(["banana"]);
    expect(selected()).toEqual(["false", "true"]);
  });

  it("seeds hidden fields from pre-selected options on connect", async () => {
    await mountFields("", "apple banana");
    expect(fields().map((f) => f.value)).toEqual(["apple", "banana"]);
  });

  it("sets the form attribute on hidden fields when the form value is given", async () => {
    await mountFields('data-stimeo--multi-select-form-value="composer"');
    options()[0]?.click();
    expect(fields()[0]?.getAttribute("form")).toBe("composer");
  });

  it("rebuilds hidden fields when name and form values change at runtime", async () => {
    await mountFields("", "apple");
    expect(fields()[0]?.name).toBe("options[]");
    expect(fields()[0]?.hasAttribute("form")).toBe(false);

    root().setAttribute("data-stimeo--multi-select-name-value", "fruits[]");
    root().setAttribute("data-stimeo--multi-select-form-value", "composer");
    await tick();

    expect(fields()[0]?.name).toBe("fruits[]");
    expect(fields()[0]?.getAttribute("form")).toBe("composer");

    root().removeAttribute("data-stimeo--multi-select-form-value");
    await tick();
    expect(fields()[0]?.hasAttribute("form")).toBe(false);
  });

  it("renames the submitted fields when the name Value alone changes", async () => {
    await mountFields("", "apple");

    root().setAttribute("data-stimeo--multi-select-name-value", "fruits[]");
    controller().nameValueChanged();
    await flushMicrotasks();

    expect(fields().map((field) => [field.name, field.value])).toEqual([["fruits[]", "apple"]]);
  });

  it("seeds a fields target inserted after connect", async () => {
    await mount();
    options()[0]?.click();

    const container = document.createElement("div");
    container.setAttribute("data-stimeo--multi-select-target", "fields");
    root().append(container);
    await tick();

    expect(fields().map((field) => field.value)).toEqual(["apple"]);
  });

  describe("a fields target that stays after an earlier one leaves", () => {
    const fieldsTarget = () =>
      document.querySelector<HTMLElement>(
        "[data-stimeo--multi-select-target='fields']",
      ) as HTMLElement;
    /** Inserts an empty container after the live one, then removes the live one a task later. */
    const leaveBehindSuccessor = async () => {
      const original = fieldsTarget();
      const successor = original.cloneNode(false) as HTMLElement;
      original.after(successor);
      await tick();
      original.remove();
      await tick();
      return successor;
    };

    it("seeds the fields target that stays from the current selection", async () => {
      await mountFields("", "apple banana");
      const successor = await leaveBehindSuccessor();

      expect(fieldsTarget()).toBe(successor);
      expect(fields().map((field) => field.value)).toEqual(["apple", "banana"]);
    });

    it("says nothing when it seeds the fields target that stays", async () => {
      await mountFields("", "apple");
      const reports: string[] = [];
      const listening = new AbortController();
      for (const type of ["stimeo--multi-select:change", "stimeo--multi-select:reconcile"]) {
        root().addEventListener(type, () => reports.push(type), { signal: listening.signal });
      }
      const commits = captureFieldCommits();
      await leaveBehindSuccessor();
      listening.abort();
      commits.stop();

      expect(fields().map((field) => field.value)).toEqual(["apple"]);
      expect(reports).toEqual([]);
      expect(commits.seen).toEqual([]);
      expect(announcements).toEqual([]);
    });

    it("keeps the selection when its only fields target leaves", async () => {
      await mountFields("", "apple");
      const only = fieldsTarget();
      only.remove();
      await tick();

      expect(() => controller().fieldsTargetDisconnected(only)).not.toThrow();
      await tick();
      expect(selected()).toEqual(["true", "false"]);
    });

    it("seeds nothing from a departure delivered after disconnect", async () => {
      await mountFields("", "apple");
      const instance = controller();
      instance.disconnect();
      fieldsTarget().replaceChildren();

      instance.fieldsTargetDisconnected(fieldsTarget());
      await tick();

      expect(fields()).toEqual([]);
    });
  });

  it("enforces the max selection cap", async () => {
    await mount('data-stimeo--multi-select-max-value="1"');
    input().dispatchEvent(new FocusEvent("focus"));
    options()[0]?.click();
    options()[1]?.click(); // blocked by max=1
    expect(selected()).toEqual(["true", "false", "false"]);
    expect(tags()).toHaveLength(1);
  });

  it("normalizes an over-cap initial selection in DOM order without announcing", async () => {
    await mountFields('data-stimeo--multi-select-max-value="1"', "apple banana");

    expect(selected()).toEqual(["true", "false"]);
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
    expect(fields().map((field) => field.value)).toEqual(["apple"]);
    expect(announcements).toEqual([]);
  });

  it("floors a positive fractional max", async () => {
    await mount('data-stimeo--multi-select-max-value="1.9"');

    options()[0]?.click();
    options()[1]?.click();

    expect(selected()).toEqual(["true", "false", "false"]);
  });

  it("keeps current chip order when max is lowered at runtime", async () => {
    await mount();
    options()[1]?.click(); // Banana was selected first.
    options()[0]?.click(); // Apple is earlier in option DOM order.
    const changes: string[][] = [];
    const repairs: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) => {
      changes.push((event as CustomEvent).detail.values);
    });
    root().addEventListener("stimeo--multi-select:reconcile", (event) => {
      repairs.push((event as CustomEvent).detail.values);
    });

    root().setAttribute("data-stimeo--multi-select-max-value", "1");
    await tick();

    expect(selected()).toEqual(["false", "true", "false"]);
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["banana"]);
    // Lowering `max` is this controller's own eviction, not a user edit.
    expect(repairs).toEqual([["banana"]]);
    expect(changes).toEqual([]);
  });

  it("rejects a newly selected runtime option when existing selections fill max", async () => {
    await mount('data-stimeo--multi-select-max-value="1"');
    options()[0]?.click();
    const changes: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) => {
      changes.push((event as CustomEvent).detail.values);
    });

    const late = document.createElement("li");
    late.setAttribute("role", "option");
    late.setAttribute("aria-selected", "true");
    late.dataset.value = "date";
    late.setAttribute("data-stimeo--multi-select-target", "option");
    late.textContent = "Date";
    list().append(late);
    await tick();

    expect(late.getAttribute("aria-selected")).toBe("false");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
    expect(changes).toEqual([]);
  });

  it("accepts a runtime replacement selection within max and emits once", async () => {
    await mountFields(
      'data-stimeo--multi-select-max-value="1" ' +
        'data-stimeo--multi-select-announce-text-value="{label} selected; {count} total" ' +
        'data-stimeo--multi-select-announce-removed-text-value="{label} removed; {count} total"',
      "apple",
    );
    const changes: string[][] = [];
    const repairs: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) => {
      changes.push((event as CustomEvent).detail.values);
    });
    root().addEventListener("stimeo--multi-select:reconcile", (event) => {
      repairs.push((event as CustomEvent).detail.values);
    });

    options()[0]?.setAttribute("aria-selected", "false");
    const late = document.createElement("li");
    late.setAttribute("role", "option");
    late.setAttribute("aria-selected", "true");
    late.dataset.value = "date";
    late.setAttribute("data-stimeo--multi-select-target", "option");
    late.textContent = "Date";
    list().append(late);
    await tick();

    expect(selected()).toEqual(["false", "false", "true"]);
    expect(fields().map((field) => field.value)).toEqual(["date"]);
    // A swapped-in option set is reconciled, so only the repair event reports it.
    expect(repairs).toEqual([["date"]]);
    expect(changes).toEqual([]);
    expect(announcements).toEqual([
      { message: "Apple removed; 1 total", assertive: false },
      { message: "Date selected; 1 total", assertive: false },
    ]);
  });

  it("announces only the newly selected option during runtime reconciliation", async () => {
    await mountFields(
      'data-stimeo--multi-select-announce-text-value="{label} selected; {count} total"',
      "apple",
    );
    const late = document.createElement("li");
    late.setAttribute("role", "option");
    late.setAttribute("aria-selected", "true");
    late.dataset.value = "date";
    late.setAttribute("data-stimeo--multi-select-target", "option");
    late.textContent = "Date";

    list().append(late);
    await tick();

    expect(announcements).toEqual([{ message: "Date selected; 2 total", assertive: false }]);
  });

  it("rebinds chip interaction when the tags target is replaced", async () => {
    await mount();
    options()[0]?.click();
    const previous = root().querySelector<HTMLElement>(
      "[data-stimeo--multi-select-target='tags']",
    ) as HTMLElement;
    const replacement = document.createElement("ul");
    replacement.setAttribute("aria-label", "Selected");
    replacement.setAttribute("data-stimeo--multi-select-target", "tags");

    previous.replaceWith(replacement);
    await tick();

    const remove = replacement.querySelector<HTMLButtonElement>("button");
    expect(remove).not.toBeNull();
    remove?.click();
    expect(selected()).toEqual(["false", "false", "false"]);
    expect(tags()).toEqual([]);
  });

  it("renders the chips into a tags row that becomes the target after connect", async () => {
    document.body.innerHTML = markup()
      .replace(
        '<ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>',
        '<ul aria-label="Selected"></ul>',
      )
      .replace(
        'id="ms-apple" role="option" aria-selected="false"',
        'id="ms-apple" role="option" aria-selected="true"',
      );
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
    const row = root().querySelector<HTMLElement>("ul[aria-label='Selected']") as HTMLElement;
    expect(row.children).toHaveLength(0);

    row.setAttribute("data-stimeo--multi-select-target", "tags");
    controller().tagsTargetConnected(row);
    await flushMicrotasks();

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
    expect(tags()[0]?.parentElement).toBe(row);
  });

  it("rebuilds the chips in the remaining tags row when the row holding them leaves", async () => {
    await mount();
    options()[0]?.click();
    const first = root().querySelector<HTMLElement>(
      "[data-stimeo--multi-select-target='tags']",
    ) as HTMLElement;
    const second = document.createElement("ul");
    second.setAttribute("aria-label", "Selected");
    second.setAttribute("data-stimeo--multi-select-target", "tags");
    first.after(second);
    controller().tagsTargetConnected(second);
    await tick();
    expect(second.children).toHaveLength(0);

    first.remove();
    controller().tagsTargetDisconnected(first);
    await flushMicrotasks();

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
    expect(tags()[0]?.parentElement).toBe(second);
  });

  it("releases chip interaction on disconnect", async () => {
    await mount();
    options()[0]?.click();
    const remove = buttons()[0] as HTMLButtonElement;

    controller().disconnect();
    remove.click();
    pressKey(remove, "Delete");

    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
  });

  it("rebinds chip interaction when it reconnects", async () => {
    await mount();
    options()[0]?.click();

    controller().disconnect();
    controller().connect();
    buttons()[0]?.click();

    expect(options()[0]?.getAttribute("aria-selected")).toBe("false");
    expect(tags()).toEqual([]);
  });

  it("stops delegating safely when the tags target token is removed", async () => {
    await mount();
    options()[0]?.click();
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--multi-select-target='tags']",
    ) as HTMLElement;
    const remove = row.querySelector<HTMLButtonElement>("button") as HTMLButtonElement;

    row.removeAttribute("data-stimeo--multi-select-target");
    controller().tagsTargetDisconnected(row);
    expect(() => remove.click()).not.toThrow();
    await tick();

    expect(() => remove.click()).not.toThrow();
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");

    const event = new Event("click");
    Object.defineProperty(event, "currentTarget", { value: options()[1] });
    expect(() => controller().toggleOption(event)).not.toThrow();
    expect(options()[1]?.getAttribute("aria-selected")).toBe("false");
  });

  it("ignores sibling buttons that are not part of a declared chip", async () => {
    await mount();
    const row = root().querySelector<HTMLElement>(
      "[data-stimeo--multi-select-target='tags']",
    ) as HTMLElement;
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = "Clear all";
    row.append(clear);
    options()[0]?.click();

    clear.click();
    const keydown = pressKey(clear, "Delete");

    expect(keydown.defaultPrevented).toBe(false);
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
  });

  it("removes the last chip on Backspace when the input is empty", async () => {
    await mount();
    input().dispatchEvent(new FocusEvent("focus"));
    options()[0]?.click();
    options()[1]?.click();
    input().value = "";
    input().focus();
    pressKey(input(), "Backspace");
    expect(selected()).toEqual(["true", "false", "false"]);
    expect(tags().map((t) => t.dataset.value)).toEqual(["apple"]);
    expect(document.activeElement).toBe(input());
  });

  it("consumes the empty-input Backspace and ArrowLeft that reach into the chips", async () => {
    await mount();
    options()[0]?.click();
    options()[1]?.click();
    input().value = "";

    expect(pressKey(input(), "Backspace").defaultPrevented).toBe(true);
    expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
    expect(pressKey(input(), "ArrowLeft").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it("hands the chip tab stop on when Backspace removes the chip that held it", async () => {
    await mount();
    options()[0]?.click();
    options()[1]?.click();
    input().value = "";
    pressKey(input(), "ArrowLeft"); // the last chip takes the tab stop
    pressKey(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(input());
    expect(buttons().map((button) => button.tabIndex)).toEqual([-1, 0]);

    pressKey(input(), "Backspace");

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
    expect(buttons().map((button) => button.tabIndex)).toEqual([0]);
  });

  it("ends an empty-input Backspace removal in the input after its change listeners", async () => {
    await mount();
    options()[0]?.click();
    options()[1]?.click();
    root().addEventListener("stimeo--multi-select:change", () => input().blur());
    input().value = "";
    input().focus();

    pressKey(input(), "Backspace");

    expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
    expect(document.activeElement).toBe(input());
  });

  it("removes a chip by its button, deselecting the option and re-homing focus", async () => {
    await mount(
      'data-stimeo--multi-select-announce-removed-text-value="Removed {label} ({value}); {count} total"',
    );
    input().dispatchEvent(new FocusEvent("focus"));
    options()[0]?.click();
    options()[1]?.click();
    buttons()[0]?.click(); // remove apple
    expect(selected()).toEqual(["false", "true", "false"]);
    expect(tags().map((t) => t.dataset.value)).toEqual(["banana"]);
    expect(document.activeElement).toBe(buttons()[0]);
    expect(announcements.at(-1)).toEqual({
      message: "Removed Apple (apple); 1 total",
      assertive: false,
    });
  });

  it("re-homes focus to the input when the last chip is removed from the chip", async () => {
    await mount();
    options()[0]?.click();
    const button = buttons()[0] as HTMLButtonElement;
    button.focus();

    pressKey(button as HTMLElement, "Delete");

    expect(tags()).toEqual([]);
    expect(document.activeElement).toBe(input());
  });

  it.each([
    { source: "chip", delay: 500 },
    { source: "input", delay: 0 },
  ])(
    "publishes removal synchronously and times the live write from $source",
    async ({ source, delay }) => {
      await mountFields(
        'data-stimeo--multi-select-announce-removed-text-value="Removed {label} ({value}); {count} left"',
        "apple",
      );
      application.register("stimeo--announcer", AnnouncerController);
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div data-controller="stimeo--announcer"><div data-stimeo--announcer-target="polite" aria-live="polite"></div></div>',
      );
      await tick();
      const polite = document.querySelector("[data-stimeo--announcer-target=polite]");
      if (!polite) throw new Error("Missing polite live region");
      const onChange = vi.fn();
      root().addEventListener("stimeo--multi-select:change", onChange);
      const message = "Removed Apple (apple); 0 left";

      vi.useFakeTimers();
      try {
        if (source === "chip") {
          const button = buttons()[0];
          if (!button) throw new Error("Missing chip button");
          button.focus();
          button.click();
        } else {
          pressKey(input(), "Backspace");
        }

        expect(selected()).toEqual(["false", "false"]);
        expect(tags()).toHaveLength(0);
        expect(fields()).toHaveLength(0);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(announcements.map((event) => event.message)).toEqual([message]);
        expect(document.activeElement).toBe(input());
        expect(polite.textContent).toBe("");

        if (delay > 0) {
          await vi.advanceTimersByTimeAsync(delay - 1);
          expect(polite.textContent).toBe("");
          expect(document.activeElement).toBe(input());
          await vi.advanceTimersByTimeAsync(1);
        } else {
          await vi.advanceTimersByTimeAsync(0);
        }
        expect(polite.textContent).toBe(message);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("falls back to the chip value when its backing option disappears before removal", async () => {
    await mount(
      'data-stimeo--multi-select-announce-removed-text-value="Removed {label} ({value}); {count} total"',
    );
    options()[0]?.click();
    announcements = [];
    const apple = options()[0] as HTMLElement;
    const remove = buttons()[0] as HTMLButtonElement;
    apple.removeAttribute("data-stimeo--multi-select-target");

    expect(() => remove.click()).not.toThrow();
    expect(announcements).toEqual([
      { message: "Removed apple (apple); 0 total", assertive: false },
    ]);
  });

  // Chips display the selection rather than holding it, so a field authored
  // without a template is a supported configuration, not a broken one.
  it("keeps option state and events usable when the chip template is absent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = markup().replace(
      /\s*<template data-stimeo--multi-select-target="tagTemplate">[\s\S]*?<\/template>/,
      "",
    );
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
    const changes: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) => {
      changes.push((event as CustomEvent).detail.values);
    });

    options()[0]?.click();

    expect(selected()).toEqual(["true", "false", "false"]);
    expect(tags()).toEqual([]);
    expect(changes).toEqual([["apple"]]);
    // A supported configuration must not be reported as an authoring mistake.
    expect(warn).not.toHaveBeenCalled();

    options()[0]?.click();
    expect(selected()).toEqual(["false", "false", "false"]);
    expect(changes).toEqual([["apple"], []]);
    warn.mockRestore();
  });

  it("mirrors a chipless selection into the hidden fields", async () => {
    document.body.innerHTML = markupWithFields().replace(
      /\s*<template data-stimeo--multi-select-target="tagTemplate">[\s\S]*?<\/template>/,
      "",
    );
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();

    options()[0]?.click();

    expect(fields().map((field) => field.value)).toEqual(["apple"]);
  });

  it("keeps selection unchanged and warns when the remove-button name is empty", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = markup().replace('aria-label="Remove {label}"', 'aria-label="  "');
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();

    options()[0]?.click();

    expect(selected()).toEqual(["false", "false", "false"]);
    expect(tags()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('non-empty aria-label on its "remove" target');
    warn.mockRestore();
  });

  it("names an unusable chip template once per connection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = markup().replace('aria-label="Remove {label}"', 'aria-label="  "');
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
    options()[0]?.click();
    options()[1]?.click();
    expect(warn).toHaveBeenCalledTimes(1);

    controller().disconnect();
    controller().connect();
    options()[0]?.click();

    expect(warn).toHaveBeenCalledTimes(2);
    expect(selected()).toEqual(["false", "false", "false"]);
    warn.mockRestore();
  });

  it("keeps selection unchanged and warns when the chip template has no tags container", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = markup().replace(
      '<ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>',
      '<ul aria-label="Selected"></ul>',
    );
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
    const changes: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) => {
      changes.push((event as CustomEvent).detail.values);
    });

    options()[0]?.click();

    expect(selected()).toEqual(["false", "false", "false"]);
    expect(changes).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('lacks a "tags" target to append the chip to');
    warn.mockRestore();
  });

  it("keeps selection unchanged when the chip template has no tag root", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = markup().replace(
      '<li data-stimeo--multi-select-target="tag">',
      "<li>",
    );
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
    const changes: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) => {
      changes.push((event as CustomEvent).detail.values);
    });

    options()[0]?.click();

    expect(selected()).toEqual(["false", "false", "false"]);
    expect(tags()).toEqual([]);
    expect(changes).toEqual([]);
    expect(warn.mock.calls[0]?.[0]).toContain('"tag" root');
    warn.mockRestore();
  });

  it("keeps selection unchanged when the chip template has no label element", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = markup().replace(
      '<span data-stimeo--multi-select-target="label"></span>',
      "<span></span>",
    );
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
    const changes: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) => {
      changes.push((event as CustomEvent).detail.values);
    });

    options()[0]?.click();

    expect(selected()).toEqual(["false", "false", "false"]);
    expect(tags()).toEqual([]);
    expect(changes).toEqual([]);
    expect(warn.mock.calls[0]?.[0]).toContain('"label" target');
    warn.mockRestore();
  });

  // Without a template the controller renders no chips, so the row is the
  // author's to fill: connecting must leave whatever the server wrote alone.
  it("leaves server-rendered chips alone when the chip template is absent", async () => {
    document.body.innerHTML = markup()
      .replace(
        /\s*<template data-stimeo--multi-select-target="tagTemplate">[\s\S]*?<\/template>/,
        "",
      )
      .replace(
        '<ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>',
        `<ul data-stimeo--multi-select-target="tags" aria-label="Selected">
          <li data-value="apple" data-stimeo--multi-select-target="tag">
            <span data-stimeo--multi-select-target="label">Server Apple</span>
            <button type="button" aria-label="Remove Server Apple"
                    data-stimeo--multi-select-target="remove">×</button>
          </li>
        </ul>`,
      );
    const authored = document.querySelector<HTMLElement>(
      '[data-stimeo--multi-select-target="tag"]',
    ) as HTMLElement;
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();

    expect(authored.isConnected).toBe(true);
    expect(tags()).toEqual([authored]);
  });

  it("keeps selection unchanged when the chip template has no remove button", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = markup().replace(
      /<button[\s\S]*?data-stimeo--multi-select-target="remove"[\s\S]*?<\/button>/,
      '<span aria-hidden="true">×</span>',
    );
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
    const changes: string[][] = [];
    root().addEventListener("stimeo--multi-select:change", (event) => {
      changes.push((event as CustomEvent).detail.values);
    });

    options()[0]?.click();

    expect(selected()).toEqual(["false", "false", "false"]);
    expect(tags()).toEqual([]);
    expect(changes).toEqual([]);
    expect(warn.mock.calls[0]?.[0]).toContain('"remove" target <button>');
    warn.mockRestore();
  });

  it("preserves server-rendered chips when initial template validation fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = markupWithFields("", "apple")
      .replace(
        '<ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>',
        `<ul data-stimeo--multi-select-target="tags" aria-label="Selected">
          <li data-value="apple" data-stimeo--multi-select-target="tag">
            <span data-stimeo--multi-select-target="label">Server Apple</span>
            <button type="button" aria-label="Remove Server Apple"
                    data-stimeo--multi-select-target="remove">×</button>
          </li>
        </ul>`,
      )
      .replace(' aria-label="Remove {label}"', "");
    const authored = document.querySelector<HTMLElement>(
      '[data-stimeo--multi-select-target="tag"]',
    ) as HTMLElement;
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();

    expect(authored.isConnected).toBe(true);
    expect(tags()).toEqual([authored]);
    expect(selected()).toEqual(["true", "false"]);
    expect(fields().map((field) => field.value)).toEqual(["apple"]);
    expect(warn.mock.calls[0]?.[0]).toContain('non-empty aria-label on its "remove" target');
    warn.mockRestore();
  });

  it("preserves server-rendered chips when the tags container target is absent", async () => {
    document.body.innerHTML = markupWithFields("", "apple").replace(
      '<ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>',
      `<ul aria-label="Selected">
          <li data-value="apple" data-stimeo--multi-select-target="tag">
            <span data-stimeo--multi-select-target="label">Server Apple</span>
            <button type="button" aria-label="Remove Server Apple"
                    data-stimeo--multi-select-target="remove">×</button>
          </li>
        </ul>`,
    );
    const authored = document.querySelector<HTMLElement>(
      '[data-stimeo--multi-select-target="tag"]',
    ) as HTMLElement;
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();

    expect(authored.isConnected).toBe(true);
    expect(tags()).toEqual([authored]);
    expect(selected()).toEqual(["true", "false"]);
    expect(fields().map((field) => field.value)).toEqual(["apple"]);
  });

  it("navigates chips and returns to the input past the end", async () => {
    await mount();
    input().dispatchEvent(new FocusEvent("focus"));
    options()[0]?.click();
    options()[1]?.click();
    input().value = "";
    pressKey(input(), "ArrowLeft"); // focus last chip
    expect(document.activeElement).toBe(buttons()[1]);
    pressKey(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(input());
  });

  it("closes on Escape and on outside click", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown");
    expect(list().hidden).toBe(false);
    pressKey(input(), "Escape");
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
    pressKey(input(), "ArrowDown");
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(list().hidden).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("hands off between two instances when the second input is clicked", async () => {
    // The trade-off capture buys: `document` sees the click before the trigger's
    // own handler, so the open instance must let go *and* the new one must still
    // open. "The second list never opens" is the failure this pins.
    await mount();
    const second = document.createElement("div");
    second.innerHTML = markup().replace(/ms-list/g, "ms-list2");
    document.body.append(second);
    await tick();
    const inputs = Array.from(
      document.querySelectorAll<HTMLInputElement>("input[role='combobox']"),
    );
    const lists = Array.from(
      document.querySelectorAll<HTMLElement>("[data-stimeo--multi-select-target='list']"),
    );
    pressKey(inputs[0] as HTMLElement, "ArrowDown");
    expect(lists[0]?.hidden).toBe(false);

    inputs[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    inputs[1]?.dispatchEvent(new FocusEvent("focus"));

    expect(lists[0]?.hidden).toBe(true); // the first one let go
    expect(lists[1]?.hidden).toBe(false); // and the second still opened
  });

  it("stays open when an inside click removes the clicked node first", async () => {
    // The failure mode that decides the listener phase. On bubble, the inner handler
    // runs first and detaches the node, so by the time the document listener runs
    // `event.target` is outside the tree and `contains()` says "outside" — closing on
    // what was an *inside* click. On capture the document observes it first, against
    // the tree the user actually clicked.
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown");
    expect(list().hidden).toBe(false);
    const item = document.createElement("button");
    list().append(item);
    item.addEventListener("click", () => item.remove());

    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(list().hidden).toBe(false);
  });

  it("leaves Escape unconsumed while the list is closed", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    // With nothing to close the widget owns no dismissable state, so the press
    // stays free for the shared Escape resolver (an enclosing dialog etc.).
    expect(list().hidden).toBe(true);
    const event = pressKey(input(), "Escape");
    expect(event.defaultPrevented).toBe(false);
  });

  it("consumes the repeats of a held Escape without closing the list", async () => {
    await mount();
    input().focus();
    expect(list().hidden).toBe(false);
    expect(pressKey(input(), "Escape", { repeat: true }).defaultPrevented).toBe(true);
    expect(list().hidden).toBe(false);

    // With the list closed the widget owns no Escape, held or not.
    pressKey(input(), "Escape");
    expect(list().hidden).toBe(true);
    expect(pressKey(input(), "Escape", { repeat: true }).defaultPrevented).toBe(false);
  });

  it("removes aria-activedescendant when closed", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown");
    expect(input().hasAttribute("aria-activedescendant")).toBe(true);
    pressKey(input(), "Escape");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("releases the outside-click listener on disconnect", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    pressKey(input(), "ArrowDown");
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--multi-select",
    );
    instance?.disconnect();
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(list().hidden).toBe(false); // a surviving listener would have closed it
  });

  it("has no machine-detectable a11y violations while closed and while open with a selection", async () => {
    await mount();
    // Focusing opens the list; close it so the key reaches the closed-state handler.
    input().focus();
    controller().close();
    await expectNoA11yViolations(root());
    pressKey(input(), "ArrowDown");
    pressKey(input(), "Enter");
    await expectNoA11yViolations(root());
  });

  it("announces the combobox by its accessible name", async () => {
    await mount();
    const phrases = await captureSpeech({ container: root(), steps: 1 });
    expect(phrases).toEqual([
      "list, Selected",
      "combobox, Fruits, not expanded, has popup listbox, autocomplete in list, 1 control",
    ]);
  });

  it("rebuilds chips from pre-selected options without duplicating on re-connect", async () => {
    // Banana starts selected (aria-selected="true") with no chip rendered yet.
    document.body.innerHTML = markup().replace(
      'id="ms-banana" role="option" aria-selected="false"',
      'id="ms-banana" role="option" aria-selected="true"',
    );
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();
    expect(tags().map((t) => t.dataset.value)).toEqual(["banana"]);

    // Reconnecting with a chip already present must leave exactly one copy.
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--multi-select",
    );
    controller?.disconnect();
    controller?.connect();
    expect(tags().map((t) => t.dataset.value)).toEqual(["banana"]);
  });

  it("supports options without data-value, keying chips and announce by label", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--multi-select"
           data-stimeo--multi-select-announce-text-value="{label} selected; {count} total"
           data-stimeo--multi-select-announce-removed-text-value="{label} removed; {count} total">
        <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
        <input type="text" role="combobox" aria-expanded="false" aria-autocomplete="list"
               aria-controls="ms-list2" aria-label="Fruits"
               data-stimeo--multi-select-target="input"
               data-action="input->stimeo--multi-select#filter
                            keydown->stimeo--multi-select#onKeydown
                            focus->stimeo--multi-select#open" />
        <ul id="ms-list2" role="listbox" aria-multiselectable="true" aria-label="Options" hidden
            data-stimeo--multi-select-target="list">
          <li id="ms-x" role="option" aria-selected="false"
              data-stimeo--multi-select-target="option"
              data-action="click->stimeo--multi-select#toggleOption">Apple</li>
        </ul>
        <template data-stimeo--multi-select-target="tagTemplate">
          <li data-stimeo--multi-select-target="tag">
            <span data-stimeo--multi-select-target="label"></span>
            <button type="button" tabindex="-1" aria-label="Remove {label}"
                    data-stimeo--multi-select-target="remove">×</button>
          </li>
        </template>
      </div>`;
    application = Application.start();
    application.register("stimeo--multi-select", MultiSelectController);
    await tick();

    input().dispatchEvent(new FocusEvent("focus"));
    options()[0]?.click(); // select Apple (no data-value)
    expect(tags().map((t) => t.dataset.value)).toEqual(["Apple"]); // chip keyed by label
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");

    buttons()[0]?.click(); // remove the chip
    expect(options()[0]?.getAttribute("aria-selected")).toBe("false"); // option found by label
    expect(announcements).toEqual([
      { message: "Apple selected; 1 total", assertive: false },
      { message: "Apple removed; 0 total", assertive: false },
    ]);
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
      await mountFields("", "apple");
      input().focus();
      pressKey(input(), "ArrowDown");
      expect(input().getAttribute("aria-activedescendant")).toBe("ms2-banana");
      input().value = "sample text";
      input().setSelectionRange(3, 7);
      const seen: string[] = [];
      for (const name of [
        "stimeo--multi-select:change",
        "stimeo--multi-select:filter",
        "input",
        "change",
      ]) {
        root().addEventListener(name, () => seen.push(name));
      }
      const before = root().innerHTML;
      const values = fields().map((field) => field.value);
      const event = pressKey(input(), key, { [modifier]: true });
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(root().innerHTML).toBe(before);
      expect(fields().map((field) => field.value)).toEqual(values);
      expect(input().value).toBe("sample text");
      expect(input().selectionStart).toBe(3);
      expect(input().selectionEnd).toBe(7);
      expect(input().getAttribute("aria-activedescendant")).toBe("ms2-banana");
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
      await mountFields("", "apple");
      input().focus();
      pressKey(input(), "ArrowDown");
      expect(input().getAttribute("aria-activedescendant")).toBe("ms2-banana");
      input().value = "sample text";
      input().setSelectionRange(3, 7);
      const active = options()[1];
      if (!active) throw new Error("Missing active option");
      const replacement = active.cloneNode(true) as HTMLElement;
      replacement.removeAttribute("data-active");
      replacement.setAttribute("aria-selected", "false");
      active.replaceWith(replacement);
      const seen: string[] = [];
      for (const name of [
        "stimeo--multi-select:change",
        "stimeo--multi-select:filter",
        "input",
        "change",
      ]) {
        root().addEventListener(name, () => seen.push(name));
      }
      const before = root().innerHTML;
      const values = fields().map((field) => field.value);
      const event = pressKey(input(), key, { [modifier]: true });
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(root().innerHTML).toBe(before);
      expect(fields().map((field) => field.value)).toEqual(values);
      expect(input().value).toBe("sample text");
      expect(input().selectionStart).toBe(3);
      expect(input().selectionEnd).toBe(7);
      expect(input().getAttribute("aria-activedescendant")).toBe("ms2-banana");
      expect(seen).toEqual([]);
    },
  );

  it("jumps the active option to the first on Home and the last on End", async () => {
    await mount();
    input().focus();
    pressKey(input(), "ArrowDown"); // open, active first
    pressKey(input(), "End");
    expect(active()).toBe("ms-cherry");
    pressKey(input(), "Home");
    expect(active()).toBe("ms-apple");
  });

  it("closes the list on Tab", async () => {
    await mount();
    input().focus();
    pressKey(input(), "ArrowDown");
    expect(list().hidden).toBe(false);
    pressKey(input(), "Tab");
    expect(list().hidden).toBe(true);
  });

  it.each([false, true])(
    "closes the list on a chip's Tab with shift=%s without consuming it",
    async (shiftKey) => {
      await mountFields("", "apple");
      input().focus();
      expect(list().hidden).toBe(false);
      const chip = buttons()[0];
      if (!chip) throw new Error("Missing chip");

      const event = pressKey(chip, "Tab", { shiftKey });

      expect(event.defaultPrevented).toBe(false);
      expect(list().hidden).toBe(true);
      expect(input().getAttribute("aria-expanded")).toBe("false");
      expect(input().hasAttribute("aria-activedescendant")).toBe(false);
      expect(fields().map((field) => field.value)).toEqual(["apple"]);
      expect(document.activeElement).toBe(chip);
    },
  );

  it("leaves a chip's claimed or composing Tab to its owner", async () => {
    await mountFields("", "apple");
    input().focus();
    const chip = buttons()[0];
    if (!chip) throw new Error("Missing chip");
    const claimed = keyEvent("Tab");
    claimed.preventDefault();

    pressKey(chip, claimed);
    expect(list().hidden).toBe(false);
    const composing = pressKey(chip, "Tab", { isComposing: true });
    expect(composing.defaultPrevented).toBe(false);
    expect(list().hidden).toBe(false);
    pressKey(chip, "Tab");
    expect(list().hidden).toBe(true);
  });

  it("keeps the input closed only for the focus caused by a chip's Tab", async () => {
    await mountFields("", "apple");
    input().focus();
    const chip = buttons()[0];
    if (!chip) throw new Error("Missing chip");
    pressKey(chip, "Tab");
    input().focus();
    expect(list().hidden).toBe(true);

    chip.focus();
    pressKey(chip, "ArrowRight");
    expect(document.activeElement).toBe(input());
    expect(list().hidden).toBe(false);

    pressKey(chip, "Tab");
    controller().open();
    expect(list().hidden).toBe(false);
  });

  it("keeps chip Tab dismissal idempotent across repeated connect", async () => {
    await mountFields("", "apple");
    controller().connect();
    input().focus();
    const chip = buttons()[0];
    if (!chip) throw new Error("Missing chip");
    pressKey(chip, "Tab");
    input().focus();
    expect(list().hidden).toBe(true);
  });

  it.each(["keydown", "keyup", "pointerdown"] as const)(
    "releases a pending chip Tab on %s",
    async (type) => {
      await mountFields("", "apple");
      input().focus();
      const chip = buttons()[0];
      if (!chip) throw new Error("Missing chip");
      pressKey(chip, "Tab");
      if (type === "pointerdown") document.dispatchEvent(new PointerEvent(type, { bubbles: true }));
      else typeKey(document, keyEvent("Tab", {}, type));
      input().focus();
      expect(list().hidden).toBe(false);
    },
  );

  it("lets a later cancellation release a chip Tab's focus association", async () => {
    await mountFields("", "apple");
    input().focus();
    const chip = buttons()[0];
    if (!chip) throw new Error("Missing chip");
    document.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    const event = pressKey(chip, "Tab");
    expect(event.defaultPrevented).toBe(true);
    input().focus();
    expect(list().hidden).toBe(false);
  });

  it("releases chip Tab dismissal on disconnect and restores it on reconnect", async () => {
    await mountFields("", "apple");
    input().focus();
    const chip = buttons()[0];
    if (!chip) throw new Error("Missing chip");
    controller().disconnect();
    pressKey(chip, "Tab");
    expect(list().hidden).toBe(false);

    controller().connect();
    input().focus();
    const restored = buttons()[0];
    if (!restored) throw new Error("Missing restored chip");
    pressKey(restored, "Tab");
    expect(list().hidden).toBe(true);
  });

  it("removes a focused chip with the Delete key", async () => {
    await mount();
    options()[0]?.click(); // chip: Apple
    options()[1]?.click(); // chip: Banana
    expect(tags().length).toBe(2);

    const lastButton = buttons()[buttons().length - 1];
    lastButton?.focus();
    // Delete on the focused chip button bubbles to the tags-container listener.
    pressKey(lastButton as HTMLElement, "Delete");
    expect(tags().length).toBe(1);
  });

  it("removes a focused chip with the Backspace key", async () => {
    await mount();
    options()[0]?.click();
    options()[1]?.click();
    expect(tags().length).toBe(2);
    const lastButton = buttons()[buttons().length - 1];
    lastButton?.focus();
    pressKey(lastButton as HTMLElement, "Backspace");
    expect(tags().length).toBe(1);
  });

  it("still deselects an already-selected option when the max cap is reached", async () => {
    await mount('data-stimeo--multi-select-max-value="2"');
    options()[0]?.click(); // Apple
    options()[1]?.click(); // Banana → at cap (2)
    expect(tags().length).toBe(2);
    // The cap only blocks *new* selections; toggling a selected one off still works.
    options()[0]?.click();
    expect(options()[0]?.getAttribute("aria-selected")).toBe("false");
    expect(tags().length).toBe(1);
  });

  it("clears the active option when Escape closes the list", async () => {
    await mount();
    input().focus();
    pressKey(input(), "ArrowDown"); // open + move active onto an option
    expect(active()).toBeTruthy();
    pressKey(input(), "Escape");
    expect(list().hidden).toBe(true);
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  describe("an input that is absent at connect", () => {
    /**
     * The input may arrive after `connect()`, so nothing `connect()` reaches for
     * may dereference `inputTarget` unguarded: Stimulus throws on a missing
     * target, and a throw inside `connect()` skips everything after it — the chip
     * rebuild, the roving seed, the tag listeners, the hidden-field seed, the
     * outside-click listener — with no second chance to run them. These cases pin
     * each of those against a fixture whose input is inserted later.
     */
    const lateMarkup = `
      <div data-controller="stimeo--multi-select">
        <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
        <ul id="ms-late-list" role="listbox" aria-multiselectable="true" aria-label="Options"
            hidden data-stimeo--multi-select-target="list">
          <li id="ms-late-apple" role="option" aria-selected="true" data-value="apple"
              data-stimeo--multi-select-target="option"
              data-action="click->stimeo--multi-select#toggleOption">Apple</li>
          <li id="ms-late-banana" role="option" aria-selected="false" data-value="banana"
              data-stimeo--multi-select-target="option"
              data-action="click->stimeo--multi-select#toggleOption">Banana</li>
        </ul>
        <div data-stimeo--multi-select-target="fields"></div>
        <template data-stimeo--multi-select-target="tagTemplate">
          <li data-stimeo--multi-select-target="tag">
            <span data-stimeo--multi-select-target="label"></span>
            <button type="button" tabindex="-1" aria-label="Remove {label}"
                    data-stimeo--multi-select-target="remove">×</button>
          </li>
        </template>
      </div>`;

    const mountLate = async () => {
      document.body.innerHTML = lateMarkup;
      application = Application.start();
      application.register("stimeo--multi-select", MultiSelectController);
      await tick();
    };

    /** Inserts the input the consumer renders after connect. */
    const addInput = async () => {
      const late = document.createElement("input");
      late.type = "text";
      late.setAttribute("role", "combobox");
      late.setAttribute("aria-expanded", "false");
      late.setAttribute("aria-autocomplete", "list");
      late.setAttribute("aria-controls", "ms-late-list");
      late.setAttribute("aria-label", "Fruits");
      late.setAttribute("data-stimeo--multi-select-target", "input");
      late.setAttribute(
        "data-action",
        `input->stimeo--multi-select#filter
         keydown->stimeo--multi-select#onKeydown
         focus->stimeo--multi-select#open`,
      );
      root().insertBefore(late, root().firstChild);
      await tick();
      return late;
    };

    it("seeds the hidden fields from the pre-selected options", async () => {
      // A half-initialised widget looks fine on screen (the options carry their
      // own `aria-selected`) but submits nothing.
      await mountLate();

      expect(fields().map((f) => f.value)).toEqual(["apple"]);
    });

    it("builds the chips and seeds the roving tab stop", async () => {
      await mountLate();

      expect(tags().length).toBe(1);
      expect(buttons().map((b) => b.tabIndex)).toEqual([0]);
    });

    it("wires the chip listeners, so a chip can still be removed", async () => {
      await mountLate();
      const button = buttons()[0];
      button?.focus();

      pressKey(button as HTMLElement, "Delete");

      expect(tags().length).toBe(0);
      expect(options()[0]?.getAttribute("aria-selected")).toBe("false");
      expect(fields()).toEqual([]);
    });

    it("keeps focus inside the widget when the last chip is removed", async () => {
      // The chip that had focus is gone and there is no input to hand it back to,
      // so the browser drops focus to `<body>` — the keyboard user loses their
      // place on the page. The widget borrows a programmatic tab stop instead,
      // the same rescue `overflow-menu` and `pagination` already use.
      await mountLate();
      const button = buttons()[0];
      button?.focus();

      pressKey(button as HTMLElement, "Delete");

      expect(tags().length).toBe(0);
      expect(document.activeElement).toBe(root());
      expect(root().getAttribute("tabindex")).toBe("-1");
    });

    it("does not steal focus when the last chip is removed from elsewhere", async () => {
      // The rescue must only fire when focus went down with the chip. A chip
      // removed programmatically while the user is somewhere else on the page
      // must not yank them back into the widget.
      await mountLate();
      const outside = document.createElement("button");
      outside.type = "button";
      outside.textContent = "Elsewhere";
      document.body.appendChild(outside);
      outside.focus();

      buttons()[0]?.click(); // the chip's own remove button, activated out of band

      expect(tags().length).toBe(0);
      expect(document.activeElement).toBe(outside);
      expect(root().hasAttribute("tabindex")).toBe(false);
    });

    it("gives back the borrowed tab stop a page restored from the cache carries", async () => {
      await mountLate();
      const button = buttons()[0];
      button?.focus();
      pressKey(button as HTMLElement, "Delete");
      expect(root().getAttribute("tabindex")).toBe("-1");

      application = await restoreFromCache(application, (restored) =>
        restored.register("stimeo--multi-select", MultiSelectController),
      );

      expect(root().hasAttribute("tabindex")).toBe(false);
      expect(
        root()
          .getAttributeNames()
          .filter((name) => name.endsWith("-loan")),
      ).toEqual([]);
    });

    it("hands the borrowed tab stop back on disconnect", async () => {
      await mountLate();
      const button = buttons()[0];
      button?.focus();
      pressKey(button as HTMLElement, "Delete");
      expect(root().getAttribute("tabindex")).toBe("-1");

      disconnectAndStopApplication(application);

      expect(root().hasAttribute("tabindex")).toBe(false);
    });

    it("keeps a borrowed tab stop through turbo:before-cache, which also fires on a page that stays", async () => {
      await mountLate();
      const button = buttons()[0];
      button?.focus();
      pressKey(button as HTMLElement, "Delete");
      expect(root().getAttribute("tabindex")).toBe("-1");

      document.dispatchEvent(new Event("turbo:before-cache"));

      expect(root().getAttribute("tabindex")).toBe("-1");
      expect(document.activeElement).toBe(root());
    });

    it("keeps a consumer-authored tabindex of -1 on the root", async () => {
      // Both layers of the ownership check earn their keep. The value alone is
      // ambiguous — `-1` is exactly what a borrow looks like — so the flag has to
      // say whether this instance lent anything at all. A root the consumer
      // already made programmatically focusable is never borrowed from.
      await mountLate();
      root().setAttribute("tabindex", "-1");
      const button = buttons()[0];
      button?.focus();

      pressKey(button as HTMLElement, "Delete");
      expect(document.activeElement).toBe(root());

      disconnectAndStopApplication(application);

      expect(root().getAttribute("tabindex")).toBe("-1");
    });

    it("leaves a borrowed tab stop the consumer has since taken over", async () => {
      // Owning the borrow is not enough: the value has to still be the one this
      // instance wrote. A consumer that made the root a real Tab stop after the
      // rescue owns it now, and teardown must not undo that.
      await mountLate();
      const button = buttons()[0];
      button?.focus();
      pressKey(button as HTMLElement, "Delete");
      expect(root().getAttribute("tabindex")).toBe("-1");

      root().setAttribute("tabindex", "0");
      disconnectAndStopApplication(application);

      expect(root().getAttribute("tabindex")).toBe("0");
    });

    it("never takes a consumer-authored tabindex on the root", async () => {
      // Only the value this instance borrowed may be handed back. A root the
      // consumer made focusable itself keeps both its value and its presence —
      // the same ownership rule `pagination` and `scroll-visibility` follow.
      await mountLate();
      root().setAttribute("tabindex", "0");
      const button = buttons()[0];
      button?.focus();

      pressKey(button as HTMLElement, "Delete");

      expect(document.activeElement).toBe(root());
      expect(root().getAttribute("tabindex")).toBe("0");

      disconnectAndStopApplication(application);

      expect(root().getAttribute("tabindex")).toBe("0");
    });

    it("registers the outside-click listener, so the list closes once the input arrives", async () => {
      await mountLate();
      const late = await addInput();

      late.value = "ap";
      late.dispatchEvent(new Event("input", { bubbles: true }));
      expect(list().hidden).toBe(false);

      document.body.click();

      expect(list().hidden).toBe(true);
    });

    it("still selects an option by click", async () => {
      // Options carry their own `data-action`, so the primary selection path does
      // not go through the input at all. It re-homes focus to the input
      // afterwards — which must degrade to leaving focus alone, not throwing
      // after the selection already changed.
      await mountLate();

      options()[1]?.click();

      expect(options()[1]?.getAttribute("aria-selected")).toBe("true");
      expect(tags().length).toBe(2);
      expect(fields().map((f) => f.value)).toEqual(["apple", "banana"]);
    });

    it("stops at the last chip on ArrowRight instead of throwing", async () => {
      // The chip list hands focus back to the input past its last button; with no
      // input the roving tab stop must simply stay where it is.
      await mountLate();
      options()[1]?.click();
      const last = buttons()[buttons().length - 1];
      last?.focus();

      pressKey(last as HTMLElement, "ArrowRight");

      expect(document.activeElement).toBe(last);
      expect(tags().length).toBe(2);
    });

    it("does not throw from the public open / close actions", async () => {
      // Both are declared actions, so a consumer can wire them to any element —
      // not only to the input that may not exist yet.
      await mountLate();

      expect(() => controller().open()).not.toThrow();
      expect(() => controller().close()).not.toThrow();
    });

    it("does not throw from filtering or keyboard actions without an input", async () => {
      await mountLate();
      const event = keyEvent("ArrowDown");

      expect(() => controller().filter()).not.toThrow();
      expect(() => controller().onKeydown(event)).not.toThrow();
      expect(event.defaultPrevented).toBe(false);
    });
  });

  it("no-ops instead of throwing when the list target is absent", async () => {
    // The other half of the same tolerance open() / close() declare. Guarding
    // only the input would leave `listTarget.hidden` to throw from the very same
    // two methods, one target over.
    await mount();
    input().focus();
    pressKey(input(), "ArrowDown");
    list().remove();

    expect(() => controller().close()).not.toThrow();
    expect(() => controller().open()).not.toThrow();
  });

  it("still closes the list on an outside click after the input is removed", async () => {
    // The tolerance above must not trade one broken contract for another: with the
    // input gone the widget cannot update ARIA, but the popup itself must still
    // come down — otherwise a detached listbox floats over the page for the rest
    // of the session. Only close()'s ARIA half may be guarded; guarding the
    // *whole* of it would stop the popup closing once the input is removed.
    await mount();
    input().focus();
    pressKey(input(), "ArrowDown");
    expect(list().hidden).toBe(false);

    input().remove();
    document.body.click();

    expect(list().hidden).toBe(true);
  });

  it("clears the active option when it closes without an input", async () => {
    // Guarding the ARIA half must not take the *state* half with it. A closed list
    // whose option still reads `data-active` is lying about itself, and the stale
    // `#activeOption` is what breaks the re-open below.
    await mount();
    input().focus();
    pressKey(input(), "ArrowDown");
    expect(options().filter((o) => o.hasAttribute("data-active")).length).toBe(1);

    input().remove();
    document.body.click();

    expect(options().some((o) => o.hasAttribute("data-active"))).toBe(false);
  });

  it("restores aria-activedescendant when a replacement input opens the list", async () => {
    // The failure this guards: `open()` only seeds an active option when there is
    // none, so a stale `#activeOption` left behind by a close without an input
    // makes the *next* open skip the seeding entirely. The list would come up with
    // no `aria-activedescendant` at all — visible to sighted users through
    // `data-active`, invisible to assistive technology.
    await mount();
    input().focus();
    pressKey(input(), "ArrowDown");
    input().remove();
    document.body.click();

    const replacement = document.createElement("input");
    replacement.type = "text";
    replacement.setAttribute("role", "combobox");
    replacement.setAttribute("aria-expanded", "false");
    replacement.setAttribute("aria-controls", "ms-list");
    replacement.setAttribute("aria-label", "Fruits");
    replacement.setAttribute("data-stimeo--multi-select-target", "input");
    root().insertBefore(replacement, root().firstChild);
    await tick();

    controller().open();

    expect(list().hidden).toBe(false);
    expect(replacement.getAttribute("aria-expanded")).toBe("true");
    expect(replacement.getAttribute("aria-activedescendant")).toBe("ms-apple");
    expect(options()[0]?.hasAttribute("data-active")).toBe(true);
  });

  it("re-describes the widget on an input swapped in while the list is open", async () => {
    // A Turbo Stream (or any `replaceWith`) can hand the widget a fresh input
    // without the popup ever closing. The new node carries only its authored
    // ARIA, while the controller still holds the open list and the active
    // option — so nothing tells assistive technology what is on screen unless
    // the target callback re-describes it. Closing first is not required, which
    // is why the close-then-reopen case above does not cover this.
    await mount();
    input().focus();
    pressKey(input(), "ArrowDown");
    const activeId = active();
    expect(list().hidden).toBe(false);
    expect(activeId).toBeTruthy();

    const replacement = document.createElement("input");
    replacement.type = "text";
    replacement.setAttribute("role", "combobox");
    replacement.setAttribute("aria-expanded", "false");
    replacement.setAttribute("aria-controls", "ms-list");
    replacement.setAttribute("aria-label", "Fruits");
    replacement.setAttribute("data-stimeo--multi-select-target", "input");
    input().replaceWith(replacement);
    await tick();

    expect(replacement.getAttribute("aria-expanded")).toBe("true");
    expect(replacement.getAttribute("aria-activedescendant")).toBe(activeId);
  });

  it("describes the widget to an input swapped in before the reconcile pass runs", async () => {
    await mount();
    controller().open();
    const activeId = active();
    const former = input();
    const fresh = former.cloneNode() as HTMLInputElement;
    fresh.setAttribute("aria-expanded", "false");
    fresh.removeAttribute("aria-activedescendant");
    former.replaceWith(fresh);
    controller().inputTargetDisconnected(former);

    expect(fresh.getAttribute("aria-expanded")).toBe("true");
    expect(fresh.getAttribute("aria-activedescendant")).toBe(activeId);
    await tick();
  });

  it("re-describes a closed widget on an input swapped in", async () => {
    // The mirror case: a swap while the list is closed must not leave the fresh
    // node claiming an active option the widget does not have.
    await mount();
    input().focus();
    pressKey(input(), "ArrowDown");
    pressKey(input(), "Escape");
    expect(list().hidden).toBe(true);

    const replacement = document.createElement("input");
    replacement.type = "text";
    replacement.setAttribute("role", "combobox");
    replacement.setAttribute("aria-expanded", "true");
    replacement.setAttribute("aria-activedescendant", "ms-apple");
    replacement.setAttribute("aria-controls", "ms-list");
    replacement.setAttribute("aria-label", "Fruits");
    replacement.setAttribute("data-stimeo--multi-select-target", "input");
    input().replaceWith(replacement);
    await tick();

    expect(replacement.getAttribute("aria-expanded")).toBe("false");
    expect(replacement.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("describes the open widget to an input that arrives after the last one left", async () => {
    await mount();
    controller().open();
    const activeId = input().getAttribute("aria-activedescendant");
    const original = input();
    const fresh = original.cloneNode() as HTMLInputElement;
    fresh.setAttribute("aria-expanded", "false");
    fresh.removeAttribute("aria-activedescendant");
    original.remove();
    await tick();
    // Nothing departs in this batch, so the arrival is the only callback that can describe it.
    list().before(fresh);
    await tick();

    expect(fresh.getAttribute("aria-expanded")).toBe("true");
    expect(fresh.getAttribute("aria-activedescendant")).toBe(activeId);
  });

  it("re-describes an input that stays after an earlier one leaves, once the list opened meanwhile", async () => {
    await mount();
    const original = input();
    const successor = original.cloneNode() as HTMLInputElement;
    original.after(successor);
    await tick();
    controller().open();
    const activeId = original.getAttribute("aria-activedescendant");
    expect(activeId).toBeTruthy();
    original.remove();
    await tick();

    expect(input()).toBe(successor);
    expect(successor.getAttribute("aria-expanded")).toBe("true");
    expect(successor.getAttribute("aria-activedescendant")).toBe(activeId);
  });

  it("says nothing when it re-describes an input left behind", async () => {
    await mount();
    const original = input();
    const successor = original.cloneNode() as HTMLInputElement;
    original.after(successor);
    await tick();
    controller().open();
    const reports: string[] = [];
    const listening = new AbortController();
    for (const type of [
      "stimeo--multi-select:change",
      "stimeo--multi-select:reconcile",
      "stimeo--multi-select:filter",
    ]) {
      root().addEventListener(type, () => reports.push(type), { signal: listening.signal });
    }
    const commits = captureFieldCommits();
    original.remove();
    await tick();
    listening.abort();
    commits.stop();

    expect(successor.getAttribute("aria-expanded")).toBe("true");
    expect(reports).toEqual([]);
    expect(commits.seen).toEqual([]);
    expect(announcements).toEqual([]);
  });

  it("keeps the list when its only input leaves", async () => {
    await mount();
    controller().open();
    const leaving = input();
    leaving.remove();
    await tick();

    expect(() => controller().inputTargetDisconnected(leaving)).not.toThrow();
    expect(list().hidden).toBe(false);
  });

  it("describes nothing from an input departure delivered after disconnect", async () => {
    await mount();
    controller().open();
    const instance = controller();
    instance.disconnect();
    // The page rewrites the input once the controller is gone; the departure
    // Stimulus delivers after `disconnect()` must leave that alone.
    input().setAttribute("aria-expanded", "false");

    instance.inputTargetDisconnected(input());

    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("gives the authored ARIA back to an input that stops being the input", async () => {
    await mount();
    controller().open();
    const former = input();
    expect(former.getAttribute("aria-expanded")).toBe("true");
    expect(former.getAttribute("aria-activedescendant")).toBe("ms-apple");

    // The element stays; only the attribute naming it the input goes.
    former.removeAttribute("data-stimeo--multi-select-target");
    await tick();

    expect(former.getAttribute("aria-expanded")).toBe("false");
    expect(former.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("keeps an active descendant the page wrote on an input that stops being the input", async () => {
    await mount();
    controller().open();
    const former = input();
    former.setAttribute("aria-activedescendant", "ms-cherry");

    former.removeAttribute("data-stimeo--multi-select-target");
    await tick();

    expect(former.getAttribute("aria-activedescendant")).toBe("ms-cherry");
    expect(former.getAttribute("aria-expanded")).toBe("false");
  });

  it("gives the input back its own ARIA when the widget loses its controller", async () => {
    await mount();
    controller().open();
    const departed = input();

    root().removeAttribute("data-controller");
    await tick();

    expect(departed.getAttribute("aria-expanded")).toBe("false");
    expect(departed.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("keeps what it wrote on an input that moves within the widget", async () => {
    await mount();
    controller().open();
    const moving = input();

    const writes = await attributeWrites(moving, ["aria-expanded", "aria-activedescendant"], () =>
      root().append(moving),
    );

    expect(moving.getAttribute("aria-expanded")).toBe("true");
    expect(moving.getAttribute("aria-activedescendant")).toBe("ms-apple");
    // A write that replaced a value other than the final one means the input was
    // handed back on the way; a rewrite of the same value does not.
    const transient = writes.filter(
      (write) => write.oldValue !== moving.getAttribute(write.attributeName ?? ""),
    );
    expect(transient.map((write) => write.attributeName)).toEqual([]);
  });

  it("keeps what it wrote on the input and list when the whole widget leaves the page", async () => {
    await mount();
    controller().open();
    const keptInput = input();
    const keptList = list();

    root().remove();
    await tick();

    expect(keptInput.getAttribute("aria-expanded")).toBe("true");
    expect(keptInput.getAttribute("aria-activedescendant")).toBe("ms-apple");
    expect(keptList.hidden).toBe(false);
  });

  describe("a list target that is replaced or stays after an earlier one leaves", () => {
    it.each(["settled", "same task", "no target"])(
      "uses Escape to close an open list with replacement timing %s",
      async (timing) => {
        await mount();
        controller().open();
        const original = list();
        const successor = original.cloneNode(true) as HTMLElement;
        successor.hidden = true;
        if (timing === "no target") original.remove();
        else original.replaceWith(successor);
        if (timing !== "same task") await tick();

        const escapeEvent = pressKey(input(), "Escape");
        expect(escapeEvent.defaultPrevented).toBe(true);
        expect(input().getAttribute("aria-expanded")).toBe("false");
        if (timing === "no target") root().append(successor);
        await tick();
        expect(successor.hidden).toBe(true);
        expect(active()).toBeNull();
      },
    );

    it("moves ArrowDown to the next option on the same task that replaces the open list", async () => {
      await mount();
      input().focus();
      expect(active()).toBe("ms-apple");
      const successor = list().cloneNode(true) as HTMLElement;
      successor.hidden = true;
      list().replaceWith(successor);

      expect(pressKey(input(), "ArrowDown").defaultPrevented).toBe(true);
      expect(successor.hidden).toBe(false);
      await tick();
      expect(successor.hidden).toBe(false);
      expect(active()).toBe("ms-banana");
    });

    it("retains an open action taken before a replacement list arrives", async () => {
      await mount();
      const successor = list().cloneNode(true) as HTMLElement;
      list().remove();
      await tick();

      controller().open();
      expect(input().getAttribute("aria-expanded")).toBe("true");
      root().append(successor);
      await tick();
      expect(successor.hidden).toBe(false);
      expect(active()).toBe("ms-apple");
    });

    it("keeps a list swapped in while open, with its active option", async () => {
      await mount();
      input().focus();
      pressKey(input(), "ArrowDown");
      const activeId = active();
      expect(activeId).toBeTruthy();
      const successor = list().cloneNode(true) as HTMLElement;
      successor.hidden = true;
      list().replaceWith(successor);
      await tick();

      expect(list()).toBe(successor);
      expect(successor.hidden).toBe(false);
      expect(input().getAttribute("aria-expanded")).toBe("true");
      expect(active()).toBe(activeId);
    });

    it("opens the list that stays after an earlier one leaves, once the widget opened meanwhile", async () => {
      await mount();
      const original = list();
      const successor = original.cloneNode(false) as HTMLElement;
      successor.id = "ms-list-next";
      original.after(successor);
      await tick();
      controller().open();
      original.remove();
      await tick();

      expect(list()).toBe(successor);
      expect(successor.hidden).toBe(false);
      expect(input().getAttribute("aria-expanded")).toBe("true");
    });

    it("keeps the list that stays closed while the widget is closed", async () => {
      await mount();
      const original = list();
      const successor = original.cloneNode(false) as HTMLElement;
      successor.id = "ms-list-next";
      successor.hidden = false;
      original.after(successor);
      await tick();
      original.remove();
      await tick();

      expect(list()).toBe(successor);
      expect(successor.hidden).toBe(true);
    });

    it("hides a list that arrives while there is no input to open it", async () => {
      await mount();
      input().remove();
      await tick();
      const late = list().cloneNode(false) as HTMLElement;
      late.id = "ms-list-next";
      late.hidden = false;
      list().replaceWith(late);
      await tick();

      expect(late.hidden).toBe(true);
    });

    it("says nothing when it brings a swapped-in list in line", async () => {
      await mount();
      options()[0]?.click();
      controller().open();
      announcements = [];
      const reports: string[] = [];
      const listening = new AbortController();
      for (const type of [
        "stimeo--multi-select:change",
        "stimeo--multi-select:reconcile",
        "stimeo--multi-select:filter",
      ]) {
        root().addEventListener(type, () => reports.push(type), { signal: listening.signal });
      }
      const commits = captureFieldCommits();
      const successor = list().cloneNode(true) as HTMLElement;
      successor.hidden = true;
      list().replaceWith(successor);
      await tick();
      listening.abort();
      commits.stop();

      expect(successor.hidden).toBe(false);
      expect(selected()).toEqual(["true", "false", "false"]);
      expect(reports).toEqual([]);
      expect(commits.seen).toEqual([]);
      expect(announcements).toEqual([]);
    });

    it("gives the authored hidden back to a list that stops being the list", async () => {
      await mount();
      controller().open();
      const former = list();
      expect(former.hidden).toBe(false);
      // The element stays; only the attribute naming it the list goes.
      former.removeAttribute("data-stimeo--multi-select-target");
      await tick();

      expect(former.hidden).toBe(true);
    });

    it("keeps the widget when its only list leaves", async () => {
      await mount();
      controller().open();
      const leaving = list();
      leaving.remove();
      await tick();

      expect(() => controller().listTargetDisconnected(leaving)).not.toThrow();
      expect(input().getAttribute("aria-expanded")).toBe("true");
    });

    it("writes nothing to lists from callbacks delivered after disconnect", async () => {
      await mount();
      controller().open();
      const instance = controller();
      instance.disconnect();
      // The page hides the list once the controller is gone; the callbacks Stimulus
      // delivers after `disconnect()` must leave that alone.
      list().hidden = true;
      const late = list().cloneNode(false) as HTMLElement;
      late.hidden = true;

      instance.listTargetDisconnected(list());
      instance.listTargetConnected(late);

      expect(list().hidden).toBe(true);
      expect(late.hidden).toBe(true);
    });

    it("closes over a list that loses its mark and reopens it with an active option when the mark returns", async () => {
      await mount();
      controller().open();
      const element = list();
      expect(active()).toBeTruthy();

      element.removeAttribute("data-stimeo--multi-select-target");
      await tick();
      // No list is left, so the reconcile pass drops the active option.
      expect(active()).toBeNull();
      expect(options().some((option) => option.hasAttribute("data-active"))).toBe(false);

      element.setAttribute("data-stimeo--multi-select-target", "list");
      await tick();
      // The input still says the widget is open, and the pass seeds an active option.
      expect(element.hidden).toBe(false);
      expect(active()).toBe("ms-apple");
    });

    it("gives the list back its own hidden when the widget loses its controller", async () => {
      await mount();
      controller().open();
      const departed = list();

      root().removeAttribute("data-controller");
      await tick();

      expect(departed.hidden).toBe(true);
    });

    it("keeps what it wrote on a list that moves within the widget", async () => {
      await mount();
      controller().open();
      const moving = list();

      const writes = await attributeWrites(moving, ["hidden"], () => root().append(moving));

      expect(moving.hidden).toBe(false);
      // `hidden` is written only when it changes, so any write means the list was
      // handed back on the way.
      expect(writes.map((write) => write.attributeName)).toEqual([]);
    });

    it("keeps the widget closed on the list that stays once the page hid the list it opened", async () => {
      await mount();
      controller().open();
      const original = list();
      // The page closes the list itself, behind the widget's back.
      original.hidden = true;
      const successor = original.cloneNode(false) as HTMLElement;
      successor.id = "ms-list-next";
      original.after(successor);
      await tick();
      original.remove();
      await tick();

      expect(list()).toBe(successor);
      expect(successor.hidden).toBe(true);
      expect(input().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps the widget closed on the list that stays when the page hid the open list after it arrived", async () => {
      await mount();
      controller().open();
      const original = list();
      const successor = original.cloneNode(false) as HTMLElement;
      successor.id = "ms-list-next";
      original.after(successor);
      await tick();
      original.hidden = true;
      await tick();
      original.remove();
      await tick();

      expect(list()).toBe(successor);
      expect(successor.hidden).toBe(true);
      expect(input().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps the widget closed on a list that replaces, in a later task, the open list the page hid", async () => {
      await mount();
      controller().open();
      const original = list();
      original.hidden = true;
      await tick();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.id = "ms-list-next";
      successor.hidden = false;
      original.replaceWith(successor);
      await tick();

      expect(list()).toBe(successor);
      expect(successor.hidden).toBe(true);
      expect(input().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps the widget closed on a list added, as the hidden open list leaves, in one later task", async () => {
      await mount();
      controller().open();
      const original = list();
      original.hidden = true;
      await tick();
      const successor = original.cloneNode(false) as HTMLElement;
      successor.id = "ms-list-next";
      successor.hidden = false;
      // The arrival is reported before the departure.
      original.after(successor);
      original.remove();
      await tick();

      expect(list()).toBe(successor);
      expect(successor.hidden).toBe(true);
      expect(input().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps the widget closed on a list that arrives in front of the open list the page hid", async () => {
      await mount();
      controller().open();
      const original = list();
      original.hidden = true;
      await tick();
      const successor = original.cloneNode(false) as HTMLElement;
      successor.id = "ms-list-next";
      successor.hidden = false;
      original.before(successor);
      await tick();

      expect(list()).toBe(successor);
      expect(successor.hidden).toBe(true);
      expect(input().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps the widget closed on a list that arrives after its only list, hidden by the page, left", async () => {
      await mount();
      controller().open();
      const original = list();
      const late = original.cloneNode(false) as HTMLElement;
      late.id = "ms-list-next";
      late.hidden = false;
      original.hidden = true;
      await tick();
      original.remove();
      await tick();
      input().after(late);
      await tick();

      expect(list()).toBe(late);
      expect(late.hidden).toBe(true);
      expect(input().getAttribute("aria-expanded")).toBe("false");
    });

    it("writes nothing to a list that arrives in front after disconnect", async () => {
      await mount();
      controller().open();
      const instance = controller();
      instance.disconnect();
      const late = list().cloneNode(false) as HTMLElement;
      late.id = "ms-list-late";
      late.hidden = true;
      list().before(late);

      instance.listTargetConnected(late);

      expect(late.hidden).toBe(true);
    });

    it("writes nothing to the list that stays from a departure delivered after disconnect", async () => {
      await mount();
      const original = list();
      const successor = original.cloneNode(false) as HTMLElement;
      successor.id = "ms-list-next";
      original.after(successor);
      await tick();
      controller().open();
      const instance = controller();
      instance.disconnect();
      original.remove();

      instance.listTargetDisconnected(original);

      expect(successor.hidden).toBe(true);
    });
  });

  describe("an input and a list swapped together", () => {
    /** A fresh input in the server's resting markup. */
    const freshInput = () => {
      const fresh = input().cloneNode() as HTMLInputElement;
      fresh.setAttribute("aria-expanded", "false");
      fresh.removeAttribute("aria-activedescendant");
      return fresh;
    };
    /** A fresh list in the server's resting markup. */
    const freshList = () => {
      const fresh = list().cloneNode(true) as HTMLElement;
      fresh.hidden = true;
      return fresh;
    };

    it("keeps an open widget open when the input is swapped before the list", async () => {
      await mount();
      controller().open();
      const activeId = active();
      const nextInput = freshInput();
      const nextList = freshList();

      input().replaceWith(nextInput);
      list().replaceWith(nextList);
      await tick();

      expect(nextList.hidden).toBe(false);
      expect(nextInput.getAttribute("aria-expanded")).toBe("true");
      expect(nextInput.getAttribute("aria-activedescendant")).toBe(activeId);
    });

    it("keeps an open widget open when the list is swapped before the input", async () => {
      await mount();
      controller().open();
      const activeId = active();
      const nextInput = freshInput();
      const nextList = freshList();

      list().replaceWith(nextList);
      input().replaceWith(nextInput);
      await tick();

      expect(nextList.hidden).toBe(false);
      expect(nextInput.getAttribute("aria-expanded")).toBe("true");
      expect(nextInput.getAttribute("aria-activedescendant")).toBe(activeId);
    });

    it("keeps a closed widget closed when both are swapped", async () => {
      await mount();
      const nextInput = freshInput();
      nextInput.setAttribute("aria-expanded", "true");
      const nextList = freshList();
      nextList.hidden = false;

      input().replaceWith(nextInput);
      list().replaceWith(nextList);
      await tick();

      expect(nextList.hidden).toBe(true);
      expect(nextInput.getAttribute("aria-expanded")).toBe("false");
    });

    it("says nothing when it keeps the widget open across the swap", async () => {
      await mount();
      options()[0]?.click();
      controller().open();
      announcements = [];
      const reports: string[] = [];
      const listening = new AbortController();
      for (const type of [
        "stimeo--multi-select:change",
        "stimeo--multi-select:reconcile",
        "stimeo--multi-select:filter",
      ]) {
        root().addEventListener(type, () => reports.push(type), { signal: listening.signal });
      }
      const commits = captureFieldCommits();
      const nextInput = freshInput();
      const nextList = freshList();

      input().replaceWith(nextInput);
      list().replaceWith(nextList);
      await tick();
      listening.abort();
      commits.stop();

      expect(nextList.hidden).toBe(false);
      expect(reports).toEqual([]);
      expect(commits.seen).toEqual([]);
      expect(announcements).toEqual([]);
    });
  });

  describe("runtime option removal", () => {
    it("does not create virtual focus while the list is closed", async () => {
      await mount();
      const first = options()[0] as HTMLElement;
      first.remove();
      const late = document.createElement("li");
      late.id = "ms-date";
      late.setAttribute("role", "option");
      late.setAttribute("aria-selected", "false");
      late.dataset.value = "date";
      late.setAttribute("data-stimeo--multi-select-target", "option");
      late.textContent = "Date";
      list().append(late);
      await tick();

      expect(list().hidden).toBe(true);
      expect(active()).toBeNull();
      expect(options().some((candidate) => candidate.hasAttribute("data-active"))).toBe(false);
    });

    it("keeps the surviving active option when an earlier option is removed", async () => {
      await mount();
      // Focusing opens the list; close it so the key reaches the closed-state handler.
      input().focus();
      controller().close();
      pressKey(input(), "ArrowDown"); // Apple
      pressKey(input(), "ArrowDown"); // Banana
      const apple = options()[0] as HTMLElement;
      const banana = options()[1] as HTMLElement;

      apple.remove();
      await tick();

      expect(active()).toBe(banana.id);
      expect(document.getElementById(active() ?? "")).toBe(banana);
      expect(options().filter((candidate) => candidate.hasAttribute("data-active"))).toEqual([
        banana,
      ]);

      pressKey(input(), "Enter");
      expect(tags().map((tag) => tag.dataset.value)).toEqual(["banana"]);
    });

    it("ignores an active option that loses its target token and falls back to the first visible target", async () => {
      await mount();
      // Focusing opens the list; close it so the key reaches the closed-state handler.
      input().focus();
      controller().close();
      pressKey(input(), "ArrowDown"); // Apple
      pressKey(input(), "ArrowDown"); // Banana
      const banana = options()[1] as HTMLElement;

      banana.removeAttribute("data-stimeo--multi-select-target");
      // Target callbacks run from MutationObserver. Even before that callback, a
      // synchronously dispatched Enter must not commit the no-longer-current node.
      pressKey(input(), "Enter");
      expect(tags()).toEqual([]);

      await tick();

      const apple = options()[0] as HTMLElement;
      expect(active()).toBe(apple.id);
      expect(document.getElementById(active() ?? "")).toBe(apple);
      expect(banana.hasAttribute("data-active")).toBe(false);
      expect(banana.getAttribute("aria-selected")).toBe("false");
      expect(options().filter((candidate) => candidate.hasAttribute("data-active"))).toEqual([
        apple,
      ]);

      pressKey(input(), "Enter");
      expect(tags().map((tag) => tag.dataset.value)).toEqual(["apple"]);
    });

    it("ignores a click from an option after its target token is removed", async () => {
      await mount();
      // Focusing opens the list; close it so the key reaches the closed-state handler.
      input().focus();
      controller().close();
      pressKey(input(), "ArrowDown");
      const removed = options()[0] as HTMLElement;

      removed.removeAttribute("data-stimeo--multi-select-target");
      await tick();
      removed.click();

      expect(tags()).toEqual([]);
      expect(removed.getAttribute("aria-selected")).toBe("false");
    });

    it("transfers active state and commit ownership to a same-id replacement", async () => {
      await mount();
      // Focusing opens the list; close it so the key reaches the closed-state handler.
      input().focus();
      controller().close();
      pressKey(input(), "ArrowDown"); // Apple
      pressKey(input(), "ArrowDown"); // Banana
      const previous = options()[1] as HTMLElement;
      const replacement = document.createElement("li");
      replacement.id = previous.id;
      replacement.setAttribute("role", "option");
      replacement.setAttribute("aria-selected", "false");
      replacement.dataset.value = "blueberry";
      replacement.setAttribute("data-stimeo--multi-select-target", "option");
      replacement.textContent = "Blueberry";

      previous.replaceWith(replacement);
      await tick();

      expect(previous.hasAttribute("data-active")).toBe(false);
      expect(active()).toBe(replacement.id);
      expect(document.getElementById(active() ?? "")).toBe(replacement);
      expect(replacement.hasAttribute("data-active")).toBe(true);

      pressKey(input(), "Enter");
      expect(tags().map((tag) => tag.dataset.value)).toEqual(["blueberry"]);
      expect(replacement.getAttribute("aria-selected")).toBe("true");
    });

    it("does not synchronously commit a hidden same-id replacement", async () => {
      await mount();
      // Focusing opens the list; close it so the key reaches the closed-state handler.
      input().focus();
      controller().close();
      pressKey(input(), "ArrowDown"); // Apple
      const previous = options()[0] as HTMLElement;
      const replacement = document.createElement("li");
      replacement.id = previous.id;
      replacement.hidden = true;
      replacement.setAttribute("role", "option");
      replacement.setAttribute("aria-selected", "false");
      replacement.dataset.value = "hidden-apple";
      replacement.setAttribute("data-stimeo--multi-select-target", "option");
      replacement.textContent = "Hidden Apple";

      previous.replaceWith(replacement);
      pressKey(input(), "Enter");

      expect(tags()).toEqual([]);
      await tick();
      const firstVisible = options().find((option) => !option.hidden) as HTMLElement;
      expect(firstVisible.dataset.value).toBe("banana");
      expect(active()).toBe(firstVisible.id);
      expect(firstVisible.hasAttribute("data-active")).toBe(true);
      expect(replacement.hasAttribute("data-active")).toBe(false);
    });

    it("never commits a removed node before its target-disconnected callback runs", async () => {
      await mount();
      // Focusing opens the list; close it so the key reaches the closed-state handler.
      input().focus();
      controller().close();
      pressKey(input(), "ArrowDown"); // Apple
      pressKey(input(), "ArrowDown"); // Banana
      const banana = options()[1] as HTMLElement;

      banana.remove();
      // Stimulus observes this removal asynchronously. The key path still has to
      // resolve against the current DOM rather than the detached stored node.
      pressKey(input(), "Enter");

      expect(tags()).toEqual([]);
      await tick();
      const apple = options()[0] as HTMLElement;
      expect(banana.hasAttribute("data-active")).toBe(false);
      expect(active()).toBe(apple.id);
      expect(document.getElementById(active() ?? "")).toBe(apple);
    });

    it("clears virtual focus when the last option is removed", async () => {
      await mount();
      // Focusing opens the list; close it so the key reaches the closed-state handler.
      input().focus();
      controller().close();
      for (const candidate of options().slice(1)) candidate.remove();
      await tick();
      pressKey(input(), "ArrowDown");
      const last = options()[0] as HTMLElement;
      expect(active()).toBe(last.id);

      last.remove();
      await tick();

      expect(active()).toBeNull();
      expect(last.hasAttribute("data-active")).toBe(false);
      expect(options().some((candidate) => candidate.hasAttribute("data-active"))).toBe(false);
      const enter = pressKey(input(), "Enter");
      expect(enter.defaultPrevented).toBe(false);
      expect(tags()).toEqual([]);
    });
  });

  describe("the authored option baseline", () => {
    it("gives every option an explicit value without dropping any selection", async () => {
      // APG has every selectable but unselected option carry `aria-selected="false"`;
      // the controller writes it rather than relying on the role's implicit default.
      // Several `true` is normal here, so only the missing ones are filled.
      document.body.innerHTML = `
        <div data-controller="stimeo--multi-select">
          <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
          <input type="text" role="combobox" aria-expanded="false" aria-label="Fruits"
                 data-stimeo--multi-select-target="input" />
          <ul id="ms-list3" role="listbox" aria-multiselectable="true" aria-label="Options" hidden
              data-stimeo--multi-select-target="list">
            <li id="ms3-a" role="option" aria-selected="true" data-value="a"
                data-stimeo--multi-select-target="option">A</li>
            <li id="ms3-b" role="option" data-value="b"
                data-stimeo--multi-select-target="option">B</li>
            <li id="ms3-c" role="option" aria-selected="true" data-value="c"
                data-stimeo--multi-select-target="option">C</li>
          </ul>
          <div data-stimeo--multi-select-target="fields"></div>
          <template data-stimeo--multi-select-target="tagTemplate">
            <li data-stimeo--multi-select-target="tag">
              <span data-stimeo--multi-select-target="label"></span>
              <button type="button" tabindex="-1" aria-label="Remove {label}"
                      data-stimeo--multi-select-target="remove">×</button>
            </li>
          </template>
        </div>`;
      application = Application.start();
      application.register("stimeo--multi-select", MultiSelectController);
      await tick();

      expect(selected()).toEqual(["true", "false", "true"]);
      expect(fields().map((f) => f.value)).toEqual(["a", "c"]);
    });

    it("re-derives chips and fields when the candidate list is emptied", async () => {
      // Emptying the existing list removes option targets without adding any. Their
      // disconnection triggers reconciliation.
      await mountFields("", "apple");
      expect(tags().length).toBe(1);
      expect(fields().map((f) => f.value)).toEqual(["apple"]);

      (document.getElementById("ms-list2") as HTMLElement).innerHTML = "";
      await tick();

      expect(tags().length).toBe(0);
      expect(fields()).toEqual([]);
    });

    it("re-reads the chip label when the option keeps its value but changes its label", async () => {
      // The value order alone does not say the chips are still correct: a server
      // can re-render the same candidate with a new label, and both the chip text
      // and its `Remove {label}` name are derived from the option.
      await mountFields("", "apple");
      const chipText = () =>
        (document.querySelector("[data-stimeo--multi-select-target~='label']") as HTMLElement)
          ?.textContent;
      const chipName = () => buttons()[0]?.getAttribute("aria-label");
      expect(chipText()).toBe("Apple");

      (document.getElementById("ms-list2") as HTMLElement).innerHTML = `
        <li id="ms2-apple" role="option" aria-selected="true" data-value="apple"
            data-stimeo--multi-select-target="option">Green Apple</li>`;
      await tick();

      expect(chipText()).toBe("Green Apple");
      expect(chipName()).toBe("Remove Green Apple");
    });

    it("keeps chip focus when an unrelated option is added", async () => {
      // The rebuild removes and recreates every chip, so running it for an option
      // that does not change the selection would drop the keyboard user out of
      // the chip they were on.
      await mountFields("", "apple");
      const button = buttons()[0] as HTMLButtonElement;
      button.focus();
      const repairs: string[][] = [];
      root().addEventListener("stimeo--multi-select:reconcile", (event) => {
        repairs.push((event as CustomEvent<{ values: string[] }>).detail.values);
      });
      expect(document.activeElement).toBe(button);
      const changes: string[][] = [];
      root().addEventListener("stimeo--multi-select:change", (event) => {
        changes.push((event as CustomEvent).detail.values);
      });

      const late = document.createElement("li");
      late.id = "ms2-cherry";
      late.setAttribute("role", "option");
      late.setAttribute("aria-selected", "false");
      late.dataset.value = "cherry";
      late.setAttribute("data-stimeo--multi-select-target", "option");
      late.textContent = "Cherry";
      (document.getElementById("ms-list2") as HTMLElement).appendChild(late);
      await tick();

      expect(document.activeElement).toBe(button);
      expect(tags().length).toBe(1);
      expect(changes).toEqual([]);
      expect(repairs).toEqual([]);
    });

    it("keeps chip focus when an unrelated option is added after selecting out of DOM order", async () => {
      // The chips are in selection order and the options in DOM order, so the two
      // lists hold the same values in different places. Comparing them position by
      // position would read every such selection as a changed set and rebuild the
      // chips on any unrelated option change, dropping focus to the body.
      await mount();
      options()[1]?.click(); // Banana
      options()[0]?.click(); // Apple
      expect(tags().map((tag) => tag.dataset.value)).toEqual(["banana", "apple"]);
      const button = buttons()[0] as HTMLButtonElement;
      button.focus();

      const late = document.createElement("li");
      late.setAttribute("role", "option");
      late.setAttribute("aria-selected", "false");
      late.dataset.value = "date";
      late.setAttribute("data-stimeo--multi-select-target", "option");
      late.textContent = "Date";
      (document.getElementById("ms-list") as HTMLElement).appendChild(late);
      await tick();

      expect(document.activeElement).toBe(button);
      expect(tags().map((tag) => tag.dataset.value)).toEqual(["banana", "apple"]);
    });

    it.each(["template target", "remove-button name"])(
      "leaves the chip untouched when the %s disappears",
      async (missing) => {
        await mountFields("", "apple");
        const template = root().querySelector<HTMLTemplateElement>(
          '[data-stimeo--multi-select-target="tagTemplate"]',
        ) as HTMLTemplateElement;
        if (missing === "template target") {
          template.removeAttribute("data-stimeo--multi-select-target");
        } else {
          template.content
            .querySelector<HTMLButtonElement>('button[data-stimeo--multi-select-target~="remove"]')
            ?.removeAttribute("aria-label");
        }

        (document.getElementById("ms-list2") as HTMLElement).innerHTML = `
          <li id="ms2-apple" role="option" aria-selected="true" data-value="apple"
              data-stimeo--multi-select-target="option">Green Apple</li>`;
        await tick();

        // Relabelling is one transaction: without a name this template can
        // produce, the visible text stays put too, so the button never names a
        // value the chip no longer shows.
        expect(
          tags()[0]?.querySelector<HTMLElement>('[data-stimeo--multi-select-target~="label"]')
            ?.textContent,
        ).toBe("Apple");
        expect(buttons()[0]?.getAttribute("aria-label")).toBe("Remove Apple");
      },
    );

    it("relabels a chip whose row is its own label and button", async () => {
      // The row names every part it plays. A relabel reads the label and the button
      // off the chip, so both have to resolve to the chip itself.
      document.body.innerHTML = `
  <div data-controller="stimeo--multi-select">
    <div data-stimeo--multi-select-target="tags" aria-label="Selected"></div>
    <input type="text" role="combobox" aria-expanded="false" aria-autocomplete="list"
           aria-controls="ms-list" aria-label="Fruits"
           data-stimeo--multi-select-target="input"
           data-action="input->stimeo--multi-select#filter
                        keydown->stimeo--multi-select#onKeydown
                        focus->stimeo--multi-select#open" />
    <ul id="ms-list" role="listbox" aria-multiselectable="true" aria-label="Options" hidden
        data-stimeo--multi-select-target="list">
      <li id="ms-apple" role="option" aria-selected="false" data-value="apple"
          data-stimeo--multi-select-target="option"
          data-action="click->stimeo--multi-select#toggleOption">Apple</li>
    </ul>
    <template data-stimeo--multi-select-target="tagTemplate">
      <button type="button" aria-label="Remove {label}"
              data-stimeo--multi-select-target="tag label remove"></button>
    </template>
  </div>`;
      application = Application.start();
      application.register("stimeo--multi-select", MultiSelectController);
      await tick();
      const chips = () =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            '[data-stimeo--multi-select-target="tags"] button',
          ),
        );
      document.querySelector<HTMLElement>("#ms-apple")?.click();
      expect(chips()[0]?.textContent).toBe("Apple");

      (document.getElementById("ms-list") as HTMLElement).innerHTML = `
        <li id="ms-apple" role="option" aria-selected="true" data-value="apple"
            data-stimeo--multi-select-target="option">Green Apple</li>`;
      await tick();

      expect(chips()[0]?.textContent).toBe("Green Apple");
      expect(chips()[0]?.getAttribute("aria-label")).toBe("Remove Green Apple");
    });

    /** A row that names itself `tag label` and holds the remove button inside it. */
    const mountNestedLabel = async () => {
      document.body.innerHTML = `
  <div data-controller="stimeo--multi-select"
       data-stimeo--multi-select-announce-removed-text-value="Removed {label} ({value}); {count} total">
    <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
    <input type="text" role="combobox" aria-expanded="false" aria-autocomplete="list"
           aria-controls="ms-list" aria-label="Fruits"
           data-stimeo--multi-select-target="input"
           data-action="input->stimeo--multi-select#filter
                        keydown->stimeo--multi-select#onKeydown
                        focus->stimeo--multi-select#open" />
    <ul id="ms-list" role="listbox" aria-multiselectable="true" aria-label="Options" hidden
        data-stimeo--multi-select-target="list">
      <li id="ms-apple" role="option" aria-selected="false" data-value="apple"
          data-stimeo--multi-select-target="option"
          data-action="click->stimeo--multi-select#toggleOption">Apple</li>
    </ul>
    <template data-stimeo--multi-select-target="tagTemplate">
      <li data-stimeo--multi-select-target="tag label">
        <button type="button" tabindex="-1" aria-label="Remove {label}"
                data-stimeo--multi-select-target="remove">×</button>
      </li>
    </template>
  </div>`;
      application = Application.start();
      application.register("stimeo--multi-select", MultiSelectController);
      await tick();
    };

    const chip = () =>
      document.querySelector<HTMLElement>('[data-stimeo--multi-select-target~="tag"]');

    it("keeps the nested remove button when a row that is its own label is relabelled", async () => {
      // A row may name itself `tag label` and hold the remove button inside it.
      // Replacing the whole subtree to write the text takes the button with it
      // and leaves a chip that is rendered but has nothing to press.
      await mountNestedLabel();
      document.querySelector<HTMLElement>("#ms-apple")?.click();
      expect(chip()?.querySelector("button")).not.toBeNull();

      (document.getElementById("ms-list") as HTMLElement).innerHTML = `
        <li id="ms-apple" role="option" aria-selected="true" data-value="apple"
            data-stimeo--multi-select-target="option">Green Apple</li>`;
      await tick();

      expect(chip()?.textContent).toContain("Green Apple");
      expect(chip()?.querySelector("button")).not.toBeNull();
      expect(chip()?.querySelector("button")?.getAttribute("aria-label")).toBe(
        "Remove Green Apple",
      );
    });

    it("keeps the nested remove button through a reconciliation that changes no selection", async () => {
      // The row's own text reads as "Apple×" with the button's glyph in it, so the
      // label is compared without the nested button's text; a pass that changes no
      // selection finds the label unchanged and leaves the button in place.
      await mountNestedLabel();
      document.querySelector<HTMLElement>("#ms-apple")?.click();

      (document.getElementById("ms-list") as HTMLElement).insertAdjacentHTML(
        "beforeend",
        `<li id="ms-cherry" role="option" aria-selected="false" data-value="cherry"
             data-stimeo--multi-select-target="option">Cherry</li>`,
      );
      await tick();

      expect(chip()?.querySelector("button")).not.toBeNull();
    });

    it("announces the removed chip without the remove button's glyph", async () => {
      await mountNestedLabel();
      document.querySelector<HTMLElement>("#ms-apple")?.click();
      announcements.length = 0;

      (document.getElementById("ms-list") as HTMLElement).innerHTML = "";
      await tick();

      expect(announcements.map((a) => a.message)).toEqual(["Removed Apple (apple); 0 total"]);
    });

    it("relabels the chip that owns the value when the selection is out of DOM order", async () => {
      // Pairing the two lists by position would push the renamed option's label
      // onto whichever chip happens to sit at the same index.
      await mount();
      options()[1]?.click(); // Banana
      options()[0]?.click(); // Apple
      const chipTexts = () =>
        tags().map(
          (tag) =>
            tag.querySelector<HTMLElement>("[data-stimeo--multi-select-target~='label']")
              ?.textContent,
        );
      expect(chipTexts()).toEqual(["Banana", "Apple"]);

      // A server re-render of the same two candidates, one of them renamed.
      (document.getElementById("ms-list") as HTMLElement).innerHTML = `
        <li id="ms-apple" role="option" aria-selected="true" data-value="apple"
            data-stimeo--multi-select-target="option">Green Apple</li>
        <li id="ms-banana" role="option" aria-selected="true" data-value="banana"
            data-stimeo--multi-select-target="option">Banana</li>`;
      await tick();

      expect(chipTexts()).toEqual(["Banana", "Green Apple"]);
      expect(buttons().map((b) => b.getAttribute("aria-label"))).toEqual([
        "Remove Banana",
        "Remove Green Apple",
      ]);
    });

    it("re-derives chips and fields for an option added already selected", async () => {
      // The candidate list can be swapped at runtime. Without a target callback
      // the chips and the form disagree with what AT reads.
      await mountFields("", "apple");
      expect(tags().length).toBe(1);
      const changes: string[][] = [];
      const repairs: string[][] = [];
      root().addEventListener("stimeo--multi-select:change", (event) => {
        changes.push((event as CustomEvent).detail.values);
      });
      root().addEventListener("stimeo--multi-select:reconcile", (event) => {
        repairs.push((event as CustomEvent).detail.values);
      });

      const late = document.createElement("li");
      late.id = "ms2-cherry";
      late.setAttribute("role", "option");
      late.setAttribute("aria-selected", "true");
      late.dataset.value = "cherry";
      late.setAttribute("data-stimeo--multi-select-target", "option");
      late.textContent = "Cherry";
      (document.getElementById("ms-list2") as HTMLElement).appendChild(late);
      await tick();

      expect(tags().length).toBe(2);
      expect(fields().map((f) => f.value)).toEqual(["apple", "cherry"]);
      // Re-derived from the swapped list, so `change` stays silent.
      expect(repairs).toEqual([["apple", "cherry"]]);
      expect(changes).toEqual([]);
    });
  });

  it.each(["available", "disabled", "missing"])(
    "moves focus before hiding an empty result with the input %s",
    async (state) => {
      await mount();
      const region = document.createElement("div");
      region.setAttribute("data-stimeo--multi-select-target", "empty");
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
          restored.register("stimeo--multi-select", MultiSelectController),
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
    /**
     * The region sits outside the listbox, whose children are its options, and
     * holds the message the widget shows while nothing matches.
     */
    const emptyMarkup = (regionAttrs: string) => `
      <div data-controller="stimeo--multi-select">
        <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
        <input type="text" role="combobox" aria-expanded="false" aria-autocomplete="list"
               aria-controls="ms-empty-list" aria-label="Fruits"
               data-stimeo--multi-select-target="input"
               data-action="input->stimeo--multi-select#filter
                            keydown->stimeo--multi-select#onKeydown
                            focus->stimeo--multi-select#open" />
        <ul id="ms-empty-list" role="listbox" aria-multiselectable="true" aria-label="Options"
            hidden data-stimeo--multi-select-target="list">
          <li id="ms-empty-apple" role="option" aria-selected="false" data-value="apple"
              data-stimeo--multi-select-target="option"
              data-action="click->stimeo--multi-select#toggleOption">Apple</li>
          <li id="ms-empty-banana" role="option" aria-selected="false" data-value="banana"
              data-stimeo--multi-select-target="option"
              data-action="click->stimeo--multi-select#toggleOption">Banana</li>
        </ul>
        <p data-stimeo--multi-select-target="empty" ${regionAttrs}>No fruits match</p>
        <template data-stimeo--multi-select-target="tagTemplate">
          <li data-stimeo--multi-select-target="tag">
            <span data-stimeo--multi-select-target="label"></span>
            <button type="button" tabindex="-1" aria-label="Remove {label}"
                    data-stimeo--multi-select-target="remove">×</button>
          </li>
        </template>
      </div>`;

    const mountEmpty = async (regionAttrs = "hidden") => {
      document.body.innerHTML = emptyMarkup(regionAttrs);
      application = Application.start();
      application.register("stimeo--multi-select", MultiSelectController);
      await tick();
    };

    const emptyRegion = () =>
      document.querySelector<HTMLElement>(
        "[data-stimeo--multi-select-target='empty']",
      ) as HTMLElement;

    it.each(["connected", "unloaded", "outside the widget"] as const)(
      "moves focus before another owner stops showing the empty result (%s)",
      async (state) => {
        await mountEmpty();
        const region = emptyRegion();
        const reset = document.createElement("button");
        region.append(reset);
        const previous = document.createElement("button");
        const next = document.createElement("button");
        region.before(previous);
        root().after(next);
        const cover = new StateRegions({ whenTrue: () => [region] }, leaseHost("other-owner"));
        expect(region.hidden).toBe(true);
        cover.reflect(region, true);
        if (state === "unloaded") application.unload("stimeo--multi-select");
        if (state === "outside the widget") next.after(previous, region);
        await tick();
        expect(region.hidden).toBe(false);
        reset.focus();
        expect(document.activeElement).toBe(reset);

        const destination = { connected: input(), unloaded: next, "outside the widget": previous }[
          state
        ];
        const onFocus = vi.fn(() => region.hidden);
        destination.addEventListener("focus", onFocus);
        cover.release(region);
        expect(onFocus).toHaveReturnedWith(false);
        expect(region.hidden).toBe(true);
        expect(document.activeElement).toBe(destination);
      },
    );

    it("hides a stale empty message when open is called without an input", async () => {
      await mountEmpty();
      root().querySelector("input")?.remove();
      await tick();
      emptyRegion().hidden = false;

      controller().open();

      expect(emptyRegion().hidden).toBe(true);
      expect(root().querySelector("[role='listbox']")?.hasAttribute("hidden")).toBe(true);
    });

    it("follows the empty result state in both directions", async () => {
      // The region belongs to the state the root reports as `data-…-empty`: a
      // query nothing matches shows it, and one that matches again hides it.
      await mountEmpty();

      filterTo("zzz");
      expect(emptyRegion().hidden).toBe(false);
      expect(root().hasAttribute("data-stimeo--multi-select-empty")).toBe(true);

      filterTo("an"); // matches Banana
      expect(emptyRegion().hidden).toBe(true);
      expect(root().hasAttribute("data-stimeo--multi-select-empty")).toBe(false);
    });

    it("hides a region the author left visible, and dispatches nothing for it", async () => {
      // The widget starts closed, so the region belongs to the hidden side of the
      // state whatever the markup says, and the first reflection settles it. That
      // correction is derived DOM, not a selection anyone changed.
      const dispatched: string[] = [];
      const record = (event: Event) => dispatched.push(event.type);
      document.addEventListener("stimeo--multi-select:change", record);
      document.addEventListener("stimeo--multi-select:reconcile", record);

      await mountEmpty("");
      document.removeEventListener("stimeo--multi-select:change", record);
      document.removeEventListener("stimeo--multi-select:reconcile", record);

      expect(emptyRegion().hidden).toBe(true);
      expect(dispatched).toEqual([]);
    });

    it("shows the region when runtime churn empties an open list", async () => {
      // Option churn writes the state through the reconciliation pass, which is a
      // sync point of its own.
      await mountEmpty();
      // Focusing opens the list; close it so the key reaches the closed-state handler.
      input().focus();
      controller().close();
      pressKey(input(), "ArrowDown"); // opens the list over the authored candidates
      expect(emptyRegion().hidden).toBe(true);

      (document.getElementById("ms-empty-list") as HTMLElement).innerHTML = "";
      await tick();

      expect(emptyRegion().hidden).toBe(false);
    });

    it("reflects a region that connects while the state already holds", async () => {
      // The region's `hidden` belongs to the state, so one swapped in while the
      // open list has nothing to offer shows itself, whatever it was authored as.
      await mountEmpty();

      filterTo("zzz");
      expect(emptyRegion().hidden).toBe(false);

      emptyRegion().remove();
      const replacement = document.createElement("p");
      replacement.setAttribute("data-stimeo--multi-select-target", "empty");
      replacement.hidden = true;
      replacement.textContent = "No fruits match";
      root().appendChild(replacement);
      await tick();

      expect(emptyRegion()).toBe(replacement);
      expect(replacement.hidden).toBe(false);
    });

    it("takes the region down once the list target an open attempt still had is gone", async () => {
      // Without a list the widget cannot be open, so the empty result it was
      // showing no longer holds.
      await mountEmpty();
      filterTo("zzz");
      expect(emptyRegion().hidden).toBe(false);

      list().removeAttribute("data-stimeo--multi-select-target");
      input().dispatchEvent(new FocusEvent("focus"));
      await tick();

      expect(emptyRegion().hidden).toBe(true);
      expect(root().hasAttribute("data-stimeo--multi-select-empty")).toBe(false);
    });

    it("connects a resting region without writing `hidden` at all", async () => {
      // A list authored open while its candidates are still to come settles
      // closed, and the region belongs to that resting state. Writing `hidden`
      // on the way there would report an empty result the widget never had to a
      // consumer watching the message for itself.
      document.body.innerHTML = `
        <div data-controller="stimeo--multi-select">
          <ul data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
          <input type="text" role="combobox" aria-expanded="true" aria-autocomplete="list"
                 aria-controls="ms-pending-list" aria-label="Fruits"
                 data-stimeo--multi-select-target="input"
                 data-action="input->stimeo--multi-select#filter
                              keydown->stimeo--multi-select#onKeydown
                              focus->stimeo--multi-select#open" />
          <ul id="ms-pending-list" role="listbox" aria-multiselectable="true"
              aria-label="Options" data-stimeo--multi-select-target="list"></ul>
          <p data-stimeo--multi-select-target="empty" hidden>No fruits match</p>
        </div>`;
      let writes = 0;
      const observer = new MutationObserver((records) => {
        writes += records.length;
      });
      observer.observe(emptyRegion(), { attributes: true, attributeFilter: ["hidden"] });

      application = Application.start();
      application.register("stimeo--multi-select", MultiSelectController);
      await tick();
      observer.disconnect();

      expect(writes).toBe(0);
      expect(emptyRegion().hidden).toBe(true);
      expect(root().hasAttribute("data-stimeo--multi-select-empty")).toBe(false);
    });
  });

  // --- Hidden form fields ---

  describe("hidden form fields", () => {
    let commits: ReturnType<typeof captureFieldCommits>;

    const container = () =>
      document.querySelector<HTMLElement>(
        "[data-stimeo--multi-select-target='fields']",
      ) as HTMLElement;

    beforeEach(() => {
      commits = captureFieldCommits();
    });

    afterEach(() => {
      commits.stop();
    });

    it("seeds the preselected values without reporting a commit", async () => {
      await mountFields("", "apple");

      expect(fields().map((input) => input.value)).toEqual(["apple"]);
      expect(commits.seen).toEqual([]);
    });

    it("reports once per option the user toggled", async () => {
      await mountFields();
      commits.clear();

      options()[0]?.click();

      expect(fields().map((input) => input.value)).toEqual(["apple"]);
      expect(commits.seen).toEqual([container()]);

      options()[0]?.click();
      expect(fields()).toEqual([]);
      expect(commits.seen).toEqual([container(), container()]);
    });
  });
});

/** What MultiSelectController writes, or reads, while the token of one of its targets is briefly away. */
describe("MultiSelectController with a target that is briefly not one", () => {
  const chooses = (chosen: boolean) => (controller: gap.Actions) => {
    const option = byId("multi-select-opt-1");
    if (option.getAttribute("aria-selected") !== String(chosen)) controller.toggleOption?.(option);
  };

  gap.describeTargetGap([
    ...gap.gapCases(
      "multi-select",
      MultiSelectController,
      (part) => `
    <ul ${part("tags")} aria-label="Selected"></ul>
    <button ${part("trigger")} type="button">Topics</button>
    <ul ${part("list")} role="listbox" aria-label="Topics" aria-multiselectable="true">
      ${optionOf("multi-select", 1)}
    </ul>
    <template ${part("tagTemplate")}>
      <li data-stimeo--multi-select-target="tag">
        <span data-stimeo--multi-select-target="label"></span>
        <button type="button" aria-label="Remove {label}"
                data-stimeo--multi-select-target="remove">×</button>
      </li>
    </template>`,
      "",
      {
        tagTemplate: gap.read(chooses(true), chooses(false)),
      },
    ),
  ]);
});
