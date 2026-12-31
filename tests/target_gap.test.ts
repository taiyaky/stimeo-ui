import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComboboxController } from "../src/controllers/combobox_controller";
import { ContextMenuController } from "../src/controllers/context_menu_controller";
import { DropdownController } from "../src/controllers/dropdown_controller";
import { HoverCardController } from "../src/controllers/hover_card_controller";
import { ListboxController } from "../src/controllers/listbox_controller";
import { MenuController } from "../src/controllers/menu_controller";
import { MultiSelectController } from "../src/controllers/multi_select_controller";
import { PopoverController } from "../src/controllers/popover_controller";
import { ReadMoreController } from "../src/controllers/read_more_controller";
import { SkeletonController } from "../src/controllers/skeleton_controller";
import { SpinnerController } from "../src/controllers/spinner_controller";
import { TooltipController } from "../src/controllers/tooltip_controller";
import { byId } from "./helpers/dom";
import { host, option } from "./helpers/former_first";
import { typeKey } from "./helpers/keyboard";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { type Actions, describeTargetGap, type TargetGapCase } from "./helpers/target_gap";
import { tick } from "./helpers/timing";

const open = (controller: Actions) => void controller.open?.();
const close = (controller: Actions) => void controller.close?.();

/** Presses `key` where the page's focus is, or on the element with `id`. */
const press = (key: string, id?: string) => void typeKey(id ? byId(id) : document, key);

const popover = (trigger: string, panel: string) =>
  host(
    "popover",
    `<button id="${trigger}" data-stimeo--popover-target="trigger" aria-controls="${panel}">Info</button>
     <div id="${panel}" data-stimeo--popover-target="panel" role="dialog" aria-label="Info"><button id="first">OK</button></div>`,
  );

const dropdown = (trigger: string, menu: string) =>
  host(
    "dropdown",
    `<button id="${trigger}" data-stimeo--dropdown-target="trigger">Options</button>
     <div id="${menu}" data-stimeo--dropdown-target="menu"><a href="#a">A</a></div>`,
  );

const menu = (trigger: string, list: string) =>
  host(
    "menu",
    `<button id="${trigger}" data-stimeo--menu-target="trigger" aria-haspopup="menu">Actions</button>
     <div id="${list}" data-stimeo--menu-target="menu" role="menu" aria-label="Actions">
       <button id="item" role="menuitem" data-stimeo--menu-target="item">Edit</button>
     </div>`,
  );

const contextMenu = (region: string, list: string) =>
  host(
    "context-menu",
    `<div id="${region}" tabindex="0" data-stimeo--context-menu-target="region">Row</div>
     <div id="${list}" data-stimeo--context-menu-target="menu" role="menu" aria-label="Actions">
       <button id="item" role="menuitem" data-stimeo--context-menu-target="item">Edit</button>
     </div>`,
  );

const multiSelect = (ids: Partial<Record<"input" | "list" | "tags" | "fields", string>> = {}) =>
  host(
    "multi-select",
    `<ul id="${ids.tags ?? "tags"}" data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>
     <input id="${ids.input ?? "input"}" role="combobox" aria-label="Fruit" data-stimeo--multi-select-target="input"
            data-action="keydown->stimeo--multi-select#onKeydown">
     <ul id="${ids.list ?? "list"}" role="listbox" aria-label="Fruit" aria-multiselectable="true"
         data-stimeo--multi-select-target="list">${option("multi-select", 1)}${option("multi-select", 2)}</ul>
     <div id="${ids.fields ?? "fields"}" data-stimeo--multi-select-target="fields"></div>
     <template data-stimeo--multi-select-target="tagTemplate">
       <li data-stimeo--multi-select-target="tag">
         <span data-stimeo--multi-select-target="label"></span>
         <button type="button" aria-label="Remove {label}" data-stimeo--multi-select-target="remove">×</button>
       </li>
     </template>`,
    `data-stimeo--multi-select-name-value="fruits[]"`,
  );

const hoverCard = (trigger: string, card: string) =>
  host(
    "hover-card",
    `<a id="${trigger}" href="#user" data-stimeo--hover-card-target="trigger">User</a>
     <div id="${card}" data-stimeo--hover-card-target="card">Card</div>`,
    `data-stimeo--hover-card-open-delay-value="0"`,
  );

