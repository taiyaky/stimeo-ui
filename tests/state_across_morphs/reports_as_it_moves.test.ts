import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BulkSelectController } from "../../src/controllers/bulk_select_controller";
import { CalendarController } from "../../src/controllers/calendar_controller";
import { CarouselController } from "../../src/controllers/carousel_controller";
import { CharacterCounterController } from "../../src/controllers/character_counter_controller";
import { CheckboxController } from "../../src/controllers/checkbox_controller";
import { ColorPickerController } from "../../src/controllers/color_picker_controller";
import { ConditionalFieldsController } from "../../src/controllers/conditional_fields_controller";
import { CurrencyInputController } from "../../src/controllers/currency_input_controller";
import { DataGridController } from "../../src/controllers/data_grid_controller";
import { InputMaskController } from "../../src/controllers/input_mask_controller";
import { NestedFormController } from "../../src/controllers/nested_form_controller";
import { NumberInputController } from "../../src/controllers/number_input_controller";
import { OtpController } from "../../src/controllers/otp_controller";
import { OverflowMenuController } from "../../src/controllers/overflow_menu_controller";
import { PaginationController } from "../../src/controllers/pagination_controller";
import { RangeSliderController } from "../../src/controllers/range_slider_controller";
import { RatingController } from "../../src/controllers/rating_controller";
import { ResizableController } from "../../src/controllers/resizable_controller";
import { SeparatorController } from "../../src/controllers/separator_controller";
import { SidebarController } from "../../src/controllers/sidebar_controller";
import { SliderController } from "../../src/controllers/slider_controller";
import { StepperController } from "../../src/controllers/stepper_controller";
import { SwitchController } from "../../src/controllers/switch_controller";
import { TagsInputController } from "../../src/controllers/tags_input_controller";
import { ThemeController } from "../../src/controllers/theme_controller";
import { TimePickerController } from "../../src/controllers/time_picker_controller";
import { ToggleGroupController } from "../../src/controllers/toggle_group_controller";
import { TreeViewController } from "../../src/controllers/tree_view_controller";
import { cleanUpMorphPage, events, listen, refresh, start } from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { click, itReportsTheServersChange, press, type } from "../helpers/moved_component";
import { tick } from "../helpers/timing";

/**
 * Components that hold a value, as the server changes it in the same morph that puts the component
 * into another container. Stimulus disconnects and connects the same controller then, whose
 * listeners still have to hear of the change.
 */

cleanUpMorphPage();
beforeEach(() => {
  localStorage.setItem("stimeo--sidebar:closed", "1");
  localStorage.setItem("stimeo--sidebar:open", "0");
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: !/reduce|9999/.test(media),
    addEventListener() {},
    removeEventListener() {},
  }));
  // Two elements of any kind fit into a row.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(250);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
});
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Renders the component `name`, without `stimeo--`, around `content`. */
const host = (name: string, attributes: string, content = "", tag = "div") =>
  `<${tag} id="host" data-controller="stimeo--${name}" ${attributes}>${content}</${tag}>`;
const target = (name: string, part: string) => `data-stimeo--${name}-target="${part}"`;
const value = (name: string, key: string, is: unknown) =>
  `data-stimeo--${name}-${key}-value="${is}"`;
const on = (name: string, action: string) =>
  `data-action="${action.replace("#", `stimeo--${name}#`)}"`;
const all = <T>(items: readonly T[], render: (item: T) => string) => items.map(render).join("");

const slider = (now: number) =>
  host(
    "slider",
    value("slider", "value", now),
    `<div id="thumb" role="slider" tabindex="0" aria-label="Volume" ${target("slider", "thumb")}
      ${on("slider", "keydown->#onKeydown")}></div>`,
  );
const range = (from: number) =>
  host(
    "range-slider",
    `${value("range-slider", "start", from)} ${value("range-slider", "end", 80)}`,
    all(
      ["start", "end"],
      (end) => `<div id="${end}" role="slider" tabindex="0" aria-label="${end}"
        ${target("range-slider", `${end}Thumb`)} ${on("range-slider", "keydown->#onKeydown")}></div>`,
    ),
  );
