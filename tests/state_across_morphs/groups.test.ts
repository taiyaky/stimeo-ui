import { describe, expect, it } from "vitest";
import { DataGridController } from "../../src/controllers/data_grid_controller";
import { FilterController } from "../../src/controllers/filter_controller";
import { NumberInputController } from "../../src/controllers/number_input_controller";
import { RadioGroupController } from "../../src/controllers/radio_group_controller";
import { ToggleGroupController } from "../../src/controllers/toggle_group_controller";
import {
  cleanUpMorphPage,
  connected,
  departures,
  events,
  listen,
  morphs,
  refresh,
  start,
  unmarkWhileAway,
  whileUnmarked,
} from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { press } from "../helpers/keyboard";
import { tick } from "../helpers/timing";

/**
 * Components of many alike elements across Turbo morphs. What is chosen follows the server, as a
 * plain control does; the focus, the one tab stop and what follows from the choice stay whole.
 */

cleanUpMorphPage();

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
/** What `id` holds of `tabindex` each time a morph is done with it; without one it loses the focus. */
const tabindexes = (id: string) => {
  const seen: (string | null)[] = [];
  byId(id).addEventListener("turbo:morph-element", (event) => {
    if (event.target === byId(id)) seen.push(byId(id).getAttribute("tabindex"));
  });
  return seen;
};
const stops = () => all('[tabindex="0"]').map(({ id }) => id);

describe.each([
  {
    name: "radio-group",
    controller: RadioGroupController,
    role: "radio",
    state: "aria-checked",
    target: "radio",
    own: 'role="radiogroup" aria-label="Size"',
    fields: '<input type="hidden" name="v" data-stimeo--radio-group-target="field">',
  },
  {
    name: "toggle-group",
    controller: ToggleGroupController,
    role: "button",
    state: "aria-pressed",
    target: "item",
    own: 'role="group" aria-label="Size" data-stimeo--toggle-group-mode-value="single" data-stimeo--toggle-group-name-value="v"',
    fields: '<div data-stimeo--toggle-group-target="fields"></div>',
  },
])("$name across Turbo morphs", ({ name, controller, role, state, target, own, fields }) => {
  const group = (chosen = "a") => `
    <form><div data-controller="stimeo--${name}" ${own}>
      ${["a", "b", "c"]
        .map(
          (value) => `<div id="${value}" role="${role}" data-value="${value}"
            ${state}="${value === chosen}" data-stimeo--${name}-target="${target}">${value}</div>`,
        )
        .join("")}
      ${fields}
    </div></form>`;
  const shown = () => ({
    chosen: all(`[${state}="true"]`).map(({ id }) => id),
    submitted: new FormData(query<HTMLFormElement>("form")).getAll("v"),
  });
  const choose = (id: string) => {
    byId(id).focus();
    byId(id).click();
  };
  const begin = async () => {
    await start(group(), { [name]: controller });
    listen(`stimeo--${name}:change`, `stimeo--${name}:reconcile`);
  };

  it.each(morphs)("shows and submits the server's choice in %s, focus kept", async (_, morph) => {
    await begin();
    choose("b");
    expect(shown()).toEqual({ chosen: ["b"], submitted: ["b"] });
    const seen = tabindexes("b");
    for (const _ of [1, 2]) await morph(group());
    expect(shown()).toEqual({ chosen: ["a"], submitted: ["a"] });
    expect(document.activeElement).toBe(byId("b"));
    expect(seen).toHaveLength(2);
    expect(seen).not.toContain(null);
    expect(stops()).toHaveLength(1);
    expect(events.map((each) => each.split(" ")[0])).toEqual(["change", "reconcile"]);
    press(byId("b"), "ArrowRight");
    expect(stops()).toEqual(["c"]);
  });

  it("chooses one while the target attribute of the one before is away", async () => {
    await begin();
    await whileUnmarked(byId("a"), name, () => choose("b"));
    expect(shown()).toEqual({ chosen: ["b"], submitted: ["b"] });
    expect(stops()).toEqual(["b"]);
  });

  it("answers in one whose target attribute is away", async () => {
    await begin();
    await whileUnmarked(byId("b"), name, () => {
      byId("b").click();
      press(byId("b"), "ArrowRight");
    });
    expect(document.activeElement).toBe(byId("c"));
  });

  it("leaves the focus where the page put it as the focused one moved", async () => {
    await begin();
    byId("b").focus();
    byId("c").after(byId("b"));
    const other = document.createElement("button");
    document.body.append(other);
    other.focus();
    await tick();
    expect(document.activeElement).toBe(other);
  });

  it("frees one that left while the group was away", async () => {
    await begin();
    await unmarkWhileAway(byId("c"), name);
    expect(byId("c").hasAttribute("tabindex")).toBe(false);
  });
});