const TOOLTIP = host(
  "tooltip",
  `<button id="trigger" data-stimeo--tooltip-target="trigger" aria-describedby="held">Save</button>
   <div id="held" data-stimeo--tooltip-target="content" role="tooltip">Saves the draft</div>`,
);

const listbox = (trigger: string, list: string) =>
  host(
    "listbox",
    `<button id="${trigger}" role="combobox" aria-haspopup="listbox" aria-controls="${list}" data-stimeo--listbox-target="trigger"
             data-action="keydown->stimeo--listbox#onTriggerKeydown"><span id="label" data-stimeo--listbox-target="value">Choose…</span></button>
     <ul id="${list}" role="listbox" aria-label="Fruit" data-stimeo--listbox-target="list">${option("listbox", 1)}${option("listbox", 2)}</ul>
     <input id="field" type="hidden" data-stimeo--listbox-target="field">`,
  );

const combobox = (input: string, list: string) =>
  host(
    "combobox",
    `<input id="${input}" role="combobox" aria-label="Fruit" aria-controls="${list}" data-stimeo--combobox-target="input"
            data-action="keydown->stimeo--combobox#onKeydown">
     <ul id="${list}" role="listbox" aria-label="Fruit" data-stimeo--combobox-target="list">${option("combobox", 1)}${option("combobox", 2)}</ul>
     <p id="empty" data-stimeo--combobox-target="empty" hidden>Nothing</p>`,
  );

const readMore = (content: string, trigger: string) =>
  host(
    "read-more",
    `<p id="${content}" data-stimeo--read-more-target="content">Long text</p>
     <button id="${trigger}" aria-controls="${content}" data-stimeo--read-more-target="trigger">Read
       <span id="more" data-stimeo--read-more-target="collapsedLabel">more</span><span id="less" data-stimeo--read-more-target="expandedLabel" hidden>less</span></button>`,
  );

/** Whether the read-more of the running case is expanded; its one action toggles. */
let expanded = false;
const expandTo = (state: boolean) => (controller: Actions) => {
  if (expanded === state) return;
  expanded = state;
  controller.toggle?.();
};
const collapsedFirst = () => {
  expanded = false;
};

const skeleton = (placeholder: string, content: string) =>
  host(
    "skeleton",
    `<div id="${placeholder}" data-stimeo--skeleton-target="placeholder">Loading</div>
     <div id="${content}" data-stimeo--skeleton-target="content">Loaded</div>`,
  );
const ready = (controller: Actions) => void controller.ready?.();
const reset = (controller: Actions) => void controller.reset?.();

const spinner = (indicator: string, region: string) =>
  host(
    "spinner",
    `<span id="${indicator}" data-stimeo--spinner-target="indicator">Loading</span>
     <div id="${region}" data-stimeo--spinner-target="region">Results</div>`,
  );
const start = (controller: Actions) => void controller.start?.();
const stop = (controller: Actions) => void controller.stop?.();