const rating = (stars: number) =>
  host(
    "rating",
    `role="radiogroup" aria-label="Score" ${value("rating", "value", stars)}`,
    all(
      [1, 2, 3],
      (star) => `<span id="star-${star}" role="radio" aria-label="${star}"
        ${target("rating", "symbol")} ${on("rating", "click->#select")}></span>`,
    ),
  );
const toggles = (pressed: string) =>
  host(
    "toggle-group",
    'role="group" aria-label="Size"',
    all(
      ["a", "b", "c"],
      (id) => `<button type="button" id="${id}" data-value="${id}" aria-pressed="${id === pressed}"
        ${target("toggle-group", "item")}>${id}</button>`,
    ),
  );
const toggle = (isOn: boolean) =>
  host(
    "switch",
    `role="switch" tabindex="0" aria-label="On" aria-checked="${isOn}" ${on("switch", "click->#toggle")}`,
  );
const stepper = (index: number) =>
  host(
    "stepper",
    `aria-label="Checkout" ${value("stepper", "index", index)}`,
    all(
      [0, 1, 2],
      (step) => `<li ${target("stepper", "step")}><button type="button" id="step-${step}"
        data-stimeo--stepper-index-param="${step}" ${on("stepper", "#goto")}>${step}</button></li>`,
    ),
    "ol",
  );
const pagination = (now: number) =>
  host(
    "pagination",
    `aria-label="Pages" ${value("pagination", "page", now)} ${value("pagination", "total", 3)}`,
    all(
      [1, 2, 3],
      (page) => `<button type="button" id="page-${page}" data-page="${page}"
        ${target("pagination", "page")} ${on("pagination", "#select")}>${page}</button>`,
    ),
    "nav",
  );
const number = (count: number) =>
  host(
    "number-input",
    "",
    `<input id="count" type="number" aria-label="Count" value="${count}"
      ${target("number-input", "input")}><button type="button" id="more"
      ${target("number-input", "increment")} ${on("number-input", "#increment")}>+</button>`,
  );
const color = (hex: string) =>
  host(
    "color-picker",
    value("color-picker", "value", hex),
    `<div id="hue" role="slider" aria-label="Hue" data-channel="hue" tabindex="0"
      ${target("color-picker", "slider")} ${on("color-picker", "keydown->#onKeydown")}></div>`,
  );
const time = (minute: number) =>
  host(
    "time-picker",
    'role="group" aria-label="Time"',
    all(
      [
        ["hour", 9],
        ["minute", minute],
      ],
      ([unit, now]) => `<span id="${unit}" role="spinbutton" tabindex="0" aria-label="${unit}"
        aria-valuenow="${now}" data-segment="${unit}" ${target("time-picker", "segment")}
        ${on("time-picker", "keydown->#onKeydown")}>${now}</span>`,
    ),
  );
const tree = (selected: string) =>
  host(
    "tree-view",
    'role="tree" aria-label="Files"',
    all(
      ["src", "docs", "lib"],
      (id) => `<div id="${id}" role="treeitem" data-value="${id}" ${target("tree-view", "item")}
        ${id === selected ? 'aria-selected="true"' : ""} ${on("tree-view", "click->#select")}
        >${id}</div>`,
    ),
  );
const grid = (selected: string) =>
  host(
    "data-grid",
    `role="grid" aria-label="People" ${value("data-grid", "selection", "single")}`,
    `<tbody>${all(
      ["a", "b", "c"],
      (id) => `<tr role="row" data-value="${id}" aria-selected="${id === selected}"
        ${target("data-grid", "row")}><td id="${id}" role="gridcell" ${target("data-grid", "cell")}
          ${on("data-grid", "keydown->#onKeydown")}>${id}</td></tr>`,
    )}</tbody>`,
    "table",
  );