describe("data-grid across Turbo morphs", () => {
  const target = (part: string) => `data-stimeo--data-grid-target="${part}"`;
  const keys = 'data-action="keydown->stimeo--data-grid#onKeydown"';
  const header = (id: string) =>
    `<th id="${id}" role="columnheader" aria-sort="none" ${target("columnHeader")} ${keys}>${id}</th>`;
  const row = (
    id: string,
  ) => `<tr role="row" data-value="${id}" aria-selected="false" ${target("row")}>
    ${["1", "2"].map((n) => `<td id="${id}${n}" role="gridcell" ${target("cell")} ${keys}>${id}${n}</td>`).join("")}</tr>`;
  const grid = () => `
    <form><table role="grid" aria-label="People" data-controller="stimeo--data-grid"
      data-stimeo--data-grid-selection-value="multiple" data-stimeo--data-grid-name-value="v">
      <thead><tr role="row">${header("name")}${header("age")}</tr></thead>
      <tbody>${row("a")}${row("b")}</tbody>
      <tfoot><tr><td ${target("fields")}></td></tr></tfoot>
    </table></form>`;
  const sorts = () => all("th").map((each) => each.getAttribute("aria-sort"));
  const begin = () => start(grid(), { "data-grid": DataGridController });

  it("follows the server's rows and their order, and keeps the focus in its cell", async () => {
    await begin();
    byId("a1").focus();
    press(byId("a1"), "ArrowDown");
    press(byId("b1"), " ");
    press(byId("b1"), "ArrowRight");
    expect(new FormData(query<HTMLFormElement>("form")).getAll("v")).toEqual(["b"]);
    const seen = tabindexes("b2");
    for (const _ of [1, 2]) await refresh(grid());
    expect(document.activeElement).toBe(byId("b2"));
    expect(seen).toEqual(["0", "0"]);
    expect(stops()).toEqual(["b2"]);
    expect(all('[aria-selected="true"]')).toEqual([]);
    expect(new FormData(query<HTMLFormElement>("form")).getAll("v")).toEqual([]);
  });

  it("sorts by one header, with one tab stop, while the target attribute of another is away", async () => {
    await begin();
    byId("name").focus();
    press(byId("name"), "Enter");
    await whileUnmarked(byId("name"), "data-grid", () => {
      byId("age").focus();
      press(byId("age"), "Enter");
      press(byId("age"), "ArrowDown");
    });
    expect(sorts()).toEqual(["none", "ascending"]);
    expect(stops()).toEqual(["a2"]);
  });

  it("sorts by a header whose own target attribute is away, and frees one that left", async () => {
    await begin();
    await whileUnmarked(byId("name"), "data-grid", () => press(byId("name"), "Enter"));
    expect(sorts()).toEqual(["ascending", "none"]);
    byId("name").removeAttribute("data-stimeo--data-grid-target");
    await tick();
    expect(sorts()).toEqual(["none", "none"]);
    expect(byId("name").hasAttribute("tabindex")).toBe(false);
  });

  it("frees a header that left while the grid was away", async () => {
    await begin();
    press(byId("name"), "Enter");
    await unmarkWhileAway(byId("name"), "data-grid");
    expect(sorts()).toEqual(["none", "none"]);
  });
});

describe("number-input with a button whose target attribute is away", () => {
  const button = (direction: string) => `<button type="button" id="${direction}"
    data-stimeo--number-input-target="${direction}"
    data-action="stimeo--number-input#${direction}">${direction}</button>`;
  const page = `<div data-controller="stimeo--number-input"
    data-stimeo--number-input-min-value="0" data-stimeo--number-input-max-value="2">${button("decrement")}
    <input type="number" aria-label="Count" min="0" max="2" value="1" data-stimeo--number-input-target="input">
    ${button("increment")}</div>`;
  const disabled = () => all("button").map((each) => (each as HTMLButtonElement).disabled);

  it.each([
    ["decrement", [true, false]],
    ["increment", [false, true]],
  ])("disables %s at its bound", async (direction, expected) => {
    await start(page, { "number-input": NumberInputController });
    await whileUnmarked(byId(direction), "number-input", () => byId(direction).click());
    expect(disabled()).toEqual(expected);
  });

  describe.each(departures)("once it left %s", (_, leave) => {
    it.each(["decrement", "increment"])("leaves %s alone", async (left) => {
      await start(page, { "number-input": NumberInputController });
      await leave(byId(left), "number-input");
      byId(left).click();
      expect(disabled()).toEqual([false, false]);
    });
  });
});