/** The singular targets whose attributes a component moves, run through {@link describeTargetGap}. */
const cases: readonly (readonly [string, TargetGapCase])[] = [
  [
    "popover: panel",
    {
      identifier: "stimeo--popover",
      controller: PopoverController,
      markup: popover("trigger", "held"),
      target: "panel",
      open,
      close,
      attributes: ["hidden"],
    },
  ],
  [
    "popover: panel with nothing to focus in it",
    {
      identifier: "stimeo--popover",
      controller: PopoverController,
      markup: host(
        "popover",
        `<button id="trigger" data-stimeo--popover-target="trigger" aria-controls="held">Info</button>
         <div id="held" data-stimeo--popover-target="panel" role="dialog" aria-label="Info">Text</div>`,
      ),
      target: "panel",
      open,
      close,
      attributes: ["hidden", "tabindex"],
      focused: ["tabindex"],
    },
  ],
  [
    "popover: trigger",
    {
      identifier: "stimeo--popover",
      controller: PopoverController,
      markup: popover("held", "panel"),
      target: "trigger",
      open,
      close,
      attributes: ["aria-expanded"],
      former: "same",
    },
  ],
  [
    "dropdown: menu",
    {
      identifier: "stimeo--dropdown",
      controller: DropdownController,
      markup: dropdown("trigger", "held"),
      target: "menu",
      open,
      close,
      attributes: ["hidden"],
    },
  ],
  [
    "dropdown: trigger",
    {
      identifier: "stimeo--dropdown",
      controller: DropdownController,
      markup: dropdown("held", "menu"),
      target: "trigger",
      open,
      close,
      attributes: ["aria-controls", "aria-expanded"],
      former: "same",
    },
  ],
  [
    "menu: menu",
    {
      identifier: "stimeo--menu",
      controller: MenuController,
      markup: menu("trigger", "held"),
      target: "menu",
      open,
      close,
      attributes: ["hidden"],
    },
  ],
  [
    "menu: trigger",
    {
      identifier: "stimeo--menu",
      controller: MenuController,
      markup: menu("held", "menu"),
      target: "trigger",
      open,
      close,
      attributes: ["aria-expanded"],
      former: "same",
    },
  ],
  [
    "hover-card: card",
    {
      identifier: "stimeo--hover-card",
      controller: HoverCardController,
      markup: hoverCard("trigger", "held"),
      target: "card",
      open,
      close: () => press("Escape"),
      attributes: ["data-state", "hidden"],
    },
  ],
  [
    "hover-card: trigger",
    {
      identifier: "stimeo--hover-card",
      controller: HoverCardController,
      markup: hoverCard("held", "card"),
      target: "trigger",
      open,
      close: () => press("Escape"),
      attributes: ["aria-expanded"],
      former: "same",
    },
  ],
  [
    "tooltip: content",
    {
      identifier: "stimeo--tooltip",
      controller: TooltipController,
      markup: TOOLTIP,
      target: "content",
      open: (controller) => void controller.show?.(),
      close: (controller) => void controller.hide?.(),
      attributes: ["data-state", "hidden"],
    },
  ],
  [
    "listbox: list",
    {
      identifier: "stimeo--listbox",
      controller: ListboxController,
      markup: listbox("trigger", "held"),
      target: "list",
      open,
      close,
      attributes: ["hidden"],
    },
  ],
  [
    "listbox: trigger",
    {
      identifier: "stimeo--listbox",
      controller: ListboxController,
      markup: listbox("held", "list"),
      target: "trigger",
      open,
      close,
      attributes: ["aria-activedescendant", "aria-expanded"],
      former: "same",
    },
  ],
  [
    "combobox: list",
    {
      identifier: "stimeo--combobox",
      controller: ComboboxController,
      markup: combobox("input", "held"),
      target: "list",
      open,
      close,
      attributes: ["hidden"],
    },
  ],
  [
    "combobox: input",
    {
      identifier: "stimeo--combobox",
      controller: ComboboxController,
      markup: combobox("held", "list"),
      target: "input",
      open,
      close,
      attributes: ["aria-activedescendant", "aria-expanded"],
    },
  ],
  [
    "combobox: input, with an active option",
    {
      identifier: "stimeo--combobox",
      controller: ComboboxController,
      markup: combobox("held", "list"),
      target: "input",
      open: () => press("ArrowDown", "held"),
      close,
      attributes: ["aria-activedescendant", "aria-expanded"],
    },
  ],
  [
    "read-more: content",
    {
      identifier: "stimeo--read-more",
      controller: ReadMoreController,
      markup: readMore("held", "trigger"),
      target: "content",
      setup: collapsedFirst,
      open: expandTo(true),
      close: expandTo(false),
      attributes: ["data-state"],
    },
  ],
  [
    "read-more: trigger",
    {
      identifier: "stimeo--read-more",
      controller: ReadMoreController,
      markup: readMore("content", "held"),
      target: "trigger",
      setup: collapsedFirst,
      open: expandTo(true),
      close: expandTo(false),
      attributes: ["aria-expanded", "hidden"],
      former: "same",
    },
  ],
  [
    "skeleton: placeholder",
    {
      identifier: "stimeo--skeleton",
      controller: SkeletonController,
      markup: skeleton("held", "content"),
      target: "placeholder",
      open: reset,
      close: ready,
      attributes: ["hidden"],
    },
  ],
  [
    "skeleton: content",
    {
      identifier: "stimeo--skeleton",
      controller: SkeletonController,
      markup: skeleton("placeholder", "held"),
      target: "content",
      open: ready,
      close: reset,
      attributes: ["hidden"],
    },
  ],
  [
    "spinner: indicator",
    {
      identifier: "stimeo--spinner",
      controller: SpinnerController,
      markup: spinner("held", "region"),
      target: "indicator",
      open: start,
      close: stop,
      attributes: ["hidden"],
    },
  ],
  [
    "spinner: region",
    {
      identifier: "stimeo--spinner",
      controller: SpinnerController,
      markup: spinner("indicator", "held"),
      target: "region",
      open: start,
      close: stop,
      attributes: ["aria-busy"],
    },
  ],
];