const box = (id: string, isChecked: boolean, rest: string) =>
  `<input type="checkbox" id="${id}" aria-label="${id}" ${isChecked ? "checked" : ""} ${rest}>`;
const boxes = (isChecked: boolean) =>
  host(
    "checkbox",
    "",
    box("all", false, target("checkbox", "parent")) +
      all(["a", "b"], (id) =>
        box(
          id,
          isChecked && id === "a",
          `${target("checkbox", "child")} ${on("checkbox", "change->#onChildChange")}`,
        ),
      ),
  );
const rows = (isChecked: boolean) =>
  host(
    "bulk-select",
    "",
    all(["a", "b"], (id) => box(id, isChecked && id === "a", target("bulk-select", "item"))),
  );
const gift = (isChecked: boolean) =>
  host(
    "conditional-fields",
    "",
    `${box("gift", isChecked, target("conditional-fields", "trigger"))}
      <div id="note" data-when-checked hidden ${target("conditional-fields", "region")}>Note</div>`,
  );
/** Checks a box as the user does. */
const check = (...ids: string[]) => {
  for (const id of ids) {
    (byId(id) as HTMLInputElement).checked = true;
    byId(id).dispatchEvent(new Event("change", { bubbles: true }));
  }
};
const tags = (...names: string[]) =>
  host(
    "tags-input",
    "",
    `<ul aria-label="Tags" ${target("tags-input", "tags")}>${all(
      names,
      (name) => `<li id="${name}" data-value="${name}" ${target("tags-input", "tag")}><span
        ${target("tags-input", "label")}>${name}</span><button type="button" aria-label="Remove ${name}"
        ${target("tags-input", "remove")}>x</button></li>`,
    )}</ul><input id="new" aria-label="New" ${target("tags-input", "input")}>`,
  );
const counter = (text: string) =>
  host(
    "character-counter",
    "",
    `<textarea id="text" aria-label="Message"
      ${target("character-counter", "input")}>${text}</textarea>`,
  );
const nested = (...records: string[]) =>
  host(
    "nested-form",
    "",
    `<div id="records" ${target("nested-form", "list")}>${all(
      records,
      (id) => `<fieldset id="${id}"><input aria-label="${id}"></fieldset>`,
    )}</div><template ${target("nested-form", "template")}><fieldset></fieldset></template>
      <button type="button" id="add" ${on("nested-form", "#add")}>Add</button>`,
  );
const code = (first: string) =>
  host(
    "otp",
    "",
    all(
      [first, ""],
      (digit) =>
        `<input aria-label="Digit" maxlength="1" value="${digit}" ${target("otp", "field")}>`,
    ),
  );
const separator = (now: number) =>
  host(
    "separator",
    `aria-label="Size" ${value("separator", "focusable", true)} ${value("separator", "value", now)}
      ${on("separator", "keydown->#onKeydown")}`,
  );
const splitter = (now: number) =>
  host(
    "resizable",
    value("resizable", "value", now),
    `<div id="left" ${target("resizable", "primary")}>1</div><div id="bar" role="separator"
      tabindex="0" ${target("resizable", "separator")} ${on("resizable", "keydown->#onKeydown")}></div>`,
  );
const slides = (selected: number) =>
  host(
    "carousel",
    'aria-label="Photos"',
    `${all([1, 2, 3], (slide) => `<div id="slide-${slide}" ${target("carousel", "slide")}></div>`)}
      <button id="on" ${target("carousel", "next")}>Next</button><div role="tablist">${all(
        [1, 2, 3],
        (slide) => `<button id="to-${slide}" role="tab" aria-selected="${slide === selected}"
          ${target("carousel", "picker")}>${slide}</button>`,
      )}</div>`,
    "section",
  );
const month = (selected: string, shown = "2026-05") =>
  host(
    "calendar",
    `${value("calendar", "month", shown)} ${value("calendar", "selected", selected)}`,
    `<button type="button" id="later" ${on("calendar", "#next")}>Next</button><div role="grid"
      aria-label="Day" ${target("calendar", "grid")}>${`<span role="gridcell" tabindex="-1"
        ${target("calendar", "day")} ${on("calendar", "click->#select")}></span>`.repeat(
        42,
      )}</div>`,
  );