describe("filter across Turbo morphs", () => {
  const target = (part: string) => `data-stimeo--filter-target="${part}"`;
  const item = (id: string, token: string) =>
    `<li id="${id}" data-stimeo--filter-tokens="${token}" ${target("item")}>${id}</li>`;
  const list = ({ pressed = false, extra = "", controls = target("control") } = {}) => `
    <div data-controller="stimeo--filter"
      data-action="stimeo--toggle-group:change->stimeo--filter#apply stimeo--toggle-group:reconcile->stimeo--filter#apply">
      <div data-controller="stimeo--toggle-group" role="group" aria-label="Kinds">
        <button type="button" id="red" data-value="red" aria-pressed="${pressed}"
          data-stimeo--toggle-group-target="item" ${controls}>Red</button>
        <div data-stimeo--toggle-group-target="fields"></div>
      </div>
      <ul id="colors" ${target("group")}>${item("r", "red")}${item("b", "blue")}${extra}</ul>
      <ul id="others" ${target("group")}>${item("g", "green")}</ul>
      <p id="empty" ${target("empty")} hidden>None</p>
    </div>`;
  const hidden = () => all("[hidden]").map(({ id }) => id);
  const pressed = () => byId("red").getAttribute("aria-pressed");
  const begin = async (options: Parameters<typeof list>[0] = {}) => {
    await start(list(options), { filter: FilterController, "toggle-group": ToggleGroupController });
    listen("stimeo--filter:change");
  };

  it("shows what the server's controls leave, however often it renders them", async () => {
    await begin();
    byId("red").click();
    await tick();
    expect(hidden()).toEqual(["b", "others", "g", "empty"]);
    for (const _ of [1, 2]) await refresh(list());
    expect([pressed(), hidden()]).toEqual(["false", ["empty"]]);
    for (const _ of [1, 2]) await refresh(list({ pressed: true }));
    expect([pressed(), hidden()]).toEqual(["true", ["b", "others", "g", "empty"]]);
    expect(events).toHaveLength(3);
  });

  it("clears a toggle group for good, with what it submits", async () => {
    await begin({ pressed: true });
    connected<FilterController>(query("[data-controller]"), "filter").clear();
    await tick();
    expect([pressed(), hidden()]).toEqual(["false", ["empty"]]);
    expect(all("input")).toEqual([]);
    byId("red").click();
    await tick();
    expect([pressed(), hidden()]).toEqual(["true", ["b", "others", "g", "empty"]]);
    expect(all("input")).toHaveLength(1);
  });

  it.each([
    ["an item", "r"],
    ["an item it hides", "b"],
    ["a group", "others"],
    ["the control", "red"],
  ])("applies the control while the target attribute of %s is away", async (_, id) => {
    await begin();
    await whileUnmarked(byId(id), "filter", () => byId("red").click());
    expect(hidden()).toEqual(["b", "others", "g", "empty"]);
  });

  describe.each(departures)("once a target left %s", (_, leave) => {
    it.each([
      ["the item", "b", ["others", "g", "empty"]],
      ["the group", "others", ["b", "g", "empty"]],
      ["the control", "red", ["empty"]],
    ])("filters without %s", async (_, id, expected) => {
      await begin();
      await leave(byId(id), "filter");
      byId("red").click();
      await tick();
      expect(hidden()).toEqual(expected);
    });
  });

  it.each([
    ["an item", "r", item("new", "blue")],
    ["a group", "others", `<ul id="new" ${target("group")}></ul>`],
    ["an empty region", "empty", `<p id="new" ${target("empty")}>None</p>`],
  ])("filters %s that arrives alone", async (_, before, arrival) => {
    await begin({ pressed: true });
    byId(before).insertAdjacentHTML("afterend", arrival);
    await tick();
    expect(hidden()).toContain("new");
  });

  it("filters what arrives and counts what stays", async () => {
    await begin({ pressed: true });
    byId("colors").insertAdjacentHTML("beforeend", item("x", "blue") + item("y", "red"));
    byId("others").insertAdjacentHTML(
      "afterend",
      `<div><ul id="new" ${target("group")}></ul><p id="none" ${target("empty")}>None</p></div>`,
    );
    await tick();
    expect(hidden()).toEqual(["b", "x", "others", "g", "new", "none", "empty"]);
    expect(events.at(-1)).toBe('change {"active":["red"],"visibleCount":2,"total":5}');
    byId("y").remove();
    byId("r").removeAttribute("data-stimeo--filter-target");
    await tick();
    expect(events.at(-1)).toBe('change {"active":["red"],"visibleCount":0,"total":3}');
    expect(hidden()).toContain("colors");
    expect(hidden()).not.toContain("empty");
  });

  it("counts a control that arrives, and none that left", async () => {
    await begin({ pressed: true, controls: "" });
    expect(hidden()).toEqual(["empty"]);
    byId("red").setAttribute("data-stimeo--filter-target", "control");
    await tick();
    expect(hidden()).toEqual(["b", "others", "g", "empty"]);
    byId("red").removeAttribute("data-stimeo--filter-target");
    await tick();
    expect(hidden()).toEqual(["empty"]);
  });
});
