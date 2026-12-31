import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DateRangePickerController } from "../src/controllers/date_range_picker_controller";
import { AttributeLease } from "../src/utils/attribute_lease";
import { expectNoA11yViolations } from "./helpers/a11y";
import { byId } from "./helpers/dom";
import { captureFieldCommits } from "./helpers/field_commits";
import { keyEvent, press as pressKey } from "./helpers/keyboard";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { tick } from "./helpers/timing";
import { writeValueAttribute } from "./helpers/value_delivery";

// The month label is formatted in the resolved locale, so a case that declares
// no language would otherwise read the runner's. Pin one for the whole file and
// let the cases that care declare their own.
beforeEach(() => {
  document.documentElement.lang = "en";
});

afterEach(() => {
  document.documentElement.removeAttribute("lang");
});

/** Builds rows containing `count` cell targets, seven cells per row. */
function gridRows(count = 42): string {
  let rows = "";
  for (let r = 0; r < Math.ceil(count / 7); r++) {
    let cells = "";
    for (let c = 0; c < 7 && r * 7 + c < count; c++) {
      cells += `<button type="button" role="gridcell" tabindex="-1"
        data-stimeo--date-range-picker-target="cell"
        data-action="click->stimeo--date-range-picker#selectDate
                     mouseenter->stimeo--date-range-picker#previewTo
                     focus->stimeo--date-range-picker#previewTo
                     keydown->stimeo--date-range-picker#onKeydown"></button>`;
    }
    rows += `<div role="row">${cells}</div>`;
  }
  return rows;
}

/**
 * Behavioral tests for {@link DateRangePickerController}: two-point range
 * selection with auto-swap, in-progress preview, presets, grid keyboard
 * navigation with roving focus, Escape-to-cancel, Turbo cache cleanup, and the
 * `change` / `monthchange` events.
 *
 * The hidden fields are pre-filled so the view month and confirmed range are
 * deterministic (no dependence on the current date), except where a preset is
 * exercised explicitly.
 */
