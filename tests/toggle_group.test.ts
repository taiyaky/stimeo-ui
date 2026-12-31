import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToggleGroupController } from "../src/controllers/toggle_group_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { captureFieldCommits } from "./helpers/field_commits";
import { press as pressKey, typeKey } from "./helpers/keyboard";
import { captureSpeech } from "./helpers/speech";
import { captureStateEvents, type StateEventCapture } from "./helpers/state_events";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { tick } from "./helpers/timing";

const action = `data-action="click->stimeo--toggle-group#toggle
  keydown->stimeo--toggle-group#onKeydown"`;

const item = (
  value: string,
  pressed = "false",
  tabindex: number | null = -1,
  extra = "",
) => `<button type="button" aria-pressed="${pressed}"
  ${tabindex === null ? "" : `tabindex="${tabindex}"`} data-value="${value}"
  data-stimeo--toggle-group-target="item" ${action} ${extra}>${value}</button>`;

const group = (
  content = `${item("bold", "true", 0)}${item("italic")}${item("underline")}`,
  mode?: string,
) => `<div data-controller="stimeo--toggle-group" role="group" aria-label="Text style"
  ${mode ? `data-stimeo--toggle-group-mode-value="${mode}"` : ""}>${content}</div>`;

/**
 * Behavioral tests for {@link ToggleGroupController}: pressed-state ownership,
 * single/multiple selection, delegated activation, resilient roving focus,
 * retained-element reconciliation, and the `change` / `reconcile` notifications.
 */
