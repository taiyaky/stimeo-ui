import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataGridController } from "../src/controllers/data_grid_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { byId } from "./helpers/dom";
import { captureFieldCommits } from "./helpers/field_commits";
import { keyEvent, press as pressKey, typeKey } from "./helpers/keyboard";
import { changedAttributes } from "./helpers/mutations";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";

/*
 * Behavioral tests for `DataGridController`: the APG Grid contract —
 * `aria-sort` cycling with the `sort` event, single/multiple row selection with
 * `aria-selected` and `selectionchange`, and roving keyboard cell navigation.
 */

const markup = (selection = "none") => `
  <table data-controller="stimeo--data-grid" role="grid" aria-label="Users"
         data-stimeo--data-grid-selection-value="${selection}">
    <thead>
      <tr role="row">
        <th role="columnheader" aria-sort="none" tabindex="-1"
            data-stimeo--data-grid-target="columnHeader"
            data-action="click->stimeo--data-grid#sort keydown->stimeo--data-grid#onKeydown">Name</th>
        <th role="columnheader" aria-sort="none" tabindex="-1"
            data-stimeo--data-grid-target="columnHeader"
            data-action="click->stimeo--data-grid#sort keydown->stimeo--data-grid#onKeydown">Email</th>
      </tr>
    </thead>
    <tbody>
      <tr role="row" aria-selected="false" data-stimeo--data-grid-target="row">
        <td role="gridcell" tabindex="0" data-stimeo--data-grid-target="cell"
            data-action="keydown->stimeo--data-grid#onKeydown">Jane</td>
        <td role="gridcell" tabindex="-1" data-stimeo--data-grid-target="cell"
            data-action="keydown->stimeo--data-grid#onKeydown">jane@example.com</td>
      </tr>
      <tr role="row" aria-selected="false" data-stimeo--data-grid-target="row">
        <td role="gridcell" tabindex="-1" data-stimeo--data-grid-target="cell"
            data-action="keydown->stimeo--data-grid#onKeydown">John</td>
        <td role="gridcell" tabindex="-1" data-stimeo--data-grid-target="cell"
            data-action="keydown->stimeo--data-grid#onKeydown">john@example.com</td>
      </tr>
    </tbody>
  </table>`;