const sidebar = (key: string, breakpoint = 768) =>
  host(
    "sidebar",
    `${value("sidebar", "key", key)} ${value("sidebar", "breakpoint", breakpoint)}`,
    `<button type="button" id="menu" ${target("sidebar", "trigger")}>Menu</button>
      <aside id="panel" aria-label="Main" ${target("sidebar", "panel")}></aside>`,
  );
const actions = (...ids: string[]) =>
  host(
    "overflow-menu",
    'role="toolbar" aria-label="Actions"',
    `<div ${target("overflow-menu", "items")}>${all(ids, (id) => `<a id="${id}" href="#">${id}</a>`)}
      </div><div id="more" hidden ${target("overflow-menu", "more")}><button type="button"
        ${target("menu", "trigger")}>More</button><div role="menu" ${target("menu", "menu")}></div>
      </div>`,
  );
const themes = (mode: string) =>
  host(
    "theme",
    `role="radiogroup" aria-label="Theme" ${value("theme", "mode", mode)}`,
    all(
      ["light", "dark"],
      (each) => `<button type="button" id="${each}" role="radio" data-value="${each}"
        ${target("theme", "option")}>${each}</button>`,
    ),
  );
const amount = (text: string) =>
  host(
    "currency-input",
    value("currency-input", "locale", "en"),
    `<input id="typed" aria-label="Price" value="${text}" ${target("currency-input", "display")}
      ${on("currency-input", "input->#format")}>`,
  );
const mask = (
  text: string,
) => `<input id="host" aria-label="Day" data-controller="stimeo--input-mask"
  value="${text}" ${value("input-mask", "pattern", "99/99")} ${on("input-mask", "input->#format")}>`;

