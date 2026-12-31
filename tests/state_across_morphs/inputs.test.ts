import { describe, expect, it, onTestFinished, vi } from "vitest";
import { DateRangePickerController } from "../../src/controllers/date_range_picker_controller";
import { EditableController } from "../../src/controllers/editable_controller";
import {
  cleanUpMorphPage,
  connected,
  events,
  listen,
  morphs,
  refresh,
  start,
} from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { press } from "../helpers/keyboard";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/**
 * Inputs and choices across Turbo morphs. What a form submits follows the server, as a plain
 * control does, and what a component shows never says another value than the one it submits.
 */

cleanUpMorphPage();

const target = <T extends HTMLElement = HTMLElement>(name: string) =>
  query<T>(`[data-controller] [data-stimeo-part="${name}"]`);

describe("date-range-picker across Turbo morphs", () => {
  const part = (name: string) =>
    `data-stimeo-part="${name}" data-stimeo--date-range-picker-target="${name}"`;
  const picker = (from: string, to: string, { ids = true, min = "" } = {}) => `
    <div ${ids ? 'id="stay"' : ""} data-controller="stimeo--date-range-picker"
         data-stimeo--date-range-picker-min-value="${min}">
      <button type="button" data-action="stimeo--date-range-picker#next">Next</button>
      <span ${part("monthLabel")}></span>
      <div role="grid" aria-label="Stay" ${part("grid")}>
        ${`<span role="gridcell" tabindex="-1" ${part("cell")}
            data-action="click->stimeo--date-range-picker#selectDate"></span>`.repeat(42)}
      </div>
      <input type="hidden" ${ids ? 'id="from"' : ""} value="${from}" ${part("startField")}>
      <input type="hidden" ${ids ? 'id="to"' : ""} value="${to}" ${part("endField")}>
    </div>`;
  const cell = (date: string) =>
    query(`[data-date="${date}"][data-outside="false"], [data-date="${date}"]`);
  const submitted = () => [
    target<HTMLInputElement>("startField").value,
    target<HTMLInputElement>("endField").value,
  ];
  const shown = () =>
    [...document.querySelectorAll('[aria-selected="true"]')].map((each) =>
      each.getAttribute("data-date"),
    );
  const pick = (...dates: string[]) => {
    for (const date of dates) cell(date).click();
  };
  const begin = async (page: string) => {
    await start(page, { "date-range-picker": DateRangePickerController });
    listen("change", "stimeo--date-range-picker:change", "stimeo--date-range-picker:reconcile");
  };
  const reconciled = (from: string, to: string) => [
    `reconcile ${JSON.stringify({ start: from, end: to })}`,
  ];
  const before = ["2126-06-10", "2126-06-20"] as const;
  const after = ["2126-06-01", "2126-06-02"] as const;

  it.each(morphs)(
    "follows a range the server changed in %s, and says so once",
    async (_, morph) => {
      await begin(picker(...before));
      await morph(picker(...after));
      expect([submitted(), shown(), events]).toEqual([
        [...after],
        [...after],
        reconciled(...after),
      ]);
    },
  );

  it("returns to the server's range after the user confirmed another", async () => {
    await begin(picker(...before));
    pick("2126-06-03", "2126-06-05");
    expect([submitted(), shown()]).toEqual([
      ["2126-06-03", "2126-06-05"],
      ["2126-06-03", "2126-06-05"],
    ]);
    events.length = 0;
    await refresh(picker(...before));
    expect([submitted(), shown(), events]).toEqual([
      [...before],
      [...before],
      reconciled(...before),
    ]);
  });

  it.each([true, false])("shows another item its own range (ids: %s)", async (ids) => {
    await begin(picker(...before, { ids }));
    const other = ids
      ? picker(...after)
          .replaceAll('id="from"', 'id="from-2"')
          .replaceAll('id="to"', 'id="to-2"')
      : picker(...after, { ids });
    await refresh(other);
    expect([submitted(), shown(), events]).toEqual([[...after], [...after], reconciled(...after)]);
  });

  it("clears the range where the server renders none", async () => {
    await begin(picker(...before));
    await refresh(picker("", ""));
    expect([submitted(), shown(), events]).toEqual([["", ""], [], reconciled("", "")]);
  });

  it("says nothing where the server renders the range it had", async () => {
    await begin(picker("2126-06-05", "2126-06-20", { min: "2126-06-10" }));
    expect(submitted()).toEqual([...before]);
    await refresh(picker("2126-06-05", "2126-06-20", { min: "2126-06-10" }));
    expect([submitted(), shown(), events]).toEqual([[...before], [...before], []]);
  });

  it("keeps the month on screen and the selection in progress", async () => {
    await begin(picker(...before));
    query("button").click();
    pick("2126-07-08");
    await refresh(picker(...after));
    expect(target("monthLabel").textContent).toContain("July");
    expect(submitted()).toEqual([...after]);
    pick("2126-07-11");
    expect(submitted()).toEqual(["2126-07-08", "2126-07-11"]);
  });

  it("follows the server before a month a listener of the morph moves to", async () => {
    await begin(picker(...before));
    const move = () => query("button").click();
    byId("stay").addEventListener("turbo:morph-element", move, { once: true });
    byId("page").addEventListener("turbo:morph-element", move, { once: true });
    await refresh(picker(...after));
    expect([submitted(), events]).toEqual([[...after], reconciled(...after)]);
  });

  it("keeps the confirmed range in a field that takes another's place outside a morph", async () => {
    await begin(picker(...before));
    const field = target<HTMLInputElement>("startField");
    const next = field.cloneNode() as HTMLInputElement;
    next.setAttribute("value", "2126-06-01");
    field.replaceWith(next);
    await tick();
    expect([submitted(), events]).toEqual([[...before], []]);
  });

  it("leaves the range of a picker without fields alone", async () => {
    const page = picker("", "").replace(/<input[^>]*>/g, "");
    await begin(page);
    query("button").click();
    const year = new Date().getFullYear();
    const [first, second] = [...document.querySelectorAll<HTMLElement>('[data-outside="false"]')];
    first?.click();
    second?.click();
    const confirmed = shown();
    expect(confirmed).toHaveLength(2);
    expect(confirmed[0]).toContain(String(year).slice(0, 2));
    events.length = 0;
    await refresh(page);
    expect([shown(), events]).toEqual([confirmed, []]);
  });

  describe("while the mark of a cell is away", () => {
    const cells = () => [...document.querySelectorAll<HTMLElement>('[role="gridcell"]')];
    const dates = () => cells().map((each) => each.getAttribute("data-date"));

    it("paints every day in its place", async () => {
      await begin(picker(...before));
      const [first] = cells() as [HTMLElement];
      first.removeAttribute("data-stimeo--date-range-picker-target");
      query("button").click();
      first.setAttribute("data-stimeo--date-range-picker-target", "cell");
      await tick();
      const painted = dates();
      query("button").click();
      await refresh(picker(...before));
      expect(painted[0]).toBe("2126-06-30");
      expect(painted[41]).toBe("2126-08-10");
      expect(new Set(painted).size).toBe(42);
    });

    it("still takes the day the user clicks", async () => {
      await begin(picker(...before));
      const day = cell("2126-06-12");
      day.removeAttribute("data-stimeo--date-range-picker-target");
      pick("2126-06-12", "2126-06-14");
      expect(submitted()).toEqual(["2126-06-12", "2126-06-14"]);
    });

    it("paints a cell that arrives later, and closes the gap of one that left", async () => {
      await begin(picker(...before));
      const last = cells().at(-1) as HTMLElement;
      last.remove();
      const late = last.cloneNode() as HTMLElement;
      late.removeAttribute("data-date");
      await tick();
      target("grid").append(late);
      await tick();
      expect(late.getAttribute("data-date")).toBe(last.getAttribute("data-date"));
      (cells()[0] as HTMLElement).remove();
      await tick();
      expect(dates()[0]).toBe(last.getAttribute("data-date") && "2126-05-26");
    });
  });
});