describe("DataGridController", () => {
  let application: Application;

  const start = async (selection = "none") => {
    document.body.innerHTML = markup(selection);
    application = Application.start();
    application.register("stimeo--data-grid", DataGridController);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--data-grid']") as HTMLElement;
  const headers = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-stimeo--data-grid-target='columnHeader']"),
    );
  const rows = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-stimeo--data-grid-target='row']"));
  const cells = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-stimeo--data-grid-target='cell']"));
  const at = (list: HTMLElement[], index: number): HTMLElement => {
    const el = list[index];
    if (!el) throw new Error(`Element at index ${index} not found`);
    return el;
  };
  const header = (index: number) => at(headers(), index);
  const row = (index: number) => at(rows(), index);
  const cell = (index: number) => at(cells(), index);
  const press = (el: HTMLElement, key: string, init: KeyboardEventInit = {}) =>
    !pressKey(el, key, { bubbles: true, ...init }).defaultPrevented;
  /**
   * Counts, from here on, how often the grid walks its `role="row"` elements. A
   * reconcile pass rebuilds the cell matrix exactly once, and so does a navigation
   * keystroke, so without keystrokes the count is the number of passes.
   */
  const countWalks = () => {
    const spy = vi.spyOn(root(), "querySelectorAll");
    return () => spy.mock.calls.filter(([selector]) => selector === "[role='row']").length;
  };

  /** Both strings come from the grid's localized markup. */
  const labels = () => {
    root().insertAdjacentHTML(
      "afterbegin",
      `<caption>
      <span hidden id="chosen" data-stimeo--data-grid-target="selectedLabel">Row selected</span>
      <span hidden data-stimeo--data-grid-target="deselectedLabel">Row deselected</span>
    </caption>`,
    );
    const notify = vi.fn<(text: string) => void>();
    Object.assign(root(), { ariaNotify: notify });
    return notify;
  };

  /** Provide an unnamed group dedicated to selection of this grid. */
  const grouped = async () => {
    await start("multiple");
    const group = document.createElement("div");
    group.setAttribute("role", "group");
    group.setAttribute("data-stimeo--data-grid-group", "");
    const grid = root();
    grid.before(group);
    group.append(grid);
    const notify = labels();
    await tick();
    cell(0).focus();
    return { group, notify };
  };

  it("names only the selection group while the selected cell keeps focus", async () => {
    const { group, notify } = await grouped();
    cell(0).setAttribute("aria-label", "Author");
    press(cell(0), " ");
    expect(group.getAttribute("aria-label")).toBe("Row selected");
    expect(notify).not.toHaveBeenCalled();
    expect(root().getAttribute("aria-label")).toBe("Users");
    expect(cell(0).getAttribute("aria-label")).toBe("Author");
    press(cell(0), "ArrowRight");
    expect(group.hasAttribute("aria-label")).toBe(false);
    press(cell(1), "ArrowDown");
    press(cell(3), "Enter");
    expect(group.getAttribute("aria-label")).toBe("Row selected");
    press(cell(3), " ");
    expect(group.hasAttribute("aria-label")).toBe(false);
    expect(notify.mock.calls).toEqual([["Row deselected"]]);
    expect(row(0).getAttribute("aria-selected")).toBe("true");
  });

  it("releases the group on a page deselection and when the focused row disappears", async () => {
    const { group } = await grouped();
    press(cell(0), " ");
    expect(group.getAttribute("aria-label")).toBe("Row selected");
    row(0).setAttribute("aria-selected", "false");
    await tick();
    expect(group.hasAttribute("aria-label")).toBe(false);
    press(cell(0), " ");
    expect(group.getAttribute("aria-label")).toBe("Row selected");
    row(0).remove();
    await tick();
    expect(group.hasAttribute("aria-label")).toBe(false);
  });

  it("returns both the original and cached group name without clearing the selected row", async () => {
    const { group } = await grouped();
    press(cell(0), " ");
    expect(group.getAttribute("aria-label")).toBe("Row selected");
    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--data-grid", DataGridController),
    );
    expect(group.hasAttribute("aria-label")).toBe(false);
    expect(root().parentElement?.hasAttribute("aria-label")).toBe(false);
    expect(row(0).getAttribute("aria-selected")).toBe("true");
  });

  it("respects existing names, page rewrites and groups outside the selection contract", async () => {
    const { group } = await grouped();
    press(cell(0), " ");
    group.setAttribute("aria-label", "Written by the page");
    cell(0).blur();
    expect(group.getAttribute("aria-label")).toBe("Written by the page");
    cell(2).focus();
    press(cell(2), " ");
    expect(group.getAttribute("aria-label")).toBe("Written by the page");
    press(cell(2), " ");
    group.removeAttribute("aria-label");
    group.setAttribute("aria-labelledby", "chosen");
    press(cell(2), " ");
    expect(group.hasAttribute("aria-label")).toBe(false);
    press(cell(2), " ");
    group.removeAttribute("aria-labelledby");
    group.removeAttribute("data-stimeo--data-grid-group");
    press(cell(2), " ");
    expect(group.hasAttribute("aria-label")).toBe(false);
  });

  it("reports each committed keyboard toggle once and leaves API and page updates quiet", async () => {
    await start("multiple");
    const notify = labels();
    press(cell(0), " ");
    press(cell(2), "Enter");
    press(cell(2), " ");
    expect(notify.mock.calls).toEqual([["Row selected"], ["Row selected"], ["Row deselected"]]);
    expect(row(0).getAttribute("aria-selected")).toBe("true");
    const grid = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--data-grid",
    ) as DataGridController;
    grid.toggleSelect(row(0));
    row(1).setAttribute("aria-selected", "true");
    await tick();
    expect(notify).toHaveBeenCalledTimes(3);
    root().setAttribute("data-stimeo--data-grid-selection-value", "none");
    await tick();
    press(cell(0), " ");
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it("describes entry into a selected row without replacing names or repeating across it", async () => {
    await start("single");
    const notify = labels();
    const first = cell(0);
    first.setAttribute("aria-label", "Account");
    first.setAttribute("aria-description", "Project roster");
    press(first, " ");
    expect(first.getAttribute("aria-description")).toBe("Project roster");
    press(first, "ArrowDown");
    press(cell(2), "ArrowUp");
    expect(first.getAttribute("aria-description")).toContain("Project roster");
    expect(first.getAttribute("aria-description")).toContain("Row selected");
    expect(first.getAttribute("aria-label")).toBe("Account");
    expect(first.hasAttribute("aria-selected")).toBe(false);
    await expectNoA11yViolations(root());
    press(first, "ArrowRight");
    expect(cell(1).hasAttribute("aria-description")).toBe(false);
    expect(first.getAttribute("aria-description")).toBe("Project roster");
    expect(notify.mock.calls).toEqual([["Row selected"]]);
    press(cell(1), "ArrowDown");
    press(cell(3), "ArrowUp");
    expect(cell(1).getAttribute("aria-description")).toBe("Row selected");
    press(cell(1), " ");
    expect(cell(1).hasAttribute("aria-description")).toBe(false);
    expect(notify.mock.calls).toEqual([["Row selected"], ["Row deselected"]]);
  });

  it("appends the status reference only while the focused cell still owns its row state", async () => {
    await start("multiple");
    labels();
    document.body.insertAdjacentHTML("beforeend", '<p id="help">Project roster</p>');
    const first = cell(0);
    first.setAttribute("aria-describedby", "help");
    row(0).setAttribute("aria-selected", "true");
    await tick();
    first.focus();
    expect(first.getAttribute("aria-describedby")).toBe("help chosen");
    row(0).setAttribute("aria-selected", "false");
    root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    await tick();
    expect(first.getAttribute("aria-describedby")).toBe("help");
    press(first, " ");
    press(first, "ArrowDown");
    press(cell(2), "ArrowUp");
    expect(first.getAttribute("aria-describedby")).toBe("help chosen");
    first.setAttribute("aria-describedby", "new-help");
    first.removeAttribute("data-stimeo--data-grid-target");
    await tick();
    expect(first.getAttribute("aria-describedby")).toBe("new-help");
  });

  it("discards a pending announcement when a synchronous subscriber supersedes the toggle", async () => {
    await start("single");
    const notify = labels();
    const replace = () => {
      root().removeEventListener("stimeo--data-grid:selectionchange", replace);
      press(cell(2), " ");
    };
    root().addEventListener("stimeo--data-grid:selectionchange", replace);
    press(cell(0), " ");
    expect(row(1).getAttribute("aria-selected")).toBe("true");
    expect(notify.mock.calls).toEqual([["Row selected"]]);
  });

  it("stays quiet if a synchronous subscriber moves focus away or disables selection", async () => {
    await start("single");
    const notify = labels();
    const outside = document.body.appendChild(document.createElement("button"));
    const table = root();
    const change = "stimeo--data-grid:selectionchange";
    table.addEventListener(change, () => outside.focus(), { once: true });
    cell(0).focus();
    press(cell(0), " ");
    expect(document.activeElement).toBe(outside);
    expect(notify).not.toHaveBeenCalled();
    table.addEventListener(
      change,
      () => table.setAttribute("data-stimeo--data-grid-selection-value", "none"),
      { once: true },
    );
    cell(2).focus();
    press(cell(2), " ");
    expect(notify).not.toHaveBeenCalled();
  });

  it("leaves the author's description alone when the localized label is blank", async () => {
    await start("single");
    const notify = labels();
    const label = document.getElementById("chosen");
    if (!label) throw new Error("Missing selection label");
    label.textContent = " ";
    cell(0).setAttribute("aria-description", "Account number");
    press(cell(0), " ");
    press(cell(0), "ArrowDown");
    press(cell(2), "ArrowUp");
    expect(cell(0).getAttribute("aria-description")).toBe("Account number");
    expect(notify).not.toHaveBeenCalled();
  });

  it("uses the shared announcer only as a fallback and skips missing labels", async () => {
    await start("single");
    const messages: string[] = [];
    const receive = (event: Event) =>
      messages.push((event as CustomEvent<{ message: string }>).detail.message);
    window.addEventListener("stimeo--announcer:announce", receive);
    try {
      press(cell(0), " ");
      expect(messages).toEqual([]);
      const notify = labels();
      press(cell(0), " ");
      expect(notify.mock.calls).toEqual([["Row deselected"]]);
      Object.assign(root(), { ariaNotify: undefined });
      press(cell(0), " ");
      press(cell(0), "Enter");
      expect(messages).toEqual(["Row selected", "Row deselected"]);
    } finally {
      window.removeEventListener("stimeo--announcer:announce", receive);
    }
  });

  it("removes transient descriptions from a cached copy and releases listeners on disconnect", async () => {
    await start("single");
    labels();
    press(cell(0), " ");
    press(cell(0), "ArrowDown");
    press(cell(2), "ArrowUp");
    const old = cell(0);
    expect(old.getAttribute("aria-description")).toBe("Row selected");
    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--data-grid", DataGridController),
    );
    expect(old.hasAttribute("aria-description")).toBe(false);
    old.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(old.hasAttribute("aria-description")).toBe(false);
    expect(cell(0).hasAttribute("aria-description")).toBe(false);
    cell(0).focus();
    expect(cell(0).getAttribute("aria-description")).toBe("Row selected");
    const retained = cell(0);
    retained.removeAttribute("data-stimeo--data-grid-target");
    await tick();
    expect(retained.hasAttribute("aria-description")).toBe(false);
  });

  it("leaves a removed row and a controller disconnected by a subscriber silent", async () => {
    await start("single");
    const notify = labels();
    root().addEventListener("stimeo--data-grid:selectionchange", () => row(1).remove(), {
      once: true,
    });
    press(cell(2), " ");
    root().addEventListener("stimeo--data-grid:selectionchange", () =>
      application.unload("stimeo--data-grid"),
    );
    press(cell(0), " ");
    expect(notify).not.toHaveBeenCalled();
  });

  it("releases a newly focused cell on unload before its target connection is delivered", async () => {
    await start("single");
    labels();
    press(cell(0), " ");
    press(cell(0), "ArrowDown");
    const extra = cell(0).cloneNode(true) as HTMLElement;
    row(0).append(extra);
    extra.focus();
    expect(extra.getAttribute("aria-description")).toBe("Row selected");
    application.unload("stimeo--data-grid");
    expect(extra.hasAttribute("aria-description")).toBe(false);
  });

  it("returns the entry description as soon as the cell target disconnects", async () => {
    await start("single");
    labels();
    press(cell(0), " ");
    press(cell(0), "ArrowDown");
    press(cell(2), "ArrowUp");
    const first = cell(0);
    expect(first.getAttribute("aria-description")).toBe("Row selected");
    const observed: (string | null)[] = [];
    const watcher = new MutationObserver(() =>
      observed.push(first.getAttribute("aria-description")),
    );
    watcher.observe(first, { attributeFilter: ["data-stimeo--data-grid-target"] });
    first.removeAttribute("data-stimeo--data-grid-target");
    await tick();
    watcher.disconnect();
    expect(observed).toEqual([null]);
  });

  it("uses the authored description once on a focused new copy", async () => {
    await start("multiple");
    labels();
    const first = cell(0);
    first.setAttribute("aria-description", "Author");
    press(first, " ");
    cell(2).focus();
    first.focus();
    expect(first.getAttribute("aria-description")).toBe("Author. Row selected");
    const copy = row(0).cloneNode(true);
    row(0).after(copy);
    const copiedCell = cell(2);
    copiedCell.focus();
    expect(document.activeElement).toBe(copiedCell);
    await tick();
    const actual = copiedCell.getAttribute("aria-description");
    copiedCell.blur();
    expect([actual, copiedCell.getAttribute("aria-description")]).toEqual([
      "Author. Row selected",
      "Author",
    ]);
  });

  it("element API selects an interactive descendant while its event remains claimed", async () => {
    await start("multiple");
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--data-grid",
    ) as DataGridController;
    const link = document.createElement("a");
    link.href = "#example";
    cell(2).append(link);
    const reports: CustomEvent[] = [];
    root().addEventListener("stimeo--data-grid:selectionchange", (event) =>
      reports.push(event as CustomEvent),
    );
    row(1).addEventListener("pointerup", (event) => instance.toggleSelect(event));
    link.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(0);
    instance.toggleSelect(link);
    expect(reports.map(({ detail }) => detail)).toEqual([{ rows: [row(1)], reason: "api" }]);
  });

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
  ])("preserves row action event modality %s", async (type, reason) => {
    await start("multiple");
    const instance = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--data-grid",
    ) as DataGridController;
    const reports: CustomEvent[] = [];
    root().addEventListener("stimeo--data-grid:selectionchange", (event) =>
      reports.push(event as CustomEvent),
    );
    row(1).addEventListener(type, (event) => instance.toggleSelect(event));
    row(1).dispatchEvent(new Event(type));
    expect(reports[0]?.detail.reason).toBe(reason);
  });

  it("rejects nested-origin action events while accepting owned descendants", async () => {
    await start("multiple");
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--data-grid']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--data-grid",
    ) as DataGridController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--data-grid-target='columnHeader']",
    )[1];
    if (!target) throw new Error("Missing target");

    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--data-grid");
    const inner = target.cloneNode(true) as HTMLElement;
    inner.removeAttribute("data-action");
    nested.append(inner);
    target.append(nested);
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--data-grid:sort", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener("pointerup", (event) => instance.sort(event));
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
    "toggles a row through the element API (descendant=%s)",
    async (descendant) => {
      await start("multiple");
      const instance = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--data-grid",
      ) as DataGridController;
      const target = row(1);
      const reports: CustomEvent[] = [];
      root().addEventListener("stimeo--data-grid:selectionchange", (event) =>
        reports.push(event as CustomEvent),
      );
      const foreign = target.cloneNode(true) as HTMLElement;
      instance.toggleSelect(foreign);
      instance.toggleSelect(header(0));
      document.body.append(foreign);
      instance.toggleSelect(foreign);
      const nested = document.createElement("div");
      nested.setAttribute("data-controller", "stimeo--data-grid");
      const inner = document.createElement("span");
      nested.append(inner);
      target.append(nested);
      instance.toggleSelect(inner);
      expect(reports).toHaveLength(0);
      expect(target.getAttribute("aria-selected")).toBe("false");
      instance.toggleSelect(descendant ? cell(2) : target);
      expect(target.getAttribute("aria-selected")).toBe("true");
      expect(reports.map(({ detail }) => detail)).toEqual([{ rows: [target], reason: "api" }]);
    },
  );

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
  ])("preserves action event modality %s", async (type, reason) => {
    await start("multiple");
    const element = document.querySelector<HTMLElement>("[data-controller='stimeo--data-grid']");
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--data-grid",
    ) as DataGridController;
    const target = element.querySelectorAll<HTMLElement>(
      "[data-stimeo--data-grid-target='columnHeader']",
    )[1];
    if (!target) throw new Error("Missing action target");

    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--data-grid:sort", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener(type, (event) => instance.sort(event), { once: true });
    target.dispatchEvent(new Event(type));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail.reason).toBe(reason);
  });

  it.each([false, true])(
    "accepts an owned element API source (descendant=%s) without stealing outside focus",
    async (descendant) => {
      await start("multiple");
      const element = document.querySelector<HTMLElement>("[data-controller='stimeo--data-grid']");
      if (!element) throw new Error("Missing controller root");
      const instance = application.getControllerForElementAndIdentifier(
        element,
        "stimeo--data-grid",
      ) as DataGridController;
      const target = element.querySelectorAll<HTMLElement>(
        "[data-stimeo--data-grid-target='columnHeader']",
      )[1];
      if (!target) throw new Error("Missing action target");
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      const reports: CustomEvent[] = [];
      element.addEventListener("stimeo--data-grid:sort", (event) =>
        reports.push(event as CustomEvent),
      );

      const child = document.createElement("span");
      target.append(child);
      const foreign = target.cloneNode(true) as HTMLElement;
      foreign.removeAttribute("data-action");
      const nested = document.createElement("div");
      nested.setAttribute("data-controller", "stimeo--data-grid");
      const nestedTarget = foreign.cloneNode(true) as HTMLElement;
      nested.append(nestedTarget);
      element.append(nested);
      const before = element.innerHTML;
      instance.sort(foreign);
      document.body.append(foreign);
      instance.sort(foreign);
      instance.sort(nestedTarget);
      expect(element.innerHTML).toBe(before);
      expect(reports).toHaveLength(0);
      instance.sort(descendant ? child : target);
      expect(target.getAttribute("aria-sort")).toBe("ascending");
      expect(reports).toHaveLength(1);
      expect(reports[0]?.detail.reason).toBe("api");
      expect(document.activeElement).toBe(outside);
    },
  );

  it("reverses the horizontal arrows under RTL, leaving row movement alone", async () => {
    // Logical direction. `dir="rtl"` is the authoring contract, but happy-dom
    // does not resolve it into the computed style, so the direction is set
    // inline instead. The two horizontal branches are not mirror images — only
    // the left one clamps at column 0 — so each guard is pinned separately.
    await start();
    root().style.direction = "rtl";
    cell(0).focus();

    press(cell(0), "ArrowLeft"); // "next column" under RTL
    expect(document.activeElement).toBe(cell(1));

    press(cell(1), "ArrowRight"); // "previous column"
    expect(document.activeElement).toBe(cell(0));

    press(cell(0), "ArrowRight"); // clamped at the first column, not wrapped
    expect(document.activeElement).toBe(cell(0));
  });

  it("yields a key a descendant widget already consumed", async () => {
    // A composed widget inside a cell that claims the key must not ALSO move the
    // grid's roving focus — composition depends on this yield.
    await start();
    const first = cell(0);
    first.focus();
    const inner = document.createElement("span");
    inner.tabIndex = -1;
    first.append(inner);
    inner.addEventListener("keydown", (event) => event.preventDefault());

    press(inner, "ArrowRight", { cancelable: true });

    expect(document.activeElement).toBe(inner);
  });

  it("keeps a single tab stop across cells and headers on connect", async () => {
    await start();
    const tabbable = [...headers(), ...cells()].filter((el) => el.tabIndex === 0);
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0]).toBe(cell(0));
  });

  it("cycles aria-sort none → ascending → descending on click and emits sort", async () => {
    await start();
    const detail: Array<{ column: HTMLElement; direction: string }> = [];
    root().addEventListener("stimeo--data-grid:sort", (event) => {
      detail.push((event as CustomEvent<{ column: HTMLElement; direction: string }>).detail);
    });
    const name = header(0);
    name.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(name.getAttribute("aria-sort")).toBe("ascending");
    name.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(name.getAttribute("aria-sort")).toBe("descending");
    name.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(name.getAttribute("aria-sort")).toBe("none");
    expect(detail.map((entry) => entry.direction)).toEqual(["ascending", "descending", "none"]);
    // The consumer resolves which column to sort from this element, so its
    // identity is part of the event contract.
    expect(detail.every((entry) => entry.column === name)).toBe(true);
  });

  it("moves the tab stop to a header sorted by click", async () => {
    await start();
    expect(cell(0).tabIndex).toBe(0);

    header(1).dispatchEvent(new MouseEvent("click", { bubbles: true }));

    const tabbable = [...headers(), ...cells()].filter((el) => el.tabIndex === 0);
    expect(tabbable).toEqual([header(1)]);
  });

  it("advances to ascending from an unexpected aria-sort value", async () => {
    await start();
    // An ARIA-only / unknown value must not stall the cycle on the first sort.
    header(0).setAttribute("aria-sort", "other");
    header(0).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(header(0).getAttribute("aria-sort")).toBe("ascending");
  });

  it("resets other columns to none when a new column is sorted", async () => {
    await start();
    header(0).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    header(1).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(header(0).getAttribute("aria-sort")).toBe("none");
    expect(header(1).getAttribute("aria-sort")).toBe("ascending");
  });

  it("moves the active cell with arrow keys (roving tabindex)", async () => {
    await start();
    press(cell(0), "ArrowRight");
    expect(document.activeElement).toBe(cell(1));
    expect(cell(1).tabIndex).toBe(0);
    expect(cell(0).tabIndex).toBe(-1);

    press(cell(1), "ArrowDown");
    expect(document.activeElement).toBe(cell(3)); // second row, email column
  });

  it("leaves a modified arrow to the browser", async () => {
    // A bare arrow moves the active cell; an Alt-chorded one is the browser's
    // history shortcut and stays with the browser — nothing is preventDefault'd
    // and the roving tab stop does not move.
    await start();
    cell(0).focus();

    const event = keyEvent("ArrowRight", { altKey: true, bubbles: true, cancelable: true });
    pressKey(cell(0), event);

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(cell(0));
    expect(cell(0).tabIndex).toBe(0);
    expect(cell(1).tabIndex).toBe(-1);

    // Shift+arrow is the APG selection-extension binding, which this grid does
    // not implement — so it must not run the plain-arrow branch either.
    const shifted = keyEvent("ArrowRight", { shiftKey: true, bubbles: true, cancelable: true });
    pressKey(cell(0), shifted);
    expect(shifted.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(cell(0));
  });

  it("clamps at the grid edges", async () => {
    await start();
    press(cell(0), "ArrowLeft"); // already first column
    expect(document.activeElement).toBe(cell(0));
    press(cell(0), "ArrowUp"); // header row is above; clamp keeps column
    expect(document.activeElement).toBe(header(0));
  });

  it.each(
    ["Home", "End"].flatMap((key) =>
      (
        [
          { altKey: true },
          { metaKey: true },
          { shiftKey: true },
          { ctrlKey: true, altKey: true },
          { ctrlKey: true, metaKey: true },
          { ctrlKey: true, shiftKey: true },
        ] satisfies KeyboardEventInit[]
      ).map((modifiers) => ({ key, modifiers })),
    ),
  )(
    "yields modified boundary key $key $modifiers without changing grid state",
    async ({ key, modifiers }) => {
      await start("multiple");
      cell(1).focus();
      const before = root().outerHTML;
      const seen: string[] = [];
      for (const name of ["stimeo--data-grid:sort", "stimeo--data-grid:selectionchange"]) {
        root().addEventListener(name, () => seen.push(name));
      }
      const walks = countWalks();
      const event = pressKey(cell(1), key, modifiers);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(cell(1));
      expect(root().outerHTML).toBe(before);
      expect(walks()).toBe(0);
      expect(seen).toEqual([]);
    },
  );

  it.each(["Home", "End"])(
    "keeps exact Control boundary key %s for grid navigation",
    async (key) => {
      await start("multiple");
      const seen: string[] = [];
      root().addEventListener("stimeo--data-grid:selectionchange", () => seen.push("selection"));
      const event = pressKey(cell(1), key, { ctrlKey: true });
      const target = key === "Home" ? header(0) : cell(3);
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(target);
      expect(target.tabIndex).toBe(0);
      expect([...headers(), ...cells()].filter((candidate) => candidate.tabIndex === 0)).toEqual([
        target,
      ]);
      expect(rows().map((candidate) => candidate.getAttribute("aria-selected"))).toEqual([
        "false",
        "false",
      ]);
      expect(seen).toEqual([]);
    },
  );

  it("jumps within a row with Home/End and across the grid with Ctrl+Home/End", async () => {
    await start();
    press(cell(0), "End");
    expect(document.activeElement).toBe(cell(1));
    press(cell(1), "Home");
    expect(document.activeElement).toBe(cell(0));

    press(cell(0), "End", { ctrlKey: true });
    expect(document.activeElement).toBe(cell(3)); // last cell of grid
    press(cell(3), "Home", { ctrlKey: true });
    expect(document.activeElement).toBe(header(0)); // first cell of grid
  });

  it("sorts a header via the keyboard with Enter/Space", async () => {
    await start();
    press(header(0), "Enter");
    expect(header(0).getAttribute("aria-sort")).toBe("ascending");
    press(header(0), " ");
    expect(header(0).getAttribute("aria-sort")).toBe("descending");
  });

  it("does not select rows when selection is none", async () => {
    // With `selection="none"` the rows are not selectable at all, and in ARIA the
    // *absence* of `aria-selected` is what that looks like — a `"false"` would
    // still claim the row can be selected. connect() therefore reclaims the
    // attribute even when the author wrote it: the attribute is shared, the
    // author may render an initial selection, and normalizing it is the
    // controller's half.
    await start("none");
    expect(row(0).hasAttribute("aria-selected")).toBe(false);

    press(cell(0), "Enter");
    expect(row(0).hasAttribute("aria-selected")).toBe(false);
  });

  it("toggles a single selected row and emits selectionchange", async () => {
    await start("single");
    const detail: HTMLElement[][] = [];
    root().addEventListener("stimeo--data-grid:selectionchange", (event) => {
      detail.push((event as CustomEvent<{ rows: HTMLElement[] }>).detail.rows);
    });
    press(cell(0), "Enter"); // selects row 0
    expect(row(0).getAttribute("aria-selected")).toBe("true");

    press(cell(2), "Enter"); // selects row 1, row 0 cleared (single)
    expect(row(0).getAttribute("aria-selected")).toBe("false");
    expect(row(1).getAttribute("aria-selected")).toBe("true");
    // The consumer reads the selection off these elements, so the event carries
    // the rows themselves, not just how many there are.
    expect(detail).toEqual([[row(0)], [row(1)]]);
  });

  it("keeps multiple rows selected in multiple mode", async () => {
    await start("multiple");
    press(cell(0), " ");
    press(cell(2), " ");
    expect(row(0).getAttribute("aria-selected")).toBe("true");
    expect(row(1).getAttribute("aria-selected")).toBe("true");
  });

  it("sets aria-multiselectable only in multiple selection mode", async () => {
    await start("multiple");
    expect(root().getAttribute("aria-multiselectable")).toBe("true");
  });

  it("does not set aria-multiselectable for single or none selection", async () => {
    await start("single");
    expect(root().hasAttribute("aria-multiselectable")).toBe(false);
    disconnectAndStopApplication(application);
    await start("none");
    expect(root().hasAttribute("aria-multiselectable")).toBe(false);
  });

  it("follows a runtime change to the selection value", async () => {
    // The selection logic reads `selectionValue` live, so aria-multiselectable must
    // track Value changes (not only the connect-time value).
    await start("single");
    expect(root().hasAttribute("aria-multiselectable")).toBe(false);
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--data-grid",
    ) as DataGridController;
    // The value-changed callback runs off the attribute mutation, which a MutationObserver
    // delivers asynchronously.
    controller.selectionValue = "multiple";
    await tick();
    expect(root().getAttribute("aria-multiselectable")).toBe("true");
    controller.selectionValue = "none";
    await tick();
    expect(root().hasAttribute("aria-multiselectable")).toBe(false);
  });

  it("removes a stale aria-multiselectable on connect when not multiple", async () => {
    // Authored markup may carry a contradictory attribute (e.g. after a mode
    // change); connect re-syncs it to the actual selection value.
    document.body.innerHTML = markup("single").replace(
      'role="grid"',
      'role="grid" aria-multiselectable="true"',
    );
    application = Application.start();
    application.register("stimeo--data-grid", DataGridController);
    await tick();
    expect(root().hasAttribute("aria-multiselectable")).toBe(false);
  });

  it("has no machine-detectable a11y violations", async () => {
    await start();
    await expectNoA11yViolations(root());
  });

  // Speech-order check over the grid: roles, sort state, and cell names are
  // announced in a stable order so a lost role/state shows up as a diff.
  it("announces the grid roles and the sortable header state", async () => {
    await start();
    const phrases = await captureSpeech({ container: root(), steps: 4 });
    // Freeze the whole ordered array (not a name-only `toContain`) so a lost role,
    // dropped sort state, or reordering surfaces as a diff.
    expect(phrases).toEqual([
      "grid, Users",
      "rowgroup",
      "row, Name Email",
      "columnheader, Name, no defined sort order",
      "columnheader, Email, no defined sort order",
    ]);
  });

  describe("row selection invariants", () => {
    /** Mounts a grid whose two body rows carry `attrs[i]` on the `<tr>`. */
    const startWith = async (selection: string, attrs: readonly string[]) => {
      disconnectAndStopApplication(application);
      const bodyRows = ["Jane", "John"]
        .map(
          (name, i) => `
          <tr role="row" ${attrs[i] ?? ""} data-stimeo--data-grid-target="row">
            <td role="gridcell" tabindex="${i === 0 ? 0 : -1}" data-stimeo--data-grid-target="cell"
                data-action="keydown->stimeo--data-grid#onKeydown
                             click->stimeo--data-grid#toggleSelect">${name}</td>
          </tr>`,
        )
        .join("");
      document.body.innerHTML = `
        <table data-controller="stimeo--data-grid" role="grid" aria-label="Users"
               data-stimeo--data-grid-selection-value="${selection}">
          <tbody>${bodyRows}</tbody>
        </table>`;
      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();
    };
    const selectedStates = () => rows().map((r) => r.getAttribute("aria-selected"));

    it("gives every selectable row an explicit value", async () => {
      await startWith("single", ["", ""]);
      expect(selectedStates()).toEqual(["false", "false"]);
    });

    it("keeps only the first of several selected rows in single mode", async () => {
      await startWith("single", ['aria-selected="true"', 'aria-selected="true"']);
      expect(selectedStates()).toEqual(["true", "false"]);
    });

    it("keeps single-ness when a row is switched off", async () => {
      // Turning a row *off* runs the exclusivity pass too, so an out-of-band
      // second `true` is cleared rather than left standing.
      await startWith("single", ['aria-selected="true"', ""]);
      rows()[1]?.setAttribute("aria-selected", "true"); // out-of-band drift
      cells()[0]?.click(); // toggle the first row OFF

      expect(selectedStates()).toEqual(["false", "false"]);
    });

    it("writes nothing when the grid declares selection=none", async () => {
      // Rows that cannot be selected must carry neither attribute: in ARIA an
      // absent `aria-selected` is what "not selectable" looks like.
      await startWith("none", ["", ""]);
      expect(rows().every((r) => !r.hasAttribute("aria-selected"))).toBe(true);
    });

    it("refuses a pointer toggle when the grid declares selection=none", async () => {
      // The click action needs the same `none` guard as the keyboard path.
      await startWith("none", ["", ""]);
      cells()[0]?.click();

      expect(rows().every((r) => !r.hasAttribute("aria-selected"))).toBe(true);
    });

    it("reclaims aria-selected when the grid becomes unselectable at runtime", async () => {
      // Skipping `none` is not enough: a grid that *becomes* unselectable would
      // keep announcing rows as selected while the logic refuses to change them,
      // so the switch has to strip the attribute.
      await startWith("multiple", ['aria-selected="true"', 'aria-selected="true"']);
      expect(selectedStates()).toEqual(["true", "true"]);

      root().setAttribute("data-stimeo--data-grid-selection-value", "none");
      await tick();

      expect(rows().every((r) => !r.hasAttribute("aria-selected"))).toBe(true);
    });

    it("re-applies single-ness when the selection Value changes at runtime", async () => {
      // Going multiple -> single with two rows already selected has to resolve to
      // one; the Value change is the only moment that can notice.
      await startWith("multiple", ['aria-selected="true"', 'aria-selected="true"']);
      expect(selectedStates()).toEqual(["true", "true"]);

      root().setAttribute("data-stimeo--data-grid-selection-value", "single");
      await tick();

      expect(selectedStates()).toEqual(["true", "false"]);
      expect(root().hasAttribute("aria-multiselectable")).toBe(false);
    });

    it("re-establishes the baseline for a row added after connect", async () => {
      await startWith("single", ['aria-selected="true"', ""]);
      const late = document.createElement("tr");
      late.setAttribute("role", "row");
      late.setAttribute("data-stimeo--data-grid-target", "row");
      late.innerHTML =
        '<td role="gridcell" tabindex="-1" data-stimeo--data-grid-target="cell">Late</td>';
      (document.querySelector("tbody") as HTMLElement).appendChild(late);
      await tick();

      expect(selectedStates()).toEqual(["true", "false", "false"]);
    });

    it("gives a row added without cell targets an explicit value", async () => {
      await startWith("multiple", ["", ""]);
      const late = document.createElement("tr");
      late.setAttribute("role", "row");
      late.setAttribute("data-stimeo--data-grid-target", "row");
      late.innerHTML = '<td role="gridcell">Loading</td>';
      (document.querySelector("tbody") as HTMLElement).appendChild(late);
      await tick();

      expect(selectedStates()).toEqual(["false", "false", "false"]);
    });

    it("normalizes the rows a fixed number of times per mount, not once per row", async () => {
      // Every baseline pass walks the whole row list, and Stimulus reports the
      // authored rows one at a time, so an ungated row callback turns the mount
      // into row-count-squared attribute writes.
      const rows = 6;
      document.body.innerHTML = `
        <table data-controller="stimeo--data-grid" role="grid" aria-label="Users"
               data-stimeo--data-grid-selection-value="multiple">
          <tbody>
            ${Array.from(
              { length: rows },
              (_, index) => `
              <tr role="row" data-stimeo--data-grid-target="row">
                <td role="gridcell" tabindex="${index === 0 ? 0 : -1}"
                    data-stimeo--data-grid-target="cell">Row ${index}</td>
              </tr>`,
            ).join("")}
          </tbody>
        </table>`;
      const writes: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.attributeName) writes.push(record.attributeName);
        }
      });
      observer.observe(root(), {
        attributes: true,
        subtree: true,
        attributeFilter: ["aria-selected"],
      });

      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();
      observer.disconnect();

      // One pass, from connect: the selection Value callback only schedules a
      // pass, and none is taken before connect.
      expect(writes).toHaveLength(rows);
      expect(writes.length).toBeLessThan(rows * rows);
      expect(selectedStates()).toEqual(Array(rows).fill("false"));
    });
  });

  describe("roving tab stop lifecycle", () => {
    const navigable = () => [...headers(), ...cells()];
    const tabbable = () => navigable().filter((el) => el.tabIndex === 0);

    it("re-establishes the single tab stop when the active row is removed", async () => {
      await start();
      press(cell(0), "ArrowDown"); // carry the tab stop into the second body row
      const active = cell(2);
      expect(active.tabIndex).toBe(0);

      (active.closest("tr") as HTMLElement).remove();
      await tick();

      // Losing the only tabbable cell drops the whole grid out of the Tab
      // sequence, so the baseline is rebuilt from whatever survived.
      expect(tabbable()).toHaveLength(1);
    });

    it("re-establishes the single tab stop when the active header is removed", async () => {
      await start();
      press(cell(0), "ArrowUp"); // the header row sits above the first body row
      expect(header(0).tabIndex).toBe(0);

      header(0).remove();
      await tick();

      expect(tabbable()).toHaveLength(1);
    });

    it("keeps one tab stop when a row arrives carrying its own tabindex", async () => {
      await start();
      const late = document.createElement("tr");
      late.setAttribute("role", "row");
      late.setAttribute("data-stimeo--data-grid-target", "row");
      // A row streamed from the same template as the authored ones repeats that
      // template's `tabindex="0"` on its first cell.
      late.innerHTML =
        '<td role="gridcell" tabindex="0" data-stimeo--data-grid-target="cell"' +
        ' data-action="keydown->stimeo--data-grid#onKeydown">Late</td>';
      (document.querySelector("tbody") as HTMLElement).append(late);
      await tick();

      expect(tabbable()).toHaveLength(1);
      expect(tabbable()[0]).toBe(cell(0)); // the established position wins
    });

    it("keeps the tab stop where it was when a row carrying its own tabindex arrives ahead of it", async () => {
      await start();
      const held = cell(0);
      const late = document.createElement("tr");
      late.setAttribute("role", "row");
      late.setAttribute("data-stimeo--data-grid-target", "row");
      late.innerHTML =
        '<td role="gridcell" tabindex="0" data-stimeo--data-grid-target="cell"' +
        ' data-action="keydown->stimeo--data-grid#onKeydown">Late</td>';
      (document.querySelector("tbody") as HTMLElement).prepend(late);
      await tick();

      expect(tabbable()).toEqual([held]);
    });

    it("re-establishes the single tab stop when the active cell alone is removed", async () => {
      await start();
      press(cell(0), "ArrowRight");
      const active = cell(1);
      expect(active.tabIndex).toBe(0);

      active.remove();
      await tick();

      expect(tabbable()).toHaveLength(1);
    });

    it("keeps one tab stop when a cell arrives in an existing row carrying its own tabindex", async () => {
      await start();
      const late = document.createElement("td");
      late.setAttribute("role", "gridcell");
      late.setAttribute("tabindex", "0");
      late.setAttribute("data-stimeo--data-grid-target", "cell");
      (cell(1).closest("tr") as HTMLElement).append(late);
      await tick();

      expect(tabbable()).toEqual([cell(0)]);
    });

    it("takes a header added after connect into the roving set", async () => {
      await start();
      const late = document.createElement("th");
      late.setAttribute("role", "columnheader");
      late.setAttribute("aria-sort", "none");
      late.setAttribute("data-stimeo--data-grid-target", "columnHeader");
      (header(1).closest("tr") as HTMLElement).append(late);
      await tick();

      expect(late.getAttribute("tabindex")).toBe("-1");
      expect(tabbable()).toEqual([cell(0)]);
    });
  });
  describe("controls nested inside a cell", () => {
    /** Appends `tag` to the first body cell and returns it. */
    const nest = <K extends keyof HTMLElementTagNameMap>(tag: K) => {
      const control = document.createElement(tag);
      cell(0).append(control);
      return control;
    };
    const fire = (el: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
      const event = keyEvent(key, { bubbles: true, cancelable: true, ...init });
      pressKey(el, event);
      return event;
    };

    it("leaves Enter to a native control inside a cell", async () => {
      // A native control never calls preventDefault — its activation IS the
      // default action — so the grid cannot rely on the defaultPrevented yield
      // to recognise that the key was not addressed to it.
      await start("single");
      const button = nest("button");

      const event = fire(button, "Enter");

      expect(event.defaultPrevented).toBe(false);
      expect(row(0).getAttribute("aria-selected")).toBe("false");
    });

    it("leaves a key pressed on markup inside a native control alone", async () => {
      // The source can be a label or an icon nested in the control, which is not
      // itself a control — recognising the key by the source alone would miss it.
      await start("single");
      const button = nest("button");
      const label = document.createElement("span");
      label.tabIndex = -1;
      button.append(label);

      const event = fire(label, "Enter");

      expect(event.defaultPrevented).toBe(false);
      expect(row(0).getAttribute("aria-selected")).toBe("false");
    });

    it("leaves Space to a native control inside a cell", async () => {
      await start("single");
      const button = nest("button");

      const event = fire(button, " ");

      expect(event.defaultPrevented).toBe(false);
      expect(row(0).getAttribute("aria-selected")).toBe("false");
    });

    it("leaves an arrow key to a text field inside a cell", async () => {
      await start();
      const field = nest("input");
      field.focus();

      const event = fire(field, "ArrowRight");

      // The caret belongs to the field; the roving position must not move.
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(field);
      expect(cell(0).tabIndex).toBe(0);
    });

    it("leaves the keys of an editable cell alone", async () => {
      await start("single");
      cell(0).setAttribute("contenteditable", "true");

      const event = fire(cell(0), "Enter");

      expect(event.defaultPrevented).toBe(false);
      expect(row(0).getAttribute("aria-selected")).toBe("false");
    });

    it("ignores a keystroke that is confirming an IME composition", async () => {
      await start("single");

      const event = fire(cell(0), "Enter", { isComposing: true });

      expect(event.isComposing).toBe(true); // guards against a dropped init
      expect(event.defaultPrevented).toBe(false);
      expect(row(0).getAttribute("aria-selected")).toBe("false");
    });

    it("sorts on a header button's own click", async () => {
      // A sortable header hosts its own `<button>`, and that button's activation
      // is exactly what this click carries, so the grid acts on it.
      await start();
      const button = document.createElement("button");
      button.type = "button";
      button.tabIndex = -1;
      header(0).append(button);

      button.click();

      expect(header(0).getAttribute("aria-sort")).toBe("ascending");
    });

    it("leaves a click on a non-button control inside a header alone", async () => {
      // A field or a link in the header is its own destination; sorting on its
      // click would act in parallel with whatever the control does.
      await start();
      const field = document.createElement("input");
      field.type = "text";
      field.tabIndex = -1;
      header(0).append(field);

      field.click();

      expect(header(0).getAttribute("aria-sort")).toBe("none");
    });

    it("leaves a header click a widget already handled alone", async () => {
      await start();
      const widget = document.createElement("span");
      widget.addEventListener("click", (event) => event.preventDefault());
      header(0).append(widget);

      widget.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(header(0).getAttribute("aria-sort")).toBe("none");
    });

    it("leaves a cell click a widget already handled alone", async () => {
      // The keyboard path yields on a consumed keystroke; the pointer path owes
      // the same to a widget that called preventDefault on its click.
      await start("single");
      const widget = document.createElement("span");
      widget.addEventListener("click", (event) => event.preventDefault());
      cell(0).setAttribute("data-action", "click->stimeo--data-grid#toggleSelect");
      cell(0).append(widget);
      await tick();

      widget.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(row(0).getAttribute("aria-selected")).toBe("false");
    });

    it("leaves a pointer activation to a native control inside a cell", async () => {
      document.body.innerHTML = `
        <table data-controller="stimeo--data-grid" role="grid" aria-label="Users"
               data-stimeo--data-grid-selection-value="single">
          <tbody>
            <tr role="row" data-stimeo--data-grid-target="row">
              <td role="gridcell" tabindex="0" data-stimeo--data-grid-target="cell"
                  data-action="click->stimeo--data-grid#toggleSelect">
                Jane <button type="button">Remove</button>
              </td>
            </tr>
          </tbody>
        </table>`;
      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();

      (document.querySelector("button") as HTMLElement).click();

      expect(row(0).getAttribute("aria-selected")).toBe("false");
    });
  });
  describe("hot-path recomputation", () => {
    /** Records the attribute mutations of `name` inside the grid while `act` runs. */
    const countWrites = async (name: string, act: () => void) => {
      const writes: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) if (record.attributeName) writes.push(record.attributeName);
      });
      observer.observe(root(), { attributes: true, subtree: true, attributeFilter: [name] });
      act();
      await tick();
      observer.disconnect();
      return writes;
    };

    it("moves the tab stop with two attribute writes per keystroke", async () => {
      await start();

      const writes = await countWrites("tabindex", () => {
        press(cell(0), "ArrowRight");
      });

      // Only the cell that gives the tab stop up and the one that takes it over
      // change; a held-down arrow repeats this, so it must not scale with the
      // grid.
      expect(writes).toHaveLength(2);
    });

    it("walks the rows once for a batch of reordered rows, rewriting none", async () => {
      // A consumer that sorts by re-appending rows detaches and re-attaches every
      // one of them, so a rebuild per callback would walk the whole grid once per
      // row — quadratic in the row count on every sort. The order moves no row's
      // state, so nothing is written either.
      const size = 6;
      document.body.innerHTML = `
        <table data-controller="stimeo--data-grid" role="grid" aria-label="Users"
               data-stimeo--data-grid-selection-value="multiple">
          <tbody>
            ${Array.from(
              { length: size },
              (_, index) => `
              <tr role="row" data-stimeo--data-grid-target="row">
                <td role="gridcell" tabindex="${index === 0 ? 0 : -1}"
                    data-stimeo--data-grid-target="cell">Row ${index}</td>
              </tr>`,
            ).join("")}
          </tbody>
        </table>`;
      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();

      const body = document.querySelector("tbody") as HTMLElement;
      const walks = countWalks();
      const writes = await countWrites("aria-selected", () => {
        const ordered = Array.from(body.querySelectorAll<HTMLElement>("tr")).reverse();
        for (const tr of ordered) body.append(tr);
      });

      expect(writes).toEqual([]);
      expect(walks()).toBe(1);
    });
  });
  describe("contract coverage", () => {
    it("resets other columns to none when a header is sorted from the keyboard", async () => {
      // Both activation paths cycle the same state, so both owe the same reset.
      await start();
      press(header(0), "Enter");
      press(header(1), "Enter");

      expect(header(0).getAttribute("aria-sort")).toBe("none");
      expect(header(1).getAttribute("aria-sort")).toBe("ascending");
    });

    it("emits sort with the activated column from the keyboard too", async () => {
      await start();
      const detail: Array<{ column: HTMLElement; direction: string }> = [];
      root().addEventListener("stimeo--data-grid:sort", (event) => {
        detail.push((event as CustomEvent<{ column: HTMLElement; direction: string }>).detail);
      });

      press(header(1), "Enter");

      expect(detail).toHaveLength(1);
      expect(detail[0]?.column).toBe(header(1));
      expect(detail[0]?.direction).toBe("ascending");
    });

    it("ignores a sort activation from an element that is not a column header", async () => {
      // The action is authored markup and can land anywhere; only the declared
      // headers own a sort.
      document.body.innerHTML = markup().replace(
        'data-action="keydown->stimeo--data-grid#onKeydown">Jane',
        'data-action="click->stimeo--data-grid#sort keydown->stimeo--data-grid#onKeydown">Jane',
      );
      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();
      let fired = 0;
      root().addEventListener("stimeo--data-grid:sort", () => {
        fired += 1;
      });

      cell(0).dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(headers().map((el) => el.getAttribute("aria-sort"))).toEqual(["none", "none"]);
      expect(fired).toBe(0);
    });

    it("ignores a keystroke from an element outside the cell matrix", async () => {
      // A caption or a toolbar inside the grid may carry the action; neither
      // takes part in the navigation.
      document.body.innerHTML = markup().replace(
        "<thead>",
        '<caption data-action="keydown->stimeo--data-grid#onKeydown">Users</caption><thead>',
      );
      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();
      const caption = document.querySelector("caption") as HTMLElement;

      const event = keyEvent("ArrowRight", { bubbles: true, cancelable: true });
      // The nonfocusable caption probes the matrix guard without gaining focus.
      typeKey(caption, event);

      expect(event.defaultPrevented).toBe(false);
      expect(cell(0).tabIndex).toBe(0);
    });

    it("defaults the selection mode to none when the attribute is absent", async () => {
      document.body.innerHTML = markup().replace(
        'data-stimeo--data-grid-selection-value="none"',
        "",
      );
      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();

      expect(rows().every((el) => !el.hasAttribute("aria-selected"))).toBe(true);
      expect(root().hasAttribute("aria-multiselectable")).toBe(false);

      press(cell(0), "Enter");

      expect(rows().every((el) => !el.hasAttribute("aria-selected"))).toBe(true);
    });

    it("consumes the keys it acts on", async () => {
      // Nesting rests on this: an outer widget yields to a key its child claimed,
      // so a move that leaves the event uncancelled makes both widgets act.
      await start();

      const moved = keyEvent("ArrowRight", { bubbles: true, cancelable: true });
      expect(!pressKey(cell(0), moved).defaultPrevented).toBe(false);

      const jumped = keyEvent("Home", { bubbles: true, cancelable: true });
      expect(!pressKey(cell(1), jumped).defaultPrevented).toBe(false);

      const sorted = keyEvent("Enter", { bubbles: true, cancelable: true });
      expect(!pressKey(header(0), sorted).defaultPrevented).toBe(false);
    });

    it("reads the writing direction from the grid, not from the focused cell", async () => {
      // `direction` is inherited, so setting it on the container alone cannot
      // tell an implementation that reads the cell apart from one that reads the
      // grid. The cell is given the opposite direction to separate them.
      await start();
      root().style.direction = "rtl";
      for (const el of cells()) el.style.direction = "ltr";
      cell(0).focus();

      press(cell(0), "ArrowLeft"); // "next column" under the grid's direction

      expect(document.activeElement).toBe(cell(1));
    });
  });

  // --- Hidden form fields ---

  describe("hidden form fields", () => {
    let commits: ReturnType<typeof captureFieldCommits>;

    const withFields = async (selection = "multiple", extra = "") => {
      document.body.innerHTML = markup(selection)
        .replace(
          `data-stimeo--data-grid-selection-value="${selection}">`,
          `data-stimeo--data-grid-selection-value="${selection}" ${extra}>
           <caption><div data-stimeo--data-grid-target="fields"></div></caption>`,
        )
        .replace(
          '<tr role="row" aria-selected="false" data-stimeo--data-grid-target="row">',
          '<tr role="row" aria-selected="false" data-value="1" data-stimeo--data-grid-target="row">',
        );
      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();
    };

    const fields = () =>
      document.querySelector<HTMLElement>(
        "[data-stimeo--data-grid-target='fields']",
      ) as HTMLElement;
    const submitted = () =>
      [...fields().querySelectorAll("input")].map((input) => `${input.name}=${input.value}`);

    beforeEach(() => {
      commits = captureFieldCommits();
    });

    afterEach(() => {
      commits.stop();
    });

    it("starts empty without reporting a commit", async () => {
      await withFields();

      expect(submitted()).toEqual([]);
      expect(commits.seen).toEqual([]);
    });

    it("writes and reports once per selection the user made", async () => {
      await withFields();
      commits.clear();

      press(cell(0), " ");

      expect(row(0).getAttribute("aria-selected")).toBe("true");
      expect(submitted()).toEqual(["rows[]=1"]);
      expect(commits.seen).toEqual([fields()]);
    });

    it("skips a selected row that carries no value", async () => {
      await withFields();
      commits.clear();

      press(cell(2), " ");

      expect(row(1).getAttribute("aria-selected")).toBe("true");
      expect(submitted()).toEqual([]);
      expect(commits.seen).toEqual([]);
    });

    it("honors the name and form Values", async () => {
      await withFields(
        "multiple",
        'data-stimeo--data-grid-name-value="user_ids[]" data-stimeo--data-grid-form-value="f"',
      );
      commits.clear();

      press(cell(0), " ");

      expect(submitted()).toEqual(["user_ids[]=1"]);
      expect(fields().querySelector("input")?.getAttribute("form")).toBe("f");
    });

    it("rebuilds the fields when the name or the form changes at runtime", async () => {
      await withFields();
      press(cell(0), " ");
      commits.clear();

      root().setAttribute("data-stimeo--data-grid-name-value", "user_ids[]");
      await tick();
      expect(submitted()).toEqual(["user_ids[]=1"]);

      root().setAttribute("data-stimeo--data-grid-form-value", "f");
      await tick();
      expect(fields().querySelector("input")?.getAttribute("form")).toBe("f");

      // A declaration is not an edit, so neither change reports one.
      expect(commits.seen).toEqual([]);
    });
  });

  // --- A selection the page moves ---

  describe("a selection the page moves", () => {
    /** One body row numbered `n`, with `aria-selected` set from `selected`. */
    const bodyRow = (n: number, selected: boolean) => `
      <tr id="r${n}" role="row" aria-selected="${selected}" data-value="${n}"
          data-stimeo--data-grid-target="row">
        <td role="gridcell" tabindex="${n === 1 ? 0 : -1}" data-stimeo--data-grid-target="cell"
            data-action="keydown->stimeo--data-grid#onKeydown">Row ${n}</td>
      </tr>`;

    /** The grid markup; `after` is appended to the body rows. */
    const grid = (selection: string, selected: readonly boolean[], after = "") => `
      <table data-controller="stimeo--data-grid" role="grid" aria-label="Users"
             data-stimeo--data-grid-selection-value="${selection}">
        <caption><div data-stimeo--data-grid-target="fields"></div></caption>
        <tbody>${selected.map((on, index) => bodyRow(index + 1, on)).join("")}${after}</tbody>
      </table>`;

    const mount = async (selection: string, selected: readonly boolean[], after = "") => {
      document.body.innerHTML = grid(selection, selected, after);
      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();
    };

    /**
     * A row whose cell holds a listbox: its options `n1` and `n2` carry the
     * attributes the grid watches, but they are not the grid's rows.
     */
    const NESTED_WIDGET_ROW = `
      <tr id="host" role="row" aria-selected="false" data-value="host"
          data-stimeo--data-grid-target="row">
        <td role="gridcell" tabindex="-1" data-stimeo--data-grid-target="cell">
          <ul role="listbox" aria-label="Nested">
            <li id="n1" role="option" aria-selected="true">One</li>
            <li id="n2" role="option" aria-selected="false">Two</li>
          </ul>
        </td>
      </tr>`;

    const byId = (id: string) => document.getElementById(id) as HTMLElement;
    const body = () => document.querySelector("tbody") as HTMLElement;
    const submitted = () =>
      [...document.querySelectorAll<HTMLInputElement>("caption input")].map((input) => input.value);
    const states = () => rows().map((element) => element.getAttribute("aria-selected"));

    /**
     * Records what the grid reports, in order: `selectionchange:<values>`,
     * `reconcile:<values>` (the rows' `data-value`s) and `native` for the
     * bubbling `change` of the fields container.
     */
    const record = (target: HTMLElement = root()) => {
      const seen: string[] = [];
      const values = (event: Event) =>
        ((event as CustomEvent<{ rows: HTMLElement[] }>).detail.rows ?? [])
          .map((element) => element.dataset.value)
          .join(",");
      target.addEventListener("stimeo--data-grid:selectionchange", (event) => {
        seen.push(`selectionchange:${values(event)}`);
      });
      target.addEventListener("stimeo--data-grid:reconcile", (event) => {
        seen.push(`reconcile:${values(event)}`);
      });
      target.addEventListener("change", () => seen.push("native"));
      return seen;
    };

    it("reports a selected row the page removes as reconcile and empties its field", async () => {
      await mount("single", [true, false]);
      const seen = record();

      byId("r1").remove();
      await tick();

      expect(submitted()).toEqual([]);
      expect(seen).toEqual(["reconcile:"]);
    });

    it("reports a selected row that loses its target token as reconcile", async () => {
      // A morph can drop only the target token and keep the row; the row then
      // stops counting, and so does its selection.
      await mount("single", [true, false]);
      const seen = record();

      byId("r1").removeAttribute("data-stimeo--data-grid-target");
      await tick();

      expect(submitted()).toEqual([]);
      expect(seen).toEqual(["reconcile:"]);
    });

    it("keeps one selected row after an in-place morph adds a second", async () => {
      await mount("single", [true, false]);
      const seen = record();

      byId("r2").setAttribute("aria-selected", "true");
      await tick();

      // The first selected row in DOM order stays selected, so nothing moved.
      expect(states()).toEqual(["true", "false"]);
      expect(submitted()).toEqual(["1"]);
      expect(seen).toEqual([]);
    });

    it("lists the rows of a reconcile in DOM order", async () => {
      await mount("multiple", [false, false, true]);
      const seen = record();

      byId("r1").setAttribute("aria-selected", "true");
      await tick();

      expect(seen).toEqual(["reconcile:1,3"]);
    });

    /** Collects, from here on, the ids of the rows whose `aria-selected` is written. */
    const rowWrites = () => {
      const writes: string[] = [];
      const probe = new MutationObserver((records) => {
        for (const entry of records) {
          const element = entry.target as HTMLElement;
          if (element.getAttribute("role") === "row") writes.push(element.id);
        }
      });
      probe.observe(body(), {
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-selected"],
      });
      return writes;
    };

    it("writes only the rows whose state a pass changes", async () => {
      await mount("single", [true, false, false, false, false, false]);
      const writes = rowWrites();

      byId("r1").setAttribute("aria-selected", "false");
      byId("r2").setAttribute("aria-selected", "true");
      await tick();

      // The two writes are the page's own; the pass settles on row 2 without
      // rewriting the rows it leaves as they are.
      expect(submitted()).toEqual(["2"]);
      expect(writes).toEqual(["r1", "r2"]);
    });

    it("writes only the rows a user toggle changes", async () => {
      await mount("single", [true, false, false, false, false, false]);
      const writes = rowWrites();

      press(byId("r4").querySelector("td") as HTMLElement, " ");
      await tick();

      // The selection moves from row 1 to row 4, and only those two rows are
      // written; the rows that stay unselected are not.
      expect(submitted()).toEqual(["4"]);
      expect(writes).toEqual(["r1", "r4"]);
    });

    it("writes aria-multiselectable only when its value changes", async () => {
      await mount("multiple", [true, false, false]);
      const seen = record();
      const writes: string[] = [];
      const probe = new MutationObserver((records) => {
        for (const entry of records) writes.push(entry.attributeName ?? "");
      });
      probe.observe(root(), { attributes: true, attributeFilter: ["aria-multiselectable"] });

      for (let turn = 0; turn < 3; turn += 1) {
        byId("r2").setAttribute("aria-selected", turn % 2 ? "false" : "true");
        await tick();
      }

      // Three passes ran, and each found the attribute already `true`.
      expect(seen).toEqual(["reconcile:1,2", "reconcile:1", "reconcile:1,2"]);
      expect(writes).toEqual([]);

      root().setAttribute("data-stimeo--data-grid-selection-value", "single");
      await tick();
      probe.disconnect();

      // Leaving `multiple` removes it: one record.
      expect(writes).toEqual(["aria-multiselectable"]);
    });

    it("runs one pass for a page change, not another for its own writes", async () => {
      await mount("single", [true, false]);
      const walks = countWalks();

      byId("r2").setAttribute("aria-selected", "true"); // the pass writes it back
      await tick();

      expect(states()).toEqual(["true", "false"]);
      expect(walks()).toBe(1);
    });

    it("leaves a widget nested in a row to itself", async () => {
      await mount("single", [true, false], NESTED_WIDGET_ROW);
      const seen = record();
      const walks = countWalks();
      const writes = rowWrites();

      for (let turn = 0; turn < 10; turn += 1) {
        byId("n1").setAttribute("aria-selected", turn % 2 ? "true" : "false");
        byId("n2").setAttribute("aria-selected", turn % 2 ? "false" : "true");
        await tick();
      }

      // The nested options are not the grid's rows: no pass runs, and no row is written.
      expect(walks()).toBe(0);
      expect(writes).toEqual([]);

      // A move on one of the grid's own rows is still reconciled.
      byId("r1").setAttribute("aria-selected", "false");
      byId("r2").setAttribute("aria-selected", "true");
      await tick();
      expect(seen).toEqual(["reconcile:2"]);
      expect(submitted()).toEqual(["2"]);
    });

    it("reconciles a row move that shares a batch with a nested widget's write", async () => {
      await mount("single", [true, false], NESTED_WIDGET_ROW);
      const seen = record();

      byId("n1").setAttribute("aria-selected", "false");
      move(1, 2);
      byId("n2").setAttribute("aria-selected", "true");
      await tick();

      // The rows' records sit between the nested options' in one batch, and they
      // still start the pass.
      expect(submitted()).toEqual(["2"]);
      expect(seen).toEqual(["reconcile:2"]);
    });

    it("starts no pass for a nested widget's write in the same task as a toggle", async () => {
      await mount("multiple", [false, false], NESTED_WIDGET_ROW);
      const seen = record();
      const walks = countWalks();

      byId("n1").setAttribute("aria-selected", "false");
      press(byId("r1").querySelector("td") as HTMLElement, " ");
      const keystroke = walks();
      await tick();

      // The toggle takes the nested option's record off the queue before it writes;
      // the record is about no row, so it owes no pass.
      expect(walks()).toBe(keystroke);
      expect(seen).toEqual(["native", "selectionchange:1"]);
    });

    it("reports an in-place morph that moves the selection as reconcile once", async () => {
      await mount("single", [true, false]);
      const seen: HTMLElement[][] = [];
      root().addEventListener("stimeo--data-grid:reconcile", (event) => {
        seen.push((event as CustomEvent<{ rows: HTMLElement[] }>).detail.rows);
      });

      byId("r1").setAttribute("aria-selected", "false");
      byId("r2").setAttribute("aria-selected", "true");
      await tick();

      expect(submitted()).toEqual(["2"]);
      // The detail has the same shape as `selectionchange`: the rows themselves.
      expect(seen).toEqual([[byId("r2")]]);
    });

    it("reports the selection a runtime selection mode collapses", async () => {
      await mount("multiple", [true, true]);
      const seen = record();

      root().setAttribute("data-stimeo--data-grid-selection-value", "single");
      await tick();
      expect(submitted()).toEqual(["1"]);

      root().setAttribute("data-stimeo--data-grid-selection-value", "none");
      await tick();

      expect(submitted()).toEqual([]);
      expect(seen).toEqual(["reconcile:1", "reconcile:"]);
    });

    it("hands a single selection to a selected row that arrives ahead of it", async () => {
      await mount("single", [false, true]);
      const seen = record();

      const late = document.createElement("tbody");
      late.innerHTML = bodyRow(0, true);
      body().prepend(late.firstElementChild as HTMLElement);
      await tick();

      expect(states()).toEqual(["true", "false", "false"]);
      expect(submitted()).toEqual(["0"]);
      expect(seen).toEqual(["reconcile:0"]);
    });

    it("follows a morph of a selected row's value", async () => {
      await mount("single", [true, false]);
      const seen = record();

      byId("r1").setAttribute("data-value", "10");
      await tick();

      expect(submitted()).toEqual(["10"]);
      expect(seen).toEqual(["reconcile:10"]);
    });

    it("reports nothing when the page leaves the selection where it was", async () => {
      await mount("multiple", [true, true, false]);
      const seen = record();

      byId("r3").remove(); // an unselected row leaves
      body().append(byId("r1")); // a sort moves a selected row, keeping it selected
      root().setAttribute("data-stimeo--data-grid-name-value", "ids[]");
      await tick();

      expect(submitted()).toEqual(["2", "1"]);
      expect(seen).toEqual([]);
    });

    it("seeds a replaced fields container without reporting", async () => {
      await mount("single", [true, false]);
      const seen = record();

      const replacement = document.createElement("div");
      replacement.setAttribute("data-stimeo--data-grid-target", "fields");
      (document.querySelector("caption") as HTMLElement).replaceChildren(replacement);
      await tick();

      expect(submitted()).toEqual(["1"]);
      expect(seen).toEqual([]);
    });

    it("seeds a fields container added after connect without reporting", async () => {
      await mount("single", [true, false]);
      (document.querySelector("caption") as HTMLElement).replaceChildren();
      await tick();
      const seen = record();

      // Only the container arrives, so its own callback alone brings the pass.
      const late = document.createElement("div");
      late.setAttribute("data-stimeo--data-grid-target", "fields");
      (document.querySelector("caption") as HTMLElement).append(late);
      await tick();

      expect(submitted()).toEqual(["1"]);
      expect(seen).toEqual([]);
    });

    it("mirrors the selection into a fields container that stays after an earlier one leaves", async () => {
      await mount("single", [true, false]);
      const seen = record();
      const original = document.querySelector(
        "[data-stimeo--data-grid-target='fields']",
      ) as HTMLElement;
      const successor = original.cloneNode() as HTMLElement;
      original.after(successor);
      await tick();
      original.remove();
      await tick();

      expect(submitted()).toEqual(["1"]);
      expect(successor.querySelector("input")?.value).toBe("1");
      // The container that stays is brought to the selection silently.
      expect(seen).toEqual([]);
    });

    it("keeps selecting when the sole fields container leaves", async () => {
      await mount("single", [true, false]);
      const instance = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--data-grid",
      ) as DataGridController;
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const container = document.querySelector(
          "[data-stimeo--data-grid-target='fields']",
        ) as HTMLElement;
        container.remove();
        await tick();
        expect(() => instance.fieldsTargetDisconnected(container)).not.toThrow();
        await tick();
        expect(errors).not.toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }

      instance.toggleSelect(byId("r2"));
      expect(states()).toEqual(["false", "true"]);
    });

    it("reports nothing on connect, whatever the authored selection", async () => {
      document.body.innerHTML = grid("single", [true, true]);
      const seen = record();
      application = Application.start();
      application.register("stimeo--data-grid", DataGridController);
      await tick();

      expect(states()).toEqual(["true", "false"]);
      expect(submitted()).toEqual(["1"]);
      expect(seen).toEqual([]);
    });

    it("reports a user toggle as selectionchange alone", async () => {
      await mount("single", [true, false]);
      const seen = record();

      press(byId("r2").querySelector("td") as HTMLElement, " ");
      await tick();

      expect(seen).toEqual(["native", "selectionchange:2"]);
    });

    it("reports one batch of page changes once, with the settled selection", async () => {
      await mount("multiple", [true, false, true]);
      const seen = record();

      byId("r1").setAttribute("aria-selected", "false");
      byId("r3").remove();
      byId("r2").setAttribute("aria-selected", "true");
      root().setAttribute("data-stimeo--data-grid-selection-value", "single");
      await tick();

      expect(submitted()).toEqual(["2"]);
      expect(seen).toEqual(["reconcile:2"]);
    });

    it("reports what a selectionchange subscriber moves right away as reconcile", async () => {
      await mount("single", [true, false, false]);
      const seen = record();
      root().addEventListener(
        "stimeo--data-grid:selectionchange",
        () => {
          byId("r2").setAttribute("aria-selected", "false");
          byId("r3").setAttribute("aria-selected", "true");
        },
        { once: true },
      );

      press(byId("r2").querySelector("td") as HTMLElement, " ");
      await tick();

      expect(submitted()).toEqual(["3"]);
      expect(seen).toEqual(["native", "selectionchange:2", "reconcile:3"]);
    });

    it("reports a move a reconcile subscriber makes as a second reconcile", async () => {
      await mount("single", [true, false]);
      const seen = record();
      root().addEventListener(
        "stimeo--data-grid:reconcile",
        () => {
          byId("r2").remove();
        },
        { once: true },
      );

      byId("r1").setAttribute("aria-selected", "false");
      byId("r2").setAttribute("aria-selected", "true");
      await tick();
      await tick();

      expect(submitted()).toEqual([]);
      expect(seen).toEqual(["reconcile:2", "reconcile:"]);
    });

    /** Moves the selection from row `from` to row `to` the way a morph does, in place. */
    const move = (from: number, to: number) => {
      byId(`r${from}`).setAttribute("aria-selected", "false");
      byId(`r${to}`).setAttribute("aria-selected", "true");
    };

    /** Rewrites an unselected row's state unchanged: a pass that moves nothing. */
    const unrelatedPass = (row: number) => {
      byId(`r${row}`).setAttribute("aria-selected", "false");
    };

    it("measures page moves against the last reconcile", async () => {
      await mount("single", [true, false, false]);
      const seen = record();

      move(1, 2);
      await tick();
      unrelatedPass(3);
      await tick();
      move(2, 1);
      await tick();

      expect(submitted()).toEqual(["1"]);
      expect(seen).toEqual(["reconcile:2", "reconcile:1"]);
    });

    it("reports and mirrors what a reconcile subscriber moves right away", async () => {
      await mount("single", [true, false, false]);
      const seen = record();
      root().addEventListener("stimeo--data-grid:reconcile", () => move(2, 3), { once: true });

      move(1, 2);
      await tick();

      // The subscriber's move comes after the report, so the next pass settles it.
      expect(submitted()).toEqual(["3"]);
      expect(seen).toEqual(["reconcile:2", "reconcile:3"]);
    });

    it("measures later passes against a toggle a reconcile subscriber makes", async () => {
      await mount("single", [true, false, false]);
      const seen = record();
      root().addEventListener(
        "stimeo--data-grid:reconcile",
        () => press(byId("r3").querySelector("td") as HTMLElement, " "),
        { once: true },
      );

      move(1, 2);
      await tick();
      unrelatedPass(1);
      await tick();

      // The report settled row 2 before the subscriber toggled row 3, so row 3 stays settled.
      expect(submitted()).toEqual(["3"]);
      expect(seen).toEqual(["reconcile:2", "native", "selectionchange:3"]);
    });

    it("mirrors the fields before a reconcile subscriber reads them", async () => {
      await mount("single", [true, false]);
      const read: string[][] = [];
      root().addEventListener("stimeo--data-grid:reconcile", () => read.push(submitted()));

      move(1, 2);
      await tick();

      expect(read).toEqual([["2"]]);
    });

    it("never takes its own writes for the page's", async () => {
      await mount("single", [true, false]);
      const writes: string[] = [];
      const probe = new MutationObserver((records) => {
        for (const entry of records) writes.push((entry.target as HTMLElement).id);
      });
      probe.observe(root(), {
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-selected"],
      });

      const walks = countWalks();
      press(byId("r2").querySelector("td") as HTMLElement, " ");
      const keystroke = walks();
      await tick();
      probe.disconnect();

      // The toggle writes the two rows it changes, once each, and its own writes
      // start no pass.
      expect(writes).toEqual(["r1", "r2"]);
      expect(walks()).toBe(keystroke);
    });

    it("still reconciles what the page wrote in the same task as a user toggle", async () => {
      await mount("multiple", [false, false]);
      const seen = record();

      byId("r2").removeAttribute("aria-selected");
      press(byId("r1").querySelector("td") as HTMLElement, " ");
      await tick();

      // The toggle rewrites only its own row, so the row the page stripped gets its
      // explicit value from the pass the page's write still owes.
      expect(states()).toEqual(["true", "false"]);
      expect(seen).toEqual(["native", "selectionchange:1"]);
    });

    it("lets go of the rows when disconnected, so a reconnect starts quiet", async () => {
      await mount("single", [true, false]);
      const controller = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--data-grid",
      ) as DataGridController;

      controller.disconnect();
      byId("r1").setAttribute("aria-selected", "false");
      byId("r2").setAttribute("aria-selected", "true");
      controller.connect();
      const walks = countWalks();
      const written = await changedAttributes(root(), async () => {
        for (let turn = 0; turn < 10; turn += 1) await flushMicrotasks();
      });

      // Nothing watched the rows while disconnected, so no pass runs for those writes.
      expect(written).toEqual([]);
      expect(walks()).toBe(0);
    });

    it("settles on reconnect whatever the page moved while disconnected", async () => {
      await mount("single", [true, false]);
      const seen = record();
      const controller = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--data-grid",
      ) as DataGridController;

      controller.disconnect();
      byId("r1").setAttribute("aria-selected", "false");
      byId("r2").setAttribute("aria-selected", "true");
      controller.connect();
      await tick();

      // Connecting describes the selection it finds; it reports nothing.
      expect(submitted()).toEqual(["2"]);
      expect(seen).toEqual([]);

      byId("r2").remove();
      await tick();

      expect(seen).toEqual(["reconcile:"]);
    });

    it("stops watching the rows once disconnected", async () => {
      await mount("single", [true, false]);
      const seen = record();
      const controller = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--data-grid",
      ) as DataGridController;

      controller.disconnect();
      byId("r2").setAttribute("aria-selected", "true");
      await tick();

      expect(states()).toEqual(["true", "true"]);
      expect(submitted()).toEqual(["1"]);
      expect(seen).toEqual([]);
    });
  });
});