describe("ToggleGroupController", () => {
  let application: Application | null = null;

  const start = async (html = group(), beforeRegister?: () => void) => {
    document.body.innerHTML = html;
    beforeRegister?.();
    application = Application.start();
    application.register("stimeo--toggle-group", ToggleGroupController);
    await tick();
  };

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    application = null;
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  const roots = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-controller~="stimeo--toggle-group"]'));
  const root = (index = 0) => roots()[index] as HTMLElement;
  const controller = (scope = root()) =>
    application?.getControllerForElementAndIdentifier(
      scope,
      "stimeo--toggle-group",
    ) as ToggleGroupController;
  const items = (scope = root()) =>
    Array.from(
      scope.querySelectorAll<HTMLElement>('[data-stimeo--toggle-group-target~="item"]'),
    ).filter(
      (candidate) => candidate.closest('[data-controller~="stimeo--toggle-group"]') === scope,
    );
  const pressed = (scope = root()) =>
    items(scope).map((candidate) => candidate.getAttribute("aria-pressed"));
  const tabindexes = (scope = root()) => items(scope).map((candidate) => candidate.tabIndex);

  it("keeps pressed state boolean while establishing a target's Tab stop", async () => {
    const invalid: string[] = [];
    customElements.define(
      "boolean-pressed-item",
      class extends HTMLElement {
        static observedAttributes = ["aria-pressed"];

        attributeChangedCallback(
          _name: string,
          _before: string | null,
          after: string | null,
        ): void {
          if (after === null || after === "true" || after === "false") return;
          invalid.push(after);
          this.removeAttribute("data-stimeo--toggle-group-target");
        }
      },
    );
    await start(
      group(`
      <boolean-pressed-item role="button" aria-pressed="false"
        tabindex="7" data-stimeo--toggle-group-target="item">Choice</boolean-pressed-item>
    `),
    );

    expect(invalid).toEqual([]);
    const candidate = items()[0] as HTMLElement;
    expect(candidate.getAttribute("aria-pressed")).toBe("false");
    expect(candidate.tabIndex).toBe(0);
  });

  it("releases a queued author default before a requested morph repair", async () => {
    await start(
      group(`<div role="button" data-value="bare"
      data-stimeo--toggle-group-target="item">Bare</div>`),
    );
    const candidate = items()[0] as HTMLElement;
    root().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    candidate.setAttribute("aria-pressed", "false");
    candidate.setAttribute("contenteditable", "true");
    await tick();
    expect(candidate.getAttribute("aria-pressed")).toBe("false");
  });

  it("repairs a pressed default removed by a synchronous custom-element reaction", async () => {
    let armed = false;
    let reacted = false;
    customElements.define(
      "reactive-pressed-default",
      class extends HTMLElement {
        static observedAttributes = ["aria-pressed"];

        attributeChangedCallback(
          _name: string,
          _before: string | null,
          after: string | null,
        ): void {
          if (!armed || after !== "false") return;
          armed = false;
          reacted = true;
          this.removeAttribute("aria-pressed");
        }
      },
    );
    await start(
      group(`<reactive-pressed-default role="button" data-value="bare"
      data-stimeo--toggle-group-target="item">Bare</reactive-pressed-default>`),
    );
    const candidate = items()[0] as HTMLElement;
    armed = true;
    candidate.removeAttribute("aria-pressed");
    await tick();
    expect(reacted).toBe(true);
    expect(candidate.getAttribute("aria-pressed")).toBe("false");
  });

  it("releases a custom element's repeated default before notifying listeners", async () => {
    let armed = false;
    let reacted = false;
    customElements.define(
      "reactive-pressed-ownership",
      class extends HTMLElement {
        static observedAttributes = ["aria-pressed"];

        attributeChangedCallback(
          _name: string,
          _before: string | null,
          after: string | null,
        ): void {
          if (!armed || after !== "false") return;
          armed = false;
          reacted = true;
          this.setAttribute("aria-pressed", "false");
        }
      },
    );
    await start(
      group(`${item("selected", "true", 0)}
      <reactive-pressed-ownership role="button" data-value="bare"
      data-stimeo--toggle-group-target="item">Bare</reactive-pressed-ownership>`),
    );
    const candidate = items()[1] as HTMLElement;
    const pressedDuringReport: Array<string | null> = [];
    root().addEventListener(
      "stimeo--toggle-group:reconcile",
      () => {
        controller().toggle(candidate);
        pressedDuringReport.push(candidate.getAttribute("aria-pressed"));
        candidate.setAttribute("contenteditable", "true");
        controller().disconnect();
        controller().connect();
      },
      { once: true },
    );
    armed = true;
    candidate.removeAttribute("aria-pressed");
    items()[0]?.setAttribute("aria-pressed", "false");
    await tick();
    expect(reacted).toBe(true);
    expect(pressedDuringReport).toEqual(["true"]);
    expect(candidate.getAttribute("aria-pressed")).toBe("false");
  });

  it("excludes its generated children from repair while observing author replacements", async () => {
    await start(
      group(`<div role="button" aria-pressed="false" tabindex="0" data-value="bare"
      data-stimeo--toggle-group-target="item">Bare</div>
      <div data-stimeo--toggle-group-target="fields"></div>`),
    );
    const candidate = items()[0] as HTMLElement;
    controller().toggle(candidate);
    const reads = vi.spyOn(candidate, "getAttribute");
    try {
      await tick();
      expect(reads.mock.calls.filter(([name]) => name === "contenteditable")).toHaveLength(0);
      root().querySelector('[data-stimeo--toggle-group-target="fields"]')?.replaceChildren();
      await tick();
      expect(
        reads.mock.calls.filter(([name]) => name === "contenteditable").length,
      ).toBeGreaterThan(0);
      expect(root().querySelector<HTMLInputElement>("input")?.value).toBe("bare");
    } finally {
      reads.mockRestore();
    }
  });

  it("retains its pressed default across reconnect until the item stands down", async () => {
    await start(
      group(`<button type="button" data-value="bare"
      data-stimeo--toggle-group-target="item">Bare</button>`),
    );
    const candidate = items()[0];
    if (!(candidate instanceof HTMLButtonElement)) throw new Error("Expected button item");
    controller().toggle(candidate);
    controller().disconnect();
    controller().connect();
    candidate.type = "submit";
    await tick();
    expect(candidate.hasAttribute("aria-pressed")).toBe(false);
  });

  it("uses the first nonzero pressed item as the initial Tab stop", async () => {
    await start(group(`${item("bold", "false")}${item("italic", "true")}${item("underline")}`));
    expect(tabindexes()).toEqual([-1, 0, -1]);
  });

  it("preserves an authored pressed value written while disconnected", async () => {
    await start(
      group(`<button type="button" data-value="bare"
      data-stimeo--toggle-group-target="item">Bare</button>`),
    );
    const candidate = items()[0];
    if (!(candidate instanceof HTMLButtonElement)) throw new Error("Expected button item");
    controller().disconnect();
    candidate.setAttribute("aria-pressed", "true");
    controller().connect();
    candidate.type = "submit";
    await tick();
    expect(candidate.getAttribute("aria-pressed")).toBe("true");
  });

  it("releases a pressed default when the author repeats the user's value", async () => {
    await start(
      group(`<button type="button" data-value="bare"
      data-stimeo--toggle-group-target="item">Bare</button>`),
    );
    const candidate = items()[0];
    if (!(candidate instanceof HTMLButtonElement)) throw new Error("Expected button item");
    controller().toggle(candidate);
    candidate.setAttribute("aria-pressed", "true");
    await tick();
    candidate.type = "submit";
    await tick();
    expect(candidate.getAttribute("aria-pressed")).toBe("true");
  });

  it("falls back to the first item when none is pressed", async () => {
    await start(group(`${item("bold")}${item("italic")}${item("underline")}`));
    expect(tabindexes()).toEqual([0, -1, -1]);
  });

  it("rejects ambiguous authored Tab stops and falls back to the pressed item", async () => {
    await start(
      group(`${item("first", "false", 0)}${item("second", "true")}${item("third", "false", 0)}`),
    );
    expect(tabindexes()).toEqual([-1, 0, -1]);
  });

  it("preserves the sole runtime Tab stop across a reconnect", async () => {
    await start();
    pressKey(items()[0] as HTMLElement, "End");
    expect(tabindexes()).toEqual([-1, -1, 0]);

    const retained = root();
    retained.remove();
    await tick();
    document.body.append(retained);
    await tick();

    expect(tabindexes()).toEqual([-1, -1, 0]);
  });

  it("releases an item removed while its retained group is disconnected", async () => {
    await start(
      group(`<button type="button" id="stale" tabindex="4"
        data-value="stale" data-stimeo--toggle-group-target="item">Stale</button>${item("kept")}`),
    );
    const retained = root();
    const stale = retained.querySelector("#stale") as HTMLButtonElement;
    expect(stale.tabIndex).toBe(0);
    expect(stale.getAttribute("aria-pressed")).toBe("false");

    const instance = controller();
    instance.context.disconnect();
    stale.remove();
    instance.context.connect();

    expect(stale.getAttribute("tabindex")).toBe("4");
    expect(stale.hasAttribute("aria-pressed")).toBe(false);
    expect(tabindexes()).toEqual([0]);
  });

  it("toggles independently in multiple mode and does not double-handle per-item actions", async () => {
    await start();
    items()[1]?.click();
    expect(pressed()).toEqual(["true", "true", "false"]);
    items()[0]?.click();
    expect(pressed()).toEqual(["false", "true", "false"]);
    items()[2]?.click();
    await tick();
    expect(pressed()).toEqual(["false", "true", "true"]);
  });

  it("keeps at most one pressed in single mode and permits zero pressed", async () => {
    await start(group(undefined, "single"));
    items()[1]?.click();
    expect(pressed()).toEqual(["false", "true", "false"]);
    items()[1]?.click();
    expect(pressed()).toEqual(["false", "false", "false"]);
  });

  it("moves focus with every LTR arrow without changing pressed state", async () => {
    await start();
    const candidates = items();
    candidates[0]?.focus();

    pressKey(candidates[0] as HTMLElement, "ArrowDown");
    expect(document.activeElement).toBe(candidates[1]);
    pressKey(candidates[1] as HTMLElement, "ArrowUp");
    expect(document.activeElement).toBe(candidates[0]);
    pressKey(candidates[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(candidates[1]);
    pressKey(candidates[1] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(candidates[0]);
    expect(pressed()).toEqual(["true", "false", "false"]);
  });

  it("wraps arrow navigation at both ends", async () => {
    await start();
    pressKey(items()[0] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(items()[2]);
    pressKey(items()[2] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(items()[0]);
  });

  it("reverses horizontal arrows under RTL without reversing vertical arrows", async () => {
    await start();
    root().style.direction = "rtl";
    pressKey(items()[0] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(items()[1]);
    pressKey(items()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(items()[0]);
    pressKey(items()[0] as HTMLElement, "ArrowDown");
    expect(document.activeElement).toBe(items()[1]);
  });

  it("jumps to the first and last navigable items with unmodified Home and End", async () => {
    await start();
    pressKey(items()[0] as HTMLElement, "End");
    expect(document.activeElement).toBe(items()[2]);
    pressKey(items()[2] as HTMLElement, "Home");
    expect(document.activeElement).toBe(items()[0]);
  });

  it("consumes the navigation keys it handles", async () => {
    await start();
    const keys = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"];
    const prevented = keys.map(
      (name) => pressKey(items()[1] as HTMLElement, name).defaultPrevented,
    );
    expect(prevented).toEqual([true, true, true, true, true, true]);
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
    await start(
      group(`${item("bold", "true", 0)}${item("italic")}${item("underline")}
        <div data-stimeo--toggle-group-target="fields"></div>`),
    );
    const current = items()[1];
    if (!current) throw new Error("Expected middle item");
    current.focus();
    const element = root();
    const field = element.querySelector<HTMLInputElement>("input[name='values[]']");
    if (!field) throw new Error("Expected pressed-value form field");
    const events: Event[] = [];
    for (const name of [
      "stimeo--toggle-group:change",
      "stimeo--toggle-group:reconcile",
      "input",
      "change",
    ]) {
      element.addEventListener(name, (event) => events.push(event));
    }
    const before = element.outerHTML;
    const rejected = pressKey(current, key, init);
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(current);
    expect(element.outerHTML).toBe(before);
    expect(events).toEqual([]);
    expect(field.value).toBe("bold");
    expect(pressed()).toEqual(["true", "false", "false"]);
    expect(tabindexes()).toEqual([-1, 0, -1]);
    expect(pressKey(current, key).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(items()[key === "Home" ? 0 : 2]);
    expect(pressed()).toEqual(["true", "false", "false"]);
    expect(field.value).toBe("bold");
  });

  it("leaves modified arrows and Home/End chords to the browser", async () => {
    await start();
    items()[0]?.focus();
    const arrow = pressKey(items()[0] as HTMLElement, "ArrowRight", { altKey: true });
    const home = pressKey(items()[0] as HTMLElement, "Home", { ctrlKey: true });
    const end = pressKey(items()[0] as HTMLElement, "End", { metaKey: true });
    expect([arrow.defaultPrevented, home.defaultPrevented, end.defaultPrevented]).toEqual([
      false,
      false,
      false,
    ]);
    expect(document.activeElement).toBe(items()[0]);
    expect(tabindexes()).toEqual([0, -1, -1]);
  });

  it("yields a key already consumed by a descendant widget", async () => {
    await start();
    items()[0]?.focus();
    /** A generic descendant claims the key without native-control semantics. */
    const inner = document.createElement("span");
    inner.tabIndex = -1;
    items()[0]?.append(inner);
    inner.addEventListener("keydown", (event) => event.preventDefault());

    const claimed = pressKey(inner, "ArrowRight");
    expect(claimed.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(inner);
  });

  it("yields navigation and activation to a key the platform marks as composing", async () => {
    await start(
      group(`<div role="button" tabindex="0" aria-pressed="false" data-value="grid"
        data-stimeo--toggle-group-target="item">Grid</div>${item("list")}`),
    );
    const candidates = items();
    pressKey(candidates[0] as HTMLElement, "ArrowRight", { isComposing: true });
    pressKey(candidates[0] as HTMLElement, "Enter", { isComposing: true });
    expect(document.activeElement).not.toBe(candidates[1]);
    expect(pressed()).toEqual(["false", "false"]);

    pressKey(candidates[0] as HTMLElement, "Enter");
    expect(pressed()).toEqual(["true", "false"]);
  });

  it("leaves initial native Space/Enter to the browser and suppresses repeats", async () => {
    await start();
    const first = items()[0] as HTMLButtonElement;
    for (const activationKey of [" ", "Enter"]) {
      first.setAttribute("aria-pressed", "false");
      await tick();
      const initial = pressKey(first, activationKey);
      expect(initial.defaultPrevented).toBe(false);
      expect(first.getAttribute("aria-pressed")).toBe("false");
      const repeated = pressKey(first, activationKey, { repeat: true });
      expect(repeated.defaultPrevented).toBe(true);
      expect(first.getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("syncs the roving entry point when an item gains programmatic focus", async () => {
    await start();
    items()[2]?.focus();
    expect(tabindexes()).toEqual([-1, -1, 0]);
  });

  it("restores a Tab stop the page removed on a key it does not handle", async () => {
    await start();
    // `tabindex` writes are not observed, so they schedule no pass that would repair the stop.
    for (const candidate of items()) candidate.tabIndex = -1;
    /** The unfocused key measures Tab-stop repair without first delivering focusin. */
    const tab = typeKey(items()[1] as HTMLElement, "Tab");
    expect(tab.defaultPrevented).toBe(false);
    expect(tabindexes()).toEqual([0, -1, -1]);
  });

  it("dispatches the exact change detail for a click with reason user", async () => {
    await start();
    const details: Array<{ value: string; pressed: boolean; values: string[] }> = [];
    root().addEventListener("stimeo--toggle-group:change", (event) => {
      details.push((event as CustomEvent).detail);
    });
    items()[1]?.click();
    expect(details).toEqual([
      { value: "italic", pressed: true, values: ["bold", "italic"], reason: "user" },
    ]);
  });

  it("respects a consumer-canceled click", async () => {
    await start(
      group(`<button type="button" aria-pressed="false" data-value="safe"
        data-stimeo--toggle-group-target="item" ${action}>Safe</button>`),
      () =>
        items()
          .at(0)
          ?.addEventListener("click", (event) => event.preventDefault()),
    );
    items()[0]?.click();
    expect(pressed()).toEqual(["false"]);
  });

  it("handles duplicate per-item key actions and delegation exactly once", async () => {
    await start(
      group(`<div role="button" aria-pressed="false" tabindex="0" data-value="grid"
        data-stimeo--toggle-group-target="item"
        data-action="keydown->stimeo--toggle-group#onKeydown
                     keydown->stimeo--toggle-group#onKeydown">Grid</div>`),
    );
    pressKey(items()[0] as HTMLElement, " ");
    expect(pressed()).toEqual(["true"]);
  });

  it("serves a per-item key action the group's delegation never hears", async () => {
    await start(group(`${item("bold", "true", 0)}<span>${item("italic")}</span>`));
    root()
      .querySelector("span")
      ?.addEventListener("keydown", (event) => event.stopPropagation());

    const navigation = pressKey(items()[1] as HTMLElement, "ArrowLeft");
    expect(navigation.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(items()[0]);
  });

  it("ignores declared public actions whose currentTarget is not an item", async () => {
    await start(
      group(`${item("bold", "true", 0)}<span data-action="click->stimeo--toggle-group#toggle
        keydown->stimeo--toggle-group#onKeydown">decoration</span>`),
    );
    const decoration = root().querySelector("span") as HTMLElement;
    decoration.click();
    /** An inert action origin must remain outside the widget's focus model. */
    const navigation = typeKey(decoration, "ArrowRight");
    expect(pressed()).toEqual(["true"]);
    expect(tabindexes()).toEqual([0]);
    expect(navigation.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(items()[0]);
  });

  it("isolates actions and delegated events from a nested stimeo--toggle-group", async () => {
    await start(
      group(`<div role="button" aria-pressed="false" tabindex="0" data-value="outer"
          data-stimeo--toggle-group-target="item" ${action}>
        Outer
        ${group(`<div role="button" aria-pressed="false" tabindex="0" data-value="inner"
          data-stimeo--toggle-group-target="item">Inner</div>`)}
      </div>`),
    );
    const [outerRoot, innerRoot] = roots();
    const inner = items(innerRoot)[0] as HTMLElement;
    inner.click();
    expect(pressed(outerRoot)).toEqual(["false"]);
    expect(pressed(innerRoot)).toEqual(["true"]);

    pressKey(inner, "Enter");
    expect(pressed(outerRoot)).toEqual(["false"]);
    expect(pressed(innerRoot)).toEqual(["false"]);
  });

  it("normalizes missing and invalid pressed tokens without dispatching an event", async () => {
    const details: unknown[] = [];
    await start(
      group(`<button type="button" data-value="missing"
          data-stimeo--toggle-group-target="item">Missing</button>
        <button type="button" aria-pressed="mixed" data-value="invalid"
          data-stimeo--toggle-group-target="item">Invalid</button>`),
      () => {
        for (const type of ["change", "reconcile"]) {
          root().addEventListener(`stimeo--toggle-group:${type}`, (event) =>
            details.push((event as CustomEvent).detail),
          );
        }
      },
    );
    expect(pressed()).toEqual(["false", "false"]);
    expect(details).toEqual([]);
  });

  it("normalizes initial, changed-mode, dynamic, and morphed single selection, reporting each move as reconcile", async () => {
    const details: unknown[] = [];
    const repairs: unknown[] = [];
    await start(group(`${item("first", "true", 0)}${item("second", "true")}`, "single"), () => {
      root().addEventListener("stimeo--toggle-group:change", (event) =>
        details.push((event as CustomEvent).detail),
      );
      root().addEventListener("stimeo--toggle-group:reconcile", (event) =>
        repairs.push((event as CustomEvent).detail),
      );
    });
    expect(pressed()).toEqual(["true", "false"]);
    // Connect normalizes first-wins and takes the result as the published set.
    expect(repairs).toEqual([]);

    root().setAttribute("data-stimeo--toggle-group-mode-value", "multiple");
    await tick();
    items()[1]?.setAttribute("aria-pressed", "true");
    await tick();
    root().setAttribute("data-stimeo--toggle-group-mode-value", "single");
    await tick();
    expect(pressed()).toEqual(["true", "false"]);

    root().insertAdjacentHTML("afterbegin", item("inserted", "true", null));
    await tick();
    expect(pressed()).toEqual(["true", "false", "false"]);

    items()[0]?.setAttribute("aria-pressed", "false");
    items()[2]?.setAttribute("aria-pressed", "true");
    await tick();
    expect(pressed()).toEqual(["false", "false", "true"]);
    expect(details).toEqual([]);
    expect(repairs).toEqual([
      { values: ["first", "second"] },
      { values: ["first"] },
      { values: ["inserted"] },
      { values: ["second"] },
    ]);
  });

  it("adds an actionless runtime item without creating a second Tab stop", async () => {
    await start();
    root().insertAdjacentHTML(
      "beforeend",
      `<button type="button" data-value="strike"
        data-stimeo--toggle-group-target="item">Strike</button>`,
    );
    await tick();
    expect(tabindexes()).toEqual([0, -1, -1, -1]);
    expect(pressed()).toEqual(["true", "false", "false", "false"]);

    items()[3]?.click();
    expect(pressed()).toEqual(["true", "false", "false", "true"]);
    pressKey(items()[3] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(items()[0]);
  });

  it("drops an arriving item from the Tab sequence as soon as its target connects", async () => {
    await start();
    const late = document.createElement("button");
    late.type = "button";
    late.tabIndex = 0;
    late.setAttribute("data-value", "strike");
    late.setAttribute("data-stimeo--toggle-group-target", "item");
    root().append(late);

    controller().itemTargetConnected(late);
    expect([late.tabIndex, late.getAttribute("aria-pressed")]).toEqual([-1, "false"]);
    await tick();
    expect(tabindexes()).toEqual([0, -1, -1, -1]);
  });

  it("navigates from an actionless item immediately after synchronous insertion", async () => {
    await start();
    root().insertAdjacentHTML(
      "beforeend",
      `<button type="button" id="immediate-navigation" data-value="strike"
        data-stimeo--toggle-group-target="item">Strike</button>`,
    );
    const inserted = root().querySelector("#immediate-navigation") as HTMLButtonElement;
    inserted.focus();
    pressKey(inserted, "ArrowLeft");
    expect(document.activeElement).toBe(items()[2]);
  });

  it("activates and adopts an actionless item immediately after synchronous insertion", async () => {
    await start();
    const changes: unknown[] = [];
    root().addEventListener("stimeo--toggle-group:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    root().insertAdjacentHTML(
      "beforeend",
      `<button type="button" id="immediate-activation" data-value="strike"
        data-stimeo--toggle-group-target="item">Strike</button>`,
    );
    const inserted = root().querySelector("#immediate-activation") as HTMLButtonElement;
    const activation = new Event("click");
    Object.defineProperty(activation, "currentTarget", { value: inserted });
    controller().toggle(activation);
    expect(inserted.getAttribute("aria-pressed")).toBe("true");
    expect(tabindexes()).toEqual([-1, -1, -1, 0]);
    expect(changes).toEqual([
      { value: "strike", pressed: true, values: ["bold", "strike"], reason: "user" },
    ]);
  });

  it("gives back the pressed state of an item adopted and pressed in the same task", async () => {
    await start();
    root().insertAdjacentHTML(
      "beforeend",
      `<button type="button" id="adopted" data-value="strike"
        data-stimeo--toggle-group-target="item">Strike</button>`,
    );
    const adopted = root().querySelector("#adopted") as HTMLButtonElement;
    adopted.click();
    expect(adopted.getAttribute("aria-pressed")).toBe("true");
    await tick();

    adopted.setAttribute("type", "submit");
    await tick();
    expect(adopted.hasAttribute("aria-pressed")).toBe(false);
  });

  it("keeps the current runtime Tab stop when another item is added", async () => {
    await start();
    pressKey(items()[0] as HTMLElement, "End");
    root().insertAdjacentHTML(
      "beforeend",
      `<button type="button" data-value="strike"
        data-stimeo--toggle-group-target="item">Strike</button>`,
    );
    await tick();
    expect(tabindexes()).toEqual([-1, -1, 0, -1]);
  });

  it("recovers the Tab stop when the active item is removed or replaced", async () => {
    await start();
    pressKey(items()[0] as HTMLElement, "ArrowRight");
    const removed = items()[1] as HTMLElement;
    removed.remove();
    await tick();
    expect(tabindexes()).toEqual([0, -1]);
    expect(removed.getAttribute("tabindex")).toBe("-1");

    items()[0]?.replaceWith(
      Object.assign(document.createElement("button"), {
        type: "button",
        textContent: "replacement",
      }),
    );
    const replacement = root().querySelector("button:not([data-value])") as HTMLButtonElement;
    replacement.setAttribute("data-value", "replacement");
    replacement.setAttribute("data-stimeo--toggle-group-target", "item");
    await tick();
    expect(tabindexes()).toEqual([0, -1]);
    replacement.click();
    expect(replacement.getAttribute("aria-pressed")).toBe("true");
  });

  it("skips native-disabled and hidden items and reacts to retained-state changes", async () => {
    await start(
      group(
        `${item("first", "true", 0)}<span>${item("second")}</span><span>${item("third")}</span>`,
      ),
    );
    const candidates = items();
    (candidates[1] as HTMLButtonElement).disabled = true;
    await tick();
    candidates[1]?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(tabindexes()).toEqual([0, -1, -1]);
    pressKey(candidates[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(candidates[2]);

    candidates[2]?.parentElement?.setAttribute("hidden", "");
    await tick();
    expect(tabindexes()).toEqual([0, -1, -1]);
    (candidates[1] as HTMLButtonElement).disabled = false;
    await tick();
    pressKey(candidates[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(candidates[1]);
  });

  it("drops to zero Tab stops when all items are unavailable and recovers", async () => {
    await start();
    for (const candidate of items()) (candidate as HTMLButtonElement).disabled = true;
    await tick();
    expect(tabindexes()).toEqual([-1, -1, -1]);

    (items()[1] as HTMLButtonElement).disabled = false;
    await tick();
    expect(tabindexes()).toEqual([-1, 0, -1]);
  });

  it("tracks disabled fieldsets outside the group, including recovery", async () => {
    await start(`<fieldset>${group()}</fieldset>`);
    const fieldset = document.querySelector("fieldset") as HTMLFieldSetElement;
    fieldset.disabled = true;
    await tick();
    expect(tabindexes()).toEqual([-1, -1, -1]);
    fieldset.disabled = false;
    await tick();
    expect(tabindexes()).toEqual([0, -1, -1]);
  });

  it("does not apply native fieldset disabledness to a generic button host", async () => {
    await start(
      `<fieldset disabled>${group(`<div role="button" aria-pressed="false" tabindex="0"
        data-value="generic" data-stimeo--toggle-group-target="item">Generic</div>`)}</fieldset>`,
    );
    expect(tabindexes()).toEqual([0]);
    items()[0]?.click();
    expect(pressed()).toEqual(["true"]);
  });

  it("blocks synthetic activation of native-disabled and hidden items", async () => {
    await start();
    const changes = vi.fn();
    root().addEventListener("stimeo--toggle-group:change", changes);
    const disabled = items()[1] as HTMLButtonElement;
    disabled.disabled = true;
    const hidden = items()[2] as HTMLButtonElement;
    hidden.hidden = true;
    await tick();

    disabled.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    hidden.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(pressed()).toEqual(["true", "false", "false"]);
    expect(changes).not.toHaveBeenCalled();
  });

  it("keeps aria-disabled items discoverable while blocking every activation path", async () => {
    await start(
      group(
        `${item("first", "true", 0)}${item("second", "false", -1, 'aria-disabled="true"')}${item("third")}`,
      ),
    );
    const second = items()[1] as HTMLElement;
    const consumer = vi.fn();
    const changes = vi.fn();
    second.addEventListener("click", consumer);
    root().addEventListener("stimeo--toggle-group:change", changes);

    pressKey(items()[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(second);
    second.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const activation = pressKey(second, " ");
    expect(activation.defaultPrevented).toBe(true);
    expect(pressed()).toEqual(["true", "false", "false"]);
    expect(consumer).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();

    pressKey(second, "ArrowRight");
    expect(document.activeElement).toBe(items()[2]);
  });

  it("consumes a disabled item's activation before the item's own listeners", async () => {
    await start(
      group(`<div role="button" tabindex="0" aria-pressed="true" data-value="first"
          data-stimeo--toggle-group-target="item">First</div>
        <div role="button" tabindex="-1" aria-pressed="false" aria-disabled="true"
          data-value="second" data-stimeo--toggle-group-target="item">Second</div>`),
    );
    const second = items()[1] as HTMLElement;
    const heard: string[] = [];
    second.addEventListener("click", () => heard.push("click"));
    second.addEventListener("keydown", (event) => heard.push(event.key));

    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    second.dispatchEvent(click);
    const space = pressKey(second, " ");
    const enter = pressKey(second, "Enter");
    pressKey(second, "ArrowLeft");

    expect([click.defaultPrevented, space.defaultPrevented, enter.defaultPrevented]).toEqual([
      true,
      true,
      true,
    ]);
    expect(heard).toEqual(["ArrowLeft"]);
    expect(pressed()).toEqual(["true", "false"]);
  });

  it("consumes the activation key of an item disabled while the key is dispatched", async () => {
    await start(
      group(`<div role="button" tabindex="0" aria-pressed="false" data-value="grid"
        data-stimeo--toggle-group-target="item">Grid</div>`),
    );
    const grid = items()[0] as HTMLElement;
    grid.addEventListener("keydown", () => grid.setAttribute("aria-disabled", "true"));
    const outside = vi.fn();
    document.addEventListener("keydown", outside);

    const enter = pressKey(grid, "Enter");
    document.removeEventListener("keydown", outside);

    expect(enter.defaultPrevented).toBe(true);
    expect(outside).not.toHaveBeenCalled();
    expect(pressed()).toEqual(["false"]);
  });

  it("inherits aria-disabled activation suppression from the group", async () => {
    await start();
    root().setAttribute("aria-disabled", "true");
    items()[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(pressed()).toEqual(["true", "false", "false"]);
    pressKey(items()[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(items()[1]);
  });

  it("supports generic button hosts with single-shot Space and Enter activation", async () => {
    await start(
      group(`<div role="button" aria-pressed="false" tabindex="0" data-value="grid"
          data-stimeo--toggle-group-target="item">Grid</div>
        <div role="button" aria-pressed="false" tabindex="-1" data-value="list"
          data-stimeo--toggle-group-target="item">List</div>`),
    );
    const first = items()[0] as HTMLElement;
    expect(pressKey(first, " ").defaultPrevented).toBe(true);
    expect(pressed()).toEqual(["true", "false"]);
    pressKey(first, " ", { repeat: true });
    expect(pressed()).toEqual(["true", "false"]);
    pressKey(first, "Enter");
    expect(pressed()).toEqual(["false", "false"]);
  });

  it("stands down on conflicting native interactive hosts", async () => {
    await start(
      group(`<a href="/destination" role="button" tabindex="5" aria-pressed="false"
          data-value="link" data-stimeo--toggle-group-target="item">Link</a>
        <button aria-pressed="false" tabindex="4" data-value="submit"
          data-stimeo--toggle-group-target="item">Submit</button>
        ${item("safe", "false", -1)}`),
    );
    const [link, submit, safe] = items();
    expect(tabindexes()).toEqual([5, 4, 0]);

    const linkClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    link?.dispatchEvent(linkClick);
    const linkEnter = pressKey(link as HTMLElement, "Enter");
    submit?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(linkClick.defaultPrevented).toBe(false);
    expect(linkEnter.defaultPrevented).toBe(false);
    expect(link?.getAttribute("aria-pressed")).toBe("false");
    expect(submit?.getAttribute("aria-pressed")).toBe("false");
    expect(safe?.getAttribute("aria-pressed")).toBe("false");
  });

  it("restores owned defaults when a retained host becomes unsupported and reclaims it later", async () => {
    await start(
      group(`<a role="button" tabindex="3" data-value="view"
        data-stimeo--toggle-group-target="item">View</a>`),
    );
    const link = items()[0] as HTMLAnchorElement;
    expect([link.tabIndex, link.getAttribute("aria-pressed")]).toEqual([0, "false"]);

    link.href = "/destination";
    await tick();
    expect([link.tabIndex, link.getAttribute("aria-pressed")]).toEqual([3, null]);
    link.click();
    expect(link.getAttribute("aria-pressed")).toBeNull();

    link.removeAttribute("href");
    await tick();
    expect([link.tabIndex, link.getAttribute("aria-pressed")]).toEqual([0, "false"]);

    // The default supplied on reclaim is still the group's to take back.
    link.href = "/again";
    await tick();
    expect(link.getAttribute("aria-pressed")).toBeNull();
  });

  it("gives back the tabindex and pressed state it supplied to an item added at runtime", async () => {
    await start();
    root().insertAdjacentHTML(
      "beforeend",
      `<button type="button" id="late" data-value="strike"
        data-stimeo--toggle-group-target="item">Strike</button>`,
    );
    await tick();
    const late = root().querySelector("#late") as HTMLButtonElement;
    expect([late.getAttribute("tabindex"), late.getAttribute("aria-pressed")]).toEqual([
      "-1",
      "false",
    ]);

    late.setAttribute("type", "submit");
    await tick();
    expect([late.hasAttribute("tabindex"), late.hasAttribute("aria-pressed")]).toEqual([
      false,
      false,
    ]);
  });

  it("takes back a pressed state the user set on a default it supplied", async () => {
    await start(
      group(`<button type="button" tabindex="0" data-value="view"
        data-stimeo--toggle-group-target="item">View</button>`),
    );
    const view = items()[0] as HTMLButtonElement;
    view.click();
    expect(view.getAttribute("aria-pressed")).toBe("true");
    await tick();

    view.setAttribute("type", "submit");
    await tick();
    expect(view.hasAttribute("aria-pressed")).toBe(false);
  });

  it("still takes back a pressed state it wrote after reconnecting", async () => {
    await start(
      group(`<button type="button" tabindex="0" data-value="view"
        data-stimeo--toggle-group-target="item">View</button>`),
    );
    const retained = root();
    retained.removeAttribute("data-controller");
    await tick();
    retained.setAttribute("data-controller", "stimeo--toggle-group");
    await tick();

    const view = items()[0] as HTMLButtonElement;
    view.click();
    expect(view.getAttribute("aria-pressed")).toBe("true");
    await tick();

    view.setAttribute("type", "submit");
    await tick();
    expect(view.hasAttribute("aria-pressed")).toBe(false);
  });

  it("treats a page write of the value it supplied as authored", async () => {
    await start(
      group(`<a role="button" tabindex="3" href="/destination" data-value="view"
        data-stimeo--toggle-group-target="item">View</a>`),
    );
    const link = items()[0] as HTMLAnchorElement;
    link.removeAttribute("href");
    await tick();
    expect(link.getAttribute("aria-pressed")).toBe("false");

    // Once the page writes the same token, it is the page's value, not the group's default.
    link.setAttribute("aria-pressed", "false");
    await tick();
    link.href = "/destination";
    await tick();
    expect(link.getAttribute("aria-pressed")).toBe("false");
  });

  it("treats a page write of the default it supplied on connect as authored", async () => {
    await start(
      group(`<a role="button" tabindex="3" data-value="view"
        data-stimeo--toggle-group-target="item">View</a>`),
    );
    const link = items()[0] as HTMLAnchorElement;
    expect(link.getAttribute("aria-pressed")).toBe("false");

    link.setAttribute("aria-pressed", "false");
    await tick();
    link.href = "/destination";
    await tick();
    expect(link.getAttribute("aria-pressed")).toBe("false");
  });

  it("treats a page observer echoing a pressed state it wrote as authored", async () => {
    await start(
      group(`<button type="button" tabindex="0" data-value="view"
        data-stimeo--toggle-group-target="item">View</button>`),
    );
    const view = items()[0] as HTMLButtonElement;
    let echoed = false;
    const echo = new MutationObserver(() => {
      if (echoed) return;
      echoed = true;
      view.setAttribute("aria-pressed", view.getAttribute("aria-pressed") ?? "false");
    });
    echo.observe(document.body, { subtree: true, attributeFilter: ["aria-pressed"] });

    view.click();
    await tick();
    echo.disconnect();
    expect(echoed).toBe(true);

    view.setAttribute("type", "submit");
    await tick();
    expect(view.getAttribute("aria-pressed")).toBe("true");
  });

  it("preserves an aria-pressed value authored after the controller supplied its default", async () => {
    await start(
      group(`<a role="button" tabindex="3" data-value="view"
        data-stimeo--toggle-group-target="item">View</a>`),
    );
    const link = items()[0] as HTMLAnchorElement;
    link.setAttribute("aria-pressed", "true");
    await tick();
    link.href = "/destination";
    await tick();
    expect(link.getAttribute("aria-pressed")).toBe("true");
    expect(link.tabIndex).toBe(3);
  });

  it("reacts when inherited contenteditable changes host support", async () => {
    await start(
      group(`<div><span role="button" tabindex="2" data-value="view"
        data-stimeo--toggle-group-target="item">View</span></div>`),
    );
    const wrapper = items()[0]?.parentElement as HTMLElement;
    const candidate = items()[0] as HTMLElement;
    wrapper.contentEditable = "true";
    await tick();
    expect([candidate.tabIndex, candidate.getAttribute("aria-pressed")]).toEqual([2, null]);
    wrapper.contentEditable = "false";
    await tick();
    expect([candidate.tabIndex, candidate.getAttribute("aria-pressed")]).toEqual([0, "false"]);
  });

  it("isolates sibling and nested stimeo--toggle-group instances", async () => {
    await start(`${group(item("outer", "false", 0))}${group(item("sibling", "false", 0))}`);
    items(root(1))[0]?.click();
    expect(pressed(root(0))).toEqual(["false"]);
    expect(pressed(root(1))).toEqual(["true"]);

    document.body.innerHTML = group(
      `${item("outer", "false", 0)}${group(item("inner", "false", 0))}`,
    );
    await tick();
    const [outerRoot, innerRoot] = roots();
    items(innerRoot)[0]?.click();
    expect(pressed(outerRoot)).toEqual(["false"]);
    expect(pressed(innerRoot)).toEqual(["true"]);
  });

  it("handles empty and single-item groups without orphaning focus", async () => {
    await start(group(""));
    expect(items()).toEqual([]);

    document.body.innerHTML = group(item("only", "false", null));
    await tick();
    expect(tabindexes()).toEqual([0]);
    pressKey(items()[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(items()[0]);
    items()[0]?.click();
    expect(pressed()).toEqual(["true"]);
  });

  it("becomes inert after Stimulus unload and stops observing retained DOM", async () => {
    await start();
    application?.unload("stimeo--toggle-group");
    await tick();

    items()[1]?.click();
    expect(pressed()).toEqual(["true", "false", "false"]);
    (items()[0] as HTMLButtonElement).disabled = true;
    await tick();
    expect(tabindexes()).toEqual([0, -1, -1]);
  });

  it("releases every delegated listener on disconnect", async () => {
    await start(
      group(`<div role="button" tabindex="0" aria-pressed="false" data-value="grid"
          data-stimeo--toggle-group-target="item">Grid</div>
        <div role="button" tabindex="-1" aria-pressed="false" aria-disabled="true"
          data-value="list" data-stimeo--toggle-group-target="item">List</div>`),
    );
    const [grid, list] = items() as [HTMLElement, HTMLElement];
    const heard: string[] = [];
    list.addEventListener("click", () => heard.push("click"));
    list.addEventListener("keydown", (event) => heard.push(event.key));
    controller().disconnect();

    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    list.dispatchEvent(click);
    const enter = pressKey(list, "Enter");
    const arrow = pressKey(grid, "ArrowRight");
    list.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));

    expect([click.defaultPrevented, enter.defaultPrevented, arrow.defaultPrevented]).toEqual([
      false,
      false,
      false,
    ]);
    expect(heard).toEqual(["click", "Enter"]);
    expect(tabindexes()).toEqual([0, -1]);
  });

  it("ignores lifecycle callbacks invoked after disconnect", async () => {
    await start();
    const instance = controller();
    instance.disconnect();
    items()[0]?.setAttribute("tabindex", "0");
    items()[1]?.setAttribute("tabindex", "0");

    instance.modeValueChanged();
    expect(tabindexes()).toEqual([0, 0, -1]);
  });

  it("announces the group, names, and pressed states in DOM order", async () => {
    await start();
    const phrases = await captureSpeech({ container: root(), steps: 4 });
    expect(phrases).toEqual([
      "group, Text style",
      "button, bold, pressed",
      "button, italic, not pressed",
      "button, underline, not pressed",
      "end of group, Text style",
    ]);
  });

  it("has no machine-detectable accessibility violations", async () => {
    await start();
    await expectNoA11yViolations(root());
  });

  it("declares both public events the Inspector manifest reflects", () => {
    // `static events` is a pure declaration, so no behavioral test can reach it: the
    // manifest reads it verbatim, and `stimeo check` rejects a `data-action` wired to
    // an event the emitting part does not declare.
    expect(ToggleGroupController.events).toEqual(["change", "reconcile"]);
  });

  // --- Hidden form fields ---

  describe("hidden form fields", () => {
    let commits: ReturnType<typeof captureFieldCommits>;

    const withFields = (content?: string, mode?: string, extra = "") =>
      `<div data-controller="stimeo--toggle-group" role="group" aria-label="Text style"
        ${mode ? `data-stimeo--toggle-group-mode-value="${mode}"` : ""} ${extra}>
        <div data-stimeo--toggle-group-target="fields"></div>
        ${content ?? `${item("bold", "true", 0)}${item("italic")}${item("underline")}`}
      </div>`;

    const fields = () =>
      document.querySelector<HTMLElement>(
        "[data-stimeo--toggle-group-target='fields']",
      ) as HTMLElement;
    const submitted = () =>
      [...fields().querySelectorAll("input")].map((input) => `${input.name}=${input.value}`);

    beforeEach(() => {
      commits = captureFieldCommits();
    });

    afterEach(() => {
      commits.stop();
    });

    it("seeds the pressed set under the default name without reporting a commit", async () => {
      await start(withFields());

      expect(submitted()).toEqual(["values[]=bold"]);
      expect(commits.seen).toEqual([]);
    });

    it("keeps an authored initial Tab stop ahead of an implicitly tabbable pressed button", async () => {
      await start(withFields(`${item("bold", "false", 0)}${item("italic", "true", null)}`));

      expect(tabindexes()).toEqual([0, -1]);
      expect(pressed()).toEqual(["false", "true"]);
      expect(submitted()).toEqual(["values[]=italic"]);
      expect(commits.seen).toEqual([]);
    });

    it("writes and reports once per toggle the user made", async () => {
      await start(withFields());
      commits.clear();

      items()[1]?.click();

      expect(submitted()).toEqual(["values[]=bold", "values[]=italic"]);
      expect(commits.seen).toEqual([fields()]);
    });

    it("submits at most one value in single mode", async () => {
      await start(withFields(undefined, "single"));
      commits.clear();

      items()[1]?.click();

      expect(submitted()).toEqual(["values[]=italic"]);
      expect(commits.seen).toEqual([fields()]);
    });

    it("reports an emptied set", async () => {
      await start(withFields());
      commits.clear();

      items()[0]?.click();

      expect(submitted()).toEqual([]);
      expect(commits.seen).toEqual([fields()]);
    });

    it("honors the name and form Values", async () => {
      await start(
        withFields(
          undefined,
          undefined,
          'data-stimeo--toggle-group-name-value="styles[]" data-stimeo--toggle-group-form-value="f"',
        ),
      );

      expect(submitted()).toEqual(["styles[]=bold"]);
      expect(fields().querySelector("input")?.getAttribute("form")).toBe("f");
      expect(commits.seen).toEqual([]);
    });

    it("rebuilds silently when the name changes at runtime", async () => {
      await start(withFields());
      commits.clear();

      root().setAttribute("data-stimeo--toggle-group-name-value", "styles[]");
      await tick();

      expect(submitted()).toEqual(["styles[]=bold"]);
      expect(commits.seen).toEqual([]);
    });

    it("repoints the inputs silently when the form changes at runtime", async () => {
      await start(withFields());
      commits.clear();

      root().setAttribute("data-stimeo--toggle-group-form-value", "filters");
      await tick();

      expect(fields().querySelector("input")?.getAttribute("form")).toBe("filters");
      expect(commits.seen).toEqual([]);
    });

    it("leaves an authored container alone until connect has read the pressed set", async () => {
      const records: number[] = [];
      let observer: MutationObserver | undefined;

      await start(
        `<div data-controller="stimeo--toggle-group" role="group" aria-label="Text style">
          <div data-stimeo--toggle-group-target="fields">
            <input type="hidden" name="values[]" value="bold" />
          </div>
          ${item("bold", "true", 0)}${item("italic")}
        </div>`,
        () => {
          observer = new MutationObserver((list) => records.push(list.length));
          observer.observe(fields(), { childList: true });
        },
      );
      await tick();
      observer?.disconnect();

      // Not one mutation: the authored inputs already submit the pressed set, so
      // nothing needs rewriting. A rebuild means the target callback wrote before
      // the controller knew which items it manages.
      expect(records).toEqual([]);
      expect(submitted()).toEqual(["values[]=bold"]);
    });

    it("seeds a container inserted after connect without reporting a commit", async () => {
      await start(withFields());
      fields().remove();
      commits.clear();

      const late = document.createElement("div");
      late.setAttribute("data-stimeo--toggle-group-target", "fields");
      root().append(late);
      await tick();

      expect([...late.querySelectorAll("input")].map((input) => input.value)).toEqual(["bold"]);
      expect(commits.seen).toEqual([]);
    });

    it("fills an element that becomes the container after connect", async () => {
      await start(withFields());
      fields().remove();
      const late = document.createElement("div");
      root().append(late);
      await tick();
      commits.clear();

      late.setAttribute("data-stimeo--toggle-group-target", "fields");
      await tick();

      expect(submitted()).toEqual(["values[]=bold"]);
      expect(commits.seen).toEqual([]);
    });

    it("fills the container that stays once the one ahead of it stops being one", async () => {
      await start(withFields());
      const original = fields();
      const successor = original.cloneNode() as HTMLElement;
      original.after(successor);
      await tick();
      commits.clear();

      original.removeAttribute("data-stimeo--toggle-group-target");
      await tick();

      expect([...successor.querySelectorAll("input")].map((input) => input.value)).toEqual([
        "bold",
      ]);
      expect(commits.seen).toEqual([]);
    });

    it("mirrors the pressed set into a container that replaces the current one", async () => {
      await start(withFields());
      const events = captureStateEvents("stimeo--toggle-group", ["change", "reconcile"]);
      commits.clear();
      const successor = document.createElement("div");
      successor.setAttribute("data-stimeo--toggle-group-target", "fields");
      successor.innerHTML = '<input type="hidden" name="values[]" value="stale" />';

      fields().replaceWith(successor);
      await tick();

      expect(fields()).toBe(successor);
      expect(submitted()).toEqual(["values[]=bold"]);
      expect(commits.seen).toEqual([]);
      expect(events.names()).toEqual([]);
      events.stop();
    });

    it("mirrors the pressed set into a container that stays after an earlier one leaves", async () => {
      await start(withFields());
      const original = fields();
      const successor = original.cloneNode(true) as HTMLElement;
      original.after(successor);
      await tick();
      items()[1]?.click();
      await tick();
      // While both are present the first one is the target, so the press went there.
      expect([...original.querySelectorAll("input")].map((input) => input.value)).toEqual([
        "bold",
        "italic",
      ]);
      const events = captureStateEvents("stimeo--toggle-group", ["change", "reconcile"]);
      commits.clear();

      original.remove();
      await tick();

      expect(fields()).toBe(successor);
      expect(submitted()).toEqual(["values[]=bold", "values[]=italic"]);
      expect(commits.seen).toEqual([]);
      expect(events.names()).toEqual([]);
      events.stop();
    });

    it("rebuilds without a native change when a pressed item is removed at runtime", async () => {
      await start(withFields());
      commits.clear();

      items()[0]?.remove();
      await tick();

      expect(submitted()).toEqual([]);
      expect(commits.seen).toEqual([]);
    });
  });

  // --- Page-driven moves ---

  /**
   * `change` describes one press. When the page changes the pressed set through
   * item, mode or attribute changes, `reconcile` reports the settled set once
   * per batch. Connecting is silent unless a morph moved the group and changed
   * the pressed set.
   */
  describe("page-driven moves", () => {
    let events: StateEventCapture;
    let commits: ReturnType<typeof captureFieldCommits>;
    const detach: Array<() => void> = [];

    const withFields = (content: string, mode?: string) =>
      `<div data-controller="stimeo--toggle-group" role="group" aria-label="Text style"
        ${mode ? `data-stimeo--toggle-group-mode-value="${mode}"` : ""}>
        <div data-stimeo--toggle-group-target="fields"></div>${content}</div>`;

    const fields = () =>
      root().querySelector<HTMLElement>(
        "[data-stimeo--toggle-group-target='fields']",
      ) as HTMLElement;
    const submitted = () =>
      [...fields().querySelectorAll("input")].map((input) => (input as HTMLInputElement).value);
    const heard = () => events.seen.map(({ name, detail }) => ({ name, detail }));

    /** Adds a document listener this block removes after the test. */
    const listenOnDocument = (type: string, listener: () => void): void => {
      document.addEventListener(type, listener);
      detach.push(() => document.removeEventListener(type, listener));
    };

    /**
     * Wraps a listener that must act once. happy-dom removes a `once` listener
     * only after it returns, so a listener that makes the same event fire again
     * would be called a second time from inside the first call.
     */
    const firstCallOnly = (act: () => void) => {
      let spent = false;
      return (): void => {
        if (spent) return;
        spent = true;
        act();
      };
    };

    beforeEach(() => {
      events = captureStateEvents("stimeo--toggle-group", ["change", "reconcile"]);
      commits = captureFieldCommits();
    });

    afterEach(() => {
      events.stop();
      commits.stop();
      for (const off of detach.splice(0)) off();
    });

    it("reports a pressed item inserted ahead in single mode as reconcile", async () => {
      await start(withFields(`${item("left", "true", 0)}${item("center")}`, "single"));

      fields().insertAdjacentHTML("afterend", item("justify", "true", null));
      await tick();

      expect(pressed()).toEqual(["true", "false", "false"]);
      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["justify"] } }]);
      expect(submitted()).toEqual(["justify"]);
      // The fields follow without the native change a form reads as an edit.
      expect(commits.seen).toEqual([]);
    });

    it("reports a pressed item leaving as reconcile", async () => {
      await start(
        withFields(`${item("bold", "true", 0)}${item("italic", "true")}${item("underline")}`),
      );

      items()[0]?.remove();
      await tick();

      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["italic"] } }]);
      expect(submitted()).toEqual(["italic"]);
      expect(commits.seen).toEqual([]);
    });

    it("reports a pressed item that stops being an item as reconcile", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic", "true")}`));

      // Only the target token changes, so the target callback alone sees it.
      items()[1]?.removeAttribute("data-stimeo--toggle-group-target");
      await tick();

      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["bold"] } }]);
      expect(submitted()).toEqual(["bold"]);
    });

    it("reports an element that becomes a pressed item as reconcile", async () => {
      await start(
        withFields(`${item("bold", "true", 0)}<button type="button" id="late"
          aria-pressed="true" data-value="italic">Italic</button>`),
      );

      root().querySelector("#late")?.setAttribute("data-stimeo--toggle-group-target", "item");
      await tick();

      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["bold", "italic"] } }]);
      expect(submitted()).toEqual(["bold", "italic"]);
    });

    it("reports a mode change that releases pressed items as reconcile", async () => {
      await start(
        withFields(
          `${item("bold", "true", 0)}${item("italic", "true")}${item("underline", "true")}`,
        ),
      );

      root().setAttribute("data-stimeo--toggle-group-mode-value", "single");
      await tick();

      expect(pressed()).toEqual(["true", "false", "false"]);
      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["bold"] } }]);
      expect(submitted()).toEqual(["bold"]);
    });

    it("reports an in-place press that wins first-wins, and nothing for one that loses", async () => {
      await start(
        withFields(
          `${item("left", "false", 0)}${item("center", "true")}${item("right")}`,
          "single",
        ),
      );

      // Behind the pressed item: first-wins puts it back, so the set did not move.
      items()[2]?.setAttribute("aria-pressed", "true");
      await tick();
      expect(pressed()).toEqual(["false", "true", "false"]);
      expect(heard()).toEqual([]);

      // Ahead of it: the write wins and the earlier pressed item is released.
      items()[0]?.setAttribute("aria-pressed", "true");
      await tick();
      expect(pressed()).toEqual(["true", "false", "false"]);
      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["left"] } }]);
      expect(submitted()).toEqual(["left"]);
    });

    it("reports an in-place press in multiple mode as reconcile", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}`));

      items()[1]?.setAttribute("aria-pressed", "true");
      await tick();

      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["bold", "italic"] } }]);
      expect(submitted()).toEqual(["bold", "italic"]);
    });

    it("reports a pressed item whose host the group stands down on as leaving the set", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic", "true")}`));

      items()[1]?.setAttribute("type", "submit");
      await tick();

      // Authored, so the group leaves the token where it is; it just stops counting it.
      expect(items()[1]?.getAttribute("aria-pressed")).toBe("true");
      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["bold"] } }]);
      expect(submitted()).toEqual(["bold"]);
    });

    it("reports a pressed item's new data-value as reconcile", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}`));

      items()[0]?.setAttribute("data-value", "strong");
      await tick();

      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["strong"] } }]);
      expect(submitted()).toEqual(["strong"]);
      expect(commits.seen).toEqual([]);
    });

    it("does not report a pass that leaves the pressed set where it was", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}${item("underline")}`));

      root().setAttribute("data-stimeo--toggle-group-name-value", "styles[]");
      root().setAttribute("data-stimeo--toggle-group-form-value", "prefs");
      await tick();
      items()[2]?.remove();
      await tick();
      items()[1]?.setAttribute("data-value", "emphasis");
      await tick();
      (items()[0] as HTMLButtonElement).disabled = true;
      await tick();

      expect(heard()).toEqual([]);
      expect(submitted()).toEqual(["bold"]);
      expect(fields().querySelector("input")?.name).toBe("styles[]");
    });

    it("reports nothing on connect, or when it connects again to a set moved while away", async () => {
      await start(withFields(`${item("left", "true", 0)}${item("center", "true")}`, "single"));
      expect(pressed()).toEqual(["true", "false"]);

      const host = root();
      const [left, center] = items(host);
      host.removeAttribute("data-controller");
      await tick();
      left?.setAttribute("aria-pressed", "false");
      center?.setAttribute("aria-pressed", "true");
      host.setAttribute("data-controller", "stimeo--toggle-group");
      await tick();

      expect(heard()).toEqual([]);
      expect(submitted()).toEqual(["center"]);
      expect(commits.seen).toEqual([]);

      // The set read on connect is the one the next move is measured from.
      left?.setAttribute("aria-pressed", "true");
      await tick();
      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["left"] } }]);
    });

    it("reports the user's press as change only", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}`));

      items()[1]?.click();
      await tick();

      expect(heard()).toEqual([
        {
          name: "change",
          detail: { value: "italic", pressed: true, values: ["bold", "italic"], reason: "user" },
        },
      ]);
      expect(commits.seen).toEqual([fields()]);
    });

    it("reports one batch of page changes once, with the set it settles on", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic", "true")}`));

      items()[0]?.remove();
      root().insertAdjacentHTML("beforeend", item("strike", "true", null));
      await tick();

      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["italic", "strike"] } }]);
    });

    it("reports nothing for a batch that ends on the set it started from", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}`));

      // A re-render that swaps a pressed item for an equal one moves nothing.
      items()[0]?.insertAdjacentHTML("afterend", item("bold", "true", null));
      items()[0]?.remove();
      await tick();

      expect(pressed()).toEqual(["true", "false"]);
      expect(heard()).toEqual([]);
    });

    it("keeps a press made inside a reconcile listener a change, and reports nothing after it", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}`));
      // Registered after the capture, so the recording keeps dispatch order.
      listenOnDocument(
        "stimeo--toggle-group:reconcile",
        firstCallOnly(() => items()[0]?.click()),
      );

      items()[1]?.setAttribute("aria-pressed", "true");
      await tick();
      await tick();

      expect(heard()).toEqual([
        { name: "reconcile", detail: { values: ["bold", "italic"] } },
        {
          name: "change",
          detail: { value: "bold", pressed: false, values: ["italic"], reason: "user" },
        },
      ]);
      expect(submitted()).toEqual(["italic"]);
      expect(commits.seen).toEqual([fields()]);
    });

    it("reports a press a reconcile listener writes with a second reconcile", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}${item("underline")}`));
      // The listener writes the attribute the way a page script does, not through a
      // press, so only observation can bring it to a pass.
      listenOnDocument(
        "stimeo--toggle-group:reconcile",
        firstCallOnly(() => items()[2]?.setAttribute("aria-pressed", "true")),
      );

      items()[1]?.setAttribute("aria-pressed", "true");
      await tick();
      await tick();

      /** The observer stays active through notification, so the next pass sees the write. */
      expect(heard()).toEqual([
        { name: "reconcile", detail: { values: ["bold", "italic"] } },
        { name: "reconcile", detail: { values: ["bold", "italic", "underline"] } },
      ]);
      expect(submitted()).toEqual(["bold", "italic", "underline"]);
      expect(commits.seen).toEqual([]);
    });

    it("reports a set a listener moves during the user's press as reconcile", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}${item("underline")}`));
      // The native change comes first; a page script that answers it by pressing
      // another item has moved the set after the user did.
      fields().addEventListener(
        "change",
        firstCallOnly(() => items()[2]?.setAttribute("aria-pressed", "true")),
      );

      items()[1]?.click();
      await tick();

      expect(heard()).toEqual([
        {
          name: "change",
          detail: { value: "italic", pressed: true, values: ["bold", "italic"], reason: "user" },
        },
        { name: "reconcile", detail: { values: ["bold", "italic", "underline"] } },
      ]);
      expect(submitted()).toEqual(["bold", "italic", "underline"]);
    });

    it("drops the change of a press a native change listener replaces with its own", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}`));
      fields().addEventListener(
        "change",
        firstCallOnly(() => items()[0]?.click()),
      );

      items()[1]?.click();
      await tick();
      await tick();

      // The listener's press is the newer commit and reports itself. The press it
      // replaced would describe a set that is no longer there, so it reports
      // nothing further, and no pass reports the listener's press again.
      expect(heard()).toEqual([
        {
          name: "change",
          detail: { value: "bold", pressed: false, values: ["italic"], reason: "user" },
        },
      ]);
      expect(submitted()).toEqual(["italic"]);
    });

    it("still reports a press whose native change listener only reads the fields", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}`));
      const read: string[][] = [];
      fields().addEventListener("change", () => read.push(submitted()));

      items()[1]?.click();
      await tick();

      expect(read).toEqual([["bold", "italic"]]);
      expect(heard()).toEqual([
        {
          name: "change",
          detail: { value: "italic", pressed: true, values: ["bold", "italic"], reason: "user" },
        },
      ]);
    });

    it("keeps both changes when a change listener presses again after the first went out", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic")}`));
      // Registered after the capture, so the recording keeps dispatch order.
      listenOnDocument(
        "stimeo--toggle-group:change",
        firstCallOnly(() => items()[0]?.click()),
      );

      items()[1]?.click();
      await tick();

      // Each change went out while the set it describes was the set on the page.
      expect(heard()).toEqual([
        {
          name: "change",
          detail: { value: "italic", pressed: true, values: ["bold", "italic"], reason: "user" },
        },
        {
          name: "change",
          detail: { value: "bold", pressed: false, values: ["italic"], reason: "user" },
        },
      ]);
      expect(submitted()).toEqual(["italic"]);
    });

    it("drops a pass queued before disconnect", async () => {
      await start(withFields(`${item("bold", "true", 0)}${item("italic", "true")}`));

      controller().modeValueChanged();
      root().setAttribute("data-stimeo--toggle-group-mode-value", "single");
      controller().disconnect();
      await tick();

      expect(pressed()).toEqual(["true", "true"]);
      expect(heard()).toEqual([]);
    });

    it("treats a pressed state the page writes before a queued pass runs as authored", async () => {
      await start(
        withFields(`<button type="button" data-value="view"
          data-stimeo--toggle-group-target="item">View</button>`),
      );
      const view = items()[0] as HTMLButtonElement;
      expect(view.getAttribute("aria-pressed")).toBe("false");

      // A pass is already queued when the page writes the attribute, so the pass
      // meets the page's record before the observer delivers it.
      controller().nameValueChanged();
      view.setAttribute("aria-pressed", "true");
      await tick();
      expect(heard()).toEqual([{ name: "reconcile", detail: { values: ["view"] } }]);

      // A host the group stands down on gives back only what the group supplied.
      view.setAttribute("type", "submit");
      await tick();
      expect(view.getAttribute("aria-pressed")).toBe("true");
      expect(heard()).toEqual([
        { name: "reconcile", detail: { values: ["view"] } },
        { name: "reconcile", detail: { values: [] } },
      ]);
    });
  });
});