describe("DateRangePickerController", () => {
  let application: Application;

  interface MountOptions {
    start?: string;
    end?: string;
    min?: string;
    max?: string;
    disabledDates?: string[];
    /** Verbatim attribute text, for declarations the typed option cannot express. */
    disabledDatesRaw?: string;
    cellCount?: number;
    includeFields?: boolean;
    /** Language of an element wrapping the picker, for the resolution cases. */
    wrapperLang?: string;
    locale?: string;
  }

  const mount = async ({
    start = "2026-06-10",
    end = "2026-06-20",
    min = "",
    max = "",
    disabledDates,
    disabledDatesRaw,
    cellCount = 42,
    includeFields = true,
    wrapperLang = "",
    locale = "",
  }: MountOptions = {}) => {
    const open = wrapperLang === "" ? "" : `<div lang="${wrapperLang}">`;
    const close = wrapperLang === "" ? "" : "</div>";
    document.body.innerHTML = `
      ${open}
      <div data-controller="stimeo--date-range-picker"
           ${locale ? `data-stimeo--date-range-picker-locale-value="${locale}"` : ""}
           ${min ? `data-stimeo--date-range-picker-min-value="${min}"` : ""}
           ${max ? `data-stimeo--date-range-picker-max-value="${max}"` : ""}
           ${
             disabledDatesRaw !== undefined
               ? `data-stimeo--date-range-picker-disabled-dates-value='${disabledDatesRaw}'`
               : disabledDates
                 ? `data-stimeo--date-range-picker-disabled-dates-value='${JSON.stringify(disabledDates)}'`
                 : ""
           }>
        <button type="button" data-action="stimeo--date-range-picker#prev">Prev</button>
        <span id="drp-month" aria-live="polite"
              data-stimeo--date-range-picker-target="monthLabel"></span>
        <button type="button" data-action="stimeo--date-range-picker#next">Next</button>
        <div role="grid" aria-labelledby="drp-month"
             data-stimeo--date-range-picker-target="grid">
          ${gridRows(cellCount)}
        </div>
        <div role="group" aria-label="Presets">
          <button type="button" data-range="today"
                  data-action="stimeo--date-range-picker#applyPreset">Today</button>
          <button type="button" data-range="last7"
                  data-action="stimeo--date-range-picker#applyPreset">Last 7</button>
          <button type="button" data-range="thisMonth"
                  data-action="stimeo--date-range-picker#applyPreset">This month</button>
          <button type="button" data-range="nope"
                  data-action="stimeo--date-range-picker#applyPreset">Unknown</button>
        </div>
        <span role="status" aria-live="polite"
              data-stimeo--date-range-picker-target="status"></span>
        ${
          includeFields
            ? `<input type="hidden" value="${start}" data-stimeo--date-range-picker-target="startField" />
               <input type="hidden" value="${end}" data-stimeo--date-range-picker-target="endField" />`
            : ""
        }
      </div>
      ${close}`;
    application = Application.start();
    application.register("stimeo--date-range-picker", DateRangePickerController);
    await tick();
  };

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    document.documentElement.lang = "";
    vi.restoreAllMocks();
  });

  const root = () =>
    document.querySelector<HTMLElement>(
      "[data-controller='stimeo--date-range-picker']",
    ) as HTMLElement;
  const controller = () =>
    application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--date-range-picker",
    ) as DateRangePickerController;
  const monthLabel = () =>
    document.querySelector<HTMLElement>(
      "[data-stimeo--date-range-picker-target='monthLabel']",
    ) as HTMLElement;
  const navButton = (action: "prev" | "next") =>
    document.querySelector<HTMLElement>(
      `[data-action='stimeo--date-range-picker#${action}']`,
    ) as HTMLElement;
  const cell = (iso: string) =>
    document.querySelector<HTMLElement>(`[data-date='${iso}']`) as HTMLElement;
  // Each grid paint assigns one date to each cell, even if the month stays the same.
  const countGridPaints = () => {
    const attributes = vi.spyOn(cell("2026-06-10"), "setAttribute");
    return () => attributes.mock.calls.filter(([name]) => name === "data-date").length;
  };
  const preset = (name: string) =>
    document.querySelector<HTMLElement>(`[data-range='${name}']`) as HTMLElement;
  const status = () =>
    document.querySelector<HTMLElement>(
      "[data-stimeo--date-range-picker-target='status']",
    ) as HTMLElement;
  const field = (which: "start" | "end") =>
    document.querySelector<HTMLInputElement>(
      `[data-stimeo--date-range-picker-target='${which}Field']`,
    ) as HTMLInputElement;
  const click = (iso: string) =>
    cell(iso).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const hover = (iso: string) =>
    cell(iso).dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));

  it.each([
    ["0100-01-01", "0099-12-31", "PageUp", "next", "0100-02-01"],
    ["0100-01-01", "0099-12-31", "prev", "next", "0100-02-01"],
    ["9999-12-31", "10000-01-01", "PageDown", "prev", "9999-11-30"],
    ["9999-12-31", "10000-01-01", "next", "prev", "9999-11-30"],
  ] as const)(
    "keeps the range at %s with %s as padding and %s as the attempted move",
    async (date, pad, attempt, inward, expected) => {
      await mount({ start: date, end: date });
      expect(cell(pad).hasAttribute("inert")).toBe(true);
      expect(cell(pad).getAttribute("aria-disabled")).toBe("true");
      click(pad);

      if (attempt === "prev" || attempt === "next") navButton(attempt).click();
      else pressKey(cell(date), attempt, { shiftKey: true });
      expect(cell(date).getAttribute("tabindex")).toBe("0");

      navButton(inward).click();
      await tick();

      expect(cell(expected).getAttribute("tabindex")).toBe("0");
      expect(field("start").value).toBe(date);
      expect(field("end").value).toBe(date);
    },
  );

  it("returns inert from a padding target painted before its connection is observed", async () => {
    const date = "9999-12-31";
    await mount({ start: date, end: date });
    const picker = root();
    const fresh = document.createElement("button");
    fresh.setAttribute("data-stimeo--date-range-picker-target", "cell");
    cell("10000-01-01").replaceWith(fresh);

    click("9999-12-29");
    expect(fresh.hasAttribute("inert")).toBe(true);
    picker.removeAttribute("data-controller");
    await tick();

    expect(fresh.isConnected).toBe(true);
    expect(fresh.hasAttribute("inert")).toBe(false);
  });

  it("returns leased inert from reused cells, removed targets and a removed identifier", async () => {
    const date = "9999-12-31";
    await mount({ start: date, end: date });
    const reused = cell("10000-01-01");
    expect(reused.hasAttribute("inert")).toBe(true);

    navButton("prev").click();
    expect(reused.hasAttribute("inert")).toBe(false);

    navButton("next").click();
    const removed = cell("10000-01-01");
    const remaining = cell("10000-01-02");
    expect(removed.hasAttribute("inert")).toBe(true);
    expect(remaining.hasAttribute("inert")).toBe(true);
    removed.removeAttribute("data-stimeo--date-range-picker-target");
    await tick();
    expect(removed.hasAttribute("inert")).toBe(false);
    expect(remaining.hasAttribute("inert")).toBe(true);

    root().removeAttribute("data-controller");
    await tick();
    expect(remaining.hasAttribute("inert")).toBe(false);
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
  )("yields an unassigned Home/End chord (%s, %s)", async (key, _modifier, init) => {
    await mount();
    click("2026-06-10");
    const current = cell("2026-06-10");
    current.focus();
    const element = root();
    const events: Event[] = [];
    for (const name of [
      "stimeo--date-range-picker:change",
      "stimeo--date-range-picker:monthchange",
      "stimeo--date-range-picker:reconcile",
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
    expect(field("start").value).toBe("2026-06-10");
    expect(field("end").value).toBe("2026-06-20");
    expect(current.tabIndex).toBe(0);
    expect(pressKey(current, key).defaultPrevented).toBe(true);
    expect(document.activeElement?.getAttribute("data-date")).toBe(
      key === "Home" ? "2026-06-07" : "2026-06-13",
    );
    expect(field("start").value).toBe("2026-06-10");
    expect(field("end").value).toBe("2026-06-20");
  });

  it.each(
    (["PageUp", "PageDown"] as const).flatMap((key) =>
      (
        [
          ["Alt", { altKey: true }],
          ["Ctrl", { ctrlKey: true }],
          ["Meta", { metaKey: true }],
          ["Alt+Shift", { altKey: true, shiftKey: true }],
          ["Ctrl+Shift", { ctrlKey: true, shiftKey: true }],
          ["Meta+Shift", { metaKey: true, shiftKey: true }],
        ] as const
      ).map(([modifier, init]) => [key, modifier, init] as const),
    ),
  )("yields an unassigned Page chord (%s, %s)", async (key, _modifier, init) => {
    await mount();
    click("2026-06-10");
    const current = cell("2026-06-10");
    current.focus();
    await tick();
    const events: string[] = [];
    for (const name of [
      "stimeo--date-range-picker:change",
      "stimeo--date-range-picker:monthchange",
      "stimeo--date-range-picker:reconcile",
      "input",
      "change",
    ]) {
      root().addEventListener(name, () => events.push(name));
    }
    const before = root().outerHTML;
    const rejected = pressKey(current, key, init);
    await tick();
    expect(rejected.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(current);
    expect(root().outerHTML).toBe(before);
    expect(field("start").value).toBe("2026-06-10");
    expect(field("end").value).toBe("2026-06-20");
    expect(events).toEqual([]);

    expect(pressKey(current, key).defaultPrevented).toBe(true);
    await tick();
    const month = key === "PageUp" ? "05" : "07";
    const moved = cell(`2026-${month}-10`);
    expect(document.activeElement).toBe(moved);
    expect(moved.tabIndex).toBe(0);
    expect(field("start").value).toBe("2026-06-10");
    expect(field("end").value).toBe("2026-06-20");
    expect(events).toEqual(["stimeo--date-range-picker:monthchange"]);
    events.length = 0;

    expect(pressKey(moved, key, { shiftKey: true }).defaultPrevented).toBe(true);
    await tick();
    const year = key === "PageUp" ? 2025 : 2027;
    expect(document.activeElement).toBe(cell(`${year}-${month}-10`));
    expect(cell(`${year}-${month}-10`).tabIndex).toBe(0);
    expect(field("start").value).toBe("2026-06-10");
    expect(field("end").value).toBe("2026-06-20");
    expect(events).toEqual(["stimeo--date-range-picker:monthchange"]);
  });

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
  ])("preserves preset action event modality %s", async (type, reason) => {
    await mount();
    const reports: CustomEvent[] = [];
    root().addEventListener("stimeo--date-range-picker:change", (event) =>
      reports.push(event as CustomEvent),
    );
    const button = preset("today");
    button.addEventListener(type, (event) => controller().applyPreset(event));
    button.dispatchEvent(new Event(type));
    expect(reports[0]?.detail.reason).toBe(reason);
  });

  it("ignores keyboard input without an element target and still accepts an owned cell", async () => {
    await mount();
    const reports: CustomEvent[] = [];
    root().addEventListener("stimeo--date-range-picker:change", (event) =>
      reports.push(event as CustomEvent),
    );
    click("2026-06-12");
    expect(() => controller().onKeydown(keyEvent("Enter"))).not.toThrow();
    expect(reports).toHaveLength(0);
    pressKey(cell("2026-06-14"), "Enter");
    expect(reports).toHaveLength(1);
  });

  it("ignores a nested grid's cell on bubbling keyboard confirmation", async () => {
    await mount();
    click("2026-06-12");
    const target = cell("2026-06-14");
    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--date-range-picker");
    const foreign = target.cloneNode(true) as HTMLElement;
    foreign.removeAttribute("data-action");
    nested.append(foreign);
    root().append(nested);
    const reports: CustomEvent[] = [];
    root().addEventListener("stimeo--date-range-picker:change", (event) =>
      reports.push(event as CustomEvent),
    );
    foreign.addEventListener("keydown", (event) => controller().onKeydown(event));
    pressKey(foreign, "Enter");
    expect(reports).toHaveLength(0);
    pressKey(target, "Enter");
    expect(reports).toHaveLength(1);
  });

  it("rejects nested-origin action events while accepting owned descendants", async () => {
    await mount();
    const element = document.querySelector<HTMLElement>(
      "[data-controller='stimeo--date-range-picker']",
    );
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--date-range-picker",
    ) as DateRangePickerController;
    const target = cell("2026-06-14");
    if (!target) throw new Error("Missing target");
    click("2026-06-12");
    const nested = document.createElement("div");
    nested.setAttribute("data-controller", "stimeo--date-range-picker");
    const inner = document.createElement("span");
    nested.append(inner);
    target.append(nested);
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--date-range-picker:change", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener("pointerup", (event) => instance.selectDate(event));
    inner.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(0);
    nested.remove();
    const owned = document.createElement("span");
    target.append(owned);
    owned.dispatchEvent(new Event("pointerup", { bubbles: true }));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail.reason).toBe("user");
  });

  it("element API yields deferred preset focus when a subscriber hands focus outside", async () => {
    await mount();
    const outside = document.createElement("button");
    document.body.append(outside);
    preset("today").focus();
    root().addEventListener("stimeo--date-range-picker:change", () => outside.focus(), {
      once: true,
    });
    controller().applyPreset(preset("today"));
    await tick();
    expect(document.activeElement).toBe(outside);
  });

  it.each([false, true])(
    "previews through the element API without moving the tab stop (descendant=%s)",
    async (descendant) => {
      await mount();
      click("2026-06-05");
      const target = cell("2026-06-09");
      const child = document.createElement("span");
      target.append(child);
      const tabStop = root().querySelector("[tabindex='0']");
      const before = root().innerHTML;
      const foreign = target.cloneNode(true) as HTMLElement;
      controller().previewTo(foreign);
      document.body.append(foreign);
      controller().previewTo(foreign);
      const nested = document.createElement("div");
      nested.setAttribute("data-controller", "stimeo--date-range-picker");
      const inner = document.createElement("span");
      nested.append(inner);
      target.append(nested);
      controller().previewTo(inner);
      nested.remove();
      expect(root().innerHTML).toBe(before);
      controller().previewTo(descendant ? child : target);
      expect(cell("2026-06-07").hasAttribute("data-in-range")).toBe(true);
      expect(target.hasAttribute("data-range-end")).toBe(true);
      expect(root().querySelector("[tabindex='0']")).toBe(tabStop);
    },
  );

  it.each([false, true])(
    "applies an owned preset through the element API (descendant=%s)",
    async (descendant) => {
      await mount();
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      const button = preset("today");
      const child = document.createElement("span");
      button.append(child);
      const reports: CustomEvent[] = [];
      root().addEventListener("stimeo--date-range-picker:change", (event) =>
        reports.push(event as CustomEvent),
      );
      const foreign = button.cloneNode(true) as HTMLElement;
      document.body.append(foreign);
      controller().applyPreset(foreign);
      expect(reports).toHaveLength(0);
      controller().applyPreset(descendant ? child : button);
      await tick();
      expect(field("start").value).toBe(field("end").value);
      expect(reports).toHaveLength(1);
      expect(reports[0]?.detail.reason).toBe("api");
      expect(document.activeElement).toBe(outside);
    },
  );

  it.each([
    ["focusin", "focus"],
    ["pointerenter", "pointer"],
  ])("preserves action event modality %s", async (type, reason) => {
    await mount();
    const element = document.querySelector<HTMLElement>(
      "[data-controller='stimeo--date-range-picker']",
    );
    if (!element) throw new Error("Missing controller root");
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--date-range-picker",
    ) as DateRangePickerController;
    const target = cell("2026-06-14");
    if (!target) throw new Error("Missing action target");
    click("2026-06-12");
    const reports: CustomEvent[] = [];
    element.addEventListener("stimeo--date-range-picker:change", (event) =>
      reports.push(event as CustomEvent),
    );
    target.addEventListener(type, (event) => instance.selectDate(event), { once: true });
    target.dispatchEvent(new Event(type));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.detail.reason).toBe(reason);
  });

  it.each([false, true])(
    "accepts an owned element API source (descendant=%s) without stealing outside focus",
    async (descendant) => {
      await mount();
      const element = document.querySelector<HTMLElement>(
        "[data-controller='stimeo--date-range-picker']",
      );
      if (!element) throw new Error("Missing controller root");
      const instance = application.getControllerForElementAndIdentifier(
        element,
        "stimeo--date-range-picker",
      ) as DateRangePickerController;
      const target = cell("2026-06-14");
      if (!target) throw new Error("Missing action target");
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      const reports: CustomEvent[] = [];
      element.addEventListener("stimeo--date-range-picker:change", (event) =>
        reports.push(event as CustomEvent),
      );
      instance.selectDate(cell("2026-06-12"));
      const child = document.createElement("span");
      target.append(child);
      const foreign = target.cloneNode(true) as HTMLElement;
      foreign.removeAttribute("data-action");
      const nested = document.createElement("div");
      nested.setAttribute("data-controller", "stimeo--date-range-picker");
      const nestedTarget = foreign.cloneNode(true) as HTMLElement;
      nested.append(nestedTarget);
      element.append(nested);
      const before = element.innerHTML;
      instance.selectDate(foreign);
      document.body.append(foreign);
      instance.selectDate(foreign);
      instance.selectDate(nestedTarget);
      expect(element.innerHTML).toBe(before);
      expect(reports).toHaveLength(0);
      instance.selectDate(descendant ? child : target);
      expect(field("start").value).toBe("2026-06-12");
      expect(field("end").value).toBe("2026-06-14");
      expect(reports).toHaveLength(1);
      expect(reports[0]?.detail.reason).toBe("api");
      expect(document.activeElement).toBe(outside);
    },
  );

  it.each(["a later start", "the published start"])(
    "compares a range confirmed after an availability write with the last publication: %s",
    async (mode) => {
      await mount();
      const start = mode === "a later start" ? "2026-06-12" : "2026-06-10";
      root().querySelector<HTMLElement>(`[data-date='${start}']`)?.click();
      const seen: unknown[] = [];
      root().addEventListener("stimeo--date-range-picker:change", (event) =>
        seen.push((event as CustomEvent).detail),
      );
      root().setAttribute("data-stimeo--date-range-picker-min-value", start);
      root().querySelector<HTMLElement>("[data-date='2026-06-20']")?.click();
      expect(seen).toEqual(
        mode === "a later start" ? [{ start, end: "2026-06-20", reason: "user" }] : [],
      );
    },
  );

  it("does not repeat an end field report after nested ranges return to its value", async () => {
    await mount();
    const native: string[] = [];
    field("end").addEventListener("change", () => native.push(field("end").value));
    let handled = false;
    field("start").addEventListener("change", () => {
      if (handled) return;
      handled = true;
      click("2026-06-13");
      click("2026-06-16");
      click("2026-06-12");
      click("2026-06-18");
    });
    click("2026-06-12");
    click("2026-06-18");
    expect(native).toEqual(["2026-06-16", "2026-06-18"]);
  });

  it("does not report confirming the published range again", async () => {
    await mount();
    const seen: unknown[] = [];
    root().addEventListener("stimeo--date-range-picker:change", (event) =>
      seen.push((event as CustomEvent).detail),
    );
    root().querySelector<HTMLElement>("[data-date='2026-06-10']")?.click();
    root().querySelector<HTMLElement>("[data-date='2026-06-20']")?.click();
    expect(seen).toEqual([]);
  });

  it("labels the month in the language of the nearest ancestor", async () => {
    // `lang` is inherited, so the language that applies to the grid is the
    // nearest one above it — not the document element's.
    await mount({ wrapperLang: "ja" });

    expect(document.getElementById("drp-month")?.textContent).toBe("2026年6月");
  });

  it("lets a nearer ancestor language win over a farther one", async () => {
    document.documentElement.lang = "ja";
    await mount({ wrapperLang: "en" });

    expect(document.getElementById("drp-month")?.textContent).toBe("June 2026");
  });

  it("asks for the runtime locale, not English, when nothing declares a language", async () => {
    // The runner's own locale is what an undeclared language resolves to, and it
    // may well be English — so the case states which locale the formatter is
    // asked for rather than comparing the rendered label.
    document.documentElement.removeAttribute("lang");
    const asked: unknown[] = [];
    const NativeDateTimeFormat = Intl.DateTimeFormat;
    const RecordingDateTimeFormat = new Proxy(NativeDateTimeFormat, {
      construct(target, argumentsList, newTarget) {
        asked.push(argumentsList[0]);
        return Reflect.construct(target, argumentsList, newTarget);
      },
    });
    Object.defineProperty(Intl, "DateTimeFormat", {
      configurable: true,
      writable: true,
      value: RecordingDateTimeFormat,
    });

    try {
      await mount();
    } finally {
      Object.defineProperty(Intl, "DateTimeFormat", {
        configurable: true,
        writable: true,
        value: NativeDateTimeFormat,
      });
    }

    expect(asked).toContain(undefined);
    expect(asked).not.toContain("en");
  });

  it("lets a declared locale win over every lang in scope", async () => {
    await mount({ wrapperLang: "en", locale: "ja" });

    expect(document.getElementById("drp-month")?.textContent).toBe("2026年6月");
  });

  it("keeps the live month label intact when revisiting confirmed endpoints", async () => {
    await mount();
    click("2026-06-12");
    click("2026-06-16");
    const label = monthLabel();
    expect(label.textContent).toBe("June 2026");
    const write = vi.spyOn(label, "textContent", "set");

    for (const date of ["2026-06-12", "2026-06-16"]) {
      const endpoint = cell(date);
      endpoint.focus();
      expect(document.activeElement).toBe(endpoint);
      expect(endpoint.getAttribute("tabindex")).toBe("0");
      expect(endpoint.getAttribute("aria-selected")).toBe("true");
      expect(write).not.toHaveBeenCalled();
    }

    navButton("next").click();
    expect(write).toHaveBeenCalledWith("July 2026");
    expect(label.textContent).toBe("July 2026");
  });

  it("leaves the live month label quiet during same-month previews", async () => {
    await mount();
    const write = vi.spyOn(monthLabel(), "textContent", "set");
    click("2026-06-10");
    hover("2026-06-14");
    expect(cell("2026-06-14").hasAttribute("data-range-end")).toBe(true);
    pressKey(cell("2026-06-10"), "ArrowRight");
    expect(cell("2026-06-11").hasAttribute("data-range-end")).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it("repaints the label when the declared locale changes at runtime", async () => {
    await mount({ wrapperLang: "en" });
    expect(monthLabel().textContent).toBe("June 2026");

    controller().localeValue = "ja";
    await tick();

    expect(monthLabel().textContent).toBe("2026年6月");
  });

  it("falls back to English when the document language tag is invalid", async () => {
    document.documentElement.lang = "en_US";
    await mount();

    expect(document.querySelectorAll("[data-date]")).toHaveLength(42);
    expect(document.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(monthLabel().textContent).toBe("June 2026");
  });

  it("connects and paints when the disabled-dates declaration is malformed", async () => {
    // Stimulus's own Array reader runs `JSON.parse` in the value observer,
    // before any callback, and rethrows — which would stop the picker from
    // connecting at all and leave the grid unpainted and unreachable.
    await mount({ disabledDatesRaw: "[not json" });

    expect(document.querySelectorAll("[data-date]")).toHaveLength(42);
    expect(document.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    // Nothing is excluded, so an ordinary day stays selectable.
    expect(cell("2026-06-15").hasAttribute("aria-disabled")).toBe(false);
  });

  it("ignores a disabled-dates declaration that is not a list", async () => {
    await mount({ disabledDatesRaw: '{"2026-06-15": true}' });

    expect(document.querySelectorAll("[data-date]")).toHaveLength(42);
    expect(cell("2026-06-15").hasAttribute("aria-disabled")).toBe(false);
  });

  it("rethrows non-locale Intl failures instead of masking them", async () => {
    const NativeDateTimeFormat = Intl.DateTimeFormat;
    const ThrowingDateTimeFormat = new Proxy(NativeDateTimeFormat, {
      construct(target, argumentsList, newTarget) {
        if (argumentsList[0] === "type-error") throw new TypeError("formatter failed");
        return Reflect.construct(target, argumentsList, newTarget);
      },
    });
    Object.defineProperty(Intl, "DateTimeFormat", {
      configurable: true,
      writable: true,
      value: ThrowingDateTimeFormat,
    });
    document.documentElement.lang = "type-error";
    document.body.innerHTML = `
      <div data-controller="stimeo--date-range-picker">
        <span data-stimeo--date-range-picker-target="monthLabel"></span>
        <div role="grid" data-stimeo--date-range-picker-target="grid">${gridRows()}</div>
        <input type="hidden" value="2026-06-10"
               data-stimeo--date-range-picker-target="startField" />
      </div>`;
    application = Application.start();
    const handleError = vi.spyOn(application, "handleError").mockImplementation(() => {});
    application.register("stimeo--date-range-picker", DateRangePickerController);

    try {
      await tick();
    } finally {
      Object.defineProperty(Intl, "DateTimeFormat", {
        configurable: true,
        writable: true,
        value: NativeDateTimeFormat,
      });
    }

    expect(handleError).toHaveBeenCalledTimes(1);
    expect(handleError.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ message: "formatter failed" }),
    );
    expect(document.querySelectorAll("[data-date]")).toHaveLength(0);
  });

  it("normalizes a reversed authored range and reflects it to the fields", async () => {
    await mount({ start: "2026-06-20", end: "2026-06-10" });

    expect(field("start").value).toBe("2026-06-10");
    expect(field("end").value).toBe("2026-06-20");
    expect(cell("2026-06-15").hasAttribute("data-in-range")).toBe(true);
  });

  it("clears an invalid authored endpoint without stopping the grid paint", async () => {
    await mount({ start: "not-a-date", end: "2026-06-20" });

    expect(field("start").value).toBe("");
    expect(field("end").value).toBe("2026-06-20");
    expect(document.querySelectorAll("[data-date]")).toHaveLength(42);
    expect(root().querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  });

  it("ignores actions whose event target is outside a dated cell", async () => {
    await mount({ cellCount: 43 });
    const outsideClick = new MouseEvent("click");
    Object.defineProperty(outsideClick, "target", { value: root() });
    const outsideFocus = new FocusEvent("focus");
    Object.defineProperty(outsideFocus, "target", { value: root() });
    const outsideKey = keyEvent("ArrowRight");
    Object.defineProperty(outsideKey, "target", { value: root() });

    expect(() => controller().selectDate(outsideClick)).not.toThrow();
    expect(() => controller().previewTo(outsideFocus)).not.toThrow();
    expect(() => controller().onKeydown(outsideKey)).not.toThrow();
  });

  it("does not repaint or navigate from an undated extra cell", async () => {
    await mount({ cellCount: 43 });
    const extra = root().querySelectorAll<HTMLElement>(
      "[data-stimeo--date-range-picker-target='cell']",
    )[42];
    if (!extra) throw new Error("Expected the extra date-range-picker cell");
    const renders = countGridPaints();
    const focus = new FocusEvent("focus");
    Object.defineProperty(focus, "target", { value: extra });
    const keyboard = keyEvent("ArrowRight");
    Object.defineProperty(keyboard, "target", { value: extra });

    controller().previewTo(focus);
    controller().onKeydown(keyboard);

    expect(renders()).toBe(0);
    expect(monthLabel().textContent).toBe("June 2026");
    navButton("next").click();
    expect(renders()).toBe(1);
  });

  it("reverses the horizontal arrows under RTL, leaving the week jump alone", async () => {
    // Logical direction. `dir="rtl"` is the authoring contract, but happy-dom
    // does not resolve it into the computed style, so the direction is set
    // inline instead.
    await mount();
    const root = document.querySelector(
      "[data-controller='stimeo--date-range-picker']",
    ) as HTMLElement;
    root.style.direction = "rtl";
    const from = cell("2026-06-12");
    from.focus();

    pressKey(from, "ArrowRight"); // "previous day" under RTL
    expect(document.activeElement).toBe(cell("2026-06-11"));

    pressKey(cell("2026-06-11"), "ArrowLeft"); // "next day"
    expect(document.activeElement).toBe(cell("2026-06-12"));

    pressKey(cell("2026-06-12"), "ArrowUp"); // -7 days regardless of direction
    expect(document.activeElement).toBe(cell("2026-06-05"));
  });

  /** Inline direction isolates container resolution from the browser's dir mapping. */
  describe("layout direction", () => {
    const grid = () => {
      const element = document.querySelector<HTMLElement>(
        "[data-stimeo--date-range-picker-target='grid']",
      );
      if (!element) throw new Error("Expected date range grid");
      return element;
    };

    it.each(["ltr", "rtl"] as const)(
      "reads the %s grid direction when the root and focused cell disagree",
      async (direction) => {
        await mount();
        const opposite = direction === "rtl" ? "ltr" : "rtl";
        root().style.direction = opposite;
        grid().style.direction = direction;
        cell("2026-06-12").style.direction = opposite;

        const event = pressKey(cell("2026-06-12"), "ArrowRight");
        const next = direction === "rtl" ? "2026-06-11" : "2026-06-13";

        expect(event.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(cell(next));
        expect(cell(next).tabIndex).toBe(0);
      },
    );

    it("reads a live change to the grid direction on the next key", async () => {
      await mount();
      root().style.direction = "ltr";
      grid().style.direction = "rtl";
      pressKey(cell("2026-06-12"), "ArrowRight");
      expect(document.activeElement).toBe(cell("2026-06-11"));

      grid().style.direction = "ltr";
      pressKey(cell("2026-06-11"), "ArrowRight");
      expect(document.activeElement).toBe(cell("2026-06-12"));
      pressKey(cell("2026-06-12"), "ArrowUp");
      expect(document.activeElement).toBe(cell("2026-06-05"));
    });

    it("reads the current grid after its target is replaced", async () => {
      await mount();
      root().style.direction = "ltr";
      const original = grid();
      original.style.direction = "ltr";
      const replacement = original.cloneNode() as HTMLElement;
      replacement.style.direction = "rtl";
      replacement.append(...original.children);
      original.replaceWith(replacement);
      await tick();

      const event = pressKey(cell("2026-06-12"), "ArrowRight");
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(cell("2026-06-11"));
      expect(cell("2026-06-11").tabIndex).toBe(0);
    });

    it("falls back to the root when no grid target remains", async () => {
      await mount();
      root().style.direction = "rtl";
      const container = grid();
      container.style.direction = "ltr";
      container.removeAttribute("data-stimeo--date-range-picker-target");
      await tick();

      const event = pressKey(cell("2026-06-12"), "ArrowRight");
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(cell("2026-06-11"));
      expect(cell("2026-06-11").tabIndex).toBe(0);
    });
  });

  it("renders the confirmed range: ends selected, inner cells in range", async () => {
    await mount();
    expect(cell("2026-06-10").getAttribute("aria-selected")).toBe("true");
    expect(cell("2026-06-20").getAttribute("aria-selected")).toBe("true");
    expect(cell("2026-06-10").hasAttribute("data-range-start")).toBe(true);
    expect(cell("2026-06-20").hasAttribute("data-range-end")).toBe(true);
    expect(cell("2026-06-15").hasAttribute("data-in-range")).toBe(true);
    expect(cell("2026-06-15").getAttribute("aria-selected")).toBe("false");
    // Boundaries are excluded from the inner-range hook.
    expect(cell("2026-06-10").hasAttribute("data-in-range")).toBe(false);
  });

  it("yields a grid key a descendant widget already consumed", async () => {
    // A widget inside a gridcell that claims Enter must not ALSO commit a range
    // endpoint.
    //
    // The claimed press is the SECOND one: the first `#choose` only parks a
    // pending start and leaves the fields untouched, so asserting on them after
    // one press cannot tell the guard apart from no guard.
    await mount();
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (e) => {
      detail.push((e as CustomEvent).detail);
    });
    click("2026-06-05"); // pending start

    /** A generic descendant claims the key without native-control semantics. */
    const inner = document.createElement("span");
    inner.tabIndex = -1;
    cell("2026-06-08").append(inner);
    inner.addEventListener("keydown", (event) => event.preventDefault());
    const claimed = pressKey(inner, "Enter");

    expect(claimed.defaultPrevented).toBe(true); // the claim really took (a non-cancelable event would not)
    expect(detail).toEqual([]); // the range must not confirm
    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(true); // still pending
  });

  it("selects a fresh range over two clicks and dispatches change", async () => {
    await mount();
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (e) => {
      detail.push((e as CustomEvent).detail);
    });

    click("2026-06-05"); // pending start
    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(true);
    expect(detail).toEqual([]); // not confirmed yet

    click("2026-06-08"); // confirm end
    expect(detail).toEqual([{ start: "2026-06-05", end: "2026-06-08", reason: "user" }]);
    expect(field("start").value).toBe("2026-06-05");
    expect(field("end").value).toBe("2026-06-08");
    expect(status().textContent).toBe("2026-06-05 – 2026-06-08");
  });

  it.each([
    ["is padded with whitespace", " cell "],
    ["lists a second name", "cell day"],
  ])("selects through a cell whose target declaration %s", async (_label, declaration) => {
    // The target attribute is a space-separated token list, so an element is a
    // cell whenever the name is one of its tokens — not only when it is the
    // whole attribute value.
    await mount();
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (e) => {
      detail.push((e as CustomEvent).detail);
    });
    cell("2026-06-05").setAttribute("data-stimeo--date-range-picker-target", declaration);

    click("2026-06-05"); // the pending start comes from the multi-token cell
    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(true);

    click("2026-06-08"); // confirmed from a cell that declares the name alone
    expect(detail).toEqual([{ start: "2026-06-05", end: "2026-06-08", reason: "user" }]);
  });

  it("moves the roving stop to the first endpoint selected by click", async () => {
    await mount();

    click("2026-06-05");

    expect(cell("2026-06-05").getAttribute("tabindex")).toBe("0");
    expect(cell("2026-06-10").getAttribute("tabindex")).toBe("-1");
  });

  it("auto-swaps when the second click precedes the first", async () => {
    await mount();
    click("2026-06-08");
    click("2026-06-05");
    expect(field("start").value).toBe("2026-06-05");
    expect(field("end").value).toBe("2026-06-08");
  });

  it("previews the range up to a hovered cell while selecting", async () => {
    await mount();
    click("2026-06-05"); // pending start
    hover("2026-06-09");
    expect(cell("2026-06-07").hasAttribute("data-in-range")).toBe(true);
    expect(cell("2026-06-09").hasAttribute("data-range-end")).toBe(true);
  });

  it("orders a reverse in-progress preview without changing the pending endpoint", async () => {
    await mount();
    click("2026-06-15");
    hover("2026-06-11");

    expect(cell("2026-06-11").hasAttribute("data-range-start")).toBe(true);
    expect(cell("2026-06-13").hasAttribute("data-in-range")).toBe(true);
    expect(cell("2026-06-15").hasAttribute("data-range-end")).toBe(true);
  });

  it("updates the pending preview as keyboard focus moves", async () => {
    await mount();
    click("2026-06-10");
    pressKey(cell("2026-06-10"), "ArrowRight");
    pressKey(cell("2026-06-11"), "ArrowRight");

    expect(cell("2026-06-11").hasAttribute("data-in-range")).toBe(true);
    expect(cell("2026-06-12").hasAttribute("data-range-end")).toBe(true);
  });

  it("does not preview an aria-disabled endpoint", async () => {
    await mount({ min: "2026-06-10" });
    click("2026-06-15");
    hover("2026-06-05");

    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(false);
    expect(cell("2026-06-15").hasAttribute("data-range-start")).toBe(true);
    expect(cell("2026-06-15").hasAttribute("data-range-end")).toBe(false);
  });

  it("does not tell assistive tech that a previewed cell is selected", async () => {
    // The preview is a pointer affordance, not a choice. Announcing the hovered
    // day as "selected" tells a screen-reader user the range is already set —
    // and the pending start is not committed either. Both live in `data-*`.
    await mount();
    click("2026-06-05"); // pending start
    hover("2026-06-09");

    expect(cell("2026-06-05").getAttribute("aria-selected")).toBe("false");
    expect(cell("2026-06-09").getAttribute("aria-selected")).toBe("false");
  });

  it("marks the confirmed endpoints, and only those, as selected", async () => {
    await mount();
    click("2026-06-05");
    click("2026-06-08");

    expect(cell("2026-06-05").getAttribute("aria-selected")).toBe("true");
    expect(cell("2026-06-08").getAttribute("aria-selected")).toBe("true");
    expect(cell("2026-06-07").getAttribute("aria-selected")).toBe("false");
  });

  it("declares the grid multi-selectable, since a range marks two cells", async () => {
    await mount();
    const grid = document.querySelector(
      "[data-stimeo--date-range-picker-target='grid']",
    ) as HTMLElement;

    expect(grid.getAttribute("aria-multiselectable")).toBe("true");
  });

  it("cancels an in-progress selection on Escape, restoring the confirmed range", async () => {
    await mount();
    click("2026-06-05"); // pending start replaces preview
    pressKey(cell("2026-06-05"), "Escape");
    // Confirmed range is shown again; the abandoned start is no longer marked.
    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(false);
    expect(cell("2026-06-10").getAttribute("aria-selected")).toBe("true");
    expect(field("start").value).toBe("2026-06-10");
  });

  it("keeps the pending start on an Escape that cancels an IME composition", async () => {
    await mount();
    click("2026-06-05");
    // Widget-local half of the shared layered-Escape contract: a composing
    // press steers the IME conversion and never clears the pending range.
    pressKey(cell("2026-06-05"), "Escape", { isComposing: true });
    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(true);
  });

  it("consumes the repeats of a held Escape without clearing the pending start", async () => {
    await mount();
    click("2026-06-05");
    const held = pressKey(cell("2026-06-05"), "Escape", { repeat: true });
    expect(held.defaultPrevented).toBe(true);
    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(true);

    // With nothing pending the grid owns no Escape, held or not.
    pressKey(cell("2026-06-05"), "Escape");
    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(false);
    const free = pressKey(cell("2026-06-05"), "Escape", { repeat: true });
    expect(free.defaultPrevented).toBe(false);
  });

  it("leaves a modified arrow to the browser", async () => {
    // A chorded arrow belongs to the browser (history back/forward), not the grid:
    // the press is neither cancelled nor allowed to move the roving tab stop.
    await mount();
    expect(cell("2026-06-10").getAttribute("tabindex")).toBe("0");

    const event = pressKey(cell("2026-06-10"), "ArrowRight", { altKey: true });

    expect(event.defaultPrevented).toBe(false);
    expect(cell("2026-06-10").getAttribute("tabindex")).toBe("0");
    expect(cell("2026-06-11").getAttribute("tabindex")).toBe("-1");
  });

  it("claims every grid key it acts on", async () => {
    await mount();
    const gestures = [
      ["2026-06-10", "Enter"],
      ["2026-06-10", "Escape"],
      ["2026-06-10", "ArrowRight"],
      ["2026-06-11", " "],
    ] as const;
    expect(gestures.map(([iso, key]) => [key, pressKey(cell(iso), key).defaultPrevented])).toEqual([
      ["Enter", true],
      ["Escape", true],
      ["ArrowRight", true],
      [" ", true],
    ]);
  });

  it("moves roving focus with the arrow keys", async () => {
    await mount();
    expect(cell("2026-06-10").getAttribute("tabindex")).toBe("0");
    pressKey(cell("2026-06-10"), "ArrowRight");
    expect(cell("2026-06-11").getAttribute("tabindex")).toBe("0");
    expect(cell("2026-06-10").getAttribute("tabindex")).toBe("-1");
    pressKey(cell("2026-06-11"), "ArrowDown");
    expect(cell("2026-06-18").getAttribute("tabindex")).toBe("0");
  });

  it("moves the roving tab stop without replacing the focused day label", async () => {
    await mount();
    expect(cell("2026-06-10").getAttribute("tabindex")).toBe("0");
    const day = cell("2026-06-12");
    const label = day.firstChild;
    expect(label?.textContent).toBe("12");

    day.focus();

    expect(day.getAttribute("tabindex")).toBe("0");
    expect(cell("2026-06-10").getAttribute("tabindex")).toBe("-1");
    expect(day.firstChild).toBe(label);
  });

  it("leaves the roving stop untouched when focus lands on the current stop", async () => {
    // The guard re-rolls only for a non-stop cell. After the grid's own arrow
    // navigation focuses the new stop, that focus event must be a no-op (the cell
    // is already the tab stop) — this is what prevents a redundant double-render.
    await mount();
    pressKey(cell("2026-06-10"), "ArrowRight"); // roving stop → 06-11, which is focused
    expect(cell("2026-06-11").getAttribute("tabindex")).toBe("0");

    cell("2026-06-11").dispatchEvent(new FocusEvent("focus")); // the focus a real focus() fires
    // Still the only stop; nothing shifted.
    expect(cell("2026-06-11").getAttribute("tabindex")).toBe("0");
    expect(cell("2026-06-10").getAttribute("tabindex")).toBe("-1");
  });

  it("renders only once for a same-month keyboard preview move", async () => {
    await mount();
    click("2026-06-10");
    const renders = countGridPaints();

    pressKey(cell("2026-06-10"), "ArrowRight");

    expect(renders()).toBe(1);
  });

  it("confirms a single-day range from the today preset", async () => {
    await mount();
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (e) => {
      detail.push((e as CustomEvent).detail);
    });
    document
      .querySelector<HTMLElement>("[data-range='today']")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(detail).toHaveLength(1);
    expect(detail[0]?.start).toBe(detail[0]?.end);
  });

  it("preserves the pending preview when a disabled endpoint is clicked", async () => {
    await mount({ disabledDates: ["2026-06-13"] });
    click("2026-06-11");
    hover("2026-06-12");

    click("2026-06-13");

    expect(cell("2026-06-11").hasAttribute("data-range-start")).toBe(true);
    expect(cell("2026-06-12").hasAttribute("data-range-end")).toBe(true);
    expect(field("start").value).toBe("2026-06-10");
    expect(field("end").value).toBe("2026-06-20");
  });

  it("preserves the confirmed range and preview when an unavailable preset is refused", async () => {
    const today = new Date();
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    await mount({ disabledDates: [todayIso] });
    click("2026-06-11");
    hover("2026-06-12");
    const month = monthLabel().textContent;
    const announcement = status().textContent;
    const seen: string[] = [];
    for (const name of ["change", "reconcile", "monthchange"]) {
      root().addEventListener(`stimeo--date-range-picker:${name}`, () => seen.push(name));
    }

    preset("today").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(field("start").value).toBe("2026-06-10");
    expect(field("end").value).toBe("2026-06-20");
    expect(monthLabel().textContent).toBe(month);
    expect(status().textContent).toBe(announcement);
    expect(cell("2026-06-11").hasAttribute("data-range-start")).toBe(true);
    expect(cell("2026-06-12").hasAttribute("data-range-end")).toBe(true);
    expect(seen).toEqual([]);
  });

  it("refuses a preset whose endpoint is an unavailable day", async () => {
    // The same date a click refuses cannot become a confirmed edge through a
    // preset either, or a cell ends up painted `aria-disabled="true"` while
    // holding the confirmed range.
    const today = new Date();
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(
      today.getDate(),
    ).padStart(2, "0")}`;
    await mount({ disabledDates: [todayIso], start: "", end: "" });
    const detail: unknown[] = [];
    root().addEventListener("stimeo--date-range-picker:change", (e) => {
      detail.push((e as CustomEvent).detail);
    });

    document
      .querySelector<HTMLElement>("[data-range='today']")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(detail).toEqual([]);
    expect(
      document.querySelector<HTMLInputElement>(
        "[data-stimeo--date-range-picker-target='startField']",
      )?.value,
    ).toBe("");
  });

  // The hidden fields are what the form reads, so a confirmed range has to
  // report itself the way a form control does — once per field that moved, and
  // never for the seed a fresh connection writes.
  it("reports a confirmed range from each hidden field that moved", async () => {
    await mount();
    const seen: string[] = [];
    for (const name of ["startField", "endField"]) {
      document
        .querySelector<HTMLInputElement>(`[data-stimeo--date-range-picker-target='${name}']`)
        ?.addEventListener("change", (event) => {
          seen.push((event.target as HTMLInputElement).value);
        });
    }

    click("2026-06-12");
    click("2026-06-18");

    expect(seen).toEqual(["2026-06-12", "2026-06-18"]);
  });

  it("stays silent while a fresh connection seeds the fields", async () => {
    const seen: string[] = [];
    document.addEventListener("change", (event) => {
      const target = event.target as HTMLElement;
      if (target.hasAttribute("data-stimeo--date-range-picker-target")) seen.push("change");
    });

    await mount({ start: "2026-06-10", end: "2026-06-20" });

    expect(seen).toEqual([]);
  });

  it("disables out-of-bounds cells", async () => {
    document.body.innerHTML = "";
    application = Application.start();
    application.register("stimeo--date-range-picker", DateRangePickerController);
    document.body.innerHTML = `
      <div data-controller="stimeo--date-range-picker"
           data-stimeo--date-range-picker-min-value="2026-06-05"
           data-stimeo--date-range-picker-max-value="2026-06-25">
        <span id="m" data-stimeo--date-range-picker-target="monthLabel"></span>
        <div role="grid" aria-labelledby="m"
             data-stimeo--date-range-picker-target="grid">${gridRows()}</div>
        <input type="hidden" value="2026-06-10" data-stimeo--date-range-picker-target="startField" />
        <input type="hidden" value="2026-06-20" data-stimeo--date-range-picker-target="endField" />
      </div>`;
    await tick();
    expect(cell("2026-06-04").getAttribute("aria-disabled")).toBe("true");
    expect(cell("2026-06-10").hasAttribute("aria-disabled")).toBe(false);
    // A click on a disabled cell does not start a selection.
    click("2026-06-04");
    expect(cell("2026-06-04").hasAttribute("data-range-start")).toBe(false);
  });

  it("disables a declared unavailable date inside the bounds", async () => {
    await mount({ disabledDates: ["2026-06-12"] });

    expect(cell("2026-06-12").getAttribute("aria-disabled")).toBe("true");
    expect(cell("2026-06-11").hasAttribute("aria-disabled")).toBe(false);
  });

  it("refuses a declared unavailable date from both commit paths", async () => {
    // The paint and the two commit paths read one predicate, so the cell being
    // marked and the cell being unselectable cannot drift apart.
    await mount({ disabledDates: ["2026-06-12"] });

    click("2026-06-12");
    expect(cell("2026-06-12").hasAttribute("data-range-start")).toBe(false);

    pressKey(cell("2026-06-12"), "Enter");
    expect(cell("2026-06-12").hasAttribute("data-range-start")).toBe(false);
  });

  it("repaints when the declared unavailable set changes at runtime", async () => {
    await mount();
    expect(cell("2026-06-12").hasAttribute("aria-disabled")).toBe(false);

    root().setAttribute("data-stimeo--date-range-picker-disabled-dates-value", '["2026-06-12"]');
    await tick();
    expect(cell("2026-06-12").getAttribute("aria-disabled")).toBe("true");

    root().setAttribute("data-stimeo--date-range-picker-disabled-dates-value", "[]");
    await tick();
    expect(cell("2026-06-12").hasAttribute("aria-disabled")).toBe(false);
  });

  it("keeps unavailability attached to the date, not to the recycled cell", async () => {
    // The 42 cells are reused for different dates every month, so availability
    // that lived on the element would follow the wrong day after a navigation.
    await mount({ disabledDates: ["2026-07-04"] });
    const julyFourthInJune = cell("2026-07-04");
    expect(julyFourthInJune.getAttribute("aria-disabled")).toBe("true");

    navButton("next").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(julyFourthInJune.getAttribute("data-date")).not.toBe("2026-07-04");
    expect(julyFourthInJune.hasAttribute("aria-disabled")).toBe(false);
    expect(cell("2026-07-04").getAttribute("aria-disabled")).toBe("true");
  });

  it("spans a declared unavailable day rather than splitting the range", async () => {
    // `disabledDates` excludes endpoints, not interiors: a stay that runs over a
    // blacked-out day is still one range.
    await mount({ disabledDates: ["2026-06-15"] });

    click("2026-06-14");
    click("2026-06-16");

    expect(field("start").value).toBe("2026-06-14");
    expect(field("end").value).toBe("2026-06-16");
    expect(cell("2026-06-15").hasAttribute("data-in-range")).toBe(true);
  });

  it("leaves the preview in place when the pointer enters an unavailable day", async () => {
    await mount({ disabledDates: ["2026-06-13"] });
    click("2026-06-11");
    hover("2026-06-12");

    hover("2026-06-13");
    expect(cell("2026-06-12").hasAttribute("data-range-end")).toBe(true);
    expect(cell("2026-06-13").hasAttribute("data-range-end")).toBe(false);

    hover("2026-06-14");
    expect(cell("2026-06-14").hasAttribute("data-range-end")).toBe(true);
    expect(cell("2026-06-13").hasAttribute("data-in-range")).toBe(true);
  });

  it("drops a preview endpoint that a tightened bound stranded mid-selection", async () => {
    await mount();
    click("2026-06-10");
    hover("2026-06-18");
    expect(cell("2026-06-18").hasAttribute("data-range-end")).toBe(true);

    root().setAttribute("data-stimeo--date-range-picker-max-value", "2026-06-14");
    await tick();

    expect(cell("2026-06-18").hasAttribute("data-range-end")).toBe(false);
    expect(cell("2026-06-10").hasAttribute("data-range-start")).toBe(true);
  });

  it("applies max inclusively and blocks dates after it", async () => {
    await mount({ max: "2026-06-15" });

    expect(cell("2026-06-15").getAttribute("aria-disabled")).toBeNull();
    expect(cell("2026-06-16").getAttribute("aria-disabled")).toBe("true");
    click("2026-06-16");
    expect(cell("2026-06-16").hasAttribute("data-range-start")).toBe(false);
  });

  it("anchors an empty picker at a future minimum", async () => {
    await mount({ start: "", end: "", min: "2099-03-15" });

    expect(monthLabel().textContent).toBe("March 2099");
    expect(cell("2099-03-15").getAttribute("tabindex")).toBe("0");
  });

  it("anchors an empty picker at a past maximum", async () => {
    await mount({ start: "", end: "", max: "2000-03-15" });

    expect(monthLabel().textContent).toBe("March 2000");
    expect(cell("2000-03-15").getAttribute("tabindex")).toBe("0");
  });

  it("keeps one tab stop when fewer than 42 cells are authored", async () => {
    await mount({ cellCount: 8, start: "2026-06-20", end: "2026-06-25" });

    expect(document.querySelectorAll("[data-date]")).toHaveLength(8);
    expect(root().querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  });

  it("removes a second tab stop from cells beyond the 42-cell grid", async () => {
    await mount({ cellCount: 43 });
    const targets = root().querySelectorAll<HTMLElement>(
      "[data-stimeo--date-range-picker-target='cell']",
    );
    const extra = targets[42];
    if (!extra) throw new Error("Expected the extra date-range-picker cell");
    extra.setAttribute("tabindex", "0");

    navButton("next").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(root().querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(extra.getAttribute("tabindex")).toBe("-1");
  });

  it("renders a localized month label and navigates with prev/next", async () => {
    await mount();
    expect(monthLabel().textContent).toBe("June 2026");
    const reusedCell = cell("2026-06-19");
    expect(reusedCell.textContent).toBe("19");
    navButton("prev").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(monthLabel().textContent).toBe("May 2026");
    expect(cell("2026-05-15")).toBe(reusedCell);
    expect(reusedCell.textContent).toBe("15");
    navButton("next").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    navButton("next").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(monthLabel().textContent).toBe("July 2026");
  });

  it("cancels the default action of the prev and next controls", async () => {
    await mount();
    const clickNav = (action: "prev" | "next"): boolean => {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      navButton(action).dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(clickNav("prev")).toBe(true);
    expect(clickNav("next")).toBe(true);
  });

  it("clamps the roving day for the next month and carries it into the following month", async () => {
    await mount({ start: "2026-05-31", end: "2026-05-31" });

    navButton("next").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(cell("2026-06-30").getAttribute("tabindex")).toBe("0");

    navButton("next").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(cell("2026-07-30").getAttribute("tabindex")).toBe("0");
  });

  it("marks the days outside the painted month and today's cell", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 5, 17));
    try {
      await mount();

      expect(cell("2026-05-31").getAttribute("data-outside")).toBe("true");
      expect(cell("2026-06-01").getAttribute("data-outside")).toBe("false");
      expect(cell("2026-07-01").getAttribute("data-outside")).toBe("true");
      expect(cell("2026-06-17").getAttribute("data-today")).toBe("true");
      expect(cell("2026-06-18").getAttribute("data-today")).toBe("false");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports each painted month change after the cells are updated", async () => {
    await mount();
    const details: Array<{ month: string; firstDate: string | null }> = [];
    root().addEventListener("stimeo--date-range-picker:monthchange", (event) => {
      details.push({
        month: (event as CustomEvent<{ month: string }>).detail.month,
        firstDate:
          root().querySelector<HTMLElement>("[data-date]")?.getAttribute("data-date") ?? null,
      });
    });

    navButton("next").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    navButton("prev").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(details).toEqual([
      { month: "2026-07", firstDate: "2026-06-28" },
      { month: "2026-06", firstDate: "2026-05-31" },
    ]);
  });

  it("lets a monthchange listener feed the painted month's availability back in", async () => {
    // The event reports a paint; the answer returns through the Value, so the
    // repaint is the controller's own rather than a listener writing cells.
    await mount();
    root().addEventListener("stimeo--date-range-picker:monthchange", (event) => {
      const { month } = (event as CustomEvent<{ month: string }>).detail;
      root().setAttribute(
        "data-stimeo--date-range-picker-disabled-dates-value",
        JSON.stringify([`${month}-04`]),
      );
    });

    navButton("next").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick();

    expect(cell("2026-07-04").getAttribute("aria-disabled")).toBe("true");
    click("2026-07-04");
    expect(cell("2026-07-04").hasAttribute("data-range-start")).toBe(false);
  });

  it("resolves a cross-month preview in the paint that crosses the boundary", async () => {
    // Crossing into July leaves its disabled first day out of the preview.
    await mount({ disabledDates: ["2026-07-01"] });
    click("2026-06-30");

    pressKey(cell("2026-06-30"), "ArrowRight");
    await tick();

    expect(cell("2026-07-01").getAttribute("aria-disabled")).toBe("true");
    expect(cell("2026-07-01").hasAttribute("data-range-end")).toBe(false);
    expect(cell("2026-06-30").hasAttribute("data-range-start")).toBe(true);

    pressKey(cell("2026-07-01"), "ArrowRight");
    expect(cell("2026-07-02").hasAttribute("data-range-end")).toBe(true);
  });

  it("starts a range with Enter, moves with ArrowRight, and confirms with Space", async () => {
    await mount();
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (e) => {
      detail.push((e as CustomEvent).detail);
    });
    pressKey(cell("2026-06-10"), "Enter"); // pending start
    pressKey(cell("2026-06-10"), "ArrowRight"); // roving focus → 06-11
    expect(cell("2026-06-11").getAttribute("tabindex")).toBe("0");
    pressKey(cell("2026-06-11"), " "); // Space confirms
    expect(detail).toEqual([{ start: "2026-06-10", end: "2026-06-11", reason: "user" }]);
  });

  it("moves to week edges with Home/End", async () => {
    await mount();
    // 2026-06-10 is a Wednesday; the week runs Sun 06-07 … Sat 06-13.
    pressKey(cell("2026-06-10"), "Home");
    expect(cell("2026-06-07").getAttribute("tabindex")).toBe("0");
    pressKey(cell("2026-06-07"), "End");
    expect(cell("2026-06-13").getAttribute("tabindex")).toBe("0");
  });

  it("moves up a week and crosses months with PageUp", async () => {
    await mount();
    pressKey(cell("2026-06-10"), "ArrowUp"); // → 06-03
    expect(cell("2026-06-03").getAttribute("tabindex")).toBe("0");
    pressKey(cell("2026-06-03"), "PageUp"); // → 05-03 (month transition, deferred focus)
    await tick();
    expect(monthLabel().textContent).toBe("May 2026");
    expect(cell("2026-05-03").getAttribute("tabindex")).toBe("0");
  });

  it("moves by one month with PageDown when Shift is not held", async () => {
    await mount();

    pressKey(cell("2026-06-10"), "PageDown");
    await tick();

    expect(monthLabel().textContent).toBe("July 2026");
    expect(cell("2026-07-10").getAttribute("tabindex")).toBe("0");
  });

  it("keeps focus on a same-month move made before a deferred month focus lands", async () => {
    await mount();

    pressKey(cell("2026-06-10"), "PageDown");
    pressKey(cell("2026-07-10"), "ArrowRight");
    expect(document.activeElement).toBe(cell("2026-07-11"));
    await tick();

    expect(document.activeElement).toBe(cell("2026-07-11"));
    expect(cell("2026-07-11").getAttribute("tabindex")).toBe("0");
  });

  it("moves by year with Shift+PageUp and Shift+PageDown", async () => {
    await mount();
    pressKey(cell("2026-06-10"), "PageDown", { shiftKey: true });
    await tick();
    expect(monthLabel().textContent).toBe("June 2027");
    expect(cell("2027-06-10").getAttribute("tabindex")).toBe("0");

    pressKey(cell("2027-06-10"), "PageUp", { shiftKey: true });
    await tick();
    expect(monthLabel().textContent).toBe("June 2026");
    expect(cell("2026-06-10").getAttribute("tabindex")).toBe("0");
  });

  it("clamps a leap day when Shift+PageDown moves to a non-leap year", async () => {
    await mount({ start: "2024-02-29", end: "2024-02-29" });

    pressKey(cell("2024-02-29"), "PageDown", { shiftKey: true });
    await tick();

    expect(monthLabel().textContent).toBe("February 2025");
    expect(cell("2025-02-28").getAttribute("tabindex")).toBe("0");
  });

  it("applies the last-7-days preset as a 7-day range ending today", async () => {
    await mount();
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (e) => {
      detail.push((e as CustomEvent).detail);
    });
    // Mirror the controller's own date math so the test is timezone/run-date safe.
    const today = new Date();
    const iso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const start = new Date(today);
    start.setDate(today.getDate() - 6);

    preset("last7").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(detail).toEqual([{ start: iso(start), end: iso(today), reason: "user" }]);
  });

  it("focuses the confirmed endpoint after applying a preset", async () => {
    await mount();
    const today = new Date();
    const todayISO = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

    preset("today").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick();

    expect(cell(todayISO)).toBe(document.activeElement);
    expect(cell(todayISO).getAttribute("tabindex")).toBe("0");
  });

  it("publishes the preset endpoint as the roving stop before monthchange", async () => {
    await mount({ start: "1900-01-01", end: "1900-01-02" });
    const today = new Date();
    const expected = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()).padStart(2, "0")}`;
    let stopDuringEvent: string | null = null;
    root().addEventListener("stimeo--date-range-picker:monthchange", () => {
      stopDuringEvent =
        root().querySelector<HTMLElement>('[tabindex="0"]')?.getAttribute("data-date") ?? null;
    });

    preset("thisMonth").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(stopDuringEvent).toBe(expected);
  });

  it("intersects the last-7-days preset with min", async () => {
    const today = new Date();
    const minDate = new Date(today);
    minDate.setDate(today.getDate() - 3);
    const iso = (date: Date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    await mount({ min: iso(minDate) });
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (event) => {
      detail.push((event as CustomEvent<{ start: string; end: string }>).detail);
    });

    preset("last7").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(detail).toEqual([{ start: iso(minDate), end: iso(today), reason: "user" }]);
  });

  it("intersects the last-7-days preset with max", async () => {
    const today = new Date();
    const startDate = new Date(today);
    startDate.setDate(today.getDate() - 6);
    const maxDate = new Date(today);
    maxDate.setDate(today.getDate() - 3);
    const iso = (date: Date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    await mount({ max: iso(maxDate) });
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (event) => {
      detail.push((event as CustomEvent<{ start: string; end: string }>).detail);
    });

    preset("last7").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(detail).toEqual([{ start: iso(startDate), end: iso(maxDate), reason: "user" }]);
  });

  it("ignores a preset that has no overlap with the selectable interval", async () => {
    // The confirmed range lies inside the bounds, so it is still there to keep;
    // the presets count from today, which lies far past `max`.
    await mount({ start: "1999-06-10", end: "1999-06-20", max: "2000-01-01" });
    const detail: unknown[] = [];
    root().addEventListener("stimeo--date-range-picker:change", (event) => {
      detail.push((event as CustomEvent).detail);
    });

    preset("last7").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(detail).toEqual([]);
    expect(field("start").value).toBe("1999-06-10");
    expect(field("end").value).toBe("1999-06-20");
  });

  it("applies the this-month preset spanning the whole current month", async () => {
    await mount();
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (e) => {
      detail.push((e as CustomEvent).detail);
    });
    const today = new Date();
    const first = new Date(today.getFullYear(), today.getMonth(), 1);
    const last = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    const iso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

    preset("thisMonth").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(detail).toEqual([{ start: iso(first), end: iso(last), reason: "user" }]);
  });

  it("ignores an unknown preset name", async () => {
    await mount();
    const detail: unknown[] = [];
    root().addEventListener("stimeo--date-range-picker:change", (e) => {
      detail.push((e as CustomEvent).detail);
    });
    preset("nope").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(detail).toEqual([]);
  });

  it("keeps an in-progress range through turbo:before-cache, which Turbo also dispatches on pages that stay", async () => {
    await mount();
    click("2026-06-05");
    hover("2026-06-08");
    expect(cell("2026-06-08").hasAttribute("data-range-end")).toBe(true);

    document.dispatchEvent(new CustomEvent("turbo:before-cache"));

    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(true);
    expect(cell("2026-06-08").hasAttribute("data-range-end")).toBe(true);
    click("2026-06-08");
    expect(field("start").value).toBe("2026-06-05");
    expect(field("end").value).toBe("2026-06-08");
  });

  it("keeps a deferred month-transition focus through turbo:before-cache", async () => {
    await mount();
    pressKey(cell("2026-06-10"), "PageUp");
    const target = cell("2026-05-10");
    const focused = vi.fn();
    target.addEventListener("focus", focused);

    document.dispatchEvent(new CustomEvent("turbo:before-cache"));
    await tick();

    expect(focused).toHaveBeenCalled();
  });

  it("drops an in-progress range on a copy of the page Turbo restores", async () => {
    await mount();
    click("2026-06-05");
    hover("2026-06-08");

    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--date-range-picker", DateRangePickerController),
    );

    expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(false);
    expect(cell("2026-06-08").hasAttribute("data-range-end")).toBe(false);
    expect(cell("2026-06-10").hasAttribute("data-range-start")).toBe(true);
    expect(cell("2026-06-20").hasAttribute("data-range-end")).toBe(true);
  });

  it("cancels a deferred month-transition focus on disconnect", async () => {
    await mount();
    pressKey(cell("2026-06-10"), "PageUp");
    const target = cell("2026-05-10");
    const focused = vi.fn();
    target.addEventListener("focus", focused);

    controller().disconnect();
    await tick();

    expect(focused).not.toHaveBeenCalled();
  });

  it("takes no focus for the next month once the picker has left the page and is back", async () => {
    await mount();
    pressKey(cell("2026-06-10"), "PageDown");
    const picker = root();
    picker.remove();
    await Promise.resolve();
    document.body.append(picker);
    await tick();

    expect(cell("2026-07-10").isConnected).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it("still focuses the day of the next month as the picker moves within the page", async () => {
    await mount();
    pressKey(cell("2026-06-10"), "PageUp");
    const picker = root();
    const container = document.createElement("section");
    picker.replaceWith(container);
    container.append(picker);
    await tick();

    expect(document.activeElement).toBe(cell("2026-05-10"));
  });

  it("selects and announces without hidden fields", async () => {
    await mount({ includeFields: false });
    const detail: Array<{ start: string; end: string }> = [];
    root().addEventListener("stimeo--date-range-picker:change", (event) => {
      detail.push((event as CustomEvent<{ start: string; end: string }>).detail);
    });
    const rendered = Array.from(root().querySelectorAll<HTMLElement>("[data-date]"));
    const start = rendered[0]?.getAttribute("data-date");
    const end = rendered[1]?.getAttribute("data-date");
    if (!start || !end) throw new Error("Expected at least two rendered dates");

    click(start);
    click(end);

    expect(detail).toEqual([{ start, end, reason: "user" }]);
    expect(status().textContent).toBe(`${start} – ${end}`);
  });

  it("keeps multiple picker instances isolated", async () => {
    await mount();
    root().insertAdjacentHTML(
      "afterend",
      `<div id="second-picker" data-controller="stimeo--date-range-picker">
        <span id="second-month" data-stimeo--date-range-picker-target="monthLabel"></span>
        <div role="grid" aria-labelledby="second-month"
             data-stimeo--date-range-picker-target="grid">${gridRows()}</div>
        <input type="hidden" value="2027-01-10" data-stimeo--date-range-picker-target="startField" />
        <input type="hidden" value="2027-01-20" data-stimeo--date-range-picker-target="endField" />
      </div>`,
    );
    await tick();
    const second = document.getElementById("second-picker");
    if (!second) throw new Error("Expected the second date-range-picker instance");
    const secondStart = second.querySelector<HTMLInputElement>(
      "[data-stimeo--date-range-picker-target='startField']",
    );
    const secondEnd = second.querySelector<HTMLInputElement>(
      "[data-stimeo--date-range-picker-target='endField']",
    );

    click("2026-06-05");
    click("2026-06-08");

    expect(secondStart?.value).toBe("2027-01-10");
    expect(secondEnd?.value).toBe("2027-01-20");
    expect(second.querySelectorAll('[aria-selected="true"]')).toHaveLength(2);
  });

  it("has no machine-detectable a11y violations", async () => {
    await mount();
    await expectNoA11yViolations(root());
  });

  // Speech-order check scoped to a range endpoint. Pins the gridcell role,
  // the accessible name (the day number), and the selected state so a lost
  // role/name or a dropped aria-selected surfaces as a diff.
  it("announces the endpoint cell's role, name, and selected state", async () => {
    await mount();
    const spoken = await captureSpeech({ container: cell("2026-06-10"), steps: 0 });
    expect(spoken).toEqual(["gridcell, 10, selected"]);
  });

  it("follows min swapped in place by a morph", async () => {
    // The bound decides which day cells are disabled, so a morph that tightens it
    // has to reach the rendered calendar — `connect()` does not run again.
    await mount();
    const picker = document.querySelector(
      "[data-controller='stimeo--date-range-picker']",
    ) as HTMLElement;
    expect(cell("2026-06-05").getAttribute("aria-disabled")).toBeNull();
    picker.setAttribute("data-stimeo--date-range-picker-min-value", "2026-06-10");
    await tick();
    expect(cell("2026-06-05").getAttribute("aria-disabled")).toBe("true");
  });

  // --- Hidden form fields ---

  describe("hidden form fields", () => {
    let commits: ReturnType<typeof captureFieldCommits>;

    beforeEach(() => {
      commits = captureFieldCommits();
    });

    afterEach(() => {
      commits.stop();
    });

    it("seeds both fields from the authored range without reporting a commit", async () => {
      await mount({ start: "2026-05-04", end: "2026-05-08" });

      expect([field("start").value, field("end").value]).toEqual(["2026-05-04", "2026-05-08"]);
      expect(commits.seen).toEqual([]);
    });

    it("reports both fields once the user confirms a range", async () => {
      await mount({ start: "2026-05-04", end: "2026-05-08" });
      commits.clear();

      click("2026-05-11");
      expect(commits.seen).toEqual([]);

      click("2026-05-14");

      expect([field("start").value, field("end").value]).toEqual(["2026-05-11", "2026-05-14"]);
      expect(commits.seen).toEqual([field("start"), field("end")]);
    });
  });

  // The confirmed range is the controller's own state, not a Value, so when the
  // bounds or the unavailable days move under it there is no request to keep:
  // each end moves inward to the nearest day that can still be chosen, and a
  // range with none left is cleared. The fields follow without a native
  // `change`, and the repair is reported as `reconcile`, never as `change`.
  describe("a confirmed range the availability moves under", () => {
    let commits: ReturnType<typeof captureFieldCommits>;
    let heard: Array<{ type: string; detail: unknown }>;

    const record = (event: Event) => {
      heard.push({ type: event.type, detail: (event as CustomEvent).detail });
    };
    const EVENTS = ["stimeo--date-range-picker:change", "stimeo--date-range-picker:reconcile"];

    beforeEach(() => {
      heard = [];
      commits = captureFieldCommits();
      // On the document, so a report made while the picker connects is heard.
      for (const type of EVENTS) document.addEventListener(type, record);
    });

    afterEach(() => {
      for (const type of EVENTS) document.removeEventListener(type, record);
      commits.stop();
    });

    const fields = () => [field("start").value, field("end").value];
    const selectedDates = () =>
      Array.from(
        root().querySelectorAll<HTMLElement>("[aria-selected='true']"),
        (el) => el.dataset.date,
      );
    const reconciled = (start: string, end: string) => ({
      type: "stimeo--date-range-picker:reconcile",
      detail: { start, end },
    });
    const setValue = (name: string, value: string) => {
      root().setAttribute(`data-stimeo--date-range-picker-${name}-value`, value);
    };

    it("trims the start to a min that moves inside the range", async () => {
      await mount();

      setValue("min", "2026-06-15");
      await tick();

      expect(fields()).toEqual(["2026-06-15", "2026-06-20"]);
      expect(selectedDates()).toEqual(["2026-06-15", "2026-06-20"]);
      expect(cell("2026-06-15").hasAttribute("data-range-start")).toBe(true);
      expect(cell("2026-06-10").hasAttribute("data-range-start")).toBe(false);
      expect(heard).toEqual([reconciled("2026-06-15", "2026-06-20")]);
      expect(commits.seen).toEqual([]);
    });

    it("trims the end to a max that moves inside the range", async () => {
      await mount();

      setValue("max", "2026-06-14");
      await tick();

      expect(fields()).toEqual(["2026-06-10", "2026-06-14"]);
      expect(selectedDates()).toEqual(["2026-06-10", "2026-06-14"]);
      expect(heard).toEqual([reconciled("2026-06-10", "2026-06-14")]);
      expect(commits.seen).toEqual([]);
    });

    it("steps each end past the days disabled-dates takes away", async () => {
      await mount();

      setValue("disabled-dates", JSON.stringify(["2026-06-10", "2026-06-11", "2026-06-20"]));
      await tick();

      expect(fields()).toEqual(["2026-06-12", "2026-06-19"]);
      expect(heard).toEqual([reconciled("2026-06-12", "2026-06-19")]);
      expect(commits.seen).toEqual([]);
    });

    it("clears a range with no day left that can be chosen", async () => {
      await mount();

      setValue("max", "2026-06-05");
      await tick();

      expect(fields()).toEqual(["", ""]);
      expect(selectedDates()).toEqual([]);
      expect(root().querySelector("[data-range-start], [data-in-range], [data-range-end]")).toBe(
        null,
      );
      expect(heard).toEqual([reconciled("", "")]);
      expect(commits.seen).toEqual([]);
    });

    it("stays silent while the availability moves without reaching an end", async () => {
      await mount();

      setValue("min", "2026-06-01");
      setValue("disabled-dates", JSON.stringify(["2026-06-15"]));
      await tick();

      expect(fields()).toEqual(["2026-06-10", "2026-06-20"]);
      expect(heard).toEqual([]);
    });

    it("narrows the authored range it connects with, silently", async () => {
      await mount({ min: "2026-06-12", disabledDates: ["2026-06-20"] });

      expect(fields()).toEqual(["2026-06-12", "2026-06-19"]);
      expect(selectedDates()).toEqual(["2026-06-12", "2026-06-19"]);
      expect(heard).toEqual([]);
      expect(commits.seen).toEqual([]);
    });

    it("clears an authored range the bounds exclude, silently", async () => {
      await mount({ min: "2026-07-01", max: "2026-07-31" });

      expect(fields()).toEqual(["", ""]);
      expect(selectedDates()).toEqual([]);
      expect(heard).toEqual([]);
    });

    it("keeps a lone authored start that can be chosen, and clears it once it cannot", async () => {
      await mount({ start: "2026-06-10", end: "" });
      expect(fields()).toEqual(["2026-06-10", ""]);

      setValue("min", "2026-06-11");
      await tick();

      expect(fields()).toEqual(["", ""]);
      expect(heard).toEqual([reconciled("", "")]);
    });

    it("keeps a lone authored end that can be chosen, and clears it once it cannot", async () => {
      await mount({ start: "", end: "2026-06-20" });
      expect(fields()).toEqual(["", "2026-06-20"]);

      setValue("max", "2026-06-19");
      await tick();

      expect(fields()).toEqual(["", ""]);
      expect(heard).toEqual([reconciled("", "")]);
    });

    it("drops a selection in progress whose start the availability takes away", async () => {
      await mount();
      click("2026-06-05");
      hover("2026-06-08");

      setValue("min", "2026-06-06");
      await tick();

      // The confirmed range is painted again, and nothing begins on the
      // unavailable day any more.
      expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(false);
      expect(cell("2026-06-10").hasAttribute("data-range-start")).toBe(true);
      expect(cell("2026-06-20").hasAttribute("data-range-end")).toBe(true);

      // The next pick starts a new selection instead of confirming one.
      click("2026-06-12");
      expect(heard).toEqual([]);
      expect(cell("2026-06-12").hasAttribute("data-range-start")).toBe(true);
    });

    it("reports a range the user confirms with change alone", async () => {
      await mount();

      click("2026-06-12");
      click("2026-06-18");

      expect(heard).toEqual([
        {
          type: "stimeo--date-range-picker:change",
          detail: { start: "2026-06-12", end: "2026-06-18", reason: "user" },
        },
      ]);
    });
  });

  // A range the user confirms is painted first — the cells, both fields and the
  // status — and only then reported: each field that moved, then the month when
  // it moved, then `change` with the range the picker holds. A bound a listener
  // moves meanwhile is applied by the repaint its Value callback runs, after
  // `change`, as `reconcile`. A report still pending for a range a listener has
  // already replaced is not sent: the range that replaced it reports itself.
  describe("the reports a confirmed range makes", () => {
    /** One report, with what the picker showed as it went out. */
    interface Report {
      type: string;
      detail: unknown;
      fields: string[];
      status: string;
      selected: string[];
    }

    let reports: Report[];

    const TYPES = [
      "change",
      "stimeo--date-range-picker:change",
      "stimeo--date-range-picker:monthchange",
      "stimeo--date-range-picker:reconcile",
    ];

    // Captured on the document ahead of every other listener, so each entry is
    // the state the report was sent with, before a listener could move it.
    const record = (event: Event) => {
      const entry = (type: string, detail: unknown): Report => ({
        type,
        detail,
        fields: [field("start").value, field("end").value],
        status: status().textContent ?? "",
        selected: Array.from(
          root().querySelectorAll<HTMLElement>("[aria-selected='true']"),
          (el) => el.dataset.date ?? "",
        ),
      });
      if (event instanceof CustomEvent) {
        reports.push(entry(event.type.replace("stimeo--date-range-picker:", ""), event.detail));
        return;
      }
      const name = (event.target as HTMLElement).getAttribute(
        "data-stimeo--date-range-picker-target",
      );
      if (name) reports.push(entry(`${name}:change`, (event.target as HTMLInputElement).value));
    };

    /** What the picker shows while it holds `start`–`end`, the status announcing `announced`. */
    const holding = (start: string, end: string, announced = `${start} – ${end}`) => ({
      fields: [start, end],
      status: announced,
      selected: start === end ? [start] : [start, end],
    });

    const setValue = (name: string, value: string) => {
      root().setAttribute(`data-stimeo--date-range-picker-${name}-value`, value);
    };
    const press = (el: HTMLElement) => el.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    /**
     * Runs `listener` for the first event only. happy-dom calls a `once`
     * listener again from a dispatch nested in its own callback, which a
     * listener that confirms another range makes.
     */
    const firstOnly = (listener: () => void) => {
      let done = false;
      return () => {
        if (done) return;
        done = true;
        listener();
      };
    };

    /** Pins today to Wednesday 2026-09-23, so the presets land on known days. */
    const pinToday = () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 8, 23));
    };

    beforeEach(() => {
      reports = [];
      for (const type of TYPES) document.addEventListener(type, record, true);
    });

    afterEach(() => {
      for (const type of TYPES) document.removeEventListener(type, record, true);
      vi.useRealTimers();
    });

    it("reports a range the user confirms after painting it, and a bound tightened meanwhile after change", async () => {
      await mount();
      field("start").addEventListener(
        "change",
        firstOnly(() => setValue("max", "2026-06-06")),
      );

      click("2026-06-05");
      click("2026-06-08");

      const confirmed = holding("2026-06-05", "2026-06-08");
      expect(reports).toEqual([
        { type: "startField:change", detail: "2026-06-05", ...confirmed },
        { type: "endField:change", detail: "2026-06-08", ...confirmed },
        {
          type: "change",
          detail: { start: "2026-06-05", end: "2026-06-08", reason: "user" },
          ...confirmed,
        },
      ]);

      await tick();

      // The status keeps announcing what the user confirmed.
      expect(reports.slice(3)).toEqual([
        {
          type: "reconcile",
          detail: { start: "2026-06-05", end: "2026-06-06" },
          ...holding("2026-06-05", "2026-06-06", "2026-06-05 – 2026-06-08"),
        },
      ]);
    });

    it("reports a preset the same way", async () => {
      pinToday();
      await mount({ start: "2026-09-01", end: "2026-09-05" });
      field("start").addEventListener(
        "change",
        firstOnly(() => setValue("max", "2026-09-21")),
      );

      press(preset("last7"));

      const confirmed = holding("2026-09-17", "2026-09-23");
      expect(reports).toEqual([
        { type: "startField:change", detail: "2026-09-17", ...confirmed },
        { type: "endField:change", detail: "2026-09-23", ...confirmed },
        {
          type: "change",
          detail: { start: "2026-09-17", end: "2026-09-23", reason: "user" },
          ...confirmed,
        },
      ]);

      await tick();

      expect(reports.slice(3)).toEqual([
        {
          type: "reconcile",
          detail: { start: "2026-09-17", end: "2026-09-21" },
          ...holding("2026-09-17", "2026-09-21", "2026-09-17 – 2026-09-23"),
        },
      ]);
    });

    it("reports the fields, then the month, then change for a preset that moves the month", async () => {
      pinToday();
      await mount();

      press(preset("last7"));

      const confirmed = holding("2026-09-17", "2026-09-23");
      expect(reports).toEqual([
        { type: "startField:change", detail: "2026-09-17", ...confirmed },
        { type: "endField:change", detail: "2026-09-23", ...confirmed },
        { type: "monthchange", detail: { month: "2026-09" }, ...confirmed },
        {
          type: "change",
          detail: { start: "2026-09-17", end: "2026-09-23", reason: "user" },
          ...confirmed,
        },
      ]);
    });

    it("paints first and keeps the order when a listener takes the end away through disabled-dates", async () => {
      await mount();
      field("start").addEventListener(
        "change",
        firstOnly(() => setValue("disabled-dates", JSON.stringify(["2026-06-08"]))),
      );

      click("2026-06-05");
      click("2026-06-08");
      await tick();

      const confirmed = holding("2026-06-05", "2026-06-08");
      expect(reports).toEqual([
        { type: "startField:change", detail: "2026-06-05", ...confirmed },
        { type: "endField:change", detail: "2026-06-08", ...confirmed },
        {
          type: "change",
          detail: { start: "2026-06-05", end: "2026-06-08", reason: "user" },
          ...confirmed,
        },
        {
          type: "reconcile",
          detail: { start: "2026-06-05", end: "2026-06-07" },
          ...holding("2026-06-05", "2026-06-07", "2026-06-05 – 2026-06-08"),
        },
      ]);
    });

    it("leaves a commit a monthchange listener replaced to the range that replaced it", async () => {
      pinToday();
      await mount();
      root().addEventListener(
        "stimeo--date-range-picker:monthchange",
        firstOnly(() => press(preset("today"))),
      );

      press(preset("thisMonth"));
      await tick();

      const month = holding("2026-09-01", "2026-09-30");
      const today = holding("2026-09-23", "2026-09-23");
      expect(reports).toEqual([
        { type: "startField:change", detail: "2026-09-01", ...month },
        { type: "endField:change", detail: "2026-09-30", ...month },
        { type: "monthchange", detail: { month: "2026-09" }, ...month },
        { type: "startField:change", detail: "2026-09-23", ...today },
        { type: "endField:change", detail: "2026-09-23", ...today },
        {
          type: "change",
          detail: { start: "2026-09-23", end: "2026-09-23", reason: "user" },
          ...today,
        },
      ]);
      // Focus stays where the replacing preset put it.
      expect(document.activeElement).toBe(cell("2026-09-23"));
    });

    it("leaves the fields a replacing commit moved to that commit's reports", async () => {
      await mount();
      field("start").addEventListener(
        "change",
        firstOnly(() => {
          click("2026-06-15");
          click("2026-06-17");
        }),
      );

      click("2026-06-05");
      click("2026-06-08");

      const replacing = holding("2026-06-15", "2026-06-17");
      expect(reports).toEqual([
        { type: "startField:change", detail: "2026-06-05", ...holding("2026-06-05", "2026-06-08") },
        { type: "startField:change", detail: "2026-06-15", ...replacing },
        { type: "endField:change", detail: "2026-06-17", ...replacing },
        {
          type: "change",
          detail: { start: "2026-06-15", end: "2026-06-17", reason: "user" },
          ...replacing,
        },
      ]);
    });

    it("still reports a field a replaced commit moved and the replacing one kept", async () => {
      await mount();
      field("start").addEventListener(
        "change",
        firstOnly(() => {
          click("2026-06-06");
          click("2026-06-08");
        }),
      );

      click("2026-06-05");
      click("2026-06-08");

      const replacing = holding("2026-06-06", "2026-06-08");
      expect(reports).toEqual([
        { type: "startField:change", detail: "2026-06-05", ...holding("2026-06-05", "2026-06-08") },
        { type: "startField:change", detail: "2026-06-06", ...replacing },
        {
          type: "change",
          detail: { start: "2026-06-06", end: "2026-06-08", reason: "user" },
          ...replacing,
        },
        { type: "endField:change", detail: "2026-06-08", ...replacing },
      ]);
    });

    it("sends no change for a commit a listener's own repaint narrowed", async () => {
      await mount();
      field("end").addEventListener(
        "change",
        firstOnly(() => {
          setValue("max", "2026-06-06");
          press(navButton("next"));
        }),
      );

      click("2026-06-05");
      click("2026-06-08");
      await tick();

      // The July grid shows neither end, and the status keeps what the user confirmed.
      const narrowed = { fields: ["2026-06-05", "2026-06-06"], status: "2026-06-05 – 2026-06-08" };
      const confirmed = holding("2026-06-05", "2026-06-08");
      expect(reports).toEqual([
        { type: "startField:change", detail: "2026-06-05", ...confirmed },
        { type: "endField:change", detail: "2026-06-08", ...confirmed },
        { type: "monthchange", detail: { month: "2026-07" }, ...narrowed, selected: [] },
        {
          type: "reconcile",
          detail: { start: "2026-06-05", end: "2026-06-06" },
          ...narrowed,
          selected: [],
        },
      ]);
    });

    it("sends no reconcile for a narrowing a monthchange listener's commit replaced", async () => {
      await mount();
      root().addEventListener(
        "stimeo--date-range-picker:monthchange",
        firstOnly(() => {
          click("2026-07-02");
          click("2026-07-04");
        }),
      );

      // In one task, so the navigation's paint reads the bound before its callback runs.
      setValue("min", "2026-06-15");
      press(navButton("next"));
      await tick();

      const replacing = holding("2026-07-02", "2026-07-04");
      expect(reports).toEqual([
        {
          type: "monthchange",
          detail: { month: "2026-07" },
          fields: ["2026-06-15", "2026-06-20"],
          status: "",
          selected: [],
        },
        { type: "startField:change", detail: "2026-07-02", ...replacing },
        { type: "endField:change", detail: "2026-07-04", ...replacing },
        {
          type: "change",
          detail: { start: "2026-07-02", end: "2026-07-04", reason: "user" },
          ...replacing,
        },
      ]);
    });

    it("starts over when the pending start became unselectable in the task of the second pick", async () => {
      await mount();
      click("2026-06-05");

      setValue("min", "2026-06-06");
      click("2026-06-08");

      expect(reports).toEqual([]);
      expect(cell("2026-06-08").hasAttribute("data-range-start")).toBe(true);
      expect(cell("2026-06-05").hasAttribute("data-range-start")).toBe(false);

      await tick();

      expect(reports).toEqual([]);
      expect([field("start").value, field("end").value]).toEqual(["2026-06-10", "2026-06-20"]);
    });
  });

  // A grid, month label or field the page swaps in — in one task, or ahead of the
  // one in charge that leaves in a later task — is painted with the state on screen,
  // silently. Text and form values stay where they were written.
  describe("targets that change", () => {
    const grid = () =>
      document.querySelector<HTMLElement>(
        "[data-stimeo--date-range-picker-target='grid']",
      ) as HTMLElement;
    const next = () => navButton("next").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const stops = (scope: HTMLElement) =>
      [...scope.querySelectorAll<HTMLElement>("[role='gridcell']")].filter(
        (candidate) => candidate.getAttribute("tabindex") === "0",
      );
    /** Records every report and native change while a swap runs. */
    const watch = () => {
      const heard: string[] = [];
      for (const type of ["change", "monthchange", "reconcile"]) {
        root().addEventListener(`stimeo--date-range-picker:${type}`, () => heard.push(type));
      }
      root().addEventListener("change", (event) =>
        heard.push(`native:${(event.target as Element).tagName}`),
      );
      return heard;
    };

    it("writes the month on screen into a month label that replaces the current one", async () => {
      await mount();
      const original = monthLabel();
      const shown = original.textContent;
      const successor = original.cloneNode() as HTMLElement;
      successor.textContent = "Stale";

      original.replaceWith(successor);
      await tick();

      expect(monthLabel()).toBe(successor);
      expect(successor.textContent).toBe(shown);
    });

    it("writes the month on screen into a month label that stays after an earlier one leaves", async () => {
      await mount();
      const original = monthLabel();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.removeAttribute("id");
      original.after(successor);
      await tick();
      const before = successor.textContent;
      next();
      await tick();
      const shown = original.textContent;
      expect(shown).not.toBe(before);

      original.remove();
      await tick();

      expect(monthLabel()).toBe(successor);
      expect(successor.textContent).toBe(shown);
    });

    it("writes the month on screen into a month label that arrives after the only one left", async () => {
      await mount();
      monthLabel().remove();
      await tick();
      next();
      await tick();

      const late = document.createElement("span");
      late.setAttribute("data-stimeo--date-range-picker-target", "monthLabel");
      root().prepend(late);
      await tick();

      expect(late.textContent).toBe("July 2026");
    });

    it("marks a grid that replaces the current one as multiselectable and paints it", async () => {
      await mount();
      const successor = grid().cloneNode(true) as HTMLElement;
      successor.removeAttribute("aria-multiselectable");
      for (const stale of successor.querySelectorAll("[role='gridcell']")) {
        stale.setAttribute("tabindex", "-1");
      }

      grid().replaceWith(successor);
      await tick();

      expect(grid()).toBe(successor);
      expect(successor.getAttribute("aria-multiselectable")).toBe("true");
      expect(stops(successor)).toHaveLength(1);
    });

    it("marks a grid that stays after an earlier one leaves as multiselectable and paints it", async () => {
      await mount();
      const original = grid();
      const successor = original.cloneNode(true) as HTMLElement;
      successor.removeAttribute("aria-multiselectable");
      original.after(successor);
      await tick();
      click("2026-06-12");
      await tick();
      // While both are present the first grid is the target, and its cells come first.
      expect(original.getAttribute("aria-multiselectable")).toBe("true");
      expect(stops(successor)).toHaveLength(0);

      original.remove();
      await tick();

      expect(grid()).toBe(successor);
      expect(successor.getAttribute("aria-multiselectable")).toBe("true");
      expect(stops(successor)).toHaveLength(1);
      expect(cell("2026-06-12").hasAttribute("data-range-start")).toBe(true);
    });

    it("marks the grid inside the current one as multiselectable once the outer one is a grid no more", async () => {
      await mount();
      const outer = grid();
      const inner = document.createElement("div");
      inner.setAttribute("role", "grid");
      inner.setAttribute("data-stimeo--date-range-picker-target", "grid");
      inner.append(...outer.children);
      outer.append(inner);
      await tick();
      expect(inner.hasAttribute("aria-multiselectable")).toBe(false);

      // The days stay where they are, so nothing but the outer grid leaves the picker.
      outer.removeAttribute("role");
      outer.removeAttribute("data-stimeo--date-range-picker-target");
      await tick();

      expect(grid()).toBe(inner);
      expect(inner.getAttribute("aria-multiselectable")).toBe("true");
      expect(outer.hasAttribute("aria-multiselectable")).toBe(false);
    });

    it("marks a grid that arrives after the only one left as multiselectable", async () => {
      await mount();
      const late = grid().cloneNode(true) as HTMLElement;
      late.removeAttribute("aria-multiselectable");
      grid().remove();
      await tick();

      root().append(late);
      await tick();

      expect(late.getAttribute("aria-multiselectable")).toBe("true");
    });

    it.each(["start", "end"] as const)(
      "writes the confirmed range into a %s field that replaces the current one",
      async (which) => {
        await mount();
        const successor = field(which).cloneNode() as HTMLInputElement;
        successor.value = "2001-01-01";

        field(which).replaceWith(successor);
        await tick();

        expect(successor.value).toBe(which === "start" ? "2026-06-10" : "2026-06-20");
      },
    );

    it.each(["start", "end"] as const)(
      "writes the confirmed range into a %s field that stays after an earlier one leaves",
      async (which) => {
        await mount();
        const original = field(which);
        const successor = original.cloneNode() as HTMLInputElement;
        original.after(successor);
        await tick();
        click("2026-06-12");
        click("2026-06-14");
        await tick();
        const confirmed = which === "start" ? "2026-06-12" : "2026-06-14";
        // While both are present the first field is the target, so the range went there.
        expect(original.value).toBe(confirmed);
        expect(successor.value).toBe(which === "start" ? "2026-06-10" : "2026-06-20");

        original.remove();
        await tick();

        expect(field(which)).toBe(successor);
        expect(successor.value).toBe(confirmed);
      },
    );

    it.each(["start", "end"] as const)(
      "writes the confirmed range into a %s field that arrives after the only one left",
      async (which) => {
        await mount();
        field(which).remove();
        await tick();
        click("2026-06-12");
        click("2026-06-14");
        await tick();

        const late = document.createElement("input");
        late.type = "hidden";
        late.setAttribute("data-stimeo--date-range-picker-target", `${which}Field`);
        root().append(late);
        await tick();

        expect(late.value).toBe(which === "start" ? "2026-06-12" : "2026-06-14");
      },
    );

    it("brings swapped targets up to date without a report, a native change or an announcement", async () => {
      await mount();
      click("2026-06-12");
      click("2026-06-14");
      await tick();
      const announced = status().textContent;
      const heard = watch();
      const label = monthLabel().cloneNode() as HTMLElement;
      const start = field("start").cloneNode() as HTMLInputElement;
      start.value = "";
      const freshStatus = status().cloneNode() as HTMLElement;

      monthLabel().replaceWith(label);
      field("start").replaceWith(start);
      status().replaceWith(freshStatus);
      await tick();

      expect(label.textContent).toBe("June 2026");
      expect(start.value).toBe("2026-06-12");
      expect(heard).toEqual([]);
      // The status announces what the user confirms, so a swap leaves the new one empty.
      expect(announced).toBe("2026-06-12 – 2026-06-14");
      expect(freshStatus.textContent).toBe("");
    });

    it("announces the next confirmation in a status replaced in one task", async () => {
      await mount();
      click("2026-06-12");
      click("2026-06-14");
      await tick();
      const successor = status().cloneNode() as HTMLElement;
      status().replaceWith(successor);
      await tick();
      expect(successor.textContent).toBe("");

      click("2026-06-15");
      click("2026-06-18");
      await tick();

      expect(successor.textContent).toBe("2026-06-15 – 2026-06-18");
    });

    it("announces the next confirmation in the status that stays after an earlier one leaves", async () => {
      await mount();
      click("2026-06-12");
      click("2026-06-14");
      await tick();
      const original = status();
      const successor = original.cloneNode() as HTMLElement;
      original.after(successor);
      await tick();
      original.remove();
      await tick();

      click("2026-06-15");
      click("2026-06-18");
      await tick();

      expect(status()).toBe(successor);
      expect(successor.textContent).toBe("2026-06-15 – 2026-06-18");
    });

    it("keeps working when its only month label, field or grid leaves", async () => {
      // Any error Stimulus catches here fails the test (tests/setup/fatal-stimulus-errors.ts).
      await mount();

      monthLabel().remove();
      field("start").remove();
      field("end").remove();
      await tick();
      next();
      grid().remove();
      await tick();
    });

    it("writes nothing into targets that stay once disconnected", async () => {
      await mount();
      const instance = controller();
      const label = monthLabel();
      const labelAfter = label.cloneNode() as HTMLElement;
      labelAfter.textContent = "Page";
      label.after(labelAfter);
      const start = field("start");
      const startAfter = start.cloneNode() as HTMLInputElement;
      startAfter.value = "2001-01-01";
      start.after(startAfter);
      const gridNow = grid();
      const gridAfter = document.createElement("div");
      gridAfter.setAttribute("data-stimeo--date-range-picker-target", "grid");
      gridNow.after(gridAfter);
      await tick();

      instance.disconnect();
      label.remove();
      start.remove();
      gridNow.remove();
      instance.monthLabelTargetDisconnected(label);
      instance.startFieldTargetDisconnected(start);
      instance.gridTargetDisconnected(gridNow);
      await tick();

      expect(labelAfter.textContent).toBe("Page");
      expect(startAfter.value).toBe("2001-01-01");
      expect(gridAfter.hasAttribute("aria-multiselectable")).toBe(false);
    });

    it("gives a grid that loses its token its own aria-multiselectable back", async () => {
      await mount();
      const original = grid();
      expect(original.getAttribute("aria-multiselectable")).toBe("true");

      original.removeAttribute("data-stimeo--date-range-picker-target");
      await tick();

      expect(original.isConnected).toBe(true);
      expect(original.hasAttribute("aria-multiselectable")).toBe(false);
    });

    it("keeps a value the page wrote on a grid that loses its token", async () => {
      await mount();
      const original = grid();
      original.setAttribute("aria-multiselectable", "false");

      original.removeAttribute("data-stimeo--date-range-picker-target");
      await tick();

      expect(original.getAttribute("aria-multiselectable")).toBe("false");
    });

    it("gives the grid its own aria-multiselectable back when the identifier leaves", async () => {
      await mount();
      const original = grid();

      root().setAttribute("data-controller", "");
      await tick();

      expect(original.hasAttribute("aria-multiselectable")).toBe(false);
    });

    it("keeps aria-multiselectable on a grid that moves within the picker", async () => {
      await mount();
      const original = grid();
      const writes: Array<string | null> = [];
      const observer = new MutationObserver((records) => {
        for (const record of records)
          writes.push(original.getAttribute(record.attributeName ?? ""));
      });
      observer.observe(original, { attributes: true, attributeFilter: ["aria-multiselectable"] });

      root().append(original);
      await tick();
      observer.disconnect();

      // Not taken off and put back: the grid stays the target, so nothing is given back.
      expect(writes).toEqual([]);
      expect(original.getAttribute("aria-multiselectable")).toBe("true");
    });
  });
});