/** Verifies settled-state comparisons and synchronous nested commits. */
describe("DataGridController settled reports", () => {
  let application: Application;
  const root = () =>
    document.querySelector<HTMLElement>('[data-controller="stimeo--data-grid"]') as HTMLElement;
  const items = () =>
    Array.from(root().querySelectorAll<HTMLElement>('[data-stimeo--data-grid-target="row"]'));
  const act = (index: number) => {
    const cell = items()[index]?.querySelector<HTMLElement>("td");
    if (!cell) throw new Error(`Missing row cell ${index}`);
    pressKey(cell, " ");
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
    for (const name of ["selectionchange", "reconcile"])
      root().addEventListener(`stimeo--data-grid:${name}`, (event) => {
        const detail = (event as CustomEvent<{ rows: HTMLElement[] }>).detail;
        seen.push(`${name}:${detail.rows.map((row) => row.dataset.value).join(",")}`);
      });
    return seen;
  };
  beforeEach(async () => {
    document.body.innerHTML = `<table role="grid" data-controller="stimeo--data-grid" data-stimeo--data-grid-selection-value="single"><caption data-stimeo--data-grid-target="fields"></caption><tbody><tr role="row" aria-selected="true" data-value="a" data-stimeo--data-grid-target="row"><td role="gridcell" tabindex="0" data-stimeo--data-grid-target="cell" data-action="keydown->stimeo--data-grid#onKeydown">a</td></tr><tr role="row" aria-selected="false" data-value="b" data-stimeo--data-grid-target="row"><td role="gridcell" tabindex="0" data-stimeo--data-grid-target="cell" data-action="keydown->stimeo--data-grid#onKeydown">b</td></tr><tr role="row" aria-selected="false" data-value="c" data-stimeo--data-grid-target="row"><td role="gridcell" tabindex="0" data-stimeo--data-grid-target="cell" data-action="keydown->stimeo--data-grid#onKeydown">c</td></tr></tbody></table>`;
    application = Application.start();
    application.register("stimeo--data-grid", DataGridController);
    await tick();
  });
  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });
  it("includes an undelivered page write in the user's settled change", async () => {
    const seen = record();
    write(1);
    act(2);
    await tick();
    expect(seen).toEqual(["selectionchange:c"]);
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
  it("mirrors a replacement field container before an unchanged selection returns", async () => {
    const seen = record();
    const fields = root().querySelector('[data-stimeo--data-grid-target="fields"]');
    const replacement = document.createElement("caption");
    replacement.setAttribute("data-stimeo--data-grid-target", "fields");
    fields?.replaceWith(replacement);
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
    expect(seen).toEqual(["selectionchange:c"]);
    expect(submitted()).toBe("c");
  });
  it("keeps the outer report when a native subscriber only reads the selection", async () => {
    const seen = record();
    const reads: string[] = [];
    root().addEventListener("change", () => reads.push(submitted()));
    act(1);
    await tick();
    expect(reads).toEqual(["b"]);
    expect(seen).toEqual(["selectionchange:b"]);
  });
  it("keeps the outer report when a native subscriber confirms the same selection", async () => {
    const seen = record();
    let spent = false;
    root().addEventListener("change", () => {
      if (spent) return;
      spent = true;
      items()[1]?.setAttribute("aria-selected", "false");
      act(1);
    });
    act(1);
    await tick();
    expect(seen).toEqual(["selectionchange:b"]);
    expect(submitted()).toBe("b");
  });
});