itReportsTheServersChange([
  {
    name: "slider",
    controller: SliderController,
    page: slider(40),
    served: slider(70),
    act: () => press("thumb", "ArrowRight"),
  },
  {
    name: "range-slider",
    controller: RangeSliderController,
    page: range(20),
    served: range(40),
    act: () => press("start", "ArrowRight"),
  },
  {
    name: "rating",
    controller: RatingController,
    page: rating(1),
    served: rating(2),
    act: () => click("star-3"),
  },
  {
    name: "toggle-group",
    controller: ToggleGroupController,
    page: toggles("a"),
    served: toggles("b"),
    act: () => click("c"),
  },
  {
    name: "switch",
    controller: SwitchController,
    page: toggle(false),
    served: toggle(true),
  },
  {
    name: "stepper",
    controller: StepperController,
    page: stepper(0),
    served: stepper(1),
    act: () => click("step-2"),
  },
  {
    name: "pagination",
    controller: PaginationController,
    page: pagination(1),
    served: pagination(2),
    act: () => click("page-3"),
  },
  {
    name: "number-input",
    controller: NumberInputController,
    page: number(2),
    served: number(4),
    act: () => click("more"),
  },
  {
    name: "color-picker",
    controller: ColorPickerController,
    page: color("#ff0000"),
    served: color("#0000ff"),
    act: () => press("hue", "ArrowRight"),
  },
  {
    name: "time-picker",
    controller: TimePickerController,
    page: time(30),
    served: time(45),
    act: () => press("minute", "ArrowUp"),
  },
  {
    name: "tree-view",
    controller: TreeViewController,
    page: tree("src"),
    served: tree("docs"),
    act: () => click("lib"),
  },
  {
    name: "data-grid",
    controller: DataGridController,
    page: grid("a"),
    served: grid("b"),
    act: () => press("c", " "),
  },
  {
    name: "checkbox",
    controller: CheckboxController,
    page: boxes(false),
    served: boxes(true),
    act: () => check("a", "b"),
  },
  {
    name: "bulk-select",
    controller: BulkSelectController,
    page: rows(false),
    served: rows(true),
    act: () => check("a", "b"),
  },
  {
    name: "conditional-fields",
    controller: ConditionalFieldsController,
    page: gift(false),
    served: gift(true),
  },
  {
    name: "tags-input",
    controller: TagsInputController,
    page: tags("a", "b"),
    served: tags("a", "b", "c"),
    act: () => query("#b button").click(),
  },
  {
    name: "character-counter",
    controller: CharacterCounterController,
    page: counter("ab"),
    served: counter("abc"),
    act: () => type("text", "abcd"),
  },
  {
    name: "nested-form",
    controller: NestedFormController,
    page: nested("a"),
    served: nested("a", "b", "c"),
    act: () => click("add"),
  },
  {
    name: "otp",
    controller: OtpController,
    page: code(""),
    served: code("1"),
  },
  {
    name: "separator",
    controller: SeparatorController,
    page: separator(50),
    served: separator(70),
    act: () => press("host", "ArrowRight"),
  },
  {
    name: "resizable",
    controller: ResizableController,
    page: splitter(50),
    served: splitter(70),
    act: () => press("bar", "ArrowRight"),
  },
  {
    name: "carousel",
    controller: CarouselController,
    page: slides(1),
    served: slides(3),
    act: () => click("on"),
  },
  {
    name: "calendar",
    controller: CalendarController,
    value: "selected",
    page: month("2026-05-09"),
    served: month("2026-05-12"),
    act: () => query('[data-date="2026-05-20"]').click(),
  },
  {
    name: "calendar",
    controller: CalendarController,
    value: "month",
    page: month(""),
    served: month("", "2026-09"),
    act: () => click("later"),
    events: ["change", "monthchange", "reconcile"],
  },
  {
    name: "sidebar",
    controller: SidebarController,
    value: "breakpoint",
    page: sidebar("open"),
    served: sidebar("open", 9999),
  },
  {
    name: "sidebar",
    controller: SidebarController,
    value: "key",
    page: sidebar("open"),
    served: sidebar("closed"),
  },
  {
    name: "overflow-menu",
    controller: OverflowMenuController,
    page: actions("a", "b", "c"),
    served: actions("a", "b", "c", "d"),
    events: ["reconcile"],
  },
  {
    name: "theme",
    controller: ThemeController,
    page: themes("light"),
    served: themes("dark"),
  },
  {
    name: "currency-input",
    controller: CurrencyInputController,
    page: amount("2.00"),
    served: amount("3.00"),
    act: () => type("typed", "7"),
  },
  {
    name: "input-mask",
    controller: InputMaskController,
    page: mask("12/34"),
    served: mask("56/78"),
    act: () => type("host", "11"),
  },
]);

describe("overflow-menu", () => {
  it("tells of its count as it connects, not as a morph moves it", async () => {
    const page = (container: string, ...ids: string[]) =>
      `<${container}>${actions(...ids)}</${container}>`;
    listen("stimeo--overflow-menu:change", "stimeo--overflow-menu:reconcile");
    await start(page("section", "a", "b", "c"), { "overflow-menu": OverflowMenuController });
    await refresh(page("article", "a", "b", "c"));
    await refresh(page("section", "a", "b", "c", "d"));
    const { parentElement: container } = byId("host");
    byId("host").remove();
    await tick();
    container?.append(...document.createRange().createContextualFragment(actions("a")).childNodes);
    await tick();
    expect(events).toEqual([
      'change {"overflowCount":2,"total":3}',
      'reconcile {"overflowCount":3,"total":4}',
      'change {"overflowCount":0,"total":1}',
    ]);
  });

  it("tells of its count again as a script moves it", async () => {
    listen("stimeo--overflow-menu:change", "stimeo--overflow-menu:reconcile");
    await start(`<section>${actions("a", "b", "c")}</section>`, {
      "overflow-menu": OverflowMenuController,
    });
    document.body.append(byId("host"));
    await tick();
    expect(events).toEqual(Array(2).fill('change {"overflowCount":2,"total":3}'));
  });
});
