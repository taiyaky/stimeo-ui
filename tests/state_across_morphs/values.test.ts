import { describe, expect, it } from "vitest";
import { BulkSelectController } from "../../src/controllers/bulk_select_controller";
import { CheckboxController } from "../../src/controllers/checkbox_controller";
import { ColorPickerController } from "../../src/controllers/color_picker_controller";
import { ConditionalFieldsController } from "../../src/controllers/conditional_fields_controller";
import { NestedFormController } from "../../src/controllers/nested_form_controller";
import { OtpController } from "../../src/controllers/otp_controller";
import { RatingController } from "../../src/controllers/rating_controller";
import { TagsInputController } from "../../src/controllers/tags_input_controller";
import {
  cleanUpMorphPage,
  connected,
  departures,
  events,
  listen,
  morphs,
  refresh,
  searches,
  start,
  whileUnmarked,
} from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { press } from "../helpers/keyboard";
import { reportRemovals } from "../helpers/removal_reports";
import { tick } from "../helpers/timing";

/**
 * Components that hold a form value across Turbo morphs. The value follows the server, as that
 * of a plain control does, so what these tests hold is that everything a component shows and
 * submits for it stays one, with an `id` on its elements or without.
 */

cleanUpMorphPage();

describe("color-picker across Turbo morphs", () => {
  const target = (name: string) => `data-stimeo--color-picker-target="${name}"`;
  const picker = ({ value = "#ff0000", id = "hex" }: { value?: string; id?: string } = {}) => `
    <div data-controller="stimeo--color-picker" data-stimeo--color-picker-value-value="${value}">
      <div role="slider" aria-label="Hue" data-channel="hue" tabindex="0" ${target("slider")}
        data-action="keydown->stimeo--color-picker#onKeydown"></div>
      <input ${id && `id="${id}"`} type="text" aria-label="Hex color" ${target("hex")}
        data-action="change->stimeo--color-picker#onHexInput">
      <div class="preview" ${target("preview")}></div>
      <input type="hidden" name="color" ${target("field")}>
    </div>`;
  const slider = () => query('[role="slider"]');
  const hex = () => query<HTMLInputElement>('[type="text"]');
  const shown = () => ({
    hue: slider().getAttribute("aria-valuenow"),
    hex: hex().value,
    field: query<HTMLInputElement>('[name="color"]').value,
    colors: ["[data-controller]", ".preview"].map((each) =>
      query(each).style.getPropertyValue("--stimeo--color"),
    ),
  });
  const showing = (color: string, hue: string) => ({
    hue,
    hex: color,
    field: color,
    colors: [color, color],
  });
  const red = showing("#ff0000", "0");
  const orange = showing("#ff0400", "1");
  const begin = async (page: Parameters<typeof picker>[0] = {}) => {
    await start(picker(page), { "color-picker": ColorPickerController });
    listen("stimeo--color-picker:change", "stimeo--color-picker:reconcile");
  };
  const type = (text: string) => {
    hex().focus();
    hex().value = text;
    hex().dispatchEvent(new InputEvent("input", { bubbles: true }));
  };
  const confirm = () => hex().dispatchEvent(new Event("change", { bubbles: true }));

  describe.each(morphs)("a morph of %s", (what, morph) => {
    // The color is the Value of the element, which only a morph of the whole page renders.
    const after = what === "the page" ? red : orange;

    it.each(["hex", ""])("shows one color everywhere, with the id '%s'", async (id) => {
      await begin({ id });
      expect(shown()).toEqual(red);
      await morph(picker({ id }));
      expect([shown(), events]).toEqual([red, []]);
      press(slider(), "ArrowRight");
      expect(shown()).toEqual(orange);
      for (const _ of [1, 2]) await morph(picker({ id }));
      expect(shown()).toEqual(after);
    });

    it("keeps the text being typed, and only until it is confirmed", async () => {
      await begin();
      type("#00f");
      for (const _ of [1, 2]) await morph(picker());
      expect(shown()).toEqual({ ...red, hex: "#00f" });
      confirm();
      expect(shown()).toEqual(showing("#0000ff", "240"));
      await morph(picker({ value: "#0000ff" }));
      expect(shown()).toEqual(showing("#0000ff", "240"));
      // Text the reader did not type is no draft.
      hex().value = "#123456";
      await morph(picker({ value: "#0000ff" }));
      expect(shown()).toEqual(showing("#0000ff", "240"));
    });
  });

  it("drops the text being typed into an input without an id", async () => {
    await begin({ id: "" });
    type("#00f");
    await refresh(picker({ id: "" }));
    expect(shown()).toEqual(red);
  });

  it("shows the color over text its reader left without confirming it", async () => {
    await begin();
    type("#00f");
    hex().blur();
    await tick();
    await refresh(picker());
    expect(shown()).toEqual(red);
  });

  it("follows another color of the server, also as it moves the component", async () => {
    await begin();
    type("#0f0");
    await refresh(`<section>${picker({ value: "#0000ff" })}</section>`);
    expect(shown()).toEqual(showing("#0000ff", "240"));
  });

  it("follows another color of the server", async () => {
    await begin();
    press(slider(), "ArrowRight");
    events.length = 0;
    await refresh(picker({ value: "#0000ff" }));
    expect(shown()).toEqual(showing("#0000ff", "240"));
    expect(events).toHaveLength(1);
  });

  const outputs = [
    ["the field", '[name="color"]', { field: "#ff0400" }],
    ["the preview", ".preview", { colors: ["#ff0000", "#ff0400"] }],
    ["the slider", '[role="slider"]', { hue: "1" }],
  ] as const;
  const enter = (text: string) => {
    hex().value = text;
    confirm();
  };
  it.each(outputs)("writes to %s while its target attribute is away", async (_, selector) => {
    await begin();
    await whileUnmarked(query(selector), "color-picker", () => enter("#ff0400"));
    expect(shown()).toEqual(orange);
  });
  describe.each(departures)("once a target left %s", (_, leave) => {
    it.each(outputs)("leaves %s as it was", async (_, selector, kept) => {
      await begin();
      enter("#ff0400");
      await leave(query(selector), "color-picker");
      enter("#ff0000");
      expect(shown()).toEqual({ ...red, ...kept });
    });
  });
});