/** What DataGridController writes, or reads, while the token of one of its targets is briefly away. */
describe("DataGridController with a target that is briefly not one", () => {
  const selects = (id: string) => (controller: gap.Actions) =>
    void controller.toggleSelect?.(byId(id));

  /** Writes what the grid says into the page. */
  const says = () => {
    const grid = document.querySelector<HTMLElement>('[data-controller="stimeo--data-grid"]');
    const ariaNotify = (text: string) => grid?.setAttribute("data-said", text);
    Object.assign(grid as HTMLElement, { ariaNotify });
  };

  gap.describeTargetGap([
    ...gap.gapCases(
      "data-grid",
      DataGridController,
      (part) => `
    <div role="grid" aria-label="Users" aria-multiselectable="true">
      <div ${part("row", "r1")} role="row" aria-selected="false" data-value="1">
        <div role="gridcell" tabindex="0" data-stimeo--data-grid-target="cell">Ada</div>
      </div>
    </div>
    <div ${part("fields")}></div>`,
      `data-stimeo--data-grid-selection-value="multiple" data-stimeo--data-grid-name-value="users[]"`,
      { fields: gap.submitted(selects("r1"), selects("r1")) },
    ),
    ...gap.gapCases(
      "data-grid",
      DataGridController,
      (part) => `
    <div role="grid" aria-label="Users" aria-multiselectable="true">
      <div ${part("row", "r1")} role="row" aria-selected="false" data-value="1">
        <div role="gridcell" id="cell" tabindex="0" data-stimeo--data-grid-target="cell"
             data-action="keydown->stimeo--data-grid#onKeydown">Ada</div>
      </div>
    </div>
    <span ${part("selectedLabel")} hidden>Row selected</span>
    <span ${part("deselectedLabel")} hidden>Row deselected</span>`,
      `data-stimeo--data-grid-selection-value="multiple"`,
      {
        selectedLabel: { ...gap.read(gap.keys(" ", "cell"), gap.keys(" ", "cell")), setup: says },
        deselectedLabel: { ...gap.read(gap.keys(" ", "cell"), gap.keys(" ", "cell")), setup: says },
      },
    ),
  ]);
});