/** Verifies settled-state comparisons and synchronous nested commits. */
describe("ToggleGroupController settled reports", () => {
  let application: Application;
  const root = () =>
    document.querySelector<HTMLElement>('[data-controller="stimeo--toggle-group"]') as HTMLElement;
  const items = () =>
    Array.from(root().querySelectorAll<HTMLElement>('[data-stimeo--toggle-group-target="item"]'));
  const act = (index: number) => {
    items()[index]?.click();
  };
  const write = (index: number) => {
    items().forEach((item, position) => {
      item.setAttribute("aria-pressed", String(position === index));
    });
  };
  const submitted = () =>
    Array.from(root().querySelectorAll<HTMLInputElement>("input"))
      .map((field) => field.value)
      .join(",");
  const record = () => {
    const seen: string[] = [];
    for (const name of ["change", "reconcile"])
      root().addEventListener(`stimeo--toggle-group:${name}`, (event) => {
        const detail = (event as CustomEvent<{ values: string[] }>).detail;
        seen.push(`${name}:${detail.values.join(",")}`);
      });
    return seen;
  };
  beforeEach(async () => {
    document.body.innerHTML = `<div data-controller="stimeo--toggle-group" data-stimeo--toggle-group-mode-value="single"><div role="button" aria-pressed="true" tabindex="0" data-value="a" data-stimeo--toggle-group-target="item" data-action="click->stimeo--toggle-group#toggle">a</div><div role="button" aria-pressed="false" tabindex="-1" data-value="b" data-stimeo--toggle-group-target="item" data-action="click->stimeo--toggle-group#toggle">b</div><div role="button" aria-pressed="false" tabindex="-1" data-value="c" data-stimeo--toggle-group-target="item" data-action="click->stimeo--toggle-group#toggle">c</div><div data-stimeo--toggle-group-target="fields"></div></div>`;
    application = Application.start();
    application.register("stimeo--toggle-group", ToggleGroupController);
    await tick();
  });
  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });
  it("does not claim a late item after disconnect", () => {
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--toggle-group",
    ) as ToggleGroupController;
    instance.disconnect();
    const late = document.createElement("button");
    late.type = "button";
    late.tabIndex = 0;
    instance.itemTargetConnected(late);
    expect(late.tabIndex).toBe(0);
    expect(late.hasAttribute("aria-pressed")).toBe(false);
  });
  it("preserves roving state when a target callback arrives after disconnect", () => {
    act(1);
    const selected = items()[1] as HTMLElement;
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--toggle-group",
    ) as ToggleGroupController;
    instance.disconnect();
    instance.itemTargetDisconnected(selected);
    expect(selected.tabIndex).toBe(0);
    expect(selected.getAttribute("aria-pressed")).toBe("true");
  });
  it("includes an undelivered page write in the user's settled change", async () => {
    const seen = record();
    write(1);
    act(2);
    await tick();
    expect(seen).toEqual(["change:c"]);
    expect(submitted()).toBe("c");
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
  it("mirrors a replacement field before an unchanged selection returns", async () => {
    const seen = record();
    const field = root().querySelector('[data-stimeo--toggle-group-target="fields"]');
    const replacement = document.createElement("div");
    replacement.setAttribute("data-stimeo--toggle-group-target", "fields");
    field?.replaceWith(replacement);
    let native = 0;
    replacement.addEventListener("change", () => {
      native += 1;
    });
    write(1);
    act(0);
    expect(replacement.querySelector<HTMLInputElement>("input")?.value).toBe("a");
    expect(native).toBe(0);
    expect(seen).toEqual([]);
    await tick();
    expect(submitted()).toBe("a");
    expect(native).toBe(0);
    expect(seen).toEqual([]);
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
  it("keeps the outer item detail when a nested toggle confirms the same set", async () => {
    const seen: string[] = [];
    root().addEventListener("stimeo--toggle-group:change", (event) =>
      seen.push((event as CustomEvent<{ value: string }>).detail.value),
    );
    let spent = false;
    root().addEventListener("change", () => {
      if (spent) return;
      spent = true;
      root().setAttribute("data-stimeo--toggle-group-mode-value", "multiple");
      items()[2]?.setAttribute("aria-pressed", "true");
      act(2);
    });
    act(1);
    await tick();
    expect(seen).toEqual(["b"]);
    expect(submitted()).toBe("b");
  });
  it("keeps the outer report when a native subscriber confirms the same selection", async () => {
    const seen = record();
    let spent = false;
    root().addEventListener("change", () => {
      if (spent) return;
      spent = true;
      items()[1]?.setAttribute("aria-pressed", "false");
      act(1);
    });
    act(1);
    await tick();
    expect(seen).toEqual(["change:b"]);
    expect(submitted()).toBe("b");
  });
});

/** Explicit target calls share the DOM action while retaining their own provenance. */
describe("ToggleGroupController target API", () => {
  let application: Application;
  const element = (id: string): HTMLElement => {
    const found = document.getElementById(id);
    if (!found) throw new Error(`Missing API fixture ${id}`);
    return found;
  };
  const instance = (): ToggleGroupController =>
    application.getControllerForElementAndIdentifier(
      element("api-root"),
      "stimeo--toggle-group",
    ) as ToggleGroupController;
  beforeEach(async () => {
    document.body.innerHTML = `<button id="api-outside">Outside</button><div id="api-root" data-controller="stimeo--toggle-group" data-stimeo--toggle-group-mode-value="single"><button type="button" id="api-a" data-stimeo--toggle-group-target="item" aria-pressed="false" data-value="a" data-action="click->stimeo--toggle-group#toggle"><span>a</span></button><button type="button" id="api-b" data-stimeo--toggle-group-target="item" aria-pressed="false" data-value="b" data-action="click->stimeo--toggle-group#toggle"><span>b</span></button></div>`;
    application = Application.start();
    application.register("stimeo--toggle-group", ToggleGroupController);
    await tick();
  });
  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("toggles an item from a DOM click as the positive control", () => {
    const reports: Array<{ reason?: string }> = [];
    element("api-root").addEventListener("stimeo--toggle-group:change", (event) => {
      reports.push((event as CustomEvent<{ reason?: string }>).detail);
    });
    element("api-b").click();
    expect(element("api-b").getAttribute("aria-pressed")).toBe("true");
    expect(reports).toHaveLength(1);
  });

  it.each([false, true])(
    "accepts an owned target or its descendant (%s) through the element API",
    (descendant) => {
      const reports: Array<{ reason?: string }> = [];
      element("api-root").addEventListener("stimeo--toggle-group:change", (event) => {
        reports.push((event as CustomEvent<{ reason?: string }>).detail);
      });
      element("api-b").click();
      expect(element("api-b").getAttribute("aria-pressed")).toBe("true");
      expect(reports).toHaveLength(1);
      element("api-outside").focus();
      const target = descendant ? element("api-a").querySelector("span") : element("api-a");
      if (!(target instanceof HTMLElement)) throw new Error("Missing API descendant");
      instance().toggle(target);
      expect(element("api-a").getAttribute("aria-pressed")).toBe("true");
      expect(document.activeElement).toBe(element("api-outside"));
      expect(reports.at(-1)?.reason).toBe("api");
      expect(reports[0]?.reason).toBe("user");
    },
  );
  it.each(["foreign", "undeclared", "detached", "nested"])(
    "rejects %s targets through element and Event entry points before accepting an owned target",
    (kind) => {
      const reports: unknown[] = [];
      element("api-root").addEventListener("stimeo--toggle-group:change", (event) => {
        reports.push((event as CustomEvent<unknown>).detail);
      });
      const invalid = element("api-b").cloneNode(true);
      if (!(invalid instanceof HTMLElement)) throw new Error("Missing cloned target");
      invalid.id = "api-invalid";
      invalid.removeAttribute("data-action");
      if (kind === "foreign") document.body.append(invalid);
      if (kind === "undeclared") {
        invalid.removeAttribute("data-stimeo--toggle-group-target");
        element("api-root").append(invalid);
      }
      if (kind === "nested") {
        const nested = document.createElement("div");
        nested.setAttribute("data-controller", "stimeo--toggle-group");
        nested.append(invalid);
        element("api-a").append(nested);
      }
      element("api-outside").focus();
      const before = element("api-root").innerHTML;
      instance().toggle(invalid);
      invalid.addEventListener("probe", (event) => instance().toggle(event));
      invalid.dispatchEvent(new Event("probe"));
      expect(element("api-root").innerHTML).toBe(before);
      expect(reports).toEqual([]);
      expect(document.activeElement).toBe(element("api-outside"));
      instance().toggle(element("api-b"));
      expect(element("api-b").getAttribute("aria-pressed")).toBe("true");
      expect(reports).toHaveLength(1);
    },
  );

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
    ["click", "user"],
  ])("retains %s Event provenance for an action bound on a target descendant", (type, reason) => {
    const reports: Array<{ reason: string }> = [];
    element("api-root").addEventListener("stimeo--toggle-group:change", (event) => {
      reports.push((event as CustomEvent<{ reason: string }>).detail);
    });
    const child = element("api-b").querySelector("span");
    if (!(child instanceof HTMLElement)) throw new Error("Missing action descendant");
    child.addEventListener(type, (event) => instance().toggle(event));
    child.dispatchEvent(new Event(type));
    expect(element("api-b").getAttribute("aria-pressed")).toBe("true");
    expect(reports.map((detail) => detail.reason)).toEqual([reason]);
  });

  it("rejects a nested origin even when the Event handler belongs to an owned outer target", () => {
    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--toggle-group");
    const child = document.createElement("span");
    child.setAttribute("data-stimeo--toggle-group-target", "item");
    nested.append(child);
    element("api-b").append(nested);
    const reports = vi.fn();
    element("api-root").addEventListener("stimeo--toggle-group:change", reports);
    const before = element("api-root").innerHTML;
    element("api-b").addEventListener("probe", (event) => instance().toggle(event));
    child.dispatchEvent(new Event("probe", { bubbles: true }));
    expect(element("api-root").innerHTML).toBe(before);
    expect(reports).not.toHaveBeenCalled();
    instance().toggle(element("api-b"));
    expect(reports).toHaveBeenCalledOnce();
  });
  it("keeps native field publication ahead of a reentrant API report and discards the replaced outer report", async () => {
    const container = document.createElement("div");
    container.setAttribute("data-stimeo--toggle-group-target", "fields");
    element("api-root").append(container);
    const seen: string[] = [];
    const submitted = (): string =>
      element("api-root").querySelector<HTMLInputElement>("input")?.value ?? "";
    let reentered = false;
    element("api-root").addEventListener("change", () => {
      seen.push(`native:${submitted()}`);
      if (reentered) return;
      reentered = true;
      instance().toggle(element("api-a"));
    });
    element("api-root").addEventListener("stimeo--toggle-group:change", (event) => {
      const detail = (event as CustomEvent<{ reason: string }>).detail;
      seen.push(`${detail.reason}:${submitted()}`);
    });
    element("api-b").click();
    await tick();
    expect(seen).toEqual(["native:b", "native:a", "api:a"]);
    expect(submitted()).toBe("a");
  });
});