describe("editable across Turbo morphs", () => {
  interface Page {
    readonly value?: string;
    /** The ids of the display and the input, `null` for a page without any. */
    readonly ids?: readonly [string, string] | null;
    readonly submitOnBlur?: boolean;
    readonly inputFirst?: boolean;
    readonly multiline?: boolean;
  }
  const editor = (page: Page = {}) => {
    const { value = "Alpha", ids = ["shown", "field"], submitOnBlur = true } = page;
    const id = (index: 0 | 1) => (ids ? `id="${ids[index]}"` : "");
    const display = `<button type="button" ${id(0)} data-stimeo--editable-target="display"
      data-action="stimeo--editable#edit">${value}</button>`;
    const attributes = `${id(1)} name="title" aria-label="Title" hidden
      data-stimeo--editable-target="input"
      data-action="keydown->stimeo--editable#onKeydown"`;
    const input = page.multiline
      ? `<textarea ${attributes}>${value}</textarea>`
      : `<input ${attributes} value="${value}">`;
    return `<div data-controller="stimeo--editable"
      data-stimeo--editable-submit-on-blur-value="${submitOnBlur}">
      ${page.inputFirst ? input + display : display + input}
      <button type="button" id="inside" data-action="stimeo--editable#save">Save</button></div>`;
  };
  const root = () => query("[data-controller]");
  const display = () => query('[data-stimeo--editable-target="display"]');
  const input = () => query<HTMLInputElement>('[data-stimeo--editable-target="input"]');
  /** Opens the editor and types a draft with the caret inside it. */
  const draft = (text = "Draft") => {
    display().click();
    expect(document.activeElement).toBe(input());
    input().value = text;
    input().setSelectionRange(2, 3);
  };
  const begin = async (page: Page = {}) => {
    await start(editor(page), { editable: EditableController });
    listen("stimeo--editable:change", "stimeo--editable:cancel");
  };
  const state = () => ({
    mode: root().dataset.mode,
    shown: display().textContent,
    hidden: [display().hidden, input().hidden],
    value: input().value,
    focus: document.activeElement === input() ? "input" : document.activeElement?.localName,
    events: [...events],
  });
  /** The input reports the loss of the focus while Turbo renders it, as Chromium does. */
  const blursAtOnce = () => {
    const before = input();
    const observer = (event: Event) => {
      const { attributeName } = (event as CustomEvent<{ attributeName: string }>).detail;
      if (event.target !== before || attributeName !== "hidden" || event.defaultPrevented) return;
      before.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    };
    document.addEventListener("turbo:before-morph-attribute", observer, { once: true });
  };

  /** Has `focus()` do nothing for an element that is hidden, for the rest of the test, as in an engine. */
  const focusOnlyWhatShows = () => {
    vi.mocked(HTMLElement.prototype.focus).mockRestore?.();
    const { focus } = HTMLElement.prototype;
    const spy = vi.spyOn(HTMLElement.prototype, "focus");
    spy.mockImplementation(function (this: HTMLElement, options) {
      if (!this.closest("[hidden]")) focus.call(this, options);
    });
    onTestFinished(() => spy.mockRestore());
    return spy;
  };

  it("shows the mode again after a morph while nothing is edited", async () => {
    await begin();
    expect(root().dataset.mode).toBe("display");
    await refresh(editor());
    expect(state()).toMatchObject({ mode: "display", hidden: [false, true], events: [] });
  });

  it("takes no focus for another value while nothing is edited", async () => {
    await begin();
    await refresh(editor({ value: "Beta" }));
    expect(state()).toMatchObject({ mode: "display", shown: "Beta", value: "Beta", focus: "body" });
  });

  describe.each(morphs)("a morph of %s", (_, morph) => {
    it.each([
      ["submitOnBlur", {}],
      ["no submitOnBlur", { submitOnBlur: false }],
      ["the input first", { inputFirst: true }],
      ["a textarea", { multiline: true }],
    ])("keeps the edit, its draft and the caret where nothing changed (%s)", async (_, page) => {
      await begin(page);
      draft();
      blursAtOnce();
      await morph(editor(page));
      expect(state()).toEqual({
        mode: "editing",
        shown: "Alpha",
        hidden: [true, false],
        value: "Draft",
        focus: "input",
        events: [],
      });
      expect([input().selectionStart, input().selectionEnd]).toEqual([2, 3]);

      query("#inside").click();
      expect(events).toEqual(['change {"value":"Draft","previous":"Alpha"}']);
      expect(display().textContent).toBe("Draft");
    });

    it.each([
      ["the server's value changed", {}, { value: "Beta" }],
      ["the input first and another value", { inputFirst: true }, { value: "Beta" }],
      ["a textarea and another value", { multiline: true }, { value: "Beta" }],
      ["another item", {}, { value: "Beta", ids: ["shown-2", "field-2"] as const }],
      ["another item of the same value", {}, { ids: ["shown-2", "field-2"] as const }],
      ["another input", {}, { ids: ["shown", "field-2"] as const }],
      [
        "another display as empty as the first",
        { value: "" },
        { value: "", ids: ["shown-2", "field"] as const },
      ],
      ["elements without ids", { ids: null }, { value: "Beta" }],
      ["elements without ids and the same value", { ids: null }, {}],
      ["no submitOnBlur", { submitOnBlur: false }, { value: "Beta" }],
    ])("drops the draft without a save or a report: %s", async (_, page, change) => {
      await begin(page);
      draft();
      blursAtOnce();
      const next = { ...page, ...change };
      const value = "value" in change ? change.value : "Alpha";
      const focus = vi.spyOn(HTMLElement.prototype, "focus");
      await morph(editor(next));
      expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]);
      focus.mockRestore();
      expect(state()).toEqual({
        mode: "display",
        shown: value,
        hidden: [false, true],
        value,
        focus: "button",
        events: [],
      });
      expect(document.activeElement).toBe(display());

      display().click();
      expect(state()).toMatchObject({ mode: "editing", value, focus: "input" });
    });
  });

  describe("where the page moves the focus to what the morph takes away", () => {
    const NOTES =
      '<button type="button" id="last">Last</button><p id="note" tabindex="-1">Note</p>';
    const beside = (page: Page, notes: string) =>
      `<p id="ahead">Page</p>${editor(page)}<div id="notes">${notes}</div>`;
    /** Opens the editor, and has the page send the focus through `to` as it hears of `heard`. */
    const open = async (page: Page, heard: string, ...to: string[]) => {
      await start(beside(page, NOTES), { editable: EditableController });
      listen("stimeo--editable:change", "stimeo--editable:cancel");
      events.length = 0;
      draft();
      const hear = ({ target }: Event) => {
        if (target !== query(heard)) return;
        document.removeEventListener("turbo:before-morph-element", hear);
        for (const each of to) query(each).focus();
      };
      document.addEventListener("turbo:before-morph-element", hear);
    };
    /** Runs `morph`, and expects the display to have the focus without a scroll. */
    const expectFocusOnDisplay = async (morph: () => unknown) => {
      const focus = focusOnlyWhatShows();
      await morph();
      await tick();
      expect(document.querySelector("#note")).toBeNull();
      expect(document.activeElement).toBe(display());
      expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]);
    };

    it.each([
      ["another value", {}, { value: "Beta" }],
      ["another item", {}, { value: "Beta", ids: ["shown-2", "field-2"] as const }],
      ["another value, without submitOnBlur", { submitOnBlur: false }, { value: "Beta" }],
    ])("gives it to the display over %s, and saves nothing", async (_, page, change) => {
      for (const heard of ["#ahead", "[data-controller]"]) {
        await open(page, heard, "#note");
        await expectFocusOnDisplay(() => refresh(beside({ ...page, ...change }, "")));
        expect(state()).toMatchObject({ mode: "display", shown: "Beta", value: "Beta" });
        expect(events).toEqual([]);
      }
    });

    it("gives it to the display once, also where it leaves the edit twice", async () => {
      await open({}, "#ahead", "#note", "#field", "#note");
      focusOnlyWhatShows();
      const drop = () => display().blur();
      document.addEventListener("stimeo--editable:change", drop, { once: true });
      await refresh(beside({}, ""));
      expect(state()).toMatchObject({ mode: "display", shown: "Draft", focus: "body" });
      expect(events).toEqual(['change {"value":"Draft","previous":"Alpha"}']);
    });

    it("leaves it where the page sends it on to, of an edit the page cancels before", async () => {
      await start(`${beside({}, NOTES)}<button type="button" id="next">Next</button>`, {
        editable: EditableController,
      });
      draft();
      focusOnlyWhatShows();
      const hear = ({ target }: Event) => {
        if (target !== root()) return;
        document.removeEventListener("turbo:before-morph-element", hear);
        byId("note").focus();
        connected<EditableController>(root(), "editable").cancel();
        byId("next").focus();
      };
      document.addEventListener("turbo:before-morph-element", hear);
      await refresh(`${beside({}, "")}<button type="button" id="next">Next</button>`);
      expect(state()).toMatchObject({ mode: "display", shown: "Alpha" });
      expect(document.activeElement).toBe(byId("next"));
    });

    it("gives it to the display of an edit that it saves once", async () => {
      const page = beside({}, "");
      const emptyNotes = () => {
        const notes = document.createElement("div");
        notes.id = "notes";
        morphElement(byId("notes"), notes);
      };
      for (const [heard, morph] of [
        ["#ahead", () => refresh(page)],
        ["[data-controller]", () => refresh(page)],
        // Turbo gives the input no focus back from a morph of something else.
        ["#notes", emptyNotes],
      ] as const) {
        await open({}, heard, "#last", "#note");
        await expectFocusOnDisplay(morph);
        expect(state()).toMatchObject({ mode: "display", shown: "Draft", hidden: [false, true] });
        expect(events).toEqual(['change {"value":"Draft","previous":"Alpha"}']);
      }
    });
  });

  it("leaves focus where the user took it when the edit ends with a morph", async () => {
    await begin({ submitOnBlur: false });
    draft();
    query("#inside").focus();
    await refresh(editor({ submitOnBlur: false, value: "Beta" }));
    expect(root().dataset.mode).toBe("display");
    expect(document.activeElement).toBe(query("#inside"));
  });

  it("compares the next save with the value the server shows", async () => {
    await begin();
    draft("Saved");
    query("#inside").click();
    draft("Again");
    events.length = 0;
    await refresh(editor());
    expect(state()).toMatchObject({ mode: "editing", shown: "Alpha", value: "Again" });
    query("#inside").click();
    expect(events).toEqual(['change {"value":"Again","previous":"Alpha"}']);
  });

  /** The page with what the editor shows, or both elements of it, in a wrapper. */
  const wrapped = (page: Page, before: string, after: string, part = "display") => {
    const element = (name: string) => new RegExp(`<(button|input)[^>]*"${name}"[\\s\\S]*?>`).source;
    const span =
      part === "display" ? `${element("display")}[^<]*</button>` : "<button[\\s\\S]*<input[^>]*>";
    return editor(page).replace(new RegExp(span), (each) => `${before}${each}${after}`);
  };

  it.each([
    ["another item in both", { value: "Beta", ids: ["shown-2", "field-2"] as const }],
    ["another item of the same value", { ids: ["shown-2", "field-2"] as const }],
    ["another input", { ids: ["shown", "field-2"] as const }],
    ["another value", { value: "Beta" }],
    ["no input it knows", { ids: null }],
  ])("drops the draft where the wrapper of both goes for one with %s", async (_, change) => {
    const page = (id: number, each: Page) => wrapped(each, `<p id="post-${id}">`, "</p>", "both");
    await start(page(1, {}), { editable: EditableController });
    listen("stimeo--editable:change", "stimeo--editable:cancel");
    draft();
    await refresh(page(2, change));
    const { value = "Alpha" } = change as Page;
    expect(state()).toEqual({
      mode: "display",
      shown: value,
      hidden: [false, true],
      value,
      focus: "button",
      events: [],
    });
    display().blur();
    expect(events).toEqual([]);
  });

  it.each([
    ["keeps the edit where the display comes in another wrapper", "Alpha", "editing", "Draft"],
    ["drops it where the display comes there with another value", "Beta", "display", "Beta"],
  ])("%s", async (_, value, mode, text) => {
    const page = (tag: string, shown: string) =>
      wrapped({ value: shown, ids: ["shown", "field"] }, `<${tag}>`, `</${tag}>`).replace(
        'id="shown"',
        "",
      );
    await start(page("b", "Alpha"), { editable: EditableController });
    listen("stimeo--editable:change", "stimeo--editable:cancel");
    draft();
    await refresh(page("em", value));
    expect(state()).toMatchObject({ mode, shown: value, value: text, events: [] });
  });

  it("leaves no draft in the input where a morph renders another value into the display alone", async () => {
    await begin();
    draft();
    const main = document.createElement("main");
    main.innerHTML = editor({ value: "Beta" });
    morphElement(display(), query('[data-stimeo--editable-target="display"]', main));
    await tick();
    expect(state()).toMatchObject({ mode: "display", shown: "Beta", value: "Beta", events: [] });
  });

  it.each([
    ["the server no longer renders the display", /<button[^>]*"display"[\s\S]*?<\/button>/, ""],
    ["it is no editor any more", / data-controller="[^"]*"/, ""],
    ["its input is no target any more", /data-stimeo--editable-target="input"/, ""],
  ])("leaves the input to the server where %s", async (_, part, change) => {
    await begin();
    draft();
    await tick();
    await refresh(editor().replace(part, change));
    expect((byId("field") as HTMLInputElement).value).toBe("Alpha");
    expect(events).toEqual([]);
  });

  describe("the next draft after a save", () => {
    const save = (text: string) => {
      draft(text);
      query("#inside").click();
    };
    const kept = (shown: string) => ({ mode: "editing", shown, value: "Next", focus: "input" });
    const dropped = (shown: string) => ({ mode: "display", shown, value: shown, focus: "button" });
    const goes = async (...rendered: [value: string, expected: object][]) => {
      draft("Next");
      events.length = 0;
      for (const [value, expected] of rendered) {
        await refresh(editor({ value }));
        expect(state()).toMatchObject({ ...expected, events: [] });
      }
    };

    it("goes on as the server catches up with it", async () => {
      await begin();
      save("Saved");
      await goes(["Saved", kept("Saved")], ["Saved", kept("Saved")]);
      query("#inside").click();
      expect(events).toEqual(['change {"value":"Next","previous":"Saved"}']);
    });

    it("goes on where a page from before the save comes first", async () => {
      await begin();
      save("Saved");
      await goes(["Alpha", kept("Alpha")], ["Saved", kept("Saved")]);
    });

    it("goes on as the server catches up with one save after another", async () => {
      await begin();
      save("First");
      save("Second");
      await goes(["First", kept("First")], ["Second", kept("Second")]);
    });

    it.each([
      ["a value nobody saved", ["Beta", dropped("Beta")]],
      [
        "the value before, once it had caught up",
        ["Saved", kept("Saved")],
        ["Alpha", dropped("Alpha")],
      ],
    ] as [string, ...[string, object][]][])("ends for %s", async (_, ...rendered) => {
      await begin();
      save("Saved");
      await goes(...rendered);
    });

    it.each([
      ["another value had come", async () => refresh(editor({ value: "Beta" }))],
      ["it was taken back", async () => connected<EditableController>(root(), "editable").revert()],
      [
        "the editor had left the page",
        async () => {
          const host = root();
          host.remove();
          await tick();
          byId("page").append(host);
          await tick();
          display().textContent = "Alpha";
        },
      ],
    ])("ends for the saved value once %s", async (_, change) => {
      await begin();
      save("Saved");
      await change();
      const { textContent: shown } = display();
      draft("Next");
      await refresh(editor({ value: "Saved" }));
      expect(shown).not.toBe("Saved");
      expect(state()).toMatchObject(dropped("Saved"));
    });
  });

  describe("where the page moves the focus on as it hears of the morph", () => {
    const flash = (round: number) => `<p id="flash" tabindex="-1" title="${round}">Updated</p>`;
    const beside = (page: string, isFirst: boolean, round = 1) =>
      isFirst ? flash(round) + page : page + flash(round);
    /** Sends the focus on by `leave` as Turbo has rendered the message, or the whole page. */
    const leaveAs = (type: string, leave: () => void) => {
      const hear = ({ target }: Event) => {
        if (type === "turbo:morph-element" && target !== byId("flash")) return;
        document.removeEventListener(type, hear);
        leave();
      };
      document.addEventListener(type, hear);
    };
    const toFlash = () => byId("flash").focus();
    const open = async (page: Page, isFirst: boolean) => {
      await start(beside(editor(page), isFirst), { editable: EditableController });
      listen("stimeo--editable:change", "stimeo--editable:cancel");
      draft();
    };
    const saved = { mode: "display", shown: "Draft", hidden: [false, true] };

    describe.each([
      ["a message ahead of the editor", "turbo:morph-element", true],
      ["a message after the editor", "turbo:morph-element", false],
      ["the page", "turbo:morph", false],
    ])("as Turbo has rendered %s", (_, type, isFirst) => {
      /** Renders `html` in place of the editor, and has Turbo tell of the page as it does. */
      const render = (html: string) => {
        const refreshed = refresh(beside(html, isFirst, 2));
        document.dispatchEvent(new CustomEvent("turbo:morph"));
        return refreshed;
      };

      it("saves the draft once, and has the server's value to go back to", async () => {
        await open({}, isFirst);
        leaveAs(type, toFlash);
        await render(editor());
        expect(state()).toMatchObject({ ...saved, focus: "p" });
        expect(events).toEqual(['change {"value":"Draft","previous":"Alpha"}']);
        connected<EditableController>(root(), "editable").revert();
        expect(display().textContent).toBe("Alpha");
      });

      it.each([
        ["another value", { value: "Beta" }, {}],
        ["another item", { value: "Beta", ids: ["shown-2", "field-2"] as const }, {}],
        ["what can be another item", { value: "Beta", ids: null }, { ids: null }],
      ])("saves no draft over %s, and leaves the focus there", async (_, page, before) => {
        await open(before, isFirst);
        leaveAs(type, toFlash);
        await render(editor(page));
        expect(state()).toMatchObject({ mode: "display", shown: "Beta", value: "Beta" });
        expect(document.activeElement).toBe(byId("flash"));
        expect(events).toEqual([]);
      });

      it.each([
        ["the editor is gone", () => ""],
        ["the component is", () => editor().replace("data-controller", "data-was")],
      ])("saves nothing where %s", async (_, next) => {
        await open({}, isFirst);
        // One that is off the page tells no listener of the document.
        const told = vi.fn();
        root().addEventListener("stimeo--editable:change", told);
        leaveAs(type, toFlash);
        await render(next());
        expect(told).not.toHaveBeenCalled();
      });

      it("gives the display no focus where the page took it off the input", async () => {
        for (const [page, saves] of [
          [{}, 1],
          [{ value: "Beta" }, 0],
        ] as const) {
          await open({}, isFirst);
          events.length = 0;
          leaveAs(type, () => input().blur());
          await render(editor(page));
          expect(root().dataset.mode).toBe("display");
          expect(document.activeElement).not.toBe(display());
          expect(events).toHaveLength(saves);
        }
      });
    });

    it("leaves the focus where it went, of an edit that no departure saves", async () => {
      const page = { submitOnBlur: false };
      await open(page, false);
      leaveAs("turbo:morph", toFlash);
      const refreshed = refresh(beside(editor({ ...page, value: "Beta" }), false));
      document.dispatchEvent(new CustomEvent("turbo:morph"));
      await refreshed;
      expect(state()).toMatchObject({ mode: "display", shown: "Beta", value: "Beta", focus: "p" });
      expect(events).toEqual([]);
    });

    it.each([
      ["saves the draft", {}, "Draft", 1],
      ["drops the draft", { value: "Beta" }, "Beta", 0],
    ])("%s as the page's listener answers the message later", async (_, page, shown, saves) => {
      await open({}, true);
      leaveAs("turbo:morph-element", () => queueMicrotask(toFlash));
      const refreshed = refresh(beside(editor(page), true, 2));
      // The display asks for no focus in between, which an engine would leave there.
      const focus = vi.spyOn(display(), "focus");
      await refreshed;
      expect(focus).not.toHaveBeenCalled();
      expect(state()).toMatchObject({ mode: "display", shown, focus: "p" });
      expect(events).toHaveLength(saves);
    });

    it("sends the focus on where the engine takes it off the input that is hidden again", async () => {
      await open({}, true);
      leaveAs("turbo:morph-element", toFlash);
      const refreshed = refresh(beside(editor({ value: "Beta" }), true, 2));
      expect(document.activeElement).toBe(input());
      const active = vi.spyOn(document, "activeElement", "get");
      active.mockImplementation(() => (input().hidden ? document.body : input()));
      await refreshed;
      active.mockRestore();
      expect(document.activeElement).toBe(byId("flash"));
    });

    it("saves nothing where the page takes the component away in the same task", async () => {
      await open({}, true);
      leaveAs("turbo:morph-element", toFlash);
      morphElement(byId("flash"), byId("flash").cloneNode(true) as HTMLElement);
      root().removeAttribute("data-controller");
      await tick();
      expect(events).toEqual([]);
    });

    it("saves nothing where the editor goes before Stimulus has seen any change", async () => {
      await open({}, true);
      const told = vi.fn();
      root().addEventListener("stimeo--editable:change", told);
      // An application that starts below the body does not see what Turbo puts beside it first.
      byId("flash").dispatchEvent(new CustomEvent("turbo:before-morph-element", { bubbles: true }));
      toFlash();
      root().remove();
      await tick();
      expect(told).not.toHaveBeenCalled();
    });

    it.each([
      ["while it renders the message", "turbo:morph-element"],
      ["once Turbo is done with the focus", "turbo:morph"],
    ])("leaves the focus where the page sent it last, %s", async (_, type) => {
      await open({}, true);
      byId("page").insertAdjacentHTML("beforeend", '<button id="last">Last</button>');
      leaveAs(type, () => {
        toFlash();
        input().focus();
        byId("last").focus();
      });
      const refreshed = refresh(`${beside(editor(), true, 2)}<button id="last">Last</button>`);
      document.dispatchEvent(new CustomEvent("turbo:morph"));
      const focus = vi.spyOn(byId("last"), "focus");
      await refreshed;
      expect(document.activeElement).toBe(byId("last"));
      expect(focus.mock.calls).toEqual(type === "turbo:morph" ? [] : [[{ preventScroll: true }]]);
      expect(events).toEqual(['change {"value":"Draft","previous":"Alpha"}']);
    });

    describe.each([
      ["ahead of", true],
      ["after", false],
    ])("by a message %s the editor", (_, isFirst) => {
      const last = '<button type="button" id="last">Last</button>';
      const toLast = () => byId("last").focus();
      const nowhere = () => (document.activeElement as HTMLElement).blur();
      const cancel = () => connected<EditableController>(root(), "editable").cancel();
      /** Morphs the page into `page` with the editor open, and has the message run `acts`. */
      const during = async (page: Page, ...acts: (() => void)[]) => {
        await start(beside(editor(), isFirst) + last, { editable: EditableController });
        listen("stimeo--editable:change", "stimeo--editable:cancel");
        draft();
        focusOnlyWhatShows();
        leaveAs("turbo:morph-element", () => {
          for (const act of acts) act();
        });
        await refresh(beside(editor(page), isFirst, 2) + last);
        // Nor does it leave the focus on what is hidden.
        if (input().hidden) input().blur();
      };
      const saved = 'change {"value":"Draft","previous":"Alpha"}';

      describe.each([
        ["the same value", {}, [saved]],
        ["another value", { value: "Beta" }, []],
      ])("over %s", (_, page, saves) => {
        it("leaves the focus where the page sends it on to", async () => {
          await during(page, toFlash, toLast);
          expect(document.activeElement).toBe(byId("last"));
          expect(state()).toMatchObject({ mode: "display", events: saves });
        });

        it("leaves the focus nowhere where the page takes it off the message", async () => {
          await during(page, toFlash, nowhere);
          expect(state()).toMatchObject({ mode: "display", focus: "body", events: saves });
        });

        it("gives the display the focus of an edit that the page cancels", async () => {
          await during(page, cancel);
          expect(state()).toMatchObject({ mode: "display", events: ["cancel {}"] });
          expect(document.activeElement).toBe(display());
        });

        it.each([
          ["on the message", [toFlash], "p"],
          ["where the page sends it on to", [toFlash, toLast], "button"],
          ["nowhere", [toFlash, nowhere], "body"],
        ])("leaves the focus %s, of an edit the page cancels first", async (_, acts, focus) => {
          await during(page, cancel, ...acts);
          expect(state()).toMatchObject({ mode: "display", focus, events: ["cancel {}"] });
          expect(document.activeElement).not.toBe(display());
        });

        it.each([
          ["where the page sends it on to", [toFlash, cancel, toLast], "button"],
          ["nowhere", [toFlash, cancel, nowhere], "body"],
        ])("leaves the focus %s, of an edit the page cancels after it", async (_, acts, focus) => {
          await during(page, ...acts);
          expect(state()).toMatchObject({ mode: "display", focus, events: ["cancel {}"] });
          expect(document.activeElement).not.toBe(display());
        });
      });

      // Another item takes the input away, so a page that hears of a message after it takes no focus
      // from the editor.
      it.each([
        ["where the page sends it on to", toLast, "last"],
        ["where the page leaves it", nowhere, isFirst ? "" : "shown-2"],
      ])("leaves the focus %s, over another item", async (_, act, focus) => {
        await during({ value: "Beta", ids: ["shown-2", "field-2"] }, toFlash, act);
        expect(state()).toMatchObject({ mode: "display", shown: "Beta", events: [] });
        expect(document.activeElement?.id).toBe(focus);
      });

      it.each([
        ["cancels", cancel, "cancel {}"],
        ["saves", () => press(input(), "Enter"), saved],
      ])(
        "goes on with an edit that the page starts as it %s the one it left",
        async (_, end, told) => {
          const again = () => {
            connected<EditableController>(root(), "editable").edit();
            input().value = "Again";
          };
          await during({}, toFlash, end, again);
          expect(state()).toMatchObject({ mode: "editing", value: "Again", focus: "input" });
          expect(events).toEqual([told]);
        },
      );
    });

    it("leaves the focus where the page sends it on to, of an edit it cancels after Turbo", async () => {
      const last = '<button type="button" id="last">Last</button>';
      await start(beside(editor(), true) + last, { editable: EditableController });
      draft();
      leaveAs("turbo:morph-element", toFlash);
      const refreshed = refresh(beside(editor(), true, 2) + last);
      expect(document.activeElement).toBe(input());
      connected<EditableController>(root(), "editable").cancel();
      byId("last").focus();
      await refreshed;
      expect(document.activeElement).toBe(byId("last"));
      expect(state()).toMatchObject({ mode: "display", shown: "Alpha" });
    });

    it("leaves the focus on the message where the next morph takes the editor away", async () => {
      const page = (id: number, value: string) => {
        const ids = [`shown-${id}`, `field-${id}`] as const;
        return `<section id="post-${id}">${editor({ value, ids })}</section>`;
      };
      await start(beside(page(1, "Alpha"), true), { editable: EditableController });
      listen("stimeo--editable:change", "stimeo--editable:cancel");
      draft();
      leaveAs("turbo:morph-element", toFlash);
      const first = refresh(beside(page(1, "Alpha"), true, 2));
      expect(document.activeElement).toBe(input());
      await Promise.all([first, refresh(beside(page(2, "Beta"), true, 3))]);
      expect(state()).toMatchObject({ mode: "display", shown: "Beta", focus: "p", events: [] });
    });

    it("keeps the next draft over the value of a morph before it, which nobody was editing in", async () => {
      await start(beside(editor(), false), { editable: EditableController });
      query("#inside").focus();
      const hear = ({ target }: Event) => {
        if (target !== display()) return;
        document.removeEventListener("turbo:before-morph-element", hear);
        toFlash();
      };
      document.addEventListener("turbo:before-morph-element", hear);
      await refresh(beside(editor({ value: "Beta" }), false, 2));
      expect(state()).toMatchObject({ mode: "display", shown: "Beta", focus: "p" });
      draft();
      await refresh(beside(editor({ value: "Beta" }), false, 3));
      expect(state()).toMatchObject({ mode: "editing", shown: "Beta", value: "Draft" });
    });

    it("saves the draft once where the morph renders the message alone", async () => {
      await open({}, true);
      leaveAs("turbo:morph-element", toFlash);
      const next = document.createElement("div");
      next.innerHTML = flash(2);
      morphElement(byId("flash"), next.firstElementChild as HTMLElement);
      await tick();
      expect(state()).toMatchObject({ ...saved, focus: "p" });
      expect(events).toEqual(['change {"value":"Draft","previous":"Alpha"}']);
      // The next edit is one that nobody has left.
      draft("Next");
      await refresh(beside(editor({ value: "Draft" }), true, 3));
      expect(state()).toMatchObject({ mode: "editing", value: "Next", focus: "input" });
      await refresh(beside(editor({ value: "Beta" }), true, 4));
      expect(state()).toMatchObject({ mode: "display", shown: "Beta", focus: "button" });
      expect(events).toHaveLength(1);
    });

    it("saves no draft over another value for a focus lost before, in a press that goes on", async () => {
      await open({}, true);
      const pressed = {
        bubbles: true,
        button: 0,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse",
      };
      query("#inside").dispatchEvent(new PointerEvent("pointerdown", pressed));
      input().blur();
      expect(state()).toMatchObject({ mode: "editing", focus: "body" });
      leaveAs("turbo:morph-element", toFlash);
      await refresh(beside(editor({ value: "Beta" }), true, 2));
      expect(state()).toMatchObject({ mode: "display", shown: "Beta", focus: "p" });
      expect(events).toEqual([]);
    });

    it.each([
      ["Enter", () => press(input(), "Enter")],
      ["the Save button", () => query("#inside").click()],
    ])("saves at once where the page saves by %s, unless the edit has ended", async (_, act) => {
      for (const [page, saves] of [
        [{}, ['change {"value":"Draft","previous":"Alpha"}']],
        [{ value: "Beta" }, []],
      ] as const) {
        await open({}, false);
        events.length = 0;
        const refreshed = refresh(beside(editor(page), false));
        // An engine can take the focus off the input as soon as it is hidden, as Chromium does.
        const field = input();
        const write = field.setAttribute.bind(field);
        field.setAttribute = (name, value) => {
          write(name, value);
          if (name === "hidden") field.blur();
        };
        act();
        expect(state()).toMatchObject({ mode: "display", focus: "button" });
        expect(events).toEqual(saves);
        await refreshed;
        expect(document.activeElement).toBe(display());
        expect(events).toEqual(saves);
      }
    });

    it("saves nothing later for a user who was not editing", async () => {
      await start(beside(editor(), true), { editable: EditableController });
      listen("stimeo--editable:change", "stimeo--editable:cancel");
      query("#inside").focus();
      leaveAs("turbo:morph-element", () => query("#inside").blur());
      await refresh(beside(editor(), true, 2));
      expect(state()).toMatchObject({ mode: "display", focus: "body", events: [] });
    });
  });

  it("does not take a morph that leaves the display alone for the server's word on it", async () => {
    await begin();
    draft("Saved");
    query("#inside").click();
    draft("Next");
    morphElement(query("#inside"), query("#inside").cloneNode(true) as HTMLElement);
    await tick();
    expect(state()).toMatchObject({ mode: "editing", shown: "Saved", value: "Next" });
    await refresh(editor());
    expect(state()).toMatchObject({ mode: "editing", shown: "Alpha", value: "Next" });
    connected<EditableController>(root(), "editable").cancel();
  });

  it("keeps an edit of a value the server changed before it", async () => {
    await begin();
    await refresh(editor({ value: "Beta" }));
    draft();
    await refresh(editor({ value: "Beta" }));
    expect(state()).toMatchObject({ mode: "editing", shown: "Beta", value: "Draft" });
  });

  it("has nothing to revert once the server rendered the value", async () => {
    await begin();
    const revert = () => connected<EditableController>(root(), "editable").revert();
    draft();
    query("#inside").click();
    await refresh(editor({ value: "Beta", ids: ["shown-2", "field-2"] }));
    revert();
    expect(display().textContent).toBe("Beta");
    draft();
    query("#inside").click();
    revert();
    expect(display().textContent).toBe("Beta");
  });

  it.each([
    ["the edit goes on", {}, "editing", "Draft"],
    ["the edit ends", { value: "Beta" }, "display", "Beta"],
  ])("does the same where the morph moves the editor: %s", async (_, change, mode, value) => {
    const page = (html: string, isMoved: boolean) => {
      const host = html.replace("<div ", '<div id="host" ');
      const [first, second] = isMoved ? ["", host] : [host, ""];
      return `<div id="first">${first}</div><div id="second">${second}</div>
        <button type="button" id="row">Next row</button>`;
    };
    await start(page(editor(), false), { editable: EditableController });
    listen("stimeo--editable:change", "stimeo--editable:cancel");
    const host = byId("host");
    draft();
    await refresh(page(editor(change), true));
    expect(byId("host")).toBe(host);
    expect(host.parentElement).toBe(byId("second"));
    expect(state()).toMatchObject({ mode, value, events: [] });
    expect(document.activeElement).toBe(mode === "editing" ? input() : display());
    // The edit that goes on takes no second start, and its listeners hear the user leave.
    if (mode === "display") display().click();
    input().value = "Next";
    query("#row").focus();
    expect(events).toEqual([expect.stringContaining('"value":"Next"')]);
  });

  it("starts over where the editor comes back to the page", async () => {
    await begin();
    draft();
    const editing = root();
    editing.remove();
    await tick();
    byId("page").append(editing);
    await tick();
    expect(state()).toMatchObject({ mode: "display", hidden: [false, true] });
    draft("Next");
    query("#inside").click();
    expect(display().textContent).toBe("Next");
  });

  it("saves the draft on leaving after a morph the page cancelled", async () => {
    await begin();
    draft();
    root().addEventListener("turbo:before-morph-element", (event) => event.preventDefault());
    await refresh(editor({ value: "Beta" }));
    input().blur();
    expect(events).toEqual(['change {"value":"Draft","previous":"Alpha"}']);
  });
});