describe("DateRangePickerController selected-day label", () => {
  let application: Application | undefined;

  const cells = (authored: (index: number) => string) => {
    let rows = "";
    for (let index = 0; index < 42; index++) {
      if (index % 7 === 0) rows += '<div role="row">';
      rows += `<button type="button" role="gridcell" tabindex="-1" ${authored(index)}
        data-stimeo--date-range-picker-target="cell"
        data-action="click->stimeo--date-range-picker#selectDate
                     mouseenter->stimeo--date-range-picker#previewTo
                     focus->stimeo--date-range-picker#previewTo
                     keydown->stimeo--date-range-picker#onKeydown"></button>`;
      if (index % 7 === 6) rows += "</div>";
    }
    return rows;
  };

  const mount = async ({
    label = "{date}, selected",
    attributes = "",
    authored = () => "",
  }: {
    label?: string;
    attributes?: string;
    authored?: (index: number) => string;
  } = {}) => {
    document.body.innerHTML = `
      <div id="drp" data-controller="stimeo--date-range-picker"
           ${label === "" ? "" : `data-stimeo--date-range-picker-selected-label-value="${label}"`}
           ${attributes}>
        <span id="drp-month" data-stimeo--date-range-picker-target="monthLabel"></span>
        <div role="grid" aria-labelledby="drp-month"
             data-stimeo--date-range-picker-target="grid">${cells(authored)}</div>
        <span role="status" aria-live="polite"
              data-stimeo--date-range-picker-target="status"></span>
        <input id="start" type="hidden" value="2026-06-10"
               data-stimeo--date-range-picker-target="startField" />
        <input id="end" type="hidden" value="2026-06-20"
               data-stimeo--date-range-picker-target="endField" />
      </div>`;
    application = Application.start();
    application.register("stimeo--date-range-picker", DateRangePickerController);
    await tick();
  };

  const root = () => document.getElementById("drp") as HTMLElement;
  const controller = () =>
    application?.getControllerForElementAndIdentifier(
      root(),
      "stimeo--date-range-picker",
    ) as DateRangePickerController;
  const cellList = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-stimeo--date-range-picker-target='cell']"),
    );
  const cell = (date: string) => {
    const found = cellList().find((candidate) => candidate.getAttribute("data-date") === date);
    if (!found) throw new Error(`No cell shows ${date}`);
    return found;
  };
  const click = (date: string) =>
    cell(date).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  /** Every cell that carries an `aria-label`, as its date and that label. */
  const labelled = () =>
    cellList()
      .filter((candidate) => candidate.hasAttribute("aria-label"))
      .map((candidate) => [
        candidate.getAttribute("data-date"),
        candidate.getAttribute("aria-label"),
      ]);
  const leaseRecords = () =>
    document.querySelectorAll("[data-stimeo--date-range-picker-aria-label-lease]").length;

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("names both confirmed endpoints from the template and no other day", async () => {
    await mount();

    expect(labelled()).toEqual([
      ["2026-06-10", "June 10, 2026, selected"],
      ["2026-06-20", "June 20, 2026, selected"],
    ]);
  });

  it("fills {day} with the day number the cell shows", async () => {
    await mount({ label: "{day}, selected" });

    expect(labelled()).toEqual([
      ["2026-06-10", "10, selected"],
      ["2026-06-20", "20, selected"],
    ]);
  });

  it("leaves every aria-label alone while no template is declared", async () => {
    await mount({ label: "", authored: (index) => `aria-label="Authored ${index}"` });
    const authored = Array.from({ length: 42 }, (_, index) => `Authored ${index}`);

    expect(cellList().map((candidate) => candidate.getAttribute("aria-label"))).toEqual(authored);
    click("2026-06-12");
    click("2026-06-16");
    expect(cellList().map((candidate) => candidate.getAttribute("aria-label"))).toEqual(authored);
    expect(leaseRecords()).toBe(0);
  });

  it("names no day from a template that fills to nothing but whitespace", async () => {
    await mount({ label: "   " });

    expect(labelled()).toEqual([]);
    expect(leaseRecords()).toBe(0);
  });

  it("builds no long-date formatter while no template is declared", async () => {
    const NativeDateTimeFormat = Intl.DateTimeFormat;
    const longDates: unknown[] = [];
    const RecordingDateTimeFormat = new Proxy(NativeDateTimeFormat, {
      construct(target, argumentsList, newTarget) {
        const options = argumentsList[1] as Intl.DateTimeFormatOptions | undefined;
        if (options?.dateStyle === "long") longDates.push(argumentsList[0]);
        return Reflect.construct(target, argumentsList, newTarget);
      },
    });
    Object.defineProperty(Intl, "DateTimeFormat", {
      configurable: true,
      writable: true,
      value: RecordingDateTimeFormat,
    });

    try {
      await mount({ label: "" });
      click("2026-06-12");
      click("2026-06-16");
      expect(longDates).toEqual([]);

      // The same recorder sees the formatter once a template asks for a date.
      await writeValueAttribute(
        root(),
        "data-stimeo--date-range-picker-selected-label-value",
        "{date}",
      );
      await tick();
      expect(labelled()).toEqual([
        ["2026-06-12", "June 12, 2026"],
        ["2026-06-16", "June 16, 2026"],
      ]);
      expect(longDates).toEqual(["en"]);
    } finally {
      Object.defineProperty(Intl, "DateTimeFormat", {
        configurable: true,
        writable: true,
        value: NativeDateTimeFormat,
      });
    }
  });

  it("has painted the names by the time a confirmation is reported", async () => {
    await mount();
    const seen: (string | null)[][] = [];
    root().addEventListener("stimeo--date-range-picker:change", (event) => {
      const { start, end } = (event as CustomEvent<{ start: string; end: string }>).detail;
      seen.push([cell(start).getAttribute("aria-label"), cell(end).getAttribute("aria-label")]);
    });

    click("2026-06-12");
    click("2026-06-16");

    expect(seen).toEqual([["June 12, 2026, selected", "June 16, 2026, selected"]]);
  });

  it("writes a name again on the next paint after the page wrote over it", async () => {
    await mount();
    const start = cell("2026-06-10");
    start.setAttribute("aria-label", "Page");

    click("2026-06-12");

    expect(start.getAttribute("aria-label")).toBe("June 10, 2026, selected");
  });

  it("leaves a value the page wrote over a name once the range moves on", async () => {
    await mount();
    const start = cell("2026-06-10");
    start.setAttribute("aria-label", "Page");

    // The first click paints, which would write the name again, so the page
    // writes after it and before the confirmation.
    click("2026-06-12");
    start.setAttribute("aria-label", "Page");
    click("2026-06-16");

    expect(start.getAttribute("aria-label")).toBe("Page");
    expect(labelled()).toEqual([
      ["2026-06-10", "Page"],
      ["2026-06-12", "June 12, 2026, selected"],
      ["2026-06-16", "June 16, 2026, selected"],
    ]);
  });

  it("keeps the names on the confirmed range until a new one is confirmed", async () => {
    await mount();

    click("2026-06-12");
    expect(labelled()).toEqual([
      ["2026-06-10", "June 10, 2026, selected"],
      ["2026-06-20", "June 20, 2026, selected"],
    ]);

    click("2026-06-16");
    expect(labelled()).toEqual([
      ["2026-06-12", "June 12, 2026, selected"],
      ["2026-06-16", "June 16, 2026, selected"],
    ]);
  });

  it("names the one day of a single-day range once", async () => {
    await mount();

    click("2026-06-14");
    click("2026-06-14");

    expect(labelled()).toEqual([["2026-06-14", "June 14, 2026, selected"]]);
  });

  it("moves a name with the end a tightened max narrows", async () => {
    await mount({ attributes: 'data-stimeo--date-range-picker-max-value="2026-06-30"' });

    await writeValueAttribute(root(), "data-stimeo--date-range-picker-max-value", "2026-06-18");
    await tick();

    expect(labelled()).toEqual([
      ["2026-06-10", "June 10, 2026, selected"],
      ["2026-06-18", "June 18, 2026, selected"],
    ]);
  });

  it("names an endpoint in whichever cell a month move shows it, or none", async () => {
    await mount();
    click("2026-06-29");
    click("2026-06-30");
    const june = cell("2026-06-30");

    controller().next();
    await tick();

    // July's grid still shows 29 and 30 June, in its first row.
    expect(cell("2026-06-30")).not.toBe(june);
    expect(labelled()).toEqual([
      ["2026-06-29", "June 29, 2026, selected"],
      ["2026-06-30", "June 30, 2026, selected"],
    ]);

    controller().next();
    await tick();

    // August's grid shows neither.
    expect(labelled()).toEqual([]);
  });

  it("repaints the names when the template changes and takes them back when it is emptied", async () => {
    await mount();

    await writeValueAttribute(
      root(),
      "data-stimeo--date-range-picker-selected-label-value",
      "{day} (chosen)",
    );
    await tick();
    expect(labelled()).toEqual([
      ["2026-06-10", "10 (chosen)"],
      ["2026-06-20", "20 (chosen)"],
    ]);

    await writeValueAttribute(root(), "data-stimeo--date-range-picker-selected-label-value", "");
    await tick();
    expect(labelled()).toEqual([]);
    expect(leaseRecords()).toBe(0);
  });

  it("formats {date} in the picker's locale and follows a locale change", async () => {
    await mount({
      label: "{date}、選択中",
      attributes: 'data-stimeo--date-range-picker-locale-value="ja"',
    });
    expect(labelled()).toEqual([
      ["2026-06-10", "2026年6月10日、選択中"],
      ["2026-06-20", "2026年6月20日、選択中"],
    ]);

    await writeValueAttribute(root(), "data-stimeo--date-range-picker-locale-value", "en");
    await tick();
    expect(labelled()).toEqual([
      ["2026-06-10", "June 10, 2026、選択中"],
      ["2026-06-20", "June 20, 2026、選択中"],
    ]);
  });

  it("follows a changed ancestor language at the next paint", async () => {
    await mount();
    document.documentElement.lang = "ja";
    expect(labelled()).toEqual([
      ["2026-06-10", "June 10, 2026, selected"],
      ["2026-06-20", "June 20, 2026, selected"],
    ]);

    click("2026-06-12");

    expect(labelled()).toEqual([
      ["2026-06-10", "2026年6月10日, selected"],
      ["2026-06-20", "2026年6月20日, selected"],
    ]);
  });

  it("covers an authored aria-label only while its day is an endpoint", async () => {
    await mount({ authored: (index) => `aria-label="Authored ${index}"` });
    const start = cell("2026-06-10");
    const authored = (candidate: HTMLElement) => `Authored ${cellList().indexOf(candidate)}`;
    expect(start.getAttribute("aria-label")).toBe("June 10, 2026, selected");

    click("2026-06-12");
    click("2026-06-16");

    expect(start.getAttribute("aria-label")).toBe(authored(start));
    expect(cell("2026-06-12").getAttribute("aria-label")).toBe("June 12, 2026, selected");
    expect(cell("2026-06-13").getAttribute("aria-label")).toBe(authored(cell("2026-06-13")));
  });

  it("gives the authored aria-label back when the cell stops being a target", async () => {
    await mount({ authored: (index) => `aria-label="Authored ${index}"` });
    const start = cell("2026-06-10");
    const authored = `Authored ${cellList().indexOf(start)}`;

    start.removeAttribute("data-stimeo--date-range-picker-target");
    await tick();

    expect(start.getAttribute("aria-label")).toBe(authored);
    expect(start.hasAttribute("data-stimeo--date-range-picker-aria-label-lease")).toBe(false);
  });

  it("keeps the name on an endpoint that moves within the picker", async () => {
    await mount();
    const start = cell("2026-06-10");

    // Out of the grid and back in the place it had, so it still shows the same day.
    start.parentElement?.insertBefore(start, start.nextElementSibling);
    await tick();

    expect(start.getAttribute("aria-label")).toBe("June 10, 2026, selected");
    expect(start.hasAttribute("data-stimeo--date-range-picker-aria-label-lease")).toBe(true);
  });

  it("gives an endpoint back that stopped being a cell while the picker was away", async () => {
    await mount();
    const picker = root();
    const start = cell("2026-06-10");
    picker.remove();
    await tick();
    start.removeAttribute("data-stimeo--date-range-picker-target");
    document.body.append(picker);
    await tick();

    expect(start.hasAttribute("aria-label")).toBe(false);
  });

  it("keeps the names while the picker moves within the page", async () => {
    await mount();
    const start = cell("2026-06-10");
    const returnLease = vi.spyOn(AttributeLease.prototype, "return");
    const destination = document.createElement("aside");
    document.body.append(destination);

    destination.append(root());
    await tick();

    expect(root().isConnected).toBe(true);
    expect(start.getAttribute("aria-label")).toBe("June 10, 2026, selected");
    expect(
      returnLease.mock.calls.some(
        ([element], call) => element === start && returnLease.mock.results[call]?.value === true,
      ),
    ).toBe(false);
  });

  it("gives the names back when the controller identifier leaves", async () => {
    await mount();
    const start = cell("2026-06-10");
    const end = cell("2026-06-20");

    root().removeAttribute("data-controller");
    await tick();

    expect(start.hasAttribute("aria-label")).toBe(false);
    expect(end.hasAttribute("aria-label")).toBe(false);
    expect(leaseRecords()).toBe(0);
  });

  it("gives back a name written before the cell target was observed when the identifier leaves", async () => {
    await mount();
    const start = cell("2026-06-10");
    const fresh = document.createElement("button");
    fresh.type = "button";
    fresh.setAttribute("role", "gridcell");
    fresh.setAttribute("tabindex", "-1");
    fresh.setAttribute("data-stimeo--date-range-picker-target", "cell");
    fresh.setAttribute("data-action", start.getAttribute("data-action") ?? "");

    // The paint a click runs reaches the new cell in the same turn, before its
    // target connection has been delivered.
    start.replaceWith(fresh);
    click("2026-06-12");
    expect(fresh.getAttribute("aria-label")).toBe("June 10, 2026, selected");
    root().removeAttribute("data-controller");
    await tick();

    expect(fresh.isConnected).toBe(true);
    expect(fresh.hasAttribute("aria-label")).toBe(false);
    expect(leaseRecords()).toBe(0);
  });

  it("reports nothing for a repaint that only changes the names", async () => {
    await mount();
    const reports: string[] = [];
    for (const name of ["change", "reconcile", "monthchange"]) {
      root().addEventListener(`stimeo--date-range-picker:${name}`, () => reports.push(name));
    }
    for (const id of ["start", "end"]) {
      document.getElementById(id)?.addEventListener("change", () => reports.push(`${id} change`));
    }
    const status = root().querySelector("[role=status]")?.textContent;

    await writeValueAttribute(
      root(),
      "data-stimeo--date-range-picker-selected-label-value",
      "{day} picked",
    );
    await tick();

    expect(labelled()).toEqual([
      ["2026-06-10", "10 picked"],
      ["2026-06-20", "20 picked"],
    ]);
    expect(reports).toEqual([]);
    expect(root().querySelector("[role=status]")?.textContent).toBe(status);
  });

  it("writes a name back after a morph strips it from an endpoint", async () => {
    await mount();
    const start = cell("2026-06-10");
    start.removeAttribute("aria-label");
    start.removeAttribute("data-stimeo--date-range-picker-aria-label-lease");

    root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    await tick();

    expect(labelled()).toEqual([
      ["2026-06-10", "June 10, 2026, selected"],
      ["2026-06-20", "June 20, 2026, selected"],
    ]);
  });

  it("keeps the endpoints named on a page restored from the cache, and still takes the names back", async () => {
    await mount();
    click("2026-06-12");
    click("2026-06-16");
    if (!application) throw new Error("Expected a started application");

    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--date-range-picker", DateRangePickerController),
    );

    expect(labelled()).toEqual([
      ["2026-06-12", "June 12, 2026, selected"],
      ["2026-06-16", "June 16, 2026, selected"],
    ]);
    await writeValueAttribute(root(), "data-stimeo--date-range-picker-selected-label-value", "");
    await tick();
    expect(labelled()).toEqual([]);
    expect(leaseRecords()).toBe(0);
  });

  it("names only the endpoints on a restored page that shows them in other cells", async () => {
    // The month on screen is not in the markup: a restored copy opens on the
    // month of the start, so days that July's grid showed sit in other cells.
    await mount();
    click("2026-06-29");
    click("2026-06-30");
    controller().next();
    await tick();
    const positions = () =>
      ["2026-06-29", "2026-06-30"].map((date) => cellList().indexOf(cell(date)));
    const earlier = positions();
    if (!application) throw new Error("Expected a started application");

    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--date-range-picker", DateRangePickerController),
    );

    expect(positions()).not.toEqual(earlier);
    expect(labelled()).toEqual([
      ["2026-06-29", "June 29, 2026, selected"],
      ["2026-06-30", "June 30, 2026, selected"],
    ]);
    expect(leaseRecords()).toBe(2);
  });

  it("speaks a named endpoint, and an inner day as it was", async () => {
    await mount();

    expect(await captureSpeech({ container: cell("2026-06-10"), steps: 0 })).toEqual([
      "gridcell, June 10, 2026, selected, selected",
    ]);
    expect(await captureSpeech({ container: cell("2026-06-11"), steps: 0 })).toEqual([
      "gridcell, 11, not selected",
    ]);
  });

  it("has no machine-detectable a11y violations with named endpoints", async () => {
    await mount();

    await expectNoA11yViolations(root());
  });
});