describe("ToggleGroupController attribute leases", () => {
  let application: Application | undefined;
  const identifier = "stimeo--toggle-group";
  const targetAttribute = "data-stimeo--toggle-group-target";
  const stateAttribute = "aria-pressed";
  const markup = (
    authored: string | null,
    authoredTabindex: string | null,
  ) => `<div id="lease-group"
    data-controller="stimeo--toggle-group" role="group" aria-label="Choices">
    <button id="lease-first" type="button" role="button" data-value="first"
      ${authoredTabindex === null ? "" : `tabindex="${authoredTabindex}"`}
      ${authored === null ? "" : `aria-pressed="${authored}"`}
      data-stimeo--toggle-group-target="item">First</button>
    <button id="lease-second" type="button" role="button" data-value="second" tabindex="-1"
      data-stimeo--toggle-group-target="item">Second</button>
    <span data-stimeo--toggle-group-target="fields"></span>
  </div>`;
  const requireElement = (id: string): HTMLElement => {
    const found = document.getElementById(id);
    if (!found) throw new Error(`Missing lease fixture ${id}`);
    return found;
  };
  const mount = async (
    authored: string | null,
    authoredTabindex: string | null = "7",
  ): Promise<void> => {
    document.body.innerHTML = markup(authored, authoredTabindex);
    application = Application.start();
    application.register(identifier, ToggleGroupController);
    await tick();
  };
  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    document.body.innerHTML = "";
  });

  describe.each(["live", "restored"] as const)("on a %s page", (page) => {
    it.each(["token", "identifier", "detach"] as const)(
      "returns authored state and tab stops on %s departure",
      async (departure) => {
        await mount("false");
        requireElement("lease-first").click();
        await tick();
        if (page === "restored") {
          if (!application) throw new Error("Lease application missing");
          application = await restoreFromCache(application, (restored) =>
            restored.register(identifier, ToggleGroupController),
          );
        }
        const group = requireElement("lease-group");
        const first = requireElement("lease-first");
        expect(first.getAttribute(stateAttribute)).toBe("true");
        expect(first.getAttribute("tabindex")).toBe("0");

        if (departure === "token") first.removeAttribute(targetAttribute);
        else if (departure === "identifier") group.removeAttribute("data-controller");
        else first.remove();
        await tick();

        expect(first.getAttribute(stateAttribute)).toBe("false");
        expect(first.getAttribute("tabindex")).toBe("7");
        expect(first.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
      },
    );
  });

  it("returns absent authored attributes after an identifier leaves", async () => {
    await mount(null);
    const group = requireElement("lease-group");
    const first = requireElement("lease-first");
    first.click();
    await tick();
    expect(first.getAttribute(stateAttribute)).toBe("true");
    group.removeAttribute("data-controller");
    await tick();
    expect(first.getAttribute(stateAttribute)).toBeNull();
    expect(first.getAttribute("tabindex")).toBe("7");
  });

  it("preserves the selection and attributes while the same target moves", async () => {
    await mount(null);
    const group = requireElement("lease-group");
    const second = requireElement("lease-second");
    second.click();
    await tick();
    const before = second.outerHTML;
    const changes: Event[] = [];
    group.addEventListener(`${identifier}:change`, (event) => changes.push(event));
    group.addEventListener(`${identifier}:reconcile`, (event) => changes.push(event));
    const writes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => writes.push(...records));
    observer.observe(second, { attributes: true, attributeFilter: [stateAttribute, "tabindex"] });
    try {
      group.prepend(second);
      await tick();
      writes.push(...observer.takeRecords());
    } finally {
      observer.disconnect();
    }
    expect(second.getAttribute(stateAttribute)).toBe("true");
    expect(second.getAttribute("tabindex")).toBe("0");
    expect(second.outerHTML).toBe(before);
    expect(changes).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("retains state when the controller element leaves the document", async () => {
    await mount(null);
    const group = requireElement("lease-group");
    const second = requireElement("lease-second");
    second.click();
    await tick();
    group.remove();
    await tick();
    expect(second.getAttribute(stateAttribute)).toBe("true");
    expect(second.getAttribute("tabindex")).toBe("0");
    document.body.append(group);
    await tick();
    expect(second.getAttribute(stateAttribute)).toBe("true");
    expect(second.getAttribute("tabindex")).toBe("0");
  });

  it.each(["live", "restored"] as const)(
    "returns an authored selected state on a %s page",
    async (page) => {
      await mount("true");
      requireElement("lease-first").click();
      await tick();
      if (page === "restored") {
        if (!application) throw new Error("Lease application missing");
        application = await restoreFromCache(application, (restored) =>
          restored.register(identifier, ToggleGroupController),
        );
      }
      const group = requireElement("lease-group");
      const first = requireElement("lease-first");
      expect(first.getAttribute(stateAttribute)).toBe("false");
      group.removeAttribute("data-controller");
      await tick();
      expect(first.getAttribute(stateAttribute)).toBe("true");
    },
  );

  it("returns an absent authored tab stop", async () => {
    await mount(null, null);
    const group = requireElement("lease-group");
    const first = requireElement("lease-first");
    first.click();
    await tick();
    expect(first.getAttribute("tabindex")).toBe("0");
    group.removeAttribute("data-controller");
    await tick();
    expect(first.hasAttribute("tabindex")).toBe(false);
    expect(first.hasAttribute(stateAttribute)).toBe(false);
  });

  it("returns a state authored while disconnected after a later controlled write", async () => {
    await mount(null);
    const group = requireElement("lease-group");
    const first = requireElement("lease-first");
    const retained = application?.getControllerForElementAndIdentifier(group, identifier);
    expect(retained).toBeTruthy();
    group.remove();
    await tick();
    first.setAttribute(stateAttribute, "true");
    document.body.append(group);
    await tick();
    expect(application?.getControllerForElementAndIdentifier(group, identifier)).toBe(retained);
    expect(first.getAttribute(stateAttribute)).toBe("true");
    first.click();
    await tick();
    expect(first.getAttribute(stateAttribute)).toBe("false");
    first.removeAttribute(targetAttribute);
    await tick();

    expect(first.getAttribute(stateAttribute)).toBe("true");
    expect(first.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
  });

  it("adopts repeated authored values before a target token leaves in the same task", async () => {
    await mount(null);
    const first = requireElement("lease-first");
    first.click();
    await tick();
    first.setAttribute(stateAttribute, "true");
    first.setAttribute("tabindex", "0");
    first.removeAttribute(targetAttribute);
    await tick();

    expect(first.getAttribute(stateAttribute)).toBe("true");
    expect(first.getAttribute("tabindex")).toBe("0");
    expect(first.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
  });

  it("returns a tab stop authored while disconnected after reconnect normalizes it", async () => {
    await mount(null);
    const group = requireElement("lease-group");
    const first = requireElement("lease-first");
    group.remove();
    await tick();
    first.setAttribute("tabindex", "9");
    document.body.append(group);
    await tick();
    expect(first.getAttribute("tabindex")).toBe("0");
    first.removeAttribute(targetAttribute);
    await tick();

    expect(first.getAttribute("tabindex")).toBe("9");
    expect(first.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
  });

  it("adopts repeated authored values before the identifier leaves in the same task", async () => {
    await mount(null);
    const group = requireElement("lease-group");
    const first = requireElement("lease-first");
    first.click();
    await tick();
    first.setAttribute(stateAttribute, "true");
    first.setAttribute("tabindex", "0");
    group.removeAttribute("data-controller");
    await tick();
    expect(first.getAttribute(stateAttribute)).toBe("true");
    expect(first.getAttribute("tabindex")).toBe("0");
    expect(first.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
  });
});

/** What ToggleGroupController writes, or reads, while the token of one of its targets is briefly away. */
describe("ToggleGroupController with a target that is briefly not one", () => {
  gap.describeTargetGap([
    ...gap.gapCases(
      "toggle-group",
      ToggleGroupController,
      (part) => `
    <button ${part("item", "bold")} type="button" aria-pressed="false" data-value="b">B</button>
    <div ${part("fields")}></div>`,
      'role="group" aria-label="Style" data-stimeo--toggle-group-name-value="style[]"',
      { fields: gap.submitted(gap.clicks("bold"), gap.clicks("bold")) },
    ),
  ]);
});
