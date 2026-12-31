import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabsController } from "../src/controllers/tabs_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { keyEvent, press } from "./helpers/keyboard";
import { captureSpeech } from "./helpers/speech";
import { captureStateEvents } from "./helpers/state_events";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { tick } from "./helpers/timing";

/**
 * Behavioral tests for {@link TabsController}: `aria-selected`, roving
 * `tabindex`, panel visibility, and automatic-activation arrow navigation.
 */
describe("TabsController", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--tabs">
        <div role="tablist" aria-label="Example tabs" data-stimeo--tabs-target="list">
          <button role="tab" id="t1" aria-controls="p1"
                  data-stimeo--tabs-target="tab"
                  data-action="stimeo--tabs#select keydown->stimeo--tabs#onKeydown">One</button>
          <button role="tab" id="t2" aria-controls="p2"
                  data-stimeo--tabs-target="tab"
                  data-action="stimeo--tabs#select keydown->stimeo--tabs#onKeydown">Two</button>
          <button role="tab" id="t3" aria-controls="p3"
                  data-stimeo--tabs-target="tab"
                  data-action="stimeo--tabs#select keydown->stimeo--tabs#onKeydown">Three</button>
        </div>
        <div role="tabpanel" id="p1" aria-labelledby="t1" data-stimeo--tabs-target="panel">Panel one</div>
        <div role="tabpanel" id="p2" aria-labelledby="t2" data-stimeo--tabs-target="panel">Panel two</div>
        <div role="tabpanel" id="p3" aria-labelledby="t3" data-stimeo--tabs-target="panel">Panel three</div>
      </div>`;
    application = Application.start();
    application.register("stimeo--tabs", TabsController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const tabs = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("[data-stimeo--tabs-target='tab']"));
  const panels = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-stimeo--tabs-target='panel']"));

  const tab = (index: number): HTMLButtonElement => {
    const element = tabs()[index];
    if (!element) throw new Error(`tab ${index} not found`);
    return element;
  };

  const selection = () => tabs().map((element) => element.getAttribute("aria-selected"));
  const tabIndexes = () => tabs().map((element) => element.tabIndex);
  const panelVisibility = () => panels().map((element) => !element.hidden);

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
    tab(1).click();
    const current = tab(1);
    current.focus();
    const element = current.closest<HTMLElement>("[data-controller]");
    if (!element) throw new Error("Expected tabs root");
    const events: Event[] = [];
    for (const name of ["stimeo--tabs:change"]) {
      element.addEventListener(name, (event) => events.push(event));
    }
    const before = element.outerHTML;
    const rejected = press(current, key, init);
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(current);
    expect(element.outerHTML).toBe(before);
    expect(events).toEqual([]);
    expect(selection()).toEqual(["false", "true", "false"]);
    expect(tabIndexes()).toEqual([-1, 0, -1]);
    expect(panelVisibility()).toEqual([false, true, false]);
    expect(press(current, key).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(tab(key === "Home" ? 0 : 2));
    expect(selection()).toEqual(
      key === "Home" ? ["true", "false", "false"] : ["false", "false", "true"],
    );
  });

  it("reverses the horizontal arrows under RTL", () => {
    // Logical direction: APG describes these as "next / previous", so the pair
    // reverses with the writing direction. `dir="rtl"` is the authoring contract,
    // but happy-dom does not resolve it into the computed style, so the direction
    // is set as an inline style instead.
    (tab(0).closest("[data-controller]") as HTMLElement).style.direction = "rtl";

    press(tab(0), "ArrowLeft"); // "next" under RTL
    expect(selection()).toEqual(["false", "true", "false"]);

    press(tab(1), "ArrowRight"); // "previous"
    expect(selection()).toEqual(["true", "false", "false"]);
  });

  /** Inline direction isolates container resolution from the browser's dir mapping. */
  describe("layout direction", () => {
    const list = () => {
      const element = document.querySelector<HTMLElement>("[data-stimeo--tabs-target='list']");
      if (!element) throw new Error("Expected tablist");
      return element;
    };

    it.each(["ltr", "rtl"] as const)(
      "reads the %s tablist direction when the root and focused tab disagree",
      (direction) => {
        const opposite = direction === "rtl" ? "ltr" : "rtl";
        root().style.direction = opposite;
        list().style.direction = direction;
        tab(1).style.direction = opposite;

        const event = press(tab(1), "ArrowRight");
        const next = direction === "rtl" ? 0 : 2;

        expect(event.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(tab(next));
        expect(selection()).toEqual(tabs().map((_, index) => String(index === next)));
        expect(panelVisibility()).toEqual(panels().map((_, index) => index === next));
      },
    );

    it("reads a live change to the tablist direction on the next key", () => {
      root().style.direction = "ltr";
      list().style.direction = "rtl";
      press(tab(1), "ArrowRight");
      expect(document.activeElement).toBe(tab(0));

      list().style.direction = "ltr";
      press(tab(0), "ArrowRight");
      expect(document.activeElement).toBe(tab(1));
      expect(selection()).toEqual(["false", "true", "false"]);
    });

    it("reads the current tablist after its target is replaced", async () => {
      root().style.direction = "ltr";
      const original = list();
      original.style.direction = "ltr";
      const replacement = original.cloneNode() as HTMLElement;
      replacement.style.direction = "rtl";
      replacement.append(...original.children);
      original.replaceWith(replacement);
      await tick();

      const event = press(tab(1), "ArrowRight");
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(tab(0));
      expect(selection()).toEqual(["true", "false", "false"]);
    });

    it("falls back to the root when no tablist target remains", async () => {
      root().style.direction = "rtl";
      const container = list();
      container.style.direction = "ltr";
      container.removeAttribute("data-stimeo--tabs-target");
      await tick();

      const event = press(tab(1), "ArrowRight");
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(tab(0));
      expect(selection()).toEqual(["true", "false", "false"]);
    });
  });

  it("yields a key a descendant widget already consumed", () => {
    // A composed widget inside a tab that claims the key must not ALSO move the
    // tab selection — composition depends on this yield.
    const first = tabs()[0] as HTMLElement;
    first.focus();
    const inner = document.createElement("span");
    inner.tabIndex = 0;
    first.append(inner);
    inner.addEventListener("keydown", (event) => event.preventDefault());

    press(inner, "ArrowRight");

    expect(document.activeElement).toBe(inner);
    expect(selection()).toEqual(["true", "false", "false"]);
  });

  it("selects the first tab by default and synchronizes every tab and panel", () => {
    expect(selection()).toEqual(["true", "false", "false"]);
    expect(tabIndexes()).toEqual([0, -1, -1]);
    expect(panelVisibility()).toEqual([true, false, false]);
  });

  it("restores an authored preselection when the controller reconnects", async () => {
    application.unload("stimeo--tabs");
    tab(0).setAttribute("aria-selected", "false");
    tab(1).setAttribute("aria-selected", "true");
    tab(0).tabIndex = 0;
    tab(1).tabIndex = -1;
    panels()[0]?.removeAttribute("hidden");
    panels()[1]?.setAttribute("hidden", "");

    application.register("stimeo--tabs", TabsController);
    await tick();

    expect(selection()).toEqual(["false", "true", "false"]);
    expect(tabIndexes()).toEqual([-1, 0, -1]);
    expect(panelVisibility()).toEqual([false, true, false]);
  });

  it("selects a tab on click", () => {
    tab(1).click();

    expect(selection()).toEqual(["false", "true", "false"]);
    expect(tabIndexes()).toEqual([-1, 0, -1]);
    expect(panelVisibility()).toEqual([false, true, false]);
  });

  it("activates and focuses the next tab on ArrowRight", () => {
    tab(0).focus();
    const event = press(tab(0), "ArrowRight");

    expect(event.defaultPrevented).toBe(true);
    expect(selection()).toEqual(["false", "true", "false"]);
    expect(tabIndexes()).toEqual([-1, 0, -1]);
    expect(panelVisibility()).toEqual([false, true, false]);
    expect(document.activeElement).toBe(tab(1));
  });

  it("wraps to the first tab from the last on ArrowRight", () => {
    tab(2).click();
    tab(2).focus();
    press(tab(2), "ArrowRight");

    expect(selection()).toEqual(["true", "false", "false"]);
    expect(panelVisibility()).toEqual([true, false, false]);
    expect(document.activeElement).toBe(tab(0));
  });

  it("activates and focuses the previous tab on ArrowLeft", () => {
    tab(2).click();
    tab(2).focus();
    const event = press(tab(2), "ArrowLeft");

    expect(event.defaultPrevented).toBe(true);
    expect(selection()).toEqual(["false", "true", "false"]);
    expect(tabIndexes()).toEqual([-1, 0, -1]);
    expect(panelVisibility()).toEqual([false, true, false]);
    expect(document.activeElement).toBe(tab(1));
  });

  it("wraps to the last tab from the first on ArrowLeft", () => {
    tab(0).focus();
    press(tab(0), "ArrowLeft");

    expect(selection()).toEqual(["false", "false", "true"]);
    expect(panelVisibility()).toEqual([false, false, true]);
    expect(document.activeElement).toBe(tab(2));
  });

  it("moves selection, panel visibility, and focus with End and Home", () => {
    tab(1).click();
    tab(1).focus();
    const endEvent = press(tab(1), "End");

    expect(endEvent.defaultPrevented).toBe(true);
    expect(selection()).toEqual(["false", "false", "true"]);
    expect(panelVisibility()).toEqual([false, false, true]);
    expect(document.activeElement).toBe(tab(2));

    const homeEvent = press(tab(2), "Home");
    expect(homeEvent.defaultPrevented).toBe(true);
    expect(selection()).toEqual(["true", "false", "false"]);
    expect(panelVisibility()).toEqual([true, false, false]);
    expect(document.activeElement).toBe(tab(0));
  });

  it("leaves a modified arrow to the browser (Alt+Left/Right is history navigation)", () => {
    // A modified arrow belongs to the browser, not the widget: nothing is
    // consumed and no selection moves.
    tab(0).focus();
    const event = keyEvent("ArrowRight", { altKey: true });
    press(tab(0), event);

    expect(event.defaultPrevented).toBe(false);
    expect(selection()).toEqual(["true", "false", "false"]);
    expect(document.activeElement).toBe(tab(0));
  });

  it("does not intercept an unsupported key", () => {
    tab(0).focus();
    const event = press(tab(0), "Tab");

    expect(event.defaultPrevented).toBe(false);
    expect(selection()).toEqual(["true", "false", "false"]);
    expect(panelVisibility()).toEqual([true, false, false]);
    expect(document.activeElement).toBe(tab(0));
  });

  const root = () => {
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--tabs']");
    if (!element) throw new Error("tabs not found");
    return element;
  };

  // Machine-detectable a11y in the connected (first tab selected) state.
  it("has no machine-detectable a11y violations", async () => {
    await expectNoA11yViolations(root());
  });

  // Speech-order check: roving selection must move with arrow navigation.
  // The whole ordered tablist + active panel announcement is pinned so a lost
  // role, a flipped aria-selected, or a desynced panel surfaces as a diff.
  it("announces selection and roving order before and after arrow navigation", async () => {
    const before = await captureSpeech({ container: root(), steps: 5 });
    expect(before).toEqual([
      "tablist, Example tabs, orientated horizontally",
      "tab, One, selected, 1 control, position 1, set size 3",
      "tab, Two, not selected, 1 control, position 2, set size 3",
      "tab, Three, not selected, 1 control, position 3, set size 3",
      "end of tablist, Example tabs, orientated horizontally",
      "tabpanel, One",
    ]);

    tab(0).focus();
    press(tab(0), "ArrowRight");
    const after = await captureSpeech({ container: root(), steps: 5 });
    expect(after).toEqual([
      "tablist, Example tabs, orientated horizontally",
      "tab, One, not selected, 1 control, position 1, set size 3",
      "tab, Two, selected, 1 control, position 2, set size 3",
      "tab, Three, not selected, 1 control, position 3, set size 3",
      "end of tablist, Example tabs, orientated horizontally",
      "tabpanel, Two",
    ]);
  });

  /** Unloading the identifier removes its action bindings, so the tabs stop responding. */
  it("becomes inert after disconnect (no lingering side effects)", () => {
    application.unload("stimeo--tabs");
    tab(1).click();
    expect(selection()).toEqual(["true", "false", "false"]);
    expect(panelVisibility()).toEqual([true, false, false]);

    tab(0).focus();
    const event = press(tab(0), "ArrowRight");
    expect(event.defaultPrevented).toBe(false);
    expect(selection()).toEqual(["true", "false", "false"]);
    expect(document.activeElement).toBe(tab(0));
  });

  describe("the authored initial selection", () => {
    /** Re-mounts the same three tabs with `selected` carrying `aria-selected="true"`. */
    const remount = async (selected: readonly number[]) => {
      disconnectAndStopApplication(application);
      const buttons = [1, 2, 3]
        .map(
          (n, i) => `
          <button role="tab" id="t${n}" aria-controls="p${n}"
                  ${selected.includes(i) ? 'aria-selected="true"' : ""}
                  data-stimeo--tabs-target="tab"
                  data-action="stimeo--tabs#select keydown->stimeo--tabs#onKeydown">Tab ${n}</button>`,
        )
        .join("");
      document.body.innerHTML = `
        <div data-controller="stimeo--tabs">
          <div role="tablist" aria-label="Example tabs" data-stimeo--tabs-target="list">${buttons}</div>
          <div role="tabpanel" id="p1" aria-labelledby="t1" data-stimeo--tabs-target="panel">One</div>
          <div role="tabpanel" id="p2" aria-labelledby="t2" data-stimeo--tabs-target="panel">Two</div>
          <div role="tabpanel" id="p3" aria-labelledby="t3" data-stimeo--tabs-target="panel">Three</div>
        </div>`;
      application = Application.start();
      application.register("stimeo--tabs", TabsController);
      await tick();
    };
    const states = () => tabs().map((t) => t.getAttribute("aria-selected"));

    it("keeps the first of several pre-selected tabs", async () => {
      // first-wins (`findIndex`): the first in DOM order is the only
      // deterministic reading of "which one did the author mean".
      await remount([1, 2]);

      expect(states()).toEqual(["false", "true", "false"]);
    });

    it("gives every tab an explicit value when none is pre-selected", async () => {
      await remount([]);

      expect(states()).toEqual(["true", "false", "false"]);
    });
  });

  // --- State events ---

  describe("state events", () => {
    let capture: ReturnType<typeof captureStateEvents>;

    beforeEach(() => {
      capture = captureStateEvents("stimeo--tabs", ["change"]);
    });

    afterEach(() => {
      capture.stop();
    });

    it("reports a click with the index that moved, after the attributes", () => {
      const states: string[] = [];
      const root = document.querySelector("[data-controller='stimeo--tabs']") as HTMLElement;
      root.addEventListener("stimeo--tabs:change", () => {
        states.push(`${tabs()[1]?.getAttribute("aria-selected")} ${panels()[1]?.hidden}`);
      });

      tabs()[1]?.click();

      expect(capture.names()).toEqual(["change"]);
      expect(capture.seen[0]?.detail).toEqual({ index: 1, total: 3, previous: 0, reason: "user" });
      expect(states).toEqual(["true false"]);
      expect(capture.seen[0]?.bubbles).toBe(true);
      expect(capture.seen[0]?.cancelable).toBe(false);
    });

    it("reports an arrow-key move", () => {
      press(tabs()[0] as HTMLElement, "ArrowRight");

      expect(capture.seen[0]?.detail).toEqual({ index: 1, total: 3, previous: 0, reason: "user" });
    });

    it("stays silent when the selected tab is reselected", () => {
      tabs()[0]?.click();

      expect(capture.seen).toEqual([]);
    });

    it("stays silent while connect normalizes an unmarked tablist", async () => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = `
        <div data-controller="stimeo--tabs">
          <div role="tablist" aria-label="Example tabs" data-stimeo--tabs-target="list">
            <button role="tab" id="t1" data-stimeo--tabs-target="tab">One</button>
            <button role="tab" id="t2" data-stimeo--tabs-target="tab">Two</button>
          </div>
          <div role="tabpanel" id="p1" data-stimeo--tabs-target="panel">Panel one</div>
          <div role="tabpanel" id="p2" data-stimeo--tabs-target="panel">Panel two</div>
        </div>`;
      const fresh = captureStateEvents("stimeo--tabs", ["change"]);
      application = Application.start();
      application.register("stimeo--tabs", TabsController);
      await tick();

      expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
      expect(fresh.seen).toEqual([]);
      fresh.stop();
    });

    it("stays silent through a disconnect and a Turbo-style reconnect", async () => {
      tabs()[1]?.click();
      capture.clear();

      const element = document.querySelector("[data-controller='stimeo--tabs']") as HTMLElement;
      element.remove();
      await tick();
      document.body.append(element);
      await tick();

      expect(capture.seen).toEqual([]);
    });

    it.each([
      ["a changed preselection", 2],
      ["no preselection", -1],
    ] as const)("stays silent while reconnect normalizes %s", async (_scenario, preselected) => {
      tab(1).click();
      expect(capture.seen[0]?.detail).toEqual({ index: 1, total: 3, previous: 0, reason: "user" });
      capture.clear();

      const element = root();
      const detachedTabs = tabs();
      element.remove();
      await tick();

      detachedTabs.forEach((tab, index) => {
        tab.setAttribute("aria-selected", String(index === preselected));
      });
      document.body.append(element);
      await tick();

      const selected = preselected === -1 ? 0 : preselected;
      expect(selection()).toEqual(tabs().map((_, index) => String(index === selected)));
      expect(tabIndexes()).toEqual(tabs().map((_, index) => (index === selected ? 0 : -1)));
      expect(panelVisibility()).toEqual(panels().map((_, index) => index === selected));
      expect(capture.seen).toEqual([]);

      tab(1).click();
      expect(capture.names()).toEqual(["change"]);
      expect(capture.seen[0]?.detail).toEqual({
        index: 1,
        total: 3,
        previous: selected,
        reason: "user",
      });
    });
  });

  // --- Re-entry from a subscriber ---

  describe("re-entry from a subscriber", () => {
    it("leaves focus on the tab the change handler settled on", () => {
      const host = document.querySelector("[data-controller='stimeo--tabs']") as HTMLElement;
      let redirected = false;
      host.addEventListener("stimeo--tabs:change", () => {
        if (redirected) return;
        redirected = true;
        tabs()[2]?.click();
      });

      press(tabs()[1] as HTMLElement, "ArrowRight");

      expect(tabs()[2]?.getAttribute("aria-selected")).toBe("true");
      expect(document.activeElement).not.toBe(tabs()[1]);
    });
  });
});

/** Explicit target calls share the DOM action while retaining their own provenance. */
describe("TabsController target API", () => {
  let application: Application;
  const element = (id: string): HTMLElement => {
    const found = document.getElementById(id);
    if (!found) throw new Error(`Missing API fixture ${id}`);
    return found;
  };
  const instance = (): TabsController =>
    application.getControllerForElementAndIdentifier(
      element("api-root"),
      "stimeo--tabs",
    ) as TabsController;
  beforeEach(async () => {
    document.body.innerHTML = `<button id="api-outside">Outside</button><div id="api-root" data-controller="stimeo--tabs" ><div role="tablist" data-stimeo--tabs-target="list"><button id="api-a" data-stimeo--tabs-target="tab" role="tab" aria-controls="api-panel-a" data-action="click->stimeo--tabs#select"><span>a</span></button><div id="api-panel-a" role="tabpanel" data-stimeo--tabs-target="panel" hidden>Panel</div><button id="api-b" data-stimeo--tabs-target="tab" role="tab" aria-controls="api-panel-b" data-action="click->stimeo--tabs#select"><span>b</span></button><div id="api-panel-b" role="tabpanel" data-stimeo--tabs-target="panel" hidden>Panel</div></div></div>`;
    application = Application.start();
    application.register("stimeo--tabs", TabsController);
    await tick();
  });
  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("selects through the DOM Event action as a positive control", () => {
    const reports: Array<{ reason?: string }> = [];
    element("api-root").addEventListener("stimeo--tabs:change", (event) => {
      reports.push((event as CustomEvent<{ reason?: string }>).detail);
    });
    element("api-b").click();
    expect(element("api-b").getAttribute("aria-selected")).toBe("true");
    expect(reports).toHaveLength(1);
  });

  it.each([false, true])(
    "accepts an owned target or its descendant (%s) through the element API",
    (descendant) => {
      const reports: Array<{ reason?: string }> = [];
      element("api-root").addEventListener("stimeo--tabs:change", (event) => {
        reports.push((event as CustomEvent<{ reason?: string }>).detail);
      });
      element("api-b").click();
      expect(element("api-b").getAttribute("aria-selected")).toBe("true");
      expect(reports).toHaveLength(1);
      element("api-outside").focus();
      const target = descendant ? element("api-a").querySelector("span") : element("api-a");
      if (!(target instanceof HTMLElement)) throw new Error("Missing API descendant");
      instance().select(target);
      expect(element("api-a").getAttribute("aria-selected")).toBe("true");
      expect(document.activeElement).toBe(element("api-outside"));
      expect(reports.at(-1)?.reason).toBe("api");
      expect(reports[0]?.reason).toBe("user");
    },
  );
  it.each(["foreign", "undeclared", "detached", "nested"])(
    "rejects %s targets through element and Event entry points before accepting an owned target",
    (kind) => {
      const reports: unknown[] = [];
      element("api-root").addEventListener("stimeo--tabs:change", (event) => {
        reports.push((event as CustomEvent<unknown>).detail);
      });
      const invalid = element("api-b").cloneNode(true);
      if (!(invalid instanceof HTMLElement)) throw new Error("Missing cloned target");
      invalid.id = "api-invalid";
      invalid.removeAttribute("data-action");
      if (kind === "foreign") document.body.append(invalid);
      if (kind === "undeclared") {
        invalid.removeAttribute("data-stimeo--tabs-target");
        element("api-root").append(invalid);
      }
      if (kind === "nested") {
        const nested = document.createElement("div");
        nested.setAttribute("data-controller", "stimeo--tabs");
        nested.append(invalid);
        element("api-a").append(nested);
      }
      element("api-outside").focus();
      const before = element("api-root").innerHTML;
      instance().select(invalid);
      invalid.addEventListener("probe", (event) => instance().select(event));
      invalid.dispatchEvent(new Event("probe"));
      expect(element("api-root").innerHTML).toBe(before);
      expect(reports).toEqual([]);
      expect(document.activeElement).toBe(element("api-outside"));
      instance().select(element("api-b"));
      expect(element("api-b").getAttribute("aria-selected")).toBe("true");
      expect(reports).toHaveLength(1);
    },
  );

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
    ["click", "user"],
  ])("retains %s Event provenance for an action bound on a target descendant", (type, reason) => {
    const reports: Array<{ reason: string }> = [];
    element("api-root").addEventListener("stimeo--tabs:change", (event) => {
      reports.push((event as CustomEvent<{ reason: string }>).detail);
    });
    const child = element("api-b").querySelector("span");
    if (!(child instanceof HTMLElement)) throw new Error("Missing action descendant");
    child.addEventListener(type, (event) => instance().select(event));
    child.dispatchEvent(new Event(type));
    expect(element("api-b").getAttribute("aria-selected")).toBe("true");
    expect(reports.map((detail) => detail.reason)).toEqual([reason]);
  });

  it("rejects a nested origin even when the Event handler belongs to an owned outer target", () => {
    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--tabs");
    const child = document.createElement("span");
    child.setAttribute("data-stimeo--tabs-target", "tab");
    nested.append(child);
    element("api-b").append(nested);
    const reports = vi.fn();
    element("api-root").addEventListener("stimeo--tabs:change", reports);
    const before = element("api-root").innerHTML;
    element("api-b").addEventListener("probe", (event) => instance().select(event));
    child.dispatchEvent(new Event("probe", { bubbles: true }));
    expect(element("api-root").innerHTML).toBe(before);
    expect(reports).not.toHaveBeenCalled();
    instance().select(element("api-b"));
    expect(reports).toHaveBeenCalledOnce();
  });
  it("leaves navigation on a non-target action host untouched while owned tabs still navigate", () => {
    const invalid = element("api-outside");
    invalid.addEventListener("keydown", (event) => instance().onKeydown(event));
    const reports = vi.fn();
    element("api-root").addEventListener("stimeo--tabs:change", reports);
    invalid.focus();
    const before = element("api-root").innerHTML;
    const rejected = keyEvent("End");
    press(invalid, rejected);
    expect(rejected.defaultPrevented).toBe(false);
    expect(element("api-root").innerHTML).toBe(before);
    expect(document.activeElement).toBe(invalid);
    expect(reports).not.toHaveBeenCalled();
    const owned = element("api-a");
    owned.addEventListener("keydown", (event) => instance().onKeydown(event));
    owned.focus();
    const accepted = keyEvent("End");
    press(owned, accepted);
    expect(accepted.defaultPrevented).toBe(true);
    expect(element("api-b").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(element("api-b"));
    expect(reports).toHaveBeenCalledOnce();
  });
});

/** What TabsController reads while the token of one of its targets is briefly away. */
describe("TabsController with a target that is briefly not one", () => {
  const tab = (id: string) =>
    `<button id="${id}" type="button" role="tab" data-stimeo--tabs-target="tab"
             data-action="keydown->stimeo--tabs#onKeydown">${id}</button>`;

  gap.describeTargetGap(
    gap.gapCases(
      "tabs",
      TabsController,
      (part) => `
    <div ${part("list")} role="tablist" aria-label="Views" style="direction: rtl">
      ${tab("one")}${tab("two")}${tab("three")}
    </div>`,
      "",
      { list: gap.read(gap.keys("ArrowRight", "one"), gap.keys("ArrowLeft", "three")) },
    ),
  );
});

/** How TabsController tells which panel is a tab's. */
describe("TabsController pairs", () => {
  let application: Application;
  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  /** A tab `<name>` or a panel `p<name>`, with the attributes that name its pair. */
  const tab = (name: string, attributes = "") =>
    `<button ${name ? `id="${name}"` : ""} type="button" role="tab" ${attributes}
             data-stimeo--tabs-target="tab" data-action="stimeo--tabs#select">${name}</button>`;
  const panel = (name: string, attributes = "") =>
    `<div id="${name}" role="tabpanel" ${attributes} data-stimeo--tabs-target="panel"></div>`;
  const controls = (ids: string) => `aria-controls="${ids}"`;
  const labelledby = (ids: string) => `aria-labelledby="${ids}"`;

  const start = async (tabs: string, panels: string) => {
    document.body.innerHTML = `<h2 id="heading">Parts</h2>
      <div id="root" data-controller="stimeo--tabs">
        <div role="tablist" aria-label="Parts" data-stimeo--tabs-target="list">${tabs}</div>
        ${panels}</div>`;
    application = Application.start();
    application.register("stimeo--tabs", TabsController);
    await tick();
  };
  const own = (role: string) =>
    [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].filter(
      (each) => each.closest("[data-controller]")?.id === "root",
    );
  /** The panels in view for each tab, in the order of the tabs. */
  const shownByEach = () =>
    own("tab").map((each) => {
      each.click();
      return own("tabpanel")
        .filter((panel) => !panel.hidden)
        .map((panel) => panel.id)
        .join(" ");
    });

  it.each<[string, string, string, string[]]>([
    [
      "the panel its aria-controls names",
      tab("a", controls("pa")) + tab("b", controls("pb")) + tab("c", controls("pc")),
      panel("pc") + panel("pa") + panel("pb"),
      ["pa", "pb", "pc"],
    ],
    [
      "the panel labelled by it, where it names none",
      tab("a") + tab("b") + tab("c"),
      panel("pc", labelledby("c")) + panel("pa", labelledby("a")) + panel("pb", labelledby("b")),
      ["pa", "pb", "pc"],
    ],
    [
      "the panel it names before the one labelled by it",
      tab("a", controls("pb")) + tab("b", controls("pa")),
      panel("pa", labelledby("a")) + panel("pb", labelledby("b")),
      ["pb", "pa"],
    ],
    [
      "the first panel among the several it names",
      tab("a", controls("heading pc pb")) + tab("b", controls("pa")) + tab("c", controls("pb")),
      panel("pa") + panel("pb") + panel("pc"),
      ["pc", "pa", "pb"],
    ],
    [
      "the panel that several elements label, it being one of them",
      tab("a") + tab("b"),
      panel("pb", labelledby("heading\nb")) + panel("pa", labelledby("a heading")),
      ["pa", "pb"],
    ],
    [
      "the panel it shares with another tab",
      tab("a", controls("pa")) + tab("b", controls("pa")) + tab("c", controls("pc")),
      panel("pa") + panel("pc"),
      ["pa", "pa", "pc"],
    ],
    [
      "the panel in its place, where nothing is named",
      tab("a") + tab("b"),
      panel("pa") + panel("pb"),
      ["pa", "pb"],
    ],
    [
      "the panel in its place, where the names lead nowhere",
      tab("a", controls("p-a")) + tab("b", controls("")),
      panel("pa", labelledby("t-a")) + panel("pb", labelledby("")),
      ["pa", "pb"],
    ],
    [
      "the panel in its place, where the tabs have no id and something else labels the panels",
      tab("") + tab(""),
      panel("pa", labelledby("heading")) + panel("pb", labelledby("heading")),
      ["pa", "pb"],
    ],
    [
      "no panel, where the one in its place is another tab's by its aria-controls",
      tab("a", controls("p-a")) + tab("b", controls("heading pa")),
      panel("pa") + panel("pb"),
      ["", "pa"],
    ],
    [
      "no panel, where the one in its place is labelled by another tab",
      tab("a") + tab("b"),
      panel("pa", labelledby("heading b")) + panel("pb"),
      ["", "pa"],
    ],
  ])("shows for a tab %s", async (_, tabs, panels, expected) => {
    await start(tabs, panels);

    expect(shownByEach()).toEqual(expected);
  });

  it("shows no panel of tabs inside its own", async () => {
    const inside = `<div id="inner" data-controller="stimeo--tabs">
        <div role="tablist" aria-label="Inside" data-stimeo--tabs-target="list">
          ${tab("c", controls("pc"))}${tab("d", controls("pd"))}</div>
        ${panel("pc")}${panel("pd", labelledby("a"))}</div>`;
    await start(
      tab("a", controls("pd")) + tab("b", controls("pb")),
      panel("pa").replace("></div>", `>${inside}</div>`) + panel("pb"),
    );

    expect(shownByEach()).toEqual(["pa", "pb"]);
    expect(["pc", "pd"].map((id) => document.getElementById(id)?.hidden)).toEqual([false, true]);
  });
});