/** What DateRangePickerController writes, or reads, while the token of one of its targets is briefly away. */
describe("DateRangePickerController with a target that is briefly not one", () => {
  gap.describeTargetGap([
    ...gap.gapCases(
      "date-range-picker",
      DateRangePickerController,
      (part) => `
    <span ${part("monthLabel")}></span>
    <div ${part("grid")} role="grid" aria-label="Days">
      ${gap.days("date-range-picker", "cell", "selectDate")}
    </div>
    <input ${part("startField")} type="hidden" value="2026-06-10">
    <input ${part("endField")} type="hidden" value="2026-06-20">
    <p ${part("status")}></p>`,
      'data-stimeo--date-range-picker-locale-value="en"',
      Object.fromEntries(
        Object.entries({
          startField: ".value",
          endField: ".value",
          status: ".textContent",
        }).map(([target, property]) => {
          const range = (from: string, to: string) => () => {
            byId(from).click();
            byId(to).click();
          };
          const item = gap.mirrored(property, range("d15", "d18"), range("d8", "d11"));
          // A live region says each range once, on the element in use.
          return [
            target,
            target === "status" ? { ...item, former: "before", carries: true } : item,
          ];
        }),
      ) as Record<string, gap.GapStates>,
    ),

    ...gap.gapCases(
      "date-range-picker",
      DateRangePickerController,
      (part) => `
    <span ${part("monthLabel")}></span>
    <div ${part("grid")} role="grid" aria-label="Days">
      ${gap.days("date-range-picker", "cell", "selectDate")}
    </div>
    <input ${part("startField")} type="hidden" value="2026-06-10">
    <input ${part("endField")} type="hidden" value="2026-06-20">`,
      'data-stimeo--date-range-picker-locale-value="en"',
      {
        monthLabel: gap.mirrored(
          ".textContent",
          (controller) => void controller.next?.(),
          (controller) => void controller.prev?.(),
        ),
      },
    ),
  ]);
});