const popups: readonly (readonly [string, TargetGapCase])[] = [
  [
    "context-menu: menu",
    {
      identifier: "stimeo--context-menu",
      controller: ContextMenuController,
      markup: contextMenu("region", "held"),
      target: "menu",
      open,
      close: (controller) => void controller.activate?.(),
      attributes: ["hidden"],
    },
  ],
  [
    "context-menu: region",
    {
      identifier: "stimeo--context-menu",
      controller: ContextMenuController,
      markup: contextMenu("held", "menu"),
      target: "region",
      open,
      close: (controller) => void controller.activate?.(),
      attributes: ["data-state"],
      former: "same",
    },
  ],
  [
    "multi-select: list",
    {
      identifier: "stimeo--multi-select",
      controller: MultiSelectController,
      markup: multiSelect({ list: "held" }),
      target: "list",
      open,
      close,
      attributes: ["hidden"],
    },
  ],
  [
    "multi-select: input",
    {
      identifier: "stimeo--multi-select",
      controller: MultiSelectController,
      markup: multiSelect({ input: "held" }),
      target: "input",
      open,
      close,
      attributes: ["aria-expanded", "aria-activedescendant"],
    },
  ],
];

describeTargetGap([...cases, ...popups]);

/** What a component reads from a target, or writes on it for good, while its token is away. */
describe("an action that needs a target whose token is away", () => {
  let application: Application;

  const mount = async (
    id: string,
    controller: ControllerConstructor,
    markup: string,
  ): Promise<Actions> => {
    document.body.innerHTML = markup;
    application = Application.start();
    application.register(`stimeo--${id}`, controller);
    await tick();
    return application.getControllerForElementAndIdentifier(
      document.querySelector(`[data-controller~="stimeo--${id}"]`) as HTMLElement,
      `stimeo--${id}`,
    ) as unknown as Actions;
  };
  /** Takes the target token off the element with `target` for the length of `act`. */
  const without = (id: string, target: string, act: () => void) => {
    const element = byId(target);
    const name = `data-stimeo--${id}-target`;
    const tokens = element.getAttribute(name) as string;
    element.removeAttribute(name);
    act();
    element.setAttribute(name, tokens);
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ["popover", PopoverController, popover("held", "panel"), "first"],
    ["dropdown", DropdownController, dropdown("held", "menu"), "held"],
    ["menu", MenuController, menu("held", "menu"), "item"],
  ] as const)(
    "%s: returns focus to its trigger on Escape",
    async (id, controller, markup, from) => {
      const actions = await mount(id, controller, markup);
      actions.open?.();
      byId(from).focus();
      without(id, "held", () => press("Escape", from));

      expect(byId("held").getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(byId("held"));
    },
  );

  it("tooltip: hides content that has just taken the place of another on Escape", async () => {
    const actions = await mount("tooltip", TooltipController, TOOLTIP);
    actions.show?.();
    const next = byId("held").cloneNode(true) as HTMLElement;
    byId("held").replaceWith(next);
    typeKey(document, "Escape");

    expect(next.hidden).toBe(true);
  });

  it("popover: closes on scroll", async () => {
    const actions = await mount("popover", PopoverController, popover("trigger", "held"));
    byId("trigger").parentElement?.setAttribute(
      "data-stimeo--popover-close-on-scroll-value",
      "true",
    );
    await tick();
    actions.open?.();
    without("popover", "held", () => void window.dispatchEvent(new Event("scroll")));

    expect(byId("held").hidden).toBe(true);
  });

  it("popover: closes a panel that has just taken the place of another on scroll", async () => {
    const actions = await mount("popover", PopoverController, popover("trigger", "held"));
    byId("trigger").parentElement?.setAttribute(
      "data-stimeo--popover-close-on-scroll-value",
      "true",
    );
    await tick();
    actions.open?.();
    const next = byId("held").cloneNode(true) as HTMLElement;
    byId("held").replaceWith(next);
    window.dispatchEvent(new Event("scroll"));

    expect(next.hidden).toBe(true);
  });

  it("hover-card: closes on scroll", async () => {
    const actions = await mount("hover-card", HoverCardController, hoverCard("trigger", "held"));
    byId("trigger").parentElement?.setAttribute(
      "data-stimeo--hover-card-close-on-scroll-value",
      "true",
    );
    await tick();
    actions.open?.();
    without("hover-card", "held", () => void window.dispatchEvent(new Event("scroll")));

    expect(byId("held").hidden).toBe(true);
  });

  it.each(["trigger", "card"])(
    "hover-card: stays open while the pointer is over its %s",
    async (over) => {
      const markup = over === "card" ? hoverCard("trigger", "held") : hoverCard("held", "card");
      const actions = await mount("hover-card", HoverCardController, markup);
      byId("held").parentElement?.setAttribute("data-stimeo--hover-card-close-delay-value", "50");
      await tick();
      actions.open?.();
      const held = byId("held");
      Object.defineProperty(held, "matches", {
        value: (selector: string) =>
          selector === ":hover" || Element.prototype.matches.call(held, selector),
      });
      vi.useFakeTimers();
      actions.close?.(new MouseEvent("mouseleave"));
      without("hover-card", "held", () => void vi.advanceTimersByTime(50));
      vi.useRealTimers();

      expect(byId(over === "card" ? "held" : "card").hidden).toBe(false);
    },
  );

  it("listbox: moves through the options of its list", async () => {
    const actions = await mount("listbox", ListboxController, listbox("trigger", "held"));
    actions.open?.();
    without("listbox", "held", () => press("ArrowDown", "trigger"));

    expect(byId("trigger").getAttribute("aria-activedescendant")).toBe("listbox-opt-2");
    expect(byId("listbox-opt-2").hasAttribute("data-active")).toBe(true);
  });

  it.each(["Escape", "Enter", " "])(
    "listbox: closes and keeps focus on its trigger with %o",
    async (key) => {
      const actions = await mount("listbox", ListboxController, listbox("held", "list"));
      byId("held").focus();
      actions.open?.();
      without("listbox", "held", () => press(key, "held"));

      expect(byId("list").hidden).toBe(true);
      expect(byId("held").getAttribute("aria-expanded")).toBe("false");
      expect(byId("held").hasAttribute("aria-activedescendant")).toBe(false);
      expect(document.activeElement).toBe(byId("held"));
    },
  );

  it("listbox: opens from the keyboard", async () => {
    await mount("listbox", ListboxController, listbox("held", "list"));
    without("listbox", "held", () => press("ArrowDown", "held"));

    expect(byId("list").hidden).toBe(false);
    expect(byId("held").getAttribute("aria-expanded")).toBe("true");
    expect(byId("held").getAttribute("aria-activedescendant")).toBe("listbox-opt-1");
  });

  it("listbox: shows and submits a choice made while its value and field are away", async () => {
    const actions = await mount("listbox", ListboxController, listbox("trigger", "list"));
    const changed = vi.fn();
    byId("field").addEventListener("change", changed);
    actions.open?.();
    without("listbox", "label", () =>
      without("listbox", "field", () => actions.select?.(byId("listbox-opt-2"))),
    );
    await tick();

    expect(byId("label").textContent).toBe("Option 2");
    expect((byId("field") as HTMLInputElement).value).toBe("v2");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("listbox: leaves a value and a field alone once they have left", async () => {
    const actions = await mount("listbox", ListboxController, listbox("trigger", "list"));
    actions.select?.(byId("listbox-opt-1"));
    const field = byId("field") as HTMLInputElement;
    for (const element of [byId("label"), field]) {
      element.removeAttribute("data-stimeo--listbox-target");
    }
    await tick();
    actions.select?.(byId("listbox-opt-2"));
    await tick();

    expect(byId("listbox-opt-2").getAttribute("aria-selected")).toBe("true");
    expect(byId("label").textContent).toBe("Option 1");
    expect(field.value).toBe("v1");
  });

  it("combobox: moves through the options of its list", async () => {
    const actions = await mount("combobox", ComboboxController, combobox("input", "held"));
    actions.open?.();
    without("combobox", "held", () => press("ArrowDown", "input"));

    expect(byId("input").getAttribute("aria-activedescendant")).toBe("combobox-opt-1");
    expect(byId("empty").hidden).toBe(true);
  });

  it("combobox: filters by its input", async () => {
    const actions = await mount("combobox", ComboboxController, combobox("held", "list"));
    actions.open?.();
    (byId("held") as HTMLInputElement).value = "option 2";
    without("combobox", "held", () => actions.filter?.());

    expect(byId("combobox-opt-1").hidden).toBe(true);
    expect(byId("combobox-opt-2").hidden).toBe(false);
  });

  it("combobox: writes the choice into its input", async () => {
    const actions = await mount("combobox", ComboboxController, combobox("held", "list"));
    const changed = vi.fn();
    byId("held").addEventListener("change", changed);
    byId("held").focus();
    actions.open?.();
    without("combobox", "held", () => actions.select?.(byId("combobox-opt-2")));

    expect((byId("held") as HTMLInputElement).value).toBe("v2");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(byId("list").hidden).toBe(true);
  });

  it("context-menu: opens at the center of its region and returns focus there", async () => {
    const markup = contextMenu("held", "menu");
    const actions = await mount("context-menu", ContextMenuController, markup);
    byId("held").getBoundingClientRect = () => new DOMRect(10, 20, 40, 60);
    without("context-menu", "held", () => actions.open?.());
    expect(byId("menu").style.getPropertyValue("--stimeo--context-menu-x")).toBe("30px");
    expect(byId("menu").style.getPropertyValue("--stimeo--context-menu-y")).toBe("50px");

    without("context-menu", "held", () => press("Escape", "item"));
    expect(document.activeElement).toBe(byId("held"));
  });

  it("context-menu: opens at the center of a region that has just taken the place of another", async () => {
    const actions = await mount("context-menu", ContextMenuController, contextMenu("held", "menu"));
    const next = byId("held").cloneNode(true) as HTMLElement;
    next.getBoundingClientRect = () => new DOMRect(10, 20, 40, 60);
    byId("held").replaceWith(next);
    actions.open?.();

    expect(byId("menu").style.getPropertyValue("--stimeo--context-menu-x")).toBe("30px");
    expect(byId("menu").style.getPropertyValue("--stimeo--context-menu-y")).toBe("50px");
  });

  it("context-menu: opens from the keyboard at the center of its region", async () => {
    const markup = contextMenu("held", "menu");
    await mount("context-menu", ContextMenuController, markup);
    byId("held").setAttribute("data-action", "keydown->stimeo--context-menu#onRegionKeydown");
    await tick();
    byId("held").getBoundingClientRect = () => new DOMRect(10, 20, 40, 60);
    without("context-menu", "held", () => press("ContextMenu", "held"));

    expect(byId("menu").hidden).toBe(false);
    expect(byId("menu").style.getPropertyValue("--stimeo--context-menu-x")).toBe("30px");
  });

  it("multi-select: moves through the options of its list, and closes on Escape", async () => {
    const markup = multiSelect({ list: "held" });
    const actions = await mount("multi-select", MultiSelectController, markup);
    actions.open?.();
    without("multi-select", "held", () => press("ArrowDown", "input"));
    expect(byId("input").getAttribute("aria-activedescendant")).toBe("multi-select-opt-2");

    without("multi-select", "held", () => press("Escape", "input"));
    expect(byId("held").hidden).toBe(true);
  });

  it("multi-select: says that no option matches while its list is away", async () => {
    const markup = multiSelect({ list: "held" });
    const actions = await mount("multi-select", MultiSelectController, markup);
    (byId("input") as HTMLInputElement).value = "none";
    without("multi-select", "held", () => actions.filter?.());

    expect(byId("held").parentElement?.hasAttribute("data-stimeo--multi-select-empty")).toBe(true);
  });

  it("multi-select: filters by its input", async () => {
    const markup = multiSelect({ input: "held" });
    const actions = await mount("multi-select", MultiSelectController, markup);
    (byId("held") as HTMLInputElement).value = "option 2";
    without("multi-select", "held", () => actions.filter?.());

    expect(byId("list").hidden).toBe(false);
    expect(byId("multi-select-opt-1").hidden).toBe(true);
    expect(byId("multi-select-opt-2").hidden).toBe(false);
  });

  it("multi-select: filters by an input that has just taken the place of another", async () => {
    const markup = multiSelect({ input: "held" });
    const actions = await mount("multi-select", MultiSelectController, markup);
    const next = byId("held").cloneNode(true) as HTMLInputElement;
    next.value = "option 2";
    byId("held").replaceWith(next);
    actions.filter?.();

    expect(byId("multi-select-opt-1").hidden).toBe(true);
    expect(byId("multi-select-opt-2").hidden).toBe(false);
  });

  it("multi-select: leaves a fields target alone once it has left", async () => {
    const actions = await mount("multi-select", MultiSelectController, multiSelect());
    actions.toggleOption?.(byId("multi-select-opt-1"));
    const fields = byId("fields");
    fields.removeAttribute("data-stimeo--multi-select-target");
    await tick();
    actions.toggleOption?.(byId("multi-select-opt-2"));
    await tick();

    expect(byId("tags").children).toHaveLength(2);
    expect(Array.from(fields.querySelectorAll("input"), (input) => input.value)).toEqual(["v1"]);
  });

  it("multi-select: removes the last choice with Backspace and returns focus to its input", async () => {
    const markup = multiSelect({ input: "held" });
    const actions = await mount("multi-select", MultiSelectController, markup);
    actions.toggleOption?.(byId("multi-select-opt-1"));
    actions.toggleOption?.(byId("multi-select-opt-2"));
    without("multi-select", "held", () => press("Backspace", "held"));
    expect(byId("tags").children).toHaveLength(1);

    without("multi-select", "held", () => byId("tags").querySelector("button")?.click());
    expect(document.activeElement).toBe(byId("held"));
  });

  it("multi-select: shows and submits a choice made while its tags row and fields are away", async () => {
    const markup = multiSelect({ tags: "held", fields: "sent" });
    const actions = await mount("multi-select", MultiSelectController, markup);
    const chips = () =>
      Array.from(byId("held").children, (chip) => (chip as HTMLElement).dataset.value);
    const sent = () =>
      Array.from(byId("sent").querySelectorAll("input"), (input) => input.value).sort();
    actions.toggleOption?.(byId("multi-select-opt-1"));
    const changed = vi.fn();
    byId("sent").addEventListener("change", changed);
    without("multi-select", "held", () =>
      without("multi-select", "sent", () => actions.toggleOption?.(byId("multi-select-opt-2"))),
    );
    expect(chips()).toEqual(["v1", "v2"]);
    expect(sent()).toEqual(["v1", "v2"]);

    without("multi-select", "held", () =>
      without("multi-select", "sent", () => actions.toggleOption?.(byId("multi-select-opt-1"))),
    );
    expect(chips()).toEqual(["v2"]);
    expect(sent()).toEqual(["v2"]);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("multi-select: shows what it submits after a choice made while the row behind stood first", async () => {
    const actions = await mount(
      "multi-select",
      MultiSelectController,
      multiSelect({ tags: "held" }),
    );
    actions.toggleOption?.(byId("multi-select-opt-1"));
    byId("held").insertAdjacentHTML(
      "afterend",
      `<ul id="behind" data-stimeo--multi-select-target="tags" aria-label="Selected"></ul>`,
    );
    await tick();
    without("multi-select", "held", () => actions.toggleOption?.(byId("multi-select-opt-2")));
    await tick();

    const shown = Array.from(byId("held").children, (chip) => (chip as HTMLElement).dataset.value);
    const sent = Array.from(byId("fields").querySelectorAll("input"), (input) => input.value);
    expect(shown).toEqual(sent);
    expect(shown).toContain("v1");
  });

  it("multi-select: submits the selection once when another fields target takes over", async () => {
    const markup = multiSelect({ fields: "held" });
    const actions = await mount("multi-select", MultiSelectController, markup);
    actions.toggleOption?.(byId("multi-select-opt-1"));
    byId("held").insertAdjacentHTML(
      "beforebegin",
      `<div id="next" data-stimeo--multi-select-target="fields"></div>`,
    );
    actions.toggleOption?.(byId("multi-select-opt-2"));

    expect(byId("next").children).toHaveLength(2);
    expect(byId("held").children).toHaveLength(0);
  });

  it("read-more: moves the labels of its trigger", async () => {
    const actions = await mount("read-more", ReadMoreController, readMore("content", "held"));
    without("read-more", "held", () => actions.toggle?.());

    expect(byId("more").hidden).toBe(true);
    expect(byId("less").hidden).toBe(false);
  });
});