describe("bulk-select across Turbo morphs", () => {
  const target = (name: string) => `data-stimeo--bulk-select-target="${name}"`;
  interface List {
    readonly id?: string;
    readonly rows?: readonly string[];
    readonly checked?: readonly string[];
    readonly attributes?: string;
  }
  const list = ({ id = "people", rows = ["r1", "r2"], checked = [], attributes }: List = {}) => `
    <form><div ${id && `id="${id}"`} ${attributes ?? ""} data-controller="stimeo--bulk-select"
      data-stimeo--bulk-select-total-count-value="128">
      <input id="all" type="checkbox" ${target("all")}>
      <ul>${rows
        .map(
          (row) => `<li><input type="checkbox" name="rows" value="${row}" aria-label="${row}"
            ${checked.includes(row) ? "checked" : ""} ${target("item")}></li>`,
        )
        .join("")}</ul>
      <div id="bar" role="toolbar" aria-label="Actions" hidden ${target("bar")}>
        <output ${target("count")}></output>
        <button type="button" data-action="stimeo--bulk-select#selectAllPages">All pages</button>
      </div>
    </div></form>`;
  const host = () => query("form > div, section > div");
  const row = (name: string) => query<HTMLInputElement>(`[value="${name}"]`);
  const all = () => query<HTMLInputElement>("#all");
  const button = () => query<HTMLButtonElement>("button");
  const check = (box: HTMLInputElement, checked = true) => {
    box.checked = checked;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const shown = () => ({
    all: all().indeterminate ? "some" : all().checked,
    submitted: new FormData(query<HTMLFormElement>("form")).getAll("rows"),
    count: query("#bar").hidden ? null : query("output").textContent,
    allPages: host().dataset.allPages ?? null,
  });
  const none = { all: false, submitted: [], count: null, allPages: null };
  const begin = async (page: List = {}) => {
    await start(list(page), { "bulk-select": BulkSelectController });
    listen("stimeo--bulk-select:change", "stimeo--bulk-select:reconcile");
  };

  it.each(morphs)("shows the rows as %s renders them", async (_, morph) => {
    await begin();
    check(row("r1"));
    expect(shown()).toEqual({ all: "some", submitted: ["r1"], count: "1", allPages: null });
    for (const _ of [1, 2]) await morph(list());
    expect(shown()).toEqual(none);
    await morph(list({ checked: ["r1", "r2"] }));
    expect(shown()).toEqual({ all: true, submitted: ["r1", "r2"], count: "2", allPages: null });
    expect(events.map((each) => each.split(" ")[0])).toEqual(["change", "reconcile", "reconcile"]);
  });

  it("sends the focus in a bar that goes to the select-all box", async () => {
    await begin();
    check(row("r1"));
    button().focus();
    await refresh(list());
    expect(query("#bar").hidden).toBe(true);
    expect(document.activeElement).toBe(all());
  });

  const whole = { all: true, submitted: ["r1", "r2"], count: "128", allPages: "true" };

  it.each(morphs)("stays on all pages of the same list after a morph of %s", async (_, morph) => {
    await begin();
    button().click();
    button().focus();
    events.length = 0;
    for (const _ of [1, 2]) await morph(list());
    expect([shown(), events]).toEqual([whole, []]);
    expect(document.activeElement).toBe(button());
    await morph(list({ rows: ["r3"] }));
    expect(shown()).toEqual({ ...whole, submitted: ["r3"] });
    check(row("r3"), false);
    expect(shown()).toEqual(none);
  });

  it("leaves all pages where another list takes the place of this one", async () => {
    await begin({ id: "" });
    button().click();
    await refresh(list({ id: "", rows: ["r8", "r9"], checked: ["r9"] }));
    expect(shown()).toEqual({ all: "some", submitted: ["r9"], count: "1", allPages: null });
    expect(events.at(-1)).toBe('reconcile {"count":1,"allPages":false}');
  });

  it("takes the mode the server renders", async () => {
    await begin();
    await refresh(list({ attributes: 'data-all-pages="true"' }));
    expect(shown()).toEqual(whole);
    await refresh(list());
    expect(shown()).toEqual(none);
  });

  it("leaves all pages where the morph also moves the list elsewhere", async () => {
    await begin({ id: "" });
    button().click();
    const form = query("form");
    const done = refresh(list({ id: "" }));
    form.append(document.createElement("section"));
    form.lastElementChild?.append(host());
    await done;
    expect(shown()).toEqual(none);
  });

  it.each([
    [
      "once it renders the component again",
      async (next: string) => {
        await refresh(list({ id: "" }).replace("data-controller", "data-was"));
        await refresh(next);
      },
    ],
    [
      "just before the page takes the list out for a while",
      async (next: string) => {
        const [form, former] = [query("form"), host()];
        const done = refresh(next);
        former.remove();
        await done;
        form.append(former);
        await tick();
      },
    ],
  ])("leaves all pages for another list the server renders %s", async (_, render) => {
    await begin({ id: "" });
    button().click();
    await render(list({ id: "", rows: ["r8", "r9"], checked: ["r9"] }));
    expect(shown()).toEqual({ all: "some", submitted: ["r9"], count: "1", allPages: null });
  });

  it.each([
    ["selects", () => check(all()), ["r1", "r2"]],
    ["selects on all pages", () => button().click(), ["r1", "r2"]],
    ["counts", () => check(row("r1")), ["r1"]],
  ])("%s a row whose target attribute is away", async (_, act, submitted) => {
    await begin();
    await whileUnmarked(row("r1"), "bulk-select", act);
    expect(shown().submitted).toEqual(submitted);
    expect(host().dataset.selectedCount).toBe(String(submitted.length));
  });

  it("clears a row whose target attribute is away", async () => {
    await begin({ checked: ["r1", "r2"] });
    const controller = connected<BulkSelectController>(host(), "bulk-select");
    await whileUnmarked(row("r1"), "bulk-select", () => controller.clear());
    expect(shown()).toEqual(none);
  });

  it.each(departures)("forgets a row that left %s", async (_, leave) => {
    await begin();
    await leave(row("r1"), "bulk-select");
    check(all());
    expect(shown()).toMatchObject({ all: true, submitted: ["r2"], count: "1" });
  });
});

/** A page without a form: the searches of one do not go through the prototype in happy-dom. */
const inSection = (html: string) => html.replaceAll(/(<\/?)form/g, "$1section");

describe("nested-form across Turbo morphs", () => {
  const target = (name: string) => `data-stimeo--nested-form-target="${name}"`;
  const remove = (label: string) =>
    `<button type="button" aria-label="${label}" ${target("remove")}>x</button>`;
  const form = (records: readonly string[] = ["a", "b"]) => `
    <form data-controller="stimeo--nested-form">
      <div id="items" ${target("list")}>${records
        .map(
          (record) => `<fieldset id="${record}">
            <input type="hidden" name="${record}[_destroy]" value="0" ${target("destroyFlag")}>
            <input type="text" name="${record}[name]" aria-label="${record}">${remove(record)}
          </fieldset>`,
        )
        .join("")}</div>
      <template ${target("template")}>
        <fieldset><input type="text" name="new" aria-label="new">${remove("new")}</fieldset>
      </template>
      <button type="button" id="add" ${target("add")}
        data-action="stimeo--nested-form#add">Add</button>
    </form>`;
  const button = (label: string) => query<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const shown = () => {
    const submitted = new FormData(query<HTMLFormElement>("form"));
    return {
      rows: [...byId("items").children].map((row) => !(row as HTMLElement).hidden),
      destroyed: [...submitted.keys()].filter((name) => submitted.get(name) === "1"),
      count: query("form").dataset.nestedCount,
    };
  };
  const begin = async (records?: readonly string[]) => {
    await start(form(records), { "nested-form": NestedFormController });
    listen("stimeo--nested-form:remove", "stimeo--nested-form:reconcile");
  };

  it.each(morphs)("shows the rows as %s renders them", async (_, morph) => {
    await begin();
    byId("add").click();
    button("a").click();
    expect(shown()).toEqual({
      rows: [false, true, true],
      destroyed: ["a[_destroy]"],
      count: "2",
    });
    for (const _ of [1, 2]) await morph(form());
    expect(shown()).toEqual({ rows: [true, true], destroyed: [], count: "2" });
  });

  it.each([
    ["the row before it", ["a", "b"], ["a", "b"], () => query('[name="b[name]"]')],
    ["the row that follows", ["a", "b"], ["b"], () => query('[name="b[name]"]')],
    ["the add button", ["a"], [], () => byId("add")],
  ])("sends the focus in a row that goes to %s", async (what, records, rendered, expected) => {
    await begin(records);
    if (what === "the row before it") byId("add").click();
    else query('[name="a[name]"]').focus();
    await refresh(form(rendered));
    expect(document.activeElement).toBe(expected());
    expect(shown().rows).toHaveLength(rendered.length);
  });

  it.each([
    ["with its list, to the row that follows", "a", ["b"], "b[name]"],
    ["with its list, to the row before it", "b", ["a"], "a[name]"],
  ])("sends the focus in a row that goes %s", async (_, record, rendered, expected) => {
    await begin();
    button(record).focus();
    await refresh(form(rendered).replace(/<div (id="items".*?)<\/div>/s, "<section $1</section>"));
    expect(document.activeElement).toBe(query(`[name="${expected}"]`));
    expect(events.filter((each) => each.startsWith("remove"))).toEqual([]);
  });

  it("keeps the focus in a row the server gives an id, as once it is saved", async () => {
    await start(form().replace('<fieldset id="b"', "<fieldset"), {
      "nested-form": NestedFormController,
    });
    const remove = button("b");
    remove.focus();
    await refresh(form());
    expect(remove.closest("fieldset")?.id).toBe("b");
    expect(document.activeElement).toBe(remove);
  });

  it("sends the focus on from a row the server renders as removed", async () => {
    await begin();
    button("a").focus();
    await refresh(form().replace('id="a"', 'id="a" hidden').replace('value="0"', 'value="1"'));
    expect(document.activeElement).toBe(query('[name="b[name]"]'));
  });

  it("lends the form the focus once no control is left", async () => {
    await begin(["a"]);
    button("a").focus();
    await refresh(form([]).replace(/<button type="button" id="add"/, "$& disabled"));
    expect(document.activeElement).toBe(query("form"));
  });

  it("leaves the focus elsewhere where a row goes", async () => {
    await begin();
    byId("add").focus();
    await refresh(form(["a"]));
    expect(document.activeElement).toBe(byId("add"));
    query('[name="a[name]"]').focus();
    await refresh(form(["a"]));
    expect(document.activeElement).toBe(query('[name="a[name]"]'));
  });

  it("searches for the flags as often for many rows as for one", async () => {
    const page = (...records: string[]) => inSection(form(records));
    const counts: number[] = [];
    for (const html of [page("a"), page("a", "b", "c", "d", "e")]) {
      await start(html, { "nested-form": NestedFormController });
      query('[name="a[name]"]').focus();
      counts.push(await searches("destroyFlag", () => refresh(html)));
    }
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBe(counts[0]);
  });

  it("flags a persisted row whose target attribute is away", async () => {
    await begin();
    await whileUnmarked(query('[name="a[_destroy]"]'), "nested-form", () => button("a").click());
    expect(shown()).toEqual({ rows: [false, true], destroyed: ["a[_destroy]"], count: "1" });
    expect(events).toEqual([expect.stringContaining('"persisted":true')]);
  });

  it.each(departures)(
    "counts a row by a flag that left %s, and by one that arrives",
    async (_, leave) => {
      await begin();
      const flag = query<HTMLInputElement>('[name="a[_destroy]"]');
      flag.value = "1";
      await tick();
      expect(shown().count).toBe("1");
      await leave(flag, "nested-form");
      expect(shown().count).toBe("2");
      flag.setAttribute("data-stimeo--nested-form-target", "destroyFlag");
      await tick();
      expect(shown().count).toBe("1");
    },
  );
});

describe("checkbox across Turbo morphs", () => {
  const box = (name: string, target: string, checked = false) => `
    <input type="checkbox" id="${name}" name="${name}" aria-label="${name}"
      ${checked ? "checked" : ""} data-stimeo--checkbox-target="${target}"
      data-action="change->stimeo--checkbox#on${target === "parent" ? "Parent" : "Child"}Change">`;
  const group = (checked = false) => `
    <fieldset data-controller="stimeo--checkbox">
      ${box("all", "parent")}${box("a", "child", checked)}${box("b", "child")}
    </fieldset>`;
  const named = (id: string) => byId(id) as HTMLInputElement;
  const check = (id: string, checked = true) => {
    named(id).checked = checked;
    named(id).dispatchEvent(new Event("change", { bubbles: true }));
  };
  const shown = () => [
    query("fieldset").dataset.state,
    named("all").indeterminate ? "some" : named("all").checked,
    named("a").checked,
    named("b").checked,
  ];
  const begin = () => start(group(), { checkbox: CheckboxController });

  it.each(morphs)("derives the parent from the children %s renders", async (_, morph) => {
    await begin();
    check("all");
    expect(shown()).toEqual(["all", true, true, true]);
    for (const _ of [1, 2]) await morph(group());
    expect(shown()).toEqual(["none", false, false, false]);
    await morph(group(true));
    expect(shown()).toEqual(["partial", "some", true, false]);
  });

  it("checks and counts a child whose target attribute is away", async () => {
    await begin();
    await whileUnmarked(named("a"), "checkbox", () => check("all"));
    expect(shown()).toEqual(["all", true, true, true]);
    await whileUnmarked(named("a"), "checkbox", () => check("b", false));
    expect(shown()).toEqual(["partial", "some", true, false]);
  });

  it.each(departures)("no longer checks or counts a child that left %s", async (_, leave) => {
    await begin();
    await leave(named("a"), "checkbox");
    check("all");
    expect(shown()).toEqual(["all", true, false, true]);
  });
});

describe("conditional-fields across Turbo morphs", () => {
  const fields = ({ checked = false, region = "data-when-checked hidden" } = {}) => `
    <form data-controller="stimeo--conditional-fields">
      <input id="gift" type="checkbox" aria-label="Gift" ${checked ? "checked" : ""}
        data-stimeo--conditional-fields-target="trigger">
      <div id="note" ${region} data-stimeo--conditional-fields-target="region">
        <input id="text" name="note" aria-label="Note" value="hi"></div>
    </form>`;
  const gift = () => byId("gift") as HTMLInputElement;
  const check = (checked = true) => {
    gift().checked = checked;
    gift().dispatchEvent(new Event("change", { bubbles: true }));
  };
  const shown = () => ({
    visible: !byId("note").hidden,
    marked: byId("note").dataset.visible ?? null,
    submitted: new FormData(query<HTMLFormElement>("form")).get("note"),
  });
  const visible = { visible: true, marked: "true", submitted: "hi" };
  const hidden = { visible: false, marked: null, submitted: null };
  const begin = async (page: Parameters<typeof fields>[0] = {}) => {
    await start(fields(page), { "conditional-fields": ConditionalFieldsController });
    listen("stimeo--conditional-fields:change", "stimeo--conditional-fields:reconcile");
  };

  it.each(morphs)("shows what the triggers of %s call for", async (_, morph) => {
    await begin();
    check();
    expect(shown()).toEqual(visible);
    for (const _ of [1, 2]) await morph(fields());
    expect(shown()).toEqual(hidden);
    for (const _ of [1, 2]) await morph(fields({ checked: true }));
    expect(shown()).toEqual(visible);
    expect(events.map((each) => each.split(" ")[0])).toEqual(["change", "reconcile", "reconcile"]);
  });

  it.each<[string, (html: string) => string]>([
    ["where it is", (html) => html],
    ["as the component moves", (html) => `<section>${html}</section>`],
  ])("sends the focus in a region that goes to its trigger, %s", async (_, place) => {
    const form = () => fields().replace("<form", '<form id="form"');
    await start(form(), { "conditional-fields": ConditionalFieldsController });
    check();
    byId("text").focus();
    const hides: boolean[] = [];
    byId("text").addEventListener("blur", () => hides.push(byId("note").matches("[hidden]")));
    await refresh(place(form()));
    expect(shown()).toEqual(hidden);
    expect([document.activeElement, hides]).toEqual([gift(), [false]]);
  });

  it("leaves the hidden state of a region without a condition to the server", async () => {
    await begin({ region: "" });
    byId("text").focus();
    await refresh(fields({ region: "hidden" }));
    expect(shown()).toEqual(hidden);
    await refresh(fields({ region: "" }));
    expect(shown()).toEqual(visible);
  });

  it("leaves a region that holds no focus to the morph", async () => {
    await begin({ region: "data-when-checked" });
    const rendered: boolean[] = [];
    byId("note").addEventListener("turbo:morph-element", (event) => {
      if (event.target === byId("note")) rendered.push(byId("note").matches("[hidden]"));
    });
    await refresh(fields({ region: "data-when-checked" }));
    expect([rendered, shown()]).toEqual([[false], hidden]);
  });

  it("searches for the regions as often for many of them as for one", async () => {
    const counts: number[] = [];
    for (const extra of [0, 5]) {
      const region = '<p data-stimeo--conditional-fields-target="region"></p>';
      const html = inSection(fields({ checked: true })).replace("</section>", region.repeat(extra));
      await start(html, { "conditional-fields": ConditionalFieldsController });
      byId("text").focus();
      counts.push(await searches("region", () => refresh(html)));
    }
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBe(counts[0]);
  });

  it("switches a region whose target attribute is away, by a trigger whose own is", async () => {
    await begin();
    await whileUnmarked(byId("note"), "conditional-fields", check);
    expect(shown()).toEqual(visible);
    await whileUnmarked(gift(), "conditional-fields", () => check(false));
    expect(shown()).toEqual(hidden);
  });

  describe.each(departures)("once a target left %s", (_, leave) => {
    it("follows the trigger no more", async () => {
      await begin();
      await leave(gift(), "conditional-fields");
      check();
      expect(shown()).toEqual(hidden);
    });

    it("gives the region back and switches it no more", async () => {
      await begin();
      await leave(byId("note"), "conditional-fields");
      expect(shown()).toEqual({ ...visible, marked: null });
      check();
      check(false);
      expect(shown()).toEqual({ ...visible, marked: null });
    });
  });
});

describe("rating across Turbo morphs", () => {
  const rating = ({ value = 0, id = true, symbols = 3, readonly = false } = {}) => `
    <div data-controller="stimeo--rating" role="radiogroup" aria-label="Score"
      data-stimeo--rating-value-value="${value}" data-stimeo--rating-readonly-value="${readonly}">
      ${Array.from(
        { length: symbols },
        (_, index) => `<span ${id ? `id="star-${index + 1}"` : ""} role="radio"
          aria-label="${index + 1}" data-stimeo--rating-target="symbol"
          data-action="click->stimeo--rating#select"></span>`,
      ).join("")}
      <input type="hidden" name="score" data-stimeo--rating-target="field">
    </div>`;
  const symbols = () => [...document.querySelectorAll<HTMLElement>("[aria-label]:not(div)")];
  const symbol = (ordinal: number) => symbols()[ordinal - 1] as HTMLElement;
  const shown = () => ({
    checked: symbols().map((each) => each.getAttribute("aria-checked") === "true"),
    filled: symbols().filter((each) => each.hasAttribute("data-rating-hover")).length,
    tabindex: symbols().map((each) => each.getAttribute("tabindex")),
    submitted: query<HTMLInputElement>('[name="score"]').value,
  });
  const rated = (value: number) => ({
    checked: [1, 2, 3].map((each) => each === value),
    filled: value,
    tabindex: [1, 2, 3].map((each) => (each === Math.max(value, 1) ? "0" : "-1")),
    submitted: String(value),
  });
  const begin = async (page: Parameters<typeof rating>[0] = {}) => {
    await start(rating(page), { rating: RatingController });
    listen("stimeo--rating:change", "stimeo--rating:reconcile");
  };

  it.each(morphs)("shows one rating everywhere after a morph of %s", async (what, morph) => {
    await begin();
    symbol(2).click();
    expect(shown()).toEqual(rated(2));
    // The rating is the Value of the element, which only a morph of the whole page renders.
    for (const _ of [1, 2]) await morph(rating());
    expect(shown()).toEqual(rated(what === "the page" ? 0 : 2));
    await refresh(rating({ value: 3 }));
    expect(shown()).toEqual(rated(3));
  });

  it.each(morphs)("keeps the tabindex of a symbol that has focus in %s", async (_, morph) => {
    await begin();
    symbol(2).click();
    symbol(2).focus();
    const seen: (string | null)[] = [];
    symbol(2).addEventListener("turbo:morph-element", () => {
      seen.push(symbol(2).getAttribute("tabindex"));
    });
    await morph(rating());
    expect(seen).toEqual(["0"]);
  });

  it("gives another symbol in the same element the server's tabindex first", async () => {
    await begin({ id: false });
    const seen: (string | null)[] = [];
    symbol(1).addEventListener("turbo:morph-element", () => {
      seen.push(symbol(1).getAttribute("tabindex"));
    });
    await refresh(rating({ id: false }));
    expect([seen, shown()]).toEqual([[null], rated(0)]);
  });

  it("counts a symbol whose target attribute is away in its place", async () => {
    await begin();
    await whileUnmarked(symbol(1), "rating", () => symbol(2).click());
    expect(shown()).toEqual(rated(2));
    await whileUnmarked(symbol(2), "rating", () => symbol(3).click());
    expect(shown()).toEqual(rated(3));
  });

  it("gives a symbol back that left while the rating was elsewhere", async () => {
    await begin();
    symbol(3).click();
    const host = query("[data-controller]");
    const last = symbol(3);
    const page = host.parentElement as HTMLElement;
    host.remove();
    await tick();
    last.removeAttribute("data-stimeo--rating-target");
    page.append(host);
    await tick();
    expect(last.hasAttribute("aria-checked")).toBe(false);
    expect(last.hasAttribute("tabindex")).toBe(false);
    expect(query<HTMLInputElement>('[name="score"]').value).toBe("2");
  });
});

describe("otp across Turbo morphs", () => {
  const target = (name: string) => `data-stimeo--otp-target="${name}"`;
  const code = ({ digits = "", id = true, error = "hidden" } = {}) => `
    <form><div id="code" data-controller="stimeo--otp">
      ${[0, 1, 2]
        .map(
          (index) => `<input ${id ? `id="digit-${index}"` : ""} maxlength="1" ${target("field")}
            aria-label="Digit ${index + 1}" value="${digits[index] ?? ""}"
            data-action="stimeo--otp#onInput keydown->stimeo--otp#onKeydown
              paste->stimeo--otp#onPaste">`,
        )
        .join("")}
      <p id="error" ${error} ${target("error")}>Digits only</p>
      <input type="hidden" name="code" ${target("value")}>
    </div></form>`;
  const fields = () => [...document.querySelectorAll<HTMLInputElement>("[maxlength]")];
  const field = (index: number) => fields()[index] as HTMLInputElement;
  const type = (index: number, text: string) => {
    field(index).focus();
    field(index).value = text;
    field(index).dispatchEvent(new InputEvent("input", { bubbles: true }));
  };
  const paste = (text: string) => {
    field(0).focus();
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(event, { clipboardData: { getData: () => text } });
    field(0).dispatchEvent(event);
  };
  const shown = () => ({
    digits: fields().map(({ value }) => value),
    filled: fields().filter((each) => each.dataset.filled === "true").length,
    state: byId("code").dataset.state,
    submitted: query<HTMLInputElement>('[name="code"]').value,
  });
  const empty = { digits: ["", "", ""], filled: 0, state: "empty", submitted: "" };
  const two = { digits: ["1", "2", ""], filled: 2, state: "partial", submitted: "12" };
  const begin = async (page: Parameters<typeof code>[0] = {}) => {
    await start(code(page), { otp: OtpController });
    listen(...["change", "complete", "reconcile"].map((type) => `stimeo--otp:${type}`));
  };

  describe.each(morphs)("a morph of %s", (_, morph) => {
    it.each([
      ["typed", () => [type(0, "1"), type(1, "2")]],
      ["pasted", () => paste("12")],
    ])("keeps the digits %s so far, and the place to go on", async (_, enter) => {
      await begin();
      enter();
      events.length = 0;
      for (const _ of [1, 2]) await morph(code());
      expect([shown(), events]).toEqual([two, []]);
      expect(document.activeElement).toBe(field(2));
      type(2, "3");
      expect(shown()).toMatchObject({ state: "complete", submitted: "123" });
    });

    it("shows the server's digits once the focus has left", async () => {
      await begin();
      type(0, "1");
      (document.activeElement as HTMLElement).blur();
      await tick();
      events.length = 0;
      await morph(code());
      expect(shown()).toEqual(empty);
      expect(events).toEqual(['reconcile {"value":""}']);
    });
  });

  describe.each([
    ["the server's digits", "789"],
    ["no digits", ""],
  ])("where the server renders %s", (_, digits) => {
    const page = code({ digits });
    it.each([
      ["the first field without an id", page.replace('id="digit-0"', "")],
      ["the last field without an id", page.replace('id="digit-2"', "")],
      ["the last field with another id", page.replace('id="digit-2"', 'id="other"')],
      [
        "the last field as none of the code's",
        page.replace(/(id="digit-2" maxlength="1") data-stimeo--otp-target="field"/, "$1"),
      ],
    ])("mixes no typed digit into them for %s", async (rendered, html) => {
      await begin();
      type(0, "1");
      type(1, "2");
      await refresh(html);
      expect(fields().map(({ value }) => value)).toEqual([0, 1, 2].map((at) => digits[at] ?? ""));
      const submitted = rendered.includes("none of") ? digits.slice(0, 2) : digits;
      expect(shown().submitted).toBe(submitted);
    });

    it.each([
      ["with another last field", (html: string) => html.replace('id="digit-2"', 'id="other"')],
      [
        "with one more field",
        (html: string) =>
          html.replace(
            '<input type="hidden"',
            `<input id="other" maxlength="1" ${target("field")}>$&`,
          ),
      ],
    ])("mixes no typed digit into them %s rendered into the hidden input", async (_, change) => {
      // With nothing between them, and the focus elsewhere, Turbo comes to the hidden input.
      const bare = (html: string) => html.replace(/\s*<p id="error".*?<\/p>\s*/s, "");
      await start(bare(code()), { otp: OtpController });
      const hidden = query('[name="code"]');
      type(0, "1");
      type(1, "2");
      field(0).focus();
      await refresh(change(bare(page)));
      expect(hidden.id).toBe("other");
      const { digits: seen, submitted } = shown();
      expect([seen.join(""), submitted]).toEqual([digits, digits]);
    });
  });

  it.each([0, 1])("keeps a digit taken back in field %d", async (index) => {
    await begin({ digits: "1" });
    field(index).focus();
    press(field(index), "Backspace");
    expect(shown()).toEqual(empty);
    await refresh(code({ digits: "1" }));
    expect(shown()).toEqual(empty);
  });

  it("shows the server's digits in fields without ids", async () => {
    await begin({ id: false });
    type(0, "1");
    await refresh(code({ id: false }));
    expect(shown()).toEqual(empty);
  });

  it.each([
    [
      "submitted",
      () => query("form").dispatchEvent(new CustomEvent("turbo:submit-start", { bubbles: true })),
    ],
    ["cleared", () => connected<OtpController>(byId("code"), "otp").clear()],
    [
      "taken over by the page during a conversion",
      () => {
        field(1).focus();
        field(1).dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        field(1).value = "２";
        const composed = { bubbles: true, isComposing: true, inputType: "insertCompositionText" };
        field(1).dispatchEvent(new InputEvent("input", composed));
        field(1).value = "";
      },
    ],
  ])("shows the server's digits once the code is %s", async (_, end) => {
    await begin();
    type(0, "1");
    end();
    await refresh(code({ digits: "7" }));
    expect(shown()).toMatchObject({ digits: ["7", "", ""], submitted: "7" });
  });

  it("no longer shows a rejection after the morph", async () => {
    await begin();
    type(0, "x");
    expect([byId("error").hidden, field(0).getAttribute("aria-invalid")]).toEqual([false, "true"]);
    await refresh(code({ error: "" }));
    expect([byId("error").hidden, field(0).getAttribute("aria-invalid")]).toEqual([true, null]);
  });

  it("submits the digits of a field whose target attribute is away", async () => {
    await begin();
    type(0, "1");
    await whileUnmarked(field(0), "otp", () => type(1, "2"));
    expect(shown()).toEqual(two);
    expect(events.at(-1)).toBe('change {"value":"12"}');
  });

  it.each(departures)("submits no digit of a field that left %s", async (_, leave) => {
    await begin();
    type(0, "1");
    type(1, "2");
    await leave(field(1), "otp");
    expect(shown().submitted).toBe("1");
  });

  it("gives a field that left its own attributes back", async () => {
    await begin();
    type(0, "x");
    const left = field(1);
    left.removeAttribute("data-stimeo--otp-target");
    await tick();
    expect(left.hasAttribute("aria-invalid")).toBe(false);
    expect(field(0).getAttribute("aria-invalid")).toBe("true");
  });
});

describe("tags-input across Turbo morphs", () => {
  const target = (name: string) => `data-stimeo--tags-input-target="${name}"`;
  const chip = (tag = "") => `<li data-value="${tag}" ${target("tag")}>
    <span ${target("label")}>${tag}</span>
    <button type="button" aria-label="Remove ${tag || "{label}"}" ${target("remove")}>x</button></li>`;
  const tags = ({ list = ["a", "b"], id = "new", value = "" } = {}) => `
    <form data-controller="stimeo--tags-input">
      <ul aria-label="Tags" ${target("tags")}>${list.map(chip).join("")}</ul>
      <input ${id && `id="${id}"`} type="text" aria-label="New" value="${value}" ${target("input")}
        data-action="keydown->stimeo--tags-input#onKeydown">
      <div ${target("fields")}></div>
      <template ${target("tagTemplate")}>${chip()}</template>
    </form>`;
  const input = () => query<HTMLInputElement>('[type="text"]');
  const type = (text: string) => {
    input().focus();
    input().value = text;
    input().dispatchEvent(new InputEvent("input", { bubbles: true }));
  };
  const chips = () => [...document.querySelectorAll<HTMLElement>("li")];
  const shown = () => ({
    chips: chips().map(({ dataset }) => dataset.value),
    submitted: new FormData(query<HTMLFormElement>("form")).getAll("tags[]"),
    typed: input().value,
  });
  const showing = (list: readonly string[], typed = "") => ({
    chips: list,
    submitted: list,
    typed,
  });
  const begin = async (page: Parameters<typeof tags>[0] = {}) => {
    await start(tags(page), { "tags-input": TagsInputController });
    listen("stimeo--tags-input:change", "stimeo--tags-input:reconcile");
  };

  it.each(morphs)("keeps the text being typed, not the tags, in %s", async (_, morph) => {
    await begin();
    type("c");
    press(input(), "Enter");
    type("dr");
    expect(shown()).toEqual(showing(["a", "b", "c"], "dr"));
    for (const _ of [1, 2]) await morph(tags());
    expect(shown()).toEqual(showing(["a", "b"], "dr"));
    expect(events.map((each) => each.split(" ")[0])).toEqual(["change", "reconcile"]);
  });

  it("shows the server's text once the text became a tag", async () => {
    await begin();
    type("c");
    press(input(), "Enter");
    await refresh(tags({ list: ["a", "b", "c"], value: "next" }));
    expect(shown()).toEqual(showing(["a", "b", "c"], "next"));
  });

  it("shows the server's text in an input without an id", async () => {
    await begin({ id: "" });
    type("dr");
    await refresh(tags({ id: "" }));
    expect(shown()).toEqual(showing(["a", "b"]));
  });

  it("sends the focus in a chip that goes to the input, and leaves any other focus", async () => {
    await begin();
    const remove = (index: number) => query<HTMLButtonElement>("button", chips()[index]);
    remove(1).focus();
    await refresh(tags({ list: ["a"] }));
    expect(document.activeElement).toBe(input());
    remove(0).focus();
    await refresh(tags({ list: ["a"] }));
    expect(document.activeElement).toBe(remove(0));
    await refresh(tags({ list: [] }));
    expect(document.activeElement).toBe(input());
  });

  it.each([
    ["its row", (html: string) => html.replace(/<ul (.*?)<\/ul>/s, "<ol $1</ol>")],
    ["the text of another tag in its element", (html: string) => html],
  ])("sends the focus in a chip to the input once the server renders %s", async (_, change) => {
    await begin();
    const remove = query<HTMLButtonElement>("button", chips()[0]);
    remove.focus();
    await refresh(change(tags({ list: ["b"] })));
    expect(document.activeElement).toBe(input());
    expect(shown()).toEqual(showing(["b"]));
    expect(events.map((each) => each.split(" ")[0])).toEqual(["reconcile"]);
  });

  it("keeps the focus in a chip the server gives an id", async () => {
    await begin();
    const remove = query<HTMLButtonElement>("button", chips()[0]);
    remove.focus();
    await refresh(tags().replace("<li data-value", '<li id="tag" data-value'));
    expect(chips()[0]?.id).toBe("tag");
    expect(document.activeElement).toBe(remove);
  });

  it("keeps the text being typed while the focus is in a chip that goes", async () => {
    await begin();
    type("dr");
    const remove = query<HTMLButtonElement>("button", chips()[1]);
    remove.focus();
    reportRemovals();
    await refresh(tags({ list: ["a"] }));
    expect(document.activeElement).toBe(input());
    expect(shown()).toEqual(showing(["a"], "dr"));
    byId("new").blur();
    await tick();
    await refresh(tags({ list: ["a"] }));
    expect(shown()).toEqual(showing(["a"]));
  });

  it("submits a tag whose target attribute is away", async () => {
    await begin();
    await whileUnmarked(chips()[0] as HTMLElement, "tags-input", () => {
      type("c");
      press(input(), "Enter");
    });
    expect(shown()).toEqual(showing(["a", "b", "c"]));
  });

  it.each(departures)("submits no tag that left %s", async (_, leave) => {
    await begin();
    await leave(chips()[0] as HTMLElement, "tags-input");
    expect(shown().submitted).toEqual(["b"]);
  });
});
